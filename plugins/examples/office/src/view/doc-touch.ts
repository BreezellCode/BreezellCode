import { NodeSelection } from 'prosemirror-state';
import { CellSelection, isInTable, selectedRect } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import type { Page } from './document';
import { dragEdge } from './doc-table';
import { followMouse } from './drag';
import { el } from './kit';
import { dragAsMouse, onPinch, Point, TAP_ROOM } from './touch';

/*
 * What a mouse does in a document, for fingers: two of them make the paper larger or smaller, one drags
 * a picture to another place or chooses cells of a table.
 */

/** Something that follows a finger, and what is done when it is lifted. */
export interface Dragging {
	move(at: Point): void;
	done(): void;
}

/** Near the edge of the window the text goes on under a finger that drags. */
const EDGE = 44;
function scrollAtEdge(scroller: HTMLElement, onScroll: () => void): { at(y: number): void; stop(): void } {
	let speed = 0;
	let frame = 0;
	const step = () => {
		frame = 0;
		if (speed) {
			const before = scroller.scrollTop;
			scroller.scrollTop += speed;
			if (scroller.scrollTop !== before) {
				onScroll();
				frame = requestAnimationFrame(step);
			}
		}
	};
	return {
		at: y => {
			const { top, bottom } = scroller.getBoundingClientRect();
			speed = y < top + EDGE ? (y - top - EDGE) / 4 : y > bottom - EDGE ? (y - bottom + EDGE) / 4 : 0;
			frame ||= speed ? requestAnimationFrame(step) : 0;
		},
		stop: () => cancelAnimationFrame(frame),
	};
}

// --- larger and smaller ---
/** Text without pages gets larger letters between these; pages are never smaller than the screen. */
const LETTERS = [0.7, 2.5];
const LARGEST_PAGE = 4;
const GLIDE_MS = 170;

/** Two fingers on the paper. While they move it is only drawn larger, as a picture is; afterwards sharply, and without pages in new lines. */
export class Zooming {
	private held?: { zoom: number; now: number; left: number; top: number; place: Point; at: Point; pos?: number };
	constructor(private readonly page: Page) {}
	listen(): void {
		onPinch(this.page.scroller, {
			begin: from => this.begin(from),
			move: (by, _from, at) => this.move(by, at),
			end: () => this.end(),
		});
	}
	private begin(from: Point): void {
		const { main, paper, viewport, zoom, isFlowing } = this.page;
		const { left, top, height } = paper.getBoundingClientRect();
		this.held = {
			zoom,
			now: zoom,
			left,
			top,
			place: { x: (from.x - left) / zoom, y: (from.y - top) / zoom },
			at: from,
			pos: isFlowing ? main.posAtCoords({ left: from.x, top: from.y })?.pos : undefined,
		};
		paper.style.willChange = 'transform';
		/* or a smaller paper would leave the window at another place */
		viewport.hold(height);
	}
	private move(by: number, at: Point): void {
		const { held } = this;
		if (!held) {
			return;
		}
		const { foot, isFlowing, paper, viewport } = this.page;
		const [least, most] = isFlowing ? LETTERS : [viewport.fit() * 0.8, LARGEST_PAGE];
		held.now = Math.max(least, Math.min(most, held.zoom * by));
		held.at = at;
		const { left, top, now, place } = held;
		paper.style.transform = `translate(${at.x - place.x * now - left}px, ${at.y - place.y * now - top}px) scale(${now})`;
		foot.showZoom(now);
	}
	private end(): void {
		const { held } = this;
		if (!held) {
			return;
		}
		this.held = undefined;
		const { isFlowing, main, paper, phone, scroller, viewport } = this.page;
		paper.style.willChange = '';
		const least = viewport.fit();
		viewport.setZoom(isFlowing ? held.now : held.now < least * 1.06 ? least : held.now);
		const { at, place, pos } = held;
		if (!isFlowing) {
			const { left, top } = paper.getBoundingClientRect();
			scroller.scrollLeft += left + place.x * viewport.zoom - at.x;
			scroller.scrollTop += top + place.y * viewport.zoom - at.y;
		} else if (pos !== undefined) {
			viewport.settle(() => {
				scroller.scrollTop += main.coordsAtPos(pos).top - at.y;
			});
		}
		phone!.placeHands();
	}
	/** Goes to a size at once, around a place. */
	jump(zoom: number, at: Point): void {
		this.begin(at);
		this.move(zoom / this.page.zoom, at);
		this.end();
	}
	/** The same in a short glide. */
	glide(zoom: number, at: Point): void {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
			this.jump(zoom, at);
			return;
		}
		this.begin(at);
		const { held } = this;
		const begun = performance.now();
		const step = (now: number) => {
			if (this.held !== held) {
				return;
			}
			const part = Math.min(1, (now - begun) / GLIDE_MS);
			this.move((zoom / held!.zoom) ** (1 - (1 - part) ** 3), at);
			if (part < 1) {
				requestAnimationFrame(step);
			} else {
				this.end();
			}
		};
		requestAnimationFrame(step);
	}
}

// --- pictures ---
const LIFT_MS = 200;
/** A finger that rests on something for a moment lifts it, and it follows then; one that goes on at once scrolls. */
export function liftByFinger(element: HTMLElement, canLift: () => boolean, begin: (from: Point) => Dragging): void {
	let pressed: { from: Point; time: number; timer: number } | undefined;
	let dragging: Dragging | undefined;
	const stop = () => {
		clearTimeout(pressed?.timer);
		pressed = undefined;
		element.classList.remove('lifted');
	};
	element.addEventListener(
		'touchstart',
		event => {
			stop();
			if (event.touches.length === 1 && canLift() && !(event.target as HTMLElement).dataset.side) {
				const { clientX: x, clientY: y } = event.touches[0];
				pressed = {
					from: { x, y },
					time: performance.now(),
					timer: window.setTimeout(() => element.classList.add('lifted'), LIFT_MS),
				};
			}
		},
		{ passive: true },
	);
	element.addEventListener(
		'touchmove',
		event => {
			if (!pressed) {
				return;
			}
			const at = { x: event.touches[0].clientX, y: event.touches[0].clientY };
			const hasMoved = Math.hypot(at.x - pressed.from.x, at.y - pressed.from.y) > TAP_ROOM;
			if (!dragging && performance.now() - pressed.time < LIFT_MS) {
				if (hasMoved) {
					stop();
				}
				return;
			}
			event.preventDefault();
			if (hasMoved) {
				dragging ??= begin(pressed.from);
			}
			dragging?.move(at);
		},
		{ passive: false },
	);
	const onLift = (event: Event) => {
		const lifted = dragging;
		dragging = undefined;
		stop();
		if (lifted) {
			if (event.type === 'touchend') {
				event.preventDefault(); /* or a tap follows */
			}
			lifted.done();
		}
	};
	element.addEventListener('touchend', onLift);
	element.addEventListener('touchcancel', onLift);
}
/** How far above the finger the text is that something is carried to: under it nobody would see it. */
const ABOVE_FINGER = 34;
/** Takes a picture that stands in the text to another place in it, with a line where it would come. */
export function carry(page: Page, view: EditorView, dom: HTMLElement, positionOf: () => number | undefined): Dragging {
	const line = el('div', { class: 'drop-line', hidden: true });
	const { paper, scroller } = page;
	paper.append(line);
	dom.classList.add('carried');
	let target: number | undefined;
	let finger: Point = { x: 0, y: 0 };
	const find = () => {
		const found = view.posAtCoords({ left: finger.x, top: finger.y - ABOVE_FINGER });
		target = found && view.state.doc.resolve(found.pos).parent.inlineContent ? found.pos : undefined;
		line.hidden = target === undefined;
		if (target !== undefined) {
			const { left, top, bottom } = view.coordsAtPos(target);
			const sheet = paper.getBoundingClientRect();
			line.style.cssText = `left:${(left - sheet.left) / page.zoom}px;top:${(top - sheet.top) / page.zoom}px;height:${(bottom - top) / page.zoom}px`;
		}
	};
	const edge = scrollAtEdge(scroller, find);
	return {
		move: at => {
			finger = at;
			find();
			edge.at(at.y);
		},
		done: () => {
			edge.stop();
			line.remove();
			dom.classList.remove('carried');
			const from = positionOf();
			const node = from === undefined ? null : view.state.doc.nodeAt(from);
			if (from === undefined || !node || target === undefined || (target >= from && target <= from + node.nodeSize)) {
				return;
			}
			const tr = view.state.tr.delete(from, from + node.nodeSize);
			const to = tr.mapping.map(target);
			tr.insert(to, node);
			view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, to)));
		},
	};
}

// --- tables ---
/** Handles around the cell with the caret, or around the cells that are chosen: two corners choose more, the bars at the side and below move the borders. */
export class CellHands {
	private readonly knobs = { first: el('i', { class: 'knob first' }), last: el('i', { class: 'knob last' }) };
	private readonly bars = { side: el('i', { class: 'bar-hand side-edge' }), low: el('i', { class: 'bar-hand low-edge' }) };
	private readonly box = el('div', { class: 'cell-hands', hidden: true }, ...Object.values(this.bars), ...Object.values(this.knobs));
	private frame = 0;
	private isDragging = false;
	/** Text further up may get another height, when it is drawn for the first time. */
	private readonly sizes = new ResizeObserver(() => this.placeSoon());
	private watched?: HTMLElement;
	constructor(private readonly page: Page) {}
	listen(): void {
		const { page } = this;
		page.paper.append(this.box);
		dragAsMouse(this.box, target => target.tagName === 'I');
		for (const [name, knob] of Object.entries(this.knobs)) {
			knob.addEventListener('mousedown', event => this.choose(event, name === 'last'));
		}
		for (const [name, bar] of Object.entries(this.bars)) {
			bar.addEventListener('mousedown', event => this.moveEdge(event, name === 'low'));
		}
		/* a table that goes on beside the screen is scrolled by itself */
		page.paper.addEventListener('scroll', () => this.placeSoon(), { capture: true, passive: true });
	}
	placeSoon(): void {
		if (!this.box.hidden || this.isWanted) {
			this.frame ||= requestAnimationFrame(() => {
				this.frame = 0;
				this.place();
			});
		}
	}
	private get isWanted(): boolean {
		const { isEditing, main, writing } = this.page;
		return isEditing && !writing && isInTable(main.state) && !(main.state.selection instanceof NodeSelection);
	}
	/** The first and the last of the cells that are held, as they are drawn. */
	private get cells(): { first: HTMLTableCellElement; last: HTMLTableCellElement } | undefined {
		const { main } = this.page;
		const rect = selectedRect(main.state);
		const cellAt = (row: number, column: number) =>
			main.nodeDOM(rect.tableStart + rect.map.map[row * rect.map.width + column]) as HTMLTableCellElement | null;
		const first = cellAt(rect.top, rect.left);
		const last = cellAt(rect.bottom - 1, rect.right - 1);
		return !rect.table.attrs.odd && first && last ? { first, last } : undefined;
	}
	private place(): void {
		const cells = this.isWanted ? this.cells : undefined;
		const watched = cells && this.page.main.dom;
		if (watched !== this.watched) {
			this.sizes.disconnect();
			this.watched = watched;
			if (watched) {
				this.sizes.observe(watched);
			}
		}
		if (!cells) {
			this.box.hidden = true;
			return;
		}
		const { paper, zoom } = this.page;
		const sheet = paper.getBoundingClientRect();
		const from = cells.first.getBoundingClientRect();
		const to = cells.last.getBoundingClientRect();
		const room = cells.first.closest('.tableWrapper')!.getBoundingClientRect();
		const left = Math.max(from.left, room.left);
		const right = Math.min(to.right, room.right);
		this.box.hidden = right < left;
		this.box.classList.toggle('more', from.left < room.left - 1);
		this.box.classList.toggle('goes-on', to.right > room.right + 1);
		this.box.style.cssText = `left:${(left - sheet.left) / zoom}px;top:${(from.top - sheet.top) / zoom}px;width:${(right - left) / zoom}px;height:${(to.bottom - from.top) / zoom}px`;
	}
	private hold(): () => void {
		this.isDragging = true;
		this.box.classList.add('held');
		return () => {
			this.isDragging = false;
			this.box.classList.remove('held');
			this.placeSoon();
		};
	}
	/** Chooses cells from the opposite corner to where the finger is. */
	private choose(event: MouseEvent, isLast: boolean): void {
		const { cells } = this;
		if (!cells || this.isDragging) {
			return;
		}
		event.preventDefault();
		const { main: view, scroller } = this.page;
		const posOf = (cell: HTMLTableCellElement) => view.posAtDOM(cell, 0) - 1;
		const anchor = posOf(isLast ? cells.first : cells.last);
		const table = cells.first.closest('table')!;
		let finger: Point = { x: event.clientX, y: event.clientY };
		const release = this.hold();
		const find = () => {
			const { left, top, right, bottom } = table.getBoundingClientRect();
			const window = scroller.getBoundingClientRect();
			const x = Math.max(left + 2, window.left + 2, Math.min(finger.x, right - 3, window.right - 3));
			const y = Math.max(top + 2, window.top + 2, Math.min(finger.y, bottom - 3, window.bottom - 3));
			const cell = document
				.elementsFromPoint(x, y)
				.map(element => element.closest('td'))
				.find(found => found?.closest('table') === table);
			const { doc, selection, tr } = view.state;
			const head = cell ? posOf(cell) : -1;
			if (cell && !(selection instanceof CellSelection && selection.$headCell.pos === head)) {
				view.dispatch(tr.setSelection(CellSelection.create(doc, anchor, head)));
			}
		};
		const edge = scrollAtEdge(scroller, find);
		followMouse(
			({ clientX: x, clientY: y }) => {
				finger = { x, y };
				find();
				edge.at(y);
			},
			() => {
				edge.stop();
				release();
			},
		);
	}
	private moveEdge(event: MouseEvent, row: boolean): void {
		const { cells, page } = this;
		if (cells && !this.isDragging) {
			const release = this.hold();
			if (!dragEdge(page.main, event, { cell: cells.last, row }, () => page.zoom, release, page.isFlowing)) {
				release();
			}
		}
	}
}
