import { Fragment, Mark, Node, Schema } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { attrs, highlightName, parsedProperties, Line, Looks, paraLook, patch, RunLook, Tab, val } from './looks';
import { storeOf } from './schema';
import type { Paper } from './section';

/** What an edit asks of letters; null takes the setting away, so the style decides. */
export type LetterChange = {
	bold?: boolean;
	italic?: boolean;
	under?: boolean;
	strike?: boolean;
	color?: string | null;
	back?: string | null;
	size?: number | null;
	font?: string | null;
	raise?: 'super' | 'sub' | null;
	caps?: boolean;
	small?: boolean;
	/** Space between letters and height above the line, in points. */ space?: number | null;
	rise?: number | null;
	/** The kind of underline. */ line?: string | null;
	clear?: boolean;
};
const rprOf = (marks: readonly Mark[]): string => (marks.find(mark => mark.type.name === 'run')?.attrs.rpr as string | undefined) ?? '';
export { rprOf };

/** The properties of letters with a change; `base` is how they look without settings of their own. */
export function changeLetters(rpr: string, change: LetterChange, base: RunLook): string {
	const changes: Record<string, string | null> = {};
	const setFlag = (name: string, value: boolean | undefined, inherited: boolean | undefined, companion?: string) => {
		if (value === undefined) {
			return;
		}
		const xml = value === !!inherited ? null : value ? val(name) : val(name, 0);
		changes[name] = xml;
		if (companion) {
			changes[companion] = xml && xml.replace(`w:${name}`, `w:${companion}`);
		}
	};
	if (change.clear) {
		rpr = patch(
			'',
			Object.fromEntries(
				parsedProperties(rpr)
					.children.filter(child => /^w:(rStyle|lang|noProof|rtl|cs|ins|del|rPrChange|moveFrom|moveTo)$/.test(child.name))
					.map(child => [child.name.slice(2), child.source.slice(child.start, child.end)]),
			),
			'r',
		);
	}
	setFlag('b', change.bold, base.bold, 'bCs');
	setFlag('i', change.italic, base.italic, 'iCs');
	setFlag('strike', change.strike, base.strike);
	setFlag('caps', change.caps, base.caps);
	setFlag('smallCaps', change.small, base.small);
	if (change.line !== undefined) {
		changes.u = change.line ? val('u', change.line) : null;
	}
	if (change.space !== undefined) {
		changes.spacing = change.space ? val('spacing', Math.round(change.space * 20)) : null;
	}
	if (change.rise !== undefined) {
		changes.position = change.rise ? val('position', Math.round(change.rise * 2)) : null;
	}
	if (change.strike !== undefined) {
		changes.dstrike = null;
	}
	if (change.under !== undefined) {
		const isUnderlined = !!base.under && base.under !== 'none';
		changes.u = change.under === isUnderlined ? null : val('u', change.under ? 'single' : 'none');
	}
	if (change.color !== undefined) {
		changes.color = change.color === null ? null : val('color', change.color.slice(1).toUpperCase());
	}
	if (change.back !== undefined) {
		const name = change.back && highlightName(change.back);
		changes.highlight = name ? val('highlight', name) : null;
		changes.shd = change.back && !name ? `<w:shd w:val="clear" w:color="auto" w:fill="${change.back.slice(1).toUpperCase()}"/>` : null;
	}
	if (change.size !== undefined) {
		const halfPoints = change.size && Math.max(1, Math.min(1638, Math.round(change.size * 2)));
		changes.sz = halfPoints ? val('sz', halfPoints) : null;
		changes.szCs = halfPoints ? val('szCs', halfPoints) : null;
	}
	if (change.font !== undefined) {
		changes.rFonts = change.font
			? attrs(rpr, 'rFonts', {
					ascii: change.font,
					hAnsi: change.font,
					eastAsia: change.font,
					asciiTheme: undefined,
					hAnsiTheme: undefined,
					eastAsiaTheme: undefined,
				})
			: null;
	}
	if (change.raise !== undefined) {
		changes.vertAlign = change.raise ? val('vertAlign', change.raise === 'super' ? 'superscript' : 'subscript') : null;
	}
	return patch(rpr, changes, 'r');
}
/** How letters of this paragraph look without settings of their own. */
const styleLook = (looks: Looks, ppr: string, rpr: string): RunLook =>
	looks.full(
		ppr,
		patch(
			rpr,
			Object.fromEntries(['b', 'bCs', 'i', 'iCs', 'strike', 'dstrike', 'u', 'caps', 'smallCaps'].map(name => [name, null])),
			'r',
		),
	);
export function runMark(schema: Schema, marks: readonly Mark[], rpr: string): Mark[] {
	const others = marks.filter(mark => mark.type.name !== 'run');
	return rpr ? [...schema.marks.run.create({ rpr }).addToSet(others)] : [...others];
}
export function markLetters(marks: readonly Mark[], schema: Schema, ppr: string, looks: Looks, change: LetterChange): Mark[] {
	const rpr = rprOf(marks);
	return runMark(schema, marks, changeLetters(rpr, change, styleLook(looks, ppr, rpr)));
}

export function setLetters(tr: Transform, from: number, to: number, looks: Looks, change: LetterChange): void {
	const { schema } = tr.doc.type;
	const pending: [number, number, string][] = [];
	tr.doc.nodesBetween(from, to, (node, pos, parent) => {
		if (!node.isInline || node.type.name === 'point' || node.attrs.whole) {
			return true;
		}
		const rpr = rprOf(node.marks);
		const ppr = parent!.attrs.ppr as string;
		const next = changeLetters(rpr, change, styleLook(looks, ppr, rpr));
		if (next !== rpr) {
			const start = Math.max(from, pos);
			const end = Math.min(to, pos + node.nodeSize);
			const last = pending[pending.length - 1];
			if (last && last[1] === start && last[2] === next) {
				last[1] = end;
			} else {
				pending.push([start, end, next]);
			}
		}
		return false;
	});
	for (const [start, end, rpr] of pending) {
		if (rpr) {
			tr.addMark(start, end, schema.marks.run.create({ rpr }));
		} else {
			tr.removeMark(start, end, schema.marks.run);
		}
	}
}
/** Changes the properties of every paragraph a range touches. */
export function setParas(tr: Transform, from: number, to: number, change: (ppr: string, node: Node) => string): void {
	const pending: [number, string, Node][] = [];
	tr.doc.nodesBetween(from, to, (node, pos) => {
		if (node.type.name !== 'para') {
			return !node.isAtom;
		}
		const next = change(node.attrs.ppr as string, node);
		if (next !== node.attrs.ppr) {
			pending.push([pos, next, node]);
		}
		return false;
	});
	for (const [pos, ppr] of pending) {
		tr.setNodeAttribute(pos, 'ppr', ppr);
	}
}

export interface ParagraphChange {
	align?: string;
	before?: number;
	after?: number;
	line?: number;
	/** Lines of this height in points, or of no less. */ exact?: number;
	least?: number;
	left?: number;
	right?: number;
	first?: number;
	style?: string;
	stay?: boolean;
	whole?: boolean;
	newPage?: boolean;
	widow?: boolean;
	snug?: boolean;
	back?: string | null;
	tabs?: Tab[];
	/** Lines around it; null: none. */ box?: Partial<Record<'top' | 'left' | 'bottom' | 'right' | 'between', Line | null>> | null;
}
export const lineXml = (name: string, line: Line | null): string =>
	line
		? `<w:${name} w:val="${line.style}" w:sz="${Math.max(2, Math.round(line.width * 8))}" w:space="${line.space ?? 0}" w:color="${line.color ? line.color.slice(1).toUpperCase() : 'auto'}"/>`
		: `<w:${name} w:val="nil"/>`;
export const shadeXml = (color: string | null): string | null =>
	color ? `<w:shd w:val="clear" w:color="auto" w:fill="${color.slice(1).toUpperCase()}"/>` : null;
/** A paragraph's properties with a change; a style takes the letters and lists of the old style with it. */
export function changeParagraph(ppr: string, change: ParagraphChange, looks: Looks): string {
	const changes: Record<string, string | null> = {};
	if (change.style !== undefined) {
		changes.pStyle = change.style === looks.sheet.normal ? null : val('pStyle', change.style);
		const current = paraLook(parsedProperties(ppr));
		if (looks.chain(change.style).some(style => style.p.outline !== undefined || style.p.num) && current.num) {
			changes.numPr = null;
		}
	}
	if (change.align) {
		changes.jc = val('jc', change.align === 'justify' ? 'both' : change.align);
	}
	if (
		change.before !== undefined ||
		change.after !== undefined ||
		change.line !== undefined ||
		change.exact !== undefined ||
		change.least !== undefined
	) {
		const spacing: Record<string, string | number | undefined> = {};
		if (change.before !== undefined) {
			spacing.before = Math.round(change.before * 20);
			spacing.beforeAutospacing = undefined;
			spacing.beforeLines = undefined;
		}
		if (change.after !== undefined) {
			spacing.after = Math.round(change.after * 20);
			spacing.afterAutospacing = undefined;
			spacing.afterLines = undefined;
		}
		if (change.line !== undefined) {
			spacing.line = Math.round(change.line * 240);
			spacing.lineRule = 'auto';
		}
		if (change.exact || change.least) {
			spacing.line = Math.round((change.exact || change.least)! * 20);
			spacing.lineRule = change.exact ? 'exact' : 'atLeast';
		}
		changes.spacing = attrs(ppr, 'spacing', spacing);
	}
	if (change.left !== undefined || change.right !== undefined || change.first !== undefined) {
		changes.ind = attrs(ppr, 'ind', {
			...(change.left !== undefined
				? { left: Math.round(change.left * 20), start: undefined, leftChars: undefined, startChars: undefined }
				: {}),
			...(change.right !== undefined
				? { right: Math.round(change.right * 20), end: undefined, rightChars: undefined, endChars: undefined }
				: {}),
			...(change.first !== undefined
				? {
						firstLine: change.first >= 0 ? Math.round(change.first * 20) : undefined,
						hanging: change.first < 0 ? Math.round(-change.first * 20) : undefined,
						firstLineChars: undefined,
						hangingChars: undefined,
					}
				: {}),
		});
	}
	const base = looks.para(
		patch(ppr, { keepNext: null, keepLines: null, pageBreakBefore: null, widowControl: null, contextualSpacing: null }, 'p'),
	);
	for (const [key, name] of [
		['stay', 'keepNext'],
		['whole', 'keepLines'],
		['newPage', 'pageBreakBefore'],
		['widow', 'widowControl'],
		['snug', 'contextualSpacing'],
	] as const) {
		const value = change[key];
		if (value !== undefined) {
			changes[name] = value === (base[key] ?? key === 'widow') ? null : value ? val(name) : val(name, 0);
		}
	}
	if (change.back !== undefined) {
		changes.shd = shadeXml(change.back);
	}
	if (change.tabs) {
		const tabs = looks.para(patch(ppr, { tabs: null }, 'p')).tabs ?? [];
		const cleared = tabs.filter(tab => !change.tabs!.some(kept => kept.at === tab.at));
		changes.tabs =
			change.tabs.length || cleared.length
				? `<w:tabs>${[...cleared.map(tab => ({ ...tab, kind: 'clear', lead: undefined })), ...change.tabs]
						.sort((first, second) => first.at - second.at)
						.map(
							tab =>
								`<w:tab w:val="${tab.kind}"${tab.lead ? ` w:leader="${tab.lead}"` : ''} w:pos="${Math.round(tab.at * 20)}"/>`,
						)
						.join('')}</w:tabs>`
				: null;
	}
	if (change.box !== undefined) {
		const current = paraLook(parsedProperties(ppr));
		const lines: Record<string, Line | null | undefined> = change.box
			? {
					top: current.top,
					left: current.leftLine,
					bottom: current.bottom,
					right: current.rightLine,
					between: current.between,
					...change.box,
				}
			: {};
		const sides = (['top', 'left', 'bottom', 'right', 'between'] as const).filter(side => lines[side]);
		changes.pBdr = sides.length ? `<w:pBdr>${sides.map(side => lineXml(side, lines[side]!)).join('')}</w:pBdr>` : null;
	}
	return patch(ppr, changes, 'p');
}
const numPr = (id: number, level: number): string => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
export const listKind = (looks: Looks, ppr: string): 'bullet' | 'number' | undefined => {
	const list = looks.para(ppr).num;
	const levelLook = list && looks.level(list.id, list.level);
	return levelLook && (levelLook.format === 'bullet' ? 'bullet' : 'number');
};
/** The number for a new list: even ones have bullets, odd ones count. */
export function newList(doc: Node, looks: Looks, kind: 'bullet' | 'number', taken: number[] = []): number {
	let highest = Math.max(looks.sheet.ownLists - 1, ...Object.keys((storeOf(doc).attrs.lists as object | undefined) ?? {}).map(Number));
	doc.descendants(node => {
		if (node.type.name !== 'para') {
			return !node.isAtom;
		}
		const id = node.attrs.ppr ? paraLook(parsedProperties(node.attrs.ppr as string)).num?.id : undefined;
		if (id !== undefined && id > highest) {
			highest = id;
		}
		return false;
	});
	highest = Math.max(highest, ...taken) + 1;
	return (highest - looks.sheet.ownLists) % 2 === (kind === 'number' ? 1 : 0) ? highest : highest + 1;
}
export function inList(ppr: string, id: number, level: number): string {
	const hasSpacing = parsedProperties(ppr).children.some(child => child.name === 'w:contextualSpacing');
	return patch(ppr, { numPr: numPr(id, level), ind: null, ...(hasSpacing ? {} : { contextualSpacing: val('contextualSpacing') }) }, 'p');
}
export function outOfList(ppr: string, looks: Looks): string {
	const without = patch(ppr, { numPr: null, contextualSpacing: null }, 'p');
	return looks.para(without).num ? patch(without, { numPr: numPr(0, 0) }, 'p') : without;
}
/** Puts the paragraphs of a range into a list or takes them out of one; a list right above or below goes on. */
export function setList(
	tr: Transform,
	from: number,
	to: number,
	looks: Looks,
	kind: 'bullet' | 'number' | null,
	level?: number,
	/** The whole document, when `tr` is of a header or a note. */ whole: Node = tr.doc,
): void {
	if (!kind) {
		setParas(tr, from, to, ppr => outOfList(ppr, looks));
		return;
	}
	let neighbour: number | undefined;
	const $from = tr.doc.resolve(from);
	const $to = tr.doc.resolve(to);
	const depth = Math.min($from.sharedDepth(to), $from.depth - 1);
	const parent = $from.node(depth);
	for (const node of [parent.maybeChild($from.index(depth) - 1), parent.maybeChild($to.index(depth) + 1)]) {
		if (neighbour === undefined && node?.type.name === 'para' && listKind(looks, node.attrs.ppr as string) === kind) {
			neighbour = looks.para(node.attrs.ppr as string).num!.id;
		}
	}
	const listId = neighbour ?? newList(whole, looks, kind);
	setParas(tr, from, to, ppr => {
		const current = looks.para(ppr).num;
		return inList(ppr, listId, level ?? current?.level ?? 0);
	});
}
/** One step in or out: the level of a list, or the space at the left. */
export function indentStep(ppr: string, looks: Looks, direction: 1 | -1): string {
	const look = looks.para(ppr);
	if (look.num) {
		const level = Math.max(0, Math.min(8, look.num.level + direction));
		if (level === look.num.level) {
			return ppr;
		}
		const levelCount = looks.sheet.lists[look.num.id]?.levels.length;
		/* a list with one level only: deeper ones come from a list of our own */ return patch(
			ppr,
			{
				numPr: numPr(
					levelCount && level >= levelCount ? looks.sheet.ownLists + (listKind(looks, ppr) === 'number' ? 1 : 0) : look.num.id,
					level,
				),
				ind: null,
			},
			'p',
		);
	}
	return changeParagraph(ppr, { left: Math.max(0, (look.left ?? 0) + direction * 36) }, looks);
}

const gridProperties = (looks: Looks): string => {
	const style = Object.values(looks.sheet.styles).find(candidate => candidate.type === 'table' && /^table grid$/i.test(candidate.name));
	return `${style ? `<w:tblStyle w:val="${style.id}"/>` : ''}<w:tblW w:w="0" w:type="auto"/>${style ? '' : `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('')}</w:tblBorders>`}`;
};
export function makeTable(
	schema: Schema,
	looks: Looks,
	paper: Paper,
	rows: number,
	cols: number,
	fill?: (r: number, c: number) => Node[],
): Node {
	const width = Math.max(24, Math.floor(((paper.w - paper.left - paper.right) * 4) / 3 / cols));
	const { table, row, cell, para } = schema.nodes;
	const ppr = '<w:spacing w:after="0"/>';
	return table.create(
		{ tblpr: gridProperties(looks) },
		Array.from({ length: rows }, (_, rowIndex) =>
			row.create(
				null,
				Array.from({ length: cols }, (_, colIndex) =>
					cell.create({ colwidth: [width] }, para.create({ ppr }, fill?.(rowIndex, colIndex))),
				),
			),
		),
	);
}
/** A piece to put in again: what may be in a document only once and is there already (`isThere`) is left out. */
export function copyOf(fragment: Fragment, isThere: (xml: string) => boolean): Fragment {
	const nodes: Node[] = [];
	fragment.forEach(node => {
		const isUnique =
			(node.type.name === 'point' && !/fldChar|instrText/i.test(node.attrs.xml as string)) ||
			/^(comment|footnote|endnote)$/.test(node.attrs.kind as string);
		if (isUnique && isThere(node.attrs.xml as string)) {
			return;
		}
		const oldAttrs = node.attrs;
		const newAttrs =
			'src' in oldAttrs
				? {
						...oldAttrs,
						src: -1,
						...(node.type.name === 'para' && /<w:sectPr/.test(oldAttrs.ppr as string)
							? { ppr: patch(oldAttrs.ppr as string, { sectPr: null }, 'p') }
							: {}),
					}
				: oldAttrs;
		nodes.push(node.isText ? node : node.type.create(newAttrs, copyOf(node.content, isThere), node.marks));
	});
	return Fragment.fromArray(nodes);
}
/** Letters taken out by a tracked change: in the file still, but no part of what people read. */
export const isGone = (node: Node): boolean => node.marks.some(mark => mark.attrs.kind === 'del');
/** Text of a document as people read it. */
export function textIn(node: Node, from = 0, to = node.content.size): string {
	let text = '';
	let first = true;
	node.nodesBetween(from, to, (child, pos) => {
		const type = child.type.name;
		if (type === 'store') {
			return false;
		}
		if (child.isBlock && (child.isTextblock || type === 'other')) {
			if (!first) {
				text += '\n';
			}
			first = false;
		}
		if (!child.isLeaf || isGone(child)) {
			return true;
		}
		text += child.isText
			? child.text!.slice(Math.max(0, from - pos), to - pos)
			: type === 'br'
				? '\n'
				: type === 'pic'
					? '\ufffc'
					: (child.type.spec.leafText?.(child) ?? '');
		return false;
	});
	return text;
}

/** What a hit must be besides its text: a whole word, or letters that look like this. */
export interface FindOptions {
	match?: boolean;
	word?: boolean;
	look?: (rpr: string, ppr: string) => boolean;
}
const WORD = /[\p{L}\p{N}_]/u;
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
/** Places where a text is, within paragraphs. Without a text every stretch of letters with that look is one. */
export function findIn(
	doc: Node,
	text: string,
	how: boolean | FindOptions,
	limit = 100000,
	range?: { from: number; to: number },
): { from: number; to: number }[] {
	const options: FindOptions = typeof how === 'object' ? how : { match: how };
	const hits: { from: number; to: number }[] = [];
	const wanted = options.match ? text : text.toLowerCase();
	if (!wanted && !options.look) {
		return hits;
	}
	doc.descendants((node, pos) => {
		if (hits.length >= limit) {
			return false;
		}
		if (node.type.name !== 'para') {
			return !node.isAtom;
		}
		if (range && (pos + node.nodeSize <= range.from || pos >= range.to)) {
			return false;
		}
		const ppr = node.attrs.ppr as string;
		let text = '';
		const positions: number[] = [];
		const looksRight: boolean[] = [];
		node.forEach((child, offset) => {
			if (isGone(child) || child.type.name === 'point') {
				return;
			}
			const isRight = !options.look || options.look(rprOf(child.marks), ppr);
			if (child.isText) {
				for (let index = 0; index < child.text!.length; index++) {
					positions.push(pos + 1 + offset + index);
					looksRight.push(isRight);
				}
				text += child.text;
			} else {
				text += '\ufffc';
				positions.push(pos + 1 + offset);
				looksRight.push(false);
			}
		});
		const addHit = (start: number, length: number) => {
			const hit = { from: positions[start], to: positions[start + length - 1] + 1 };
			if (!range || (hit.from >= range.from && hit.to <= range.to)) {
				hits.push(hit);
			}
		};
		if (!wanted) {
			for (let start = 0; start < text.length && hits.length < limit; start++) {
				if (looksRight[start]) {
					let end = start;
					while (end < text.length && looksRight[end]) {
						end++;
					}
					addHit(start, end - start);
					start = end;
				}
			}
			return false;
		}
		const searched = options.match ? text : text.toLowerCase();
		const isWordEdge = (index: number) =>
			index <= 0 ||
			index >= text.length ||
			!WORD.test(text[index - 1]) ||
			!WORD.test(text[index]) ||
			CJK.test(text[index - 1]) ||
			CJK.test(text[index]);
		if (searched.length !== text.length) {
			return false;
		}
		for (
			let index = searched.indexOf(wanted);
			index >= 0 && hits.length < limit;
			index = searched.indexOf(wanted, index + wanted.length)
		) {
			if (
				(!options.word || (isWordEdge(index) && isWordEdge(index + wanted.length))) &&
				(!options.look || looksRight.slice(index, index + wanted.length).every(Boolean))
			) {
				addHit(index, wanted.length);
			}
		}
		return false;
	});
	return hits;
}
/** Properties of letters that say more than how they look, so they stay with them. */
const KEPT_NAMES = /^w:(lang|noProof|rtl|cs|ins|del|rPrChange|moveFrom|moveTo)$/;
/** Gives a range the letters of another place, and its paragraphs their properties if `ppr` is given. */
export function paint(tr: Transform, from: number, to: number, rpr: string, ppr?: string): void {
	const { schema } = tr.doc.type;
	const propertiesOf = (xml: string, kept: boolean) =>
		Object.fromEntries(
			parsedProperties(xml)
				.children.filter(child => KEPT_NAMES.test(child.name) === kept)
				.map(child => [child.name.slice(2), child.source.slice(child.start, child.end)]),
		);
	const look = propertiesOf(rpr, false);
	const pending: [number, number, string][] = [];
	tr.doc.nodesBetween(from, to, (node, pos) => {
		if (!node.isInline || node.type.name === 'point' || node.attrs.whole) {
			return true;
		}
		pending.push([
			Math.max(from, pos),
			Math.min(to, pos + node.nodeSize),
			patch('', { ...look, ...propertiesOf(rprOf(node.marks), true) }, 'r'),
		]);
		return false;
	});
	for (const [start, end, xml] of pending) {
		if (xml) {
			tr.addMark(start, end, schema.marks.run.create({ rpr: xml }));
		} else {
			tr.removeMark(start, end, schema.marks.run);
		}
	}
	if (ppr !== undefined) {
		setParas(tr, from, to, old => likeOther(old, ppr));
	}
}
/** A paragraph's properties taken from another one; where its section ends stays. */
const likeOther = (old: string, ppr: string): string => {
	const section = parsedProperties(old).children.find(child => child.name === 'w:sectPr');
	return patch(ppr, { sectPr: section ? section.source.slice(section.start, section.end) : null, rPr: null }, 'p');
};
/** Letters and paragraphs as if nothing had been set for them. */
export function plain(tr: Transform, from: number, to: number, looks: Looks, paras: boolean): void {
	setLetters(tr, from, to, looks, { clear: true });
	if (paras) {
		setParas(tr, from, to, old => likeOther(old, ''));
	}
}
export type Case = 'upper' | 'lower' | 'sentence' | 'words' | 'swap';
/** Capital and small letters, as the language writes them. */
export function recase(tr: Transform, from: number, to: number, how: Case, lang: string): void {
	const pending: [number, number, Node][] = [];
	const upper = (letter: string) => letter.toLocaleUpperCase(lang);
	const lower = (letter: string) => letter.toLocaleLowerCase(lang);
	const { schema } = tr.doc.type;
	let first = true;
	let inWord = false;
	tr.doc.nodesBetween(from, to, (node, pos) => {
		if (node.isTextblock) {
			first = true;
			inWord = false;
			return true;
		}
		if (!node.isText || isGone(node)) {
			return true;
		}
		const start = Math.max(from, pos);
		const end = Math.min(to, pos + node.nodeSize);
		const oldText = node.text!.slice(start - pos, end - pos);
		let newText = '';
		for (const letter of oldText) {
			const isLetter = /\p{L}/u.test(letter);
			newText +=
				how === 'upper'
					? upper(letter)
					: how === 'lower'
						? lower(letter)
						: how === 'swap'
							? letter === upper(letter)
								? lower(letter)
								: upper(letter)
							: !isLetter
								? letter
								: (how === 'words' ? !inWord : first)
									? upper(letter)
									: lower(letter);
			if (isLetter) {
				first = false;
			} else if (/[.!?。！？]/.test(letter)) {
				first = true;
			}
			inWord = isLetter || (inWord && /[\p{N}'’\u0300-\u036f]/u.test(letter));
		}
		if (newText !== oldText) {
			pending.push([start, end, schema.text(newText, node.marks)]);
		}
		return false;
	});
	for (const [start, end, node] of pending.reverse()) {
		tr.replaceWith(start, end, node);
	}
}
/** Puts text over a range with the look of its first letter; bookmarks and other places inside the range stay. */
export function putText(tr: Transform, from: number, to: number, text: string): void {
	const { schema } = tr.doc.type;
	const $from = tr.doc.resolve(from);
	const marks = $from.nodeAfter?.isText ? $from.nodeAfter.marks : $from.marks();
	const kept: Node[] = [];
	tr.doc.nodesBetween(from, to, node => {
		if (node.type.name === 'point') {
			kept.push(node);
		}
		return true;
	});
	tr.replaceWith(from, to, Fragment.fromArray([...(text ? [schema.text(text, marks)] : []), ...kept]));
}
/** Where two documents differ: from `from` to `a` in the first, to `b` in the second. */
export function differ(first: Node, second: Node): { from: number; a: number; b: number } | undefined {
	const from = first.content.findDiffStart(second.content);
	if (from === null) {
		return undefined;
	}
	let { a, b } = first.content.findDiffEnd(second.content)!;
	const overlap = from - Math.min(a, b);
	if (overlap > 0) {
		a += overlap;
		b += overlap;
	}
	return { from, a, b };
}
