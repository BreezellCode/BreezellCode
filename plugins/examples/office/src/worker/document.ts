import { randomBytes } from 'node:crypto';
import { userInfo } from 'node:os';
import { Node } from 'prosemirror-model';
import { Step, Transform } from 'prosemirror-transform';
import { Problem } from '../core/problem';
import { Package } from '../core/zip';
import { isCfb } from '../core/cfb';
import { showablePicture } from '../core/metafile';
import { fromDoc } from '../old/doc';
import { fromOdt } from '../old/odt';
import { fromRtf } from '../old/rtf';
import { fromWeb, isWeb } from '../old/web';
import { DocxFile, Media, schema } from '../word/docx';
import { findIn, textIn } from '../word/edit';
import { Looks } from '../word/looks';
import { documentSummary } from '../word/deeds';
import { lines, plan } from '../word/plan';
import { bodyEnd, paragraphs, storeOf } from '../word/schema';
import { timeStamp } from '../word/track';
import { retyped } from './retype';
import { Doc, Outcome, sameKind, serve } from './serve';

/** A change of the document: steps of ProseMirror, and the pictures they need. `epoch` and `version` say what they were made for. */
interface Op {
	t: string;
	steps: object[];
	media?: Media;
	epoch?: string;
	version?: number;
	client?: string;
	at?: number;
}
interface Range {
	from: number;
	to: number;
}
const KEEP = 4000;

/** Other kinds of text files become a docx; what is inside counts, not the name. */
const asDocx = (bytes: Buffer): Buffer => {
	const head = bytes.toString('latin1', 0, 400);
	return isCfb(bytes)
		? bytes.includes(Buffer.from('EncryptedPackage', 'utf16le'))
			? bytes
			: fromDoc(bytes)
		: head.slice(0, 20).includes('{\\rtf')
			? fromRtf(bytes)
			: /^PK[^]{28}mimetypeapplication\/vnd\.oasis\.opendocument\.text/.test(head) ||
				  /<office:document\b/.test(bytes.toString('utf8', 0, 3000))
				? fromOdt(bytes)
				: isWeb(bytes)
					? fromWeb(bytes)
					: bytes;
};

class WordDoc implements Doc {
	private readonly file: DocxFile;
	private doc: Node;
	private readonly looks: Looks;
	private readonly media: Media = {};
	private readonly epoch = randomBytes(6).toString('hex');
	private readonly log: { step: object; client: string }[] = [];
	private cut = 0;
	private readonly done: { on: Step[]; off: Step[] }[] = [];
	private readonly undone: { on: Step[]; off: Step[] }[] = [];
	private marks: Range[] = [];
	private by = 'ai';
	private readonly source: Buffer;
	constructor(
		bytes: Buffer,
		private readonly name: string,
	) {
		this.source = asDocx(bytes);
		this.file = new DocxFile(this.source);
		this.doc = this.file.doc;
		this.looks = new Looks(this.file.sheet);
	}
	private get version(): number {
		return this.cut + this.log.length;
	}
	private whole(): unknown {
		return { epoch: this.epoch, version: this.version, doc: this.doc.toJSON(), marks: this.marks, by: this.by };
	}
	overview(): unknown {
		return { ...(this.whole() as object), sheet: this.file.sheet, paper: this.file.paper, facts: this.file.facts, me: userName() };
	}

	private apply(steps: Step[], client: string): Step[] {
		const inverse: Step[] = [];
		let doc = this.doc;
		const entries: { step: object; client: string }[] = [];
		for (const step of steps) {
			const result = step.apply(doc);
			if (!result.doc) {
				throw new Problem('failed', result.failed ?? '');
			}
			inverse.unshift(step.invert(doc));
			doc = result.doc;
			entries.push({ step: step.toJSON() as object, client });
		}
		this.doc = doc;
		for (const step of steps) {
			const mapping = step.getMap();
			this.marks = this.marks
				.map(range => ({ from: mapping.map(range.from, 1), to: mapping.map(range.to, -1) }))
				.filter(range => range.to > range.from);
		}
		this.log.push(...entries);
		if (this.log.length > KEEP * 2) {
			this.cut += this.log.length - KEEP;
			this.log.splice(0, this.log.length - KEEP);
		}
		return inverse;
	}
	run(given: unknown, byAgent: boolean, isAgain?: boolean): Outcome {
		const op = given as Op;
		if (!isAgain && (op.epoch !== this.epoch || op.version !== this.version)) {
			throw new Problem('stale');
		}
		Object.assign(this.media, op.media);
		const sizeBefore = this.doc.content.size;
		const steps = op.steps.map(step => Step.fromJSON(schema, step));
		const inverse = this.apply(steps, op.client ?? '');
		this.done.push({ on: steps, off: inverse });
		this.undone.length = 0;
		const touchedRanges = byAgent ? this.touched(steps) : [];
		if (byAgent) {
			this.marks = touchedRanges;
			this.by = 'ai';
		}
		const place = this.spot(steps);
		return {
			at: place,
			said: byAgent
				? `Changed paragraphs: ${this.numbers(touchedRanges)}${!touchedRanges.length && this.doc.content.size < sizeBefore ? ', something was taken away' : ''}.`
				: undefined,
		};
	}
	undo(): Outcome {
		const entry = this.done.pop();
		if (!entry) {
			return { none: true };
		}
		this.apply(entry.off, '');
		this.undone.push(entry);
		this.marks = [];
		return { at: this.spot(entry.off) };
	}
	redo(): Outcome {
		const entry = this.undone.pop();
		if (!entry) {
			return { none: true };
		}
		this.apply(entry.on, '');
		this.done.push(entry);
		return { at: this.spot(entry.on) };
	}
	/** Where steps left something, in the document after them. */
	private ranges(steps: Step[]): Range[] {
		let ranges: Range[] = [];
		for (const step of steps) {
			const mapping = step.getMap();
			ranges = ranges.map(range => ({ from: mapping.map(range.from, -1), to: mapping.map(range.to, 1) }));
			let hasMapping = false;
			mapping.forEach((_oldStart, _oldEnd, from, to) => {
				hasMapping = true;
				ranges.push({ from, to });
			});
			if (!hasMapping) {
				const place = step as unknown as { from?: number; to?: number; pos?: number };
				if (place.pos !== undefined) {
					ranges.push({ from: place.pos, to: place.pos + 1 });
				} else if (place.from !== undefined) {
					ranges.push({ from: place.from, to: place.to! });
				}
			}
		}
		return ranges;
	}
	private spot(steps: Step[]): number | undefined {
		const end = bodyEnd(this.doc);
		const ranges = this.ranges(steps).filter(range => range.from < end);
		// what is about pages and their margins has no place to go to
		return ranges.length ? Math.min(end, ranges[ranges.length - 1].to) : undefined;
	}
	/** The paragraphs that a change touched, as whole ranges. */
	private touched(steps: Step[]): Range[] {
		const touchedByStep = this.ranges(steps).sort((first, second) => first.from - second.from);
		const ranges: Range[] = [];
		if (!touchedByStep.length) {
			return ranges;
		}
		let index = 0;
		let reach = -1;
		for (const { node, pos } of paragraphs(this.doc)) {
			const paragraphEnd = pos + node.nodeSize;
			while (index < touchedByStep.length && touchedByStep[index].from < paragraphEnd) {
				reach = Math.max(reach, touchedByStep[index].to);
				index++;
			}
			if (reach > pos || touchedByStep.some(range => range.from === range.to && range.from >= pos && range.from < paragraphEnd)) {
				ranges.push({ from: pos, to: paragraphEnd });
				if (ranges.length >= 5000) {
					break;
				}
			}
		}
		return ranges;
	}
	private numbers(list: Range[]): string {
		const starts = new Set(list.map(range => range.from));
		const spans: string[] = [];
		let first = 0;
		let last = 0;
		const addSpan = () => {
			if (first) {
				spans.push(first === last ? String(first) : `${first}-${last}`);
			}
		};
		paragraphs(this.doc).forEach((paragraph, index) => {
			if (!starts.has(paragraph.pos)) {
				return;
			}
			if (first && last === index) {
				last = index + 1;
			} else {
				addSpan();
				first = last = index + 1;
			}
		});
		addSpan();
		return spans.slice(0, 60).join(', ') || 'none';
	}
	since(old: Doc): void {
		this.by = 'disk';
		const contentOf = (node: Node) => JSON.stringify([node.attrs.ppr, node.content.toJSON()]).replace(/"(src|id)":-?\d+/g, '');
		const countBefore = new Map<string, number>();
		for (const paragraph of paragraphs((old as WordDoc).doc)) {
			const content = contentOf(paragraph.node);
			countBefore.set(content, (countBefore.get(content) ?? 0) + 1);
		}
		for (const paragraph of paragraphs(this.doc)) {
			const content = contentOf(paragraph.node);
			const left = countBefore.get(content);
			if (left) {
				countBefore.set(content, left - 1);
			} else {
				this.marks.push({ from: paragraph.pos, to: paragraph.pos + paragraph.node.nodeSize });
			}
		}
		if (this.marks.length > 5000) {
			this.marks = [];
		}
	}

	save(name: string): Uint8Array {
		const bytes = Buffer.from(this.file.save(this.doc, this.media));
		if (sameKind(name, this.name)) {
			return new Uint8Array(bytes);
		}
		const kind = /\.(\w+)$/.exec(name)?.[1].toLowerCase();
		const type =
			kind === 'docx'
				? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
				: kind === 'dotx'
					? 'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml'
					: undefined;
		const pkg = new Package(bytes);
		if (!type || pkg.text('[Content_Types].xml').includes(`"${type}"`)) {
			return new Uint8Array(bytes);
		}
		return retyped(pkg, type);
	}

	ask(question: string, args: unknown): unknown {
		const query = args as { epoch: string; version: number; part: string; key: string; from: number; to: number; max: number };
		switch (question) {
			case 'pull': {
				if (query.epoch !== this.epoch || query.version < this.cut) {
					return this.whole();
				}
				const steps = this.log.slice(query.version - this.cut);
				return {
					epoch: this.epoch,
					version: this.version,
					steps: steps.map(entry => entry.step),
					clients: steps.map(entry => entry.client),
					marks: this.marks,
				};
			}
			case 'clearMarks':
				this.marks = [];
				return undefined;
			case 'plan': {
				const { tr, media } = plan(
					this.doc,
					this.looks,
					this.file.paper,
					args as Record<string, unknown>,
					{ name: 'Breezell', at: timeStamp() },
					this.file.facts.track,
				);
				return { ...this.op(tr), media };
			}
			case 'picture': {
				if (query.key) {
					// a copy: what is answered is handed over and is gone here, and the file still needs it
					return this.media[query.key]?.bytes.slice();
				}
				const pkg = new Package(this.source);
				return pkg.has(query.part) && pkg.sizeOf(query.part) < 60e6 ? showablePicture(pkg.read(query.part)) : undefined;
			}
			case 'media':
				return Object.fromEntries((args as string[]).filter(key => this.media[key]).map(key => [key, this.media[key]]));
			case 'excerpt': {
				const from = Math.min(query.from, this.doc.content.size);
				const to = Math.min(query.to, this.doc.content.size);
				const text = this.doc.textBetween(from, to, '\n', leaf =>
					leaf.type.name === 'br' ? '\n' : leaf.type.name === 'pic' ? '[picture]' : (leaf.type.spec.leafText?.(leaf) ?? ''),
				);
				return text.length > query.max ? `${text.slice(0, query.max - 60)}\n(the rest left out, read it with office_read)` : text;
			}
			default:
				throw new Error(`unknown question ${question}`);
		}
	}
	private op(tr: Transform): Op {
		if (!tr.steps.length) {
			throw new Problem('badEdit', 'nothing would change');
		}
		return { t: 'ai', steps: tr.steps.map(step => step.toJSON() as object), epoch: this.epoch, version: this.version };
	}

	private outline(): string {
		const allParagraphs = paragraphs(this.doc);
		const headings: string[] = [];
		let words = 0;
		let tables = 0;
		this.doc.descendants(node => {
			if (node.type.name === 'table') {
				tables++;
			}
			return !node.isTextblock;
		});
		allParagraphs.forEach((paragraph, index) => {
			const text = textIn(paragraph.node);
			words += countWords(text);
			const look = this.looks.para(paragraph.node.attrs.ppr as string);
			if (look.outline !== undefined && look.outline < 9 && text.trim() && headings.length < 300) {
				headings.push(`${'  '.repeat(look.outline)}${index + 1}\t${text.slice(0, 200)}`);
			}
		});
		return `Document: ${allParagraphs.length} paragraphs, ${words} words, ${tables} tables.\n${documentSummary(this.doc, this.looks, (storeOf(this.doc).attrs.set as { track?: boolean }).track ?? this.file.facts.track)}\nHeadings, each with its paragraph number:\n${headings.join('\n') || '(none)'}`;
	}
	read(args: unknown): string {
		const query = args as { from?: number; to?: number; find?: string; max?: number };
		const allParagraphs = paragraphs(this.doc);
		const max = Math.min(Math.max(query.max ?? 30000, 500), 200000);
		if (query.find) {
			const hits = findIn(this.doc, query.find, false, 200);
			const paragraphNumbers = new Set<number>();
			let index = 0;
			for (const hit of hits) {
				while (index < allParagraphs.length - 1 && allParagraphs[index + 1].pos < hit.from) {
					index++;
				}
				paragraphNumbers.add(index);
			}
			return `${hits.length === 200 ? 'At least 200' : hits.length} places contain "${query.find}":\n${[...paragraphNumbers].map(index => `${index + 1}\t${textIn(allParagraphs[index].node).slice(0, 600)}`).join('\n')}`;
		}
		if (query.from === undefined && query.to === undefined) {
			return `${this.outline()}\n\n${lines(this.doc, this.looks, 1, allParagraphs.length, Math.min(max, 12000))}`;
		}
		return lines(this.doc, this.looks, Math.max(1, query.from ?? 1), query.to ?? allParagraphs.length, max);
	}
}
/** The name of the one at this computer, for comments and recorded changes. */
const userName = (): string => {
	try {
		return userInfo().username;
	} catch {
		return '';
	}
};
/** Words, with each Chinese, Japanese or Korean sign as one, as Word counts them. */
export const countWords = (text: string): number =>
	(
		text.match(
			/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]|[^\s\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\u3000-\u303f\uff00-\uff65\ufffc]+/g,
		) ?? []
	).length;
serve(
	(bytes, name) => new WordDoc(bytes, name),
	() => DocxFile.blank(),
);
