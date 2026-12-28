import { pictureSizeOf } from '../slides/parts';
import { rgbOf, rulesOf, styleOf } from './css';
import { Flow } from './docx-flow';
import { DocxOut, Level } from './docx-out';
import { XmlAttributes, Props, propsXml } from './docx-props';
import { Cell } from './docx-table';
import { startOf, isHtml, decodePage } from './page';
import {
	blockLook,
	breaksPage,
	changedLook,
	FONT_SIZES,
	HEADING_SIZES,
	lengthOf,
	letterProps,
	LINK_STYLE,
	Look,
	ParagraphLook,
	paragraphProps,
	sideLength,
	TAG_STYLES,
	twips,
} from './web-looks';
import { mailFiles, MAIL_START, PageFile } from './web-mail';
import { cellPropsOf, columnCount, edgesOf, GridCell, gridOf, TableRow, tablePropsOf, within } from './web-tables';
import { BLOCK_TAGS, contains, Tag, textOf, treeOf, unescaped } from './web-tree';

/** What calls itself .doc and is a web page: office systems give out such files, Word itself writes them with their pictures in one file (mht). Nothing is ever fetched: a picture that is not in the file leaves its name and its address. */
export const isWeb = (bytes: Buffer): boolean => {
	const start = startOf(bytes);
	return MAIL_START.test(start) || isHtml(start);
};
export function fromWeb(bytes: Buffer): Buffer {
	const files = MAIL_START.test(startOf(bytes)) ? mailFiles(bytes.toString('latin1')) : [];
	const page = files.find(file => /^text\/html/i.test(file.type));
	const body = page?.body ?? bytes;
	const declaredCharset = /charset\s*=\s*["']?([\w-]+)/i.exec(`${page?.type ?? ''} ${startOf(body)}`)?.[1];
	return new Web(decodePage(body, declaredCharset), files).build();
}

const SYMBOL_FONTS = /^(wingdings|webdings|symbol)/i;
const NUMBER_FORMATS: Record<string, string> = {
	1: 'decimal',
	a: 'lowerLetter',
	A: 'upperLetter',
	i: 'lowerRoman',
	I: 'upperRoman',
	'lower-alpha': 'lowerLetter',
	'lower-latin': 'lowerLetter',
	'upper-alpha': 'upperLetter',
	'upper-latin': 'upperLetter',
	'lower-roman': 'lowerRoman',
	'upper-roman': 'upperRoman',
	'decimal-leading-zero': 'decimalZero',
	'cjk-ideographic': 'chineseCounting',
	'simp-chinese-informal': 'chineseCounting',
	'trad-chinese-informal': 'taiwaneseCounting',
};
const BULLETS: Record<string, string> = { circle: '\u25cb', square: '\u25aa' };
/** What the rows of a table have in common while it is written; lengths in points. */
interface OpenTable {
	style: XmlAttributes;
	/** How letters look around it. */ outer: Look;
	props: Props;
	left: number;
	edges: number[];
	padding: number;
}

class Web {
	private readonly out = new DocxOut();
	private readonly flow = new Flow(this.out, this.out.body);
	/** What the page's own style sheets say. */
	private readonly rules: Map<string, XmlAttributes>;
	private readonly page: { w: number; h: number; edges: number[] };
	private readonly usualLook: Look;
	private readonly headingIds = new Map<number, string>();
	private readonly listIds = new Map<string, number>();

	// where text goes now
	private paragraphLook: ParagraphLook = { left: 0, right: 0 };
	/** What the paragraph's style says already. */
	private styleLook: Look;
	/** In how many tables, and in how many lists. */
	private depth = 0;
	private listDepth = 0;
	/** The width there is, in points. */
	private room: number;

	// what waits until something is written
	/** A space that is written if something follows, and how it looks: it is where it stood in the page, not in the link after it. */
	private pendingSpace?: string;
	private pendingBreaks = 0;
	private link = '';
	private inLink = false;
	private pendingBookmarks: string[] = [];
	private readonly usedBookmarks = new Set<string>();

	constructor(
		private readonly text: string,
		private readonly files: PageFile[],
	) {
		this.rules = rulesOf(text);
		const page = [...this.rules].find(([selector, rule]) => selector.startsWith('@page') && rule.size)?.[1] ?? {};
		const [width, height] = String(page.size ?? '')
			.split(/\s+/)
			.map(length => lengthOf(length));
		const isUsable = !!width && !!height && width > 72 && height > 72 && width < 1584 && height < 1584;
		this.page = {
			w: isUsable ? width : 595.3,
			h: isUsable ? height : 841.9,
			edges: ([0, 1, 2, 3] as const).map(index => Math.max(0, sideLength(page, 'margin', index, 12) ?? 72)),
		};
		this.room = Math.max(72, this.page.w - this.page.edges[1] - this.page.edges[3]);
		this.usualLook = this.styleLook = changedLook(
			{ size: 12, font: 'Times New Roman' },
			{ ...this.rules.get('body'), ...this.rules.get('p.msonormal') },
		);
		this.usualLook.background = this.usualLook.color = undefined;
	}
	build(): Buffer {
		const {
			out,
			page: { w: width, h: height, edges },
		} = this;
		const title = /<title[^>]*>([^<]*)</i.exec(this.text)?.[1];
		if (title?.trim()) {
			out.info.title = unescaped(title).trim();
		}
		out.defaults.r = letterProps({ size: 0 }, this.usualLook);
		this.walk(treeOf(this.text), this.usualLook);
		this.endParagraph();
		return out.build(
			`${this.flow.finish()}<w:sectPr>${propsXml({ pgSz: { w: twips(width), h: twips(height), orient: width > height ? 'landscape' : undefined }, pgMar: { top: twips(edges[0]), right: twips(edges[1]), bottom: twips(edges[2]), left: twips(edges[3]), header: 720, footer: 720, gutter: 0 } }, 's')}</w:sectPr>`,
		);
	}

	// looks
	private styleFor(tag: Tag): XmlAttributes {
		const { attributes, name } = tag;
		const classes = (attributes.class ?? '').toLowerCase().split(/\s+/).filter(Boolean);
		return {
			...(attributes.bgcolor ? { background: attributes.bgcolor } : {}),
			...(attributes.align && name !== 'table' && name !== 'img' ? { 'text-align': attributes.align } : {}),
			...(attributes.valign ? { 'vertical-align': attributes.valign } : {}),
			...this.rules.get(name),
			...(Object.assign(
				{},
				...classes.flatMap(className => [this.rules.get(`.${className}`), this.rules.get(`${name}.${className}`)]),
			) as XmlAttributes),
			...(attributes.id ? this.rules.get(`#${attributes.id.toLowerCase()}`) : {}),
			...styleOf(attributes.style ?? ''),
		};
	}
	private runXml(look: Look): string {
		return propsXml(letterProps(this.styleLook, look), 'r');
	}
	private headingStyle(level: number): string {
		let id = this.headingIds.get(level);
		if (!id) {
			id = this.out.styleId(`heading ${level}`);
			this.headingIds.set(level, id);
			this.out.addStyle({
				id,
				name: `heading ${level}`,
				type: 'paragraph',
				basedOn: 'Normal',
				next: 'Normal',
				isQuick: true,
				paragraphProps: { keepNext: {}, outlineLvl: { val: level - 1 } },
				runProps: letterProps(this.usualLook, { ...this.usualLook, isBold: true, size: HEADING_SIZES[level - 1] }),
			});
		}
		return id;
	}

	// text
	/** Something is about to be written: what waited for that comes first. */
	private writePending(runXml: string): void {
		const { flow } = this;
		for (; this.pendingBreaks; this.pendingBreaks--) {
			flow.text('\n', runXml);
		}
		for (const bookmark of this.pendingBookmarks.splice(0)) {
			flow.mark(`<w:bookmarkStart w:id="${bookmark}`);
		}
		if (this.link && !this.inLink) {
			flow.mark(this.link[0] === '#' ? flow.linkStartXml('', this.link.slice(1)) : flow.linkStartXml(this.link));
			this.inLink = true;
		}
	}
	private writeText(text: string, look: Look): void {
		const runXml = this.runXml(look);
		const writeContent = (content: string) => {
			this.writePending(runXml);
			if (look.font && SYMBOL_FONTS.test(look.font)) {
				this.flow.symbols(content, look.font, runXml);
			} else {
				this.flow.text(content, runXml);
			}
		};
		if (look.isPreformatted) {
			const content = unescaped(text).replace(/\r\n?/g, '\n');
			if (content) {
				writeContent(content);
			}
			return;
		}
		const content = text.replace(/[ \t\r\n]+/g, ' ');
		const isAtStart = this.flow.isEmpty || this.pendingBreaks > 0;
		if (content === ' ') {
			if (!isAtStart) {
				this.pendingSpace ??= runXml;
			}
			return;
		}
		const wroteSpace = this.writeSpace();
		writeContent(unescaped(content[0] === ' ' && !isAtStart && !wroteSpace ? ` ${content.trim()}` : content.trim()));
		if (content.endsWith(' ')) {
			this.pendingSpace = runXml;
		}
	}
	private writeSpace(): boolean {
		const { pendingSpace: space } = this;
		this.pendingSpace = undefined;
		if (space === undefined || this.flow.isEmpty || this.pendingBreaks) {
			return false;
		}
		this.flow.text(' ', space);
		return true;
	}
	private endLink(): void {
		if (this.inLink) {
			this.flow.mark('</w:hyperlink>');
			this.inLink = false;
			if (this.pendingSpace) {
				this.pendingSpace = '';
			}
		}
	}
	/** Ends the paragraph, if there is one. */
	private endParagraph(always = false): void {
		this.endLink();
		this.pendingSpace = undefined;
		const openBreaks = this.pendingBreaks;
		if (this.flow.isEmpty && !always && !openBreaks && !this.pendingBookmarks.length) {
			return;
		}
		this.pendingBreaks = Math.max(0, openBreaks - 1);
		if (this.pendingBreaks || this.pendingBookmarks.length) {
			const { link } = this;
			this.link = '';
			this.writePending('');
			this.link = link;
		}
		const { paragraphLook: look } = this;
		this.flow.endParagraph(propsXml(paragraphProps(look), 'p'), this.depth);
		if (look.list) {
			// what follows in the same place is no new entry of the list
			this.paragraphLook = { ...look, list: undefined, left: look.left, first: undefined };
		}
		this.paragraphLook = { ...this.paragraphLook, startsPage: undefined };
	}

	// elements
	private walk(tag: Tag, look: Look): void {
		for (const child of tag.children) {
			if (typeof child === 'string') {
				this.writeText(child, look);
			} else {
				this.element(child, look);
			}
		}
	}
	private element(tag: Tag, outer: Look): void {
		const { name } = tag;
		if (/^(head|noscript|template|object|svg|math|select|textarea|button|iframe)$/.test(name)) {
			return;
		}
		const style = this.styleFor(tag);
		if (/none/.test(String(style.display ?? '')) || style['mso-hide'] === 'all') {
			return;
		}
		this.noteBookmark(tag);
		if (name === 'br') {
			this.lineBreak(style);
		} else if (name === 'img') {
			this.picture(tag, style, outer);
		} else if (String(style['mso-list'] ?? '').toLowerCase() === 'ignore') {
			this.listMark(tag, outer);
		} else if (!BLOCK_TAGS.test(name)) {
			this.inlineElement(tag, style, outer);
		} else {
			this.endParagraph();
			if (name === 'table') {
				this.table(tag, style, outer);
			} else {
				this.block(tag, style, outer);
			}
		}
	}
	/** A place that links can lead to: its bookmark is written with the text that comes next. */
	private noteBookmark({ name, attributes }: Tag): void {
		if ((attributes.name && name === 'a') || (attributes.id && this.text.includes(`#${attributes.id}`))) {
			const bookmark = (attributes.name ?? attributes.id).slice(0, 40);
			if (!this.usedBookmarks.has(bookmark)) {
				this.usedBookmarks.add(bookmark);
				const id = this.out.nextId();
				this.pendingBookmarks.push(`${id}" w:name="${bookmark.replace(/[<>&"]/g, '_')}"/><w:bookmarkEnd w:id="${id}"/>`);
			}
		}
	}
	private lineBreak(style: XmlAttributes): void {
		if (breaksPage(style)) {
			this.endParagraph();
			this.paragraphLook = { ...this.paragraphLook, startsPage: true };
		} else {
			this.pendingSpace = undefined;
			this.pendingBreaks++;
		}
	}
	/** What Word writes for programs that know no lists: the sign of the entry as text. */
	private listMark(tag: Tag, look: Look): void {
		const listMark = textOf(tag)
			.replace(/[\s\u00a0]+/g, ' ')
			.trim();
		if (listMark) {
			this.writeText(listMark, look);
			this.flow.text('\t', this.runXml(look));
		}
	}
	private inlineElement(tag: Tag, style: XmlAttributes, outer: Look): void {
		const { name, attributes } = tag;
		const look = changedLook(outer, {
			...TAG_STYLES[name],
			...(name === 'font' ? fontStyleOf(attributes) : {}),
			...style,
		});
		const target =
			name === 'a' && !this.link && /^(https?:|mailto:|#.)/i.test(attributes.href?.trim() ?? '') ? attributes.href.trim() : '';
		if (!target) {
			this.walk(tag, look);
			return;
		}
		this.link = target;
		this.walk(tag, attributes.style || style.color ? look : changedLook(look, LINK_STYLE));
		this.endLink();
		this.link = '';
	}
	private block(tag: Tag, style: XmlAttributes, outer: Look): void {
		const { name } = tag;
		const { paragraphLook: outerLook, styleLook: outerStyleLook } = this;
		const heading = /^h(\d)$/.exec(name);
		const look = changedLook(outer, {
			...(heading
				? { 'font-weight': 'bold', 'font-size': `${HEADING_SIZES[+heading[1] - 1]}pt` }
				: name === 'pre'
					? { 'font-family': 'Courier New', 'font-size': '10pt', 'white-space': 'pre' }
					: {}),
			...style,
		});
		const background = look.background !== outer.background ? look.background : undefined;
		look.background = outer.background;
		const paragraph = (this.paragraphLook = blockLook(name, style, outerLook, look.size, background));
		if (heading) {
			this.styleLook = { ...this.usualLook, isBold: true, size: HEADING_SIZES[+heading[1] - 1] };
			paragraph.style = this.headingStyle(+heading[1]);
		}
		if (name === 'hr') {
			paragraph.bottomLine = { val: 'single', sz: 6, space: 1, color: 'auto' };
			this.endParagraph(true);
		} else if (name === 'ul' || name === 'ol') {
			this.list(tag, look, name === 'ol', style);
		} else {
			if (/^(p|h\d|li|pre)$/.test(name) && !/[^\s\u00a0]/.test(textOf(tag)) && !contains(tag, /^(img|br|table|hr)$/)) {
				this.endParagraph(true);
			} else {
				this.walk(tag, look);
				this.endParagraph(name === 'li' && !!this.paragraphLook.list);
			}
		}
		const { startsPage, list: openList } = this.paragraphLook;
		this.paragraphLook = {
			...outerLook,
			startsPage,
			// the entry has its number by now
			list: openList && outerLook.list,
		};
		this.styleLook = outerStyleLook;
	}
	private list(tag: Tag, look: Look, isNumbered: boolean, style: XmlAttributes): void {
		const level = Math.min(8, this.listDepth++);
		const kind = tag.attributes.type ?? String(style['list-style-type'] ?? style['list-style'] ?? '');
		const format = isNumbered
			? (NUMBER_FORMATS[kind] ?? NUMBER_FORMATS[kind.toLowerCase().split(/\s/)[0]] ?? 'decimal')
			: (BULLETS[kind.toLowerCase()] ?? ['\u2022', '\u25cb', '\u25aa'][level % 3]);
		const key = `${isNumbered} ${format}`;
		let id = this.listIds.get(key);
		if (id === undefined) {
			id = this.out.addList(
				Array.from({ length: 9 }, (_, index): Level => ({
					start: 1,
					format: isNumbered ? format : 'bullet',
					text: isNumbered ? `%${index + 1}.` : format,
					paragraphProps: { ind: { left: 720 * (index + 1), hanging: 360 } },
					runProps: {},
				})),
			);
			this.listIds.set(key, id);
		}
		const num = this.out.addNumbering(id, isNumbered ? [{ level, start: within(tag.attributes.start, 1, 32767) }] : []);
		const outerLook = this.paragraphLook;
		for (const child of tag.children) {
			if (typeof child === 'string') {
				if (child.trim()) {
					this.writeText(child, look);
				}
				continue;
			}
			this.paragraphLook = { ...outerLook, left: 36 * (level + 1), ...(child.name === 'li' ? { list: { num, level } } : {}) };
			this.element(child, look);
		}
		this.endParagraph();
		this.listDepth--;
	}
	private picture(tag: Tag, style: XmlAttributes, look: Look): void {
		const { attributes } = tag;
		const src = (attributes.src ?? '').trim();
		const dataUrl = /^data:image\/[\w.+-]+;base64,/i.exec(src);
		const fileName = (address: string) => decodedUrl(address).split(/[\\/]/).slice(-1)[0].toLowerCase();
		const file = dataUrl
			? undefined
			: /^cid:/i.test(src)
				? this.files.find(entry => entry.id === decodedUrl(src.slice(4)))
				: (this.files.find(entry => entry.location === src) ??
					this.files.find(entry => src && fileName(entry.location) === fileName(src)));
		const bytes = dataUrl ? Buffer.from(src.slice(dataUrl[0].length), 'base64') : file?.body;
		const name = this.out.addPicture(bytes);
		if (!name) {
			const caption = attributes.alt?.trim() || (dataUrl ? '' : fileName(src));
			if (caption) {
				const { link: outerLink } = this;
				if (!outerLink && /^https?:/i.test(src)) {
					this.link = src;
				}
				this.writeText(`[${caption.replace(/[<&]/g, '')}]`, this.link ? changedLook(look, LINK_STYLE) : look);
				if (!outerLink) {
					this.endLink();
				}
				this.link = outerLink;
			}
			return;
		}
		// a browser shows each dot as one CSS pixel, whatever density the picture names
		const pictureSize = pictureSizeOf(bytes!);
		const ratio = pictureSize ? pictureSize.h / pictureSize.w : 1;
		let width = lengthOf(style.width ?? attributes.width, 12, this.room);
		let height = lengthOf(style.height ?? attributes.height, 12, NaN);
		width ??= height ? height / ratio : (pictureSize?.w ?? 96) * 0.75;
		height ??= width * ratio;
		const scale = Math.min(1, this.room / width);
		this.writeSpace();
		this.writePending('');
		this.flow.run(
			this.out.imageXml(
				this.flow.part,
				name,
				Math.max(1, Math.round(width * scale * 12700)),
				Math.max(1, Math.round(height * scale * 12700)),
				{
					alt: attributes.alt,
				},
			),
		);
	}

	// tables
	/** The rows of a table and the widths of its columns. What the table is called is written on the way. */
	private rowsOf(tag: Tag, outer: Look): { rows: TableRow[]; colWidths: string[] } {
		const rows: TableRow[] = [];
		const colWidths: string[] = [];
		const collectRows = (parent: Tag, isHeader: boolean) => {
			for (const child of parent.children) {
				if (typeof child === 'string') {
					continue;
				}
				if (child.name === 'tr') {
					rows.push({ tag: child, isHeader });
				} else if (child.name === 'caption') {
					this.element(child, outer);
				} else if (child.name === 'col') {
					for (let count = within(child.attributes.span, 1, 63); count; count--) {
						colWidths.push(child.attributes.width ?? String(this.styleFor(child).width ?? ''));
					}
				} else {
					collectRows(child, child.name === 'thead');
				}
			}
		};
		collectRows(tag, false);
		return { rows, colWidths };
	}
	private table(tag: Tag, style: XmlAttributes, outer: Look): void {
		const { rows, colWidths } = this.rowsOf(tag, outer);
		if (this.depth > 5) {
			rows.forEach(row =>
				row.tag.children.forEach(cell => {
					if (typeof cell !== 'string') {
						this.walk(cell, outer);
						this.endParagraph();
					}
				}),
			);
			return;
		}
		const grid = gridOf(rows);
		const colCount = columnCount(grid);
		if (!colCount) {
			return;
		}
		const tableWidth = lengthOf(style.width ?? tag.attributes.width, outer.size, this.room);
		const edges = edgesOf(grid, colCount, colWidths, cell => this.styleFor(cell), {
			tableWidth,
			room: this.room,
			fontSize: outer.size,
		});
		const firstCell = grid[0][0]?.tag;
		const padding =
			tag.attributes.cellpadding !== undefined
				? (lengthOf(tag.attributes.cellpadding) ?? 0)
				: firstCell
					? (sideLength(this.styleFor(firstCell), 'padding', 3, 12) ?? 5.4)
					: 5.4;
		const { paragraphLook: outerLook, room: outerRoom, listDepth: outerListDepth, styleLook: outerStyleLook } = this;
		this.listDepth = 0;
		this.styleLook = this.usualLook;
		this.depth++;
		const table: OpenTable = {
			style,
			outer,
			props: tablePropsOf(tag, style, padding, outerLook.align === 'center'),
			left: Math.max(0, outerLook.left),
			edges,
			padding,
		};
		grid.forEach((gridRow, index) => this.tableRow(rows[index], gridRow, table));
		this.depth--;
		this.flow.endTable(this.depth, 120);
		this.paragraphLook = outerLook;
		this.room = outerRoom;
		this.listDepth = outerListDepth;
		this.styleLook = outerStyleLook;
	}
	private tableRow(row: TableRow, gridRow: readonly GridCell[], table: OpenTable): void {
		const rowStyle = this.styleFor(row.tag);
		const rowLook = changedLook({ ...changedLook(table.outer, table.style), background: undefined }, rowStyle);
		const rowHeight = lengthOf(rowStyle.height ?? row.tag.attributes.height, 12, NaN);
		const rowProps: Props = {};
		if (rowHeight) {
			rowProps.trHeight = { val: twips(Math.min(rowHeight, 1500)), hRule: 'atLeast' };
		}
		if (row.isHeader) {
			rowProps.tblHeader = {};
		}
		const cells = gridRow.map(gridCell => this.tableCell(gridCell, rowStyle, rowLook, table));
		if (cells.length) {
			this.flow.endRow(this.depth, {
				left: twips(table.left + table.edges[gridRow[0].col]),
				props: rowProps,
				tableProps: table.props,
				cells,
			});
		}
	}
	private tableCell(gridCell: GridCell, rowStyle: XmlAttributes, rowLook: Look, table: OpenTable): Cell {
		const { edges } = table;
		const cellStyle = gridCell.tag ? this.styleFor(gridCell.tag) : {};
		const cellLook = changedLook(
			{ ...rowLook, isBold: rowLook.isBold || gridCell.tag?.name === 'th' },
			{ ...cellStyle, 'vertical-align': undefined },
		);
		const fill = cellLook.background ?? rgbOf(String(table.style.background ?? table.style['background-color'] ?? ''));
		cellLook.background = undefined;
		if (gridCell.tag) {
			const align = /^(left|right|center|justify)$/.exec(
				String(cellStyle['text-align'] ?? rowStyle['text-align'] ?? (gridCell.tag.name === 'th' ? 'center' : '')).toLowerCase(),
			)?.[0];
			this.paragraphLook = { left: 0, right: 0, align: align === 'justify' ? 'both' : align };
			this.room = Math.max(18, edges[gridCell.col + gridCell.span] - edges[gridCell.col] - table.padding * 2);
			this.walk(gridCell.tag, cellLook);
			this.endParagraph();
		}
		this.flow.endCell(this.depth);
		return {
			right: twips(table.left + (edges[gridCell.col + gridCell.span] ?? edges[edges.length - 1])),
			props: cellPropsOf(cellStyle, rowStyle, fill),
			merge: gridCell.merge,
		};
	}
}
function fontStyleOf(attributes: Tag['attributes']): XmlAttributes {
	return {
		...(attributes.color ? { color: attributes.color } : {}),
		...(attributes.face ? { 'font-family': attributes.face } : {}),
		...(attributes.size
			? {
					'font-size': `${FONT_SIZES[Math.max(0, Math.min(6, (/^[+-]/.test(attributes.size) ? 3 : 0) + (parseInt(attributes.size) || 3) - 1))]}pt`,
				}
			: {}),
	};
}
const decodedUrl = (text: string): string => {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
};
