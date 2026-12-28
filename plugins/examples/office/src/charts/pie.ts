import { Box, brightnessOf, Canvas, rounded } from './canvas';
import { drawLabel, Label, labelOf, layLabel } from './data-labels';
import { Group, isNumber, Series } from './model';

/** The ring that a series fills; without a hole its inner radius is 0. */
interface Ring {
	series: Series;
	inner: number;
	outer: number;
}
/** One value of a ring. `x`, `y`: the middle it goes round, away from the pie's own when it is pulled out. */
interface Slice {
	ring: Ring;
	index: number;
	start: number;
	end: number;
	middle: number;
	x: number;
	y: number;
	/** Its part of the whole. */ share: number;
}

export function drawPie(canvas: Canvas, group: Group, box: Box): void {
	new Pie(canvas, group, box).draw();
}

/** A pie, or the rings of a doughnut. */
class Pie {
	private readonly rings: Series[];
	private readonly x: number;
	private readonly y: number;
	private readonly radius: number;
	private readonly hole: number;
	private readonly thickness: number;
	private readonly drawLater: (() => void)[] = [];
	constructor(
		private readonly canvas: Canvas,
		private readonly group: Group,
		box: Box,
	) {
		const isRing = group.kind !== 'pie';
		this.rings = isRing ? group.series : group.series.slice(0, 1);
		this.x = (box.l + box.r) / 2;
		this.y = (box.t + box.b) / 2;
		const room = Math.min(box.r - box.l, box.b - box.t) / 2;
		const hasLabelsOutside = this.rings.some(series => {
			const labels = series.labels ?? group.labels;
			return (
				!!labels &&
				(labels.showsValue || labels.showsPercent || labels.showsCategory) &&
				(labels.at === 'outEnd' || (group.kind === 'pie' && (!labels.at || labels.at === 'bestFit') && !!labels.showsCategory))
			);
		});
		const mayNeedRoom = this.rings.some(series => {
			const labels = series.labels ?? group.labels;
			return !!labels && (labels.showsValue || labels.showsPercent) && (!labels.at || labels.at === 'bestFit') && !isRing;
		});
		const maxExplode =
			Math.max(
				0,
				...this.rings.flatMap(series => [series.explode ?? 0, ...[...series.points.values()].map(look => look.explode ?? 0)]),
			) / 100;
		const usedPart = canvas.chart.plotAt?.inner ? 1 : hasLabelsOutside ? 0.72 : mayNeedRoom ? 0.86 : 0.96;
		this.radius = Math.max(5, (room * usedPart) / (1 + maxExplode));
		this.hole = isRing ? (this.radius * group.hole) / 100 : 0;
		this.thickness = (this.radius - this.hole) / Math.max(1, this.rings.length);
	}
	draw(): void {
		this.rings.forEach((series, ringIndex) => {
			const inner = this.hole + ringIndex * this.thickness;
			this.ring({ series, inner, outer: inner + this.thickness });
		});
		this.drawLater.forEach(draw => draw());
	}
	private ring(ring: Ring): void {
		const { series } = ring;
		const values = (series.vals?.list ?? []).map(value => (isNumber(value) ? Math.abs(value) : 0));
		const total = values.reduce((sum, value) => sum + value, 0);
		if (!total) {
			return;
		}
		let start = (this.group.turn * Math.PI) / 180;
		values.forEach((value, index) => {
			if (!value) {
				return;
			}
			const end = start + (value / total) * Math.PI * 2;
			const middle = (start + end) / 2;
			const offset = ((series.points.get(index)?.explode ?? series.explode ?? 0) / 100) * this.radius;
			const x = this.x + Math.sin(middle) * offset;
			const y = this.y - Math.cos(middle) * offset;
			const slice: Slice = { ring, index, start, end, middle, x, y, share: value / total };
			this.slice(slice);
			const label = labelOf(this.group, series, index);
			if (label) {
				this.drawLater.push(() => this.label(label, slice));
			}
			start = end;
		});
	}
	private slice({ ring: { series, inner, outer }, index, start, end, x, y }: Slice): void {
		const { canvas } = this;
		const ownLine = series.points.get(index)?.line;
		const pen = canvas.pen(ownLine !== undefined ? ownLine : series.line);
		const fill = canvas.paint(canvas.fillOf(this.group, series, index));
		if (end - start > Math.PI * 2 - 1e-6) {
			canvas.put(
				inner
					? `<circle cx="${rounded(x)}" cy="${rounded(y)}" r="${rounded((inner + outer) / 2)}" fill="none" stroke="${fill}" stroke-width="${rounded(this.thickness)}"/>`
					: `<circle cx="${rounded(x)}" cy="${rounded(y)}" r="${rounded(outer)}" fill="${fill}"${pen}/>`,
			);
			return;
		}
		const pointAt = (distance: number, angle: number) =>
			`${rounded(x + Math.sin(angle) * distance)} ${rounded(y - Math.cos(angle) * distance)}`;
		const largeArc = end - start > Math.PI ? 1 : 0;
		const arc = (radius: number, clockwise: 0 | 1, angle: number) =>
			`A${rounded(radius)} ${rounded(radius)} 0 ${largeArc} ${clockwise} ${pointAt(radius, angle)}`;
		const wayBack = inner ? `L${pointAt(inner, end)}${arc(inner, 0, start)}` : `L${rounded(x)} ${rounded(y)}`;
		canvas.put(`<path d="M${pointAt(outer, start)}${arc(outer, 1, end)}${wayBack}Z" fill="${fill}"${pen}/>`);
	}
	private label(label: Label, slice: Slice): void {
		const { canvas } = this;
		const { index, middle, x, y, share } = slice;
		const { series, inner, outer } = slice.ring;
		const laid = layLabel(canvas, label, series, index, series.vals!.list[index] as number, share);
		const { width, height } = laid;
		const place = label.at ?? (inner ? 'ctr' : 'bestFit');
		const inside = [outer * 0.68, outer / 2];
		// the best place is in the slice, near its edge or in its middle, where the whole label has room
		const free = place === 'bestFit' && !inner ? inside.find(distance => holds(slice, distance, width, height)) : undefined;
		const isOutside = place === 'outEnd' || (place === 'bestFit' && !inner && free === undefined);
		const distance = inner ? (inner + outer) / 2 : isOutside ? outer + 6 : (free ?? inside[place === 'ctr' ? 1 : 0]);
		const labelX = x + Math.sin(middle) * distance + (isOutside ? (Math.sin(middle) * width) / 2 : 0);
		const labelY = y - Math.cos(middle) * distance - (isOutside ? (Math.cos(middle) * height) / 2 : 0);
		const fillColor = canvas.fillOf(this.group, series, index)?.c;
		const brightness = fillColor ? brightnessOf(fillColor) : undefined;
		if (!isOutside && !label.font.color && !canvas.chart.font.color && brightness !== undefined) {
			laid.font = { ...laid.font, color: brightness < 0.55 ? '#ffffff' : '#262626' };
		}
		drawLabel(
			canvas,
			laid,
			Math.min(canvas.width - width / 2 - 2, Math.max(width / 2 + 2, labelX)),
			Math.min(canvas.height - height / 2, Math.max(height / 2, labelY)),
		);
	}
}
/** Whether a box lies in a slice with all of its corners. `distance`: how far its middle is from the tip. */
function holds({ ring, start, end, middle }: Slice, distance: number, width: number, height: number): boolean {
	const whole = Math.PI * 2;
	return [-1, 1].every(across =>
		[-1, 1].every(down => {
			const right = Math.sin(middle) * distance + (across * width) / 2;
			const up = Math.cos(middle) * distance - (down * height) / 2;
			const angle = (((Math.atan2(right, up) - start) % whole) + whole) % whole;
			return Math.hypot(right, up) <= ring.outer && angle <= end - start;
		}),
	);
}
