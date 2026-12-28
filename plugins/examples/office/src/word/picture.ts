import { attribute, childNamed, localName, numberAttribute, parseXml, rawOf, textOf, walk, withAttrs, Xml } from '../core/xml';
import { escapeAttr, escapeText } from '../core/escape';
import { EMU, visibleText } from './read';

/** Where a picture or shape is: in the line like a letter, or beside, before or behind the text. Lengths are in pixels. */
export interface Place {
	wrap: 'line' | 'square' | 'top' | 'front' | 'behind';
	x: number;
	y: number;
	/** What it is measured from, or lined up in. */ fromX: string;
	fromY: string;
	alignX?: string;
	alignY?: string;
	gap: [number, number, number, number];
}
export interface Crop {
	l: number;
	t: number;
	r: number;
	b: number;
}
const toPixels = (emu: number | undefined): number => (emu ?? 0) / EMU;
const toEmu = (pixels: number): number => Math.round(pixels * EMU);
const placeByXml = new Map<string, Place>();
const anchorOf = (root: Xml): Xml | undefined => {
	for (const element of walk(root)) {
		if (element.name === 'wp:anchor') {
			return element;
		}
		if (element.name === 'wp:inline') {
			return undefined;
		}
	}
	return undefined;
};

export function placeOf(xml: string): Place {
	let place = placeByXml.get(xml);
	if (place) {
		return place;
	}
	const root = parseXml(xml);
	const anchor = anchorOf(root);
	if (!anchor) {
		place = { wrap: 'line', x: 0, y: 0, fromX: 'column', fromY: 'paragraph', gap: [0, 0, 0, 0] };
		const shape = [...walk(root)].find(element => element.name === 'v:shape' || element.name === 'v:rect');
		const css = attribute(shape, 'style') ?? '';
		const lengthOf = (name: string) => {
			const match = new RegExp(`(?:^|;)\\s*${name}:(-?[\\d.]+)(pt|in|px)?`).exec(css);
			return match ? +match[1] * (match[2] === 'in' ? 96 : match[2] === 'px' ? 1 : 4 / 3) : 0;
		};
		if (/position:absolute/.test(css)) {
			place = { ...place, wrap: /z-index:-/.test(css) ? 'behind' : 'front', x: lengthOf('margin-left'), y: lengthOf('margin-top') };
		}
	} else {
		const childOf = (name: string) =>
			childNamed(anchor, name) ??
			anchor.children
				.filter(child => localName(child) === 'AlternateContent')
				.map(child => childNamed(childNamed(child, 'Fallback'), name) ?? childNamed(childNamed(child, 'Choice'), name))
				.find(Boolean);
		const horizontal = childOf('positionH');
		const vertical = childOf('positionV');
		const positionOf = (element: Xml | undefined) => ({
			off: toPixels(Number(textOf(childNamed(element, 'posOffset'))) || 0),
			align: textOf(childNamed(element, 'align')).trim() || undefined,
		});
		const wrap = anchor.children.map(localName).find(name => name.startsWith('wrap'));
		const distanceOf = (name: string) => toPixels(numberAttribute(anchor, name));
		place = {
			wrap:
				wrap === 'wrapNone' || !wrap
					? /^(1|true)$/.test(attribute(anchor, 'behindDoc') ?? '')
						? 'behind'
						: 'front'
					: wrap === 'wrapTopAndBottom'
						? 'top'
						: 'square',
			x: positionOf(horizontal).off,
			y: positionOf(vertical).off,
			alignX: positionOf(horizontal).align,
			alignY: positionOf(vertical).align,
			fromX: attribute(horizontal, 'relativeFrom') ?? 'column',
			fromY: attribute(vertical, 'relativeFrom') ?? 'paragraph',
			gap: [distanceOf('distT'), distanceOf('distR'), distanceOf('distB'), distanceOf('distL')],
		};
	}
	if (placeByXml.size > 500) {
		placeByXml.clear();
	}
	placeByXml.set(xml, place);
	return place;
}
/** The size in the XML; a picture turned or cut keeps that. */
export function sized(xml: string, width: number, height: number): string {
	const extentX = toEmu(width);
	const extentY = toEmu(height);
	return xml
		.replace(/<(wp:extent|a:ext)(?=[^>]*\scx=)[^>]*>/g, tag => withAttrs(tag, { cx: extentX, cy: extentY }))
		.replace(
			/(<v:shape\b[^>]*\sstyle=")([^"]*)"/g,
			(_, start, style) =>
				`${start}${style.replace(/(^|;)(\s*)width:[^;]*/, `$1$2width:${width * 0.75}pt`).replace(/(^|;)(\s*)height:[^;]*/, `$1$2height:${height * 0.75}pt`)}"`,
		);
}
/** Puts a picture into the line or beside the text. Only DrawingML can do that; older pictures stay as they are. */
export function placed(xml: string, change: Partial<Place>): string {
	const root = parseXml(xml);
	const container = [...walk(root)].find(element => element.name === 'wp:inline' || element.name === 'wp:anchor');
	if (!container) {
		return xml;
	}
	const current = placeOf(xml);
	const place = { ...current, ...change };
	const children = container.children.filter(
		child => !/^(simplePos|positionH|positionV|wrap\w+|sizeRelH|sizeRelV|AlternateContent)$/.test(localName(child)),
	);
	const rawChild = (name: string) => {
		const child = children.find(candidate => localName(candidate) === name);
		return child ? child.source.slice(child.start, child.end) : '';
	};
	const others = children
		.filter(child => !/^(extent|effectExtent)$/.test(localName(child)))
		.map(child => child.source.slice(child.start, child.end))
		.join('');
	const namespaces = (/\sxmlns:\w+="[^"]*"/g[Symbol.match](container.source.slice(container.start, container.open)) ?? []).join('');
	const distances = (['distT', 'distR', 'distB', 'distL'] as const)
		.map((name, index) => `${name}="${toEmu(place.gap[index])}"`)
		.join(' ');
	const positionXml = (axis: 'H' | 'V') => {
		const align = axis === 'H' ? place.alignX : place.alignY;
		return `<wp:position${axis} relativeFrom="${axis === 'H' ? place.fromX : place.fromY}">${align ? `<wp:align>${align}</wp:align>` : `<wp:posOffset>${toEmu(axis === 'H' ? place.x : place.y)}</wp:posOffset>`}</wp:position${axis}>`;
	};
	const replacement =
		place.wrap === 'line'
			? `<wp:inline${namespaces} distT="0" distB="0" distL="0" distR="0">${rawChild('extent')}${rawChild('effectExtent')}${others}</wp:inline>`
			: `<wp:anchor${namespaces} ${distances} simplePos="0" relativeHeight="${251658240}" behindDoc="${place.wrap === 'behind' ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>${positionXml('H')}${positionXml('V')}${rawChild('extent')}${rawChild('effectExtent') || '<wp:effectExtent l="0" t="0" r="0" b="0"/>'}${place.wrap === 'square' ? '<wp:wrapSquare wrapText="bothSides"/>' : place.wrap === 'top' ? '<wp:wrapTopAndBottom/>' : '<wp:wrapNone/>'}${others}</wp:anchor>`;
	return xml.slice(0, container.start) + replacement + xml.slice(container.end);
}
/** What is cut off at each side, in parts of the picture. */
export function cropOf(xml: string): Crop | undefined {
	const tag = /<a:srcRect\b[^>]*>/.exec(xml)?.[0];
	if (!tag) {
		return undefined;
	}
	const shareOf = (side: string) => (Number(new RegExp(`\\s${side}="(-?\\d+)"`).exec(tag)?.[1]) || 0) / 100000;
	const crop = { l: shareOf('l'), t: shareOf('t'), r: shareOf('r'), b: shareOf('b') };
	return crop.l || crop.t || crop.r || crop.b ? crop : undefined;
}
export function cropped(xml: string, crop: Crop | undefined): string {
	const thousandths = (share: number) => Math.round(share * 100000);
	const tag = crop
		? `<a:srcRect l="${thousandths(crop.l)}" t="${thousandths(crop.t)}" r="${thousandths(crop.r)}" b="${thousandths(crop.b)}"/>`
		: '';
	return /<a:srcRect\b[^>]*>/.test(xml)
		? xml.replace(/<a:srcRect\b[^>]*>(?:<\/a:srcRect>)?/, tag)
		: xml.replace(/<(a:stretch|a:tile)\b/, `${tag}<$1`);
}
export const described = (xml: string, alt: string): string =>
	xml.replace(/<wp:docPr\b[^>]*>/, tag => withAttrs(tag, { descr: alt || undefined }));
export const turnOf = (xml: string): number => (Number(/<a:xfrm\b[^>]*\srot="(-?\d+)"/.exec(xml)?.[1]) || 0) / 60000;

const NAMESPACES = {
	wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
	a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
	pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
	wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
};
/** A new picture; the writer puts the relation of `key` and numbers of their own into it. */
export const newPicture = (key: string, width: number, height: number, alt: string): string => {
	const extentX = toEmu(width);
	const extentY = toEmu(height);
	return `<w:drawing><wp:inline xmlns:wp="${NAMESPACES.wp}" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${extentX}" cy="${extentY}"/><wp:docPr id="0" name="Picture"${alt ? ` descr="${escapeAttr(alt)}"` : ''}/><a:graphic xmlns:a="${NAMESPACES.a}"><a:graphicData uri="${NAMESPACES.pic}"><pic:pic xmlns:pic="${NAMESPACES.pic}"><pic:nvPicPr><pic:cNvPr id="0" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="office:${key}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${extentX}" cy="${extentY}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
};
/** A box with text in it, at the right of the paragraph; its body is a paragraph. */
export const newBox = (width: number, height: number, body: string): string => {
	const extentX = toEmu(width);
	const extentY = toEmu(height);
	return `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:wps="${NAMESPACES.wps}" Requires="wps"><w:drawing><wp:anchor xmlns:wp="${NAMESPACES.wp}" distT="45720" distB="45720" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${extentX}" cy="${extentY}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="0" name="Text Box"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="${NAMESPACES.a}"><a:graphicData uri="${NAMESPACES.wps}"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${extentX}" cy="${extentY}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent>${body}</w:txbxContent></wps:txbx><wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t"/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:t xml:space="preserve"> </w:t></mc:Fallback></mc:AlternateContent>`;
};
/** The text in a shape, one line for a paragraph; undefined if it has none or more than text. */
export function boxText(xml: string): string | undefined {
	const content = [...walk(parseXml(xml))].find(element => localName(element) === 'txbxContent');
	return content &&
		content.children.every(child => localName(child) === 'p') &&
		![...walk(content)].some(element => /^(drawing|pict|object|fldChar|footnoteReference)$/.test(localName(element)))
		? content.children.map(visibleText).join('\n')
		: undefined;
}
/** Another text in a shape; each line keeps the look that the paragraph at its place has. */
export function boxWith(xml: string, text: string): string {
	const contents = [...walk(parseXml(xml))].filter(element => localName(element) === 'txbxContent');
	const lines = text.split('\n');
	for (const content of contents.reverse()) {
		const body = lines
			.map((line, index) => {
				const old = content.children[Math.min(index, content.children.length - 1)] as Xml | undefined;
				if (old && index < content.children.length && visibleText(old) === line) {
					return rawOf(old);
				}
				const properties = childNamed(old, 'pPr');
				const oldRun = old && [...walk(old)].find(element => localName(element) === 'r');
				const runProperties = childNamed(oldRun, 'rPr') ?? childNamed(properties, 'rPr');
				return `<w:p>${properties ? rawOf(properties) : ''}${
					line
						? `<w:r>${runProperties ? rawOf(runProperties) : ''}${line
								.split('\t')
								.map(piece => (piece ? `<w:t xml:space="preserve">${escapeText(piece)}</w:t>` : ''))
								.join('<w:tab/>')}</w:r>`
						: ''
				}</w:p>`;
			})
			.join('');
		xml = `${xml.slice(0, content.open)}${body}${xml.slice(content.close)}`;
	}
	return xml;
}
/** The size of a drawing, in pixels. */
export const extentOf = (xml: string): { w: number; h: number } => {
	const match = /<wp:extent\b[^>]*\scx="(\d+)"[^>]*\scy="(\d+)"/.exec(xml);
	return { w: match ? +match[1] / EMU : 100, h: match ? +match[2] / EMU : 100 };
};
/** A shape as it is drawn: its form, colours and the text in it. */
export interface Shape {
	w: number;
	h: number;
	form: string;
	fill?: string;
	line?: string;
	width: number;
	dash?: boolean;
	pad: [number, number, number, number];
	/** The text's place from top to bottom. */ at?: string;
	body?: Xml;
	x: number;
	y: number;
	turn: number;
	flip?: boolean;
}
const THEME_COLORS: Record<string, string> = {
	black: '#000000',
	white: '#ffffff',
	tx1: '#000000',
	bg1: '#ffffff',
	dk1: '#000000',
	lt1: '#ffffff',
	dk2: '#44546a',
	tx2: '#44546a',
	lt2: '#e7e6e6',
	bg2: '#e7e6e6',
	accent1: '#4472c4',
	accent2: '#ed7d31',
	accent3: '#a5a5a5',
	accent4: '#ffc000',
	accent5: '#5b9bd5',
	accent6: '#70ad47',
};
const colorOf = (element: Xml | undefined, theme: Record<string, string>): string | undefined => {
	for (const child of element?.children ?? []) {
		const value = attribute(child, 'val') ?? '';
		if (localName(child) === 'srgbClr') {
			return `#${value.toLowerCase()}`;
		}
		if (localName(child) === 'schemeClr' || localName(child) === 'prstClr') {
			const color =
				theme[({ tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2' } as Record<string, string>)[value] ?? value] ??
				THEME_COLORS[value];
			const brightness = numberAttribute(childNamed(child, 'lumMod'), 'val');
			const added = numberAttribute(childNamed(child, 'lumOff'), 'val') ?? 0;
			if (!color || brightness === undefined) {
				return color;
			}
			return `#${[1, 3, 5]
				.map(start =>
					Math.min(255, Math.round((parseInt(color.slice(start, start + 2), 16) * brightness) / 100000 + (255 * added) / 100000))
						.toString(16)
						.padStart(2, '0'),
				)
				.join('')}`;
		}
		if (localName(child) === 'sysClr') {
			return `#${(attribute(child, 'lastClr') ?? '000000').toLowerCase()}`;
		}
	}
	return undefined;
};
/** The shapes in a drawing, a group's with their places in it. */
export function shapesOf(xml: string, theme: Record<string, string>): { w: number; h: number; list: Shape[] } | undefined {
	const root = parseXml(xml);
	const first = root.children[0];
	const drawing = first && localName(first) === 'AlternateContent' ? (childNamed(first, 'Choice') ?? first) : root;
	const elements = [...walk(drawing)];
	const extent = elements.find(element => element.name === 'wp:extent');
	if (!extent) {
		return undefined;
	}
	const width = toPixels(numberAttribute(extent, 'cx'));
	const height = toPixels(numberAttribute(extent, 'cy'));
	const shapes: Shape[] = [];
	const collect = (parent: Xml, scaleX: number, scaleY: number, offsetX: number, offsetY: number) => {
		for (const child of parent.children) {
			if (localName(child) === 'wgp' || localName(child) === 'grpSp') {
				const transform = childNamed(childNamed(child, 'grpSpPr'), 'xfrm');
				const offset = childNamed(transform, 'off');
				const extent = childNamed(transform, 'ext');
				const childOffset = childNamed(transform, 'chOff');
				const childExtent = childNamed(transform, 'chExt');
				const groupScaleX =
					numberAttribute(childExtent, 'cx') || 0
						? (numberAttribute(extent, 'cx') ?? 1) / numberAttribute(childExtent, 'cx')!
						: 1;
				const groupScaleY =
					numberAttribute(childExtent, 'cy') || 0
						? (numberAttribute(extent, 'cy') ?? 1) / numberAttribute(childExtent, 'cy')!
						: 1;
				collect(
					child,
					scaleX * groupScaleX,
					scaleY * groupScaleY,
					offsetX + (toPixels(numberAttribute(offset, 'x')) - toPixels(numberAttribute(childOffset, 'x')) * groupScaleX) * scaleX,
					offsetY + (toPixels(numberAttribute(offset, 'y')) - toPixels(numberAttribute(childOffset, 'y')) * groupScaleY) * scaleY,
				);
				continue;
			}
			if (localName(child) !== 'wsp') {
				collect(child, scaleX, scaleY, offsetX, offsetY);
				continue;
			}
			const properties = childNamed(child, 'spPr');
			const transform = childNamed(properties, 'xfrm');
			const offset = childNamed(transform, 'off');
			const extent = childNamed(transform, 'ext');
			const outline = childNamed(properties, 'ln');
			const style = childNamed(child, 'style');
			const bodyProperties = childNamed(child, 'bodyPr');
			const paddingOf = (name: string, fallback: number) => toPixels(numberAttribute(bodyProperties, name) ?? fallback);
			const hasNoFill = (element: Xml | undefined) => !!childNamed(element, 'noFill');
			shapes.push({
				x: offsetX + toPixels(numberAttribute(offset, 'x')) * scaleX,
				y: offsetY + toPixels(numberAttribute(offset, 'y')) * scaleY,
				w: extent ? toPixels(numberAttribute(extent, 'cx')) * scaleX : width,
				h: extent ? toPixels(numberAttribute(extent, 'cy')) * scaleY : height,
				form: attribute(childNamed(properties, 'prstGeom'), 'prst') ?? 'rect',
				fill: hasNoFill(properties)
					? undefined
					: (colorOf(childNamed(properties, 'solidFill'), theme) ??
						colorOf(childNamed(childNamed(childNamed(properties, 'gradFill'), 'gsLst'), 'gs'), theme) ??
						colorOf(childNamed(style, 'fillRef'), theme)),
				line: hasNoFill(outline)
					? undefined
					: (colorOf(childNamed(outline, 'solidFill'), theme) ??
						((numberAttribute(childNamed(style, 'lnRef'), 'idx') ?? 0) > 0
							? colorOf(childNamed(style, 'lnRef'), theme)
							: undefined)),
				width: Math.max(0.5, toPixels(numberAttribute(outline, 'w') ?? 9525)),
				dash: !!childNamed(outline, 'prstDash') && attribute(childNamed(outline, 'prstDash'), 'val') !== 'solid',
				pad: [paddingOf('tIns', 45720), paddingOf('rIns', 91440), paddingOf('bIns', 45720), paddingOf('lIns', 91440)],
				at: attribute(bodyProperties, 'anchor'),
				body: childNamed(childNamed(child, 'txbx'), 'txbxContent'),
				turn: (numberAttribute(transform, 'rot') ?? 0) / 60000,
				flip: attribute(transform, 'flipV') === '1',
			});
		}
	};
	collect(drawing, 1, 1, 0, 0);
	if (shapes.length === 1 && !elements.some(element => /^(wgp|grpSp)$/.test(localName(element)))) {
		shapes[0].x = 0;
		shapes[0].y = 0;
	}
	return shapes.length ? { w: width, h: height, list: shapes } : undefined;
}
