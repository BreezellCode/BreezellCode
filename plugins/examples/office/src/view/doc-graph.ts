import { Chart, chartSvg, readChart } from '../charts';
import type { Brush } from './brush';

/** The charts of a document, drawn from their parts of the file. */
export class Graphs {
	private readonly charts = new Map<string, Promise<Chart | undefined>>();
	constructor(
		private readonly brush: Brush,
		private readonly bytes: (part: string) => Promise<Uint8Array | undefined>,
	) {}
	private chart(part: string): Promise<Chart | undefined> {
		let chart = this.charts.get(part);
		if (!chart) {
			this.charts.set(
				part,
				(chart = this.bytes(part).then(
					bytes => bytes && readChart(new TextDecoder().decode(bytes), this.brush.looks.sheet.colors),
				)),
			);
		}
		return chart;
	}
	/** Draws the charts in a piece of the page that are only frames so far. */
	async fillFrames(box: ParentNode): Promise<void> {
		for (const frame of box.querySelectorAll<HTMLElement>('.bit.chart:empty')) {
			const chart = await this.chart(frame.dataset.part ?? '').catch(() => undefined);
			const { hue, looks } = this.brush;
			if (chart && !frame.firstChild) {
				frame.innerHTML = chartSvg(chart, parseFloat(frame.style.width), parseFloat(frame.style.height), {
					ink: hue.fg,
					font: `${looks.sheet.r.font ?? 'Calibri'}, Carlito, sans-serif`,
				});
			}
		}
	}
}
