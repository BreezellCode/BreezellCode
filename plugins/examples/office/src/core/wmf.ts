import { emf } from './emf';
import { CODE_PAGES, hex, MAX_ORDERS, Paper, Rect, Thing } from './gdi';
import { decodeCodePage, dibToPng } from './legacy';

/** The orders that are read, by the numbers they have in the file ([MS-WMF] 2.1.1.1). */
const enum Order {
	End = 0,
	SaveState = 0x001e,
	CreatePalette = 0x00f7,
	SetBackMode = 0x0102,
	SetPolyFillMode = 0x0106,
	RestoreState = 0x0127,
	SelectClipRegion = 0x012c,
	SelectObject = 0x012d,
	SetTextAlign = 0x012e,
	CreateDibBrush = 0x0142,
	DeleteObject = 0x01f0,
	CreatePatternBrush = 0x01f9,
	SetBackColor = 0x0201,
	SetTextColor = 0x0209,
	SetWindowOrg = 0x020b,
	SetWindowExt = 0x020c,
	OffsetWindowOrg = 0x020f,
	LineTo = 0x0213,
	MoveTo = 0x0214,
	CreatePen = 0x02fa,
	CreateFont = 0x02fb,
	CreateBrush = 0x02fc,
	Polygon = 0x0324,
	Polyline = 0x0325,
	ScaleWindowExt = 0x0410,
	IntersectClipRect = 0x0416,
	Ellipse = 0x0418,
	Rectangle = 0x041b,
	TextOut = 0x0521,
	PolyPolygon = 0x0538,
	RoundRect = 0x061c,
	PatternBlt = 0x061d,
	CreateRegion = 0x06ff,
	Arc = 0x0817,
	Pie = 0x081a,
	Chord = 0x0830,
	BitBlt = 0x0922,
	DibBitBlt = 0x0940,
	ExtTextOut = 0x0a32,
	DibStretchBlt = 0x0b41,
	SetDibToDevice = 0x0d33,
	StretchDib = 0x0f43,
}
/** The first bytes of a WMF that says how large it is. */
export const PLACEABLE = 0x9ac6cdd7;

/** Newer programs put the whole picture as EMF into the notes of a WMF; it is the better one. */
function embeddedEmf(bytes: Buffer): Buffer | undefined {
	const parts: Buffer[] = [];
	let record = bytes.readUInt32LE(0) === PLACEABLE ? 22 : 0;
	let size = 0;
	record += bytes.readUInt16LE(record + 2) * 2;
	while (record + 44 <= bytes.length) {
		const recordSize = bytes.readUInt32LE(record) * 2;
		if (
			recordSize < 6 ||
			record + recordSize > bytes.length ||
			bytes.readUInt16LE(record + 4) !== 0x0626 ||
			bytes.readUInt16LE(record + 6) !== 15 ||
			recordSize < 44 ||
			bytes.readUInt32LE(record + 10) !== 0x43464d57
		) {
			break;
		}
		size = bytes.readUInt32LE(record + 40);
		parts.push(bytes.subarray(record + 44, record + 44 + bytes.readUInt32LE(record + 32)));
		record += recordSize;
	}
	const picture = Buffer.concat(parts);
	return size > 108 && picture.length === size && picture.readUInt32LE(40) === 0x464d4520 ? picture : undefined;
}

/** One WMF picture. While an order is done, `args` is where what it says begins and `end` where it ends; its numbers stand in reverse, the last one first. */
class Wmf {
	private readonly paper = new Paper();
	private readonly firstRecord: number;
	private readonly viewSize: [number, number];
	private args = 0;
	private end = 0;
	constructor(private readonly bytes: Buffer) {
		const { paper } = this;
		const { state: firstState } = paper;
		let record = 0;
		if (bytes.readUInt32LE(0) === PLACEABLE) {
			const [left, top, right, bottom] = [6, 8, 10, 12].map(offset => this.int16(offset));
			if (right !== left && bottom !== top) {
				const [width, height] = [Math.abs(right - left), Math.abs(bottom - top)];
				paper.box = [0, 0, width, height];
				Object.assign(firstState, {
					windowX: left,
					windowY: top,
					windowWidth: right - left,
					windowHeight: bottom - top,
					viewportWidth: width,
					viewportHeight: height,
				});
			}
			record = 22;
		}
		this.firstRecord = record + this.uint16(record + 2) * 2;
		this.viewSize = [firstState.viewportWidth, firstState.viewportHeight];
	}
	draw(): string | undefined {
		const { bytes, paper } = this;
		for (let record = this.firstRecord, count = 0; record + 6 <= bytes.length && count < MAX_ORDERS; count++) {
			const size = this.uint32(record) * 2;
			const order = this.uint16(record + 4);
			this.end = record + size;
			this.args = record + 6;
			if (size < 6 || this.end > bytes.length || order === Order.End) {
				break;
			}
			this.changeState(order);
			this.changeThings(order);
			this.drawShape(order);
			this.drawPicture(order, size);
			record = this.end;
		}
		return paper.isEmpty ? undefined : paper.toSvg();
	}

	private int16(offset: number): number {
		return this.bytes.readInt16LE(offset);
	}
	private uint16(offset: number): number {
		return this.bytes.readUInt16LE(offset);
	}
	private uint32(offset: number): number {
		return this.bytes.readUInt32LE(offset);
	}
	/** The number at this place of what the order says; 0 when it is too short. */
	private arg(index: number): number {
		return this.args + index * 2 + 2 <= this.end ? this.int16(this.args + index * 2) : 0;
	}
	/** Four numbers that stand in reverse, the last of them at this place: the edges of a box, or a place and a size. */
	private fourAt(index: number): Rect {
		return [this.arg(index + 3), this.arg(index + 2), this.arg(index + 1), this.arg(index)];
	}
	/** An object gets the first number that is free. */
	private keepThing(thing: Thing): void {
		const { things } = this.paper;
		let slot = 0;
		while (things[slot]) {
			slot++;
		}
		things[slot] = thing;
	}

	/** What the orders after it are drawn with: units and places, colors and rules. */
	private changeState(order: number): void {
		const { args, paper, viewSize } = this;
		const state = paper.state;
		switch (order) {
			case Order.SetBackColor:
				state.backColor = hex(this.uint32(args));
				break;
			case Order.SetTextColor:
				state.textColor = hex(this.uint32(args));
				break;
			case Order.SetBackMode:
				state.solid = this.uint16(args) === 2;
				break;
			case Order.SetPolyFillMode:
				state.fillRule = this.uint16(args) === 2 ? 'nonzero' : 'evenodd';
				break;
			case Order.SetTextAlign:
				state.align = this.uint16(args);
				break;
			case Order.SetWindowOrg:
				state.windowX = this.arg(1);
				state.windowY = this.arg(0);
				break;
			case Order.OffsetWindowOrg:
				state.windowX += this.arg(1);
				state.windowY += this.arg(0);
				break;
			case Order.SetWindowExt:
				if (this.arg(1) && this.arg(0)) {
					state.windowWidth = this.arg(1);
					state.windowHeight = this.arg(0);
					if (!paper.box) {
						viewSize[0] = Math.abs(this.arg(1));
						viewSize[1] = Math.abs(this.arg(0));
						paper.box = [0, 0, viewSize[0], viewSize[1]];
					}
					state.viewportWidth = viewSize[0];
					state.viewportHeight = viewSize[1];
				}
				break;
			case Order.ScaleWindowExt:
				if (this.arg(0) && this.arg(2)) {
					state.windowHeight *= this.arg(1) / this.arg(0);
					state.windowWidth *= this.arg(3) / this.arg(2);
				}
				break;
			case Order.SaveState:
				paper.save();
				break;
			case Order.RestoreState:
				paper.restore(this.arg(0));
				break;
			case Order.IntersectClipRect:
				paper.clip(paper.rect(...this.fourAt(0)));
				break;
			case Order.SelectClipRegion:
				paper.clip(undefined);
				break;
		}
	}

	/** Pens, brushes and fonts, which are picked by the number they got. */
	private changeThings(order: number): void {
		const { args, bytes, end, paper } = this;
		switch (order) {
			case Order.SelectObject:
				paper.selectThing(paper.things[this.uint16(args)]);
				break;
			case Order.DeleteObject:
				paper.things[this.uint16(args)] = undefined;
				break;
			case Order.CreatePen:
				this.keepThing(paper.makePen(this.uint16(args), this.arg(1), this.uint32(args + 6)));
				break;
			case Order.CreateBrush:
				this.keepThing(paper.makeBrush(this.uint16(args), this.uint32(args + 2), this.uint16(args + 6)));
				break;
			case Order.CreatePalette:
			case Order.CreateRegion:
				this.keepThing({ kind: 'other' });
				break;
			case Order.CreatePatternBrush:
				this.keepThing({ kind: 'brush', fill: '#808080' });
				break;
			case Order.CreateDibBrush:
				this.keepThing(paper.patternBrush(bytes.subarray(args + 4, end)));
				break;
			case Order.CreateFont: {
				const charset = bytes[args + 13];
				this.keepThing({
					kind: 'font',
					height: this.arg(0),
					angle: this.arg(2),
					heavy: this.arg(4) >= 600,
					italic: !!bytes[args + 10],
					under: !!bytes[args + 11],
					strike: !!bytes[args + 12],
					charset: charset,
					face: decodeCodePage(bytes.subarray(args + 18, Math.min(end, args + 50)), CODE_PAGES[charset] ?? 1252).split('\0')[0],
				});
				break;
			}
		}
	}

	private drawShape(order: number): void {
		const { args, end, paper } = this;
		switch (order) {
			case Order.MoveTo:
				paper.moveTo(this.arg(1), this.arg(0));
				break;
			case Order.LineTo:
				paper.drawOn(`L${paper.pointText(this.arg(1), this.arg(0))}`, this.arg(1), this.arg(0));
				break;
			case Order.Polygon:
			case Order.Polyline: {
				const points: number[] = [];
				for (let index = 1; index <= this.uint16(args) * 2 && args + index * 2 + 2 <= end; index++) {
					points.push(this.arg(index));
				}
				paper.draw(paper.polygon(points, order === Order.Polygon), order === Order.Polygon);
				break;
			}
			case Order.PolyPolygon:
				this.drawPolygons();
				break;
			case Order.Rectangle:
				paper.draw(paper.rect(...this.fourAt(0)), true);
				break;
			case Order.Ellipse:
				paper.draw(`${paper.arc(...this.fourAt(0), 0, 2 * Math.PI)}Z`, true);
				break;
			case Order.RoundRect:
				paper.draw(paper.round(...this.fourAt(2), this.arg(1), this.arg(0)), true);
				break;
			case Order.Arc:
			case Order.Pie:
			case Order.Chord: {
				const shape = order === Order.Arc ? 'arc' : order === Order.Pie ? 'pie' : 'chord';
				paper.draw(
					paper.arcShape(shape, ...this.fourAt(4), this.arg(3), this.arg(2), this.arg(1), this.arg(0)),
					order !== Order.Arc,
				);
				break;
			}
		}
	}
	private drawPolygons(): void {
		const { args, end, paper } = this;
		const groupCount = this.uint16(args);
		let next = 1 + groupCount;
		let outline = '';
		for (let group = 0; group < groupCount; group++) {
			const points: number[] = [];
			const pointCount = args + group * 2 + 4 <= end ? this.uint16(args + 2 + group * 2) : 0;
			for (let index = 0; index < pointCount * 2 && args + (next + index) * 2 + 2 <= end; index++) {
				points.push(this.arg(next + index));
			}
			next += pointCount * 2;
			outline += paper.polygon(points, true);
		}
		paper.draw(outline, true);
	}

	private drawPicture(order: number, size: number): void {
		const { args, bytes, end, paper } = this;
		const words = size / 2 - 3;
		switch (order) {
			case Order.TextOut:
				this.drawText();
				break;
			case Order.ExtTextOut:
				this.drawSpacedText();
				break;
			case Order.PatternBlt:
				paper.fillPlace(this.uint32(args), this.arg(5), this.arg(4), this.arg(3), this.arg(2));
				break;
			case Order.DibBitBlt:
			case Order.BitBlt:
				if (words === 9 || words === (order >> 8) + 3) {
					paper.fillPlace(this.uint32(args), this.arg(8), this.arg(7), this.arg(6), this.arg(5));
				} else if (order === Order.DibBitBlt) {
					const png = dibToPng(bytes.subarray(args + 16, end));
					paper.drawImage(png, this.arg(7), this.arg(6), this.arg(5), this.arg(4), this.uint32(args), [
						this.arg(3),
						this.arg(2),
						this.arg(5),
						this.arg(4),
					]);
				}
				break;
			case Order.DibStretchBlt:
				if (words > 11) {
					const png = dibToPng(bytes.subarray(args + 20, end));
					paper.drawImage(png, this.arg(9), this.arg(8), this.arg(7), this.arg(6), this.uint32(args), this.fourAt(2));
				} else {
					paper.fillPlace(this.uint32(args), this.arg(10), this.arg(9), this.arg(8), this.arg(7));
				}
				break;
			case Order.StretchDib: {
				const dib = bytes.subarray(args + 22, end);
				const png = dibToPng(dib);
				const imageHeight = png?.readUInt32BE(20) ?? 0;
				const isBottomUp = dib.length > 12 && dib.readInt32LE(8) > 0;
				paper.drawImage(png, this.arg(10), this.arg(9), this.arg(8), this.arg(7), this.uint32(args), [
					this.arg(6),
					isBottomUp ? imageHeight - this.arg(5) - Math.abs(this.arg(3)) : this.arg(5),
					this.arg(4),
					this.arg(3),
				]);
				break;
			}
			case Order.SetDibToDevice: {
				const png = dibToPng(bytes.subarray(args + 18, end));
				paper.drawImage(png, this.arg(8), this.arg(7), this.arg(6), this.arg(5), 0xcc0020);
				break;
			}
		}
	}
	private drawText(): void {
		const { args, bytes, end, paper } = this;
		const length = this.uint16(args);
		const placeAt = args + 2 + length + (length & 1);
		if (placeAt + 4 <= end) {
			const text = decodeCodePage(bytes.subarray(args + 2, args + 2 + length), CODE_PAGES[paper.state.font.charset] ?? 1252);
			paper.drawText(paper.lettersOf(text), this.int16(placeAt + 2), this.int16(placeAt), undefined, undefined, 0);
		}
	}
	/** Text in a box, with how far each of its letters goes on. */
	private drawSpacedText(): void {
		const { args, bytes, end, paper } = this;
		const length = this.uint16(args + 4);
		const options = this.uint16(args + 6);
		const box: Rect | undefined = options & 6 ? [this.arg(4), this.arg(5), this.arg(6), this.arg(7)] : undefined;
		const textAt = args + 8 + (options & 6 ? 8 : 0);
		const advancesAt = textAt + length + (length & 1);
		const codePage = CODE_PAGES[paper.state.font.charset] ?? 1252;
		if (textAt + length > end || options & 0x10) {
			return;
		}
		const raw = bytes.subarray(textAt, textAt + length);
		const advances: number[] = [];
		let text = '';
		for (let index = 0; index < length;) {
			const charSize = codePage >= 932 && codePage <= 950 && raw[index] > 0x80 && index + 1 < length ? 2 : 1;
			const char = decodeCodePage(raw.subarray(index, index + charSize), codePage);
			const advance =
				advancesAt + length * 2 <= end
					? this.int16(advancesAt + index * 2) + (charSize > 1 ? this.int16(advancesAt + index * 2 + 2) : 0)
					: NaN;
			text += char;
			for (let unit = 0; unit < char.length; unit++) {
				advances.push(unit ? 0 : advance);
			}
			index += charSize;
		}
		paper.drawText(paper.lettersOf(text), this.arg(1), this.arg(0), advances.some(Number.isNaN) ? undefined : advances, box, options);
	}
}

export function wmf(bytes: Buffer): string | undefined {
	const embedded = embeddedEmf(bytes);
	return (embedded && emf(embedded)) || new Wmf(bytes).draw();
}
