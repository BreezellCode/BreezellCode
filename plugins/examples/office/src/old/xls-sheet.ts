import { cellName } from '../engine/formula';
import { BiffRecord, records } from './biff';
import { ERROR_TEXTS } from './tokens';
import type { XlsBook } from './xls-book';
import { XlsConditions } from './xls-conditions';
import { RECORD, u16At } from './xls-context';
import type { Placed } from './xls-drawing';
import { XlsFormulas } from './xls-formulas';
import { XlsLinks } from './xls-links';
import { XlsObjects } from './xls-objects';
import { XlsPage } from './xls-page';
import { unpackedNumber } from './xls-values';
import { Attrs, SheetOut, Value } from './xlsx-out';

/** Of a part of the file: it is a chart. */
const CHART_PART = 0x20;
/** How wide columns are in xlsx where nothing is said, in letters. */
const USUAL_WIDTH = 8 + 5 / 7;

/** Reads one sheet of an old workbook, record by record. */
export class XlsSheetReader {
	private readonly formulas: XlsFormulas;
	private readonly page: XlsPage;
	private readonly objects: XlsObjects;
	private readonly links: XlsLinks;
	private readonly conditions: XlsConditions;
	private hasFrozenPane = false;
	private defaultWidth: number | undefined;
	/** `sheetNumber`: counted from 1, as names count them. */
	constructor(
		private readonly book: XlsBook,
		private readonly sheet: SheetOut,
		private readonly sheetNumber: number,
	) {
		this.formulas = new XlsFormulas(book, sheet);
		this.page = new XlsPage(book.context, sheet);
		this.objects = new XlsObjects(book, sheet);
		this.links = new XlsLinks(book.context, sheet);
		this.conditions = new XlsConditions(book, sheet);
	}

	/** `offset`: where the sheet begins in the file. */
	read(offset: number): void {
		let depth = 0;
		let chart: { records: BiffRecord[]; at: Placed | undefined } | undefined;
		for (const record of records(this.book.bytes, offset)) {
			if (record.id === RECORD.begin) {
				depth++;
				if (depth === 2 || (depth === 1 && u16At(record.data, 2) === CHART_PART)) {
					chart = { records: [], at: this.objects.lastPlace };
				}
			} else if (record.id === RECORD.end) {
				if (chart && depth <= 2) {
					this.objects.addChart(chart.records, depth === 1 ? undefined : chart.at);
					chart = undefined;
				}
				if (!--depth) {
					break;
				}
			} else if (chart) {
				chart.records.push(record);
			} else if (depth <= 1) {
				this.book.out.safe(() => this.readRecord(record));
			}
		}
		this.formulas.write();
		if (this.defaultWidth !== undefined && Math.abs(this.defaultWidth - USUAL_WIDTH) > 0.01) {
			this.sheet.defaults.defaultColWidth = +this.defaultWidth.toFixed(4);
		}
		this.objects.writeNotes();
		this.links.write();
		this.page.write();
		this.conditions.writeFilter(this.sheetNumber);
	}
	private readRecord(record: BiffRecord): void {
		const isRead =
			this.readCell(record) ||
			this.formulas.read(record) ||
			this.readLayout(record) ||
			this.readView(record) ||
			this.page.read(record) ||
			this.objects.read(record) ||
			this.links.read(record) ||
			this.conditions.read(record);
		if (!isRead && record.id === RECORD.pivot) {
			this.book.out.lost.add('pivots');
		}
	}

	// --- cells ---
	private readCell(record: BiffRecord): boolean {
		const { data: bytes } = record;
		switch (record.id) {
			case RECORD.blank:
				this.putCell(bytes);
				return true;
			case RECORD.blanks:
				for (let offset = 4, col = u16At(bytes, 2); offset + 4 <= bytes.length; offset += 2, col++) {
					this.put(u16At(bytes, 0), col, u16At(bytes, offset));
				}
				return true;
			case RECORD.number:
				this.putCell(bytes, bytes.readDoubleLE(6));
				return true;
			case RECORD.packedNumber:
				this.putCell(bytes, unpackedNumber(bytes.readInt32LE(6)));
				return true;
			case RECORD.packedNumbers:
				for (let offset = 4, col = u16At(bytes, 2); offset + 8 <= bytes.length; offset += 6, col++) {
					this.put(u16At(bytes, 0), col, u16At(bytes, offset), unpackedNumber(bytes.readInt32LE(offset + 2)));
				}
				return true;
			case RECORD.sharedText: {
				const text = this.book.sharedTexts[bytes.readUInt32LE(6)];
				this.putCell(bytes, text === undefined ? undefined : { text });
				return true;
			}
			case RECORD.text:
			case RECORD.richText:
				this.putCell(bytes, { text: this.textIn(record) });
				return true;
			case RECORD.boolean:
				this.putCell(bytes, bytes[7] ? { err: ERROR_TEXTS[bytes[6]] ?? '#N/A' } : !!bytes[6]);
				return true;
			default:
				return false;
		}
	}
	private put(row: number, col: number, xfIndex: number, value?: Value): void {
		this.sheet.put(row, col, this.book.styles.look(xfIndex), value);
	}
	/** Row, column and look stand first in the record of a cell. */
	private putCell(bytes: Buffer, value?: Value): void {
		this.put(u16At(bytes, 0), u16At(bytes, 2), u16At(bytes, 4), value);
	}
	private textIn(record: BiffRecord): number {
		const { data: bytes } = record;
		const isExcel95 = this.book.context.kind === 5;
		const length = u16At(bytes, 6);
		const text = this.book.context.textAt(record, 8, length);
		const textEnd = 8 + length;
		const runCount = record.id === RECORD.richText && isExcel95 ? (bytes[textEnd] ?? 0) : 0;
		const runs = Array.from({ length: runCount }, (_, i) => ({
			at: bytes[textEnd + 1 + i * 2],
			font: bytes[textEnd + 2 + i * 2],
		}));
		return this.book.richText(text, runs);
	}

	// --- rows, columns and the view ---
	private readLayout(record: BiffRecord): boolean {
		const { data: bytes } = record;
		const { sheet } = this;
		switch (record.id) {
			case RECORD.row:
				this.readRow(bytes);
				return true;
			case RECORD.columns:
				this.readColumns(bytes);
				return true;
			case RECORD.columnLetters:
				this.defaultWidth ??= u16At(bytes, 0) + 5 / 7;
				return true;
			case RECORD.columnWidth:
				this.defaultWidth = u16At(bytes, 0) / 256;
				return true;
			case RECORD.rowDefaults: {
				const flags = u16At(bytes, 0);
				sheet.defaults.defaultRowHeight = u16At(bytes, 2) / 20;
				if (flags & 1) {
					sheet.defaults.customHeight = 1;
				}
				if (flags & 2) {
					sheet.defaults.zeroHeight = 1;
				}
				return true;
			}
			case RECORD.merges:
				sheet.merges.push(
					...this.book.context.areasAt(bytes, 0).map(area => `${cellName(area.r1, area.c1)}:${cellName(area.r2, area.c2)}`),
				);
				return true;
			default:
				return false;
		}
	}
	private readRow(bytes: Buffer): void {
		const flags = bytes.readUInt32LE(12);
		const heightBits = u16At(bytes, 6);
		const isOwnHeight = !(heightBits & 0x8000);
		const rowProps: Attrs = {
			s: flags & 0x80 ? this.book.styles.look((flags >>> 16) & 0xfff) : undefined,
			customFormat: flags & 0x80 ? 1 : undefined,
			ht: isOwnHeight || flags & 0x40 ? (heightBits & 0x7fff) / 20 : undefined,
			customHeight: flags & 0x40 ? 1 : undefined,
			hidden: flags & 0x20 ? 1 : undefined,
			outlineLevel: flags & 7 || undefined,
			collapsed: flags & 0x10 ? 1 : undefined,
		};
		if (Object.values(rowProps).some(value => value !== undefined)) {
			this.sheet.rows.set(u16At(bytes, 0), rowProps);
		}
	}
	private readColumns(bytes: Buffer): void {
		const flags = u16At(bytes, 8);
		const look = this.book.styles.look(u16At(bytes, 6));
		const firstCol = u16At(bytes, 0);
		const lastCol = Math.min(255, u16At(bytes, 2));
		if (firstCol <= lastCol) {
			this.sheet.cols.push({
				min: firstCol + 1,
				max: lastCol + 1,
				width: u16At(bytes, 4) / 256,
				customWidth: 1,
				style: look || undefined,
				hidden: flags & 1 ? 1 : undefined,
				outlineLevel: (flags >> 8) & 7 || undefined,
				collapsed: flags & 0x1000 ? 1 : undefined,
			});
		}
	}
	private readView(record: BiffRecord): boolean {
		const { data: bytes } = record;
		const { sheet } = this;
		switch (record.id) {
			case RECORD.tabColor: {
				const colorIndex = bytes.readUInt32LE(16) & 127;
				if (colorIndex < 64) {
					sheet.tab = this.book.styles.palette[colorIndex];
				}
				return true;
			}
			case RECORD.view: {
				const flags = u16At(bytes, 0);
				Object.assign(sheet.view, {
					showFormulas: flags & 1 ? 1 : undefined,
					showGridLines: flags & 2 ? undefined : 0,
					showRowColHeaders: flags & 4 ? undefined : 0,
					showZeros: flags & 16 ? undefined : 0,
					rightToLeft: flags & 64 ? 1 : undefined,
				});
				this.hasFrozenPane = !!(flags & 8);
				if (sheet.index === this.book.out.active) {
					sheet.view.tabSelected = 1;
				}
				return true;
			}
			case RECORD.pane: {
				const cols = u16At(bytes, 0);
				const rows = u16At(bytes, 2);
				if (this.hasFrozenPane && (cols || rows)) {
					sheet.pane = {
						xSplit: cols || undefined,
						ySplit: rows || undefined,
						topLeftCell: cellName(u16At(bytes, 4), u16At(bytes, 6)),
						activePane: cols && rows ? 'bottomRight' : cols ? 'topRight' : 'bottomLeft',
						state: 'frozen',
					};
				}
				return true;
			}
			case RECORD.zoom: {
				const zoom = Math.round((u16At(bytes, 0) / (u16At(bytes, 2) || 1)) * 100);
				if (zoom >= 10 && zoom <= 400) {
					sheet.view.zoomScale = zoom;
				}
				return true;
			}
			case RECORD.protection:
				if (u16At(bytes, 0)) {
					sheet.protection = { ...sheet.protection, sheet: 1, objects: 1, scenarios: 1 };
				}
				return true;
			case RECORD.password:
				if (u16At(bytes, 0)) {
					sheet.protection = { ...sheet.protection, password: u16At(bytes, 0).toString(16).toUpperCase().padStart(4, '0') };
				}
				return true;
			default:
				return false;
		}
	}
}
