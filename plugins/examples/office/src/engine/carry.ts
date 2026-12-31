import type { Book } from './book';
import { Area, areaOf, covers, meets, refTo, Template } from './formula';
import { KIND, MEMBER, richValueOf, T_STR } from './grid';
import type { SheetOp } from './ops';
import type { Sheet } from './sheet';
import { isDateFormat } from './styles';
import { One } from './values';
import { Problem } from '../core/problem';

/** A cell as it is carried to another place. */
export interface Taken {
	value: One;
	template: Template | undefined;
	style: number;
	/** The number of its text, or of the mark that makes it more than an error. */ text?: number;
	/** Its formula may fill more cells. */ spill?: boolean;
}
export function take(book: Book, sheet: Sheet, r: number, c: number): Taken {
	const found = book.block(sheet, r, c);
	const formulaId = found?.[0].formulas?.[found[1]] ?? 0;
	return {
		text:
			found && ((found[0].kinds[found[1]] & KIND) === T_STR || richValueOf(found[0], found[1]) !== undefined)
				? found[0].values[found[1]]
				: undefined,
		value: found ? book.decode(found[0], found[1]) : null,
		template: formulaId && formulaId !== MEMBER ? book.templateOf(formulaId) : undefined,
		...(formulaId < 0 && formulaId !== MEMBER ? { spill: true } : {}),
		style: book.styleAt(sheet, r, c),
	};
}
export function give(book: Book, sheet: Sheet, r: number, c: number, taken: Taken, what?: 'values' | 'formats' | 'formulas'): void {
	if (what === 'formats') {
		const [block, i] = book.writableCell(sheet, r, c);
		block.styles[i] = taken.style;
		if (book.runsAt(sheet, r, c)) {
			book.putRuns(sheet, r, c, undefined);
		}
		book.growUsed(sheet, r, c);
		return;
	}
	book.checkWritable(sheet, r, c);
	book.putCell(
		sheet,
		r,
		c,
		taken.value,
		what === 'values' ? undefined : taken.template,
		what === 'values' || what === 'formulas' ? undefined : taken.style,
		/* only the value: a text without the looks inside it */
		what && taken.text !== undefined && book.rich.has(taken.text) ? undefined : taken.text,
		taken.spill,
	);
	if (taken.template && what !== 'values') {
		book.calculation.queue(sheet, r, c);
	}
}
type CopyOp = Extract<SheetOp, { t: 'copy' }>;
/** The area without the rows and columns after the last ones in use. */
const usedPart = (sheet: Sheet, area: Area): Area => ({
	...area,
	r2: Math.min(area.r2, Math.max(sheet.meta.usedR - 1, area.r1)),
	c2: Math.min(area.c2, Math.max(sheet.meta.usedC - 1, area.c1)),
});
const offsetArea = (area: Area, rowOffset: number, colOffset: number): Area => ({
	r1: area.r1 + rowOffset,
	c1: area.c1 + colOffset,
	r2: area.r2 + rowOffset,
	c2: area.c2 + colOffset,
});
export function copyCells(book: Book, op: CopyOp): void {
	const from = book.sheet(op.from);
	const to = book.sheet(op.s);
	const area = usedPart(from, op.area);
	const height = area.r2 - area.r1 + 1;
	const width = area.c2 - area.c1 + 1;
	const times = op.times ?? { r: 1, c: 1 };
	if (height * width * times.r * times.c > 5e6) {
		throw new Problem('tooMany');
	}
	const taken = takeArea(book, from, area, op.what === 'values');
	const merges = from.meta.merges.filter(merge => covers(area, merge));
	if (op.cut) {
		cutCells(book, op, area, taken);
		if (merges.length) {
			book.meta(from, { merges: from.meta.merges.filter(merge => !merges.includes(merge)) });
		}
	}
	for (let i = 0; i < height * times.r; i++) {
		for (let j = 0; j < width * times.c; j++) {
			give(book, to, op.r + i, op.c + j, taken[i % height][j % width], op.what);
		}
	}
	const rowOffset = op.r - area.r1;
	const colOffset = op.c - area.c1;
	if (op.cut) {
		followMoved(book, (sheetId, place) =>
			sheetId === from.id && covers(area, place) ? { s: to.id, a: offsetArea(place, rowOffset, colOffset) } : undefined,
		);
	}
	const target = { r1: op.r, c1: op.c, r2: op.r + height * times.r - 1, c2: op.c + width * times.c - 1 };
	if (op.what !== 'values') {
		const added: Area[] = [];
		for (let i = 0; i < times.r; i++) {
			for (let j = 0; j < times.c; j++) {
				for (const merge of merges) {
					added.push(offsetArea(merge, rowOffset + i * height, colOffset + j * width));
				}
			}
		}
		if (added.length || to.meta.merges.some(merge => meets(merge, target))) {
			book.meta(to, { merges: [...to.meta.merges.filter(merge => !meets(merge, target)), ...added] });
		}
	}
	book.calculation.changed(to, target);
}
/** The cells of an area by row and column; what a formula in it fills again is not carried itself. */
function takeArea(book: Book, sheet: Sheet, area: Area, onlyValues: boolean): Taken[][] {
	return Array.from({ length: area.r2 - area.r1 + 1 }, (_, i) =>
		Array.from({ length: area.c2 - area.c1 + 1 }, (_, j) => {
			const cell = take(book, sheet, area.r1 + i, area.c1 + j);
			const array = onlyValues ? undefined : book.arrayAt(sheet, area.r1 + i, area.c1 + j);
			return array?.spill && !cell.template && array.r1 >= area.r1 && array.c1 >= area.c1
				? { ...cell, value: null, text: undefined }
				: cell;
		}),
	);
}
/** Empties cells that are cut, and writes their formulas so that they take from the same cells at their new places. */
function cutCells(book: Book, op: CopyOp, area: Area, taken: readonly Taken[][]): void {
	const from = book.sheet(op.from);
	book.eachKept(from, area, (r, c) => {
		book.checkWritable(from, r, c);
	});
	taken.forEach((cells, i) => {
		cells.forEach((cell, j) => {
			const r = area.r1 + i;
			const c = area.c1 + j;
			if (cell.template) {
				cell.template = book.templates.moved(cell.template, from.id, r, c, op.r + i, op.c + j, (_, place) => place);
				if (op.from !== op.s && cell.template.refs.some(ref => ref.sheet === undefined)) {
					cell.template = book.templates.intern(
						cell.template.tokens.map(token =>
							token.t === 'ref' && token.ref.sheet === undefined
								? { ...token, ref: { ...token.ref, sheet: from.id } }
								: token,
						),
					);
				}
			}
			book.putCell(from, r, c, null, undefined, 0);
		});
	});
	book.calculation.changed(from, area);
}
/** After cells were moved: formulas that name them name their new places. */
function followMoved(book: Book, to: (s: number, a: Area) => { s: number; a: Area } | undefined): void {
	book.rewriteFormulas((token, sheet, r, c) => {
		if (token.t !== 'ref') {
			return token;
		}
		const { ref } = token;
		const area = areaOf(ref, r, c);
		const target = area && to(ref.sheet ?? sheet.id, area);
		if (!target) {
			return token;
		}
		const sheetId = target.s === sheet.id && ref.sheet === undefined ? undefined : target.s;
		return { ...token, ref: { ...refTo(ref, target.a, r, c), sheet: sheetId } };
	});
}
/** Copies cells with their rows and columns turned about. */
export function flip(book: Book, op: Extract<SheetOp, { t: 'flip' }>): void {
	const from = book.sheet(op.from);
	const to = book.sheet(op.s);
	const area = usedPart(from, op.area);
	const height = area.r2 - area.r1 + 1;
	const width = area.c2 - area.c1 + 1;
	if (height * width > 1e6) {
		throw new Problem('tooMany');
	}
	const taken = Array.from({ length: height }, (_, i) =>
		Array.from({ length: width }, (_, j) => take(book, from, area.r1 + i, area.c1 + j)),
	);
	for (let i = 0; i < height; i++) {
		for (let j = 0; j < width; j++) {
			const cell = taken[i][j];
			const r = op.r + j;
			const c = op.c + i;
			const isTurned = cell.template && op.what !== 'values';
			give(
				book,
				to,
				r,
				c,
				isTurned ? { ...cell, template: turned(book, cell.template!, area.r1 + i, area.c1 + j, r, c, area) } : cell,
				op.what,
			);
		}
	}
	book.calculation.changed(to, { r1: op.r, c1: op.c, r2: op.r + width - 1, c2: op.c + height - 1 });
}
/** A formula of a block that is turned over its corner: places in the block turn with it. */
function turned(book: Book, template: Template, r: number, c: number, newRow: number, newCol: number, area: Area): Template {
	return book.templates.intern(
		template.tokens.map(token => {
			if (token.t !== 'ref' || token.ref.gone) {
				return token;
			}
			const { ref } = token;
			const place = areaOf(ref, r, c);
			if (!place) {
				return token;
			}
			if (ref.sheet === undefined && covers(area, place)) {
				const firstRow = newRow - (c - area.c1);
				const firstCol = newCol - (r - area.r1);
				const target = {
					r1: firstRow + (place.c1 - area.c1),
					c1: firstCol + (place.r1 - area.r1),
					r2: firstRow + (place.c2 - area.c1),
					c2: firstCol + (place.r2 - area.r1),
				};
				return { ...token, ref: refTo(ref, target, newRow, newCol) };
			}
			return {
				...token,
				ref: {
					...ref,
					r1: ref.R1 ? place.r1 : ref.r1,
					r2: ref.R2 ? place.r2 : ref.r2,
					c1: ref.C1 ? place.c1 : ref.c1,
					c2: ref.C2 ? place.c2 : ref.c2,
				},
			};
		}),
	);
}
/** Fills on from the cells at one end of an area, as a series unless they are only copied. */
export function fill(book: Book, sheet: Sheet, from: Area, to: Area, isCopy: boolean): void {
	const isDown = to.c1 === from.c1 && to.c2 === from.c2;
	const lines = isDown ? from.c2 - from.c1 + 1 : from.r2 - from.r1 + 1;
	const length = isDown ? from.r2 - from.r1 + 1 : from.c2 - from.c1 + 1;
	const isBackward = isDown ? to.r1 < from.r1 : to.c1 < from.c1;
	const total = isDown ? to.r2 - to.r1 + 1 : to.c2 - to.c1 + 1;
	const cellAt = (line: number, i: number): [number, number] => (isDown ? [from.r1 + i, from.c1 + line] : [from.r1 + line, from.c1 + i]);
	if (total * lines > 5e6) {
		throw new Problem('tooMany');
	}
	for (let line = 0; line < lines; line++) {
		const source = Array.from({ length }, (_, i) => take(book, sheet, ...cellAt(line, i)));
		const seriesValue = isCopy ? undefined : seriesOf(book, source);
		for (let k = 0; k < total - length; k++) {
			const i = isBackward ? -1 - k : length + k;
			const cell = source[((i % length) + length) % length];
			const value = seriesValue ? seriesValue(i) : cell.value;
			give(book, sheet, ...cellAt(line, i), {
				value,
				text: value === cell.value ? cell.text : book.retypedText(cell.text, value),
				template: cell.template,
				style: cell.style,
				spill: cell.spill,
			});
		}
	}
	book.calculation.changed(sheet, to);
}
/** The value at a place of the series that cells begin: numbers in even steps, days, or texts that end with a number. */
function seriesOf(book: Book, source: readonly Taken[]): ((i: number) => One) | undefined {
	const { length } = source;
	const numbers = source.map(cell => (!cell.template && typeof cell.value === 'number' ? cell.value : undefined));
	const allNumbers = numbers.every(n => n !== undefined);
	const isDate = allNumbers && isDateFormat(book.styles.looks[source[0].style]?.fmt ?? '');
	const endings = source.map(cell =>
		!cell.template && typeof cell.value === 'string' ? /^([\s\S]*?)(\d{1,15})$/.exec(cell.value) : null,
	);
	const isNumberedText = !allNumbers && endings.every(ending => ending && ending[1] === endings[0]![1]);
	const series = allNumbers ? (numbers as number[]) : isNumberedText ? endings.map(ending => +ending![2]) : [];
	if (!series.length) {
		return undefined;
	}
	let step = isDate || isNumberedText ? 1 : 0;
	let first = series[0];
	if (length > 1) {
		const meanIndex = (length - 1) / 2;
		const mean = series.reduce((sum, n) => sum + n, 0) / length;
		step =
			series.reduce((sum, n, i) => sum + (i - meanIndex) * (n - mean), 0) /
			series.reduce((sum, _, i) => sum + (i - meanIndex) ** 2, 0);
		first = mean - step * meanIndex;
	}
	if (!step) {
		return undefined;
	}
	return i => {
		const next = +(first + step * i).toPrecision(15);
		if (allNumbers) {
			return next;
		}
		const digits = endings[((i % length) + length) % length]![2].length;
		return `${endings[0]![1]}${String(Math.abs(next)).padStart(digits, '0')}`;
	};
}
