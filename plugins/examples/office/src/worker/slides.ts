import { isCfb } from '../core/cfb';
import { showablePicture } from '../core/metafile';
import { Problem } from '../core/problem';
import { Package } from '../core/zip';
import { Deck, find, Item, plain, Slide, texts } from '../slides/deck';
import { pattern, runOp, SlideOp } from '../slides/edit';
import { plan, read, textOfSlide } from '../slides/plan';
import { attribute, childNamed, parseXml, descendantAt } from '../core/xml';
import { readGraph } from '../slides/graphs';
import { itemOf } from '../slides/parts';
import { geometry } from '../slides/shapes';
import { newDeck } from '../slides/blank';
import { layouts, sections } from '../slides/design';
import { copyShapes, copySlide } from '../slides/clips';
import { effectsOf } from '../slides/stage';
import { css } from '../slides/theme';
import { fromPpt } from '../old/ppt';
import { retyped } from './retype';
import { Doc, Outcome, sameKind, serve } from './serve';

type Snap = ReadonlyMap<string, Buffer | null>;
/** What is new since the user last looked: whole slides, and things on them. */
interface Fresh {
	slides: number[];
	items: { s: number; id: string }[];
	by: string;
}
const NONE: Fresh = { slides: [], items: [], by: 'ai' };
const stamps = new WeakMap<Buffer, number>();
let lastStamp = 0;
const stamp = (bytes: Buffer | undefined): number => {
	if (!bytes) {
		return 0;
	}
	let number = stamps.get(bytes);
	if (!number) {
		stamps.set(bytes, (number = ++lastStamp));
	}
	return number;
};
/** An old file is worked on as a new one; a locked new one lies in the same kind of container. */
const asPptx = (bytes: Buffer): Buffer =>
	isCfb(bytes) && !bytes.includes(Buffer.from('EncryptedPackage', 'utf16le')) ? fromPpt(bytes) : bytes;
const contentOf = (item: Item): string => JSON.stringify({ ...item, id: '' });

class SlidesDoc implements Doc {
	private readonly pkg: Package;
	readonly deck: Deck;
	private readonly done: { snap: Snap }[] = [];
	private readonly undone: { snap: Snap }[] = [];
	private fresh: Fresh = NONE;
	private readonly source: Buffer;
	constructor(
		bytes: Buffer,
		private readonly name: string,
	) {
		this.source = asPptx(bytes);
		this.pkg = new Package(this.source);
		this.deck = new Deck(this.pkg);
	}
	private list(): (Slide & { v: string })[] {
		return this.deck.slides().map((slide, index) => {
			const notes = this.deck.related(slide.part, 'notesSlide');
			const layout = this.deck.related(slide.part, 'slideLayout');
			const master = layout && this.deck.related(layout, 'slideMaster');
			const theme = master && this.deck.related(master, 'theme');
			return {
				...slide,
				v: `${slide.part} ${index} ${[slide.part, notes, layout, master, theme].map(part => (part ? stamp(this.pkg.changedData(part)) : '-')).join()}`,
			};
		});
	}
	overview(): unknown {
		return {
			w: this.deck.w,
			h: this.deck.h,
			slides: this.list().map(({ id, hidden, v }) => ({ id, hidden, v })),
			fresh: this.fresh,
			loop: this.deck.loop,
			sections: sections(this.deck),
		};
	}

	run(given: unknown, byAgent: boolean): Outcome {
		const op = given as SlideOp & { said?: string };
		const before = this.pkg.snapshot();
		let madeSlide: number | undefined;
		try {
			madeSlide = runOp(this.deck, op);
		} catch (error) {
			this.pkg.restore(before);
			throw error;
		}
		this.done.push({ snap: before });
		this.undone.length = 0;
		const difference = this.differ(before, this.pkg.snapshot());
		if (byAgent) {
			this.fresh = { ...difference, by: 'ai' };
		}
		return { at: this.spot(difference, madeSlide), said: op.said };
	}
	private step(from: { snap: Snap }[], to: { snap: Snap }[]): Outcome {
		const entry = from.pop();
		if (!entry) {
			return { none: true };
		}
		const before = this.pkg.snapshot();
		to.push({ snap: before });
		this.pkg.restore(entry.snap);
		this.fresh = NONE;
		return { at: this.spot(this.differ(before, entry.snap)) };
	}
	undo(): Outcome {
		return this.step(this.done, this.undone);
	}
	redo(): Outcome {
		return this.step(this.undone, this.done);
	}
	private spot(difference: Omit<Fresh, 'by'>, made?: number): unknown {
		const slideId = difference.items[0]?.s ?? made ?? difference.slides[0];
		return slideId === undefined ? undefined : { s: slideId, id: difference.items[0]?.id };
	}
	/** What is different on the slides between two states; the package is left in the second one. */
	private differ(before: Snap, after: Snap): Omit<Fresh, 'by'> {
		const difference: Omit<Fresh, 'by'> = { slides: [], items: [] };
		this.pkg.restore(before);
		const slidesBefore = new Map(this.list().map((slide, index) => [slide.id, { s: slide, i: index }]));
		const changed = (part: string) => before.get(part) !== after.get(part);
		const contentBefore = new Map<number, { items: Set<string>; notes: string }>();
		for (const { s: slide, i: index } of slidesBefore.values()) {
			const notes = this.deck.related(slide.part, 'notesSlide');
			if (changed(slide.part) || (notes && changed(notes))) {
				const scene = this.deck.scene(slide, index + 1);
				contentBefore.set(slide.id, { items: new Set(scene.items.map(contentOf)), notes: scene.notes });
			}
		}
		this.pkg.restore(after);
		const slidesAfter = this.list();
		slidesAfter.forEach((slide, index) => {
			const old = slidesBefore.get(slide.id);
			const notes = this.deck.related(slide.part, 'notesSlide');
			if (!old) {
				difference.slides.push(slide.id);
				return;
			}
			if (!changed(slide.part) && !(notes && changed(notes))) {
				return;
			}
			const scene = this.deck.scene(slide, index + 1);
			const seenBefore = contentBefore.get(slide.id);
			const items = scene.items.filter(item => !item.fixed && !seenBefore?.items.has(contentOf(item)));
			difference.items.push(...items.map(item => ({ s: slide.id, id: item.id })));
			if (!items.length || (seenBefore && seenBefore.notes !== scene.notes)) {
				difference.slides.push(slide.id);
			}
		});
		if (!difference.slides.length && !difference.items.length) {
			const idsBefore = [...slidesBefore.keys()];
			const index = slidesAfter.findIndex((slide, position) => idsBefore[position] !== slide.id);
			if (index >= 0) {
				difference.slides.push(slidesAfter[index].id);
			} else if (idsBefore.length > slidesAfter.length && slidesAfter.length) {
				difference.slides.push(slidesAfter[slidesAfter.length - 1].id);
			}
		}
		return difference;
	}
	since(old: Doc): void {
		const earlier = old as SlidesDoc;
		const before = new Map(earlier.deck.slides().map((slide, index) => [slide.id, { s: slide, i: index }]));
		const fresh: Fresh = { slides: [], items: [], by: 'disk' };
		this.deck.slides().forEach((slide, index) => {
			const old = before.get(slide.id);
			if (!old) {
				fresh.slides.push(slide.id);
				return;
			}
			if (earlier.pkg.has(old.s.part) && earlier.pkg.text(old.s.part) === this.pkg.text(slide.part)) {
				return;
			}
			const oldItems = new Set(earlier.deck.scene(old.s, old.i + 1).items.map(contentOf));
			for (const item of this.deck.scene(slide, index + 1).items) {
				if (!item.fixed && !oldItems.has(contentOf(item))) {
					fresh.items.push({ s: slide.id, id: item.id });
				}
			}
		});
		this.fresh = fresh;
	}

	save(name: string): Uint8Array {
		const kind = /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? '';
		const TYPE_PREFIX = 'application/vnd.openxmlformats-officedocument.presentationml.';
		const type = (
			{
				pptx: `${TYPE_PREFIX}presentation.main+xml`,
				ppsx: `${TYPE_PREFIX}slideshow.main+xml`,
				potx: `${TYPE_PREFIX}template.main+xml`,
			} as Record<string, string>
		)[kind];
		const keepsType = !type || sameKind(name, this.name) || this.pkg.text('[Content_Types].xml').includes(`"${type}"`);
		if (keepsType) {
			return new Uint8Array(this.pkg.snapshot().size ? this.pkg.build() : this.source);
		}
		return retyped(new Package(this.pkg.build()), type);
	}

	ask(question: string, args: unknown): unknown {
		const query = args as {
			id: number;
			part: string;
			find: string;
			exact?: boolean;
			max: number;
			s?: number;
			at?: string;
			text?: string;
			ids?: string[];
		};
		const slides = this.deck.slides();
		const slideAt = (id: number | undefined) => {
			const index = slides.findIndex(slide => slide.id === id);
			if (index < 0) {
				throw new Problem('notFound', 'slide');
			}
			return { s: slides[index], no: index + 1 };
		};
		switch (question) {
			case 'slide': {
				const { s: slide, no: number } = slideAt(query.id);
				return this.deck.scene(slide, number);
			}
			case 'clearMarks':
				this.fresh = NONE;
				return undefined;
			case 'film':
				return this.pkg.has(query.part) && this.pkg.sizeOf(query.part) < 300e6
					? new Uint8Array(this.pkg.read(query.part))
					: undefined;
			case 'picture':
				return this.pkg.has(query.part) && this.pkg.sizeOf(query.part) < 60e6
					? showablePicture(this.pkg.read(query.part))
					: undefined;
			case 'copy': {
				const { s: slide, no: number } = slideAt(query.s);
				return query.ids?.length
					? {
							shapes: copyShapes(this.deck, slide, query.ids),
							words: query.ids
								.map(id => itemOf(this.deck, slide, id))
								.flatMap(item => [...texts([item])].map(text => plain(text.b)))
								.join('\n'),
						}
					: { slides: [copySlide(this.deck, slide, number)] };
			}
			case 'copySlides':
				return {
					slides: (args as { ids: number[] }).ids.map(id => {
						const { s: slide, no: number } = slideAt(id);
						return copySlide(this.deck, slide, number);
					}),
					words: '',
				};
			case 'style':
				return this.styleOf(slideAt(query.id).s);
			case 'graph': {
				const { s: slide } = slideAt(query.id);
				return readGraph(this.deck, slide, query.at ?? '');
			}
			case 'forms':
				return Object.fromEntries(
					(args as { list: string[]; w: number; h: number }).list.map(name => [
						name,
						geometry(parseXml(`<a:prstGeom prst="${name}"/>`).children[0], (args as { w: number }).w, (args as { h: number }).h)
							?.paths ?? [],
					]),
				);
			case 'plan': {
				const planned = plan(this.deck, args as Record<string, unknown>);
				return { ...planned.op, said: planned.said };
			}
			case 'find':
				return this.hits(query.find, query.exact);
			case 'excerpt': {
				if (query.text) {
					return query.text.slice(0, query.max);
				}
				const { s: slide, no: number } = slideAt(query.s);
				if (query.at) {
					const text = [...texts(this.deck.scene(slide, number).items)].find(other => other.at === query.at);
					if (text) {
						return plain(text.b).slice(0, query.max);
					}
				}
				return textOfSlide(this.deck, slide, number).slice(0, query.max);
			}
			case 'there': {
				const { s: slide } = slideAt(query.id);
				const shapeTree = descendantAt(this.deck.xml(slide.part), 'cSld', 'spTree');
				return !!shapeTree && !!find(shapeTree, query.at ?? '');
			}
			default:
				throw new Error(`unknown question ${question}`);
		}
	}
	/** What the tools offer for a slide: its layouts, colours and fonts, how it comes on and what moves on it. */
	private styleOf(slide: Slide): unknown {
		const layout = this.deck.related(slide.part, 'slideLayout');
		const master = layout && this.deck.related(layout, 'slideMaster');
		const theme = this.deck.theme(master ?? '');
		const themeNames: Record<string, string> = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
		const map = master ? childNamed(this.deck.xml(master), 'clrMap') : undefined;
		const colorOf = (name: string) => {
			const color = theme.colors[attribute(map, name) ?? themeNames[name] ?? name];
			return color ? css(color) : '#000000';
		};
		return {
			layouts: layouts(this.deck, slide),
			layout,
			colors: Object.fromEntries(
				['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map(
					name => [name, colorOf(name)],
				),
			),
			fonts: {
				major: theme.fonts['+mj-lt'],
				minor: theme.fonts['+mn-lt'],
				majorEa: theme.fonts['+mj-ea'],
				minorEa: theme.fonts['+mn-ea'],
			},
			motions: effectsOf(this.deck, slide),
		};
	}
	private hits(words: string, exact?: boolean): unknown {
		const regex = pattern(words, exact);
		const hits: { s: number; at: string; p: number; from: number; to: number }[] = [];
		this.deck.slides().forEach((slide, index) => {
			for (const text of texts(this.deck.scene(slide, index + 1).items)) {
				text.b.paras.forEach((paragraph, paragraphIndex) => {
					for (const match of paragraph.runs
						.map(run => run.t)
						.join('')
						.matchAll(regex)) {
						if (hits.length < 5000) {
							hits.push({
								s: slide.id,
								at: text.at,
								p: paragraphIndex,
								from: match.index,
								to: match.index + match[0].length,
							});
						}
					}
				});
			}
		});
		return hits;
	}
	read(args: unknown): string {
		return read(this.deck, args as Record<string, unknown>);
	}
}
serve(
	(bytes, name) => new SlidesDoc(bytes, name),
	() => new Uint8Array(newDeck().build()),
);
