import type { Book } from '../engine/book';
import { digests } from '../engine/digest';
import { Area, MAX_COLS, MAX_ROWS } from '../engine/formula';
import type { SheetOp } from '../engine/ops';

export interface Place {
	s: number;
	area: Area;
	thing?: number;
	digest?: number;
	/** The cells people work in stay what they are. */ still?: boolean;
}
/** Where an edit is seen: what the page goes to after it, and after its undo. */
export function placeOf(book: Book, op: SheetOp): Place {
	const firstSheet = book.sheets[0].id;
	const oneCell = (row: number, col: number) => ({ r1: row, c1: col, r2: row, c2: col });
	switch (op.t) {
		case 'set': {
			const rows = op.cells.map(cell => cell.r);
			const cols = op.cells.map(cell => cell.c);
			const min = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
			const max = (values: number[]) => values.reduce((a, b) => Math.max(a, b), 0);
			return { s: op.s, area: op.cells.length ? { r1: min(rows), c1: min(cols), r2: max(rows), c2: max(cols) } : oneCell(0, 0) };
		}
		case 'paste':
			return {
				s: op.s,
				area: {
					r1: op.r,
					c1: op.c,
					r2: op.r + op.rows.length - 1,
					c2: op.c + Math.max(1, ...op.rows.map(row => row.length)) - 1,
				},
			};
		case 'copy':
			return {
				s: op.s,
				area: {
					r1: op.r,
					c1: op.c,
					r2: op.r + (op.area.r2 - op.area.r1 + 1) * (op.times?.r ?? 1) - 1,
					c2: op.c + (op.area.c2 - op.area.c1 + 1) * (op.times?.c ?? 1) - 1,
				},
			};
		case 'fill':
			return { s: op.s, area: op.to };
		case 'clear':
		case 'look':
			return { s: op.s, area: op.areas[0] ?? oneCell(0, 0) };
		case 'sort':
		case 'merge':
			return { s: op.s, area: op.area };
		case 'insert':
		case 'delete':
			return {
				s: op.s,
				area:
					op.axis === 'r'
						? { r1: op.at, c1: 0, r2: op.at + Math.max(1, op.t === 'insert' ? op.n : 1) - 1, c2: MAX_COLS - 1 }
						: { r1: 0, c1: op.at, r2: MAX_ROWS - 1, c2: op.at + Math.max(1, op.t === 'insert' ? op.n : 1) - 1 },
			};
		case 'filter':
			return { s: op.s, area: op.area ?? oneCell(0, 0) };
		case 'size':
		case 'freeze':
			return { s: op.s, area: oneCell(0, 0), still: true };
		case 'sheet':
			return { s: op.do === 'remove' ? firstSheet : (op.s ?? firstSheet), area: oneCell(0, 0) };
		case 'replace':
			return { s: op.s ?? firstSheet, area: op.area ?? oneCell(0, 0) };
		case 'thing':
		case 'chart': {
			const list = book.sheet(op.s).meta.things;
			const thing = list.find(
				candidate =>
					candidate.id ===
					((op.t === 'chart' ? op.id : op.do === 'picture' || op.do === 'copy' ? undefined : op.id) ??
						list.reduce((highest, other) => Math.max(highest, other.id), 0)),
			);
			return { s: op.s, area: oneCell(thing?.from.r ?? 0, thing?.from.c ?? 0), thing: thing?.id };
		}
		case 'note':
			return { s: op.s, area: oneCell(op.r, op.c) };
		case 'link':
		case 'dedupe':
		case 'split':
			return { s: op.s, area: op.area };
		case 'flip':
			return { s: op.s, area: { r1: op.r, c1: op.c, r2: op.r + op.area.c2 - op.area.c1, c2: op.c + op.area.r2 - op.area.r1 } };
		case 'rule':
			return { s: op.s, area: ((op.do === 'add' || op.do === 'set') && op.rule.areas[0]) || oneCell(0, 0), still: true };
		case 'valid':
			return { s: op.s, area: op.areas[0] ?? oneCell(0, 0) };
		case 'table': {
			const table = book.tables.find(candidate =>
				op.do === 'add'
					? candidate.s === op.s && candidate.area.r1 >= op.area.r1 && candidate.area.c1 === op.area.c1
					: candidate.name === ((op.do === 'set' && op.as) || (op as { name: string }).name),
			);
			return table
				? { s: table.s, area: table.area, still: true }
				: { s: op.do === 'add' ? op.s : firstSheet, area: oneCell(0, 0), still: true };
		}
		case 'digest': {
			const found = digests(book, book.sheet(op.s));
			const digest =
				'id' in op
					? found.find(candidate => candidate.id === op.id)
					: found.find(candidate => candidate.area.r1 === op.r && candidate.area.c1 === op.c);
			return { s: op.s, area: digest?.area ?? oneCell(0, 0), digest: digest?.id };
		}
		case 'group':
			return {
				s: op.s,
				area:
					op.axis === 'r'
						? { r1: op.from, c1: 0, r2: op.to, c2: MAX_COLS - 1 }
						: { r1: 0, c1: op.from, r2: MAX_ROWS - 1, c2: op.to },
			};
		case 'name':
			return { s: firstSheet, area: oneCell(0, 0), still: true };
		case 'fold':
		case 'level':
		case 'tab':
		case 'lines':
		case 'guard':
		case 'page':
			return { s: op.s, area: oneCell(0, 0), still: true };
		case 'many':
			return op.ops.length ? placeOf(book, op.ops[0]) : { s: firstSheet, area: oneCell(0, 0) };
	}
}
