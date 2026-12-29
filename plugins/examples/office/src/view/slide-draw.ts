import type { Item, Scene } from '../slides/deck';
import type { Path } from '../slides/shapes';
import type { Body, Look, Run } from '../slides/text';
import type { Paint, Stroke } from '../slides/theme';
import { ask, el, icon, t } from './kit';

export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
let idCount = 0;
const svgElement = (tag: string, attributes: Record<string, string | number | undefined>, ...children: Element[]): SVGElement => {
	const element = document.createElementNS(SVG_NAMESPACE, tag);
	for (const [name, value] of Object.entries(attributes)) {
		if (value !== undefined) {
			element.setAttribute(name, String(value));
		}
	}
	element.append(...children);
	return element;
};

/** The pictures of the file, each read once and given back when many others came after it. */
export class Pictures {
	private readonly all = new Map<string, Promise<string | undefined>>();
	get(part: string): Promise<string | undefined> {
		const known = this.all.get(part);
		if (known) {
			this.all.delete(part);
			this.all.set(part, known);
			return known;
		}
		const picture = ask<Uint8Array | undefined>('picture', { part }).then(
			bytes => {
				const kind =
					bytes?.[0] === 60
						? 'image/svg+xml'
						: (
								{
									png: 'image/png',
									jpg: 'image/jpeg',
									jpeg: 'image/jpeg',
									gif: 'image/gif',
									bmp: 'image/bmp',
									svg: 'image/svg+xml',
									webp: 'image/webp',
									ico: 'image/x-icon',
								} as Record<string, string>
							)[/\.(\w+)$/.exec(part)?.[1].toLowerCase() ?? ''];
				return bytes && kind ? URL.createObjectURL(new Blob([bytes as BlobPart], { type: kind })) : undefined;
			},
			() => undefined,
		);
		this.all.set(part, picture);
		this.trim();
		return picture;
	}
	private trim(): void {
		for (const [part, picture] of this.all) {
			if (this.all.size <= 60) {
				return;
			}
			void picture.then(url => {
				if (url && ![...document.images].some(image => image.src === url)) {
					this.all.delete(part);
					URL.revokeObjectURL(url);
				}
			});
			if (this.all.size > 60) {
				const kept = this.all.get(part)!;
				this.all.delete(part);
				this.all.set(part, kept);
			}
			return;
		}
	}
	/** Until every picture asked for so far is there. */
	async ready(): Promise<void> {
		await Promise.all(this.all.values());
	}
	drop(): void {
		for (const picture of this.all.values()) {
			void picture.then(url => url && URL.revokeObjectURL(url));
		}
		this.all.clear();
	}
}

const SERIF = /times|georgia|garamond|cambria|serif|song|ming|明|宋|batang|palatino|book antiqua|century|minion/i;
const MONO = /courier|consolas|mono|menlo/i;
const fontFamily = (font: string | undefined): string =>
	`${font ? `${font},` : ''}${font && /sans/i.test(font) ? 'sans-serif' : font && MONO.test(font) ? 'monospace' : font && SERIF.test(font) ? 'serif' : 'Carlito,"Helvetica Neue",Arial,sans-serif'}`;
export function styleRun(element: HTMLElement, look: Look, scale: number): void {
	const style = element.style;
	if (look.s) {
		style.fontSize = `${((look.s / 0.75) * scale * (look.r ? 0.66 : 1)).toFixed(2)}px`;
		element.dataset.s = String(look.s);
	}
	style.fontWeight = look.b ? '700' : '400';
	style.fontStyle = look.i ? 'italic' : 'normal';
	style.textDecorationLine = [look.u && 'underline', look.x && 'line-through'].filter(Boolean).join(' ') || 'none';
	style.color = look.c ?? '#000';
	style.fontFamily = fontFamily(look.f);
	if (look.r) {
		style.verticalAlign = look.r;
	}
	if (look.sp) {
		style.letterSpacing = `${look.sp}px`;
	}
	if (look.cap) {
		if (look.cap === 'all') {
			style.textTransform = 'uppercase';
		} else {
			style.fontVariantCaps = 'small-caps';
		}
	}
	if (look.hl) {
		style.backgroundColor = look.hl;
	}
	if (look.a) {
		element.dataset.a = look.a;
	}
}
function drawRun(run: Run, scale: number): HTMLElement {
	if (run.br) {
		const lineBreak = el('br');
		lineBreak.dataset.k = run.k;
		return lineBreak;
	}
	const element = el('span', {}, run.t);
	element.dataset.k = run.k;
	if (run.atom) {
		element.dataset.atom = '1';
		element.contentEditable = 'false';
	}
	styleRun(element, run, scale);
	return element;
}
/** The paragraphs of a text, as the page edits them. */
export function drawParagraphs(body: Body): HTMLElement[] {
	const scale = body.scale ?? 1;
	return body.paras.map((paragraph, index) => {
		const element = el('div', { class: 'p' });
		const style = element.style;
		const first = paragraph.runs.find(run => !run.br);
		const size = ((first?.s ?? paragraph.end.s ?? 18) / 0.75) * scale;
		const gap = (spacing: number | undefined) => (spacing === undefined ? 0 : spacing < 0 ? -spacing * size * 1.2 : spacing * scale);
		element.dataset.p = String(index);
		element.dataset.lvl = String(paragraph.lvl);
		style.fontSize = `${size.toFixed(2)}px`;
		style.color = first?.c ?? paragraph.end.c ?? '#000';
		style.fontFamily = fontFamily((first ?? paragraph.end).f);
		const lineHeight =
			paragraph.lp !== undefined ? `${(paragraph.lp * scale).toFixed(2)}px` : String(((paragraph.lh ?? 1) - (body.cut ?? 0)) * 1.2);
		style.lineHeight = lineHeight;
		if (paragraph.al) {
			style.textAlign = paragraph.al;
		}
		if (paragraph.rtl) {
			style.direction = 'rtl';
			style.marginRight = `${paragraph.l}px`;
		} else {
			style.marginLeft = `${paragraph.l}px`;
		}
		style.textIndent = `${paragraph.bu ? Math.min(0, paragraph.i) : paragraph.i}px`;
		style.marginTop = `${gap(paragraph.sb).toFixed(2)}px`;
		style.marginBottom = `${gap(paragraph.sa).toFixed(2)}px`;
		if (paragraph.bu) {
			element.dataset.b = paragraph.bu.t;
			style.setProperty('--bw', `${Math.max(0, -paragraph.i)}px`);
			style.setProperty('--bs', String(paragraph.bu.s));
			if (paragraph.bu.c) {
				style.setProperty('--bc', paragraph.bu.c);
			}
			if (paragraph.bu.f) {
				style.setProperty('--bf', `"${paragraph.bu.f.replace(/["\\]/g, '')}"`);
			}
		}
		if (paragraph.runs.length) {
			element.append(...paragraph.runs.map(run => drawRun(run, scale)));
			if (paragraph.runs[paragraph.runs.length - 1].br) {
				element.append(el('br', { class: 'tail' }));
			}
		} else {
			const empty = el('span', {}, el('br', { class: 'tail' }));
			styleRun(empty, paragraph.end, scale);
			element.append(empty);
			element.classList.add('void');
		}
		return element;
	});
}
export function drawText(body: Body, at: string, hint?: string): HTMLElement {
	const inner = el('div', { class: 'body' }, ...drawParagraphs(body));
	const box = el('div', { class: 'tx' }, inner);
	const style = box.style;
	inner.dataset.at = at;
	inner.spellcheck = false;
	style.padding = body.ins.map((_inset, index) => `${body.ins[[1, 2, 3, 0][index]]}px`).join(' ');
	style.justifyContent = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[body.anchor];
	if (!body.wrap) {
		box.classList.add('free');
		const align = body.paras[0]?.al;
		style.alignItems = body.mid || align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start';
	} else if (body.mid) {
		style.alignItems = 'center';
	}
	if (body.cols) {
		inner.style.columnCount = String(body.cols);
	}
	if (body.vert) {
		box.classList.add('vert');
		style.writingMode = body.vert === 'vert270' ? 'sideways-lr' : 'vertical-rl';
		if (body.vert === 'vert') {
			style.textOrientation = 'sideways';
		}
	}
	if (hint && body.paras.every(paragraph => !paragraph.runs.length)) {
		inner.dataset.hint = hint;
		inner.classList.add('empty');
		const firstLine = inner.children[0] as HTMLElement;
		inner.style.setProperty('--hs', firstLine.style.fontSize);
		inner.style.setProperty('--ha', firstLine.style.textAlign || 'start');
	}
	return box;
}

function fill(paint: Paint | null | undefined, defs: Element, pictures: Pictures, width: number, height: number): string {
	if (!paint) {
		return 'none';
	}
	if (paint.c) {
		return paint.c;
	}
	if (!paint.g && !paint.p) {
		return 'none';
	}
	const id = `d${++idCount}`;
	if (paint.g) {
		const stops = paint.g.stops.map(([offset, color]) => svgElement('stop', { offset: `${offset}%`, 'stop-color': color }));
		if (paint.g.round) {
			defs.append(svgElement('radialGradient', { id, cx: 0.5, cy: 0.5, r: 0.71 }, ...stops));
		} else {
			const angle = (paint.g.a * Math.PI) / 180;
			const halfLength = (Math.abs(Math.cos(angle)) * width + Math.abs(Math.sin(angle)) * height) / 2;
			const dx = Math.cos(angle) * halfLength;
			const dy = Math.sin(angle) * halfLength;
			defs.append(
				svgElement(
					'linearGradient',
					{
						id,
						gradientUnits: 'userSpaceOnUse',
						x1: width / 2 - dx,
						y1: height / 2 - dy,
						x2: width / 2 + dx,
						y2: height / 2 + dy,
					},
					...stops,
				),
			);
		}
	} else {
		const image = svgElement('image', {
			width,
			height,
			preserveAspectRatio: 'none',
			...(paint.alpha !== undefined ? { opacity: paint.alpha } : {}),
		});
		defs.append(
			svgElement('pattern', { id, patternUnits: 'userSpaceOnUse', width: Math.max(width, 1), height: Math.max(height, 1) }, image),
		);
		void pictures.get(paint.p!).then(url => {
			if (url) {
				image.setAttribute('href', url);
			}
		});
	}
	return `url(#${id})`;
}
const HEADS: Record<string, string> = {
	triangle: 'M0 0L10 5L0 10z',
	stealth: 'M0 0L10 5L0 10L3 5z',
	arrow: 'M1 1L9 5L1 9',
	diamond: 'M0 5L5 0L10 5L5 10z',
	oval: 'M0 5a5 5 0 1 0 10 0a5 5 0 1 0-10 0z',
};
function head(kind: string | undefined, stroke: Stroke, defs: Element): string | undefined {
	const shape = kind && (HEADS[kind] ?? HEADS.triangle);
	if (!shape) {
		return undefined;
	}
	const id = `d${++idCount}`;
	const isOpen = kind === 'arrow';
	const isCentred = kind === 'oval' || kind === 'diamond';
	defs.append(
		svgElement(
			'marker',
			{
				id,
				viewBox: '0 0 10 10',
				refX: isCentred ? 5 : 8,
				refY: 5,
				markerWidth: stroke.w < 2 ? 5 : 3.5,
				markerHeight: stroke.w < 2 ? 5 : 3.5,
				orient: 'auto-start-reverse',
			},
			svgElement('path', {
				d: shape,
				fill: isOpen ? 'none' : stroke.c,
				stroke: isOpen ? stroke.c : undefined,
				'stroke-width': isOpen ? 2 : undefined,
			}),
		),
	);
	return `url(#${id})`;
}
/**
 * Puts something at its place on the slide. The browser rounds a place to whole pixels before the slide is made larger or smaller,
 * so what is over goes into the transform: what is moved keeps to the mouse and to its frame, and does not shake.
 */
export function placeOnSlide(element: HTMLElement, { x, y, r }: Pick<Item, 'x' | 'y' | 'r'>): void {
	const left = Math.round(x);
	const top = Math.round(y);
	element.style.left = `${left}px`;
	element.style.top = `${top}px`;
	element.style.transform = `translate(${x - left}px,${y - top}px)${r ? ` rotate(${r}deg)` : ''}`;
}
function outline(item: Item, paths: readonly Path[], pictures: Pictures): SVGElement {
	const defs = svgElement('defs', {});
	/* a size in whole pixels is not rounded either */
	const width = Math.ceil(Math.max(item.w, 1));
	const height = Math.ceil(Math.max(item.h, 1));
	const root = svgElement('svg', { class: 'out', width, height, viewBox: `0 0 ${width} ${height}` }, defs);
	const color = fill(item.f, defs, pictures, item.w, item.h);
	const stroke = item.l;
	const strokeAttributes = stroke
		? {
				stroke: stroke.c,
				'stroke-width': stroke.w,
				'stroke-dasharray': stroke.dash,
				'stroke-linecap': stroke.cap,
				'stroke-linejoin': 'round',
			}
		: {};
	const isOpen = (data: string) => !data.includes('Z');
	for (const path of paths) {
		const isEmpty = path.fill === 'none' || color === 'none';
		const shade = (
			{ darken: ['#000', 0.4], darkenLess: ['#000', 0.2], lighten: ['#fff', 0.4], lightenLess: ['#fff', 0.2] } as Record<
				string,
				[string, number]
			>
		)[path.fill ?? ''];
		root.append(
			svgElement('path', {
				d: path.d,
				fill: isEmpty ? 'none' : color,
				...(path.line === false
					? {}
					: {
							...strokeAttributes,
							...(stroke && isOpen(path.d)
								? { 'marker-start': head(stroke.head, stroke, defs), 'marker-end': head(stroke.tail, stroke, defs) }
								: {}),
						}),
			}),
		);
		if (shade && !isEmpty) {
			root.append(svgElement('path', { d: path.d, fill: shade[0], 'fill-opacity': shade[1] }));
		}
	}
	if (item.fx || item.fy) {
		root.style.transformOrigin = `${item.w / 2}px ${item.h / 2}px`;
		root.style.transform = `scale(${item.fx ? -1 : 1},${item.fy ? -1 : 1})`;
	}
	if (item.sh) {
		root.style.filter = `drop-shadow(${item.sh})`;
	}
	return root;
}
const standIn = (name: string, words: string, what?: string): HTMLElement =>
	el('div', { class: 'stand' }, icon(name), el('span', {}, what || words));

function graphOf(item: Item): Element {
	const graph = item.svg && new DOMParser().parseFromString(item.svg, 'image/svg+xml').documentElement;
	if (graph && graph.localName === 'svg') {
		graph.classList.add('graph');
		return document.importNode(graph, true);
	}
	return standIn('table', t('slides.chart'), item.said);
}
/** A picture as it is cut, turned over and shaded; it comes when it has been read. */
function pictureOf(item: Item, part: string, pictures: Pictures): HTMLElement {
	const [left, top, right, bottom] = item.crop ?? [0, 0, 0, 0];
	const width = 1 - left - right || 1;
	const height = 1 - top - bottom || 1;
	const image = el('img', { alt: item.alt ?? item.n, draggable: false });
	const frame = el('div', { class: 'pic' }, image);
	image.style.cssText = '';
	Object.assign(image.style, {
		width: `${100 / width}%`,
		height: `${100 / height}%`,
		left: `${(-left / width) * 100}%`,
		top: `${(-top / height) * 100}%`,
	});
	if (item.clip) {
		frame.style.clipPath = `path("${item.clip}")`;
	}
	if (item.f?.alpha !== undefined) {
		frame.style.opacity = String(item.f.alpha);
	}
	if (item.fx || item.fy) {
		frame.style.transform = `scale(${item.fx ? -1 : 1},${item.fy ? -1 : 1})`;
	}
	if (item.sh) {
		frame.style.filter = `drop-shadow(${item.sh})`;
	}
	void pictures.get(part).then(url => {
		if (url) {
			image.src = url;
		} else {
			frame.replaceWith(standIn('picture', t('slides.noPicture')));
		}
	});
	return frame;
}
function textBoxOf(item: Item, body: Body): HTMLElement {
	const box = drawText(
		body,
		item.id,
		item.hint === undefined ? undefined : item.hint || t(item.ph === 'title' ? 'slides.addTitle' : 'slides.addText'),
	);
	const [left, top, right, bottom] = item.tr ?? [0, 0, item.w, item.h];
	Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
	const flip = (item.fy ? 'rotate(180deg) ' : '') + (item.m ? 'scaleX(-1)' : '');
	if (flip) {
		box.style.transform = flip;
	}
	return box;
}
function tableOf(item: Item, rows: NonNullable<Item['rows']>): HTMLElement {
	const border = (stroke: Stroke | undefined) =>
		stroke ? `${Math.max(1, stroke.w).toFixed(1)}px ${stroke.dash ? 'dashed' : 'solid'} ${stroke.c}` : '0';
	const table = el(
		'table',
		{},
		el(
			'colgroup',
			{},
			...item.cols!.map(width => {
				const col = el('col');
				col.style.width = `${width}px`;
				return col;
			}),
		),
		el(
			'tbody',
			{},
			...rows.map((row, rowIndex) => {
				const tableRow = el('tr');
				tableRow.style.height = `${row.h}px`;
				row.c.forEach((cell, colIndex) => {
					if (!cell) {
						return;
					}
					const tableCell = el('td', { colSpan: cell.cs, rowSpan: cell.rs });
					const cellStyle = tableCell.style;
					const box = drawText(cell.b, `${item.id}/${rowIndex},${colIndex}`);
					box.classList.add('in');
					cellStyle.verticalAlign = cell.b.anchor;
					cellStyle.borderLeft = border(cell.l);
					cellStyle.borderRight = border(cell.r);
					cellStyle.borderTop = border(cell.t);
					cellStyle.borderBottom = border(cell.d);
					if (cell.f?.c) {
						cellStyle.background = cell.f.c;
					} else if (cell.f?.g) {
						cellStyle.background = `linear-gradient(${cell.f.g.a + 90}deg,${cell.f.g.stops.map(([offset, color]) => `${color} ${offset}%`).join(',')})`;
					}
					tableCell.append(box);
					tableRow.append(tableCell);
				});
				return tableRow;
			}),
		),
	);
	table.style.width = `${item.w}px`;
	return table;
}
function draw(item: Item, pictures: Pictures): HTMLElement {
	const element = el('div', { class: `item ${item.k}` });
	const style = element.style;
	element.dataset.id = item.id;
	element.dataset.i = String(item.i);
	if (item.a) {
		element.dataset.a = item.a;
	}
	if (item.fixed) {
		element.classList.add('fixed');
	}
	placeOnSlide(element, item);
	style.width = `${item.w}px`;
	style.height = `${item.h}px`;
	if (item.k === 'chart') {
		element.append(graphOf(item));
	} else if (item.p) {
		element.append(pictureOf(item, item.p, pictures));
		if (item.k === 'picture' && item.o && item.l) {
			element.append(outline({ ...item, f: null, sh: undefined }, item.o, pictures));
		}
	} else if (item.k === 'picture' || item.k === 'media') {
		element.append(standIn('picture', t('slides.noPicture')));
	} else if (item.k === 'other') {
		element.append(standIn('page', t('slides.object')));
	} else if (item.k === 'diagram' && !item.kids?.length) {
		element.append(standIn('merge2', t('slides.diagram')));
	}
	if (item.k === 'shape' && item.o) {
		element.append(outline(item, item.o, pictures));
	}
	if (item.kids) {
		const children = el('div', { class: 'kids' }, ...item.kids.map(child => draw(child, pictures)));
		if (item.fx || item.fy) {
			children.style.transform = `scale(${item.fx ? -1 : 1},${item.fy ? -1 : 1})`;
		}
		element.append(children);
	}
	if (item.b) {
		element.append(textBoxOf(item, item.b));
	}
	if (item.rows) {
		element.append(tableOf(item, item.rows));
	}
	return element;
}
/** A slide in its own pixels; who shows it makes it larger or smaller. */
export function drawSlide(scene: Scene, width: number, height: number, pictures: Pictures): HTMLElement {
	const element = el('div', { class: 'slide' }, ...scene.items.map(item => draw(item, pictures)));
	element.style.width = `${width}px`;
	element.style.height = `${height}px`;
	const back = scene.back;
	if (back?.c) {
		element.style.background = back.c;
	} else if (back?.g) {
		element.style.background = back.g.round
			? `radial-gradient(circle,${back.g.stops.map(([offset, color]) => `${color} ${offset}%`).join(',')})`
			: `linear-gradient(${back.g.a + 90}deg,${back.g.stops.map(([offset, color]) => `${color} ${offset}%`).join(',')})`;
	} else if (back?.p) {
		void pictures.get(back.p).then(url => {
			if (url) {
				const image = el('img', { class: 'back', alt: '', src: url, draggable: false });
				element.prepend(image);
			}
		});
	}
	return element;
}
