import { Reader, BiffRecord } from './biff';
import { formulaText, sheetPrefix, Names } from './tokens';
import { RECORD, u16At, XlsContext } from './xls-context';
import { escapedName, BUILT_IN_NAMES } from './xls-values';
import type { SheetOut } from './xlsx-out';

/** A sheet as the list at the start of the file has it. `out`: only of sheets with cells or a chart. */
interface BoundSheet {
	at: number;
	type: number;
	/** 1: hidden, 2: hidden even from the menu. */ hidden: number;
	name: string;
	out?: SheetOut;
}
interface Book {
	/** This file itself, functions of add-ins, or another file. */ kind: 'own' | 'addin' | 'other';
	sheets: string[];
	path: string;
	names: string[];
	no?: number;
	/** A running program, not a file. */ live?: boolean;
}
interface Defined {
	name: string;
	scope: number;
	hidden: boolean;
	code: Buffer;
	more: Buffer;
}
const SUPPORTING_BOOK = { own: 0x401, addin: 0x3a01 };

/** What formulas of an old workbook point to by number: sheets, names and other files. */
export class XlsReferences implements Names {
	readonly bound: BoundSheet[] = [];
	private readonly books: Book[] = [];
	/** Which sheets of which book, from the first to the last. */
	private readonly sheetRanges: { book: number; first: number; last: number }[] = [];
	private readonly defined: Defined[] = [];
	constructor(private readonly context: XlsContext) {}

	/** Whether the record is about sheets, names or other files. */
	read(record: BiffRecord): boolean {
		const { data: bytes } = record;
		switch (record.id) {
			case RECORD.sheet: {
				const type = bytes[5];
				const name = this.context.textAt(record, 7, bytes[6]) || `Sheet${this.bound.length + 1}`;
				const at = bytes.readUInt32LE(0);
				const out = type === 0 || type === 2 ? this.context.out.addSheet(name) : undefined;
				this.bound.push({ at, type, hidden: bytes[4] & 3, name, out });
				return true;
			}
			case RECORD.book:
				this.books.push(bookIn(record));
				return true;
			case RECORD.outerName:
				this.books[this.books.length - 1]?.names.push(this.context.textAt(record, 7, bytes[6]));
				return true;
			case RECORD.sheetReferences:
				this.readSheetReferences(record);
				return true;
			case RECORD.name:
				this.defined.push(this.definedIn(record));
				return true;
			default:
				return false;
		}
	}
	private readSheetReferences(record: BiffRecord): void {
		const { data: bytes } = record;
		if (this.context.kind === 5) {
			this.books.push({ kind: 'other', path: this.context.decode(bytes.subarray(1, 1 + bytes[0])), sheets: [], names: [] });
			return;
		}
		const reader = new Reader(record);
		const count = reader.u16();
		for (let i = 0; i < count && !reader.done; i++) {
			this.sheetRanges.push({ book: reader.u16(), first: reader.u16(), last: reader.u16() });
		}
	}
	private definedIn(record: BiffRecord): Defined {
		const { data: bytes } = record;
		const flags = u16At(bytes, 0);
		const nameLength = bytes[3];
		const codeLength = u16At(bytes, 4);
		const rawName = this.context.textAt(record, 14, nameLength);
		const isWide = this.context.kind === 8 && bytes[14] & 1;
		const codeAt = (this.context.kind === 8 ? 15 : 14) + (isWide ? nameLength * 2 : nameLength);
		const builtIn = flags & 0x20 ? BUILT_IN_NAMES[rawName.charCodeAt(0)] : undefined;
		const isPlain = !(flags & 0xe);
		return {
			name: builtIn ? `_xlnm.${builtIn}` : escapedName(rawName),
			scope: u16At(bytes, 8),
			hidden: !!(flags & 1),
			code: isPlain ? bytes.subarray(codeAt, codeAt + codeLength) : Buffer.alloc(0),
			more: bytes.subarray(codeAt + codeLength),
		};
	}

	/** The text of a formula in this cell; `extra`: what lies behind its tokens. */
	formula(code: Buffer, cell: { r: number; c: number }, extra: Buffer = Buffer.alloc(0)): string | undefined {
		return formulaText(code, extra, cell, this);
	}
	writeNames(): void {
		for (const { name, scope, hidden, code, more } of this.defined) {
			const formula = code.length ? this.formula(code, { r: 0, c: 0 }, more) : undefined;
			const sheetIndex = scope ? this.bound[scope - 1]?.out?.index : undefined;
			if (formula !== undefined && (!scope || sheetIndex !== undefined)) {
				this.context.out.addName(name, formula, sheetIndex, hidden);
			}
		}
	}
	/** The formula of the area that a sheet is filtered in. */
	filterCode(sheetNumber: number): Buffer | undefined {
		return this.defined.find(defined => defined.scope === sheetNumber && defined.name === '_xlnm._FilterDatabase')?.code;
	}

	// --- the names for `formulaText` ---
	get kind(): 5 | 8 {
		return this.context.kind;
	}
	text(bytes: Buffer): string {
		return this.context.decode(bytes);
	}
	name(index: number): string | undefined {
		return this.defined[index - 1]?.name;
	}
	sheet(index: number, first = 0, last = 0): string | undefined {
		if (this.kind === 5) {
			if (index >= 0) {
				throw new RangeError('link');
			}
			return this.ownSheets(first, last);
		}
		const range = this.sheetRanges[index];
		const book = range && this.books[range.book];
		if (!book) {
			return undefined;
		}
		if (book.kind === 'own') {
			return this.ownSheets(range.first, range.last);
		}
		const sheetName = book.sheets[range.first];
		if (sheetName === undefined || book.kind !== 'other') {
			throw new RangeError('link');
		}
		const lastName = range.last === range.first ? undefined : book.sheets[range.last];
		return sheetPrefix(`[${this.bookNumber(book)}]${sheetName}${lastName === undefined ? '' : `:${lastName}`}`);
	}
	outer(sheets: number, index: number): string | undefined {
		const book = this.kind === 5 ? this.books[Math.abs(sheets) - 1] : this.books[this.sheetRanges[sheets]?.book];
		if (!book) {
			return undefined;
		}
		if (book.kind === 'own') {
			const defined = this.defined[index - 1];
			const scope = defined?.scope ? this.bound[defined.scope - 1] : undefined;
			return (scope ? sheetPrefix(scope.name) : '') + (defined?.name ?? '');
		}
		const name = book.names[index - 1];
		return !name ? undefined : book.kind === 'addin' || this.kind === 5 ? name : `[${this.bookNumber(book)}]!${name}`;
	}
	private ownSheets(first: number, last: number): string | undefined {
		const firstSheet = this.bound[first];
		const lastSheet = this.bound[last];
		return firstSheet && lastSheet ? sheetPrefix(first === last ? firstSheet.name : `${firstSheet.name}:${lastSheet.name}`) : undefined;
	}
	/** The number of another file in the new one, which gets it when it is first asked for. */
	private bookNumber(book: Book): number {
		if (!book.path || book.live) {
			throw new RangeError('link');
		}
		return (book.no ??= this.context.out.addBook(book.path, book.sheets));
	}
}

function bookIn(record: BiffRecord): Book {
	const { data: bytes } = record;
	const count = u16At(bytes, 0);
	const marker = u16At(bytes, 2);
	if (marker === SUPPORTING_BOOK.own) {
		return { kind: 'own', sheets: [], path: '', names: [] };
	}
	if (marker === SUPPORTING_BOOK.addin) {
		return { kind: 'addin', sheets: [], path: '', names: [] };
	}
	const reader = new Reader(record, 2);
	const path = reader.letters(reader.u16());
	return {
		kind: 'other',
		live: /^[^\u0001]*\u0003/.test(path),
		path: readable(path),
		sheets: reader.done ? [] : Array.from({ length: count }, () => reader.letters(reader.u16())),
		names: [],
	};
}
/** The path of another file, which has marks of its own for drives and folders. */
const readable = (encoded: string): string => {
	let path = encoded.replace(/^\u0001/, '');
	if (path[0] === '\u0001') {
		path = path[1] === '@' ? `\\\\${path.slice(2)}` : `${path[1]}:\\${path.slice(2)}`;
	}
	return path
		.replace(/^\u0002/, '\\')
		.replace(/\u0004/g, '..\\')
		.replace(/\u0003/g, '\\')
		.replace(/[\u0005-\u0008]/g, '');
};
