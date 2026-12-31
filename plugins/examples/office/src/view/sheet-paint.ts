import { Box, colLetters, GROUP_GAP, HEAD_HEIGHT, isInside, isOneCell, MAX_COLS, MAX_ROWS, oneCell, overlap } from './sheet-areas';
import { HAS_LINK, HAS_NOTE, IS_OLD, MARKED, PLAIN_LOOK, Shown } from './sheet-data';
import { el, readableInkOn, readable, readTheme } from './kit';
import type { Grid } from './sheet';
import { iconOf } from '../engine/icons';
import type { Area } from '../engine/formula';
import { listButtonBox } from './sheet-list';
import type { Look } from '../engine/styles';
import { LettersLine, linesOfLetters } from './sheet-letters';

/** A cell while it is drawn. */
interface Painted extends Box {
	r: number;
	c: number;
	shown: Shown;
	look: Look;
	fill?: string;
}
/** A part of the sheet that scrolls on its own: its cells, and its place on the canvas. */
interface Pane extends Area {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}
const REFERENCE_COLORS = ['#2f7fd6', '#c2571a', '#7a4fc4', '#2c9a57', '#c23a6b', '#9a7b13'];

type Align = 'left' | 'center' | 'right';
/** Where text stands: as the cell says, or by the kind of its value (1 number, 2 text, above that truth values and errors). */
function alignOf(look: Look, kind: number): Align {
	return look.h === 'center' || look.h === 'centerContinuous'
		? 'center'
		: look.h === 'right'
			? 'right'
			: look.h
				? 'left'
				: kind === 1
					? 'right'
					: kind > 2
						? 'center'
						: 'left';
}

/** Draws the cells, their headings and what is selected. */
export class Painter {
	readonly canvas = el('canvas', { tabIndex: -1 });
	readonly ctx = this.canvas.getContext('2d', { alpha: false })!;
	palette = readTheme();
	private frame = 0;
	private readonly iconPaths = new Map<string, { path: Path2D; fill?: string; line?: string; w?: number }[]>();
	constructor(private readonly grid: Grid) {}

	draw(): void {
		if (!this.frame) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				if (this.grid.view) {
					this.grid.measureOnce(() => this.paint());
				}
			});
		}
	}
	/** For who cannot wait for the next frame. */
	drawNow(): void {
		cancelAnimationFrame(this.frame);
		this.frame = 0;
		if (this.grid.view) {
			this.grid.measureOnce(() => this.paint());
		}
	}
	private paint(): void {
		const { ctx, palette } = this;
		const density = devicePixelRatio * this.grid.zoom;
		const width = this.grid.width;
		const height = this.grid.height;
		const frozen = this.grid.frozen;
		const headWidth = this.grid.headWidth;
		const frozenRight = headWidth + this.grid.cols.start(frozen.c);
		const frozenBottom = this.grid.headHeight + this.grid.rows.start(frozen.r);
		if (this.grid.scrollY + height > this.grid.rows.start(this.grid.endRow) - 200 && this.grid.endRow < MAX_ROWS) {
			this.grid.extendTo(this.grid.endRow + 200, 0);
		}
		if (this.grid.scrollX + width > this.grid.cols.start(this.grid.endCol) - 100 && this.grid.endCol < MAX_COLS) {
			this.grid.extendTo(0, this.grid.endCol + 20);
		}
		ctx.setTransform(density, 0, 0, density, 0, 0);
		ctx.fillStyle = palette.bg;
		ctx.fillRect(0, 0, width, height);
		ctx.textBaseline = 'alphabetic';
		const r1 = this.grid.rows.find(this.grid.scrollY + frozenBottom - this.grid.headHeight);
		const r2 = Math.min(MAX_ROWS - 1, this.grid.rows.find(this.grid.scrollY + height - this.grid.headHeight));
		const c1 = this.grid.cols.find(this.grid.scrollX + frozenRight - headWidth);
		const c2 = Math.min(MAX_COLS - 1, this.grid.cols.find(this.grid.scrollX + width - headWidth));
		const need: [number, number][] = [];
		const scrolled = {
			r1: Math.max(frozen.r, r1),
			r2,
			x1: frozenRight,
			y1: frozenBottom,
			c1: Math.max(frozen.c, c1),
			c2,
			x2: width,
			y2: height,
		};
		const above = { r1: 0, r2: frozen.r - 1, y1: this.grid.headHeight, y2: frozenBottom };
		const beside = { c1: 0, c2: frozen.c - 1, x1: headWidth, x2: frozenRight };
		const panes: Pane[] = [scrolled];
		if (frozen.r) {
			panes.push({ ...scrolled, ...above });
		}
		if (frozen.c) {
			panes.push({ ...scrolled, ...beside });
		}
		if (frozen.r && frozen.c) {
			panes.push({ ...above, ...beside });
		}
		for (const pane of panes) {
			for (let tileRow = pane.r1 >> 6; tileRow <= pane.r2 >> 6; tileRow++) {
				for (let tileCol = pane.c1 >> 4; tileCol <= pane.c2 >> 4; tileCol++) {
					need.push([tileRow, tileCol]);
				}
			}
			ctx.save();
			ctx.beginPath();
			ctx.rect(pane.x1, pane.y1, pane.x2 - pane.x1, pane.y2 - pane.y1);
			ctx.clip();
			this.drawPane(pane);
			ctx.restore();
		}
		ctx.strokeStyle = palette.edge;
		ctx.lineWidth = 1 / this.grid.zoom;
		if (frozen.r) {
			this.drawLine(0, frozenBottom, width, frozenBottom);
		}
		if (frozen.c) {
			this.drawLine(frozenRight, 0, frozenRight, height);
		}
		this.drawHeads(scrolled);
		this.grid.fingers?.draw();
		this.grid.fetchTiles(need);
	}
	private drawLine(x1: number, y1: number, x2: number, y2: number): void {
		this.ctx.beginPath();
		this.ctx.moveTo(x1, y1);
		this.ctx.lineTo(x2, y2);
		this.ctx.stroke();
	}
	private drawPane(pane: Pane): void {
		const { r1, r2, c1, c2 } = pane;
		const { ctx, palette } = this;
		const { view } = this.grid;
		const hairline = 1 / this.grid.zoom;
		const merges = view.merges.filter(merged => overlap(merged, pane));
		const covered = (r: number, c: number) => merges.length > 0 && merges.some(merged => isInside(merged, r, c));
		const lefts: number[] = [];
		const tops: number[] = [];
		for (let c = c1; c <= c2 + 1; c++) {
			lefts.push(this.grid.x(c));
		}
		if (c2 + 1 === this.grid.frozen.c) {
			lefts[lefts.length - 1] = this.grid.headWidth + this.grid.cols.start(c2 + 1);
		}
		for (let r = r1; r <= r2 + 1; r++) {
			tops.push(this.grid.y(r));
		}
		if (r2 + 1 === this.grid.frozen.r) {
			tops[tops.length - 1] = this.grid.headHeight + this.grid.rows.start(r2 + 1);
		}
		if (!view.bare) {
			this.drawCellLines(pane, lefts, tops);
		}
		const painted: Painted[] = [];
		const add = (cell: Painted | undefined) => {
			if (cell) {
				painted.push(cell);
			}
		};
		for (let i = 0; i < tops.length - 1; i++) {
			for (let j = 0; j < lefts.length - 1; j++) {
				const r = r1 + i;
				const c = c1 + j;
				if (!covered(r, c)) {
					add(this.drawBackground(r, c, { x: lefts[j], y: tops[i], w: lefts[j + 1] - lefts[j], h: tops[i + 1] - tops[i] }));
				}
			}
		}
		for (const merged of merges) {
			const box = this.grid.boxOf(merged);
			ctx.fillStyle = palette.bg;
			ctx.fillRect(box.x, box.y, box.w - hairline, box.h - hairline);
			add(this.drawBackground(merged.r1, merged.c1, box));
		}
		for (let i = 0; i < tops.length - 1; i++) {
			const r = r1 + i;
			if (tops[i + 1] - tops[i] && !this.grid.cell(r, c1)?.text && !covered(r, c1)) {
				add(this.textFromLeft(r, c1, tops[i], tops[i + 1] - tops[i]));
			}
		}
		ctx.save();
		for (const cell of painted) {
			if (cell.shown.text && !cell.shown.extra?.bare) {
				this.drawText(cell, c2);
			}
			if (cell.shown.extra?.icon) {
				this.drawIcon(cell.shown.extra.icon, cell);
			}
			if (cell.shown.extra?.picture) {
				this.drawPicture(cell.shown.extra.picture, cell);
			}
		}
		ctx.restore();
		for (const cell of painted) {
			this.drawBorders(cell, merges);
		}
		this.drawPageBreaks(pane);
		this.drawFilterButtons(pane);
		if (view.things.length) {
			ctx.save();
			const scrolledX = c2 < this.grid.frozen.c ? 0 : this.grid.scrollX;
			const scrolledY = r2 < this.grid.frozen.r ? 0 : this.grid.scrollY;
			this.grid.things.draw(scrolledX - this.grid.headWidth, scrolledY - this.grid.headHeight, this.grid.width, this.grid.height);
			ctx.restore();
		}
		this.drawSelection(pane);
	}
	private drawCellLines({ x1, y1, x2, y2 }: Pane, lefts: number[], tops: number[]): void {
		const { ctx } = this;
		const hairline = 1 / this.grid.zoom;
		ctx.strokeStyle = this.palette.line;
		ctx.lineWidth = hairline;
		ctx.beginPath();
		for (const x of lefts) {
			ctx.moveTo(x - hairline / 2, y1);
			ctx.lineTo(x - hairline / 2, y2);
		}
		for (const y of tops) {
			ctx.moveTo(x1, y - hairline / 2);
			ctx.lineTo(x2, y - hairline / 2);
		}
		ctx.stroke();
	}
	/** Colour, bar and mark of a cell; its text comes later, over the cells beside it. */
	private drawBackground(r: number, c: number, box: Box): Painted | undefined {
		const { ctx, palette } = this;
		const { x, y, w, h } = box;
		const hairline = 1 / this.grid.zoom;
		const shown = this.grid.cell(r, c);
		if (!shown || !w || !h) {
			return undefined;
		}
		const own = this.grid.looks[shown.lookIndex] ?? PLAIN_LOOK;
		const look = shown.extra?.look ? { ...own, ...shown.extra.look } : own;
		if (look.fill) {
			ctx.fillStyle = look.fill;
			ctx.fillRect(x - hairline, y - hairline, w + hairline, h + hairline);
		}
		if (shown.extra?.bar) {
			this.drawBar(shown.extra.bar, box);
		}
		if (shown.flags & MARKED) {
			ctx.fillStyle = `${palette.mark}2e`;
			ctx.fillRect(x, y, w - hairline, h - hairline);
		}
		return { r, c, shown, look, x, y, w, h, fill: look.fill };
	}
	/** The bar a rule gives a value, solid or fading out, from the zero line when there is one. */
	private drawBar(bar: NonNullable<NonNullable<Shown['extra']>['bar']>, { x, y, w, h }: Box): void {
		const { ctx, palette } = this;
		const barWidth = w - 5;
		const barLeft = x + 2 + barWidth * bar.from;
		const length = Math.max(1, barWidth * (bar.to - bar.from));
		if (bar.solid) {
			ctx.fillStyle = `${bar.color}b0`;
		} else {
			const gradient = ctx.createLinearGradient(barLeft, 0, barLeft + length, 0);
			gradient.addColorStop(bar.zero !== undefined && bar.from < bar.zero ? 1 : 0, `${bar.color}c0`);
			gradient.addColorStop(bar.zero !== undefined && bar.from < bar.zero ? 0 : 1, `${bar.color}38`);
			ctx.fillStyle = gradient;
		}
		ctx.fillRect(barLeft, y + 2, length, h - 5);
		if (bar.zero !== undefined) {
			ctx.strokeStyle = palette.headFg;
			ctx.lineWidth = 1 / this.grid.zoom;
			ctx.setLineDash([2, 2]);
			this.drawLine(x + 2 + barWidth * bar.zero, y + 1, x + 2 + barWidth * bar.zero, y + h - 2);
			ctx.setLineDash([]);
		}
	}
	/** Text that starts left of what is seen and runs into it. */
	private textFromLeft(r: number, firstCol: number, y: number, h: number): Painted | undefined {
		for (let c = firstCol - 1; c >= Math.max(0, firstCol - 12); c--) {
			const shown = this.grid.cell(r, c);
			if (shown?.text) {
				if ((shown.flags & 7) === 2) {
					return {
						r,
						c,
						shown,
						look: this.grid.looks[shown.lookIndex] ?? PLAIN_LOOK,
						x: this.grid.x(c),
						y,
						w: this.grid.cols.size(c),
						h,
					};
				}
				break;
			}
		}
		return undefined;
	}
	private drawPageBreaks({ r1, r2, c1, c2, x1, y1, x2, y2 }: Pane): void {
		const { ctx, palette } = this;
		const { breaks } = this.grid.view;
		if (!breaks) {
			return;
		}
		ctx.strokeStyle = palette.accent;
		ctx.lineWidth = 1;
		ctx.setLineDash([6, 4]);
		for (const r of breaks.rows) {
			if (r >= r1 && r <= r2) {
				this.drawLine(x1, this.grid.y(r) - 0.5, x2, this.grid.y(r) - 0.5);
			}
		}
		for (const c of breaks.cols) {
			if (c >= c1 && c <= c2) {
				this.drawLine(this.grid.x(c) - 0.5, y1, this.grid.x(c) - 0.5, y2);
			}
		}
		ctx.setLineDash([]);
	}
	private drawFilterButtons({ r1, r2, c1, c2 }: Pane): void {
		const { ctx, palette } = this;
		const { filter } = this.grid.view;
		if (!filter || filter.area.r1 < r1 || filter.area.r1 > r2) {
			return;
		}
		const r = filter.area.r1;
		for (let c = Math.max(c1, filter.area.c1); c <= Math.min(c2, filter.area.c2); c++) {
			const x = this.grid.x(c) + this.grid.cols.size(c) - 17;
			const y = this.grid.y(r) + this.grid.rows.size(r) - 17;
			const isOn = filter.on.includes(c - filter.area.c1);
			ctx.fillStyle = isOn ? palette.accent : palette.head;
			ctx.strokeStyle = palette.edge;
			ctx.beginPath();
			ctx.roundRect(x, y, 15, 15, 3);
			ctx.fill();
			ctx.stroke();
			ctx.fillStyle = isOn ? '#fff' : palette.fg;
			ctx.beginPath();
			ctx.moveTo(x + 4, y + 6);
			ctx.lineTo(x + 11, y + 6);
			ctx.lineTo(x + 7.5, y + 10);
			ctx.fill();
		}
	}
	/** The picture an icon set gives a value. */
	private drawIcon(icon: { set: string; n: number }, place: Painted): void {
		const { ctx } = this;
		const key = icon.set + icon.n;
		let paths = this.iconPaths.get(key);
		if (!paths) {
			this.iconPaths.set(key, (paths = iconOf(icon.set, icon.n).map(stroke => ({ ...stroke, path: new Path2D(stroke.d) }))));
		}
		const scale = Math.min(15, place.h - 3) / 16;
		if (scale < 0.3) {
			return;
		}
		ctx.save();
		ctx.beginPath();
		ctx.rect(place.x, place.y, place.w - 1, place.h - 1);
		ctx.clip();
		ctx.translate(
			place.x + 2,
			place.look.v === 'top'
				? place.y + 1
				: place.look.v === 'center'
					? place.y + (place.h - 16 * scale) / 2
					: place.y + place.h - 16 * scale - 2,
		);
		ctx.scale(scale, scale);
		ctx.lineCap = ctx.lineJoin = 'round';
		for (const stroke of paths) {
			if (stroke.fill) {
				ctx.fillStyle = stroke.fill;
				ctx.fill(stroke.path);
			}
			if (stroke.line) {
				ctx.strokeStyle = stroke.line;
				ctx.lineWidth = stroke.w ?? 1;
				ctx.stroke(stroke.path);
			}
		}
		ctx.restore();
	}
	/** A picture that fills its cell as far as it keeps its shape. */
	private drawPicture(part: string, { x, y, w, h, look }: Painted): void {
		const image = this.grid.things.picture(part, { part });
		if (!image || w < 4 || h < 4) {
			return;
		}
		const scale = Math.min((w - 3) / image.width, (h - 3) / image.height);
		const width = image.width * scale;
		const height = image.height * scale;
		const left = look.h === 'left' ? x + 1 : look.h === 'right' ? x + w - 2 - width : x + (w - 1 - width) / 2;
		this.ctx.drawImage(image, left, y + (h - 1 - height) / 2, width, height);
	}
	private drawText(place: Painted, lastCol: number): void {
		const { ctx } = this;
		const { look, shown, h: height } = place;
		const kind = shown.flags & 7;
		const font = this.grid.measure.font(look);
		const { x, w: width } = place;
		const { text } = shown;
		let maxWidth: number | undefined;
		const padding = 3 + (look.indent ?? 0) * 9;
		const align = alignOf(look, kind);
		const size = (look.size * 4) / 3;
		const step = size * 1.25;
		const color = this.textColor(place);
		ctx.fillStyle = color;
		let lines = [text];
		const turned = look.turn && look.turn !== 255 ? (look.turn > 90 ? look.turn - 90 : -look.turn) : 0;
		const runs = turned || look.turn === 255 ? undefined : shown.extra?.runs;
		const letters = runs && linesOfLetters(this.grid.measure, text, runs, look, look.wrap ? width - padding - 3 : undefined);
		if (letters) {
			lines = [];
		} else if ((look.wrap && kind === 2) || look.turn === 255) {
			lines = look.turn === 255 ? [...text] : this.grid.measure.wrapText(font, text, width - padding - 3);
		} else if (
			kind === 1 &&
			this.grid.measure.textWidth(font, text) > width - 4 &&
			this.grid.measure.textWidth(font, text) * 0.78 <= width - 4 &&
			!turned &&
			!(look.fmt === 'General' && text.includes('.'))
		) {
			maxWidth = width - 4;
		} else if (kind === 1 && this.grid.measure.textWidth(font, text) > width - 4 && !turned) {
			lines = [this.fittingNumber(text, look, font, width)];
		} else if (text.includes('\n')) {
			lines = [text.replace(/\n/g, ' ')];
		}
		const overflow =
			kind === 2 && !look.wrap && !turned ? (letters ? letters[0].width : this.grid.measure.textWidth(font, lines[0])) + padding : 0;
		const { left, right } = this.textRoom(place, align, overflow, lastCol);
		/* on a phone zoomed out there are thousands of them: only what may run over its cell is cut */
		const isWithin =
			!!this.grid.fingers && !turned && step < height && (kind === 1 || (kind === 2 && !look.wrap && overflow < width - 2));
		if (!isWithin) {
			ctx.save();
			ctx.beginPath();
			ctx.rect(left, place.y, right - left - 1, height - 1);
			ctx.clip();
		}
		if (right > x + width && !place.fill) {
			this.clearLines(place, Math.min(right, x + overflow) - 1);
			ctx.fillStyle = color;
		}
		ctx.font = font;
		const textHeight = letters ? letters.reduce((sum, line) => sum + line.height, 0) : lines.length * step;
		const top =
			look.v === 'top' || ((letters ?? lines).length > 1 && textHeight > height)
				? place.y + 1
				: look.v === 'center' || look.v === 'distributed'
					? place.y + (height - textHeight) / 2
					: place.y + height - textHeight - 1;
		if (turned) {
			ctx.translate(x + width / 2, place.y + height / 2);
			ctx.rotate((turned * Math.PI) / 180);
			ctx.textAlign = 'center';
			ctx.fillText(lines[0], 0, size * 0.35);
			ctx.restore();
			return;
		}
		const textX = align === 'left' ? x + padding : align === 'right' ? x + width - padding : x + width / 2;
		if (letters) {
			this.drawLetters(letters, place, align, textX, top);
		}
		ctx.textAlign = align;
		lines.forEach((line, index) => {
			const y = top + index * step + size * 0.98;
			if (y < place.y || y - size > place.y + height) {
				return;
			}
			ctx.fillText(line, textX, y, maxWidth);
			if (look.underline || look.strike || (shown.flags & HAS_LINK && !look.color)) {
				const lineWidth = this.grid.measure.textWidth(font, line);
				const lineLeft = align === 'left' ? textX : align === 'right' ? textX - lineWidth : textX - lineWidth / 2;
				if (look.underline || shown.flags & HAS_LINK) {
					ctx.fillRect(lineLeft, y + 2, lineWidth, 1);
				}
				if (look.strike) {
					ctx.fillRect(lineLeft, y - size * 0.3, lineWidth, 1);
				}
			}
		});
		if (!isWithin) {
			ctx.restore();
		}
	}
	/** Lines whose letters have looks of their own. */
	private drawLetters(lines: LettersLine[], place: Painted, align: Align, textX: number, top: number): void {
		const { ctx } = this;
		ctx.textAlign = 'left';
		let lineTop = top;
		for (const line of lines) {
			let left = align === 'left' ? textX : align === 'right' ? textX - line.width : textX - line.width / 2;
			const y = lineTop + (line.height / 1.25) * 0.98;
			lineTop += line.height;
			if (y < place.y || lineTop - line.height > place.y + place.h) {
				continue;
			}
			for (const { text, look, font, size, width, lift } of line.pieces) {
				ctx.font = font;
				ctx.fillStyle = this.textColor({ ...place, look });
				ctx.fillText(text, left, y - lift);
				if (look.underline) {
					ctx.fillRect(left, y + 2, width, 1);
				}
				if (look.strike) {
					ctx.fillRect(left, y - lift - size * 0.3, width, 1);
				}
				left += width;
			}
		}
	}
	private textColor({ look, shown, fill }: Painted): string {
		const { palette } = this;
		const behind = fill ?? palette.bg;
		return shown.extra?.color
			? readable(shown.extra.color, behind)
			: look.color
				? readable(look.color, behind)
				: shown.flags & HAS_LINK
					? palette.link
					: fill
						? readableInkOn(fill)
						: palette.fg;
	}
	/** A number that is too wide is shortened as far as its format allows; when that is not enough, the cell is filled with signs. */
	private fittingNumber(text: string, look: Look, font: string, width: number): string {
		const widthOf = (shown: string) => this.grid.measure.textWidth(font, shown);
		const room = width - 4;
		if (look.fmt === 'General' && /[.eE]/.test(text) && !/[eE]/.test(text)) {
			const number = Number(text);
			for (let digits = 10; digits >= 0; digits--) {
				const shorter = String(+number.toFixed(digits));
				if (widthOf(shorter) <= room) {
					text = shorter;
					break;
				}
			}
		}
		if (look.fmt === 'General' && widthOf(text) > room) {
			for (let digits = 5; digits >= 0; digits--) {
				const shorter =
					String(+Number(text).toExponential(digits).split('e')[0]) +
					Number(text)
						.toExponential(digits)
						.replace(/^[^e]*e([+-])(\d)$/, 'E$10$2')
						.replace(/^[^e]*e/, 'E');
				if (widthOf(shorter) <= room) {
					text = shorter;
					break;
				}
			}
		}
		if (widthOf(text) > room) {
			text = '#'.repeat(Math.max(1, Math.floor((width - 5) / widthOf('#'))));
		}
		return text;
	}
	/** How far a text may run over the empty cells beside its own. */
	private textRoom(place: Painted, align: Align, overflow: number, lastCol: number): { left: number; right: number } {
		const { x, w: width } = place;
		let right = x + width;
		let left = x;
		if (overflow > width - 2) {
			if (align !== 'right') {
				for (let c = place.c + 1; c <= lastCol && right < x + overflow; c++) {
					if (this.grid.cell(place.r, c)?.text || this.grid.mergeAt(place.r, c)) {
						break;
					}
					right += this.grid.cols.size(c);
				}
			}
			if (align !== 'left') {
				for (let c = place.c - 1; c >= 0 && left > x + width - overflow; c--) {
					if (this.grid.cell(place.r, c)?.text || this.grid.mergeAt(place.r, c)) {
						break;
					}
					left -= this.grid.cols.size(c);
				}
			}
		}
		return { left, right };
	}
	/** Takes the lines between the cells away that a text runs over. */
	private clearLines(place: Painted, end: number): void {
		const { ctx } = this;
		ctx.fillStyle = this.palette.bg;
		for (let c = place.c + 1, edge = place.x + place.w; edge < end; c++) {
			const neighbour = this.grid.cell(place.r, c);
			if (!(neighbour && (this.grid.looks[neighbour.lookIndex]?.fill || neighbour.flags & MARKED))) {
				ctx.fillRect(edge - 1.5, place.y, 2.5, place.h - 1 / this.grid.zoom);
			}
			edge += this.grid.cols.size(c);
		}
	}
	private drawBorders(place: Painted, merges: Area[]): void {
		const { ctx, palette } = this;
		const { look, x, y, w: width, h: height, shown } = place;
		const hairline = 1 / this.grid.zoom;
		const drawEdge = (edge: Look['left'], x1: number, y1: number, x2: number, y2: number) => {
			if (!edge) {
				return;
			}
			const thickness = edge.style === 'medium' || /^medium/.test(edge.style) ? 2 : edge.style === 'thick' ? 3 : 1;
			ctx.strokeStyle = !edge.color ? palette.fg : palette.dark ? readable(edge.color, place.fill ?? palette.bg, 1.6) : edge.color;
			ctx.lineWidth = thickness * Math.max(hairline, 0.8);
			ctx.setLineDash(/dash/i.test(edge.style) ? [4, 2] : edge.style === 'dotted' || edge.style === 'hair' ? [1, 1.5] : []);
			if (edge.style === 'double') {
				const offsetX = x1 === x2 ? 1 : 0;
				const offsetY = 1 - offsetX;
				this.drawLine(x1 - offsetX, y1 - offsetY, x2 - offsetX, y2 - offsetY);
				this.drawLine(x1 + offsetX, y1 + offsetY, x2 + offsetX, y2 + offsetY);
			} else {
				this.drawLine(x1, y1, x2, y2);
			}
		};
		const merged = merges.find(area => area.r1 === place.r && area.c1 === place.c);
		const cornerLook = merged ? this.grid.looks[this.grid.cell(merged.r2, merged.c2)?.lookIndex ?? 0] : look;
		const half = hairline / 2;
		if (look.left || look.right || look.top || look.bottom || cornerLook?.right || cornerLook?.bottom) {
			drawEdge(look.left, x - half, y - hairline, x - half, y + height);
			drawEdge(look.top, x - hairline, y - half, x + width, y - half);
			drawEdge(merged ? (cornerLook?.right ?? look.right) : look.right, x + width - half, y - hairline, x + width - half, y + height);
			drawEdge(
				merged ? (cornerLook?.bottom ?? look.bottom) : look.bottom,
				x - hairline,
				y + height - half,
				x + width,
				y + height - half,
			);
			ctx.setLineDash([]);
		}
		if (shown.flags & HAS_NOTE) {
			ctx.fillStyle = palette.warn;
			ctx.beginPath();
			ctx.moveTo(x + width - 7, y);
			ctx.lineTo(x + width - 1, y);
			ctx.lineTo(x + width - 1, y + 6);
			ctx.fill();
		}
		if (shown.flags & IS_OLD) {
			ctx.fillStyle = palette.warn;
			ctx.beginPath();
			ctx.arc(x + 4, y + 4, 2, 0, 7);
			ctx.fill();
		}
	}
	/** The selection, what waits to be pasted, and the places a formula being typed names. */
	private drawSelection({ x1, y1, x2, y2 }: Pane): void {
		const { ctx, palette } = this;
		const frozen = this.grid.frozen;
		const strokeBox = (box: Box) => {
			if (box.w > 0 && box.h > 0) {
				ctx.strokeRect(box.x, box.y, box.w - 1, box.h - 1);
			}
		};
		/* cells rolled away do not show over the frozen ones */ const visibleBox = (area: Area) => {
			const box = this.grid.boxOf(area);
			const left = Math.max(
				box.x,
				x1 - 9,
				frozen.c && area.c1 >= frozen.c ? this.grid.headWidth + this.grid.cols.start(frozen.c) : -9,
			);
			const top = Math.max(
				box.y,
				y1 - 9,
				frozen.r && area.r1 >= frozen.r ? this.grid.headHeight + this.grid.rows.start(frozen.r) : -9,
			);
			return { x: left, y: top, w: Math.min(box.x + box.w, x2 + 9) - left, h: Math.min(box.y + box.h, y2 + 9) - top };
		};
		const last = this.grid.ranges.length - 1;
		const activeArea = this.grid.mergeAt(this.grid.active.r, this.grid.active.c) ?? oneCell(this.grid.active.r, this.grid.active.c);
		const filledArea = this.grid.info?.array;
		if (filledArea?.spill && !isOneCell(filledArea) && !this.grid.editor.edit) {
			ctx.strokeStyle = palette.accent;
			ctx.lineWidth = 1;
			ctx.globalAlpha = 0.6;
			strokeBox(visibleBox(filledArea));
			ctx.globalAlpha = 1;
		}
		this.grid.ranges.forEach((area, i) => {
			const box = visibleBox(area);
			if (box.w <= 0 || box.h <= 0) {
				return;
			}
			if (!isOneCell(area) || this.grid.ranges.length > 1) {
				ctx.save();
				ctx.beginPath();
				ctx.rect(box.x, box.y, box.w, box.h);
				if (i === last) {
					const activeBox = this.grid.boxOf(activeArea);
					ctx.rect(activeBox.x, activeBox.y, activeBox.w, activeBox.h);
				}
				ctx.clip('evenodd');
				ctx.globalAlpha = 0.16;
				ctx.fillStyle = palette.accent;
				ctx.fillRect(box.x, box.y, box.w, box.h);
				ctx.restore();
			}
			ctx.strokeStyle = palette.accent;
			ctx.lineWidth = i === last ? 2 : 1;
			ctx.strokeRect(box.x - 0.5, box.y - 0.5, box.w, box.h);
			if (
				i === last &&
				!this.grid.fingers &&
				!this.grid.file.readonly &&
				!this.grid.editor.edit &&
				area.r2 < MAX_ROWS - 1 &&
				area.c2 < MAX_COLS - 1
			) {
				const box = this.grid.boxOf(area);
				ctx.fillStyle = palette.accent;
				ctx.strokeStyle = palette.bg;
				ctx.lineWidth = 1;
				ctx.fillRect(box.x + box.w - 4, box.y + box.h - 4, 7, 7);
				ctx.strokeRect(box.x + box.w - 4.5, box.y + box.h - 4.5, 7, 7);
			}
		});
		this.drawListButton();
		if (this.grid.brush?.s === this.grid.id) {
			const box = visibleBox(this.grid.brush.area);
			ctx.strokeStyle = palette.accent;
			ctx.lineWidth = 1.5;
			ctx.setLineDash([2, 3]);
			strokeBox(box);
			ctx.setLineDash([]);
		}
		if (this.grid.copied?.s === this.grid.id) {
			const box = visibleBox(this.grid.copied.area);
			ctx.strokeStyle = palette.fg;
			ctx.lineWidth = 1.5;
			ctx.setLineDash([5, 4]);
			strokeBox(box);
			ctx.setLineDash([]);
		}
		if (this.grid.editor.edit && this.grid.editor.editField.value.startsWith('=')) {
			this.grid.editor.references().forEach((reference, index) => {
				if (reference.s !== this.grid.id) {
					return;
				}
				const box = visibleBox(reference.area);
				ctx.strokeStyle = REFERENCE_COLORS[index % REFERENCE_COLORS.length];
				ctx.lineWidth = 2;
				strokeBox(box);
				ctx.globalAlpha = 0.1;
				ctx.fillStyle = REFERENCE_COLORS[index % REFERENCE_COLORS.length];
				if (box.w > 0 && box.h > 0) {
					ctx.fillRect(box.x, box.y, box.w, box.h);
				}
				ctx.globalAlpha = 1;
			});
		}
	}
	private drawListButton(): void {
		const { ctx, palette } = this;
		const arrow = listButtonBox(this.grid);
		if (!arrow) {
			return;
		}
		ctx.fillStyle = palette.head;
		ctx.strokeStyle = palette.edge;
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.roundRect(arrow.x, arrow.y, arrow.w, arrow.h, 3);
		ctx.fill();
		ctx.stroke();
		ctx.fillStyle = palette.fg;
		ctx.beginPath();
		const middle = arrow.x + arrow.w / 2;
		ctx.moveTo(middle - 3.5, arrow.y + arrow.h / 2 - 2);
		ctx.lineTo(middle + 3.5, arrow.y + arrow.h / 2 - 2);
		ctx.lineTo(middle, arrow.y + arrow.h / 2 + 2.5);
		ctx.fill();
	}
	/** The headings of the scrolled part and of what is frozen before it. */
	private drawHeads({ r1, r2, c1, c2, x1, y1, x2: width, y2: height }: Pane): void {
		const { ctx, palette } = this;
		const { frozen, headWidth, headScale } = this.grid;
		ctx.fillStyle = palette.head;
		ctx.fillRect(0, 0, width, this.grid.headHeight);
		ctx.fillRect(0, 0, headWidth, height);
		ctx.font = this.headFont(11.5 * headScale);
		ctx.textAlign = 'center';
		ctx.lineWidth = 1 / this.grid.zoom;
		ctx.strokeStyle = palette.edge;
		for (let c = c1; c <= c2; c++) {
			this.drawColHead(c, x1);
		}
		for (let c = 0; c < frozen.c; c++) {
			this.drawColHead(c, headWidth);
		}
		if (headScale > 1) {
			/* the figures no larger than their rows */
			ctx.font = this.headFont(Math.min(11.5 * headScale, this.grid.view.baseH * 0.85));
		}
		for (let r = r1; r <= r2; r++) {
			this.drawRowHead(r, y1);
		}
		for (let r = 0; r < frozen.r; r++) {
			this.drawRowHead(r, this.grid.headHeight);
		}
		ctx.fillStyle = palette.head;
		ctx.fillRect(0, 0, headWidth, this.grid.headHeight);
		ctx.fillStyle = palette.headFg;
		ctx.globalAlpha = 0.4;
		ctx.beginPath();
		ctx.moveTo(headWidth - 4 * headScale, this.grid.headHeight - 12 * headScale);
		ctx.lineTo(headWidth - 4 * headScale, this.grid.headHeight - 4 * headScale);
		ctx.lineTo(headWidth - 12 * headScale, this.grid.headHeight - 4 * headScale);
		ctx.fill();
		ctx.globalAlpha = 1;
		this.drawLine(0, this.grid.headHeight - 0.5, width, this.grid.headHeight - 0.5);
		this.drawLine(headWidth - 0.5, 0, headWidth - 0.5, height);
		if (this.grid.view.groups) {
			this.drawGroups(this.grid.view.groups.r, true);
			this.drawGroups(this.grid.view.groups.c, false);
		}
	}
	private headFont(size: number): string {
		return `${size.toFixed(2)}px system-ui, sans-serif`;
	}
	/** The letters of a column; nothing of it shows left of `from`. */
	private drawColHead(c: number, from: number): void {
		const { ctx, palette } = this;
		const x = this.grid.x(c);
		const size = this.grid.cols.size(c);
		if (!size) {
			return;
		}
		ctx.save();
		ctx.beginPath();
		ctx.rect(from, 0, this.grid.width, this.grid.headHeight);
		ctx.clip();
		const isSelected = this.grid.ranges.some(area => c >= area.c1 && c <= area.c2);
		if (isSelected) {
			ctx.globalAlpha = 0.22;
			ctx.fillStyle = palette.accent;
			ctx.fillRect(x, this.grid.colGroupsHeight, size, HEAD_HEIGHT * this.grid.headScale);
			ctx.globalAlpha = 1;
		}
		ctx.fillStyle = isSelected ? palette.fg : palette.headFg;
		ctx.fillText(colLetters(c), x + size / 2, this.grid.colGroupsHeight + (HEAD_HEIGHT / 2 + 4.5) * this.grid.headScale);
		this.drawLine(
			x + size - 0.5 / this.grid.zoom,
			this.grid.colGroupsHeight + 4,
			x + size - 0.5 / this.grid.zoom,
			this.grid.headHeight,
		);
		if (c + 1 < MAX_COLS && !this.grid.cols.size(c + 1)) {
			ctx.fillStyle = palette.accent;
			ctx.fillRect(x + size - 2, 0, 2, this.grid.headHeight);
		}
		ctx.restore();
	}
	/** The number of a row; nothing of it shows above `from`. */
	private drawRowHead(r: number, from: number): void {
		const { ctx, palette } = this;
		const { headWidth } = this.grid;
		const y = this.grid.y(r);
		const size = this.grid.rows.size(r);
		if (!size) {
			return;
		}
		ctx.save();
		ctx.beginPath();
		ctx.rect(0, from, headWidth, this.grid.height);
		ctx.clip();
		const isSelected = this.grid.ranges.some(area => r >= area.r1 && r <= area.r2);
		if (isSelected) {
			ctx.globalAlpha = 0.22;
			ctx.fillStyle = palette.accent;
			ctx.fillRect(this.grid.rowGroupsWidth, y, headWidth - this.grid.rowGroupsWidth, size);
			ctx.globalAlpha = 1;
		}
		ctx.fillStyle = isSelected
			? palette.fg
			: this.grid.view.filter &&
				  this.grid.view.filter.on.length &&
				  isInside(this.grid.view.filter.area, r, this.grid.view.filter.area.c1)
				? palette.accent
				: palette.headFg;
		if (size > 8) {
			ctx.fillText(String(r + 1), (headWidth + this.grid.rowGroupsWidth) / 2, y + size / 2 + 4 * Math.min(1.4, this.grid.headScale));
		}
		if (r + 1 < MAX_ROWS && !this.grid.rows.size(r + 1)) {
			ctx.fillStyle = palette.accent;
			ctx.fillRect(this.grid.rowGroupsWidth, y + size - 2, headWidth - this.grid.rowGroupsWidth, 2);
		}
		this.drawLine(this.grid.rowGroupsWidth + 4, y + size - 0.5 / this.grid.zoom, headWidth, y + size - 0.5 / this.grid.zoom);
		ctx.restore();
	}
	/** The groups of rows or columns: a line along each, and a button on the row that closes it. */
	private drawGroups(groups: number[][], isRows: boolean): void {
		if (!groups.length) {
			return;
		}
		const { ctx, palette } = this;
		const { view } = this.grid;
		const axis = isRows ? this.grid.rows : this.grid.cols;
		const headEnd = isRows ? this.grid.headHeight : this.grid.headWidth;
		const limit = isRows ? this.grid.height : this.grid.width;
		const frozenCount = isRows ? this.grid.frozen.r : this.grid.frozen.c;
		const edge = headEnd + axis.start(frozenCount);
		const positionOf = (i: number) => (isRows ? this.grid.y(i) : this.grid.x(i));
		const line = (from: number, to: number, across: number) =>
			isRows ? this.drawLine(across, from, across, to) : this.drawLine(from, across, to, across);
		const scale = this.grid.headScale;
		const middleOf = (level: number) => ((level - 1) * GROUP_GAP + (GROUP_GAP + 1) / 2) * scale;
		const half = (GROUP_GAP > 13 ? 8 : 5) * scale;
		const button = (along: number, across: number, sign: string) => {
			const [x, y] = isRows ? [across, along] : [along, across];
			ctx.fillStyle = palette.bg;
			ctx.fillRect(x - half, y - half, 2 * half, 2 * half);
			ctx.strokeRect(x - half, y - half, 2 * half, 2 * half);
			ctx.fillStyle = palette.fg;
			ctx.fillText(sign, x, y + 0.7 * half);
		};
		ctx.save();
		ctx.beginPath();
		if (isRows) {
			ctx.rect(0, headEnd, this.grid.rowGroupsWidth, limit);
		} else {
			ctx.rect(headEnd, 0, limit, this.grid.colGroupsHeight);
		}
		ctx.clip();
		ctx.strokeStyle = palette.headFg;
		ctx.lineWidth = 1;
		ctx.font = this.headFont(2 * half);
		ctx.textAlign = 'center';
		for (const [first, last, level, isShut] of groups) {
			const across = middleOf(level);
			const buttonAt = view.above ? first - 1 : last + 1;
			const clamped = (i: number, position: number) => (i < frozenCount ? position : Math.max(edge, position));
			const groupStart = clamped(first, positionOf(first));
			const groupEnd = clamped(last, positionOf(last) + axis.size(last));
			const center = buttonAt < 0 ? -99 : positionOf(buttonAt) + axis.size(buttonAt) / 2;
			if (Math.max(groupEnd, center) < headEnd || Math.min(groupStart, center) > limit) {
				continue;
			}
			if (!isShut && groupEnd > groupStart) {
				line(Math.min(groupStart + 2, groupEnd), groupEnd, across);
			}
			if (buttonAt >= 0 && axis.size(buttonAt) && center >= clamped(buttonAt, center)) {
				button(center, across, isShut ? '+' : '\u2212');
			}
		}
		ctx.restore();
		ctx.strokeStyle = palette.headFg;
		ctx.lineWidth = 1;
		ctx.font = this.headFont(1.8 * half);
		const levels = Math.round(((isRows ? this.grid.rowGroupsWidth : this.grid.colGroupsHeight) / scale - 3) / GROUP_GAP);
		for (let i = 1; i <= levels; i++) {
			button(headEnd - 1.8 * half, middleOf(i), String(i));
		}
	}
}
