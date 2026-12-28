import { Area, MAX_COLS, MAX_ROWS } from '../engine/formula';

/** The kinds of records in binary workbooks ([MS-XLSB]). */
export const RECORD = {
	// of the workbook
	workbookOptions: 153,
	sheet: 156,
	window: 158,
	workbookProtection: 534,
	/** Another file. */ outerBook: 355,
	ownBook: 357,
	sameSheet: 358,
	addIn: 667,
	sheetReferences: 362,
	name: 39,
	sharedText: 19,
	// looks
	format: 44,
	font: 43,
	fill: 45,
	border: 46,
	looksOfCells: 617,
	looksOfCellsEnd: 618,
	look: 47,
	ruleLook: 507,
	// cells; the row stands in front of them
	row: 0,
	blank: 1,
	packedNumber: 2,
	error: 3,
	boolean: 4,
	number: 5,
	text: 6,
	cellSharedText: 7,
	formulaText: 8,
	formulaNumber: 9,
	formulaBoolean: 10,
	formulaError: 11,
	richText: 62,
	arrayFormula: 426,
	sharedFormula: 427,
	// rows, columns and the view
	columns: 60,
	rowDefaults: 485,
	merge: 176,
	sheetOptions: 147,
	view: 137,
	pane: 151,
	protection: 535,
	// the page
	margins: 476,
	printOptions: 477,
	pageSetup: 478,
	headerFooter: 479,
	rowBreaks: 392,
	colBreaks: 394,
	break: 396,
	// what belongs to some cells
	link: 494,
	/** Of a sheet, and in a table of that table. */ filter: 161,
	filterColumn: 163,
	drawing: 550,
	check: 64,
	conditions: 461,
	condition: 463,
	noteCell: 635,
	noteText: 637,
	// tables
	table: 343,
	tableColumn: 347,
	tableStyle: 513,
};
/** A formula in tokens, and what lies behind them. */
export interface FormulaCode {
	code: Buffer;
	more: Buffer;
}
export interface BinaryRecord {
	id: number;
	reader: RecordReader;
}

/** Reads one record; an end that comes too early throws a RangeError. */
export class RecordReader {
	offset = 0;
	constructor(readonly bytes: Buffer) {}
	get isDone(): boolean {
		return this.offset >= this.bytes.length;
	}
	skip(length: number): void {
		this.offset += length;
	}
	u8(): number {
		return this.bytes.readUInt8(this.offset++);
	}
	u16(): number {
		this.offset += 2;
		return this.bytes.readUInt16LE(this.offset - 2);
	}
	i16(): number {
		this.offset += 2;
		return this.bytes.readInt16LE(this.offset - 2);
	}
	u32(): number {
		this.offset += 4;
		return this.bytes.readUInt32LE(this.offset - 4);
	}
	i32(): number {
		this.offset += 4;
		return this.bytes.readInt32LE(this.offset - 4);
	}
	f64(): number {
		this.offset += 8;
		return this.bytes.readDoubleLE(this.offset - 8);
	}
	take(length: number): Buffer {
		if (this.offset + length > this.bytes.length) {
			throw new RangeError('end');
		}
		this.offset += length;
		return this.bytes.subarray(this.offset - length, this.offset);
	}
	text(): string {
		const length = this.u32();
		return length === 0xffffffff ? '' : this.take(length * 2).toString('utf16le');
	}
	/** A text with its runs: from which letter on which font holds. */
	rich(): { text: string; runs: { at: number; font: number }[] } {
		const flags = this.u8();
		const text = this.text();
		const runCount = flags & 1 ? this.u32() : 0;
		return { text, runs: Array.from({ length: runCount }, () => ({ at: this.u16(), font: this.u16() })) };
	}
	area(): Area {
		const r1 = this.u32();
		const r2 = this.u32();
		const c1 = this.u32();
		const c2 = this.u32();
		return { r1, r2: Math.min(r2, MAX_ROWS - 1), c1, c2: Math.min(c2, MAX_COLS - 1) };
	}
	areas(): Area[] {
		return Array.from({ length: Math.min(this.u32(), 1e5) }, () => this.area());
	}
	formula(): FormulaCode {
		const code = this.take(this.u32());
		return { code, more: this.isDone ? Buffer.alloc(0) : this.take(this.u32()) };
	}
}

/** Kind and length of a record are written with seven bits a byte; the eighth says that another byte follows. */
export function* records(bytes: Buffer): Generator<BinaryRecord> {
	for (let at = 0; at < bytes.length;) {
		let id = bytes[at++];
		if (id & 128) {
			id = (id & 127) | ((bytes[at++] & 127) << 7);
		}
		let length = 0;
		for (let byteIndex = 0; byteIndex < 4 && at < bytes.length; byteIndex++) {
			const byte = bytes[at++];
			length |= (byte & 127) << (7 * byteIndex);
			if (!(byte & 128)) {
				break;
			}
		}
		yield { id, reader: new RecordReader(bytes.subarray(at, at + length)) };
		at += length;
	}
}
