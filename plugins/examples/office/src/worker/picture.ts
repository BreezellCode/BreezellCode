import { inflateSync } from 'node:zlib';
import { kindOf } from '../core/kinds';
import { Problem } from '../core/problem';
import { details, Details } from '../picture/exif';
import { fold, isCover, keepsPixels, Op, State, step, untouched, orientationOf } from '../picture/edits';
import { withoutMetadata, withMetadata, turnJpeg } from '../picture/files';
import { exifIn, Facts, factsOf, Type, typeOf } from '../picture/look';
import { plan, read } from '../picture/plan';
import { Tiff } from '../picture/tiff';
import { Doc, Outcome, sameKind, serve } from './serve';

export interface Overview {
	facts: Facts;
	bytes: number;
	details: Details;
	/** Of a TIFF. */ pages: number;
	edits: Op[];
}

class PictureDoc implements Doc {
	readonly facts: Facts;
	private readonly tiff?: Tiff;
	readonly details: Details;
	private edits: Op[] = [];
	private undone: Op[] = [];
	constructor(
		private readonly source: Buffer,
		private readonly name: string,
	) {
		this.facts = factsOf(source, bytes => inflateSync(bytes));
		this.details = details(exifIn(source, this.facts.type));
		if (this.facts.type === 'tif') {
			try {
				this.tiff = new Tiff(source);
				Object.assign(this.facts, this.tiff.size(0));
			} catch {
				this.facts = { unshownReason: 'other', w: 0, h: 0, turned: 1 };
			}
		}
	}
	overview(): Overview {
		return { facts: this.facts, bytes: this.source.length, details: this.details, pages: this.tiff?.count ?? 1, edits: this.edits };
	}
	/** What the edits of one page come to. */
	state(page = 0): State {
		const { w, h } = this.tiff?.size(page) ?? this.facts;
		return fold(
			w || 1,
			h || 1,
			this.edits.filter(op => (op.page ?? 0) === page),
		);
	}

	run(given: unknown, _byAgent: boolean): Outcome {
		const op = given as Op & { said?: string };
		step(this.state(op.page), op);
		this.edits = [...this.edits, op];
		this.undone = [];
		return { at: { page: op.page ?? 0 }, said: op.said };
	}
	undo(): Outcome {
		const op = this.edits.at(-1);
		if (!op) {
			return { none: true };
		}
		this.edits = this.edits.slice(0, -1);
		this.undone.push(op);
		return { at: { page: op.page ?? 0 } };
	}
	redo(): Outcome {
		const op = this.undone.pop();
		if (!op) {
			return { none: true };
		}
		this.edits = [...this.edits, op];
		return { at: { page: op.page ?? 0 } };
	}

	/** What the file can be written as without drawing it: its own bytes, or a JPEG that only says how to turn it. */
	private asIs(name: string): Uint8Array | undefined {
		const state = this.state();
		const targetType = typeOf(name);
		const { type, turned } = this.facts;
		if (this.tiff) {
			return !this.edits.length && sameKind(name, this.name) ? this.source : undefined;
		}
		if (untouched(state) && (targetType === type || sameKind(name, this.name))) {
			return this.source;
		}
		if (targetType !== type || !keepsPixels(state)) {
			return undefined;
		}
		const orientation = orientationOf(state, turned);
		return type === 'jpg'
			? turnJpeg(this.source, orientation, state.bare)
			: orientation === turned && state.bare && (type === 'png' || type === 'webp') && turned === 1
				? withoutMetadata(this.source, type)
				: undefined;
	}
	private dressed({ type, bytes, w, h }: { type: Type; bytes: Uint8Array; w: number; h: number }): Uint8Array {
		const state = this.state();
		return state.bare || this.tiff
			? bytes
			: withMetadata(bytes, type, this.source, this.facts.type, {
					w,
					h,
					hidden: !!state.before || state.marks.some(mark => isCover(mark.mark)),
				});
	}
	save(name: string, options?: unknown): Uint8Array {
		const drawn = (options as { bytes?: Uint8Array } | undefined)?.bytes;
		if (drawn) {
			const { type, w, h } = factsOf(drawn);
			return new Uint8Array(this.dressed({ type: type ?? 'png', bytes: drawn, w, h }));
		}
		const unchanged = this.asIs(name);
		if (!unchanged) {
			throw new Problem('failed', 'the page has to draw this');
		}
		return new Uint8Array(unchanged);
	}

	ask(question: string, args: unknown): unknown {
		switch (question) {
			// a copy: it is handed over, not shared
			case 'bytes': {
				const page = (args as { page?: number } | undefined)?.page ?? 0;
				return this.tiff ? this.tiff.png(page) : new Uint8Array(this.source);
			}
			case 'edits':
				return this.edits;
			case 'size':
				return this.tiff?.size((args as { page: number }).page) ?? { w: this.facts.w, h: this.facts.h };
			case 'toDraw':
				return !this.asIs(String(args)) && kindOf(String(args)) === 'picture';
			case 'dressed':
				return new Uint8Array(this.dressed(args as { type: Type; bytes: Uint8Array; w: number; h: number }));
			case 'plan': {
				const planned = plan(this.state(), this.facts, args as Record<string, unknown>);
				return { ...planned.op, said: planned.said };
			}
			case 'excerpt':
				return read(this, args as Record<string, unknown>).slice(0, (args as { max: number }).max);
			default:
				throw new Error(`unknown question ${question}`);
		}
	}
	read(args: unknown): string {
		return read(this, args as Record<string, unknown>);
	}
	get size(): number {
		return this.source.length;
	}
	get count(): number {
		return this.tiff?.count ?? 1;
	}
}
serve((bytes, name) => new PictureDoc(bytes, name));
