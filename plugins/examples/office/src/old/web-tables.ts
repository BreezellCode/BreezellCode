import { rgbOf } from './css';
import { XmlAttributes, Props } from './docx-props';
import { Cell } from './docx-table';
import { borderLine, lengthOf, twips } from './web-looks';
import { Tag, textOf } from './web-tree';

export interface TableRow {
	tag: Tag;
	isHeader: boolean;
}
/** A cell in its column. Without a tag it is one that a cell above reaches into. */
export interface GridCell {
	tag?: Tag;
	col: number;
	span: number;
	merge?: Cell['merge'];
}

export const within = (value: string | undefined, low: number, high: number): number =>
	Math.max(low, Math.min(high, Math.trunc(+(value ?? '')) || low));
/** The cells of each row in their columns, with those that reach down from above. */
export function gridOf(rows: readonly TableRow[]): GridCell[][] {
	const spanning: { left: number; span: number }[] = [];
	return rows.map((row, rowIndex) => {
		const gridRow: GridCell[] = [];
		let col = 0;
		const passSpanning = () => {
			for (let above = spanning[col]; above?.left > 0; above = spanning[col]) {
				above.left--;
				gridRow.push({ col, span: above.span, merge: 'continue' });
				col += above.span;
			}
		};
		for (const tag of row.tag.children) {
			if (typeof tag === 'string' || !/^t[dh]$/.test(tag.name) || col > 62) {
				continue;
			}
			passSpanning();
			const span = within(tag.attributes.colspan, 1, 63 - Math.min(62, col));
			const rowSpan = Math.min(within(tag.attributes.rowspan, 1, 5000), rows.length - rowIndex);
			gridRow.push({ tag, col, span, merge: rowSpan > 1 ? 'restart' : undefined });
			if (rowSpan > 1) {
				spanning[col] = { left: rowSpan - 1, span };
			}
			col += span;
		}
		passSpanning();
		return gridRow;
	});
}
export const columnCount = (grid: readonly GridCell[][]): number =>
	Math.max(0, ...grid.map(row => row.reduce((count, cell) => Math.max(count, cell.col + cell.span), 0)));
/** Where the columns begin and end, in points: as wide as the page says, and else by their text. */
export function edgesOf(
	grid: readonly GridCell[][],
	colCount: number,
	colWidths: readonly string[],
	styleFor: (tag: Tag) => XmlAttributes,
	{ tableWidth, room, fontSize }: { tableWidth: number | undefined; room: number; fontSize: number },
): number[] {
	const givenWidths: (number | undefined)[] = [];
	const textWidths = Array<number>(colCount).fill(24);
	const giveWidth = (col: number, value: string | number | undefined) => {
		const points = lengthOf(value, fontSize, Math.min(room, tableWidth ?? room));
		if (points && points > (givenWidths[col] ?? 0)) {
			givenWidths[col] = points;
		}
	};
	colWidths.slice(0, colCount).forEach((value, col) => giveWidth(col, value));
	for (const row of grid) {
		for (const cell of row) {
			if (cell.tag && cell.span === 1) {
				giveWidth(cell.col, styleFor(cell.tag).width ?? cell.tag.attributes.width);
				for (const line of textOf(cell.tag).slice(0, 500).split(/\n/)) {
					textWidths[cell.col] = Math.max(
						textWidths[cell.col],
						Math.min(240, 14 + [...line.trim()].reduce((sum, char) => sum + (char > '\u2e7f' ? 1 : 0.52), 0) * fontSize),
					);
				}
			}
		}
	}
	const givenSum = givenWidths.reduce<number>((sum, points) => sum + (points ?? 0), 0);
	const openSum = textWidths.reduce((sum, points, col) => sum + (givenWidths[col] ? 0 : points), 0);
	const openRoom = tableWidth
		? Math.max(tableWidth - givenSum, openSum * 0.3)
		: Math.min(openSum, Math.max(room - givenSum, openSum * 0.3));
	let widths = textWidths.map((points, col) => givenWidths[col] ?? (points / openSum) * openRoom);
	const sum = widths.reduce((total, points) => total + points, 0);
	const finalWidth = Math.min(tableWidth ?? sum, Math.max(room, 72));
	widths = widths.map(points => (points / sum) * finalWidth);
	const edges = [0];
	widths.forEach(points => edges.push(edges[edges.length - 1] + Math.max(6, points)));
	return edges;
}
const borderOf = (ownStyle: XmlAttributes, position: string) =>
	borderLine(
		ownStyle[`border-${position}`] ??
			ownStyle.border ??
			(ownStyle['border-style']
				? [ownStyle['border-width'], ownStyle['border-style'], ownStyle['border-color']].join(' ')
				: undefined),
	);
/** `isCentered`: what is around the table is centered. */
export function tablePropsOf(tag: Tag, style: XmlAttributes, padding: number, isCentered: boolean): Props {
	const borderWidth = +(tag.attributes.border ?? 0) || (tag.attributes.border === '' ? 1 : 0);
	const result: Props = {
		'tblCellMar/left': { w: twips(padding), type: 'dxa' },
		'tblCellMar/right': { w: twips(padding), type: 'dxa' },
	};
	if (
		tag.attributes.align?.toLowerCase() === 'center' ||
		/auto/.test(`${style.margin ?? ''} ${style['margin-left'] ?? ''}`) ||
		isCentered
	) {
		result.jc = { val: 'center' };
	}
	for (const position of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) {
		const border = borderWidth
			? {
					val: 'single',
					sz: Math.min(48, Math.round(borderWidth * 6)),
					space: 0,
					color: rgbOf(tag.attributes.bordercolor) ?? 'auto',
				}
			: position.startsWith('in')
				? undefined
				: borderOf(style, position);
		if (border) {
			result[`tblBorders/${position}`] = border;
		}
	}
	return result;
}
export function cellPropsOf(cellStyle: XmlAttributes, rowStyle: XmlAttributes, fill: string | undefined): Props {
	const cellProps: Props = {};
	for (const position of ['top', 'left', 'bottom', 'right']) {
		const border = borderOf(cellStyle, position);
		if (border) {
			cellProps[`tcBorders/${position}`] = border;
		}
	}
	if (fill) {
		cellProps.shd = { val: 'clear', color: 'auto', fill };
	}
	const verticalAlign = String(cellStyle['vertical-align'] ?? rowStyle['vertical-align'] ?? 'middle').toLowerCase();
	if (verticalAlign === 'middle' || verticalAlign === 'bottom') {
		cellProps.vAlign = { val: verticalAlign === 'middle' ? 'center' : verticalAlign };
	}
	return cellProps;
}
