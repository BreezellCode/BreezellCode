import { Reader, BiffRecord } from './biff';
import type { XlsBook } from './xls-book';
import { chartOf } from './xls-chart';
import { RECORD, u16At } from './xls-context';
import { anchorOf, Placed, placedShapes } from './xls-drawing';
import type { SheetOut } from './xlsx-out';

const OBJECT = { chart: 5, picture: 8, dropDown: 0x14, note: 0x19 };
/** Where a chart lies that has no place of its own, since it is a sheet. */
const WHOLE_SHEET = { from: { r: 0, c: 0, x: 0, y: 0 }, to: { r: 28, c: 13, x: 0, y: 0 } };

/** What lies on the cells of a sheet: pictures, charts and notes. */
export class XlsObjects {
	private placed: Placed[] = [];
	private object: { type: number; id: number; at?: Placed } | undefined;
	/** The texts of notes by the number of their box, and the cells they belong to. */
	private readonly noteTexts = new Map<number, string>();
	private readonly noteCells: { r: number; c: number; id: number }[] = [];
	/** Excel 95 writes a long note in several records. `length`: of all of it. */
	private openNote: { r: number; c: number; text: string; length: number } | undefined;
	constructor(
		private readonly book: XlsBook,
		private readonly sheet: SheetOut,
	) {}
	/** The place of the last object, in which a chart may follow. */
	get lastPlace(): Placed | undefined {
		return this.object?.at;
	}

	/** Whether the record is about objects or notes. */
	read(record: BiffRecord): boolean {
		const { data: bytes } = record;
		switch (record.id) {
			case RECORD.drawing:
				this.placed = placedShapes(Buffer.concat([bytes, ...(record.more ?? [])]));
				return true;
			case RECORD.object:
				this.object = { type: u16At(bytes, 4), id: u16At(bytes, 6), at: this.placeOf(bytes) };
				if (this.object.type === OBJECT.picture && this.object.at) {
					this.addPicture(this.object.at);
				} else if (![OBJECT.chart, OBJECT.note, OBJECT.dropDown].includes(this.object.type)) {
					this.book.out.lost.add('drawings');
				}
				return true;
			case RECORD.objectText: {
				const length = u16At(bytes, 10);
				if (this.object?.type === OBJECT.note && length && record.more?.length) {
					const reader = new Reader({ ...record, data: record.more[0], more: record.more.slice(1) });
					this.noteTexts.set(this.object.id, reader.letters(length));
				}
				return true;
			}
			case RECORD.note:
				if (this.book.context.kind === 5) {
					this.readNote95(bytes);
				} else {
					this.noteCells.push({ r: u16At(bytes, 0), c: u16At(bytes, 2), id: u16At(bytes, 6) });
				}
				return true;
			default:
				return false;
		}
	}
	/** Excel 95 writes the place of an object into its own record, later versions into the drawing in front of it. */
	private placeOf(object: Buffer): Placed | undefined {
		if (this.book.context.kind === 8) {
			return this.placed[this.placed.length - 1];
		}
		return object.length < 26 ? undefined : { cells: Array.from({ length: 8 }, (_, i) => u16At(object, 10 + i * 2)) };
	}
	private readNote95(bytes: Buffer): void {
		const { decode } = this.book.context;
		if (u16At(bytes, 0) === 0xffff) {
			if (this.openNote) {
				this.openNote.text += decode(bytes.subarray(6, 6 + u16At(bytes, 4)));
			}
			return;
		}
		this.closeNote();
		this.openNote = { r: u16At(bytes, 0), c: u16At(bytes, 2), text: decode(bytes.subarray(6)), length: u16At(bytes, 4) };
	}
	private closeNote(): void {
		if (this.openNote) {
			this.addNote(this.openNote, this.openNote.text);
		}
	}
	private addNote(cell: { r: number; c: number }, text: string): void {
		this.sheet.ops.push({ t: 'note', s: this.sheet.id, r: cell.r, c: cell.c, text });
	}
	writeNotes(): void {
		this.closeNote();
		for (const cell of this.noteCells) {
			const text = this.noteTexts.get(cell.id);
			if (text) {
				this.addNote(cell, text);
			}
		}
	}

	private addPicture(placed: Placed): void {
		const { sheet } = this;
		const picture = placed.picture === undefined ? undefined : this.book.pictures[placed.picture - 1];
		if (!picture) {
			this.book.out.lost.add('pictures');
			return;
		}
		sheet.ops.push({ t: 'thing', do: 'picture', s: sheet.id, data: picture.data, ext: picture.ext, ...anchorOf(placed, sheet) });
	}
	/** `placed`: undefined for a chart that is the whole sheet. */
	addChart(records: BiffRecord[], placed: Placed | undefined): void {
		const { sheet } = this;
		const { context, references, out } = this.book;
		const chart = chartOf(
			records,
			code => references.formula(code, { r: 0, c: 0 }),
			record => context.textAt(record, 3, record.data[2]),
		);
		if (!chart) {
			out.lost.add('charts');
			return;
		}
		sheet.ops.push({ t: 'chart', s: sheet.id, ...(placed ? anchorOf(placed, sheet) : WHOLE_SHEET), set: chart });
	}
}
