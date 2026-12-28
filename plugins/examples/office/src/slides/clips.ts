import type { Clip, ObjectOp, PartClip, RelClip, SlideClip } from './objects';
import {
	attribute,
	Deck,
	emu,
	escapeAttr,
	frameXml,
	freeId,
	shapeIds,
	insert,
	itemOf,
	childNamed,
	listStyle,
	localName,
	nextName,
	NS,
	numberAttribute,
	ORDER,
	parseXml,
	Patch,
	descendantAt,
	PICTURE_TYPES,
	rawOf,
	relationsOf,
	Slide,
	slideById,
	requireUsualPrefix,
	tagOf,
	shapeElement,
	transformOf,
	shapeTree,
	typeOf,
	walk,
	withAttrs,
	withKids,
	Xml,
} from './parts';

/** A piece of a part with the names of its spaces declared, so that it can stand elsewhere. */
export function withNamespaces(element: Xml, root: Xml): string {
	const xml = rawOf(element);
	const tag = tagOf(element);
	const nameEnd = /^<[^\s/>]+/.exec(tag)![0].length;
	const prefixes = new Set([...xml.matchAll(/[<\s/]([A-Za-z_][\w.-]*):[A-Za-z_]/g)].map(match => match[1]));
	const declarations = [...prefixes]
		.filter(prefix => prefix !== 'xmlns' && prefix !== 'xml' && !new RegExp(`\\sxmlns:${prefix}\\s*=`).test(tag))
		.flatMap(prefix => {
			const match = new RegExp(`\\sxmlns:${prefix}\\s*=\\s*("[^"]*"|'[^']*')`).exec(tagOf(root));
			return match ? [` xmlns:${prefix}=${match[1]}`] : [];
		})
		.join('');
	return xml.slice(0, nameEnd) + declarations + xml.slice(nameEnd);
}
const NEVER = /^(slide|slideLayout|notesSlide|slideMaster|comments|modernComment|comment|tags)$/;
function relationClips(deck: Deck, part: string, xml?: string): RelClip[] {
	const usedIds = xml === undefined ? undefined : new Set([...xml.matchAll(/=\s*"([^"]+)"/g)].map(match => match[1]));
	return [...deck.pkg.relations(part)].flatMap(([id, relation]): RelClip[] => {
		if (NEVER.test(relation.type) || (usedIds && !usedIds.has(id))) {
			return [];
		}
		if (relation.external) {
			return [{ id, type: relation.type, to: relation.target }];
		}
		const target = deck.pkg.find(relation.target);
		return target
			? [
					{
						id,
						type: relation.type,
						part: {
							name: target,
							type: typeOf(deck, target),
							bytes: new Uint8Array(deck.pkg.read(target)),
							rels: relationClips(deck, target),
						},
					},
				]
			: [];
	});
}
/** Shapes with all that they need, ready to be put on another slide or into another file. */
export function copyShapes(deck: Deck, slide: Slide, itemIds: string[]): Clip {
	const root = deck.xml(slide.part);
	const shapes = itemIds
		.map(id => shapeElement(deck, slide, id))
		.sort((one, other) => one.start - other.start)
		.map(element => {
			const xml = withNamespaces(element, root);
			const item = itemOf(deck, slide, String(shapeTree(deck, slide).children.indexOf(element)));
			const nonVisual = element.children[0];
			const appProperties = childNamed(nonVisual, 'nvPr');
			const placeholder = childNamed(appProperties, 'ph');
			if (!placeholder || !appProperties) {
				return { xml };
			}
			const copied = parseXml(xml).children[0];
			const properties = childNamed(copied, 'spPr');
			const textBody = childNamed(copied, 'txBody');
			const listStyles = childNamed(textBody, 'lstStyle');
			const bodyProperties = childNamed(textBody, 'bodyPr');
			const patch = new Patch(xml);
			const copiedAppProperties = childNamed(copied.children[0], 'nvPr')!;
			const copiedPlaceholder = childNamed(copiedAppProperties, 'ph')!;
			patch.replace(copiedPlaceholder.start, copiedPlaceholder.end, '');
			const locks = [...walk(copied.children[0])].find(child => localName(child) === 'spLocks');
			if (locks) {
				patch.replace(locks.start, locks.end, `<${locks.name}/>`);
			}
			if (properties) {
				const fill =
					item.f !== undefined &&
					!properties.children.some(child => /Fill$/.test(localName(child))) &&
					typeof item.f?.c === 'string' &&
					item.f.c.startsWith('#')
						? { solidFill: `<a:solidFill><a:srgbClr val="${item.f.c.slice(1).toUpperCase()}"/></a:solidFill>` }
						: {};
				patch.replace(
					properties.start,
					properties.end,
					withKids(properties, ORDER.sp, {
						...(childNamed(properties, 'xfrm') ? {} : { xfrm: frameXml(item.x, item.y, item.w, item.h, item) }),
						...(properties.children.some(child => /Geom$/.test(localName(child)))
							? {}
							: { prstGeom: '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' }),
						...fill,
					}),
				);
			}
			if (item.b && bodyProperties) {
				patch.replace(
					bodyProperties.start,
					bodyProperties.end,
					withAttrs(tagOf(bodyProperties), {
						anchor: { top: 't', middle: 'ctr', bottom: 'b' }[item.b.anchor],
						lIns: emu(item.b.ins[0]),
						tIns: emu(item.b.ins[1]),
						rIns: emu(item.b.ins[2]),
						bIns: emu(item.b.ins[3]),
					}) +
						(bodyProperties.close > bodyProperties.open
							? bodyProperties.source.slice(bodyProperties.open, bodyProperties.end)
							: ''),
				);
				const levels = listStyle(item.b);
				if (listStyles) {
					patch.replace(listStyles.start, listStyles.end, withLevels(listStyles, levels));
				} else {
					patch.replace(bodyProperties.end, bodyProperties.end, `<a:lstStyle>${levels}</a:lstStyle>`);
				}
			}
			return { xml, free: patch.apply(), ph: `${attribute(placeholder, 'type') ?? 'obj'} ${attribute(placeholder, 'idx') ?? '0'}` };
		});
	return { shapes, rels: relationClips(deck, slide.part, shapes.map(shape => shape.xml).join('')) };
}
const withLevels = (given: Xml, levels: string): string => {
	const givenNames = new Set(given.children.map(localName));
	const added = parseXml(`<x>${levels}</x>`.replace('<x>', `<x ${NS}>`))
		.children[0].children.filter(child => !givenNames.has(localName(child)))
		.map(rawOf);
	const children = [
		...given.children.map(child => ({ n: localName(child), s: rawOf(child) })),
		...added.map(xml => ({ n: /^<\w+:(\w+)/.exec(xml)?.[1] ?? '', s: xml })),
	].sort((one, other) => (one.n < other.n ? -1 : 1));
	return `<${given.name}>${children.map(child => child.s).join('')}</${given.name}>`;
};
const CLIP_TYPES: Record<string, string> = {
	...PICTURE_TYPES,
	mp4: 'video/mp4',
	mp3: 'audio/mpeg',
	wav: 'audio/wav',
	m4a: 'audio/mp4',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	bin: 'application/vnd.openxmlformats-officedocument.oleObject',
};
/** Puts a copied part into the package; one with the same bytes that is there already is used again. */
function addPart(deck: Deck, clip: PartClip): string {
	const { pkg } = deck;
	const bytes = Buffer.from(clip.bytes);
	if (!clip.rels.length) {
		const existing = pkg.names.find(
			partName =>
				partName.replace(/\d*\.\w+$/, '') === clip.name.replace(/\d*\.\w+$/, '') &&
				/\/(media|embeddings)\//.test(partName) &&
				pkg.sizeOf(partName) === bytes.length &&
				pkg.read(partName).equals(bytes),
		);
		if (existing && /\/media\//.test(existing)) {
			return existing;
		}
	}
	const target = nextName(deck, clip.name);
	pkg.set(target, bytes);
	const extension = /\.(\w+)$/.exec(target)?.[1] ?? '';
	if (clip.type) {
		pkg.contentType(target, clip.type);
	} else {
		pkg.defaultType(extension, CLIP_TYPES[extension] ?? 'application/octet-stream');
	}
	if (clip.rels.length) {
		pkg.set(
			relationsOf(target),
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${clip.rels.map(relation => `<Relationship Id="${escapeAttr(relation.id)}" Type="${relationTypeUrl(relation.type)}" Target="${escapeAttr(relation.part ? `/${addPart(deck, relation.part)}` : (relation.to ?? ''))}"${relation.part ? '' : ' TargetMode="External"'}/>`).join('')}</Relationships>`,
		);
	}
	return target;
}
const relationTypeUrl = (type: string): string =>
	(
		({
			chartStyle: 'http://schemas.microsoft.com/office/2011/relationships/chartStyle',
			chartColorStyle: 'http://schemas.microsoft.com/office/2011/relationships/chartColorStyle',
			chartEx: 'http://schemas.microsoft.com/office/2014/relationships/chartEx',
			media: 'http://schemas.microsoft.com/office/2007/relationships/media',
			diagramDrawing: 'http://schemas.microsoft.com/office/2007/relationships/diagramDrawing',
			hdphoto: 'http://schemas.microsoft.com/office/2007/relationships/hdphoto',
		}) as Record<string, string>
	)[type] ?? `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}`;
/** Joins copied relations to a part, and gives the text with their new names. Links to slides that are not here go. */
export function graft(deck: Deck, part: string, xml: string, rels: RelClip[]): string {
	const newIds = new Map(
		rels.map(relation => [
			relation.id,
			relation.part
				? relate(deck, part, relation.type, addPart(deck, relation.part), false)
				: relate(deck, part, relation.type, relation.to ?? '', true),
		]),
	);
	return xml
		.replace(/<([\w.-]+:)?hlink(Click|MouseOver|Hover)\s[^>]*?(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?hlink\2>)/g, link => {
			const id = /\sr:id\s*=\s*"([^"]*)"/.exec(link)?.[1];
			return id && !newIds.has(id) ? '' : link;
		})
		.replace(/(\s(?!xmlns)\w+:\w+\s*=\s*")([^"]+)"/g, (attribute, before: string, id: string) =>
			newIds.has(id) ? `${before}${newIds.get(id)}"` : attribute,
		);
}
function relate(deck: Deck, part: string, type: string, to: string, external: boolean): string {
	for (const [id, relation] of deck.pkg.relations(part)) {
		if (relation.type === type && relation.external === external && relation.target === to) {
			return id;
		}
	}
	const id = deck.pkg.relate(part, type, to, external);
	const typeUrl = relationTypeUrl(type);
	if (!typeUrl.endsWith(`/2006/relationships/${type}`) || !typeUrl.includes('openxmlformats')) {
		const relationsPart = relationsOf(part);
		deck.pkg.set(
			relationsPart,
			deck.pkg.text(relationsPart).replace(`http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}`, typeUrl),
		);
	}
	return id;
}
export function pasteShapes(deck: Deck, op: ObjectOp & { t: 'paste' }): void {
	requireUsualPrefix(deck);
	const target = slideById(deck, op.s);
	const shapes = shapeTree(deck, target);
	const layout = deck.related(target.part, 'slideLayout');
	const placeholderKey = (element: Xml) => {
		const placeholder = descendantAt(element.children[0], 'nvPr', 'ph');
		return placeholder ? `${attribute(placeholder, 'type') ?? 'obj'} ${attribute(placeholder, 'idx') ?? '0'}` : undefined;
	};
	const taken = new Set(shapes.children.map(placeholderKey));
	const offered = new Set(layout ? descendantAt(deck.xml(layout), 'cSld', 'spTree')?.children.map(placeholderKey) : []);
	let nextId = freeId(shapes);
	const newIds = new Map<number, number>();
	const texts = op.clip.shapes.map(shape =>
		shape.ph && offered.has(shape.ph) && !taken.has(shape.ph) ? shape.xml : (shape.free ?? shape.xml),
	);
	for (const xml of texts) {
		for (const id of shapeIds(parseXml(xml))) {
			if (!newIds.has(id)) {
				newIds.set(id, nextId++);
			}
		}
	}
	const pasted = graft(
		deck,
		target.part,
		texts
			.map(xml => {
				const element = parseXml(xml).children[0];
				const patch = new Patch(xml);
				for (const child of walk(parseXml(xml))) {
					const kind = localName(child);
					if (kind === 'cNvPr' || kind === 'stCxn' || kind === 'endCxn') {
						const id = numberAttribute(child, 'id') ?? 0;
						patch.replace(child.start, child.open, newIds.has(id) ? withAttrs(tagOf(child), { id: newIds.get(id) }) : '');
					}
				}
				const transform = transformOf(element);
				const offset = childNamed(transform, 'off');
				if (offset && (op.dx || op.dy)) {
					patch.replace(
						offset.start,
						offset.open,
						withAttrs(tagOf(offset), {
							x: (numberAttribute(offset, 'x') ?? 0) + emu(op.dx),
							y: (numberAttribute(offset, 'y') ?? 0) + emu(op.dy),
						}),
					);
				}
				return patch.apply();
			})
			.join(''),
		op.clip.rels,
	);
	insert(deck, target, pasted);
}
export function copySlide(deck: Deck, slide: Slide, no: number): SlideClip {
	const xml = deck.pkg.text(slide.part);
	const layout = deck.related(slide.part, 'slideLayout');
	const layoutRoot = layout ? deck.xml(layout) : undefined;
	return {
		xml,
		rels: relationClips(deck, slide.part),
		notes: deck.scene(slide, no).notes,
		layout: attribute(childNamed(layoutRoot, 'cSld'), 'name') ?? '',
		kind: attribute(layoutRoot, 'type') ?? '',
		hidden: slide.hidden,
	};
}
