import type { Book } from './book';
import { spillMark } from './dynamic';
import { areaName, cellName, covers, cellArea, MAX_COLS, movedArea, parseArea } from './formula';
import { Block, blockKey, richValueOf, slotOf, KIND, MEMBER, RECALCULATED, SET, STALE, T_BOOL, T_ERR, T_NUM, T_STR } from './grid';
import { marksXml } from './marks';
import { cellText, colWidth, RELATIONS_NS, relationsPrefixOf } from './ooxml';
import { richXml } from './rich';
import { pageXml, sheetPr } from './page';
import { place } from './place';
import type { Meta, Prop, Sheet, Spread } from './sheet';
import { filterXml } from './sift';
import { forFile } from './spelling';
import { ERRORS, VALUE } from './values';
import { carried, movedIndex, Moves } from './xlsx-moves';
import { DataSpan, dataSpan, RawCell, scanRows } from './xlsx-rows';
import { attribute, childNamed, childrenNamed, localName, numberAttribute, parseXml, rawOf, tagOf, withAttrs, Xml } from '../core/xml';
import { escapeText, Package } from '../core/zip';

const ORDER =
	'sheetPr dimension sheetViews sheetFormatPr cols sheetData sheetCalcPr sheetProtection protectedRanges scenarios autoFilter sortState dataConsolidate customSheetViews mergeCells phoneticPr conditionalFormatting dataValidations hyperlinks printOptions pageMargins pageSetup headerFooter rowBreaks colBreaks customProperties cellWatches ignoredErrors smartTags drawing legacyDrawing legacyDrawingHF drawingHF picture oleObjects controls webPublishItems tableParts extLst'.split(
		' ',
	);
/** What a sheet's part has besides its cells: elements to put in, by name. */
type Elements = Map<string, string>;
type Attributes = Record<string, string | number | undefined>;

/** Changes what is beside the cells of a sheet's part; the cells, which may be very many, are not read for it. `edit` gives the part's text without them. */
export function editBesideCells(xml: string, edit: (root: Xml) => string, newCells?: string, span = dataSpan(xml)): string {
	const mark = `<${span.prefix}sheetData/>`;
	const edited = edit(parseXml(xml.slice(0, span.start) + mark + xml.slice(span.end)).children[0]);
	const at = edited.indexOf(mark);
	return edited.slice(0, at) + (newCells ?? xml.slice(span.start, span.end)) + edited.slice(at + mark.length);
}
export const placeBesideCells = (
	xml: string,
	elements: (root: Xml) => ReadonlyMap<string, string>,
	newCells?: string,
	span?: DataSpan,
): string => editBesideCells(xml, root => place(root.source, root, elements(root), ORDER), newCells, span);
function linksXml(pkg: Package, part: string, root: Xml, prefix: string, sheet: Sheet): string {
	const { links } = sheet.meta;
	const relations = pkg.relations(part);
	const relPrefix = relationsPrefixOf(root);
	if (!links.length) {
		return '';
	}
	const ids = new Map([...relations].filter(([, r]) => r.type === 'hyperlink').map(([id, r]) => [r.target, id]));
	const elements = links.map(link => {
		const hash = link.to.indexOf('#');
		const place = hash >= 0 ? link.to.slice(hash + 1) : '';
		const address = hash >= 0 ? link.to.slice(0, hash) : link.to;
		let id = address ? (ids.get(link.to) ?? ids.get(address)) : undefined;
		let location = address && ids.has(link.to) ? undefined : place;
		if (address && !id) {
			ids.set(link.to, (id = pkg.relate(part, 'hyperlink', link.to, true)));
			location = undefined;
		}
		return withAttrs(`<${prefix}hyperlink${id && !relPrefix ? ` xmlns:r="${RELATIONS_NS}"` : ''}/>`, {
			ref: areaName(link.area),
			...(id ? { [`${relPrefix ?? 'r'}:id`]: id } : {}),
			location: location || undefined,
			tooltip: link.tip,
		});
	});
	return `<${prefix}hyperlinks>${elements.join('')}</${prefix}hyperlinks>`;
}
/** The name of the table a cell is in. */
const tableAt = (book: Book, sheet: Sheet, r: number, c: number): string | undefined =>
	book.tables.find(table => table.s === sheet.id && covers(table.area, cellArea(r, c)))?.name;
const hasSharedFormula = (rowXml: string): boolean => /<[^>]*\st\s*=\s*["']shared["']/.test(rowXml);

/** The text of a sheet's rows as its file has them, by kept row. */
class OldRows {
	private readonly starts: number[] = [];
	private readonly ends: number[] = [];
	private readonly indexOf: Int32Array;
	/** Without it a row's place comes from those before it: it cannot go elsewhere, or follow a new one, as it is. */ allNumbered = true;
	constructor(
		private readonly xml: string,
		span: DataSpan,
		rowCount: number,
	) {
		this.indexOf = new Int32Array(rowCount).fill(-1);
		scanRows(xml, span.from, span.to, span.prefix, {
			row: (r, start, _open, isNumbered) => {
				this.allNumbered &&= isNumbered;
				if (r < this.indexOf.length) {
					this.indexOf[r] = this.starts.length;
				}
				this.starts.push(start);
				return false;
			},
			cell: () => {},
			end: end => {
				this.ends.push(end);
			},
		});
	}
	/** Where the row's text begins and ends; undefined when the file has none. */
	spanOf(keptRow: number): readonly [number, number] | undefined {
		const i = keptRow < this.indexOf.length ? this.indexOf[keptRow] : -1;
		return i >= 0 ? [this.starts[i], this.ends[i]] : undefined;
	}
	textOf(keptRow: number): string | undefined {
		const span = this.spanOf(keptRow);
		return span && this.xml.slice(...span);
	}
}
/** Rows as they are put together again; those that follow each other in the file are cut out of it in one piece. */
class RowsText {
	private readonly pieces: string[] = [];
	private runStart = -1;
	private runEnd = -1;
	constructor(private readonly xml: string) {}
	copy([start, end]: readonly [number, number]): void {
		if (this.runStart >= 0 && this.runEnd === start) {
			this.runEnd = end;
			return;
		}
		this.endRun();
		this.runStart = start;
		this.runEnd = end;
	}
	add(rowXml: string): void {
		this.endRun();
		this.pieces.push(rowXml);
	}
	private endRun(): void {
		if (this.runStart >= 0) {
			this.pieces.push(this.xml.slice(this.runStart, this.runEnd));
			this.runStart = -1;
		}
	}
	join(): string {
		this.endRun();
		return this.pieces.join('');
	}
}

/** Writes one sheet: rows nobody touched keep their text, in the others only the cells that changed are written anew. */
export class SheetWriter {
	/** Whether a formula is new, or its value may be another one now. */ hasFormulas = false;
	private spillMark?: string;
	/** The columns of the blocks there are, by the row of the blocks. */ private readonly bands = new Map<number, number[]>();
	/** What the names of the part's elements have before them. */ private prefix = '';
	constructor(
		private readonly pkg: Package,
		private readonly part: string,
		private readonly book: Book,
		private readonly sheet: Sheet,
		/** What the sheet was in the file; undefined for a new one. */ private readonly before: Meta | undefined,
		private readonly moves: Moves,
		/** How many of the book's texts the file has in its own list. */ private readonly fileStrings: number,
		/** Elements that other parts of the writer made. */ private readonly beside: ReadonlyMap<string, string>,
	) {}
	/** The part's new text; undefined when nothing of it has changed. */
	write(xml: string): string | undefined {
		const { before } = this;
		const { meta } = this.sheet;
		const touched = this.touchedRows();
		if (before === meta && !touched.size && !this.moves.hasMoves) {
			return undefined;
		}
		for (const [keptRow, prop] of meta.rowProps) {
			if (before?.rowProps.get(keptRow) !== prop) {
				touched.add(keptRow);
			}
		}
		if (meta.shifts.length) {
			this.hasFormulas = true;
		}
		const span = dataSpan(xml);
		this.prefix = span.prefix;
		const rowCount = Math.max(meta.usedR, before?.usedR ?? 0) + 1;
		const body = this.rowsXml(xml, new OldRows(xml, span, rowCount), touched);
		const { prefix } = this;
		return placeBesideCells(
			xml,
			root => this.elements(root),
			body ? `<${prefix}sheetData>${body}</${prefix}sheetData>` : `<${prefix}sheetData/>`,
			span,
		);
	}

	// --- rows ---
	/** The kept rows with cells that were written to. */
	private touchedRows(): Set<number> {
		const touched = new Set<number>();
		for (const [key, block] of this.sheet.blocks) {
			const band = Math.floor(key / 2048);
			let blockCols = this.bands.get(band);
			if (!blockCols) {
				this.bands.set(band, (blockCols = []));
			}
			blockCols.push(key % 2048);
			if (block.touchedRows || !this.before) {
				for (let i = 0; i < 64; i++) {
					if (!this.before || block.touchedRows![i]) {
						touched.add(band * 64 + i);
					}
				}
			}
		}
		return touched;
	}
	private rowsXml(xml: string, oldRows: OldRows, touched: ReadonlySet<number>): string {
		const { rows, cols, shifts, usedR } = this.sheet.meta;
		/* places in all formulas have to be written anew */ const isMoved = this.moves.anyRenamed || shifts.length > 0;
		const isSharedChanged = !isMoved && this.changesSharedFormula(oldRows, touched);
		const text = new RowsText(xml);
		for (let r = 0; r < usedR; r++) {
			const keptRow = rows.keptAt(r);
			const span = oldRows.spanOf(keptRow);
			const isTouched = touched.has(keptRow);
			if (!span && !isTouched) {
				continue;
			}
			if (span && !isTouched && oldRows.allNumbered) {
				const hasFormula = (isMoved || isSharedChanged) && this.hasFormula(xml.slice(...span));
				if (
					(rows.isPlain && cols.isPlain && !hasFormula) ||
					(isSharedChanged && hasFormula && !hasSharedFormula(xml.slice(...span)))
				) {
					text.copy(span);
					continue;
				}
				if (cols.isPlain && !hasFormula) {
					const rowXml = xml.slice(...span);
					text.add(
						r === keptRow
							? rowXml
							: rowXml.replace(/(<(?:[\w.-]+:)?(?:row|c)\s(?:[^>]*?\s)?r\s*=\s*["'][A-Za-z]*)\d+/g, `$1${r + 1}`),
					);
					continue;
				}
			}
			text.add(this.rowXml(r, keptRow, oldRows.textOf(keptRow), isMoved || isSharedChanged));
		}
		return text.join();
	}
	/** Whether a formula was changed that others in the file share: these have to say theirs in full then. */
	private changesSharedFormula(oldRows: OldRows, touched: ReadonlySet<number>): boolean {
		let isChanged = false;
		for (const keptRow of touched) {
			const rowXml = oldRows.textOf(keptRow);
			if (rowXml === undefined || !hasSharedFormula(rowXml)) {
				continue;
			}
			scanRows(rowXml, 0, rowXml.length, this.prefix, {
				row: () => true,
				cell: rawCell => {
					if (
						rawCell.formulaStart >= 0 &&
						/\st\s*=\s*["']shared["']/.test(rowXml.slice(rawCell.formulaStart, rawCell.formulaOpen))
					) {
						const block = this.sheet.blocks.get(blockKey(keptRow, rawCell.c));
						if (block && block.kinds[slotOf(keptRow, rawCell.c)] & SET) {
							isChanged = true;
						}
					}
				},
			});
		}
		return isChanged;
	}
	/** Looks at the row's own text only: a search in the whole sheet would go to its end for every row without a formula. */
	private hasFormula(rowXml: string): boolean {
		const tag = `<${this.prefix}f`;
		for (let i = rowXml.indexOf(tag); i >= 0; i = rowXml.indexOf(tag, i + 1)) {
			if (/[\s/>]/.test(rowXml.charAt(i + tag.length))) {
				return true;
			}
		}
		return false;
	}
	/** A row written anew; `oldXml`: its text in the file. */
	private rowXml(r: number, keptRow: number, oldXml: string | undefined, rewritesFormulas: boolean): string {
		const { sheet, prefix } = this;
		const { meta } = sheet;
		const oldCells = new Map<number, RawCell>();
		let tag = `<${prefix}row r="${r + 1}">`;
		if (oldXml) {
			scanRows(oldXml, 0, oldXml.length, prefix, {
				row: (_, start, open) => {
					tag = oldXml.slice(start, open).replace(/\s*\/>$/, '>');
				},
				cell: rawCell => {
					oldCells.set(rawCell.c, { ...rawCell });
				},
			});
		}
		let cellsXml = '';
		for (const c of this.colsOf(keptRow, oldCells)) {
			const keptCol = meta.cols.keptAt(c);
			const block = sheet.blocks.get(blockKey(keptRow, keptCol))!;
			cellsXml += this.cellXml(r, c, block, slotOf(keptRow, keptCol), oldCells.get(keptCol), oldXml ?? '', rewritesFormulas);
		}
		const prop = meta.rowProps.get(keptRow);
		const oldProp = this.before?.rowProps.get(keptRow);
		if (!cellsXml && prop === undefined && !oldXml) {
			return '';
		}
		const rowTag = withAttrs(tag, {
			r: r + 1,
			spans: undefined,
			...(prop === oldProp ? {} : this.changedProps(prop, oldProp)),
		});
		return cellsXml ? `${rowTag}${cellsXml}</${prefix}row>` : rowTag.replace(/\s*>$/, '/>');
	}
	/** The columns a row has cells in, from the left. */
	private colsOf(keptRow: number, oldCells: ReadonlyMap<number, RawCell>): number[] {
		const { blocks, meta } = this.sheet;
		const cols: number[] = [];
		for (const blockCol of this.bands.get(keptRow >> 6) ?? []) {
			const block = blocks.get((keptRow >> 6) * 2048 + blockCol)!;
			for (let i = 0; i < 8; i++) {
				const slot = (keptRow & 63) * 8 + i;
				const keptCol = blockCol * 8 + i;
				if (block.kinds[slot] & KIND || block.styles[slot] || block.formulas?.[slot] || oldCells.has(keptCol)) {
					const c = meta.cols.shownAt(keptCol);
					if (c >= 0) {
						cols.push(c);
					}
				}
			}
		}
		return cols.sort((a, b) => a - b);
	}
	private changedProps(prop: Prop | undefined, oldProp: Prop | undefined): Attributes {
		const attributes: Attributes = {};
		if (prop?.size !== oldProp?.size) {
			attributes.ht = prop?.size === undefined ? undefined : +(prop.size * 0.75).toFixed(4);
			attributes.customHeight = prop?.size === undefined ? undefined : 1;
		}
		if (!!prop?.hidden !== !!oldProp?.hidden) {
			attributes.hidden = prop?.hidden ? 1 : undefined;
		}
		if (prop?.level !== oldProp?.level) {
			attributes.outlineLevel = prop?.level;
		}
		if (!!prop?.folded !== !!oldProp?.folded) {
			attributes.collapsed = prop?.folded ? 1 : undefined;
		}
		if (prop?.style !== oldProp?.style) {
			attributes.s = prop?.style && this.book.styles.inFile(prop.style);
			attributes.customFormat = prop?.style ? 1 : undefined;
		}
		return attributes;
	}

	// --- cells ---
	private cellXml(
		r: number,
		c: number,
		block: Block,
		i: number,
		old: RawCell | undefined,
		rowXml: string,
		rewritesFormulas: boolean,
	): string {
		const { prefix } = this;
		const flags = block.kinds[i];
		const formulaId = block.formulas?.[i] ?? 0;
		const style = this.book.styles.inFile(block.styles[i]);
		const name = cellName(r, c);
		const hadFormula = !!old && old.formulaStart >= 0;
		const rewrites = rewritesFormulas && hadFormula;
		if (flags & (RECALCULATED | STALE) || (flags & SET && (formulaId || hadFormula))) {
			this.hasFormulas = true;
		}
		const newTag = `<${prefix}c r="${name}"${style ? ` s="${style}"` : ''}>`;
		const oldTag = old && rowXml.slice(old.start, old.open);
		const isKept = !!old && !(flags & (SET | RECALCULATED)) && !rewrites;
		if (isKept && old.style === style && oldTag!.includes(` r="${name}"`)) {
			return rowXml.slice(old.start, old.end);
		}
		const openTag = () => (oldTag ? withAttrs(oldTag.replace(/\s*\/>$/, '>'), { r: name, s: style || undefined }) : newTag);
		if (isKept) {
			return old.open === old.end ? openTag().replace(/>$/, '/>') : openTag() + rowXml.slice(old.open, old.end);
		}
		const oldFormula = hadFormula ? rowXml.slice(old.formulaStart, old.formulaEnd) : undefined;
		const oldFormulaTag = hadFormula ? rowXml.slice(old.formulaStart, old.formulaOpen).replace(/\s*\/>$/, '>') : undefined;
		let formulaXml = '';
		let cellMetadata: string | undefined;
		if (formulaId > 0) {
			formulaXml =
				oldFormula !== undefined && !(flags & SET) && !rewrites
					? oldFormula
					: `<${prefix}f>${this.formulaText(formulaId, r, c)}</${prefix}f>`;
		} else if (formulaId < 0) {
			const { arrays, meta } = this.sheet;
			const spread = arrays.get(meta.rows.keptAt(r) * MAX_COLS + meta.cols.keptAt(c));
			if (spread) {
				formulaXml = this.arrayXml(formulaId, spread, r, c, oldFormulaTag);
				cellMetadata = spread.table ? undefined : spread.spill && (this.spillMark ??= spillMark(this.pkg));
			} else if (formulaId === MEMBER && oldFormula !== undefined && !rewrites) {
				formulaXml = oldFormula;
			}
		}
		const { type, valueXml } = this.valueXml(block, i, !!formulaId);
		const mark = richValueOf(block, i);
		const head = formulaId
			? withAttrs(openTag(), { ...(formulaId < 0 && !cellMetadata ? {} : { cm: cellMetadata }), vm: undefined, t: type })
			: `${newTag.slice(0, -1)}${mark ? ` vm="${mark}"` : ''}${type ? ` t="${type}"` : ''}>`;
		return formulaXml || valueXml ? `${head}${formulaXml}${valueXml}</${prefix}c>` : head.replace(/>$/, '/>');
	}
	private formulaText(formulaId: number, r: number, c: number): string {
		const text = this.book.templateOf(formulaId).text(r, c);
		return escapeText(forFile(text, formulaId < 0, tableAt(this.book, this.sheet, r, c)));
	}
	/** The formula of an array's or a data table's first cell. */
	private arrayXml(formulaId: number, spread: Spread, r: number, c: number, oldTag: string | undefined): string {
		const { prefix } = this;
		const ref = areaName(this.book.arrayAt(this.sheet, r, c)!);
		const oldElement = oldTag ? parseXml(`${oldTag}</${prefix}f>`).children[0] : undefined;
		if (!spread.table) {
			const tag =
				oldTag && attribute(oldElement, 't') === 'array' ? withAttrs(oldTag, { ref }) : `<${prefix}f t="array" ref="${ref}">`;
			return `${tag}${this.formulaText(formulaId, r, c)}</${prefix}f>`;
		}
		if (!oldTag) {
			return '';
		}
		const inputCell = (attributeName: string) => {
			const written = attribute(oldElement, attributeName);
			const area = parseArea(written ?? '');
			const newArea = area && movedArea(area, this.sheet.meta.shifts);
			return newArea ? areaName(newArea) : written;
		};
		const secondCell = inputCell('r2');
		return `${withAttrs(oldTag, { ref, r1: inputCell('r1'), ...(secondCell ? { r2: secondCell } : {}) })}</${prefix}f>`;
	}
	private valueXml(block: Block, i: number, isFormula: boolean): { type?: string; valueXml: string } {
		const { prefix } = this;
		const stored = block.values[i];
		const inValue = (text: string | number) => `<${prefix}v>${text}</${prefix}v>`;
		switch (block.kinds[i] & KIND) {
			case T_NUM:
				return { valueXml: inValue(stored) };
			case T_BOOL:
				return { type: 'b', valueXml: inValue(stored) };
			case T_ERR: {
				const { code } = ERRORS[stored] ?? VALUE;
				if (code === '#CIRC!') {
					return { valueXml: inValue(0) };
				}
				const isKnown = /^#(?:REF!|N\/A|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!)$/.test(code);
				return { type: 'e', valueXml: inValue(isKnown ? code : '#VALUE!') };
			}
			case T_STR: {
				const text = this.book.strings[stored];
				if (isFormula) {
					return { type: 'str', valueXml: inValue(cellText(text)) };
				}
				if (stored < this.fileStrings) {
					return { type: 's', valueXml: inValue(stored) };
				}
				const runs = this.book.rich.get(stored);
				return {
					type: 'inlineStr',
					valueXml: runs
						? richXml(text, runs, prefix)
						: `<${prefix}is><${prefix}t xml:space="preserve">${cellText(text)}</${prefix}t></${prefix}is>`,
				};
			}
			default:
				return { valueXml: '' };
		}
	}

	// --- what is beside the cells ---
	/** The elements beside the cells that have to be written anew. */
	private elements(root: Xml): Elements {
		const { sheet, prefix, before, book } = this;
		const { meta } = sheet;
		const used = { r1: 0, c1: 0, r2: Math.max(0, meta.usedR - 1), c2: Math.max(0, meta.usedC - 1) };
		const elements: Elements = new Map([['dimension', `<${prefix}dimension ref="${areaName(used)}"/>`]]);
		const putAll = (more: Iterable<readonly [string, string]>) => {
			for (const [name, xml] of more) {
				elements.set(name, xml);
			}
		};
		if (this.moves.hasMoves) {
			putAll(this.movedElements(root));
		}
		if (meta.merges !== before?.merges) {
			elements.set(
				'mergeCells',
				meta.merges.length
					? `<${prefix}mergeCells count="${meta.merges.length}">${meta.merges.map(area => `<${prefix}mergeCell ref="${areaName(area)}"/>`).join('')}</${prefix}mergeCells>`
					: '',
			);
		}
		if (meta.filter !== before?.filter) {
			elements.set('autoFilter', meta.filter && !meta.filter.table ? filterXml(book, sheet, prefix, meta.filter) : '');
		}
		if (meta.colProps !== before?.colProps || !meta.cols.isPlain) {
			elements.set('cols', this.colsXml());
		}
		if (meta.rowProps !== (before?.rowProps ?? meta.rowProps) || meta.colProps !== (before?.colProps ?? meta.colProps) || !before) {
			const element = childNamed(root, 'sheetFormatPr');
			const tag = this.formatTag(element);
			if (!element || tag !== rawOf(element)) {
				elements.set('sheetFormatPr', tag);
			}
		}
		if (meta.page && meta.page !== before?.page) {
			putAll(pageXml(root, meta.page, prefix));
		}
		if (meta.tab !== before?.tab || !!meta.page?.fit !== !!before?.page?.fit) {
			elements.set(
				'sheetPr',
				sheetPr(root, prefix, { ...(meta.tab !== before?.tab ? { tab: meta.tab ?? null } : {}), fit: !!meta.page?.fit }),
			);
		}
		if (meta.guard !== before?.guard) {
			elements.set(
				'sheetProtection',
				meta.guard ? meta.guard.raw.replace(/^<(?:[\w.-]+:)?sheetProtection/, `<${prefix}sheetProtection`) : '',
			);
		}
		if (meta.links !== before?.links && meta.changedLists.has('links')) {
			elements.set('hyperlinks', linksXml(this.pkg, this.part, root, prefix, sheet));
		}
		putAll(marksXml(root, prefix, sheet, look => book.styles.dxf(look), elements.get('extLst')));
		if (!!meta.hidesLines !== !!before?.hidesLines && meta.freeze === before?.freeze) {
			elements.set('sheetViews', this.viewsWithLines(root));
		}
		if (meta.freeze !== before?.freeze && (meta.freeze.r || meta.freeze.c || before?.freeze.r || before?.freeze.c)) {
			elements.set('sheetViews', this.viewsWithPanes(root));
		}
		putAll(this.beside);
		return elements;
	}
	/** Elements with places or formulas in them that are elsewhere now. */
	private movedElements(root: Xml): Elements {
		const { shifts } = this.sheet.meta;
		const moved: Elements = new Map();
		for (const child of root.children) {
			const name = localName(child);
			if (
				/^(sheetData|cols|dimension|mergeCells|autoFilter|sheetPr|drawing|legacyDrawing|tableParts|sheetFormatPr|headerFooter|pageSetup)$/.test(
					name,
				)
			) {
				continue;
			}
			if (name === 'rowBreaks' || name === 'colBreaks') {
				const axis = name === 'rowBreaks' ? 'r' : 'c';
				const breaks = child.children.map(element =>
					tagOf(element).replace(/(\sid\s*=\s*["'])(\d+)/, (_, head, index) => head + movedIndex(+index, axis, shifts)),
				);
				moved.set(name, `${tagOf(child)}${breaks.join('')}</${child.name}>`);
				continue;
			}
			const childXml = carried(child, shifts, text => this.moves.carry(text, this.sheet.id));
			if (childXml !== rawOf(child) || moved.has(name)) {
				moved.set(name, (moved.get(name) ?? '') + (childXml ?? ''));
			} else if (childrenNamed(root, name).length > 1) {
				moved.set(name, childXml);
			}
		}
		return moved;
	}
	/** The widths and looks of columns; those next to each other that are alike in one element. */
	private colsXml(): string {
		const { prefix, sheet, book } = this;
		const { cols, colProps } = sheet.meta;
		let colsXml = '';
		let c = 0;
		while (c < MAX_COLS) {
			const prop = colProps.get(cols.keptAt(c));
			let next = c + 1;
			while (next < MAX_COLS && colProps.get(cols.keptAt(next)) === prop) {
				next++;
			}
			if (prop) {
				const oldCol = prop.tag ? parseXml(prop.tag).children[0] : undefined;
				const tag = oldCol ? tagOf(oldCol).replace(/\s*\/?>$/, '/>') : `<${prefix}col/>`;
				const width =
					prop.size === undefined
						? undefined
						: oldCol && Math.abs((numberAttribute(oldCol, 'width') ?? -1) * 7 - prop.size) < 1
							? attribute(oldCol, 'width')
							: colWidth(prop.size);
				colsXml += withAttrs(tag, {
					min: c + 1,
					max: next,
					width: width ?? String(sheet.baseW + 0.7109375),
					style: prop.style ? book.styles.inFile(prop.style) : undefined,
					hidden: prop.hidden ? 1 : undefined,
					outlineLevel: prop.level,
					collapsed: prop.folded ? 1 : undefined,
					...(prop.size !== undefined ? { customWidth: 1 } : {}),
				});
			}
			c = next;
		}
		return colsXml ? `<${prefix}cols>${colsXml}</${prefix}cols>` : '';
	}
	/** `sheetFormatPr` with how deep the groups of rows and columns are. */
	private formatTag(element: Xml | undefined): string {
		const { rowProps, colProps } = this.sheet.meta;
		const deepest = (props: ReadonlyMap<number, Prop>) =>
			Math.max(0, ...new Set([...props.values()].map(prop => prop.level ?? 0))) || undefined;
		const tag = element ? tagOf(element) : `<${this.prefix}sheetFormatPr defaultRowHeight="15"/>`;
		return withAttrs(tag.replace(/\s*\/?>$/, '/>'), {
			outlineLevelRow: deepest(rowProps),
			outlineLevelCol: deepest(colProps),
		});
	}
	/** The sheet's view with or without lines between the cells. */
	private viewsWithLines(root: Xml): string {
		const { prefix } = this;
		const { hidesLines: bare } = this.sheet.meta;
		const views = childNamed(root, 'sheetViews');
		const view = childNamed(views, 'sheetView');
		return views && view
			? rawOf(views).replace(tagOf(view), withAttrs(tagOf(view), { showGridLines: bare ? 0 : undefined }))
			: `<${prefix}sheetViews><${prefix}sheetView workbookViewId="0"${bare ? ' showGridLines="0"' : ''}/></${prefix}sheetViews>`;
	}
	/** The sheet's view with the rows and columns that stay in sight. */
	private viewsWithPanes(root: Xml): string {
		const { prefix } = this;
		const { hidesLines: bare, freeze } = this.sheet.meta;
		const { r, c } = freeze;
		const views = childNamed(root, 'sheetViews');
		const view = childNamed(views, 'sheetView');
		const pane = r && c ? 'bottomRight' : r ? 'bottomLeft' : 'topRight';
		const paneXml =
			r || c
				? `<${prefix}pane${c ? ` xSplit="${c}"` : ''}${r ? ` ySplit="${r}"` : ''} topLeftCell="${cellName(r, c)}" activePane="${pane}" state="frozen"/><${prefix}selection pane="${pane}"/>`
				: '';
		const viewTag = view
			? withAttrs(tagOf(view).replace(/\s*\/>$/, '>'), { topLeftCell: undefined, showGridLines: bare ? 0 : undefined })
			: `<${prefix}sheetView workbookViewId="0"${bare ? ' showGridLines="0"' : ''}>`;
		const others = view?.children.filter(element => !/^(pane|selection)$/.test(localName(element))) ?? [];
		const viewXml = `${viewTag}${paneXml}${others.map(rawOf).join('')}</${prefix}sheetView>`;
		return `<${prefix}sheetViews>${viewXml}${views?.children.slice(1).map(rawOf).join('') ?? ''}</${prefix}sheetViews>`;
	}
}
