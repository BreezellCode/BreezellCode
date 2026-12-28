import { Fragment, Node } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { TableMap } from 'prosemirror-tables';
import { childNamed, localName, rawOf } from '../core/xml';
import { lineXml, shadeXml, textIn } from './edit';
import { elementsWith, parsedProperties, Line, patch, val } from './looks';

const ROW_ORDER =
	'cnfStyle divId gridBefore gridAfter wBefore wAfter cantSplit trHeight tblHeader tblCellSpacing jc hidden ins del trPrChange'.split(
		' ',
	);
const TABLE_ORDER =
	'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription tblPrChange'.split(
		' ',
	);
/** Properties of a row or table with some set or (null) taken away, in the order Word asks for. */
function changed(xml: string, changes: Record<string, string | null>, order: string[], wrapper?: string): string {
	const root = parsedProperties(xml);
	const container = wrapper ? childNamed(root, wrapper) : root;
	const content = elementsWith(container, changes, order);
	if (!wrapper) {
		return content;
	}
	const element = content ? `<w:${wrapper}>${content}</w:${wrapper}>` : '';
	return container ? xml.slice(0, container.start) + element + xml.slice(container.end) : xml + element;
}
export const rowWith = (trpr: string, changes: Record<string, string | null>): string => changed(trpr, changes, ROW_ORDER, 'trPr');
export const tableWith = (tblpr: string, changes: Record<string, string | null>): string => changed(tblpr, changes, TABLE_ORDER);
/** The cells of a table with their places. */
function cells(table: Node, start: number): { node: Node; pos: number; left: number; right: number; top: number; bottom: number }[] {
	const map = TableMap.get(table);
	const seen = new Set<number>();
	const result: ReturnType<typeof cells> = [];
	for (const offset of map.map) {
		if (seen.has(offset)) {
			continue;
		}
		seen.add(offset);
		result.push({ node: table.nodeAt(offset)!, pos: start + offset, ...map.findCell(offset) });
	}
	return result;
}

/** Columns of these widths, in pixels. */
export function setWidths(tr: Transform, pos: number, widths: number[]): void {
	const table = tr.doc.nodeAt(pos)!;
	for (const cell of cells(table, pos + 1)) {
		const cellWidths = widths.slice(cell.left, cell.right).map(width => Math.max(12, Math.round(width)));
		if (JSON.stringify(cellWidths) !== JSON.stringify(cell.node.attrs.colwidth)) {
			tr.setNodeAttribute(cell.pos, 'colwidth', cellWidths);
		}
	}
}
export const widthsOf = (table: Node): number[] => {
	const map = TableMap.get(table);
	const widths: number[] = Array(map.width).fill(0) as number[];
	for (const cell of cells(table, 0)) {
		((cell.node.attrs.colwidth as number[] | null) ?? []).forEach((width, index) => {
			widths[cell.left + index] ||= width;
		});
	}
	return widths.map(width => width || 80);
};
const rowAt = (table: Node, pos: number, index: number): { node: Node; pos: number } => {
	let rowPos = pos + 1;
	for (let before = 0; before < index; before++) {
		rowPos += table.child(before).nodeSize;
	}
	return { node: table.child(index), pos: rowPos };
};
/** A row at least this high, in pixels; without a number as high as what is in it. */
export function setRowHigh(tr: Transform, pos: number, index: number, height?: number): void {
	const row = rowAt(tr.doc.nodeAt(pos)!, pos, index);
	tr.setNodeAttribute(
		row.pos,
		'trpr',
		rowWith(row.node.attrs.trpr as string, { trHeight: height ? `<w:trHeight w:val="${Math.round(height * 15)}"/>` : null }),
	);
}
/** Something that is on or off for rows: shown again on every page, or never cut in two. */
export function setRows(tr: Transform, pos: number, from: number, to: number, name: 'tblHeader' | 'cantSplit', on: boolean): void {
	const table = tr.doc.nodeAt(pos)!;
	for (let index = from; index < to; index++) {
		const row = rowAt(table, pos, index);
		tr.setNodeAttribute(row.pos, 'trpr', rowWith(row.node.attrs.trpr as string, { [name]: on ? val(name) : null }));
	}
}
export const rowHas = (table: Node, index: number, name: 'tblHeader' | 'cantSplit'): boolean =>
	new RegExp(`<w:${name}(?!\\s+w:val="(?:0|false|off)")`).test(table.child(index).attrs.trpr as string);

type Side = 'top' | 'left' | 'bottom' | 'right';
export interface Rect {
	left: number;
	right: number;
	top: number;
	bottom: number;
}
/** Where lines go: around the chosen cells, between them, or on one side of them. */
export type Where = 'all' | 'none' | 'outside' | 'inside' | Side;
export function setBorders(tr: Transform, pos: number, rect: Rect, where: Where, line: Line | null): void {
	for (const cell of cells(tr.doc.nodeAt(pos)!, pos + 1)) {
		const changes: Partial<Record<Side, Line | null>> = {};
		const isChosen = cell.left < rect.right && cell.right > rect.left && cell.top < rect.bottom && cell.bottom > rect.top;
		const isAtEdge: Record<Side, boolean> = {
			top: cell.top === rect.top,
			left: cell.left === rect.left,
			bottom: cell.bottom === rect.bottom,
			right: cell.right === rect.right,
		};
		if (isChosen) {
			for (const side of ['top', 'left', 'bottom', 'right'] as Side[]) {
				if (
					where === 'all' ||
					where === 'none' ||
					(where === 'outside' && isAtEdge[side]) ||
					(where === 'inside' && !isAtEdge[side]) ||
					(where === side && isAtEdge[side])
				) {
					changes[side] = where === 'none' ? null : line;
				}
			}
		} else {
			/* the neighbour's own line would be drawn over it */ const neighbours: [Side, boolean][] = [
				['bottom', cell.bottom === rect.top && cell.left < rect.right && cell.right > rect.left],
				['top', cell.top === rect.bottom && cell.left < rect.right && cell.right > rect.left],
				['right', cell.right === rect.left && cell.top < rect.bottom && cell.bottom > rect.top],
				['left', cell.left === rect.right && cell.top < rect.bottom && cell.bottom > rect.top],
			];
			const opposite: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
			for (const [side, isNeighbour] of neighbours) {
				if (isNeighbour && (where === 'all' || where === 'none' || where === 'outside' || where === opposite[side])) {
					changes[side] = where === 'none' ? null : line;
				}
			}
		}
		if (!Object.keys(changes).length) {
			continue;
		}
		const tcpr = cell.node.attrs.tcpr as string;
		const oldBorders = childNamed(parsedProperties(tcpr), 'tcBorders');
		const borders = new Map<string, string>(
			(oldBorders?.children ?? []).map(child => [localName(child).replace('start', 'left').replace('end', 'right'), rawOf(child)]),
		);
		for (const [side, sideLine] of Object.entries(changes)) {
			borders.set(side, lineXml(side, sideLine));
		}
		const order = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV', 'tl2br', 'tr2bl'];
		tr.setNodeAttribute(
			cell.pos,
			'tcpr',
			patch(
				tcpr,
				{
					tcBorders: `<w:tcBorders>${[...borders]
						.sort((first, second) => order.indexOf(first[0]) - order.indexOf(second[0]))
						.map(entry => entry[1])
						.join('')}</w:tcBorders>`,
				},
				'c',
			),
		);
	}
}
/** Properties of the chosen cells. */
export function setCells(tr: Transform, pos: number, rect: Rect, changes: Record<string, string | null>): void {
	for (const cell of cells(tr.doc.nodeAt(pos)!, pos + 1)) {
		if (cell.left < rect.right && cell.right > rect.left && cell.top < rect.bottom && cell.bottom > rect.top) {
			tr.setNodeAttribute(cell.pos, 'tcpr', patch(cell.node.attrs.tcpr as string, changes, 'c'));
		}
	}
}
export const fillCells = (tr: Transform, pos: number, rect: Rect, color: string | null): void =>
	setCells(tr, pos, rect, { shd: shadeXml(color) });
/** Where the table stands between the margins. */
export function setPlace(tr: Transform, pos: number, align: 'left' | 'center' | 'right'): void {
	const table = tr.doc.nodeAt(pos)!;
	tr.setNodeAttribute(
		pos,
		'tblpr',
		tableWith(table.attrs.tblpr as string, {
			jc: align === 'left' ? null : val('jc', align),
			...(align === 'left' ? {} : { tblInd: null }),
		}),
	);
}

const numberIn = (text: string): number | undefined => {
	const digits = text.replace(/[\s,$€£¥%]|NT|US/g, '');
	return /^\(?[-+]?\d+(\.\d+)?\)?$/.test(digits)
		? parseFloat(digits.replace(/[()]/g, '')) * (digits.startsWith('(') ? -1 : 1)
		: undefined;
};
/** Puts the rows in order by one column: numbers by size, words by the alphabet. Rows that are joined with others cannot be moved. */
export function sortRows(tr: Transform, pos: number, col: number, isDescending: boolean, lang: string): boolean {
	const table = tr.doc.nodeAt(pos)!;
	const map = TableMap.get(table);
	const firstBodyRow = [...Array(table.childCount).keys()].findIndex(index => !rowHas(table, index, 'tblHeader'));
	const first = firstBodyRow < 0 ? 0 : firstBodyRow;
	const rows: { node: Node; key: string }[] = [];
	for (const cell of cells(table, 0)) {
		if (cell.bottom - cell.top > 1) {
			return false;
		}
	}
	for (let index = first; index < table.childCount; index++) {
		rows.push({ node: table.child(index), key: textIn(table.nodeAt(map.map[index * map.width + col])!).trim() });
	}
	/* a first row that is no number above numbers is a heading */ const headings =
		!first &&
		rows.length > 1 &&
		numberIn(rows[0].key) === undefined &&
		rows.slice(1).every(row => !row.key || numberIn(row.key) !== undefined)
			? 1
			: 0;
	const sortable = rows.slice(headings);
	const compareKeys = (first: string, second: string) => {
		const firstNumber = numberIn(first);
		const secondNumber = numberIn(second);
		return firstNumber !== undefined && secondNumber !== undefined
			? firstNumber - secondNumber
			: firstNumber !== undefined
				? -1
				: secondNumber !== undefined
					? 1
					: first.localeCompare(second, lang, { numeric: true });
	};
	const sorted = [...sortable].sort((first, second) =>
		!first.key !== !second.key ? (first.key ? -1 : 1) : (isDescending ? -1 : 1) * compareKeys(first.key, second.key),
	);
	if (sorted.every((row, index) => row === sortable[index])) {
		return true;
	}
	let start = pos + 1;
	for (let index = 0; index < first + headings; index++) {
		start += table.child(index).nodeSize;
	}
	tr.replaceWith(
		start,
		pos + table.nodeSize - 1,
		sorted.map(row => row.node),
	);
	return true;
}
/** What the numbers above (or else to the left of) a cell add up to, as Word's own formula does. */
export function sumFor(table: Node, rect: Rect): { code: string; text: string } | undefined {
	const map = TableMap.get(table);
	const numbersIn = (offsets: number[]) => {
		const numbers: number[] = [];
		for (const offset of offsets) {
			const value = numberIn(textIn(table.nodeAt(offset)!).trim());
			if (value === undefined) {
				if (numbers.length) {
					break;
				}
				continue;
			}
			numbers.push(value);
		}
		return numbers;
	};
	const above = numbersIn(Array.from({ length: rect.top }, (_, index) => map.map[(rect.top - 1 - index) * map.width + rect.left]));
	const left = above.length
		? []
		: numbersIn(Array.from({ length: rect.left }, (_, index) => map.map[rect.top * map.width + rect.left - 1 - index]));
	const numbers = above.length ? above : left;
	if (!numbers.length) {
		return undefined;
	}
	const digits = Math.max(...numbers.map(value => (/\.(\d+)$/.exec(String(value))?.[1] ?? '').length));
	return { code: `=SUM(${above.length ? 'ABOVE' : 'LEFT'})`, text: numbers.reduce((sum, value) => sum + value, 0).toFixed(digits) };
}
/** The table's style by its id; empty for none. */
export const styledTable = (tblpr: string, id: string): string =>
	tableWith(tblpr, {
		tblStyle: id ? val('tblStyle', id) : null,
		tblBorders: null,
		...(childNamed(parsedProperties(tblpr), 'tblLook')
			? {}
			: {
					tblLook:
						'<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>',
				}),
	});
/** Makes one cell into so many beside and below each other; the cells around it reach over the new columns and rows. What was in it is in the first one. */
export function divide(tr: Transform, pos: number, rect: Rect, cols: number, rows: number): void {
	const table = tr.doc.nodeAt(pos)!;
	const allCells = cells(table, pos + 1);
	const divided = allCells.find(cell => cell.left === rect.left && cell.top === rect.top)!;
	const colspan = divided.right - divided.left;
	const rowspan = divided.bottom - divided.top;
	const addedCols = Math.max(0, cols - colspan);
	const addedRows = Math.max(0, rows - rowspan);
	const widths = widthsOf(table);
	const rowCount = table.childCount;
	const lastWidth = widths[divided.right - 1];
	const newWidths = [
		...widths.slice(0, divided.right - 1),
		...(Array(addedCols + 1).fill(lastWidth / (addedCols + 1)) as number[]),
		...widths.slice(divided.right),
	].map(Math.round);
	/** So many pieces of so many, as even as they can be. */ const evenParts = (count: number, total: number) =>
		Array.from({ length: count }, (_, index) => Math.floor((total * (index + 1)) / count) - Math.floor((total * index) / count));
	const colspans = evenParts(cols, colspan + addedCols);
	const rowspans = evenParts(rows, rowspan + addedRows);
	const newCells: { node: Node; row: number; left: number }[] = [];
	const emptyParagraph = divided.node.type.schema.nodes.para.create({
		ppr: divided.node.firstChild?.type.name === 'para' ? (divided.node.firstChild.attrs.ppr as string) : '',
	});
	const addCell = (node: Node, row: number, left: number, colspan: number, rowspan: number, content = node.content) =>
		newCells.push({
			row,
			left,
			node: node.type.create({ ...node.attrs, src: -1, colspan, rowspan, colwidth: newWidths.slice(left, left + colspan) }, content),
		});
	let top = divided.top;
	rowspans.forEach((cellRowspan, rowIndex) => {
		let left = divided.left;
		colspans.forEach((cellColspan, colIndex) => {
			addCell(divided.node, top, left, cellColspan, cellRowspan, colIndex || rowIndex ? Fragment.from(emptyParagraph) : undefined);
			left += cellColspan;
		});
		top += cellRowspan;
	});
	for (const cell of allCells) {
		if (cell === divided) {
			continue;
		}
		const spansDivided = cell.left < divided.right && cell.right >= divided.right;
		const isBeside = cell.top < divided.bottom && cell.bottom >= divided.bottom;
		addCell(
			cell.node,
			cell.top + (cell.top >= divided.bottom ? addedRows : 0),
			cell.left + (cell.left >= divided.right ? addedCols : 0),
			cell.right - cell.left + (spansDivided && !(cell.left >= divided.right) ? addedCols : 0),
			cell.bottom - cell.top + (isBeside ? addedRows : 0),
		);
	}
	const newRows: Node[] = [];
	for (let index = 0; index < rowCount + addedRows; index++) {
		const oldIndex = index < divided.bottom ? index : index < divided.bottom + addedRows ? divided.bottom - 1 : index - addedRows;
		const row = table.child(oldIndex);
		const newAttrs =
			(index >= divided.bottom && index < divided.bottom + addedRows) || (addedRows && oldIndex === divided.bottom - 1)
				? { ...row.attrs, src: -1, trpr: rowWith(row.attrs.trpr as string, { trHeight: null }) }
				: { ...row.attrs, src: -1 };
		newRows.push(
			row.type.create(
				newAttrs,
				newCells
					.filter(cell => cell.row === index)
					.sort((first, second) => first.left - second.left)
					.map(cell => cell.node),
			),
		);
	}
	tr.replaceWith(pos, pos + table.nodeSize, table.type.create({ ...table.attrs, src: -1, grid: '' }, newRows));
}
