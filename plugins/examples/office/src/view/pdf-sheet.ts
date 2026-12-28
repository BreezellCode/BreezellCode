import type { PageViewport, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import type { TextIndex } from '../pdf/find';
import type { Leaf, Mark, MarkKind } from '../pdf/model';
import { el } from './kit';
import { onPhone } from './touch';

/** What the parts of the PDF page have in common. */
export interface Size {
	w: number;
	h: number;
}
/** What pdf.js says about something on a page. */
export interface Note {
	id: string;
	subtype: string;
	rect: number[];
	quadPoints?: ArrayLike<number> | null;
	contentsObj?: { str: string };
	titleObj?: { str: string };
	annotationFlags: number;
	url?: string;
	dest?: unknown;
	fieldName?: string;
	fieldType?: string;
	/** How far the field itself is turned on the page, to the left. */
	rotation?: number;
	fieldValue?: string | string[] | null;
	exportValue?: string;
	buttonValue?: string;
	checkBox?: boolean;
	radioButton?: boolean;
	pushButton?: boolean;
	combo?: boolean;
	multiSelect?: boolean;
	multiLine?: boolean;
	readOnly?: boolean;
	maxLen?: number | null;
	textAlignment?: number | null;
	password?: boolean;
	options?: { exportValue: string; displayValue: string }[];
	defaultAppearanceData?: { fontSize: number; fontColor?: ArrayLike<number> };
	borderColor?: ArrayLike<number> | null;
}
export type Fit = 'width' | 'page' | 'auto';
/** How the pages lie: one below the other, one at a time, or two side by side, the first alone or not. */
export type PageLayout = 'flow' | 'one' | 'two' | 'cover';
/** What a click or a drag on a page does: puts a mark there, changes what is printed, blots out, crops. */
export type Mode = MarkKind | 'edit' | 'blot' | 'crop' | undefined;
export const PIXELS_PER_POINT = 4 / 3;
export const GAP = 14;
export const MOST_PIXELS = 16e6;
/** Of a page that is looked at. A phone has little room; what is seen of a large page is drawn sharp by itself there. */
export const mostPagePixels = (): number => (onPhone() ? 6e6 : MOST_PIXELS);
export const MARKUP_KINDS = ['highlight', 'underline', 'strike'];
export const SHAPE_KINDS = ['rect', 'ellipse', 'line', 'arrow'];
export const KINDS_WITH_WIDTH = ['ink', ...SHAPE_KINDS];
export const MOVABLE_KINDS = ['note', 'text', 'ink', ...SHAPE_KINDS, 'stamp', 'image'];
export const svgElement = (tag: string, attributes: Record<string, string | number>): SVGElement => {
	const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
	for (const [name, value] of Object.entries(attributes)) {
		element.setAttribute(name, String(value));
	}
	return element;
};
export const clamp = (x: number, least: number, most: number): number => Math.min(Math.max(x, least), most);
export const newId = (): string => crypto.randomUUID().replace(/-/g, '').slice(0, 12);
/** A place on the screen as text sees it that reads in this direction (0, 90, 180 or 270 degrees to the right): how far along the line, how far down. Turned back with 360 less the angle. */
export const toReadingDirection = (direction: number, x: number, y: number): [number, number] =>
	direction === 90 ? [y, -x] : direction === 180 ? [-x, -y] : direction === 270 ? [-y, x] : [x, y];
export const px = (value: number): string => `calc(${value.toFixed(2)}px * var(--s))`;
export const placeAt = (element: HTMLElement, [x, y, width, height]: number[]): void => {
	Object.assign(element.style, { left: px(x), top: px(y), width: px(width), height: px(height) });
};
const HOLD_MS = 380;
let letGo: (() => void) | undefined;
let isHolding = false;
/** Takes away what a finger drags: it goes back to where it was. */
export const dropDrag = (): void => letGo?.();
/** What to do when another finger comes, or the page takes the finger for itself. */
export const onDrop = (drop: (() => void) | undefined): void => {
	letGo = drop;
};
export const isDragging = (): boolean => !!letGo;
/** Whether a finger has hold of something, which the page must not scroll under. */
export const holdsSomething = (): boolean => isHolding;
/** What only a finger does. */
interface ByFinger {
	/** It was taken away: the page scrolls with it, or another finger came. */ dropped(): void;
	/** It stayed for a moment. With this only such a finger drags; one that moves at once scrolls the page. */ held?(down: PointerEvent): void;
}
/** A drag from a press on; `done` is told whether the pointer moved at all. */
export function dragged(
	down: PointerEvent,
	move: (x: PointerEvent) => void,
	done: (x: PointerEvent, far: boolean) => void,
	finger?: ByFinger,
): void {
	let hasMoved = false;
	const isFinger = down.pointerType === 'touch';
	const { held, dropped } = finger ?? {};
	let isWaiting = isFinger && !!held;
	const timer = isWaiting
		? window.setTimeout(() => {
				isWaiting = false;
				isHolding = true;
				document.body.classList.add('holding');
				held!(down);
			}, HOLD_MS)
		: 0;
	const onMove = (event: PointerEvent) => {
		if (
			event.pointerId !== down.pointerId ||
			isWaiting ||
			(!hasMoved && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 4)
		) {
			return;
		}
		hasMoved = true;
		move(event);
	};
	const stop = () => {
		clearTimeout(timer);
		letGo = undefined;
		isHolding = false;
		document.body.classList.remove('holding');
		removeEventListener('pointermove', onMove, true);
		removeEventListener('pointerup', onEnd, true);
		removeEventListener('pointercancel', onEnd, true);
	};
	const onEnd = (event: PointerEvent) => {
		if (event.pointerId !== down.pointerId) {
			return;
		}
		stop();
		if (isFinger && dropped && event.type === 'pointercancel') {
			dropped();
		} else {
			done(event, hasMoved);
		}
	};
	if (isFinger && dropped) {
		letGo?.();
		letGo = () => {
			stop();
			dropped();
		};
	}
	addEventListener('pointermove', onMove, true);
	addEventListener('pointerup', onEnd, true);
	addEventListener('pointercancel', onEnd, true);
}

export interface Detail {
	readonly canvas: HTMLCanvasElement;
	/** What it shows, in lengths of the page as it is seen: left, top, right, bottom. */ readonly box: readonly number[];
	readonly scale: number;
	readonly page: PDFPageProxy;
}
/** A page that is drawn just now. */
export class Sheet {
	readonly box = el('div', { class: 'page' });
	page?: PDFPageProxy;
	view?: PageViewport;
	canvas?: HTMLCanvasElement;
	drawn = 0;
	/** The part of a large page that is looked at, drawn finer than the page as a whole; on a phone. */
	detail?: Detail;
	isStale = true;
	task?: RenderTask;
	textDivs?: HTMLElement[];
	index?: TextIndex;
	notes: Note[] = [];
	/** What the file draws for its own buttons and boxes. */
	fieldCanvases = new Map<string, HTMLCanvasElement | HTMLCanvasElement[]>();
	under = svgElement('svg', { class: 'under' });
	above = svgElement('svg', {});
	over = el('div', { class: 'over' });
	/** What can be changed of what is printed. */
	parts = el('div', { class: 'parts' });
	isGone = false;
	tag = '';
	constructor(public leaf: Leaf) {
		this.box.append(this.under, this.above, this.over, this.parts, el('div', { class: 'catch' }));
	}
	end(): void {
		this.isGone = true;
		this.task?.cancel();
		this.box.remove();
		if (this.canvas) {
			this.canvas.width = 0;
		}
		this.dropDetail();
		this.page?.cleanup();
	}
	dropDetail(): void {
		if (this.detail) {
			this.detail.canvas.remove();
			this.detail.canvas.width = 0;
			this.detail = undefined;
		}
	}
	/** A place of the page, from its own points. */
	toView(x: number, y: number): [number, number] {
		return this.view!.convertToViewportPoint(x, y) as [number, number];
	}
	/** Where the pointer is: on the page as it is seen, and in the page's own points. */
	point(event: MouseEvent, scale: number): { x: number; y: number; vx: number; vy: number } {
		const pageRect = this.box.getBoundingClientRect();
		const vx = (event.clientX - pageRect.left) / scale;
		const vy = (event.clientY - pageRect.top) / scale;
		const [x, y] = this.view!.convertToPdfPoint(vx, vy) as number[];
		return { x, y, vx, vy };
	}
	/** A rectangle of the page as it is seen: left, top, width, height. */
	rectInView(rect: readonly number[]): [number, number, number, number] {
		const corner = this.toView(rect[0], rect[1]);
		const opposite = this.toView(rect[2], rect[3]);
		return [
			Math.min(corner[0], opposite[0]),
			Math.min(corner[1], opposite[1]),
			Math.abs(opposite[0] - corner[0]),
			Math.abs(opposite[1] - corner[1]),
		];
	}
	/** And the other way round. */
	rectOnPage(left: number, top: number, right: number, bottom: number): [number, number, number, number] {
		const corner = this.view!.convertToPdfPoint(left, top) as number[];
		const opposite = this.view!.convertToPdfPoint(right, bottom) as number[];
		return [
			Math.min(corner[0], opposite[0]),
			Math.min(corner[1], opposite[1]),
			Math.max(corner[0], opposite[0]),
			Math.max(corner[1], opposite[1]),
		];
	}
}
/** Where lettering lies once its text has another size: the corner that it is read from stays. */
export const resizedRect = (mark: Mark, size: { w: number; h: number }): Mark['rect'] => {
	const [left, bottom, right, top] = mark.rect!;
	const turn = mark.turn ?? 0;
	return turn === 0
		? [left, top - size.h, left + size.w, top]
		: turn === 180
			? [right - size.w, bottom, right, bottom + size.h]
			: turn === 90
				? [left, bottom, left + size.h, bottom + size.w]
				: [right - size.h, top - size.w, right, top];
};
