import { DOMOutputSpec, DOMSerializer, Mark, Node, Schema } from 'prosemirror-model';
import { attribute, childNamed, numberAttribute } from '../core/xml';
import { Here, valueOf } from '../word/fields';
import { mathml } from '../word/math';
import { endSign, rowSign } from '../word/track';
import { cropOf, Place, placeOf, Shape, shapesOf, turnOf } from '../word/picture';
import { parsedProperties, Line, Looks, RunLook, TableLook, tableLook } from '../word/looks';
import { Reader } from '../word/read';
import type { Draw } from '../word/schema';
import type { Paper } from '../word/section';
import { el, icon, readableInkOn, keyText, readable, t, readTheme } from './kit';

export const PT = 4 / 3;
export const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uff00-\uff65]/g;
const CJK_LETTER = new RegExp(CJK.source);
/** Fonts made for Chinese, Japanese or Korean: Word gives their lines three tenths more room than the font asks for. */
const EAST_ASIAN_FONT =
	/[\u2e80-\u9fff\uac00-\ud7af]|JhengHei|YaHei|SimSun|SimHei|KaiTi|KaiShu|DFKai|FangSong|MingLiU|DengXian|PingFang|Hiragino|Heiti|Songti|Mincho|Meiryo|Batang|Gulim|Dotum|Gungsuh|CJK|Source Han|Noto (Sans|Serif) (TC|SC|HK|JP|KR)|(MS|Yu|Malgun|UD|HG)\s?P?Gothic/i;
const FALLBACK = `Carlito,'Segoe UI','PingFang TC','Microsoft JhengHei','Noto Sans CJK TC',sans-serif`;
/** `auto`: once it was drawn, something keeps the height it had. Engines before Chromium 98 know the number alone. */
export const LAST_HEIGHT = CSS.supports('contain-intrinsic-height', 'auto 1px') ? 'auto ' : '';
/** Whether the lines of a grid can be counted in a stylesheet. */
const KNOWS_ROUND = CSS.supports('height', 'round(up, 1px, 1px)');
/** Moves and turns something as `translate` and `rotate` do, which engines before Chromium 104 do not know. */
const setMoved = (element: HTMLElement, name: 'translate' | 'rotate', value: string): void => {
	if (name in element.style) {
		element.style[name] = value;
	} else {
		(element.style as CSSStyleDeclaration).transform = value && `${name}(${value.replace(' ', ',')})`;
	}
};
export const shift = (element: HTMLElement, x: number, y: number): void => setMoved(element, 'translate', x || y ? `${x}px ${y}px` : '');
/** White paper, whatever the theme is; `undefined` for the theme's own colours. */
export const PAPER: Record<string, string> = { dark: '', bg: '#ffffff', fg: '#000000' };

/** How the parts of a document are drawn, in the editor, in headers and on paper alike. */
export class Brush implements Draw {
	hue: Record<string, string> = readTheme();
	/** Page by page; false: one long page as wide as the window. */
	paged = true;
	/** On a phone without pages: how wide the text is there, in pixels. */
	narrow = 0;
	/** The lines of the paper's grid, in points. */
	pitch = 0;
	/** Text sits in cells as in Word before 2013. */
	old = false;
	/** The first paper, in pixels: its width and the margins beside the text. */
	sheet = { w: 794, gl: 96, gr: 96 };
	private readonly ratios = new Map<string, number>();
	private readonly gauge = el('div', { class: 'gauge' }, el('span'));
	private readonly css = new Map<string, string>();
	schema!: Schema;
	pictures: Record<string, string> = {};
	/** Takes the measures of the paper; true when they are other ones. */
	lay(paper: Paper): boolean {
		const measures = { w: paper.w * PT, gl: paper.left * PT, gr: paper.right * PT };
		const isSame = JSON.stringify(measures) === JSON.stringify(this.sheet);
		this.sheet = measures;
		return !isSame;
	}
	private get room(): number {
		return (this.narrow || this.sheet.w - this.sheet.gl - this.sheet.gr) / PT;
	}
	constructor(public looks: Looks) {
		document.body.append(this.gauge);
	}
	/** Another look of everything: new styles, other colours. */
	clear(): void {
		this.css.clear();
		this.looks.clear();
	}
	/** On white paper every colour is what the file says; on a dark one it has to be readable. */
	ink(color: string, behind?: string): string {
		return !this.hue.dark && this.hue.bg === '#ffffff' ? color : readable(color, behind ?? this.hue.bg, this.hue.dark ? 4 : 1.05);
	}
	/** Fills are made for white paper; on a dark one a light fill is taken down so the text on it stays readable. */
	fill(color: string): string {
		if (!this.hue.dark || readableInkOn(color) === '#ffffff') {
			return color;
		}
		const key = `fill ${color}`;
		let mixed = this.css.get(key);
		if (mixed === undefined) {
			mixed = `color-mix(in srgb, ${color} 24%, ${this.hue.bg})`;
			mixed = (window as { officeCss?: (css: string) => string }).officeCss?.(mixed) ?? mixed;
			this.css.set(key, mixed);
		}
		return mixed;
	}
	private side(line: Line | undefined | null, name: string): string {
		return line ? `;border-${name}:${this.stroke(line)}` : '';
	}
	stroke(line: Line): string {
		return `${Math.max(1, Math.round(line.width * PT * (/double/i.test(line.style) ? 3 : 1)))}px ${/double/i.test(line.style) ? 'double' : /dot/i.test(line.style) ? 'dotted' : /dash/i.test(line.style) ? 'dashed' : 'solid'} ${line.color ? this.ink(line.color) : 'currentColor'}`;
	}
	/** How high a line of this font is, in parts of its size. */
	ratio(font: string, sign = 'x'): number {
		const key = `${font}|${sign}`;
		let ratio = this.ratios.get(key);
		if (ratio === undefined) {
			const gaugeText = this.gauge.firstChild as HTMLElement;
			gaugeText.textContent = sign;
			gaugeText.style.fontFamily = `'${font.replace(/['"\\;<>]/g, '')}',${FALLBACK}`;
			ratio = (gaugeText.getBoundingClientRect().height / 100 || 1.2) * (EAST_ASIAN_FONT.test(font) ? 1.3 : 1);
			this.ratios.set(key, ratio);
		}
		return ratio;
	}
	private high(look: RunLook, isCjk: boolean): number {
		const latinFont = look.font ?? look.asia ?? 'Times New Roman';
		const asiaFont = look.asia ?? latinFont;
		return isCjk ? Math.max(this.ratio(latinFont), this.ratio(asiaFont, '中')) : this.ratio(latinFont);
	}

	run(rpr: string): string {
		let css = this.css.get(rpr);
		if (css !== undefined) {
			return css;
		}
		const look = this.looks.run(rpr);
		css = this.looks.runCss(look, (color, behind) => this.ink(color, behind));
		if (look.font || look.asia || (look.size && this.pitch)) {
			const font = look.font ?? look.asia;
			const ratio = font ? `max(${this.ratio(font)}, calc(${this.ratio(look.asia ?? font, '中')} * var(--z)))` : 'var(--r)';
			css +=
				this.pitch && look.size
					? KNOWS_ROUND
						? `;line-height:calc(round(up, calc(${look.size}pt * ${ratio}), ${this.pitch}pt) * var(--f))`
						: `;line-height:calc(max(calc(${look.size}pt * ${ratio}), ${this.pitch}pt) * var(--f))`
					: font
						? `;line-height:calc(var(--f) * ${ratio})`
						: '';
		}
		if (this.css.size > 3000) {
			this.css.clear();
		}
		this.css.set(rpr, css);
		return css;
	}
	/** How high the lines of a paragraph are: what its CSS says, and one line in points. It depends on the text: Chinese letters are higher. */
	leading(node: Node): { z: string; r: string; css: string; high: number } {
		const ppr = node.attrs.ppr as string;
		const look = this.looks.para(ppr);
		const runLook = this.looks.full(ppr, '');
		const size = runLook.size ?? 11;
		const isCjk = CJK_LETTER.test(node.textContent);
		const factor = look.line ?? 1;
		const ratio = this.high(runLook, isCjk);
		const gridPitch = this.pitch && !look.loose ? this.pitch : 0;
		const natural = ratio * size;
		const ownHeight = gridPitch ? Math.ceil(natural / gridPitch - 0.02) * gridPitch * factor : natural * factor;
		const lineHeight = look.exact || (look.least && look.least > ownHeight ? look.least : ownHeight);
		return {
			z: isCjk ? '1' : '0',
			r: ratio.toFixed(4),
			css: look.exact || lineHeight !== ownHeight || gridPitch ? `${lineHeight}pt` : (factor * ratio).toFixed(4),
			high: lineHeight,
		};
	}
	/** After the text has changed: only what depends on it, so nothing that is being typed is drawn anew. */
	tune(element: HTMLElement, node: Node): void {
		const leading = this.leading(node);
		const style = element.style;
		if (style.getPropertyValue('--r') !== leading.r) {
			style.setProperty('--z', leading.z);
			style.setProperty('--r', leading.r);
			style.lineHeight = leading.css;
		}
		if (this.beside(node)) {
			/* a picture came to stand beside the text */
			element.classList.add('free');
		}
	}
	para(node: Node): DOMOutputSpec {
		const ppr = node.attrs.ppr as string;
		const look = this.looks.para(ppr);
		const runLook = this.looks.full(ppr, '');
		const leading = this.leading(node);
		const isBoxed = !!(look.back || look.top || look.bottom || look.leftLine || look.rightLine);
		const left = look.left ?? 0;
		const first = look.first ?? 0;
		const edgeWidth = (line: Line | undefined) => (line ? (line.space ?? 0) + line.width : 0);
		let css = `${this.looks.runCss(runLook, (color, behind) => this.ink(color, behind))};--f:${look.line ?? 1};--z:${leading.z};--r:${leading.r};line-height:${leading.css};margin-bottom:calc(${look.after ?? 0}pt * var(--xa) + var(--pa));padding-top:calc(${look.before ?? 0}pt * var(--xb) * var(--tb)${look.top?.space ? ` + ${look.top.space}pt` : ''})`;
		if (isBoxed) {
			css += `;margin-left:calc(var(--ml) + var(--sl) + ${left - edgeWidth(look.leftLine)}pt);margin-right:calc(var(--mr) + var(--sr) + ${(look.right ?? 0) - edgeWidth(look.rightLine)}pt)`;
			for (const [side, line] of [
				['left', look.leftLine],
				['right', look.rightLine],
				['bottom', look.bottom],
			] as const) {
				css += `;padding-${side}:${line?.space ?? 0}pt`;
			}
		} else {
			if (left) {
				css += `;padding-left:max(0px, calc(var(--sl) + ${left}pt))`;
			}
			if (look.right) {
				css += `;padding-right:max(0px, calc(var(--sr) + ${look.right}pt))`;
			}
		}
		if (first) {
			css += `;text-indent:${first}pt;--hang:${Math.max(0, -first)}pt`;
		}
		if (look.align) {
			css += `;text-align:${look.align}`;
		}
		if (look.back) {
			css += `;background:${this.fill(look.back)}`;
			if (!this.hue.dark && (!runLook.color || runLook.color === 'auto') && readableInkOn(look.back) === '#ffffff') {
				css += ';color:#ffffff';
			}
		}
		css +=
			this.side(look.top, 'top') +
			this.side(look.bottom, 'bottom') +
			this.side(look.leftLine, 'left') +
			this.side(look.rightLine, 'right');
		css += `;contain-intrinsic-height:${LAST_HEIGHT}${this.guess(node).toFixed(2)}px`;
		return [
			'p',
			{
				style: css,
				class:
					[
						look.exact || (leading.css.endsWith('pt') && !this.pitch) ? 'exact' : '',
						look.chain.some(style => style.p.after !== undefined) || /<w:spacing\s[^>]*w:after/.test(ppr) ? '' : 'plain',
						isBoxed || left < 0 || (first < 0 && left + first < 0) || (look.right ?? 0) < 0 || this.beside(node) ? 'free' : '',
						this.ended(endSign(ppr, 'ins'), endSign(ppr, 'del')),
					]
						.filter(Boolean)
						.join(' ') || null,
				dir: look.rtl ? 'rtl' : null,
			},
			0,
		];
	}
	/** How high a paragraph may be in pixels, until it is measured. */
	guess(node: Node): number {
		const ppr = node.attrs.ppr as string;
		const look = this.looks.para(ppr);
		const size = this.looks.full(ppr, '').size ?? 11;
		const text = node.textContent;
		let pictures = 0;
		if (this.narrow) {
			/* or the text above jumps as far as they are high */
			node.forEach(({ type, attrs }) => {
				const { w, h } = type.name === 'pic' ? (attrs as { w: number; h: number }) : { w: 0, h: 0 };
				pictures += w && h * Math.min(1, this.narrow / w);
			});
		}
		return (
			pictures +
			Math.max(
				1,
				Math.ceil(((text.length + (text.match(CJK)?.length ?? 0)) * size * 0.49) / Math.max(60, this.room - (look.left ?? 0))),
			) *
			(look.exact || size * 1.3 * (look.line ?? 1)) *
			PT
		);
	}
	/** The class of a paragraph's end or a row that was put in or taken out. */
	private ended(inserted: { by: string } | undefined, deleted: { by: string } | undefined): string {
		const change = deleted ?? inserted;
		return change ? `${deleted ? 'end-del' : 'end-ins'} by${hash(change.by)}` : '';
	}
	/** Whether something stands beside, before or behind the text of a paragraph. */
	beside(node: Node): boolean {
		let isFound = false;
		node.forEach(child => {
			if (
				(child.type.name === 'pic' || child.attrs.kind === 'shape' || child.attrs.kind === 'chart') &&
				placeOf(child.attrs.xml as string).wrap !== 'line'
			) {
				isFound = true;
			}
		});
		return isFound;
	}
	hold(mark: Mark): DOMOutputSpec {
		const { kind, href, open } = mark.attrs as { kind: string; href: string; open: string };
		if (kind === 'link') {
			return ['a', { class: 'link', 'data-to': href, title: `${href}\n${t('document.followLink', keyText('Ctrl+'))}` }, 0];
		}
		if (kind !== 'ins' && kind !== 'del') {
			return ['span', kind === 'field' ? { class: 'field-of' } : {}, 0];
		}
		const author = /w:author="([^"]*)"/.exec(open)?.[1] ?? '';
		const date = /w:date="([^"]*)"/.exec(open)?.[1];
		return [
			kind,
			{
				class: `by${hash(author)}`,
				title: [author, timeOf(date)?.toLocaleString(document.documentElement.lang)].filter(Boolean).join('\n'),
			},
			0,
		];
	}
	bit(node: Node): DOMOutputSpec {
		const { kind, text, title, xml } = node.attrs as { kind: string; text: string; title: string; xml: string };
		switch (kind) {
			case 'page':
			case 'column':
				return ['span', { class: 'bit break', 'data-say': t(kind === 'page' ? 'document.pageBreak' : 'document.columnBreak') }];
			case 'footnote':
			case 'endnote':
				return ['span', { class: 'bit mark', 'data-note': `${kind}:${title}` }];
			case 'ref':
				return ['span', { class: 'bit ref' }];
			case 'comment':
				return el('span', { class: 'bit comment', 'data-comment': title }, icon('comment'));
			case 'ruby': {
				const ruby = document.createElement('ruby');
				const reading = document.createElement('rt');
				reading.textContent = title;
				ruby.append(text, reading);
				return ruby;
			}
			case 'math': {
				const element = el('span', { class: 'bit math' });
				try {
					element.innerHTML = mathml(xml);
					if (element.querySelector('math')?.getAttribute('display') === 'block') {
						element.classList.add('wide');
					}
				} catch {
					element.textContent = text;
				}
				return element;
			}
			case 'shape':
				return this.shape(xml, text, title);
			case 'chart': {
				const extent = /<wp:extent\b[^>]*\scx="(\d+)"[^>]*\scy="(\d+)"/.exec(xml);
				const element = el('span', { class: 'bit chart', 'data-part': title });
				this.stand(element, xml, extent ? +extent[1] / 9525 : 400, extent ? +extent[2] / 9525 : 240);
				return element;
			}
			default:
				return ['span', { class: `bit ${kind}`, title: title || null }, text];
		}
	}
	/** Puts something where its XML wants it: in the line, or beside, before or behind the text. */
	stand(element: HTMLElement, xml: string, width: number, height: number): void {
		const place = placeOf(xml);
		const style = element.style;
		style.width = `${width}px`;
		style.height = `${height}px`;
		for (const property of ['float', 'position', 'left', 'top', 'margin', 'shape-outside']) {
			style.removeProperty(property);
		}
		element.classList.remove('beside', 'over', 'under', 'alone');
		if (this.narrow) {
			/* as wide as the text at most, and never out of shape */
			style.setProperty('aspect-ratio', `${width} / ${height}`);
		}
		if (place.wrap === 'line') {
			return;
		}
		if (this.narrow && place.wrap !== 'front' && place.wrap !== 'behind') {
			this.standNarrow(element, place, width);
			return;
		}
		const textWidth = 'calc(var(--gw) - var(--gl) - var(--gr))';
		const isFromPage = place.fromX === 'page';
		const originX =
			place.fromX === 'leftMargin' || place.fromX === 'insideMargin'
				? 'calc(0px - var(--gl))'
				: place.fromX === 'rightMargin'
					? textWidth
					: isFromPage
						? 'calc(0px - var(--gl))'
						: '0px';
		const spanX = isFromPage ? 'var(--gw)' : textWidth;
		const left =
			place.alignX === 'center'
				? `calc(${originX} + (${spanX} - ${width}px) / 2)`
				: /right|outside/.test(place.alignX ?? '')
					? `calc(${originX} + ${spanX} - ${width}px)`
					: place.alignX
						? originX
						: `calc(${originX} + ${place.x}px)`;
		const spanY = place.fromY === 'page' ? 'var(--gh)' : 'calc(var(--gh) - var(--gt) - var(--gb))';
		const originY =
			place.fromY === 'page' || place.fromY === 'topMargin'
				? 'calc(0px - var(--py))'
				: place.fromY === 'margin'
					? 'calc(var(--gt) - var(--py))'
					: place.fromY === 'bottomMargin'
						? 'calc(var(--gh) - var(--gb) - var(--py))'
						: '0px';
		const top =
			place.alignY === 'center'
				? `calc(${originY} + (${spanY} - ${height}px) / 2)`
				: /bottom|outside/.test(place.alignY ?? '')
					? `calc(${originY} + ${spanY} - ${height}px)`
					: place.alignY
						? originY
						: `calc(${originY} + ${place.y}px)`;
		if (place.wrap === 'front' || place.wrap === 'behind') {
			if (!this.paged && place.fromY !== 'paragraph') {
				style.left = left;
				style.top = '0px';
				element.classList.add(place.wrap === 'front' ? 'over' : 'under');
				return;
			}
			element.classList.add(place.wrap === 'front' ? 'over' : 'under');
			style.left = `calc(var(--sl) + ${left.replace(/^calc/, '')})`;
			style.top = top;
			return;
		}
		if (place.wrap === 'top') {
			element.classList.add('alone');
			style.margin = `${Math.max(0, place.y)}px auto ${place.gap[2]}px max(0px, ${left})`;
			return;
		}
		const { gl: leftMargin, gr: rightMargin, w: pageWidth } = this.sheet;
		const textPixels = pageWidth - leftMargin - rightMargin;
		const basePixels = isFromPage
			? -leftMargin
			: place.fromX === 'leftMargin' || place.fromX === 'insideMargin'
				? -leftMargin
				: place.fromX === 'rightMargin'
					? textPixels
					: 0;
		const spanPixels = isFromPage ? pageWidth : textPixels;
		const leftPixels =
			place.alignX === 'center'
				? basePixels + (spanPixels - width) / 2
				: /right|outside/.test(place.alignX ?? '')
					? basePixels + spanPixels - width
					: place.alignX
						? basePixels
						: basePixels + place.x;
		const rightPixels = leftPixels + width;
		const topMargin = `max(0px, ${top})`;
		if (rightPixels < 9 || leftPixels > textPixels - 9) {
			/* in the margin: the text does not make way */
			element.classList.add('over');
			style.left = `calc(var(--sl) + ${leftPixels}px)`;
			style.top = top;
			return;
		}
		if (Math.max(leftPixels, textPixels - rightPixels) < 72) {
			element.classList.add('alone');
			style.margin = `${topMargin} 0 ${place.gap[2]}px ${leftPixels}px`;
			return;
		}
		const isRight = leftPixels > textPixels - rightPixels;
		element.classList.add('beside');
		style.cssFloat = isRight ? 'right' : 'left';
		style.margin = isRight
			? `${topMargin} ${textPixels - rightPixels}px ${place.gap[2]}px ${Math.max(6, place.gap[3])}px`
			: `${topMargin} ${Math.max(6, place.gap[1])}px ${place.gap[2]}px ${leftPixels}px`;
		style.setProperty('shape-outside', `inset(${topMargin} 0px 0px 0px) margin-box`);
	}
	/** Beside text that is as wide as a phone there is seldom room for both: then it stands by itself. */
	private standNarrow(element: HTMLElement, place: Place, width: number): void {
		const isRight = /right|outside/.test(place.alignX ?? '') || (!place.alignX && place.x > (this.room * PT) / 2);
		if (place.wrap === 'top' || this.narrow - width < 150) {
			element.classList.add('alone');
			element.style.margin = '6px auto';
			return;
		}
		element.classList.add('beside');
		element.style.cssFloat = isRight ? 'right' : 'left';
		element.style.margin = isRight ? '4px 0 6px 12px' : '4px 12px 6px 0';
	}
	private shape(xml: string, text: string, title: string): HTMLElement {
		const drawing = shapesOf(xml, this.looks.sheet.colors);
		const element = el('span', { class: 'bit shape', title });
		if (!drawing) {
			element.classList.add('box');
			element.append(el('b', {}, t('document.shape')), text);
			return element;
		}
		this.stand(element, xml, drawing.w, drawing.h);
		const SVG = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(SVG, 'svg');
		svg.setAttribute('viewBox', `0 0 ${Math.max(1, drawing.w)} ${Math.max(1, drawing.h)}`);
		svg.setAttribute('aria-hidden', 'true');
		element.append(svg);
		for (const shape of drawing.list) {
			const path = document.createElementNS(SVG, 'path');
			path.setAttribute('d', outline(shape));
			path.setAttribute('transform', `translate(${shape.x} ${shape.y}) rotate(${shape.turn} ${shape.w / 2} ${shape.h / 2})`);
			path.setAttribute('fill', /line|connector/i.test(shape.form) || !shape.fill ? 'none' : this.fill(shape.fill));
			if (shape.line) {
				path.setAttribute('stroke', this.ink(shape.line));
				path.setAttribute('stroke-width', String(shape.width));
				if (shape.dash) {
					path.setAttribute('stroke-dasharray', `${shape.width * 4} ${shape.width * 3}`);
				}
				if (/Arrow/.test(shape.form) && /onnector/.test(shape.form)) {
					path.setAttribute('marker-end', '');
				}
			}
			svg.append(path);
			if (shape.body) {
				const body = this.still(
					new Reader(this.schema, { get: id => (this.pictures[id] ? { target: this.pictures[id] } : undefined) }).blocks(
						shape.body,
					),
				);
				body.className = `inner ${shape.at === 'ctr' ? 'mid' : shape.at === 'b' ? 'low' : ''}`;
				body.style.cssText = `left:${shape.x}px;top:${shape.y}px;width:${shape.w}px;height:${shape.h}px;padding:${shape.pad.map(side => `${side}px`).join(' ')}${shape.fill ? `;color:${this.ink('#000000', this.fill(shape.fill))}` : ''}`;
				element.append(body);
			}
		}
		return element;
	}
	/** What a field says at a place. */
	field(code: string, here: Omit<Here, 'now' | 'lang'>): string | undefined {
		return valueOf(code, { ...here, now: new Date(), lang: document.documentElement.lang });
	}
	pic(node: Node): DOMOutputSpec {
		const { w: width, h: height, alt, xml, part, media } = node.attrs as Record<string, string> & { w: number; h: number };
		const element = el('span', { class: 'pic', 'data-part': part, 'data-key': media }, el('img', { alt, draggable: false }));
		this.fit(element, xml, width, height);
		return element;
	}
	/** The picture in its frame: cut and turned as the file says. */
	fit(element: HTMLElement, xml: string, width: number, height: number): void {
		this.stand(element, xml, width, height);
		const img = element.querySelector('img');
		const crop = cropOf(xml);
		const turn = turnOf(xml);
		if (img) {
			img.style.cssText = crop
				? `position:absolute;width:${100 / Math.max(0.01, 1 - crop.l - crop.r)}%;height:${100 / Math.max(0.01, 1 - crop.t - crop.b)}%;left:${(-100 * crop.l) / Math.max(0.01, 1 - crop.l - crop.r)}%;top:${(-100 * crop.t) / Math.max(0.01, 1 - crop.t - crop.b)}%;clip-path:inset(${[crop.t, crop.r, crop.b, crop.l].map(side => `${side * 100}%`).join(' ')})`
				: '';
		}
		setMoved(element, 'rotate', turn ? `${turn}deg` : '');
	}
	table(): DOMOutputSpec {
		return ['table', ['tbody', 0]];
	}
	row(node: Node): DOMOutputSpec {
		const trpr = node.attrs.trpr as string;
		const heightElement = trpr.includes('trHeight') ? childNamed(childNamed(parsedProperties(trpr), 'trPr'), 'trHeight') : undefined;
		const height = numberAttribute(heightElement, 'val');
		return [
			'tr',
			{ style: height ? `height:${height / 20}pt` : null, class: this.ended(rowSign(trpr, 'ins'), rowSign(trpr, 'del')) || null },
			0,
		];
	}
	cell(node: Node): DOMOutputSpec {
		const tcPr = parsedProperties(node.attrs.tcpr as string);
		const look = tableLook(tcPr);
		const vAlign = childNamed(tcPr, 'vAlign');
		const align = attribute(vAlign, 'val');
		const lines = look.lines ?? {};
		const direction = attribute(childNamed(tcPr, 'textDirection'), 'val');
		const css =
			[
				look.back &&
					`background:${this.fill(look.back)}${!this.hue.dark && readableInkOn(look.back) === '#ffffff' ? ';color:#ffffff' : ''}`,
				align && `vertical-align:${align === 'center' ? 'middle' : align === 'bottom' ? 'bottom' : 'top'}`,
				direction && direction !== 'lrTb' && `writing-mode:${direction === 'btLr' ? 'sideways-lr' : 'vertical-rl'}`,
				...Object.entries(look.pad ?? {})
					.filter(([side]) => /^(top|left|bottom|right)$/.test(side))
					.map(([side, space]) => `padding-${side}:${space}pt`),
			]
				.filter(Boolean)
				.join(';') +
			['top', 'bottom', 'left', 'right']
				.map(side => (lines[side] === null ? `;border-${side}-style:none` : this.side(lines[side], side)))
				.join('');
		return [
			'td',
			{
				colspan: node.attrs.colspan > 1 ? node.attrs.colspan : null,
				rowspan: node.attrs.rowspan > 1 ? node.attrs.rowspan : null,
				style: css || null,
			},
			0,
		];
	}
	/** What the table's style says of all its cells, as variables of the table. */
	dress(table: HTMLElement, node: Node): void {
		const tblpr = node.attrs.tblpr as string;
		const tblPr = parsedProperties(tblpr);
		const ownLook = tableLook(tblPr);
		const styleId = /w:tblStyle\s[^>]*w:val="([^"]*)"/.exec(tblpr)?.[1];
		const styleLooks = this.looks
			.chain(styleId)
			.map(style => style.table)
			.filter((look): look is TableLook => !!look);
		const lines = Object.assign({}, ...styleLooks.map(look => look.lines ?? {}), ownLook.lines ?? {}) as Record<string, Line | null>;
		const padding = Object.assign(
			{ top: 0, left: 5.4, bottom: 0, right: 5.4 },
			...styleLooks.map(look => look.pad ?? {}),
			ownLook.pad ?? {},
		) as Record<string, number>;
		const tblLook = /<w:tblLook\s[^>]*>/.exec(tblpr)?.[0] ?? '';
		const bits = parseInt(/w:val="([0-9A-F]{4})"/i.exec(tblLook)?.[1] ?? '0', 16);
		const isOn = (flag: string, mask: number) =>
			new RegExp(`${flag}="1"`).test(tblLook) || (!new RegExp(`${flag}="0"`).test(tblLook) && (bits & mask) !== 0);
		const partOf = (name: string) =>
			Object.assign({}, ...styleLooks.map(look => look.parts?.[name] ?? {})) as { back?: string; r?: RunLook };
		const setProperty = (property: string, value: string | undefined) => {
			if (value) {
				table.style.setProperty(property, value);
			} else {
				table.style.removeProperty(property);
			}
		};
		const stroke = (line: Line | null | undefined) => (line ? this.stroke(line) : undefined);
		table.classList.toggle('lined', !!(lines.insideH || lines.insideV));
		table.classList.toggle('bare', !lines.insideH && !lines.insideV && !lines.top && !lines.bottom);
		setProperty('--h', stroke(lines.insideH));
		setProperty('--v', stroke(lines.insideV));
		for (const side of ['top', 'left', 'bottom', 'right']) {
			table.style.setProperty(`border-${side}`, stroke(lines[side]) ?? 'hidden');
		}
		table.classList.toggle(
			'tight',
			this.looks.chain(styleId).some(style => style.p.after === 0),
		);
		setProperty('--pad', `${padding.top}pt ${padding.right}pt ${padding.bottom}pt ${padding.left}pt`);
		const activeParts: string[] = [];
		for (const [partName, shortName, flag, mask] of [
			['firstRow', 'r1', 'firstRow', 0x20],
			['lastRow', 'r9', 'lastRow', 0x40],
			['firstCol', 'c1', 'firstColumn', 0x80],
			['lastCol', 'c9', 'lastColumn', 0x100],
		] as const) {
			const part = partOf(partName);
			table.classList.toggle(shortName, isOn(flag, mask) && !!(part.back || part.r?.bold || part.r?.color));
			if (isOn(flag, mask)) {
				activeParts.push(shortName);
			}
			setProperty(`--${shortName}b`, part.back && this.fill(part.back));
			setProperty(`--${shortName}w`, part.r?.bold ? '700' : undefined);
			setProperty(
				`--${shortName}i`,
				part.r?.color && part.r.color !== 'auto'
					? this.ink(part.r.color, part.back && this.fill(part.back) === part.back ? part.back : undefined)
					: undefined,
			);
		}
		const band = partOf('band1Horz').back;
		const wholeFill =
			partOf('wholeTable').back ??
			styleLooks
				.map(look => look.back)
				.filter(Boolean)
				.pop();
		table.classList.toggle('band', !!band && !isOn('noHBand', 0x200));
		table.classList.toggle('odd', activeParts.includes('r1'));
		setProperty('--band', band && this.fill(band));
		setProperty('--all', wholeFill && this.fill(wholeFill));
		const cols = [...table.querySelectorAll<HTMLElement>(':scope > colgroup > col')];
		const colWidths = cols.map(col => parseFloat(col.style.width));
		const tableWidth = colWidths.reduce((sum, width) => sum + width, 0);
		const align = attribute(childNamed(tblPr, 'jc'), 'val');
		const indent = childNamed(tblPr, 'tblInd');
		const left = (attribute(indent, 'type') === 'pct' ? 0 : (numberAttribute(indent, 'w') ?? 0) / 20) - (this.old ? padding.left : 0);
		table.style.minWidth = '';
		if (this.paged) {
			if (tableWidth > 0) {
				table.style.width = `${tableWidth}px`;
			}
			table.style.margin = align === 'center' ? '0 auto' : align === 'right' || align === 'end' ? '0 0 0 auto' : `0 0 0 ${left}pt`;
		} else {
			table.style.margin = align === 'center' ? '0 auto' : '';
			if (cols.length && tableWidth > 0) {
				cols.forEach((col, index) => {
					col.style.width = `${(colWidths[index] / tableWidth) * 100}%`;
				});
				table.style.width = `min(100%, ${tableWidth}px)`;
				/* narrower columns than these cannot be read on a phone: there the table goes on beside the screen */
				table.style.minWidth = this.narrow ? `min(${tableWidth}px, ${cols.length * 78}px)` : `${cols.length * 24}px`;
			}
		}
	}

	/** Nodes drawn to be looked at only: headers, notes, the text of shapes. */
	still(nodes: Node[]): HTMLElement {
		const container = el('div', { class: 'still' });
		const counters = new Map<string, number[]>();
		const serializer = DOMSerializer.fromSchema(this.schema);
		const appendAll = (list: Node[], parent: globalThis.Node) => {
			for (const node of list) {
				if (node.type.name === 'para') {
					const paragraph = serializer.serializeNode(node) as HTMLElement;
					const numbering = this.looks.para(node.attrs.ppr as string).num;
					const label = numbering && this.looks.label(counters, numbering);
					if (label) {
						paragraph.dataset.label = label.text;
					}
					if (!node.content.size) {
						paragraph.append(document.createElement('br'));
					}
					tabs(paragraph, node, this.looks);
					parent.appendChild(paragraph);
				} else if (node.type.name === 'table') {
					const table = el('table');
					const group = document.createElement('colgroup');
					const body = document.createElement('tbody');
					node.firstChild?.forEach(cell => {
						for (const width of (cell.attrs.colwidth as number[] | null) ?? Array(cell.attrs.colspan as number).fill(0)) {
							const col = document.createElement('col');
							if (width) {
								col.style.width = `${width}px`;
							}
							group.append(col);
						}
					});
					node.forEach(row => {
						const tr = DOMSerializer.renderSpec(document, this.row(row));
						row.forEach(cell => {
							const td = DOMSerializer.renderSpec(document, this.cell(cell));
							appendAll(cell.content.content as Node[], td.contentDOM!);
							tr.contentDOM!.append(td.dom);
						});
						body.append(tr.dom);
					});
					table.append(group, body);
					this.dress(table, node);
					parent.appendChild(el('div', { class: 'tableWrapper' }, table));
				} else if (node.type.name === 'wrap') {
					const wrap = el('div', { class: 'wrap' });
					appendAll(node.content.content as Node[], wrap);
					parent.appendChild(wrap);
				} else {
					parent.appendChild(serializer.serializeNode(node));
				}
			}
		};
		appendAll(nodes, container);
		return container;
	}
}
/** Words, each Chinese, Japanese or Korean sign as one. */
export const wordsIn = (text: string): number =>
	(text.match(CJK) ?? []).length + (text.replace(CJK, ' ').match(/[^\s\ufffc\u3000-\u303f]+/g) ?? []).length;
/** The time in the file, which is that of the clock on the wall. */
export const timeOf = (at: string | undefined): Date | undefined => {
	const date = at ? new Date(at.replace(/Z$/, '')) : undefined;
	return date && !isNaN(+date) ? date : undefined;
};
/** One of eight colours for a person. */
export const hash = (text: string): number => {
	let code = 7;
	for (const char of text) {
		code = (code * 31 + char.charCodeAt(0)) % 9973;
	}
	return code % 8;
};
/** Tab stops of text that is only looked at, set once it has a width. */
function tabs(paragraph: HTMLElement, node: Node, looks: Looks): void {
	if (node.textContent.includes('\t')) {
		paragraph.dataset.tabs = JSON.stringify(looks.para(node.attrs.ppr as string).tabs ?? []);
	}
}
/** The outline of a shape; the many that are not known here are drawn as their frame. */
function outline({ form, w, h, flip }: Shape): string {
	const radius = Math.min(w, h) / 6;
	switch (form) {
		case 'ellipse':
		case 'flowChartConnector':
			return `M0 ${h / 2}A${w / 2} ${h / 2} 0 1 1 ${w} ${h / 2}A${w / 2} ${h / 2} 0 1 1 0 ${h / 2}Z`;
		case 'roundRect':
		case 'flowChartAlternateProcess':
		case 'flowChartTerminator': {
			const corner = form === 'flowChartTerminator' ? Math.min(w, h) / 2 : radius;
			return `M${corner} 0H${w - corner}Q${w} 0 ${w} ${corner}V${h - corner}Q${w} ${h} ${w - corner} ${h}H${corner}Q0 ${h} 0 ${h - corner}V${corner}Q0 0 ${corner} 0Z`;
		}
		case 'triangle':
		case 'isosTriangle':
			return `M${w / 2} 0L${w} ${h}H0Z`;
		case 'rtTriangle':
			return `M0 0L${w} ${h}H0Z`;
		case 'diamond':
		case 'flowChartDecision':
			return `M${w / 2} 0L${w} ${h / 2}L${w / 2} ${h}L0 ${h / 2}Z`;
		case 'parallelogram':
		case 'flowChartInputOutput':
			return `M${w / 5} 0H${w}L${w * 0.8} ${h}H0Z`;
		case 'hexagon':
			return `M${w / 5} 0H${w * 0.8}L${w} ${h / 2}L${w * 0.8} ${h}H${w / 5}L0 ${h / 2}Z`;
		case 'rightArrow':
			return `M0 ${h / 4}H${w - h / 2}V0L${w} ${h / 2}L${w - h / 2} ${h}V${h * 0.75}H0Z`;
		case 'leftArrow':
			return `M${w} ${h / 4}H${h / 2}V0L0 ${h / 2}L${h / 2} ${h}V${h * 0.75}H${w}Z`;
		case 'downArrow':
			return `M${w / 4} 0V${h - w / 2}H0L${w / 2} ${h}L${w} ${h - w / 2}H${w * 0.75}V0Z`;
		case 'upArrow':
			return `M${w / 4} ${h}V${w / 2}H0L${w / 2} 0L${w} ${w / 2}H${w * 0.75}V${h}Z`;
		case 'line':
		case 'straightConnector1':
		case 'bentConnector3':
		case 'curvedConnector3':
			return flip ? `M0 ${h}L${w} 0` : `M0 0L${w} ${h}`;
		case 'wedgeRectCallout':
		case 'wedgeRoundRectCallout':
			return `M0 0H${w}V${h}H${w * 0.42}L${w * 0.29} ${h * 1.12}L${w * 0.17} ${h}H0Z`;
		default:
			return `M0 0H${w}V${h}H0Z`;
	}
}
