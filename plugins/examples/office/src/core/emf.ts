import { BLACK_PEN, CODE_PAGES, DEFAULT_FONT, hex, IDENTITY, Matrix, MAX_ORDERS, multiply, Paper, Rect, STOCK } from './gdi';
import { decodeCodePage, dibToPng } from './legacy';

/** The orders that are read, by the numbers they have in the file ([MS-EMF] 2.1.1). */
const enum Order {
	PolyBezier = 2,
	Polygon = 3,
	Polyline = 4,
	PolyBezierTo = 5,
	PolylineTo = 6,
	PolyPolyline = 7,
	PolyPolygon = 8,
	SetWindowExt = 9,
	SetWindowOrg = 10,
	SetViewportExt = 11,
	SetViewportOrg = 12,
	EndOfFile = 14,
	SetMapMode = 17,
	SetBackMode = 18,
	SetPolyFillMode = 19,
	SetTextAlign = 22,
	SetTextColor = 24,
	SetBackColor = 25,
	MoveTo = 27,
	IntersectClipRect = 30,
	ScaleViewportExt = 31,
	ScaleWindowExt = 32,
	SaveState = 33,
	RestoreState = 34,
	SetWorldTransform = 35,
	ModifyWorldTransform = 36,
	SelectObject = 37,
	CreatePen = 38,
	CreateBrush = 39,
	DeleteObject = 40,
	AngleArc = 41,
	Ellipse = 42,
	Rectangle = 43,
	RoundRect = 44,
	Arc = 45,
	Chord = 46,
	Pie = 47,
	LineTo = 54,
	ArcTo = 55,
	SetArcDirection = 57,
	BeginPath = 59,
	EndPath = 60,
	CloseFigure = 61,
	FillPath = 62,
	StrokeAndFillPath = 63,
	StrokePath = 64,
	SelectClipPath = 67,
	AbortPath = 68,
	SelectClipRegion = 75,
	BitBlt = 76,
	StretchBlt = 77,
	MaskBlt = 78,
	SetDibToDevice = 80,
	StretchDib = 81,
	CreateFont = 82,
	TextOutA = 83,
	TextOutW = 84,
	/** The first of the orders whose points are numbers of two bytes; they stand in the same order as those of four. */ PolyBezier16 = 85,
	PolyDraw16 = 92,
	CreateMonoBrush = 93,
	CreateDibBrush = 94,
	CreateExtPen = 95,
	AlphaBlend = 114,
	TransparentBlt = 116,
	GradientFill = 118,
}

const utf16At = (bytes: Buffer, offset: number, length: number): string =>
	bytes.toString('utf16le', offset, Math.min(bytes.length, offset + length * 2));
const untilNull = (text: string): string => {
	const end = text.indexOf('\0');
	return end < 0 ? text : text.slice(0, end);
};
/** The bitmap an order holds: its head and its dots may lie apart. */
const dibAt = (bytes: Buffer, head: number, headSize: number, dotsAt: number, dotsSize: number, hasAlpha = false): Buffer | undefined =>
	headSize > 0 && head + headSize <= bytes.length && dotsAt + dotsSize <= bytes.length
		? dibToPng(
				dotsAt === head + headSize
					? bytes.subarray(head, dotsAt + dotsSize)
					: Buffer.concat([bytes.subarray(head, head + headSize), bytes.subarray(dotsAt, dotsAt + dotsSize)]),
				hasAlpha,
			)
		: undefined;

/** One EMF picture: every order is a record with its number, its size and what it says. `record` is where one begins, `end` where it ends. */
class Emf {
	private readonly paper = new Paper();
	/** The screen the picture was made for, in its dots and in millimeters. */ private readonly device: number[];
	private readonly millimeters: number[];
	private isClockwise = false;
	constructor(private readonly bytes: Buffer) {
		this.device = [this.int32(72), this.int32(76)];
		this.millimeters = [this.int32(80), this.int32(84)];
		const { device, millimeters } = this;
		const frame = [24, 28, 32, 36].map(offset => this.int32(offset));
		const perUnit = [device[0] / (millimeters[0] * 100 || 1), device[1] / (millimeters[1] * 100 || 1)];
		this.paper.box =
			frame[2] > frame[0] && frame[3] > frame[1] && perUnit[0] > 0 && perUnit[1] > 0
				? [frame[0] * perUnit[0], frame[1] * perUnit[1], frame[2] * perUnit[0], frame[3] * perUnit[1]]
				: this.int32(16) > this.int32(8) && this.int32(20) > this.int32(12)
					? [this.int32(8), this.int32(12), this.int32(16), this.int32(20)]
					: undefined;
	}
	draw(): string | undefined {
		const { bytes, paper } = this;
		for (let record = 0, count = 0; record + 8 <= bytes.length && count < MAX_ORDERS; count++) {
			const type = this.uint32(record);
			const size = this.uint32(record + 4);
			const end = record + size;
			if (size < 8 || end > bytes.length || type === Order.EndOfFile) {
				break;
			}
			const isShort = type >= Order.PolyBezier16 && type <= Order.PolyDraw16;
			const order = isShort ? type - (Order.PolyBezier16 - Order.PolyBezier) : type;
			if (order <= Order.PolyPolygon) {
				this.drawPoints(order, record, end, isShort);
			} else {
				this.changeState(order, record);
				this.changeThings(order, record);
				this.drawShape(order, record);
				this.usePath(order, record, end);
				this.drawPicture(order, record, end);
			}
			record = end;
		}
		return paper.isEmpty ? undefined : paper.toSvg();
	}

	private int32(offset: number): number {
		return this.bytes.readInt32LE(offset);
	}
	private uint32(offset: number): number {
		return this.bytes.readUInt32LE(offset);
	}
	private float(offset: number): number {
		const value = this.bytes.readFloatLE(offset);
		return Number.isFinite(value) ? value : 0;
	}
	private matrixAt(offset: number): Matrix {
		return [0, 4, 8, 12, 16, 20].map(part => this.float(offset + part)) as Matrix;
	}
	/** Four numbers one after the other: the edges of a box, two points, or two fractions. */
	private fourAt(offset: number): Rect {
		return [0, 4, 8, 12].map(part => this.int32(offset + part)) as Rect;
	}
	/** `count` points, each number of four bytes or of two. */
	private readPoints(at: number, count: number, isShort: boolean, end: number): number[] {
		const numbers: number[] = [];
		const numberSize = isShort ? 2 : 4;
		for (let index = 0; index < count * 2 && at + (index + 1) * numberSize <= end; index++) {
			numbers.push(isShort ? this.bytes.readInt16LE(at + index * numberSize) : this.int32(at + index * numberSize));
		}
		return numbers;
	}

	/** Lines and curves through many points. */
	private drawPoints(order: number, record: number, end: number, isShort: boolean): void {
		const { paper } = this;
		switch (order) {
			case Order.PolyBezier:
			case Order.Polygon:
			case Order.Polyline:
			case Order.PolyBezierTo:
			case Order.PolylineTo: {
				const points = this.readPoints(record + 28, this.uint32(record + 24), isShort, end);
				const length = points.length;
				if (length < 2) {
					break;
				}
				if (order === Order.PolyBezierTo) {
					paper.drawOn(paper.bezier(points, true), points[length - 2], points[length - 1]);
				} else if (order === Order.PolylineTo) {
					paper.drawOn(paper.polygon(points, false).replace('M', 'L'), points[length - 2], points[length - 1]);
				} else {
					const isPolygon = order === Order.Polygon;
					paper.draw(order === Order.PolyBezier ? paper.bezier(points, false) : paper.polygon(points, isPolygon), isPolygon);
				}
				break;
			}
			case Order.PolyPolyline:
			case Order.PolyPolygon: {
				const isPolygon = order === Order.PolyPolygon;
				const groups = Math.min(this.uint32(record + 24), 100_000);
				const points = this.readPoints(record + 32 + groups * 4, this.uint32(record + 28), isShort, end);
				let outline = '';
				let start = 0;
				for (let group = 0; group < groups && record + 32 + group * 4 + 4 <= end; group++) {
					const pointCount = this.uint32(record + 32 + group * 4);
					outline += paper.polygon(points.slice(start, start + pointCount * 2), isPolygon);
					start += pointCount * 2;
				}
				paper.draw(outline, isPolygon);
				break;
			}
		}
	}

	/** What the orders after it are drawn with: units and places, colors and rules. */
	private changeState(order: number, record: number): void {
		const { paper } = this;
		const state = paper.state;
		const isMapped = state.mapMode >= 7;
		switch (order) {
			case Order.SetWindowExt:
				if (isMapped) {
					[state.windowWidth, state.windowHeight] = [this.int32(record + 8), this.int32(record + 12)];
				}
				break;
			case Order.SetWindowOrg:
				[state.windowX, state.windowY] = [this.int32(record + 8), this.int32(record + 12)];
				break;
			case Order.SetViewportExt:
				if (isMapped) {
					[state.viewportWidth, state.viewportHeight] = [this.int32(record + 8), this.int32(record + 12)];
				}
				break;
			case Order.SetViewportOrg:
				[state.viewportX, state.viewportY] = [this.int32(record + 8), this.int32(record + 12)];
				break;
			case Order.SetMapMode:
				this.setMapMode(this.uint32(record + 8));
				break;
			case Order.SetBackMode:
				state.solid = this.uint32(record + 8) === 2;
				break;
			case Order.SetPolyFillMode:
				state.fillRule = this.uint32(record + 8) === 2 ? 'nonzero' : 'evenodd';
				break;
			case Order.SetTextAlign:
				state.align = this.uint32(record + 8);
				break;
			case Order.SetTextColor:
				state.textColor = hex(this.uint32(record + 8));
				break;
			case Order.SetBackColor:
				state.backColor = hex(this.uint32(record + 8));
				break;
			case Order.ScaleViewportExt:
			case Order.ScaleWindowExt: {
				const [xTimes, xDivided, yTimes, yDivided] = this.fourAt(record + 8);
				if (xDivided && yDivided) {
					if (order === Order.ScaleViewportExt) {
						state.viewportWidth *= xTimes / xDivided;
						state.viewportHeight *= yTimes / yDivided;
					} else {
						state.windowWidth *= xTimes / xDivided;
						state.windowHeight *= yTimes / yDivided;
					}
				}
				break;
			}
			case Order.SaveState:
				paper.save();
				break;
			case Order.RestoreState:
				paper.restore(this.int32(record + 8));
				break;
			case Order.SetWorldTransform:
				state.world = this.matrixAt(record + 8);
				break;
			case Order.ModifyWorldTransform: {
				const mode = this.uint32(record + 32);
				const given = this.matrixAt(record + 8);
				state.world =
					mode === 1 ? IDENTITY : mode === 2 ? multiply(given, state.world) : mode === 3 ? multiply(state.world, given) : given;
				break;
			}
			case Order.SetArcDirection:
				this.isClockwise = this.uint32(record + 8) === 2;
				break;
		}
	}
	private setMapMode(mode: number): void {
		const { device, millimeters } = this;
		const state = this.paper.state;
		state.mapMode = mode;
		const millimetersPerUnit: Record<number, number> = { 2: 0.1, 3: 0.01, 4: 0.254, 5: 0.0254, 6: 25.4 / 1440 };
		const unit = millimetersPerUnit[mode];
		if (unit) {
			state.windowWidth = 1;
			state.windowHeight = 1;
			state.viewportWidth = (unit * device[0]) / (millimeters[0] || 1);
			state.viewportHeight = (-unit * device[1]) / (millimeters[1] || 1);
		} else if (mode === 1) {
			[state.windowWidth, state.windowHeight, state.viewportWidth, state.viewportHeight] = [1, 1, 1, 1];
		}
	}

	/** Pens, brushes and fonts, which are made under a number and picked by it. */
	private changeThings(order: number, record: number): void {
		const { bytes, paper } = this;
		switch (order) {
			case Order.SelectObject: {
				const handle = this.uint32(record + 8);
				paper.selectThing(
					handle & 0x80000000
						? (STOCK[handle & 255] ?? ((handle & 255) >= 10 && (handle & 255) <= 17 ? DEFAULT_FONT : undefined))
						: paper.things[handle],
				);
				break;
			}
			case Order.DeleteObject:
				paper.things[this.uint32(record + 8)] = undefined;
				break;
			case Order.CreatePen:
				paper.things[this.uint32(record + 8)] = paper.makePen(
					this.uint32(record + 12),
					this.int32(record + 16),
					this.uint32(record + 24),
				);
				break;
			case Order.CreateBrush:
				paper.things[this.uint32(record + 8)] = paper.makeBrush(
					this.uint32(record + 12),
					this.uint32(record + 16),
					this.uint32(record + 20),
				);
				break;
			case Order.CreateExtPen:
				paper.things[this.uint32(record + 8)] =
					this.uint32(record + 36) === 1
						? { ...BLACK_PEN, isInvisible: true }
						: paper.makePen(this.uint32(record + 28), this.uint32(record + 32), this.uint32(record + 40));
				break;
			case Order.CreateMonoBrush:
			case Order.CreateDibBrush: {
				const headSize = this.uint32(record + 20);
				const head = record + this.uint32(record + 16);
				const dots = record + this.uint32(record + 24);
				const dib = Buffer.concat([bytes.subarray(head, head + headSize), bytes.subarray(dots, dots + this.uint32(record + 28))]);
				paper.things[this.uint32(record + 8)] = paper.patternBrush(dib);
				break;
			}
			case Order.CreateFont: {
				const height = this.int32(record + 12);
				paper.things[this.uint32(record + 8)] = {
					kind: 'font',
					height: height,
					angle: this.int32(record + 20),
					heavy: this.int32(record + 28) >= 600,
					italic: !!bytes[record + 32],
					under: !!bytes[record + 33],
					strike: !!bytes[record + 34],
					charset: bytes[record + 35],
					face: untilNull(utf16At(bytes, record + 40, 32)),
				};
				break;
			}
		}
	}

	private drawShape(order: number, record: number): void {
		const { paper } = this;
		switch (order) {
			case Order.MoveTo:
				paper.moveTo(this.int32(record + 8), this.int32(record + 12));
				break;
			case Order.LineTo: {
				const x = this.int32(record + 8);
				const y = this.int32(record + 12);
				paper.drawOn(`L${paper.pointText(x, y)}`, x, y);
				break;
			}
			case Order.AngleArc: {
				const [x, y, radius] = [this.int32(record + 8), this.int32(record + 12), this.uint32(record + 16)];
				const start = (-this.float(record + 20) * Math.PI) / 180;
				const sweep = (-this.float(record + 24) * Math.PI) / 180;
				const stop = start + sweep;
				paper.drawOn(
					paper.arc(x - radius, y - radius, x + radius, y + radius, start, sweep, 'L'),
					x + radius * Math.cos(stop),
					y + radius * Math.sin(stop),
				);
				break;
			}
			case Order.Ellipse:
				paper.draw(`${paper.arc(...this.fourAt(record + 8), 0, 2 * Math.PI)}Z`, true);
				break;
			case Order.Rectangle:
				paper.draw(paper.rect(...this.fourAt(record + 8)), true);
				break;
			case Order.RoundRect:
				paper.draw(paper.round(...this.fourAt(record + 8), this.int32(record + 24), this.int32(record + 28)), true);
				break;
			case Order.Arc:
			case Order.Chord:
			case Order.Pie:
			case Order.ArcTo: {
				const box = this.fourAt(record + 8);
				const [x1, y1, x2, y2] = this.fourAt(record + 24);
				if (order === Order.ArcTo) {
					paper.drawOn(paper.arcShape('arc', ...box, x1, y1, x2, y2, this.isClockwise).replace('M', 'L'), x2, y2);
				} else {
					const shape = order === Order.Arc ? 'arc' : order === Order.Chord ? 'chord' : 'pie';
					paper.draw(paper.arcShape(shape, ...box, x1, y1, x2, y2, this.isClockwise), order !== Order.Arc);
				}
				break;
			}
		}
	}

	/** An outline built by several orders, and what is cut off by one. */
	private usePath(order: number, record: number, end: number): void {
		const { paper } = this;
		switch (order) {
			case Order.BeginPath:
				paper.path = [];
				break;
			case Order.EndPath:
				paper.made = paper.path ?? [];
				paper.path = undefined;
				break;
			case Order.CloseFigure:
				paper.path?.push('Z');
				break;
			case Order.AbortPath:
				paper.path = undefined;
				paper.made = [];
				break;
			case Order.FillPath:
			case Order.StrokeAndFillPath:
			case Order.StrokePath: {
				const outline = paper.made.join('').replace(/^(?=[LC])/, `M${paper.pointText(paper.state.x, paper.state.y)}`);
				paper.path = undefined;
				paper.draw(outline, order !== Order.StrokePath, order !== Order.FillPath);
				paper.made = [];
				break;
			}
			case Order.SelectClipPath:
				paper.clip(paper.made.join(''), this.uint32(record + 8) === 1);
				paper.made = [];
				break;
			case Order.IntersectClipRect:
				paper.clip(paper.rect(...this.fourAt(record + 8)));
				break;
			case Order.SelectClipRegion:
				this.clipToRegion(record, end);
				break;
		}
	}
	private clipToRegion(record: number, end: number): void {
		const regionSize = this.uint32(record + 8);
		const mode = this.uint32(record + 12);
		if (!regionSize) {
			this.paper.clip(undefined);
			return;
		}
		// the places in a region are those of the picture already
		let outline = '';
		const rectsAt = record + 16 + 32;
		for (let index = 0; index < this.uint32(record + 24) && rectsAt + index * 16 + 16 <= end; index++) {
			const [x, y, x2, y2] = this.fourAt(rectsAt + index * 16);
			outline += `M${x} ${y}H${x2}V${y2}H${x}Z`;
		}
		if (mode === 1 || mode === 5) {
			this.paper.clip(outline, mode === 1);
		}
	}

	private drawPicture(order: number, record: number, end: number): void {
		switch (order) {
			case Order.BitBlt:
			case Order.StretchBlt:
			case Order.MaskBlt:
			case Order.AlphaBlend:
			case Order.TransparentBlt:
				this.drawBitmap(order, record);
				break;
			case Order.SetDibToDevice:
			case Order.StretchDib:
				this.drawDib(order, record);
				break;
			case Order.TextOutA:
			case Order.TextOutW:
				this.drawText(order, record, end);
				break;
			case Order.GradientFill:
				this.drawGradient(record, end);
				break;
		}
	}
	private drawBitmap(order: number, record: number): void {
		const { bytes, paper } = this;
		const [x, y, width, height] = this.fourAt(record + 24);
		const rasterOp = order === Order.AlphaBlend || order === Order.TransparentBlt ? 0xcc0020 : this.uint32(record + 40);
		const headSize = this.uint32(record + 88);
		if (!headSize || !this.uint32(record + 84)) {
			paper.fillPlace(rasterOp, x, y, width, height);
			return;
		}
		const isUnscaled = order === Order.BitBlt || order === Order.MaskBlt;
		const [sourceX, sourceY] = [this.int32(record + 44), this.int32(record + 48)];
		const sourceWidth = isUnscaled ? width : this.int32(record + 100);
		const sourceHeight = isUnscaled ? height : this.int32(record + 104);
		paper.drawImage(
			dibAt(
				bytes,
				record + this.uint32(record + 84),
				headSize,
				record + this.uint32(record + 92),
				this.uint32(record + 96),
				order === Order.AlphaBlend && bytes[record + 43] === 1,
			),
			x,
			y,
			width,
			height,
			rasterOp,
			[sourceX, sourceY, sourceWidth, sourceHeight],
			order === Order.AlphaBlend ? bytes[record + 42] / 255 : 1,
		);
	}
	private drawDib(order: number, record: number): void {
		const [x, y, sourceX, sourceY] = this.fourAt(record + 24);
		const [sourceWidth, sourceHeight] = [this.int32(record + 40), this.int32(record + 44)];
		const head = record + this.uint32(record + 48);
		const png = dibAt(this.bytes, head, this.uint32(record + 52), record + this.uint32(record + 56), this.uint32(record + 60));
		if (order === Order.SetDibToDevice) {
			this.paper.drawImage(png, x, y, sourceWidth, sourceHeight, 0xcc0020);
			return;
		}
		const imageHeight = png?.readUInt32BE(20) ?? 0;
		this.paper.drawImage(png, x, y, this.int32(record + 72), this.int32(record + 76), this.uint32(record + 68), [
			sourceX,
			this.int32(head + 8) > 0 ? imageHeight - sourceY - Math.abs(sourceHeight) : sourceY,
			sourceWidth,
			sourceHeight,
		]);
	}
	private drawText(order: number, record: number, end: number): void {
		const { bytes, paper } = this;
		const length = this.uint32(record + 44);
		const options = this.uint32(record + 52);
		const textAt = record + this.uint32(record + 48);
		const advancesAt = record + this.uint32(record + 72);
		if (!length || options & 0x10 || textAt + length > end) {
			if (options & 2) {
				paper.drawText('', 0, 0, undefined, this.fourAt(record + 56), options);
			}
			return;
		}
		const raw =
			order === Order.TextOutW
				? utf16At(bytes, textAt, length)
				: decodeCodePage(bytes.subarray(textAt, textAt + length), CODE_PAGES[paper.state.font.charset] ?? 1252);
		const step = options & 0x2000 ? 8 : 4;
		const advances =
			this.uint32(record + 72) && advancesAt + length * step <= end
				? Array.from({ length }, (_, index) => this.int32(advancesAt + index * step))
				: undefined;
		paper.drawText(paper.lettersOf(raw), this.int32(record + 36), this.int32(record + 40), advances, this.fourAt(record + 56), options);
	}
	/** Rectangles whose color goes over into another, from one corner to the opposite one. */
	private drawGradient(record: number, end: number): void {
		const { bytes, paper } = this;
		const vertexCount = this.uint32(record + 24);
		const rectCount = this.uint32(record + 28);
		if (this.uint32(record + 32) === 2 || vertexCount > 10_000) {
			return;
		}
		const vertexAt = (vertex: number): number => record + 36 + vertex * 16;
		const colorOf = (vertex: number): string =>
			`#${[8, 10, 12].map(channel => bytes[vertexAt(vertex) + channel + 1].toString(16).padStart(2, '0')).join('')}`;
		for (let index = 0; index < rectCount && vertexAt(vertexCount) + index * 8 + 8 <= end; index++) {
			const [first, second] = [this.uint32(vertexAt(vertexCount) + index * 8), this.uint32(vertexAt(vertexCount) + index * 8 + 4)];
			if (first < vertexCount && second < vertexCount) {
				paper.drawGradient(
					paper.rect(
						this.int32(vertexAt(first)),
						this.int32(vertexAt(first) + 4),
						this.int32(vertexAt(second)),
						this.int32(vertexAt(second) + 4),
					),
					colorOf(first),
					colorOf(second),
					this.uint32(record + 32) === 1,
				);
			}
		}
	}
}

export const emf = (bytes: Buffer): string | undefined => new Emf(bytes).draw();
