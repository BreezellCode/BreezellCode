export const MAX_ROWS = 1048576;
export const MAX_COLS = 16384;
const LETTERS: string[] = [];
export function colName(c: number): string {
	return (LETTERS[c] ??= (c >= 26 ? colName(Math.floor(c / 26) - 1) : '') + String.fromCharCode(65 + (c % 26)));
}
export function colIndex(name: string): number {
	let index = 0;
	for (let i = 0; i < name.length; i++) {
		index = index * 26 + (name.charCodeAt(i) & 31);
	}
	return index - 1;
}
export const cellName = (r: number, c: number): string => colName(c) + (r + 1);
/** Cells from r1,c1 to r2,c2, both ends in it, counted from 0. */
export interface Area {
	r1: number;
	c1: number;
	r2: number;
	c2: number;
}
export const cellArea = (r: number, c: number): Area => ({ r1: r, c1: c, r2: r, c2: c });
export const covers = (outer: Area, inner: Area): boolean =>
	outer.r1 <= inner.r1 && outer.r2 >= inner.r2 && outer.c1 <= inner.c1 && outer.c2 >= inner.c2;
export const meets = (a: Area, b: Area): boolean => a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1;
export const areaName = (area: Area): string =>
	area.r1 === area.r2 && area.c1 === area.c2
		? cellName(area.r1, area.c1)
		: area.r1 === 0 && area.r2 >= MAX_ROWS - 1
			? `${colName(area.c1)}:${colName(area.c2)}`
			: area.c1 === 0 && area.c2 >= MAX_COLS - 1
				? `${area.r1 + 1}:${area.r2 + 1}`
				: `${cellName(area.r1, area.c1)}:${cellName(area.r2, area.c2)}`;
/** The area with `$` before its rows and columns; whole rows and columns stay without. */
export const absoluteArea = (area: Area): string => areaName(area).replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
export function parseArea(text: string): Area | undefined {
	const trimmed = text.trim().replace(/\$/g, '').toUpperCase();
	let match = /^([A-Z]{1,3})(\d{1,7})(?::([A-Z]{1,3})(\d{1,7}))?$/.exec(trimmed);
	let area: Area | undefined;
	if (match) {
		area = { r1: +match[2] - 1, c1: colIndex(match[1]), r2: +(match[4] ?? match[2]) - 1, c2: colIndex(match[3] ?? match[1]) };
	} else if ((match = /^([A-Z]{1,3}):([A-Z]{1,3})$/.exec(trimmed))) {
		area = { r1: 0, c1: colIndex(match[1]), r2: MAX_ROWS - 1, c2: colIndex(match[2]) };
	} else if ((match = /^(\d{1,7}):(\d{1,7})$/.exec(trimmed))) {
		area = { r1: +match[1] - 1, c1: 0, r2: +match[2] - 1, c2: MAX_COLS - 1 };
	}
	if (!area) {
		return undefined;
	}
	area = {
		r1: Math.min(area.r1, area.r2),
		c1: Math.min(area.c1, area.c2),
		r2: Math.max(area.r1, area.r2),
		c2: Math.max(area.c1, area.c2),
	};
	return area.r1 >= 0 && area.r2 < MAX_ROWS && area.c1 >= 0 && area.c2 < MAX_COLS ? area : undefined;
}

/** Rows or columns put in (n > 0) or taken out (n < 0) at `at`, in the sheet with this id. */
export interface Shift {
	readonly s: number;
	readonly axis: 'r' | 'c';
	readonly at: number;
	readonly n: number;
}
/** Where first..last lies after the shift; undefined when all of it is gone. */
export function shiftSpan(first: number, last: number, at: number, n: number, max: number): [number, number] | undefined {
	if (n > 0) {
		const newFirst = first >= at ? first + n : first;
		const newLast = last >= at ? last + n : last;
		return newFirst >= max ? undefined : [newFirst, Math.min(newLast, max - 1)];
	}
	const removedEnd = at - n;
	const newFirst = first < at ? first : first < removedEnd ? at : first + n;
	const newLast = last < at ? last : last < removedEnd ? at - 1 : last + n;
	return newFirst > newLast ? undefined : [newFirst, newLast];
}
export function shiftArea(area: Area, shift: Pick<Shift, 'axis' | 'at' | 'n'>): Area | undefined {
	if (shift.axis === 'r') {
		if (area.r1 === 0 && area.r2 >= MAX_ROWS - 1) {
			return area;
		}
		const span = shiftSpan(area.r1, area.r2, shift.at, shift.n, MAX_ROWS);
		return span && { ...area, r1: span[0], r2: span[1] };
	}
	if (area.c1 === 0 && area.c2 >= MAX_COLS - 1) {
		return area;
	}
	const span = shiftSpan(area.c1, area.c2, shift.at, shift.n, MAX_COLS);
	return span && { ...area, c1: span[0], c2: span[1] };
}

/** Where the area is after all the shifts; undefined when it is gone. */
export const movedArea = (area: Area, shifts: readonly Shift[]): Area | undefined =>
	shifts.reduce<Area | undefined>((moved, shift) => moved && shiftArea(moved, shift), area);

/**
 * A place in a formula. `sheet` is a sheet's id, undefined for the formula's own, -1 for one that is
 * gone. A row or column that is not fixed (`$`) is counted from the formula's cell.
 */
export interface Ref {
	readonly k: 'ref';
	readonly sheet?: number;
	readonly gone?: boolean;
	readonly whole?: 'r' | 'c';
	readonly one: boolean;
	readonly r1: number;
	readonly c1: number;
	readonly r2: number;
	readonly c2: number;
	readonly R1: boolean;
	readonly C1: boolean;
	readonly R2: boolean;
	readonly C2: boolean;
}
export type Token =
	{ t: 'num' | 'str' | 'op' | 'fn' | 'name' | 'err' | 'bool' | 'table' | 'space' | 'bad'; v: string } | { t: 'ref'; v: string; ref: Ref };

export interface Names {
	sheetId(name: string): number | undefined;
	sheetName(id: number): string | undefined;
	/** Whether the sheet's name is another one than the text has. */ isRenamed?(id: number): boolean;
}

const SHEET = /(?:'((?:[^']|'')+)'|([A-Za-z_\u0080-\uffff][\w.\u0080-\uffff]*))!/y;
const CELL = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![\w.(\u0080-\uffff])/y;
const COLS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![\w.(\u0080-\uffff])/y;
const ROWS = /(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![\w.(])/y;
const NUM = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const NAME = /[A-Za-z_\\\u0080-\uffff][\w.\\?\u0080-\uffff]*/y;
const ERR = /#(?:REF!|N\/A|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA)/iy;
const OPS = /<=|>=|<>|[-+*/^&=<>%(),;{}:@#]/y;
const matchAt = (pattern: RegExp, text: string, i: number) => {
	pattern.lastIndex = i;
	return pattern.exec(text);
};

/** One end of a place as it is written: `$` or nothing before the column, the column, the same for the row. */
type End = readonly [colSign: string, col: number, rowSign: string, row: number];
const endOf = (cell: RegExpExecArray): End => [cell[1], colIndex(cell[2]), cell[3], +cell[4] - 1];

/** Cuts a formula (without its `=`) at row r, column c into pieces; places are kept relative to that cell. */
export const tokens = (text: string, r: number, c: number, names: Names): Token[] => new Tokenizer(text, r, c, names).read();
class Tokenizer {
	private readonly pieces: Token[] = [];
	private i = 0;
	constructor(
		private readonly text: string,
		private readonly r: number,
		private readonly c: number,
		private readonly names: Names,
	) {}
	read(): Token[] {
		while (this.i < this.text.length) {
			const char = this.text[this.i];
			if (char === '"') {
				this.readString();
			} else if (/\s/.test(char)) {
				this.readSpace();
			} else if (char === '[') {
				this.readBrackets();
			} else {
				this.readPlaceOrWord();
			}
		}
		return this.pieces;
	}
	/** The text up to `end`, which is read then. */
	private takeTo(end: number): string {
		const taken = this.text.slice(this.i, end);
		this.i = end;
		return taken;
	}
	/** What the pattern finds here, which is read then. */
	private take(pattern: RegExp): string | undefined {
		const match = matchAt(pattern, this.text, this.i);
		return match ? this.takeTo(this.i + match[0].length) : undefined;
	}
	private readString(): void {
		const { text } = this;
		let end = this.i + 1;
		for (; end < text.length; end++) {
			if (text[end] === '"') {
				if (text[end + 1] !== '"') {
					break;
				}
				end++;
			}
		}
		this.pieces.push({ t: 'str', v: this.takeTo(end + 1) });
	}
	private readSpace(): void {
		let end = this.i;
		while (end < this.text.length && /\s/.test(this.text[end])) {
			end++;
		}
		this.pieces.push({ t: 'space', v: this.takeTo(end) });
	}
	/** The columns of a table, or the number of another workbook, which is not one the engine can read. */
	private readBrackets(): void {
		const { text, pieces } = this;
		let depth = 0;
		let end = this.i;
		for (; end < text.length; end++) {
			if (text[end] === "'") {
				end++;
			} else if (text[end] === '[') {
				depth++;
			} else if (text[end] === ']' && --depth === 0) {
				break;
			}
		}
		const last = pieces[pieces.length - 1];
		if (last?.t === 'name') {
			pieces.pop();
			pieces.push({ t: 'table', v: last.v + this.takeTo(end + 1) });
		} else {
			const isWorkbook = /^\[\d+\]/.test(text.slice(this.i));
			pieces.push({ t: isWorkbook ? 'bad' : 'table', v: this.takeTo(end + 1) });
		}
	}
	private readPlaceOrWord(): void {
		const from = this.i;
		const sheetMatch = matchAt(SHEET, this.text, from);
		if (!sheetMatch) {
			if (!this.readPlace(from)) {
				this.readWord();
			}
			return;
		}
		const name = sheetMatch[1] !== undefined ? sheetMatch[1].replace(/''/g, "'") : sheetMatch[2];
		const sheet = /[[\]:]/.test(name) ? -1 : (this.names.sheetId(name) ?? -1);
		this.i += sheetMatch[0].length;
		if (sheet === -1) {
			this.pieces.push({ t: 'bad', v: sheetMatch[0] });
		} else if (!this.readPlace(from, sheet)) {
			this.pieces.push(this.take(ERR) ? { t: 'err', v: '#REF!' } : { t: 'bad', v: sheetMatch[0] });
		}
	}
	/** Reads a cell, a range or whole rows or columns; false when there is none here. `from`: where its text begins, with the sheet. */
	private readPlace(from: number, sheet?: number): boolean {
		const { text, i } = this;
		const cols = matchAt(COLS, text, i);
		if (
			cols &&
			this.addPlace(
				from,
				i + cols[0].length,
				sheet,
				[cols[1], colIndex(cols[2]), '', 0],
				[cols[3], colIndex(cols[4]), '', MAX_ROWS - 1],
				'c',
			)
		) {
			return true;
		}
		const rows = matchAt(ROWS, text, i);
		if (
			rows &&
			this.addPlace(from, i + rows[0].length, sheet, ['', 0, rows[1], +rows[2] - 1], ['', MAX_COLS - 1, rows[3], +rows[4] - 1], 'r')
		) {
			return true;
		}
		const cell = matchAt(CELL, text, i);
		if (!cell) {
			return false;
		}
		const cellEnd = i + cell[0].length;
		const otherCell = text[cellEnd] === ':' ? matchAt(CELL, text, cellEnd + 1) : null;
		return otherCell
			? this.addPlace(from, cellEnd + 1 + otherCell[0].length, sheet, endOf(cell), endOf(otherCell))
			: this.addPlace(from, cellEnd, sheet, endOf(cell));
	}
	/** Adds the place written up to `to`; false when it is not on a sheet, so it is something else. */
	private addPlace(from: number, to: number, sheet: number | undefined, start: End, end?: End, whole?: 'r' | 'c'): boolean {
		const { r, c } = this;
		const [startColSign, startCol, startRowSign, startRow] = start;
		const [endColSign, endCol, endRowSign, endRow] = end ?? start;
		if (
			Math.max(startRow, endRow) >= MAX_ROWS ||
			Math.max(startCol, endCol) >= MAX_COLS ||
			Math.min(startRow, endRow, startCol, endCol) < 0
		) {
			return false;
		}
		const R1 = startRowSign === '$' || whole === 'c';
		const C1 = startColSign === '$' || whole === 'r';
		const R2 = endRowSign === '$' || whole === 'c';
		const C2 = endColSign === '$' || whole === 'r';
		this.pieces.push({
			t: 'ref',
			v: this.text.slice(from, to),
			ref: {
				k: 'ref',
				sheet,
				whole,
				one: !end,
				R1,
				C1,
				R2,
				C2,
				r1: R1 ? startRow : startRow - r,
				c1: C1 ? startCol : startCol - c,
				r2: R2 ? endRow : endRow - r,
				c2: C2 ? endCol : endCol - c,
			},
		});
		this.i = to;
		return true;
	}
	private readWord(): void {
		const { pieces } = this;
		let word = this.take(NUM);
		if (word !== undefined) {
			pieces.push({ t: 'num', v: word });
		} else if ((word = this.take(ERR)) !== undefined) {
			pieces.push({ t: 'err', v: word.toUpperCase() });
		} else if ((word = this.take(NAME)) !== undefined) {
			const upper = word.toUpperCase();
			pieces.push(
				this.text[this.i] === '('
					? { t: 'fn', v: word }
					: upper === 'TRUE' || upper === 'FALSE'
						? { t: 'bool', v: upper }
						: { t: 'name', v: word },
			);
		} else if ((word = this.take(OPS)) !== undefined) {
			pieces.push({ t: 'op', v: word });
		} else {
			pieces.push({ t: 'bad', v: this.takeTo(this.i + 1) });
		}
	}
}

const quoted = (sheetName: string) => `'${sheetName.replace(/'/g, "''")}'`;
/** What stands before a place in another sheet; quoted whether the name needs it or not. */
export const sheetPrefix = (sheetName: string): string => `${quoted(sheetName)}!`;
const quoteSheet = (name: string) =>
	/^[A-Za-z_\u0080-\uffff][\w.\u0080-\uffff]*$/.test(name) &&
	!/^[A-Za-z]{1,3}\d+$/.test(name) &&
	!/^(?:R\d*C?\d*|C\d*|TRUE|FALSE)$/i.test(name)
		? name
		: quoted(name);
/** The absolute cells of a place for the formula at r,c; undefined when they are off the sheet. */
export function areaOf(ref: Ref, r: number, c: number): Area | undefined {
	if (ref.gone) {
		return undefined;
	}
	const row1 = ref.R1 ? ref.r1 : r + ref.r1;
	const row2 = ref.R2 ? ref.r2 : r + ref.r2;
	const col1 = ref.C1 ? ref.c1 : c + ref.c1;
	const col2 = ref.C2 ? ref.c2 : c + ref.c2;
	return Math.min(row1, row2, col1, col2) < 0 || Math.max(row1, row2) >= MAX_ROWS || Math.max(col1, col2) >= MAX_COLS
		? undefined
		: { r1: Math.min(row1, row2), c1: Math.min(col1, col2), r2: Math.max(row1, row2), c2: Math.max(col1, col2) };
}
/** The place written for the formula at r,c so that it names the cells of the area. */
export const refTo = (ref: Ref, area: Area, r: number, c: number): Ref => ({
	...ref,
	r1: ref.R1 ? area.r1 : area.r1 - r,
	r2: ref.R2 ? area.r2 : area.r2 - r,
	c1: ref.C1 ? area.c1 : area.c1 - c,
	c2: ref.C2 ? area.c2 : area.c2 - c,
});
function printRef(ref: Ref, r: number, c: number, names: Names): string {
	const sheetName = ref.sheet === undefined ? '' : names.sheetName(ref.sheet);
	if (sheetName === undefined) {
		return '#REF!';
	}
	const prefix = sheetName && `${quoteSheet(sheetName)}!`;
	const row1 = ref.R1 ? ref.r1 : r + ref.r1;
	const row2 = ref.R2 ? ref.r2 : r + ref.r2;
	const col1 = ref.C1 ? ref.c1 : c + ref.c1;
	const col2 = ref.C2 ? ref.c2 : c + ref.c2;
	if (ref.gone || Math.min(row1, row2, col1, col2) < 0 || Math.max(row1, row2) >= MAX_ROWS || Math.max(col1, col2) >= MAX_COLS) {
		return `${prefix}#REF!`;
	}
	const dollar = (on: boolean) => (on ? '$' : '');
	if (ref.whole === 'c') {
		return `${prefix}${dollar(ref.C1)}${colName(col1)}:${dollar(ref.C2)}${colName(col2)}`;
	}
	if (ref.whole === 'r') {
		return `${prefix}${dollar(ref.R1)}${row1 + 1}:${dollar(ref.R2)}${row2 + 1}`;
	}
	const firstCell = `${dollar(ref.C1)}${colName(col1)}${dollar(ref.R1)}${row1 + 1}`;
	return ref.one ? prefix + firstCell : `${prefix}${firstCell}:${dollar(ref.C2)}${colName(col2)}${dollar(ref.R2)}${row2 + 1}`;
}

export type Node =
	| { k: 'n'; v: number }
	| { k: 's'; v: string }
	| { k: 'b'; v: boolean }
	| { k: 'e'; v: string }
	| Ref
	| { k: 'neg'; x: Node }
	| { k: 'pct'; x: Node }
	| { k: 'op'; op: string; l: Node; r: Node }
	| { k: 'fn'; name: string; args: (Node | undefined)[] }
	| { k: 'name'; v: string }
	| { k: 'arr'; rows: Node[][] }
	| { k: 'table'; v: string }
	| { k: 'one'; x: Node }
	| { k: 'span'; l: Node; r: Node }
	| { k: 'call'; f: Node; args: (Node | undefined)[] };

const LEVEL: Record<string, number> = { '=': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '<>': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
/** Thrown for a formula that cannot be read; the cell then keeps the value it has. */
export class Unread extends Error {}
export const parse = (list: readonly Token[]): Node => new Parser(list).read();
class Parser {
	private readonly pieces: readonly Token[];
	private i = 0;
	constructor(list: readonly Token[]) {
		this.pieces = list.filter(token => token.t !== 'space');
	}
	read(): Node {
		const tree = this.readExpression(0);
		if (this.i !== this.pieces.length) {
			throw new Unread();
		}
		return tree;
	}
	/** Whether this sign is next; it is read then. */
	private accept(op: string): boolean {
		if (!this.isNext(op)) {
			return false;
		}
		this.i++;
		return true;
	}
	private isNext(op: string): boolean {
		const token = this.pieces[this.i];
		return token?.t === 'op' && token.v === op;
	}
	private expect(op: string): void {
		if (!this.accept(op)) {
			throw new Unread();
		}
	}
	private readExpression(minLevel: number): Node {
		let left = this.readUnary();
		for (;;) {
			const token = this.pieces[this.i];
			const level = token?.t === 'op' ? LEVEL[token.v] : undefined;
			if (!level || level <= minLevel) {
				return left;
			}
			this.i++;
			left = { k: 'op', op: token.v, l: left, r: this.readExpression(level) };
		}
	}
	private readUnary(): Node {
		if (this.accept('-')) {
			return { k: 'neg', x: this.readUnary() };
		}
		if (this.accept('+')) {
			return this.readUnary();
		}
		let node = this.readOperand();
		while (this.accept('%')) {
			node = { k: 'pct', x: node };
		}
		return node;
	}
	/** A value with what follows it: `#` for all that spills from a cell, a range up to another place, a call of a function just made. */
	private readOperand(): Node {
		let node = this.readValue();
		for (;;) {
			if (this.accept('#')) {
				node = { k: 'fn', name: 'ANCHORARRAY', args: [node] };
			} else if (this.isNext('(') && (node.k === 'fn' || node.k === 'call')) {
				node = { k: 'call', f: node, args: this.readArguments() };
			} else if (this.accept(':')) {
				node = { k: 'span', l: node, r: this.readOperand() };
			} else {
				return node;
			}
		}
	}
	private readValue(): Node {
		const token = this.pieces[this.i++];
		switch (token?.t) {
			case 'num':
				return { k: 'n', v: Number(token.v) };
			case 'str':
				return { k: 's', v: token.v.slice(1, -1).replace(/""/g, '"') };
			case 'bool':
				return { k: 'b', v: token.v === 'TRUE' };
			case 'err':
				return { k: 'e', v: token.v };
			case 'ref':
				return token.ref;
			case 'name':
				return { k: 'name', v: token.v };
			case 'table':
				return { k: 'table', v: token.v };
			case 'fn':
				return {
					k: 'fn',
					name: token.v.toUpperCase().replace(/^(?:_XLFN\.|_XLWS\.|_XLUDF\.|_XLPM\.)+/, ''),
					args: this.readArguments(),
				};
			case 'op':
				return this.readAfter(token.v);
			default:
				throw new Unread();
		}
	}
	/** A value that begins with a sign, which was read. */
	private readAfter(op: string): Node {
		switch (op) {
			case '(': {
				const inner = this.readExpression(0);
				this.expect(')');
				return inner;
			}
			case '-':
				return { k: 'neg', x: this.readUnary() };
			case '+':
				return this.readUnary();
			case '@':
				return { k: 'one', x: this.readOperand() };
			case '{':
				return this.readArray();
			default:
				throw new Unread();
		}
	}
	private readArray(): Node {
		const rows: Node[][] = [[]];
		for (;;) {
			rows[rows.length - 1].push(this.readExpression(0));
			if (this.accept(';')) {
				rows.push([]);
			} else if (!this.accept(',')) {
				this.expect('}');
				return { k: 'arr', rows };
			}
		}
	}
	private readArguments(): (Node | undefined)[] {
		this.expect('(');
		const args: (Node | undefined)[] = [];
		if (this.accept(')')) {
			return args;
		}
		do {
			args.push(this.isNext(',') || this.isNext(')') ? undefined : this.readExpression(0));
		} while (this.accept(','));
		this.expect(')');
		return args;
	}
}

/** A formula as the cells that share it see it: `A1*2` in B1 and `A2*2` in B2 are one template. */
export class Template {
	private read?: Node | null;
	private own?: Ref[];
	constructor(
		readonly id: number,
		readonly tokens: Token[],
		private readonly names: Names,
	) {}
	/** The formula's tree; null when the engine cannot read it. */
	get tree(): Node | null {
		if (this.read === undefined) {
			try {
				this.read = parse(this.tokens);
			} catch (error) {
				if (!(error instanceof Unread) && !(error instanceof RangeError)) {
					throw error;
				}
				this.read = null;
			}
		}
		return this.read;
	}
	get refs(): Ref[] {
		return (this.own ??= this.tokens.flatMap(token => (token.t === 'ref' ? [token.ref] : [])));
	}
	text(r: number, c: number): string {
		return this.tokens.map(token => (token.t === 'ref' ? printRef(token.ref, r, c, this.names) : token.v)).join('');
	}
}

export class Templates {
	readonly list: Template[] = [];
	private readonly byKey = new Map<string, Template>();
	constructor(private readonly names: Names) {}
	of(text: string, r: number, c: number): Template {
		return this.intern(tokens(text, r, c, this.names));
	}
	intern(toks: Token[]): Template {
		let key = '';
		for (const token of toks) {
			if (token.t === 'ref') {
				const ref = token.ref;
				key += `\u0001${ref.sheet ?? ''}|${ref.gone ? 'x' : ''}${ref.whole ?? (ref.one ? 1 : 2)}${ref.R1 ? '$' : ''}${ref.r1},${ref.C1 ? '$' : ''}${ref.c1},${ref.R2 ? '$' : ''}${ref.r2},${ref.C2 ? '$' : ''}${ref.c2}\u0002`;
			} else {
				key += token.v;
			}
		}
		let template = this.byKey.get(key);
		if (!template) {
			template = new Template(this.list.length + 1, toks, this.names);
			this.list.push(template);
			this.byKey.set(key, template);
		}
		return template;
	}
	get(id: number): Template {
		return this.list[id - 1];
	}
	/**
	 * The template after cells moved: the formula was at r,c in sheet `own` and is at r2,c2 now. `where`
	 * says where a place's cells are now: the same area for unmoved ones, undefined when they are gone.
	 */
	moved(
		template: Template,
		homeSheet: number,
		r: number,
		c: number,
		r2: number,
		c2: number,
		where: (s: number, a: Area) => Area | undefined,
	): Template {
		let changed = false;
		const toks = template.tokens.map((token): Token => {
			if (token.t !== 'ref' || token.ref.gone) {
				return token;
			}
			const ref = token.ref;
			const area = areaOf(ref, r, c);
			if (!area) {
				return token;
			}
			const target = where(ref.sheet ?? homeSheet, area);
			if (!target) {
				changed = true;
				return { ...token, ref: { ...ref, gone: true } };
			}
			// a place written from its far end keeps that order
			const rowsFlipped = !ref.one && (ref.R1 ? ref.r1 : r + ref.r1) !== area.r1;
			const colsFlipped = !ref.one && (ref.C1 ? ref.c1 : c + ref.c1) !== area.c1;
			const [newRow1, newRow2] = rowsFlipped ? [target.r2, target.r1] : [target.r1, target.r2];
			const [newCol1, newCol2] = colsFlipped ? [target.c2, target.c1] : [target.c1, target.c2];
			const newRef = refTo(ref, { r1: newRow1, c1: newCol1, r2: newRow2, c2: newCol2 }, r2, c2);
			if (newRef.r1 === ref.r1 && newRef.r2 === ref.r2 && newRef.c1 === ref.c1 && newRef.c2 === ref.c2) {
				return token;
			}
			changed = true;
			return { ...token, ref: newRef };
		});
		return changed ? this.intern(toks) : template;
	}
}

/** Shifts every place in a formula text that has no cell of its own (names, rules, charts). `own` is the sheet places without a sheet name are in. */
export function shiftText(text: string, homeSheet: number, shifts: readonly Shift[], names: Names): string {
	return tokens(text, 0, 0, names)
		.map(token => {
			if (token.t !== 'ref') {
				return token.v;
			}
			let area = areaOf(token.ref, 0, 0);
			const ref = token.ref;
			let changed = ref.sheet !== undefined && !!names.isRenamed?.(ref.sheet);
			for (const shift of shifts) {
				if (area && (ref.sheet ?? homeSheet) === shift.s) {
					changed = true;
					area = shiftArea(area, shift);
				}
			}
			if (!changed) {
				return token.v;
			}
			return printRef(area ? { ...ref, r1: area.r1, c1: area.c1, r2: area.r2, c2: area.c2 } : { ...ref, gone: true }, 0, 0, names);
		})
		.join('');
}
