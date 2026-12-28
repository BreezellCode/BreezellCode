import { chartSvg, readChart } from '../charts';
import { attribute, childNamed, childrenNamed, localName, numberAttribute, descendantAt, textOf, walk, Xml } from '../core/xml';
import type { Deck, Item } from './deck';
import { drawTable } from './draw-table';
import { geometry } from './shapes';
import { body, plain } from './text';
import { cssColor, css, EMU, fillIn, rgbaOf, Hues, isTrue, Paint, paint, px, stroke, Stroke } from './theme';

/** A shape that text or a picture is put into; a slide's takes after the one of its layout and of the master. */
export interface Holder {
	type: string;
	idx: string;
	el: Xml;
}
/** What the elements of a part are drawn with. */
export interface Env {
	deck: Deck;
	/** Parts besides the slide that were read for it. */
	used: Set<string>;
	part: string;
	hues: Hues;
	/** The number of the slide. */
	no: number;
	layout: Holder[];
	master: Holder[];
	/** The master's styles for text. */
	tx?: Xml;
	/** The part is the slide itself, not its layout or master. */
	own: boolean;
	/** What the group around it is filled with. */
	group?: Paint | null;
	/** An odd number of groups around it are flipped. */
	odd: boolean;
	/** From the measure of the group around it to that of the slide. */
	fit?: { x: number; y: number; sx: number; sy: number };
}

export const nonVisual = (element: Xml): Xml | undefined => element.children.find(child => /^nv\w*Pr$/.test(localName(child)));
export const holderOf = (element: Xml): Holder | undefined => {
	const mark = descendantAt(nonVisual(element), 'nvPr', 'ph');
	return mark && { type: attribute(mark, 'type') ?? 'obj', idx: attribute(mark, 'idx') ?? '0', el: element };
};
const holderKind = (type: string): string =>
	type === 'title' || type === 'ctrTitle' ? 'title' : type === 'dt' || type === 'ftr' || type === 'sldNum' ? type : 'body';

const SKIP = new Set(['nvGrpSpPr', 'grpSpPr', 'extLst']);
/** The things in a tree of shapes; `parentId` is where the tree lies in the slide's. */
export function draw(tree: Xml | undefined, env: Env, parentId: string): Item[] {
	const items: Item[] = [];
	tree?.children.forEach((element, index) => {
		if (SKIP.has(localName(element))) {
			return;
		}
		const id = env.own ? (parentId ? `${parentId}.${index}` : String(index)) : `${parentId}${index}`;
		let item: Item | undefined;
		try {
			item = localName(element) === 'AlternateContent' ? drawAlternate(element, env, id) : drawElement(element, env, id);
		} catch {
			/* a shape that cannot be read is left out of the picture, not out of the file */
		}
		if (item) {
			items.push(item);
		}
	});
	return items;
}
/** Something newer programs draw in their own way: what the file has for the others is shown. */
function drawAlternate(element: Xml, env: Env, id: string): Item | undefined {
	const fallback = childNamed(element, 'Fallback');
	const choice = childNamed(element, 'Choice');
	const inner = (fallback?.children.length ? fallback : choice)?.children[0];
	const item = inner && drawElement(inner, env, id);
	if (item) {
		item.fixed = true;
	}
	return item;
}

const DEG = 60000;
/** Shapes in a group count in the group's own measure, often a very coarse one, so they are brought to the slide's before anything is rounded or drawn from their size. */
function placeItem(transform: Xml | undefined, item: Item, fit: Env['fit']): boolean {
	const offset = childNamed(transform, 'off');
	const extent = childNamed(transform, 'ext');
	if (!offset || !extent) {
		return false;
	}
	item.x = numberAttribute(offset, 'x') ?? 0;
	item.y = numberAttribute(offset, 'y') ?? 0;
	item.w = Math.max(0, numberAttribute(extent, 'cx') ?? 0);
	item.h = Math.max(0, numberAttribute(extent, 'cy') ?? 0);
	const rotation = numberAttribute(transform, 'rot');
	if (rotation) {
		item.r = Math.round((rotation / DEG) * 100) / 100;
	}
	if (isTrue(transform, 'flipH')) {
		item.fx = true;
	}
	if (isTrue(transform, 'flipV')) {
		item.fy = true;
	}
	if (fit) {
		const middleX = (item.x + item.w / 2 - fit.x) * fit.sx;
		const middleY = (item.y + item.h / 2 - fit.y) * fit.sy;
		const isSideways = Math.abs(Math.sin(((item.r ?? 0) * Math.PI) / 180)) > 0.71;
		item.w *= isSideways ? fit.sy : fit.sx;
		item.h *= isSideways ? fit.sx : fit.sy;
		item.x = middleX - item.w / 2;
		item.y = middleY - item.h / 2;
	}
	for (const key of ['x', 'y', 'w', 'h'] as const) {
		item[key] = px(item[key]);
	}
	return true;
}

function drawElement(element: Xml, env: Env, id: string): Item | undefined {
	const holder = holderOf(element);
	if (isTrue(childNamed(nonVisual(element), 'cNvPr'), 'hidden') || (!env.own && holder)) {
		return undefined;
	}
	const item = newItem(element, env, id);
	switch (localName(element)) {
		case 'grpSp':
			return drawGroup(element, item, env);
		case 'graphicFrame':
			placeItem(childNamed(element, 'xfrm'), item, env.fit);
			return drawFrame(element, item, env);
		case 'sp':
		case 'pic':
		case 'cxnSp':
			return drawShape(element, item, holder, env);
		default:
			return undefined;
	}
}
function newItem(element: Xml, env: Env, id: string): Item {
	const naming = childNamed(nonVisual(element), 'cNvPr');
	const item: Item = {
		id,
		i: numberAttribute(naming, 'id') ?? 0,
		n: attribute(naming, 'name') ?? '',
		k: 'shape',
		x: 0,
		y: 0,
		w: 0,
		h: 0,
	};
	if (!env.own) {
		item.fixed = true;
	}
	if (env.odd) {
		item.m = true;
	}
	const alt = attribute(naming, 'descr');
	if (alt) {
		item.alt = alt.slice(0, 300);
	}
	const link = childNamed(naming, 'hlinkClick');
	const to = link && env.own ? env.deck.leads(env.part, link) : undefined;
	if (to) {
		item.a = to;
	}
	return item;
}
function drawGroup(element: Xml, item: Item, env: Env): Item | undefined {
	const properties = childNamed(element, 'grpSpPr');
	const transform = childNamed(properties, 'xfrm');
	const childOffset = childNamed(transform, 'chOff');
	const childExtent = childNamed(transform, 'chExt');
	item.k = 'group';
	if (!placeItem(transform, item, env.fit)) {
		return undefined;
	}
	const ownFill = paint(fillIn(properties), env.hues, env.group);
	const width = item.w * EMU;
	const height = item.h * EMU;
	const fit = {
		x: numberAttribute(childOffset, 'x') ?? 0,
		y: numberAttribute(childOffset, 'y') ?? 0,
		sx: width / (numberAttribute(childExtent, 'cx') || width || 1),
		sy: height / (numberAttribute(childExtent, 'cy') || height || 1),
	};
	item.kids = draw(
		element,
		{ ...env, fit, group: ownFill === undefined ? env.group : ownFill, odd: env.odd !== (!!item.fx !== !!item.fy) },
		item.id,
	);
	return item;
}

// --- shapes, lines and pictures ---

/** The shapes of the master and of the layout that a placeholder takes after. */
function modelsOf(holder: Holder, { layout, master }: Env): (Xml | undefined)[] {
	const isSameKind = (candidate: Holder) => holderKind(candidate.type) === holderKind(holder.type);
	return [
		master.find(isSameKind)?.el,
		(
			(holder.idx !== '0' ? layout.find(candidate => candidate.idx === holder.idx) : undefined) ??
			layout.find(candidate => candidate.type === holder.type) ??
			layout.find(candidate => isSameKind(candidate) && candidate.idx === holder.idx)
		)?.el,
	];
}
/** What the last of some shape properties says that says anything. */
function lastOf<T>(properties: (Xml | undefined)[], pick: (shapeProperties: Xml) => T | undefined): T | undefined {
	for (let index = properties.length - 1; index >= 0; index--) {
		const candidate = properties[index];
		const value = candidate && pick(candidate);
		if (value !== undefined) {
			return value;
		}
	}
	return undefined;
}
function drawShape(element: Xml, item: Item, holder: Holder | undefined, env: Env): Item | undefined {
	const { hues } = env;
	const kind = localName(element);
	const [masterShape, layoutShape] = holder ? modelsOf(holder, env) : [];
	const sources = [masterShape, layoutShape, element].filter((source): source is Xml => !!source);
	const properties = sources.map(source => childNamed(source, 'spPr'));
	if (!placeShape(item, properties, env.fit)) {
		if (!holder) {
			return undefined;
		}
		placeAnywhere(item, env.deck);
	}
	if (holder) {
		item.ph = holderKind(holder.type);
	}
	const style = childNamed(element, 'style') ?? childNamed(sources[sources.length - 2], 'style');
	const outline = lastOf(
		properties,
		shapeProperties => childNamed(shapeProperties, 'prstGeom') ?? childNamed(shapeProperties, 'custGeom'),
	);
	const form = geometry(outline, item.w, item.h);
	const preset = outline && localName(outline) === 'prstGeom' ? attribute(outline, 'prst') : undefined;
	if (preset) {
		item.g = preset;
	}
	if (kind === 'cxnSp' || preset === 'line') {
		item.cx = true;
	}
	const fill = shapeFill(properties, style, env);
	const line = shapeLine(properties, style, hues);
	if (line) {
		item.l = line;
	}
	if (form) {
		item.o = form.paths;
		item.tr = form.rect;
	}
	const shadow = lastOf(properties, shapeProperties => childNamed(childNamed(shapeProperties, 'effectLst'), 'outerShdw'));
	if (shadow) {
		item.sh = shadowCss(shadow, hues);
	}
	if (kind === 'pic') {
		drawPicture(element, item, env);
		return item;
	}
	if (fill !== undefined) {
		item.f = fill;
	}
	if (kind === 'sp') {
		drawText(element, item, { holder, layoutShape, sources, style }, env);
		placeText(element, item, env.fit);
	}
	return item;
}
const placeShape = (item: Item, properties: (Xml | undefined)[], fit: Env['fit']): boolean =>
	!!lastOf(properties, shapeProperties => {
		const transform = childNamed(shapeProperties, 'xfrm');
		return transform && placeItem(transform, item, fit) ? true : undefined;
	});
/** A placeholder that nothing says a place for is still shown. */
function placeAnywhere(item: Item, deck: Deck): void {
	item.x = deck.w * 0.1;
	item.y = deck.h * 0.1;
	item.w = deck.w * 0.8;
	item.h = deck.h * 0.2;
}
function shapeFill(properties: (Xml | undefined)[], style: Xml | undefined, { hues, group }: Env): Paint | null | undefined {
	const own = lastOf(properties, shapeProperties => paint(fillIn(shapeProperties), hues, group));
	if (own !== undefined) {
		return own;
	}
	const reference = childNamed(style, 'fillRef');
	return themeFill(numberAttribute(reference, 'idx') ?? 0, hues, reference);
}
/** A fill of the theme by its number, those for backgrounds from 1001 on, in the colour of what refers to it. */
export function themeFill(index: number, hues: Hues, reference: Xml | undefined): Paint | null | undefined {
	if (!index) {
		return undefined;
	}
	const { fills, backs } = hues.theme;
	return paint(index > 1000 ? backs[index - 1001] : fills[index - 1], { ...hues, own: rgbaOf(reference, hues) });
}
function shapeLine(properties: (Xml | undefined)[], style: Xml | undefined, hues: Hues): Stroke | undefined {
	const reference = childNamed(style, 'lnRef');
	const index = numberAttribute(reference, 'idx') ?? 0;
	return stroke(
		[...(index ? [hues.theme.lines[index - 1]] : []), ...properties.map(shapeProperties => childNamed(shapeProperties, 'ln'))],
		{
			...hues,
			own: rgbaOf(reference, hues),
		},
	);
}
function shadowCss(shadow: Xml, hues: Hues): string {
	const distance = px(numberAttribute(shadow, 'dist'));
	const angle = (((numberAttribute(shadow, 'dir') ?? 0) / DEG) * Math.PI) / 180;
	const pixels = (length: number) => `${length.toFixed(1)}px`;
	return `${pixels(distance * Math.cos(angle))} ${pixels(distance * Math.sin(angle))} ${pixels(px(numberAttribute(shadow, 'blurRad')) / 2)} ${cssColor(shadow, hues) ?? '#0006'}`;
}
function drawPicture(element: Xml, item: Item, env: Env): void {
	const blipFill = childNamed(element, 'blipFill');
	const crop = childNamed(blipFill, 'srcRect');
	const picture = paint(blipFill, env.hues);
	const film = descendantAt(nonVisual(element), 'nvPr')?.children.find(child => /^(video|audio|quickTime|wav)/.test(localName(child)));
	item.k = film ? 'media' : 'picture';
	if (film) {
		item.mv = media(element, film, env);
	}
	if (picture?.p) {
		item.p = picture.p;
		if (picture.alpha !== undefined) {
			item.f = { alpha: picture.alpha };
		}
	}
	if (crop) {
		item.crop = ['l', 't', 'r', 'b'].map(edge => (numberAttribute(crop, edge) ?? 0) / 100000);
	}
	const shape = attribute(childNamed(childNamed(element, 'spPr'), 'prstGeom'), 'prst');
	if (item.o?.length && shape !== 'rect') {
		item.clip = item.o
			.filter(path => path.fill !== 'none')
			.map(path => path.d)
			.join('');
	}
}
/** The film or sound of a picture: newer files hold it, older ones name a file beside them. */
function media(element: Xml, film: Xml, { deck, part }: Env): Item['mv'] {
	const relations = deck.pkg.relations(part);
	const sound = /^(audio|wav)/.test(localName(film)) ? { sound: true as const } : {};
	const inside = [...walk(descendantAt(nonVisual(element), 'nvPr')!)].find(
		child => localName(child) === 'media' && attribute(child, 'embed'),
	);
	for (const id of [attribute(inside, 'embed'), attribute(film, 'embed'), attribute(film, 'link')]) {
		const relation = id ? relations.get(id) : undefined;
		const part = relation && !relation.external ? deck.pkg.find(relation.target) : undefined;
		if (part) {
			return { p: part, ...sound };
		}
		if (relation?.external && /^https:/i.test(relation.target)) {
			return { u: relation.target, ...sound };
		}
	}
	return sound;
}

/** Where the look of a shape's text comes from. */
interface TextSources {
	holder?: Holder;
	layoutShape?: Xml;
	/** The shape and before it those it takes after. */
	sources: Xml[];
	style?: Xml;
}
function drawText(element: Xml, item: Item, { holder, layoutShape, sources, style }: TextSources, env: Env): void {
	const { deck, hues } = env;
	const textBody = childNamed(element, 'txBody');
	if (!textBody) {
		return;
	}
	const kindOfHolder = holder && holderKind(holder.type);
	item.b = body(textBody, {
		hues,
		lists: [
			childNamed(env.tx, kindOfHolder === 'title' ? 'titleStyle' : kindOfHolder === 'body' ? 'bodyStyle' : 'otherStyle'),
			...(holder ? [] : [deck.usual]),
			...sources.map(source => childNamed(childNamed(source, 'txBody'), 'lstStyle')),
		],
		boxes: sources.map(source => childNamed(childNamed(source, 'txBody'), 'bodyPr')),
		ink: cssColor(childNamed(style, 'fontRef'), hues),
		under: holder ? 1 : 2,
		no: env.no,
		link: link => deck.leads(env.part, link),
	});
	if (holder && !plain(item.b).trim()) {
		const hint = hintOf(holder, layoutShape);
		if (hint !== undefined) {
			item.hint = hint;
		}
	}
}
/** What stands in an empty placeholder: the layout's own words, or nothing for the usual ones. */
function hintOf(holder: Holder, layoutShape: Xml | undefined): string | undefined {
	const hint = layoutShape && childNamed(layoutShape, 'txBody');
	if (!hint || /^(dt|ftr|sldNum)$/.test(holder.type)) {
		return undefined;
	}
	const [firstPara] = childrenNamed(hint, 'p');
	return isTrue(descendantAt(nonVisual(layoutShape), 'nvPr', 'ph'), 'hasCustomPrompt') && firstPara
		? childrenNamed(firstPara, 'r')
				.map(run => textOf(childNamed(run, 't')))
				.join('')
		: '';
}
/** Shapes of diagrams have a place of their own for the text. */
function placeText(element: Xml, item: Item, fit: Env['fit']): void {
	const transform = childNamed(element, 'txXfrm');
	if (!transform) {
		return;
	}
	const textFrame: Item = { ...item };
	if (placeItem(transform, textFrame, fit)) {
		item.tr = [textFrame.x - item.x, textFrame.y - item.y, textFrame.x - item.x + textFrame.w, textFrame.y - item.y + textFrame.h];
	}
}

// --- charts, diagrams and other things in a frame ---

function drawFrame(element: Xml, item: Item, env: Env): Item {
	const data = descendantAt(element, 'graphic', 'graphicData');
	const uri = attribute(data, 'uri') ?? '';
	const table = childNamed(data, 'tbl');
	if (table) {
		item.k = 'table';
		drawTable(table, item, env);
	} else if (/\/chart(ex)?$/.test(uri)) {
		drawChart(data, item, env, uri.endsWith('chart'));
	} else if (/\/diagram$/.test(uri)) {
		drawDiagram(data, item, env);
	} else {
		drawEmbedded(data, item, env);
	}
	return item;
}
/** The part an element names by one of its attributes. */
function partNamed(element: Xml | undefined, name: string, { deck, part }: Env): string | undefined {
	const id = attribute(element, `r:${name}`) ?? attribute(element, name);
	return id ? deck.finder(part)(id) : undefined;
}
function drawChart(data: Xml | undefined, item: Item, env: Env, canBeDrawn: boolean): void {
	const { deck } = env;
	item.k = 'chart';
	const part = partNamed(childNamed(data, 'chart'), 'id', env);
	if (!part) {
		return;
	}
	env.used.add(part);
	item.p = part;
	if (canBeDrawn) {
		try {
			item.svg = chartOf(deck.pkg.text(part), env.hues, item.w, item.h);
		} catch {
			/* one that cannot be drawn is a box with its title */
		}
	}
	const title = descendantAt(deck.xml(part), 'chart', 'title');
	if (title) {
		item.said = titleText(title).slice(0, 200);
	}
}
const titleText = (element: Xml): string =>
	localName(element) === 't' || localName(element) === 'v' ? textOf(element) : element.children.map(titleText).join('');
/** The colours of the slide's theme under the names the charts know them by. */
const palette = (hues: Hues): Record<string, string> =>
	Object.fromEntries([
		...Object.entries(hues.theme.colors).map(([name, color]) => [name, css(color)]),
		...Object.entries(hues.map).flatMap(([name, themeName]) =>
			hues.theme.colors[themeName] ? [[name, css(hues.theme.colors[themeName])]] : [],
		),
	]);
function chartOf(xml: string, hues: Hues, width: number, height: number): string {
	const colors = palette(hues);
	return chartSvg(readChart(xml, colors), width, height, {
		ink: colors.tx1 ?? '#000000',
		font: [hues.theme.fonts['+mn-lt'], hues.theme.fonts['+mn-ea'], 'sans-serif']
			.filter(Boolean)
			.map(font => (/^[\w-]+$/.test(font) ? font : `'${font.replace(/['"\\]/g, '')}'`))
			.join(','),
	});
}
/** A diagram is shown by the drawing that the program which made it has left beside it. */
function drawDiagram(data: Xml | undefined, item: Item, env: Env): void {
	const { deck } = env;
	item.k = 'diagram';
	item.fixed = true;
	const dataModel = partNamed(childNamed(data, 'relIds'), 'dm', env);
	const id = dataModel && /dataModelExt[^>]*\srelId\s*=\s*"([^"]+)"/.exec(deck.pkg.text(dataModel))?.[1];
	const part = id ? deck.finder(env.part)(id) : undefined;
	if (part) {
		const inner: Env = {
			...env,
			fit: undefined,
			part,
			own: false,
			layout: [],
			master: [],
			hues: { ...env.hues, part: deck.finder(part) },
		};
		item.kids = draw(childNamed(deck.xml(part), 'spTree'), inner, `${item.id}.`);
	}
}
/** An embedded object carries a picture of itself. */
function drawEmbedded(data: Xml | undefined, item: Item, env: Env): void {
	const embeddedPicture = lastPicture(data);
	item.k = 'other';
	item.fixed = true;
	const picture = embeddedPicture && paint(childNamed(embeddedPicture, 'blipFill'), env.hues);
	if (picture?.p) {
		item.p = picture.p;
	}
}
function lastPicture(element: Xml | undefined): Xml | undefined {
	if (!element || localName(element) === 'pic') {
		return element;
	}
	for (const child of [...element.children].reverse()) {
		const found = lastPicture(child);
		if (found) {
			return found;
		}
	}
	return undefined;
}
