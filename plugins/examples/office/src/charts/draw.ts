import { Box, Canvas, PageLook } from './canvas';
import { drawLegend } from './legend';
import { textWidth, wrapToWidth } from './measure';
import type { Chart, Words } from './model';
import { drawPie } from './pie';
import { drawPlane } from './plane';
import { drawRadar } from './radar';

/** The chart as an SVG picture. `look`: the colour of words the file gives none, and the page's font. */
export function chartSvg(chart: Chart, width: number, height: number, look: PageLook): string {
	const canvas = new Canvas(chart, Math.max(20, width), Math.max(20, height), look);
	drawChart(canvas, look.paper);
	return canvas.svg();
}

function drawChart(canvas: Canvas, paper: string | undefined): void {
	const { chart, width, height } = canvas;
	if (chart.fill === undefined && paper) {
		const line = chart.line === undefined ? { c: 'rgba(128,128,128,0.45)', w: 1 } : null;
		canvas.rect(0.5, 0.5, width - 1, height - 1, { c: paper }, line);
	}
	if (chart.fill || chart.line) {
		canvas.rect(0.5, 0.5, width - 1, height - 1, chart.fill, chart.line, chart.round ? 8 : 0);
	}
	const pad = Math.min(10, width * 0.03, height * 0.04);
	const box: Box = { l: pad, t: pad, r: width - pad, b: height - pad };
	if (chart.title) {
		drawTitle(canvas, chart.title, box);
	}
	if (chart.legend) {
		drawLegend(canvas, chart, chart.legend, box);
	}
	if (chart.plotAt?.w && chart.plotAt.h) {
		const { x = 0, y = 0, w, h } = chart.plotAt;
		box.l = x * width;
		box.t = y * height;
		box.r = box.l + w * width;
		box.b = box.t + h * height;
	}
	const pies = chart.groups.filter(group => group.kind === 'pie' || group.kind === 'doughnut');
	const radars = chart.groups.filter(group => group.kind === 'radar');
	const planar = chart.groups.filter(group => !pies.includes(group) && !radars.includes(group));
	if (planar.length) {
		drawPlane(canvas, planar, box);
	}
	for (const group of radars) {
		drawRadar(canvas, group, box);
	}
	for (const group of pies) {
		drawPie(canvas, group, box);
	}
}

/** Draws the title and, where it has no place of its own, takes its room away from the box. */
function drawTitle(canvas: Canvas, title: Words, box: Box): void {
	const font = canvas.font(title.font, { size: Math.max(canvas.baseSize * 1.2, 18.67), bold: true });
	const lines = wrapToWidth(title.text, font.size, canvas.width * 0.86, font.bold).slice(0, 5);
	const height = lines.length * font.size * 1.2;
	const width = Math.max(...lines.map(line => textWidth(line, font.size, font.bold)));
	const [x, y] = canvas.spot(title.at, width, height, canvas.width / 2, box.t + height / 2);
	canvas.lines(lines, x, y, font);
	if (!title.over && title.at?.y === undefined) {
		box.t += height + font.size * 0.4;
	}
}
