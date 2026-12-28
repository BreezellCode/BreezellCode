import { Package } from '../core/zip';
import { INDEXED, themeColors } from '../engine/styles';
import { tinted } from '../engine/tint';
import { Reader, BiffRecord } from './biff';
import { RECORD, u16At, XlsContext } from './xls-context';
import { alignmentOf, fillOf, fontOf, sideOf } from './xls-looks';
import { borderXml, Font, fontXml, Side } from './xlsx-out';

/** A colour as newer programs mean it: of the theme (kind 3) or its own (kind 2). */
interface FineColor {
	kind: number;
	tint: number;
	b: Buffer;
}
/** What the fine colours of a look are for. */
const PURPOSE = { foreground: 4, background: 5, top: 7, bottom: 8, left: 9, right: 10, diagonal: 11, text: 13 };
/** What the two versions write in different ways. */
interface CellFrame {
	border: string;
	fill: string | undefined;
	rotation: number | undefined;
	indent: number;
	isShrunk: boolean;
}

/** The looks of cells in an old workbook: fonts, number formats, colours and what is made of them. */
export class XlsStyles {
	readonly palette = INDEXED.slice(0, 64);
	private readonly fonts: Font[] = [];
	private readonly formats = new Map<number, string>();
	private readonly xfs: Buffer[] = [];
	/** The new number of each look that was asked for. */
	private readonly looks = new Map<number, number>();
	/** Colours beside the nearest of the old list: by look and by what they are for. */
	private readonly fineColors = new Map<number, Map<number, FineColor>>();
	private themeParts?: Buffer[];
	private theme = themeColors(undefined);
	constructor(private readonly context: XlsContext) {}

	/** Whether the record is about looks. */
	read(record: BiffRecord): boolean {
		const { data: bytes } = record;
		switch (record.id) {
			case RECORD.font:
				this.fonts.push(this.fontIn(record));
				return true;
			case RECORD.format: {
				const reader = new Reader(record, 2);
				this.formats.set(
					u16At(bytes, 0),
					this.context.kind === 8 ? reader.letters(reader.u16()) : this.context.decode(bytes.subarray(3, 3 + bytes[2])),
				);
				return true;
			}
			case RECORD.look:
				this.xfs.push(bytes);
				return true;
			case RECORD.palette: {
				const count = u16At(bytes, 0);
				for (let i = 0; i < count && i < 56 && 6 + i * 4 <= bytes.length; i++) {
					this.palette[8 + i] = bytes.toString('hex', 2 + i * 4, 5 + i * 4).toUpperCase();
				}
				return true;
			}
			case RECORD.lookColors:
				this.readFineColors(bytes);
				return true;
			case RECORD.theme:
				if (bytes.length > 16) {
					this.themeParts = [bytes.subarray(16)];
				}
				return true;
			case RECORD.themeRest:
				this.themeParts?.push(bytes.subarray(12));
				return true;
			default:
				return false;
		}
	}
	/** When all records are read: the look that cells have where nothing is said comes first. */
	finish(): void {
		if (this.themeParts) {
			try {
				const themePackage = new Package(Buffer.concat(this.themeParts));
				const themePart = themePackage.names.find(name => /theme\d*\.xml$/.test(name));
				this.theme = themeColors(themePart && themePackage.text(themePart));
			} catch {
				/* the usual colours do */
			}
		}
		this.look(this.xfs.findIndex(xf => !(u16At(xf, 4) & 4)));
	}
	private fontIn(record: BiffRecord): Font {
		const { data: bytes } = record;
		return fontOf({
			name: this.context.textAt(record, 15, bytes[14]).replace(/\0[\s\S]*$/, ''),
			height: u16At(bytes, 0),
			flags: u16At(bytes, 2),
			weight: u16At(bytes, 6),
			raised: u16At(bytes, 8),
			underline: bytes[10],
			color: this.color(u16At(bytes, 4)),
		});
	}
	private readFineColors(bytes: Buffer): void {
		const colors = new Map<number, FineColor>();
		for (let k = 0, offset = 20; k < u16At(bytes, 18) && offset + 4 <= bytes.length; k++) {
			const length = u16At(bytes, offset + 2);
			if (length >= 12) {
				colors.set(u16At(bytes, offset), {
					kind: u16At(bytes, offset + 4),
					tint: bytes.readInt16LE(offset + 6) / 32767,
					b: bytes.subarray(offset + 8, offset + 12),
				});
			}
			offset += length || 4;
		}
		this.fineColors.set(u16At(bytes, 14), colors);
	}

	// --- colours ---
	private fineColor(xfIndex: number, purpose: number): string | undefined {
		const color = this.fineColors.get(xfIndex)?.get(purpose);
		const rgb =
			color?.kind === 2
				? color.b.toString('hex', 0, 3).toUpperCase()
				: color?.kind === 3
					? this.theme[color.b.readUInt32LE(0)]
					: undefined;
		return rgb && tinted(rgb, color!.tint).replace('#', '').toUpperCase();
	}
	/** A colour by its number; the list of them may come after what uses it. 64 is the ink of the screen, 65 its paper. */
	private color(index: number): string | undefined {
		return index < 64 || index === 65 ? String(index) : undefined;
	}
	private rgb(colorIndex: string | undefined): string | undefined {
		return colorIndex === undefined ? undefined : colorIndex === '65' ? 'FFFFFF' : this.palette[+colorIndex];
	}
	rgbOf(colorIndex: number): string | undefined {
		return this.rgb(this.color(colorIndex));
	}

	font(index: number): Font | undefined {
		const font = this.fonts[index > 4 ? index - 1 : index];
		return font && { ...font, color: this.rgb(font.color) };
	}
	/** The look of a cell by its number in the old file. */
	look(index: number): number {
		const known = this.looks.get(index);
		if (known !== undefined) {
			return known;
		}
		const xf = this.xfs[index];
		if (!xf) {
			return 0;
		}
		const format = u16At(xf, 2);
		const protection = u16At(xf, 4);
		const alignment = xf[6];
		const { border, fill, rotation, indent, isShrunk } = this.context.kind === 5 ? this.frame95(index, xf) : this.frame97(index, xf);
		const font = this.font(u16At(xf, 0)) ?? { name: 'Arial', size: 10 };
		const id = this.context.out.lookId({
			font: fontXml({ ...font, color: this.fineColor(index, PURPOSE.text) ?? font.color }),
			fill,
			border,
			format: this.formats.get(format) ?? format,
			align: alignmentOf({
				across: alignment & 7,
				down: (alignment >> 4) & 7,
				isWrapped: !!(alignment & 8),
				rotation,
				indent,
				isShrunk,
			}),
			open: !(protection & 1),
			veiled: !!(protection & 2),
		});
		this.looks.set(index, id);
		return id;
	}
	private side(xfIndex: number, style: number, colorIndex: number, purpose = 0): Side | undefined {
		return sideOf(style, this.fineColor(xfIndex, purpose) ?? this.rgbOf(colorIndex));
	}
	private fill(xfIndex: number, pattern: number, colors: number): string | undefined {
		return fillOf(
			pattern,
			this.fineColor(xfIndex, PURPOSE.foreground) ?? this.rgbOf(colors & 127),
			this.fineColor(xfIndex, PURPOSE.background) ?? this.rgbOf((colors >> 7) & 127),
		);
	}
	private frame95(index: number, xf: Buffer): CellFrame {
		const orientation = xf[7] & 3;
		const fillColors = u16At(xf, 8);
		const fillAndBottom = u16At(xf, 10);
		const topAndSides = u16At(xf, 12);
		const sideColors = u16At(xf, 14);
		return {
			border: borderXml({
				bottom: this.side(index, (fillAndBottom >> 6) & 7, (fillAndBottom >> 9) & 127),
				top: this.side(index, topAndSides & 7, (topAndSides >> 9) & 127),
				left: this.side(index, (topAndSides >> 3) & 7, sideColors & 127),
				right: this.side(index, (topAndSides >> 6) & 7, (sideColors >> 7) & 127),
			}),
			fill: this.fill(index, fillAndBottom & 63, fillColors),
			rotation: [0, 255, 90, 180][orientation],
			indent: 0,
			isShrunk: false,
		};
	}
	private frame97(index: number, xf: Buffer): CellFrame {
		const sideBits = xf.readUInt32LE(10);
		const topBits = xf.readUInt32LE(14);
		return {
			border: borderXml({
				left: this.side(index, sideBits & 15, (sideBits >>> 16) & 127, PURPOSE.left),
				right: this.side(index, (sideBits >> 4) & 15, (sideBits >>> 23) & 127, PURPOSE.right),
				top: this.side(index, (sideBits >> 8) & 15, topBits & 127, PURPOSE.top),
				bottom: this.side(index, (sideBits >> 12) & 15, (topBits >> 7) & 127, PURPOSE.bottom),
				diagonal: this.side(index, (topBits >>> 21) & 15, (topBits >>> 14) & 127, PURPOSE.diagonal),
				down: !!((sideBits >>> 30) & 1),
				up: !!(sideBits >>> 31),
			}),
			fill: this.fill(index, topBits >>> 26, u16At(xf, 18)),
			rotation: xf[7],
			indent: xf[8] & 15,
			isShrunk: !!(xf[8] & 16),
		};
	}
}
