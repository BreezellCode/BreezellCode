import { escapeAttr, escapeText, unescapeXml } from '../core/escape';
import { Problem } from '../core/problem';
import { childNamed, childrenNamed, localName, textOf, walk, Xml } from '../core/xml';
import { Flow, formField } from './docx-flow';
import { DocxOut, NoteKind } from './docx-out';
import { XmlAttributes, propsXml, Props } from './docx-props';
import { Cell } from './docx-table';
import { Place } from './drawing-layer';
import { Bookmarks } from './odt-bookmarks';
import { Drawings, placeOf } from './odt-drawings';
import { datePattern, FIELD_CODES, indexedWords } from './odt-fields';
import { OdtFile } from './odt-file';
import { Pages } from './odt-pages';
import { ListStyle, StyleLook, Styles } from './odt-styles';
import { cellPropsOf, edgesOf, partsOf, rowPropsOf } from './odt-tables';
import { Attributes, attributesOf, countOf, isOn, merged, NO_ATTRIBUTES, rounded, toggle, twipsOf } from './odt-values';

/** Text of LibreOffice and OpenOffice (OpenDocument, packed or as one plain file), as docx. */
export function fromOdt(bytes: Buffer): Buffer {
	try {
		return new Odt(bytes).convert();
	} catch (error) {
		throw error instanceof Problem ? error : new Problem('damaged');
	}
}

/** Switches that a style of letters turns around when the paragraph's style has them on. */
const TOGGLES = ['b', 'i', 'caps', 'smallCaps', 'strike', 'dstrike', 'vanish', 'emboss', 'imprint', 'outline', 'shadow'];
/** Elements with words that are not part of the text. */
const SILENT_ELEMENTS = new Set([
	'number',
	'tracked-changes',
	'sequence-decls',
	'variable-decls',
	'user-field-decls',
	'dde-connection-decls',
	'forms',
	'desc',
	'title',
	'event-listeners',
	'note-citation',
	'hidden-text',
	'hidden-paragraph',
	'scripts',
	'alphabetical-index-auto-mark-file',
	'change',
	'change-start',
	'change-end',
	'control',
	'glue-point',
]);
const DRAWN_ELEMENTS = new Set([
	'frame',
	'custom-shape',
	'rect',
	'ellipse',
	'circle',
	'line',
	'connector',
	'polyline',
	'polygon',
	'path',
	'g',
	'caption',
]);

/** A list in the text: the paragraphs that count together share `run`. */
interface OpenList {
	style: string;
	of: ListStyle;
	run: { num: number };
	level: number;
}
/** How letters look here: the paragraph's style, and perhaps one of their own. */
interface Letters {
	para: StyleLook;
	style?: StyleLook;
	/** What is said besides. */ own: Props;
	/** All of it as properties of a run. */ xml: string;
	font: string;
	/** The spans in it, by their styles. */ inner: Map<string, Letters>;
}
/** Where text goes now. */
interface Writing {
	flow: Flow;
	/** In how many tables it is. */ depth: number;
	/** The width there is, in twips. */ room: number;
	/** Right in the document, where pages and sections begin. */ main: boolean;
	kind: 'body' | 'head' | 'note' | 'box';
}
interface DropCap {
	/** How many letters are still to come. */ left: number;
	lines: number;
	space: number;
}
/** A table that is being written. */
interface OpenTable {
	style: Attributes;
	depth: number;
	props: Props;
	edges: number[];
	/** Cells that reach down, by their first column: how many more rows, how many columns. */
	spanning: Map<number, { rows: number; span: number; pr: Props }>;
	/** The first cell's, which counts for the whole table. */ padding?: Props;
	firstRow: Xml;
	/** What stands before the table; its first paragraph takes it. */ pendingBreak?: string;
}

class Odt {
	private readonly out = new DocxOut();
	private readonly file: OdtFile;
	private readonly styles: Styles;
	private readonly pages: Pages;
	private readonly drawings: Drawings;
	private readonly bookmarks = new Bookmarks(this.out);
	private writing: Writing;
	/** The last letter was a space, so another one does not count. */
	private afterSpace = true;
	/** The break that the next paragraph begins with. */
	private nextBreak?: string;
	/** What lies on the page and was named before any text. */
	private readonly waiting: Xml[] = [];
	private dropCap?: DropCap;
	private normalId = '';
	/** How many more copies of rows and cells are written, which a file can ask for without end. */
	private copiesLeft = 5000;
	/** The sign of a note, which its first paragraph begins with. */
	private leadingSign = '';
	/** Inside a part that is not shown. */
	private isHidden = false;
	/** The room below a table, which Word has only as room above the next paragraph. */
	private spaceBelow = 0;
	private inLink = false;
	/** For each form field that has begun, whether Word has it. */
	private readonly openForms: boolean[] = [];
	private readonly listRuns = new Map<string, { num: number }>();
	private readonly referencedNotes = new Set<string>();
	private readonly endedComments = new Set<string>();
	private readonly openComments = new Map<string, number>();

	constructor(bytes: Buffer) {
		const { out } = this;
		this.file = new OdtFile(bytes, out);
		this.styles = new Styles(this.file, out);
		this.writing = { flow: new Flow(out, out.body), depth: 0, room: 0, main: true, kind: 'body' };
		this.pages = new Pages(this.file, out, this.writing, this.writeHead);
		this.drawings = new Drawings(this.file, out, this.writeBox);
	}
	convert(): Buffer {
		for (const match of this.file.text.source.matchAll(/<(?:\w+:)?(note-ref|annotation-end)\b[^<>]*?name="([^"]*)"/g)) {
			(match[1] === 'note-ref' ? this.referencedNotes : this.endedComments).add(unescapeXml(match[2]));
		}
		const defaultStyle = this.file.commonStyles.get('paragraph');
		const defaultLook = this.styles.look(defaultStyle);
		const tabStop = twipsOf(attributesOf(childNamed(defaultStyle, 'paragraph-properties'))['tab-stop-distance']) ?? 0;
		if (tabStop >= 1) {
			this.out.settings.defaultTabStop = `<w:defaultTabStop w:val="${Math.min(31680, Math.round(tabStop))}"/>`;
		}
		this.styles.writeStyles();
		this.normalId = this.styles.look(this.file.commonStyles.get('paragraph Standard')).id ?? '';
		this.blocks(this.file.text.children);
		if (!this.writing.flow.isEmpty || this.waiting.length || this.writing.flow.needsParagraph) {
			this.writeWaiting();
			this.writing.flow.endParagraph();
		}
		const lastSection = this.pages.sectionXml();
		const openBookmarks = this.bookmarks.endAll();
		this.out.defaults = {
			p: {
				widowControl: { val: 0 },
				...defaultLook.paragraphProps,
				spacing: {
					before: 0,
					after: 0,
					line: 240,
					lineRule: 'auto',
					...(defaultLook.paragraphProps.spacing as XmlAttributes | undefined),
				},
			},
			r: { sz: { val: 24 }, szCs: { val: 24 }, ...defaultLook.runProps },
		};
		if (this.styles.hyphenates) {
			this.out.settings.autoHyphenation = '<w:autoHyphenation/>';
			this.out.defaults.p.suppressAutoHyphens ??= {};
		}
		return this.out.build(this.writing.flow.finish() + openBookmarks + lastSection);
	}

	// lists
	private list(element: Xml, outer?: OpenList): void {
		const attributes = attributesOf(element);
		const firstItem = element.children.find(child => localName(child) === 'list-item');
		const firstParagraph = firstItem?.children.find(child => /^[ph]$/.test(localName(child)));
		const style =
			attributes['style-name'] ??
			outer?.style ??
			(firstParagraph && this.styles.look(this.styles.find('paragraph', attributesOf(firstParagraph)['style-name'])).list) ??
			'';
		const level = outer ? Math.min(8, outer.level + 1) : 0;
		let listStyle = outer?.of;
		let run = outer?.run;
		if (!outer || style !== outer.style) {
			listStyle = this.styles.listOf(this.styles.find('list', style));
			const continued = attributes['continue-list']
				? this.listRuns.get(attributes['continue-list'])
				: attributes['continue-numbering'] === 'true'
					? this.listRuns.get(`last ${style}`)
					: undefined;
			run = continued ?? { num: this.styles.newNumbering(listStyle) };
			this.listRuns.set(`last ${style}`, run);
		}
		if (attributes.id) {
			this.listRuns.set(attributes.id, run!);
		}
		const list: OpenList = { style, of: listStyle!, run: run!, level };
		for (const item of element.children) {
			const kind = localName(item);
			if (kind !== 'list-item' && kind !== 'list-header') {
				continue;
			}
			const start = attributesOf(item)['start-value'];
			if (start !== undefined) {
				list.run.num = this.out.addNumbering(list.of.id, [{ level, start: countOf(start, 1, 32767) }]);
			}
			let isNumbered = kind === 'list-item';
			for (const child of item.children) {
				if (/^[ph]$/.test(localName(child))) {
					this.paragraph(child, list, isNumbered);
					isNumbered = false;
				} else {
					this.block(child, list);
				}
			}
		}
	}

	// blocks
	private blocks(elements: readonly Xml[], list?: OpenList): void {
		for (const element of elements) {
			this.block(element, list);
		}
	}
	private block(element: Xml, list?: OpenList): void {
		const name = localName(element);
		switch (name) {
			case 'p':
			case 'h':
				this.paragraph(element, list, false);
				break;
			case 'list':
				this.list(element, list);
				break;
			case 'table':
				this.table(element);
				break;
			case 'section':
				this.textSection(element, () => this.blocks(element.children, list));
				break;
			case 'table-of-content':
			case 'illustration-index':
			case 'table-index':
			case 'alphabetical-index':
			case 'object-index':
			case 'user-index':
			case 'bibliography':
				this.textSection(element, () => this.index(element, name));
				break;
			case 'numbered-paragraph':
				this.numberedParagraph(element);
				break;
			default:
				if (DRAWN_ELEMENTS.has(name)) {
					this.waiting.push(element);
				} else if (name === 'a') {
					this.waiting.push(...element.children.filter(child => DRAWN_ELEMENTS.has(localName(child))));
				}
		}
	}
	private numberedParagraph(element: Xml): void {
		const attributes = attributesOf(element);
		const listStyle = this.styles.listOf(this.styles.find('list', attributes['style-name']));
		const key = `numbered ${attributes['list-id']}`;
		const run = this.listRuns.get(key) ?? { num: this.styles.newNumbering(listStyle) };
		this.listRuns.set(key, run);
		for (const child of element.children) {
			this.paragraph(
				child,
				{
					style: attributes['style-name'] ?? '',
					of: listStyle,
					run,
					level: Math.min(8, Math.max(0, countOf(attributes.level, 1, 9) - 1)),
				},
				true,
			);
		}
	}
	private textSection(element: Xml, inside: () => void): void {
		const cols = this.writing.main
			? childNamed(childNamed(this.styles.find('section', attributesOf(element)['style-name']), 'section-properties'), 'columns')
			: undefined;
		const outerCols = this.pages.section.cols;
		const colCount = (columns: Xml | undefined) => countOf(attributesOf(columns)['column-count'], 1, 45);
		const wasVisible = !this.isHidden;
		if (attributesOf(element).display === 'none') {
			this.isHidden = true;
		}
		if (wasVisible && this.isHidden) {
			inside();
			this.isHidden = false;
			return;
		}
		if (!cols || (colCount(cols) < 2 && colCount(outerCols) < 2)) {
			inside();
			return;
		}
		this.pages.startSection({ ...this.pages.section, cols, begins: 'continuous', from: undefined, fresh: false });
		inside();
		this.pages.startSection({ ...this.pages.section, cols: outerCols, begins: 'continuous', from: undefined, fresh: false });
	}
	/** A list of headings, pictures or words: a field over the paragraphs it consists of. */
	private index(element: Xml, kind: string): void {
		const body = childNamed(element, 'index-body');
		const source = attributesOf(element.children.find(child => localName(child).endsWith('-source')));
		const rows = body?.children.filter(child => localName(child) !== 'index-title') ?? [];
		const code =
			kind === 'table-of-content'
				? `TOC \\o "1-${Math.max(1, countOf(source['outline-level'], 9, 9))}" \\h \\z \\u`
				: kind === 'alphabetical-index'
					? 'INDEX \\h "A"'
					: kind === 'illustration-index' || kind === 'table-index'
						? `TOC \\h \\z \\c "${(source['caption-sequence-name'] ?? '').replace(/["\\]/g, '')}"`
						: '';
		for (const title of childrenNamed(body, 'index-title')) {
			this.blocks(title.children);
		}
		const isWhole = code && rows.length && rows.every(row => localName(row) === 'p');
		rows.forEach((row, index) =>
			isWhole ? this.paragraph(row, undefined, false, index ? undefined : code, index === rows.length - 1) : this.block(row),
		);
	}
	/** A paragraph. In a list it counts, or only lies like the one above it. `code`: a field begins with it; `end`: that ends with it. */
	private paragraph(element: Xml, list: OpenList | undefined, isNumbered: boolean, code = '', endsField = false): void {
		const attributes = attributesOf(element);
		const style = this.styles.find('paragraph', attributes['style-name']) ?? this.file.commonStyles.get('paragraph Standard');
		const look = this.styles.look(style);
		const { flow, depth, main } = this.writing;
		const paragraphProps: Props = look.isNamed ? {} : { ...look.paragraphProps };
		const startsPage = main && look.masterPage !== undefined && this.pages.startPage(look.masterPage, look.firstPageNumber);
		const isHeading = localName(element) === 'h';
		const level = isHeading ? countOf(attributes['outline-level'], 1, 9) : 0;
		const breakBefore = this.nextBreak ?? (look.breakBefore === 'column' ? 'column' : undefined);
		this.nextBreak = look.breakAfter && look.breakAfter !== 'auto' ? look.breakAfter : undefined;
		if (startsPage) {
			if (look.withInherited.paragraphProps.pageBreakBefore) {
				paragraphProps.pageBreakBefore = toggle(false);
			}
		} else if (breakBefore === 'page') {
			paragraphProps.pageBreakBefore = {};
		}
		if (level && (look.withInherited.paragraphProps.outlineLvl as XmlAttributes | undefined)?.val !== level - 1) {
			paragraphProps.outlineLvl = { val: level - 1 };
		}
		this.numberParagraph(paragraphProps, look, attributes, level, list, isNumbered);
		const spacing = (paragraphProps.spacing ?? look.withInherited.paragraphProps.spacing) as XmlAttributes | undefined;
		const extraSpace = Math.max(this.spaceBelow - Number(spacing?.before ?? 0), 0) + (startsPage ? this.pages.extraTop() : 0);
		this.spaceBelow = 0;
		if (extraSpace) {
			paragraphProps.spacing = { ...spacing, before: Number(spacing?.before ?? 0) + extraSpace };
		}
		if (look.id && look.id !== this.normalId) {
			paragraphProps.pStyle = { val: look.id };
		}
		const letters = this.lettersOf({ para: look, own: look.isNamed ? {} : look.runProps });
		this.afterSpace = true;
		const dropLines = countOf(look.dropCap?.lines, 0, 10);
		this.dropCap =
			dropLines > 1 && !list
				? { left: countOf(look.dropCap!.length, 1, 9) || 1, lines: dropLines, space: rounded(twipsOf(look.dropCap!.distance)) ?? 0 }
				: undefined;
		if (breakBefore === 'column') {
			flow.run('<w:br w:type="column"/>');
			if (main) {
				this.writing.room = this.pages.width(++this.pages.column);
			}
		}
		if (this.leadingSign) {
			flow.run(this.leadingSign, '<w:vertAlign w:val="superscript"/>');
			this.leadingSign = '';
			if (localName(element.children[0] ?? element) !== 's') {
				flow.text(' ');
			}
		}
		this.writeWaiting();
		if (code) {
			flow.field('begin');
			flow.text(` ${code} `);
			flow.field('separate');
		}
		this.inline(element, letters);
		if (endsField) {
			flow.field('end');
		}
		this.dropCap = undefined;
		flow.endParagraph(propsXml(paragraphProps, 'p'), depth, letters.xml);
		if (main) {
			this.pages.hasText = true;
		}
	}
	private numberParagraph(
		paragraphProps: Props,
		look: StyleLook,
		attributes: Attributes,
		level: number,
		list: OpenList | undefined,
		isNumbered: boolean,
	): void {
		const inheritedNumber = look.withInherited.paragraphProps['numPr/numId'] as XmlAttributes | undefined;
		if (list && isNumbered) {
			paragraphProps['numPr/ilvl'] = { val: Math.min(list.level, list.of.levels.length - 1) };
			paragraphProps['numPr/numId'] = { val: list.run.num };
		} else {
			const outline = this.styles.outline;
			const isOutlined =
				level > 0 && attributes['is-list-header'] !== 'true' && !list && !!outline && outline.levels[level - 1] !== undefined;
			if (isOutlined && !inheritedNumber && look.list !== '' && outline!.levels[level - 1].format !== 'none') {
				paragraphProps['numPr/ilvl'] = { val: level - 1 };
				paragraphProps['numPr/numId'] = { val: outline!.num };
			} else if (inheritedNumber?.val && !(isOutlined && inheritedNumber.val === outline!.num)) {
				paragraphProps['numPr/numId'] = { val: 0 };
			}
			if (list) {
				paragraphProps.ind ??= {
					left: (list.of.levels[list.level]?.paragraphProps.ind as XmlAttributes | undefined)?.left ?? 0,
					firstLine: 0,
				};
			}
		}
	}
	/** What lies on the page and was named before any text. */
	private writeWaiting(): void {
		for (const element of this.waiting.splice(0)) {
			this.drawing(element);
		}
	}

	// how letters look
	private lettersOf(from: { para: StyleLook; style?: StyleLook; own: Props }): Letters {
		const { para, style } = from;
		const own = { ...from.own };
		if (this.isHidden) {
			own.vanish = {};
		}
		if (style) {
			for (const key of TOGGLES) {
				if (style.withInherited.runProps[key] && own[key] === undefined && isOn(para.withInherited.runProps[key])) {
					own[key] = toggle(isOn(style.withInherited.runProps[key]));
				}
			}
		}
		return {
			...from,
			own,
			xml: propsXml(style?.id ? { ...own, rStyle: { val: style.id } } : own, 'r'),
			font: String(
				((own.rFonts ?? style?.withInherited.runProps.rFonts ?? para.withInherited.runProps.rFonts) as XmlAttributes | undefined)
					?.ascii ?? 'Symbol',
			),
			inner: new Map(),
		};
	}
	/** How letters look in a span of this style. */
	private span(letters: Letters, name: string | undefined): Letters {
		if (!name) {
			return letters;
		}
		let spanLetters = letters.inner.get(name);
		if (!spanLetters) {
			const style = this.styles.find('text', name);
			const look = this.styles.look(style);
			const id = look.id;
			if (!style) {
				return letters;
			}
			if (id) {
				const kept = merged(letters.style?.withInherited.runProps ?? {}, letters.own);
				const base = look.isNamed
					? look
					: this.styles.look(this.file.commonStyles.get(`text ${attributesOf(style)['parent-style-name']}`));
				for (const key in base.withInherited.runProps) {
					delete kept[key];
				}
				spanLetters = this.lettersOf({
					para: letters.para,
					style: { ...base, id },
					own: look.isNamed ? kept : merged(kept, look.runProps),
				});
			} else {
				spanLetters = this.lettersOf({
					para: letters.para,
					style: letters.style,
					own: merged(letters.own, look.withInherited.runProps),
				});
			}
			letters.inner.set(name, spanLetters);
		}
		return spanLetters;
	}

	// what stands in a paragraph
	private inline(element: Xml, letters: Letters): void {
		let position = element.open;
		for (const child of element.children) {
			this.writeSpaced(element.source.slice(position, child.start), letters);
			this.inlineElement(child, letters);
			position = child.end;
		}
		this.writeSpaced(element.source.slice(position, element.close), letters);
	}
	/** Text of the file: spaces and line ends in a row are one space, and none at the start. */
	private writeSpaced(raw: string, letters: Letters): void {
		if (!raw) {
			return;
		}
		let text = (
			raw.includes('<')
				? textOf({ name: '', start: 0, end: raw.length, open: 0, close: raw.length, children: [], source: raw })
				: unescapeXml(raw)
		).replace(/[ \t\r\n]+/g, ' ');
		if (this.afterSpace && text[0] === ' ') {
			text = text.slice(1);
		}
		if (text) {
			this.afterSpace = text.endsWith(' ');
			this.writeText(text, letters);
		}
	}
	private writeText(text: string, letters: Letters): void {
		const { flow } = this.writing;
		if (this.dropCap) {
			text = this.writeDropCap(this.dropCap, text, letters);
			if (this.dropCap) {
				return;
			}
		}
		if (/[\uf020-\uf0ff]/.test(text)) {
			text.split(/([\uf020-\uf0ff]+)/).forEach((part, index) =>
				index & 1 ? flow.symbols(part, letters.font, letters.xml) : flow.text(part, letters.xml),
			);
		} else {
			flow.text(text, letters.xml);
		}
	}
	/** The first letters over several lines: a paragraph of their own, in a frame. Gives the text after them. */
	private writeDropCap(drop: DropCap, text: string, letters: Letters): string {
		const { flow } = this.writing;
		const initial = [...text].slice(0, drop.left).join('');
		const size = Number(((letters.own.sz ?? letters.para.withInherited.runProps.sz) as XmlAttributes | undefined)?.val ?? 24);
		const lineHeight = Math.round(size * 12 * drop.lines);
		drop.left -= [...initial].length;
		flow.text(initial, propsXml({ ...letters.own, sz: { val: Math.round(size * (1 + (drop.lines - 1) * 1.75)) } }, 'r'));
		text = text.slice(initial.length);
		if (drop.left > 0 && !text) {
			return text;
		}
		this.dropCap = undefined;
		flow.endParagraph(
			propsXml(
				{
					framePr: {
						dropCap: 'drop',
						lines: drop.lines,
						hSpace: drop.space,
						wrap: 'around',
						vAnchor: 'text',
						hAnchor: 'text',
					},
					keepNext: {},
					spacing: { before: 0, after: 0, line: lineHeight, lineRule: 'exact' },
				},
				'p',
			),
			this.writing.depth,
		);
		return text;
	}
	private field(code: string, shown: string, letters: Letters): void {
		const { flow } = this.writing;
		this.afterSpace = false;
		flow.field('begin', letters.xml);
		flow.text(` ${code} `, letters.xml);
		flow.field('separate', letters.xml);
		flow.text(shown, letters.xml);
		flow.field('end', letters.xml);
	}
	private inlineElement(element: Xml, letters: Letters): void {
		const name = localName(element);
		const { flow } = this.writing;
		if (SILENT_ELEMENTS.has(name)) {
			return;
		}
		if (DRAWN_ELEMENTS.has(name)) {
			this.drawing(element, letters);
			return;
		}
		const attributes = attributesOf(element);
		switch (name) {
			case 'span':
				this.inline(element, this.span(letters, attributes['style-name']));
				return;
			case 's':
				this.afterSpace = false;
				this.writeText(' '.repeat(Math.max(1, countOf(attributes.c, 1, 500))), letters);
				return;
			case 'tab':
				this.afterSpace = false;
				flow.text('\t', letters.xml);
				return;
			case 'line-break':
				this.afterSpace = false;
				flow.text('\n', letters.xml);
				return;
			case 'a':
				this.link(element, attributes, letters);
				return;
			case 'note':
				this.note(element, attributes, letters);
				return;
			case 'annotation':
				this.comment(element, attributes);
				return;
			case 'annotation-end':
				this.endComment(attributes.name ?? '');
				return;
			case 'bookmark':
			case 'reference-mark':
				this.bookmarks.write(flow, attributes.name ?? '', 'both');
				return;
			case 'bookmark-start':
			case 'reference-mark-start':
				this.bookmarks.write(flow, attributes.name ?? '', 'start');
				return;
			case 'bookmark-end':
			case 'reference-mark-end':
				this.bookmarks.write(flow, attributes.name ?? '', 'end');
				return;
			case 'date':
			case 'time':
			case 'creation-date':
			case 'modification-date':
			case 'print-date':
				this.date(element, name, attributes, letters);
				return;
			case 'sequence':
				this.sequence(element, attributes, letters);
				return;
			case 'bookmark-ref':
			case 'reference-ref':
			case 'sequence-ref':
			case 'note-ref':
				this.reference(element, name, attributes, letters);
				return;
			case 'alphabetical-index-mark':
			case 'alphabetical-index-mark-start':
				this.indexMark(element, name, attributes, letters);
				return;
			case 'ruby':
				this.ruby(element, letters);
				return;
			case 'fieldmark-start':
			case 'fieldmark':
				this.formField(element, name, attributes, letters);
				return;
			case 'fieldmark-end':
				if (this.openForms.pop()) {
					flow.field('end', letters.xml);
				}
				return;
			case 'conditional-text':
			case 'placeholder':
				this.inline(element, letters);
				return;
		}
		const code = attributes.fixed === 'true' ? undefined : FIELD_CODES[name];
		if (code) {
			this.field(
				code +
					({ a: ' \\* alphabetic', A: ' \\* ALPHABETIC', i: ' \\* roman', I: ' \\* ROMAN' }[attributes['num-format'] ?? ''] ??
						''),
				textOf(element),
				letters,
			);
		} else {
			this.inline(element, letters);
		}
	}
	private link(element: Xml, attributes: Attributes, letters: Letters): void {
		const { flow } = this.writing;
		const href = attributes.href ?? '';
		const isPlain = this.inLink || element.children.some(child => DRAWN_ELEMENTS.has(localName(child))) || !href;
		if (isPlain) {
			this.inline(element, letters);
			return;
		}
		this.inLink = true;
		flow.mark(
			href.startsWith('#')
				? flow.linkStartXml('', this.bookmarks.wordName(href.slice(1).split('|')[0]))
				: flow.linkStartXml(href.replace(/^\.\.\//, ''), '', attributes.title),
		);
		this.inline(element, this.span(letters, attributes['style-name'] ?? 'Internet_20_link'));
		flow.mark('</w:hyperlink>');
		this.inLink = false;
	}
	private date(element: Xml, name: string, attributes: Attributes, letters: Letters): void {
		const pattern = attributes.fixed === 'true' ? '' : datePattern(this.styles.find('data', attributes['data-style-name']));
		if (pattern && !name.includes('-')) {
			this.field(`${name === 'date' ? 'DATE' : 'TIME'} \\@ "${pattern}"`, textOf(element), letters);
		} else {
			this.inline(element, letters);
		}
	}
	private sequence(element: Xml, attributes: Attributes, letters: Letters): void {
		const { flow } = this.writing;
		const reference = attributes['ref-name'];
		if (reference) {
			this.bookmarks.write(flow, reference, 'start');
		}
		this.field(
			`SEQ ${(attributes.name ?? 'Figure').replace(/[^\p{L}\p{N}_]+/gu, '_')} \\* ${{ a: 'alphabetic', A: 'ALPHABETIC', i: 'roman', I: 'ROMAN' }[attributes['num-format'] ?? ''] ?? 'ARABIC'}`,
			textOf(element),
			letters,
		);
		if (reference) {
			this.bookmarks.write(flow, reference, 'end');
		}
	}
	private reference(element: Xml, name: string, attributes: Attributes, letters: Letters): void {
		const target = this.bookmarks.wordName(attributes['ref-name'] ?? '');
		const format = attributes['reference-format'] ?? '';
		this.field(
			name === 'note-ref'
				? `NOTEREF ${target} \\h`
				: `${format === 'page' ? 'PAGEREF' : 'REF'} ${target} ${format === 'direction' ? '\\p ' : format.startsWith('number') ? '\\r ' : ''}\\h`,
			textOf(element),
			letters,
		);
	}
	private indexMark(element: Xml, name: string, attributes: Attributes, letters: Letters): void {
		const { flow } = this.writing;
		const word = [
			attributes.key1,
			attributes.key2,
			attributes['string-value'] ?? (name.endsWith('start') ? indexedWords(element, attributes.id) : ''),
		]
			.filter(Boolean)
			.join(':')
			.replace(/["\\]/g, '');
		if (word) {
			flow.field('begin', letters.xml);
			flow.text(` XE "${word.slice(0, 200)}" `, letters.xml);
			flow.field('end', letters.xml);
		}
	}
	/** Signs with their pronunciation above them. */
	private ruby(element: Xml, letters: Letters): void {
		const { flow } = this.writing;
		const baseText = textOf(childNamed(element, 'ruby-base'));
		const rubyText = textOf(childNamed(element, 'ruby-text'));
		const size = Number(((letters.own.sz ?? letters.para.withInherited.runProps.sz) as XmlAttributes | undefined)?.val ?? 24);
		const runXml = (text: string, rpr: string) => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t>${escapeText(text)}</w:t></w:r>`;
		this.afterSpace = false;
		if (rubyText) {
			flow.run(
				`<w:ruby><w:rubyPr><w:rubyAlign w:val="center"/><w:hps w:val="${Math.round(size / 2)}"/><w:hpsRaise w:val="${Math.max(2, size - 2)}"/><w:hpsBaseText w:val="${size}"/><w:lid w:val="zh-TW"/></w:rubyPr><w:rt>${runXml(rubyText, propsXml({ ...letters.own, sz: { val: Math.round(size / 2) } }, 'r'))}</w:rt><w:rubyBase>${runXml(baseText, letters.xml)}</w:rubyBase></w:ruby>`,
				letters.xml,
				undefined,
				true,
			);
		} else {
			this.writeText(baseText, letters);
		}
	}
	private formField(element: Xml, name: string, attributes: Attributes, letters: Letters): void {
		const { flow } = this.writing;
		const kind = /FORM(TEXT|CHECKBOX|DROPDOWN)$/.exec(attributes.type ?? '')?.[1];
		if (name === 'fieldmark-start') {
			this.openForms.push(!!kind);
		}
		if (!kind) {
			return;
		}
		const parameters = childrenNamed(element, 'param').map(attributesOf);
		const parameter = (name: string) => parameters.find(entry => entry.name === name)?.value;
		const items = parameters.filter(entry => entry.name === 'Dropdown_ListEntry').map(entry => entry.value ?? '');
		const chosen = countOf(parameter('Dropdown_Selected'), 0, 25);
		flow.field('begin', letters.xml);
		flow.form(
			formField({
				kind: kind === 'TEXT' ? 'text' : kind === 'CHECKBOX' ? 'check' : 'list',
				name: attributes.name ?? '',
				help: parameter('Help'),
				value: parameter('Content'),
				on: parameter('Checkbox_Checked') === 'true',
				items,
				pick: chosen,
			}),
		);
		flow.text(` FORM${kind} `, letters.xml);
		flow.field('separate', letters.xml);
		if (name === 'fieldmark') {
			flow.field('end', letters.xml);
		}
	}

	// texts of their own
	/** Something with a text of its own. */
	private within(changes: Partial<Writing> & { flow: Flow }, elements: readonly Xml[]): void {
		const { writing, afterSpace, dropCap, nextBreak, inLink } = this;
		this.writing = { ...writing, depth: 0, main: false, ...changes };
		this.nextBreak = undefined;
		this.inLink = false;
		this.spaceBelow = 0;
		this.blocks(elements);
		if (this.writing.flow.needsParagraph || !this.writing.flow.isEmpty) {
			this.writing.flow.endParagraph();
		}
		this.writing = writing;
		this.afterSpace = afterSpace;
		this.dropCap = dropCap;
		this.nextBreak = nextBreak;
		this.inLink = inLink;
	}
	/** A header or a footer, for which other unnamed styles count. */
	private readonly writeHead = (flow: Flow, elements: readonly Xml[]): void => {
		const { unnamed } = this.styles;
		this.styles.unnamed = this.file.headStyles;
		this.within({ flow, kind: 'head' }, elements);
		this.styles.unnamed = unnamed;
	};
	private readonly writeBox = (elements: readonly Xml[], room: number): string => {
		const flow = new Flow(this.out, this.writing.flow.part);
		this.within({ flow, kind: 'box', room }, elements);
		return flow.finish();
	};
	private note(element: Xml, attributes: Attributes, letters: Letters): void {
		const { flow, kind: outerKind } = this.writing;
		const kind: NoteKind = attributes['note-class'] === 'endnote' ? 'endnote' : 'footnote';
		const label = attributesOf(childNamed(element, 'note-citation')).label;
		const text = this.out.newNote(kind);
		if (outerKind !== 'body') {
			return;
		}
		this.leadingSign = label ? '' : `<w:${kind}Ref/>`;
		this.within({ flow: text, kind: 'note' }, childNamed(element, 'note-body')?.children ?? []);
		this.leadingSign = '';
		const style = this.file.commonStyles.get(`text ${kind === 'footnote' ? 'Footnote' : 'Endnote'}_20_anchor`);
		const signXml = propsXml(
			{ ...letters.own, ...(style ? { rStyle: { val: this.styles.ids.get(style) } } : { vertAlign: { val: 'superscript' } }) },
			'r',
		);
		const isReferenced = attributes.id !== undefined && this.referencedNotes.has(attributes.id);
		if (isReferenced) {
			this.bookmarks.write(flow, attributes.id!, 'start');
		}
		flow.run(this.out.addNote(kind, text, '', !!label), signXml);
		if (label) {
			flow.text(label, signXml);
		}
		if (isReferenced) {
			this.bookmarks.write(flow, attributes.id!, 'end');
		}
		this.afterSpace = false;
	}
	private comment(element: Xml, attributes: Attributes): void {
		const { flow, kind } = this.writing;
		if (kind !== 'body') {
			return;
		}
		const textIn = (name: string) => textOf(childNamed(element, name)).trim();
		const id = this.out.keepNoteId();
		const text = this.out.newNote('comment');
		const date = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.exec(textIn('date'))?.[0];
		this.within(
			{ flow: text, kind: 'note' },
			element.children.filter(child => /^(p|list)$/.test(localName(child))),
		);
		const sign = this.out.addNote(
			'comment',
			text,
			` w:author="${escapeAttr(textIn('creator'))}"${date ? ` w:date="${date}Z"` : ''} w:initials="${escapeAttr(textIn('creator-initials').slice(0, 9))}"`,
			false,
			id,
		);
		if (attributes.name && this.endedComments.has(attributes.name)) {
			this.openComments.set(attributes.name, id);
			flow.mark(`<w:commentRangeStart w:id="${id}"/>`);
		} else {
			flow.run(sign);
		}
	}
	private endComment(name: string): void {
		const { flow } = this.writing;
		const id = this.openComments.get(name);
		if (id !== undefined) {
			this.openComments.delete(name);
			flow.mark(`<w:commentRangeEnd w:id="${id}"/>`);
			flow.run(`<w:commentReference w:id="${id}"/>`);
		}
	}
	private drawing(element: Xml, letters?: Letters, outerPlace?: Place): void {
		const attributes = attributesOf(element);
		const style = this.styles.plain('graphic', attributes['style-name'], 'graphic-properties');
		const anchor = attributes['anchor-type'] ?? style['anchor-type'];
		const { flow, kind } = this.writing;
		const name = localName(element);
		const canFloat = kind === 'body' || kind === 'head';
		const isInline = anchor === 'as-char' || !canFloat;
		this.afterSpace = false;
		if (kind === 'box' && name !== 'frame') {
			return;
		}
		const place = outerPlace ?? (isInline && name !== 'g' ? undefined : placeOf(anchor === 'page', style, name === 'frame', isInline));
		if (name === 'g') {
			if (canFloat) {
				for (const child of element.children) {
					if (DRAWN_ELEMENTS.has(localName(child))) {
						this.drawing(child, letters, place);
					}
				}
			}
			return;
		}
		const math = childNamed(element, 'object');
		const box = childNamed(element, 'text-box');
		if (kind === 'box' && box) {
			flow.text(textOf(box).trim(), letters?.xml);
			return;
		}
		const figure = this.drawings.figure(element, attributes, style, this.writing.room);
		if (figure) {
			flow.run(
				this.out.drawnXml(
					flow.part,
					figure.drawn,
					figure.x,
					figure.y,
					figure.w,
					figure.h,
					place && { ...place, x: figure.x, y: figure.y },
				),
			);
		} else if (math) {
			const formula = this.drawings.formula(math);
			if (formula) {
				flow.text(formula, letters?.xml);
			}
		}
	}

	// tables
	private table(element: Xml): void {
		const attributes = attributesOf(element);
		const name = attributes['style-name'];
		const tableStyle = this.styles.plain('table', name, 'table-properties');
		const { flow, main, room } = this.writing;
		const depth = this.writing.depth + 1;
		if (depth > 10) {
			for (const descendant of walk(element)) {
				if (/^[ph]$/.test(localName(descendant))) {
					this.paragraph(descendant, undefined, false);
				}
			}
			return;
		}
		const master = attributesOf(this.styles.find('table', name))['master-page-name'];
		if (main && master) {
			this.pages.startPage(master, tableStyle['page-number']);
		} else if (tableStyle['break-before'] === 'page') {
			this.nextBreak = 'page';
		}
		const { rows, cols } = partsOf(element, this.styles);
		if (!rows.length) {
			return;
		}
		if (!cols.length) {
			cols.push(NO_ATTRIBUTES);
		}
		const { align } = tableStyle;
		const tableProps: Props = {};
		if (align === 'center' || align === 'right') {
			tableProps.jc = { val: align };
		}
		if (tableStyle['writing-mode']?.startsWith('rl')) {
			tableProps.bidiVisual = {};
		}
		const table: OpenTable = {
			style: tableStyle,
			depth,
			props: tableProps,
			edges: edgesOf(tableStyle, cols, room),
			spanning: new Map(),
			firstRow: rows[0][0],
			pendingBreak: this.nextBreak,
		};
		this.nextBreak = undefined;
		this.spaceBelow = 0;
		for (const [row, isHeader] of rows) {
			const rowAttributes = attributesOf(row);
			const rowStyle = this.styles.plain('table-row', rowAttributes['style-name'], 'table-row-properties');
			const rowProps = rowPropsOf(rowStyle, isHeader);
			for (
				let repeats = Math.max(1, countOf(rowAttributes['number-rows-repeated'], 1, 1000)), isFirst = true;
				repeats > 0 && (isFirst || this.copiesLeft-- > 0);
				repeats--, isFirst = false
			) {
				this.tableRow(row, rowProps, table);
			}
		}
		this.spaceBelow = Math.max(0, Math.round(twipsOf(tableStyle['margin-bottom'] ?? tableStyle.margin) ?? 0));
		flow.endTable(depth - 1, this.spaceBelow);
		if (main) {
			this.pages.hasText = true;
		}
		if (tableStyle['break-after'] === 'page') {
			this.nextBreak = 'page';
		}
	}
	private tableRow(row: Xml, rowProps: Props, table: OpenTable): void {
		const { flow } = this.writing;
		const { depth, edges } = table;
		const colCount = edges.length - 1;
		const cells: Cell[] = [];
		let col = 0;
		let nextCol = 0;
		for (const element of row.children) {
			const name = localName(element);
			if (name !== 'table-cell' && name !== 'covered-table-cell') {
				continue;
			}
			const isCovered = name === 'covered-table-cell';
			const attributes = attributesOf(element);
			for (
				let copies = Math.max(1, countOf(attributes['number-columns-repeated'], 1, 63));
				copies > 0 && col < colCount;
				copies--, col++
			) {
				if (isCovered && col < nextCol) {
					continue;
				}
				const { span, ...cell } = this.readCell(attributes, isCovered, col, table);
				nextCol = col + span;
				cells.push({ right: edges[nextCol], ...cell });
				if (cells.length === 1 && row === table.firstRow) {
					this.nextBreak = table.pendingBreak;
				}
				const isWritten = !isCovered && (copies === 1 || this.copiesLeft-- > 0);
				this.writeCell(element, isWritten, depth, Math.max(200, edges[nextCol] - edges[col]));
			}
		}
		if (cells.length) {
			flow.endRow(depth, { left: edges[0], props: rowProps, tableProps: { ...table.padding, ...table.props }, cells });
		}
	}
	/** The look of a cell, how many columns it has, and whether it goes on from the row above. */
	private readCell(attributes: Attributes, isCovered: boolean, col: number, table: OpenTable): Omit<Cell, 'right'> & { span: number } {
		const { spanning, style: tableStyle } = table;
		const above = spanning.get(col);
		const continued = isCovered && above && above.rows > 0 ? above : undefined;
		const span = Math.min(
			table.edges.length - 1 - col,
			continued?.span ?? Math.max(1, countOf(attributes['number-columns-spanned'], 1, 63)),
		);
		const cellStyle = continued ? undefined : this.styles.plain('table-cell', attributes['style-name'], 'table-cell-properties');
		const cellProps = { ...(cellStyle ? cellPropsOf(cellStyle, tableStyle['background-color']) : continued!.pr) };
		const ownPadding = Object.fromEntries(Object.entries(cellProps).filter(([key]) => key.startsWith('tcMar/')));
		table.padding ??= Object.fromEntries(Object.entries(ownPadding).map(([key, value]) => [`tblCellMar/${key.slice(6)}`, value]));
		for (const key in ownPadding) {
			if ((table.padding[`tblCellMar/${key.slice(6)}`] as XmlAttributes | undefined)?.w === (ownPadding[key] as XmlAttributes).w) {
				delete cellProps[key];
			}
		}
		const rowSpan = continued ? 0 : countOf(attributes['number-rows-spanned'], 1, 10000);
		if (continued) {
			continued.rows--;
		} else if (rowSpan > 1) {
			spanning.set(col, { rows: rowSpan - 1, span, pr: cellProps });
		} else {
			spanning.delete(col);
		}
		return { span, props: cellProps, merge: continued ? 'continue' : rowSpan > 1 ? 'restart' : undefined };
	}
	private writeCell(element: Xml, isWritten: boolean, depth: number, room: number): void {
		const outer = this.writing;
		this.writing = { ...outer, depth, main: false, room };
		const { children: content } = element;
		if (isWritten) {
			this.blocks(content);
		}
		const lastName = content.length ? localName(content[content.length - 1]) : '';
		if (!content.some(child => /^(p|h|list|table|section)$/.test(localName(child))) || lastName === 'table') {
			outer.flow.endParagraph('', depth);
		}
		outer.flow.endCell(depth);
		this.writing = outer;
		this.nextBreak = undefined;
	}
}
