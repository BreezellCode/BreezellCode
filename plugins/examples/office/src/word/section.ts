import { Fragment, Node } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { attribute, isSwitchedOn, innerOf, childNamed, childrenNamed, numberAttribute, rawOf } from '../core/xml';
import { attrs, elementsWith, parsedProperties, Line, lineOf, patch, val } from './looks';
import { bodyEnd, partsOf, storeOf } from './schema';

/** The paper: its size, the space at its edges, and how far headers and footers are from them, in points. */
export interface Paper {
	w: number;
	h: number;
	left: number;
	right: number;
	top: number;
	bottom: number;
	header: number;
	footer: number;
}
export type Which = 'default' | 'first' | 'even';
export interface Column {
	w: number;
	gap: number;
}
/** How the pages of a part of the document look. */
export interface Section {
	/** Where it begins. */ type: 'nextPage' | 'continuous' | 'evenPage' | 'oddPage' | 'nextColumn';
	paper: Paper;
	/** Room for text between the edges. */ room: number;
	cols: Column[];
	line: boolean;
	/** Its first page has a header and footer of its own. */ first: boolean;
	heads: Partial<Record<Which, string>>;
	feet: Partial<Record<Which, string>>;
	/** Page numbers. */ start?: number;
	format: string;
	/** Lines sit on a grid this far apart. */ pitch?: number;
	borders?: Partial<Record<'top' | 'bottom' | 'left' | 'right', Line>>;
	middle?: 'center' | 'bottom';
}
const sectionByXml = new Map<string, Section>();
export function sectionOf(xml: string): Section {
	const known = sectionByXml.get(xml);
	if (known) {
		return known;
	}
	const element = parsedProperties(xml).children[0];
	const size = childNamed(element, 'pgSz');
	const margins = childNamed(element, 'pgMar');
	const pointsOf = (source: typeof element | undefined, name: string, fallback: number) =>
		Math.abs(numberAttribute(source, name) ?? fallback) / 20;
	const gutter = pointsOf(margins, 'gutter', 0);
	const paper: Paper = {
		w: pointsOf(size, 'w', 11906),
		h: pointsOf(size, 'h', 16838),
		left: pointsOf(margins, 'left', 1440) + gutter,
		right: pointsOf(margins, 'right', 1440),
		top: pointsOf(margins, 'top', 1440),
		bottom: pointsOf(margins, 'bottom', 1440),
		header: pointsOf(margins, 'header', 708),
		footer: pointsOf(margins, 'footer', 708),
	};
	if (paper.w - paper.left - paper.right < 36) {
		paper.left = paper.right = paper.w / 10;
	}
	if (paper.h - paper.top - paper.bottom < 36) {
		paper.top = paper.bottom = paper.h / 10;
	}
	const room = paper.w - paper.left - paper.right;
	const columns = childNamed(element, 'cols');
	const count = Math.max(1, Math.min(12, numberAttribute(columns, 'num') ?? 1));
	const gap = pointsOf(columns, 'space', 720);
	const ownColumns = childrenNamed(columns, 'col').map(column => ({ w: pointsOf(column, 'w', 0), gap: pointsOf(column, 'space', 0) }));
	const cols =
		attribute(columns, 'equalWidth') === '0' && ownColumns.length > 1 && ownColumns.every(column => column.w > 9)
			? ownColumns
			: Array.from({ length: count }, (_, index) => ({
					w: Math.max(12, (room - gap * (count - 1)) / count),
					gap: index < count - 1 ? gap : 0,
				}));
	const refsNamed = (name: string) =>
		Object.fromEntries(
			childrenNamed(element, name).map(ref => [attribute(ref, 'type') ?? 'default', attribute(ref, 'r:id') ?? '']),
		) as Section['heads'];
	const numbering = childNamed(element, 'pgNumType');
	const grid = childNamed(element, 'docGrid');
	const borderElement = childNamed(element, 'pgBorders');
	const align = attribute(childNamed(element, 'vAlign'), 'val');
	const borders: Section['borders'] = {};
	for (const side of ['top', 'bottom', 'left', 'right'] as const) {
		const line = lineOf(childNamed(borderElement, side));
		if (line) {
			borders[side] = line;
		}
	}
	const section: Section = {
		type: (attribute(childNamed(element, 'type'), 'val') ?? 'nextPage') as Section['type'],
		paper,
		room,
		cols,
		line: /^(1|true|on)$/.test(attribute(columns, 'sep') ?? ''),
		first: isSwitchedOn(childNamed(element, 'titlePg')),
		heads: refsNamed('headerReference'),
		feet: refsNamed('footerReference'),
		start: numberAttribute(numbering, 'start'),
		format: attribute(numbering, 'fmt') ?? 'decimal',
		pitch: /^(lines|linesAndChars|snapToChars)$/.test(attribute(grid, 'type') ?? '') ? pointsOf(grid, 'linePitch', 360) : undefined,
		...(Object.keys(borders).length ? { borders } : {}),
		...(align === 'center' || align === 'bottom' ? { middle: align } : {}),
	};
	if (sectionByXml.size > 500) {
		sectionByXml.clear();
	}
	sectionByXml.set(xml, section);
	return section;
}
/** A part of the document with a paper of its own: it ends with the paragraph at `para`, or (the last one) with the text. */
export interface Span {
	xml: string;
	at: Section;
	/** Its last paragraph; undefined for the last section. */ para?: number;
	/** Where its text ends. */ end: number;
}
export function sectionsOf(doc: Node): Span[] {
	const spans: Span[] = [];
	const visit = (node: Node, pos: number) =>
		node.forEach((child, offset) => {
			if (child.type.name === 'wrap') {
				visit(child, pos + offset + 1);
			} else if (child.type.name === 'para' && (child.attrs.ppr as string).includes('<w:sectPr')) {
				const section = childNamed(parsedProperties(child.attrs.ppr as string), 'sectPr');
				if (section) {
					const xml = rawOf(section);
					spans.push({ xml, at: sectionOf(xml), para: pos + offset, end: pos + offset + child.nodeSize });
				}
			}
		});
	visit(doc, 0);
	const xml = (storeOf(doc).attrs.sect as string) || '<w:sectPr/>';
	spans.push({ xml, at: sectionOf(xml), end: doc.content.size - storeOf(doc).nodeSize });
	return spans;
}
/** Headers and footers of every section: where one names none, that of the section before is used. */
export function refsOf(spans: Span[], kind: 'heads' | 'feet'): Partial<Record<Which, string>>[] {
	let current: Partial<Record<Which, string>> = {};
	return spans.map(span => (current = { ...current, ...span.at[kind] }));
}

const SECTION_ORDER =
	'headerReference footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings sectPrChange'.split(
		' ',
	);
/** A section's XML with some of its elements set or (null) taken away, in the order Word asks for. */
function sectWith(xml: string, changes: Record<string, string | null>): string {
	const element = parsedProperties(xml || '<w:sectPr/>').children[0];
	const openTag = element.source.slice(element.start, element.open).replace(/\s*\/>$/, '>');
	return `${openTag}${elementsWith(element, changes, SECTION_ORDER)}</${element.name}>`;
}
/** What can be changed of a section. Lengths are in points; the start of its page numbers can be taken away (null), so they go on. */
export interface Setup extends Partial<Paper> {
	cols?: number;
	gap?: number;
	line?: boolean;
	first?: boolean;
	start?: number | null;
	format?: string;
	type?: Section['type'];
}
export function setup(xml: string, changes: Setup): string {
	const inner = innerOf(parsedProperties(xml || '<w:sectPr/>').children[0]);
	const elements: Record<string, string | null> = {};
	const toTwips = (points: number | undefined) => (points === undefined ? undefined : Math.round(points * 20));
	const definedOnly = (values: Record<string, number | string | undefined>) =>
		Object.fromEntries(Object.entries(values).filter(entry => entry[1] !== undefined));
	if (changes.w && changes.h) {
		elements.pgSz = attrs(inner, 'pgSz', {
			w: toTwips(changes.w),
			h: toTwips(changes.h),
			orient: changes.w > changes.h ? 'landscape' : undefined,
			code: undefined,
		});
	}
	if ([changes.left, changes.right, changes.top, changes.bottom, changes.header, changes.footer].some(value => value !== undefined)) {
		const paper = sectionOf(xml || '<w:sectPr/>').paper;
		elements.pgMar = attrs(inner, 'pgMar', {
			top: toTwips(changes.top ?? paper.top),
			right: toTwips(changes.right ?? paper.right),
			bottom: toTwips(changes.bottom ?? paper.bottom),
			left: toTwips(changes.left ?? paper.left),
			header: toTwips(changes.header ?? paper.header),
			footer: toTwips(changes.footer ?? paper.footer),
			gutter: 0,
		});
	}
	if (changes.cols !== undefined || changes.gap !== undefined || changes.line !== undefined) {
		const current = sectionOf(xml || '<w:sectPr/>');
		const count = changes.cols ?? current.cols.length;
		elements.cols = `<w:cols${count > 1 ? ` w:num="${count}"` : ''}${(changes.line ?? current.line) ? ' w:sep="1"' : ''} w:space="${toTwips(changes.gap ?? (current.cols[0].gap || 36))}"/>`;
	}
	if (changes.first !== undefined) {
		elements.titlePg = changes.first ? val('titlePg') : null;
	}
	if (changes.start !== undefined || changes.format !== undefined) {
		const numbering = attrs(inner, 'pgNumType', {
			...definedOnly({ fmt: changes.format }),
			...(changes.start !== undefined ? { start: changes.start ?? undefined } : {}),
		});
		elements.pgNumType = numbering === '<w:pgNumType/>' ? null : numbering;
	}
	if (changes.type) {
		elements.type = val('type', changes.type);
	}
	return sectWith(xml, elements);
}
/** Changes the sections with these numbers. */
export function setSections(tr: Transform, isMeant: (n: number) => boolean, change: (xml: string) => string): void {
	sectionsOf(tr.doc).forEach((span, index) => {
		if (!isMeant(index)) {
			return;
		}
		const xml = change(span.xml);
		if (span.para === undefined) {
			tr.setNodeAttribute(bodyEnd(tr.doc), 'sect', xml);
		} else {
			tr.setNodeAttribute(span.para, 'ppr', patch(tr.doc.nodeAt(span.para)!.attrs.ppr as string, { sectPr: xml }, 'p'));
		}
	});
}
/** Uses this part as the header or footer; empty takes the reference away, so the one of the section before is used. */
export function withRef(xml: string, kind: 'header' | 'footer', which: Which, id: string): string {
	const name = `${kind}Reference`;
	const others = childrenNamed(parsedProperties(xml || '<w:sectPr/>').children[0], name)
		.filter(ref => (attribute(ref, 'type') ?? 'default') !== which)
		.map(rawOf);
	return sectWith(xml, {
		[name]: [
			...others,
			...(id
				? [
						`<w:${name} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" w:type="${which}" r:id="${id}"/>`,
					]
				: []),
		].join(''),
	});
}
/** Ends the section at a place in a paragraph of the text itself; what comes after it begins as `type` says, with the headers of what is before it. False where a section cannot end, such as in a table. */
export function breakSection(tr: Transform, pos: number, type: Section['type']): boolean {
	const $pos = tr.doc.resolve(pos);
	if ($pos.depth !== 1 || $pos.parent.type.name !== 'para') {
		return false;
	}
	const ppr = $pos.parent.attrs.ppr as string;
	const start = $pos.before();
	tr.split(pos, 1, [{ type: $pos.parent.type, attrs: { src: -1, ppr } }]);
	tr.setNodeAttribute(start, 'ppr', patch(ppr, { sectPr: null }, 'p'));
	endSection(tr, start, type);
	return true;
}
/** Ends the section with the paragraph at this place, which ends none yet. */
export function endSection(tr: Transform, at: number, type: Section['type']): void {
	const sections = sectionsOf(tr.doc);
	const index = sections.findIndex(section => section.end > at);
	tr.setNodeAttribute(at, 'ppr', patch(tr.doc.nodeAt(at)!.attrs.ppr as string, { sectPr: sections[index].xml }, 'p'));
	setSections(
		tr,
		other => other === index + 1,
		xml => sectWith(setup(xml, { type }), { headerReference: null, footerReference: null, titlePg: null }),
	);
}
/** The header or footer of a section, made if there is none. `ownOnly`: not the one of the section before, but a copy of it. */
export function partFor(tr: Transform, index: number, kind: 'header' | 'footer', which: Which, name: string, ownOnly = false): string {
	const sections = sectionsOf(tr.doc);
	const key = kind === 'header' ? 'heads' : 'feet';
	const existing = ownOnly ? sections[index].at[key][which] : refsOf(sections, key)[index][which];
	if (existing) {
		return existing;
	}
	const { schema } = tr.doc.type;
	const inheritedId = refsOf(sections, key)[index][which];
	const inherited = partsOf(tr.doc).find(part => part.kind === kind && part.id === inheritedId)?.node;
	tr.insert(
		tr.doc.content.size - 1,
		schema.nodes.part.create(
			{ kind, id: name },
			inherited
				? asNew(inherited.content)
				: schema.nodes.para.create({ ppr: val('pStyle', kind === 'header' ? 'Header' : 'Footer') }),
		),
	);
	setSections(
		tr,
		other => other === index,
		xml => withRef(xml, kind, which, name),
	);
	return name;
}
/** The same nodes, as new ones that no piece of the file stands for. */
function asNew(fragment: Fragment): Fragment {
	const nodes: Node[] = [];
	fragment.forEach(node =>
		nodes.push(
			node.isText
				? node
				: node.type.create('src' in node.attrs ? { ...node.attrs, src: -1 } : node.attrs, asNew(node.content), node.marks),
		),
	);
	return Fragment.fromArray(nodes);
}
