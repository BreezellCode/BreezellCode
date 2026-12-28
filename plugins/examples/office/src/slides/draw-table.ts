import { attribute, childNamed, childrenNamed, localName, numberAttribute, parseXml, textOf, Xml } from '../core/xml';
import type { Cell, Deck, Item } from './deck';
import type { Env } from './draw';
import { Body, body } from './text';
import { cssColor, fillIn, rgbaOf, Hues, isTrue, Paint, paint, px, stroke, Stroke } from './theme';

// --- styles that are built into PowerPoint and not in the file ---

const SIDES = ['left', 'right', 'top', 'bottom', 'insideH', 'insideV'];
const accentStyle = (color: string): string => {
	const borderLine = (side: string, width = 12700) =>
		`<a:${side}><a:ln w="${width}"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:${side}>`;
	const fillWith = (tone: string) => `<a:fill><a:solidFill><a:schemeClr val="${color}">${tone}</a:schemeClr></a:solidFill></a:fill>`;
	const headStyle = (borders: string) =>
		`<a:tcTxStyle b="on"><a:schemeClr val="lt1"/></a:tcTxStyle><a:tcStyle><a:tcBdr>${borders}</a:tcBdr>${fillWith('')}</a:tcStyle>`;
	return `<a:tblStyle><a:wholeTbl><a:tcTxStyle><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr>${SIDES.map(side => borderLine(side)).join('')}</a:tcBdr>${fillWith('<a:tint val="20000"/>')}</a:tcStyle></a:wholeTbl><a:band1H><a:tcStyle>${fillWith('<a:tint val="40000"/>')}</a:tcStyle></a:band1H><a:band1V><a:tcStyle>${fillWith('<a:tint val="40000"/>')}</a:tcStyle></a:band1V><a:lastCol>${headStyle('')}</a:lastCol><a:firstCol>${headStyle('')}</a:firstCol><a:lastRow>${headStyle(borderLine('top', 38100))}</a:lastRow><a:firstRow>${headStyle(borderLine('bottom', 38100))}</a:firstRow></a:tblStyle>`;
};
const ACCENT_STYLES: Record<string, string> = {
	'{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}': 'accent1',
	'{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}': 'accent2',
	'{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}': 'accent3',
	'{00A15C55-8517-42AA-B614-E9B94910E393}': 'accent4',
	'{7DF18680-E054-41AD-8BC1-D1AEF772440D}': 'accent5',
	'{93296810-A885-4BE3-A3E7-6D5BEEA58F35}': 'accent6',
	'{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}': 'dk1',
};
const NO_STYLE = '{2D5ABB26-0587-4C30-8999-92F81FD0307C}';
const GRID_STYLE = `<a:tblStyle><a:wholeTbl><a:tcStyle><a:tcBdr>${SIDES.map(side => `<a:${side}><a:ln w="12700"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:ln></a:${side}>`).join('')}</a:tcBdr></a:tcStyle></a:wholeTbl></a:tblStyle>`;
/** One that is not known here is shown as a plain grid. */
export function builtInTableStyle(id: string | undefined): Xml | undefined {
	if (!id || id === NO_STYLE) {
		return undefined;
	}
	return parseXml(ACCENT_STYLES[id] ? accentStyle(ACCENT_STYLES[id]) : GRID_STYLE).children[0];
}

// --- tables ---

interface TableStyle {
	style: Xml | undefined;
	/** Is a part of the style, such as `firstRow`, switched on? */
	isOn: (flag: string) => boolean;
	rowCount: number;
	colCount: number;
}
interface Spot {
	row: number;
	col: number;
	rowSpan: number;
	colSpan: number;
}
type Side = 'l' | 'r' | 't' | 'd';
interface CellStyle {
	fill?: Paint | null;
	ink?: string;
	bold?: boolean;
	italic?: boolean;
	borders: Partial<Record<Side, Xml>>;
}

export function drawTable(table: Xml, item: Item, env: Env): void {
	const rows = childrenNamed(table, 'tr');
	const cols = childrenNamed(childNamed(table, 'tblGrid'), 'gridCol').map(column => px(numberAttribute(column, 'w')));
	const tableStyle = tableStyleOf(table, env.deck, rows.length, cols.length);
	item.cols = cols;
	item.w = cols.reduce((sum, width) => sum + width, 0) || item.w;
	item.rows = rows.map((row, rowIndex) => ({
		h: px(numberAttribute(row, 'h')),
		c: childrenNamed(row, 'tc').map((cell, colIndex): Cell | null => {
			if (isTrue(cell, 'hMerge') || isTrue(cell, 'vMerge')) {
				return null;
			}
			const spot = {
				row: rowIndex,
				col: colIndex,
				rowSpan: numberAttribute(cell, 'rowSpan') ?? 1,
				colSpan: numberAttribute(cell, 'gridSpan') ?? 1,
			};
			return drawCell(cell, spot, cellStyleAt(tableStyle, spot, env.hues), env);
		}),
	}));
	item.h = Math.max(
		item.h,
		item.rows.reduce((sum, row) => sum + row.h, 0),
	);
}
function tableStyleOf(table: Xml, deck: Deck, rowCount: number, colCount: number): TableStyle {
	const properties = childNamed(table, 'tblPr');
	return {
		style: deck.tableStyle(textOf(childNamed(properties, 'tableStyleId')).trim() || undefined),
		isOn: flag => isTrue(properties, flag),
		rowCount,
		colCount,
	};
}
/** The parts of a table's style that hold for a cell; a later one goes over those before it. */
function stylePartsAt({ style, isOn, rowCount, colCount }: TableStyle, { row, col, colSpan }: Spot): Xml[] {
	const bandRow = isOn('firstRow') ? row - 1 : row;
	const bandCol = isOn('firstCol') ? col - 1 : col;
	const isFirstRow = isOn('firstRow') && row === 0;
	const isLastRow = isOn('lastRow') && row === rowCount - 1;
	const isFirstCol = isOn('firstCol') && col === 0;
	const isLastCol = isOn('lastCol') && col + colSpan >= colCount;
	return [
		'wholeTbl',
		...(isOn('bandCol') && !isFirstCol && !isLastCol ? [bandCol % 2 ? 'band2V' : 'band1V'] : []),
		...(isOn('bandRow') && !isFirstRow && !isLastRow ? [bandRow % 2 ? 'band2H' : 'band1H'] : []),
		...(isLastCol ? ['lastCol'] : []),
		...(isFirstCol ? ['firstCol'] : []),
		...(isLastRow ? ['lastRow'] : []),
		...(isFirstRow ? ['firstRow'] : []),
	]
		.map(partName => childNamed(style, partName))
		.filter((part): part is Xml => !!part);
}
function cellStyleAt(tableStyle: TableStyle, spot: Spot, hues: Hues): CellStyle {
	const found: CellStyle = { borders: {} };
	for (const stylePart of stylePartsAt(tableStyle, spot)) {
		found.fill = styleFill(stylePart, hues, found.fill);
		const textStyle = childNamed(stylePart, 'tcTxStyle');
		found.ink = cssColor(textStyle, hues) ?? cssColor(childNamed(textStyle, 'fontRef'), hues) ?? found.ink;
		found.bold = styleFlag(textStyle, 'b') ?? found.bold;
		found.italic = styleFlag(textStyle, 'i') ?? found.italic;
		Object.assign(found.borders, styleBorders(stylePart, tableStyle, spot));
	}
	return found;
}
function styleFill(stylePart: Xml, hues: Hues, before: Paint | null | undefined): Paint | null | undefined {
	const cellStyle = childNamed(stylePart, 'tcStyle');
	const fill = paint(fillIn(childNamed(cellStyle, 'fill')), hues);
	if (fill !== undefined) {
		return fill;
	}
	const reference = childNamed(cellStyle, 'fillRef');
	const index = numberAttribute(reference, 'idx') ?? 0;
	return index ? paint(hues.theme.fills[index - 1], { ...hues, own: rgbaOf(reference, hues) }) : before;
}
function styleFlag(textStyle: Xml | undefined, name: string): boolean | undefined {
	const value = attribute(textStyle, name);
	return value && value !== 'def' ? value === 'on' : undefined;
}
function styleBorders(
	stylePart: Xml,
	{ rowCount, colCount }: TableStyle,
	{ row, col, rowSpan, colSpan }: Spot,
): Partial<Record<Side, Xml>> {
	const isWholeTable = localName(stylePart) === 'wholeTbl';
	const lines = childNamed(childNamed(stylePart, 'tcStyle'), 'tcBdr');
	const found: Partial<Record<Side, Xml>> = {};
	for (const [side, outer, inner, isEdge] of [
		['l', 'left', 'insideV', col === 0],
		['r', 'right', 'insideV', col + colSpan >= colCount],
		['t', 'top', 'insideH', row === 0],
		['d', 'bottom', 'insideH', row + rowSpan >= rowCount],
	] as const) {
		const border = childNamed(lines, isWholeTable && !isEdge ? inner : outer);
		if (border) {
			found[side] = childNamed(border, 'ln') ?? border;
		}
	}
	return found;
}

const OWN_BORDERS = { l: 'lnL', r: 'lnR', t: 'lnT', d: 'lnB' } as const;
function drawCell(cell: Xml, { rowSpan, colSpan }: Spot, style: CellStyle, env: Env): Cell {
	const { hues } = env;
	const properties = childNamed(cell, 'tcPr');
	const ownFill = paint(fillIn(properties), hues);
	const fill = ownFill !== undefined ? ownFill : style.fill;
	const borders = (['l', 'r', 't', 'd'] as const)
		.map((side): [Side, Stroke | undefined] => [side, stroke([style.borders[side], childNamed(properties, OWN_BORDERS[side])], hues)])
		.filter(([, line]) => line);
	return {
		b: cellText(cell, properties, style, env),
		cs: colSpan,
		rs: rowSpan,
		...(fill !== undefined ? { f: fill } : {}),
		...Object.fromEntries(borders),
	};
}
function cellText(cell: Xml, properties: Xml | undefined, { ink, bold, italic }: CellStyle, env: Env): Body {
	const textBody = childNamed(cell, 'txBody') ?? parseXml('<a:txBody><a:p/></a:txBody>').children[0];
	const text = body(textBody, {
		hues: env.hues,
		lists: [childNamed(env.tx, 'otherStyle'), env.deck.usual, childNamed(textBody, 'lstStyle')],
		boxes: [],
		ink,
		bold,
		italic,
		under: 2,
		no: env.no,
		link: link => env.deck.leads(env.part, link),
	});
	text.ins = [
		px(numberAttribute(properties, 'marL') ?? 91440),
		px(numberAttribute(properties, 'marT') ?? 45720),
		px(numberAttribute(properties, 'marR') ?? 91440),
		px(numberAttribute(properties, 'marB') ?? 45720),
	];
	const anchor = attribute(properties, 'anchor');
	text.anchor = anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : 'top';
	return text;
}
