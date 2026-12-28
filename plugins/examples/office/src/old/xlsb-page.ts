import { BinaryRecord, RECORD, RecordReader } from './xlsb-records';
import type { SheetOut } from './xlsx-out';

const PRINT = { centerAcross: 1, centerDown: 2, headings: 4, grid: 8 };
const SETUP = { overThenDown: 1, wide: 2, /** Paper and scale are those of the printer. */ unset: 4, ownFirstPage: 0x80 };

/** How a sheet is printed. */
export class XlsbPage {
	private readonly setup: Record<string, unknown> = {};
	private readonly rowBreaks: number[] = [];
	private readonly colBreaks: number[] = [];
	/** The breaks that are being read. */
	private breaks = this.rowBreaks;
	constructor(private readonly sheet: SheetOut) {}
	/** The sheet is made as small as its pages need; on how many comes later. */
	fitToPages(): void {
		this.setup.fit = { w: 1, h: 1 };
	}

	/** Whether the record is about the page. */
	read({ id, reader }: BinaryRecord): boolean {
		const { setup } = this;
		switch (id) {
			case RECORD.margins:
				for (const side of ['left', 'right', 'top', 'bottom', 'head', 'foot']) {
					setup[side] = reader.f64();
				}
				return true;
			case RECORD.printOptions: {
				const flags = reader.u16();
				setup.midH = !!(flags & PRINT.centerAcross);
				setup.midV = !!(flags & PRINT.centerDown);
				setup.names = !!(flags & PRINT.headings);
				setup.lines = !!(flags & PRINT.grid);
				return true;
			}
			case RECORD.pageSetup:
				this.readSetup(reader);
				return true;
			case RECORD.headerFooter:
				reader.skip(2);
				setup.header = reader.text();
				setup.footer = reader.text();
				return true;
			case RECORD.rowBreaks:
				this.breaks = this.rowBreaks;
				return true;
			case RECORD.colBreaks:
				this.breaks = this.colBreaks;
				return true;
			case RECORD.break:
				this.breaks.push(reader.u32());
				return true;
			default:
				return false;
		}
	}
	private readSetup(reader: RecordReader): void {
		const { setup } = this;
		const paper = reader.u32();
		const scale = reader.u32();
		reader.skip(12);
		const firstPage = reader.i32();
		const pagesWide = reader.u32();
		const pagesHigh = reader.u32();
		const flags = reader.u16();
		setup.over = !!(flags & SETUP.overThenDown);
		setup.wide = !!(flags & SETUP.wide);
		if (!(flags & SETUP.unset)) {
			setup.paper = paper || undefined;
			setup.scale = scale >= 10 && scale <= 400 ? scale : undefined;
		}
		if (flags & SETUP.ownFirstPage) {
			setup.from = firstPage;
		}
		if (setup.fit) {
			setup.fit = { w: pagesWide, h: pagesHigh };
		}
	}

	write(): void {
		const { rowBreaks, colBreaks, sheet } = this;
		const told = Object.entries(this.setup).filter(([, value]) => value !== false && value !== undefined && value !== '');
		if (told.length || rowBreaks.length || colBreaks.length) {
			sheet.ops.push({ t: 'page', s: sheet.id, set: { ...Object.fromEntries(told), rows: rowBreaks, cols: colBreaks } });
		}
	}
}
