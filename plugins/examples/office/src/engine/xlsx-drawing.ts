import type { Book } from './book';
import { freePart, prefixOf, RELATIONS_NS, XML_HEAD } from './ooxml';
import { Corner, MIME, Thing, valuesAt } from './things';
import { cornerOf, fromEmu, toEmu } from './xlsx-anchors';
import { withValues } from '../charts/edit';
import {
	attribute,
	childNamed,
	localName,
	numberAttribute,
	parseXml,
	Patch,
	rawOf,
	tagOf,
	textOf,
	walk,
	withAttrs,
	Xml,
} from '../core/xml';
import { escapeAttr, Package } from '../core/zip';

const SHEET_DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';

const isAnchor = (element: Xml): boolean => /Anchor$/.test(localName(element));

const isSameCorner = (a: Corner | undefined, b: Corner | undefined): boolean =>
	a === b || (!!a && !!b && a.r === b.r && a.c === b.c && a.x === b.x && a.y === b.y);
export const isSamePlace = (a: Thing, b: Thing): boolean => isSameCorner(a.from, b.from) && isSameCorner(a.to, b.to);

// --- reading ---
export function readThings(pkg: Package, part: string): Thing[] {
	const relations = pkg.relations(part);
	const things: Thing[] = [];
	(parseXml(pkg.text(part)).children[0]?.children ?? []).forEach((child, no) => {
		const anchor = isAnchor(child) ? child : [...walk(child)].find(isAnchor);
		if (!anchor) {
			return;
		}
		const [first, last, position, extent] = ['from', 'to', 'pos', 'ext'].map(name => childNamed(anchor, name));
		const from = first
			? cornerOf(first)
			: { r: 0, c: 0, x: fromEmu(numberAttribute(position, 'x') ?? 0), y: fromEmu(numberAttribute(position, 'y') ?? 0) };
		const to = last && cornerOf(last);
		const editAs = attribute(anchor, 'editAs');
		const elements = [...walk(anchor)];
		const blip = elements.find(element => localName(element) === 'blip');
		const chart = elements.find(element => localName(element) === 'chart');
		const target = relations.get(
			attribute(chart ?? blip, chart ? 'r:id' : 'r:embed') ?? attribute(chart ?? blip, chart ? 'id' : 'embed') ?? '',
		)?.target;
		const group = elements.some(element => localName(element) === 'grpSp');
		const partName = target && pkg.find(target);
		const xml =
			chart && partName && /<(?:[\w.-]+:)?chartSpace[^>]*drawingml\/2006\/chart"/.test(pkg.text(partName).slice(0, 3000))
				? pkg.text(partName)
				: undefined;
		things.push({
			id: no + 1,
			elementIndex: no,
			kind: chart && !group ? 'chart' : blip && !group ? 'picture' : 'other',
			part: partName,
			xml: group ? undefined : xml,
			title:
				(!xml && chart && partName
					? [...walk(parseXml(pkg.text(partName)))]
							.filter(element => localName(element) === 't')
							.map(textOf)
							.join('')
					: '') ||
				attribute(
					elements.find(element => localName(element) === 'cNvPr'),
					'name',
				),
			from,
			...(to ? { to } : {}),
			...(extent ? { size: { w: fromEmu(numberAttribute(extent, 'cx') ?? 0), h: fromEmu(numberAttribute(extent, 'cy') ?? 0) } } : {}),
			...(localName(anchor) === 'absoluteAnchor' || editAs === 'absolute'
				? { hold: 'abs' as const }
				: localName(anchor) === 'oneCellAnchor' || editAs === 'oneCell'
					? { hold: 'one' as const }
					: {}),
		});
	});
	return things;
}

// --- writing ---
/** Writes what lies on a sheet's cells. Gives the id of its drawing, '' when nothing is left in it, undefined when nothing changed. */
export function writeThings(
	book: Book,
	pkg: Package,
	sheetPart: string,
	things: readonly Thing[],
	before: readonly Thing[] = [],
): string | undefined {
	if (things === before || (!things.length && !before.length)) {
		return undefined;
	}
	const link = [...pkg.relations(sheetPart)].find(([, r]) => r.type === 'drawing' && !r.external);
	const existing = link && pkg.find(link[1].target);
	if (!things.length && !existing) {
		return undefined;
	}
	const xml = existing ? pkg.text(existing) : `${XML_HEAD}<xdr:wsDr xmlns:xdr="${SHEET_DRAWING}" xmlns:a="${DRAWING_NS}"></xdr:wsDr>`;
	const root = parseXml(xml).children[0];
	const oldRelations = existing ? pkg.relations(existing) : new Map<string, never>();
	let id = link?.[0];
	const part = existing ?? freePart(pkg, 'xl/drawings/drawing', '.xml');
	if (!existing) {
		pkg.set(part, xml);
		pkg.contentType(part, 'application/vnd.openxmlformats-officedocument.drawing+xml');
		id = pkg.relate(sheetPart, 'drawing', part);
	}
	const isUnchanged = (thing: Thing, i: number) =>
		thing.elementIndex !== undefined &&
		thing.elementIndex === before[i].elementIndex &&
		thing.xml === before[i].xml &&
		isSamePlace(thing, before[i]) &&
		thing.size === before[i].size;
	if (things.length === before.length && things.every(isUnchanged)) {
		return undefined;
	}
	const body = new DrawingWriter(book, pkg, part, root).body(things, before);
	pkg.set(part, `${xml.slice(0, root.start)}${tagOf(root).replace(/\s*\/>$/, '>')}${body}</${root.name}>${xml.slice(root.end)}`);
	if (oldRelations.size) {
		/* what only a removed one used goes with it */
		pkg.unrelate(part, r => oldRelations.has(r.id) && !body.includes(`"${r.id}"`));
	}
	if (!things.length && !body) {
		pkg.unrelate(sheetPart, r => r.id === id);
		return '';
	}
	return link ? undefined : id;
}

class DrawingWriter {
	private readonly prefix: string;
	private lastShapeId: number;
	constructor(
		private readonly book: Book,
		private readonly pkg: Package,
		private readonly part: string,
		private readonly root: Xml,
	) {
		this.prefix = prefixOf(root);
		const shapes = [...walk(root)].filter(element => localName(element) === 'cNvPr');
		this.lastShapeId = Math.max(0, ...shapes.map(element => numberAttribute(element, 'id') ?? 0));
	}
	/** All that is in the drawing: first what the plugin does not know, then the things in their order. */
	body(things: readonly Thing[], before: readonly Thing[]): string {
		const { root } = this;
		const thingsBefore = new Map(before.map(thing => [thing.elementIndex, thing]));
		const numbersNow = new Set(things.map(thing => thing.elementIndex));
		let body = root.children.flatMap((element, i) => (thingsBefore.has(i) || numbersNow.has(i) ? [] : [rawOf(element)])).join('');
		for (const thing of things) {
			const old = thingsBefore.get(thing.elementIndex);
			if (thing.xml && thing.part && old?.part === thing.part && thing.xml !== old.xml) {
				this.pkg.set(thing.part, this.chartXml(thing.xml));
			}
			const element = thing.elementIndex === undefined ? undefined : root.children[thing.elementIndex];
			body += element ? this.movedXml(element, thing, old) : this.newXml(thing);
		}
		return body;
	}
	/** An element of the file, at the place its thing has now. */
	private movedXml(element: Xml, thing: Thing, old: Thing | undefined): string {
		if (old && isSamePlace(old, thing) && old.size?.w === thing.size?.w && old.size?.h === thing.size?.h) {
			return rawOf(element);
		}
		const patch = new Patch(rawOf(element));
		const replace = (from: number, to: number, xml: string) => patch.replace(from - element.start, to - element.start, xml);

		for (const anchor of isAnchor(element) ? [element] : [...walk(element)].filter(isAnchor)) {
			for (const [tag, corner] of [
				['from', thing.from],
				['to', thing.to],
			] as const) {
				const oldCorner = childNamed(anchor, tag);
				if (oldCorner && corner) {
					replace(oldCorner.start, oldCorner.end, this.cornerXml(tag, corner));
				}
			}
			const position = childNamed(anchor, 'pos');
			const extent = childNamed(anchor, 'ext');
			if (position) {
				replace(position.start, position.open, withAttrs(tagOf(position), { x: toEmu(thing.from.x), y: toEmu(thing.from.y) }));
			}
			if (extent && thing.size) {
				replace(extent.start, extent.open, withAttrs(tagOf(extent), { cx: toEmu(thing.size.w), cy: toEmu(thing.size.h) }));
			}
		}
		return patch.apply();
	}
	private newXml(thing: Thing): string {
		const { prefix } = this;
		const shapeId = ++this.lastShapeId;
		const name = escapeAttr(thing.title || `${thing.kind === 'chart' ? 'Chart' : 'Picture'} ${shapeId}`);
		const properties = `<${prefix}cNvPr id="${shapeId}" name="${name}"/>`;
		const from = this.cornerXml('from', thing.from);
		const head = thing.to
			? `<${prefix}twoCellAnchor${thing.kind === 'picture' ? ' editAs="oneCell"' : ''}>${from}${this.cornerXml('to', thing.to)}`
			: `<${prefix}oneCellAnchor>${from}<${prefix}ext cx="${toEmu(thing.size?.w ?? 0)}" cy="${toEmu(thing.size?.h ?? 0)}"/>`;
		const shape = thing.kind === 'chart' ? this.newChart(thing, properties) : this.newPicture(thing, properties);
		return `${head}${shape}<${prefix}clientData/></${prefix}${thing.to ? 'two' : 'one'}CellAnchor>`;
	}
	private newChart(thing: Thing, properties: string): string {
		const { pkg, prefix } = this;
		const chartPart = freePart(pkg, 'xl/charts/chart', '.xml');
		pkg.set(chartPart, this.chartXml(thing.xml!));
		pkg.contentType(chartPart, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml');
		const relationId = pkg.relate(this.part, 'chart', chartPart);
		return `<${prefix}graphicFrame macro=""><${prefix}nvGraphicFramePr>${properties}<${prefix}cNvGraphicFramePr/></${prefix}nvGraphicFramePr><${prefix}xfrm><a:off xmlns:a="${DRAWING_NS}" x="0" y="0"/><a:ext xmlns:a="${DRAWING_NS}" cx="0" cy="0"/></${prefix}xfrm><a:graphic xmlns:a="${DRAWING_NS}"><a:graphicData uri="${CHART}"><c:chart xmlns:c="${CHART}" xmlns:r="${RELATIONS_NS}" r:id="${relationId}"/></a:graphicData></a:graphic></${prefix}graphicFrame>`;
	}
	private newPicture(thing: Thing, properties: string): string {
		const { pkg, prefix } = this;
		let media = thing.part;
		if (!media) {
			media = freePart(pkg, 'xl/media/image', `.${thing.ext}`);
			pkg.set(media, Buffer.from(thing.data!, 'base64'));
			pkg.defaultType(thing.ext!, MIME[thing.ext!]);
		}
		const relationId = pkg.relate(this.part, 'image', media);
		return `<${prefix}pic><${prefix}nvPicPr>${properties}<${prefix}cNvPicPr><a:picLocks xmlns:a="${DRAWING_NS}" noChangeAspect="1"/></${prefix}cNvPicPr></${prefix}nvPicPr><${prefix}blipFill><a:blip xmlns:a="${DRAWING_NS}" xmlns:r="${RELATIONS_NS}" r:embed="${relationId}"/><a:stretch xmlns:a="${DRAWING_NS}"><a:fillRect/></a:stretch></${prefix}blipFill><${prefix}spPr><a:prstGeom xmlns:a="${DRAWING_NS}" prst="rect"><a:avLst/></a:prstGeom></${prefix}spPr></${prefix}pic>`;
	}
	/** A chart's xml with what its cells say now. */
	private chartXml(xml: string): string {
		return withValues(xml, formula => valuesAt(this.book, formula, false));
	}
	private cornerXml(tag: string, corner: Corner): string {
		const { prefix } = this;
		return `<${prefix}${tag}><${prefix}col>${corner.c}</${prefix}col><${prefix}colOff>${toEmu(corner.x)}</${prefix}colOff><${prefix}row>${corner.r}</${prefix}row><${prefix}rowOff>${toEmu(corner.y)}</${prefix}rowOff></${prefix}${tag}>`;
	}
}
