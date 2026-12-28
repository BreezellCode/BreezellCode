import type { Stroke } from '../slides/theme';
import { Box, Canvas, markerOf, Point, pointList } from './canvas';
import { drawLabel, labelOf, layLabel } from './data-labels';
import { cutToWidth, textWidth } from './measure';
import { Axis, Group, isNumber, Series } from './model';
import { Scale, scaleOf, ticksOf } from './scale';

export function drawRadar(canvas: Canvas, group: Group, box: Box): void {
	new Radar(canvas, group, box).draw();
}

/** Values around a middle, one direction for each category. */
class Radar {
	private readonly count: number;
	private readonly names: string[];
	private readonly categoryAxis: Axis | undefined;
	private readonly valueAxis: Axis;
	private readonly x: number;
	private readonly y: number;
	private readonly radius: number;
	private readonly scale: Scale;
	private readonly font;
	constructor(
		private readonly canvas: Canvas,
		private readonly group: Group,
		box: Box,
	) {
		const ownAxes = canvas.chart.axes.filter(axis => group.axes.includes(axis.id));
		const valueAxis = ownAxes.find(axis => axis.kind === 'val');
		this.categoryAxis = ownAxes.find(axis => axis.kind !== 'val');
		this.count = Math.max(3, ...group.series.map(series => series.vals?.list.length ?? 0));
		const categories = group.series.find(series => series.cats)?.cats;
		const font = (this.font = canvas.font(this.categoryAxis?.font ?? {}));
		this.names = Array.from({ length: this.count }, (_, index) =>
			cutToWidth(canvas.categoryText(categories, index), font.size, canvas.width * 0.25, font.bold),
		);
		this.x = (box.l + box.r) / 2;
		this.y = (box.t + box.b) / 2;
		this.radius = Math.max(
			10,
			Math.min(
				(box.r - box.l) / 2 - Math.max(...this.names.map(line => textWidth(line, font.size, font.bold))) - 8,
				(box.b - box.t) / 2 - font.size * 1.5,
			),
		);
		const axis: Axis = (this.valueAxis = valueAxis
			? { ...valueAxis, flip: false }
			: { id: '', kind: 'val', side: 'l', format: 'General', linked: true, font: {}, labels: 'nextTo', tick: 'none', cross: '' });
		const pairs = new Map([[group, { category: this.categoryAxis ?? axis, value: axis }]]);
		this.scale = scaleOf(canvas, axis, true, [group], pairs, { l: 0, r: 1, t: 0, b: this.radius }, 11);
	}
	draw(): void {
		this.grid();
		for (const series of this.group.series) {
			this.series(series);
		}
		if (this.valueAxis.labels !== 'none' && !this.valueAxis.gone) {
			this.axisLabels();
		}
	}
	private angleOf(index: number): number {
		return (index / this.count) * Math.PI * 2;
	}
	private pointAt(index: number, value: number): Point {
		const angle = this.angleOf(index);
		const distance = this.radius - this.scale.at(value);
		return [this.x + Math.sin(angle) * distance, this.y - Math.cos(angle) * distance];
	}
	/** The web, with the names of the categories around it. */
	private grid(): void {
		const { canvas, scale, font } = this;
		const line = canvas.faint(this.valueAxis.grid === undefined ? { c: '#d9d9d9', w: 1 } : this.valueAxis.grid);
		if (line) {
			for (const value of ticksOf(scale)) {
				this.polygon(
					this.names.map((_, index) => this.pointAt(index, value)),
					line,
				);
			}
		}
		this.names.forEach((name, index) => {
			const [x, y] = this.pointAt(index, scale.high);
			canvas.line(this.x, this.y, x, y, line);
			const angle = this.angleOf(index);
			const sideways = Math.sin(angle);
			const anchor = Math.abs(sideways) < 0.05 ? 'middle' : sideways > 0 ? 'start' : 'end';
			canvas.text(name, x + sideways * 6, y - Math.cos(angle) * font.size * 0.8, font, anchor);
		});
	}
	private polygon(points: Point[], line: Stroke, attributes = ''): void {
		this.canvas.put(`<polygon points="${pointList(points)}" fill="none"${attributes}${this.canvas.pen(line)}/>`);
	}
	private series(series: Series): void {
		const { canvas, group } = this;
		const points = (series.vals?.list ?? []).map((value, index) => (isNumber(value) ? this.pointAt(index, value) : undefined));
		const drawn = points.filter((point): point is Point => !!point);
		const line = canvas.strokeOf(group, series);
		const marker = markerOf(group, series);
		if (group.style === 'filled') {
			canvas.put(
				`<polygon points="${pointList(drawn)}" fill="${canvas.paint(canvas.fillOf(group, series, -1))}"${series.fill === undefined ? ' fill-opacity="0.6"' : ''}${canvas.pen(series.line)}/>`,
			);
		} else if (line) {
			this.polygon(drawn, line, ' stroke-linejoin="round"');
		}
		if (marker) {
			drawn.forEach(point => canvas.marker(marker, point[0], point[1], line?.c ?? canvas.color(series), series));
		}
		points.forEach((point, index) => {
			const label = point && labelOf(group, series, index);
			if (label) {
				const laid = layLabel(canvas, label, series, index, series.vals!.list[index] as number);
				drawLabel(canvas, laid, point[0], point[1] - laid.font.size * 0.9);
			}
		});
	}
	private axisLabels(): void {
		const font = this.canvas.font(this.valueAxis.font);
		ticksOf(this.scale).forEach((value, index) =>
			this.canvas.text(this.scale.texts[index] ?? '', this.x - 5, this.pointAt(0, value)[1], font, 'end'),
		);
	}
}
