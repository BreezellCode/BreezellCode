import { Canvas, rounded } from './canvas';
import { drawLabel, labelOf, layLabel } from './data-labels';
import type { Field } from './marks';
import { Group, isNumber } from './model';

/** Circles whose areas are as their sizes. */
export function drawBubbles(canvas: Canvas, group: Group, field: Field): void {
	const { plot } = field;
	const largest = Math.max(1e-12, ...group.series.flatMap(series => series.sizes?.list.filter(isNumber) ?? []));
	const maxRadius = (Math.min(plot.r - plot.l, plot.b - plot.t) * 0.125 * group.scale) / 100;
	for (const series of group.series) {
		series.vals?.list.forEach((value, index) => {
			const place = series.cats?.list.some(isNumber) ? series.cats.list[index] : index + 1;
			const size = series.sizes?.list[index] ?? 1;
			if (!isNumber(value) || !isNumber(place) || !isNumber(size) || size <= 0) {
				return;
			}
			const x = field.categories.at(place);
			const y = field.values.at(value);
			const radius = maxRadius * Math.sqrt(size / largest);
			canvas.put(
				`<circle cx="${rounded(x)}" cy="${rounded(y)}" r="${rounded(radius)}" fill="${canvas.paint(canvas.fillOf(group, series, index))}"${series.fill === undefined ? ' fill-opacity="0.75"' : ''}${canvas.pen(series.line)}/>`,
			);
			const label = labelOf(group, series, index);
			if (label) {
				field.drawLater.push(() => {
					const laid = layLabel(canvas, label, series, index, value);
					drawLabel(canvas, laid, x + (label.at === 'ctr' ? 0 : radius + laid.width / 2 + 4), y);
				});
			}
		});
	}
}
