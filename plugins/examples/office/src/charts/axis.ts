import type { Stroke } from '../slides/theme';
import type { AxesLayout } from './axes';
import type { Canvas, LetterLook } from './canvas';
import { cutToWidth, textWidth, wrapToWidth } from './measure';
import type { Axis, Words } from './model';
import { categoryPlace, Scale, ticksOf } from './scale';

const TICK_SIZE = 4;

/** One axis on the picture: its line, then its ticks and labels, then its title further out. */
export class AxisDrawing {
	private readonly scale: Scale;
	private readonly font: LetterLook;
	private readonly line: Stroke | null;
	/** Where its line stands, on the other axis. */
	private readonly at: number;
	private readonly labelsAt: number;
	/** 1 or -1: the way from the plot to the labels. */
	private readonly outward: number;
	/** From `labelsAt` to the labels. */
	private readonly gap: number;
	private readonly hasTicks: boolean;
	/** How much the labels take, so that what comes further out has its place. */
	private depth = 0;
	constructor(
		private readonly canvas: Canvas,
		private readonly layout: AxesLayout,
		private readonly axis: Axis,
	) {
		const { plot } = layout;
		const crossed = layout.crossedScale(axis);
		const side = layout.sideOf(axis);
		this.scale = layout.scaleOf(axis);
		this.font = layout.fontOf(axis);
		this.line = axis.line !== undefined ? axis.line : { c: canvas.isDark && !canvas.chart.fill ? '#8a8a8a' : '#a6a6a6', w: 1 };
		this.at = crossed ? crossed.at(layout.crossing(axis)) : this.scale.isUpright ? plot.l : plot.b;
		this.labelsAt = axis.labels === 'low' || axis.labels === 'high' || layout.hasLabelsOutside(axis) ? plot[side] : this.at;
		this.outward = side === 'r' || side === 'b' ? 1 : -1;
		this.hasTicks = axis.tick !== 'none' && !!this.line;
		this.gap = this.outward * (this.hasTicks && this.labelsAt === this.at && axis.tick !== 'in' ? 7 : 5);
	}
	draw(): void {
		const { canvas, at, line } = this;
		const { plot } = this.layout;
		if (this.scale.isUpright) {
			canvas.line(at, plot.t, at, plot.b, line);
		} else {
			canvas.line(plot.l, at, plot.r, at, line);
		}
		if (this.axis.kind === 'val') {
			this.values();
		} else {
			this.categories();
		}
		if (this.axis.title?.text) {
			this.title(this.axis.title);
		}
	}
	private tick(position: number): void {
		if (this.hasTicks) {
			const { canvas, at, line, outward } = this;
			const outer = this.axis.tick === 'in' ? 0 : TICK_SIZE * outward;
			const inner = this.axis.tick === 'out' ? 0 : -TICK_SIZE * outward;
			if (this.scale.isUpright) {
				canvas.line(at + inner, position, at + outer, position, line);
			} else {
				canvas.line(position, at + inner, position, at + outer, line);
			}
		}
	}
	/** A label beside an upright axis. */
	private labelBeside(text: string, position: number): void {
		this.canvas.text(text, this.labelsAt + this.gap, position, this.font, this.outward < 0 ? 'end' : 'start');
		this.depth = Math.max(this.depth, textWidth(text, this.font.size, this.font.bold));
	}
	private values(): void {
		const { scale, font } = this;
		ticksOf(scale).forEach((value, index) => {
			const position = scale.at(value);
			this.tick(position);
			if (this.axis.labels === 'none') {
				return;
			}
			const text = scale.texts[index] ?? '';
			if (scale.isUpright) {
				this.labelBeside(text, position);
			} else {
				const y = this.labelsAt + this.gap + this.outward * font.size * 0.5;
				this.canvas.text(text, position, y, font, 'middle', this.layout.fitOf(this.axis)?.turn);
				this.depth = font.size * 1.1;
			}
		});
	}
	private categories(): void {
		const { axis, scale } = this;
		if (this.hasTicks && scale.count < 400) {
			for (let index = 0; index <= (axis.between ? scale.count : scale.count - 1); index++) {
				this.tick(categoryPlace(scale, axis.between ? index - 0.5 : index));
			}
		}
		if (axis.labels !== 'none') {
			if (scale.isUpright) {
				this.uprightCategories();
			} else {
				this.lyingCategories();
			}
		}
		if (!scale.isUpright) {
			this.levels();
		}
	}
	private uprightCategories(): void {
		const { axis, scale, font } = this;
		const skip = Math.max(axis.skip ?? 1, Math.ceil((font.size * 1.1) / Math.max(0.01, scale.band)));
		const maxWidth = this.canvas.width * 0.35;
		for (let index = 0; index < scale.count; index += skip) {
			this.labelBeside(cutToWidth(scale.texts[index] ?? '', font.size, maxWidth, font.bold), categoryPlace(scale, index));
		}
	}
	private lyingCategories(): void {
		const { scale, font, outward } = this;
		const fit = this.layout.fitOf(this.axis);
		if (!fit) {
			return;
		}
		const start = this.labelsAt + this.gap;
		for (let index = 0; index < scale.count; index += fit.skip) {
			const lines = fit.lines[index];
			const position = categoryPlace(scale, index);
			if (!lines) {
				continue;
			}
			if (fit.turn) {
				const anchor = fit.turn < 0 === outward > 0 ? 'end' : 'start';
				this.canvas.text(lines[0], position, start + outward * font.size * 0.45, font, anchor, fit.turn);
				this.depth = Math.max(
					this.depth,
					Math.abs(Math.sin((fit.turn * Math.PI) / 180)) * textWidth(lines[0], font.size, font.bold) + font.size * 0.6,
				);
			} else {
				this.canvas.lines(lines, position, start + outward * font.size * 0.6 * lines.length, font);
				this.depth = Math.max(this.depth, lines.length * font.size * 1.2);
			}
		}
	}
	/** Categories of categories: each name once under the ones it is for. */
	private levels(): void {
		const { canvas, scale, font, at, line, outward } = this;
		const levels = this.layout.groupsOn(this.axis)[0]?.series.find(series => series.cats?.levels)?.cats?.levels ?? [];
		levels.forEach((level, levelIndex) => {
			const y = this.labelsAt + this.gap + outward * (this.depth + font.size * (0.8 + levelIndex * 1.3));
			let start = 0;
			while (start < scale.count) {
				let end = start + 1;
				while (end < scale.count && (level[end] ?? null) === null) {
					end++;
				}
				const from = categoryPlace(scale, start - 0.5);
				const to = categoryPlace(scale, end - 0.5);
				canvas.text(cutToWidth(level[start] ?? '', font.size, Math.abs(to - from) - 2, font.bold), (from + to) / 2, y, font);
				canvas.line(to, at, to, y + font.size * 0.6 * outward, line);
				if (!start) {
					canvas.line(from, at, from, y + font.size * 0.6 * outward, line);
				}
				start = end;
			}
		});
		this.depth += levels.length * font.size * 1.3;
	}
	private title(title: Words): void {
		const { canvas, labelsAt, outward, depth } = this;
		const { plot } = this.layout;
		const font = canvas.font(title.font, { bold: true });
		const width = textWidth(title.text, font.size, font.bold);
		if (this.scale.isUpright) {
			const turn = title.font.turn ?? -90;
			const [x, y] = canvas.spot(
				title.at,
				turn ? font.size * 1.2 : 0,
				turn ? width : font.size * 1.2,
				labelsAt + outward * (depth + 10 + (turn ? font.size * 0.6 : 0)),
				(plot.t + plot.b) / 2,
			);
			const text = turn ? title.text.replace(/\n/g, ' ') : title.text;
			canvas.text(text, x, y, font, turn ? 'middle' : outward < 0 ? 'end' : 'start', turn);
		} else {
			const lines = wrapToWidth(title.text, font.size, plot.r - plot.l, font.bold);
			const [x, y] = canvas.spot(
				title.at,
				Math.min(width, plot.r - plot.l),
				lines.length * font.size * 1.2,
				(plot.l + plot.r) / 2,
				labelsAt + outward * (depth + 9 + lines.length * font.size * 0.6),
			);
			canvas.lines(lines, x, y, font);
		}
	}
}
