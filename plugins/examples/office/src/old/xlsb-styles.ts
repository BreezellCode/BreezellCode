import { INDEXED, themeColors } from '../engine/styles';
import { tinted } from '../engine/tint';
import type { XlsbFile } from './xlsb-file';
import { BinaryRecord, RECORD, RecordReader } from './xlsb-records';
import { alignmentOf, fillOf, fontOf, isBold, RuleLook, ruleFillOf, ruleSideOf, sideOf } from './xls-looks';
import { borderXml, Font, fontXml, Side } from './xlsx-out';

/** Where a colour comes from. */
const COLOR = { listed: 1, own: 2, theme: 3 };
/** In the list of colours: the paper of the screen. */
const PAPER = 65;
/** What a rule changes, by the numbers of its parts. */
const CHANGE = { pattern: 0, foreground: 1, background: 2, color: 5, top: 6, right: 9, weight: 25, underline: 26, italic: 28, strike: 29 };
const RULE_SIDES = ['top', 'bottom', 'left', 'right'] as const;
/** Bits of a look. */
const LOOK = { wrapped: 64, shrunk: 256, locked: 4096, veiled: 8192 };

/** The looks of cells in a binary workbook. */
export class XlsbStyles {
	private readonly theme: string[];
	private readonly fonts: Font[] = [];
	private readonly formats = new Map<number, string>();
	private readonly fills: (string | undefined)[] = [];
	private readonly borders: string[] = [];
	private readonly xfs: Buffer[] = [];
	private readonly ruleLooks: RuleLook[] = [];
	/** The new number of each look that was asked for. */
	private readonly looks = new Map<number, number>();
	/** Looks of named styles are written as those of cells are, and only the latter count. */
	private isAtCells = false;
	constructor(private readonly file: XlsbFile) {
		const part = file.part('theme');
		this.theme = themeColors(part && file.pkg.text(part));
	}
	read(): void {
		const { file } = this;
		for (const record of file.records(file.part('styles'))) {
			file.out.safe(() => this.readRecord(record));
		}
		// the look that cells have where nothing is said comes first
		this.look(0);
	}
	private readRecord({ id, reader }: BinaryRecord): void {
		switch (id) {
			case RECORD.format:
				this.formats.set(reader.u16(), reader.text());
				break;
			case RECORD.font:
				this.fonts.push(this.fontIn(reader));
				break;
			case RECORD.fill:
				this.fills.push(fillOf(reader.u32(), this.color(reader), this.color(reader)));
				break;
			case RECORD.border:
				this.borders.push(this.borderIn(reader));
				break;
			case RECORD.looksOfCells:
				this.isAtCells = true;
				break;
			case RECORD.looksOfCellsEnd:
				this.isAtCells = false;
				break;
			case RECORD.look:
				if (this.isAtCells) {
					this.xfs.push(reader.bytes);
				}
				break;
			case RECORD.ruleLook:
				this.ruleLooks.push(this.ruleLookIn(reader));
				break;
		}
	}
	private fontIn(reader: RecordReader): Font {
		const height = reader.u16();
		const flags = reader.u16();
		const weight = reader.u16();
		const raised = reader.u16();
		const underline = reader.u8();
		reader.skip(3);
		const color = this.color(reader);
		reader.skip(1);
		return fontOf({ name: reader.text(), height, flags, weight, raised, underline, color });
	}
	private borderIn(reader: RecordReader): string {
		const flags = reader.u8();
		const readSide = (): Side | undefined => {
			const style = reader.u8();
			reader.skip(1);
			return sideOf(style, this.color(reader));
		};
		const top = readSide();
		const bottom = readSide();
		const left = readSide();
		const right = readSide();
		return borderXml({ top, bottom, left, right, diagonal: readSide(), down: !!(flags & 1), up: !!(flags & 2) });
	}
	/** Reads a colour, eight bytes long. */
	color(reader: RecordReader): string | undefined {
		const source = reader.u8() >> 1;
		const index = reader.u8();
		const tint = reader.i16() / 32767;
		const own = reader.take(4).toString('hex', 0, 3).toUpperCase();
		const color =
			source === COLOR.listed
				? index === PAPER
					? 'FFFFFF'
					: INDEXED[index]
				: source === COLOR.theme
					? this.theme[index]
					: source === COLOR.own
						? own
						: undefined;
		return color && tinted(color, tint).replace('#', '').toUpperCase();
	}

	font(index: number): Font | undefined {
		return this.fonts[index];
	}
	/** The look of a cell by its number in the old file. */
	look(index: number): number {
		const known = this.looks.get(index);
		if (known !== undefined) {
			return known;
		}
		const xf = this.xfs[index] ?? Buffer.alloc(16);
		const flags = xf.readUInt16LE(12);
		const format = xf.readUInt16LE(2);
		const id = this.file.out.lookId({
			font: fontXml(this.fonts[xf.readUInt16LE(4)] ?? { name: 'Calibri', size: 11 }),
			fill: this.fills[xf.readUInt16LE(6)],
			border: this.borders[xf.readUInt16LE(8)],
			format: this.formats.get(format) ?? format,
			align: alignmentOf({
				across: flags & 7,
				down: (flags >> 3) & 7,
				isWrapped: !!(flags & LOOK.wrapped),
				rotation: xf[10],
				indent: xf[11],
				isShrunk: !!(flags & LOOK.shrunk),
			}),
			open: !!this.xfs[index] && !(flags & LOOK.locked),
			veiled: !!(flags & LOOK.veiled),
		});
		this.looks.set(index, id);
		return id;
	}

	// --- rules ---
	ruleLook(index: number): RuleLook | undefined {
		return this.ruleLooks[index];
	}
	private ruleLookIn(reader: RecordReader): RuleLook {
		const look: RuleLook = {};
		const fill: { pattern: number; foreground?: string; background?: string } = { pattern: 1 };
		reader.skip(4);
		const count = reader.u16();
		for (let i = 0; i < count && !reader.isDone; i++) {
			const start = reader.offset;
			const kind = reader.u16();
			const end = start + reader.u16();
			switch (kind) {
				case CHANGE.pattern:
					fill.pattern = reader.u8();
					break;
				case CHANGE.foreground:
					fill.foreground = this.color(reader);
					break;
				case CHANGE.background:
					fill.background = this.color(reader);
					break;
				default:
					this.readChange(kind, reader, look);
			}
			reader.offset = end;
		}
		const color = ruleFillOf(fill.pattern, fill.foreground, fill.background);
		return color ? { ...look, fill: `#${color}` } : look;
	}
	/** What a rule changes besides the fill. */
	private readChange(kind: number, reader: RecordReader, look: RuleLook): void {
		const readColor = () => {
			const color = this.color(reader);
			return color && `#${color}`;
		};
		if (kind >= CHANGE.top && kind <= CHANGE.right) {
			const color = readColor();
			const side = ruleSideOf(reader.u16(), color);
			if (side) {
				look[RULE_SIDES[kind - CHANGE.top]] = side;
			}
			return;
		}
		switch (kind) {
			case CHANGE.color:
				look.color = readColor();
				break;
			case CHANGE.weight:
				look.bold = isBold(reader.u16());
				break;
			case CHANGE.underline:
				look.underline = reader.u16() > 0;
				break;
			case CHANGE.italic:
				look.italic = reader.u8() > 0;
				break;
			case CHANGE.strike:
				look.strike = reader.u8() > 0;
				break;
		}
	}
}
