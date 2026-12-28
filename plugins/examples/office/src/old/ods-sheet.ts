import { attribute, childrenNamed, parseXml, tagOf, walk, Xml } from '../core/xml';
import { Area, areaName, cellName, MAX_COLS, MAX_ROWS } from '../engine/formula';
import { cellValue } from './ods-cell';
import { addCheck } from './ods-checks';
import { OdsDrawings } from './ods-drawings';
import type { OdsFile } from './ods-file';
import { addPage, PageParts } from './ods-page';
import { addRules } from './ods-rules';
import { pointsOf, Props, attributesOf } from './ods-styles';
import { textIn } from './ods-texts';
import type { SheetOut } from './xlsx-out';

/** A tag with what is needed of it; `rest`: its attributes. */
interface Tag {
	index: number;
	isClosing: boolean;
	name: string;
	rest: string;
	isEmpty: boolean;
}
/** Rows that are written once and stand for `times` of them. */
interface RowRun {
	row: number;
	times: number;
	/** The look of its cells that have none of their own. */ look: number | undefined;
	/** So many rows without anything in them that none is written. */ isBlankRest: boolean;
}
/** Beyond this many copies only what is said of all of them matters. */
const MANY = 1000;
const USUAL_COLUMN_WIDTH = 64.01;
const isHiddenIn = (properties: Props) => /^(collapse|filter)$/.test(properties['table:visibility'] ?? '');

/** Reads one sheet tag by tag, since as a tree it could be too large. */
export class OdsSheetReader {
	private row = 0;
	private col = 0;
	private readonly tags = /<(\/?)([\w-]+:[\w-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
	/** The style of the whole sheet. */
	private readonly style: Props;
	private readonly colLooks: { from: number; to: number; look: number }[] = [];
	/** In pixels, by column. */
	private readonly widths: number[] = [];
	/** The groups that are open where the reading is; what counts is how many. */
	private rowGroupDepth = 0;
	private colGroupDepth = 0;
	private readonly page: PageParts = { rowBreaks: [], colBreaks: [] };
	private readonly checkedAreas = new Map<string, Area[]>();
	/** What lies on the cells, with the cell it hangs on; its place depends on rows and columns that come after it. */
	private readonly drawings: { element: Xml; row: number; col: number }[] = [];
	/** `own`: the attributes of its table. */
	constructor(
		private readonly file: OdsFile,
		private readonly sheet: SheetOut,
		private readonly own: Props,
	) {
		this.style = file.styles.propertiesOf('table', own['table:style-name']);
	}

	/** `from`, `to`: where its content stands in the file. */
	read(from: number, to: number): void {
		const { file, sheet } = this;
		this.readOwn();
		this.readViewSettings();
		this.tags.lastIndex = from;
		for (let tag = this.nextTag(); tag && tag.index < to; tag = this.nextTag()) {
			this.readTag(tag);
		}
		for (const [name, areas] of this.checkedAreas) {
			addCheck(file, sheet, file.checks.get(name), joinedAreas(areas));
		}
		const drawings = new OdsDrawings(file, sheet, this.widths);
		for (const { element, row, col } of this.drawings) {
			drawings.add(element, row, col);
		}
		addPage(file, sheet, this.own, this.style['style:master-page-name'], this.page);
	}
	private readOwn(): void {
		const { sheet, style } = this;
		const tab = style['table:tab-color'] ?? style['tableooo:tab-color'];
		if (style['table:display'] === 'false') {
			sheet.state = 'hidden';
		}
		if (/^#[\da-f]{6}$/i.test(tab ?? '')) {
			sheet.tab = tab.slice(1).toUpperCase();
		}
		if (this.own['table:protected'] === 'true') {
			sheet.protection = { sheet: 1, objects: 1, scenarios: 1 };
		}
		if (style['style:writing-mode'] === 'rl-tb') {
			sheet.view.rightToLeft = 1;
		}
		if (sheet.index === this.file.out.active) {
			sheet.view.tabSelected = 1;
		}
	}
	/** Frozen rows and columns, zoom, and what is not shown. */
	private readViewSettings(): void {
		const { sheet } = this;
		const settings = this.file.viewSettings.get(this.own['table:name']);
		if (!settings) {
			return;
		}
		const numberOf = (key: string) => +(settings.get(key) ?? 0) || 0;
		const cols = numberOf('HorizontalSplitMode') === 2 ? numberOf('HorizontalSplitPosition') : 0;
		const rows = numberOf('VerticalSplitMode') === 2 ? numberOf('VerticalSplitPosition') : 0;
		if (cols || rows) {
			sheet.pane = {
				xSplit: cols || undefined,
				ySplit: rows || undefined,
				topLeftCell: cellName(rows ? numberOf('PositionBottom') : 0, cols ? numberOf('PositionRight') : 0),
				activePane: cols && rows ? 'bottomRight' : cols ? 'topRight' : 'bottomLeft',
				state: 'frozen',
			};
		}
		const zoom = numberOf('ZoomValue');
		if (zoom >= 10 && zoom <= 400 && zoom !== 100) {
			sheet.view.zoomScale = zoom;
		}
		if (settings.get('ShowGrid') === 'false') {
			sheet.view.showGridLines = 0;
		}
		if (settings.get('ShowZeroValues') === 'false') {
			sheet.view.showZeros = 0;
		}
		if (settings.get('HasColumnRowHeaders') === 'false') {
			sheet.view.showRowColHeaders = 0;
		}
	}

	// --- tag by tag ---
	private nextTag(): Tag | undefined {
		const match = this.tags.exec(this.file.content);
		return match ? { index: match.index, isClosing: !!match[1], name: match[2], rest: match[3], isEmpty: !!match[4] } : undefined;
	}
	/** The whole element of a tag; the reading goes on behind it. */
	private takeElement({ index, name, isEmpty }: Tag): Xml {
		const { content } = this.file;
		const close = `</${name}>`;
		const end = isEmpty ? this.tags.lastIndex : this.file.next(close, this.tags.lastIndex) + close.length;
		this.tags.lastIndex = end;
		return parseXml(content.slice(index, end)).children[0];
	}
	private readTag(tag: Tag): void {
		if (tag.isClosing) {
			this.readClosingTag(tag.name);
			return;
		}
		switch (tag.name) {
			case 'table:table-row-group':
				this.rowGroupDepth += tag.isEmpty ? 0 : 1;
				break;
			case 'table:table-column-group':
				this.colGroupDepth += tag.isEmpty ? 0 : 1;
				break;
			case 'table:table-header-rows':
				this.page.repeatedRows = [this.row, this.row];
				break;
			case 'table:table-header-columns':
				this.page.repeatedCols = [this.col, this.col];
				break;
			case 'table:table-column':
				this.readColumns(attributesOf(tag.rest));
				break;
			case 'table:table-row':
				this.readRows(tag);
				break;
			case 'table:shapes':
				for (const element of this.takeElement(tag).children) {
					this.drawings.push({ element, row: -1, col: -1 });
				}
				break;
			case 'table:named-expressions':
				this.file.addNames(this.takeElement(tag), this.sheet.index);
				break;
			case 'calcext:conditional-formats':
				addRules(this.file, this.sheet, this.takeElement(tag));
				break;
			case 'calcext:sparkline-groups':
				this.takeElement(tag);
				this.file.out.lost.add('drawings');
				break;
			case 'office:forms':
			case 'table:table-source':
			case 'table:scenario':
				this.takeElement(tag);
				break;
		}
	}
	private readClosingTag(name: string): void {
		switch (name) {
			case 'table:table-row-group':
				this.rowGroupDepth = Math.max(0, this.rowGroupDepth - 1);
				break;
			case 'table:table-column-group':
				this.colGroupDepth = Math.max(0, this.colGroupDepth - 1);
				break;
			case 'table:table-header-rows':
				if (this.page.repeatedRows) {
					this.page.repeatedRows[1] = this.row - 1;
				}
				break;
			case 'table:table-header-columns':
				if (this.page.repeatedCols) {
					this.page.repeatedCols[1] = this.col - 1;
				}
				break;
		}
	}
	/** The look that cells of a row or column have where nothing is said; undefined when that is the usual one. */
	private defaultLook(properties: Props): number | undefined {
		const name = properties['table:default-cell-style-name'];
		return name && name !== 'Default' ? this.file.styles.lookId(name) : undefined;
	}
	private readColumns(properties: Props): void {
		const { sheet, col } = this;
		const count = Math.min(MAX_COLS - col, +(properties['table:number-columns-repeated'] ?? 1));
		const style = this.file.styles.propertiesOf('table-column', properties['table:style-name']);
		const points = pointsOf(style['style:column-width']) ?? USUAL_COLUMN_WIDTH;
		const look = this.defaultLook(properties) ?? 0;
		const isHidden = isHiddenIn(properties);
		if (count <= 0) {
			return;
		}
		this.colLooks.push({ from: col, to: col + count - 1, look });
		for (let i = 0; i < Math.min(count, MANY); i++) {
			this.widths[col + i] = isHidden ? 0 : (points * 4) / 3;
		}
		if (style['fo:break-before'] === 'page' && col) {
			this.page.colBreaks.push(col);
		}
		if (count < MANY || look || isHidden) {
			sheet.cols.push({
				min: col + 1,
				max: col + count,
				width: +((points * 4) / 3 / 7).toFixed(4),
				customWidth: 1,
				style: look || undefined,
				hidden: isHidden ? 1 : undefined,
				outlineLevel: this.colGroupDepth || undefined,
			});
		}
		this.col += count;
	}

	// --- rows and cells ---
	private readRows(tag: Tag): void {
		const { content } = this.file;
		const close = '</table:table-row>';
		const start = this.tags.lastIndex;
		const end = tag.isEmpty ? start : this.file.next(close, start);
		const innerXml = tag.isEmpty ? '' : content.slice(start, end);
		this.tags.lastIndex = tag.isEmpty ? start : end + close.length;
		const properties = attributesOf(tag.rest);
		const times = Math.min(MAX_ROWS - this.row, +(properties['table:number-rows-repeated'] ?? 1));
		const run: RowRun = {
			row: this.row,
			times,
			look: this.defaultLook(properties),
			isBlankRest: times > MANY && !/office:value|table:formula|<text:/.test(innerXml),
		};
		const cells = innerXml
			? parseXml(`<x>${innerXml}</x>`).children[0].children.filter(child => /^table:(covered-)?table-cell$/.test(child.name))
			: [];
		this.writeRowProps(run, properties);
		let col = 0;
		for (const cell of cells) {
			const attributes = attributesOf(tagOf(cell));
			const count = Math.min(MAX_COLS - col, +(attributes['table:number-columns-repeated'] ?? 1));
			if (count <= 0) {
				break;
			}
			this.readCell(run, cell, attributes, col, count);
			col += count;
		}
		this.row += times;
	}
	private writeRowProps({ row, times, isBlankRest }: RowRun, properties: Props): void {
		const { sheet } = this;
		const style = this.file.styles.propertiesOf('table-row', properties['table:style-name']);
		const points = pointsOf(style['style:row-height']);
		if (style['fo:break-before'] === 'page' && row) {
			this.page.rowBreaks.push(row);
		}
		const hasOwnHeight = points !== undefined && style['style:use-optimal-row-height'] !== 'true';
		const rowProps = {
			ht: points === undefined ? undefined : +points.toFixed(2),
			customHeight: hasOwnHeight ? 1 : undefined,
			hidden: isHiddenIn(properties) ? 1 : undefined,
			outlineLevel: this.rowGroupDepth || undefined,
		};
		if (!isBlankRest) {
			for (let i = 0; i < times; i++) {
				sheet.rows.set(row + i, rowProps);
			}
		} else if (row === 0 && points !== undefined) {
			sheet.defaults.defaultRowHeight = rowProps.ht!;
		}
	}
	/** A cell that stands for `count` columns of all rows of the run. */
	private readCell(run: RowRun, cell: Xml, attributes: Props, col: number, count: number): void {
		const { file, sheet } = this;
		const { row, times } = run;
		const area = { r1: row, r2: row + times - 1, c1: col, c2: col + count - 1 };
		const isCovered = cell.name === 'table:covered-table-cell';
		this.readBesides(cell, attributes, area, isCovered);
		const styleName = attributes['table:style-name'];
		const formula = attributes['table:formula'];
		const isEmpty = attributes['office:value-type'] === undefined && formula === undefined;
		const isPlain = styleName === undefined || styleName === 'Default';
		if (run.isBlankRest || (isEmpty && count > MANY && isPlain)) {
			return;
		}
		file.countCopies(Math.min(count, MANY) * times - 1);
		const look = styleName !== undefined ? file.styles.lookId(styleName) : undefined;
		const hasValue = !isCovered && !isEmpty;
		const value = hasValue ? cellValue(file, cell, attributes) : undefined;
		const written = formula === undefined ? undefined : file.formula(formula);
		if (formula !== undefined && written === undefined) {
			file.out.lost.add('formulas');
		}
		if (hasValue) {
			this.addLink(cell, area);
		}
		if (isEmpty && look === undefined && run.look === undefined) {
			return;
		}
		const arrayArea = written === undefined ? undefined : arrayAreaOf(attributes, row, col);
		for (let j = 0; j < Math.min(count, MANY); j++) {
			const usualLook = run.look ?? this.colLooks.find(({ from, to }) => col + j >= from && col + j <= to)?.look ?? 0;
			const cellLook = look ?? usualLook;
			for (let i = 0; i < times; i++) {
				sheet.put(row + i, col + j, cellLook, value, written, arrayArea, !cellLook && usualLook !== 0);
			}
		}
	}
	/** What belongs to a cell besides its value: checks, notes, drawings, and the cells it is merged with. */
	private readBesides(cell: Xml, attributes: Props, area: Area, isCovered: boolean): void {
		const { sheet } = this;
		const { r1: row, c1: col } = area;
		const checkName = attributes['table:content-validation-name'];
		if (checkName) {
			const areas = this.checkedAreas.get(checkName) ?? [];
			areas.push(area);
			this.checkedAreas.set(checkName, areas);
		}
		for (const child of cell.children) {
			if (child.name === 'office:annotation') {
				const text = childrenNamed(child, 'p').map(textIn).join('\n');
				if (text) {
					sheet.ops.push({ t: 'note', s: sheet.id, r: row, c: col, text });
				}
			} else if (child.name.startsWith('draw:')) {
				this.drawings.push({ element: child, row, col });
			}
		}
		const colSpan = +(attributes['table:number-columns-spanned'] ?? 1);
		const rowSpan = +(attributes['table:number-rows-spanned'] ?? 1);
		if ((colSpan > 1 || rowSpan > 1) && !isCovered) {
			sheet.merges.push(`${cellName(row, col)}:${cellName(row + rowSpan - 1, col + colSpan - 1)}`);
		}
	}
	/** The first link in a cell's text; Excel has one for the whole cell. */
	private addLink(cell: Xml, area: Area): void {
		const link = [...walk(cell)].find(element => element.name === 'text:a');
		const target = attribute(link, 'href');
		if (target) {
			const to = target[0] === '#' ? `#${this.file.place(target.slice(1)) ?? target.slice(1)}` : target;
			this.sheet.links.push({ area, to });
		}
	}
}

/** The cells that a formula fills as one. */
function arrayAreaOf(attributes: Props, row: number, col: number): string | undefined {
	const cols = attributes['table:number-matrix-columns-spanned'];
	const rows = attributes['table:number-matrix-rows-spanned'] ?? 1;
	return cols ? areaName({ r1: row, c1: col, r2: row + +rows - 1, c2: col + +cols - 1 }) : undefined;
}
/** Areas that lie under each other as one. */
function joinedAreas(areas: Area[]): Area[] {
	const joined: Area[] = [];
	const last = new Map<string, Area>();
	for (const area of areas) {
		const columns = `${area.c1},${area.c2}`;
		const above = last.get(columns);
		if (above && above.r2 === area.r1 - 1) {
			above.r2 = area.r2;
		} else {
			const copy = { ...area };
			last.set(columns, copy);
			joined.push(copy);
		}
	}
	return joined;
}
