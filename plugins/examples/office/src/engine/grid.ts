/** What a cell is, in the low bits of `t`; the others are switches. */
export const T_EMPTY = 0;
export const T_NUM = 1;
export const T_STR = 2;
export const T_BOOL = 3;
export const T_ERR = 4;
export const KIND = 7;
/** A formula the engine cannot work out after something it takes changed; its content was set since the file was read; its value was worked out anew; it waits to be; it is being worked out. */
export const STALE = 0x08;
export const SET = 0x10;
export const RECALCULATED = 0x20;
export const WAITS = 0x40;
export const BUSY = 0x80;
const ROWS = 64;
const COLS = 8;
export const SLOTS = ROWS * COLS;
/** 64 rows by 8 columns of cells. `f` holds the numbers of their formulas' templates (below 0: an array formula, with MEMBER in its other cells), and is there only when there are any; `m` marks rows written to since the file was read. */
export const MEMBER = -0x80000000;
export class Block {
	kinds = new Uint8Array(SLOTS);
	values = new Float64Array(SLOTS);
	styles = new Uint16Array(SLOTS);
	formulas?: Int32Array;
	touchedRows?: Uint8Array;
	/** `f`, made when there is none yet. */
	formulasToFill(): Int32Array {
		return (this.formulas ??= new Int32Array(SLOTS));
	}
	copy(): Block {
		const copy = new Block();
		copy.kinds = this.kinds.slice();
		copy.values = this.values.slice();
		copy.styles = this.styles.slice();
		copy.formulas = this.formulas?.slice();
		copy.touchedRows = this.touchedRows?.slice();
		return copy;
	}
}
/** An error cell whose file marks it (`vm`) as something more, such as a picture, has this and the mark's number as its value. */
const RICH_VALUE = 1000;
export const richValue = (mark: number): number => RICH_VALUE + mark;
/** The mark of a cell that is something more than its error, when it has one. */
export const richValueOf = (block: Block, i: number): number | undefined =>
	(block.kinds[i] & KIND) === T_ERR && block.values[i] > RICH_VALUE ? block.values[i] - RICH_VALUE : undefined;
export const blockKey = (r: number, c: number): number => (r >> 6) * 2048 + (c >> 3);
export const slotOf = (r: number, c: number): number => (r & 63) * 8 + (c & 7);

/**
 * Where the rows (or columns) of the sheet as it shows are kept. Rows never move: putting some in or
 * taking some out changes this list only. Past the list they follow on from `tail`.
 */
export class Axis {
	/** Where the kept rows of the list show; made when it is asked for. */ private shownByKept?: Map<number, number>;
	constructor(
		private readonly list?: Int32Array,
		private readonly tail = 0,
	) {}
	get isPlain(): boolean {
		return !this.list;
	}
	keptAt(shown: number): number {
		return !this.list ? shown : shown < this.list.length ? this.list[shown] : shown - this.list.length + this.tail;
	}
	/** Where a kept row shows now, or -1. */
	shownAt(kept: number): number {
		if (!this.list) {
			return kept;
		}
		if (kept >= this.tail) {
			return kept - this.tail + this.list.length;
		}
		this.shownByKept ??= new Map(Array.from(this.list, (keptRow, shown) => [keptRow, shown]));
		return this.shownByKept.get(kept) ?? -1;
	}
	/** The list, at least so long. */
	private listTo(length: number): Int32Array {
		if (!this.list) {
			return Int32Array.from({ length }, (_, i) => i);
		}
		if (length <= this.list.length) {
			return this.list;
		}
		const longer = new Int32Array(length);
		for (let i = 0; i < length; i++) {
			longer[i] = this.keptAt(i);
		}
		return longer;
	}
	/** The tail of a list from `listTo`. */
	private tailAfter(list: Int32Array): number {
		return this.list ? this.tail + Math.max(0, list.length - this.list.length) : list.length;
	}
	insert(at: number, n: number, used: number): Axis {
		const list = this.listTo(Math.max(used, at));
		const tail = this.tailAfter(list);
		const newList = new Int32Array(list.length + n);
		newList.set(list.slice(0, at));
		for (let i = 0; i < n; i++) {
			newList[at + i] = tail + i;
		}
		newList.set(list.slice(at), at + n);
		return new Axis(newList, tail + n);
	}
	remove(at: number, n: number, used: number): Axis {
		const list = this.listTo(Math.max(used, at + n));
		const newList = new Int32Array(list.length - n);
		newList.set(list.slice(0, at));
		newList.set(list.slice(at + n), at);
		return new Axis(newList, this.tailAfter(list));
	}
}
