import { chartSvg } from '../charts/draw';
import { textWidth } from '../charts/measure';
import { showablePicture } from '../core/metafile';
import type { Book } from '../engine/book';
import type { Area } from '../engine/formula';
import { iconSvg } from '../engine/icons';
import type { Page } from '../engine/page';
import type { Sheet } from '../engine/sheet';
import { lettersOf, RAISED_SIZE } from '../engine/letters';
import { Runs, shownRuns } from '../engine/rich';
import type { Dress } from '../engine/rules';
import type { Edge, Look } from '../engine/styles';
import { chartOf, Corner, Thing, typeOf } from '../engine/things';
import type { Track } from '../engine/track';
import type { PrintAsk, PrintFrom } from './sheet-print';

export const POINTS_PER_PIXEL = 0.75;
export const FALLBACK_FONTS =
	'Calibri,Carlito,"Segoe UI","PingFang TC","Microsoft JhengHei","Microsoft YaHei","Noto Sans CJK TC",sans-serif';
/** The lines of cells, drawn when the page or the sheet asks for them. */
export const GRID_COLOR = '#b8b8b8';
export const escapeHtml = (text: string): string =>
	text.replace(/[&<>"]/g, sign => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[sign]!);
export const round2 = (number: number): string => String(+number.toFixed(2));
const isDark = (hex: string): boolean => {
	const [r, g, b] = [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
	return r * 0.299 + g * 0.587 + b * 0.114 < 110;
};

interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}
type Painted = ReturnType<Book['paint']>;
type Align = 'left' | 'center' | 'right';

/** Where a picture or a chart lies, in pixels of the sheet. */
export function boxOf(thing: Thing, rows: Track, cols: Track): Box {
	const positionOf = (corner: Corner) => ({
		x: cols.start(corner.c) + Math.min(corner.x, cols.size(corner.c)),
		y: rows.start(corner.r) + Math.min(corner.y, rows.size(corner.r)),
	});
	const start = positionOf(thing.from);
	const end =
		thing.size && (thing.hold || !thing.to)
			? { x: start.x + thing.size.w, y: start.y + thing.size.h }
			: thing.to
				? positionOf(thing.to)
				: { x: start.x + 200, y: start.y + 120 };
	return { ...start, w: Math.max(1, end.x - start.x), h: Math.max(1, end.y - start.y) };
}

/** Writes blocks of cells as HTML. All pages share it: a look is one class, and a picture or a chart is made once. */
export class CellPrinter {
	private readonly classNames = new Map<string, string>();
	private readonly cssRules: string[] = [
		'.g{position:absolute;overflow:hidden}.g svg{position:absolute;left:0;top:0;overflow:visible}.g p{position:absolute;margin:0;display:flex;box-sizing:border-box;padding:0 3px 1px;line-height:1.25;white-space:pre;color:#000}.g img{position:absolute}.g .c{position:absolute}.m{position:absolute;white-space:pre-wrap;line-height:1.2;font:10pt Calibri,Carlito,sans-serif}',
	];
	private readonly pictures = new Map<string, string>();
	private readonly charts = new Map<string, string>();
	private gradientCount = 0;

	constructor(
		readonly book: Book,
		readonly from: PrintFrom,
		private readonly ask: PrintAsk,
	) {}

	get css(): string {
		return this.cssRules.join('');
	}
	/** One block of cells with everything on it, in pixels of the sheet from its own corner. */
	block(sheet: Sheet, area: Area, page: Page): string {
		return new CellBlock(this, sheet, area).html(page);
	}
	classOf(style: string): string {
		let className = this.classNames.get(style);
		if (!className) {
			this.classNames.set(style, (className = `t${this.classNames.size}`));
			this.cssRules.push(`.g .${className}{${style}}`);
		}
		return className;
	}
	newGradientId(): string {
		return `b${this.gradientCount++}`;
	}
	fontCss(look: Look): string {
		return `font-family:"${look.font.replace(/[^\w\s\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7a3-]/g, '')}",${FALLBACK_FONTS};font-size:${round2(this.fontSize(look))}px${look.bold ? ';font-weight:bold' : ''}${look.italic ? ';font-style:italic' : ''}${look.underline || look.strike ? `;text-decoration:${look.underline ? 'underline ' : ''}${look.strike ? 'line-through' : ''}` : ''}`;
	}
	fontSize(look: Look): number {
		return (look.size / POINTS_PER_PIXEL) * (look.font === 'Calibri' ? this.ask.slim : 1);
	}
	textWidth(text: string, look: Look): number {
		return (
			textWidth(text, this.fontSize(look), look.bold) *
			(/^[-+\d.,%()\s$/:]*$/.test(text) ? (this.ask.digit[look.font] ?? 0.556) / 0.556 : 1)
		);
	}
	chart(sheet: Sheet, thing: Thing, box: Box): string {
		const key = `${sheet.id}|${thing.id}`;
		let svg = this.charts.get(key);
		if (!svg) {
			const id = `c${this.charts.size}`;
			svg = chartSvg(chartOf(this.book, thing), Math.round(box.w), Math.round(box.h), {
				ink: '#262626',
				font: FALLBACK_FONTS.replace(/"/g, "'"),
				paper: '#ffffff',
			})
				.replace(/\bid="/g, `id="${id}`)
				.replace(/url\(#/g, `url(#${id}`);
			this.charts.set(key, svg);
		}
		return svg;
	}
	/** The picture as an address of its own; empty where it cannot be shown. */
	pictureSource(sheet: Sheet, thing: Pick<Thing, 'part' | 'data' | 'ext'> & { id?: number }): string {
		const key = thing.part ?? `${sheet.id}|${thing.id}`;
		let source = this.pictures.get(key);
		if (source === undefined) {
			const rawBytes = this.from.bytes(thing);
			const bytes = rawBytes && showablePicture(rawBytes);
			const type = bytes && typeOf(bytes, thing);
			this.pictures.set(key, (source = bytes && type ? `data:${type};base64,${Buffer.from(bytes).toString('base64')}` : ''));
		}
		return source;
	}
}

/** One block while it is written: fills, lines and texts are gathered and put under each other at the end. */
class CellBlock {
	private readonly book: Book;
	private readonly looks: Look[];
	private readonly rows: Track;
	private readonly cols: Track;
	private readonly originX: number;
	private readonly originY: number;
	private readonly width: number;
	private readonly height: number;
	private readonly merges: Area[];
	private readonly fillPaths = new Map<string, string[]>();
	private readonly linePaths = new Map<string, string[]>();
	/** Bars and icons of rules. */
	private readonly signs: string[] = [];
	private readonly texts: string[] = [];
	private readonly gridLines: string[] = [];

	constructor(
		private readonly printer: CellPrinter,
		private readonly sheet: Sheet,
		private readonly area: Area,
	) {
		this.book = printer.book;
		this.looks = this.book.styles.looks;
		const { rows, cols } = printer.from.sizes(sheet);
		this.rows = rows;
		this.cols = cols;
		this.originX = cols.start(area.c1);
		this.originY = rows.start(area.r1);
		this.width = cols.start(area.c2 + 1) - this.originX;
		this.height = rows.start(area.r2 + 1) - this.originY;
		this.merges = sheet.meta.merges.filter(
			merge => merge.r1 <= area.r2 && merge.r2 >= area.r1 && merge.c1 <= area.c2 && merge.c2 >= area.c1,
		);
	}

	html(page: Page): string {
		this.drawCells();
		this.drawTextFromTheLeft();
		if (page.lines) {
			this.drawGrid();
		}
		const things = this.sheet.meta.things.map(thing => this.thingHtml(thing));
		return `<svg width="${round2(this.width)}" height="${round2(this.height)}">${[...this.fillPaths].map(([color, paths]) => `<path fill="${color}" d="${paths.join('')}"/>`).join('')}${this.gridLines.length ? `<path fill="none" stroke="${GRID_COLOR}" d="${this.gridLines.join('')}"/>` : ''}${this.signs.join('')}${[...this.linePaths].map(([strokeKey, paths]) => `<path fill="none" ${strokeKey} d="${paths.join('')}"/>`).join('')}</svg>${this.texts.join('')}${things.join('')}`;
	}

	private mergeAt(r: number, c: number): Area | undefined {
		return this.merges.find(merge => r >= merge.r1 && r <= merge.r2 && c >= merge.c1 && c <= merge.c2);
	}
	private isEmpty(r: number, c: number): boolean {
		return c >= 0 && !this.book.shown(this.sheet, r, c) && !this.mergeAt(r, c);
	}
	private drawCells(): void {
		const { area, rows, cols, originX, originY, merges } = this;
		for (let r = area.r1; r <= area.r2; r++) {
			const h = rows.size(r);
			if (!h) {
				continue;
			}
			const y = rows.start(r) - originY;
			for (let c = area.c1; c <= area.c2; c++) {
				const w = cols.size(c);
				if (w && !(merges.length && this.mergeAt(r, c))) {
					this.drawCell(r, c, { x: cols.start(c) - originX, y, w, h });
				}
			}
		}
		for (const merge of merges) {
			const x = cols.start(merge.c1) - originX;
			const y = rows.start(merge.r1) - originY;
			this.drawCell(
				merge.r1,
				merge.c1,
				{ x, y, w: cols.start(merge.c2 + 1) - originX - x, h: rows.start(merge.r2 + 1) - originY - y },
				merge,
			);
		}
	}
	/** Text of a cell left of this page may reach into it. */
	private drawTextFromTheLeft(): void {
		const { area, rows, cols, originX, originY, book, sheet } = this;
		if (area.c1 <= 0) {
			return;
		}
		for (let r = area.r1; r <= area.r2; r++) {
			if (!rows.size(r) || !this.isEmpty(r, area.c1) || book.shown(sheet, r, area.c1)) {
				continue;
			}
			let c = area.c1 - 1;
			while (c > 0 && c > area.c1 - 40 && this.isEmpty(r, c)) {
				c--;
			}
			const neighbour = book.paint(sheet, r, c);
			if (neighbour.kind === 2 && !this.mergeAt(r, c) && !this.looks[neighbour.style].wrap && cols.size(c)) {
				this.drawCell(r, c, { x: cols.start(c) - originX, y: rows.start(r) - originY, w: cols.size(c), h: rows.size(r) });
			}
		}
	}
	private drawGrid(): void {
		const { area, rows, cols, gridLines } = this;
		for (let r = area.r1; r <= area.r2; r++) {
			const y = rows.start(r + 1) - this.originY - 0.5;
			if (rows.size(r)) {
				gridLines.push(`M0 ${round2(y)}H${round2(this.width)}`);
			}
		}
		for (let c = area.c1; c <= area.c2; c++) {
			const x = cols.start(c + 1) - this.originX - 0.5;
			if (cols.size(c)) {
				gridLines.push(`M${round2(x)} 0V${round2(this.height)}`);
			}
		}
		gridLines.push(`M.5 0V${round2(this.height)}M0 .5H${round2(this.width)}`);
	}
	private thingHtml(thing: Thing): string {
		const box = boxOf(thing, this.rows, this.cols);
		const x = box.x - this.originX;
		const y = box.y - this.originY;
		if (x >= this.width || y >= this.height || x + box.w <= 0 || y + box.h <= 0) {
			return '';
		}
		const placement = `left:${round2(x)}px;top:${round2(y)}px;width:${round2(box.w)}px;height:${round2(box.h)}px`;
		if (thing.kind === 'chart' && thing.xml) {
			return `<div class="c" style="${placement}">${this.printer.chart(this.sheet, thing, box)}</div>`;
		}
		if (thing.kind === 'picture') {
			const source = this.printer.pictureSource(this.sheet, thing);
			return source ? `<img style="${placement}" src="${source}">` : '';
		}
		return '';
	}

	private drawCell(r: number, c: number, box: Box, merge?: Area): void {
		const { looks } = this;
		const painted = this.book.paint(this.sheet, r, c);
		const dress = this.printer.from.dress(this.sheet, r, c, painted.style);
		const look = dress?.look ? { ...looks[painted.style], ...dress.look } : looks[painted.style];
		this.drawFill(look, box, !!merge);
		if (dress?.bar) {
			this.drawBar(dress.bar, box);
		}
		if (dress?.icon) {
			this.drawIcon(dress.icon, look, box);
		}
		this.drawEdges(look, box, merge);
		const picture = this.book.pictureAt(this.sheet, r, c);
		if (picture !== undefined) {
			this.drawPicture(picture, look, box);
		} else if (painted.text && !dress?.bare) {
			this.drawText(r, c, painted, look, box);
		}
	}
	/** A picture that fills its cell as far as it keeps its shape. */
	private drawPicture(part: string, look: Look, { x, y, w, h }: Box): void {
		const source = this.printer.pictureSource(this.sheet, { part });
		if (source && w > 3 && h > 3) {
			const side = look.h === 'left' || look.h === 'right' ? look.h : 'center';
			this.texts.push(
				`<img style="left:${round2(x + 1)}px;top:${round2(y + 1)}px;width:${round2(w - 3)}px;height:${round2(h - 3)}px;object-fit:contain;object-position:${side} center" src="${source}">`,
			);
		}
	}
	private drawFill(look: Look, { x, y, w, h }: Box, isMerged: boolean): void {
		if (look.fill && look.fill.toUpperCase() !== '#FFFFFF') {
			this.addPath(this.fillPaths, look.fill, `M${round2(x)} ${round2(y)}h${round2(w)}v${round2(h)}h${round2(-w)}z`);
		} else if (look.fill || isMerged) {
			this.addPath(
				this.fillPaths,
				'#fff',
				`M${round2(x + 0.5)} ${round2(y + 0.5)}h${round2(w - 1)}v${round2(h - 1)}h${round2(1 - w)}z`,
			);
		}
	}
	private drawBar(bar: NonNullable<Dress['bar']>, { x, y, w, h }: Box): void {
		const barRoom = w - 5;
		const gradientId = this.printer.newGradientId();
		const barX = x + 2 + barRoom * bar.from;
		const barWidth = Math.max(1, barRoom * (bar.to - bar.from));
		const isNegative = bar.zero !== undefined && bar.from < bar.zero;
		this.signs.push(
			bar.solid
				? `<rect x="${round2(barX)}" y="${round2(y + 2)}" width="${round2(barWidth)}" height="${round2(h - 5)}" fill="${bar.color}" fill-opacity=".7"/>`
				: `<linearGradient id="${gradientId}"><stop offset="${isNegative ? 1 : 0}" stop-color="${bar.color}" stop-opacity=".75"/><stop offset="${isNegative ? 0 : 1}" stop-color="${bar.color}" stop-opacity=".22"/></linearGradient><rect x="${round2(barX)}" y="${round2(y + 2)}" width="${round2(barWidth)}" height="${round2(h - 5)}" fill="url(#${gradientId})"/>`,
		);
		if (bar.zero !== undefined) {
			const zeroX = x + 2 + barRoom * bar.zero;
			this.drawEdge({ style: 'dashed', color: '#808080' }, zeroX, y + 1, zeroX, y + h - 2);
		}
	}
	private drawIcon(icon: NonNullable<Dress['icon']>, look: Look, { x, y, h }: Box): void {
		const iconScale = Math.min(15, h - 3) / 16;
		this.signs.push(
			`<g transform="translate(${round2(x + 2)} ${round2(look.v === 'top' ? y + 1 : look.v === 'center' ? y + (h - 16 * iconScale) / 2 : y + h - 16 * iconScale - 2)}) scale(${round2(iconScale)})">${iconSvg(icon.set, icon.n)}</g>`,
		);
	}
	/** The right and the lower edge of a merge are those of its last cell. */
	private drawEdges(look: Look, { x, y, w, h }: Box, merge?: Area): void {
		const lastLook = merge ? this.looks[this.book.styleAt(this.sheet, merge.r2, merge.c2)] : look;
		this.drawEdge(look.left, x - 0.5, y - 1, x - 0.5, y + h);
		this.drawEdge(look.top, x - 1, y - 0.5, x + w, y - 0.5);
		this.drawEdge(merge ? (lastLook.right ?? look.right) : look.right, x + w - 0.5, y - 1, x + w - 0.5, y + h);
		this.drawEdge(merge ? (lastLook.bottom ?? look.bottom) : look.bottom, x - 1, y + h - 0.5, x + w, y + h - 0.5);
	}
	private drawEdge(edge: Edge | undefined, x1: number, y1: number, x2: number, y2: number): void {
		if (!edge) {
			return;
		}
		const width = /^medium/.test(edge.style) ? 2 : edge.style === 'thick' ? 3 : edge.style === 'hair' ? 0.5 : 1;
		const dashes = /dash/i.test(edge.style) ? '4 2' : /^(dotted|hair)$/.test(edge.style) ? '1 1.5' : '';
		const strokeKey = `stroke="${edge.color ?? '#000'}" stroke-width="${width}"${dashes ? ` stroke-dasharray="${dashes}"` : ''}`;
		if (edge.style === 'double') {
			const dx = x1 === x2 ? 1 : 0;
			const dy = 1 - dx;
			this.addPath(
				this.linePaths,
				strokeKey,
				`M${round2(x1 - dx)} ${round2(y1 - dy)}L${round2(x2 - dx)} ${round2(y2 - dy)}M${round2(x1 + dx)} ${round2(y1 + dy)}L${round2(x2 + dx)} ${round2(y2 + dy)}`,
			);
		} else {
			this.addPath(this.linePaths, strokeKey, `M${round2(x1)} ${round2(y1)}L${round2(x2)} ${round2(y2)}`);
		}
	}
	private addPath(paths: Map<string, string[]>, key: string, path: string): void {
		const known = paths.get(key);
		if (known) {
			known.push(path);
		} else {
			paths.set(key, [path]);
		}
	}

	private drawText(r: number, c: number, painted: Painted, look: Look, box: Box): void {
		const { printer } = this;
		const { x, y, w, h } = box;
		const isNumber = painted.kind === 1;
		const align: Align =
			look.h === 'center' || look.h === 'centerContinuous'
				? 'center'
				: look.h === 'right'
					? 'right'
					: look.h
						? 'left'
						: isNumber
							? 'right'
							: painted.kind > 2
								? 'center'
								: 'left';
		const angle = look.turn && look.turn !== 255 ? (look.turn > 90 ? look.turn - 90 : -look.turn) : 0;
		const padding = 3 + (look.indent ?? 0) * 9;
		let text = painted.text;
		let squeeze = 1;
		let clipPath = '';
		const neededWidth = angle || (look.wrap && !isNumber) ? 0 : printer.textWidth(text, look) + padding + 1;
		if (isNumber && neededWidth > w) {
			if (neededWidth * 0.78 <= w) {
				squeeze = (w - 4) / (neededWidth - 4);
			} else {
				text = this.numberThatFits(text, look, w, padding);
			}
		} else if (neededWidth > w) {
			clipPath = this.clipOverEmptyCells(r, c, align, neededWidth - w);
			text = text.replace(/\n/g, ' ');
		}
		const runs = painted.kind === 2 && !angle && look.turn !== 255 ? this.book.runsAt(this.sheet, r, c) : undefined;
		/* what the whole cell is stays off its letters: each says all of its own */
		const style = `${printer.fontCss(runs ? { ...look, bold: false, italic: false, underline: false, strike: false } : look)};justify-content:${align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center'};text-align:${look.h === 'justify' ? 'justify' : align}${look.v === 'top' ? '' : `;align-items:${look.v === 'center' ? 'center' : 'flex-end'}`}${look.indent ? `;padding-${align === 'right' ? 'right' : 'left'}:${padding}px` : ''}${look.wrap && !isNumber ? ';white-space:pre-wrap;overflow-wrap:anywhere;overflow:hidden' : ''}${look.turn ? ';align-items:center;justify-content:center;padding:0' : ''}`;
		const plainColor = look.fill && isDark(look.fill) ? '#fff' : '';
		const color = painted.color ?? look.color ?? plainColor;
		const inner = angle
			? `<span style="transform:rotate(${angle}deg)">${escapeHtml(text.replace(/\n/g, ' '))}</span>`
			: runs
				? `<span style="min-width:0;max-width:100%">${this.lettersHtml(text, runs, look, plainColor || '#000')}</span>`
				: look.turn === 255
					? `<span style="white-space:pre-wrap;width:1em;text-align:center;line-height:1.1">${escapeHtml([...text].join('\n'))}</span>`
					: squeeze < 1
						? `<span style="transform:scaleX(${round2(squeeze)});transform-origin:${align === 'right' ? '100%' : '0'} 0">${escapeHtml(text)}</span>`
						: look.wrap && !isNumber
							? `<span style="min-width:0;max-width:100%">${escapeHtml(text)}</span>`
							: escapeHtml(text);
		this.texts.push(
			`<p class="${printer.classOf(style)}" style="left:${round2(x)}px;top:${round2(y)}px;width:${round2(w)}px;height:${round2(h)}px${color ? `;color:${color}` : ''}${clipPath}">${inner}</p>`,
		);
	}
	/** A text whose letters have looks of their own. */
	private lettersHtml(text: string, runs: Runs, look: Look, plainColor: string): string {
		const { printer } = this;
		return lettersOf(text, shownRuns(this.book.styles, runs), look)
			.map(piece => {
				const raised = piece.look.raised;
				const css = `${printer.fontCss(raised ? { ...piece.look, size: piece.look.size * RAISED_SIZE } : piece.look)};color:${piece.look.color ?? plainColor}${raised ? `;vertical-align:${raised === 'superscript' ? 'super' : 'sub'};line-height:0` : ''}`;
				return `<span class="${printer.classOf(css)}">${escapeHtml(piece.text)}</span>`;
			})
			.join('');
	}
	/** A number loses decimals before it becomes a row of #. */
	private numberThatFits(numberText: string, look: Look, width: number, padding: number): string {
		const { printer } = this;
		let text = numberText;
		if (look.fmt === 'General' && text.includes('.')) {
			for (let decimals = 9; decimals >= 0 && printer.textWidth(text, look) + padding > width; decimals--) {
				text = String(+Number(numberText).toFixed(decimals));
			}
		}
		if (printer.textWidth(text, look) + padding > width) {
			text = '#'.repeat(Math.max(1, Math.floor((width - 5) / (printer.fontSize(look) * 0.6))));
		}
		return text;
	}
	/** Text too long for its cell runs on over the empty ones beside it, and no further. */
	private clipOverEmptyCells(r: number, c: number, align: Align, missingWidth: number): string {
		let overRight = 0;
		let overLeft = 0;
		if (align !== 'right') {
			for (let next = c + 1; overRight < missingWidth && next < c + 60 && this.isEmpty(r, next); next++) {
				overRight += this.cols.size(next);
			}
		}
		if (align !== 'left') {
			for (let next = c - 1; overLeft < missingWidth && next > c - 60 && this.isEmpty(r, next); next--) {
				overLeft += this.cols.size(next);
			}
		}
		return `;clip-path:inset(0 ${round2(-overRight)}px 0 ${round2(-overLeft)}px)`;
	}
}
