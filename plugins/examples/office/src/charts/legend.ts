import { Box, Canvas, LetterLook, markerOf } from './canvas';
import { cutToWidth, textWidth } from './measure';
import { Chart, Group, Legend, nameOf, Series } from './model';

/** Of categories no more than this many are named. */
const MAX_CATEGORIES = 60;

interface Entry {
	name: string;
	/** Draws what stands before the name. */ drawKey(x: number, y: number): void;
}

/** Draws the legend at its side of the box and takes its room away from the box. */
export function drawLegend(canvas: Canvas, chart: Chart, given: Legend, box: Box): void {
	const legend = given.at?.isOffset ? { ...given, at: undefined } : given;
	const entries = namesCategories(chart) ? categoryEntries(canvas, chart.groups[0], legend) : seriesEntries(canvas, chart, legend);
	if (!entries.length) {
		return;
	}
	const font = canvas.font(legend.font);
	const drawing = new LegendDrawing(canvas, legend, entries, font, box);
	if (standsBeside(legend)) {
		drawing.column();
	} else {
		drawing.rows();
	}
}
const standsBeside = (legend: Legend): boolean => legend.side === 'r' || legend.side === 'l' || legend.side === 'tr';

/** Whether the colours stand for categories and not for series. */
function namesCategories(chart: Chart): boolean {
	const only = chart.groups.length === 1 ? chart.groups[0] : undefined;
	return (
		!!only &&
		!!only.vary &&
		!!only.series.length &&
		(only.kind === 'pie' || only.kind === 'doughnut' || (only.series.length === 1 && only.kind === 'bar'))
	);
}
function categoryEntries(canvas: Canvas, group: Group, legend: Legend): Entry[] {
	const series = group.series[0];
	const count = Math.max(series.vals?.list.length ?? 0, series.cats?.list.length ?? 0);
	const entries: Entry[] = [];
	for (let index = 0; index < Math.min(count, MAX_CATEGORIES); index++) {
		if (!legend.gone.has(index)) {
			entries.push({
				name: canvas.categoryText(series.cats, index),
				drawKey: (x, y) =>
					canvas.rect(x + 6, y - 4, 8, 8, canvas.fillOf(group, series, index), series.points.get(index)?.line ?? series.line),
			});
		}
	}
	return entries;
}
/** The series, then the trend lines; those taken away are counted through both. */
function seriesEntries(canvas: Canvas, chart: Chart, legend: Legend): Entry[] {
	const entries: Entry[] = [];
	let number = 0;
	for (const group of chart.groups) {
		const own = group.series.map(series => ({
			name: nameOf(series),
			number: number++,
			drawKey: (x: number, y: number) => drawSeriesKey(canvas, group, series, x, y),
		}));
		// beside the plot the names stand in the order of what is stacked, the top one first
		if (standsBeside(legend) && (group.kind === 'bar' ? !!group.stack !== !!group.flat : group.kind === 'area' && group.stack)) {
			own.reverse();
		}
		entries.push(...own.filter(entry => !legend.gone.has(entry.number)));
	}
	for (const series of chart.groups.flatMap(group => group.series)) {
		for (const trend of series.trends) {
			if (!legend.gone.has(number++)) {
				entries.push({
					name: trend.name ?? `${trend.type === 'movingAvg' ? `${trend.period} × ` : ''}${nameOf(series)}`,
					drawKey: (x, y) => canvas.line(x, y, x + 20, y, trend.line ?? { c: canvas.color(series), w: 1.5, dash: '4 3' }),
				});
			}
		}
	}
	return entries;
}
function drawSeriesKey(canvas: Canvas, group: Group, series: Series, x: number, y: number): void {
	if (group.kind === 'line' || group.kind === 'scatter' || (group.kind === 'radar' && group.style !== 'filled')) {
		const line = canvas.strokeOf(group, series);
		canvas.line(x, y, x + 20, y, line);
		const marker = markerOf(group, series);
		if (marker) {
			canvas.marker({ ...marker, size: Math.min(marker.size, 9) }, x + 10, y, line?.c ?? canvas.color(series), series);
		}
	} else {
		canvas.rect(x + 6, y - 4, 8, 8, canvas.fillOf({ ...group, vary: false }, series, -1), series.line);
	}
}

class LegendDrawing {
	private readonly rowHeight: number;
	private readonly widths: number[];
	constructor(
		private readonly canvas: Canvas,
		private readonly legend: Legend,
		private readonly entries: Entry[],
		private readonly font: LetterLook,
		private readonly box: Box,
	) {
		this.rowHeight = font.size * 1.45;
		this.widths = entries.map(entry => 26 + textWidth(entry.name, font.size, font.bold));
	}
	/** One name below the other, beside the plot. */
	column(): void {
		const { canvas, legend, font, box, rowHeight } = this;
		const { at } = legend;
		const isLeft = legend.side === 'l';
		const width = Math.min(at?.w ? at.w * canvas.width : canvas.width * 0.4, Math.max(...this.widths) + 4);
		const maxRows = Math.max(1, Math.floor((at?.h ? at.h * canvas.height : box.b - box.t) / rowHeight));
		const shown = this.entries.slice(0, maxRows);
		const height = shown.length * rowHeight;
		const x = at?.x !== undefined ? at.x * canvas.width : isLeft ? box.l : box.r - width;
		const y = at?.y !== undefined ? at.y * canvas.height : legend.side === 'tr' ? box.t : (box.t + box.b - height) / 2;
		canvas.rect(x, y, width, height, legend.fill ?? null, legend.line);
		shown.forEach((entry, index) => {
			const middle = y + (index + 0.5) * rowHeight;
			entry.drawKey(x + 1, middle);
			canvas.text(cutToWidth(entry.name, font.size, width - 25, font.bold), x + 25, middle, font, 'start');
		});
		if (!legend.over) {
			if (isLeft) {
				box.l = Math.max(box.l, x + width + 8);
			} else {
				box.r = Math.min(box.r, x - 8);
			}
		}
	}
	/** The names in rows, above or below the plot. */
	rows(): void {
		const { canvas, legend, entries, font, box, rowHeight, widths } = this;
		const { at } = legend;
		const isTop = legend.side === 't';
		const maxWidth = at?.w ? at.w * canvas.width : box.r - box.l;
		const rows = this.rowsWithin(maxWidth).slice(0, Math.max(1, Math.floor((canvas.height * 0.35) / rowHeight)));
		const height = rows.length * rowHeight;
		const y = at?.y !== undefined ? at.y * canvas.height : isTop ? box.t : box.b - height;
		const center = at?.x !== undefined ? at.x * canvas.width + maxWidth / 2 : (box.l + box.r) / 2;
		if (legend.fill || legend.line) {
			const width = Math.max(...rows.map(row => row.reduce((sum, index) => sum + widths[index] + 10, 0)));
			canvas.rect(center - width / 2, y, width, height, legend.fill ?? null, legend.line);
		}
		rows.forEach((row, rowIndex) => {
			let x = center - (row.reduce((sum, index) => sum + Math.min(widths[index], maxWidth) + 10, 0) - 10) / 2;
			const middle = y + (rowIndex + 0.5) * rowHeight;
			for (const index of row) {
				entries[index].drawKey(x, middle);
				canvas.text(cutToWidth(entries[index].name, font.size, maxWidth - 26, font.bold), x + 24, middle, font, 'start');
				x += Math.min(widths[index], maxWidth) + 10;
			}
		});
		if (!legend.over) {
			if (isTop) {
				box.t = Math.max(box.t, y + height + 6);
			} else {
				box.b = Math.min(box.b, y - 6);
			}
		}
	}
	/** The numbers of the entries, row by row. */
	private rowsWithin(maxWidth: number): number[][] {
		const rows: number[][] = [[]];
		let usedWidth = 0;
		this.widths.forEach((entryWidth, index) => {
			const width = Math.min(entryWidth, maxWidth) + 10;
			if (usedWidth + width > maxWidth + 10 && rows[rows.length - 1].length) {
				rows.push([]);
				usedWidth = 0;
			}
			rows[rows.length - 1].push(index);
			usedWidth += width;
		});
		return rows;
	}
}
