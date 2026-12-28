import type { Canvas, LetterLook } from './canvas';
import { textWidth } from './measure';
import { Group, Labels, nameOf, Series, Spot } from './model';

export type Label = Labels & { text?: string; moved?: Spot };
/** A label with its text in lines and what they measure. */
export interface LaidLabel {
	label: Label;
	lines: string[];
	font: LetterLook;
	width: number;
	height: number;
}

/** The label of a point, if it has one. */
export function labelOf(group: Group, series: Series, index: number): Label | undefined {
	const shared = series.labels ?? group.labels;
	const own = shared?.each.get(index);
	if (own === null || !shared) {
		return undefined;
	}
	const label: Label = own ? { ...own, cells: shared.cells, font: { ...shared.font, ...own.font } } : shared;
	return label.showsValue ||
		label.showsPercent ||
		label.showsCategory ||
		label.showsSeries ||
		label.showsSize ||
		label.cells ||
		label.text
		? label
		: undefined;
}
/** `share`: the part of the whole, where there is one. */
function labelText(canvas: Canvas, label: Label, series: Series, index: number, value: number, share?: number): string[] {
	if (label.text) {
		return label.text.split('\n');
	}
	const separator = label.separator ?? ', ';
	const parts = [
		label.cells?.[index],
		label.showsSeries && nameOf(series),
		label.showsCategory && canvas.categoryText(series.cats, index),
		label.showsValue && canvas.valueText(value, label.format ?? series.vals?.format ?? 'General'),
		label.showsSize && canvas.valueText(series.sizes?.list[index] ?? null, label.format ?? series.sizes?.format ?? 'General'),
		label.showsPercent && share !== undefined && canvas.valueText(share, label.format && /%/.test(label.format) ? label.format : '0%'),
	].filter((part): part is string => !!part);
	return parts.join(separator).split('\n');
}
export function layLabel(canvas: Canvas, label: Label, series: Series, index: number, value: number, share?: number): LaidLabel {
	const font = canvas.font(label.font);
	const lines = labelText(canvas, label, series, index, value, share);
	return {
		label,
		lines,
		font,
		width: Math.max(...lines.map(line => textWidth(line, font.size, font.bold))),
		height: lines.length * font.size * 1.2,
	};
}
/** Draws a label with its middle here, or where it was moved from here. */
export function drawLabel(canvas: Canvas, { label, lines, font, width, height }: LaidLabel, x: number, y: number): void {
	if (label.moved) {
		[x, y] = canvas.spot({ ...label.moved, isOffset: true }, width, height, x, y);
	}
	if (label.fill || label.line) {
		canvas.rect(x - width / 2 - 3, y - height / 2 - 1, width + 6, height + 2, label.fill, label.line);
	}
	canvas.lines(lines, x, y, font);
}
