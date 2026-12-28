import type { ChartChange } from '../charts/edit';
import { Problem } from '../core/problem';
import type { ParaEdit, LetterLook } from './edit';
import type { Grid } from './graphs';
import { Fill, Ink, pictureKindOf as pictureKind, LineSet, pictureSizeOf } from './parts';

/* What the agent writes into the fields of an edit, read and checked. Lengths are points there and pixels here. */

export type Input = Record<string, unknown>;
export function bad(why: string): never {
	throw new Problem('badEdit', why);
}

export const POINTS_PER_PIXEL = 0.75;
export const isGiven = (value: unknown): boolean => value !== undefined && value !== null;
export const numberIn = (edit: Input, key: string): number | undefined =>
	!isGiven(edit[key]) ? undefined : Number.isFinite(Number(edit[key])) ? Number(edit[key]) : bad(`${key} is a number`);
export const pixelsIn = (edit: Input, key: string, otherwise: number): number => {
	const points = numberIn(edit, key);
	return points === undefined ? otherwise : points / POINTS_PER_PIXEL;
};
export const inkOf = (value: unknown): Ink => {
	const text = String(value).trim();
	return /^#?[0-9a-f]{6}$/i.test(text)
		? `#${text.replace('#', '').toLowerCase()}`
		: /^(accent[1-6]|tx[12]|bg[12])([+-]\d{1,2})?$/.test(text)
			? text
			: bad(
					`"${text}" is no color: write #rrggbb, or a theme color such as accent1, tx1, bg2, accent1+40 (lighter) or accent1-25 (darker)`,
				);
};
export const oneOf = <T extends string>(value: unknown, list: readonly T[], what: string): T =>
	list.includes(value as T) ? (value as T) : bad(`${what} is one of ${list.join(', ')}`);
export const pictureIn = (edit: Input): { bytes: Uint8Array; kind: string; w: number; h: number } => {
	const bytes = edit.bytes instanceof Uint8Array ? edit.bytes : bad('file is missing: the path of a png, jpg or gif');
	const kind = pictureKind(bytes) ?? bad('only png, jpg, gif and bmp pictures can go on a slide');
	const size = pictureSizeOf(bytes) ?? bad('this picture cannot be read');
	return { bytes, kind, ...size };
};
export const fillOf = (value: unknown): Fill => {
	const text = String(value).trim();
	if (text === 'none') {
		return null;
	}
	const colors = text.split(',').map(color => inkOf(color));
	return colors.length > 1 ? { g: colors, a: 90 } : colors[0];
};
const DASHES: Record<string, string> = { solid: 'solid', dash: 'dash', dot: 'sysDot', dash_dot: 'dashDot', long_dash: 'lgDash' };
export const lineOf = (edit: Input): LineSet | null | undefined => {
	if (edit.line_color === 'none') {
		return null;
	}
	const line: LineSet = {
		...(isGiven(edit.line_color) ? { c: inkOf(edit.line_color) } : {}),
		...(isGiven(edit.line_width) ? { w: numberIn(edit, 'line_width') } : {}),
		...(isGiven(edit.line_dash) ? { dash: DASHES[oneOf(edit.line_dash, Object.keys(DASHES), 'line_dash')] } : {}),
		...(isGiven(edit.arrow_start) ? { head: edit.arrow_start ? 'triangle' : 'none' } : {}),
		...(isGiven(edit.arrow_end) ? { tail: edit.arrow_end ? 'triangle' : 'none' } : {}),
	};
	return Object.keys(line).length ? line : undefined;
};
const SHAPE_KINDS: Record<string, string> = {
	rectangle: 'rect',
	rounded_rectangle: 'roundRect',
	oval: 'ellipse',
	circle: 'ellipse',
	arrow_right: 'rightArrow',
	arrow_left: 'leftArrow',
	arrow_up: 'upArrow',
	arrow_down: 'downArrow',
	star: 'star5',
	line: 'line',
	arrow: 'straightConnector1',
	elbow: 'bentConnector3',
	curve: 'curvedConnector3',
	callout: 'wedgeRoundRectCallout',
};
/** Shapes that run from one point to another. */
export const LINE_SHAPES = /^(line|\w+Connector\d)$/;
export const shapeKindOf = (value: unknown): string => {
	const text = String(value ?? '').trim();
	return SHAPE_KINDS[text] ?? (/^[A-Za-z][A-Za-z0-9]{2,40}$/.test(text) ? text : bad('kind is the name of a shape'));
};
const TABLE_STYLES: Record<string, string> = {
	accent1: '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}',
	accent2: '{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}',
	accent3: '{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}',
	accent4: '{00A15C55-8517-42AA-B614-E9B94910E393}',
	accent5: '{7DF18680-E054-41AD-8BC1-D1AEF772440D}',
	accent6: '{93296810-A885-4BE3-A3E7-6D5BEEA58F35}',
	grid: '{5940675A-B579-460E-94D1-54222C63F5DA}',
	plain: '{2D5ABB26-0587-4C30-8999-92F81FD0307C}',
};
export const tableStyleOf = (value: unknown): string => TABLE_STYLES[oneOf(value, Object.keys(TABLE_STYLES), 'style')];
/** The kinds of charts by the names the agent uses. */
export const CHART_WAYS: Record<string, NonNullable<ChartChange['way']>> = {
	column: { kind: 'bar' },
	stacked_column: { kind: 'bar', stack: 'stacked' },
	bar: { kind: 'bar', flat: true },
	line: { kind: 'line', marks: true },
	area: { kind: 'area' },
	pie: { kind: 'pie' },
	doughnut: { kind: 'doughnut' },
	scatter: { kind: 'scatter', marks: true },
	radar: { kind: 'radar', marks: true },
};
export const rowsOf = (value: unknown): Grid =>
	Array.isArray(value) && value.length && value.every(row => Array.isArray(row))
		? (value as unknown[][]).map(row =>
				row.map(value => (typeof value === 'number' ? value : value === null || value === undefined ? null : String(value))),
			)
		: bad('data is a list of rows, each a list of values');
/** The place of a table's cell, given as `row,column` and counted from 1. */
export function cellAt(value: unknown): [row: number, col: number] {
	const match = /^\s*(\d+)\s*,\s*(\d+)\s*$/.exec(String(value)) ?? bad('cell is row,column, counted from 1');
	return [+match[1] - 1, +match[2] - 1];
}
/** The letters and paragraphs of `format`. */
export function looksIn(edit: Input): { letters: LetterLook; para: Partial<ParaEdit> } {
	const letters: LetterLook = {};
	const para: Partial<ParaEdit> = {};
	for (const [key, letter] of [
		['bold', 'b'],
		['italic', 'i'],
		['underline', 'u'],
		['strike', 'x'],
	] as const) {
		if (typeof edit[key] === 'boolean') {
			letters[letter] = edit[key];
		}
	}
	if (isGiven(edit.size)) {
		letters.s = numberIn(edit, 'size') || bad('size is a number of points');
	}
	if (isGiven(edit.color)) {
		letters.c = inkOf(edit.color);
	}
	if (isGiven(edit.font)) {
		letters.f = String(edit.font);
	}
	if (isGiven(edit.highlight)) {
		letters.hl = edit.highlight === 'none' ? null : inkOf(edit.highlight);
	}
	if (isGiven(edit.align)) {
		para.al = oneOf(edit.align, ['left', 'center', 'right', 'justify'], 'align');
	}
	if (isGiven(edit.bullets)) {
		para.bu = { none: '', bullet: '•', number: '#arabicPeriod' }[oneOf(edit.bullets, ['none', 'bullet', 'number'], 'bullets')];
	}
	if (isGiven(edit.line_spacing)) {
		para.ls = numberIn(edit, 'line_spacing');
	}
	if (isGiven(edit.space_before)) {
		para.sb = numberIn(edit, 'space_before');
	}
	if (isGiven(edit.space_after)) {
		para.sa = numberIn(edit, 'space_after');
	}
	return { letters, para };
}
