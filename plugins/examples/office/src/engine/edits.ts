import type { Book } from './book';
import { copyCells, fill } from './carry';
import { Area, MAX_COLS, MAX_ROWS, meets } from './formula';
import { shiftLines } from './lines';
import { doMark } from './marks';
import { needs } from './guard';
import { doMore, isMore } from './more';
import type { SheetOp } from './ops';
import { filterRows, sortRows } from './order';
import { doPage } from './page';
import { dressedRuns, Runs, splicedRuns } from './rich';
import type { Sheet } from './sheet';
import { editSheets } from './sheet-list';
import type { LookPatch } from './styles';
import { doThing } from './things';
import { Problem } from '../core/problem';

type Op<T extends SheetOp['t']> = Extract<SheetOp, { t: T }>;

/** Does one edit; what it changes is noted in the open step of the book. */
export function doEdit(book: Book, op: SheetOp): void {
	const guard = 's' in op && op.s !== undefined ? book.sheets.find(sheet => sheet.id === op.s)?.meta.guard : undefined;
	if (guard) {
		const permission = needs(op);
		if (permission && !guard.allow.includes(permission)) {
			throw new Problem('sheetLocked', book.sheetName((op as { s: number }).s));
		}
	}
	if (isMore(op)) {
		doMore(book, op);
		return;
	}
	book.lang = 'lang' in op ? op.lang : undefined;
	switch (op.t) {
		case 'many':
			for (const part of op.ops) {
				book.do(part);
			}
			return;
		case 'set': {
			const sheet = book.sheet(op.s);
			for (const cell of op.cells) {
				book.enter(sheet, cell.r, cell.c, cell.v);
			}
			return;
		}
		case 'paste':
			paste(book, op);
			return;
		case 'clear':
			clearCells(book, op);
			return;
		case 'look':
			setLook(book, op);
			return;
		case 'fill':
			fill(book, book.sheet(op.s), op.from, op.to, !!op.copy);
			return;
		case 'copy':
			copyCells(book, op);
			return;
		case 'insert':
		case 'delete':
			shiftLines(book, book.sheet(op.s), op.axis, op.at, op.t === 'insert' ? op.n : -op.n);
			return;
		case 'sort':
			sortRows(book, book.sheet(op.s), op.area, op.keys, !!op.head);
			return;
		case 'filter':
			filterRows(book, op);
			return;
		case 'size':
			setSizes(book, op);
			return;
		case 'freeze':
			book.meta(book.sheet(op.s), { freeze: { r: op.r, c: op.c } });
			return;
		case 'merge':
			mergeCells(book, op);
			return;
		case 'sheet':
			editSheets(book, op);
			return;
		case 'thing':
		case 'chart':
			doThing(book, op);
			return;
		case 'rule':
		case 'valid':
			doMark(book, op);
			return;
		case 'page':
			doPage(book, op);
			return;
		case 'replace':
			replaceText(book, op);
	}
}
function paste(book: Book, op: Op<'paste'>): void {
	const sheet = book.sheet(op.s);
	const width = Math.max(...op.rows.map(row => row.length));
	const whole = { r1: op.r, c1: op.c, r2: op.r + op.rows.length - 1, c2: op.c + width - 1 };
	op.rows.forEach((row, i) => row.forEach((value, j) => book.enter(sheet, op.r + i, op.c + j, value, whole)));
}
function clearCells(book: Book, op: Op<'clear'>): void {
	const sheet = book.sheet(op.s);
	for (const area of op.areas) {
		book.eachKept(sheet, area, (r, c) => {
			if (op.what !== 'formats') {
				book.checkWritable(sheet, r, c, area);
				book.clearCell(sheet, r, c);
			}
			if (op.what !== 'values') {
				const [block, i] = book.writableCell(sheet, r, c);
				block.styles[i] = 0;
				if (book.runsAt(sheet, r, c)) {
					book.putRuns(sheet, r, c, undefined);
				}
			}
		});
		book.calculation.changed(sheet, area);
	}
}
function setSizes(book: Book, op: Op<'size'>): void {
	const sheet = book.sheet(op.s);
	const key = op.axis === 'r' ? 'rowProps' : 'colProps';
	const axis = op.axis === 'r' ? sheet.meta.rows : sheet.meta.cols;
	const props = new Map(sheet.meta[key]);
	for (let i = op.from; i <= op.to; i++) {
		const keptIndex = axis.keptAt(i);
		props.set(keptIndex, {
			...props.get(keptIndex),
			...(op.px !== undefined ? { size: op.px ?? undefined } : {}),
			...(op.hidden !== undefined ? { hidden: op.hidden || undefined } : {}),
		});
	}
	book.meta(sheet, { [key]: props });
}
/** Makes one cell of an area, which keeps what its first cell holds, or makes cells of it again. */
function mergeCells(book: Book, op: Op<'merge'>): void {
	const sheet = book.sheet(op.s);
	const { area } = op;
	const merges = sheet.meta.merges.filter(merge => !meets(merge, area));
	if (op.on && (area.r1 !== area.r2 || area.c1 !== area.c2)) {
		merges.push(area);
		book.eachKept(sheet, area, (r, c) => {
			if ((r !== area.r1 || c !== area.c1) && book.value(sheet, r, c) !== null) {
				book.checkWritable(sheet, r, c);
				book.putCell(sheet, r, c, null);
			}
		});
		book.calculation.changed(sheet, area);
	}
	book.meta(sheet, { merges });
	if (!op.on) {
		book.calculation.changed(sheet, area);
	}
}
/** Finds and replaces in what cells were given, not in what they show. */
function replaceText(book: Book, op: Op<'replace'>): void {
	const { find } = op;
	if (!find) {
		return;
	}
	const pattern = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), op.match ? 'g' : 'gi');
	const isWhole = (text: string) => (op.match ? text === find : text.toLowerCase() === find.toLowerCase());
	for (const sheet of op.s === undefined ? book.sheets : [book.sheet(op.s)]) {
		const hits: [r: number, c: number, text: string, runs?: Runs][] = [];
		book.eachKept(sheet, op.area ?? { r1: 0, c1: 0, r2: sheet.meta.usedR - 1, c2: sheet.meta.usedC - 1 }, (r, c) => {
			const text = book.input(sheet, r, c);
			if (!text || book.keeps(sheet, r, c)) {
				return;
			}
			if (op.whole) {
				if (isWhole(text)) {
					hits.push([r, c, op.put]);
				}
			} else {
				const replaced = text.replace(pattern, () => op.put);
				if (replaced !== text) {
					hits.push([r, c, replaced, replacedRuns(book, sheet, r, c, text, pattern, op.put.length)]);
				}
			}
		});
		for (const [r, c, text, runs] of hits) {
			book.enter(sheet, r, c, text, undefined, runs);
		}
	}
}
/** The looks inside a text after each hit gave way to so many letters. */
function replacedRuns(book: Book, sheet: Sheet, r: number, c: number, text: string, pattern: RegExp, added: number): Runs | undefined {
	let runs = book.runsAt(sheet, r, c);
	if (!runs) {
		return undefined;
	}
	/* a mark before it says that it is text */
	const lead = text.length - (book.value(sheet, r, c) as string).length;
	for (const hit of [...text.matchAll(pattern)].reverse()) {
		runs = runs && hit.index >= lead ? splicedRuns(runs, hit.index - lead, hit[0].length, added) : runs;
	}
	return runs;
}

function setLook(book: Book, op: Op<'look'>): void {
	const sheet = book.sheet(op.s);
	for (const area of op.areas) {
		const styleWith = (style: number, r: number, c: number) =>
			book.styles.with(style, op.edges ? { ...op.patch, ...edgesOf(op, area, r, c) } : op.patch);
		const applyTo = (r: number, c: number) => {
			const oldStyle = book.styleAt(sheet, r, c);
			const newStyle = styleWith(oldStyle, r, c);
			const found = book.block(sheet, r, c);
			if (newStyle !== oldStyle || (!found?.[0].styles[found[1]] && newStyle)) {
				const [block, i] = book.writableCell(sheet, r, c);
				block.styles[i] = newStyle;
			}
			const runs = book.runsAt(sheet, r, c);
			const newRuns = runs && dressedRuns(runs, book.styles.looks[newStyle], op.patch);
			if (newRuns !== runs) {
				book.putRuns(sheet, r, c, newRuns);
			}
		};
		const isWholeColumns = area.r1 === 0 && area.r2 >= MAX_ROWS - 1;
		const isWholeRows = area.c1 === 0 && area.c2 >= MAX_COLS - 1;
		if (isWholeColumns || isWholeRows) {
			setLineLook(book, sheet, area, isWholeColumns, style => styleWith(style, -1, -1), applyTo);
			continue;
		}
		if ((area.r2 - area.r1 + 1) * (area.c2 - area.c1 + 1) > 5e6) {
			throw new Problem('tooMany');
		}
		for (let r = area.r1; r <= area.r2; r++) {
			for (let c = area.c1; c <= area.c2; c++) {
				applyTo(r, c);
			}
		}
		book.growUsed(sheet, area.r2, area.c2);
	}
}
/** A look for whole rows or columns is kept with them, and given to the cells that have one of their own. */
function setLineLook(
	book: Book,
	sheet: Sheet,
	area: Area,
	isColumns: boolean,
	styleWith: (style: number) => number,
	applyTo: (r: number, c: number) => void,
): void {
	const key = isColumns ? 'colProps' : 'rowProps';
	const axis = isColumns ? sheet.meta.cols : sheet.meta.rows;
	const [first, last] = isColumns ? [area.c1, area.c2] : [area.r1, area.r2];
	const props = new Map(sheet.meta[key]);
	for (let i = first; i <= Math.min(last, first + 20000); i++) {
		const keptIndex = axis.keptAt(i);
		const oldProp = props.get(keptIndex) ?? {};
		props.set(keptIndex, { ...oldProp, style: styleWith(oldProp.style ?? 0) });
	}
	const cells: [number, number][] = [];
	book.eachKept(sheet, area, (r, c) => {
		cells.push([r, c]);
	});
	cells.forEach(([r, c]) => applyTo(r, c));
	book.meta(sheet, { [key]: props });
}
/** The lines around the cell at r,c when the area is given edges. */
function edgesOf(op: Op<'look'>, area: Area, r: number, c: number): LookPatch {
	const line = op.line === undefined ? { style: 'thin' } : op.line;
	switch (op.edges) {
		case 'none':
			return { left: null, right: null, top: null, bottom: null };
		case 'all':
			return { left: line, right: line, top: line, bottom: line };
		case 'bottom':
			return r === area.r2 ? { bottom: line } : {};
		case 'top':
			return r === area.r1 ? { top: line } : {};
		case 'left':
			return c === area.c1 ? { left: line } : {};
		case 'right':
			return c === area.c2 ? { right: line } : {};
		case 'inner':
			return {
				...(r > area.r1 ? { top: line } : {}),
				...(r < area.r2 ? { bottom: line } : {}),
				...(c > area.c1 ? { left: line } : {}),
				...(c < area.c2 ? { right: line } : {}),
			};
		default:
			return {
				...(r === area.r1 ? { top: line } : {}),
				...(r === area.r2 ? { bottom: line } : {}),
				...(c === area.c1 ? { left: line } : {}),
				...(c === area.c2 ? { right: line } : {}),
			};
	}
}
