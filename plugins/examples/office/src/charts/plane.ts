import type { Stroke } from '../slides/theme';
import { AxesLayout } from './axes';
import { AxisDrawing } from './axis';
import { drawBars } from './bars';
import { drawBubbles } from './bubbles';
import { Box, Canvas, rounded } from './canvas';
import { drawCurves } from './curves';
import type { Field } from './marks';
import type { Axis, Group } from './model';
import { ticksOf } from './scale';

/** Areas lie behind bars, bars behind lines and points. */
const LAYER_OF = { area: 0, bar: 1, line: 2, scatter: 3, bubble: 1 } as Record<string, number>;

/** Groups with two axes: grid, marks, axes, then the labels over all of them. */
export function drawPlane(canvas: Canvas, groups: Group[], box: Box): void {
	const { chart } = canvas;
	const layout = new AxesLayout(canvas, groups, box);
	const { plot } = layout;
	if (chart.plotFill || chart.plotLine) {
		canvas.rect(plot.l, plot.t, plot.r - plot.l, plot.b - plot.t, chart.plotFill, chart.plotLine);
	}
	for (const axis of layout.axes) {
		drawGrid(canvas, layout, axis);
	}
	const drawLater: Field['drawLater'] = [];
	const clipId = `p${rounded(plot.l + plot.t * 7 + plot.r * 13 + plot.b * 31).replace('.', '_')}`;
	canvas.define(
		clipId,
		`<clipPath id="${clipId}"><rect x="${rounded(plot.l - 3)}" y="${rounded(plot.t - 3)}" width="${rounded(plot.r - plot.l + 6)}" height="${rounded(plot.b - plot.t + 6)}"/></clipPath>`,
	);
	canvas.put(`<g clip-path="url(#${clipId})">`);
	for (const group of [...groups].sort((first, second) => LAYER_OF[first.kind] - LAYER_OF[second.kind])) {
		const axes = layout.pairOf(group);
		const field: Field = {
			categories: layout.scaleOf(axes.category),
			values: layout.scaleOf(axes.value),
			crossing: layout.crossing(axes.category),
			plot,
			drawLater,
		};
		if (group.kind === 'bar') {
			drawBars(canvas, group, field);
		} else if (group.kind === 'bubble') {
			drawBubbles(canvas, group, field);
		} else {
			drawCurves(canvas, group, field);
		}
	}
	canvas.put('</g>');
	for (const axis of layout.axes) {
		if (!axis.gone) {
			new AxisDrawing(canvas, layout, axis).draw();
		}
	}
	drawLater.forEach(draw => draw());
}

function drawGrid(canvas: Canvas, layout: AxesLayout, axis: Axis): void {
	const { plot } = layout;
	const scale = layout.scaleOf(axis);
	const drawLine = (position: number, line: Stroke | null | undefined) => {
		if (scale.isUpright) {
			canvas.line(plot.l, position, plot.r, position, line);
		} else {
			canvas.line(position, plot.t, position, plot.b, line);
		}
	};
	const drawLines = (line: Stroke | null | undefined, step: number) => {
		if (line && step > 0 && (scale.high - scale.low) / step < 400) {
			for (const value of ticksOf(scale, step)) {
				drawLine(scale.at(value), line);
			}
		}
	};
	if (axis.kind === 'val') {
		drawLines(canvas.faint(axis.fine), axis.log ? 0 : scale.step / 5);
		drawLines(canvas.faint(axis.grid), scale.step);
	} else if (axis.grid) {
		for (let index = 0; index <= scale.count; index++) {
			drawLine(scale.at(index - 0.5), canvas.faint(axis.grid));
		}
	}
}
