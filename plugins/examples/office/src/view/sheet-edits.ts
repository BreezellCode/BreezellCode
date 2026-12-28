import type { Grid } from './sheet';
import type { Edge, LookPatch } from '../engine/styles';
import type { Area } from '../engine/formula';
import { areaName, isInside, isOneCell, MAX_ROWS, oneCell } from './sheet-areas';
import { ask } from './kit';
import { PLAIN_LOOK } from './sheet-data';
import type { SheetOp } from '../engine/ops';

export function setLook(grid: Grid, patch: LookPatch, edges?: Extract<SheetOp, { t: 'look' }>['edges']): void {
	const changes = Object.fromEntries(Object.entries(patch).map(([name, value]) => [name, value === false ? null : value])) as LookPatch;
	void grid.run({ t: 'look', s: grid.id, areas: grid.areas(), patch: changes, edges });
	grid.editor.cellField.focus();
}
/** The next cells that are selected take the look of these. */
export function setBrush(grid: Grid, area: Area | undefined, keep = false): void {
	grid.brush = area && { s: grid.id, area, keep };
	grid.buttons.brush?.classList.toggle('on', !!area);
	grid.painter.draw();
}
export function applyBrush(grid: Grid): void {
	const brush = grid.brush;
	if (!brush) {
		return;
	}
	const range = grid.range;
	const height = brush.area.r2 - brush.area.r1 + 1;
	const width = brush.area.c2 - brush.area.c1 + 1;
	const times = {
		r: Math.max(1, Math.floor(Math.min(range.r2 - range.r1 + 1, Math.max(1, grid.view.usedR)) / height)),
		c: Math.max(1, Math.floor(Math.min(range.c2 - range.c1 + 1, Math.max(1, grid.view.usedC)) / width)),
	};
	if (!brush.keep) {
		setBrush(grid, undefined);
	}
	void grid.run({ t: 'copy', from: brush.s, area: brush.area, s: grid.id, r: range.r1, c: range.c1, what: 'formats', times });
}
/** Puts the selected rows or columns into a group, or takes them out. */
export function group(grid: Grid, by: 1 | -1): void {
	const range = grid.range;
	const isCols = range.r1 === 0 && range.r2 >= MAX_ROWS - 1;
	void grid.run({
		t: 'group',
		s: grid.id,
		axis: isCols ? 'c' : 'r',
		from: isCols ? range.c1 : range.r1,
		to: isCols ? range.c2 : range.r2,
		by,
	});
}
/** Lines round the selected cells, or away with them. */
export function setBorders(grid: Grid, edges: NonNullable<Extract<SheetOp, { t: 'look' }>['edges']>, line?: Edge): void {
	void grid.run({ t: 'look', s: grid.id, areas: grid.areas(), patch: {}, edges, line: line ?? null });
}
export function clear(grid: Grid, what: 'values' | 'formats' | 'all' = 'values'): void {
	void grid.run({ t: 'clear', s: grid.id, areas: grid.areas(), what });
}
export function fillFrom(grid: Grid, down: boolean): void {
	const range = grid.range;
	if (isOneCell(range)) {
		const r = down ? range.r1 - 1 : range.r1;
		const c = down ? range.c1 : range.c1 - 1;
		if (r >= 0 && c >= 0) {
			void grid.run({ t: 'copy', from: grid.id, area: oneCell(r, c), s: grid.id, r: range.r1, c: range.c1 });
		}
		return;
	}
	void grid.run({
		t: 'fill',
		s: grid.id,
		from: down ? { ...range, r2: range.r1 } : { ...range, c2: range.c1 },
		to: range,
		copy: true,
	});
}
export function insertOrDelete(grid: Grid, on: boolean, axis?: 'r' | 'c'): void {
	const range = grid.range;
	const chosenAxis = axis ?? (range.r1 === 0 && range.r2 >= MAX_ROWS - 1 ? 'c' : 'r');
	const index = chosenAxis === 'r' ? range.r1 : range.c1;
	const count = (chosenAxis === 'r' ? range.r2 : range.c2) - index + 1;
	if (count > 100000) {
		return;
	}
	void grid.run({ t: on ? 'insert' : 'delete', s: grid.id, axis: chosenAxis, at: index, n: count });
}
export async function sort(grid: Grid, down: boolean, col = grid.active.c): Promise<void> {
	const filter = grid.view.filter;
	const found = filter && isInside(filter.area, grid.active.r, col) ? { area: filter.area, head: true } : await grid.findBlock();
	await grid.run({
		t: 'sort',
		s: grid.id,
		area: found.area,
		head: found.head,
		keys: [{ c: Math.min(found.area.c2, Math.max(found.area.c1, col)), down }],
	});
}
export function toggleFilter(grid: Grid): void {
	if (grid.view.filter) {
		void grid.run({ t: 'filter', s: grid.id });
		return;
	}
	void (async () => {
		const found = await grid.findBlock();
		await grid.run({ t: 'filter', s: grid.id, area: found.area });
	})();
}
export async function insertSum(grid: Grid): Promise<void> {
	const { r, c } = grid.active;
	const isNumber = async (rows: number, cols: number) => {
		const stats = await ask<{ n: number; nums: number }>('stats', { s: grid.id, areas: [oneCell(r + rows, c + cols)] });
		return stats.nums > 0;
	};
	let formula = '=SUM(';
	const edgeOf = async (text: string, row: number, col: number) =>
		ask<{ r: number; c: number }>('edge', { s: grid.id, r: row, c: col, text });
	if (r > 0 && (await isNumber(-1, 0))) {
		const top = r > 1 && (await isNumber(-2, 0)) ? (await edgeOf('up', r - 1, c)).r : r - 1;
		formula += areaName({ r1: top, c1: c, r2: r - 1, c2: c });
	} else if (c > 0 && (await isNumber(0, -1))) {
		const left = c > 1 && (await isNumber(0, -2)) ? (await edgeOf('left', r, c - 1)).c : c - 1;
		formula += areaName({ r1: r, c1: left, r2: r, c2: c - 1 });
	}
	await grid.editor.beginEdit(false, `${formula})`);
	const { editField } = grid.editor;
	editField.setSelectionRange(5, editField.value.length - 1);
}
export async function fitSize(grid: Grid, axis: 'r' | 'c', index: number): Promise<void> {
	if (axis === 'r') {
		void grid.run({ t: 'size', s: grid.id, axis, from: index, to: index, px: null });
		return;
	}
	const texts = await ask<[string, number][]>('longest', { s: grid.id, c: index });
	const width = texts.reduce(
		(widest, [text, look]) => Math.max(widest, grid.measure.textWidth(grid.measure.font(grid.looks[look] ?? PLAIN_LOOK), text)),
		0,
	);
	void grid.run({ t: 'size', s: grid.id, axis, from: index, to: index, px: width ? Math.min(600, Math.ceil(width + 10)) : null });
}
