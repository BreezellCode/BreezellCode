import { PLAIN_LOOK } from './sheet-data';
import type { Look } from '../engine/styles';

/** Where a line may turn: after a word with its spaces, or after any sign of a script without them. */
export const WORDS = /[\u2e80-\u9fff\uac00-\ud7a3\uff00-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7a3\uff00-\uffef]+\s*|\s+/g;
/** How wide text is in a font, and the fonts of the cells. */
export class TextMeasure {
	private readonly textWidths = new Map<string, number>();
	constructor(private readonly ctx: CanvasRenderingContext2D) {}
	font(look: Look): string {
		return `${look.italic ? 'italic ' : ''}${look.bold ? 'bold ' : ''}${(((look.size * 4) / 3) * (look.font === 'Calibri' ? this.fontScale : 1)).toFixed(2)}px "${look.font.replace(/"/g, '')}", Calibri, Carlito, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Microsoft YaHei", "Noto Sans CJK TC", system-ui, sans-serif`;
	}
	/** Where Calibri is missing, how much smaller the font in its place has to be so that figures fit the columns as in Excel. */
	get fontScale(): number {
		if (this.calibriScale === undefined) {
			this.ctx.font = '100px Calibri, Carlito, monospace';
			const calibri = this.ctx.measureText('0').width;
			this.ctx.font = '100px monospace';
			const fallback = this.ctx.measureText('0').width;
			this.calibriScale = 1;
			if (Math.abs(calibri - fallback) < 0.5) {
				this.ctx.font = this.font({ ...PLAIN_LOOK, size: 75 });
				this.calibriScale = Math.min(1, Math.max(0.86, 50.7 / this.ctx.measureText('0').width));
			}
		}
		return this.calibriScale;
	}
	private calibriScale?: number;
	/** How wide a figure is in each font of the file, in parts of its size, for what lays out pages without a screen. */
	digitWidths(looks: Look[]): Record<string, number> {
		const widths: Record<string, number> = {};
		for (const look of looks) {
			widths[look.font] ??=
				this.textWidth(this.font({ ...PLAIN_LOOK, font: look.font, size: 75 }), '0') /
				(look.font === 'Calibri' ? 100 * this.fontScale : 100);
		}
		return widths;
	}
	textWidth(font: string, text: string): number {
		const key = font + text;
		let width = this.textWidths.get(key);
		if (width === undefined) {
			this.ctx.font = font;
			width = this.ctx.measureText(text).width;
			if (this.textWidths.size > 30000) {
				this.textWidths.clear();
			}
			this.textWidths.set(key, width);
		}
		return width;
	}
	wrapText(font: string, text: string, width: number): string[] {
		const lines: string[] = [];
		for (const paragraph of text.split('\n')) {
			if (this.textWidth(font, paragraph) <= width) {
				lines.push(paragraph);
				continue;
			}
			let line = '';
			for (const part of paragraph.match(WORDS) ?? []) {
				if (line && this.textWidth(font, (line + part).trimEnd()) > width) {
					lines.push(line);
					line = part.trimStart();
				} else {
					line += part;
				}
				while (this.textWidth(font, line) > width && line.length > 1) {
					let length = line.length - 1;
					while (length > 1 && this.textWidth(font, line.slice(0, length)) > width) {
						length = Math.max(
							1,
							Math.floor(length * Math.max(0.3, Math.min(0.97, width / this.textWidth(font, line.slice(0, length))))),
						);
					}
					lines.push(line.slice(0, length));
					line = line.slice(length);
				}
			}
			lines.push(line);
		}
		return lines;
	}
}
