import type { Area } from '../engine/formula';
import { floating, icons, onBack } from './kit';
import type { Grid } from './sheet';
import { HEAD_HEIGHT, isInside, MAX_COLS, MAX_ROWS, oneCell, Place, Spot } from './sheet-areas';
import { applyBrush, setBrush } from './sheet-edits';
import { closeFind } from './sheet-find';
import { isOnListButton } from './sheet-list';
import { Border, doubleClick, drag, isOnFilterButton, press } from './sheet-mouse';
import { ScrollThumb } from './sheet-thumb';
import { dragAsMouse, onPinch, onTwoTaps, Point, pressForMenu } from './touch';

type Corner = 'start' | 'end';
/** What a finger takes hold of: a corner of the selection, the corner that fills, the border of a heading. */
type Hold = Corner | 'fill' | 'size';
/** Half of what a finger needs, in points of the screen. */
const REACH = 22;
icons({ fillDown: 'M2.500 2.500h6v6h-6zM11.500 5.500v8M9 11l2.500 2.500L14 11' });
/** A finger that stops the sheet while it still runs takes hold of nothing. */
const STILL_MS = 100;

/**
 * Fingers on the cells of a phone. One scrolls, as the browser does it by itself; a tap comes as a press
 * of the mouse. Here is what is different: round corners to drag, a second tap that begins to write, two
 * fingers that zoom.
 */
export class Fingers {
	/** Two fingers are on the cells: what is slow to draw waits. */ isPinching = false;
	/** The corner of the selection fills the cells it is dragged over. */ private fills = false;
	/** What the finger is on. */ private hold?: Hold;
	/** What was chosen already when the finger came down on it. */ private again?: 'cell' | 'thing';
	/** What this finger was for is done: a menu came. */ private passes = false;
	/** The finger is on something that it drags, and does not scroll. */ private isHeld = false;
	/** A press that turned out to be a tap. */ private isTap = false;
	private scrolledAt = 0;
	private stageHeight = 0;
	constructor(private readonly grid: Grid) {
		const { canvas } = grid.painter;
		dragAsMouse(canvas, (_, at) => this.takes({ clientX: at.x, clientY: at.y }));
		pressForMenu(canvas, () => !this.isOnDot);
		pressForMenu(grid.tabs);
		onTwoTaps(canvas, at => this.tapTwice({ clientX: at.x, clientY: at.y }));
		canvas.addEventListener('click', event => this.tap(event));
		this.listenToPinch();
		new ScrollThumb(grid);
		grid.scroll.addEventListener(
			'scroll',
			() => {
				this.scrolledAt = performance.now();
			},
			{ passive: true },
		);
		/* the cells have the keyboard's focus for a real one; the one on the screen comes only for the line below */
		grid.editor.cellField.inputMode = 'none';
		onBack(() => this.goBack());
	}

	// --- one finger ---
	/** Whether the finger that comes down here drags something; elsewhere it scrolls. */
	private takes(at: Spot): boolean {
		this.passes = false;
		this.isOnDot = false;
		this.isHeld = performance.now() - this.scrolledAt > STILL_MS && this.isDragged(at);
		return this.isHeld;
	}
	private isOnDot = false;
	private isDragged(at: Spot): boolean {
		const { grid } = this;
		const { x, y } = grid.stagePoint(at);
		if (x < grid.rowGroupsWidth || y < grid.colGroupsHeight) {
			return false;
		}
		const { head } = grid.cellAt(at.clientX, at.clientY);
		if (head) {
			return head !== 'all';
		}
		if (this.holdAt(at)) {
			const corner = this.cornerNear(at)?.distance ?? REACH;
			this.isOnDot = corner < REACH / 2;
			return true;
		}
		return !grid.isReadonly && this.isOnChosenThing(at);
	}
	private isOnChosenThing(at: Spot): boolean {
		const { things } = this.grid;
		const point = things.chosen !== undefined && !this.grid.editor.edit ? this.grid.sheetPoint(at) : undefined;
		return !!point && things.thingAt(...point)?.thing.id === things.chosen;
	}
	/** A press on the cells, before the mouse's own ways see it; says whether it was for a finger. */
	press(event: MouseEvent): boolean {
		if (this.isTap) {
			return false;
		}
		this.hold = this.again = undefined;
		if (this.passes) {
			return true;
		}
		const { editor } = this.grid;
		const place = this.grid.cellAt(event.clientX, event.clientY);
		if (editor.edit && !editor.isPointing() && editor.edit.s === this.grid.id && this.isAt(editor.edit, place)) {
			/* the cell that is being written stays open */
			return true;
		}
		this.again = this.chosenAt(event, place);
		this.hold = this.holdAt(event);
		if (this.hold === 'start' || this.hold === 'end') {
			this.dragCorner(this.hold, event);
			return true;
		}
		return false;
	}
	/** The finger went up where it came down. */
	private tap(event: MouseEvent): void {
		const { again, hold } = this;
		this.again = this.hold = undefined;
		if (this.passes) {
			return;
		}
		if (again) {
			this.goOn(again, event);
		} else if (hold) {
			/* it did not drag what it was on: then it means the cell or the heading under it */
			this.isTap = true;
			press(this.grid, event);
			dispatchEvent(new MouseEvent('mouseup'));
			this.isTap = false;
		}
	}
	/** Two quick taps; the first one has chosen what is there. */
	private tapTwice(at: Spot): void {
		const hold = this.holdAt(at);
		if (hold === 'size' || hold === 'fill') {
			this.setFills(false);
			doubleClick(this.grid, at);
		} else if (!this.isHeld) {
			const again = this.chosenAt(at, this.grid.cellAt(at.clientX, at.clientY));
			if (again) {
				this.goOn(again, at);
			}
		}
	}
	/** What is there and chosen already: a tap on it goes on to write or to change it. */
	private chosenAt(at: Spot, place: Place): 'cell' | 'thing' | undefined {
		const { grid } = this;
		if (grid.editor.edit || grid.side.waitingField || grid.brush || place.head) {
			return undefined;
		}
		if (this.isOnChosenThing(at)) {
			return 'thing';
		}
		const point = grid.sheetPoint(at);
		const { range, active } = grid;
		return grid.things.chosen === undefined &&
			!(point && grid.things.thingAt(...point)) &&
			this.isAt(active, place) &&
			this.isAt(active, { r: range.r1, c: range.c1 }) &&
			this.isAt(active, { r: range.r2, c: range.c2 }) &&
			!isOnListButton(grid, at) &&
			!isOnFilterButton(grid, at, place)
			? 'cell'
			: undefined;
	}
	/** Whether a place belongs to a cell, which may be several made one. */
	private isAt(cell: { r: number; c: number }, place: { r: number; c: number }): boolean {
		return isInside(this.grid.mergeAt(cell.r, cell.c) ?? oneCell(cell.r, cell.c), place.r, place.c);
	}
	private goOn(what: 'cell' | 'thing', at: Spot): void {
		const { grid } = this;
		if (what === 'thing') {
			if (grid.view.things.some(thing => thing.id === grid.things.chosen && thing.xml) && !grid.isReadonly) {
				void grid.things.openPanel();
			} else {
				grid.things.contextMenu({ x: at.clientX, y: at.clientY });
			}
		} else if (!grid.isReadonly) {
			/* here and now: a phone shows its keyboard only for what a finger did */
			grid.editor.formulaField.focus();
		}
	}
	/** Ends what a finger drags: it stayed, and a menu comes. */
	letGo(): void {
		dispatchEvent(new MouseEvent('mouseup'));
		this.passes = true;
	}

	// --- what it takes hold of ---
	/** The cells with round corners: those that are selected, or those that a formula being written takes. */
	private get cornered(): Area | undefined {
		const { editor, things, range, id } = this.grid;
		if (editor.edit) {
			const { ref } = editor.edit;
			return ref?.s === id && editor.isPointing() ? ref.area : undefined;
		}
		return things.chosen === undefined ? range : undefined;
	}
	/** Where a corner is, when it is in sight. */
	private placeOf(area: Area, corner: Corner): Point | undefined {
		const { grid } = this;
		if (area.r2 >= MAX_ROWS - 1 || area.c2 >= MAX_COLS - 1) {
			return undefined;
		}
		const isStart = corner === 'start';
		const box = grid.boxOf(area);
		const x = isStart ? box.x : box.x + box.w;
		const y = isStart ? box.y : box.y + box.h;
		const { frozen } = grid;
		const left = grid.headWidth + ((isStart ? area.c1 : area.c2) < frozen.c ? 0 : grid.cols.start(frozen.c));
		const top = grid.headHeight + ((isStart ? area.r1 : area.r2) < frozen.r ? 0 : grid.rows.start(frozen.r));
		return x > left - 1 && y > top - 1 && x < grid.width + 4 && y < grid.height + 4 ? { x, y } : undefined;
	}
	private cornerNear(at: Spot): { corner: Corner; distance: number } | undefined {
		const area = this.cornered;
		const { x, y } = this.grid.stagePoint(at);
		const near = (['end', 'start'] as const)
			.map(corner => {
				const place = area && !(this.fills && corner === 'start') && this.placeOf(area, corner);
				return { corner, distance: place ? Math.hypot(place.x - x, place.y - y) * this.grid.zoom : Infinity };
			})
			.sort((one, other) => one.distance - other.distance)[0];
		return near.distance < REACH ? near : undefined;
	}
	/** What is under a finger that it can drag. */
	holdAt(at: Spot): Hold | undefined {
		if (this.isTap) {
			return undefined;
		}
		if (this.borderAt(at)) {
			return 'size';
		}
		const near = this.cornerNear(at);
		return near && (this.fills ? 'fill' : near.corner);
	}
	/** The border that a finger drags: that of the last heading of whole rows or columns that are selected. */
	borderAt(at: Spot): Border | undefined {
		const grip = this.isTap ? undefined : this.grip;
		if (!grip) {
			return undefined;
		}
		const { x, y } = this.grid.stagePoint(at);
		const [along, across, edge] = grip.axis === 'c' ? [x - grip.x, y, this.grid.headHeight] : [y - grip.y, x, this.grid.headWidth];
		const { zoom } = this.grid;
		const reach = grip.axis === 'c' ? REACH : REACH * 0.7;
		return Math.abs(along) * zoom < reach && (across - edge) * zoom < REACH / 2 ? { axis: grip.axis, i: grip.i } : undefined;
	}
	private get grip(): (Border & Point) | undefined {
		const { grid } = this;
		const { range } = grid;
		const isCols = range.r1 === 0 && range.r2 >= MAX_ROWS - 1;
		const isRows = range.c1 === 0 && range.c2 >= MAX_COLS - 1;
		if (isCols === isRows || grid.isReadonly || grid.editor.edit || grid.things.chosen !== undefined) {
			return undefined;
		}
		const { frozen } = grid;
		if (isCols) {
			const x = grid.x(range.c2) + grid.cols.size(range.c2);
			const from = grid.headWidth + (range.c2 < frozen.c ? 0 : grid.cols.start(frozen.c));
			return x < from ? undefined : { axis: 'c', i: range.c2, x, y: grid.headHeight - (HEAD_HEIGHT / 2) * grid.headScale };
		}
		const y = grid.y(range.r2) + grid.rows.size(range.r2);
		const from = grid.headHeight + (range.r2 < frozen.r ? 0 : grid.rows.start(frozen.r));
		return y < from ? undefined : { axis: 'r', i: range.r2, x: grid.headWidth, y };
	}
	/** How far a finger is from the inside of the corner cell that it drags. */
	inset(event: Spot, corner: Corner = 'end'): Point {
		const area = this.cornered;
		const place = area && this.placeOf(area, corner);
		if (!place) {
			return { x: 0, y: 0 };
		}
		const { zoom } = this.grid;
		const at = this.grid.stagePoint(event);
		const inwards = corner === 'start' ? 3 : -3;
		return { x: (place.x - at.x) * zoom + inwards, y: (place.y - at.y) * zoom + inwards };
	}
	/** The corner goes with the finger, the opposite one stays. */
	private dragCorner(corner: Corner, event: MouseEvent): void {
		const { grid } = this;
		const { editor } = grid;
		const area = { ...this.cornered! };
		const fixed = corner === 'start' ? { r: area.r2, c: area.c2 } : { r: area.r1, c: area.c1 };
		const isReference = !!editor.edit;
		let last: Place | undefined;
		drag(
			grid,
			now => {
				if (last && now.r === last.r && now.c === last.c) {
					return;
				}
				if (isReference) {
					editor.writeReference({
						r1: Math.min(fixed.r, now.r),
						c1: Math.min(fixed.c, now.c),
						r2: Math.max(fixed.r, now.r),
						c2: Math.max(fixed.c, now.c),
					});
				} else {
					if (!last) {
						grid.focus();
						grid.active = grid.anchor = fixed;
						grid.ranges = [grid.range];
					}
					grid.extendSelection(now.r, now.c);
				}
				last = now;
			},
			() => {
				if (last && !isReference) {
					grid.active = grid.anchor = { r: grid.range.r1, c: grid.range.c1 };
					grid.afterSelection();
					grid.painter.draw();
					applyBrush(grid);
				}
			},
			this.inset(event, corner),
		);
	}
	/** Whether the corner of the selection fills; until it did, or something else is touched. */
	setFills(on: boolean): void {
		if (this.fills !== on) {
			this.fills = on;
			this.grid.painter.draw();
		}
	}

	// --- two fingers ---
	private listenToPinch(): void {
		const { grid } = this;
		let begun = { zoom: 1, x: 0, y: 0 };
		onPinch(grid.scroll, {
			begin: from => {
				if (floating() || !grid.view) {
					return false;
				}
				const { x, y } = grid.stagePoint({ clientX: from.x, clientY: from.y });
				begun = { zoom: grid.zoom, x: x - grid.headWidth + grid.scrollX, y: y - grid.headHeight + grid.scrollY };
				this.isPinching = true;
				/* or it goes on scrolling with what one finger began */
				grid.scroll.style.overflow = 'hidden';
				return true;
			},
			move: (by, _, at) => {
				grid.setZoom(begun.zoom * by);
				const { x, y } = grid.stagePoint({ clientX: at.x, clientY: at.y });
				grid.scroll.scrollLeft = (begun.x - x + grid.headWidth) * grid.zoom;
				grid.scroll.scrollTop = ((begun.y - y + grid.headHeight) * grid.zoom) / grid.factor;
			},
			end: () => {
				this.isPinching = false;
				grid.scroll.style.overflow = '';
				grid.painter.draw();
			},
		});
	}

	// --- around it ---
	/** When the keyboard or a panel takes a part of the room, what people are at stays in sight. */
	keepInView(): void {
		const { grid } = this;
		const { clientHeight } = grid.stage;
		const isLess = clientHeight < this.stageHeight;
		this.stageHeight = clientHeight;
		if (!isLess || !grid.view) {
			return;
		}
		const thing = grid.view.things.find(one => one.id === grid.things.chosen);
		const { edit } = grid.editor;
		if (edit) {
			if (edit.s === grid.id) {
				grid.reveal(edit.r, edit.c);
			}
		} else if (thing) {
			if (thing.to) {
				grid.reveal(thing.to.r);
			}
			grid.reveal(thing.from.r);
		} else if (grid.side.kind) {
			grid.reveal(grid.active.r, grid.active.c);
		}
	}
	/** The phone's way back leaves one thing after the other, what was begun last first. */
	private goBack(): boolean {
		const { grid } = this;
		if (grid.editor.edit) {
			void grid.editor.commit();
		} else if (this.fills) {
			this.setFills(false);
		} else if (grid.findBox) {
			closeFind(grid);
		} else if (grid.side.kind) {
			grid.side.close();
		} else if (grid.brush) {
			setBrush(grid, undefined);
		} else if (grid.things.chosen !== undefined) {
			grid.things.choose(undefined);
		} else {
			return false;
		}
		return true;
	}

	/** The round corners, the corner that fills and the grip of a heading, over everything. */
	draw(): void {
		const { grid } = this;
		const { ctx, palette } = grid.painter;
		const unit = 1 / grid.zoom;
		ctx.fillStyle = palette.accent;
		ctx.strokeStyle = palette.bg;
		ctx.lineWidth = 2 * unit;
		const area = this.cornered;
		for (const corner of ['start', 'end'] as const) {
			const place = area && this.placeOf(area, corner);
			if (!place || (this.fills && corner === 'start')) {
				continue;
			}
			ctx.beginPath();
			if (this.fills) {
				ctx.roundRect(place.x - 11 * unit, place.y - 11 * unit, 22 * unit, 22 * unit, 6 * unit);
			} else {
				ctx.arc(place.x, place.y, 7 * unit, 0, 7);
			}
			ctx.fill();
			ctx.stroke();
			if (this.fills) {
				ctx.beginPath();
				[
					[-4, -4],
					[4, 4],
					[-1, 4],
					[4, 4],
					[4, -1],
				].forEach(([x, y]) => ctx.lineTo(place.x + x * unit, place.y + y * unit));
				ctx.stroke();
			}
		}
		const grip = this.grip;
		if (grip) {
			const [wide, high] = grip.axis === 'c' ? [6 * unit, 20 * unit] : [20 * unit, 6 * unit];
			ctx.beginPath();
			ctx.roundRect(grip.x - wide / 2, grip.y - high / 2, wide, high, 3 * unit);
			ctx.fill();
			ctx.stroke();
		}
	}
}
