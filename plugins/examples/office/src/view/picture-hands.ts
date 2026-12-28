import { clamp } from './geometry';
import { command, reportProblem, mac, hasMainKey, sentEditsDone } from './kit';
import type { Place } from './picture-draw';
import type { Drag, Mode } from './picture-edit';
import { onPhone } from './touch';

/** What the mouse, the fingers and the keys can do with the page of a picture. */
export interface Page {
	readonly stage: HTMLElement;
	/** Canvas pixels for one of the page. */
	readonly dots: number;
	readonly mode?: Mode;
	readonly file: { readonly alone?: boolean };
	readonly names: readonly string[];
	readonly info?: HTMLElement;
	readonly hasPicture: boolean;
	readonly full: boolean;
	readonly isPlaying: boolean;
	/** Where the picture lies, and where it is on its way to. */
	readonly place: Place;
	readonly aim: Place;
	readonly fitted: boolean;
	readonly smallest: number;
	/** Stops a movement on its way. */
	halt(): void;
	moveTo(place: Place): void;
	draw(): void;
	zoom(scale: number, x?: number, y?: number, isSlow?: boolean): void;
	fit(isSlow?: boolean): void;
	goBy(offset: number): void;
	go(index: number): Promise<void>;
	play(isOn: boolean): void;
	pause(): void;
	spread(isOn: boolean): Promise<void>;
	awake(): void;
	leave(): void;
	flush(): void;
	rotate(quarters: number): Promise<void>;
	trash(): Promise<void>;
	copy(part: Mode['part']): void;
	about(isOpen?: boolean): void;
	contextMenu(event: MouseEvent): void;
}
interface ClientPoint {
	clientX: number;
	clientY: number;
}
/** Where a point of the window is on the canvas. */
export function spotOn({ stage, dots }: Page, point: ClientPoint): [number, number] {
	const stageRect = stage.getBoundingClientRect();
	return [(point.clientX - stageRect.left) * dots, (point.clientY - stageRect.top) * dots];
}
/** Which point of the picture it is. */
export function inPicture(page: Page, point: ClientPoint): [number, number] {
	const [x, y] = spotOn(page, point);
	const { place } = page;
	return [(x - place.x) / place.scale, (y - place.y) / place.scale];
}
/** Hands the mouse, the fingers and the keys on to the page. On a phone the fingers have ways of their own (`Fingers`). */
export class Hands {
	private readonly fingers = new Map<number, PointerEvent>();
	private drag?: Drag;

	constructor(private readonly page: Page) {
		const { stage } = page;
		stage.addEventListener('wheel', event => this.wheel(event), { passive: false });
		const isMine = (event: PointerEvent) => event.pointerType === 'mouse' || !onPhone();
		stage.addEventListener('pointerdown', event => isMine(event) && this.down(event));
		// a press that opened a place to write leaves the keyboard there
		stage.addEventListener('mousedown', event => {
			const active = document.activeElement;
			if (active?.tagName === 'TEXTAREA' && active !== event.target) {
				event.preventDefault();
			}
		});
		stage.addEventListener('pointermove', event => isMine(event) && this.move(event));
		stage.addEventListener('pointerup', event => isMine(event) && this.up(event));
		stage.addEventListener('pointercancel', event => isMine(event) && this.up(event));
		stage.addEventListener('dblclick', event => this.twice(event));
		stage.addEventListener('contextmenu', event => page.contextMenu(event));
		addEventListener('keydown', event => this.keyFirst(event), true);
		addEventListener('keydown', event => this.key(event));
		// the editor takes the key and says it this way
		document.addEventListener('copy', event => {
			if (!getSelection()?.toString() && !(event.target as HTMLElement).closest?.('input,textarea')) {
				event.preventDefault();
				page.copy(page.mode?.part);
			}
		});
	}
	private wheel(event: WheelEvent): void {
		event.preventDefault();
		if (this.page.full && this.page.isPlaying) {
			return;
		}
		const [x, y] = spotOn(this.page, event);
		const isTouch = event.deltaMode === 0 && (event as unknown as { wheelDeltaY: number }).wheelDeltaY % 120 !== 0;
		if (mac && isTouch && !event.ctrlKey) {
			/* two fingers on a Mac push, they do not zoom */
			this.page.halt();
			this.page.moveTo({
				scale: this.page.place.scale,
				x: this.page.place.x - event.deltaX * this.page.dots,
				y: this.page.place.y - event.deltaY * this.page.dots,
			});
			this.page.draw();
			return;
		}
		const lines = event.deltaMode ? 30 : 1;
		this.page.zoom(
			this.page.aim.scale * Math.exp(-clamp(event.deltaY * lines, -150, 150) * (event.ctrlKey && isTouch ? 0.01 : 0.002)),
			x,
			y,
			!isTouch,
		);
	}
	private down(down: PointerEvent): void {
		if ((down.target as HTMLElement).closest('button,textarea')) {
			return;
		}
		this.fingers.set(down.pointerId, down);
		if (this.fingers.size === 2) {
			this.drag?.end(false);
			this.drag = undefined;
			return;
		}
		if (down.button > 1 || !this.page.hasPicture) {
			return;
		}
		if (down.button === 1) {
			down.preventDefault();
		}
		this.page.stage.setPointerCapture(down.pointerId);
		this.page.halt();
		const [x, y] = inPicture(this.page, down);
		const modeDrag = down.button === 0 ? this.page.mode?.down?.(x, y, down) : undefined;
		if (modeDrag) {
			this.drag = modeDrag;
			return;
		}
		const [downX, downY] = spotOn(this.page, down);
		const from = this.page.place;
		if (!this.page.stage.classList.contains('far')) {
			return;
		}
		this.page.stage.classList.add('held');
		this.drag = {
			move: (_x, _y, event) => {
				const [spotX, spotY] = spotOn(this.page, event);
				this.page.moveTo({ scale: from.scale, x: from.x + spotX - downX, y: from.y + spotY - downY });
				this.page.draw();
			},
			end: () => this.page.stage.classList.remove('held'),
		};
	}
	private move(event: PointerEvent): void {
		this.page.awake();
		const before = this.fingers.get(event.pointerId);
		if (this.fingers.size === 2 && before) {
			const other = [...this.fingers.values()].find(finger => finger.pointerId !== event.pointerId)!;
			const [fromX, fromY] = spotOn(this.page, before);
			const [toX, toY] = spotOn(this.page, event);
			const [otherX, otherY] = spotOn(this.page, other);
			const factor = Math.hypot(toX - otherX, toY - otherY) / Math.max(1, Math.hypot(fromX - otherX, fromY - otherY));
			const middleX = (toX + otherX) / 2;
			const middleY = (toY + otherY) / 2;
			this.fingers.set(event.pointerId, event);
			this.page.moveTo({ ...this.page.place, x: this.page.place.x + (toX - fromX) / 2, y: this.page.place.y + (toY - fromY) / 2 });
			this.page.zoom(this.page.place.scale * factor, middleX, middleY, false);
			return;
		}
		if (this.drag) {
			for (const point of event.getCoalescedEvents?.().length ? event.getCoalescedEvents() : [event]) {
				this.drag.move(...inPicture(this.page, point), point);
			}
		} else if (this.page.mode?.cursor && this.page.hasPicture) {
			this.page.stage.style.cursor = this.page.mode.cursor(...inPicture(this.page, event));
		}
	}
	private up(event: PointerEvent): void {
		this.fingers.delete(event.pointerId);
		const drag = this.drag;
		this.drag = undefined;
		drag?.end(event.type === 'pointerup');
	}
	private twice(event: MouseEvent): void {
		if (
			(event.target as HTMLElement).closest('button,textarea') ||
			this.page.mode?.twice?.(...inPicture(this.page, event)) ||
			this.page.mode?.name === 'crop'
		) {
			return;
		}
		const [x, y] = spotOn(this.page, event);
		if (!this.page.fitted) {
			this.page.fit(true);
		} else {
			this.page.zoom(this.page.smallest < 0.999 ? 1 : 2, x, y);
		}
	}
	/** What was still changing is done before a key of the program saves it or takes it back. */
	private keyFirst(event: KeyboardEvent): void {
		if (this.page.full && event.altKey && event.key === 'F4') {
			/* it is meant for the show; the editor would close its window */
			event.preventDefault();
			event.stopPropagation();
			void this.page.spread(false);
			return;
		}
		if (!hasMainKey(event)) {
			return;
		}
		this.page.flush();
		const settled = !event.altKey && event.key.toLowerCase() === 's' && sentEditsDone();
		if (settled) {
			event.preventDefault();
			event.stopPropagation();
			void settled.then(() => command(`workbench.action.files.save${event.shiftKey ? 'As' : ''}`));
		}
	}
	private key(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || (event.target as HTMLElement).closest?.('input,textarea,select,.menu,.panel')) {
			return;
		}
		const handle = (action: () => void) => {
			event.preventDefault();
			action();
		};
		if (hasMainKey(event) && !event.altKey) {
			if (/^[+=]$/.test(event.key)) {
				handle(() => this.page.zoom(this.page.aim.scale * 1.25));
			} else if (event.key === '-') {
				handle(() => this.page.zoom(this.page.aim.scale / 1.25));
			} else if (event.key === '0') {
				handle(() => this.page.fit(true));
			}
			return;
		}
		if (event.altKey || this.page.mode?.key?.(event)) {
			if (!event.altKey) {
				event.preventDefault();
			}
			return;
		}
		if (this.page.mode && /^(Arrow|Page|Home|End|Delete|Backspace| )/.test(event.key)) {
			/* not on to another picture in the middle of it */
			return;
		}
		switch (event.key) {
			case 'ArrowRight':
			case 'PageDown':
				return handle(() => this.page.goBy(1));
			case 'ArrowLeft':
			case 'PageUp':
				return handle(() => this.page.goBy(-1));
			case 'Home':
				return handle(() => void this.page.go(0));
			case 'End':
				return handle(() => void this.page.go(this.page.names.length - 1));
			case ' ':
				if ((event.target as HTMLElement).closest?.('button')) {
					return;
				}
				return handle(() => {
					if (this.page.full) {
						this.page.pause();
					} else {
						this.page.goBy(1);
					}
				});
			case 'F5':
				if (!this.page.file.alone) {
					return;
				}
				return handle(() => this.page.play(true));
			case '+':
			case '=':
				return handle(() => this.page.zoom(this.page.aim.scale * 1.25));
			case '-':
				return handle(() => this.page.zoom(this.page.aim.scale / 1.25));
			case '0':
				return handle(() => this.page.fit(true));
			case '1':
				return handle(() => this.page.zoom(1));
			case 'Delete':
				return handle(() => void this.page.trash().catch(reportProblem));
			case 'Backspace':
				if (mac) {
					return handle(() => void this.page.trash().catch(reportProblem));
				}
				return;
			case 'Escape':
				return handle(() => {
					if (this.page.mode) {
						this.page.leave();
					} else if (this.page.full) {
						void this.page.spread(false);
					} else if (this.page.info) {
						this.page.about(false);
					} else if (!this.page.fitted) {
						this.page.fit(true);
					}
				});
		}
		switch (event.key.toLowerCase()) {
			case 'r':
				return handle(() => void this.page.rotate(event.shiftKey ? -1 : 1));
			case 'f':
				return handle(() => void this.page.spread(!this.page.full));
			case 'i':
				return handle(() => this.page.about(!this.page.info));
		}
	}
}
