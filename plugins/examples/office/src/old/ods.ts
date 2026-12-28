import { Problem } from '../core/problem';
import { attribute, localName, parseXml, walk, Xml } from '../core/xml';
import { Package } from '../core/zip';
import { OdsFile } from './ods-file';
import { addFilterRange } from './ods-filters';
import { OdsSheetReader } from './ods-sheet';
import { Props, attributesOf } from './ods-styles';
import type { SheetOut } from './xlsx-out';

const TABLE_END = '</table:table>';

/** Sheets of LibreOffice, OpenOffice and Google (OpenDocument, ISO 26300) as xlsx. `lost`: what does not come along. */
export function fromOds(bytes: Buffer, lost = new Set<string>()): Buffer {
	const file = new OdsFile(new Package(bytes));
	convert(file);
	const done = file.out.build();
	file.out.lost.forEach(what => lost.add(what));
	return done;
}
export const isOds = (pkg: Package): boolean =>
	pkg.has('mimetype') && /^application\/vnd\.oasis\.opendocument\.spreadsheet/.test(pkg.text('mimetype'));

/** A sheet with the part of the text that has its content. */
interface Table {
	sheet: SheetOut;
	from: number;
	to: number;
	properties: Props;
}

function convert(file: OdsFile): void {
	const { out, content } = file;
	const bodyAt = content.indexOf('<office:spreadsheet');
	const bodyStart = content.indexOf('>', bodyAt) + 1;
	const parsePiece = (from: number, to: number) => parseXml(`<x>${content.slice(from, to)}</x>`);
	const firstTable = content.search(/<table:table[\s>]/);
	if (firstTable < 0) {
		throw new Problem('damaged');
	}
	if (content.slice(0, firstTable).includes('<table:tracked-changes')) {
		out.lost.add('details');
	}
	readBeforeTables(file, parsePiece(bodyStart, firstTable));
	const { tables, end } = addTables(file, firstTable);
	const afterTables = parsePiece(end, file.next('</office:spreadsheet>', end));
	const activeName = [...file.viewSettings.values()].map(settings => settings.get('ActiveTable')).find(Boolean);
	out.active = Math.max(
		0,
		out.sheets.findIndex(sheet => sheet.name === file.titleOf(activeName ?? '')),
	);
	if (attributesOf(content.slice(bodyAt, bodyStart))['table:structure-protected'] === 'true') {
		out.isStructureLocked = true;
	}
	for (const { sheet, from, to, properties } of tables) {
		new OdsSheetReader(file, sheet, properties).read(from, to);
	}
	readAfterTables(file, afterTables);
	if (file.pkg.names.some(name => /^(Basic|Scripts)\/./.test(name) && !/-lc\.xml$|-lb\.xml$/.test(name))) {
		out.lost.add('macros');
	}
	out.sheets.forEach(sheet => {
		if (out.sheets.every(other => other.state)) {
			sheet.state = undefined;
		}
	});
}

function readBeforeTables(file: OdsFile, root: Xml): void {
	for (const element of walk(root)) {
		if (localName(element) === 'content-validation') {
			file.checks.set(attribute(element, 'table:name') ?? '', element);
		} else if (localName(element) === 'null-date') {
			file.out.date1904 = attribute(element, 'date-value') === '1904-01-01';
		}
	}
}
/** All sheets are added before one of them is read, since formulas look into each other's. */
function addTables(file: OdsFile, firstTable: number): { tables: Table[]; end: number } {
	const { content } = file;
	const tables: Table[] = [];
	let tableAt = firstTable;
	let end = firstTable;
	while (tableAt >= 0) {
		const from = file.next('>', tableAt) + 1;
		const to = file.next(TABLE_END, from);
		const properties = attributesOf(content.slice(tableAt, from));
		if (to === content.length) {
			break;
		}
		const name = properties['table:name'];
		// sheets of other files are kept with a path in front
		if (name !== undefined && !/^'[^]*'#/.test(name)) {
			tables.push({ sheet: file.addSheet(name), from, to, properties });
		}
		end = to + TABLE_END.length;
		const nextTable = /<table:table[\s>]/g;
		nextTable.lastIndex = end;
		tableAt = nextTable.exec(content)?.index ?? -1;
	}
	return { tables, end };
}
function readAfterTables(file: OdsFile, root: Xml): void {
	file.addNames(root);
	const elements = [...walk(root)];
	for (const range of elements.filter(element => localName(element) === 'database-range')) {
		addFilterRange(file, range);
	}
	if (elements.some(element => localName(element) === 'data-pilot-table')) {
		file.out.lost.add('pivots');
	}
}
