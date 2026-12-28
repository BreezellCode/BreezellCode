import type { Canvas } from './canvas';
import { drawLabel, Label, labelOf, layLabel } from './data-labels';
import { drawErrorBars, Field } from './marks';
import { Group, isNumber, Series } from './model';
import { within } from './scale';
import { categoryTotals } from './statistics';

export function drawBars(canvas: Canvas, group: Group, field: Field): void {
	new BarGroup(canvas, group, field).draw();
}

/** Bars that stand or lie, beside each other or stacked. */
class BarGroup {
	private readonly width: number;
	/** The part of its width that a bar lies over the one before. */
	private readonly overlap: number;
	private readonly clusterWidth: number;
	/** How high each category is stacked by now, on both sides of zero. */
	private readonly positives = new Map<number, number>();
	private readonly negatives = new Map<number, number>();
	private readonly totals: number[] | undefined;
	/** 1 or -1: the way from the first series to the last. */
	private readonly direction: number;
	constructor(
		private readonly canvas: Canvas,
		private readonly group: Group,
		private readonly field: Field,
	) {
		const { categories } = field;
		const columns = group.stack ? 1 : group.series.length;
		this.overlap = group.stack ? 1 : group.overlap / 100;
		this.width = categories.band / (columns - (columns - 1) * this.overlap + group.gap / 100);
		this.clusterWidth = this.width * (columns - (columns - 1) * this.overlap);
		this.totals = group.stack === 'percent' ? categoryTotals(group) : undefined;
		this.direction = categories.axis.flip === categories.isUpright ? 1 : -1;
	}
	draw(): void {
		this.group.series.forEach((series, seriesIndex) => {
			series.vals?.list.forEach((value, index) => {
				if (isNumber(value)) {
					this.bar(series, seriesIndex, index, value);
				}
			});
		});
	}
	private bar(series: Series, seriesIndex: number, index: number, value: number): void {
		const { canvas, group, field, totals } = this;
		const middle = field.categories.at(index);
		if (!Number.isFinite(middle)) {
			return;
		}
		const shift = group.stack ? 0 : seriesIndex * this.width * (1 - this.overlap);
		const center = middle + this.direction * (-this.clusterWidth / 2 + shift + this.width / 2);
		const amount = totals ? value / (totals[index] || 1) : value;
		const stacked = amount < 0 ? this.negatives : this.positives;
		const from = group.stack ? (stacked.get(index) ?? 0) : field.crossing;
		const to = group.stack ? from + amount : amount;
		stacked.set(index, to);
		const start = field.values.at(within(field.values, from));
		const end = field.values.at(within(field.values, to));
		const drawnWidth = Math.max(this.width, 0.5);
		const drawnLength = Math.max(Math.abs(end - start), value ? 0.5 : 0);
		const fill = canvas.fillOf(group, series, index);
		const line = series.points.get(index)?.line ?? series.line;
		if (field.values.isUpright) {
			canvas.rect(center - drawnWidth / 2, Math.min(start, end), drawnWidth, drawnLength, fill, line);
			drawErrorBars(canvas, field, series, index, value, center, end);
		} else {
			canvas.rect(Math.min(start, end), center - drawnWidth / 2, drawnLength, drawnWidth, fill, line);
			drawErrorBars(canvas, field, series, index, value, end, center);
		}
		const label = labelOf(group, series, index);
		if (label) {
			field.drawLater.push(() => this.label(label, series, index, value, totals ? amount : undefined, center, start, end));
		}
	}
	/** The label of a bar that runs from `start` to `end`. */
	private label(
		label: Label,
		series: Series,
		index: number,
		value: number,
		share: number | undefined,
		center: number,
		start: number,
		end: number,
	): void {
		const { isUpright } = this.field.values;
		const laid = layLabel(this.canvas, label, series, index, value, share);
		const place = label.at ?? (this.group.stack ? 'ctr' : 'outEnd');
		const sign = Math.sign(end - start) || (isUpright ? -1 : 1);
		const half = (isUpright ? laid.height : laid.width) / 2 + 3;
		const position =
			place === 'ctr'
				? (start + end) / 2
				: place === 'inEnd'
					? end - sign * half
					: place === 'inBase'
						? start + sign * half
						: end + sign * half;
		drawLabel(this.canvas, laid, isUpright ? center : position, isUpright ? position : center);
	}
}
