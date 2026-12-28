import { Area, MAX_COLS, MAX_ROWS } from '../engine/formula';
import { decoder, Reader, BiffRecord } from './biff';
import type { XlsxOut } from './xlsx-out';

/** The kinds of records in a workbook. */
export const RECORD = {
	begin: 0x809,
	end: 0x0a,
	// of the whole workbook
	codePage: 0x42,
	date1904: 0x22,
	/** Of the workbook, and in a sheet of that sheet. */ protection: 0x12,
	window: 0x3d,
	calculated: 0x1c1,
	font: 0x31,
	format: 0x41e,
	look: 0xe0,
	lookColors: 0x87d,
	palette: 0x92,
	theme: 0x896,
	themeRest: 0x87f,
	sheet: 0x85,
	sharedTexts: 0xfc,
	book: 0x1ae,
	outerName: 0x23,
	sheetReferences: 0x17,
	name: 0x18,
	pictures: 0xeb,
	// cells
	blank: 0x201,
	blanks: 0xbe,
	number: 0x203,
	packedNumber: 0x27e,
	packedNumbers: 0xbd,
	sharedText: 0xfd,
	text: 0x204,
	richText: 0xd6,
	boolean: 0x205,
	formula: 0x06,
	formula3: 0x206,
	formula4: 0x406,
	formulaText: 0x207,
	sharedFormula: 0x4bc,
	arrayFormula: 0x221,
	// rows and columns
	row: 0x208,
	columns: 0x7d,
	columnLetters: 0x55,
	columnWidth: 0x99,
	rowDefaults: 0x225,
	merges: 0xe5,
	// the view
	tabColor: 0x862,
	view: 0x23e,
	pane: 0x41,
	zoom: 0xa0,
	password: 0x13,
	// the page
	leftMargin: 0x26,
	rightMargin: 0x27,
	topMargin: 0x28,
	bottomMargin: 0x29,
	header: 0x14,
	footer: 0x15,
	centerAcross: 0x83,
	centerDown: 0x84,
	printGrid: 0x2b,
	printHeadings: 0x2a,
	sheetOptions: 0x81,
	pageSetup: 0xa1,
	rowBreaks: 0x1b,
	colBreaks: 0x1a,
	// what lies on the cells or belongs to some of them
	drawing: 0xec,
	object: 0x5d,
	objectText: 0x1b6,
	note: 0x1c,
	link: 0x1b8,
	linkTip: 0x800,
	check: 0x1be,
	conditions: 0x1b0,
	condition: 0x1b1,
	newerCondition: 0x87a,
	filters: 0x9d,
	filter: 0x9e,
	pivot: 0xb0,
};
export const u16At = (bytes: Buffer, offset: number) => bytes.readUInt16LE(offset);

/** What all parts of one old workbook have in common: its version, how it writes texts and areas, and what it becomes. */
export class XlsContext {
	/** Texts of one byte a letter, in the language of the file. */
	decode = decoder(1252);
	/** `kind`: 5 = Excel 95, 8 = Excel 97 to 2003. */
	constructor(
		readonly kind: 5 | 8,
		readonly out: XlsxOut,
	) {}
	textAt(record: BiffRecord, offset: number, length: number): string {
		return this.kind === 8 ? new Reader(record, offset).letters(length) : this.decode(record.data.subarray(offset, offset + length));
	}
	/** Whole columns and rows of the old size become those of the new one. */
	areaAt(bytes: Buffer, offset: number): Area {
		const area = {
			r1: u16At(bytes, offset),
			r2: u16At(bytes, offset + 2),
			c1: u16At(bytes, offset + 4),
			c2: u16At(bytes, offset + 6),
		};
		if (!area.r1 && area.r2 >= (this.kind === 5 ? 16383 : 65535)) {
			area.r2 = MAX_ROWS - 1;
		}
		if (!area.c1 && area.c2 >= 255) {
			area.c2 = MAX_COLS - 1;
		}
		return area;
	}
	/** Areas with their number in front. */
	areasAt(bytes: Buffer, offset: number): Area[] {
		return Array.from({ length: Math.min(u16At(bytes, offset), Math.floor((bytes.length - offset - 2) / 8)) }, (_, i) =>
			this.areaAt(bytes, offset + 2 + i * 8),
		);
	}
}
