import {
	colorTransform,
	inverse,
	isCover,
	isPlain,
	Light,
	Mark,
	Matrix,
	multiply,
	Op,
	Placed,
	scaleOf,
	State,
	transformPoint,
} from '../picture/edits';
import { bmp, gif } from '../picture/encode';
import { Facts, MIME, Type } from '../picture/look';
import { t } from './kit';
import { drawLit, hasFilters, letGoOfLight } from './picture-light';

type Pixels = ImageBitmap | HTMLImageElement;
export const canvas = (width: number, height: number): HTMLCanvasElement => {
	const element = document.createElement('canvas');
	element.width = width;
	element.height = height;
	return element;
};
/** With this many pixels a picture is not worth a smaller copy. */
const LITTLE = 3e6;

/**
 * The pixels of a picture, only as many as are needed: a copy of the size it is shown in, and all of them only
 * while it is looked at closely. What is not needed is given back at once; it would wait for nobody to collect it.
 */
export class Source {
	w = 0;
	h = 0;
	/** Only the beginning of the file could be read. */
	torn = false;
	closed = false;
	private readonly blob: Blob;
	private small?: ImageBitmap;
	private full?: ImageBitmap;
	private vector?: HTMLImageElement;
	private address?: string;
	private getting?: Promise<boolean>;
	private leaving?: number;
	private constructor(
		bytes: Uint8Array,
		readonly facts: Facts,
	) {
		this.blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: MIME[facts.type === 'tif' ? 'png' : facts.type!] });
	}
	/** `fit` says how large it will be shown, from its size. */
	static async open(bytes: Uint8Array, facts: Facts, fit: (w: number, h: number) => number): Promise<Source> {
		const source = new Source(bytes, facts);
		try {
			await source.begin(fit);
			return source;
		} catch (error) {
			source.close();
			throw error;
		}
	}
	private async begin(fit: (w: number, h: number) => number): Promise<void> {
		const { facts } = this;
		if (facts.type === 'svg') {
			this.vector = await this.element();
			this.w = facts.w;
			this.h = facts.h;
			return;
		}
		if (facts.type === 'jpg' && facts.w * facts.h > LITTLE) {
			this.w = facts.w;
			this.h = facts.h;
			if (await this.get(fit(facts.w, facts.h)).catch(() => false)) {
				return;
			}
		}
		const bitmap = await this.all();
		this.w = bitmap.width;
		this.h = bitmap.height;
		const scale = fit(this.w, this.h);
		if (this.w * this.h > LITTLE && scale < 0.6) {
			this.small = await resized(bitmap, this.w * scale, this.h * scale);
			bitmap.close();
		} else {
			this.full = bitmap;
		}
	}
	/** The picture as the browser shows it by itself: it moves, or stays sharp at any size. */
	get url(): string {
		return (this.address ??= URL.createObjectURL(this.blob));
	}
	private async element(): Promise<HTMLImageElement> {
		const image = new Image();
		image.src = this.url;
		await image.decode();
		return image;
	}
	/** Every pixel; of a file whose end is missing, those that are there. */
	private async all(): Promise<ImageBitmap> {
		if (!this.torn) {
			try {
				const bitmap = await createImageBitmap(this.blob);
				const { w, h, turned } = this.facts;
				if (turned < 5 || w === h || bitmap.width !== h) {
					return bitmap;
				}
				/* this engine left it lying on its side; an element stands it up */
				bitmap.close();
				return await drawnFrom(await this.element());
			} catch {
				/* an element is less strict */
			}
		}
		const image = await this.element();
		this.torn = true;
		return drawnFrom(image);
	}

	/** The best there is now for this size; 1 is as large as in the file. */
	at(scale: number): Pixels | undefined {
		return (
			this.vector ?? (this.small && (!this.full || this.small.width >= this.w * Math.min(1, scale) * 0.99) ? this.small : this.full)
		);
	}
	enough(scale: number): boolean {
		return !!this.vector || !!this.full || (!!this.small && this.small.width >= this.w * Math.min(1, scale) * 0.98);
	}
	/** Gets the pixels for this size; true when there are better ones than before. */
	fetchFor(scale: number): Promise<boolean> {
		clearTimeout(this.leaving);
		this.leaving = undefined;
		if (this.enough(scale)) {
			return Promise.resolve(false);
		}
		return (this.getting ??= this.get(scale).finally(() => {
			this.getting = undefined;
		}));
	}
	private async get(scale: number): Promise<boolean> {
		if (this.closed) {
			return false;
		}
		const width = this.w * Math.min(1, scale);
		let bitmap: ImageBitmap;
		if (this.w * this.h <= LITTLE || scale > 0.6) {
			bitmap = await this.all();
			if (this.closed) {
				bitmap.close();
				return false;
			}
			this.full?.close();
			this.full = bitmap;
			return true;
		}
		// a JPEG can be read at a part of its size, which takes a fraction of the time and the memory
		const eighths = [1, 2, 3, 4].find(count => (this.w * count) / 8 >= width);
		let from: ImageBitmap | VideoFrame | undefined;
		if (this.facts.type === 'jpg' && !this.facts.profile && eighths && typeof ImageDecoder === 'function') {
			const size = this.facts.turned > 4 ? [this.h, this.w] : [this.w, this.h];
			const decoder = new ImageDecoder({
				data: await this.blob.arrayBuffer(),
				type: MIME.jpg,
				desiredWidth: Math.ceil((size[0] * eighths) / 8),
				desiredHeight: Math.ceil((size[1] * eighths) / 8),
			});
			from = await decoder.decode().then(
				result => result.image,
				() => undefined,
			);
			decoder.close();
		}
		from ??= await this.all();
		try {
			bitmap = await resized(from, width, (this.h * width) / this.w);
		} finally {
			from.close();
		}
		if (this.closed) {
			bitmap.close();
			return false;
		}
		this.small?.close();
		this.small = bitmap;
		return true;
	}
	/** All pixels, for as long as something is made from them. */
	async allPixels(): Promise<Pixels> {
		if (this.vector) {
			return this.vector;
		}
		if (!this.full) {
			while (this.getting) {
				await this.getting;
			}
			this.full ??= await this.all();
		}
		return this.full;
	}
	/** Nobody looks closely any more: all pixels are kept for a moment, in case they are wanted again. */
	rest(atOnce = false): void {
		const full = this.full;
		if (!full || !this.small || this.vector) {
			return;
		}
		clearTimeout(this.leaving);
		const letGo = () => {
			this.leaving = undefined;
			if (this.full === full && this.small) {
				full.close();
				this.full = undefined;
			}
		};
		if (atOnce) {
			letGo();
		} else {
			this.leaving = window.setTimeout(letGo, 4000);
		}
	}
	close(): void {
		this.closed = true;
		clearTimeout(this.leaving);
		this.small?.close();
		this.full?.close();
		this.small = this.full = this.vector = undefined;
		if (this.address) {
			URL.revokeObjectURL(this.address);
			this.address = undefined;
		}
	}
}
const drawnFrom = (image: HTMLImageElement): Promise<ImageBitmap> | ImageBitmap => {
	const { naturalWidth: width, naturalHeight: height } = image;
	if (typeof OffscreenCanvas === 'function') {
		const offscreen = new OffscreenCanvas(width, height);
		offscreen.getContext('2d')!.drawImage(image, 0, 0);
		return offscreen.transferToImageBitmap();
	}
	const element = canvas(width, height);
	element.getContext('2d')!.drawImage(image, 0, 0);
	return createImageBitmap(element).finally(() => {
		element.width = 0;
	});
};
const resized = (image: ImageBitmapSource, width: number, height: number): Promise<ImageBitmap> =>
	createImageBitmap(image, {
		resizeWidth: Math.max(1, Math.round(width)),
		resizeHeight: Math.max(1, Math.round(height)),
		resizeQuality: 'high',
	});
/** A small picture for the strip, as light as it can be. */
export async function thumbnail(bytes: Uint8Array, facts: Facts, side: number): Promise<Blob> {
	const source = await Source.open(bytes, facts, (width, height) => Math.min(1, side / Math.min(width, height)));
	try {
		const scale = Math.min(1, side / Math.min(source.w, source.h));
		const width = Math.max(1, Math.round(Math.min(source.w * scale, side * 2)));
		const height = Math.max(1, Math.round(Math.min(source.h * scale, side * 2)));
		const hasOffscreen = typeof OffscreenCanvas === 'function';
		const offscreen = hasOffscreen ? new OffscreenCanvas(width, height) : canvas(width, height);
		const ctx = offscreen.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(
			source.at(scale)!,
			(width - source.w * scale) / 2,
			(height - source.h * scale) / 2,
			source.w * scale,
			source.h * scale,
		);
		return 'convertToBlob' in offscreen
			? await offscreen.convertToBlob({ type: 'image/webp', quality: 0.8 })
			: (await blobOf(offscreen, 'image/webp', 0.8))!;
	} finally {
		source.close();
	}
}

// --- light and colour ---
const SVG = 'http://www.w3.org/2000/svg';
const svgElement = (name: string, attributes: Record<string, string>, ...children: Element[]): Element => {
	const element = document.createElementNS(SVG, name);
	for (const [name, value] of Object.entries(attributes)) {
		element.setAttribute(name, value);
	}
	element.append(...children);
	return element;
};
let filters: Element | undefined;
let lastKey = '';
/** How far sharpening looks around a point: details of a size that belongs to the picture, so it looks the same at every zoom. */
const blurRadius = (light: Light, state: State, scale: number): number =>
	light.sharpness ? Math.max(0.3, (Math.max(...state.own) / 2400) * scale) : 0;
/** The filters for this light, the same ones for the screen and for the file; `#light0` does not sharpen. */
function filterOf(light: Light, blur: number): string {
	if (isPlain(light)) {
		return 'none';
	}
	filters ??= document.body.appendChild(
		svgElement('svg', { width: '0', height: '0', style: 'position:absolute', 'aria-hidden': 'true' }),
	);
	const { gamma, matrix } = colorTransform(light);
	const strength = (light.sharpness / 100) * 1.6;
	const key = JSON.stringify([light, blur]);
	if (key === lastKey) {
		return 'url(#light)';
	}
	lastKey = key;
	const filter = (id: string, isSharp: boolean) => {
		const steps: Element[] = [];
		if (gamma !== 1) {
			steps.push(
				svgElement(
					'feComponentTransfer',
					{},
					...['R', 'G', 'B'].map(channel => svgElement(`feFunc${channel}`, { type: 'gamma', exponent: String(gamma) })),
				),
			);
		}
		steps.push(
			svgElement('feColorMatrix', {
				values: `${[0, 1, 2].map(row => `${matrix.slice(row * 4, row * 4 + 3).join(' ')} 0 ${matrix[row * 4 + 3]}`).join(' ')} 0 0 0 1 0`,
				result: 'c',
			}),
		);
		if (isSharp) {
			steps.push(
				svgElement('feGaussianBlur', { stdDeviation: String(blur) }),
				svgElement('feComposite', { in: 'c', operator: 'arithmetic', k2: String(1 + strength), k3: String(-strength) }),
			);
		}
		return svgElement(
			'filter',
			{
				id,
				filterUnits: 'userSpaceOnUse',
				x: '-100000',
				y: '-100000',
				width: '400000',
				height: '400000',
				'color-interpolation-filters': 'sRGB',
			},
			...steps,
		);
	};
	filters.replaceChildren(filter('light', blur > 0), ...(blur ? [filter('light0', false)] : []));
	return 'url(#light)';
}

// --- drawing over it ---
const FONT = 'system-ui, sans-serif';
const LINE_HEIGHT = 1.25;
export const fontOf = (size: number): string => `600 ${size}px ${FONT}`;
let measureCtx: CanvasRenderingContext2D | undefined;
export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}
/** What a mark covers, in its own pixels. */
export function boxOf(mark: Mark): Rect {
	switch (mark.k) {
		case 'pen':
		case 'marker': {
			let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
			for (let i = 0; i < mark.pts.length; i += 2) {
				left = Math.min(left, mark.pts[i]);
				right = Math.max(right, mark.pts[i]);
				top = Math.min(top, mark.pts[i + 1]);
				bottom = Math.max(bottom, mark.pts[i + 1]);
			}
			return { x: left, y: top, w: right - left, h: bottom - top };
		}
		case 'line':
		case 'arrow':
			return {
				x: Math.min(mark.x1, mark.x2),
				y: Math.min(mark.y1, mark.y2),
				w: Math.abs(mark.x2 - mark.x1),
				h: Math.abs(mark.y2 - mark.y1),
			};
		case 'text': {
			measureCtx ??= canvas(1, 1).getContext('2d')!;
			measureCtx.font = fontOf(100);
			const lines = mark.text.split('\n');
			return {
				x: mark.x,
				y: mark.y,
				w: (Math.max(...lines.map(line => measureCtx!.measureText(line).width)) * mark.size) / 100,
				h: lines.length * mark.size * LINE_HEIGHT,
			};
		}
		default:
			return mark;
	}
}
function pathOf(mark: Mark): Path2D {
	const path = new Path2D();
	switch (mark.k) {
		case 'pen':
		case 'marker': {
			const { pts: points } = mark;
			path.moveTo(points[0], points[1]);
			if (points.length < 6) {
				path.lineTo(points[points.length - 2] + 0.01, points[points.length - 1]);
				return path;
			}
			for (let i = 2; i < points.length - 2; i += 2) {
				path.quadraticCurveTo(points[i], points[i + 1], (points[i] + points[i + 2]) / 2, (points[i + 1] + points[i + 3]) / 2);
			}
			path.lineTo(points[points.length - 2], points[points.length - 1]);
			return path;
		}
		case 'line':
			path.moveTo(mark.x1, mark.y1);
			path.lineTo(mark.x2, mark.y2);
			return path;
		case 'ellipse':
			path.ellipse(mark.x + mark.w / 2, mark.y + mark.h / 2, mark.w / 2, mark.h / 2, 0, 0, 7);
			return path;
		case 'arrow': {
			const { shaft, tip } = arrow(mark);
			path.moveTo(mark.x1, mark.y1);
			path.lineTo(...shaft);
			path.moveTo(...tip[0]);
			path.lineTo(mark.x2, mark.y2);
			path.lineTo(...tip[1]);
			return path;
		}
		default: {
			const box = boxOf(mark);
			path.rect(box.x, box.y, box.w, box.h);
			return path;
		}
	}
}
/** The head of an arrow grows with its line, and never beyond half of a short one. */
function arrow(mark: Extract<Mark, { x1: number }>): { shaft: [number, number]; tip: [number, number][] } {
	const dx = mark.x2 - mark.x1;
	const dy = mark.y2 - mark.y1;
	const length = Math.hypot(dx, dy) || 1;
	const headLength = Math.min(length * 0.5, mark.width * 4.5);
	const angle = Math.atan2(dy, dx);
	const tipAt = (turn: number): [number, number] => [
		mark.x2 - headLength * Math.cos(angle + turn),
		mark.y2 - headLength * Math.sin(angle + turn),
	];
	return {
		shaft: [mark.x2 - (dx / length) * headLength * 0.3, mark.y2 - (dy / length) * headLength * 0.3],
		tip: [tipAt(0.5), tipAt(-0.5)],
	};
}
/** Whether a point is on a mark; `slack` is how far beside it still counts. */
export function hits(mark: Mark, x: number, y: number, slack: number): boolean {
	measureCtx ??= canvas(1, 1).getContext('2d')!;
	const box = boxOf(mark);
	const isNear = x >= box.x - slack && y >= box.y - slack && x <= box.x + box.w + slack && y <= box.y + box.h + slack;
	if (!isNear || mark.k === 'text' || isCover(mark)) {
		return isNear;
	}
	measureCtx.lineWidth = mark.width + slack * 2;
	const path = pathOf(mark);
	return measureCtx.isPointInStroke(path, x, y) || ('filled' in mark && !!mark.filled && measureCtx.isPointInPath(path, x, y));
}

/** What a mosaic shows: a few cells with the average of what is under them. Nothing finer than that gets into the file. */
const mosaics = new WeakMap<Placed, { from: Source; c: HTMLCanvasElement }>();
function cellsOf(placed: Placed, box: Rect, source: Source, ownSize: readonly [number, number]): HTMLCanvasElement | undefined {
	const known = mosaics.get(placed);
	if (known?.from === source) {
		return known.c;
	}
	const cellSize = Math.max(2, Math.min(Math.min(box.w, box.h) / 2, (Math.max(...ownSize) * scaleOf(placed.m)) / 55));
	const cols = Math.max(1, Math.round(box.w / cellSize));
	const rows = Math.max(1, Math.round(box.h / cellSize));
	const image = source.at(0);
	if (!image) {
		return undefined;
	}
	const fineCanvas = canvas(cols * 8, rows * 8);
	const fineCtx = fineCanvas.getContext('2d')!;
	fineCtx.imageSmoothingQuality = 'high';
	fineCtx.setTransform(
		...multiply([(cols * 8) / box.w, 0, 0, (rows * 8) / box.h, (-box.x * cols * 8) / box.w, (-box.y * rows * 8) / box.h], placed.m),
	);
	fineCtx.drawImage(image, 0, 0, source.w, source.h);
	const cellCanvas = canvas(cols, rows);
	const cellCtx = cellCanvas.getContext('2d')!;
	cellCtx.imageSmoothingQuality = 'high';
	cellCtx.drawImage(fineCanvas, 0, 0, cols, rows);
	fineCanvas.width = 0;
	mosaics.set(placed, { from: source, c: cellCanvas });
	return cellCanvas;
}
function drawMark(
	ctx: CanvasRenderingContext2D,
	placed: Placed,
	source: Source,
	state: State,
	view: Matrix,
	light: string,
	area: Rect,
): void {
	const { mark } = placed;
	const matrix = multiply(view, multiply(state.m, inverse(placed.m)));
	ctx.setTransform(...matrix);
	if (isCover(mark)) {
		const mosaic = cellsOf(placed, mark, source, state.own);
		const drawCells = (on: CanvasRenderingContext2D) => {
			on.imageSmoothingEnabled = mark.k === 'blur';
			on.imageSmoothingQuality = 'high';
			on.drawImage(mosaic!, mark.x, mark.y, mark.w, mark.h);
			on.imageSmoothingEnabled = true;
		};
		if (mosaic && light !== 'none' && !hasFilters()) {
			drawLit(ctx, within(area, matrix, mark), state.light, 0, (on, x, y) => {
				on.setTransform(...multiply([1, 0, 0, 1, -x, -y], matrix));
				drawCells(on);
			});
		} else if (mosaic) {
			ctx.filter = light;
			drawCells(ctx);
			ctx.filter = 'none';
		}
		return;
	}
	ctx.fillStyle = ctx.strokeStyle = mark.color;
	if (mark.k === 'text') {
		ctx.font = fontOf(mark.size);
		/* where a page puts it that has lines of this height */
		const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = ctx.measureText('x');
		const baseline = (mark.size * LINE_HEIGHT - ascent - descent) / 2 + ascent;
		mark.text.split('\n').forEach((line, index) => ctx.fillText(line, mark.x, mark.y + mark.size * index * LINE_HEIGHT + baseline));
		return;
	}
	ctx.lineWidth = mark.width;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	if (mark.k === 'box') {
		ctx.lineJoin = 'miter';
	}
	const path = pathOf(mark);
	if (mark.k === 'marker') {
		/* ink on paper, and a little of it on what is dark */
		ctx.lineCap = 'butt';
		ctx.globalAlpha = 0.6;
		ctx.globalCompositeOperation = 'multiply';
		ctx.stroke(path);
		ctx.globalAlpha = 0.22;
		ctx.globalCompositeOperation = 'source-over';
		ctx.stroke(path);
		ctx.globalAlpha = 1;
	} else if ('filled' in mark && mark.filled) {
		ctx.fill(path);
	} else {
		ctx.stroke(path);
	}
}

/** A picture on the screen: the one of this page, or one beside it that the page went on to before its host did. */
export interface Shown {
	name: string;
	bytes: number;
	/** The state of the file on disk that was read. */
	mark: string;
	/** The edits it was left with, where its file stays open. */ edits?: Op[];
	facts: Facts;
	source?: Source;
	/** Why there is nothing to see. */
	why?: string;
}
/** Where the picture lies on the canvas: its size and its left upper corner. */
export interface Place {
	scale: number;
	x: number;
	y: number;
}

/** The part of an area of the canvas in which something lies that has this box in its own pixels. */
function within(area: Rect, matrix: Matrix, { x, y, w, h }: Rect): Rect {
	const corners = [transformPoint(matrix, x, y), transformPoint(matrix, x + w, y), transformPoint(matrix, x, y + h), transformPoint(matrix, x + w, y + h)];
	const along = (axis: 0 | 1, from: number, length: number): [number, number] => {
		const places = corners.map(corner => corner[axis]);
		const start = Math.max(from, Math.min(...places));
		return [start, Math.min(from + length, Math.max(...places)) - start];
	};
	const [left, width] = along(0, area.x, area.w);
	const [top, height] = along(1, area.y, area.h);
	return { x: left, y: top, w: width, h: height };
}
/** Draws the edited picture; `view` leads from its pixels to the canvas. The canvas shows the same as the file will. */
export function paint(
	ctx: CanvasRenderingContext2D,
	source: Source,
	state: State,
	view: Matrix,
	options: {
		/** This one is being written just now. */ without?: number;
		pixels?: Pixels;
		/** Only this part of the canvas is drawn. */ area?: Rect;
		/** From this size on its pixels are seen as squares. */ squaresFrom?: number;
	} = {},
): void {
	const matrix = multiply(view, state.m);
	const scale = scaleOf(matrix);
	const image = options.pixels ?? source.at(scale);
	if (!image) {
		return;
	}
	const blur = blurRadius(state.light, state, scale);
	const light = hasFilters() ? filterOf(state.light, blur) : isPlain(state.light) ? 'none' : 'by hand';
	const area = options.area ?? { x: 0, y: 0, w: ctx.canvas.width, h: ctx.canvas.height };
	const scaleX = image.width / source.w;
	const scaleY = image.height / source.h;
	const isVector = source.facts.type === 'svg';
	// pixels that come out as large as they are get into whole places: copied, not mixed
	const isStraight = Math.abs(matrix[0] * matrix[1]) + Math.abs(matrix[2] * matrix[3]) < 1e-9;
	const pixelWidth = Math.hypot(matrix[0], matrix[1]) / scaleX;
	const pixelHeight = Math.hypot(matrix[2], matrix[3]) / scaleY;
	const isExact = !isVector && isStraight && Math.abs(pixelWidth - 1) * image.width < 1 && Math.abs(pixelHeight - 1) * image.height < 1;
	ctx.save();
	const place: Matrix = isExact
		? [
				matrix[0] / pixelWidth,
				matrix[1] / pixelWidth,
				matrix[2] / pixelHeight,
				matrix[3] / pixelHeight,
				Math.round(matrix[4]),
				Math.round(matrix[5]),
			]
		: matrix;
	const drawPixels = (on: CanvasRenderingContext2D) => {
		on.imageSmoothingEnabled = !isExact && (isVector || scale < (options.squaresFrom ?? 3));
		on.imageSmoothingQuality = 'high';
		on.drawImage(image, 0, 0, source.w, source.h);
	};
	if (light === 'by hand') {
		drawLit(ctx, within(area, place, { x: 0, y: 0, w: source.w, h: source.h }), state.light, blur, (on, x, y) => {
			on.setTransform(...multiply([1, 0, 0, 1, -x, -y], place));
			drawPixels(on);
		});
	} else {
		ctx.filter = light;
		ctx.setTransform(...place);
		drawPixels(ctx);
	}
	// beside the edge there is nothing to compare with, which would give it a bright rim: it stays as it is
	if (blur && light !== 'by hand') {
		ctx.filter = 'url(#light0)';
		const edge = Math.min(source.w / 2, source.h / 2, Math.ceil((blur * 2.5) / scale));
		for (const [left, top, width, height] of [
			[0, 0, source.w, edge],
			[0, source.h - edge, source.w, edge],
			[0, edge, edge, source.h - edge * 2],
			[source.w - edge, edge, edge, source.h - edge * 2],
		]) {
			if (width > 0 && height > 0) {
				ctx.drawImage(image, left * scaleX, top * scaleY, width * scaleX, height * scaleY, left, top, width, height);
			}
		}
	}
	ctx.filter = 'none';
	ctx.imageSmoothingEnabled = true;
	for (const placed of state.marks) {
		if (placed.id !== options.without) {
			drawMark(ctx, placed, source, state, view, blur ? 'url(#light0)' : light, area);
		}
	}
	ctx.restore();
}

// --- into a file ---
/** The browser packs a picture when it has nothing else to do, and that it only knows from frames: without any it waits a whole second. */
async function blobOf(element: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
	let isWaiting = true;
	const nextFrame = () => {
		if (isWaiting) {
			requestAnimationFrame(nextFrame);
		}
	};
	nextFrame();
	try {
		return await new Promise(resolve => element.toBlob(resolve, type, quality));
	} finally {
		isWaiting = false;
	}
}
/** A canvas has a largest size, on some phones no more than 16.7 million points: beyond it nothing is drawn, and nobody says so. */
function isDrawable(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
	try {
		ctx.fillStyle = '#fff';
		ctx.fillRect(width - 1, height - 1, 1, 1);
		return ctx.getImageData(width - 1, height - 1, 1, 1).data[0] === 255;
	} catch {
		return false;
	} finally {
		ctx.clearRect(width - 1, height - 1, 1, 1);
	}
}
/** Whether this engine can write such a file (Safari writes no WebP). */
export const canWrite = (type: Type): boolean => type !== 'webp' || canvas(1, 1).toDataURL('image/webp').startsWith('data:image/webp');
/** Whether it can put a picture on the clipboard. */
export const canCopy = 'ClipboardItem' in window && !!navigator.clipboard;
/** What cannot be written here, in words for the person. */
export class CannotWrite extends Error {}
/** The edited picture as a file of this type. */
export async function encodeEdited(source: Source, state: State, type: Type, quality = 0.95, scale = 1): Promise<Uint8Array> {
	const width = Math.max(1, Math.round(state.w * scale));
	const height = Math.max(1, Math.round(state.h * scale));
	const view: Matrix = [width / state.w, 0, 0, height / state.h, 0, 0];
	const pixelScale = scaleOf(multiply(view, state.m));
	if (!canWrite(type)) {
		throw new CannotWrite(t('picture.noWebp'));
	}
	let image = await source.allPixels();
	let reduced: ImageBitmap | undefined;
	if (pixelScale < 0.75 && source.facts.type !== 'svg') {
		reduced = await resized(image, source.w * pixelScale, source.h * pixelScale);
		image = reduced;
	}
	const output = canvas(width, height);
	const ctx = output.getContext('2d', {
		alpha: !!source.facts.clear,
		willReadFrequently: true,
		colorSpace: source.facts.wide && type !== 'gif' && type !== 'bmp' ? 'display-p3' : 'srgb',
	});
	try {
		if (!ctx || !isDrawable(ctx, width, height)) {
			throw new CannotWrite(t('picture.tooLarge'));
		}
		if (type === 'jpg' || type === 'bmp') {
			ctx.fillStyle = '#fff';
			ctx.fillRect(0, 0, width, height);
		}
		// in bands: a filter needs room for all it draws at once, and the page can breathe in between
		for (let y = 0; y < height; y += 512) {
			ctx.save();
			ctx.beginPath();
			ctx.rect(0, y, width, 512);
			ctx.clip();
			paint(ctx, source, state, view, { pixels: image, area: { x: 0, y, w: width, h: Math.min(512, height - y) } });
			ctx.restore();
			if (height > 1500) {
				await new Promise(resolve => setTimeout(resolve));
			}
		}
		if (type === 'gif') {
			return gif(ctx.getImageData(0, 0, width, height));
		}
		if (type === 'bmp') {
			return bmp(ctx.getImageData(0, 0, width, height));
		}
		if (type !== 'png' && type !== 'jpg' && type !== 'webp') {
			throw new Error(`${type} cannot be written`);
		}
		const blob = await blobOf(output, MIME[type], quality);
		if (!blob || blob.type !== MIME[type]) {
			throw new CannotWrite(t('picture.tooLarge'));
		}
		return new Uint8Array(await blob.arrayBuffer());
	} finally {
		output.width = output.height = 0;
		letGoOfLight();
		reduced?.close();
		source.rest();
	}
}
