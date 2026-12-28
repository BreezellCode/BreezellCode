import { Canvas, Point, rounded } from './canvas';
import type { Field } from './marks';
import { isNumber, Series, Trend } from './model';
import { fitPolynomial } from './statistics';

/** The line that shows where the values of a series are going. */
export function drawTrend(canvas: Canvas, { categories, values }: Field, series: Series, trend: Trend, isXY: boolean): void {
	const hasNumbers = isXY && !!series.cats?.list.some(isNumber);
	const points = (series.vals?.list ?? []).flatMap((value, index): Point[] => {
		const place = hasNumbers ? series.cats!.list[index] : index + 1;
		return isNumber(value) && isNumber(place) ? [[place, value]] : [];
	});
	if (points.length < 2) {
		return;
	}
	const trendPoints = trend.type === 'movingAvg' ? movingAverage(points, trend.period) : fittedLine(points, trend);
	if (!trendPoints) {
		return;
	}
	const path = trendPoints.map(([place, value], index) => {
		const along = categories.at(isXY ? place : place - 1);
		const across = values.at(value);
		return `${index ? 'L' : 'M'}${rounded(values.isUpright ? along : across)} ${rounded(values.isUpright ? across : along)}`;
	});
	const line = trend.line ?? { c: canvas.color(series), w: 1.5, dash: '4 3' };
	canvas.put(`<path d="${path.join('')}" fill="none"${canvas.pen(line)}/>`);
}

const movingAverage = (points: Point[], period: number): Point[] =>
	points.flatMap((point, index): Point[] =>
		index + 1 < period
			? []
			: [[point[0], points.slice(index + 1 - period, index + 1).reduce((sum, [, value]) => sum + value, 0) / period]],
	);

/** A polynomial through the points, or through their logarithms. */
function fittedLine(points: Point[], trend: Trend): Point[] | undefined {
	const logX = trend.type === 'log' || trend.type === 'power';
	const logY = trend.type === 'exp' || trend.type === 'power';
	const samples = points
		.filter(point => (!logX || point[0] > 0) && (!logY || point[1] > 0))
		.map(([x, y]): Point => [logX ? Math.log(x) : x, logY ? Math.log(y) : y]);
	const factors = fitPolynomial(samples, trend.type === 'poly' ? Math.min(6, trend.order) : 1);
	if (!factors) {
		return undefined;
	}
	const xs = points.map(point => point[0]);
	const from = Math.min(...xs) - trend.back;
	const to = Math.max(...xs) + trend.forward;
	const steps = trend.type === 'linear' ? 1 : 60;
	return Array.from({ length: steps + 1 }, (_, index): Point => {
		const x = from + ((to - from) * index) / steps;
		const input = logX ? Math.log(Math.max(1e-9, x)) : x;
		const y = factors.reduceRight((sum, factor) => sum * input + factor, 0);
		return [x, logY ? Math.exp(y) : y];
	});
}
