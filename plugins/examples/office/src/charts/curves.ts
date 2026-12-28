import type { Stroke } from '../slides/theme';
import { Canvas, markerOf, Point, rounded } from './canvas';
import { drawLabel, Label, labelOf, layLabel } from './data-labels';
import { drawErrorBars, Field } from './marks';
import { Group, isNumber, Marker, Series, Values } from './model';
import { within } from './scale';
import { categoryTotals, valueCount } from './statistics';
import { drawTrend } from './trends';

/** Beyond this many points markers would only hide each other. */
const MAX_MARKED_POINTS = 3000;

/** A series with its places on the picture. */
interface Curve {
	series: Series;
	values: Values['list'];
	/** One for each value; undefined where there is a gap. */
	points: (Point | undefined)[];
	/** Where the area under each point ends; as many as there are points. */
	undersides: Curve['points'];
	line: Stroke | null;
	color: string;
}

const isPoint = (point: Point | undefined): point is Point => !!point;

export function drawCurves(canvas: Canvas, group: Group, field: Field): void {
	new CurveGroup(canvas, group, field).draw();
}

/** Lines, areas and points. */
class CurveGroup {
	private readonly isXY: boolean;
	private readonly totals: number[] | undefined;
	/** How high each category is stacked by now. */
	private readonly stacked: number[] = [];
	/** Where the axis of categories lies. */
	private readonly baseline: number;
	private readonly count: number;
	constructor(
		private readonly canvas: Canvas,
		private readonly group: Group,
		private readonly field: Field,
	) {
		this.isXY = group.kind === 'scatter';
		this.totals = group.stack === 'percent' ? categoryTotals(group) : undefined;
		this.baseline = field.values.at(within(field.values, field.crossing));
		this.count = valueCount(group);
	}
	draw(): void {
		const { group } = this;
		const curves: Curve[] = [];
		for (const series of group.series) {
			const curve = this.curveOf(series);
			curves.push(curve);
			if (group.kind === 'area') {
				this.area(curve);
			} else {
				this.line(curve);
				this.dropLines(curve);
				this.markers(curve);
			}
			this.labels(curve);
			for (const trend of series.trends) {
				drawTrend(this.canvas, this.field, series, trend, this.isXY);
			}
		}
		if (group.highLow || group.upDown) {
			for (let index = 0; index < this.count; index++) {
				this.betweenCurves(curves, index);
			}
		}
	}
	private pointAt(along: number, across: number): Point {
		return this.field.values.isUpright ? [along, across] : [across, along];
	}
	private curveOf(series: Series): Curve {
		const { canvas, group, field, totals, stacked } = this;
		const points: (Point | undefined)[] = [];
		const undersides: Curve['points'] = [];
		const hasNumbers = !!series.cats?.list.some(isNumber);
		const values = series.vals?.list ?? [];
		for (let index = 0; index < Math.max(values.length, group.stack ? this.count : 0); index++) {
			let value = values[index] ?? null;
			if (!isNumber(value)) {
				value = typeof value === 'string' || canvas.chart.blanks === 'zero' || group.stack ? 0 : null;
			}
			const place = this.isXY ? (hasNumbers ? series.cats!.list[index] : index + 1) : index;
			if (value === null || !isNumber(place)) {
				points.push(undefined);
				undersides.push(undefined);
				continue;
			}
			const amount = totals ? value / (totals[index] || 1) : value;
			const before = group.stack ? (stacked[index] ?? 0) : 0;
			const after = before + amount;
			if (group.stack) {
				stacked[index] = after;
			}
			const position = field.categories.at(place);
			if (!Number.isFinite(position)) {
				points.push(undefined);
				undersides.push(undefined);
				continue;
			}
			undersides.push(this.pointAt(position, group.stack ? field.values.at(before) : this.baseline));
			points.push(this.pointAt(position, field.values.at(after)));
		}
		const line = canvas.strokeOf(group, series);
		return { series, values, points, undersides, line, color: line?.c ?? series.fill?.c ?? canvas.color(series) };
	}
	private area({ series, points, undersides }: Curve): void {
		const { canvas } = this;
		const drawn = points.filter(isPoint);
		if (drawn.length) {
			const wayBack = undersides
				.filter(isPoint)
				.reverse()
				.map(point => `L${rounded(point[0])} ${rounded(point[1])}`);
			canvas.put(
				`<path d="${pathOf(drawn)}${wayBack.join('')}Z" fill="${canvas.paint(canvas.fillOf({ ...this.group, vary: false }, series, -1))}"${canvas.pen(series.line)}/>`,
			);
		}
	}
	private line({ series, points, line }: Curve): void {
		const { canvas } = this;
		if (!line || (this.group.highLow && series.line === undefined)) {
			return;
		}
		const hasOwnLines = [...series.points].some(([, look]) => look.line !== undefined);
		if (!hasOwnLines || series.smooth) {
			for (const run of this.runsOf(points)) {
				if (run.length > 1) {
					canvas.put(`<path d="${pathOf(run, series.smooth)}" fill="none" stroke-linejoin="round"${canvas.pen(line)}/>`);
				}
			}
			return;
		}
		points.forEach((point, index) => {
			const previous = points[index - 1];
			const ownLine = series.points.get(index)?.line;
			if (point && previous) {
				canvas.line(previous[0], previous[1], point[0], point[1], ownLine !== undefined ? ownLine : line);
			}
		});
	}
	/** The points between two gaps each, or all of them where gaps are spanned. */
	private runsOf(points: Curve['points']): Point[][] {
		const runs: Point[][] = [[]];
		for (const point of points) {
			if (point) {
				runs[runs.length - 1].push(point);
			} else if (this.canvas.chart.blanks !== 'span' && runs[runs.length - 1].length) {
				runs.push([]);
			}
		}
		return runs;
	}
	private dropLines({ points }: Curve): void {
		if (!this.group.drop) {
			return;
		}
		for (const point of points) {
			if (point) {
				const foot = this.pointAt(this.field.values.isUpright ? point[0] : point[1], this.baseline);
				this.canvas.line(point[0], point[1], foot[0], foot[1], this.group.drop);
			}
		}
	}
	private markers({ series, values, points, color }: Curve): void {
		const marker = markerOf(this.group, series);
		const showsMarkers = points.length < MAX_MARKED_POINTS;
		points.forEach((point, index) => {
			if (!point) {
				return;
			}
			const look = series.points.get(index);
			const ownMarker = look?.marker;
			const shown = ownMarker !== undefined ? ownMarker && ({ ...marker, ...ownMarker } as Marker) : marker;
			const value = values[index];
			if (isNumber(value)) {
				drawErrorBars(this.canvas, this.field, series, index, value, point[0], point[1]);
			}
			if (shown && showsMarkers) {
				this.canvas.marker(shown, point[0], point[1], look?.fill?.c ?? color, series);
			}
		});
	}
	private labels(curve: Curve): void {
		curve.points.forEach((point, index) => {
			const value = curve.values[index];
			if (!point || !isNumber(value)) {
				return;
			}
			const label = labelOf(this.group, curve.series, index);
			if (label) {
				this.field.drawLater.push(() => this.label(label, curve, index, value, point));
			}
		});
	}
	private label(label: Label, { series, undersides }: Curve, index: number, value: number, [x, y]: Point): void {
		const { totals } = this;
		const isArea = this.group.kind === 'area';
		const laid = layLabel(this.canvas, label, series, index, value, totals ? value / (totals[index] || 1) : undefined);
		const place = label.at ?? (isArea ? 'ctr' : 'r');
		drawLabel(
			this.canvas,
			laid,
			x + (place === 'r' ? laid.width / 2 + 7 : place === 'l' ? -laid.width / 2 - 7 : 0),
			isArea
				? (y + (undersides[index]?.[1] ?? this.baseline)) / 2
				: y + (place === 't' ? -laid.height / 2 - 6 : place === 'b' ? laid.height / 2 + 6 : 0),
		);
	}
	/** The line from the highest to the lowest point of a category, and the bar from its first to its last. */
	private betweenCurves(curves: Curve[], index: number): void {
		const { canvas, group } = this;
		const column = curves.flatMap(({ points }) => (points[index] ? [points[index]!] : []));
		if (column.length < 2) {
			return;
		}
		const ys = column.map(point => point[1]);
		if (group.highLow) {
			canvas.line(column[0][0], Math.min(...ys), column[0][0], Math.max(...ys), group.highLow);
		}
		const first = curves[0].points[index];
		const last = curves[curves.length - 1].points[index];
		if (group.upDown && first && last) {
			const width = this.field.categories.band / (1 + group.upDown.gap / 100);
			const rises = last[1] <= first[1];
			const look = rises ? group.upDown.up : group.upDown.down;
			canvas.rect(
				first[0] - width / 2,
				Math.min(first[1], last[1]),
				width,
				Math.max(1, Math.abs(first[1] - last[1])),
				look.fill === undefined ? { c: rises ? '#ffffff' : '#404040' } : look.fill,
				look.line === undefined ? { c: '#808080', w: 1 } : look.line,
			);
		}
	}
}

function pathOf(points: Point[], smooth?: boolean): string {
	return smooth && points.length > 2
		? smoothPath(points)
		: points.map((point, index) => `${index ? 'L' : 'M'}${rounded(point[0])} ${rounded(point[1])}`).join('');
}
/** A smooth line through all points. */
function smoothPath(points: Point[]): string {
	let path = `M${rounded(points[0][0])} ${rounded(points[0][1])}`;
	for (let i = 0; i < points.length - 1; i++) {
		const before = points[i - 1] ?? points[i];
		const start = points[i];
		const end = points[i + 1];
		const after = points[i + 2] ?? end;
		path += `C${rounded(start[0] + (end[0] - before[0]) / 6)} ${rounded(start[1] + (end[1] - before[1]) / 6)} ${rounded(end[0] - (after[0] - start[0]) / 6)} ${rounded(end[1] - (after[1] - start[1]) / 6)} ${rounded(end[0])} ${rounded(end[1])}`;
	}
	return path;
}
