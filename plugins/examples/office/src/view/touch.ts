/*
 * Fingers in the pages. A tap comes as the click of a mouse by itself and one finger scrolls; what is
 * here is the rest: a long press, two fingers, two taps, and a finger that drags.
 */

/** The page is on a phone: narrow, and everything has to be large enough for a finger. */
export const onPhone = (): boolean => document.body.classList.contains('phone');

export interface Point {
	x: number;
	y: number;
}
/** How far a finger may wander and still be a tap. */
export const TAP_ROOM = 9;
const TWO_TAPS_MS = 330;
const LONG_PRESS_MS = 480;

const pointOf = (touch: Touch): Point => ({ x: touch.clientX, y: touch.clientY });
/** The browser does not scroll with these fingers; one that already does so cannot be kept from it. */
const keep = (event: TouchEvent): void => {
	if (event.cancelable) {
		event.preventDefault();
	}
};

/** A finger that stays on something `takes` says yes to; the tap it would have been does not follow. */
export function onHold(element: HTMLElement, takes: (target: HTMLElement) => boolean, act: (at: Point, target: HTMLElement) => void): void {
	let down: { at: Point; timer: number } | undefined;
	let held = false;
	const stop = () => {
		clearTimeout(down?.timer);
		down = undefined;
	};
	element.addEventListener(
		'touchstart',
		event => {
			stop();
			held = false;
			const target = event.target as HTMLElement;
			if (event.touches.length !== 1 || !takes(target)) {
				return;
			}
			const at = pointOf(event.touches[0]);
			const timer = window.setTimeout(() => {
				down = undefined;
				act(at, target);
				held = true;
			}, LONG_PRESS_MS);
			down = { at, timer };
		},
		{ passive: true },
	);
	element.addEventListener(
		'touchmove',
		({ touches }) => {
			if (down && Math.hypot(touches[0].clientX - down.at.x, touches[0].clientY - down.at.y) > TAP_ROOM) {
				stop();
			}
		},
		{ passive: true },
	);
	element.addEventListener('touchend', event => {
		stop();
		if (held) {
			held = false;
			event.preventDefault(); /* or a click follows */
		}
	});
	element.addEventListener('touchcancel', stop);
	element.addEventListener(
		'contextmenu',
		event => {
			if (event.isTrusted && (held || down)) {
				/* the browser asks for its own menu too */
				event.preventDefault();
				event.stopPropagation();
			}
		},
		true,
	);
}

/**
 * A finger that stays asks for the menu: the page's own code hears `contextmenu`, once, in every
 * browser (Safari never sends it). `takes`: not where the browser is to select a word instead.
 */
export const pressForMenu = (element: HTMLElement, takes: (target: HTMLElement) => boolean = () => true): void =>
	onHold(element, takes, (at, target) => {
		target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 2 }));
	});

/**
 * Two fingers on something: `move` hears how much larger it is to be than when they came (`by`), where
 * they were then (`from`) and where they are now (`at`): what was under `from` belongs under `at`.
 */
export function onPinch(
	element: HTMLElement,
	hands: {
		/** `false`: not now. */ begin?(from: Point): boolean | void;
		move(by: number, from: Point, at: Point): void;
		end?(): void;
	},
): void {
	let begun: { apart: number; from: Point } | undefined;
	const read = ({ touches }: TouchEvent) => {
		const [first, second] = [pointOf(touches[0]), pointOf(touches[1])];
		return {
			apart: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
			middle: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
		};
	};
	element.addEventListener(
		'touchstart',
		event => {
			if (event.touches.length !== 2) {
				return;
			}
			const { apart, middle } = read(event);
			if (hands.begin?.(middle) !== false) {
				begun = { apart, from: middle };
				keep(event);
			}
		},
		{ passive: false },
	);
	element.addEventListener(
		'touchmove',
		event => {
			if (begun && event.touches.length === 2) {
				keep(event);
				const { apart, middle } = read(event);
				hands.move(apart / begun.apart, begun.from, middle);
			}
		},
		{ passive: false },
	);
	const onLift = (event: TouchEvent) => {
		if (begun && event.touches.length < 2) {
			begun = undefined;
			hands.end?.();
		}
	};
	element.addEventListener('touchend', onLift);
	element.addEventListener('touchcancel', onLift);
}

/**
 * Two taps on the same place, which are no `dblclick` in every browser. A mouse's own double click is
 * not heard here. `takes`: elsewhere the browser selects a word with them.
 */
export function onTwoTaps(element: HTMLElement, act: (at: Point, target: EventTarget | null) => void, takes: (target: HTMLElement) => boolean = () => true): void {
	let last: (Point & { time: number }) | undefined;
	let down: Point | undefined;
	element.addEventListener(
		'touchstart',
		({ touches, target }) => {
			down = touches.length === 1 && takes(target as HTMLElement) ? pointOf(touches[0]) : undefined;
		},
		{ passive: true },
	);
	element.addEventListener('touchend', event => {
		const at = event.changedTouches.length === 1 && !event.touches.length ? pointOf(event.changedTouches[0]) : undefined;
		if (!at || !down || Math.hypot(at.x - down.x, at.y - down.y) > TAP_ROOM) {
			last = undefined;
			return;
		}
		if (last && event.timeStamp - last.time < TWO_TAPS_MS && Math.hypot(at.x - last.x, at.y - last.y) < 3 * TAP_ROOM) {
			last = undefined;
			event.preventDefault(); /* or a click follows */
			act(at, event.target);
		} else {
			last = { ...at, time: event.timeStamp };
		}
	});
}

/**
 * One finger drags as the mouse does, where `takes` says so when it comes down; elsewhere it scrolls.
 * The page's own code hears `mousedown`, `mousemove` and `mouseup`, and a `click` when the finger did
 * not move. (What listens to `pointerdown` needs only `touch-action: none` in its style.)
 */
export function dragAsMouse(element: HTMLElement, takes: (target: HTMLElement, at: Point) => boolean): void {
	let from: { target: EventTarget; at: Point; moved: boolean } | undefined;
	const send = (type: string, target: EventTarget, { x, y }: Point) =>
		target.dispatchEvent(
			new MouseEvent(type, {
				bubbles: true,
				cancelable: true,
				view: window,
				detail: 1,
				button: 0,
				buttons: type === 'mouseup' || type === 'click' ? 0 : 1,
				clientX: x,
				clientY: y,
			}),
		);
	element.addEventListener(
		'touchstart',
		event => {
			if (from) {
				/* a second finger ends it */
				send('mouseup', from.target, from.at);
				from = undefined;
				return;
			}
			const at = pointOf(event.touches[0]);
			if (event.touches.length !== 1 || !takes(event.target as HTMLElement, at)) {
				return;
			}
			keep(event);
			from = { target: event.target!, at, moved: false };
			send('mousedown', from.target, at);
		},
		{ passive: false },
	);
	element.addEventListener(
		'touchmove',
		event => {
			if (!from) {
				return;
			}
			keep(event);
			const at = pointOf(event.touches[0]);
			if (!from.moved && Math.hypot(at.x - from.at.x, at.y - from.at.y) < TAP_ROOM / 2) {
				return;
			}
			from.moved = true;
			from.at = at;
			send('mousemove', document.elementFromPoint(at.x, at.y) ?? from.target, at);
		},
		{ passive: false },
	);
	const onLift = (event: TouchEvent) => {
		if (!from) {
			return;
		}
		const { target, at, moved } = from;
		from = undefined;
		send('mouseup', target, at);
		if (event.type === 'touchend' && !moved) {
			send('click', target, at);
		}
	};
	element.addEventListener('touchend', onLift);
	element.addEventListener('touchcancel', onLift);
}
