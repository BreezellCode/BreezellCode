import { Reader, BiffRecord } from './biff';
import { RECORD, u16At, XlsContext } from './xls-context';
import type { SheetOut } from './xlsx-out';

const USUAL_MARGINS = { left: 0.75, right: 0.75, top: 1, bottom: 1, head: 0.5, foot: 0.5 };

/** How a sheet is printed. */
export class XlsPage {
	private readonly setup: Record<string, unknown> = {};
	private readonly rowBreaks: number[] = [];
	private readonly colBreaks: number[] = [];
	constructor(
		private readonly context: XlsContext,
		private readonly sheet: SheetOut,
	) {}

	/** Whether the record is about the page. */
	read(record: BiffRecord): boolean {
		const { data: bytes } = record;
		const { setup } = this;
		switch (record.id) {
			case RECORD.leftMargin:
				setup.left = bytes.readDoubleLE(0);
				return true;
			case RECORD.rightMargin:
				setup.right = bytes.readDoubleLE(0);
				return true;
			case RECORD.topMargin:
				setup.top = bytes.readDoubleLE(0);
				return true;
			case RECORD.bottomMargin:
				setup.bottom = bytes.readDoubleLE(0);
				return true;
			case RECORD.header:
			case RECORD.footer:
				if (bytes.length) {
					setup[record.id === RECORD.header ? 'header' : 'footer'] =
						this.context.kind === 5
							? this.context.decode(bytes.subarray(1, 1 + bytes[0]))
							: new Reader(record, 2).letters(u16At(bytes, 0));
				}
				return true;
			case RECORD.centerAcross:
				setup.midH = !!u16At(bytes, 0);
				return true;
			case RECORD.centerDown:
				setup.midV = !!u16At(bytes, 0);
				return true;
			case RECORD.printGrid:
				setup.lines = !!u16At(bytes, 0);
				return true;
			case RECORD.printHeadings:
				setup.names = !!u16At(bytes, 0);
				return true;
			case RECORD.sheetOptions: {
				const flags = u16At(bytes, 0);
				if (flags & 0x100) {
					setup.fit = setup.fit ?? { w: 1, h: 1 };
				}
				this.sheet.outline = { summaryBelow: flags & 64 ? undefined : 0, summaryRight: flags & 128 ? undefined : 0 };
				return true;
			}
			case RECORD.pageSetup:
				this.readSetup(bytes);
				return true;
			case RECORD.rowBreaks:
				this.readBreaks(bytes, this.rowBreaks);
				return true;
			case RECORD.colBreaks:
				this.readBreaks(bytes, this.colBreaks);
				return true;
			default:
				return false;
		}
	}
	private readSetup(bytes: Buffer): void {
		const { setup } = this;
		const flags = u16At(bytes, 10);
		if (!(flags & 4)) {
			setup.paper = u16At(bytes, 0) || undefined;
			setup.wide = !(flags & 2);
			if (u16At(bytes, 2) >= 10 && u16At(bytes, 2) <= 400) {
				setup.scale = u16At(bytes, 2);
			}
		}
		setup.over = !!(flags & 1);
		if (flags & 0x80) {
			setup.from = u16At(bytes, 4);
		}
		setup.head = bytes.readDoubleLE(16);
		setup.foot = bytes.readDoubleLE(24);
		if (setup.fit) {
			setup.fit = { w: u16At(bytes, 6), h: u16At(bytes, 8) };
		}
	}
	private readBreaks(bytes: Buffer, breaks: number[]): void {
		const entrySize = this.context.kind === 5 ? 2 : 6;
		for (let i = 0; i < u16At(bytes, 0) && 4 + i * entrySize <= bytes.length; i++) {
			breaks.push(u16At(bytes, 2 + i * entrySize));
		}
	}

	write(): void {
		const { setup, rowBreaks, colBreaks, sheet } = this;
		if (!Object.keys(setup).length && !rowBreaks.length && !colBreaks.length) {
			return;
		}
		const told = Object.entries(setup).filter(([, value]) => value !== false && value !== undefined && value !== '');
		sheet.ops.push({
			t: 'page',
			s: sheet.id,
			set: { ...USUAL_MARGINS, ...Object.fromEntries(told), rows: rowBreaks, cols: colBreaks },
		});
	}
}
