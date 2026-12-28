import { Problem } from '../core/problem';
import { textOf } from '../core/xml';
import {
	attribute,
	colorXml,
	Deck,
	emu,
	escapeAttr,
	Fill,
	fillXml,
	freeId,
	insert,
	itemOf,
	childNamed,
	childrenNamed,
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
	Slide,
	slideById,
	requireUsualPrefix,
	tagOf,
	tidily,
	transformOf,
	shapeTree,
	walk,
	withAttrs,
	withKids,
	Xml,
} from './parts';
import { EMU } from './theme';

export type DesignOp =
	| { t: 'back'; ids: number[]; /** Undefined: as the layout has it. */ fill?: Fill }
	| { t: 'layout'; ids: number[]; to: string }
	| {
			t: 'theme';
			s?: number;
			colors?: Record<string, string>;
			fonts?: { major?: string; minor?: string; /** For Chinese, Japanese and Korean, in titles and text. */ ea?: string };
	  }
	| { t: 'slideSize'; w: number; h: number }
	| { t: 'footer'; ids: number[]; text?: string | null; no?: boolean; date?: { text: string; auto?: boolean } | null }
	| { t: 'sections'; list: { name: string; id?: string; slides: number[] }[] };

const placeholderOf = (element: Xml): Xml | undefined =>
	descendantAt(
		element.children.find(child => /^nv\w*Pr$/.test(localName(child))),
		'nvPr',
		'ph',
	);
const typeOf = (placeholder: Xml | undefined): string => attribute(placeholder, 'type') ?? 'obj';
const isFooter = (type: string): boolean => /^(dt|ftr|sldNum|hdr)$/.test(type);
const sameKind = (type: string): string => (type === 'ctrTitle' ? 'title' : type);
/** The layouts of the master a slide uses. */
export function layouts(deck: Deck, slide: Slide | undefined): { part: string; name: string; type: string }[] {
	const layout = slide && deck.related(slide.part, 'slideLayout');
	const master = (layout && deck.related(layout, 'slideMaster')) ?? deck.related(deck.main, 'slideMaster');
	if (!master) {
		return [];
	}
	const relations = deck.pkg.relations(master);
	const ids = childrenNamed(childNamed(deck.xml(master), 'sldLayoutIdLst'), 'sldLayoutId').map(entry => attribute(entry, 'r:id') ?? '');
	return ids.flatMap(id => {
		const relation = relations.get(id);
		const part = relation && deck.pkg.find(relation.target);
		return part
			? [{ part, name: attribute(childNamed(deck.xml(part), 'cSld'), 'name') ?? '', type: attribute(deck.xml(part), 'type') ?? '' }]
			: [];
	});
}
/** An empty place for what a layout offers. */
function placeholderXml(placeholder: Xml, id: number, name: string): string {
	return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${escapeAttr(name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${withAttrs(
		tagOf(placeholder)
			.replace(/\s*\/?>$/, '/>')
			.replace(/^<[^\s/>]+/, '<p:ph'),
		{ hasCustomPrompt: undefined },
	)}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr/></a:p></p:txBody></p:sp>`;
}
const placesOf = (deck: Deck, layout: string): { e: Xml; ph: Xml; name: string }[] =>
	(descendantAt(deck.xml(layout), 'cSld', 'spTree')?.children ?? []).flatMap(element => {
		const placeholder = placeholderOf(element);
		return placeholder
			? [{ e: element, ph: placeholder, name: attribute(childNamed(element.children[0], 'cNvPr'), 'name') ?? 'Placeholder' }]
			: [];
	});
/** The empty places of a layout for a new slide. */
export const holders = (deck: Deck, layout: string): string =>
	placesOf(deck, layout)
		.filter(place => !isFooter(typeOf(place.ph)))
		.map((place, index) => placeholderXml(place.ph, index + 2, place.name))
		.join('');

function setLayout(deck: Deck, slide: Slide, to: string): void {
	const known = layouts(deck, slide);
	const chosen =
		known.find(layout => layout.part === to) ??
		known.find(layout => layout.name.toLowerCase() === to.toLowerCase()) ??
		known.find(layout => layout.type === to);
	const current = deck.related(slide.part, 'slideLayout');
	if (!chosen) {
		throw new Problem('notFound', to);
	}
	if (chosen.part === current) {
		return;
	}
	const shapes = shapeTree(deck, slide);
	const filled = shapes.children
		.map((element, index) => ({ e: element, i: index, ph: placeholderOf(element) }))
		.filter((entry): entry is { e: Xml; i: number; ph: Xml } => !!entry.ph);
	const free = placesOf(deck, chosen.part);
	const patch = new Patch(shapes.source);
	const hasContent = (element: Xml) =>
		localName(element) !== 'sp' || childrenNamed(childNamed(element, 'txBody'), 'p').some(para => textOf(para).trim());
	const takeFree = (fits: (place: { ph: Xml }) => boolean) => {
		const index = free.findIndex(fits);
		return index < 0 ? undefined : free.splice(index, 1)[0];
	};
	const pairs = filled.map(entry => ({ ...entry, to: undefined as { ph: Xml } | undefined }));
	const CONTENT = /^(body|subTitle|obj|pic|chart|tbl|dgm|media|clipArt)$/;
	for (const pair of pairs) {
		pair.to = takeFree(
			place =>
				sameKind(typeOf(place.ph)) === sameKind(typeOf(pair.ph)) &&
				(attribute(place.ph, 'idx') ?? '0') === (attribute(pair.ph, 'idx') ?? '0'),
		);
	}
	for (const pair of pairs) {
		pair.to ??= takeFree(place => sameKind(typeOf(place.ph)) === sameKind(typeOf(pair.ph)));
	}
	for (const pair of pairs) {
		if (!pair.to && CONTENT.test(typeOf(pair.ph)) && hasContent(pair.e)) {
			pair.to = takeFree(place => CONTENT.test(typeOf(place.ph)));
		}
	}
	for (const pair of pairs) {
		if (pair.to) {
			patch.replace(
				pair.ph.start,
				pair.ph.open,
				withAttrs(tagOf(pair.ph), {
					type: attribute(pair.to.ph, 'type'),
					idx: attribute(pair.to.ph, 'idx'),
					orient: attribute(pair.to.ph, 'orient'),
					sz: attribute(pair.to.ph, 'sz'),
				}),
			);
		} else if (!hasContent(pair.e)) {
			patch.replace(pair.e.start, pair.e.end, '');
		} else {
			/* it stays where it was, since the new layout has no place for it */
			const properties = childNamed(pair.e, 'spPr');
			const item = itemOf(deck, slide, String(pair.i));
			if (properties && !childNamed(properties, 'xfrm')) {
				patch.replace(
					properties.start,
					properties.end,
					withKids(properties, ORDER.sp, {
						xfrm: `<a:xfrm><a:off x="${emu(item.x)}" y="${emu(item.y)}"/><a:ext cx="${emu(item.w)}" cy="${emu(item.h)}"/></a:xfrm>`,
					}),
				);
			}
		}
	}
	const nextId = freeId(shapes);
	const added = free
		.filter(place => !isFooter(typeOf(place.ph)))
		.map((place, index) => placeholderXml(place.ph, nextId + index, place.name))
		.join('');
	savePatch(deck, slide.part, patch);
	if (added) {
		requireUsualPrefix(deck);
		insert(deck, slide, added.replace(/<p:sp>/g, `<p:sp ${NS}>`));
	}
	deck.pkg.unrelate(slide.part, relation => relation.type === 'slideLayout');
	deck.pkg.relate(slide.part, 'slideLayout', chosen.part);
}

const CJK =
	/[^\x00-\x7f]|jhenghei|yahei|mingliu|dfkai|simsun|simhei|kaiti|fangsong|dengxian|gothic|meiryo|mincho|malgun|gulim|batang|dotum|pingfang|hiragino|noto (sans|serif) (cjk|tc|sc|hk|jp|kr)|source han/i;
const themesOf = (deck: Deck, slide: Slide | undefined): string[] => {
	const layout = slide && deck.related(slide.part, 'slideLayout');
	const master = layout && deck.related(layout, 'slideMaster');
	const masters = master
		? [master]
		: [...deck.pkg.relations(deck.main).values()]
				.filter(relation => relation.type === 'slideMaster')
				.map(relation => deck.pkg.find(relation.target))
				.filter((part): part is string => !!part);
	return [...new Set(masters.map(master => deck.related(master, 'theme')).filter((theme): theme is string => !!theme))];
};
function setTheme(deck: Deck, op: DesignOp & { t: 'theme' }): void {
	const themes = themesOf(deck, op.s === undefined ? undefined : slideById(deck, op.s));
	if (!themes.length) {
		throw new Problem('damaged');
	}
	for (const part of themes) {
		const root = deck.xml(part);
		const elements = childNamed(root, 'themeElements');
		const scheme = childNamed(elements, 'clrScheme');
		const fonts = childNamed(elements, 'fontScheme');
		const patch = new Patch(root.source);
		for (const slot of scheme?.children ?? []) {
			const color = op.colors?.[localName(slot)];
			if (color) {
				patch.replace(slot.start, slot.end, `<${slot.name}>${colorXml(color, 0, prefixOf(slot))}</${slot.name}>`);
			}
		}
		for (const [use, fontElement] of [
			['major', 'majorFont'],
			['minor', 'minorFont'],
		] as const) {
			const name = op.fonts?.[use];
			const font = childNamed(fonts, fontElement);
			if (!font) {
				continue;
			}
			for (const face of font.children) {
				const script = localName(face);
				const typeface =
					script === 'latin' ? name : script === 'ea' ? (op.fonts?.ea ?? (name && CJK.test(name) ? name : undefined)) : undefined;
				if (typeface) {
					patch.replace(face.start, face.end, `<${face.name} typeface="${escapeAttr(typeface)}"/>`);
				}
			}
		}
		savePatch(deck, part, patch);
	}
}
/** Another slide size: what lies on the slides keeps its form and its place, letters and lines grow or shrink with it. */
function setSize(deck: Deck, width: number, height: number): void {
	width = Math.min(5376, Math.max(96, width));
	height = Math.min(5376, Math.max(96, height));
	const scaleX = width / deck.w;
	const scaleY = height / deck.h;
	const scale = Math.min(scaleX, scaleY);
	const root = deck.xml(deck.main);
	const size = childNamed(root, 'sldSz');
	const parts = [
		...deck.pkg.names.filter(part => /^ppt\/(slideMasters|slideLayouts)\/[^/]+\.xml$/.test(part)),
		...deck.slides().map(slide => slide.part),
	];
	const scalesLetters = Math.abs(scale - 1) > 0.02;
	const type = ({ '1.333': 'screen4x3', '1.414': 'A4' } as Record<string, string>)[(width / height).toFixed(3)];
	const emuWidth = emu(width);
	const emuHeight = emu(height);
	const tag = `<p:sldSz cx="${emuWidth}" cy="${emuHeight}"${type && emuWidth === 9144000 ? ` type="${type}"` : ''}/>`;
	for (const part of parts) {
		const partRoot = deck.xml(part);
		const patch = new Patch(partRoot.source);
		const isShared = !/\/slides\//.test(part);
		const scaleLetters = (element: Xml): void => {
			if (!scalesLetters) {
				return;
			}
			for (const inner of walk(element)) {
				const kind = localName(inner);
				if (/^(rPr|endParaRPr|defRPr)$/.test(kind) && numberAttribute(inner, 'sz')) {
					patch.replace(
						inner.start,
						inner.open,
						withAttrs(tagOf(inner), { sz: Math.max(100, Math.round((numberAttribute(inner, 'sz')! * scale) / 100) * 100) }),
					);
				} else if (kind === 'gridCol') {
					patch.replace(
						inner.start,
						inner.open,
						withAttrs(tagOf(inner), { w: Math.round((numberAttribute(inner, 'w') ?? 0) * scale) }),
					);
				} else if (kind === 'tr') {
					patch.replace(
						inner.start,
						inner.open,
						withAttrs(tagOf(inner), { h: Math.round((numberAttribute(inner, 'h') ?? 0) * scale) }),
					);
				}
			}
		};
		for (const element of shapesOf(descendantAt(partRoot, 'cSld', 'spTree') ?? partRoot)) {
			const transform = transformOf(element);
			const offset = childNamed(transform, 'off');
			const extent = childNamed(transform, 'ext');
			if (offset && extent) {
				const x = numberAttribute(offset, 'x') ?? 0;
				const y = numberAttribute(offset, 'y') ?? 0;
				const width = numberAttribute(extent, 'cx') ?? 0;
				const height = numberAttribute(extent, 'cy') ?? 0;
				const stretches =
					isShared &&
					(placeholderOf(element) || width >= deck.w * EMU * 0.98 || height >= deck.h * EMU * 0.98) &&
					localName(element) !== 'pic';
				const ownScaleX = stretches ? scaleX : scale;
				const ownScaleY = stretches ? scaleY : scale;
				patch.replace(
					offset.start,
					offset.open,
					withAttrs(tagOf(offset), {
						x: Math.round((x + width / 2) * scaleX - (width * ownScaleX) / 2),
						y: Math.round((y + height / 2) * scaleY - (height * ownScaleY) / 2),
					}),
				);
				patch.replace(
					extent.start,
					extent.open,
					withAttrs(tagOf(extent), { cx: Math.round(width * ownScaleX), cy: Math.round(height * ownScaleY) }),
				);
			}
			scaleLetters(element);
		}
		const textStyles = childNamed(partRoot, 'txStyles');
		if (textStyles) {
			scaleLetters(textStyles);
		}
		savePatch(deck, part, patch);
	}
	const patch = new Patch(root.source);
	if (size) {
		patch.replace(size.start, size.end, tag);
	} else {
		const after = childNamed(root, 'sldIdLst') ?? childNamed(root, 'sldMasterIdLst');
		if (after) {
			patch.replace(after.end, after.end, tag);
		}
	}
	savePatch(deck, deck.main, patch);
}
/** Date, footer and number: places the layout has for them are used, else those of the master. */
function setFooter(deck: Deck, slide: Slide, op: DesignOp & { t: 'footer' }): void {
	const layout = deck.related(slide.part, 'slideLayout');
	const master = layout && deck.related(layout, 'slideMaster');
	const shapes = shapeTree(deck, slide);
	const patch = new Patch(shapes.source);
	const added: string[] = [];
	let nextId = freeId(shapes);
	const setPlace = (type: string, body: string | null | undefined) => {
		if (body === undefined) {
			return;
		}
		const existing = shapes.children.find(element => typeOf(placeholderOf(element)) === type && placeholderOf(element));
		if (body === null) {
			if (existing) {
				patch.replace(existing.start, existing.end, '');
			}
			return;
		}
		if (existing) {
			const textBody = childNamed(existing, 'txBody');
			const para = childNamed(textBody, 'p');
			if (textBody && para) {
				const properties = childNamed(para, 'pPr');
				patch.replace(para.start, textBody.close, `<a:p>${properties ? rawOf(properties) : ''}${body}</a:p>`);
			}
			return;
		}
		const source = [layout, master].flatMap(part =>
			part
				? placesOf(deck, part)
						.filter(place => typeOf(place.ph) === type)
						.map(place => ({ ...place, part: part }))
				: [],
		)[0];
		if (!source) {
			return;
		}
		const transform =
			source.part === layout ? '' : rawOf(childNamed(childNamed(source.e, 'spPr'), 'xfrm') ?? parseXml('<a:xfrm/>').children[0]);
		added.push(
			placeholderXml(source.ph, nextId++, source.name)
				.replace('<p:sp>', `<p:sp ${NS}>`)
				.replace('<p:spPr/>', () => (transform ? `<p:spPr>${transform}</p:spPr>` : '<p:spPr/>'))
				.replace('<a:p><a:endParaRPr/></a:p>', () => `<a:p>${body}</a:p>`),
		);
	};
	const runXml = (text: string) => `<a:r><a:rPr/><a:t>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</a:t></a:r>`;
	const fieldXml = (type: string, text: string, guid: string) =>
		`<a:fld id="{${guid}}" type="${type}"><a:rPr/><a:t>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</a:t></a:fld>`;
	setPlace(
		'dt',
		op.date === undefined
			? undefined
			: op.date &&
					(op.date.auto ? fieldXml('datetime1', op.date.text, 'B1A2C3D4-0001-4A5B-8C6D-000000000001') : runXml(op.date.text)),
	);
	setPlace('ftr', op.text === undefined ? undefined : op.text ? runXml(op.text) : null);
	setPlace(
		'sldNum',
		op.no === undefined ? undefined : op.no ? fieldXml('slidenum', '‹#›', 'B1A2C3D4-0002-4A5B-8C6D-000000000002') : null,
	);
	savePatch(deck, slide.part, patch);
	if (added.length) {
		requireUsualPrefix(deck);
		insert(deck, slide, added.join(''));
	}
}
const P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';
const SECTIONS = '{521415D9-36F7-43E2-AB2F-B90AF26B5E84}';
export function sections(deck: Deck): { name: string; id: string; slides: number[] }[] {
	const extension = childrenNamed(childNamed(deck.xml(deck.main), 'extLst'), 'ext').find(
		element => attribute(element, 'uri')?.toUpperCase() === SECTIONS,
	);
	return childrenNamed(extension?.children[0], 'section').map(section => ({
		name: attribute(section, 'name') ?? '',
		id: attribute(section, 'id') ?? '',
		slides: childrenNamed(childNamed(section, 'sldIdLst'), 'sldId').map(entry => numberAttribute(entry, 'id') ?? 0),
	}));
}
function setSections(deck: Deck, list: (DesignOp & { t: 'sections' })['list']): void {
	const root = deck.xml(deck.main);
	const extensions = childNamed(root, 'extLst');
	const rest = childrenNamed(extensions, 'ext')
		.filter(element => attribute(element, 'uri')?.toUpperCase() !== SECTIONS)
		.map(rawOf)
		.join('');
	const newId = (index: number) =>
		`{A7B3C1D0-52E4-4F6A-9B8C-${(Date.parse('2026-01-01') + index * 7919 + list.length).toString(16).toUpperCase().padStart(12, '0')}}`;
	const sectionsXml = list.length
		? `<p:ext uri="${SECTIONS}"><p14:sectionLst xmlns:p14="${P14}">${list.map((section, index) => `<p14:section name="${escapeAttr(section.name)}" id="${section.id ?? newId(index)}"><p14:sldIdLst>${section.slides.map(slideId => `<p14:sldId id="${slideId}"/>`).join('')}</p14:sldIdLst></p14:section>`).join('')}</p14:sectionLst></p:ext>`
		: '';
	requireUsualPrefix(deck);
	deck.pkg.set(
		deck.main,
		root.source.slice(0, root.start) +
			withKids(root, ORDER.pres, { extLst: sectionsXml || rest ? `<p:extLst>${sectionsXml}${rest}</p:extLst>` : undefined }) +
			root.source.slice(root.end),
	);
}
function setBack(deck: Deck, slide: Slide, fill: Fill | undefined): void {
	tidily(deck, slide.part, () => {
		const content = childNamed(deck.xml(slide.part), 'cSld');
		if (!content) {
			throw new Problem('damaged');
		}
		requireUsualPrefix(deck);
		const background =
			fill === undefined
				? undefined
				: `<p:bg><p:bgPr>${fillXml(deck, slide.part, fill === null ? 'bg1' : fill).replace(' rotWithShape="1"', '')}<a:effectLst/></p:bgPr></p:bg>`;
		savePatch(
			deck,
			slide.part,
			new Patch(content.source).replace(
				content.start,
				content.end,
				withKids(content, ['bg', 'spTree', 'custDataLst', 'controls', 'extLst'], { bg: background }),
			),
		);
	});
}

export function runDesign(deck: Deck, op: DesignOp): void {
	switch (op.t) {
		case 'back':
			for (const id of op.ids) {
				setBack(deck, slideById(deck, id), op.fill);
			}
			return;
		case 'layout':
			for (const id of op.ids) {
				setLayout(deck, slideById(deck, id), op.to);
			}
			return;
		case 'theme':
			setTheme(deck, op);
			return;
		case 'slideSize':
			setSize(deck, op.w, op.h);
			return;
		case 'footer':
			for (const id of op.ids) {
				setFooter(deck, slideById(deck, id), op);
			}
			return;
		case 'sections':
			setSections(deck, op.list);
			return;
	}
}
