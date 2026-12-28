import { escapeAttr, escapeText, Package } from '../core/zip';
import { topOf } from '../engine/marks';
import type { SheetOp } from '../engine/ops';
import { Area, cellName } from '../engine/formula';
import type { Link } from '../engine/sheet';
import { XlsxFile } from '../engine/xlsx-write';

/** A workbook as xlsx, made while an old format is read. What xlsx has a plain place for is written straight; the rest (charts, notes, rules ...) is done as edits to the finished file, by the same code that does them for people. */
export type Attrs = Record<string, string | number | undefined>;
export type Value =
	number | string | boolean | { readonly err: string } | /** The number of a text in the list. */ { readonly text: number };
/** How values are compared in rules, by their number. */
export const COMPARISONS = ' between notBetween equal notEqual greaterThan lessThan greaterThanOrEqual lessThanOrEqual'.split(' ');
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const WORKBOOK = 'xl/workbook.xml';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
export const tag = (name: string, attributes: Attrs, inner = ''): string => {
	let text = `<${name}`;
	for (const name in attributes) {
		const value = attributes[name];
		if (value !== undefined) {
			text += ` ${name}="${escapeAttr(String(value))}"`;
		}
	}
	return inner ? `${text}>${inner}</${name}>` : `${text}/>`;
};
export const colored = (name: string, rgb: string | undefined): string => (rgb ? `<${name} rgb="FF${rgb}"/>` : '');
/** The look of letters, as the list of fonts and as a piece of a text has it. */
export interface Font {
	name: string;
	size: number;
	bold?: boolean;
	italic?: boolean;
	strike?: boolean;
	line?: string;
	raise?: string;
	color?: string;
}
export const fontXml = (font: Partial<Font>, isRun = false): string =>
	`${font.bold ? '<b/>' : ''}${font.italic ? '<i/>' : ''}${font.strike ? '<strike/>' : ''}${font.line ? (font.line === 'single' ? '<u/>' : `<u val="${font.line}"/>`) : ''}${font.raise ? `<vertAlign val="${font.raise}"/>` : ''}${font.size ? `<sz val="${font.size}"/>` : ''}${colored('color', font.color)}${font.name ? tag(isRun ? 'rFont' : 'name', { val: font.name }) : ''}`;
export interface Side {
	style: string;
	color?: string;
}
export const borderXml = (sides: {
	left?: Side;
	right?: Side;
	top?: Side;
	bottom?: Side;
	diagonal?: Side;
	up?: boolean;
	down?: boolean;
}): string =>
	`<border${sides.up ? ' diagonalUp="1"' : ''}${sides.down ? ' diagonalDown="1"' : ''}>${(
		['left', 'right', 'top', 'bottom', 'diagonal'] as const
	)
		.map(edge => {
			const side = sides[edge];
			return side ? `<${edge} style="${side.style}">${colored('color', side.color)}</${edge}>` : `<${edge}/>`;
		})
		.join('')}</border>`;
export const fillXml = (pattern: string, foreground?: string, background?: string): string =>
	pattern === 'none'
		? '<fill><patternFill patternType="none"/></fill>'
		: `<fill><patternFill patternType="${pattern}">${colored('fgColor', foreground)}${colored('bgColor', background)}</patternFill></fill>`;

/** Things that are kept once and used by their number. */
class Pool {
	readonly list: string[] = [];
	private readonly at = new Map<string, number>();
	indexOf(item: string): number {
		let index = this.at.get(item);
		if (index === undefined) {
			this.at.set(item, (index = this.list.length));
			this.list.push(item);
		}
		return index;
	}
	xml(name: string): string {
		return `<${name} count="${this.list.length}">${this.list.join('')}</${name}>`;
	}
}

export interface TableOut {
	name: string;
	ref: string;
	hasHeader: boolean;
	hasTotals: boolean;
	filter?: string;
	cols: string[];
	style?: Attrs;
}
export class SheetOut {
	state?: string;
	tab?: string;
	/** On which side groups have their sums. */ outline?: Attrs;
	readonly view: Attrs = {};
	pane?: Attrs;
	readonly defaults: Attrs = { defaultRowHeight: 15 };
	readonly cols: Attrs[] = [];
	readonly merges: string[] = [];
	protection?: Attrs;
	filter?: string;
	readonly rows = new Map<number, Attrs>();
	readonly ops: SheetOp[] = [];
	readonly links: Link[] = [];
	readonly tables: TableOut[] = [];
	/** A drawing that is as xlsx has it. */ drawing?: { from: Package; part: string };
	private readonly cells = new Map<number, { c: number; x: string }[]>();
	/** `i`: its number among the sheets, which edits name it by. */
	constructor(
		readonly name: string,
		readonly index: number,
	) {}
	get id(): number {
		return this.index + 1;
	}
	/** `area`: the cells an array formula fills; `isPlain`: the usual look has to be said, since the column or row has another. */
	put(row: number, col: number, look: number, value?: Value, formula?: string, area?: string, isPlain = false): void {
		let type: string | undefined;
		let text = '';
		if (typeof value === 'number') {
			text = Number.isFinite(value) ? String(value) : '';
		} else if (typeof value === 'boolean') {
			type = 'b';
			text = value ? '1' : '0';
		} else if (typeof value === 'string') {
			type = 'str';
			text = value;
		} else if (value && 'err' in value) {
			type = 'e';
			text = value.err;
		} else if (value) {
			type = 's';
			text = String(value.text);
		}
		if (!look && !type && !text && formula === undefined && !isPlain) {
			return;
		}
		let rowCells = this.cells.get(row);
		if (!rowCells) {
			this.cells.set(row, (rowCells = []));
		}
		rowCells.push({
			c: col,
			x: `<c r="${cellName(row, col)}"${look ? ` s="${look}"` : ''}${type ? ` t="${type}"` : ''}${formula === undefined && !text && type !== 'str' ? '/>' : `>${formula === undefined ? '' : `<f${area ? ` t="array" ref="${area}"` : ''}>${escapeText(formula)}</f>`}${text || type === 'str' ? `<v>${escapeText(text)}</v>` : ''}</c>`}`,
		});
	}
	has(row: number, col: number): boolean {
		return !!this.cells.get(row)?.some(cell => cell.c === col);
	}
	/** `tail`: what points to other parts. */
	xml(tail: string): string {
		const rows = [...new Set([...this.cells.keys(), ...this.rows.keys()])]
			.sort((a, b) => a - b)
			.map(row => {
				const rowCells = this.cells.get(row) ?? [];
				for (let i = 1; i < rowCells.length; i++) {
					if (rowCells[i].c < rowCells[i - 1].c) {
						rowCells.sort((a, b) => a.c - b.c);
						break;
					}
				}
				return tag(
					'row',
					{ r: row + 1, ...this.rows.get(row) },
					/* some programs write a cell twice; the later one counts */ rowCells
						.filter((cell, index) => rowCells[index + 1]?.c !== cell.c)
						.map(cell => cell.x)
						.join(''),
				);
			});
		return `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">${this.tab || this.outline ? `<sheetPr>${colored('tabColor', this.tab)}${this.outline ? tag('outlinePr', this.outline) : ''}</sheetPr>` : ''}<sheetViews>${tag('sheetView', { ...this.view, workbookViewId: 0 }, this.pane && tag('pane', this.pane))}</sheetViews>${tag('sheetFormatPr', this.defaults)}${this.cols.length ? `<cols>${this.cols.map(attributes => tag('col', attributes)).join('')}</cols>` : ''}<sheetData>${rows.join('')}</sheetData>${this.protection ? tag('sheetProtection', this.protection) : ''}${this.filter ? `<autoFilter ref="${this.filter}"/>` : ''}${this.merges.length ? `<mergeCells count="${this.merges.length}">${this.merges.map(merge => `<mergeCell ref="${merge}"/>`).join('')}</mergeCells>` : ''}${tail}</worksheet>`;
	}
}

export class XlsxOut {
	/** What the old file has and the new one does not: charts, macros, pictures, pivots, formulas, sheets. */
	readonly lost = new Set<string>();
	readonly sheets: SheetOut[] = [];
	date1904 = false;
	isStructureLocked = false;
	active = 0;
	private readonly fonts = new Pool();
	private readonly fills = new Pool();
	private readonly borders = new Pool();
	private readonly xfs = new Pool();
	private readonly texts = new Pool();
	private readonly formats = new Map<string, number>();
	private readonly names: string[] = [];
	private readonly books: { path: string; sheets: string[] }[] = [];
	constructor() {
		this.fills.indexOf('<fill><patternFill patternType="none"/></fill>');
		this.fills.indexOf('<fill><patternFill patternType="gray125"/></fill>');
	}
	/** Reads one record; what is cut short or odd costs no more than itself. */
	safe(action: () => void): void {
		try {
			action();
		} catch (error) {
			if (!(error instanceof RangeError)) {
				throw error;
			}
			this.lost.add('details');
		}
	}
	addSheet(name: string): SheetOut {
		const sheet = new SheetOut(name, this.sheets.length);
		this.sheets.push(sheet);
		return sheet;
	}
	/** A look of cells; the first asked for is the usual one. `format`: a number for those every program knows, or its text. */
	lookId(look: {
		font: string;
		fill?: string;
		border?: string;
		format?: number | string;
		align?: Attrs;
		open?: boolean;
		veiled?: boolean;
	}): number {
		let formatId = 0;
		if (typeof look.format === 'number') {
			formatId = look.format;
		} else if (look.format && look.format !== 'General') {
			formatId = this.formats.get(look.format) ?? 164 + this.formats.size;
			this.formats.set(look.format, formatId);
		}
		const align = look.align && Object.values(look.align).some(value => value !== undefined) ? tag('alignment', look.align) : '';
		const protection =
			look.open || look.veiled ? tag('protection', { locked: look.open ? 0 : undefined, hidden: look.veiled ? 1 : undefined }) : '';
		const font = this.fonts.indexOf(`<font>${look.font}</font>`);
		const fill = look.fill ? this.fills.indexOf(look.fill) : 0;
		const border = this.borders.indexOf(look.border ?? borderXml({}));
		return this.xfs.indexOf(
			tag(
				'xf',
				{
					numFmtId: formatId,
					fontId: font,
					fillId: fill,
					borderId: border,
					xfId: 0,
					applyNumberFormat: formatId ? 1 : undefined,
					applyFont: font ? 1 : undefined,
					applyFill: fill ? 1 : undefined,
					applyBorder: border ? 1 : undefined,
					applyAlignment: align ? 1 : undefined,
					applyProtection: protection ? 1 : undefined,
				},
				align + protection,
			),
		);
	}
	/** Puts a text into the list; `runs`: with more than one look inside, as xml. */
	textIndex(text: string, runs?: string): number {
		return this.texts.indexOf(
			`<si>${runs ?? `<t${/^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : ''}>${escapeText(text)}</t>`}</si>`,
		);
	}
	/** The same with the places from which on another font holds. */
	richTextIndex(text: string, runs: { at: number; font: number }[], fontAt: (i: number) => Font | undefined): number {
		const inside = runs.filter(run => run.at < text.length);
		if (!inside.length) {
			return this.textIndex(text);
		}
		const pieces = inside[0].at ? [{ at: 0, font: -1 }, ...inside] : inside;
		return this.textIndex(
			text,
			pieces
				.map((piece, index) => {
					const font = piece.font < 0 ? undefined : fontAt(piece.font);
					const part = text.slice(piece.at, pieces[index + 1]?.at);
					return part
						? `<r>${font ? `<rPr>${fontXml(font, true)}</rPr>` : ''}${tag('t', { 'xml:space': 'preserve' }, escapeText(part))}</r>`
						: '';
				})
				.join(''),
		);
	}
	/** What may be put into cells, with the bits in which old files say it; `formulaAt`: its first and second formula, `hasFormula`: whether it has any. */
	addCheck(
		sheet: SheetOut,
		flags: number,
		[title, stopTitle, text, stopText]: string[],
		areas: Area[],
		formulaAt: (second: boolean, at: { r: number; c: number }) => string | undefined,
		hasFormula: boolean,
	): void {
		const type = ['none', 'whole', 'decimal', 'list', 'date', 'time', 'textLength', 'custom'][flags & 15];
		if (!type || !areas.length || (type === 'none' && !title && !text)) {
			return;
		}
		const cell = topOf(areas);
		const withCommas = (formula: string | undefined) => (flags & 0x80 ? formula?.replace(/\0/g, ',') : formula);
		const first = withCommas(formulaAt(false, cell));
		if (hasFormula && first === undefined) {
			this.lost.add('checks');
			return;
		}
		sheet.ops.push({
			t: 'valid',
			s: sheet.id,
			areas,
			set: {
				type,
				op: type === 'none' || type === 'list' || type === 'custom' ? undefined : COMPARISONS[((flags >>> 20) & 15) + 1],
				a: first,
				b: withCommas(formulaAt(true, cell)),
				blank: !!(flags & 0x100),
				bare: !!(flags & 0x200),
				...(flags & 0x80000
					? { stop: { style: ['stop', 'warning', 'information'][(flags >> 4) & 7] ?? 'stop', title: stopTitle, text: stopText } }
					: {}),
				...(flags & 0x40000 && (title || text) ? { tip: { title, text } } : {}),
			},
		});
	}
	addName(name: string, text: string, scope?: number, hidden?: boolean): void {
		this.names.push(tag('definedName', { name, localSheetId: scope, hidden: hidden ? 1 : undefined }, escapeText(text)));
	}
	/** Another file that formulas look into; gives its number for them. */
	addBook(path: string, sheets: string[]): number {
		this.books.push({ path, sheets });
		return this.books.length;
	}
	private tableNo = 0;
	private tablesAndDrawing(pkg: Package, sheet: SheetOut, part: string): string {
		let xml = '';
		if (sheet.drawing) {
			copyPart(sheet.drawing.from, sheet.drawing.part, pkg);
			xml = tag('drawing', { 'r:id': pkg.relate(part, 'drawing', sheet.drawing.part) });
		}
		if (!sheet.tables.length) {
			return xml;
		}
		return `${xml}<tableParts count="${sheet.tables.length}">${sheet.tables
			.map(table => {
				const id = ++this.tableNo;
				const name = `xl/tables/table${id}.xml`;
				pkg.set(
					name,
					HEAD +
						tag(
							'table',
							{
								xmlns: MAIN,
								id,
								name: table.name,
								displayName: table.name,
								ref: table.ref,
								headerRowCount: table.hasHeader ? undefined : 0,
								totalsRowCount: table.hasTotals ? 1 : undefined,
							},
							`${table.filter ? tag('autoFilter', { ref: table.filter }) : ''}<tableColumns count="${table.cols.length}">${table.cols.map((name, index) => tag('tableColumn', { id: index + 1, name })).join('')}</tableColumns>${table.style ? tag('tableStyleInfo', table.style) : ''}`,
						),
				);
				pkg.contentType(name, `${TYPE}table+xml`);
				return tag('tablePart', { 'r:id': pkg.relate(part, 'table', name) });
			})
			.join('')}</tableParts>`;
	}
	/** The finished file. */
	build(): Buffer {
		const plainFile = this.plainFile();
		const ops = this.sheets.flatMap(sheet => sheet.ops);
		return ops.length || this.sheets.some(sheet => sheet.links.length) ? this.withEdits(plainFile, ops) : plainFile;
	}
	/** All that xlsx has a plain place for. */
	private plainFile(): Buffer {
		const pkg = Package.empty();
		if (!this.xfs.list.length) {
			this.lookId({ font: fontXml({ name: 'Calibri', size: 11 }) });
		}
		pkg.set(
			'[Content_Types].xml',
			`${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
		);
		const addPart = (name: string, type: string, xml: string, kind: string) => {
			pkg.set(name, HEAD + xml);
			pkg.contentType(name, `${TYPE}${type}+xml`);
			return pkg.relate(WORKBOOK, kind, name);
		};
		pkg.relate('', 'officeDocument', WORKBOOK);
		pkg.set(WORKBOOK, '');
		pkg.contentType(WORKBOOK, `${TYPE}sheet.main+xml`);
		const ids = this.sheets.map((sheet, index) => {
			const name = `xl/worksheets/sheet${index + 1}.xml`;
			pkg.set(name, '');
			pkg.set(name, sheet.xml(this.tablesAndDrawing(pkg, sheet, name)));
			pkg.contentType(name, `${TYPE}worksheet+xml`);
			return pkg.relate(WORKBOOK, 'worksheet', name);
		});
		addPart(
			'xl/styles.xml',
			'styles',
			`<styleSheet xmlns="${MAIN}">${this.formats.size ? `<numFmts count="${this.formats.size}">${[...this.formats].map(([code, formatId]) => tag('numFmt', { numFmtId: formatId, formatCode: code })).join('')}</numFmts>` : ''}${this.fonts.xml('fonts')}${this.fills.xml('fills')}${this.borders.xml('borders')}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${this.xfs.xml('cellXfs')}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
			'styles',
		);
		if (this.texts.list.length) {
			addPart(
				'xl/sharedStrings.xml',
				'sharedStrings',
				`<sst xmlns="${MAIN}" uniqueCount="${this.texts.list.length}">${this.texts.list.join('')}</sst>`,
				'sharedStrings',
			);
		}
		const externalReferences = this.externalLinks(pkg);
		pkg.set(
			WORKBOOK,
			`${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}">${this.date1904 ? '<workbookPr date1904="1"/>' : ''}${this.isStructureLocked ? '<workbookProtection lockStructure="1"/>' : ''}<bookViews>${tag('workbookView', { activeTab: this.active || undefined })}</bookViews><sheets>${this.sheets.map((sheet, index) => tag('sheet', { name: sheet.name, sheetId: index + 1, state: sheet.state, 'r:id': ids[index] })).join('')}</sheets>${externalReferences.length ? `<externalReferences>${externalReferences.join('')}</externalReferences>` : ''}${this.names.length ? `<definedNames>${this.names.join('')}</definedNames>` : ''}</workbook>`,
		);
		return pkg.build();
	}
	/** Files that formulas look into, each as a part that says where it is. */
	private externalLinks(pkg: Package): string[] {
		return this.books.map((book, index) => {
			const name = `xl/externalLinks/externalLink${index + 1}.xml`;
			pkg.set(name, '');
			const id = pkg.relate(name, 'externalLinkPath', book.path, true);
			pkg.set(
				name,
				`${HEAD}<externalLink xmlns="${MAIN}"><externalBook xmlns:r="${REL}" r:id="${id}">${book.sheets.length ? `<sheetNames>${book.sheets.map(sheetName => tag('sheetName', { val: sheetName })).join('')}</sheetNames>` : ''}</externalBook></externalLink>`,
			);
			pkg.contentType(name, `${TYPE}externalLink+xml`);
			return tag('externalReference', { 'r:id': pkg.relate(WORKBOOK, 'externalLink', name) });
		});
	}
	/** The rest, as edits to the finished file. */
	private withEdits(plainFile: Buffer, ops: SheetOp[]): Buffer {
		const file = XlsxFile.open(plainFile);
		const { book } = file;
		// a protected sheet would refuse what follows
		const guards = book.sheets.map(sheet => sheet.meta.guard);
		book.sheets.forEach((sheet, index) => {
			const { links } = this.sheets[index];
			book.meta(sheet, {
				guard: undefined,
				...(links.length ? { links, changedLists: new Set(sheet.meta.changedLists).add('links') } : {}),
			});
		});
		try {
			book.run({ t: 'many', ops });
		} catch {
			// one of them does not fit: all but that
			for (const op of ops) {
				try {
					book.run(op);
				} catch {
					this.lost.add(LOST_KINDS[op.t] ?? 'details');
				}
			}
		}
		book.sheets.forEach((sheet, index) => book.meta(sheet, { guard: guards[index] }));
		return file.save();
	}
}
/** Takes a part over as it is, with all it leads to. */
function copyPart(from: Package, part: string, to: Package): void {
	if (to.has(part) || !from.has(part)) {
		return;
	}
	to.set(part, from.read(part));
	const extension = /\.(\w+)$/.exec(part)?.[1] ?? '';
	const types = from.text('[Content_Types].xml');
	const contentTypeOf = (key: string, value: string) =>
		[...types.matchAll(/<(?:\w+:)?(?:Override|Default)\s[^>]*>/g)]
			.find(match => new RegExp(`${key}\\s*=\\s*"${value.replace(/[.\\]/g, '\\$&')}"`, 'i').test(match[0]))?.[0]
			.match(/ContentType\s*=\s*"([^"]*)"/)?.[1];
	const ownType = contentTypeOf('PartName', `/${part}`);
	const usualType = contentTypeOf('Extension', extension);
	const relationsPart = part.replace(/([^/]+)$/, '_rels/$1.rels');
	if (ownType) {
		to.contentType(part, ownType);
	} else if (usualType) {
		to.defaultType(extension, usualType);
	}
	if (from.has(relationsPart)) {
		to.set(relationsPart, from.read(relationsPart));
		for (const relation of from.relations(part).values()) {
			if (!relation.external) {
				copyPart(from, relation.target, to);
			}
		}
	}
}
const LOST_KINDS: Record<string, string> = { chart: 'charts', thing: 'pictures', note: 'notes', rule: 'rules', valid: 'checks' };
