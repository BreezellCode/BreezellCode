import { Node } from 'prosemirror-model';
import {
	attribute,
	isSwitchedOn,
	childNamed,
	childrenNamed,
	localName,
	NO_ELEMENT,
	numberAttribute,
	parseXml,
	descendantAt,
	rawOf,
	walk,
	Xml,
} from '../core/xml';
import { escapeAttr } from '../core/escape';
import { Level, ownLevel, paraLook, pprOf, runLook, Sheet, Style, tableLook } from './looks';
import { storeOf } from './schema';

/** A list made here: levels of its own, or those of another list that begins anew. */
export interface OwnList {
	levels?: Level[];
	like?: number;
	starts?: Record<number, number>;
}

const readStyle = (element: Xml, fonts: Record<string, string>): Style => {
	const id = attribute(element, 'styleId')!;
	const type = attribute(element, 'type') ?? 'paragraph';
	const paragraph = childNamed(element, 'pPr');
	const letters = childNamed(element, 'rPr');
	const style: Style = {
		id,
		name: attribute(childNamed(element, 'name'), 'val') ?? id,
		type,
		based: attribute(childNamed(element, 'basedOn'), 'val'),
		next: attribute(childNamed(element, 'next'), 'val'),
		quick: !!childNamed(element, 'qFormat') && !isSwitchedOn(childNamed(element, 'hidden')),
		p: paragraph ? paraLook(paragraph) : {},
		r: letters ? runLook(letters, fonts) : {},
	};
	if (type === 'paragraph' || type === 'character') {
		style.xml = rawOf(element);
	}
	if (type === 'table') {
		const parts: Record<string, { back?: string; r: Style['r'] }> = {};
		for (const part of childrenNamed(element, 'tblStylePr')) {
			const look = tableLook(childNamed(part, 'tcPr'));
			const partLetters = childNamed(part, 'rPr');
			parts[attribute(part, 'type') ?? ''] = { back: look.back, r: partLetters ? runLook(partLetters, fonts) : {} };
		}
		style.table = { ...tableLook(childNamed(element, 'tblPr')), back: tableLook(childNamed(element, 'tcPr')).back, parts };
	}
	return style;
};
export function readSheet(styles: Xml | undefined, numbering: Xml | undefined, theme: Xml | undefined): Sheet {
	const fonts: Record<string, string> = {};
	const scheme = [...walk(theme ?? NO_ELEMENT)].find(element => localName(element) === 'fontScheme');
	for (const [prefix, name] of [
		['major', 'majorFont'],
		['minor', 'minorFont'],
	]) {
		const font = childNamed(scheme, name);
		const latin = attribute(childNamed(font, 'latin'), 'typeface');
		const eastAsian =
			attribute(childNamed(font, 'ea'), 'typeface') ||
			childrenNamed(font, 'font')
				.map(entry => [attribute(entry, 'script'), attribute(entry, 'typeface')])
				.find(entry => entry[0] === 'Hant' || entry[0] === 'Hans')?.[1];
		for (const script of ['HAnsi', 'Ascii', 'Bidi']) {
			if (latin) {
				fonts[prefix + script] = latin;
			}
		}
		if (eastAsian) {
			fonts[`${prefix}EastAsia`] = eastAsian;
		}
	}
	const colors = Object.fromEntries(
		([...walk(theme ?? NO_ELEMENT)].find(element => localName(element) === 'clrScheme')?.children ?? []).map(element => [
			localName(element),
			`#${(attribute(element.children[0], 'lastClr') ?? attribute(element.children[0], 'val') ?? '000000').toLowerCase()}`,
		]),
	);
	const defaults = childNamed(styles, 'docDefaults');
	const letterDefaults = descendantAt(defaults, 'rPrDefault', 'rPr');
	const paragraphDefaults = descendantAt(defaults, 'pPrDefault', 'pPr');
	const sheet: Sheet = {
		p: paragraphDefaults ? paraLook(paragraphDefaults) : {},
		r: { size: 10, ...(letterDefaults ? runLook(letterDefaults, fonts) : {}) },
		styles: {},
		lists: {},
		ownLists: 2,
		fonts,
		colors,
	};
	for (const element of childrenNamed(styles, 'style')) {
		const id = attribute(element, 'styleId');
		if (!id) {
			continue;
		}
		const style = readStyle(element, fonts);
		sheet.styles[id] = style;
		if (style.type === 'paragraph' && /^(1|true|on)$/.test(attribute(element, 'default') ?? '')) {
			sheet.normal = id;
		}
	}
	const abstractLists = new Map<string, Xml>(
		childrenNamed(numbering, 'abstractNum').map(element => [attribute(element, 'abstractNumId') ?? '', element]),
	);
	const readLevel = (element: Xml): Level => {
		const paragraph = childNamed(element, 'pPr');
		const letters = childNamed(element, 'rPr');
		const restart = numberAttribute(childNamed(element, 'lvlRestart'), 'val');
		return {
			format: attribute(childNamed(element, 'numFmt'), 'val') ?? 'decimal',
			text: attribute(childNamed(element, 'lvlText'), 'val') ?? '',
			start: numberAttribute(childNamed(element, 'start'), 'val') ?? 1,
			p: paragraph ? paraLook(paragraph) : {},
			r: letters ? runLook(letters, fonts) : {},
			tail: attribute(childNamed(element, 'suff'), 'val') ?? 'tab',
			...(restart !== undefined ? { restart } : {}),
			...(isSwitchedOn(childNamed(element, 'isLgl')) ? { plain: true } : {}),
		};
	};
	let highest = 0;
	const listElements = childrenNamed(numbering, 'num');
	const abstractListOf = (id: string | undefined, depth = 0): Xml | undefined => {
		const abstractList = abstractLists.get(id ?? '');
		const linkedStyle = attribute(childNamed(abstractList, 'numStyleLink'), 'val');
		if (!linkedStyle || depth > 5) {
			return abstractList;
		}
		const listId = sheet.styles[linkedStyle]?.p.num?.id;
		const linkedList = listElements.find(candidate => numberAttribute(candidate, 'numId') === listId);
		return linkedList ? abstractListOf(attribute(childNamed(linkedList, 'abstractNumId'), 'val'), depth + 1) : abstractList;
	};
	for (const element of listElements) {
		const id = numberAttribute(element, 'numId') ?? 0;
		const abstractId = attribute(childNamed(element, 'abstractNumId'), 'val');
		const levels = childrenNamed(abstractListOf(abstractId), 'lvl').map(readLevel);
		const starts: Record<number, number> = {};
		for (const override of childrenNamed(element, 'lvlOverride')) {
			const index = numberAttribute(override, 'ilvl') ?? 0;
			const start = numberAttribute(childNamed(override, 'startOverride'), 'val');
			const replacement = childNamed(override, 'lvl');
			if (replacement) {
				levels[index] = readLevel(replacement);
			}
			if (start !== undefined) {
				starts[index] = start;
			}
		}
		highest = Math.max(highest, id);
		if (levels.length) {
			sheet.lists[id] = { levels, key: `a${abstractId}`, ...(Object.keys(starts).length ? { starts } : {}) };
		}
	}
	sheet.ownLists = (Math.floor(highest / 2) + 1) * 2;
	return sheet;
}

/** The file's styles and lists with what was made or changed here. */
export function sheetWith(sheet: Sheet, doc: Node): Sheet {
	const { styles, lists } = storeOf(doc).attrs as { styles: Record<string, string>; lists: Record<number, OwnList> };
	if (!Object.keys(styles).length && !Object.keys(lists).length) {
		return sheet;
	}
	const result: Sheet = { ...sheet, styles: { ...sheet.styles }, lists: { ...sheet.lists } };
	for (const [id, xml] of Object.entries(styles)) {
		result.styles[id] = readStyle(parseXml(xml).children[0], sheet.fonts);
		if (id === sheet.normal) {
			result.normal = id;
		}
	}
	for (const [key, list] of Object.entries(lists)) {
		const id = +key;
		const basedOn = list.like === undefined ? undefined : result.lists[list.like];
		result.lists[id] = {
			levels: list.levels ?? basedOn?.levels ?? Array.from({ length: 9 }, (_, index) => ownLevel(list.like! - sheet.ownLists, index)),
			key: list.like === undefined ? `own${id}` : (basedOn?.key ?? `own${list.like}`),
			...(list.starts ? { starts: list.starts } : {}),
		};
	}
	return result;
}

export const levelXml = (level: Level, index: number): string =>
	`<w:lvl w:ilvl="${index}"><w:start w:val="${level.start}"/><w:numFmt w:val="${level.format}"/>${level.plain ? '<w:isLgl/>' : ''}${level.tail !== 'tab' ? `<w:suff w:val="${level.tail}"/>` : ''}<w:lvlText w:val="${escapeAttr(level.text)}"/><w:lvlJc w:val="left"/><w:pPr>${pprOf({ left: level.p.left, first: level.p.first })}</w:pPr>${level.r.font ? `<w:rPr><w:rFonts w:ascii="${escapeAttr(level.r.font)}" w:hAnsi="${escapeAttr(level.r.font)}" w:hint="default"/></w:rPr>` : ''}</w:lvl>`;
