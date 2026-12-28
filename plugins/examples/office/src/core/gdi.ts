import { escapeAttr, escapeText } from './escape';
import { dibToPng } from './legacy';

/*
 * What the drawing orders of old Windows programs draw with and on: pens, brushes and fonts, and a paper that takes every
 * order as svg. WMF and EMF files are lists of such orders.
 */
export type Matrix = [number, number, number, number, number, number];
/** Left, top, right, bottom. */
export type Rect = [number, number, number, number];
interface Pen {
	kind: 'pen';
	isInvisible?: boolean;
	width: number;
	color: string;
	dash?: string;
	end?: string;
	join?: string;
}
interface Brush {
	kind: 'brush';
	fill: string;
}
interface Font {
	kind: 'font';
	height: number;
	angle: number;
	heavy: boolean;
	italic: boolean;
	under: boolean;
	strike: boolean;
	charset: number;
	face: string;
}
export type Thing = Pen | Brush | Font | { kind: 'other' };
interface State {
	world: Matrix;
	windowX: number;
	windowY: number;
	windowWidth: number;
	windowHeight: number;
	viewportX: number;
	viewportY: number;
	viewportWidth: number;
	viewportHeight: number;
	pen: Pen;
	brush: Brush;
	font: Font;
	textColor: string;
	backColor: string;
	solid: boolean;
	align: number;
	fillRule: 'evenodd' | 'nonzero';
	x: number;
	y: number;
	clipId: string;
	mapMode: number;
}

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
export const multiply = (a: Matrix, b: Matrix): Matrix => [
	a[0] * b[0] + a[1] * b[2],
	a[0] * b[1] + a[1] * b[3],
	a[2] * b[0] + a[3] * b[2],
	a[2] * b[1] + a[3] * b[3],
	a[4] * b[0] + a[5] * b[2] + b[4],
	a[4] * b[1] + a[5] * b[3] + b[5],
];
const rounded = (value: number): string => String(Math.round(value * 100) / 100);
export const hex = (color: number): string =>
	`#${((((color & 255) << 16) | (color & 0xff00) | ((color >> 16) & 255)) >>> 0).toString(16).padStart(6, '0')}`;
const DASHES: Record<number, string> = { 1: '6 3', 2: '1.5 2', 3: '6 2 1.5 2', 4: '6 2 1.5 2 1.5 2' };
const HATCHES = ['M0 4H8', 'M4 0V8', 'M0 0L8 8', 'M8 0L0 8', 'M0 4H8M4 0V8', 'M0 0L8 8M8 0L0 8'];
export const CODE_PAGES: Record<number, number> = {
	77: 10000,
	128: 932,
	129: 949,
	134: 936,
	136: 950,
	161: 1253,
	162: 1254,
	163: 1258,
	177: 1255,
	178: 1256,
	186: 1257,
	204: 1251,
	222: 874,
	238: 1250,
};
/** The font Symbol by its codes: the letters of formulas made with older programs. */
const SYMBOL_LETTERS = [
	' !∀#∃%&∋()∗+,−./0123456789:;<=>?≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼',
	'€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…⏐⎯↵ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓◊〈®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪\uf8ff〉∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭',
];
const symbolLetter = (code: number): string => {
	const byte = code & 255;
	return byte < 32 ? '' : byte < 127 ? SYMBOL_LETTERS[0][byte - 32] : byte >= 160 ? (SYMBOL_LETTERS[1][byte - 160] ?? '') : '';
};
export const BLACK_PEN: Pen = { kind: 'pen', width: 0, color: '#000000' };
const WHITE_BRUSH: Brush = { kind: 'brush', fill: '#ffffff' };
export const DEFAULT_FONT: Font = {
	kind: 'font',
	height: -12,
	angle: 0,
	heavy: false,
	italic: false,
	under: false,
	strike: false,
	charset: 0,
	face: 'Arial',
};
const NO_BRUSH: Brush = { kind: 'brush', fill: 'none' };
export const STOCK: Record<number, Thing> = {
	0: WHITE_BRUSH,
	1: { kind: 'brush', fill: '#c0c0c0' },
	2: { kind: 'brush', fill: '#808080' },
	3: { kind: 'brush', fill: '#404040' },
	4: { kind: 'brush', fill: '#000000' },
	5: NO_BRUSH,
	6: { ...BLACK_PEN, color: '#ffffff' },
	7: BLACK_PEN,
	8: { ...BLACK_PEN, isInvisible: true },
	18: WHITE_BRUSH,
	19: BLACK_PEN,
};
const MAX_SIZE = 24e6;
/** More orders than this no picture has; a damaged one could seem to. */
export const MAX_ORDERS = 400_000;

export class Paper {
	state: State = {
		world: IDENTITY,
		windowX: 0,
		windowY: 0,
		windowWidth: 1,
		windowHeight: 1,
		viewportX: 0,
		viewportY: 0,
		viewportWidth: 1,
		viewportHeight: 1,
		pen: BLACK_PEN,
		brush: WHITE_BRUSH,
		font: DEFAULT_FONT,
		textColor: '#000000',
		backColor: '#ffffff',
		solid: true,
		align: 0,
		fillRule: 'evenodd',
		x: 0,
		y: 0,
		clipId: '',
		mapMode: 1,
	};
	readonly things: (Thing | undefined)[] = [];
	private readonly savedStates: State[] = [];
	private readonly markup: string[] = [];
	private readonly defs: string[] = [];
	private idCount = 0;
	private size = 0;
	path: string[] | undefined;
	made: string[] = [];
	box: Rect | undefined;
	private drawnArea: Rect | undefined;
	/** From what the orders say to the picture. */
	get matrix(): Matrix {
		const state = this.state;
		const kx = state.viewportWidth / (state.windowWidth || 1);
		const ky = state.viewportHeight / (state.windowHeight || 1);
		return multiply(state.world, [kx, 0, 0, ky, state.viewportX - state.windowX * kx, state.viewportY - state.windowY * ky]);
	}
	pointAt(x: number, y: number, matrix = this.matrix): [number, number] {
		const point: [number, number] = [x * matrix[0] + y * matrix[2] + matrix[4], x * matrix[1] + y * matrix[3] + matrix[5]];
		const area = this.drawnArea;
		if (!area) {
			this.drawnArea = [point[0], point[1], point[0], point[1]];
		} else {
			area[0] = Math.min(area[0], point[0]);
			area[1] = Math.min(area[1], point[1]);
			area[2] = Math.max(area[2], point[0]);
			area[3] = Math.max(area[3], point[1]);
		}
		return point;
	}
	pointText(x: number, y: number): string {
		const [px, py] = this.pointAt(x, y);
		return `${rounded(px)} ${rounded(py)}`;
	}
	get scale(): number {
		const matrix = this.matrix;
		return Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])) || 1;
	}
	add(markup: string): void {
		this.size += markup.length;
		if (this.size > MAX_SIZE) {
			throw new RangeError('large');
		}
		this.markup.push(markup);
	}
	private get clipAttribute(): string {
		return this.state.clipId ? ` clip-path="url(#${this.state.clipId})"` : '';
	}
	private stroke(): string {
		const { pen } = this.state;
		const width = pen.width * this.scale;
		return pen.isInvisible
			? ''
			: ` stroke="${pen.color}"${width < 0.7 ? ' stroke-width="1" vector-effect="non-scaling-stroke"' : ` stroke-width="${rounded(width)}"`}${
					pen.dash
						? ` stroke-dasharray="${pen.dash
								.split(' ')
								.map(length => rounded(+length * Math.max(width, 1)))
								.join(' ')}"`
						: ''
				}${pen.end ? ` stroke-linecap="${pen.end}"` : ''}${pen.join ? ` stroke-linejoin="${pen.join}"` : ''}`;
	}
	/** Draws a shape, or keeps it when the orders are building an outline. */
	draw(outline: string, isFilled: boolean, hasLine = true): void {
		if (!outline) {
			return;
		}
		if (this.path) {
			this.path.push(outline);
			return;
		}
		const { brush, fillRule: rule } = this.state;
		const fill = isFilled ? brush.fill : 'none';
		const stroke = hasLine ? this.stroke() : '';
		if (fill === 'none' && !stroke) {
			return;
		}
		this.add(
			`<path d="${outline}" fill="${fill}"${isFilled && rule === 'evenodd' ? ' fill-rule="evenodd"' : ''}${stroke}${this.clipAttribute}/>`,
		);
	}
	polygon(points: number[], closed: boolean): string {
		let outline = '';
		for (let i = 0; i + 1 < points.length; i += 2) {
			outline += `${i ? 'L' : 'M'}${this.pointText(points[i], points[i + 1])}`;
		}
		return outline && closed ? `${outline}Z` : outline;
	}
	bezier(points: number[], goesOn: boolean): string {
		let outline = goesOn ? '' : `M${this.pointText(points[0], points[1])}`;
		for (let i = goesOn ? 0 : 2; i + 5 < points.length; i += 6) {
			outline += `C${this.pointText(points[i], points[i + 1])} ${this.pointText(points[i + 2], points[i + 3])} ${this.pointText(points[i + 4], points[i + 5])}`;
		}
		return outline;
	}
	/** What goes on from the place of the pen: a line inside an outline carries it on. */
	drawOn(outline: string, x: number, y: number): void {
		const from = this.path?.length ? '' : `M${this.pointText(this.state.x, this.state.y)}`;
		this.state.x = x;
		this.state.y = y;
		this.draw(from + outline, false);
	}
	moveTo(x: number, y: number): void {
		this.state.x = x;
		this.state.y = y;
		this.path?.push(`M${this.pointText(x, y)}`);
	}
	rect(left: number, top: number, right: number, bottom: number): string {
		return this.polygon([left, top, right, top, right, bottom, left, bottom], true);
	}
	/** A piece of an ellipse, from one angle on by another. */
	arc(left: number, top: number, right: number, bottom: number, start: number, sweep: number, first = 'M'): string {
		sweep = Number.isFinite(sweep) ? Math.max(-2 * Math.PI, Math.min(2 * Math.PI, sweep)) : 0;
		const cx = (left + right) / 2;
		const cy = (top + bottom) / 2;
		const rx = (right - left) / 2;
		const ry = (bottom - top) / 2;
		const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
		const step = sweep / pieces;
		const handle = (4 / 3) * Math.tan(step / 4);
		const pointAt = (angle: number): [number, number] => [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)];
		let outline = `${first}${this.pointText(...pointAt(start))}`;
		for (let index = 0; index < pieces; index++) {
			const from = start + step * index;
			const to = from + step;
			const [x0, y0] = pointAt(from);
			const [x1, y1] = pointAt(to);
			outline += `C${this.pointText(x0 - handle * rx * Math.sin(from), y0 + handle * ry * Math.cos(from))} ${this.pointText(x1 + handle * rx * Math.sin(to), y1 - handle * ry * Math.cos(to))} ${this.pointText(x1, y1)}`;
		}
		return outline;
	}
	round(left: number, top: number, right: number, bottom: number, cornerWidth: number, cornerHeight: number): string {
		const radiusX = (Math.min(Math.abs(cornerWidth), Math.abs(right - left)) / 2) * Math.sign(right - left || 1);
		const radiusY = (Math.min(Math.abs(cornerHeight), Math.abs(bottom - top)) / 2) * Math.sign(bottom - top || 1);
		const quarter = Math.PI / 2;
		if (!radiusX || !radiusY) {
			return this.rect(left, top, right, bottom);
		}
		return `${this.arc(left, top, left + 2 * radiusX, top + 2 * radiusY, Math.PI, quarter)}${this.arc(right - 2 * radiusX, top, right, top + 2 * radiusY, -quarter, quarter, 'L')}${this.arc(right - 2 * radiusX, bottom - 2 * radiusY, right, bottom, 0, quarter, 'L')}${this.arc(left, bottom - 2 * radiusY, left + 2 * radiusX, bottom, quarter, quarter, 'L')}Z`;
	}
	/** `Arc`, `Chord` and `Pie`: from the ray through one point to the one through another, against the clock as it is seen. */
	arcShape(
		shape: 'arc' | 'chord' | 'pie',
		left: number,
		top: number,
		right: number,
		bottom: number,
		x1: number,
		y1: number,
		x2: number,
		y2: number,
		isClockwise = false,
	): string {
		const cx = (left + right) / 2;
		const cy = (top + bottom) / 2;
		const rx = (right - left) / 2 || 1;
		const ry = (bottom - top) / 2 || 1;
		const start = Math.atan2((y1 - cy) / ry, (x1 - cx) / rx);
		const end = Math.atan2((y2 - cy) / ry, (x2 - cx) / rx);
		const matrix = this.matrix;
		const isNegative = (matrix[0] * matrix[3] - matrix[1] * matrix[2]) * rx * ry > 0 !== isClockwise;
		let sweep = end - start;
		if (isNegative) {
			while (sweep >= -1e-9) {
				sweep -= 2 * Math.PI;
			}
		} else {
			while (sweep <= 1e-9) {
				sweep += 2 * Math.PI;
			}
		}
		return shape === 'pie'
			? `M${this.pointText(cx, cy)}${this.arc(left, top, right, bottom, start, sweep, 'L')}Z`
			: `${this.arc(left, top, right, bottom, start, sweep)}${shape === 'chord' ? 'Z' : ''}`;
	}
	clip(outline: string | undefined, isWithin = true): void {
		if (outline === undefined) {
			this.state.clipId = '';
			return;
		}
		const id = `c${++this.idCount}`;
		this.defs.push(
			`<clipPath id="${id}"${isWithin && this.state.clipId ? ` clip-path="url(#${this.state.clipId})"` : ''}><path d="${outline || 'M0 0'}"${this.state.fillRule === 'evenodd' ? ' clip-rule="evenodd"' : ''}/></clipPath>`,
		);
		this.state.clipId = id;
	}
	save(): void {
		this.savedStates.push({ ...this.state });
	}
	restore(level: number): void {
		let saved: State | undefined;
		if (level < 0) {
			for (let rest = Math.min(-level, this.savedStates.length); rest > 0; rest--) {
				saved = this.savedStates.pop();
			}
		} else if (level > 0 && level <= this.savedStates.length) {
			saved = this.savedStates[level - 1];
			this.savedStates.length = level - 1;
		}
		if (saved) {
			this.state = saved;
		}
	}
	selectThing(thing: Thing | undefined): void {
		if (thing?.kind === 'pen') {
			this.state.pen = thing;
		} else if (thing?.kind === 'brush') {
			this.state.brush = thing;
		} else if (thing?.kind === 'font') {
			this.state.font = thing;
		}
	}
	makeBrush(style: number, color: number, hatch: number): Brush {
		if (style === 1) {
			return NO_BRUSH;
		}
		if (style !== 2) {
			return { kind: 'brush', fill: hex(color) };
		}
		const id = `h${++this.idCount}`;
		this.defs.push(
			`<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse">${this.state.solid ? `<rect width="8" height="8" fill="${this.state.backColor}"/>` : ''}<path d="${HATCHES[hatch] ?? HATCHES[5]}" stroke="${hex(color)}" fill="none"/></pattern>`,
		);
		return { kind: 'brush', fill: `url(#${id})` };
	}
	patternBrush(dib: Buffer): Brush {
		const png = dibToPng(dib);
		if (!png) {
			return { kind: 'brush', fill: '#808080' };
		}
		const id = `h${++this.idCount}`;
		const width = png.readUInt32BE(16);
		const height = png.readUInt32BE(20);
		this.defs.push(
			`<pattern id="${id}" width="${width}" height="${height}" patternUnits="userSpaceOnUse"><image width="${width}" height="${height}" href="data:image/png;base64,${png.toString('base64')}"/></pattern>`,
		);
		return { kind: 'brush', fill: `url(#${id})` };
	}
	makePen(style: number, width: number, color: number): Pen {
		const lineStyle = style & 15;
		return {
			kind: 'pen',
			isInvisible: lineStyle === 5,
			width: Math.abs(width),
			color: hex(color),
			dash: DASHES[lineStyle],
			end:
				style & 0x200 || !(style & 0x10000)
					? width > 1
						? style & 0x200
							? undefined
							: 'round'
						: undefined
					: style & 0x100
						? 'square'
						: 'round',
			join: style & 0x1000 ? 'bevel' : style & 0x2000 ? undefined : width > 1 ? 'round' : undefined,
		};
	}
	/** A bitmap over a place. The order that joins it with what is there says whether it is a mask. */
	drawImage(
		png: Buffer | undefined,
		x: number,
		y: number,
		width: number,
		height: number,
		rasterOp: number,
		crop?: [x: number, y: number, width: number, height: number],
		opacity = 1,
	): void {
		if (!png || !width || !height) {
			return;
		}
		const pngWidth = png.readUInt32BE(16);
		const pngHeight = png.readUInt32BE(20);
		const [cropX, cropY, cropWidth, cropHeight] = crop && crop[2] && crop[3] ? crop : [0, 0, pngWidth, pngHeight];
		const matrix = multiply([width / cropWidth, 0, 0, height / cropHeight, x, y], this.matrix);
		this.pointAt(x, y);
		this.pointAt(x + width, y + height);
		const blendMode = rasterOp === 0x8800c6 ? 'multiply' : rasterOp === 0xee0086 ? 'screen' : rasterOp === 0x660046 ? 'difference' : '';
		const isCropped = cropX || cropY || Math.abs(cropWidth) !== pngWidth || Math.abs(cropHeight) !== pngHeight;
		this.add(
			`<g${this.clipAttribute}${opacity < 1 ? ` opacity="${rounded(opacity)}"` : ''}${blendMode ? ` style="mix-blend-mode:${blendMode}"` : ''}><svg x="0" y="0" width="${Math.abs(cropWidth)}" height="${Math.abs(cropHeight)}" transform="matrix(${matrix.map(value => +value.toFixed(5)).join(' ')})"${isCropped ? ` viewBox="${cropX} ${cropY} ${Math.abs(cropWidth)} ${Math.abs(cropHeight)}"` : ''}><image width="${pngWidth}" height="${pngHeight}" preserveAspectRatio="none" href="data:image/png;base64,${png.toString('base64')}"/></svg></g>`,
		);
	}
	drawGradient(outline: string, from: string, to: string, isVertical: boolean): void {
		const id = `g${++this.idCount}`;
		this.defs.push(
			`<linearGradient id="${id}"${isVertical ? ' x2="0" y2="1"' : ''}><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`,
		);
		this.add(`<path d="${outline}" fill="url(#${id})"${this.clipAttribute}/>`);
	}
	/** An order that fills a place without a picture. */
	fillPlace(rasterOp: number, x: number, y: number, width: number, height: number): void {
		const fill =
			rasterOp === 0xf00021 ? this.state.brush.fill : rasterOp === 0x42 ? '#000000' : rasterOp === 0xff0062 ? '#ffffff' : 'none';
		if (fill !== 'none' && width && height) {
			this.add(`<path d="${this.rect(x, y, x + width, y + height)}" fill="${fill}"${this.clipAttribute}/>`);
		}
	}
	/** `dx` is how far each letter goes on; without it the letters lie as the font has them. */
	drawText(text: string, x: number, y: number, advances: number[] | undefined, box: Rect | undefined, options: number): void {
		const state = this.state;
		const matrix = this.matrix;
		const { font } = state;
		if (box && options & 2) {
			this.add(`<path d="${this.rect(...box)}" fill="${state.backColor}"${this.clipAttribute}/>`);
		}
		if (state.align & 1) {
			x = state.x;
			y = state.y;
		}
		if (!text.trim() && !(state.align & 1)) {
			return;
		}
		const scaleY = Math.hypot(matrix[2], matrix[3]) || 1;
		const scaleX = Math.hypot(matrix[0], matrix[1]) || 1;
		const size = Math.max((font.height < 0 ? -font.height : font.height ? font.height * 0.86 : 12) * scaleY, 0.5);
		const width = advances?.reduce((sum, advance) => sum + advance, 0) ?? 0;
		const angle =
			(Math.atan2(
				matrix[1],
				Math.abs(matrix[0]) < 1e-9 && Math.abs(matrix[1]) < 1e-9
					? 1
					: matrix[0] < 0 && Math.abs(matrix[1]) < 1e-9
						? -matrix[0]
						: matrix[0],
			) *
				180) /
				Math.PI -
			font.angle / 10;
		const horizontal = state.align & 6;
		const [px, py] = this.pointAt(x, y);
		const baseline = (state.align & 24) === 24 ? 0 : (state.align & 24) === 8 ? -0.21 * size : 0.9 * size;
		const startX = horizontal === 6 ? (-width * scaleX) / 2 : horizontal === 2 ? -width * scaleX : 0;
		let nextX = startX;
		let letterXs = '';
		if (advances) {
			let index = 0;
			for (const char of text) {
				letterXs += `${index ? ' ' : ''}${rounded(nextX)}`;
				for (let unit = 0; unit < char.length; unit++) {
					nextX += (advances[index++] ?? 0) * scaleX;
				}
			}
		}
		if (state.align & 1) {
			state.x += width * Math.cos((font.angle * Math.PI) / 1800);
			state.y -= width * Math.sin((font.angle * Math.PI) / 1800) * Math.sign(matrix[3] || 1);
		}
		if (!text.trim()) {
			return;
		}
		if (this.path) {
			return;
		}
		const background =
			state.solid && !(options & 2) && advances && state.backColor !== '#ffffff'
				? `<rect x="${rounded(startX)}" y="${rounded(baseline - 0.9 * size)}" width="${rounded(width * scaleX)}" height="${rounded(size * 1.12)}" fill="${state.backColor}"/>`
				: '';
		const escaped = escapeText(text);
		this.add(
			`<g${this.clipAttribute}><g transform="translate(${rounded(px)} ${rounded(py)})${Math.abs(angle) > 0.01 ? ` rotate(${rounded(angle)})` : ''}">${background}<text x="${letterXs || rounded(startX)}" y="${rounded(baseline)}" font-family="${escapeAttr(font.face)}" font-size="${rounded(size)}" fill="${state.textColor}"${!advances && horizontal ? ` text-anchor="${horizontal === 6 ? 'middle' : 'end'}"` : ''}${font.heavy ? ' font-weight="bold"' : ''}${font.italic ? ' font-style="italic"' : ''}${font.under || font.strike ? ` text-decoration="${font.under ? 'underline ' : ''}${font.strike ? 'line-through' : ''}"` : ''} xml:space="preserve">${escaped}</text></g></g>`,
		);
	}
	/** The letters of a font of signs, which have codes of their own. */
	lettersOf(raw: string): string {
		const { face, charset: set } = this.state.font;
		return /^symbol/i.test(face)
			? [...raw].map(char => symbolLetter(char.charCodeAt(0))).join('')
			: set === 2 || /wingdings|webdings/i.test(face)
				? [...raw]
						.map(char => (char.charCodeAt(0) < 256 && char > ' ' ? String.fromCharCode(0xf000 + char.charCodeAt(0)) : char))
						.join('')
				: raw;
	}
	get isEmpty(): boolean {
		return !this.markup.length;
	}
	toSvg(): string {
		const box = this.box ?? this.drawnArea ?? [0, 0, 1, 1];
		const width = box[2] - box[0] || 1;
		const height = box[3] - box[1] || 1;
		const zoom =
			Math.max(width, height) > 4000
				? 4000 / Math.max(width, height)
				: Math.max(width, height) < 200
					? 200 / Math.max(width, height)
					: 1;
		return `<svg xmlns="http://www.w3.org/2000/svg" width="${rounded(width * zoom)}" height="${rounded(height * zoom)}" viewBox="${rounded(box[0])} ${rounded(box[1])} ${rounded(width)} ${rounded(height)}" preserveAspectRatio="none">${this.defs.length ? `<defs>${this.defs.join('')}</defs>` : ''}${this.markup.join('')}</svg>`;
	}
}
