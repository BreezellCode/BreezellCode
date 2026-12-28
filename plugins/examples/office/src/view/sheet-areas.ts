import type { Area } from '../engine/formula';
import type { Grid } from './sheet';
import { onPhone } from './touch';

export const MAX_ROWS = 1048576;
export const MAX_COLS = 16384;
export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}
/** What is under the mouse. */
export interface Place {
	r: number;
	c: number;
	head?: 'r' | 'c' | 'all';
}
/** A place of the screen, as an event of the mouse has it. */
export type Spot = Pick<MouseEvent, 'clientX' | 'clientY'>;
/** The height of the row of letters. */
export const HEAD_HEIGHT = onPhone() ? 30 : 21;
/** The room for one level of the marks of groups. */
export const GROUP_GAP = onPhone() ? 28 : 13;

export const colLetters = (col: number): string =>
	(col >= 26 ? colLetters(Math.floor(col / 26) - 1) : '') + String.fromCharCode(65 + (col % 26));
export const cellName = (r: number, c: number) => colLetters(c) + (r + 1);
export const areaName = (area: Area) =>
	area.r1 === 0 && area.r2 >= MAX_ROWS - 1
		? `${colLetters(area.c1)}:${colLetters(area.c2)}`
		: area.c1 === 0 && area.c2 >= MAX_COLS - 1
			? `${area.r1 + 1}:${area.r2 + 1}`
			: area.r1 === area.r2 && area.c1 === area.c2
				? cellName(area.r1, area.c1)
				: `${cellName(area.r1, area.c1)}:${cellName(area.r2, area.c2)}`;
export const isInside = (area: Area, r: number, c: number) => r >= area.r1 && r <= area.r2 && c >= area.c1 && c <= area.c2;
export const overlap = (first: Area, second: Area) =>
	first.r1 <= second.r2 && first.r2 >= second.r1 && first.c1 <= second.c2 && first.c2 >= second.c1;
export const oneCell = (r: number, c: number): Area => ({ r1: r, c1: c, r2: r, c2: c });
export const isOneCell = (area: Area) => area.r1 === area.r2 && area.c1 === area.c2;
/** The cells a text of several areas names, with spaces or commas between them. */
export function parseAreas(grid: Grid, text: string): Area[] | undefined {
	const areas = text
		.split(/[\s,;]+/)
		.filter(Boolean)
		.map(part => grid.parseArea(part)?.area);
	return areas.length && areas.every(Boolean) ? (areas as Area[]) : undefined;
}
