import { show } from '../engine/format';
import type { Paint, Stroke } from '../slides/theme';
import { Chart, Font, Group, Marker, Series, seriesOf, Spot, Values } from './model';

export interface Box {
	l: number;
	t: number;
	r: number;
	b: number;
}
export type Point = [number, number];
type Anchor = 'start' | 'middle' | 'end';
/** How letters are drawn, with nothing left open. */
export type LetterLook = Required<Omit<Font, 'face'>> & { face?: string };
export interface PageLook {
	ink: string;
	font: string;
	/** What a chart lies on that says nothing of it (a sheet draws a card of its own). */ paper?: string;
}

const MARKER_SHAPES = ['diamond', 'square', 'triangle', 'x', 'star', 'circle', 'plus', 'dot', 'dash'];
const escapeXml = (text: string) =>
	text.replace(
		/[&<>"\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,
		char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? '',
	);
export const rounded = (number: number) => String(Math.round(number * 10) / 10);
export const pointList = (points: Point[]) => points.map(point => point.map(rounded).join(',')).join(' ');
export const brightnessOf = (color: string): number | undefined => {
	const match = /^#([0-9a-f]{6})/i.exec(color);
	const rgb = match
		? [0, 2, 4].map(i => parseInt(match[1].slice(i, i + 2), 16))
		: /^rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/.exec(color)?.slice(1).map(Number);
	return rgb && (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) / 255;
};

/** The picture while it is drawn, with the colours, lines and letters that the chart gives its parts. */
export class Canvas {
	/** The colour of words the file gives none. */
	readonly ink: string;
	readonly isDark: boolean;
	readonly baseSize: number;
	private readonly markup: string[] = [];
	private readonly definitions = new Map<string, string>();
	private readonly order: Map<Series, number>;
	constructor(
		readonly chart: Chart,
		readonly width: number,
		readonly height: number,
		private readonly look: PageLook,
	) {
		const background = chart.fill?.c ?? chart.fill?.g?.stops[0][1];
		const brightness = background ? brightnessOf(background) : undefined;
		this.isDark = brightness === undefined ? (brightnessOf(look.ink) ?? 0) > 0.6 : brightness < 0.45;
		this.ink =
			brightness === undefined || (brightnessOf(look.ink) ?? 0) > 0.6 === this.isDark
				? look.ink
				: this.isDark
					? '#f0f0f0'
					: '#404040';
		this.baseSize = chart.font.size ?? 13.33;
		this.order = new Map(seriesOf(chart).map((series, index) => [series, index]));
	}
	svg(): string {
		const { width, height } = this;
		return `<svg xmlns="http://www.w3.org/2000/svg" width="${rounded(width)}" height="${rounded(height)}" viewBox="0 0 ${rounded(width)} ${rounded(height)}" font-family="${escapeXml(this.chart.font.face ? `'${this.chart.font.face.replace(/['"]/g, '')}', ${this.look.font}` : this.look.font)}">${this.definitions.size ? `<defs>${[...this.definitions.values()].join('')}</defs>` : ''}${this.markup.join('')}</svg>`;
	}
	put(markup: string): void {
		this.markup.push(markup);
	}
	define(id: string, markup: string): void {
		this.definitions.set(id, markup);
	}

	// --- colours and lines ---
	/** Greys made for white paper are turned round on a dark page, or nobody could read them. */
	private readable(color: string): string {
		const brightness = brightnessOf(color);
		return brightness === undefined || this.chart.fill || !this.isDark || brightness > 0.35 ? color : this.ink;
	}
	/** Gridlines stay behind: light grey is loud on a dark page. */
	faint(line: Stroke | null | undefined): Stroke | null | undefined {
		return line && this.isDark && !this.chart.fill && (brightnessOf(line.c) ?? 0) > 0.6
			? { ...line, c: 'rgba(128,128,128,0.35)' }
			: line;
	}
	paint(paint: Paint | null | undefined): string {
		if (!paint) {
			return 'none';
		}
		if (paint.c) {
			return paint.c;
		}
		if (!paint.g) {
			return 'none';
		}
		const { a: angle, round: isRadial, stops } = paint.g;
		const key = `${angle}${isRadial}${stops.join('|')}`;
		let hash = 7;
		for (let i = 0; i < key.length; i++) {
			hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
		}
		const id = `g${hash.toString(36)}`;
		const stopElements = stops.map(([offset, color]) => `<stop offset="${rounded(offset)}%" stop-color="${color}"/>`).join('');
		const radians = (angle * Math.PI) / 180;
		const x = Math.cos(radians) / 2;
		const y = Math.sin(radians) / 2;
		this.define(
			id,
			isRadial
				? `<radialGradient id="${id}">${stopElements}</radialGradient>`
				: `<linearGradient id="${id}" x1="${(0.5 - x).toFixed(3)}" y1="${(0.5 - y).toFixed(3)}" x2="${(0.5 + x).toFixed(3)}" y2="${(0.5 + y).toFixed(3)}">${stopElements}</linearGradient>`,
		);
		return `url(#${id})`;
	}
	/** The attributes of a line. */
	pen(line: Stroke | null | undefined): string {
		return line
			? ` stroke="${this.readable(line.c)}" stroke-width="${rounded(line.w)}"${line.dash ? ` stroke-dasharray="${line.dash}"` : ''}${line.cap ? ' stroke-linecap="round"' : ''}`
			: '';
	}

	// --- pieces ---
	rect(x: number, y: number, width: number, height: number, fill: Paint | null | undefined, line?: Stroke | null, radius = 0): void {
		this.put(
			`<rect x="${rounded(x)}" y="${rounded(y)}" width="${rounded(Math.max(0, width))}" height="${rounded(Math.max(0, height))}"${radius ? ` rx="${radius}"` : ''} fill="${this.paint(fill)}"${this.pen(line)}/>`,
		);
	}
	line(x1: number, y1: number, x2: number, y2: number, line: Stroke | null | undefined): void {
		if (line) {
			this.put(`<line x1="${rounded(x1)}" y1="${rounded(y1)}" x2="${rounded(x2)}" y2="${rounded(y2)}"${this.pen(line)}/>`);
		}
	}
	marker(marker: Marker, x: number, y: number, color: string, series: Series): void {
		const shape = marker.shape === 'auto' ? MARKER_SHAPES[this.order.get(series)! % MARKER_SHAPES.length] : marker.shape;
		const radius = marker.size / 2;
		const fill = this.paint(marker.fill === undefined ? { c: color } : marker.fill);
		const line = marker.line === undefined ? { c: color, w: 1 } : marker.line;
		const pen = this.pen(line);
		const polygon = (points: Point[]) => this.put(`<polygon points="${pointList(points)}" fill="${fill}"${pen}/>`);
		const strokes = (path: string) => this.put(`<path d="${path}" fill="none"${this.pen(line ?? { c: color, w: 1 })}/>`);
		const left = rounded(x - radius);
		const right = rounded(x + radius);
		const top = rounded(y - radius);
		const bottom = rounded(y + radius);
		switch (shape) {
			case 'diamond':
				polygon([
					[x, y - radius],
					[x + radius, y],
					[x, y + radius],
					[x - radius, y],
				]);
				return;
			case 'square':
			case 'picture':
				this.rect(x - radius, y - radius, 2 * radius, 2 * radius, marker.fill === undefined ? { c: color } : marker.fill, line);
				return;
			case 'triangle':
				polygon([
					[x, y - radius],
					[x + radius, y + radius],
					[x - radius, y + radius],
				]);
				return;
			case 'x':
				strokes(`M${left} ${top}L${right} ${bottom}M${right} ${top}L${left} ${bottom}`);
				return;
			case 'star':
				strokes(`M${left} ${top}L${right} ${bottom}M${right} ${top}L${left} ${bottom}M${rounded(x)} ${top}V${bottom}`);
				return;
			case 'plus':
				strokes(`M${left} ${rounded(y)}H${right}M${rounded(x)} ${top}V${bottom}`);
				return;
			case 'dash':
				this.rect(x - radius, y - radius / 3, 2 * radius, (radius * 2) / 3, { c: color });
				return;
			case 'dot':
				this.rect(x - radius / 2, y - radius / 3, radius, (radius * 2) / 3, { c: color });
				return;
			default:
				this.put(`<circle cx="${rounded(x)}" cy="${rounded(y)}" r="${rounded(radius)}" fill="${fill}"${pen}/>`);
		}
	}

	// --- words ---
	font(font: Font, defaults: Font = {}): LetterLook {
		return {
			size: this.baseSize,
			color: this.chart.font.color ?? this.ink,
			bold: false,
			italic: false,
			turn: 0,
			...defaults,
			...(this.chart.font.bold !== undefined ? { bold: this.chart.font.bold } : {}),
			...font,
		} as LetterLook;
	}
	/** Text with its middle line at y; `turn` goes round the given point. */
	text(text: string, x: number, y: number, font: LetterLook, anchor: Anchor = 'middle', turn = 0): void {
		if (!text) {
			return;
		}
		const baseline = y + font.size * 0.35;
		this.put(
			`<text x="${rounded(x)}" y="${rounded(baseline)}" font-size="${rounded(font.size)}" fill="${this.readable(font.color)}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}${font.bold ? ' font-weight="bold"' : ''}${font.italic ? ' font-style="italic"' : ''}${font.face ? ` font-family="'${escapeXml(font.face.replace(/['"]/g, ''))}', ${escapeXml(this.look.font)}"` : ''}${turn ? ` transform="rotate(${rounded(turn)} ${rounded(x)} ${rounded(y)})"` : ''}>${escapeXml(text)}</text>`,
		);
	}
	lines(lines: string[], x: number, y: number, font: LetterLook): void {
		const lineHeight = font.size * 1.2;
		lines.forEach((line, index) => this.text(line, x, y + (index - (lines.length - 1) / 2) * lineHeight, font));
	}
	valueText(value: number | string | null, format: string): string {
		return value === null ? '' : show(value, format, this.chart.y1904).text.trim();
	}
	categoryText(categories: Values | undefined, index: number): string {
		const value = categories?.list[index];
		return value === undefined && !categories ? String(index + 1) : this.valueText(value ?? null, categories?.format ?? 'General');
	}
	/** The middle of something this large: where it was put by hand, or where it would be. */
	spot(at: Spot | undefined, width: number, height: number, x: number, y: number): Point {
		return [
			at?.x === undefined
				? x
				: at.isOffset
					? x + at.x * this.width
					: Math.max(width / 2, Math.min(this.width - width / 2, at.x * this.width + width / 2)),
			at?.y === undefined
				? y
				: at.isOffset
					? y + at.y * this.height
					: Math.max(height / 2, Math.min(this.height - height / 2, at.y * this.height + height / 2)),
		];
	}

	// --- what a series looks like ---
	color(series: Series, index?: number): string {
		const palette = this.chart.palette;
		return palette[(index ?? series.index) % palette.length] ?? '#4472c4';
	}
	fillOf(group: Group, series: Series, index: number): Paint | null {
		const look = series.points.get(index);
		const variesByPoint = group.vary && (group.series.length === 1 || group.kind === 'doughnut' || group.kind === 'pie');
		return look?.fill !== undefined
			? look.fill
			: series.fill !== undefined && !(variesByPoint && !series.fill?.c && !series.fill?.g)
				? series.fill
				: { c: this.color(series, variesByPoint ? index : undefined) };
	}
	strokeOf(group: Group, series: Series): Stroke | null {
		return series.line !== undefined
			? series.line
			: group.kind === 'scatter' && group.style === 'marker'
				? null
				: { c: this.color(series), w: group.kind === 'area' ? 0 : 2.5 };
	}
}
export const markerOf = (group: Group, series: Series): Marker | null =>
	series.marker !== undefined
		? series.marker
		: group.kind === 'line' || group.kind === 'scatter' || (group.kind === 'radar' && group.style === 'marker')
			? { shape: 'auto', size: 7 }
			: null;
