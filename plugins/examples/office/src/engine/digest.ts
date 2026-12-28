import type { Book } from './book';
import { absoluteArea, Area, cellArea, cellName, sheetPrefix } from './formula';
import { setNames } from './names';
import type { SheetOp } from './ops';
import type { Sheet } from './sheet';
import { Err, One } from './values';
import { textWidth } from '../charts/measure';
import { Problem } from '../core/problem';

/** A summary of a table made of formulas, so it follows its source. */
export interface Digest {
	readonly from: number;
	readonly area: Area;
	readonly rows: readonly number[];
	readonly cols: readonly number[];
	readonly vals: readonly Measure[];
	readonly words: { readonly total: string; readonly by: Record<string, string> };
}
interface Measure {
	readonly c: number;
	readonly f: 'sum' | 'count' | 'average' | 'min' | 'max';
}
interface DigestPlace {
	readonly id: number;
	readonly area: Area;
	readonly set: Digest;
}

const DIGEST = '_office.summary.';
const TOTAL_FUNCTIONS = { sum: 'SUM', average: 'AVERAGE', min: 'MIN', max: 'MAX', count: 'COUNTA' };
const CONDITIONAL_FUNCTIONS = { sum: 'SUMIFS', average: 'AVERAGEIFS', min: 'MINIFS', max: 'MAXIFS', count: 'COUNTIFS' };

const absolute = (r: number, c: number): string => absoluteArea(cellArea(r, c));
const rangeOf = (sheet: Sheet, area: Area): string =>
	`${sheetPrefix(sheet.name)}${absolute(area.r1, area.c1)}:${absolute(area.r2, area.c2)}`;

// --- the names they are kept in ---
/** The summaries people made here, kept in hidden names of the file. */
export const digests = (book: Book, sheet: Sheet): DigestPlace[] =>
	book.names.flatMap(named => {
		if (!named.name.startsWith(DIGEST) || named.scope !== sheet.id) {
			return [];
		}
		try {
			const match = /^((?:'(?:[^']|'')+'|[^'&!]+)![$A-Z\d:]+)&((?:'(?:[^']|'')+'|[^'&!]+)![$A-Z\d:]+)&"([\s\S]*)"$/.exec(named.text);
			const target = match && book.places(match[1])?.[0];
			const source = match && book.places(match[2])?.[0];
			const setting = JSON.parse(match![3].replace(/"&"/g, '').replace(/""/g, '"')) as Omit<Digest, 'from' | 'area'>;
			return target && source
				? [{ id: +named.name.slice(DIGEST.length), area: target.a, set: { ...setting, from: source.s.id, area: source.a } }]
				: [];
		} catch {
			return [];
		}
	});
function keep(book: Book, sheet: Sheet, id: number, target: Area, source: Sheet, area: Area, set: Digest): void {
	const { rows, cols, vals, words } = set;
	/* a text in a formula holds 255 signs, so there are several */
	const setting = JSON.stringify({ rows, cols, vals, words })
		.replace(/"/g, '""')
		.match(/(?:""|[^"]){1,240}/g)!
		.map(piece => `"${piece}"`)
		.join('&');
	const name = DIGEST + id;
	setNames(book, [
		...book.names.filter(named => named.name !== name || named.scope !== sheet.id),
		{ name, scope: sheet.id, text: `${rangeOf(sheet, target)}&${rangeOf(source, area)}&${setting}`, hidden: true },
	]);
}
const freeId = (book: Book, sheet: Sheet): number =>
	Math.max(
		0,
		...digests(book, sheet).map(d => d.id),
		...book.names.filter(named => named.name.startsWith(DIGEST)).map(named => +named.name.slice(DIGEST.length) || 0),
	) + 1;

// --- what they are made from ---
/** The source without the empty rows at its end. `follow`: with those that were added right below it since. */
function sourceArea(book: Book, source: Sheet, given: Area, follow: boolean): Area {
	const area = { ...given, r2: Math.min(given.r2, source.meta.usedR - 1) };
	const isFilled = (r: number) => {
		for (let c = area.c1; c <= area.c2; c++) {
			if (book.value(source, r, c) !== null) {
				return true;
			}
		}
		return false;
	};
	while (follow && area.r2 + 1 < source.meta.usedR && isFilled(area.r2 + 1)) {
		area.r2++;
	}
	return area;
}
/** Numbers before texts before nothing. */
const inOrder = (a: One, b: One): number =>
	a === null
		? 1
		: b === null
			? -1
			: typeof a === 'number' && typeof b === 'number'
				? a - b
				: typeof a === typeof b
					? String(a).localeCompare(String(b))
					: typeof a === 'number'
						? -1
						: 1;
/** What there is in these columns of the source, each combination once, in order. */
function keysOf(book: Book, source: Sheet, area: Area, keyCols: readonly number[]): One[][] {
	const seen = new Map<string, One[]>();
	if (keyCols.length) {
		for (let r = area.r1 + 1; r <= area.r2; r++) {
			const values = keyCols.map(c => {
				const value = book.value(source, r, c);
				return value instanceof Err ? value.code : value;
			});
			const key = values.map(x => (typeof x === 'string' ? x.toLowerCase() : `${typeof x}${x}`)).join('\u0001');
			if (!seen.has(key)) {
				seen.set(key, values);
				if (seen.size > 20000) {
					throw new Problem('tooMany');
				}
			}
		}
	}
	return [...seen.values()].sort((a, b) => {
		for (let i = 0; i < a.length; i++) {
			const difference = inOrder(a[i], b[i]);
			if (difference) {
				return difference;
			}
		}
		return 0;
	});
}

/** Makes a summary, or makes one anew from what its source holds now. */
export function doDigest(book: Book, sheet: Sheet, op: Extract<SheetOp, { t: 'digest' }>): void {
	const existing = 'id' in op ? digests(book, sheet).find(d => d.id === op.id) : undefined;
	if ('id' in op && !existing) {
		throw new Problem('noThing');
	}
	const set = 'id' in op ? existing!.set : op.set;
	const corner = 'id' in op ? { r: existing!.area.r1, c: existing!.area.c1 } : { r: op.r, c: op.c };
	const source = book.sheet(set.from);
	const area = sourceArea(book, source, set.area, !!existing);
	if (!set.vals.length || area.r2 <= area.r1) {
		throw new Problem('noChartData');
	}
	const id = 'id' in op ? op.id : freeId(book, sheet);
	const rowKeys = keysOf(book, source, area, set.rows);
	const colKeys = keysOf(book, source, area, set.cols);
	if (rowKeys.length * Math.max(1, colKeys.length) * set.vals.length > 300000 || colKeys.length * set.vals.length > 2000) {
		throw new Problem('tooMany');
	}
	const writer = new DigestWriter(book, sheet, source, area, set, corner, rowKeys, colKeys);
	if (existing) {
		book.do({ t: 'clear', s: sheet.id, areas: [existing.area], what: 'all' });
	} else {
		writer.checkFree();
	}
	writer.write();
	keep(book, sheet, id, writer.target, source, area, set);
}

/** Writes a summary's cells: headings, a line for each key with its formulas, and the totals. */
class DigestWriter {
	/** The cells it takes. */ readonly target: Area;
	/** Where the values begin; the headings are above and left of them. */ private readonly firstRow: number;
	private readonly firstCol: number;
	private readonly totalRow: number;
	/** The keys across, and the total of all. */ private readonly blockCount: number;
	private readonly hasValueTitles: boolean;
	constructor(
		private readonly book: Book,
		private readonly sheet: Sheet,
		private readonly source: Sheet,
		private readonly area: Area,
		private readonly set: Digest,
		corner: { r: number; c: number },
		private readonly rowKeys: readonly One[][],
		private readonly colKeys: readonly One[][],
	) {
		const { rows, cols, vals } = set;
		this.hasValueTitles = vals.length > 1 || !cols.length;
		this.firstRow = corner.r + cols.length + (this.hasValueTitles ? 1 : 0);
		this.firstCol = corner.c + Math.max(1, rows.length);
		this.totalRow = this.firstRow + rowKeys.length;
		this.blockCount = colKeys.length + 1;
		this.target = { r1: corner.r, c1: corner.c, r2: this.totalRow, c2: this.firstCol + this.blockCount * vals.length - 1 };
	}
	checkFree(): void {
		const { book, sheet, target } = this;
		const { usedR, usedC } = sheet.meta;
		for (let r = target.r1; r <= Math.min(target.r2, Math.max(0, usedR - 1)); r++) {
			for (let c = target.c1; c <= Math.min(target.c2, Math.max(0, usedC - 1)); c++) {
				if (book.value(sheet, r, c) !== null) {
					throw new Problem('notEmpty', cellName(r, c));
				}
			}
		}
	}
	write(): void {
		const { target, totalRow, rowKeys } = this;
		this.writeHeadings();
		rowKeys.forEach((key, i) => {
			const r = this.firstRow + i;
			key.forEach((value, j) => this.put(r, target.c1 + j, value ?? ''));
			this.writeLine(
				r,
				key.map((_, j) => `"="&${absolute(r, target.c1 + j).replace(/\$(\d+)$/, '$1')}`),
			);
		});
		this.put(totalRow, target.c1, this.set.words.total);
		this.writeLine(totalRow, []);
		this.dress();
		this.fitColumns();
	}

	// --- cells ---
	/** The column of a measure (from 0) under a key across (from 0; the last is the total). */
	private valueCol(block: number, measure: number): number {
		return this.firstCol + block * this.set.vals.length + measure;
	}
	private put(r: number, c: number, value: One): void {
		const { book } = this;
		const isMistaken = typeof value === 'string' && !value.startsWith('=') && book.read(value).v !== value;
		book.enter(this.sheet, r, c, isMistaken ? `'${value}` : value instanceof Err ? value.code : value);
	}
	private writeHeadings(): void {
		const { target, colKeys, firstRow } = this;
		const { rows, vals, words } = this.set;
		rows.forEach((c, i) => this.put(firstRow - 1, target.c1 + i, this.title(c)));
		colKeys.forEach((key, j) => key.forEach((value, i) => this.put(target.r1 + i, this.valueCol(j, 0), value ?? '')));
		if (colKeys.length) {
			this.put(target.r1, this.valueCol(colKeys.length, 0), words.total);
		}
		for (let j = 0; j < this.blockCount && this.hasValueTitles; j++) {
			vals.forEach((measure, k) =>
				this.put(
					firstRow - 1,
					this.valueCol(j, k),
					(words.by[measure.f] ?? `${measure.f} {0}`).replace('{0}', this.title(measure.c)),
				),
			);
		}
	}
	/** What a column of the source is called. */
	private title(c: number): string {
		return this.book.shown(this.source, this.area.r1, c) || cellName(0, c).slice(0, -1);
	}
	/** The formulas of one row; `keys`: what its rows of the source are to hold, as conditions. */
	private writeLine(r: number, keys: readonly string[]): void {
		const { target, colKeys } = this;
		const { rows, cols, vals } = this.set;
		const rowConditions = this.conditions(rows, keys);
		for (let j = 0; j < this.blockCount; j++) {
			const colConditions =
				j < colKeys.length
					? this.conditions(
							cols,
							cols.map((_, i) => `"="&${absolute(target.r1 + i, this.valueCol(j, 0))}`),
						)
					: [];
			vals.forEach((measure, k) =>
				this.book.enter(this.sheet, r, this.valueCol(j, k), this.valueFormula(measure, [...rowConditions, ...colConditions])),
			);
		}
	}
	private conditions(keyCols: readonly number[], keys: readonly string[]): string[] {
		return keyCols.flatMap((c, i) => (keys[i] ? [this.colRange(c), keys[i]] : []));
	}
	/** The rows of a column of the source, without its heading. */
	private colRange(c: number): string {
		return rangeOf(this.source, { r1: this.area.r1 + 1, c1: c, r2: this.area.r2, c2: c });
	}
	private valueFormula({ c, f }: Measure, conditions: readonly string[]): string {
		const values = this.colRange(c);
		return !conditions.length
			? `=${TOTAL_FUNCTIONS[f]}(${values})`
			: f === 'count'
				? `=COUNTIFS(${[...conditions, values, '"<>"'].join(',')})`
				: `=IFERROR(${CONDITIONAL_FUNCTIONS[f]}(${[values, ...conditions].join(',')}),"")`;
	}

	// --- looks ---
	/** Values look as in the source; headings and totals stand out. */
	private dress(): void {
		const { book, sheet, target, firstRow, totalRow } = this;
		const { rows, vals } = this.set;
		const look = (area: Area, patch: Extract<SheetOp, { t: 'look' }>['patch']) =>
			book.do({ t: 'look', s: sheet.id, areas: [area], patch });
		const formatOf = (c: number) => {
			const format = book.formatAt(this.source, this.area.r1 + 1, c);
			return format === 'General' ? undefined : format;
		};
		vals.forEach((measure, k) => {
			const format = measure.f === 'count' ? undefined : formatOf(measure.c);
			for (let j = 0; j < this.blockCount && format; j++) {
				const c = this.valueCol(j, k);
				look({ r1: firstRow, c1: c, r2: totalRow, c2: c }, { fmt: format });
			}
		});
		rows.forEach((sourceCol, i) => {
			const format = formatOf(sourceCol);
			if (format && this.rowKeys.length) {
				look({ r1: firstRow, c1: target.c1 + i, r2: totalRow - 1, c2: target.c1 + i }, { fmt: format });
			}
		});
		look({ ...target, r2: firstRow - 1 }, { bold: true, fill: '#DDEBF7' });
		look({ ...target, r1: totalRow }, { bold: true, top: { style: 'thin', color: '#5B9BD5' } });
	}
	/** Columns nobody gave a width get one that holds their texts. */
	private fitColumns(): void {
		const { book, sheet, target, firstRow, totalRow } = this;
		for (let c = target.c1; c <= target.c2; c++) {
			if (sheet.meta.colProps.get(sheet.meta.cols.keptAt(c))?.size !== undefined) {
				continue;
			}
			let widest = 0;
			for (let r = target.r1; r <= Math.min(totalRow, target.r1 + 500); r++) {
				widest = Math.max(widest, textWidth(book.shown(sheet, r, c), 14.7, r < firstRow || r === totalRow));
			}
			if (widest > 52) {
				book.do({ t: 'size', s: sheet.id, axis: 'c', from: c, to: c, px: Math.min(320, Math.ceil(widest) + 8) });
			}
		}
	}
}
