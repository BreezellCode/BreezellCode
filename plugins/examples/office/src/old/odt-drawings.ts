import { childNamed, childrenNamed, localName, parseXml, textOf, walk, Xml } from '../core/xml';
import type { DocxOut } from './docx-out';
import { Drawing, EMU_PER_TWIP, freeLine, Place, wrapOf } from './drawing-layer';
import { OdtFile } from './odt-file';
import { pathOf, shapeOf } from './odt-shapes';
import { Attributes, attributesOf, borderOf, NO_ATTRIBUTES, rgbOf, twipsOf } from './odt-values';
import { printedSize } from './pictures';

/** Something of the drawing layer with its place and size: in twips while it is read, in EMU afterwards. */
export interface Figure {
	drawn: Drawing;
	x: number;
	y: number;
	w: number;
	h: number;
}
interface Picture {
	name: string;
	/** With the density it was made for, not in dots as web pages count: that is what lengths for cutting refer to. */
	size?: [number, number];
}

/** The pictures, frames, shapes and formulas of an OpenDocument text. */
export class Drawings {
	private readonly pictures = new Map<string, Picture | undefined>();

	/** `writeText`: writes what stands in a frame or a shape of this width, and gives its xml. */
	constructor(
		private readonly file: OdtFile,
		private readonly out: DocxOut,
		private readonly writeText: (elements: readonly Xml[], room: number) => string,
	) {}
	/** What an element of the drawing layer is, where there is this much width; undefined when nothing of it can be shown. */
	figure(element: Xml, attributes: Attributes, style: Attributes, room: number): Figure | undefined {
		const name = localName(element);
		const drawn: Drawing = {
			shape: 'rect',
			alt: textOf(childNamed(element, 'desc')) || textOf(childNamed(element, 'title')) || undefined,
		};
		const twipsFor = (name: string) => twipsOf(attributes[name] ?? style[name]) ?? 0;
		const figure: Figure = { drawn, x: twipsFor('x'), y: twipsFor('y'), w: twipsFor('width'), h: twipsFor('height') };
		let content: readonly Xml[] = element.children;
		if (name === 'frame') {
			if (!this.setPicture(figure, element, style, room)) {
				const box = childNamed(element, 'text-box');
				if (!box) {
					return undefined;
				}
				content = box.children;
				setBox(figure, attributes, attributesOf(box), style);
			}
		} else {
			paint(drawn, style);
			if (!setShape(figure, element, attributes, twipsFor)) {
				return undefined;
			}
		}
		this.setFade(drawn, style);
		if (attributes.transform) {
			turn(figure, attributes.transform);
		}
		if (!drawn.picture) {
			setInset(drawn, style, name === 'frame');
			const blocks = content.filter(child => /^(p|h|list|table|section)$/.test(localName(child)));
			if (blocks.some(block => block.children.length || textOf(block).trim())) {
				drawn.text = this.writeText(blocks, Math.max(200, figure.w));
			}
		}
		return {
			drawn,
			x: figure.x * EMU_PER_TWIP,
			y: figure.y * EMU_PER_TWIP,
			w: figure.w * EMU_PER_TWIP,
			h: figure.h * EMU_PER_TWIP,
		};
	}
	/** The first of a frame's pictures that there is. */
	private setPicture(figure: Figure, element: Xml, style: Attributes, room: number): boolean {
		const { drawn } = figure;
		for (const image of childrenNamed(element, 'image')) {
			const picture = this.image(image);
			if (picture) {
				const fullSize = picture.size;
				setMissingSize(figure, fullSize, room);
				const clipMatch = /^rect\((.*)\)$/.exec(style.clip ?? '');
				const [top, right, bottom, left] = clipMatch ? clipMatch[1].split(/[\s,]+/).map(part => twipsOf(part) ?? 0) : [0, 0, 0, 0];
				drawn.picture = picture.name;
				if (fullSize && (top || right || bottom || left)) {
					drawn.cut = [left / fullSize[0], top / fullSize[1], right / fullSize[0], bottom / fullSize[1]].map(share =>
						Math.round(Math.max(-0.99, Math.min(0.99, share)) * 1e5),
					);
				}
				return true;
			}
		}
		return false;
	}
	private image(element: Xml): Picture | undefined {
		const href = attributesOf(element).href;
		const embedded = childNamed(element, 'binary-data');
		if (embedded) {
			return this.measured(Buffer.from(textOf(embedded), 'base64'));
		}
		const name = (href ?? '').replace(/^\.\//, '');
		if (!name || !this.file.pkg?.has(name)) {
			return undefined;
		}
		if (!this.pictures.has(name)) {
			const size = this.file.pkg.sizeOf(name);
			this.out.room -= size;
			let bytes: Buffer | undefined;
			try {
				bytes = this.out.room > 0 ? this.file.pkg.read(name) : undefined;
			} catch {
				bytes = undefined;
			}
			this.pictures.set(name, bytes && this.measured(bytes));
		}
		return this.pictures.get(name);
	}
	private measured(bytes: Buffer): Picture | undefined {
		const name = this.out.addPicture(bytes);
		return name ? { name, size: printedSize(bytes) } : undefined;
	}
	private setFade(drawn: Drawing, style: Attributes): void {
		const gradient =
			style.fill === 'gradient' ? attributesOf(this.file.commonStyles.get(`gradient ${style['fill-gradient-name']}`)) : NO_ATTRIBUTES;
		const startColor = rgbOf(gradient['start-color']);
		const endColor = rgbOf(gradient['end-color']);
		if (startColor && endColor && !drawn.picture) {
			drawn.fade = {
				colors: gradient.style === 'axial' ? [endColor, startColor, endColor] : [startColor, endColor],
				angle:
					90 -
					(/deg|rad/.test(gradient.angle ?? '')
						? parseFloat(gradient.angle!) * (gradient.angle!.includes('rad') ? 180 / Math.PI : 1)
						: (+(gradient.angle ?? 0) || 0) / 10),
			};
		}
	}
	/** A formula as LibreOffice's own words for it; there is no picture of it that Word could show. */
	formula(element: Xml): string {
		const name = `${(attributesOf(element).href ?? '').replace(/^\.\//, '')}/content.xml`;
		let root = childNamed(element, 'math');
		if (!root && this.file.pkg?.has(name) && this.file.pkg.sizeOf(name) < 1e6) {
			try {
				root = parseXml(this.file.pkg.text(name).replace(/<!DOCTYPE[^>]*>/, '')).children.find(
					child => localName(child) === 'math',
				);
			} catch {
				return '';
			}
		}
		if (!root) {
			return '';
		}
		for (const descendant of walk(root)) {
			if (localName(descendant) === 'annotation') {
				return textOf(descendant).replace(/\s+/g, ' ').trim();
			}
		}
		return textOf(root).replace(/\s+/g, ' ').trim();
	}
}
/** A frame that says no size is as large as its picture, but not wider than the text; with one length given, the other follows. */
function setMissingSize(figure: Figure, [width, height]: [number, number] = [1440, 1440], room: number): void {
	const ratio = width > 0 && height > 0 ? height / width : 1;
	figure.w ||= figure.h ? Math.min(1e6, figure.h / ratio) : Math.min(width || 1440, room > 0 ? room : Infinity);
	figure.h ||= Math.min(1e6, figure.w * ratio);
}
/** A frame with text: its size may be that of the text, its line that of a border. */
function setBox(figure: Figure, attributes: Attributes, box: Attributes, style: Attributes): void {
	const { drawn } = figure;
	const background =
		style.opacity === '0%'
			? undefined
			: (rgbOf(style['background-color']) ?? (style.fill === 'solid' ? rgbOf(style['fill-color']) : undefined));
	figure.w ||= twipsOf(box['min-width']) ?? 2880;
	drawn.growsWithText = box['min-height'] ? !attributes.height : !!style['min-height'] && style['auto-grow-height'] !== 'false';
	figure.h ||= twipsOf(box['min-height']) ?? 720;
	drawn.fill = background;
	const frameBorder = borderOf(style['border-top'] ?? style.border);
	if (style.stroke && style.stroke !== 'none') {
		drawn.lineColor = rgbOf(style['stroke-color']) ?? '000000';
		drawn.lineWidth = (twipsOf(style['stroke-width']) ?? 0) * EMU_PER_TWIP || undefined;
	} else if (frameBorder && frameBorder.val !== 'nil') {
		drawn.lineColor = frameBorder.color === 'auto' ? '000000' : String(frameBorder.color);
		drawn.lineWidth = Number(frameBorder.sz) * 1587;
	}
}
function paint(drawn: Drawing, style: Attributes): void {
	drawn.fill = style.fill === 'none' || style.opacity === '0%' ? undefined : (rgbOf(style['fill-color']) ?? '729FCF');
	drawn.lineColor = style.stroke === 'none' ? undefined : (rgbOf(style['stroke-color']) ?? '3465A4');
	drawn.lineWidth = (twipsOf(style['stroke-width']) ?? 0) * EMU_PER_TWIP || undefined;
}
/** Says whether the shape has anything to show. */
function setShape(figure: Figure, element: Xml, attributes: Attributes, twipsFor: (name: string) => number): boolean {
	const { drawn } = figure;
	const name = localName(element);
	if (name === 'line' || name === 'connector') {
		const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(twipsFor);
		drawn.shape = 'line';
		figure.x = Math.min(x1, x2);
		figure.y = Math.min(y1, y2);
		figure.w = Math.abs(x2 - x1);
		figure.h = Math.abs(y2 - y1);
		drawn.flip = `${x2 < x1 ? 'h' : ''}${y2 < y1 ? 'v' : ''}`;
	}
	if (name === 'ellipse' || name === 'circle') {
		drawn.shape = 'ellipse';
		const radius = twipsFor('r');
		if (!figure.w && !figure.h) {
			figure.w = 2 * (twipsFor('rx') || radius);
			figure.h = 2 * (twipsFor('ry') || radius);
			figure.x = twipsFor('cx') - figure.w / 2;
			figure.y = twipsFor('cy') - figure.h / 2;
		}
	}
	if (name === 'rect' && twipsFor('corner-radius')) {
		drawn.shape = 'roundRect';
	}
	if (name === 'custom-shape') {
		const geometry = attributesOf(childNamed(element, 'enhanced-geometry'));
		drawn.shape = shapeOf(geometry.type);
		drawn.flip = `${geometry['mirror-horizontal'] === 'true' ? 'h' : ''}${geometry['mirror-vertical'] === 'true' ? 'v' : ''}`;
	}
	if (name === 'polyline' || name === 'polygon' || name === 'path') {
		drawn.path = linePath(name, attributes);
		if (!drawn.path) {
			return false;
		}
		if (name === 'polyline') {
			drawn.fill = undefined;
		}
	}
	return true;
}
function linePath(name: string, attributes: Attributes): Drawing['path'] {
	const [left, top, width, height] = (attributes.viewBox ?? '').split(/[\s,]+/).map(Number);
	const [points, steps] =
		name === 'path'
			? pathOf(attributes.d ?? '')
			: [
					(attributes.points ?? '')
						.trim()
						.split(/\s+/)
						.slice(0, 4001)
						.map(pair => pair.split(',').map(Number)),
					[],
				];
	if (name === 'polygon') {
		steps.push(0x4000, Math.max(0, points.length - 1), 0x6001);
	}
	return freeLine(points, steps, [left, top, left + width, top + height]);
}
/** Turning and moving, which are said together: the place is then that of the shape before it was turned. */
function turn(figure: Figure, transform: string): void {
	const rotateMatch = /rotate\s*\(\s*([-\d.e]+)/.exec(transform);
	const moveMatch = /translate\s*\(\s*([-\d.]+\w+)[\s,]*([-\d.]+\w+)?/.exec(transform);
	const angle = rotateMatch ? +rotateMatch[1] || 0 : 0;
	const moveX = twipsOf(moveMatch?.[1]) ?? 0;
	const moveY = twipsOf(moveMatch?.[2]) ?? 0;
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const centerX = figure.x + figure.w / 2;
	const centerY = figure.y + figure.h / 2;
	figure.x = moveX + centerX * cos + centerY * sin - figure.w / 2;
	figure.y = moveY - centerX * sin + centerY * cos - figure.h / 2;
	figure.drawn.turn = Math.round((-angle * 180) / Math.PI) || undefined;
}
/** How far the text is from the edges, and where it stands. */
function setInset(drawn: Drawing, style: Attributes, isFrame: boolean): void {
	const paddingOf = (side: string, fallback: number) =>
		Math.round((twipsOf(style[`padding-${side}`] ?? style.padding) ?? fallback) * EMU_PER_TWIP);
	const hasDefault = isFrame ? 0 : 1;
	drawn.padding = [
		paddingOf('left', hasDefault * 142),
		paddingOf('top', hasDefault * 71),
		paddingOf('right', hasDefault * 142),
		paddingOf('bottom', hasDefault * 71),
	];
	drawn.verticalAlign = { middle: 'ctr', bottom: 'b' }[style['textarea-vertical-align'] ?? style['vertical-align'] ?? ''];
	drawn.isVertical = style['writing-mode']?.startsWith('tb');
}
/** How something stands on the page: from where it is counted, and how the text runs around it. */
export function placeOf(onPage: boolean, style: Attributes, isFrame: boolean, isInline: boolean): Place {
	const origins: Record<string, string> = {
		page: 'page',
		'page-content': 'margin',
		'page-start-margin': 'leftMargin',
		'page-end-margin': 'rightMargin',
		char: 'character',
	};
	const fromX = isInline ? 'character' : (origins[style['horizontal-rel'] ?? ''] ?? (onPage ? 'page' : 'column'));
	const fromY = isInline
		? 'line'
		: ({ page: 'page', 'page-content': 'margin', line: 'line' }[style['vertical-rel'] ?? ''] ?? (onPage ? 'page' : 'paragraph'));
	const horizontal = style['horizontal-pos'] ?? '';
	const vertical = style['vertical-pos'] ?? '';
	const wrap = style.wrap ?? (isFrame ? 'none' : 'run-through');
	const gap = ['left', 'top', 'right', 'bottom'].map(side =>
		Math.max(0, (twipsOf(style[`margin-${side}`] ?? style.margin) ?? 0) * EMU_PER_TWIP),
	);
	return {
		x: 0,
		y: 0,
		fromX,
		fromY,
		alignX: /^(left|center|right|inside|outside)$/.test(horizontal) ? horizontal : undefined,
		alignY: { top: 'top', middle: 'center', bottom: 'bottom' }[vertical],
		...wrapOf(wrap === 'none' ? 1 : wrap === 'run-through' ? 3 : 2, { left: 1, right: 2, dynamic: 3, biggest: 3 }[wrap] ?? 0),
		isBehindText: wrap === 'run-through' && style['run-through'] === 'background',
		margins: gap,
	};
}
