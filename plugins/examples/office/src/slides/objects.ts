import { Problem } from '../core/problem';
import { boundsOf, Box, carry, endsOf } from './box';
import { withNamespaces, pasteShapes } from './clips';
import {
	attribute,
	Deck,
	embedPicture,
	emu,
	escapeAttr,
	escapeText,
	Fill,
	fillXml,
	find,
	frameXml,
	freeId,
	idOf,
	shapeIds,
	insert,
	itemOf,
	childNamed,
	childrenNamed,
	LineSet,
	lineXml,
	linkXml,
	localName,
	NS,
	numberAttribute,
	ORDER,
	parseXml,
	Patch,
	descendantAt,
	prefixOf,
	savePatch,
	rawOf,
	shapesOf,
	pictureSizeOf,
	Slide,
	slideById,
	requireUsualPrefix,
	tagOf,
	shapeElement,
	tidily,
	shapeTree,
	walk,
	withAttrs,
	withKids,
	Xml,
} from './parts';
import { EMU, Paint } from './theme';

/** An end of a connector that holds on to a shape: its number in the file and the place on it. */
export interface Hold {
	i: number;
	n: number;
}
/** A part of a file with all that belongs to it, so that it can go to another file. */
export interface PartClip {
	name: string;
	type?: string;
	bytes: Uint8Array;
	rels: RelClip[];
}
export interface RelClip {
	id: string;
	type: string;
	to?: string;
	part?: PartClip;
}
export interface Clip {
	shapes: { xml: string; /** The same without its place in a layout. */ free?: string; ph?: string }[];
	rels: RelClip[];
}
export interface SlideClip {
	xml: string;
	rels: RelClip[];
	notes: string;
	layout: string;
	kind: string;
	hidden: boolean;
}
export type ObjectOp =
	| { t: 'place'; s: number; id: string; x: number; y: number; w: number; h: number; r?: number; fx?: boolean; fy?: boolean }
	| {
			t: 'shape';
			s: number;
			kind: string;
			x: number;
			y: number;
			w: number;
			h: number;
			fx?: boolean;
			fy?: boolean;
			from?: Hold;
			to?: Hold;
			text?: string;
			fill?: Fill;
			line?: LineSet | null;
	  }
	| { t: 'picture'; s: number; bytes: Uint8Array; kind: string; x: number; y: number; w: number; h: number; name?: string; alt?: string }
	| { t: 'swap'; s: number; id: string; bytes: Uint8Array; kind: string }
	| { t: 'crop'; s: number; id: string; crop: [number, number, number, number]; x: number; y: number; w: number; h: number }
	| {
			t: 'look';
			s: number;
			ids: string[];
			fill?: Fill;
			/** How much can be seen through it, in per cent. */
			clear?: number;
			line?: LineSet | null;
			shadow?: boolean;
			geo?: string;
	  }
	| { t: 'alt'; s: number; id: string; text: string; name?: string }
	| { t: 'link'; s: number; id: string; to: string | null }
	| { t: 'layer'; s: number; ids: string[]; to: 'front' | 'back' | 'up' | 'down' }
	| { t: 'group'; s: number; ids: string[] }
	| { t: 'ungroup'; s: number; id: string }
	| { t: 'paste'; s: number; clip: Clip; dx: number; dy: number }
	| {
			t: 'line';
			s: number;
			id: string;
			x1: number;
			y1: number;
			x2: number;
			y2: number;
			/** What its ends hold on to; null lets go. */
			from?: Hold | null;
			to?: Hold | null;
	  }
	| { t: 'brush'; s: number; id: string; /** On this slide. */ to: number; ids: string[] };

const nameOf = (kind: string): string =>
	(
		({
			rect: 'Rectangle',
			roundRect: 'Rounded Rectangle',
			ellipse: 'Oval',
			triangle: 'Triangle',
			line: 'Straight Connector',
			straightConnector1: 'Straight Arrow Connector',
			bentConnector3: 'Elbow Connector',
			curvedConnector3: 'Curved Connector',
		}) as Record<string, string>
	)[kind] ??
	kind
		.replace(/^flowChart/, 'Flowchart ')
		.replace(/([a-z])([A-Z0-9])/g, '$1 $2')
		.replace(/^./, letter => letter.toUpperCase());

/** Gives a shape its place on the slide. What is not named (turn, flip) stays. */
function setFrame(
	element: Xml,
	place: { x: number; y: number; w: number; h: number; r?: number; fx?: boolean; fy?: boolean },
	patch: Patch,
): void {
	const isGraphicFrame = localName(element) === 'graphicFrame';
	const properties = isGraphicFrame ? element : childNamed(element, localName(element) === 'grpSp' ? 'grpSpPr' : 'spPr');
	if (!properties) {
		throw new Problem('badEdit');
	}
	const transform = childNamed(properties, 'xfrm');
	const offset = childNamed(transform, 'off');
	const extent = childNamed(transform, 'ext');
	const turn = {
		...(place.r !== undefined ? { rot: Math.round((((place.r % 360) + 360) % 360) * 60000) || undefined } : {}),
		...(place.fx !== undefined ? { flipH: place.fx ? 1 : undefined } : {}),
		...(place.fy !== undefined ? { flipV: place.fy ? 1 : undefined } : {}),
	};
	if (transform && offset && extent) {
		patch.replace(transform.start, transform.open, withAttrs(tagOf(transform), turn));
		patch.replace(offset.start, offset.open, withAttrs(tagOf(offset), { x: emu(place.x), y: emu(place.y) }));
		if (!descendantAt(element, 'graphic', 'graphicData', 'tbl')) {
			patch.replace(
				extent.start,
				extent.open,
				withAttrs(tagOf(extent), { cx: Math.max(0, emu(place.w)), cy: Math.max(0, emu(place.h)) }),
			);
		}
		return;
	}
	if (transform || isGraphicFrame || localName(element) === 'grpSp') {
		throw new Problem('badEdit');
	}
	patch.replace(
		properties.start,
		properties.end,
		withKids(properties, ORDER.sp, { xfrm: frameXml(place.x, place.y, place.w, place.h, place) }),
	);
}
type Point = [x: number, y: number];
/** The frame of a line, turned over when it runs to the left or upwards. */
const frameBetween = ([x1, y1]: Point, [x2, y2]: Point) => ({
	x: Math.min(x1, x2),
	y: Math.min(y1, y2),
	w: Math.abs(x2 - x1),
	h: Math.abs(y2 - y1),
	r: 0,
	fx: x2 < x1,
	fy: y2 < y1,
});
/** Connectors that hold on to a shape go with it when it is moved. */
function moveConnectors(deck: Deck, slide: Slide, movedIds: number[], before: Box, after: Box): void {
	const shapes = shapeTree(deck, slide);
	const patch = new Patch(shapes.source);
	for (const connector of childrenNamed(shapes, 'cxnSp')) {
		const holds = childNamed(childNamed(connector, 'nvCxnSpPr'), 'cNvCxnSpPr');
		const isHeld = [childNamed(holds, 'stCxn'), childNamed(holds, 'endCxn')].map(end =>
			movedIds.includes(numberAttribute(end, 'id') ?? -1),
		);
		if (!isHeld[0] && !isHeld[1]) {
			continue;
		}
		const item = itemOf(deck, slide, String(shapes.children.indexOf(connector)));
		const [from, to] = endsOf(item).map((point, end) => (isHeld[end] ? carry(point, before, after) : point));
		setFrame(connector, frameBetween(from, to), patch);
	}
	savePatch(deck, slide.part, patch);
}

function placeShape(deck: Deck, op: ObjectOp & { t: 'place' }): void {
	const target = slideById(deck, op.s);
	const element = shapeElement(deck, target, op.id);
	const before = itemOf(deck, target, op.id);
	const movedIds = shapeIds(element);
	if (op.id.includes('.')) {
		placeInGroup(deck, target, op);
		return;
	}
	const patch = new Patch(element.source);
	setFrame(element, op, patch);
	savePatch(deck, target.part, patch);
	moveConnectors(deck, target, movedIds, before, { ...before, ...op });
}
/** A shape in a group gets another place: it is told in the group's own measure, and the group's frame closes around what is in it. */
function placeInGroup(deck: Deck, slide: Slide, op: ObjectOp & { t: 'place' }): void {
	const groupId = op.id.split('.').slice(0, -1).join('.');
	const group = itemOf(deck, slide, groupId);
	const element = shapeElement(deck, slide, groupId);
	const transform = descendantAt(element, 'grpSpPr', 'xfrm');
	const childOffset = childNamed(transform, 'chOff');
	const childExtent = childNamed(transform, 'chExt');
	const offset = childNamed(transform, 'off');
	const extent = childNamed(transform, 'ext');
	if (!transform || !childOffset || !childExtent || !offset || !extent) {
		throw new Problem('badEdit');
	}
	const scaleX = (numberAttribute(childExtent, 'cx') || 1) / Math.max(1, emu(group.w));
	const scaleY = (numberAttribute(childExtent, 'cy') || 1) / Math.max(1, emu(group.h));
	const originX = numberAttribute(childOffset, 'x') ?? 0;
	const originY = numberAttribute(childOffset, 'y') ?? 0;
	const isSideways = Math.abs(Math.sin(((op.r ?? itemOf(deck, slide, op.id).r ?? 0) * Math.PI) / 180)) > 0.71;
	const width = op.w * (isSideways ? scaleY : scaleX);
	const height = op.h * (isSideways ? scaleX : scaleY);
	const patch = new Patch(element.source);
	setFrame(
		shapeElement(deck, slide, op.id),
		{
			...op,
			x: (op.x + op.w / 2) * scaleX - width / 2 + originX / EMU,
			y: (op.y + op.h / 2) * scaleY - height / 2 + originY / EMU,
			w: width,
			h: height,
		},
		patch,
	);
	if (!group.r && !group.fx && !group.fy && group.kids) {
		const content = boundsOf(group.kids.map(child => (child.id === op.id ? { ...child, ...op } : child)));
		patch.replace(
			offset.start,
			offset.open,
			withAttrs(tagOf(offset), {
				x: Math.round(
					(numberAttribute(offset, 'x') ?? 0) +
						(emu(content.x) * (numberAttribute(extent, 'cx') ?? 1)) / Math.max(1, emu(group.w)),
				),
				y: Math.round(
					(numberAttribute(offset, 'y') ?? 0) +
						(emu(content.y) * (numberAttribute(extent, 'cy') ?? 1)) / Math.max(1, emu(group.h)),
				),
			}),
		);
		patch.replace(
			extent.start,
			extent.open,
			withAttrs(tagOf(extent), {
				cx: Math.round(((numberAttribute(extent, 'cx') ?? 0) * content.w) / Math.max(group.w, 0.01)),
				cy: Math.round(((numberAttribute(extent, 'cy') ?? 0) * content.h) / Math.max(group.h, 0.01)),
			}),
		);
		patch.replace(
			childOffset.start,
			childOffset.open,
			withAttrs(tagOf(childOffset), {
				x: Math.round(originX + emu(content.x) * scaleX),
				y: Math.round(originY + emu(content.y) * scaleY),
			}),
		);
		patch.replace(
			childExtent.start,
			childExtent.open,
			withAttrs(tagOf(childExtent), { cx: Math.round(emu(content.w) * scaleX), cy: Math.round(emu(content.h) * scaleY) }),
		);
	}
	savePatch(deck, slide.part, patch);
}

/** A line from one point to another, and what its ends hold on to. */
function placeLine(deck: Deck, op: ObjectOp & { t: 'line' }): void {
	const target = slideById(deck, op.s);
	const element = shapeElement(deck, target, op.id);
	const patch = new Patch(element.source);
	const holds = childNamed(childNamed(element, 'nvCxnSpPr'), 'cNvCxnSpPr');
	const holdXml = (name: string, hold: Hold | null | undefined) =>
		hold === undefined
			? {}
			: {
					[name]: hold
						? `<a:${name} xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" id="${hold.i}" idx="${hold.n}"/>`
						: undefined,
				};
	if (holds) {
		patch.replace(
			holds.start,
			holds.end,
			withKids(holds, ['cxnSpLocks', 'stCxn', 'endCxn', 'extLst'], {
				...holdXml('stCxn', op.from),
				...holdXml('endCxn', op.to),
			}),
		);
	}
	setFrame(element, frameBetween([op.x1, op.y1], [op.x2, op.y2]), patch);
	savePatch(deck, target.part, patch);
}

/** The slide's timing without a shape that is taken away; animations of others stay. */
export function untime(timing: Xml, id: string): string {
	const pointsAtShape = (target: Xml | undefined): boolean =>
		!!target && target.children.some(child => localName(child) === 'spTgt' && attribute(child, 'spid') === id);
	const isOfShape = (element: Xml): boolean => {
		const kind = localName(element);
		if (/^bld/.test(kind) && kind !== 'bldLst' && kind !== 'bldSub') {
			return attribute(element, 'spid') === id;
		}
		if (
			pointsAtShape(childNamed(childNamed(element, 'cBhvr'), 'tgtEl')) ||
			pointsAtShape(childNamed(childNamed(element, 'cMediaNode'), 'tgtEl'))
		) {
			return true;
		}
		return (
			kind === 'seq' &&
			[
				...childrenNamed(descendantAt(element, 'cTn', 'stCondLst'), 'cond'),
				...childrenNamed(childNamed(element, 'nextCondLst'), 'cond'),
			].some(condition => pointsAtShape(childNamed(condition, 'tgtEl')))
		);
	};
	return without(timing, isOfShape);
}
/** A timing without some of its elements, and without what is empty after that. */
export function without(timing: Xml, isGone: (element: Xml) => boolean): string {
	const keep = (element: Xml): string => {
		if (isGone(element)) {
			return '';
		}
		if (!element.children.length) {
			return rawOf(element);
		}
		const children = element.children.map(child => ({ n: localName(child), was: rawOf(child), now: keep(child) }));
		const isSame = children.every(child => child.was === child.now);
		if (isSame) {
			return rawOf(element);
		}
		const kind = localName(element);
		if (/^(childTnLst|bldLst|tnLst)$/.test(kind) && children.every(child => !child.now)) {
			return '';
		}
		if (kind === 'cTn' && children.some(child => child.n === 'childTnLst' && !child.now)) {
			return '';
		}
		if (/^(par|seq|excl)$/.test(kind) && children.some(child => child.n === 'cTn' && !child.now)) {
			return '';
		}
		if (kind === 'timing' && children.some(child => child.n === 'tnLst' && !child.now)) {
			return '';
		}
		return tagOf(element) + children.map(child => child.now).join('') + `</${element.name}>`;
	};
	return keep(timing);
}
export function dropShapes(deck: Deck, slide: Slide, itemIds: string[]): void {
	tidily(deck, slide.part, () => {
		const elements = itemIds.map(id => shapeElement(deck, slide, id));
		const root = deck.xml(slide.part);
		const patch = new Patch(root.source);
		const timing = childNamed(root, 'timing');
		const goneIds = elements.flatMap(element => [idOf(element), ...shapeIds(element)]);
		elements.forEach(element => patch.replace(element.start, element.end, ''));
		if (timing) {
			const timingAfter = goneIds.reduce((xml, id) => {
				const element = parseXml(xml).children[0];
				return element ? untime(element, String(id)) : xml;
			}, rawOf(timing));
			if (timingAfter !== rawOf(timing)) {
				patch.replace(timing.start, timing.end, timingAfter);
			}
		}
		for (const element of walk(shapeTree(deck, slide))) {
			if (
				/^(stCxn|endCxn)$/.test(localName(element)) &&
				goneIds.includes(numberAttribute(element, 'id') ?? -1) &&
				!elements.some(gone => gone.start <= element.start && gone.end >= element.end)
			) {
				patch.replace(element.start, element.end, '');
			}
		}
		savePatch(deck, slide.part, patch);
	});
}

const styleXml = (lineIndex: number, textColor: string): string =>
	`<p:style><a:lnRef idx="${lineIndex}"><a:schemeClr val="accent1">${lineIndex > 1 ? '<a:shade val="50000"/>' : ''}</a:schemeClr></a:lnRef><a:fillRef idx="${lineIndex > 1 ? 1 : 0}"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="${textColor}"/></a:fontRef></p:style>`;
function addShape(deck: Deck, op: ObjectOp & { t: 'shape' }): void {
	requireUsualPrefix(deck);
	const target = slideById(deck, op.s);
	const id = freeId(shapeTree(deck, target));
	const isLine = /^(line|\w+Connector\d)$/.test(op.kind);
	const name = `${nameOf(op.kind)} ${id}`;
	const lookXml =
		(op.fill !== undefined ? fillXml(deck, target.part, op.fill) : '') + (op.line !== undefined ? lineXml(undefined, op.line) : '');
	const propertiesXml = `${frameXml(op.x, op.y, op.w, op.h, op)}<a:prstGeom prst="${escapeAttr(op.kind)}"><a:avLst/></a:prstGeom>${lookXml}`;
	const holdXml = (name: string, hold: Hold | undefined) => (hold ? `<a:${name} id="${hold.i}" idx="${hold.n}"/>` : '');
	insert(
		deck,
		target,
		isLine
			? `<p:cxnSp ${NS}><p:nvCxnSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvCxnSpPr>${holdXml('stCxn', op.from)}${holdXml('endCxn', op.to)}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr>${propertiesXml}</p:spPr>${styleXml(1, 'tx1')}</p:cxnSp>`
			: `<p:sp ${NS}><p:nvSpPr><p:cNvPr id="${id}" name="${escapeAttr(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${propertiesXml}</p:spPr>${styleXml(2, 'lt1')}<p:txBody><a:bodyPr rtlCol="0" anchor="ctr"/><a:lstStyle/>${(
					op.text ?? ''
				)
					.split(/\r\n?|\n/)
					.map(
						line =>
							`<a:p><a:pPr algn="ctr"/>${line ? `<a:r><a:rPr/><a:t>${escapeText(line)}</a:t></a:r>` : '<a:endParaRPr/>'}</a:p>`,
					)
					.join('')}</p:txBody></p:sp>`,
	);
}
function addPicture(deck: Deck, op: ObjectOp & { t: 'picture' }): void {
	requireUsualPrefix(deck);
	const target = slideById(deck, op.s);
	const id = freeId(shapeTree(deck, target));
	const relationId = embedPicture(deck, target.part, op.bytes, op.kind);
	insert(
		deck,
		target,
		`<p:pic ${NS}><p:nvPicPr><p:cNvPr id="${id}" name="${escapeAttr(op.name ?? `Picture ${id}`)}"${op.alt ? ` descr="${escapeAttr(op.alt)}"` : ''}/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relationId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${frameXml(op.x, op.y, op.w, op.h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`,
	);
}
const blipOf = (element: Xml): Xml => {
	const blipFill = localName(element) === 'pic' ? childNamed(element, 'blipFill') : undefined;
	if (!blipFill) {
		throw new Problem('badEdit');
	}
	return blipFill;
};
/** Another picture in the same place: it is as high as the old one and its middle stays where it was. */
function swapPicture(deck: Deck, op: ObjectOp & { t: 'swap' }): void {
	const target = slideById(deck, op.s);
	const element = shapeElement(deck, target, op.id);
	const blipFill = blipOf(element);
	const blip = childNamed(blipFill, 'blip');
	if (!blip) {
		throw new Problem('badEdit');
	}
	const item = itemOf(deck, target, op.id);
	const size = pictureSizeOf(op.bytes);
	const width = size ? (item.h * size.w) / size.h : item.w;
	tidily(deck, target.part, () => {
		const relationId = embedPicture(deck, target.part, op.bytes, op.kind);
		const patch = new Patch(element.source);
		const prefix = prefixOf(blip);
		const extensions = childrenNamed(childNamed(blip, 'extLst'), 'ext').filter(
			extension => !extension.children.some(child => localName(child) === 'svgBlip'),
		);
		patch.replace(
			blip.start,
			blip.end,
			withKids(
				blip,
				ORDER.blip,
				childNamed(blip, 'extLst')
					? { extLst: extensions.length ? `<${prefix}extLst>${extensions.map(rawOf).join('')}</${prefix}extLst>` : undefined }
					: {},
				{ [/\s([\w.-]+:embed)\s*=/.exec(tagOf(blip))?.[1] ?? 'r:embed']: relationId, 'r:link': undefined },
			),
		);
		const cropped = childNamed(blipFill, 'srcRect');
		if (cropped) {
			patch.replace(cropped.start, cropped.end, `<${cropped.name}/>`);
		}
		setFrame(element, { ...item, x: item.x + (item.w - width) / 2, w: width }, patch);
		savePatch(deck, target.part, patch);
	});
}
function cropPicture(deck: Deck, op: ObjectOp & { t: 'crop' }): void {
	const target = slideById(deck, op.s);
	const element = shapeElement(deck, target, op.id);
	const blipFill = blipOf(element);
	const cropped = childNamed(blipFill, 'srcRect');
	const blip = childNamed(blipFill, 'blip');
	const [left, top, right, bottom] = op.crop.map(share => Math.round(share * 100000));
	const patch = new Patch(element.source);
	const prefix = prefixOf(blip);
	const cropXml = `<${prefix}srcRect${left ? ` l="${left}"` : ''}${top ? ` t="${top}"` : ''}${right ? ` r="${right}"` : ''}${bottom ? ` b="${bottom}"` : ''}/>`;
	if (cropped) {
		patch.replace(cropped.start, cropped.end, cropXml);
	} else if (blip) {
		patch.replace(blip.end, blip.end, cropXml);
	}
	setFrame(element, op, patch);
	savePatch(deck, target.part, patch);
}

const SHADOW =
	'<a:effectLst><a:outerShdw blurRad="50800" dist="38100" dir="2700000" algn="tl" rotWithShape="0"><a:prstClr val="black"><a:alpha val="40000"/></a:prstClr></a:outerShdw></a:effectLst>';
type LookOp = ObjectOp & { t: 'look' };
function changeLooks(deck: Deck, op: LookOp): void {
	const target = slideById(deck, op.s);
	tidily(deck, target.part, () => {
		const shapes = shapeTree(deck, target);
		const patch = new Patch(shapes.source);
		for (const id of op.ids) {
			changeLook(deck, target, shapeElement(deck, target, id), id, op, patch);
		}
		savePatch(deck, target.part, patch);
	});
}
/** Fill, line, shadow and form of a shape; a group gives them to all that is in it. */
function changeLook(deck: Deck, slide: Slide, element: Xml, id: string, op: LookOp, patch: Patch): void {
	const kind = localName(element);
	if (kind === 'grpSp') {
		element.children.forEach((child, index) => {
			if (/^(sp|pic|grpSp|cxnSp)$/.test(localName(child))) {
				changeLook(deck, slide, child, `${id}.${index}`, op, patch);
			}
		});
		return;
	}
	const properties = childNamed(element, 'spPr');
	if (!properties || kind === 'graphicFrame') {
		return;
	}
	const item = itemOf(deck, slide, id);
	const changed: Record<string, string | undefined> = {};
	if (kind === 'pic' && op.clear !== undefined) {
		const blip = childNamed(blipOf(element), 'blip');
		if (blip) {
			patch.replace(blip.start, blip.end, withAlpha(blip, op.clear > 0 ? alphaOf(op.clear) : undefined));
		}
	}
	if (kind === 'sp') {
		if (op.fill !== undefined) {
			changed.solidFill = fillXml(deck, slide.part, op.fill, op.clear);
		} else if (op.clear !== undefined && item.f) {
			Object.assign(changed, clearFill(deck, slide, properties, item.f, op.clear));
		}
		if (op.geo) {
			changed.prstGeom = `<a:prstGeom prst="${escapeAttr(op.geo)}"><a:avLst/></a:prstGeom>`;
		}
	}
	if (op.line !== undefined) {
		changed.ln = lineXml(childNamed(properties, 'ln'), op.line, 'a:ln', !item.l);
	}
	if (op.shadow !== undefined) {
		changed.effectLst = op.shadow ? SHADOW : '<a:effectLst/>';
	}
	if (Object.keys(changed).length) {
		patch.replace(properties.start, properties.end, withKids(properties, ORDER.sp, changed));
	}
}
/** How much of a colour is left, in the thousandths of a per cent that files count in. */
const alphaOf = (clear: number): number => Math.round((100 - Math.min(100, Math.max(0, clear))) * 1000);
const withAlpha = (blip: Xml, alpha: number | undefined): string =>
	withKids(blip, ORDER.blip, { alphaModFix: alpha === undefined ? undefined : `<${prefixOf(blip)}alphaModFix amt="${alpha}"/>` });
/** The fill a shape has, so that one can see through it. */
function clearFill(deck: Deck, slide: Slide, properties: Xml, paint: Paint, clear: number): { solidFill?: string } {
	const fill = properties.children.find(child => /Fill$/.test(localName(child)));
	const alpha = clear > 0 ? alphaOf(clear) : undefined;
	if (fill && (localName(fill) === 'solidFill' || localName(fill) === 'gradFill')) {
		return { solidFill: withColorAlpha(fill, alpha) };
	}
	if (paint.p) {
		const blip = childNamed(fill, 'blip');
		return fill && blip ? { solidFill: rawOf(fill).replace(rawOf(blip), () => withAlpha(blip, alpha)) } : {};
	}
	const color = paint.c ?? paint.g?.stops[0][1] ?? '#ffffff';
	const match = /^rgba\((\d+),(\d+),(\d+)/.exec(color);
	const hex = match ? `#${[1, 2, 3].map(index => (+match[index]).toString(16).padStart(2, '0')).join('')}` : color;
	return { solidFill: fillXml(deck, slide.part, hex, clear) };
}
/** Without an alpha the one that is there goes; 0 is one too: nothing of the fill is seen. */
function withColorAlpha(fill: Xml, alpha: number | undefined): string {
	const patch = new Patch(fill.source);
	for (const color of walk(fill)) {
		if (/Clr$/.test(localName(color))) {
			const prefix = prefixOf(color);
			const inner =
				color.children
					.filter(child => localName(child) !== 'alpha')
					.map(rawOf)
					.join('') + (alpha === undefined ? '' : `<${prefix}alpha val="${alpha}"/>`);
			const tag = tagOf(color).replace(/\s*\/?>$/, '');
			patch.replace(color.start, color.end, inner ? `${tag}>${inner}</${color.name}>` : `${tag}/>`);
		}
	}
	const after = patch.apply();
	return after.slice(fill.start, fill.end + after.length - fill.source.length);
}
/** The look of one shape for others: fill, line, effects, and the style they come from. */
function brushLook(deck: Deck, op: ObjectOp & { t: 'brush' }): void {
	const sourceSlide = slideById(deck, op.s);
	const source = shapeElement(deck, sourceSlide, op.id);
	const properties = childNamed(source, 'spPr');
	const style = childNamed(source, 'style');
	const target = slideById(deck, op.to);
	const shapes = shapeTree(deck, target);
	const patch = new Patch(shapes.source);
	if (!properties) {
		throw new Problem('badEdit');
	}
	const isLine = localName(source) === 'cxnSp';
	const looks = properties.children.filter(child => /^(noFill|solidFill|gradFill|pattFill|ln|effectLst)$/.test(localName(child)));
	const root = deck.xml(sourceSlide.part);
	for (const id of op.ids) {
		const element = shapeElement(deck, target, id);
		const ownProperties = childNamed(element, 'spPr');
		if (!ownProperties || element === source) {
			continue;
		}
		const keepsFill = localName(element) === 'pic' || localName(element) === 'cxnSp' || isLine;
		const given = looks
			.filter(look => !keepsFill || !/Fill$/.test(localName(look)))
			.map(look => [/Fill$/.test(localName(look)) ? 'solidFill' : localName(look), withNamespaces(look, root)]);
		patch.replace(
			ownProperties.start,
			ownProperties.end,
			withKids(ownProperties, ORDER.sp, {
				...(keepsFill ? {} : { solidFill: undefined }),
				ln: undefined,
				effectLst: undefined,
				...Object.fromEntries(given),
			}),
		);
		if (style && localName(element) !== 'pic') {
			const { start, end } = childNamed(element, 'style') ?? { start: ownProperties.end, end: ownProperties.end };
			patch.replace(start, end, withNamespaces(style, root));
		}
	}
	savePatch(deck, target.part, patch);
}

// --- name, description and link ---

function namingOf(deck: Deck, slide: Slide, id: string): Xml {
	const naming = childNamed(shapeElement(deck, slide, id).children[0], 'cNvPr');
	if (!naming) {
		throw new Problem('badEdit');
	}
	return naming;
}
function describeShape(deck: Deck, op: ObjectOp & { t: 'alt' }): void {
	const target = slideById(deck, op.s);
	const naming = namingOf(deck, target, op.id);
	const tag = withAttrs(tagOf(naming), { descr: op.text || undefined, ...(op.name ? { name: op.name } : {}) });
	savePatch(deck, target.part, new Patch(naming.source).replace(naming.start, naming.open, tag));
}
function linkShape(deck: Deck, op: ObjectOp & { t: 'link' }): void {
	const target = slideById(deck, op.s);
	tidily(deck, target.part, () => {
		const link = op.to ? linkXml(deck, target.part, op.to) : undefined;
		const naming = namingOf(deck, target, op.id);
		const xml = withKids(naming, ORDER.nv, {
			hlinkClick: link?.replace('<a:hlinkClick', '<a:hlinkClick xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'),
		});
		savePatch(deck, target.part, new Patch(naming.source).replace(naming.start, naming.end, xml));
	});
}

// --- order and groups ---

const siblings = (deck: Deck, slide: Slide, itemIds: string[]): { up: Xml; own: Xml[] } => {
	const parentIds = itemIds.map(id => id.split('.').slice(0, -1).join('.'));
	if (!itemIds.length || parentIds.some(parentId => parentId !== parentIds[0])) {
		throw new Problem('badEdit');
	}
	return {
		up: parentIds[0] ? shapeElement(deck, slide, parentIds[0]) : shapeTree(deck, slide),
		own: itemIds.map(id => shapeElement(deck, slide, id)),
	};
};
function reorderShapes(deck: Deck, op: ObjectOp & { t: 'layer' }): void {
	const target = slideById(deck, op.s);
	const { up: parent, own: chosen } = siblings(deck, target, op.ids);
	const before = shapesOf(parent);
	const isChosen = new Set(chosen);
	const after = [...before];
	if (op.to === 'front' || op.to === 'back') {
		const moved = before.filter(element => isChosen.has(element));
		const rest = before.filter(element => !isChosen.has(element));
		after.splice(0, after.length, ...(op.to === 'front' ? [...rest, ...moved] : [...moved, ...rest]));
	} else {
		const step = op.to === 'up' ? 1 : -1;
		for (let i = step > 0 ? after.length - 2 : 1; i >= 0 && i < after.length; i -= step) {
			if (isChosen.has(after[i]) && !isChosen.has(after[i + step])) {
				[after[i], after[i + step]] = [after[i + step], after[i]];
			}
		}
	}
	if (after.every((element, index) => element === before[index])) {
		return;
	}
	const patch = new Patch(parent.source);
	before.forEach((element, index) => {
		if (after[index] !== element) {
			patch.replace(element.start, element.end, rawOf(after[index]));
		}
	});
	savePatch(deck, target.part, patch);
}
function groupShapes(deck: Deck, op: ObjectOp & { t: 'group' }): void {
	requireUsualPrefix(deck);
	const target = slideById(deck, op.s);
	const { up: parent, own: elements } = siblings(deck, target, op.ids);
	const members = elements
		.map((element, index) => ({ e: element, it: itemOf(deck, target, op.ids[index]) }))
		.sort((one, other) => one.e.start - other.e.start);
	if (
		members.length < 2 ||
		op.ids.some(itemId => itemId.includes('.')) ||
		members.some(member => member.it.ph || member.it.k === 'table')
	) {
		throw new Problem('cannotGroup');
	}
	const { x, y, w, h } = boundsOf(members.map(member => member.it));
	const id = freeId(shapeTree(deck, target));
	const position = `x="${emu(x)}" y="${emu(y)}"`;
	const extent = `cx="${emu(w)}" cy="${emu(h)}"`;
	const patch = new Patch(parent.source);
	const last = members[members.length - 1].e;
	members.slice(0, -1).forEach(member => patch.replace(member.e.start, member.e.end, ''));
	patch.replace(
		last.start,
		last.end,
		`<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="Group ${id}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:off ${position}/><a:ext ${extent}/><a:chOff ${position}/><a:chExt ${extent}/></a:xfrm></p:grpSpPr>${members.map(member => rawOf(member.e)).join('')}</p:grpSp>`,
	);
	savePatch(deck, target.part, patch);
}
function ungroupShape(deck: Deck, op: ObjectOp & { t: 'ungroup' }): void {
	const target = slideById(deck, op.s);
	const element = shapeElement(deck, target, op.id);
	const group = itemOf(deck, target, op.id);
	if (localName(element) !== 'grpSp' || !group.kids || op.id.includes('.')) {
		throw new Problem('badEdit');
	}
	const fill = childNamed(element, 'grpSpPr')?.children.find(child => /Fill$/.test(localName(child)));
	const children = shapesOf(element);
	const childPatch = new Patch(element.source);
	for (const child of children) {
		const index = element.children.indexOf(child);
		const item = group.kids.find(other => other.id === `${op.id}.${index}`);
		if (!item || localName(child) === 'AlternateContent') {
			continue;
		}
		const childPlace = { x: item.x, y: item.y, w: item.w, h: item.h, r: item.r, fx: item.fx, fy: item.fy };
		const [middleX, middleY] = carry(
			[childPlace.x + childPlace.w / 2, childPlace.y + childPlace.h / 2],
			{ x: 0, y: 0, w: group.w, h: group.h },
			group,
		);
		const isMirrored = !!group.fx !== !!group.fy;
		setFrame(
			child,
			{
				x: middleX - childPlace.w / 2,
				y: middleY - childPlace.h / 2,
				w: childPlace.w,
				h: childPlace.h,
				r: (isMirrored ? -(childPlace.r ?? 0) : (childPlace.r ?? 0)) + (group.r ?? 0),
				fx: !!childPlace.fx !== !!group.fx,
				fy: !!childPlace.fy !== !!group.fy,
			},
			childPatch,
		);
		if (fill) {
			const properties = childNamed(child, 'spPr');
			const groupFill = childNamed(properties, 'grpFill');
			if (groupFill) {
				childPatch.replace(groupFill.start, groupFill.end, rawOf(fill));
			}
		}
	}
	const childrenXml = shapesOf(find(descendantAt(parseXml(childPatch.apply()).children[0], 'cSld', 'spTree')!, op.id)!)
		.map(rawOf)
		.join('');
	const root = deck.xml(target.part);
	const timing = childNamed(root, 'timing');
	const patch = new Patch(root.source).replace(element.start, element.end, childrenXml);
	if (timing) {
		const timingAfter = untime(timing, String(group.i));
		if (timingAfter !== rawOf(timing)) {
			patch.replace(timing.start, timing.end, timingAfter);
		}
	}
	savePatch(deck, target.part, patch);
}

export function runObject(deck: Deck, op: ObjectOp): void {
	switch (op.t) {
		case 'place':
			placeShape(deck, op);
			return;
		case 'line':
			placeLine(deck, op);
			return;
		case 'shape':
			addShape(deck, op);
			return;
		case 'picture':
			addPicture(deck, op);
			return;
		case 'swap':
			swapPicture(deck, op);
			return;
		case 'crop':
			cropPicture(deck, op);
			return;
		case 'look':
			changeLooks(deck, op);
			return;
		case 'brush':
			brushLook(deck, op);
			return;
		case 'alt':
			describeShape(deck, op);
			return;
		case 'link':
			linkShape(deck, op);
			return;
		case 'layer':
			reorderShapes(deck, op);
			return;
		case 'group':
			groupShapes(deck, op);
			return;
		case 'ungroup':
			ungroupShape(deck, op);
			return;
		case 'paste':
			pasteShapes(deck, op);
			return;
	}
}
