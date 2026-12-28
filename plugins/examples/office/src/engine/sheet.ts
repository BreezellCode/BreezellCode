import type { Area, Shift } from './formula';
import { Axis, Block } from './grid';
import type { Rule, Valid } from './marks';
import type { Page } from './page';
import type { Test } from './sift';
import type { TableStyle } from './table-look';
import type { Thing } from './things';

export interface Prop {
	readonly size?: number;
	readonly hidden?: boolean;
	readonly style?: number;
	/** The column element of the file. */ readonly tag?: string;
	/** How deep it is in groups. */ readonly level?: number;
	/** The group it closes is shut. */ readonly folded?: boolean;
}
export interface Filter {
	readonly area: Area;
	/** What each filtered column (from the area's left) lets through, by its text. */ readonly by: ReadonlyMap<number, readonly string[]>;
	/** The conditions of others. */ readonly tests?: ReadonlyMap<number, Test>;
	/** Conditions the file has that the plugin only keeps. */ readonly kept?: ReadonlyMap<number, string>;
	/** The part of the table it belongs to, when it is a table's own. */ readonly table?: string;
}
export interface Note {
	readonly text: string;
	/** A conversation of newer Office: who wrote what. */ readonly talk?: readonly { readonly by: string; readonly text: string }[];
}
export interface Link {
	readonly area: Area;
	readonly to: string;
	readonly tip?: string;
}
/** A sheet nobody is to change; `allow`: what still goes. */
export interface Guard {
	readonly allow: readonly string[];
	/** The element of the file or one made here, with the check of its password. */ readonly raw: string;
	readonly pass?: boolean;
}
/** All of a sheet that is not cells. Never changed in place: an edit makes a new one, and undo puts the old one back. */
export interface Meta {
	readonly rows: Axis;
	readonly cols: Axis;
	readonly rowProps: ReadonlyMap<number, Prop>;
	readonly colProps: ReadonlyMap<number, Prop>;
	readonly merges: readonly Area[];
	readonly freeze: { readonly r: number; readonly c: number };
	readonly filter?: Filter;
	readonly shifts: readonly Shift[];
	readonly usedR: number;
	readonly usedC: number;
	readonly things: readonly Thing[];
	readonly rules: readonly Rule[];
	readonly notes: ReadonlyMap<string, Note>;
	readonly links: readonly Link[];
	readonly valid: readonly Valid[];
	/** Lists that were changed here (`rules`, `valid`, `links`) and are written anew; the others stay as the file has them. */ readonly changedLists: ReadonlySet<string>;
	readonly page?: Page;
	readonly tab?: string;
	/** No lines between the cells. */ readonly hidesLines?: boolean;
	/** The rows and columns that close groups are before them. */ readonly above?: boolean;
	readonly guard?: Guard;
}
export interface Named {
	readonly name: string;
	readonly scope?: number;
	readonly text: string;
	readonly hidden?: boolean;
}
export interface Table {
	readonly name: string;
	/** It has a filter of its own beside the one of its sheet that people can change here. */ readonly hasOwnFilter?: boolean;
	readonly part: string;
	readonly s: number;
	readonly area: Area;
	readonly head: boolean;
	readonly foot: boolean;
	readonly cols: readonly string[];
	/** The columns' numbers in the file; 0 for one that was put in since. */ readonly ids: readonly number[];
	readonly style?: TableStyle;
}
export class Sheet {
	readonly blocks = new Map<number, Block>();
	part?: string;
	state: 'visible' | 'hidden' | 'veryHidden' = 'visible';
	baseW = 8.43;
	baseH = 15;
	/** Array formulas and data tables, by the kept row * 16384 + column of their first cell. An entry counts only while that cell still has one. */ readonly arrays =
		new Map<number, Spread>();
	/** Areas that rows and columns may not cut (pivot tables), as they show in the file. */ fixed: readonly Area[] = [];
	/** A chart sheet or the like: kept, not shown. */ other = false;
	constructor(
		readonly id: number,
		public name: string,
		public meta: Meta,
	) {}
}
/** The cells of an array formula. One that `spill`s fills as many as its outcome has, counted from its first cell as the sheet shows; `want`: the size it would need when something is in its way. */
export interface Spread extends Area {
	table?: boolean;
	spill?: { h: number; w: number; want?: { h: number; w: number } };
}
const META: Meta = {
	rows: new Axis(),
	cols: new Axis(),
	rowProps: new Map(),
	colProps: new Map(),
	merges: [],
	freeze: { r: 0, c: 0 },
	shifts: [],
	usedR: 0,
	usedC: 0,
	things: [],
	rules: [],
	notes: new Map(),
	links: [],
	valid: [],
	changedLists: new Set(),
};
export const newMeta = (part: Partial<Meta> = {}): Meta => ({ ...META, ...part });
/** Where a slot of the block `key` shows now; -1 for a row or column that is gone. */
export const shownAt = (sheet: Sheet, key: number, i: number): [number, number] => [
	sheet.meta.rows.shownAt(Math.floor(key / 2048) * 64 + (i >> 3)),
	sheet.meta.cols.shownAt((key % 2048) * 8 + (i & 7)),
];
/** A cell as it shows in a sheet. */
export interface SheetCell {
	s: Sheet;
	r: number;
	c: number;
}
/** Cells as they show in a sheet. */
export interface Place {
	sheet: Sheet;
	area: Area;
}
