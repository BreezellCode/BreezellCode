import type { Box, Canvas } from './canvas';
import { isNumber, Series } from './model';
import type { Scale } from './scale';
import { errorSpread } from './statistics';

/** What the marks of a group are drawn on. */
export interface Field {
	/** The scale of its categories; of points: the one along the plot. */ categories: Scale;
	values: Scale;
	/** The value at which the axis of categories stands. */ crossing: number;
	plot: Box;
	/** What has to lie over the marks of all groups. */ drawLater: (() => void)[];
}

/** The error bars of one point that stands at x and y. */
export function drawErrorBars(canvas: Canvas, field: Field, series: Series, index: number, value: number, x: number, y: number): void {
	for (const errorBar of series.errors) {
		const along = errorBar.along === 'x' && field.categories.axis.kind === 'val' ? field.categories : field.values;
		const place = series.cats?.list[index];
		const base = along === field.categories && isNumber(place) ? place : value;
		const [plus, minus] = errorSpread(errorBar, series, index, base);
		const upper = along.at(base + plus);
		const lower = along.at(base - minus);
		const caps = errorBar.hasCaps ? [plus && upper, minus && lower].filter(end => end) : [];
		const line = errorBar.line ?? { c: canvas.ink, w: 1 };
		if (along.isUpright) {
			canvas.line(x, upper, x, lower, line);
			caps.forEach(end => canvas.line(x - 4, end, x + 4, end, line));
		} else {
			canvas.line(upper, y, lower, y, line);
			caps.forEach(end => canvas.line(end, y - 4, end, y + 4, line));
		}
	}
}
