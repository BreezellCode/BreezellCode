import type { Book } from './book';
import { SLOTS } from './grid';
import { freePart, RELATIONS_NS, SHEET_NS, SHEET_TYPE, XML_HEAD } from './ooxml';
import type { Meta, Sheet } from './sheet';
import { NO_STYLES } from './styles';
import { changedShapes, writeShapeChanges } from './xlsx-controls';
import { writeThings } from './xlsx-drawing';
import { Moves, Origin } from './xlsx-moves';
import { writeNotes } from './xlsx-notes';
import { moveChartsAndPivots, moverOf } from './xlsx-places';
import { readBook } from './xlsx-read';
import { placeBesideCells, SheetWriter } from './xlsx-sheet';
import { addTableParts, TableWriter } from './xlsx-table';
import { WorkbookWriter } from './xlsx-workbook';
import { attribute, parseXml, rawOf, tagOf, withAttrs } from '../core/xml';
import { Package } from '../core/zip';

const NEW_SHEET = `${XML_HEAD}<worksheet xmlns="${SHEET_NS}" xmlns:r="${RELATIONS_NS}"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/></worksheet>`;
const NO_NOTES: Meta['notes'] = new Map();

export class XlsxFile {
	private readonly origin: Origin;
	private constructor(
		private readonly source: Buffer | undefined,
		readonly book: Book,
	) {
		this.origin = {
			sheets: source ? book.sheets.map(sheet => ({ s: sheet, name: sheet.name, meta: sheet.meta, state: sheet.state })) : [],
			names: source ? book.names : [],
			tables: source ? book.tables : [],
			strings: source ? book.strings.length : 0,
		};
		if (source) {
			for (const sheet of book.sheets) {
				for (const block of sheet.blocks.values()) {
					block.touchedRows = undefined;
				}
			}
		}
	}
	static open(source: Buffer): XlsxFile {
		const book = readBook(new Package(source));
		return new XlsxFile(source, book);
	}
	/** A book that has no file of this kind yet (new, or from csv). */
	static from(book: Book): XlsxFile {
		return new XlsxFile(undefined, book);
	}

	/** The file with what changed in the book since it was read; every other part keeps its own bytes. `plain`: without macros. */
	save(plain = false): Buffer {
		const { book, origin } = this;
		const pkg = this.source ? new Package(this.source) : emptyPackage();
		const reachable = pkg.reachable();
		const moves = new Moves(book, origin);
		const styles = this.stylesXml();
		const relationIds = new Map<Sheet, string>();
		let hasFormulas = false;
		for (const sheet of book.sheets) {
			const old = origin.sheets.find(o => o.s === sheet);
			const part = old ? sheet.part : freePart(pkg, 'xl/worksheets/sheet', '.xml');
			if (sheet.other || !part) {
				continue;
			}
			if (!old) {
				pkg.set(part, NEW_SHEET);
				relationIds.set(sheet, pkg.relate(pkg.mainPart(), 'worksheet', part));
				pkg.contentType(part, `${SHEET_TYPE}worksheet+xml`);
			}
			if (this.writeSheet(pkg, sheet, part, old?.meta, moves)) {
				hasFormulas = true;
			}
		}
		if (styles) {
			putStyles(pkg, styles);
		}
		if (moves.hasMoves) {
			moveChartsAndPivots(pkg, book, moves);
		}
		new WorkbookWriter(pkg, book, origin, relationIds).write(hasFormulas, plain);
		pkg.removeUnreachable(reachable);
		return pkg.build();
	}
	/** styles.xml with the looks made here that are in use; cells and rules know their numbers after it. */
	private stylesXml(): string | undefined {
		const { sheets, styles } = this.book;
		const used = new Set<number>();
		for (const sheet of sheets) {
			for (const block of sheet.blocks.values()) {
				for (let i = 0; i < SLOTS; i++) {
					used.add(block.styles[i]);
				}
			}
			for (const prop of [...sheet.meta.rowProps.values(), ...sheet.meta.colProps.values()]) {
				if (prop.style) {
					used.add(prop.style);
				}
			}
		}
		for (const sheet of sheets) {
			for (const rule of sheet.meta.changedLists.has('rules') ? sheet.meta.rules : []) {
				if (rule.look && !rule.raw) {
					styles.dxf(rule.look);
				}
			}
		}
		return styles.write(used);
	}
	/** Writes a sheet's part and those that hang on it; says whether its formulas have to be worked out again. */
	private writeSheet(pkg: Package, sheet: Sheet, part: string, before: Meta | undefined, moves: Moves): boolean {
		const { book, origin } = this;
		const beside = new Map<string, string>();
		const shapeChanges = before && changedShapes(pkg, part, sheet.meta, before);
		const drawingId = writeThings(book, pkg, part, sheet.meta.things, before?.things);
		if (drawingId !== undefined) {
			beside.set('drawing', drawingId && `<drawing xmlns="${SHEET_NS}" xmlns:r="${RELATIONS_NS}" r:id="${drawingId}"/>`);
		}
		const tableParts = addTableParts(pkg, book, sheet, part);
		if (tableParts) {
			beside.set('tableParts', tableParts);
		}
		const writer = new SheetWriter(pkg, part, book, sheet, before, moves, origin.strings, beside);
		const xml = writer.write(pkg.text(part));
		if (xml !== undefined) {
			pkg.set(part, xml);
		}
		if (before) {
			this.writePartsOf(pkg, sheet, part, before, moves);
		}
		if (shapeChanges?.size) {
			writeShapeChanges(pkg, part, shapeChanges);
		}
		if (sheet.meta.notes !== (before?.notes ?? NO_NOTES) && (sheet.meta.notes.size || before?.notes.size)) {
			const notesId = writeNotes(pkg, part, sheet);
			if (notesId) {
				const legacyDrawing = `<legacyDrawing xmlns="${SHEET_NS}" xmlns:r="${RELATIONS_NS}" r:id="${notesId}"/>`;
				pkg.set(
					part,
					placeBesideCells(pkg.text(part), () => new Map([['legacyDrawing', legacyDrawing]])),
				);
			}
		}
		return writer.hasFormulas;
	}
	/** Parts that hang on a sheet and have places of its cells in them. */
	private writePartsOf(pkg: Package, sheet: Sheet, sheetPart: string, before: Meta, moves: Moves): void {
		const { shifts } = sheet.meta;
		const carry = (text: string) => moves.carry(text, sheet.id);
		const gone = new Set<string>();
		for (const [id, relation] of pkg.relations(sheetPart)) {
			const part = relation.external ? undefined : pkg.find(relation.target);
			if (!part) {
				continue;
			}
			if (relation.type === 'table') {
				if (!this.writeTable(pkg, sheet, part, before, carry)) {
					gone.add(id);
				}
				continue;
			}
			const move = moves.hasMoves ? moverOf(relation.type, shifts.length > 0) : undefined;
			if (move) {
				const xml = pkg.text(part);
				const newXml = move(xml, shifts, carry);
				if (newXml === undefined) {
					gone.add(id);
				} else if (newXml !== xml) {
					pkg.set(part, newXml);
				}
			}
		}
		if (gone.size) {
			pkg.unrelate(sheetPart, r => gone.has(r.id));
			pkg.set(sheetPart, withoutTableParts(pkg.text(sheetPart), gone));
		}
	}
	/** Writes a table of the file; false: it is gone. */
	private writeTable(pkg: Package, sheet: Sheet, part: string, before: Meta, carry: (text: string) => string): boolean {
		const table = this.book.tables.find(t => t.part === part);
		const old = this.origin.tables.find(t => t.part === part);
		if (!table) {
			return !old;
		}
		const filterIn = (meta: Meta) => (meta.filter?.table === part ? meta.filter : undefined);
		const filter = filterIn(sheet.meta);
		const oldFilter = filterIn(before);
		if (table !== old || filter !== oldFilter || table.foot) {
			pkg.set(part, new TableWriter(this.book, sheet, pkg.text(part), table, old!, carry).write(filter, oldFilter));
		}
		return true;
	}
}

const withoutTableParts = (sheetXml: string, gone: ReadonlySet<string>): string =>
	sheetXml.replace(/<((?:[\w.-]+:)?)tableParts[\s\S]*?<\/\1tableParts\s*>/, listXml => {
		const list = parseXml(listXml).children[0];
		const left = list.children.filter(element => !gone.has(attribute(element, 'r:id') ?? attribute(element, 'id') ?? ''));
		return left.length ? `${withAttrs(tagOf(list), { count: left.length })}${left.map(rawOf).join('')}</${list.name}>` : '';
	});
function putStyles(pkg: Package, xml: string): void {
	const existing = [...pkg.relations(pkg.mainPart()).values()].find(r => r.type === 'styles')?.target;
	if (existing && pkg.has(existing)) {
		pkg.set(existing, xml);
		return;
	}
	pkg.relate(pkg.mainPart(), 'styles', 'xl/styles.xml');
	pkg.set('xl/styles.xml', xml);
	pkg.contentType('xl/styles.xml', `${SHEET_TYPE}styles+xml`);
}
function emptyPackage(): Package {
	const pkg = Package.empty();
	pkg.set(
		'[Content_Types].xml',
		`${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${SHEET_TYPE}styles+xml"/></Types>`,
	);
	pkg.relate('', 'officeDocument', 'xl/workbook.xml');
	pkg.set(
		'xl/workbook.xml',
		`${XML_HEAD}<workbook xmlns="${SHEET_NS}" xmlns:r="${RELATIONS_NS}"><bookViews><workbookView/></bookViews><sheets/></workbook>`,
	);
	pkg.relate('xl/workbook.xml', 'styles', 'xl/styles.xml');
	pkg.set('xl/styles.xml', NO_STYLES);
	return pkg;
}
