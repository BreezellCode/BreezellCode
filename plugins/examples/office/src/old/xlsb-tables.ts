import { Area, areaName } from '../engine/formula';
import type { XlsbFile } from './xlsb-file';
import { BinaryRecord, RECORD, RecordReader } from './xlsb-records';
import type { Attrs, SheetOut } from './xlsx-out';

/** What formulas need of a table. */
interface KnownTable {
	name: string;
	cols: string[];
}
/** Which rows of a table a formula means, by its bits. */
const ROWS: Record<number, string[]> = {
	1: ['[#All]'],
	2: ['[#Headers]'],
	6: ['[#Headers]', '[#Data]'],
	8: ['[#Totals]'],
	12: ['[#Data]', '[#Totals]'],
	16: ['[#This Row]'],
};
/** Which columns: all of them, one, or a row of them. */
const COLUMNS = { all: 0, one: 1 };
const GONE = 0x4000;

/** The tables of a binary workbook. They are read before the cells, whose formulas name them by number. */
export class XlsbTables {
	private readonly tables = new Map<number, KnownTable>();
	constructor(private readonly file: XlsbFile) {}
	add(part: string, sheet: SheetOut): void {
		const reading = new TableReading();
		for (const record of this.file.records(part)) {
			this.file.out.safe(() => reading.read(record));
		}
		const { area, id, name, cols, hasHeader, hasTotals, filter, style } = reading;
		if (area && name && cols.length === area.c2 - area.c1 + 1) {
			this.tables.set(id, { name, cols });
			sheet.tables.push({ name, ref: areaName(area), hasHeader: hasHeader, hasTotals: hasTotals, filter, cols, style });
		}
	}
	/** A part of a table as formulas write it. */
	text(tableId: number, flags: number, firstCol: number, lastCol: number): string | undefined {
		const table = this.tables.get(tableId);
		if (!table || flags & GONE) {
			return undefined;
		}
		const columnText = (index: number) => `[${(table.cols[index] ?? '').replace(/['#[\]@]/g, "'$&")}]`;
		const columns = flags & 3;
		const parts = [
			...(ROWS[(flags >> 2) & 31] ?? []),
			...(columns === COLUMNS.all
				? []
				: [columns === COLUMNS.one ? columnText(firstCol) : `${columnText(firstCol)}:${columnText(lastCol)}`]),
		];
		if (parts.length === 1 && columns <= COLUMNS.one) {
			return table.name + parts[0];
		}
		return `${table.name}[${parts.join(',')}]`;
	}
}

/** One table while its part is read. */
class TableReading {
	area?: Area;
	id = 0;
	name = '';
	hasHeader = true;
	hasTotals = false;
	filter?: string;
	style?: Attrs;
	readonly cols: string[] = [];
	read({ id, reader }: BinaryRecord): void {
		switch (id) {
			case RECORD.table:
				this.readHead(reader);
				break;
			case RECORD.tableColumn: {
				reader.skip(24);
				const caption = reader.text();
				this.cols.push(reader.text() || caption);
				break;
			}
			case RECORD.filter:
				this.filter = areaName(reader.area());
				break;
			case RECORD.tableStyle: {
				const flags = reader.u16();
				this.style = {
					name: reader.text() || undefined,
					showFirstColumn: flags & 1,
					showLastColumn: (flags >> 1) & 1,
					showRowStripes: (flags >> 2) & 1,
					showColumnStripes: (flags >> 3) & 1,
				};
				break;
			}
		}
	}
	private readHead(reader: RecordReader): void {
		this.area = reader.area();
		reader.skip(4);
		this.id = reader.u32();
		this.hasHeader = reader.u32() > 0;
		this.hasTotals = reader.u32() > 0;
		reader.skip(32);
		const displayName = reader.text();
		this.name = reader.text() || displayName;
	}
}
