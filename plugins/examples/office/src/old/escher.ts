import { alpha, attrs, color } from './pptx-out';

/** The drawings of the old Office files ([MS-ODRAW]): a tree of records, and shapes that are lists of numbered properties. */
export interface DrawingRecord {
	version: number;
	instance: number;
	type: number;
	buffer: Buffer;
	start: number;
	end: number;
}
export function* records(buffer: Buffer, at = 0, end = buffer.length): Generator<DrawingRecord> {
	for (; at + 8 <= end;) {
		const head = buffer.readUInt16LE(at);
		const type = buffer.readUInt16LE(at + 2);
		const length = buffer.readUInt32LE(at + 4);
		const recordEnd = Math.min(end, at + 8 + length);
		yield { version: head & 15, instance: head >> 4, type, buffer: buffer, start: at + 8, end: recordEnd };
		if (at + 8 + length > end) {
			return;
		}
		at = recordEnd;
	}
}
export const childrenOf = (record: DrawingRecord | undefined): DrawingRecord[] =>
	record ? [...records(record.buffer, record.start, record.end)] : [];
export const firstOf = (list: DrawingRecord[], type: number, inst?: number): DrawingRecord | undefined =>
	list.find(record => record.type === type && (inst === undefined || record.instance === inst));
export const bytesOf = (record: DrawingRecord): Buffer => record.buffer.subarray(record.start, record.end);

export interface Rect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}
export interface DrawnShape {
	id: number;
	type: number;
	flags: number;
	numbers: Map<number, number>;
	data: Map<number, Buffer>;
	anchor?: Rect;
	client: DrawingRecord[];
	text?: DrawingRecord;
	/** Of a group: the room its shapes are measured in. */ room?: Rect;
	kids: DrawnShape[];
}
export const FLAG = { group: 1, patriarch: 4, deleted: 8, ole: 0x10, flipH: 0x40, flipV: 0x80, connector: 0x100, background: 0x400 };

export function shapeOf(record: DrawingRecord): DrawnShape {
	const shape: DrawnShape = { id: 0, type: 0, flags: 0, numbers: new Map(), data: new Map(), client: [], kids: [] };
	const { buffer: buffer } = record;
	const readInts = (at: number, count: number) => Array.from({ length: count }, (_, i) => buffer.readInt32LE(at + i * 4));
	for (const child of childrenOf(record)) {
		const length = child.end - child.start;
		switch (child.type) {
			case 0xf009:
				if (length >= 16) {
					const [x0, y0, x1, y1] = readInts(child.start, 4);
					shape.room = { x0, y0, x1, y1 };
				}
				break;
			case 0xf00a:
				if (length >= 8) {
					shape.type = child.instance;
					shape.id = buffer.readUInt32LE(child.start);
					shape.flags = buffer.readUInt32LE(child.start + 4);
				}
				break;
			case 0xf00b:
			case 0xf121:
			case 0xf122:
				readProperties(child, shape);
				break;
			case 0xf00f:
				if (length >= 16) {
					const [x0, y0, x1, y1] = readInts(child.start, 4);
					shape.anchor = { x0, y0, x1, y1 };
				}
				break;
			case 0xf010:
				if (length >= 16) {
					const [y0, x0, x1, y1] = readInts(child.start, 4);
					shape.anchor = { x0, y0, x1, y1 };
				} else if (length >= 8) {
					const [y0, x0, x1, y1] = [0, 2, 4, 6].map(i => buffer.readInt16LE(child.start + i));
					shape.anchor = { x0, y0, x1, y1 };
				}
				break;
			case 0xf011:
				shape.client = childrenOf(child);
				break;
			case 0xf00d:
				shape.text = child;
				break;
		}
	}
	return shape;
}
/** Yes and no of several things in one number: which of them are told is in its upper half. */
const switches = (before: number | undefined, value: number): number => {
	const told = value >>> 16;
	return (((before ?? 0) & ~((told << 16) | told)) | value) >>> 0;
};
function readProperties(record: DrawingRecord, shape: Pick<DrawnShape, 'numbers' | 'data'>): void {
	const { buffer: buffer } = record;
	let dataAt = record.start + record.instance * 6;
	for (let i = 0; i < record.instance && record.start + i * 6 + 6 <= record.end; i++) {
		const id = buffer.readUInt16LE(record.start + i * 6);
		const value = buffer.readUInt32LE(record.start + i * 6 + 2);
		shape.numbers.set(id & 0x3fff, id % 64 === 63 ? switches(shape.numbers.get(id & 0x3fff), value) : value);
		if (id & 0x8000) {
			/* a list whose length leaves its own head out */ const isArray =
				[325, 326, 337, 338, 341, 342, 343, 407, 463, 899, 928].includes(id & 0x3fff) && dataAt + 6 <= record.end;
			const size = isArray ? buffer.readUInt16LE(dataAt + 4) : 0;
			const length = isArray && value && (size === 0xfff0 ? 4 : size) * buffer.readUInt16LE(dataAt) === value ? value + 6 : value;
			shape.data.set(id & 0x3fff, buffer.subarray(dataAt, Math.min(record.end, dataAt + length)));
			dataAt += length;
		}
	}
}
/** A group and what is in it; the first shape stands for the group itself. */
export function groupOf(record: DrawingRecord, depth = 0): DrawnShape | undefined {
	let head: DrawnShape | undefined;
	for (const child of childrenOf(record)) {
		const shape = child.type === 0xf004 ? shapeOf(child) : child.type === 0xf003 && depth < 30 ? groupOf(child, depth + 1) : undefined;
		if (!shape) {
			continue;
		}
		if (head) {
			head.kids.push(shape);
		} else {
			head = shape;
		}
	}
	return head;
}

const PRESETS =
	'rect rect roundRect ellipse diamond triangle rtTriangle parallelogram trapezoid hexagon octagon plus star5 rightArrow rightArrow homePlate cube wedgeRoundRectCallout star16 arc line plaque can donut rect rect rect rect rect rect rect rect straightConnector1 bentConnector2 bentConnector3 bentConnector4 bentConnector5 curvedConnector2 curvedConnector3 curvedConnector4 curvedConnector5 callout1 callout2 callout3 accentCallout1 accentCallout2 accentCallout3 borderCallout1 borderCallout2 borderCallout3 accentBorderCallout1 accentBorderCallout2 accentBorderCallout3 ribbon ribbon2 chevron pentagon noSmoking star8 star16 star32 wedgeRectCallout wedgeRoundRectCallout wedgeEllipseCallout wave foldedCorner leftArrow downArrow upArrow leftRightArrow upDownArrow irregularSeal1 irregularSeal2 lightningBolt heart rect quadArrow leftArrowCallout rightArrowCallout upArrowCallout downArrowCallout leftRightArrowCallout upDownArrowCallout quadArrowCallout bevel leftBracket rightBracket leftBrace rightBrace leftUpArrow bentUpArrow bentArrow star24 stripedRightArrow notchedRightArrow blockArc smileyFace verticalScroll horizontalScroll circularArrow circularArrow uturnArrow curvedRightArrow curvedLeftArrow curvedUpArrow curvedDownArrow cloudCallout ellipseRibbon ellipseRibbon2 flowChartProcess flowChartDecision flowChartInputOutput flowChartPredefinedProcess flowChartInternalStorage flowChartDocument flowChartMultidocument flowChartTerminator flowChartPreparation flowChartManualInput flowChartManualOperation flowChartConnector flowChartPunchedCard flowChartPunchedTape flowChartSummingJunction flowChartOr flowChartCollate flowChartSort flowChartExtract flowChartMerge flowChartOfflineStorage flowChartOnlineStorage flowChartMagneticTape flowChartMagneticDisk flowChartMagneticDrum flowChartDisplay flowChartDelay'.split(
		' ',
	);
const LATER =
	'flowChartAlternateProcess flowChartOffpageConnector callout1 accentCallout1 borderCallout1 accentBorderCallout1 leftRightUpArrow sun moon bracketPair bracePair star4 doubleWave actionButtonBlank actionButtonHome actionButtonHelp actionButtonInformation actionButtonForwardNext actionButtonBackPrevious actionButtonEnd actionButtonBeginning actionButtonReturn actionButtonDocument actionButtonSound actionButtonMovie rect rect'.split(
		' ',
	);
export const presetOf = (type: number): string => PRESETS[type] ?? LATER[type - 176] ?? 'rect';
/** Letters bent along a path: what the new format calls the shapes 136 to 175. */
export const WARPS =
	'textPlain textStop textTriangle textTriangleInverted textChevron textChevronInverted textRingInside textRingOutside textArchUp textArchDown textCircle textButton textArchUpPour textArchDownPour textCirclePour textButtonPour textCurveUp textCurveDown textCascadeUp textCascadeDown textWave1 textWave2 textDoubleWave1 textWave4 textInflate textDeflate textInflateBottom textDeflateBottom textInflateTop textDeflateTop textDeflateInflate textDeflateInflateDeflate textFadeRight textFadeLeft textFadeUp textFadeDown textSlantUp textSlantDown textCanUp textCanDown'.split(
		' ',
	);

const signed = (value: number | undefined): number | undefined => (value === undefined ? undefined : value | 0);
/** The yellow handles, which the old format counts in 21600 parts of the shape and the new one mostly in 100000 parts of its shorter side. */
function guidesXml(name: string, shape: DrawnShape, width: number, height: number): string {
	const handles = Array.from({ length: 8 }, (_, i) => signed(shape.numbers.get(327 + i)));
	const SCALE = 100000 / 21600;
	const shorterSide = Math.max(1, Math.min(width, height));
	const handle = (i: number, fallback: number) => handles[i] ?? fallback;
	const guideList = (...values: number[]) =>
		values.map((value, index) => `<a:gd name="adj${values.length > 1 ? index + 1 : ''}" fmla="val ${Math.round(value)}"/>`).join('');
	if (handles.every(value => value === undefined)) {
		return '';
	}
	switch (name) {
		case 'roundRect':
		case 'plaque':
		case 'octagon':
		case 'plus':
		case 'cube':
		case 'bevel':
		case 'triangle':
		case 'bracketPair':
		case 'bracePair':
		case 'verticalScroll':
		case 'horizontalScroll':
			return guideList(handle(0, 0) * SCALE);
		case 'can':
			return guideList((handle(0, 5400) * SCALE * height) / shorterSide);
		case 'donut':
		case 'noSmoking':
			return guideList(handle(0, 5400) * SCALE);
		case 'parallelogram':
		case 'trapezoid':
			return guideList((handle(0, 5400) * SCALE * width) / shorterSide);
		case 'hexagon':
			return `<a:gd name="adj" fmla="val ${Math.round((handle(0, 5400) * SCALE * width) / shorterSide)}"/><a:gd name="vf" fmla="val 115470"/>`;
		case 'foldedCorner':
			return guideList((21600 - handle(0, 18900)) * SCALE);
		case 'homePlate':
		case 'chevron':
			return guideList(((21600 - handle(0, 16200)) * SCALE * width) / shorterSide);
		case 'leftBracket':
		case 'rightBracket':
			return guideList((handle(0, 1800) * SCALE * height) / shorterSide);
		case 'leftBrace':
		case 'rightBrace':
			return guideList((handle(0, 1800) * SCALE * height) / shorterSide, handle(1, 10800) * SCALE);
		case 'moon':
			return guideList(handle(0, 10800) * SCALE);
		case 'sun':
			return guideList(handle(0, 5400) * SCALE);
		case 'star4':
		case 'star8':
		case 'star16':
		case 'star24':
		case 'star32':
			return guideList((10800 - handle(0, 2538)) * SCALE);
		case 'rightArrow':
		case 'notchedRightArrow':
		case 'stripedRightArrow':
			return guideList(100000 - 2 * handle(1, 5400) * SCALE, ((21600 - handle(0, 16200)) * SCALE * width) / shorterSide);
		case 'leftArrow':
			return guideList(100000 - 2 * handle(1, 5400) * SCALE, (handle(0, 5400) * SCALE * width) / shorterSide);
		case 'downArrow':
			return guideList(100000 - 2 * handle(1, 5400) * SCALE, ((21600 - handle(0, 16200)) * SCALE * height) / shorterSide);
		case 'upArrow':
			return guideList(100000 - 2 * handle(1, 5400) * SCALE, (handle(0, 5400) * SCALE * height) / shorterSide);
		case 'leftRightArrow':
			return guideList(100000 - 2 * handle(1, 5400) * SCALE, (handle(0, 4320) * SCALE * width) / shorterSide);
		case 'upDownArrow':
			return guideList(100000 - 2 * handle(0, 5400) * SCALE, (handle(1, 4320) * SCALE * height) / shorterSide);
		case 'wedgeRectCallout':
		case 'wedgeRoundRectCallout':
		case 'wedgeEllipseCallout':
		case 'cloudCallout': {
			const x = (handle(0, 1350) - 10800) * SCALE;
			const y = (handle(1, 25920) - 10800) * SCALE;
			return name === 'wedgeRoundRectCallout' ? `${guideList(x, y)}<a:gd name="adj3" fmla="val 16667"/>` : guideList(x, y);
		}
		case 'bentConnector3':
		case 'curvedConnector3':
			return `<a:gd name="adj1" fmla="val ${Math.round(handle(0, 10800) * SCALE)}"/>`;
		case 'bentConnector4':
		case 'curvedConnector4':
			return guideList(handle(0, 10800) * SCALE, handle(1, 10800) * SCALE);
		case 'bentConnector5':
		case 'curvedConnector5':
			return guideList(handle(0, 10800) * SCALE, handle(1, 10800) * SCALE, handle(2, 10800) * SCALE);
		case 'arc':
			return guideList(((handle(0, -5898240) / 65536 + 360) % 360) * 60000, ((handle(1, 0) / 65536 + 360) % 360) * 60000);
		case 'blockArc': {
			const degrees = (handle(0, 11796480) / 65536 + 360) % 360;
			return guideList(degrees * 60000, ((540 - degrees) % 360) * 60000, (10800 - handle(1, 5400)) * SCALE);
		}
	}
	const callout = /allout([123])$/.exec(name);
	if (callout && !name.startsWith('wedge')) {
		const count = 2 * +callout[1] + 2;
		const values = handles.slice(0, count);
		if (values.every(value => value !== undefined)) {
			return guideList(...values.reverse().map(value => value! * SCALE));
		}
	}
	return '';
}
/** What a shape looks like in outline. */
export function geometry(shape: DrawnShape, width: number, height: number): string {
	if (shape.data.has(325)) {
		const custom = customGeometry(shape);
		if (custom) {
			return custom;
		}
	}
	const name = presetOf(shape.type);
	const guides = guidesXml(name, shape, width, height);
	return `<a:prstGeom prst="${name}">${guides ? `<a:avLst>${guides}</a:avLst>` : '<a:avLst/>'}</a:prstGeom>`;
}

const arrayOf = (buffer: Buffer | undefined): { n: number; size: number; b: Buffer } | undefined => {
	if (!buffer || buffer.length < 6) {
		return undefined;
	}
	const elementSize = buffer.readUInt16LE(4);
	const size = elementSize === 0xfff0 ? 4 : elementSize;
	const count = buffer.readUInt16LE(0);
	return size ? { n: Math.min(count, Math.floor((buffer.length - 6) / size)), size, b: buffer.subarray(6) } : undefined;
};
type Point = [number, number];
/** Between the ends of a quarter of an ellipse and its control points, as a part of the way. */
const QUARTER_CONTROL = 0.5523;
const pointXml = ([x, y]: Point) => `<a:pt x="${x}" y="${y}"/>`;
const arcXml = (rx: number, ry: number, startAngle: number, sweep: number) =>
	`<a:arcTo wR="${rx}" hR="${ry}" stAng="${Math.round(((startAngle + 360) % 360) * 60000)}" swAng="${Math.round(sweep * 60000)}"/>`;
/** The point of an ellipse at an angle in degrees. */
const ellipsePoint = (cx: number, cy: number, rx: number, ry: number, angle: number): Point => [
	Math.round(cx + rx * Math.cos((angle * Math.PI) / 180)),
	Math.round(cy + ry * Math.sin((angle * Math.PI) / 180)),
];

/** A shape of its own points and curves. */
function customGeometry(shape: DrawnShape): string | undefined {
	const vertices = arrayOf(shape.data.get(325));
	const segments = arrayOf(shape.data.get(326));
	if (!vertices || (vertices.size !== 4 && vertices.size !== 8)) {
		return undefined;
	}
	const x0 = signed(shape.numbers.get(320)) ?? 0;
	const y0 = signed(shape.numbers.get(321)) ?? 0;
	const width = (signed(shape.numbers.get(322)) ?? 21600) - x0;
	const height = (signed(shape.numbers.get(323)) ?? 21600) - y0;
	if (width <= 0 || height <= 0) {
		return undefined;
	}
	const points = Array.from({ length: vertices.n }, (_, i): Point => {
		const [x, y] =
			vertices.size === 4
				? [vertices.b.readInt16LE(i * 4), vertices.b.readInt16LE(i * 4 + 2)]
				: [vertices.b.readInt32LE(i * 8), vertices.b.readInt32LE(i * 8 + 4)];
		return [x - x0, y - y0];
	});
	const outline = new Outline(points, width, height);
	if (segments) {
		for (let i = 0; i < segments.n; i++) {
			outline.segment(segments.b.readUInt16LE(i * segments.size));
		}
		outline.endPath();
	} else {
		outline.connectAll(shape.numbers.get(324) ?? 1);
	}
	return outline.paths.length
		? `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>${outline.paths.join('')}</a:pathLst></a:custGeom>`
		: undefined;
}

/** Turns the points of a shape, taken one after the other, into the paths of the new format. */
class Outline {
	readonly paths: string[] = [];
	private taken = 0;
	private current = '';
	private fillAttribute = '';
	private lineAttribute = '';
	private lastPoint: Point = [0, 0];
	constructor(
		private readonly points: Point[],
		private readonly width: number,
		private readonly height: number,
	) {}
	/** All points in one path. `connection`: lines (0, closed: 1) or curves (2, closed: 3). */
	connectAll(connection: number): void {
		if (!this.points.length) {
			return;
		}
		this.moveTo(this.next());
		while (this.hasPoints) {
			if (connection === 2 || connection === 3) {
				this.curveTo(this.next(), this.next(), this.next());
			} else {
				this.lineTo(this.next());
			}
		}
		if (connection === 1 || connection === 3) {
			this.current += '<a:close/>';
		}
		this.endPath();
	}
	/** One entry of the list that says how the points are connected. */
	segment(segment: number): void {
		const count = segment & 0x1fff || 1;
		switch (segment >> 13) {
			case 0:
				for (let i = 0; i < count && this.hasPoints; i++) {
					this.lineTo(this.next());
				}
				break;
			case 1:
				for (let i = 0; i < count && this.hasPoints; i++) {
					this.curveTo(this.next(), this.next(), this.next());
				}
				break;
			case 2:
				this.moveTo(this.next());
				break;
			case 3:
				if (this.current) {
					this.current += '<a:close/>';
				}
				break;
			case 4:
				this.endPath();
				break;
			case 5:
			case 6:
				this.escape((segment >> 8) & 31, segment & 255);
				break;
		}
	}
	endPath(): void {
		if (this.current) {
			this.paths.push(
				`<a:path w="${this.width}" h="${this.height}"${this.fillAttribute}${this.lineAttribute}>${this.current}</a:path>`,
			);
		}
		this.current = '';
		this.fillAttribute = this.lineAttribute = '';
	}
	/** A damaged list may ask for thousands of points more than there are, again and again. */
	private get hasPoints(): boolean {
		return this.taken < this.points.length;
	}
	private next(): Point {
		return this.points[this.taken++] ?? this.lastPoint;
	}
	private moveTo(point: Point): void {
		this.current += `<a:moveTo>${pointXml(point)}</a:moveTo>`;
		this.lastPoint = point;
	}
	private lineTo(point: Point): void {
		this.current += this.current ? `<a:lnTo>${pointXml(point)}</a:lnTo>` : `<a:moveTo>${pointXml(point)}</a:moveTo>`;
		this.lastPoint = point;
	}
	private curveTo(control1: Point, control2: Point, end: Point): void {
		this.current += `<a:cubicBezTo>${pointXml(control1)}${pointXml(control2)}${pointXml(end)}</a:cubicBezTo>`;
		this.lastPoint = end;
	}
	/** The curves that are no lines and no Béziers, and what is said of the whole path. */
	private escape(kind: number, pointCount: number): void {
		switch (kind) {
			case 1:
			case 2:
				for (let i = 0; i + 3 <= pointCount && this.hasPoints; i += 3) {
					this.arcAround(kind === 2);
				}
				break;
			case 3:
			case 4:
			case 5:
			case 6:
				for (let i = 0; i + 4 <= pointCount && this.hasPoints; i += 4) {
					this.arcInBox(kind > 4, kind === 4 || kind === 6);
				}
				break;
			case 7:
			case 8:
				for (let i = 0; i < pointCount && this.hasPoints; i++) {
					this.quarterEllipse((kind === 7) === (i % 2 === 0));
				}
				break;
			case 9:
				for (let i = 0; i + 2 <= pointCount && this.hasPoints; i += 2) {
					const control = this.next();
					const end = this.next();
					this.current += `<a:quadBezTo>${pointXml(control)}${pointXml(end)}</a:quadBezTo>`;
					this.lastPoint = end;
				}
				break;
			case 10:
				this.fillAttribute = ' fill="none"';
				break;
			case 11:
				this.lineAttribute = ' stroke="0"';
				break;
		}
	}
	private startAt(point: Point, isNewPath: boolean): void {
		if (isNewPath) {
			this.moveTo(point);
		} else {
			this.lineTo(point);
		}
	}
	/** An arc given by its middle, its radii and its angles. */
	private arcAround(isNewPath: boolean): void {
		const [center, radii, angles] = [this.next(), this.next(), this.next()];
		const startAngle = angles[0] / 65536;
		this.startAt(ellipsePoint(center[0], center[1], radii[0], radii[1], startAngle), isNewPath);
		this.current += arcXml(Math.abs(radii[0]), Math.abs(radii[1]), startAngle, angles[1] / 65536);
	}
	/** An arc given by the box of its ellipse and the directions in which it starts and ends. */
	private arcInBox(isClockwise: boolean, isNewPath: boolean): void {
		const [corner, opposite, from, to] = [this.next(), this.next(), this.next(), this.next()];
		const rx = Math.abs(opposite[0] - corner[0]) / 2;
		const ry = Math.abs(opposite[1] - corner[1]) / 2;
		const cx = (corner[0] + opposite[0]) / 2;
		const cy = (corner[1] + opposite[1]) / 2;
		if (!rx || !ry) {
			return;
		}
		const angleOf = (point: Point) => (Math.atan2((point[1] - cy) / ry, (point[0] - cx) / rx) * 180) / Math.PI;
		const startAngle = angleOf(from);
		let sweep = angleOf(to) - startAngle;
		if (isClockwise && sweep <= 0) {
			sweep += 360;
		}
		if (!isClockwise && sweep >= 0) {
			sweep -= 360;
		}
		this.startAt(ellipsePoint(cx, cy, rx, ry, startAngle), isNewPath);
		this.current += arcXml(Math.round(rx), Math.round(ry), startAngle, sweep);
		this.lastPoint = to;
	}
	/** From the last point to the next one; `isFlat`: it leaves sideways and arrives upright. */
	private quarterEllipse(isFlat: boolean): void {
		const end = this.next();
		const start = this.lastPoint;
		const dx = (end[0] - start[0]) * QUARTER_CONTROL;
		const dy = (end[1] - start[1]) * QUARTER_CONTROL;
		const control1: Point = isFlat ? [start[0] + dx, start[1]] : [start[0], start[1] + dy];
		const control2: Point = isFlat ? [end[0], end[1] - dy] : [end[0] - dx, end[1]];
		this.curveTo(control1.map(Math.round) as Point, control2.map(Math.round) as Point, end);
	}
}

/** What the properties of a shape come out as, with what stands for its colours and pictures. */
export class Looks {
	/** `get`: a property of the shape, or what it inherits. */
	constructor(
		private readonly scheme: (n: number) => string,
		private readonly blip: (n: number) => string | undefined,
	) {}
	paint(value: number, changes = '', get?: (id: number) => number | undefined): string {
		const flags = value >>> 24;
		const low = value & 255;
		if (flags & 8) {
			return color(this.scheme(low), changes);
		}
		if (flags & 0x10) {
			const source = { 0xf0: 385, 0xf1: 385, 0xf2: 448, 0xf3: 513 }[low];
			const base = source && get?.(source);
			const amount = Math.round((((value >> 16) & 255) / 255) * 100000);
			const change = (value >> 8) & 15;
			return base === undefined || (base >>> 24) & 0x10
				? color('808080', changes)
				: this.paint(
						base,
						`${change === 1 ? `<a:lumMod val="${amount}"/>` : change === 2 ? `<a:lumMod val="${amount}"/><a:lumOff val="${100000 - amount}"/>` : ''}${changes}`,
					);
		}
		return color(
			[value, value >> 8, value >> 16]
				.map(channel => (channel & 255).toString(16).padStart(2, '0'))
				.join('')
				.toUpperCase(),
			changes,
		);
	}
	/** Undefined when nothing of it is told. */
	fill(get: (id: number) => number | undefined, data: (id: number) => Buffer | undefined, onlyIfTold = true): string | undefined {
		const switches = get(447) ?? 0;
		const isOn = switches & 0x100000 ? !!(switches & 0x10) : undefined;
		if (isOn === false) {
			return '<a:noFill/>';
		}
		const type = get(384) ?? 0;
		const foreground = get(385);
		const opacity = alpha((get(386) ?? 65536) / 65536);
		if (onlyIfTold && isOn === undefined && foreground === undefined && get(384) === undefined) {
			return undefined;
		}
		const mainColor = foreground ?? 0xffffff;
		const backColor = get(387) ?? 0xffffff;
		const backOpacity = alpha((get(388) ?? 65536) / 65536);
		if (type === 1 || type === 2 || type === 3) {
			const picture = this.blip(get(390) ?? 0);
			if (picture) {
				return type === 1
					? `<a:pattFill prst="pct50"><a:fgClr>${this.paint(mainColor, opacity, get)}</a:fgClr><a:bgClr>${this.paint(backColor, backOpacity, get)}</a:bgClr></a:pattFill>`
					: `<a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="${picture}">${opacity ? `<a:alphaModFix amt="${/\d+/.exec(opacity)![0]}"/>` : ''}</a:blip><a:srcRect/>${type === 2 ? '<a:tile tx="0" ty="0" sx="100000" sy="100000" flip="none" algn="tl"/>' : '<a:stretch><a:fillRect/></a:stretch>'}</a:blipFill>`;
			}
		}
		if (type >= 4 && type <= 8) {
			const colors = arrayOf(data(407));
			let stops =
				colors && colors.size === 8 && colors.n > 1
					? Array.from({ length: colors.n }, (_, i) => ({
							c: this.paint(colors.b.readUInt32LE(i * 8), opacity, get),
							at: colors.b.readUInt32LE(i * 8 + 4) / 65536,
						}))
					: [
							{ c: this.paint(mainColor, opacity, get), at: 0 },
							{ c: this.paint(backColor, backOpacity, get), at: 1 },
						];
			stops.sort((a, b) => a.at - b.at);
			const focus = (get(396) ?? 0) | 0;
			const reversed = (list: typeof stops) => list.map(stop => ({ ...stop, at: 1 - stop.at })).reverse();
			if (focus < 0) {
				stops = reversed(stops);
			}
			// the first colour is at the place of the focus and the other one at the far end; what is in the middle goes both ways
			const focusPart = Math.abs(focus) / 100;
			let gradientStops =
				type === 4 || type === 7
					? focusPart <= 0.01
						? reversed(stops)
						: focusPart >= 0.99
							? stops
							: [
									...stops.map(stop => ({ ...stop, at: stop.at * focusPart })),
									...reversed(stops)
										.map(stop => ({ ...stop, at: focusPart + stop.at * (1 - focusPart) }))
										.filter((_, i) => i > 0),
								]
					: stops;
			let shape = '';
			if (type === 4 || type === 7) {
				const angle = (((90 - ((get(395) ?? 0) | 0) / 65536) % 360) + 360) % 360;
				shape = `<a:lin ang="${Math.round(angle * 60000)}" scaled="1"/>`;
			} else {
				const [left, top, right, bottom] = [397, 398, 399, 400].map(id => Math.round(((signed(get(id)) ?? 0) / 65536) * 100000));
				gradientStops = focus === 100 ? stops : reversed(stops);
				shape = `<a:path path="${type === 6 ? 'shape' : 'rect'}"><a:fillToRect l="${left}" t="${top}" r="${100000 - right}" b="${100000 - bottom}"/></a:path>`;
				if (type === 6) {
					shape = '<a:path path="shape"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>';
				}
			}
			return `<a:gradFill rotWithShape="1"><a:gsLst>${gradientStops.map(stop => `<a:gs pos="${Math.round(Math.min(1, Math.max(0, stop.at)) * 100000)}">${stop.c}</a:gs>`).join('')}</a:gsLst>${shape}</a:gradFill>`;
		}
		return `<a:solidFill>${this.paint(mainColor, opacity, get)}</a:solidFill>`;
	}
	line(get: (id: number) => number | undefined, onlyIfTold = true): string | undefined {
		const switches = get(511) ?? 0;
		const isOn = switches & 0x80000 ? !!(switches & 8) : undefined;
		if (isOn === false) {
			return '<a:ln><a:noFill/></a:ln>';
		}
		if (onlyIfTold && isOn === undefined && get(448) === undefined && get(459) === undefined) {
			return undefined;
		}
		const dash = get(462) ?? 0;
		const endXml = (kind: number, widthId: number, lengthId: number, tag: string) => {
			const type = get(kind) ?? 0;
			const sizeOf = (id: number) => ['sm', 'med', 'lg'][get(id) ?? 1] ?? 'med';
			return type
				? `<a:${tag} type="${['none', 'triangle', 'stealth', 'diamond', 'oval', 'arrow'][type] ?? 'triangle'}" w="${sizeOf(widthId)}" len="${sizeOf(lengthId)}"/>`
				: '';
		};
		return `<a:ln${attrs({ w: get(459) ?? 9525, cap: [undefined, 'sq', 'flat'][{ 0: 2, 1: 1 }[get(471) ?? 2] ?? 0], cmpd: [undefined, 'dbl', 'thickThin', 'thinThick', 'tri'][get(461) ?? 0] })}><a:solidFill>${this.paint(get(448) ?? 0, alpha((get(449) ?? 65536) / 65536), get)}</a:solidFill>${dash ? `<a:prstDash val="${['solid', 'sysDash', 'sysDot', 'sysDashDot', 'sysDashDotDot', 'dot', 'dash', 'lgDash', 'dashDot', 'lgDashDot', 'lgDashDotDot'][dash] ?? 'solid'}"/>` : ''}${endXml(464, 466, 467, 'headEnd')}${endXml(465, 468, 469, 'tailEnd')}</a:ln>`;
	}
	shadow(get: (id: number) => number | undefined): string {
		const switches = get(575) ?? 0;
		if (!(switches & 0x20000 && switches & 2)) {
			return '';
		}
		const x = signed(get(517)) ?? 25400;
		const y = signed(get(518)) ?? 25400;
		return `<a:effectLst><a:outerShdw${attrs({ dist: Math.hypot(x, y), dir: (((Math.atan2(y, x) * 180) / Math.PI + 360) % 360) * 60000, algn: 'ctr', rotWithShape: 0 })}>${this.paint(get(513) ?? 0x808080, alpha((get(516) ?? 65536) / 65536), get)}</a:outerShdw></a:effectLst>`;
	}
}
