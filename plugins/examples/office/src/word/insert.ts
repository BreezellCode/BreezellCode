import { Fragment, Node } from 'prosemirror-model';
import type { Transform } from 'prosemirror-transform';
import { escapeAttr } from '../core/escape';
import { changeParagraph, textIn } from './edit';
import { fieldsIn, newField, verb } from './fields';
import { formatNumber, Looks, patch, val } from './looks';
import { typedMath } from './math';
import { partsOf } from './schema';
import { partFor } from './section';

/** Puts the page's number into the header or footer of a section, `place` as `bottom.center`; a line that has one already only goes to that side. */
export function pageNumbers(
	tr: Transform,
	looks: Looks,
	section: number,
	place: string,
	total: boolean,
	format: string,
	name: string,
): void {
	const [edge, align] = place.split('.');
	const kind = edge === 'top' ? ('header' as const) : ('footer' as const);
	const id = partFor(tr, section, kind, 'default', name);
	const part = partsOf(tr.doc).find(candidate => candidate.kind === kind && candidate.id === id)!;
	const { schema } = tr.doc.type;
	const lastBlock = part.node.lastChild!;
	const end = part.pos + part.node.nodeSize - 1;
	const sidePpr = (ppr: string) => changeParagraph(ppr, { align, first: 0, left: 0 }, looks);
	let numberPos = -1;
	part.node.forEach((paragraph, offset) => {
		if (paragraph.type.name === 'para' && fieldsIn(paragraph).some(field => verb(field.code) === 'PAGE')) {
			numberPos = part.pos + 1 + offset;
		}
	});
	if (numberPos >= 0) {
		tr.setNodeAttribute(numberPos, 'ppr', sidePpr(tr.doc.nodeAt(numberPos)!.attrs.ppr as string));
		return;
	}
	const isEmpty = lastBlock.type.name === 'para' && !lastBlock.content.size;
	const numberLine = schema.nodes.para.create({ ppr: sidePpr(lastBlock.type.name === 'para' ? (lastBlock.attrs.ppr as string) : '') }, [
		...newField(schema, 'PAGE', formatNumber(1, format)),
		...(total ? [schema.text(' / '), ...newField(schema, 'NUMPAGES', '1')] : []),
	]);
	tr.replaceWith(isEmpty ? end - lastBlock.nodeSize : end, end, numberLine);
}

/** A paragraph style by its name in every language of Word, or the text's own. */
const styleProperty = (looks: Looks, name: string): string => {
	const id = looks.named(name)?.id;
	return id ? val('pStyle', id) : '';
};
const RAISED = '<w:vertAlign w:val="superscript"/>';
const nextId = (ids: string[]): number => Math.max(0, ...ids.map(id => parseInt(id, 10) || 0)) + 1;
/** Puts the sign of a new note at `pos` and the note with the others; its id. */
export function addNote(tr: Transform, pos: number, kind: 'footnote' | 'endnote', looks: Looks, text = ''): string {
	const { schema } = tr.doc.type;
	const { nodes, marks } = schema;
	const id = String(
		nextId(
			partsOf(tr.doc)
				.filter(part => part.kind === kind)
				.map(part => part.id),
		),
	);
	const raised = [marks.run.create({ rpr: RAISED })];
	tr.insert(pos, nodes.bit.create({ xml: `<w:${kind}Reference w:id="${id}"/>`, kind, title: id }, null, raised));
	const ppr = styleProperty(looks, `${kind} text`);
	const sign = nodes.bit.create({ xml: `<w:${kind}Ref/>`, kind: 'ref' }, null, raised);
	const lines = text
		.split('\n')
		.map((line, index) => nodes.para.create({ ppr }, index ? (line ? schema.text(line) : null) : [sign, schema.text(` ${line}`)]));
	tr.insert(tr.doc.content.size - 1, nodes.part.create({ kind, id }, lines));
	return id;
}

export interface Bookmark {
	name: string;
	id: string;
	from: number;
	to: number;
}
/** The named places of the text; `includesHidden`: with those that Word keeps for itself. */
export function bookmarks(doc: Node, includesHidden = false): Bookmark[] {
	const found: Bookmark[] = [];
	const open = new Map<string, Bookmark>();
	doc.descendants((node, pos) => {
		const match =
			node.type.name === 'point' || node.type.name === 'other'
				? /^<w:bookmark(Start|End)\b[^>]*>/.exec(node.attrs.xml as string)
				: null;
		if (match) {
			const id = /\sw:id="([^"]*)"/.exec(match[0])?.[1] ?? '';
			const started = open.get(id);
			if (match[1] === 'Start') {
				const bookmark = { name: /\sw:name="([^"]*)"/.exec(match[0])?.[1] ?? '', id, from: pos, to: pos + node.nodeSize };
				open.set(id, bookmark);
				found.push(bookmark);
			} else if (started) {
				started.to = pos + node.nodeSize;
			}
		}
		return node.type.name !== 'store' && !node.isAtom;
	});
	return includesHidden ? found : found.filter(bookmark => !bookmark.name.startsWith('_'));
}
export function addBookmark(tr: Transform, from: number, to: number, name: string): void {
	const { point } = tr.doc.type.schema.nodes;
	const id = nextId(bookmarks(tr.doc, true).map(bookmark => bookmark.id));
	tr.insert(to, point.create({ xml: `<w:bookmarkEnd w:id="${id}"/>` }));
	tr.insert(from, point.create({ xml: `<w:bookmarkStart w:id="${id}" w:name="${escapeAttr(name)}"/>` }));
}
export function dropBookmark(tr: Transform, bookmark: Bookmark): void {
	const deleteEdge = (pos: number) => {
		const node = tr.doc.nodeAt(pos);
		if (node && /^<w:bookmark/.test(node.attrs.xml as string)) {
			tr.delete(pos, pos + node.nodeSize);
		}
	};
	deleteEdge(bookmark.to - 1);
	deleteEdge(bookmark.from);
}
/** Word's rules for the name of a place: letters, figures and _, no figure at the beginning. */
export const placeName = (text: string): string =>
	text
		.trim()
		.replace(/[^\p{L}\p{N}_]+/gu, '_')
		.replace(/^(?=\p{N})/u, '_')
		.replace(/^_+(?=\p{L})/u, '')
		.slice(0, 40);

/** A table of contents: its code and the paragraphs from where it begins to where it ends. */
export interface Contents {
	code: string;
	from: number;
	to: number;
	/** Its numbers are to be worked out. */ stale: boolean;
}
export function contentsOf(doc: Node): Contents[] {
	const tables: Contents[] = [];
	const open: { code: string; from: number; stale: boolean; on: boolean }[] = [];
	doc.descendants((node, pos) => {
		if (node.type.name !== 'para') {
			return node.type.name !== 'store' && !node.isAtom;
		}
		node.forEach(child => {
			if (child.type.name !== 'point') {
				return;
			}
			const xml = child.attrs.xml as string;
			const charType = /w:fldCharType="(\w+)"/.exec(xml)?.[1];
			const innermost = open[open.length - 1];
			if (charType === 'begin') {
				open.push({ code: '', from: pos, stale: /w:dirty="(1|true|on)"/.test(xml), on: true });
			} else if (charType === 'separate') {
				if (innermost) {
					innermost.on = false;
				}
			} else if (charType === 'end') {
				const field = open.pop();
				if (field && verb(field.code) === 'TOC') {
					tables.push({ code: field.code.trim(), from: field.from, to: pos + node.nodeSize, stale: field.stale });
				}
			} else if (innermost?.on) {
				innermost.code += /<w:instrText[^>]*>([^<]*)/.exec(xml)?.[1].replace(/&quot;/g, '"') ?? '';
			}
		});
		return false;
	});
	return tables;
}
interface Entry {
	pos: number;
	level: number;
	label: string;
	text: string;
	anchor?: string;
}
/** What a table of contents lists: headings, or the captions with one word. Undefined for what is not worked out here. */
function entriesOf(doc: Node, looks: Looks, code: string, tables: Contents[]): Entry[] | undefined {
	if (/\\[tbflnp]\b/.test(code)) {
		return undefined;
	}
	const word = /\\[ca]\s+(?:"([^"]*)"|(\S+))/.exec(code)?.slice(1).find(Boolean);
	const [minLevel, maxLevel] = (/\\o\s*"(\d)-(\d)"/.exec(code)?.slice(1) ?? [1, /\\[ou]/.test(code) || !word ? 9 : 0]).map(Number);
	const entries: Entry[] = [];
	const counters = new Map<string, number[]>();
	doc.descendants((node, pos) => {
		if (node.type.name !== 'para') {
			return node.type.name !== 'store' && !node.isAtom;
		}
		const look = looks.para(node.attrs.ppr as string);
		const label = look.num ? (looks.label(counters, look.num)?.text ?? '') : '';
		if (tables.some(table => pos >= table.from && pos < table.to)) {
			return false;
		}
		const level = word ? (fieldsIn(node).some(field => captionOf(field.code)?.word === word) ? 1 : 0) : (look.outline ?? 9) + 1;
		const text =
			level >= minLevel && level <= Math.max(maxLevel, word ? 1 : 0)
				? textIn(
						node.copy(
							Fragment.fromArray(node.content.content.filter(child => !/^(shape|chart)$/.test(child.attrs.kind as string))),
						),
					)
						.replace(/[\ufffc\s]+/g, ' ')
						.trim()
				: '';
		if (text) {
			let anchor: string | undefined;
			node.forEach(child => {
				anchor ??=
					child.type.name === 'point'
						? /^<w:bookmarkStart\b[^>]*\sw:name="(_Toc[^"]*)"/.exec(child.attrs.xml as string)?.[1]
						: undefined;
			});
			entries.push({ pos, level, label: /[^\s•◦▪\uf000-\uf0ff]/.test(label) ? label : '', text, anchor });
		}
		return false;
	});
	return entries;
}
/** Writes the lines of a table of contents anew. Page numbers stay what they were, or are left out and the table called stale, until `pagesOf` knows them. */
export function refreshContents(tr: Transform, looks: Looks, index: number, width: number): boolean {
	const { schema } = tr.doc.type;
	const { nodes, marks } = schema;
	const tablesBefore = contentsOf(tr.doc);
	const before = tablesBefore[index];
	const entriesBefore = before && entriesOf(tr.doc, looks, before.code, tablesBefore);
	if (!entriesBefore?.length) {
		return false;
	}
	let nextBookmark = nextId(
		bookmarks(tr.doc, true)
			.map(bookmark => bookmark.name.replace(/^_Toc/, ''))
			.filter(number => /^\d+$/.test(number)),
	);
	for (const entry of [...entriesBefore].reverse()) {
		if (!entry.anchor) {
			addBookmark(
				tr,
				entry.pos + 1,
				entry.pos + tr.doc.nodeAt(entry.pos)!.nodeSize - 1,
				`_Toc${String(Math.max(nextBookmark++, 100000000 + entry.pos))}`,
			);
			nextBookmark = Math.max(nextBookmark, 100000001 + entry.pos);
		}
	}
	const tables = contentsOf(tr.doc);
	const table = tables[index];
	const entries = entriesOf(tr.doc, looks, table.code, tables)!;
	const $from = tr.doc.resolve(table.from);
	const $to = tr.doc.resolve(table.to);
	if (!$from.sameParent($to)) {
		return false;
	}
	const pprByLevel = new Map<number, string>();
	const pageByAnchor = new Map<string, string>();
	const codePoints: Node[] = [];
	let lastParagraph: Node | undefined;
	let inCode = true;
	tr.doc.nodesBetween(table.from, table.to, node => {
		if (node.type.name !== 'para') {
			return true;
		}
		const look = looks.para(node.attrs.ppr as string);
		const level = +(/^toc (\d)$/i.exec(looks.styles[look.style ?? '']?.name ?? '')?.[1] ?? 0);
		if (level && !pprByLevel.has(level)) {
			pprByLevel.set(level, node.attrs.ppr as string);
		}
		for (const field of fieldsIn(node)) {
			if (verb(field.code) === 'PAGEREF') {
				pageByAnchor.set(field.code.split(/\s+/)[1], node.textBetween(field.a, field.b));
			}
		}
		node.forEach(child => {
			if (inCode && child.type.name === 'point') {
				codePoints.push(child);
				inCode = !/w:fldCharType="separate"/.test(child.attrs.xml as string);
			}
		});
		lastParagraph = node;
		return false;
	});
	const isStale = entries.some(entry => !pageByAnchor.get(entry.anchor!));
	const firstLinkId = (1 + table.from) * 1000;
	const codeStart = codePoints.map(point =>
		/"begin"/.test(point.attrs.xml as string)
			? nodes.point.create(
					{ ...point.attrs, xml: `<w:fldChar w:fldCharType="begin"${isStale ? ' w:dirty="true"' : ''}/>` },
					null,
					point.marks,
				)
			: point,
	);
	const lines = entries.map((entry, index) => {
		const style = looks.named(`toc ${entry.level}`);
		const tabs = looks.para(style ? val('pStyle', style.id) : '').tabs ?? [];
		const ppr =
			pprByLevel.get(entry.level) ??
			patch(
				style ? val('pStyle', style.id) : '',
				tabs.some(tab => tab.kind === 'right')
					? {}
					: {
							tabs: `<w:tabs>${entry.label ? `<w:tab w:val="left" w:pos="${Math.round(((looks.para(style ? val('pStyle', style.id) : '').left ?? 0) + 8 + entry.label.length * 7) * 20)}"/>` : ''}<w:tab w:val="right" w:leader="dot" w:pos="${Math.round(width * 20)}"/></w:tabs>`,
						},
				'p',
			);
		const link = [marks.hold.create({ id: firstLinkId + index, kind: 'link', href: `#${entry.anchor}` })];
		return nodes.para.create({ ppr }, [
			...(index ? [] : codeStart),
			...[
				schema.text(`${entry.label ? `${entry.label}\t` : ''}${entry.text}\t`),
				...newField(schema, `PAGEREF ${entry.anchor} \\h`, pageByAnchor.get(entry.anchor!) ?? ''),
			].map(node => node.mark(link)),
		]);
	});
	const end = nodes.point.create({ xml: '<w:fldChar w:fldCharType="end"/>', whole: false });
	tr.replaceWith(table.from, table.to, [
		...lines,
		lastParagraph && !textIn(lastParagraph).trim() && lastParagraph.childCount < 3
			? nodes.para.create({ ppr: lastParagraph.attrs.ppr }, end)
			: nodes.para.create(null, end),
	]);
	return true;
}
/** Puts the numbers of the pages into a table of contents; whether one of them changed. */
export function pagesOf(tr: Transform, index: number, pageAt: (pos: number) => string): boolean {
	const table = contentsOf(tr.doc)[index];
	const posByName = new Map(bookmarks(tr.doc, true).map(bookmark => [bookmark.name, bookmark.from]));
	const changes: [number, number, string, Node['marks']][] = [];
	if (!table) {
		return false;
	}
	tr.doc.nodesBetween(table.from, table.to, (node, pos) => {
		if (node.type.name === 'para') {
			for (const field of fieldsIn(node)) {
				const target = verb(field.code) === 'PAGEREF' ? posByName.get(field.code.split(/\s+/)[1]) : undefined;
				const number = target === undefined ? undefined : pageAt(target);
				if (number !== undefined && number !== node.textBetween(field.a, field.b)) {
					changes.push([pos + 1 + field.a, pos + 1 + field.b, number, node.nodeAt(field.a)?.marks ?? []]);
				}
			}
			node.forEach((child, offset) => {
				if (/w:dirty=/.test((child.attrs.xml as string) ?? '')) {
					changes.push([pos + 1 + offset, -1, '', []]);
				}
			});
		}
		return node.type.name !== 'para';
	});
	for (const [from, to, number, marks] of changes.reverse()) {
		if (to < 0) {
			tr.setNodeAttribute(from, 'xml', (tr.doc.nodeAt(from)!.attrs.xml as string).replace(/\s*w:dirty="\w+"/, ''));
		} else {
			tr.replaceWith(from, to, tr.doc.type.schema.text(number, marks));
		}
	}
	return changes.some(change => change[1] >= 0);
}
/** Makes a table of contents before the block at `pos`; nothing if there is nothing to list. `code` as in Word, such as `TOC \\o "1-3" \\h \\z \\u`. */
export function addContents(tr: Transform, pos: number, looks: Looks, code: string, title: string, width: number): boolean {
	const tables = contentsOf(tr.doc);
	if (!entriesOf(tr.doc, looks, code, tables)?.length) {
		return false;
	}
	const { nodes } = tr.doc.type.schema;
	const [begin, instr, separate, end] = newField(tr.doc.type.schema, code, '');
	const isMain = !/\\c\s/.test(code);
	tr.insert(
		pos,
		nodes.wrap.create(
			isMain
				? {
						open: '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>',
						close: '</w:sdtContent></w:sdt>',
					}
				: { open: '<w:sdt><w:sdtPr/><w:sdtContent>', close: '</w:sdtContent></w:sdt>' },
			[
				...(title ? [nodes.para.create({ ppr: styleProperty(looks, 'TOC Heading') }, tr.doc.type.schema.text(title))] : []),
				nodes.para.create(null, [begin, instr, separate, end]),
			],
		),
	);
	return refreshContents(tr, looks, tables.filter(table => table.from < pos).length, width);
}

/** The word and the switches of a field that counts, such as `SEQ Figure \\* ARABIC`. */
const captionOf = (code: string): { word: string; format: string; from?: number; again: boolean } | undefined => {
	const match = /^SEQ\s+(?:"([^"]+)"|(\S+))/i.exec(code);
	return match
		? {
				word: match[1] ?? match[2],
				format:
					(
						{ ROMAN: 'upperRoman', roman: 'lowerRoman', ALPHABETIC: 'upperLetter', alphabetic: 'lowerLetter' } as Record<
							string,
							string
						>
					)[/\\\*\s*(\w+)/.exec(code)?.[1] ?? ''] ?? 'decimal',
				from: /\\r\s*(\d+)/.test(code) ? +/\\r\s*(\d+)/.exec(code)![1] : undefined,
				again: /\\c\b/.test(code),
			}
		: undefined;
};
/** The words that captions here begin with. */
export function captionWords(doc: Node): string[] {
	const labels = new Set<string>();
	doc.descendants(node => {
		if (node.type.name === 'para') {
			for (const field of fieldsIn(node)) {
				const caption = captionOf(field.code);
				if (caption) {
					labels.add(caption.word);
				}
			}
		}
		return node.type.name !== 'store' && node.type.name !== 'para' && !node.isAtom;
	});
	return [...labels];
}
/** Counts all captions again. */
export function recountCaptions(tr: Transform): void {
	const counters = new Map<string, number>();
	const changes: [number, number, string, Node['marks']][] = [];
	tr.doc.descendants((node, pos) => {
		if (node.type.name !== 'para') {
			return node.type.name !== 'store' && !node.isAtom;
		}
		for (const field of fieldsIn(node)) {
			const caption = captionOf(field.code);
			if (!caption || /\\h\b/.test(field.code)) {
				continue;
			}
			const number = caption.from ?? (counters.get(caption.word) ?? 0) + (caption.again ? 0 : 1);
			const numberText = formatNumber(number, caption.format);
			counters.set(caption.word, number);
			if (node.textBetween(field.a, field.b) !== numberText) {
				changes.push([pos + 1 + field.a, pos + 1 + field.b, numberText, node.nodeAt(field.a)?.marks ?? []]);
			}
		}
		return false;
	});
	for (const [from, to, numberText, marks] of changes.reverse()) {
		tr.replaceWith(
			from,
			to,
			tr.doc.type.schema.text(
				numberText,
				marks.filter(mark => mark.type.name === 'run' || mark.attrs.kind !== 'field' || from !== to),
			),
		);
	}
}
/** A counted caption as a paragraph at `pos`, between two blocks; one above its table stays with it. */
export function addCaption(tr: Transform, pos: number, looks: Looks, label: string, text: string, isAbove: boolean): void {
	const { schema } = tr.doc.type;
	tr.insert(
		pos,
		schema.nodes.para.create({ ppr: patch(styleProperty(looks, 'caption'), isAbove ? { keepNext: val('keepNext') } : {}, 'p') }, [
			schema.text(`${label} `),
			...newField(schema, `SEQ ${/\s/.test(label) ? `"${label}"` : label} \\* ARABIC`, '1'),
			...(text ? [schema.text(` ${text}`)] : []),
		]),
	);
	recountCaptions(tr);
}

export const equation = (schema: Node['type']['schema'], text: string): Node =>
	schema.nodes.bit.create({ xml: typedMath(text), whole: true, kind: 'math', text });
