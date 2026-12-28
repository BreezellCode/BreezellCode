import type { Book } from './book';
import { Area, cellName, meets } from './formula';
import { blockKey, slotOf, KIND, SET } from './grid';
import type { SheetOp } from './ops';
import type { Filter, Prop, Sheet } from './sheet';
import { plainTest, rowFilter } from './sift';
import { compare, Err } from './values';
import { Problem } from '../core/problem';

type SortKeys = readonly { c: number; down?: boolean }[];

export function sortRows(book: Book, sheet: Sheet, area: Area, keys: SortKeys, hasHead: boolean): void {
	const body = {
		r1: area.r1 + (hasHead ? 1 : 0),
		c1: area.c1,
		r2: Math.min(area.r2, sheet.meta.usedR - 1),
		c2: Math.min(area.c2, sheet.meta.usedC - 1),
	};
	if (body.r2 - body.r1 + 1 < 2) {
		return;
	}
	if (sheet.meta.merges.some(merge => meets(merge, body))) {
		throw new Problem('mergedSort');
	}
	book.eachKept(sheet, body, (r, c) => {
		book.checkWritable(sheet, r, c);
		const array = book.arrayAt(sheet, r, c);
		if (array && (array.r1 !== array.r2 || array.c1 !== array.c2)) {
			throw new Problem('partOfArray', cellName(r, c));
		}
	});
	const order = sortedOrder(book, sheet, body, keys);
	if (order.every((from, to) => from === to)) {
		return;
	}
	for (let c = body.c1; c <= body.c2; c++) {
		reorderColumn(book, sheet, c, body.r1, order);
	}
	book.calculation.changed(sheet, body);
}
/** Which row of the area comes first, second and so on; empty cells are last whichever way it goes. */
function sortedOrder(book: Book, sheet: Sheet, body: Area, keys: SortKeys): number[] {
	const count = body.r2 - body.r1 + 1;
	const keyValues = keys.map(key => Array.from({ length: count }, (_, i) => book.value(sheet, body.r1 + i, key.c)));
	return Array.from({ length: count }, (_, i) => i).sort((a, b) => {
		for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
			const left = keyValues[keyIndex][a];
			const right = keyValues[keyIndex][b];
			if (left === null || right === null) {
				if (left !== right) {
					return left === null ? 1 : -1;
				}
				continue;
			}
			const difference =
				left instanceof Err || right instanceof Err
					? Number(left instanceof Err) - Number(right instanceof Err)
					: compare(left, right);
			if (difference) {
				return keys[keyIndex].down ? -difference : difference;
			}
		}
		return a - b;
	});
}
/** Puts the cells of a column from `firstRow` on in another order; formulas go with them as they are. */
function reorderColumn(book: Book, sheet: Sheet, c: number, firstRow: number, order: readonly number[]): void {
	const count = order.length;
	const kinds = new Uint8Array(count);
	const values = new Float64Array(count);
	const styles = new Uint16Array(count);
	const formulas = new Int32Array(count);
	const keptCol = sheet.meta.cols.keptAt(c);
	let hasContent = false;
	for (let i = 0; i < count; i++) {
		const keptRow = sheet.meta.rows.keptAt(firstRow + i);
		const block = sheet.blocks.get(blockKey(keptRow, keptCol));
		if (block) {
			const slot = slotOf(keptRow, keptCol);
			kinds[i] = block.kinds[slot];
			values[i] = block.values[slot];
			styles[i] = block.styles[slot];
			formulas[i] = block.formulas?.[slot] ?? 0;
			hasContent ||= !!(kinds[i] & KIND || styles[i]);
		}
	}
	if (!hasContent) {
		return;
	}
	for (let i = 0; i < count; i++) {
		const source = order[i];
		if (source === i) {
			continue;
		}
		const keptRow = sheet.meta.rows.keptAt(firstRow + i);
		const block = book.writable(sheet, keptRow, keptCol);
		const slot = slotOf(keptRow, keptCol);
		block.kinds[slot] = (kinds[source] & KIND) | SET;
		block.values[slot] = values[source];
		block.styles[slot] = styles[source];
		if (formulas[source]) {
			block.formulasToFill()[slot] = formulas[source];
			if (formulas[source] < 0) {
				book.startSpill(sheet, keptRow, keptCol);
			}
			book.calculation.noteUse(sheet, book.templateOf(formulas[source]), firstRow + i, c);
			book.calculation.queue(sheet, firstRow + i, c);
		} else if (block.formulas) {
			block.formulas[slot] = 0;
		}
	}
}

type FilterOp = Extract<SheetOp, { t: 'filter' }>;
/** Gives a sheet a filter or takes it away; with a column, says what that column lets through. */
export function filterRows(book: Book, op: FilterOp): void {
	const sheet = book.sheet(op.s);
	if (op.c === undefined) {
		placeFilter(book, sheet, op.area);
	} else {
		filterColumn(book, sheet, op.c, op);
	}
}
function placeFilter(book: Book, sheet: Sheet, area: Area | undefined): void {
	const old = sheet.meta.filter;
	const props = new Map(sheet.meta.rowProps);
	if (old && (old.by.size || old.tests?.size || old.kept?.size)) {
		hideRows(sheet, old.area, props, () => false);
	}
	const table = area && book.tables.find(x => x.s === sheet.id && meets(x.area, area));
	if (table && !table.head) {
		throw new Problem('noFilter');
	}
	book.meta(sheet, {
		filter: table
			? { area: { ...table.area, r2: table.area.r2 - (table.foot ? 1 : 0) }, by: new Map(), table: table.part }
			: area && { area, by: new Map() },
		rowProps: props,
	});
}
function filterColumn(book: Book, sheet: Sheet, col: number, { keep, test }: FilterOp): void {
	const old = sheet.meta.filter;
	if (!old) {
		throw new Problem('noFilter');
	}
	const by = new Map(old.by);
	const tests = new Map(old.tests);
	const kept = new Map(old.kept);
	const offset = col - old.area.c1;
	if (kept.size && !(kept.size === 1 && kept.has(offset))) {
		throw new Problem('filterKept');
	}
	kept.delete(offset);
	by.delete(offset);
	tests.delete(offset);
	if (test) {
		tests.set(offset, plainTest(book, test));
	} else if (keep) {
		by.set(offset, keep);
	}
	const props = new Map(sheet.meta.rowProps);
	const filter: Filter = { ...old, by, tests, kept };
	const passes = rowFilter(book, sheet, filter);
	hideRows(sheet, old.area, props, r => !passes(r));
	book.meta(sheet, { filter, rowProps: props });
	book.calculation.changed(sheet, { r1: old.area.r1, c1: old.area.c1, r2: old.area.r2, c2: old.area.c2 });
}
/** Hides and shows the rows under the headings of a filter's area. */
function hideRows(sheet: Sheet, area: Area, props: Map<number, Prop>, isHidden: (r: number) => boolean): void {
	for (let r = area.r1 + 1; r <= Math.min(area.r2, sheet.meta.usedR - 1); r++) {
		const keptRow = sheet.meta.rows.keptAt(r);
		const prop = props.get(keptRow);
		const hide = isHidden(r);
		if (!!prop?.hidden !== hide) {
			props.set(keptRow, { ...prop, hidden: hide || undefined });
		}
	}
}
