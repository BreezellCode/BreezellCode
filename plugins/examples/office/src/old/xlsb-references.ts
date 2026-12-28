import { formulaText, sheetPrefix, Names } from './tokens';
import type { XlsbFile } from './xlsb-file';
import { BinaryRecord, FormulaCode, RECORD, RecordReader } from './xlsb-records';
import { XlsbTables } from './xlsb-tables';
import { BUILT_IN_NAMES } from './xls-values';
import type { SheetOut } from './xlsx-out';

/** A sheet as the workbook lists it. `out`: only of sheets with cells. */
interface BoundSheet {
	name: string;
	part?: string;
	out?: SheetOut;
}
interface DefinedName extends FormulaCode {
	name: string;
	/** The number of the sheet it is for, -1 for all. */ scope: number;
	hidden: boolean;
}
type BookKind = 'own' | 'addin' | 'other';
const BOOK_KINDS: Record<number, BookKind> = {
	[RECORD.outerBook]: 'other',
	[RECORD.ownBook]: 'own',
	[RECORD.sameSheet]: 'own',
	[RECORD.addIn]: 'addin',
};
const SHEET_STATES = [, 'hidden', 'veryHidden'];
const NAME_FLAG = { hidden: 1, /** A function or a macro, not a place or a value. */ code: 0xe, builtIn: 0x20 };
const EVERY_SHEET = 0xffffffff;

/** What formulas of a binary workbook point to by number: sheets, names, tables and other files. */
export class XlsbReferences implements Names {
	readonly kind = 12;
	readonly bound: BoundSheet[] = [];
	readonly tables: XlsbTables;
	private readonly books: BookKind[] = [];
	/** Which sheets of which book, from the first to the last. */
	private readonly sheetRanges: { book: number; first: number; last: number }[] = [];
	private readonly defined: DefinedName[] = [];
	private readonly relations;
	constructor(private readonly file: XlsbFile) {
		this.tables = new XlsbTables(file);
		this.relations = file.pkg.relations(file.main);
	}

	/** Whether the record is about sheets, names or other files. */
	read({ id, reader }: BinaryRecord): boolean {
		switch (id) {
			case RECORD.sheet:
				this.readSheet(reader);
				return true;
			case RECORD.outerBook:
			case RECORD.ownBook:
			case RECORD.sameSheet:
			case RECORD.addIn:
				this.books.push(BOOK_KINDS[id]);
				return true;
			case RECORD.sheetReferences: {
				const count = reader.u32();
				for (let i = 0; i < count; i++) {
					this.sheetRanges.push({ book: reader.u32(), first: reader.i32(), last: reader.i32() });
				}
				return true;
			}
			case RECORD.name:
				this.defined.push(definedIn(reader));
				return true;
			default:
				return false;
		}
	}
	private readSheet(reader: RecordReader): void {
		const { out } = this.file;
		const state = reader.u32();
		reader.skip(4);
		const relation = this.relations.get(reader.text());
		const name = reader.text();
		const sheet = relation?.type === 'worksheet' ? out.addSheet(name) : undefined;
		if (sheet) {
			sheet.state = SHEET_STATES[state];
		} else {
			out.lost.add(relation?.type === 'chartsheet' ? 'charts' : 'macros');
		}
		this.bound.push({ name, part: relation?.target, out: sheet });
	}

	/** The text of a formula in this cell. */
	formula({ code, more }: FormulaCode, cell: { r: number; c: number }): string | undefined {
		return formulaText(code, more, cell, this);
	}
	writeNames(): void {
		for (const defined of this.defined) {
			const { name, scope, hidden } = defined;
			const formula = defined.code.length ? this.formula(defined, { r: 0, c: 0 }) : undefined;
			const sheetIndex = scope < 0 ? undefined : this.bound[scope]?.out?.index;
			if (formula !== undefined && (scope < 0 || sheetIndex !== undefined)) {
				this.file.out.addName(name, formula, sheetIndex, hidden);
			}
		}
	}

	// --- the names for `formulaText` ---
	text(bytes: Buffer): string {
		return bytes.toString('latin1');
	}
	name(index: number): string | undefined {
		return this.defined[index - 1]?.name;
	}
	sheet(index: number): string | undefined {
		const range = this.sheetRanges[index];
		if (!range) {
			return undefined;
		}
		if (this.books[range.book] !== 'own') {
			throw new RangeError('link');
		}
		const firstSheet = this.bound[range.first];
		const lastSheet = this.bound[range.last];
		return firstSheet && lastSheet
			? sheetPrefix(range.first === range.last ? firstSheet.name : `${firstSheet.name}:${lastSheet.name}`)
			: undefined;
	}
	outer(sheets: number, index: number): string | undefined {
		if (this.books[this.sheetRanges[sheets]?.book] === 'addin') {
			throw new RangeError('link');
		}
		const defined = this.defined[index - 1];
		const scope = defined && this.bound[defined.scope];
		return defined && (scope ? sheetPrefix(scope.name) : '') + defined.name;
	}
	table(tableId: number, flags: number, firstCol: number, lastCol: number): string | undefined {
		return this.tables.text(tableId, flags, firstCol, lastCol);
	}
}

function definedIn(reader: RecordReader): DefinedName {
	const flags = reader.u32();
	reader.skip(1);
	const scope = reader.u32();
	const rawName = reader.text();
	const formula = reader.formula();
	const builtIn = flags & NAME_FLAG.builtIn ? builtInName(rawName) : undefined;
	return {
		name: builtIn ? `_xlnm.${builtIn}` : rawName,
		scope: scope === EVERY_SHEET ? -1 : scope,
		hidden: !!(flags & NAME_FLAG.hidden),
		code: flags & NAME_FLAG.code ? Buffer.alloc(0) : formula.code,
		more: formula.more,
	};
}
/** Excel's own name for this one, which may be written with a prefix. */
const builtInName = (name: string): string | undefined =>
	BUILT_IN_NAMES.find(own => [`_xlnm.${own}`, own].some(written => written.toLowerCase() === name.toLowerCase()));
