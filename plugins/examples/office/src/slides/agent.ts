import { bad, cellAt, Input, isGiven } from './agent-fields';
import type { Deck, Item, Slide } from './deck';
import { runOp, SlideOp } from './edit';

export interface OnSlide {
	slide: Slide;
	/** Its number, counted from 1. */
	no: number;
}
export interface Target extends OnSlide {
	item: Item;
	/** Where its text is: the shape, or a cell of a table. */
	at: string;
}
/** Does one edit of the agent, and says what was done. */
export type Action = (hand: Hand, edit: Input) => string;

export const shorten = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);
export const nameOf = (item: Item): string => `#${item.i} ${item.n}`;
export const counted = (amount: number, word: string): string => `${amount} ${word}${amount === 1 ? '' : 's'}`;
/** Shapes that a slide has from its master or layout carry a letter in front. */
export const isInherited = (item: Item): boolean => /^[ml]/.test(item.id);

/** The slides that are meant by a text such as `1, 3-5`. */
export function slideIdsIn(slides: readonly Slide[], value: unknown): number[] {
	const ids: number[] = [];
	for (const part of String(value ?? '')
		.split(',')
		.map(part => part.trim())
		.filter(Boolean)) {
		const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(part) ?? bad(`"${part}" is not a slide number`);
		const first = +match[1];
		const last = +(match[2] ?? match[1]);
		if (first < 1 || last > slides.length || last < first) {
			bad(`there is no slide ${part}; the presentation has ${slides.length}`);
		}
		for (let i = first; i <= last; i++) {
			ids.push(slides[i - 1].id);
		}
	}
	return ids.length ? ids : bad('slide is missing');
}

/** The shapes an edit can name, those in groups among them. */
function namedItems(items: Item[]): Item[] {
	const found: Item[] = [];
	const collect = (level: Item[]) => {
		for (const item of level) {
			if ((!item.fixed || item.k === 'diagram' || item.k === 'other') && !isInherited(item)) {
				found.push(item);
				if (!item.fixed && item.kids) {
					collect(item.kids);
				}
			}
		}
	};
	collect(items);
	return found;
}

/** What an action works with: the slides and shapes an edit names, and the way to do an operation. */
export class Hand {
	/** What was done so far. */
	readonly ops: SlideOp[] = [];
	constructor(readonly deck: Deck) {}

	put(op: SlideOp): number | undefined {
		const result = runOp(this.deck, op);
		this.ops.push(op);
		return result;
	}

	slideIds(value: unknown): number[] {
		return slideIdsIn(this.deck.slides(), value);
	}
	slideAt(value: unknown): OnSlide {
		const slides = this.deck.slides();
		const [id] = slideIdsIn(slides, value);
		const index = slides.findIndex(slide => slide.id === id);
		return { slide: slides[index], no: index + 1 };
	}

	/** The shape an edit names, and the cell of it when it gives one. */
	target(edit: Input): Target {
		const { slide, no } = this.slideAt(edit.slide);
		const items = namedItems(this.deck.scene(slide, no).items);
		const wanted = String(edit.shape ?? '').trim();
		const hits = items.filter(item =>
			/^#?\d+$/.test(wanted) ? item.i === +wanted.replace('#', '') : item.n.toLowerCase() === wanted.toLowerCase(),
		);
		if (!hits.length) {
			bad(`slide ${no} has no shape "${wanted}"; it has ${shorten(items.map(nameOf).join(', '), 600)}`);
		}
		if (hits.length > 1) {
			bad(`slide ${no} has ${hits.length} shapes named "${wanted}"; give the number after #`);
		}
		const item = hits[0];
		if (item.fixed) {
			bad(`${nameOf(item)} cannot be changed here`);
		}
		if (edit.cell === undefined) {
			return { slide, no, item, at: item.id };
		}
		const [row, col] = cellAt(edit.cell);
		if (!item.rows?.[row]?.c[col]) {
			bad(`the table has no cell ${String(edit.cell)}, or it is covered by a merged one`);
		}
		return { slide, no, item, at: `${item.id}/${row},${col}` };
	}
	/** The shapes of an edit for several of them. */
	targets(edit: Input): OnSlide & { items: Item[] } {
		const names = Array.isArray(edit.shapes) ? edit.shapes : isGiven(edit.shape) ? [edit.shape] : bad('shapes is missing');
		const targets = names.map(shape => this.target({ ...edit, shape, cell: undefined }));
		return { slide: targets[0].slide, no: targets[0].no, items: targets.map(target => target.item) };
	}

	ownItems({ slide, no }: OnSlide): Item[] {
		return this.deck.scene(slide, no).items.filter(item => !item.fixed);
	}
	/** The shape made last gets the name the edit gives it, so that later edits can speak of it. */
	added(edit: Input, { slide, no }: OnSlide, what: string): string {
		const item = this.ownItems({ slide, no }).at(-1)!;
		if (isGiven(edit.name)) {
			this.put({ t: 'alt', s: slide.id, id: item.id, text: item.alt ?? '', name: String(edit.name) });
		}
		return `slide ${no}: ${what} ${isGiven(edit.name) ? `#${item.i} ${String(edit.name)}` : nameOf(item)} added`;
	}
}
