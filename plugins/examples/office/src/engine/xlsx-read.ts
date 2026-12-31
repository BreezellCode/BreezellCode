import { Book } from './book';
import { spillMarks } from './dynamic';
import { Area, MAX_COLS, parseArea } from './formula';
import { readGuard } from './guard';
import { readRules, readValid } from './marks';
import { isTrue, itemText, pixelsOf, unescapeControls } from './ooxml';
import { readPage } from './page';
import { Filter, Link, Named, newMeta, Note, Prop, Sheet, Table } from './sheet';
import { readFilter } from './sift';
import { colorOf, Styles, themeColors } from './styles';
import type { Thing } from './things';
import { detached } from './values';
import { runsOf } from './rich';
import { readCellPictures } from './xlsx-cell-pictures';
import { CellsReader } from './xlsx-cells';
import { readThings } from './xlsx-drawing';
import { readNotes, readTalks } from './xlsx-notes';
import { dataSpan, scanRows } from './xlsx-rows';
import { readTable } from './xlsx-table';
import { Problem } from '../core/problem';
import { attribute, childNamed, childrenNamed, localName, numberAttribute, parseXml, rawOf, textOf, Xml } from '../core/xml';
import { Package, unescapeXml } from '../core/zip';

type Relations = ReturnType<Package['relations']>;

export function readBook(pkg: Package): Book {
	const book = new Book();
	const main = pkg.mainPart();
	const root = parseXml(pkg.text(main)).children[0];
	const relations = pkg.relations(main);
	if (!root || localName(root) !== 'workbook') {
		throw new Problem('notSheet');
	}
	const partOf = (type: string) => {
		const relation = [...relations.values()].find(r => r.type === type && !r.external && pkg.has(r.target));
		return relation && pkg.find(relation.target)!;
	};
	const marks = spillMarks(pkg);
	const theme = partOf('theme');
	const styles = partOf('styles');
	const strings = partOf('sharedStrings');
	book.styles = new Styles(styles && pkg.text(styles), themeColors(theme && pkg.text(theme)));
	if (strings) {
		readStrings(book, pkg.text(strings));
		book.textsInFile = book.strings.length;
	}
	book.cellPictures = readCellPictures(pkg, relations);
	book.y1904 = isTrue(childNamed(root, 'workbookPr'), 'date1904');
	for (const element of childrenNamed(childNamed(root, 'sheets'), 'sheet')) {
		const relation = relations.get(attribute(element, 'id') ?? '');
		const sheet = book.addSheet(attribute(element, 'name') ?? '?');
		sheet.state = (attribute(element, 'state') as Sheet['state']) ?? 'visible';
		sheet.part = relation && pkg.find(relation.target);
		sheet.other = relation?.type !== 'worksheet' || !sheet.part;
	}
	if (!book.sheets.length) {
		throw new Problem('damaged');
	}
	book.names = childrenNamed(childNamed(root, 'definedNames'), 'definedName').map((element): Named => {
		const sheetIndex = numberAttribute(element, 'localSheetId');
		return {
			name: attribute(element, 'name') ?? '',
			text: textOf(element),
			scope: sheetIndex === undefined ? undefined : book.sheets[sheetIndex]?.id,
			hidden: attribute(element, 'hidden') === '1',
		};
	});
	book.fixed = isTrue(childNamed(root, 'workbookProtection'), 'lockStructure');
	readPeople(book, pkg, relations);
	const tables: Table[] = [];
	for (const sheet of book.sheets) {
		if (!sheet.other) {
			tables.push(...readSheet(book, sheet, pkg, marks));
		}
	}
	book.tables = tables;
	const calculation = childNamed(root, 'calcPr');
	book.circles = isTrue(calculation, 'iterate');
	book.start(isTrue(calculation, 'fullCalcOnLoad'));
	return book;
}
/** The texts cells name by their number. Most are plain, and those are read without making elements of them. */
function readStrings(book: Book, xml: string): void {
	const itemTag = /<((?:[\w.-]+:)?)si(?:\s[^<>]*?)?(\/?)>/g;
	let match: RegExpExecArray | null;
	while ((match = itemTag.exec(xml))) {
		const [, prefix, isEmpty] = match;
		const from = itemTag.lastIndex;
		const to = isEmpty ? from : xml.indexOf(`</${prefix}si`, from);
		if (to < 0) {
			break;
		}
		if (!isEmpty) {
			itemTag.lastIndex = xml.indexOf('>', to) + 1 || xml.length;
		}
		const inner = xml.slice(from, to);
		const plain = /^\s*<(?:[\w.-]+:)?t(?:\s[^>]*)?(?:\/>|>([^<]*)<\/[^>]*>)\s*$/.exec(inner);
		if (plain) {
			book.strings.push(unescapeControls(unescapeXml(plain[1] ?? '')));
			continue;
		}
		const item = parseXml(xml.slice(match.index, itemTag.lastIndex)).children[0];
		book.addText(itemText(item), runsOf(item));
	}
}
/** Who wrote the conversations. */
function readPeople(book: Book, pkg: Package, relations: Relations): void {
	for (const relation of relations.values()) {
		if (relation.type === 'person' && !relation.external && pkg.has(relation.target)) {
			for (const person of childrenNamed(parseXml(pkg.text(relation.target)).children[0], 'person')) {
				book.people.set(attribute(person, 'id') ?? '', attribute(person, 'displayName') ?? '');
			}
		}
	}
}

/** Reads a sheet's part and those that hang on it; gives its tables. */
function readSheet(book: Book, sheet: Sheet, pkg: Package, marks: ReadonlySet<string>): Table[] {
	const xml = pkg.text(sheet.part!);
	const span = dataSpan(xml);
	const root = parseXml(xml.slice(0, span.from) + xml.slice(span.to)).children[0];
	const format = childNamed(root, 'sheetFormatPr');
	sheet.baseH = numberAttribute(format, 'defaultRowHeight') ?? 15;
	sheet.baseW = numberAttribute(format, 'defaultColWidth') ?? (numberAttribute(format, 'baseColWidth') ?? 8) + 5 / 7;
	const cells = new CellsReader(book, sheet, xml, span.prefix, marks);
	scanRows(xml, span.from, span.to, span.prefix, cells);
	cells.finish();
	const colProps = readCols(root);
	const relations = pkg.relations(sheet.part!);
	const links = readLinks(root, relations);
	const { notes, things, fixed, tables, filter } = readPartsOf(book, sheet, pkg, relations, readFilter(childNamed(root, 'autoFilter')));
	const sheetPr = childNamed(root, 'sheetPr');
	const view = childNamed(childNamed(root, 'sheetViews'), 'sheetView');
	const pane = childNamed(view, 'pane');
	const isFrozen = /^frozen/.test(attribute(pane, 'state') ?? '');
	const gridLines = attribute(view, 'showGridLines');
	sheet.fixed = fixed;
	sheet.meta = newMeta({
		valid: readValid(root),
		page: readPage(root),
		tab: colorOf(childNamed(sheetPr, 'tabColor'), book.styles.theme),
		guard: readGuard(root),
		...(gridLines === '0' || gridLines === 'false' ? { hidesLines: true } : {}),
		...(attribute(childNamed(sheetPr, 'outlinePr'), 'summaryBelow') === '0' ? { above: true } : {}),
		usedR: cells.usedR,
		usedC: cells.usedC,
		rowProps: cells.rowProps,
		colProps,
		merges: childrenNamed(childNamed(root, 'mergeCells'), 'mergeCell').flatMap(
			element => parseArea(attribute(element, 'ref') ?? '') ?? [],
		),
		freeze: isFrozen ? { r: numberAttribute(pane, 'ySplit') ?? 0, c: numberAttribute(pane, 'xSplit') ?? 0 } : { r: 0, c: 0 },
		filter,
		notes,
		things,
		links,
		rules: readRules(root, book),
	});
	return tables;
}
function readCols(root: Xml): Map<number, Prop> {
	const colProps = new Map<number, Prop>();
	let left = MAX_COLS; // columns do not overlap: more than all of them is no sheet of Excel's
	for (const element of childrenNamed(childNamed(root, 'cols'), 'col')) {
		const width = numberAttribute(element, 'width');
		const style = numberAttribute(element, 'style') ?? 0;
		const level = numberAttribute(element, 'outlineLevel');
		const prop: Prop = {
			...(width !== undefined ? { size: pixelsOf.col(width) } : {}),
			...(isTrue(element, 'hidden') ? { hidden: true } : {}),
			...(style ? { style } : {}),
			...(level ? { level } : {}),
			...(isTrue(element, 'collapsed') ? { folded: true } : {}),
			tag: detached(rawOf(element)),
		};
		const last = Math.min(MAX_COLS, numberAttribute(element, 'max') ?? 0);
		for (let c = (numberAttribute(element, 'min') ?? 1) - 1; c < last && left > 0; c++, left--) {
			colProps.set(c, prop);
		}
	}
	return colProps;
}
const readLinks = (root: Xml, relations: Relations): Link[] =>
	childrenNamed(childNamed(root, 'hyperlinks'), 'hyperlink').flatMap(element => {
		const area = parseArea(attribute(element, 'ref') ?? '');
		const id = attribute(element, 'r:id') ?? attribute(element, 'id');
		const target = id ? relations.get(id)?.target : undefined;
		const location = attribute(element, 'location');
		const tip = attribute(element, 'tooltip');
		if (!area || !(target || location)) {
			return [];
		}
		const place = location ? `#${location}` : '';
		return [{ area, to: (target ?? '') + place, ...(tip ? { tip } : {}) }];
	});

interface SheetParts {
	notes: Map<string, Note>;
	things: Thing[];
	/** Cells of pivot tables, which rows and columns may not cut. */ fixed: Area[];
	tables: Table[];
	filter?: Filter;
}
/** What the parts that hang on a sheet have. `sheetFilter`: its own filter; when it has none, the first one of a table is taken. */
function readPartsOf(book: Book, sheet: Sheet, pkg: Package, relations: Relations, sheetFilter: Filter | undefined): SheetParts {
	const parts: SheetParts = { notes: new Map(), things: [], fixed: [], tables: [], filter: sheetFilter };
	const own = [...relations.values()].filter(r => !r.external && pkg.has(r.target));
	const addNotes = (notes: ReadonlyMap<string, Note>) => notes.forEach((note, key) => parts.notes.set(key, note));
	for (const { type, target } of own) {
		if (type === 'comments') {
			addNotes(readNotes(pkg.text(target)));
		} else if (type === 'table') {
			const found = readTable(pkg.text(target), pkg.find(target)!, sheet.id);
			if (found) {
				const { table, filter } = found;
				const isSifted = !!parts.filter && !!filter && (filter.by.size > 0 || !!filter.tests?.size || !!filter.kept?.size);
				parts.tables.push(isSifted ? { hasOwnFilter: true, ...table } : table);
				parts.filter ??= filter;
			}
		} else if (type === 'pivotTable') {
			const area = parseArea(attribute(childNamed(parseXml(pkg.text(target)).children[0], 'location'), 'ref') ?? '');
			if (area) {
				parts.fixed.push(area);
			}
		} else if (type === 'drawing') {
			parts.things.push(...readThings(pkg, pkg.find(target)!));
		}
	}
	/* a conversation is in the file as a note too, for older programs */
	for (const { type, target } of own) {
		if (type === 'threadedComment') {
			addNotes(readTalks(pkg.text(target), book.people));
		}
	}
	return parts;
}
