import { boundsOf, Box, carry, endsOf, sites } from '../slides/box';
import type { Item } from '../slides/deck';
import type { SlideOp } from '../slides/edit';
import { el, floating, hasMainKey } from './kit';
import { placeOnSlide } from './slide-draw';
import { inOneStep } from './slide-format';
import type { View } from './slides';
import { followMouse } from './drag';

type Point = [number, number];
/** On a phone: how large something is to have a handle at each corner, and one more in the middle of a side. */
const ROOM_FOR_CORNERS = 44;
const ROOM_FOR_SIDES = 110;
const TURNER_ABOVE = 46;
/** In pixels of the screen: an edge as near as this goes to a line, and stays there until it is as far away as the other. */
const CATCHES = 4;
const HOLDS = 6;
/** In pixels a millisecond: a mouse that goes faster passes the lines by until it is slow again, so that what it moves does not jump from one to the next. */
const FAST = 0.15;
const SLOW = 0.08;
/** In milliseconds: over how long the pace is told, and after how long without a move the mouse rests. */
const PACE_OVER = 50;
const RESTS_AFTER = 80;
const GRIPS: [string, number, number][] = [
	['nw', -1, -1],
	['n', 0, -1],
	['ne', 1, -1],
	['e', 1, 0],
	['se', 1, 1],
	['s', 0, 1],
	['sw', -1, 1],
	['w', -1, 0],
];
const resizeCursor = (x: number, y: number, degrees: number) =>
	`${['ns', 'nesw', 'ew', 'nwse'][Math.round((((((Math.atan2(y, x) * 180) / Math.PI + 90 + degrees) % 180) + 180) % 180) / 45) % 4]}-resize`;
const boxOf = (item: Item): Box => ({ x: item.x, y: item.y, w: item.w, h: item.h, r: item.r, fx: item.fx, fy: item.fy });
const placeAt = (element: HTMLElement, box: Box, scale: number) =>
	Object.assign(element.style, {
		left: `${box.x * scale}px`,
		top: `${box.y * scale}px`,
		width: `${box.w * scale}px`,
		height: `${box.h * scale}px`,
		transform: box.r ? `rotate(${box.r}deg)` : '',
	});
export const normalAngle = (degrees: number): number => ((degrees % 360) + 360) % 360;

/** How far edges have to go to be on a line, and where that is. */
type Sticker = (edges: number[]) => { by: number; at?: number };

/** What was drawn with the mouse; a line also says how it runs and what its ends hold on to. */
interface Drawn {
	x: number;
	y: number;
	w: number;
	h: number;
	fx?: boolean;
	fy?: boolean;
	from?: { i: number; n: number };
	to?: { i: number; n: number };
}
/** The frame around what is selected and all that is done with the mouse on a slide. */
export class Hands {
	readonly overlay = el('div', { class: 'over' });
	holding = false;
	/** What is held has been let go, and what was done with it is on its way to the file. */
	letGo = Promise.resolve();
	/** The mouse goes too fast for the lines. */
	private passes = false;
	private pushed = 0;
	private readonly guides: HTMLElement[] = [];
	/** The handle under a finger: what a finger does is told to it alone, so it stays while the others are made anew. */
	private held?: HTMLElement;
	/** A picture that is being cut: where all of it lies, in the measure of the slide. */
	private cutting?: { it: Item; was: Item; full: Box };
	constructor(private readonly view: View) {}

	/** The groups around something, the outermost first. */
	private groupsAround(id: string): Item[] {
		const parts = id.split('.');
		return parts.slice(0, -1).flatMap((_part, index) => this.view.item(parts.slice(0, index + 1).join('.')) ?? []);
	}
	/** A way on the screen as it is inside the groups around something. */
	private inside(id: string, x: number, y: number): Point {
		for (const group of this.groupsAround(id)) {
			const angle = ((group.r ?? 0) * Math.PI) / 180;
			[x, y] = [x * Math.cos(angle) + y * Math.sin(angle), y * Math.cos(angle) - x * Math.sin(angle)];
			if (group.fx) {
				x = -x;
			}
			if (group.fy) {
				y = -y;
			}
		}
		return [x, y];
	}
	private size(item: Item): Box {
		const table = item.k === 'table' ? this.view.box(item.id)?.querySelector('table') : undefined;
		return table ? { ...boxOf(item), h: table.offsetHeight } : boxOf(item);
	}
	frame(): void {
		const { view: view, overlay: overlay } = this;
		const scale = view.scale;
		overlay.replaceChildren(...this.guides, ...(this.held ? [this.held] : []));
		const { selected: sel } = view;
		const single = sel.length === 1 ? sel[0] : undefined;
		for (const item of sel) {
			let parent: HTMLElement = overlay;
			for (const group of this.groupsAround(item.id)) {
				const outer = el('div', { class: 'nest' });
				const inner = el('div', { class: 'nest' });
				placeAt(outer, boxOf(group), scale);
				placeAt(inner, { x: 0, y: 0, w: group.w, h: group.h }, scale);
				if (group.fx || group.fy) {
					inner.style.transform = `scale(${group.fx ? -1 : 1},${group.fy ? -1 : 1})`;
				}
				outer.append(inner);
				parent.append(outer);
				if (parent === overlay) {
					placeAt(parent.appendChild(el('div', { class: 'frame faint' })), boxOf(group), scale);
				}
				parent = inner;
			}
			if (item.cx && single) {
				this.ends(item, parent);
				continue;
			}
			const frame = el('div', { class: `frame ${view.edit ? 'words' : ''} ${single ? '' : 'thin'}` });
			const box = this.size(item);
			placeAt(frame, box, scale);
			parent.append(frame);
			if (view.readOnly) {
				continue;
			}
			for (const edge of 'tblr') {
				const handle = el('i', { class: `edge ${edge}` });
				handle.addEventListener('mousedown', event => this.drag(event));
				frame.append(handle);
			}
			if (single) {
				if (this.cutting) {
					this.cutFrame(frame, item, parent);
				} else if (view.phone && view.edit && item.k === 'table') {
					this.cellGrip();
				} else {
					this.grips(frame, item);
				}
			}
		}
		if (!single && sel.length && !view.readOnly) {
			const bounds = boundsOf(sel.map(item => this.size(item)));
			const frame = el('div', { class: 'frame many' });
			placeAt(frame, bounds, scale);
			for (const [, x, y] of this.gripsFor(bounds)) {
				frame.append(this.grip(x, y, 0, event => this.pullAll(event, bounds, x, y)));
			}
			if (!sel.some(item => item.k === 'table' || item.k === 'chart') && !sel[0].id.includes('.')) {
				overlay.append(frame);
				frame.append(this.turner(bounds));
			} else if (!sel[0].id.includes('.')) {
				overlay.append(frame);
			}
		}
	}
	/** A finger in a text moves the page, so cells are chosen by a handle at the corner of the one that is written in. */
	private cellGrip(): void {
		const { view } = this;
		const { edit, area } = view;
		const at = /^(.*)\/(\d+),(\d+)$/.exec(edit!.at);
		const [first, last] = area
			? [`${area.id}/${area.a[0]},${area.a[1]}`, `${area.id}/${area.a[2]},${area.a[3]}`]
			: [edit!.at, edit!.at];
		const cell = (view.bodyOf(last) ?? edit!.body).closest('td');
		const start = at && view.bodyOf(first);
		if (!cell || !start) {
			return;
		}
		const { right, bottom } = cell.getBoundingClientRect();
		const sheet = view.sheet.getBoundingClientRect();
		const handle = el('i', { class: 'cellgrip' });
		handle.style.left = `${right - sheet.left}px`;
		handle.style.top = `${bottom - sheet.top}px`;
		handle.addEventListener('mousedown', event => {
			event.preventDefault();
			handle.style.visibility = 'hidden'; /* the cells under it are asked for */
			view.press.chooseCells(start);
		});
		this.overlay.append(handle);
	}
	private grip(x: number, y: number, degrees: number, down: (event: MouseEvent) => void): HTMLElement {
		const grip = el('i', { class: 'grip' });
		Object.assign(grip.style, { left: `${(x + 1) * 50}%`, top: `${(y + 1) * 50}%`, cursor: resizeCursor(x, y, degrees) });
		grip.addEventListener('mousedown', down);
		return grip;
	}
	private turner(box: Box): HTMLElement {
		const { phone, scale, overview } = this.view;
		/* above it, or where there is room on a small screen */
		const place = !phone || box.y * scale > TURNER_ABOVE ? '' : (overview.h - box.y - box.h) * scale > TURNER_ABOVE ? 'low' : 'inside';
		const handle = el('i', { class: `turner ${place}` });
		handle.addEventListener('mousedown', event => this.spin(event));
		return handle;
	}
	/** The handles that fingers can tell apart on something of this size; for a mouse all of them. */
	private gripsFor({ w, h }: Box, isTable = false): typeof GRIPS {
		const { phone, scale } = this.view;
		if (!phone) {
			return GRIPS;
		}
		const isBroad = w * scale >= ROOM_FOR_CORNERS;
		const isTall = h * scale >= ROOM_FOR_CORNERS;
		return GRIPS.filter(([name, x, y]) => {
			if (isTable && (name === 'n' || name === 'w')) {
				return false; /* there are the handles of the columns and rows */
			}
			if (x && y) {
				return (isBroad && isTall) || (!isBroad && !isTall && name === 'se');
			}
			return x
				? isBroad && (!isTall || h * scale >= ROOM_FOR_SIDES)
				: isTall && (!isBroad || w * scale >= ROOM_FOR_SIDES);
		});
	}
	private grips(frame: HTMLElement, item: Item): void {
		for (const [, x, y] of this.gripsFor(this.size(item), item.k === 'table')) {
			frame.append(
				this.grip(x, y, item.r ?? 0, event =>
					item.k === 'table' ? this.pullTable(event, item, x, y) : this.pull(event, item, x, y),
				),
			);
		}
		if (item.k !== 'table' && item.k !== 'chart' && item.k !== 'diagram') {
			frame.append(this.turner(boxOf(item)));
		}
		if (item.k === 'table' && item.cols && item.rows) {
			const scale = this.view.scale;
			const table = this.view.box(item.id)?.querySelector('table');
			let offset = 0;
			item.cols.forEach((width, index) => {
				offset += width;
				const handle = el('i', { class: 'colline' });
				handle.style.left = `${offset * scale}px`;
				handle.addEventListener('mousedown', event => this.line(event, item, 'cols', index));
				frame.append(handle);
			});
			[...(table?.rows ?? [])].forEach((row, index) => {
				const handle = el('i', { class: 'rowline' });
				handle.style.top = `${(row.offsetTop + row.offsetHeight) * scale}px`;
				handle.addEventListener('mousedown', event => this.line(event, item, 'rows', index));
				frame.append(handle);
			});
		}
	}

	followMouse(
		start: MouseEvent,
		move: (dx: number, dy: number, event: MouseEvent) => void,
		end: (moved: boolean, event?: MouseEvent) => void,
	): void {
		let hasMoved = false;
		let last = start;
		let pace = 0;
		let resting = 0;
		let free = () => {};
		this.holding = true;
		this.letGo = new Promise(resolve => (free = resolve));
		const handle = start.target as HTMLElement;
		if (this.view.phone && this.overlay.contains(handle)) {
			this.held = handle;
		}
		/* by whole pixels of the screen: letters and edges look the same at every step, also where Windows makes everything larger */
		const onSlide = (way: number) => Math.round(way * devicePixelRatio) / devicePixelRatio / this.view.scale;
		const follow = (event: MouseEvent) => move(onSlide(event.clientX - start.clientX), onSlide(event.clientY - start.clientY), event);
		const onMove = (event: MouseEvent) => {
			const isNear = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 4;
			if ((!hasMoved && isNear) || (this.view.phone && floating())) {
				return; /* a finger that stayed has opened the menu */
			}
			hasMoved = true;
			this.held?.classList.add('held');
			const time = Math.max(event.timeStamp - last.timeStamp, 1);
			const way = Math.hypot(event.clientX - last.clientX, event.clientY - last.clientY);
			pace += (way / time - pace) * Math.min(time / PACE_OVER, 1);
			this.passes = pace > (this.passes ? SLOW : FAST);
			last = event;
			clearTimeout(resting);
			if (this.passes) {
				resting = window.setTimeout(() => {
					pace = 0;
					this.passes = false;
					follow(event);
				}, RESTS_AFTER);
			}
			follow(event);
		};
		const onEnd = (event: Event) => {
			clearTimeout(resting);
			this.passes = false;
			this.holding = false;
			if (this.held) {
				this.held = undefined;
				if (hasMoved) {
					this.frame();
				}
			}
			this.guide();
			end(hasMoved, event instanceof MouseEvent ? event : undefined);
			free();
		};
		followMouse(onMove, onEnd);
	}
	private put(item: Item): void {
		const box = this.view.box(item.id);
		if (box) {
			placeOnSlide(box, item);
		}
	}
	/** What a shape looks like at another size, until the file says how it is exactly. */
	private stretch(item: Item, oldWidth: number, oldHeight: number): void {
		const box = this.view.box(item.id);
		if (!box) {
			return;
		}
		this.put(item);
		box.style.width = `${item.w}px`;
		box.style.height = `${item.h}px`;
		const textBox = box.querySelector<HTMLElement>(':scope > .tx');
		if (textBox && item.tr) {
			textBox.style.width = `${Math.max(1, item.tr[2] - item.tr[0] + item.w - oldWidth)}px`;
			textBox.style.height = `${Math.max(1, item.tr[3] - item.tr[1] + item.h - oldHeight)}px`;
		}
		for (const drawn of box.querySelectorAll<HTMLElement | SVGElement>(':scope > :is(.out, .pic, .graph, .kids)')) {
			if (!drawn.matches('.out')) {
				drawn.style.width = `${oldWidth}px`;
				drawn.style.height = `${oldHeight}px`;
			}
			drawn.style.transformOrigin = '0 0';
			drawn.style.transform = `scale(${item.w / Math.max(oldWidth, 0.01)},${item.h / Math.max(oldHeight, 0.01)})${item.fx || item.fy ? ` translate(${item.fx ? oldWidth : 0}px,${item.fy ? oldHeight : 0}px) scale(${item.fx ? -1 : 1},${item.fy ? -1 : 1})` : ''}`;
		}
	}
	private placed(item: Item): SlideOp {
		return {
			t: 'place',
			s: this.view.slideId,
			id: item.id,
			x: item.x,
			y: item.y,
			w: item.w,
			h: item.h,
			...(item.r !== undefined ? { r: item.r } : {}),
		};
	}
	private send(list: Item[]): void {
		const ops = list.map(item => this.placed(item));
		void this.view.run(ops.length === 1 ? ops[0] : { t: 'many', ops });
	}

	// --- guides ---
	private guide(x?: number, y?: number): void {
		this.guides.splice(0).forEach(guide => guide.remove());
		const scale = this.view.scale;
		for (const [position, axis] of [
			[x, 'x'],
			[y, 'y'],
		] as const) {
			if (position !== undefined) {
				const guide = el('div', { class: `guide ${axis}` });
				guide.style[axis === 'x' ? 'left' : 'top'] = `${position * scale}px`;
				this.guides.push(guide);
				this.overlay.append(guide);
			}
		}
	}
	/** The lines that edges and middles stick to: those of the slide and of what else is on it. */
	private lines(moving: Item[]): { x: Sticker; y: Sticker } {
		const { overview: overview, scene } = this.view;
		const x = [0, overview.w / 2, overview.w];
		const y = [0, overview.h / 2, overview.h];
		if (moving[0]?.id.includes('.')) {
			return { x: this.sticker([]), y: this.sticker([]) };
		}
		for (const item of scene?.items ?? []) {
			if (item.fixed || moving.includes(item) || item.cx) {
				continue;
			}
			const bounds = boundsOf([this.size(item)]);
			x.push(bounds.x, bounds.x + bounds.w / 2, bounds.x + bounds.w);
			y.push(bounds.y, bounds.y + bounds.h / 2, bounds.y + bounds.h);
		}
		return { x: this.sticker(x), y: this.sticker(y) };
	}
	/** Brings an edge to the nearest of these lines. What it holds on to is not left for another that is a little nearer. */
	private sticker(lines: number[]): Sticker {
		let held: { index: number; line: number } | undefined;
		return edges => {
			const { scale } = this.view;
			if (held && (this.passes || Math.abs(held.line - edges[held.index]) * scale > HOLDS)) {
				held = undefined;
			}
			if (!held && !this.passes) {
				let nearest = CATCHES / scale;
				for (const [index, edge] of edges.entries()) {
					for (const line of lines) {
						if (Math.abs(line - edge) < nearest) {
							nearest = Math.abs(line - edge);
							held = { index, line };
						}
					}
				}
			}
			return held ? { by: held.line - edges[held.index], at: held.line } : { by: 0 };
		};
	}

	// --- moving ---
	drag(event: MouseEvent, click?: () => void): void {
		if (event.button) {
			return;
		}
		event.preventDefault();
		const { view: view } = this;
		view.commit();
		this.nudged();
		const moving = [...view.selected];
		const startPoints = moving.map(item => ({ x: item.x, y: item.y }));
		const lines = this.lines(moving);
		const startBounds = boundsOf(moving.map(item => this.size(item)));
		const isChild = !!moving[0]?.id.includes('.');
		this.followMouse(
			event,
			(dx, dy, mouse) => {
				if (view.readOnly || !moving.length) {
					return;
				}
				if (mouse.shiftKey) {
					if (Math.abs(dx) > Math.abs(dy)) {
						dy = 0;
					} else {
						dx = 0;
					}
				}
				if (isChild) {
					[dx, dy] = this.inside(moving[0].id, dx, dy);
				} else if (!mouse.altKey) {
					const snapX = lines.x(
						[startBounds.x, startBounds.x + startBounds.w / 2, startBounds.x + startBounds.w].map(edge => edge + dx),
					);
					const snapY = lines.y(
						[startBounds.y, startBounds.y + startBounds.h / 2, startBounds.y + startBounds.h].map(edge => edge + dy),
					);
					if (!mouse.shiftKey || dx) {
						dx += snapX.by;
					}
					if (!mouse.shiftKey || dy) {
						dy += snapY.by;
					}
					this.guide(mouse.shiftKey && !dx ? undefined : snapX.at, mouse.shiftKey && !dy ? undefined : snapY.at);
				}
				moving.forEach((item, index) => {
					item.x = startPoints[index].x + dx;
					item.y = startPoints[index].y + dy;
					this.put(item);
				});
				this.frame();
			},
			(hasMoved, mouse) => {
				if (!hasMoved) {
					click?.();
					return;
				}
				if (view.readOnly || !moving.length) {
					return;
				}
				if (mouse && hasMainKey(mouse) && !isChild) {
					const dx = moving[0].x - startPoints[0].x;
					const dy = moving[0].y - startPoints[0].y;
					moving.forEach((item, index) => {
						item.x = startPoints[index].x;
						item.y = startPoints[index].y;
						this.put(item);
					});
					void view.clip.again(
						moving.map(item => item.id),
						dx,
						dy,
					);
					return;
				}
				this.send(moving);
			},
		);
	}
	nudge(dx: number, dy: number): void {
		const { selected: sel, readOnly: off } = this.view;
		if (!sel.length || off) {
			return;
		}
		[dx, dy] = this.inside(sel[0].id, dx, dy);
		for (const item of sel) {
			item.x += dx;
			item.y += dy;
			this.put(item);
		}
		this.frame();
		clearTimeout(this.pushed);
		this.pushed = window.setTimeout(() => this.nudged(), 500);
	}
	/** Writes what the arrow keys moved. */
	nudged(): void {
		if (!this.pushed) {
			return;
		}
		this.forget();
		if (this.view.selected.length) {
			this.send(this.view.selected);
		}
	}
	forget(): void {
		clearTimeout(this.pushed);
		this.pushed = 0;
	}
	get nudging(): boolean {
		return !!this.pushed;
	}

	// --- sizes ---
	/** A corner or a side goes with the mouse; the one across stays where it is. */
	private sized(
		item: Item,
		start: Box,
		gripX: number,
		gripY: number,
		dx: number,
		dy: number,
		keepRatio: boolean,
		fromCenter: boolean,
	): void {
		const angle = ((start.r ?? 0) * Math.PI) / 180;
		const centerX = start.x + start.w / 2;
		const centerY = start.y + start.h / 2;
		const factor = fromCenter ? 2 : 1;
		const localX = (dx * Math.cos(angle) + dy * Math.sin(angle)) * factor;
		const localY = (dy * Math.cos(angle) - dx * Math.sin(angle)) * factor;
		let width = Math.max(4, start.w + gripX * localX);
		let height = Math.max(4, start.h + gripY * localY);
		if (gripX && gripY && keepRatio) {
			const ratio = Math.max(width / Math.max(start.w, 1), height / Math.max(start.h, 1));
			width = start.w * ratio;
			height = start.h * ratio;
		}
		if (!gripX) {
			width = start.w;
		}
		if (!gripY) {
			height = start.h;
		}
		const shiftX = fromCenter ? 0 : (gripX * (width - start.w)) / 2;
		const shiftY = fromCenter ? 0 : (gripY * (height - start.h)) / 2;
		Object.assign(item, {
			x: centerX + shiftX * Math.cos(angle) - shiftY * Math.sin(angle) - width / 2,
			y: centerY + shiftX * Math.sin(angle) + shiftY * Math.cos(angle) - height / 2,
			w: width,
			h: height,
		});
	}
	private pull(event: MouseEvent, item: Item, gripX: number, gripY: number): void {
		if (event.button) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.view.commit();
		this.nudged();
		const start = boxOf(item);
		const lines = this.lines([item]);
		const canSnap = !start.r && !item.id.includes('.');
		this.followMouse(
			event,
			(dx, dy, mouse) => {
				[dx, dy] = this.inside(item.id, dx, dy);
				const keepRatio = mouse.shiftKey !== (item.k === 'picture' || item.k === 'media');
				if (canSnap && !mouse.altKey && !(keepRatio && gripX && gripY)) {
					const snapX = lines.x(gripX ? [gripX > 0 ? start.x + start.w + dx : start.x + dx] : []);
					const snapY = lines.y(gripY ? [gripY > 0 ? start.y + start.h + dy : start.y + dy] : []);
					dx += snapX.by;
					dy += snapY.by;
					this.guide(snapX.at, snapY.at);
				}
				this.sized(item, start, gripX, gripY, dx, dy, keepRatio, hasMainKey(mouse));
				this.stretch(item, start.w, start.h);
				this.frame();
			},
			hasMoved => {
				if (hasMoved) {
					this.send([item]);
				}
			},
		);
	}
	private pullAll(event: MouseEvent, start: Box, gripX: number, gripY: number): void {
		if (event.button) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.nudged();
		const items = [...this.view.selected];
		const startBoxes = items.map(boxOf);
		this.followMouse(
			event,
			(dx, dy, mouse) => {
				const bounds = { ...start } as Item;
				this.sized(bounds, start, gripX, gripY, dx, dy, !mouse.shiftKey, false);
				const scaleX = bounds.w / Math.max(start.w, 0.01);
				const scaleY = bounds.h / Math.max(start.h, 0.01);
				items.forEach((item, index) => {
					const old = startBoxes[index];
					const isSideways = Math.abs(Math.sin(((old.r ?? 0) * Math.PI) / 180)) > 0.71;
					const width = item.k === 'table' ? old.w : old.w * (isSideways ? scaleY : scaleX);
					const height = item.k === 'table' ? old.h : old.h * (isSideways ? scaleX : scaleY);
					Object.assign(item, {
						x: bounds.x + (old.x + old.w / 2 - start.x) * scaleX - width / 2,
						y: bounds.y + (old.y + old.h / 2 - start.y) * scaleY - height / 2,
						w: width,
						h: height,
					});
					this.stretch(item, old.w, old.h);
				});
				this.frame();
			},
			hasMoved => {
				if (hasMoved) {
					this.send(items);
				}
			},
		);
	}
	private pullTable(event: MouseEvent, item: Item, gripX: number, gripY: number): void {
		if (event.button) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.view.commit();
		const start = this.size(item);
		const table = this.view.box(item.id)?.querySelector('table');
		const rowHeights = [...(table?.rows ?? [])].map(row => row.offsetHeight);
		const bounds = { ...start } as Item;
		this.followMouse(
			event,
			(dx, dy, mouse) => {
				this.sized(bounds, start, gripX, gripY, dx, dy, mouse.shiftKey, false);
				const frame = this.overlay.querySelector<HTMLElement>('.frame');
				if (frame) {
					placeAt(frame, bounds, this.view.scale);
				}
			},
			hasMoved => {
				if (!hasMoved) {
					return;
				}
				const slideId = this.view.slideId;
				const scaleX = bounds.w / start.w;
				const scaleY = bounds.h / start.h;
				const ops: SlideOp[] = [
					{
						t: 'sizes',
						s: slideId,
						id: item.id,
						...(gripX ? { cols: item.cols!.map(width => width * scaleX) } : {}),
						...(gripY ? { rows: rowHeights.map(height => height * scaleY) } : {}),
					},
				];
				if (bounds.x !== start.x || bounds.y !== start.y) {
					ops.push({ t: 'place', s: slideId, id: item.id, x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h });
				}
				void this.view.run(inOneStep(ops));
			},
		);
	}
	/** The line between two columns or rows; with Shift only the one before it changes. */
	private line(event: MouseEvent, item: Item, axis: 'cols' | 'rows', index: number): void {
		if (event.button) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.view.commit();
		const table = this.view.box(item.id)?.querySelector('table');
		const startSizes = axis === 'cols' ? [...item.cols!] : [...(table?.rows ?? [])].map(row => row.offsetHeight);
		const sizes = [...startSizes];
		const handle = event.currentTarget as HTMLElement;
		const startOffset = parseFloat(axis === 'cols' ? handle.style.left : handle.style.top);
		this.followMouse(
			event,
			(dx, dy, mouse) => {
				let shift = axis === 'cols' ? dx : dy;
				const changesNext = axis === 'cols' && !mouse.shiftKey && index + 1 < startSizes.length;
				shift = Math.max(12 - startSizes[index], changesNext ? Math.min(startSizes[index + 1] - 12, shift) : shift);
				sizes[index] = startSizes[index] + shift;
				if (axis === 'cols') {
					sizes[index + 1] = changesNext ? startSizes[index + 1] - shift : startSizes[index + 1];
					if (index + 1 >= startSizes.length) {
						sizes.length = startSizes.length;
					}
				}
				handle.style[axis === 'cols' ? 'left' : 'top'] = `${startOffset + shift * this.view.scale}px`;
			},
			hasMoved => {
				if (hasMoved) {
					void this.view.run({ t: 'sizes', s: this.view.slideId, id: item.id, [axis]: sizes });
				}
			},
		);
	}

	// --- turning ---
	private spin(event: MouseEvent): void {
		if (event.button) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.view.commit();
		this.nudged();
		const items = [...this.view.selected];
		const startDegrees = items.map(item => item.r ?? 0);
		const frame = (event.currentTarget as HTMLElement).parentElement!;
		const bounds = frame.getBoundingClientRect();
		const centerX = bounds.left + bounds.width / 2;
		const centerY = bounds.top + bounds.height / 2;
		const angleTo = (mouse: MouseEvent) => (Math.atan2(mouse.clientY - centerY, mouse.clientX - centerX) * 180) / Math.PI;
		const startAngle = angleTo(event);
		const direction =
			this.groupsAround(items[0].id).reduce((flips, group) => flips + (group.fx ? 1 : 0) + (group.fy ? 1 : 0), 0) % 2 ? -1 : 1;
		this.followMouse(
			event,
			(_x, _y, mouse) => {
				const turned = (angleTo(mouse) - startAngle) * direction;
				items.forEach((item, index) => {
					let degrees = normalAngle(startDegrees[index] + turned);
					if (mouse.shiftKey) {
						degrees = normalAngle(Math.round(degrees / 15) * 15);
					} else {
						const octant = Math.round(degrees / 45) * 45;
						if (Math.abs(octant - degrees) < 2.5) {
							degrees = normalAngle(octant);
						}
					}
					item.r = Math.round(degrees * 10) / 10;
					this.put(item);
				});
				this.frame();
				this.view.tip(`${Math.round(items[0].r ?? 0)}°`, mouse);
			},
			hasMoved => {
				this.view.tip();
				if (hasMoved) {
					this.send(items);
				}
			},
		);
	}
	/** Turns by a quarter, or to the other side. */
	turn(how: 90 | -90 | 'h' | 'v'): void {
		const { selected: sel, readOnly: off, slideId: slideId } = this.view;
		if (off || !sel.length) {
			return;
		}
		const bounds = boundsOf(sel.map(item => this.size(item)));
		this.nudged();
		const ops = sel
			.filter(item => item.k !== 'table' && item.k !== 'chart' && item.k !== 'diagram')
			.map((item): SlideOp => {
				const box = boxOf(item);
				if (typeof how === 'number') {
					return {
						t: 'place',
						s: slideId,
						id: item.id,
						x: box.x,
						y: box.y,
						w: box.w,
						h: box.h,
						r: normalAngle((box.r ?? 0) + how),
					};
				}
				const x = how === 'h' ? bounds.x * 2 + bounds.w - box.x - box.w : box.x;
				const y = how === 'v' ? bounds.y * 2 + bounds.h - box.y - box.h : box.y;
				return {
					t: 'place',
					s: slideId,
					id: item.id,
					x,
					y,
					w: box.w,
					h: box.h,
					...(box.r ? { r: normalAngle(-box.r) } : {}),
					...(how === 'h' ? { fx: !box.fx } : { fy: !box.fy }),
				};
			});
		if (ops.length) {
			void this.view.run(inOneStep(ops));
		}
	}

	// --- lines ---
	private ends(item: Item, parent: HTMLElement): void {
		const scale = this.view.scale;
		const endPoints = endsOf(boxOf(item));
		if (!this.view.readOnly) {
			const [start, end] = endPoints;
			const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
			const handle = el('i', { class: 'along' });
			Object.assign(handle.style, {
				left: `${start[0] * scale}px`,
				top: `${start[1] * scale}px`,
				width: `${length * scale}px`,
				transform: `rotate(${Math.atan2(end[1] - start[1], end[0] - start[0])}rad)`,
			});
			handle.addEventListener('mousedown', event => this.drag(event));
			parent.append(handle);
		}
		endPoints.forEach(([x, y], index) => {
			const handle = el('i', { class: 'end' });
			handle.style.left = `${x * scale}px`;
			handle.style.top = `${y * scale}px`;
			if (!this.view.readOnly && !item.id.includes('.')) {
				handle.addEventListener('mousedown', event => this.pullEnd(event, item, index));
			}
			parent.append(handle);
		});
	}
	/** The place a line's end holds on to near a point, with the points of the shape under it shown. */
	private hold(x: number, y: number, except?: Item): { p: Point; i: number; n: number } | undefined {
		const reach = 12 / this.view.scale;
		const scale = this.view.scale;
		this.overlay.querySelectorAll('.site').forEach(site => site.remove());
		let nearest: { p: Point; i: number; n: number; d: number } | undefined;
		for (const item of [...(this.view.scene?.items ?? [])].reverse()) {
			if (item === except || item.cx || (item.fixed && !item.i) || !item.i || item.k === 'other') {
				continue;
			}
			const box = boxOf(item);
			const [insideX, insideY] = carry([x, y], box, { x: 0, y: 0, w: 1, h: 1, fx: box.fx, fy: box.fy });
			const marginX = reach / Math.max(box.w, 1);
			const marginY = reach / Math.max(box.h, 1);
			if (insideX < -marginX || insideX > 1 + marginX || insideY < -marginY || insideY > 1 + marginY) {
				continue;
			}
			const points = sites(box, item.g);
			points.forEach((point, index) => {
				const site = el('div', { class: 'site' });
				site.style.left = `${point[0] * scale}px`;
				site.style.top = `${point[1] * scale}px`;
				this.overlay.append(site);
				const distance = Math.hypot(point[0] - x, point[1] - y);
				if (distance < reach && (!nearest || distance < nearest.d)) {
					nearest = { p: point, i: item.i, n: index, d: distance };
				}
			});
			break;
		}
		return nearest;
	}
	private pullEnd(event: MouseEvent, item: Item, end: number): void {
		if (event.button) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		this.nudged();
		const endPoints = endsOf(boxOf(item));
		const [startX, startY] = endPoints[end];
		const otherEnd = endPoints[1 - end];
		let point: Point = [startX, startY];
		let connection: { i: number; n: number } | undefined;
		this.followMouse(
			event,
			(dx, dy, mouse) => {
				point = [startX + dx, startY + dy];
				const held = this.hold(point[0], point[1], item);
				connection = held;
				if (held) {
					point = held.p;
				} else if (mouse.shiftKey) {
					point = level(otherEnd, point);
				}
				const [from, to] = end ? [otherEnd, point] : [point, otherEnd];
				Object.assign(item, {
					x: Math.min(from[0], to[0]),
					y: Math.min(from[1], to[1]),
					w: Math.abs(to[0] - from[0]),
					h: Math.abs(to[1] - from[1]),
					r: undefined,
				});
				this.wire(item, from, to);
				const shownSites = [...this.overlay.querySelectorAll('.site')];
				this.frame();
				this.overlay.append(...shownSites);
			},
			hasMoved => {
				if (hasMoved) {
					const [from, to] = end ? [otherEnd, point] : [point, otherEnd];
					void this.view.run({
						t: 'line',
						s: this.view.slideId,
						id: item.id,
						x1: from[0],
						y1: from[1],
						x2: to[0],
						y2: to[1],
						[end ? 'to' : 'from']: connection ? { i: connection.i, n: connection.n } : null,
					});
				} else {
					this.frame();
				}
			},
		);
	}
	/** Shows a line between its new ends, straight until the file tells its way. */
	private wire(item: Item, from: Point, to: Point): void {
		const outline = this.view.box(item.id)?.querySelector<SVGElement>(':scope > .out');
		const path = outline?.querySelector('path');
		item.fx = to[0] < from[0] || undefined;
		item.fy = to[1] < from[1] || undefined;
		this.put(item);
		if (outline && path) {
			outline.style.transform = '';
			path.setAttribute('d', `M${from[0] - item.x} ${from[1] - item.y}L${to[0] - item.x} ${to[1] - item.y}`);
		}
	}

	// --- new things ---
	/** The next drag on the slide draws this; a click puts one of the usual size. */
	draw(kind: string, make: (box: Drawn) => void, isLine = false): void {
		const { view: view } = this;
		void view.leave();
		view.pick([]);
		this.undraw();
		if (view.phone) {
			/* its handles are there at once */
			make(view.phone.middle(kind, isLine));
			return;
		}
		const cover = el('div', { class: 'drawing' });
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				this.undraw();
			}
		};
		addEventListener('keydown', onKey, true);
		this.done = () => {
			cover.remove();
			this.overlay.querySelectorAll('.site, .ghost').forEach(mark => mark.remove());
			removeEventListener('keydown', onKey, true);
		};
		if (isLine) {
			cover.addEventListener('mousemove', mouse => {
				if (!this.holding) {
					this.hold(...this.pointOf(mouse));
				}
			});
		}
		cover.addEventListener('contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			this.undraw();
		});
		cover.addEventListener('mousedown', event => {
			if (event.button) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			this.drawFrom(event, kind, make, isLine);
		});
		view.sheet.append(cover);
	}
	/** Where the mouse is, in the slide's own pixels. */
	private pointOf(mouse: MouseEvent): Point {
		const { view: view } = this;
		const bounds = view.sheet.getBoundingClientRect();
		return [(mouse.clientX - bounds.left) / view.scale, (mouse.clientY - bounds.top) / view.scale];
	}
	/** From the press to the release: a line that holds on to shapes, or a box that snaps to the others. */
	private drawFrom(event: MouseEvent, kind: string, make: (box: Drawn) => void, isLine: boolean): void {
		const { view: view } = this;
		let start = this.pointOf(event);
		let end = start;
		let from: { i: number; n: number } | undefined;
		let to: { i: number; n: number } | undefined;
		if (isLine) {
			const held = this.hold(...start);
			if (held) {
				start = held.p;
				from = { i: held.i, n: held.n };
			}
		}
		const lines = this.lines([]);
		const ghost = el('div', { class: 'ghost' });
		const scale = view.scale;
		if (!isLine) {
			const snapX = lines.x([start[0]]);
			const snapY = lines.y([start[1]]);
			start = [start[0] + snapX.by, start[1] + snapY.by];
		}
		this.overlay.append(ghost);
		this.followMouse(
			event,
			(_x, _y, mouse) => {
				end = this.pointOf(mouse);
				if (isLine) {
					const held = this.hold(...end);
					to = held && { i: held.i, n: held.n };
					end = held ? held.p : mouse.shiftKey ? level(start, end) : end;
					Object.assign(ghost.style, {
						left: `${start[0] * scale}px`,
						top: `${start[1] * scale}px`,
						width: `${Math.hypot(end[0] - start[0], end[1] - start[1]) * scale}px`,
						height: '0',
						transformOrigin: '0 0',
						transform: `rotate(${Math.atan2(end[1] - start[1], end[0] - start[0])}rad)`,
					});
					return;
				}
				if (!mouse.altKey) {
					const snapX = lines.x([end[0]]);
					const snapY = lines.y([end[1]]);
					end = [end[0] + snapX.by, end[1] + snapY.by];
					this.guide(snapX.at, snapY.at);
				}
				if (mouse.shiftKey) {
					const side = Math.max(Math.abs(end[0] - start[0]), Math.abs(end[1] - start[1]));
					end = [start[0] + side * Math.sign(end[0] - start[0] || 1), start[1] + side * Math.sign(end[1] - start[1] || 1)];
				}
				placeAt(
					ghost,
					{
						x: Math.min(start[0], end[0]),
						y: Math.min(start[1], end[1]),
						w: Math.abs(end[0] - start[0]),
						h: Math.abs(end[1] - start[1]),
					},
					scale,
				);
			},
			hasMoved => {
				this.undraw();
				if (!hasMoved) {
					const width = isLine ? 160 : kind === 'text' ? 240 : 120;
					const height = isLine ? 0 : kind === 'text' ? 34 : 120;
					make({ x: start[0], y: start[1], w: width, h: height });
					return;
				}
				make({
					x: Math.min(start[0], end[0]),
					y: Math.min(start[1], end[1]),
					w: Math.abs(end[0] - start[0]),
					h: Math.abs(end[1] - start[1]),
					...(isLine ? { fx: end[0] < start[0], fy: end[1] < start[1], from, to } : {}),
				});
			},
		);
	}
	private done?: () => void;
	undraw(): boolean {
		const finish = this.done;
		this.done = undefined;
		finish?.();
		return !!finish;
	}
	/** A frame drawn over the slide takes what lies in it. */
	marquee(event: MouseEvent, before: Item[]): void {
		const { view: view } = this;
		const bounds = view.sheet.getBoundingClientRect();
		const scale = view.scale;
		const startX = (event.clientX - bounds.left) / scale;
		const startY = (event.clientY - bounds.top) / scale;
		const ghost = el('div', { class: 'ghost' });
		this.followMouse(
			event,
			(dx, dy) => {
				const area = { x: Math.min(startX, startX + dx), y: Math.min(startY, startY + dy), w: Math.abs(dx), h: Math.abs(dy) };
				placeAt(ghost, area, scale);
				view.selected = [
					...new Set([
						...before,
						...(view.scene?.items ?? []).filter(item => {
							if (item.fixed) {
								return false;
							}
							const bounds = boundsOf([this.size(item)]);
							return (
								bounds.x >= area.x &&
								bounds.y >= area.y &&
								bounds.x + bounds.w <= area.x + area.w &&
								bounds.y + bounds.h <= area.y + area.h
							);
						}),
					]),
				];
				this.frame();
				this.overlay.append(ghost);
			},
			hasMoved => {
				ghost.remove();
				if (hasMoved) {
					view.pick(view.selected);
				}
			},
		);
	}

	// --- cutting a picture ---
	get cuts(): boolean {
		return !!this.cutting;
	}
	cut(): void {
		const item = this.view.selected[0];
		if (this.view.readOnly || item?.k !== 'picture') {
			return;
		}
		if (this.cutting) {
			this.cutEnd(true);
			return;
		}
		this.nudged();
		const [left, top, right, bottom] = item.crop ?? [0, 0, 0, 0];
		const fullWidth = item.w / (1 - left - right || 1);
		const fullHeight = item.h / (1 - top - bottom || 1);
		this.cutting = { it: item, was: { ...item }, full: { x: -left * fullWidth, y: -top * fullHeight, w: fullWidth, h: fullHeight } };
		this.frame();
		this.view.updateBar();
	}
	/** Ends it, with the new frame written or the old one back. */
	cutEnd(keep: boolean): void {
		const cutting = this.cutting;
		if (!cutting) {
			return;
		}
		this.cutting = undefined;
		const { it: item, was: before, full } = cutting;
		const crop: [number, number, number, number] = [
			-full.x / full.w,
			-full.y / full.h,
			1 - (item.w - full.x) / full.w,
			1 - (item.h - full.y) / full.h,
		].map(part => Math.round(part * 1e5) / 1e5) as [number, number, number, number];
		if (
			keep &&
			(item.w !== before.w || item.h !== before.h || crop.some((part, index) => Math.abs(part - (before.crop?.[index] ?? 0)) > 1e-4))
		) {
			void this.view.run({ t: 'crop', s: this.view.slideId, id: item.id, crop, x: item.x, y: item.y, w: item.w, h: item.h });
		} else {
			Object.assign(item, before);
			void this.view.load();
		}
		this.view.updateBar();
	}
	private cutFrame(frame: HTMLElement, item: Item, parent: HTMLElement): void {
		const cutting = this.cutting!;
		const scale = this.view.scale;
		const image = this.view.box(item.id)?.querySelector<HTMLImageElement>('.pic img');
		const ghost = el('div', { class: 'whole' }, !!image && el('img', { src: image.src, alt: '', draggable: false }));
		const holder = el('div', { class: 'nest' }, ghost);
		placeAt(holder, boxOf(item), scale);
		placeAt(ghost, cutting.full, scale);
		if (item.fx || item.fy) {
			ghost.style.transform = `scale(${item.fx ? -1 : 1},${item.fy ? -1 : 1})`;
			if (item.fx) {
				ghost.style.left = `${(item.w - cutting.full.x - cutting.full.w) * scale}px`;
			}
			if (item.fy) {
				ghost.style.top = `${(item.h - cutting.full.y - cutting.full.h) * scale}px`;
			}
		}
		parent.insertBefore(holder, frame);
		frame.classList.add('cut');
		const mover = el('i', { class: 'inner' });
		mover.addEventListener('mousedown', event => {
			if (event.button) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const { x: startX, y: startY } = cutting.full;
			const angle = ((item.r ?? 0) * Math.PI) / 180;
			this.followMouse(
				event,
				(dx, dy) => {
					[dx, dy] = this.inside(item.id, dx, dy);
					let localX = dx * Math.cos(angle) + dy * Math.sin(angle);
					let localY = dy * Math.cos(angle) - dx * Math.sin(angle);
					if (item.fx) {
						localX = -localX;
					}
					if (item.fy) {
						localY = -localY;
					}
					cutting.full.x = startX + localX;
					cutting.full.y = startY + localY;
					this.cutShow();
				},
				() => {},
			);
		});
		frame.append(mover);
		for (const [, gripX, gripY] of GRIPS) {
			const grip = this.grip(gripX, gripY, item.r ?? 0, event => {
				if (event.button) {
					return;
				}
				event.preventDefault();
				event.stopPropagation();
				const start = boxOf(item);
				const full = { ...cutting.full };
				const sideX = item.fx ? -gripX : gripX;
				const sideY = item.fy ? -gripY : gripY;
				this.followMouse(
					event,
					(dx, dy, mouse) => {
						[dx, dy] = this.inside(item.id, dx, dy);
						this.sized(item, start, gripX, gripY, dx, dy, mouse.shiftKey, false);
						if (sideX < 0) {
							cutting.full.x = full.x + item.w - start.w;
						}
						if (sideY < 0) {
							cutting.full.y = full.y + item.h - start.h;
						}
						this.cutShow();
					},
					() => {},
				);
			});
			grip.classList.add('cutter');
			frame.append(grip);
		}
	}
	private cutShow(): void {
		const { it: item, full } = this.cutting!;
		const box = this.view.box(item.id);
		const image = box?.querySelector<HTMLElement>('.pic img');
		if (box) {
			this.put(item);
			box.style.width = `${item.w}px`;
			box.style.height = `${item.h}px`;
		}
		if (image) {
			Object.assign(image.style, {
				left: '0',
				top: '0',
				width: `${full.w}px`,
				height: `${full.h}px`,
				transform: `translate(${full.x}px,${full.y}px)`,
			});
		}
		this.frame();
	}
	/** The frame gets another proportion, as large as the picture allows. */
	cutTo(ratio: number | undefined): void {
		if (!this.cutting) {
			this.cut();
		}
		const cutting = this.cutting;
		if (!cutting) {
			return;
		}
		const { it: item, full } = cutting;
		if (ratio === undefined) {
			return;
		}
		const centerX = item.x + item.w / 2;
		const centerY = item.y + item.h / 2;
		const width = Math.min(full.w, full.h * ratio);
		const height = width / ratio;
		const x = Math.min(0, Math.max(width - full.w, full.x + (width - item.w) / 2));
		const y = Math.min(0, Math.max(height - full.h, full.y + (height - item.h) / 2));
		Object.assign(item, { x: centerX - width / 2, y: centerY - height / 2, w: width, h: height });
		full.x = x;
		full.y = y;
		this.cutShow();
	}

	// --- in line with each other ---
	align(how: 'l' | 'c' | 'r' | 't' | 'm' | 'b'): void {
		const { selected: sel, overview: overview } = this.view;
		const bounds = sel.length > 1 ? boundsOf(sel.map(item => this.size(item))) : { x: 0, y: 0, w: overview.w, h: overview.h };
		this.lay(item => {
			const box = boundsOf([this.size(item)]);
			return how === 'l'
				? { x: bounds.x - box.x }
				: how === 'r'
					? { x: bounds.x + bounds.w - box.x - box.w }
					: how === 'c'
						? { x: bounds.x + bounds.w / 2 - box.x - box.w / 2 }
						: how === 't'
							? { y: bounds.y - box.y }
							: how === 'b'
								? { y: bounds.y + bounds.h - box.y - box.h }
								: { y: bounds.y + bounds.h / 2 - box.y - box.h / 2 };
		});
	}
	/** The same space between them all; between the outer ones, or over the slide when there are only two. */
	spread(axis: 'x' | 'y'): void {
		const { selected: sel, overview: overview } = this.view;
		const side = axis === 'x' ? 'w' : 'h';
		const list = sel.map(item => ({ i: item, b: boundsOf([this.size(item)]) })).sort((first, second) => first.b[axis] - second.b[axis]);
		if (list.length < 2) {
			return;
		}
		const overSlide = list.length === 2;
		const start = overSlide ? 0 : list[0].b[axis];
		const end = overSlide ? overview[side] : Math.max(...list.map(entry => entry.b[axis] + entry.b[side]));
		const gap = (end - start - list.reduce((sum, entry) => sum + entry.b[side], 0)) / (overSlide ? 3 : list.length - 1);
		const shifts = new Map<Item, number>();
		let position = start + (overSlide ? gap : 0);
		for (const entry of list) {
			shifts.set(entry.i, position - entry.b[axis]);
			position += entry.b[side] + gap;
		}
		this.lay(item => ({ [axis]: shifts.get(item) }));
	}
	private lay(shiftOf: (item: Item) => { x?: number; y?: number }): void {
		if (this.view.readOnly) {
			return;
		}
		this.nudged();
		const moved = this.view.selected.filter(item => {
			const { x = 0, y = 0 } = shiftOf(item);
			if (Math.abs(x) < 0.01 && Math.abs(y) < 0.01) {
				return false;
			}
			item.x += x;
			item.y += y;
			this.put(item);
			return true;
		});
		if (moved.length) {
			this.frame();
			this.send(moved);
		}
	}
}
/** A line that keeps to the angles of 45 degrees. */
function level(from: Point, to: Point): Point {
	const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
	const angle = (Math.round(Math.atan2(to[1] - from[1], to[0] - from[0]) / (Math.PI / 4)) * Math.PI) / 4;
	return [from[0] + length * Math.cos(angle), from[1] + length * Math.sin(angle)];
}
