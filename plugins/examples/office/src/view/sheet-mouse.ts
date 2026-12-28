import type { Grid } from './sheet';
import { GROUP_GAP, isInside, MAX_COLS, MAX_ROWS, oneCell, Place, Spot } from './sheet-areas';
import { isOnListButton, openList } from './sheet-list';
import { ask, el, hasMainKey } from './kit';
import { HAS_LINK } from './sheet-data';
import type { Area } from '../engine/formula';
import { openFilter } from './sheet-filter';
import { contextMenu, openLink } from './sheet-menu';
import { followMouse } from './drag';
import { applyBrush, fitSize } from './sheet-edits';
import type { SheetOp } from '../engine/ops';

export type Border = { axis: 'r' | 'c'; i: number };

export function listenToMouse(grid: Grid): void {
	const canvas = grid.painter.canvas;
	canvas.addEventListener('mousemove', event => hover(grid, event));
	canvas.addEventListener('mousedown', event => press(grid, event));
	canvas.addEventListener('dblclick', event => doubleClick(grid, event));
	canvas.addEventListener('contextmenu', event => openContextMenu(grid, event));
}
function hover(grid: Grid, event: MouseEvent): void {
	if (event.buttons) {
		return;
	}
	if (groupEditAt(grid, event) || isOnListButton(grid, event)) {
		grid.painter.canvas.style.cursor = 'pointer';
		return;
	}
	const border = borderAt(grid, event);
	const place = grid.cellAt(event.clientX, event.clientY);
	const point = grid.view.things.length ? grid.sheetPoint(event) : undefined;
	grid.painter.canvas.style.cursor =
		(point && grid.things.cursorAt(...point)) ||
		(border ? (border.axis === 'c' ? 'col-resize' : 'row-resize') : '') ||
		(place.head
			? 'default'
			: isOnHandle(grid, event)
				? 'crosshair'
				: isOnFilterButton(grid, event, place)
					? 'pointer'
					: hasMainKey(event) && grid.cell(place.r, place.c)?.flags! & HAS_LINK
						? 'pointer'
						: 'cell');
}
export function press(grid: Grid, event: MouseEvent): void {
	const place = grid.cellAt(event.clientX, event.clientY);
	if (event.button === 2) {
		return;
	}
	event.preventDefault();
	if (grid.fingers?.press(event)) {
		return;
	}
	const fold = groupEditAt(grid, event);
	if (fold) {
		void grid.run(fold);
		return;
	}
	if (!grid.editor.edit && isOnListButton(grid, event)) {
		void openList(grid);
		return;
	}
	const border = borderAt(grid, event);
	const point = grid.sheetPoint(event);
	if (!grid.editor.isPointing() && !grid.side.waitingField && point && grid.things.press(...point, event)) {
		if (grid.editor.edit) {
			void grid.editor.commit();
		}
		grid.focus();
		return;
	}
	if (!point) {
		grid.things.choose(undefined);
	}
	if (grid.editor.edit) {
		if (grid.editor.isPointing() && !border) {
			pointAt(grid, place);
			return;
		}
		void grid.editor.commit();
	}
	grid.editor.cellField.focus({ preventScroll: true });
	grid.tabCol = undefined;
	if (border && !grid.file.readonly) {
		resizeLine(grid, border, event);
		return;
	}
	if (place.head) {
		selectLines(grid, place, event);
		return;
	}
	if (isOnHandle(grid, event)) {
		dragHandle(grid, event);
		return;
	}
	if (isOnFilterButton(grid, event, place)) {
		openFilter(grid, place.r, place.c);
		return;
	}
	if (hasMainKey(event) && grid.cell(place.r, place.c)?.flags! & HAS_LINK) {
		void ask<{ link?: string }>('input', { s: grid.id, r: place.r, c: place.c }).then(info => {
			if (info.link) {
				openLink(grid, info.link);
			}
		});
		return;
	}
	selectCells(grid, place, event);
}
/** While a formula is typed, a press on cells writes them into it. */
function pointAt(grid: Grid, place: Place): void {
	if (place.head) {
		const area =
			place.head === 'c'
				? { r1: 0, c1: place.c, r2: MAX_ROWS - 1, c2: place.c }
				: { r1: place.r, c1: 0, r2: place.r, c2: MAX_COLS - 1 };
		grid.editor.writeReference(area);
		return;
	}
	grid.editor.writeReference(oneCell(place.r, place.c));
	drag(grid, now =>
		grid.editor.writeReference({
			r1: Math.min(place.r, now.r),
			c1: Math.min(place.c, now.c),
			r2: Math.max(place.r, now.r),
			c2: Math.max(place.c, now.c),
		}),
	);
}
/** A border of a heading is dragged; with whole columns or rows selected, all of them get the size. */
function resizeLine(grid: Grid, border: Border, event: MouseEvent): void {
	const track = border.axis === 'c' ? grid.cols : grid.rows;
	const before = track.size(border.i);
	const from = border.axis === 'c' ? event.clientX : event.clientY;
	let size = before;
	let hasMoved = false;
	const guide = el('div', {
		style: `position:absolute;z-index:9;pointer-events:none;background:${grid.painter.palette.accent};${border.axis === 'c' ? 'top:0;bottom:0;width:1px' : 'left:0;right:0;height:1px'}`,
	});
	grid.stage.append(guide);
	const placeGuide = () => {
		const origin = border.axis === 'c' ? grid.x(border.i) : grid.y(border.i);
		guide.style[border.axis === 'c' ? 'left' : 'top'] = `${(origin + size) * grid.zoom}px`;
	};
	placeGuide();
	followMouse(
		move => {
			hasMoved = true;
			size = Math.max(0, Math.round(before + ((border.axis === 'c' ? move.clientX : move.clientY) - from) / grid.zoom));
			placeGuide();
		},
		() => {
			guide.remove();
			if (!hasMoved || size === before) {
				return;
			}
			const range = grid.range;
			const isWholeRange =
				border.axis === 'c'
					? range.r1 === 0 && range.r2 >= MAX_ROWS - 1 && border.i >= range.c1 && border.i <= range.c2
					: range.c1 === 0 && range.c2 >= MAX_COLS - 1 && border.i >= range.r1 && border.i <= range.r2;
			void grid.run({
				t: 'size',
				s: grid.id,
				axis: border.axis,
				from: isWholeRange ? (border.axis === 'c' ? range.c1 : range.r1) : border.i,
				to: isWholeRange ? (border.axis === 'c' ? range.c2 : range.r2) : border.i,
				...(size < 3 ? { hidden: true } : { px: size, hidden: false }),
			});
		},
	);
}
/** A press on the headings selects whole columns or rows. */
function selectLines(grid: Grid, place: Place, event: MouseEvent): void {
	const isCols = place.head === 'c';
	const isAll = place.head === 'all';
	const linesArea = (first: number, last: number): Area =>
		isAll
			? { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }
			: isCols
				? { r1: 0, c1: Math.min(first, last), r2: MAX_ROWS - 1, c2: Math.max(first, last) }
				: { r1: Math.min(first, last), c1: 0, r2: Math.max(first, last), c2: MAX_COLS - 1 };
	const frozen = grid.frozen;
	const from = event.shiftKey ? (isCols ? grid.anchor.c : grid.anchor.r) : isCols ? place.c : place.r;
	const firstSeen = {
		r: isCols ? grid.rows.find(grid.scrollY + grid.rows.start(frozen.r)) : from,
		c: isCols ? from : grid.cols.find(grid.scrollX + grid.cols.start(frozen.c)),
	};
	grid.select(
		linesArea(from, isCols ? place.c : place.r),
		isAll
			? { r: 0, c: 0 }
			: event.shiftKey
				? grid.active
				: isCols
					? { r: frozen.r ? 0 : firstSeen.r, c: from }
					: { r: from, c: frozen.c ? 0 : firstSeen.c },
		hasMainKey(event),
	);
	if (!isAll) {
		drag(
			grid,
			now => {
				grid.ranges[grid.ranges.length - 1] = linesArea(from, isCols ? now.c : now.r);
				grid.afterSelection();
				grid.painter.draw();
			},
			() => applyBrush(grid),
		);
	}
}
/** The corner of the selection is dragged to fill the cells beside it. */
function dragHandle(grid: Grid, event: MouseEvent): void {
	const range = { ...grid.range };
	let target = range;
	drag(
		grid,
		now => {
			const rowsOut = now.r > range.r2 ? now.r - range.r2 : now.r < range.r1 ? range.r1 - now.r : 0;
			const colsOut = now.c > range.c2 ? now.c - range.c2 : now.c < range.c1 ? range.c1 - now.c : 0;
			target =
				!colsOut && !rowsOut
					? range
					: rowsOut * grid.view.baseH >= colsOut * grid.view.baseW
						? { ...range, r1: Math.min(range.r1, now.r), r2: Math.max(range.r2, now.r) }
						: { ...range, c1: Math.min(range.c1, now.c), c2: Math.max(range.c2, now.c) };
			grid.ranges = [target];
			grid.painter.draw();
		},
		() => {
			grid.ranges = [range];
			grid.fingers?.setFills(false);
			if (target !== range) {
				void grid.run({ t: 'fill', s: grid.id, from: range, to: target, copy: hasMainKey(event) }).then(() => grid.select(target));
			}
		},
		grid.fingers?.inset(event),
	);
}
function selectCells(grid: Grid, place: Place, event: MouseEvent): void {
	if (event.shiftKey) {
		grid.extendSelection(place.r, place.c);
	} else {
		grid.select(oneCell(place.r, place.c), undefined, hasMainKey(event));
	}
	let last = place;
	drag(
		grid,
		now => {
			if (now.r !== last.r || now.c !== last.c) {
				last = now;
				grid.extendSelection(now.r, now.c);
			}
		},
		() => applyBrush(grid),
	);
}
export function doubleClick(grid: Grid, event: Spot): void {
	const point = grid.sheetPoint(event);
	if (point && grid.things.doubleClick(...point)) {
		return;
	}
	const border = borderAt(grid, event);
	const place = grid.cellAt(event.clientX, event.clientY);
	if (border) {
		void fitSize(grid, border.axis, border.i);
	} else if (isOnHandle(grid, event)) {
		void fillDown(grid);
	} else if (!place.head && !isOnFilterButton(grid, event, place)) {
		void grid.editor.beginEdit(false);
	}
}
function openContextMenu(grid: Grid, event: MouseEvent): void {
	event.preventDefault();
	const hold = grid.fingers?.holdAt(event);
	grid.fingers?.letGo();
	const point = grid.sheetPoint(event);
	if (point && grid.things.press(...point, event)) {
		grid.things.contextMenu({ x: event.clientX, y: event.clientY });
		return;
	}
	const place = grid.cellAt(event.clientX, event.clientY);
	if (hold) {
		/* a finger at the corner of small cells means them, not their neighbour */
		contextMenu(grid, { x: event.clientX, y: event.clientY });
		return;
	}
	if (place.head === 'c') {
		if (!grid.ranges.some(area => area.r1 === 0 && area.r2 >= MAX_ROWS - 1 && place.c >= area.c1 && place.c <= area.c2)) {
			grid.select({ r1: 0, c1: place.c, r2: MAX_ROWS - 1, c2: place.c });
		}
	} else if (place.head === 'r') {
		if (!grid.ranges.some(area => area.c1 === 0 && area.c2 >= MAX_COLS - 1 && place.r >= area.r1 && place.r <= area.r2)) {
			grid.select({ r1: place.r, c1: 0, r2: place.r, c2: MAX_COLS - 1 });
		}
	} else if (!grid.ranges.some(area => isInside(area, place.r, place.c))) {
		grid.select(oneCell(place.r, place.c));
	}
	contextMenu(grid, { x: event.clientX, y: event.clientY }, place.head);
}
/** The line between two columns or rows under the mouse: the one before it is the one that is resized. */
function borderAt(grid: Grid, event: Spot): Border | undefined {
	if (grid.fingers) {
		return grid.fingers.borderAt(event);
	}
	const place = grid.cellAt(event.clientX, event.clientY);
	const { x, y } = grid.stagePoint(event);
	if (place.head === 'c') {
		const left = grid.x(place.c);
		if (x - left < 4 && place.c > 0) {
			let c = place.c - 1;
			while (c > 0 && !grid.cols.size(c)) {
				c--;
			}
			return { axis: 'c', i: c };
		}
		if (left + grid.cols.size(place.c) - x < 5) {
			return { axis: 'c', i: place.c };
		}
	}
	if (place.head === 'r') {
		const top = grid.y(place.r);
		if (y - top < 3 && place.r > 0) {
			let r = place.r - 1;
			while (r > 0 && !grid.rows.size(r)) {
				r--;
			}
			return { axis: 'r', i: r };
		}
		if (top + grid.rows.size(place.r) - y < 4) {
			return { axis: 'r', i: place.r };
		}
	}
	return undefined;
}
/** Whether the mouse is on the corner of the selection that fills. */
function isOnHandle(grid: Grid, event: Spot): boolean {
	if (grid.fingers) {
		return grid.fingers.holdAt(event) === 'fill';
	}
	const range = grid.range;
	if (range.r2 >= MAX_ROWS - 1 || range.c2 >= MAX_COLS - 1 || grid.file.readonly || grid.editor.edit) {
		return false;
	}
	const box = grid.boxOf(range);
	const { x, y } = grid.stagePoint(event);
	return Math.abs(x - box.x - box.w) < 6 && Math.abs(y - box.y - box.h) < 6;
}
/** Follows the mouse over the cells until it is let go; past the edge the sheet scrolls on. `inset`: from the mouse to what it holds. */
export function drag(grid: Grid, onMove: (place: Place) => void, onDone?: () => void, inset = { x: 0, y: 0 }): void {
	let x = 0;
	let y = 0;
	let frame = 0;
	/* a finger cannot go past the edge of the screen */
	const edge = grid.fingers ? 26 : 16;
	const follow = () => {
		const stage = grid.stage.getBoundingClientRect();
		const overshoot = (value: number, low: number, high: number) =>
			value < low ? Math.max(-40, (value - low) / 2) : value > high ? Math.min(40, (value - high) / 2) : 0;
		const scrollX = overshoot(x, stage.left + grid.headWidth * grid.zoom, stage.right - edge);
		const scrollY = overshoot(y, stage.top + grid.headHeight * grid.zoom, stage.bottom - edge);
		if (scrollX || scrollY) {
			grid.scroll.scrollBy(scrollX, scrollY / grid.factor);
		}
		const place = grid.cellAt(
			Math.min(stage.right - 16, Math.max(stage.left + grid.headWidth * grid.zoom + 1, x)),
			Math.min(stage.bottom - 16, Math.max(stage.top + grid.headHeight * grid.zoom + 1, y)),
		);
		onMove(place);
		frame = scrollX || scrollY ? requestAnimationFrame(follow) : 0;
	};
	followMouse(
		event => {
			x = event.clientX + inset.x;
			y = event.clientY + inset.y;
			if (!frame) {
				follow();
			}
		},
		() => {
			cancelAnimationFrame(frame);
			onDone?.();
		},
	);
}
/** A double click on the fill handle fills down as far as the neighbours go. */
async function fillDown(grid: Grid): Promise<void> {
	const range = grid.range;
	const side = range.c1 > 0 ? range.c1 - 1 : range.c2 + 1;
	const found = await ask<{ area: Area }>('region', { s: grid.id, r: range.r2, c: side });
	if (found.area.r2 > range.r2) {
		const target = { ...range, r2: found.area.r2 };
		await grid.run({ t: 'fill', s: grid.id, from: range, to: target });
		grid.select(target);
	}
}
export function isOnFilterButton(grid: Grid, event: Spot, place: Place): boolean {
	const filter = grid.view.filter;
	if (!filter || place.head || place.r !== filter.area.r1 || place.c < filter.area.c1 || place.c > filter.area.c2) {
		return false;
	}
	const point = grid.stagePoint(event);
	const x = point.x - grid.x(place.c) - grid.cols.size(place.c);
	const y = point.y - grid.y(place.r) - grid.rows.size(place.r);
	const reach = grid.fingers ? Math.max(18, Math.min(40 / grid.zoom, grid.cols.size(place.c) / 2)) : 18;
	return x > -reach && y > -reach;
}
/** What a press on the marks of groups does. */
function groupEditAt(grid: Grid, event: MouseEvent): SheetOp | undefined {
	const { x, y } = grid.stagePoint(event);
	const isRow = x < grid.rowGroupsWidth;
	if ((!isRow && y >= grid.colGroupsHeight) || grid.isReadonly) {
		return undefined;
	}
	const axis = isRow ? 'r' : 'c';
	const level = Math.floor((isRow ? x : y) / GROUP_GAP) + 1;
	if (isRow ? y < grid.headHeight : x < grid.headWidth) {
		return { t: 'level', s: grid.id, axis, level };
	}
	const place = grid.cellAt(event.clientX, event.clientY);
	const index = isRow ? place.r : place.c;
	const groups = grid.view.groups![axis];
	const buttonOf = (group: number[]) => (grid.view.above ? group[0] - 1 : group[1] + 1);
	const hit =
		groups.find(group => group[2] === level && buttonOf(group) === index) ??
		groups.find(group => group[2] === level && index >= group[0] && index <= group[1]);
	return hit && { t: 'fold', s: grid.id, axis, at: buttonOf(hit), open: !!hit[3] };
}
