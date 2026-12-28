import { Area, areaName, cellName, MAX_COLS } from '../engine/formula';
import { ERROR_TEXTS } from './tokens';
import type { XlsbBook } from './xlsb-book';
import { XlsbConditions } from './xlsb-conditions';
import { XlsbFormulas } from './xlsb-formulas';
import { XlsbPage } from './xlsb-page';
import { BinaryRecord, RECORD, RecordReader } from './xlsb-records';
import { unpackedNumber } from './xls-values';
import type { Attrs, SheetOut, Value } from './xlsx-out';

const isFormula = (id: number) => id >= RECORD.formulaText && id <= RECORD.formulaError;
const isCell = (id: number) => (id >= RECORD.blank && id <= RECORD.formulaError) || id === RECORD.richText;
/** The numbers of looks have flags above them. */
const LOOK_BITS = 0xffffff;
const NO_WIDTH = 0xffffffff;
/** What a protected sheet allows or not, in the order of the file; whether it is protected at all stands in front. */
const PROTECTIONS =
	'objects scenarios formatCells formatColumns formatRows insertColumns insertRows insertHyperlinks deleteColumns deleteRows selectLockedCells sort autoFilter pivotTables selectUnlockedCells'.split(
		' ',
	);
/** Those that xlsx takes as allowed when it says nothing. */
const USUALLY_ALLOWED = ['objects', 'scenarios', 'selectLockedCells', 'selectUnlockedCells'];

/** Reads one sheet of a binary workbook, record by record. */
export class XlsbSheetReader {
	private readonly relations;
	private readonly formulas: XlsbFormulas;
	private readonly page: XlsbPage;
	private readonly conditions: XlsbConditions;
	/** The row that the cells being read are in. */
	private row = 0;
	private defaultWidth: number | undefined;
	/** `part`: the one with its cells. */
	constructor(
		private readonly book: XlsbBook,
		private readonly sheet: SheetOut,
		private readonly part: string,
	) {
		this.relations = book.file.pkg.relations(part);
		this.formulas = new XlsbFormulas(book, sheet);
		this.page = new XlsbPage(sheet);
		this.conditions = new XlsbConditions(book, sheet);
	}

	read(): void {
		const { file } = this.book;
		for (const record of file.records(this.part)) {
			file.out.safe(() => this.readRecord(record));
		}
		this.formulas.write();
		if (this.defaultWidth !== undefined) {
			this.sheet.defaults.defaultColWidth = +this.defaultWidth.toFixed(4);
		}
		this.page.write();
		for (const relation of this.relations.values()) {
			if (relation.type === 'comments' && !relation.external && file.pkg.has(relation.target)) {
				this.readNotes(relation.target);
			} else if (relation.type === 'pivotTable') {
				file.out.lost.add('pivots');
			}
		}
	}
	private readRecord(record: BinaryRecord): void {
		const { id, reader } = record;
		if (isCell(id)) {
			this.readCell(id, reader);
		} else if (id === RECORD.arrayFormula || id === RECORD.sharedFormula) {
			this.formulas.addShared(id, reader);
		} else if (!this.readLayout(record) && !this.readView(record) && !this.page.read(record) && !this.conditions.read(record)) {
			this.readBesides(record);
		}
	}

	// --- cells ---
	private readCell(id: number, reader: RecordReader): void {
		const cell = { r: this.row, c: reader.u32(), look: this.look(reader) };
		const value = this.valueIn(id, reader);
		if (isFormula(id)) {
			reader.skip(2);
			this.formulas.add({ ...cell, value, ...reader.formula() });
		} else {
			this.sheet.put(cell.r, cell.c, cell.look, value);
		}
	}
	private look(reader: RecordReader): number {
		return this.book.styles.look(reader.u32() & LOOK_BITS);
	}
	private valueIn(id: number, reader: RecordReader): Value | undefined {
		switch (id) {
			case RECORD.packedNumber:
				return unpackedNumber(reader.i32());
			case RECORD.number:
			case RECORD.formulaNumber:
				return reader.f64();
			case RECORD.boolean:
			case RECORD.formulaBoolean:
				return !!reader.u8();
			case RECORD.error:
			case RECORD.formulaError:
				return { err: ERROR_TEXTS[reader.u8()] ?? '#N/A' };
			case RECORD.formulaText:
				return reader.text();
			case RECORD.text:
				return { text: this.book.file.out.textIndex(reader.text()) };
			case RECORD.richText:
				return { text: this.book.richText(reader.rich()) };
			case RECORD.cellSharedText: {
				const text = this.book.sharedTexts[reader.u32()];
				return text === undefined ? undefined : { text };
			}
			default:
				return undefined;
		}
	}

	// --- rows, columns and the view ---
	/** Whether the record is about rows and columns. */
	private readLayout({ id, reader }: BinaryRecord): boolean {
		switch (id) {
			case RECORD.row:
				this.readRow(reader);
				return true;
			case RECORD.columns:
				this.readColumns(reader);
				return true;
			case RECORD.rowDefaults:
				this.readDefaults(reader);
				return true;
			case RECORD.merge: {
				const area = reader.area();
				this.sheet.merges.push(`${cellName(area.r1, area.c1)}:${cellName(area.r2, area.c2)}`);
				return true;
			}
			default:
				return false;
		}
	}
	private readRow(reader: RecordReader): void {
		this.row = reader.u32();
		const lookIndex = reader.u32() & LOOK_BITS;
		const height = reader.u16() / 20;
		reader.skip(1);
		const flags = reader.u8();
		const rowProps: Attrs = {
			s: flags & 64 ? this.book.styles.look(lookIndex) : undefined,
			customFormat: flags & 64 ? 1 : undefined,
			ht: height,
			customHeight: flags & 32 ? 1 : undefined,
			hidden: flags & 16 ? 1 : undefined,
			outlineLevel: flags & 7 || undefined,
			collapsed: flags & 8 ? 1 : undefined,
		};
		this.sheet.rows.set(this.row, rowProps);
	}
	private readColumns(reader: RecordReader): void {
		const firstCol = reader.u32();
		const lastCol = reader.u32();
		const width = reader.u32() / 256;
		const look = this.book.styles.look(reader.u32());
		const flags = reader.u16();
		this.sheet.cols.push({
			min: firstCol + 1,
			max: Math.min(lastCol, MAX_COLS - 1) + 1,
			width,
			customWidth: flags & 2 ? 1 : undefined,
			style: look || undefined,
			hidden: flags & 1 ? 1 : undefined,
			outlineLevel: (flags >> 8) & 7 || undefined,
			collapsed: flags & 0x1000 ? 1 : undefined,
		});
	}
	private readDefaults(reader: RecordReader): void {
		const { defaults } = this.sheet;
		const width = reader.u32();
		const characters = reader.u16();
		defaults.defaultRowHeight = reader.u16() / 20;
		const flags = reader.u16();
		if (width !== NO_WIDTH) {
			this.defaultWidth = width / 256;
		} else if (characters !== 8) {
			this.defaultWidth = characters + 5 / 7;
		}
		if (flags & 1) {
			defaults.customHeight = 1;
		}
		if (flags & 2) {
			defaults.zeroHeight = 1;
		}
	}
	/** Whether the record says how the sheet is shown and guarded. */
	private readView({ id, reader }: BinaryRecord): boolean {
		const { sheet } = this;
		switch (id) {
			case RECORD.sheetOptions: {
				const flags = reader.u16();
				reader.skip(1);
				sheet.tab = this.book.styles.color(reader);
				if (flags & 0x100) {
					this.page.fitToPages();
				}
				sheet.outline = { summaryBelow: flags & 64 ? undefined : 0, summaryRight: flags & 128 ? undefined : 0 };
				return true;
			}
			case RECORD.view:
				this.readWindow(reader);
				return true;
			case RECORD.pane:
				this.readPane(reader);
				return true;
			case RECORD.protection:
				this.readProtection(reader);
				return true;
			default:
				return false;
		}
	}
	private readWindow(reader: RecordReader): void {
		const { sheet } = this;
		const flags = reader.u16();
		Object.assign(sheet.view, {
			showFormulas: flags & 2 ? 1 : undefined,
			showGridLines: flags & 4 ? undefined : 0,
			showRowColHeaders: flags & 8 ? undefined : 0,
			showZeros: flags & 16 ? undefined : 0,
			rightToLeft: flags & 32 ? 1 : undefined,
			tabSelected: sheet.index === this.book.file.out.active ? 1 : undefined,
		});
		const zoom = reader.bytes.length > 19 ? reader.bytes.readUInt16LE(18) : 0;
		if (zoom >= 10 && zoom <= 400) {
			sheet.view.zoomScale = zoom;
		}
	}
	private readPane(reader: RecordReader): void {
		const cols = reader.f64();
		const rows = reader.f64();
		const topRow = reader.u32();
		const leftCol = reader.u32();
		reader.skip(4);
		const isFrozen = reader.u8() & 1;
		if (isFrozen && (cols || rows)) {
			this.sheet.pane = {
				xSplit: cols || undefined,
				ySplit: rows || undefined,
				topLeftCell: cellName(topRow, leftCol),
				activePane: cols && rows ? 'bottomRight' : cols ? 'topRight' : 'bottomLeft',
				state: 'frozen',
			};
		}
	}
	private readProtection(reader: RecordReader): void {
		const password = reader.u16();
		const [isProtected, ...allowed] = Array.from({ length: 1 + PROTECTIONS.length }, () => !reader.isDone && reader.u32() > 0);
		if (!isProtected) {
			return;
		}
		// xlsx only names what is other than usual, and says 1 for what is not allowed
		const told = PROTECTIONS.map((name, index): [string, number | undefined] => [
			name,
			allowed[index] === USUALLY_ALLOWED.includes(name) ? undefined : allowed[index] ? 0 : 1,
		]);
		this.sheet.protection = {
			password: password ? password.toString(16).toUpperCase().padStart(4, '0') : undefined,
			sheet: 1,
			...Object.fromEntries(told),
		};
	}

	// --- what belongs to some of the cells ---
	private readBesides({ id, reader }: BinaryRecord): void {
		const { sheet, relations } = this;
		const { out, pkg } = this.book.file;
		switch (id) {
			case RECORD.link:
				this.readLink(reader);
				break;
			case RECORD.filter:
				sheet.filter = areaName(reader.area());
				break;
			case RECORD.filterColumn:
				out.lost.add('details');
				break;
			case RECORD.drawing: {
				const drawingPart = relations.get(reader.text())?.target;
				if (drawingPart && pkg.has(drawingPart)) {
					sheet.drawing = { from: pkg, part: drawingPart };
				}
				break;
			}
		}
	}
	private readLink(reader: RecordReader): void {
		const area = reader.area();
		const target = this.relations.get(reader.text())?.target ?? '';
		const location = reader.text();
		const tip = reader.text();
		const place = location ? `#${location}` : '';
		if (target || place) {
			this.sheet.links.push({ area, to: target + place, ...(tip ? { tip } : {}) });
		}
	}
	private readNotes(part: string): void {
		const { sheet } = this;
		const { file } = this.book;
		let area: Area | undefined;
		for (const { id, reader } of file.records(part)) {
			file.out.safe(() => {
				if (id === RECORD.noteCell) {
					reader.skip(4);
					area = reader.area();
				} else if (id === RECORD.noteText && area) {
					sheet.ops.push({ t: 'note', s: sheet.id, r: area.r1, c: area.c1, text: reader.rich().text });
				}
			});
		}
	}
}
