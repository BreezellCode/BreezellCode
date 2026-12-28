import type { Scene } from '../slides/deck';
import { ask, el, floating, icons, onBack, openFloating, t, tool } from './kit';
import { drawSlide } from './slide-draw';
import { wantsNoMotion } from './slide-motion';
import { clamp, View } from './slides';
import { dragAsMouse, onPinch, onTwoTaps, Point, pressForMenu, TAP_ROOM } from './touch';

icons({ done: 'M3 8.500l3.500 3.500L13 4.500' });

/** Between the slide and the edge of the screen. */
const EDGE = 8;
/** Letters that are written in are this large on the screen, or a little less when a line then fits into it. */
const READABLE = 15;
const LEGIBLE = 12;
const LARGEST = 5;
/** What lies between two slides while a finger brings the next one. */
const BETWEEN = 24;
const LIFT_MS = 380;
/** So far from a line or an outline a finger still means it. */
const BESIDE = 14;

/** The tools of the bar, as a phone puts them. */
interface Tools {
	/** Taken back and done again: always there. */ undo: HTMLElement[];
	/** What can be put on a slide. */ insert: HTMLElement[];
	/** For the file as a whole; the last one is wide and stands at the end. */ others: HTMLElement[];
	/** For the slides: between the open one and the small ones. */ slides: HTMLElement[];
	/** One of them, which a file that cannot be changed does not have. */ newSlide: HTMLElement;
	/** Says that the file cannot be changed. */ isReadOnly: HTMLElement;
	/** Only where the small ones stand beside the open one. */ side: HTMLElement;
}

/**
 * A finger that stays lifts what is under it: when it then moves, that goes along as with the mouse,
 * and when it does not, the menu is asked for. Before that one finger scrolls.
 */
function liftToDrag(element: HTMLElement, takes: (target: HTMLElement) => boolean): void {
	let down: { at: Point; target: HTMLElement; timer: number; state: 'waits' | 'lifted' | 'goes' } | undefined;
	const send = (type: string, target: EventTarget, { x, y }: Point, button = 0) =>
		target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button }));
	const drop = () => {
		clearTimeout(down?.timer);
		down?.target.classList.remove('lifted');
		down = undefined;
	};
	element.addEventListener(
		'touchstart',
		event => {
			if (down?.state === 'goes') {
				send('mouseup', window, down.at);
			}
			drop();
			const target = event.target as HTMLElement;
			const { clientX: x, clientY: y } = event.touches[0];
			if (event.touches.length !== 1 || !takes(target)) {
				return;
			}
			const pressed = { at: { x, y }, target: target.closest<HTMLElement>('.thumb') ?? target, timer: 0, state: 'waits' as const };
			pressed.timer = window.setTimeout(() => {
				if (down) {
					down.state = 'lifted';
					down.target.classList.add('lifted');
				}
			}, LIFT_MS);
			down = pressed;
		},
		{ passive: true },
	);
	element.addEventListener(
		'touchmove',
		event => {
			if (!down) {
				return;
			}
			const at = { x: event.touches[0].clientX, y: event.touches[0].clientY };
			const hasMoved = Math.hypot(at.x - down.at.x, at.y - down.at.y) > TAP_ROOM;
			if (down.state === 'waits') {
				if (hasMoved) {
					drop();
				}
				return;
			}
			event.preventDefault(); /* or the list scrolls */
			if (down.state === 'lifted' && hasMoved) {
				down.state = 'goes';
				send('mousedown', down.target, down.at);
			}
			if (down.state === 'goes') {
				down.at = at;
				send('mousemove', window, at);
			}
		},
		{ passive: false },
	);
	const onLift = (event: TouchEvent) => {
		if (!down) {
			return;
		}
		const { state, target, at } = down;
		drop();
		if (state === 'waits') {
			return;
		}
		event.preventDefault(); /* or a click follows */
		if (state === 'goes') {
			send('mouseup', window, at);
		} else if (event.type === 'touchend') {
			send('contextmenu', target, at, 2);
		}
	};
	element.addEventListener('touchend', onLift);
	element.addEventListener('touchcancel', onLift);
	/* the browser's own comes while the finger is still down */
	element.addEventListener(
		'contextmenu',
		event => {
			if (event.isTrusted) {
				event.preventDefault();
				event.stopPropagation();
			}
		},
		true,
	);
}

/**
 * A presentation on a phone: the open slide at the top as wide as the screen, the others below it,
 * and one row of tools that are those for what is selected. Sideways the others stand beside it.
 */
export class Phone {
	/** Each tap takes one more shape or slide, or gives it back. */
	gathering = false;
	/** How the slide show was last turned on a phone that is held upright. */
	readonly sideways = { is: false };
	private readonly foot = el('div', { class: 'foot' });
	/** From the bar, before it is known whether the file can be changed. */ tools!: Tools;
	/** The tools for the slide itself, which come up when they are asked for. */
	private folded: HTMLElement[] = [];
	private isUpright?: boolean;
	/** How large the slide is when all of it is seen. */
	private fitted = 1;
	/** How large it was before a text was written in. */
	private before?: { zoom?: number };
	private after = 0;
	private isTurning = false;
	private beside?: { id: number; box: HTMLElement };
	constructor(private readonly view: View) {}

	/** The small slides are below the open one; the keyboard makes the page shorter, never narrower. */
	get upright(): boolean {
		return innerWidth < 520;
	}
	open(): void {
		const { view } = this;
		view.work.append(this.foot, view.speaking);
		this.layOut();
		this.arrange();
		onBack(() => this.back());
		addEventListener('resize', () => {
			this.arrange();
			if (view.edit) {
				this.see();
			}
		});
		this.listenToFingers();
		this.listenToSwipe();
		liftToDrag(view.side.thumbs, target => !!target.closest('.thumb, .part'));
	}

	// --- what is seen ---
	/** Puts the tools into the row at the top; those for the slides have a row of their own when there is room. */
	private layOut(): void {
		const { view, tools } = this;
		const { top, own } = view.bar;
		const more = tool('more', t('slides.actions'), () => view.bar.contextAt(more));
		const insert = tool('plus', t('slides.insert'), () => this.unfold(insert, t('slides.insert'), tools.insert), {
			menu: true,
			text: t('slides.insert'),
		});
		const slide = tool('layout', t('slides.tools'), () => this.unfold(slide, t('slides.tools'), this.folded), {
			menu: true,
			text: t('slides.tools'),
		});
		const forChosen = [tool('done', t('ui.ok'), () => this.done(), { class: 'done' }), more];
		forChosen.forEach(button => button.classList.add('chosen-only'));
		own.classList.add('chosen-only');
		if (view.readOnly) {
			tools.slides = tools.slides.filter(button => button !== tools.newSlide);
			top.append(tools.isReadOnly, ...tools.others);
			return;
		}
		const [undo, ...redo] = tools.undo;
		const general = [...redo, insert, slide, ...tools.others];
		general.forEach(button => button.classList.add('general'));
		top.append(...forChosen, undo, ...general, own);
	}
	/** The row has the tools for what is selected, or those for the slide and the file. */
	choosing(isChosen: boolean): void {
		this.view.bar.top.classList.toggle('chosen', isChosen || this.gathering);
	}
	/** Keeps the tools for the slide until they are asked for. */
	fold(tools: HTMLElement[]): void {
		this.folded = [...tools, tool('image', t('slides.savePicture'), () => void this.view.paper.png())];
	}
	/** Tools for which the row has no room, each with its name. */
	private unfold(anchor: HTMLElement, title: string, tools: HTMLElement[]): void {
		const box = el('div', { class: 'panel tiles', role: 'dialog', 'aria-label': title }, ...tools);
		const close = openFloating(box, anchor, this.view.back);
		/* first, for the tool may open something itself */
		box.addEventListener('click', close, true);
	}
	/** Says to the styles what is going on. */
	arrange(): void {
		const { view, upright, tools } = this;
		const { classList } = view.work;
		if (upright !== this.isUpright) {
			this.isUpright = upright;
			classList.toggle('upright', upright);
			if (upright) {
				view.side.box.hidden = false;
				tools.side.remove();
				this.foot.append(...tools.slides);
			} else {
				view.bar.top.append(tools.side, ...tools.slides, ...tools.others.slice(-1));
			}
			for (const button of [tools.side, ...tools.slides]) {
				button.classList.toggle('general', !upright);
			}
			this.whole();
		}
		view.work.style.setProperty('--tall', String(view.overview.h / view.overview.w));
		classList.toggle('near', view.zoom !== undefined || !!view.edit);
		classList.toggle('typing', !!view.edit);
		classList.toggle('aside', view.moves.shown || !view.speaking.hidden);
		if (view.zoom === undefined) {
			this.fitted = view.scale;
		}
		if (this.before && !view.edit) {
			/* not at once: from one cell to the next the slide stays as it is */
			clearTimeout(this.after);
			this.after = window.setTimeout(() => {
				if (this.before && !view.edit) {
					view.zoom = this.before.zoom;
					this.before = undefined;
					this.arrange();
					view.fit();
				}
			});
		}
	}
	/** All of the slide is seen again. */
	whole(): void {
		const { view } = this;
		if (view.edit) {
			return;
		}
		this.before = undefined;
		if (view.zoom !== undefined) {
			view.zoom = undefined;
			this.arrange();
			view.fit();
			view.keep();
		}
	}
	/** So large that this place of the slide lies under that one of the screen. */
	private closer(zoom: number, spot: Point, at: Point): void {
		const { view } = this;
		const { roll, sheet } = view;
		view.zoom = zoom;
		this.arrange();
		view.fit();
		const { left, top } = sheet.getBoundingClientRect();
		roll.scrollLeft += left + spot.x * view.scale - at.x;
		roll.scrollTop += top + spot.y * view.scale - at.y;
		view.keep();
	}
	/** Goes to a text that is written in, until it is left: its letters can be read, and all of a line is seen if it can be. */
	closerTo(body: HTMLElement): void {
		const { view } = this;
		const { roll, scale } = view;
		if (view.readOnly) {
			return;
		}
		clearTimeout(this.after);
		this.before ??= { zoom: view.zoom };
		const box = (body.closest<HTMLElement>('td') ?? body.closest<HTMLElement>('.item')!).getBoundingClientRect();
		const sheet = view.sheet.getBoundingClientRect();
		const letters = parseFloat(getComputedStyle(body.querySelector('span') ?? body).fontSize);
		const room = (roll.clientWidth - 2 * EDGE) / Math.max(1, box.width / scale);
		const zoom = clamp(Math.max(Math.min(READABLE / letters, room), LEGIBLE / letters), scale, LARGEST);
		if (zoom > scale * 1.02) {
			const from = roll.getBoundingClientRect();
			this.closer(
				zoom,
				{ x: (box.left - sheet.left) / scale, y: (box.top - sheet.top) / scale },
				{ x: from.left + EDGE, y: from.top + 2 * EDGE },
			);
		} else {
			/* as it is, also when the keyboard takes half of the page */
			view.zoom = scale;
			this.arrange();
		}
		this.see();
	}
	/** Cells were chosen: the handle goes to the last of them. */
	sawCells(): void {
		this.view.hands.frame();
	}
	/** Where something new goes: in the middle of what is seen, at a size that a finger can take hold of. */
	middle(kind: string, isLine: boolean): { x: number; y: number; w: number; h: number } {
		const { view } = this;
		const { w, h } = view.overview;
		const frame = view.roll.getBoundingClientRect();
		const sheet = view.sheet.getBoundingClientRect();
		const within = (start: number, end: number, from: number, most: number) =>
			clamp(((start + end) / 2 - from) / view.scale, 0, most);
		const part = Math.min(w, h) * Math.min(1, this.fitted / view.scale);
		const width = isLine ? part * 0.5 : kind === 'text' ? w * 0.5 : part * 0.35;
		const height = isLine ? 0 : kind === 'text' ? 34 : part * 0.35;
		return {
			x: within(frame.left, frame.right, sheet.left, w) - width / 2,
			y: within(frame.top, Math.min(frame.bottom, sheet.bottom), sheet.top, h) - height / 2,
			w: width,
			h: height,
		};
	}
	/** Brings the caret back into what the keyboard leaves of the page. */
	private see(): void {
		const { view } = this;
		const { edit, roll } = view;
		const selection = getSelection();
		if (!edit || !selection?.rangeCount) {
			return;
		}
		const caret = selection.getRangeAt(0).getBoundingClientRect();
		const { top, bottom, left } = caret.height ? caret : edit.body.getBoundingClientRect();
		const frame = roll.getBoundingClientRect();
		if (left < frame.left || left > frame.right - 2 * EDGE) {
			roll.scrollLeft += left - (frame.left + frame.right) / 2;
		}
		const beyond = bottom + 2 * EDGE - frame.bottom;
		if (beyond > 0 || top < frame.top) {
			roll.scrollTop += beyond > 0 ? Math.min(beyond, top - frame.top - EDGE) : top - frame.top - EDGE;
		}
	}

	// --- what is going on ---
	gather(isOn: boolean): void {
		const { view } = this;
		this.gathering = isOn;
		if (!isOn) {
			view.side.choose(view.slideId);
		}
		view.updateBar();
	}
	/** Nothing is selected or written in any more. */
	private done(): void {
		const { view } = this;
		void view.leave();
		view.pick([]);
		this.gather(false);
	}
	/** The way back closes one thing after the other; `false` when nothing is open. */
	private back(): boolean {
		const { view } = this;
		if (view.currentShow) {
			view.currentShow.escape();
		} else if (this.gathering) {
			this.gather(false);
		} else if (!view.keys.endOne()) {
			if (view.moves.shown) {
				view.moves.toggle(false);
			} else if (!view.speaking.hidden) {
				view.speaking.hidden = true;
				view.updateBar();
			} else if (view.zoom !== undefined) {
				this.whole();
			} else {
				return false;
			}
		}
		return true;
	}
	/** Whether a long press is for our menu; in a text that is written in the browser selects a word. What is under the finger is selected first. */
	asksMenu(event: MouseEvent): boolean {
		if (this.isWords(event.target as HTMLElement)) {
			return false;
		}
		if (!this.gathering) {
			this.view.press.down(event);
		}
		return true;
	}

	// --- fingers ---
	private isWords(target: HTMLElement): boolean {
		const { edit, readOnly } = this.view;
		return !!edit?.body.contains(target) || (readOnly && !!target.closest('.body'));
	}
	private topItem(target: HTMLElement): HTMLElement | null {
		return target.closest<HTMLElement>('.slide > .item:not(.fixed)');
	}
	/** What a finger means that has met nothing: the text whose box is around it, or a thin shape right beside it. */
	under(target: HTMLElement, { clientX: x, clientY: y }: { clientX: number; clientY: number }): HTMLElement {
		const { sheet, hands } = this.view;
		if (!sheet.contains(target) || hands.overlay.contains(target) || this.topItem(target)) {
			return target;
		}
		let least = Infinity;
		let nearest: HTMLElement | undefined;
		for (const body of sheet.querySelectorAll<HTMLElement>('.slide > .item:not(.fixed) > .tx .body')) {
			const { left, right, top, bottom, width, height } = body.closest('.item')!.getBoundingClientRect();
			if (x >= left && x <= right && y >= top && y <= bottom && width * height < least) {
				least = width * height;
				nearest = body;
			}
		}
		if (nearest) {
			return nearest;
		}
		least = BESIDE;
		for (const outline of sheet.querySelectorAll<SVGPathElement>('.slide > .item:not(.fixed) > .out path')) {
			const { left, right, top, bottom } = outline.getBoundingClientRect();
			const place = outline.getScreenCTM();
			if (!place || x < left - BESIDE || x > right + BESIDE || y < top - BESIDE || y > bottom + BESIDE) {
				continue;
			}
			const length = outline.getTotalLength();
			const steps = Math.ceil(Math.min(400, (length * place.a) / 6 || 1));
			for (let step = 0; step <= steps; step++) {
				const point = outline.getPointAtLength((length * step) / steps).matrixTransform(place);
				const distance = Math.hypot(point.x - x, point.y - y);
				if (distance < least) {
					least = distance;
					nearest = outline.closest<HTMLElement>('.item')!;
				}
			}
		}
		return nearest ?? target;
	}
	/** Whether a finger drags what is under it: a handle, or what is selected already. Everything else scrolls. */
	private drags(target: HTMLElement): boolean {
		const { view } = this;
		if (view.readOnly) {
			return false;
		}
		if (view.hands.overlay.contains(target)) {
			return true;
		}
		if (view.edit || view.format.brush) {
			return false;
		}
		const id = this.topItem(target)?.dataset.id;
		return id === undefined ? this.gathering : view.selected.some(item => item.id === id || item.id.startsWith(`${id}.`));
	}
	private listenToFingers(): void {
		const { view } = this;
		const { roll, sheet } = view;
		dragAsMouse(roll, (target, at) => this.drags(this.under(target, { clientX: at.x, clientY: at.y })));
		pressForMenu(roll, target => !this.isWords(target));
		/* the handles are large and lie over what is selected: one that is not moved lets the tap through */
		view.hands.overlay.addEventListener('click', event => {
			const under = document.elementsFromPoint(event.clientX, event.clientY).find(element => !view.hands.overlay.contains(element));
			if (under && view.selected.length === 1 && !this.gathering) {
				view.press.goInto(under, view.selected[0], event);
			}
		});
		const zoomAt = (at: Point, target: EventTarget | null) => {
			const element = this.under(target as HTMLElement, { clientX: at.x, clientY: at.y });
			if (
				view.edit ||
				this.gathering ||
				(!view.readOnly && (this.topItem(element) || view.hands.overlay.contains(element))) ||
				!roll.contains(element)
			) {
				return;
			}
			if (view.zoom !== undefined) {
				this.whole();
				return;
			}
			const { left, top } = sheet.getBoundingClientRect();
			this.closer(view.scale * 2.5, { x: (at.x - left) / view.scale, y: (at.y - top) / view.scale }, at);
		};
		/* in a text two taps select a word */
		onTwoTaps(view.desk, zoomAt, target => view.readOnly || !this.isWords(target));
		let pinch: { left: number; top: number; scale: number; by: number; from: Point; at: Point } | undefined;
		onPinch(roll, {
			begin: from => {
				if (this.isTurning) {
					return false;
				}
				const { left, top } = sheet.getBoundingClientRect();
				pinch = { left, top, scale: view.scale, by: 1, from, at: from };
				/* the slides below make room at once */
				view.zoom = view.scale;
				this.arrange();
				return true;
			},
			move: (by, from, at) => {
				if (!pinch) {
					return;
				}
				pinch.by = clamp(by, (this.fitted * 0.7) / pinch.scale, LARGEST / pinch.scale);
				pinch.at = at;
				const x = at.x - from.x + (from.x - pinch.left) * (1 - pinch.by);
				const y = at.y - from.y + (from.y - pinch.top) * (1 - pinch.by);
				sheet.style.transform = `translate(${x}px,${y}px) scale(${pinch.by})`;
			},
			end: () => {
				if (!pinch) {
					return;
				}
				const { left, top, scale, by, from, at } = pinch;
				pinch = undefined;
				sheet.style.transform = '';
				this.before = undefined;
				if (scale * by < this.fitted * 1.05 && !view.edit) {
					this.whole();
				} else {
					this.closer(scale * by, { x: (from.x - left) / scale, y: (from.y - top) / scale }, at);
				}
			},
		});
	}
	/** One finger across the slide, when all of it is seen, turns to the one before or after, which comes along. */
	private listenToSwipe(): void {
		const { view } = this;
		const { roll, sheet } = view;
		let from: (Point & { time: number }) | undefined;
		let by = 0;
		const neighbour = () => view.overview.slides[view.indexOf() - Math.sign(by)];
		roll.addEventListener(
			'touchstart',
			event => {
				if (this.isTurning) {
					if (from) {
						void this.settle(by, false);
					}
					from = undefined;
					return;
				}
				const { clientX: x, clientY: y } = event.touches[0];
				const isFree = event.touches.length === 1 && !event.defaultPrevented && view.zoom === undefined && !floating();
				from = isFree && !view.edit ? { x, y, time: event.timeStamp } : undefined;
			},
			{ passive: true },
		);
		roll.addEventListener(
			'touchmove',
			event => {
				if (!from) {
					return;
				}
				const { clientX, clientY } = event.touches[0];
				by = clientX - from.x;
				const across = Math.abs(clientY - from.y);
				if (!this.isTurning) {
					if (Math.hypot(by, across) < TAP_ROOM) {
						return;
					}
					if (Math.abs(by) < across * 1.3) {
						from = undefined;
						return;
					}
					this.isTurning = true;
				}
				const next = neighbour();
				if (next) {
					this.bring(next.id, -Math.sign(by));
				}
				sheet.style.transform = `translateX(${next ? by : by / 4}px)`;
			},
			{ passive: true },
		);
		const onLift = (event: TouchEvent) => {
			if (!from) {
				return;
			}
			const speed = Math.abs(by) / Math.max(1, event.timeStamp - from.time);
			from = undefined;
			if (this.isTurning) {
				const goes = event.type === 'touchend' && (Math.abs(by) > sheet.clientWidth * 0.3 || (speed > 0.4 && Math.abs(by) > 24));
				void this.settle(by, goes, neighbour()?.id);
			}
		};
		roll.addEventListener('touchend', onLift);
		roll.addEventListener('touchcancel', onLift);
	}
	/** Puts the next slide beside the open one. */
	private bring(id: number, side: number): void {
		const { view } = this;
		if (this.beside?.id === id) {
			return;
		}
		this.beside?.box.remove();
		const box = el('div', { class: 'beside' });
		const beside = { id, box };
		box.style.left = `${side * (view.sheet.clientWidth + BETWEEN)}px`;
		this.beside = beside;
		view.sheet.append(box);
		void ask<Scene>('slide', { id }).then(
			scene => {
				if (this.beside === beside) {
					const slide = drawSlide(scene, view.overview.w, view.overview.h, view.pictures);
					slide.style.transform = `scale(${view.scale})`;
					box.append(slide);
				}
			},
			() => {},
		);
	}
	/** The slide goes back to its place, or away for the one that came along. */
	private async settle(by: number, goes: boolean, next?: number): Promise<void> {
		const { sheet } = this.view;
		const isLeaving = goes && next !== undefined;
		const end = `translateX(${isLeaving ? Math.sign(by) * (sheet.clientWidth + BETWEEN) : 0}px)`;
		if (!wantsNoMotion()) {
			const way = sheet.animate([{ transform: sheet.style.transform }, { transform: end }], { duration: 190, easing: 'ease-out' });
			await way.finished.catch(() => {});
		}
		sheet.style.transform = end;
		try {
			if (isLeaving) {
				await this.view.show(next);
			}
		} finally {
			sheet.style.transform = '';
			this.beside?.box.remove();
			this.beside = undefined;
			this.isTurning = false;
		}
	}
}
