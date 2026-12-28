import type { Book } from './book';
import type { Change } from './calculation';
import { give, take } from './carry';
import { Area, meets, parseArea } from './formula';
import { dropTableName, freshName, renameTable, setTables } from './names';
import type { SheetOp } from './ops';
import type { Sheet, Table } from './sheet';
import type { TableStyle } from './table-look';
import { Problem } from '../core/problem';

export const PLAIN_STYLE: TableStyle = { name: 'TableStyleMedium2', rows: true, cols: false, first: false, last: false };

const isSameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
/** Whether a table (but `except`) or a name for cells is called so. */
const isTaken = (book: Book, name: string, except?: Table): boolean =>
	book.tables.some(table => table !== except && isSameName(table.name, name)) || book.names.some(named => isSameName(named.name, name));
/** Puts a table in the place of the one it was. */
const replaceTable = (book: Book, table: Table): void =>
	setTables(
		book,
		book.tables.map(other => (other.part === table.part ? table : other)),
	);

export function addTable(book: Book, sheet: Sheet, op: Extract<SheetOp, { t: 'table'; do: 'add' }>): void {
	let area: Area = {
		...op.area,
		r2: Math.max(Math.min(op.area.r2, Math.max(op.area.r1 + 1, sheet.meta.usedR - 1)), op.area.r1),
		c2: Math.min(op.area.c2, Math.max(op.area.c1, sheet.meta.usedC - 1)),
	};
	if (book.tables.some(table => table.s === sheet.id && meets(table.area, area)) || sheet.meta.merges.some(m => meets(m, area))) {
		throw new Problem('tableThere');
	}
	if (!op.head) {
		book.do({ t: 'insert', s: sheet.id, axis: 'r', at: area.r1, n: 1 });
		area = { ...area, r2: area.r2 + 1 };
	}
	if (area.r2 === area.r1) {
		area = { ...area, r2: area.r1 + 1 };
	}
	const cols: string[] = [];
	for (let c = area.c1; c <= area.c2; c++) {
		const heading = freshName(cols, (op.head ? book.shown(sheet, area.r1, c) : '') || `${op.words.column}${c - area.c1 + 1}`);
		cols.push(heading);
		if (book.value(sheet, area.r1, c) !== heading) {
			/* a heading is a text, also when it looks like a number or a formula */
			book.enter(sheet, area.r1, c, /^[=']/.test(heading) || book.read(heading).v !== heading ? `'${heading}` : heading);
		}
	}
	let number = 1;
	while (isTaken(book, `${op.words.table}${number}`)) {
		number++;
	}
	let id = 1;
	while (book.tables.some(table => table.part === `new:${id}`)) {
		id++;
	}
	const part = `new:${id}`;
	setTables(book, [
		...book.tables,
		{
			name: `${op.words.table}${number}`,
			part,
			s: sheet.id,
			area,
			head: true,
			foot: false,
			cols,
			ids: cols.map((_, i) => i + 1),
			style: { ...PLAIN_STYLE, ...op.style },
		},
	]);
	if (!sheet.meta.filter) {
		book.meta(sheet, { filter: { area, by: new Map(), table: part } });
	}
}

/** Changes a table or takes it away; its cells stay. */
export function changeTable(book: Book, op: Extract<SheetOp, { t: 'table'; do: 'set' | 'remove' }>): void {
	const table = book.tables.find(t => isSameName(t.name, op.name));
	if (!table) {
		throw new Problem('noTable', op.name);
	}
	const sheet = book.sheet(table.s);
	const hasFilter = sheet.meta.filter?.table === table.part;
	if (op.do === 'remove') {
		if (hasFilter) {
			book.do({ t: 'filter', s: sheet.id });
		}
		dropTableName(book, table);
		setTables(
			book,
			book.tables.filter(t => t !== table),
		);
		return;
	}
	let changed: Table = { ...table, ...(op.style ? { style: { ...PLAIN_STYLE, ...table.style, ...op.style } } : {}) };
	if (op.as && op.as !== table.name) {
		if (!/^[\p{L}_][\p{L}\p{N}_.]{0,254}$/u.test(op.as) || isTaken(book, op.as, table) || parseArea(op.as)) {
			throw new Problem('badName', op.as);
		}
		changed = { ...changed, name: op.as };
	}
	if (op.area) {
		changed = { ...changed, ...resized(book, sheet, table, op.area) };
	}
	if (op.foot !== undefined && op.foot !== table.foot) {
		changed = op.foot ? withTotals(book, sheet, changed, op.total ?? 'Total') : withoutTotals(book, sheet, changed);
	}
	replaceTable(book, changed);
	if (changed.name !== table.name) {
		renameTable(book, table.name, changed.name);
	}
	if (hasFilter) {
		book.meta(sheet, { filter: { ...sheet.meta.filter!, area: { ...changed.area, r2: changed.area.r2 - (changed.foot ? 1 : 0) } } });
	}
}
/** The columns of a table over other cells; those that are new get a heading. */
function resized(book: Book, sheet: Sheet, table: Table, area: Area): Pick<Table, 'area' | 'cols' | 'ids'> {
	if (area.r1 !== table.area.r1 || area.r2 <= area.r1) {
		throw new Problem('tableTop');
	}
	const cols: string[] = [];
	const ids: number[] = [];
	for (let c = area.c1; c <= area.c2; c++) {
		const i = c - table.area.c1;
		const existed = i >= 0 && i < table.cols.length;
		const heading = freshName(cols, existed ? table.cols[i] : book.shown(sheet, area.r1, c) || `Column${c - area.c1 + 1}`);
		cols.push(heading);
		ids.push(existed ? table.ids[i] : 0);
		if (table.head && book.value(sheet, area.r1, c) !== heading) {
			book.enter(sheet, area.r1, c, heading);
		}
	}
	return { area, cols, ids };
}
/** The table with a row below for its totals; the last column of numbers gets a sum. */
function withTotals(book: Book, sheet: Sheet, table: Table, label: string): Table {
	const totalRow = table.area.r2 + 1;
	const { c1, c2 } = table.area;
	let isFree = true;
	for (let c = c1; c <= c2; c++) {
		isFree &&= book.value(sheet, totalRow, c) === null;
	}
	if (!isFree) {
		book.do({ t: 'insert', s: sheet.id, axis: 'r', at: totalRow, n: 1 });
	}
	const changed: Table = { ...table, foot: true, area: { ...table.area, r2: totalRow } };
	replaceTable(book, changed);
	const lastCol = changed.cols.length - 1;
	book.enter(sheet, totalRow, c1, label);
	let sumCol = lastCol;
	for (let i = lastCol; i > 0; i--) {
		if (typeof book.value(sheet, totalRow - 1, c1 + i) === 'number') {
			sumCol = i;
			break;
		}
	}
	if (sumCol > 0) {
		const column = changed.cols[sumCol].replace(/['#[\]@]/g, "'$&");
		book.enter(sheet, totalRow, c1 + sumCol, `=SUBTOTAL(109,${changed.name}[${column}])`);
	}
	return changed;
}
function withoutTotals(book: Book, sheet: Sheet, table: Table): Table {
	const { area } = table;
	for (let c = area.c1; c <= area.c2; c++) {
		if (book.value(sheet, area.r2, c) !== null) {
			book.enter(sheet, area.r2, c, null);
		}
	}
	return { ...table, foot: false, area: { ...area, r2: area.r2 - 1 } };
}

/** Rows written right below a table belong to it, as in Office; its formula columns go on in them. */
export function growTables(book: Book, dirty: readonly Change[]): void {
	for (const table of [...book.tables]) {
		if (table.foot) {
			continue;
		}
		const sheet = book.sheet(table.s);
		const { area } = table;
		const firstRow = area.r2 + 1;
		const below = dirty.filter(d => d.sheet === sheet && d.area.r1 === firstRow);
		if (!below.some(d => d.area.c1 <= area.c2 && d.area.c2 >= area.c1)) {
			continue;
		}
		const lastRow = lastFilledRow(book, sheet, area, Math.max(...below.map(d => d.area.r2)));
		if (lastRow < firstRow) {
			continue;
		}
		const newRows = { ...area, r1: firstRow, r2: lastRow };
		if (book.tables.some(other => other !== table && other.s === table.s && meets(other.area, newRows))) {
			continue;
		}
		setTables(
			book,
			book.tables.map(t => (t === table ? { ...table, area: { ...area, r2: lastRow } } : t)),
		);
		if (sheet.meta.filter?.table === table.part) {
			book.meta(sheet, { filter: { ...sheet.meta.filter, area: { ...sheet.meta.filter.area, r2: lastRow } } });
		}
		continueColumns(book, sheet, area, lastRow);
	}
}
/** The last row right below the area, down to `deepest`, that has something in it; the area's own last row when there is none. */
function lastFilledRow(book: Book, sheet: Sheet, area: Area, deepest: number): number {
	const isFilled = (r: number) => {
		for (let c = area.c1; c <= area.c2; c++) {
			if (book.value(sheet, r, c) !== null || book.formula(sheet, r, c) !== undefined) {
				return true;
			}
		}
		return false;
	};
	let lastRow = area.r2;
	while (lastRow < Math.min(deepest, sheet.meta.usedR - 1) && isFilled(lastRow + 1)) {
		lastRow++;
	}
	return lastRow;
}
/** Formulas and looks of the area's last row go on down to `lastRow`. */
function continueColumns(book: Book, sheet: Sheet, area: Area, lastRow: number): void {
	for (let c = area.c1; c <= area.c2; c++) {
		const above = take(book, sheet, area.r2, c);
		for (let r = area.r2 + 1; r <= lastRow; r++) {
			if (book.value(sheet, r, c) === null && book.formula(sheet, r, c) === undefined && above.template && area.r2 > area.r1) {
				give(book, sheet, r, c, above);
			} else if (above.style && !book.styleAt(sheet, r, c)) {
				give(book, sheet, r, c, above, 'formats');
			}
		}
	}
}
