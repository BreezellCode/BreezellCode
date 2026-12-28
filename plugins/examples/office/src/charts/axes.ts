import type { Box, Canvas, LetterLook } from './canvas';
import { cutToWidth, textWidth, wrapToWidth } from './measure';
import { Axis, Chart, Group } from './model';
import { AxisPair, Scale, scaleOf, within } from './scale';

/** How the labels of a lying axis fit: in lines, turned, or only some of them. */
export interface LabelFit {
	turn: number;
	lines: string[][];
	skip: number;
}
const defaultAxis = (id: string, kind: Axis['kind'], side: string): Axis => ({
	id,
	kind,
	side,
	format: 'General',
	linked: true,
	font: {},
	labels: 'nextTo',
	tick: 'out',
	cross: '',
	between: true,
});
/** The axes each group stands on; one that the file does not have is made up. */
function axisPairs(chart: Chart, groups: Group[]): Map<Group, AxisPair> {
	const axesById = new Map(chart.axes.map(axis => [axis.id, axis]));
	return new Map(
		groups.map(group => {
			const own = group.axes.flatMap(id => axesById.get(id) ?? []);
			const isXY = group.kind === 'scatter' || group.kind === 'bubble';
			const category = isXY
				? (own.find(axis => axis.kind === 'val' && /[bt]/.test(axis.side)) ?? own[0])
				: (own.find(axis => axis.kind !== 'val') ?? own[0]);
			const value = own.find(axis => axis !== category && axis.kind === 'val') ?? defaultAxis(`${group.axes[1]}v`, 'val', 'l');
			return [group, { category: category ?? defaultAxis(`${group.axes[0]}c`, isXY ? 'val' : 'cat', 'b'), value }];
		}),
	);
}

/** Where the plot and its axes lie, with their scales, so that all labels have room around them. */
export class AxesLayout {
	readonly plot: Box;
	readonly axes: Axis[];
	private readonly axesOf: Map<Group, AxisPair>;
	private readonly fonts: Map<Axis, LetterLook>;
	private readonly fits = new Map<Axis, LabelFit>();
	private scales = new Map<Axis, Scale>();
	constructor(
		private readonly canvas: Canvas,
		private readonly groups: Group[],
		private readonly box: Box,
	) {
		this.axesOf = axisPairs(canvas.chart, groups);
		this.axes = [...new Set([...this.axesOf.values()].flatMap(pair => [pair.category, pair.value]))];
		this.fonts = new Map(this.axes.map(axis => [axis, canvas.font(axis.font)]));
		this.plot = { ...box };
		// how much the labels need depends on the scale and the other way round: twice is enough
		for (let pass = 0; pass < 2; pass++) {
			this.scales = this.newScales();
			const margins = this.margins();
			if (!(canvas.chart.plotAt?.inner && canvas.chart.plotAt.w)) {
				this.shrinkPlot(margins);
			}
		}
		this.scales = this.newScales();
		for (const [axis] of this.fits) {
			this.fits.set(axis, this.fitLabels(axis, this.scaleOf(axis), this.fontOf(axis)));
		}
	}
	scaleOf(axis: Axis): Scale {
		return this.scales.get(axis)!;
	}
	fontOf(axis: Axis): LetterLook {
		return this.fonts.get(axis)!;
	}
	fitOf(axis: Axis): LabelFit | undefined {
		return this.fits.get(axis);
	}
	pairOf(group: Group): AxisPair {
		return this.axesOf.get(group)!;
	}
	groupsOn(axis: Axis): Group[] {
		return this.groups.filter(group => this.pairOf(group).category === axis || this.pairOf(group).value === axis);
	}

	/** The scale of the axis that this one crosses. */
	crossedScale(axis: Axis): Scale | undefined {
		return this.scales.get(
			this.axes.find(other => other.id === axis.cross) ??
				this.axes.find(other => this.scaleOf(other).isUpright !== this.scaleOf(axis).isUpright)!,
		);
	}
	/** The value of the other axis this one stands at. */
	crossing(axis: Axis): number {
		const other = this.crossedScale(axis);
		if (!other) {
			return 0;
		}
		const crosses = axis.crosses ?? 'autoZero';
		if (other.axis.kind !== 'val') {
			return crosses === 'max'
				? other.count - (other.axis.between === false ? 1 : 0.5)
				: typeof crosses === 'number'
					? crosses - 1.5
					: other.axis.between === false
						? 0
						: -0.5;
		}
		return crosses === 'max'
			? other.high
			: crosses === 'min'
				? other.low
				: within(other, typeof crosses === 'number' ? crosses : other.axis.log ? other.low : 0);
	}
	/** The side of the plot at which the labels of an axis stand. */
	sideOf(axis: Axis): keyof Box {
		const { isUpright } = this.scaleOf(axis);
		const other = this.crossedScale(axis);
		if (!other) {
			return isUpright ? 'l' : 'b';
		}
		const low = other.at(other.axis.kind === 'val' ? other.low : 0);
		const high = other.at(other.axis.kind === 'val' ? other.high : Math.max(1, other.count));
		const position = axis.labels === 'low' ? low : axis.labels === 'high' ? high : other.at(this.crossing(axis));
		const nearerToLargeEnd = Math.abs(position - low) > Math.abs(position - high) - 0.01 ? high > low : high < low;
		const distanceToEnd = Math.min(Math.abs(position - low), Math.abs(position - high));
		const atLargeEnd = distanceToEnd < 0.6 * Math.max(1, other.band || 1) ? nearerToLargeEnd : false;
		if (isUpright) {
			return atLargeEnd ? 'r' : 'l';
		}
		return !atLargeEnd && (axis.labels === 'low' || axis.labels === 'high' || distanceToEnd < 1) ? 't' : 'b';
	}
	/** Whether the labels lie beside the plot and not in it. */
	hasLabelsOutside(axis: Axis): boolean {
		const other = this.crossedScale(axis);
		if (!other || axis.labels === 'low' || axis.labels === 'high' || other.axis.kind !== 'val') {
			return true;
		}
		const crossing = this.crossing(axis);
		return crossing === other.low || crossing === other.high;
	}

	private isUpright(axis: Axis): boolean {
		const group = this.groupsOn(axis)[0];
		return !!group.flat !== (this.pairOf(group).value === axis);
	}
	private newScales(): Map<Axis, Scale> {
		return new Map(
			this.axes.map(axis => [
				axis,
				scaleOf(this.canvas, axis, this.isUpright(axis), this.groupsOn(axis), this.axesOf, this.plot, this.fontOf(axis).size),
			]),
		);
	}
	private shrinkPlot(margins: Box): void {
		const { box, plot } = this;
		plot.l = box.l + margins.l;
		plot.t = box.t + margins.t;
		plot.r = box.r - margins.r;
		plot.b = box.b - margins.b;
		if (plot.r - plot.l < 20) {
			plot.r = plot.l + 20;
		}
		if (plot.b - plot.t < 20) {
			plot.b = plot.t + 20;
		}
	}
	/** What the titles and labels of all axes need on each side. */
	private margins(): Box {
		const margins: Box = { l: 0, t: 0, r: 0, b: 0 };
		for (const axis of this.axes) {
			const { isUpright } = this.scaleOf(axis);
			if (axis.title?.text && !axis.gone) {
				const font = this.canvas.font(axis.title.font, { bold: true });
				margins[this.sideOf(axis)] +=
					font.size *
					1.4 *
					(isUpright ? 1 : wrapToWidth(axis.title.text, font.size, this.plot.r - this.plot.l, font.bold).length);
			}
			if (axis.gone || axis.labels === 'none') {
				continue;
			}
			if (isUpright) {
				this.addUprightLabels(axis, margins);
			} else {
				this.addLyingLabels(axis, margins);
			}
		}
		return margins;
	}
	private addUprightLabels(axis: Axis, margins: Box): void {
		const font = this.fontOf(axis);
		const width = Math.max(0, ...this.scaleOf(axis).texts.map(text => textWidth(text, font.size, font.bold)));
		if (this.hasLabelsOutside(axis)) {
			margins[this.sideOf(axis)] += Math.min(width, this.canvas.width * 0.35) + 8;
		}
		margins.t = Math.max(margins.t, axis.kind === 'val' ? font.size * 0.5 : 0);
	}
	private addLyingLabels(axis: Axis, margins: Box): void {
		const scale = this.scaleOf(axis);
		const font = this.fontOf(axis);
		const fit = this.fitLabels(axis, scale, font);
		this.fits.set(axis, fit);
		const longest = Math.max(0, ...fit.lines.map(lines => textWidth(lines[0] ?? '', font.size, font.bold)));
		const height = fit.turn
			? Math.abs(Math.sin((fit.turn * Math.PI) / 180)) * longest + font.size
			: font.size * 1.2 * Math.max(1, ...fit.lines.map(lines => lines.length));
		if (this.hasLabelsOutside(axis)) {
			const levelCount = this.groupsOn(axis)[0]?.series[0]?.cats?.levels?.length ?? 0;
			margins[this.sideOf(axis)] += height + 5 + levelCount * font.size * 1.3;
		}
		if (axis.kind === 'val') {
			margins.r = Math.max(margins.r, textWidth(scale.texts[scale.texts.length - 1] ?? '', font.size) / 2);
		} else if (fit.turn < 0) {
			margins.l = Math.max(
				margins.l,
				Math.abs(Math.cos((fit.turn * Math.PI) / 180)) * textWidth(fit.lines[0]?.[0] ?? '', font.size) -
					scale.band / 2 -
					(this.box.l - 4),
			);
		}
	}
	private fitLabels(axis: Axis, scale: Scale, font: LetterLook): LabelFit {
		const ownTurn = axis.font.turn;
		const maxHeight = this.canvas.height * 0.35;
		const widest = Math.max(0, ...scale.texts.map(text => (text ? textWidth(text, font.size, font.bold) : 0)));
		const oneLine = (text: string | undefined) => [
			cutToWidth(text ?? '', font.size, maxHeight / Math.max(0.5, Math.abs(Math.sin(((ownTurn || 45) * Math.PI) / 180))), font.bold),
		];
		if (axis.kind === 'val') {
			return { turn: ownTurn ?? 0, lines: scale.texts.map(text => [text]), skip: 1 };
		}
		if (axis.kind === 'date') {
			return { turn: ownTurn ?? 0, lines: scale.texts.map(text => [text]), skip: axis.skip ?? 1 };
		}
		const skip = axis.skip ?? Math.max(1, Math.ceil((font.size * 1.25) / scale.band));
		if (ownTurn) {
			return { turn: ownTurn, lines: scale.texts.map(oneLine), skip };
		}
		const room = scale.band * (axis.skip ?? 1) - 4;
		if (widest <= room) {
			return { turn: 0, lines: scale.texts.map(text => [text]), skip: axis.skip ?? 1 };
		}
		if (ownTurn === undefined || room > font.size * 2) {
			const lines = scale.texts.map(text => wrapToWidth(text, font.size, room, font.bold));
			if (lines.every(label => label.length < 4 && label.every(line => textWidth(line, font.size, font.bold) <= room))) {
				return { turn: 0, lines, skip: axis.skip ?? 1 };
			}
		}
		// numbers and short words are left out in between rather than turned
		const skipToFit = Math.ceil((widest + 6) / scale.band);
		if (ownTurn === 0 || (skipToFit > 1 && widest < font.size * 4 && scale.count / skipToFit >= 4 && scale.count > 12)) {
			return { turn: 0, lines: scale.texts.map(text => [text]), skip: axis.skip ?? skipToFit };
		}
		return { turn: -45, lines: scale.texts.map(oneLine), skip };
	}
}
