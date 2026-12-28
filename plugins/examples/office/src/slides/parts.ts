import { Problem } from '../core/problem';
import {
	attribute,
	childNamed,
	childrenNamed,
	localName,
	numberAttribute,
	parseXml,
	Patch,
	descendantAt,
	rawOf,
	tagOf,
	walk,
	withAttrs,
	Xml,
} from '../core/xml';
import { escapeAttr, escapeText, relationsOf } from '../core/zip';
import { Deck, find, idOf, Item, Slide } from './deck';
import type { Body } from './text';
import { EMU } from './theme';

/** A colour: `#rrggbb`, or one of the theme such as `accent1`, made lighter (`accent1+40`) or darker (`accent1-25`) by so many per cent. */
export type Ink = string;
/** What fills something: null is nothing, `g` runs from colour to colour, `p` is a picture. */
export type Fill = null | Ink | { g: Ink[]; a: number } | { p: Uint8Array; kind: string };
export interface LineSet {
	c?: Ink;
	/** Points. */
	w?: number;
	dash?: string;
	head?: string;
	tail?: string;
}

export const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
export const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.';
export const emu = (pixels: number) => Math.round(pixels * EMU);
const FILL = 'noFill|solidFill|gradFill|blipFill|pattFill|grpFill';
/** The children of an element in the order that the format wants; names between bars take each other's place. */
export const ORDER = {
	sp: ['xfrm', 'custGeom|prstGeom', FILL, 'ln', 'effectLst|effectDag', 'scene3d', 'sp3d', 'extLst'],
	ln: [FILL, 'prstDash|custDash', 'round|bevel|miter', 'headEnd', 'tailEnd', 'extLst'],
	p: [
		'lnSpc',
		'spcBef',
		'spcAft',
		'buClrTx|buClr',
		'buSzTx|buSzPct|buSzPts',
		'buFontTx|buFont',
		'buNone|buAutoNum|buChar|buBlip',
		'tabLst',
		'defRPr',
		'extLst',
	],
	r: [
		'ln',
		FILL,
		'effectLst|effectDag',
		'highlight',
		'uLnTx|uLn',
		'uFillTx|uFill',
		'latin',
		'ea',
		'cs',
		'sym',
		'hlinkClick',
		'hlinkMouseOver',
		'rtl',
		'extLst',
	],
	body: ['prstTxWarp', 'noAutofit|normAutofit|spAutoFit', 'scene3d', 'sp3d|flatTx', 'extLst'],
	tc: ['lnL', 'lnR', 'lnT', 'lnB', 'lnTlToBr', 'lnBlToTr', 'cell3D', FILL, 'headers', 'extLst'],
	blip: ['alphaModFix', 'extLst'],
	slide: ['cSld', 'clrMapOvr', 'transition|AlternateContent', 'timing', 'extLst'],
	nv: ['hlinkClick', 'hlinkHover', 'extLst'],
	pres: [
		'sldMasterIdLst',
		'notesMasterIdLst',
		'handoutMasterIdLst',
		'sldIdLst',
		'sldSz',
		'notesSz',
		'smartTags',
		'embeddedFontLst',
		'custShowLst',
		'photoAlbum',
		'custDataLst',
		'kinsoku',
		'defaultTextStyle',
		'modifyVerifier',
		'extLst',
	],
};
/** An element with children set, or with undefined taken away, and with other attributes; all else stays as it is. */
export function withKids(
	element: Xml,
	order: string[],
	set: Record<string, string | undefined>,
	attrs: Record<string, string | number | undefined> = {},
	name = element.name,
): string {
	const placeIn = (childName: string) => order.findIndex(names => names.split('|').includes(childName));
	const replaced = new Set(Object.keys(set).map(placeIn));
	const children = element.children
		.map(child => ({ n: placeIn(localName(child)), s: rawOf(child) }))
		.filter(child => child.n < 0 || !replaced.has(child.n));
	for (const [childName, xml] of Object.entries(set)) {
		if (xml === undefined) {
			continue;
		}
		const place = placeIn(childName);
		const next = children.findIndex(child => child.n > place);
		children.splice(next < 0 ? children.length : next, 0, { n: place, s: xml });
	}
	const tag = withAttrs(tagOf(element).replace(/^<[^\s/>]+/, `<${name}`), attrs).replace(/\s*\/?>$/, '');
	const inner = children.map(child => child.s).join('');
	return inner ? `${tag}>${inner}</${name}>` : `${tag}/>`;
}
export const prefixOf = (element: Xml | undefined, otherwise = 'a:'): string =>
	element ? (element.name.includes(':') ? element.name.slice(0, element.name.indexOf(':') + 1) : '') : otherwise;
/** An element from nothing, for `withKids`. */
export const emptyElement = (name: string): Xml => parseXml(`<${name}/>`).children[0];

export function colorXml(ink: Ink, transparency = 0, prefix = 'a:'): string {
	const alpha = transparency > 0 ? `<${prefix}alpha val="${Math.round((100 - Math.min(100, transparency)) * 1000)}"/>` : '';
	const match = /^(bg1|tx1|bg2|tx2|accent[1-6]|hlink|folHlink)(?:([+-])(\d+))?$/.exec(ink);
	if (!match) {
		return `<${prefix}srgbClr val="${ink
			.replace(/[^0-9a-f]/gi, '')
			.slice(0, 6)
			.padEnd(6, '0')
			.toUpperCase()}"${alpha ? `>${alpha}</${prefix}srgbClr>` : '/>'}`;
	}
	const amount = +(match[3] ?? 0) * 1000;
	const tone = !amount
		? ''
		: match[2] === '+'
			? `<${prefix}lumMod val="${100000 - amount}"/><${prefix}lumOff val="${amount}"/>`
			: `<${prefix}lumMod val="${100000 - amount}"/>`;
	return tone || alpha
		? `<${prefix}schemeClr val="${match[1]}">${tone}${alpha}</${prefix}schemeClr>`
		: `<${prefix}schemeClr val="${match[1]}"/>`;
}
export const PICTURE_TYPES: Record<string, string> = {
	png: 'image/png',
	jpeg: 'image/jpeg',
	jpg: 'image/jpeg',
	gif: 'image/gif',
	bmp: 'image/bmp',
	tiff: 'image/tiff',
	emf: 'image/x-emf',
	wmf: 'image/x-wmf',
	svg: 'image/svg+xml',
};
/** The name for a part that is not in use yet. */
export const nextName = (deck: Deck, part: string): string => {
	const match = /^(.*?)(\d*)(\.[^./]*)$/.exec(part)!;
	let number = 1;
	while (deck.pkg.has(`${match[1]}${number}${match[3]}`)) {
		number++;
	}
	return `${match[1]}${number}${match[3]}`;
};
export const typeOf = (deck: Deck, part: string): string | undefined => {
	const text = deck.pkg.text('[Content_Types].xml');
	const override = [...text.matchAll(/<(?:\w+:)?Override\s([^>]*)>/g)].find(
		match => (/PartName\s*=\s*["']([^"']*)/.exec(match[1])?.[1] ?? '').toLowerCase() === `/${part}`.toLowerCase(),
	);
	return override && /ContentType\s*=\s*["']([^"']*)/.exec(override[1])?.[1];
};
/** Puts a picture into the file, once however often it is used, and gives the relation to it. */
export function embedPicture(deck: Deck, part: string, bytes: Uint8Array, kind: string): string {
	const { pkg } = deck;
	const buffer = Buffer.from(bytes);
	const ext = kind.toLowerCase() === 'jpg' ? 'jpeg' : kind.toLowerCase();
	const type = PICTURE_TYPES[ext];
	if (!type || !buffer.length) {
		throw new Problem('badEdit', 'picture');
	}
	let target = pkg.names.find(
		partName => /\/media\//.test(partName) && pkg.sizeOf(partName) === buffer.length && pkg.read(partName).equals(buffer),
	);
	if (!target) {
		target = nextName(deck, `ppt/media/image1.${ext}`);
		pkg.set(target, buffer);
		pkg.defaultType(ext, type);
	}
	for (const [id, relation] of pkg.relations(part)) {
		if (relation.type === 'image' && !relation.external && pkg.find(relation.target) === target) {
			return id;
		}
	}
	return pkg.relate(part, 'image', target);
}
/** The size of a picture in its own dots. */
export function pictureSizeOf(bytes: Uint8Array): { w: number; h: number } | undefined {
	const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) {
		return { w: data.readUInt32BE(16), h: data.readUInt32BE(20) };
	}
	if (data.length > 10 && data.toString('latin1', 0, 3) === 'GIF') {
		return { w: data.readUInt16LE(6), h: data.readUInt16LE(8) };
	}
	if (data.length > 26 && data.toString('latin1', 0, 2) === 'BM') {
		return { w: data.readInt32LE(18), h: Math.abs(data.readInt32LE(22)) };
	}
	if (data.length > 4 && data.readUInt16BE(0) === 0xffd8) {
		let isTurned = false;
		for (let pos = 2; pos + 9 < data.length;) {
			if (data[pos] !== 0xff) {
				pos++;
				continue;
			}
			const marker = data[pos + 1];
			if (marker === 0xff || (marker >= 0xd0 && marker <= 0xd9) || marker === 1) {
				pos += marker === 0xff ? 1 : 2;
				continue;
			}
			const length = data.readUInt16BE(pos + 2);
			if (marker === 0xe1 && data.toString('latin1', pos + 4, pos + 8) === 'Exif') {
				const tiff = pos + 10;
				const isLittleEndian = data.toString('latin1', tiff, tiff + 2) === 'II';
				const u16 = (at: number) => (at + 2 <= data.length ? (isLittleEndian ? data.readUInt16LE(at) : data.readUInt16BE(at)) : 0);
				const directory =
					tiff + (tiff + 8 <= data.length ? (isLittleEndian ? data.readUInt32LE(tiff + 4) : data.readUInt32BE(tiff + 4)) : 0);
				for (let entry = 0, entryCount = Math.min(u16(directory), 200); entry < entryCount; entry++) {
					if (u16(directory + 2 + entry * 12) === 0x112) {
						isTurned = u16(directory + 10 + entry * 12) >= 5;
					}
				}
			}
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
				const h = data.readUInt16BE(pos + 5);
				const w = data.readUInt16BE(pos + 7);
				return isTurned ? { w: h, h: w } : { w, h };
			}
			pos += 2 + length;
		}
	}
	return undefined;
}
export const pictureKindOf = (bytes: Uint8Array): string | undefined =>
	bytes[0] === 0x89 && bytes[1] === 0x50
		? 'png'
		: bytes[0] === 0xff && bytes[1] === 0xd8
			? 'jpeg'
			: bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
				? 'gif'
				: bytes[0] === 0x42 && bytes[1] === 0x4d
					? 'bmp'
					: undefined;

export const fillXml = (deck: Deck, part: string, fill: Fill, transparency = 0): string =>
	fill === null
		? '<a:noFill/>'
		: typeof fill === 'string'
			? `<a:solidFill>${colorXml(fill, transparency)}</a:solidFill>`
			: 'g' in fill
				? `<a:gradFill rotWithShape="1"><a:gsLst>${fill.g.map((ink, index) => `<a:gs pos="${Math.round((index / Math.max(1, fill.g.length - 1)) * 100000)}">${colorXml(ink, transparency)}</a:gs>`).join('')}</a:gsLst><a:lin ang="${Math.round(fill.a * 60000)}" scaled="0"/></a:gradFill>`
				: `<a:blipFill dpi="0" rotWithShape="1"><a:blip xmlns:r="${REL}" r:embed="${embedPicture(deck, part, fill.p, fill.kind)}"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill>`;
/** A line with what is asked for set; one that is not there yet is black. */
export function lineXml(element: Xml | undefined, line: LineSet | null, name = 'a:ln', isNew = false): string {
	if (!line) {
		return `<${name}><a:noFill/></${name}>`;
	}
	const ink = line.c ?? (isNew ? 'tx1' : undefined);
	const end = (kind: string | undefined, endName: string) =>
		kind === undefined ? {} : { [endName]: `<a:${endName} type="${kind || 'none'}"/>` };
	return withKids(
		element ?? emptyElement(name),
		ORDER.ln,
		{
			...(ink ? { solidFill: `<a:solidFill>${colorXml(ink)}</a:solidFill>` } : {}),
			...(line.dash !== undefined ? { prstDash: `<a:prstDash val="${line.dash || 'solid'}"/>` } : {}),
			...end(line.head, 'headEnd'),
			...end(line.tail, 'tailEnd'),
		},
		line.w !== undefined ? { w: Math.round(line.w * 12700) } : {},
		name,
	);
}
/** What a click on something leads to, as the file writes it. */
export function linkXml(deck: Deck, part: string, to: string, name = 'a:hlinkClick'): string {
	const jump = (
		{ '#next': 'nextslide', '#prev': 'previousslide', '#first': 'firstslide', '#last': 'lastslide', '#end': 'endshow' } as Record<
			string,
			string
		>
	)[to];
	const ns = `xmlns:r="${REL}"`;
	if (jump) {
		return `<${name} ${ns} r:id="" action="ppaction://hlinkshowjump?jump=${jump}"/>`;
	}
	if (/^#\d+$/.test(to)) {
		const target = deck.slides().find(slide => slide.id === +to.slice(1));
		if (!target) {
			throw new Problem('notFound', 'slide');
		}
		return `<${name} ${ns} r:id="${deck.pkg.relate(part, 'slide', target.part)}" action="ppaction://hlinksldjump"/>`;
	}
	const url = /^[a-z][\w+.-]*:/i.test(to) ? to : /^[^\s@/]+@[^\s@/]+$/.test(to) ? `mailto:${to}` : `https://${to}`;
	if (!/^(https?|mailto|ftp|tel|file):/i.test(url)) {
		throw new Problem('badEdit', 'link');
	}
	for (const [id, relation] of deck.pkg.relations(part)) {
		if (relation.type === 'hyperlink' && relation.external && relation.target === url) {
			return `<${name} ${ns} r:id="${id}"/>`;
		}
	}
	return `<${name} ${ns} r:id="${deck.pkg.relate(part, 'hyperlink', url, true)}"/>`;
}

export const savePatch = (deck: Deck, part: string, patch: Patch): void => {
	if (patch.hasChanges) {
		deck.pkg.set(part, patch.apply());
	}
};
export const shapeTree = (deck: Deck, slide: Slide): Xml => {
	const shapes = descendantAt(deck.xml(slide.part), 'cSld', 'spTree');
	if (!shapes) {
		throw new Problem('damaged', slide.part);
	}
	return shapes;
};
export const slideById = (deck: Deck, id: number): Slide => {
	const found = deck.slides().find(slide => slide.id === id);
	if (!found) {
		throw new Problem('notFound', `slide ${id}`);
	}
	return found;
};
const SHAPE = /^(sp|pic|grpSp|graphicFrame|cxnSp)$/;
export const shapeElement = (deck: Deck, slide: Slide, id: string): Xml => {
	const element = find(shapeTree(deck, slide), id);
	if (!element || !SHAPE.test(localName(element))) {
		throw new Problem('badEdit');
	}
	return element;
};
export const frameXml = (x: number, y: number, w: number, h: number, turn: { fx?: boolean; fy?: boolean; r?: number } = {}): string =>
	`<a:xfrm${turn.r ? ` rot="${Math.round((((turn.r % 360) + 360) % 360) * 60000)}"` : ''}${turn.fx ? ' flipH="1"' : ''}${turn.fy ? ' flipV="1"' : ''}><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${Math.max(0, emu(w))}" cy="${Math.max(0, emu(h))}"/></a:xfrm>`;
/** Where a shape says its place, whatever kind of shape it is. */
export const transformOf = (element: Xml): Xml | undefined =>
	localName(element) === 'graphicFrame'
		? childNamed(element, 'xfrm')
		: descendantAt(element, localName(element) === 'grpSp' ? 'grpSpPr' : 'spPr', 'xfrm');
/** All shapes on a level of the tree that can be put in another order, newer kinds of things among them. */
export const shapesOf = (element: Xml): Xml[] =>
	element.children.filter(
		child => SHAPE.test(localName(child)) || localName(child) === 'AlternateContent' || localName(child) === 'contentPart',
	);
export function itemAt(items: Item[], id: string): Item | undefined {
	for (const item of items) {
		if (item.id === id) {
			return item;
		}
		const inner = item.kids && itemAt(item.kids, id);
		if (inner) {
			return inner;
		}
	}
	return undefined;
}
export const itemOf = (deck: Deck, slide: Slide, id: string): Item => {
	const item = itemAt(deck.scene(slide, deck.slides().findIndex(other => other.id === slide.id) + 1).items, id);
	if (!item) {
		throw new Problem('badEdit');
	}
	return item;
};
export const requireUsualPrefix = (deck: Deck): void => {
	if (deck.xml(deck.main).name !== 'p:presentation') {
		throw new Problem('badEdit');
	}
};
/** The numbers of all shapes in here. */
export function shapeIds(element: Xml): number[] {
	const numbers: number[] = [];
	for (const inner of walk(element)) {
		if (localName(inner) === 'cNvPr') {
			numbers.push(numberAttribute(inner, 'id') ?? 0);
		}
	}
	return numbers;
}
/** A number that no shape of the slide has. */
export const freeId = (shapes: Xml): number => Math.max(1, ...shapeIds(shapes)) + 1;
/** Puts shapes on a slide, before all others or in front of them. */
export function insert(deck: Deck, slide: Slide, xml: string): void {
	const shapes = shapeTree(deck, slide);
	const extensions = childNamed(shapes, 'extLst');
	const place = extensions ? extensions.start : shapes.close;
	savePatch(
		deck,
		slide.part,
		shapes.close > shapes.open
			? new Patch(shapes.source).replace(place, place, xml)
			: new Patch(shapes.source).replace(shapes.start, shapes.end, `${tagOf(shapes).replace(/\s*\/>$/, '>')}${xml}</${shapes.name}>`),
	);
}
const used = (xml: string): string[] =>
	[...xml.matchAll(/\s\w+:(?:id|embed|link|pict|dm|lo|qs|cs|href)\s*=\s*"([^"]+)"/g)].map(match => match[1]);
/** Does something to a slide and then takes away the parts that it does not use any more. */
export function tidily<T>(deck: Deck, part: string, act: () => T): T {
	const reachable = deck.pkg.reachable();
	const before = used(deck.pkg.text(part));
	const result = act();
	const after = new Set(used(deck.pkg.text(part)));
	const dead = new Set(before.filter(id => !after.has(id)));
	if (dead.size) {
		deck.pkg.unrelate(part, relation => dead.has(relation.id));
		deck.pkg.removeUnreachable(reachable);
	}
	return result;
}

/** Text and lists that a placeholder has from its layout, written out for one that stands alone. */
export function listStyle(body: Body): string {
	const levels = new Map<number, string>();
	for (const para of body.paras) {
		if (levels.has(para.lvl)) {
			continue;
		}
		const look = para.runs[0] ?? para.end;
		const spacing = (space: number | undefined, tag: string) =>
			space === undefined
				? ''
				: `<a:${tag}>${space < 0 ? `<a:spcPct val="${Math.round(-space * 100000)}"/>` : `<a:spcPts val="${Math.round(space * 75)}"/>`}</a:${tag}>`;
		const align = { center: 'ctr', right: 'r', justify: 'just' }[para.al ?? ''] ?? 'l';
		const level = para.lvl + 1;
		const fonts = look.f?.split(',').map(font => font.replace(/"/g, ''));
		const color = /^#([0-9a-f]{6})$/i.exec(look.c ?? '')?.[1];
		levels.set(
			para.lvl,
			`<a:lvl${level}pPr marL="${emu(para.l)}" indent="${emu(para.i)}" algn="${align}">${para.lh ? `<a:lnSpc><a:spcPct val="${Math.round(para.lh * 100000)}"/></a:lnSpc>` : ''}${spacing(para.sb, 'spcBef')}${spacing(para.sa, 'spcAft')}${para.bu ? `<a:buFont typeface="Arial"/><a:buChar char="${escapeAttr(para.bu.t)}"/>` : '<a:buNone/>'}<a:defRPr${look.s ? ` sz="${Math.round(look.s * 100)}"` : ''}${look.b ? ' b="1"' : ''}${look.i ? ' i="1"' : ''}>${color ? `<a:solidFill><a:srgbClr val="${color.toUpperCase()}"/></a:solidFill>` : ''}${fonts?.[0] ? `<a:latin typeface="${escapeAttr(fonts[0])}"/><a:ea typeface="${escapeAttr(fonts[1] ?? fonts[0])}"/>` : ''}</a:defRPr></a:lvl${level}pPr>`,
		);
	}
	return [...levels]
		.sort((one, other) => one[0] - other[0])
		.map(entry => entry[1])
		.join('');
}
export {
	attribute,
	escapeAttr,
	escapeText,
	find,
	idOf,
	childNamed,
	childrenNamed,
	localName,
	numberAttribute,
	parseXml,
	Patch,
	descendantAt,
	rawOf,
	relationsOf,
	tagOf,
	walk,
	withAttrs,
};
export type { Deck, Item, Slide, Xml };
