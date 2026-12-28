import { readChart } from '../charts';
import { ChartChange, editChart, From, newChart, Way, withValues } from '../charts/edit';
import type { Kind, Values } from '../charts/model';
import { Problem } from '../core/problem';
import { Book } from '../engine/book';
import { Area, cellName, parseArea } from '../engine/formula';
import { XlsxFile } from '../engine/xlsx-write';
import {
	attribute,
	Deck,
	emu,
	escapeAttr,
	freeId,
	insert,
	nextName,
	NS,
	parseXml,
	Slide,
	slideById,
	requireUsualPrefix,
	shapeElement,
	shapeTree,
	walk,
	localName,
	withKids,
} from './parts';

export type Grid = (string | number | null)[][];
/** `data` is a table: the names of the series in its first row, what they are counted by in its first column. */
export type GraphOp =
	| { t: 'chart'; s: number; x: number; y: number; w: number; h: number; way: Way; data: Grid; title?: string }
	| { t: 'numbers'; s: number; id: string; data: Grid }
	| { t: 'graph'; s: number; id: string; change: Omit<ChartChange, 'from'> };
export interface GraphInfo {
	data: Grid;
	/** Its numbers lie in other places than a table's, so rows and columns stay as many as they are. */
	fixed?: true;
	kind: Kind;
	way: { flat?: boolean; stack?: 'stacked' | 'percent' };
	title: string;
	legend?: string;
	xTitle: string;
	yTitle: string;
}

const BOOK = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const quoteSheet = (sheetName: string) => (/^[A-Za-z_]\w*$/.test(sheetName) ? sheetName : `'${sheetName.replace(/'/g, "''")}'`);
export function chartPart(deck: Deck, slide: Slide, id: string): string {
	const chartElement = [...walk(shapeElement(deck, slide, id))].find(
		element => localName(element) === 'chart' && attribute(element, 'r:id'),
	);
	const relation = deck.pkg.relations(slide.part).get(attribute(chartElement, 'r:id') ?? '');
	const part = relation && !relation.external ? deck.pkg.find(relation.target) : undefined;
	if (!part || !/<(?:\w+:)?chartSpace[\s>]/.test(deck.pkg.text(part))) {
		throw new Problem('badEdit');
	}
	return part;
}
const placeOf = (formula: string | undefined): { sheet: string; a: Area } | undefined => {
	const match = formula && /^(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/.exec(formula);
	const area = match && parseArea(match[3].replace(/\$/g, ''));
	return match && area ? { sheet: (match[1] ?? match[2]).replace(/''/g, "'"), a: area } : undefined;
};
/** All the places in an area, row by row. */
function placesIn({ r1, c1, r2, c2 }: Area): [row: number, col: number][] {
	const places: [number, number][] = [];
	for (let row = r1; row <= r2; row++) {
		for (let col = c1; col <= c2; col++) {
			places.push([row, col]);
		}
	}
	return places;
}
interface TablePlace {
	sheet: string;
	r: number;
	c: number;
	rows: number;
	cols: number;
}
/** Where the table of a chart lies, when it is one: names above, categories at the left, a column for each series. */
function tableOf(xml: string): TablePlace | undefined {
	const series = readChart(xml, {}).groups.flatMap(group => group.series);
	const first = placeOf(series[0]?.vals?.f);
	if (!first || series.some(one => one.sizes || one.cats?.levels)) {
		return undefined;
	}
	const { sheet, a: area } = first;
	if (area.r1 < 1 || area.c1 < 1) {
		return undefined;
	}
	const isTable = series.every((one, index) => {
		const values = placeOf(one.vals?.f);
		const categories = one.cats?.f ? placeOf(one.cats.f) : undefined;
		const name = one.name.f ? placeOf(one.name.f) : undefined;
		return (
			values?.sheet === sheet &&
			values.a.r1 === area.r1 &&
			values.a.r2 === area.r2 &&
			values.a.c1 === area.c1 + index &&
			values.a.c2 === values.a.c1 &&
			(!one.cats ||
				(!!categories &&
					categories.sheet === sheet &&
					categories.a.r1 === area.r1 &&
					categories.a.r2 === area.r2 &&
					categories.a.c1 === area.c1 - 1 &&
					categories.a.c2 === categories.a.c1)) &&
			(!name || (name.sheet === sheet && name.a.r1 === area.r1 - 1 && name.a.c1 === values.a.c1))
		);
	});
	return isTable ? { sheet, r: area.r1 - 1, c: area.c1 - 1, rows: area.r2 - area.r1 + 1, cols: series.length } : undefined;
}
export function readGraph(deck: Deck, slide: Slide, id: string): GraphInfo {
	const xml = deck.pkg.text(chartPart(deck, slide, id));
	const chart = readChart(xml, {});
	const series = chart.groups.flatMap(group => group.series);
	const count = Math.max(0, ...series.map(one => Math.max(one.vals?.list.length ?? 0, one.cats?.list.length ?? 0)));
	const group = chart.groups[0];
	const categories = series.find(one => one.cats)?.cats?.list;
	const orNull = (value: number | string | null | undefined) => value ?? null;
	return {
		data: [
			[null, ...series.map(one => one.name.text)],
			...Array.from({ length: count }, (_, index): (string | number | null)[] => [
				orNull(categories?.[index]) ?? (categories ? null : index + 1),
				...series.map(one => orNull(one.vals?.list[index])),
			]),
		],
		...(tableOf(xml) ? {} : { fixed: true as const }),
		kind: group?.kind ?? 'bar',
		way: { ...(group?.flat ? { flat: true } : {}), ...(group?.stack ? { stack: group.stack } : {}) },
		title: chart.title?.text ?? '',
		...(chart.legend ? { legend: chart.legend.side } : {}),
		xTitle: chart.axes.find(axis => axis.kind !== 'val')?.title?.text ?? '',
		yTitle: chart.axes.find(axis => axis.kind === 'val')?.title?.text ?? '',
	};
}
const tidyGrid = (data: Grid): Grid => {
	const rows = data.map(row => row.slice(0, 256)).slice(0, 5000);
	const colCount = Math.max(2, ...rows.map(row => row.length));
	if (rows.length < 2) {
		throw new Problem('badEdit');
	}
	return rows.map(row => Array.from({ length: colCount }, (_, col) => row[col] ?? null));
};
/** The places a table's columns are called by, from where it begins. */
const columnsOf = (sheet: string, data: Grid, row: number, col: number): From[] => {
	const rangeOf = (firstRow: number, col: number, lastRow = firstRow) => {
		const nameOf = (row: number) => cellName(row, col).replace(/^([A-Z]+)(\d+)$/, '$$$1$$$2');
		return `${quoteSheet(sheet)}!${nameOf(firstRow)}${lastRow > firstRow ? `:${nameOf(lastRow)}` : ''}`;
	};
	return data[0].slice(1).map((_, index) => ({
		name: rangeOf(row, col + index + 1),
		cats: rangeOf(row + 1, col, row + data.length - 1),
		vals: rangeOf(row + 1, col + index + 1, row + data.length - 1),
	}));
};
/** The values of a table by their places, for what the chart itself remembers. */
const valuesOf =
	(sheet: string, data: Grid, firstRow: number, firstCol: number) =>
	(formula: string): Values | undefined => {
		const place = placeOf(formula);
		if (!place || place.sheet !== sheet) {
			return undefined;
		}
		return { format: 'General', list: placesIn(place.a).map(([row, col]) => data[row - firstRow]?.[col - firstCol] ?? null) };
	};
const cellsOf = (data: Grid, firstRow: number, firstCol: number) =>
	data.flatMap((row, rowIndex) =>
		row.map((value, colIndex) => ({
			r: firstRow + rowIndex,
			c: firstCol + colIndex,
			v: typeof value === 'string' && /^['=+@-]/.test(value) ? `'${value}` : value,
		})),
	);
function newBook(data: Grid): Buffer {
	const book = new Book();
	const sheet = book.addSheet('Sheet1');
	book.run({ t: 'set', s: sheet.id, cells: cellsOf(data, 0, 0) });
	return XlsxFile.from(book).save();
}
function attachBook(deck: Deck, part: string, data: Grid): void {
	const bookPart = nextName(deck, 'ppt/embeddings/Microsoft_Excel_Sheet1.xlsx');
	deck.pkg.set(bookPart, newBook(data));
	deck.pkg.defaultType('xlsx', BOOK);
	const id = deck.pkg.relate(part, 'package', bookPart);
	const text = deck.pkg.text(part);
	const root = parseXml(text).children.find(child => localName(child) === 'chartSpace')!;
	const prefix = root.name.replace(/\w+$/, '');
	deck.pkg.set(
		part,
		text.slice(0, root.start) +
			withKids(
				root,
				[
					'date1904',
					'lang',
					'roundedCorners',
					'AlternateContent',
					'style',
					'clrMapOvr',
					'pivotSource',
					'protection',
					'chart',
					'spPr',
					'txPr',
					'externalData',
					'printSettings',
					'userShapes',
					'extLst',
				],
				{
					externalData: `<${prefix}externalData xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${id}"><${prefix}autoUpdate val="0"/></${prefix}externalData>`,
				},
			) +
			text.slice(root.end),
	);
}

export function runGraph(deck: Deck, op: GraphOp): void {
	switch (op.t) {
		case 'chart':
			addChart(deck, op);
			return;
		case 'graph':
			changeChart(deck, op);
			return;
		case 'numbers':
			setNumbers(deck, op);
			return;
	}
}
function addChart(deck: Deck, op: GraphOp & { t: 'chart' }): void {
	const target = slideById(deck, op.s);
	requireUsualPrefix(deck);
	const data = tidyGrid(op.data);
	const part = nextName(deck, 'ppt/charts/chart1.xml');
	const id = freeId(shapeTree(deck, target));
	const chartXml = newChart({
		way: op.way,
		from: columnsOf('Sheet1', data, 0, 0),
		legend: data[0].length > 2 || /^(pie|doughnut)$/.test(op.way.kind) ? 'b' : null,
		title: op.title ?? null,
	});
	deck.pkg.set(part, withValues(forSlides(chartXml), valuesOf('Sheet1', data, 0, 0)));
	deck.pkg.contentType(part, CHART);
	attachBook(deck, part, data);
	const relationId = deck.pkg.relate(target.part, 'chart', part);
	insert(
		deck,
		target,
		`<p:graphicFrame ${NS}><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}"${op.title ? ` descr="${escapeAttr(op.title)}"` : ''}/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${emu(op.x)}" y="${emu(op.y)}"/><a:ext cx="${emu(op.w)}" cy="${emu(op.h)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${relationId}"/></a:graphicData></a:graphic></p:graphicFrame>`,
	);
}
/** A chart made for a sheet, without its white ground and with larger letters. */
const forSlides = (chartXml: string): string =>
	chartXml
		.replace(
			/<c:spPr><a:solidFill><a:schemeClr val="bg1"\/><\/a:solidFill><a:ln w="9525">.*?<\/a:ln><\/c:spPr>(?=<c:txPr>)/,
			'<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>',
		)
		.replace(/sz="(900|1000|1400)"/g, (_match, size: string) => `sz="${{ 900: 1200, 1000: 1200, 1400: 1800 }[size]}"`);
function changeChart(deck: Deck, op: GraphOp & { t: 'graph' }): void {
	const target = slideById(deck, op.s);
	const part = chartPart(deck, target, op.id);
	const before = deck.pkg.text(part);
	const graph = readGraph(deck, target, op.id);
	const table = tableOf(before);
	const after = editChart(before, op.change);
	deck.pkg.set(part, table && op.change.way ? withValues(after, valuesOf(table.sheet, graph.data, table.r, table.c)) : after);
}

// --- numbers ---

interface ChartBook {
	part: string;
	file: XlsxFile;
}
function setNumbers(deck: Deck, op: GraphOp & { t: 'numbers' }): void {
	const target = slideById(deck, op.s);
	const part = chartPart(deck, target, op.id);
	const table = tableOf(deck.pkg.text(part));
	const data = tidyGrid(op.data);
	const book = bookOf(deck, part);
	if (table) {
		setTable(deck, part, table, data, book);
		return;
	}
	const existing = readGraph(deck, target, op.id).data;
	if (data.length !== existing.length || data[0].length !== existing[0].length) {
		throw new Problem('fixedChart');
	}
	setScattered(deck, part, data, book);
}
/** The workbook a chart carries with it; one that cannot be read is made anew. */
function bookOf(deck: Deck, part: string): ChartBook | undefined {
	const inside = [...deck.pkg.relations(part).values()].find(relation => relation.type === 'package' && !relation.external);
	const bookPart = inside && deck.pkg.find(inside.target);
	if (!bookPart || !/\.xls[xm]$/i.test(bookPart)) {
		return undefined;
	}
	try {
		return { part: bookPart, file: XlsxFile.open(deck.pkg.read(bookPart)) };
	} catch {
		return undefined;
	}
}
function setTable(deck: Deck, part: string, table: TablePlace, data: Grid, book: ChartBook | undefined): void {
	const before = deck.pkg.text(part);
	const sheet = book?.file.book.sheets.find(other => other.name === table.sheet);
	if (book && sheet) {
		const cleared: Grid = Array.from({ length: Math.max(data.length, table.rows + 1) }, (_, row) =>
			Array.from({ length: Math.max(data[0].length, table.cols + 1) }, (_col, col) => data[row]?.[col] ?? null),
		);
		book.file.book.run({ t: 'set', s: sheet.id, cells: cellsOf(cleared, table.r, table.c) });
		deck.pkg.set(book.part, book.file.save());
	}
	const name = sheet ? table.sheet : 'Sheet1';
	const [row, col] = sheet ? [table.r, table.c] : [0, 0];
	const isSameSize = data.length === table.rows + 1 && data[0].length === table.cols + 1 && name === table.sheet;
	const chartXml = isSameSize ? before : editChart(before, { from: columnsOf(name, data, row, col) });
	deck.pkg.set(part, withValues(chartXml, valuesOf(name, data, row, col)));
	if (!sheet) {
		deck.pkg.unrelate(part, relation => relation.type === 'package');
		attachBook(deck, part, data);
	}
}
/** Values that lie here and there are written each to its own place. */
function setScattered(deck: Deck, part: string, data: Grid, book: ChartBook | undefined): void {
	const before = deck.pkg.text(part);
	const series = readChart(before, {}).groups.flatMap(group => group.series);
	const written = new Map<string, { sheet: string; r: number; c: number; v: string | number | null }>();
	const write = (formula: string | undefined, valueAt: (i: number) => string | number | null) => {
		const place = placeOf(formula);
		if (place) {
			placesIn(place.a).forEach(([row, col], index) =>
				written.set(`${place.sheet}!${row},${col}`, { sheet: place.sheet, r: row, c: col, v: valueAt(index) }),
			);
		}
	};
	series.forEach((one, seriesIndex) => {
		write(one.name.f, () => data[0][seriesIndex + 1]);
		if (!one.cats?.levels) {
			write(one.cats?.f, rowIndex => data[rowIndex + 1]?.[0] ?? null);
		}
		write(one.vals?.f, rowIndex => data[rowIndex + 1]?.[seriesIndex + 1] ?? null);
	});
	if (book) {
		for (const sheet of book.file.book.sheets) {
			const changed = [...written.values()].filter(cell => cell.sheet === sheet.name);
			if (changed.length) {
				book.file.book.run({ t: 'set', s: sheet.id, cells: changed.map(({ r, c, v }) => ({ r, c, v })) });
			}
		}
		deck.pkg.set(book.part, book.file.save());
	}
	const sources = series.flatMap(one => [one.vals, one.cats]);
	deck.pkg.set(
		part,
		withValues(before, formula => {
			const place = placeOf(formula);
			if (!place || !written.has(`${place.sheet}!${place.a.r1},${place.a.c1}`)) {
				return undefined;
			}
			return {
				format: sources.find(source => source?.f === formula)?.format ?? 'General',
				list: placesIn(place.a).map(([row, col]) => written.get(`${place.sheet}!${row},${col}`)?.v ?? null),
			};
		}),
	);
}
