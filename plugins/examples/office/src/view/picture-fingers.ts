import { clamp } from './geometry';
import { floating } from './kit';
import type { Place } from './picture-draw';
import type { Drag } from './picture-edit';
import { inPicture, Page, spotOn } from './picture-hands';
import { onPinch, onTwoTaps, Point, pressForMenu, TAP_ROOM } from './touch';

/** A finger that stays longer than this does not tap. */
const TAP_MS = 300;
/** So long one tap waits, in case a second one comes. */
const SECOND_TAP_MS = 270;
/** Its speed is that of the last moment. */
const SPEED_MS = 90;
/** So far up or down a finger has to go to bring or send away what is known about the picture. */
const LIFT = 44;

/** What fingers do with the page beyond what the mouse does. Lengths are those of the canvas, speeds per millisecond. */
export interface Touchable extends Page {
	/** Whether there is more of the picture on the side that a finger going this way would bring in. */
	canPan(dx: number): boolean;
	/** The nearest size to this one that the fingers can pull it to. */
	soft(scale: number): number;
	/** It lies as the fingers say; `isFree`: also away from its edges. */
	hold(place: Place, isFree: boolean): void;
	/** The fingers are gone: it rolls on, and comes back to where it may lie. */
	release(speedX?: number, speedY?: number, about?: readonly [number, number]): void;
	/** The picture beside this one comes in so far. */
	pull(by: number): void;
	letGo(speed: number): void;
	/** One tap on the picture. */
	tapped(): void;
}
interface Stroke {
	id: number;
	/** Where it began, or where it was known what it is. */
	x: number;
	y: number;
	since: number;
	place: Place;
	drag?: Drag;
	way?: 'pan' | 'swipe' | 'lift';
	trail: { x: number; y: number; at: number }[];
}
const clientOf = ({ x, y }: Point) => ({ clientX: x, clientY: y });
const isControl = (target: EventTarget | null): boolean => !!(target as HTMLElement).closest('button,textarea');

/** The fingers on a picture, as in a phone's gallery. */
export class Fingers {
	private readonly down = new Set<number>();
	private one?: Stroke;
	/** It only puts away what is open over the page. */
	private isElsewhere = false;
	private tap?: number;

	constructor(private readonly page: Touchable) {
		const { stage } = page;
		stage.addEventListener('pointerdown', event => this.begin(event));
		stage.addEventListener('pointermove', event => this.move(event));
		stage.addEventListener('pointerup', event => this.lift(event));
		stage.addEventListener('pointercancel', event => this.lift(event));
		const take = (event: TouchEvent) => {
			if (event.cancelable && !this.isElsewhere && !isControl(event.target)) {
				event.preventDefault();
			}
		};
		/* Chromium takes a quick stroke for the beginning of a scroll that rolls on, and the next tap only for its end */
		stage.addEventListener('touchmove', take, { passive: false });
		/* no click after it: what has just come up under the finger would take it */
		stage.addEventListener('touchend', take);
		this.pinch();
		onTwoTaps(stage, (at, target) => {
			clearTimeout(this.tap);
			if (isControl(target) || !page.hasPicture || page.mode?.twice?.(...inPicture(page, clientOf(at))) || page.mode?.name === 'crop') {
				return;
			}
			if (page.fitted) {
				page.zoom(Math.max(1, page.smallest * 2), ...spotOn(page, clientOf(at)));
			} else {
				page.fit(true);
			}
		});
		pressForMenu(stage, target => !page.mode && !isControl(target));
	}
	private pinch(): void {
		const { page } = this;
		let start: Place;
		let middle: [number, number];
		onPinch(page.stage, {
			begin: from => {
				if (!page.hasPicture || floating()) {
					return false;
				}
				this.stop();
				start = page.place;
				middle = spotOn(page, clientOf(from));
				return true;
			},
			move: (by, from, at) => {
				const [fromX, fromY] = spotOn(page, clientOf(from));
				middle = spotOn(page, clientOf(at));
				const scale = page.soft(start.scale * by);
				const factor = scale / start.scale;
				page.hold({ scale, x: middle[0] - (fromX - start.x) * factor, y: middle[1] - (fromY - start.y) * factor }, true);
			},
			end: () => page.release(0, 0, middle),
		});
	}

	// --- one finger ---
	private begin(event: PointerEvent): void {
		const { page } = this;
		if (event.pointerType === 'mouse' || isControl(event.target)) {
			return;
		}
		clearTimeout(this.tap);
		this.down.add(event.pointerId);
		if (this.down.size > 1) {
			this.stop();
			return;
		}
		this.isElsewhere = floating();
		if (this.isElsewhere) {
			return;
		}
		page.halt();
		const [x, y] = spotOn(page, event);
		const drag = page.hasPicture ? page.mode?.down?.(...inPicture(page, event), event) : undefined;
		this.one = { id: event.pointerId, x, y, since: event.timeStamp, place: page.place, drag, trail: [] };
	}
	/** Another finger came: what the first one did is not meant. */
	private stop(): void {
		const { one } = this;
		this.one = undefined;
		one?.drag?.end(false);
		if (one?.way === 'swipe') {
			this.page.letGo(0);
		}
		this.page.halt();
	}
	private wayOf(dx: number, dy: number): Stroke['way'] {
		const { page } = this;
		const isSideways = Math.abs(dx) > Math.abs(dy);
		if (!page.mode && isSideways && !page.canPan(dx)) {
			return 'swipe';
		}
		return page.fitted ? (page.mode || isSideways ? undefined : 'lift') : 'pan';
	}
	private move(event: PointerEvent): void {
		const { one, page } = this;
		if (one?.id !== event.pointerId) {
			return;
		}
		if (one.drag) {
			const points = event.getCoalescedEvents?.() ?? [];
			for (const point of points.length ? points : [event]) {
				one.drag.move(...inPicture(page, point), point);
			}
			return;
		}
		const [x, y] = spotOn(page, event);
		if (!one.way) {
			if (Math.hypot(x - one.x, y - one.y) <= TAP_ROOM * page.dots) {
				return;
			}
			one.way = this.wayOf(x - one.x, y - one.y);
			if (!one.way) {
				this.one = undefined;
				page.release();
				return;
			}
			/* from here on, so that nothing jumps */
			Object.assign(one, { x, y });
		}
		one.trail = [...one.trail.filter(({ at }) => event.timeStamp - at < SPEED_MS), { x, y, at: event.timeStamp }];
		if (one.way === 'pan') {
			page.hold({ scale: one.place.scale, x: one.place.x + x - one.x, y: one.place.y + y - one.y }, false);
		} else if (one.way === 'swipe') {
			page.pull(x - one.x);
		}
	}
	private lift(event: PointerEvent): void {
		this.down.delete(event.pointerId);
		const { one, page } = this;
		if (one?.id !== event.pointerId) {
			return;
		}
		this.one = undefined;
		const isDone = event.type === 'pointerup';
		if (one.drag) {
			one.drag.end(isDone);
			return;
		}
		const [first, last] = [one.trail[0], one.trail[one.trail.length - 1]];
		const time = last && event.timeStamp - last.at < SPEED_MS ? last.at - first.at : 0;
		const [speedX, speedY] = time ? [(last.x - first.x) / time, (last.y - first.y) / time] : [0, 0];
		if (one.way === 'swipe') {
			page.letGo(isDone ? speedX : 0);
			return;
		}
		if (one.way === 'lift') {
			const up = one.y - last.y;
			if (isDone && Math.abs(up) > LIFT * page.dots && up > 0 !== !!page.info) {
				page.about(up > 0);
			}
			return;
		}
		page.release(speedX, speedY);
		if (!one.way && isDone && !page.mode && event.timeStamp - one.since < TAP_MS) {
			this.tap = window.setTimeout(() => page.tapped(), SECOND_TAP_MS);
		}
	}
}

/** Slower than this, in points per millisecond, the finger wants it exactly. */
const EXACT = 0.35;
/** The knob goes as far as the finger does, from wherever that came down, and less far while it goes slowly: every single step can be hit. */
export function slideByFinger(input: HTMLInputElement): void {
	const [least, most, step] = [+input.min, +input.max, +input.step];
	let last: { x: number; at: number } | undefined;
	let value = 0;
	const say = (type: string) => input.dispatchEvent(new Event(type, { bubbles: true }));
	input.addEventListener(
		'touchstart',
		event => {
			event.preventDefault();
			value = +input.value;
			last = { x: event.touches[0].clientX, at: event.timeStamp };
		},
		{ passive: false },
	);
	input.addEventListener(
		'touchmove',
		event => {
			if (!last) {
				return;
			}
			const x = event.touches[0].clientX;
			const speed = Math.abs(x - last.x) / Math.max(1, event.timeStamp - last.at);
			value = clamp(value + (((x - last.x) * (most - least)) / input.clientWidth) * clamp(speed / EXACT, 0.25, 1), least, most);
			last = { x, at: event.timeStamp };
			const next = String(+(Math.round(value / step) * step).toFixed(2));
			if (next !== input.value) {
				input.value = next;
				say('input');
			}
		},
		{ passive: true },
	);
	const onLift = () => {
		if (last) {
			last = undefined;
			say('change');
		}
	};
	input.addEventListener('touchend', onLift);
	input.addEventListener('touchcancel', onLift);
	/* what a double click does with a mouse */
	onTwoTaps(input, () => input.dispatchEvent(new MouseEvent('dblclick')));
}
