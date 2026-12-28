import type { Area } from './formula';
import type { MarkOp } from './marks';
import type { MoreOp } from './more';
import type { PageOp } from './page';
import type { Test } from './sift';
import type { Edge, LookPatch } from './styles';
import type { ThingOp } from './things';

export type SheetOp =
	| {
			t: 'set';
			s: number;
			cells: readonly { r: number; c: number; v: string | number | boolean | null }[];
			/** The language typed dates are in. */ lang?: string;
	  }
	| { t: 'fill'; s: number; from: Area; to: Area; copy?: boolean }
	| { t: 'paste'; s: number; r: number; c: number; rows: readonly (readonly (string | number | boolean | null)[])[]; lang?: string }
	| {
			t: 'copy';
			from: number;
			area: Area;
			s: number;
			r: number;
			c: number;
			cut?: boolean;
			what?: 'values' | 'formats' | 'formulas';
			times?: { r: number; c: number };
	  }
	| { t: 'clear'; s: number; areas: readonly Area[]; what: 'values' | 'formats' | 'all' }
	| {
			t: 'look';
			s: number;
			areas: readonly Area[];
			patch: LookPatch;
			edges?: 'all' | 'outer' | 'inner' | 'none' | 'bottom' | 'top' | 'left' | 'right';
			/** The line for the edges; null takes it away. */ line?: Edge | null;
	  }
	| { t: 'insert' | 'delete'; s: number; axis: 'r' | 'c'; at: number; n: number }
	| { t: 'sort'; s: number; area: Area; keys: readonly { c: number; down?: boolean }[]; head?: boolean }
	| { t: 'filter'; s: number; area?: Area; c?: number; keep?: readonly string[] | null; test?: Test; lang?: string }
	| { t: 'size'; s: number; axis: 'r' | 'c'; from: number; to: number; px?: number | null; hidden?: boolean }
	| { t: 'freeze'; s: number; r: number; c: number }
	| { t: 'merge'; s: number; area: Area; on: boolean }
	| { t: 'sheet'; do: 'add' | 'remove' | 'rename' | 'move' | 'copy' | 'show' | 'hide'; s?: number; name?: string; at?: number }
	| { t: 'replace'; s?: number; area?: Area; find: string; put: string; match?: boolean; whole?: boolean }
	| { t: 'many'; ops: readonly SheetOp[]; label?: string }
	| ThingOp
	| MarkOp
	| MoreOp
	| PageOp;
