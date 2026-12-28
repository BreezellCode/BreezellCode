import type { Area } from '../engine/formula';
import type { Thing } from './sheet-things';
import type { TableStyle } from '../engine/table-look';
import type { Tile } from '../worker/sheet';
import type { Look } from '../engine/styles';

export interface Sheet {
	tab?: string;
	id: number;
	name: string;
	state: string;
	other: boolean;
	usedR: number;
	usedC: number;
}
export interface Overview {
	sheets: Sheet[];
	flat: boolean;
	functions: string[];
	marks: string | false;
	/** What a file in another format could not bring along. */ left: string[];
}
export interface View {
	id: number;
	usedR: number;
	usedC: number;
	baseW: number;
	baseH: number;
	cols: number[];
	rowAt: Int32Array;
	rowPx: Float32Array;
	merges: Area[];
	freeze: { r: number; c: number };
	filter?: { area: Area; on: number[] };
	things: Thing[];
	tables: { name: string; area: Area; head: boolean; foot: boolean; style?: TableStyle }[];
	tab?: string;
	bare?: boolean;
	guard?: { allow: string[]; pass?: boolean };
	/** First, last, depth and whether it is shut, of each group. */ groups?: { r: number[][]; c: number[][] };
	above?: boolean;
	breaks?: { rows: number[]; cols: number[] };
}
/** What the worker says of the active cell. */
export interface Info {
	text: string;
	/** The cells its formula fills, for one that fills several by itself. */ array?: Area & { spill?: boolean };
	note?: string;
	talk?: boolean;
	link?: string;
	kept?: boolean;
	digest?: number;
	valid?: { list: boolean; stop: boolean; tip?: { title?: string; text?: string } };
}
/** What a cell shows. */
export interface Shown {
	text: string;
	lookIndex: number;
	/** The kind of value in its lowest bits, marks above them. */ flags: number;
	extra?: Tile['x'][number];
}
/* bits of `flags` above the kind of value */
export const MARKED = 8;
export const HAS_NOTE = 16;
export const HAS_LINK = 32;
export const IS_OLD = 64;
export const HAS_LIST = 256;

/** How a cell looks that says nothing of its own. */
export const PLAIN_LOOK: Look = { font: 'Calibri', size: 11, fmt: 'General' };
