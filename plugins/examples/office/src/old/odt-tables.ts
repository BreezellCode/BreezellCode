import { localName, Xml } from '../core/xml';
import { Props } from './docx-props';
import { Styles } from './odt-styles';
import { Attributes, attributesOf, borderOf, countOf, rgbOf, shareOf, SIDES, twipsOf } from './odt-values';

/** The rows of a table, each with whether it is one of its head, and what its columns say. */
export function partsOf(table: Xml, styles: Styles): { rows: [row: Xml, isHeader: boolean][]; cols: Attributes[] } {
	const rows: [Xml, boolean][] = [];
	const cols: Attributes[] = [];
	const collect = (parent: Xml, isHeader: boolean) => {
		for (const child of parent.children) {
			const name = localName(child);
			if (name === 'table-row') {
				rows.push([child, isHeader]);
			} else if (name === 'table-column') {
				const colAttributes = attributesOf(child);
				const column = styles.plain('table-column', colAttributes['style-name'], 'table-column-properties');
				for (
					let copies = Math.max(1, countOf(colAttributes['number-columns-repeated'], 1, 63));
					copies > 0 && cols.length < 63;
					copies--
				) {
					cols.push(column);
				}
			} else if (/^table-(header-)?(rows|columns)$|-group$/.test(name)) {
				collect(child, isHeader || name === 'table-header-rows');
			}
		}
	};
	collect(table, false);
	return { rows, cols };
}
/** Where the columns of a table begin and end, in twips. `room`: the width there is for it. */
export function edgesOf(tableStyle: Attributes, cols: readonly Attributes[], room: number): number[] {
	const marginOf = (side: string) => twipsOf(tableStyle[`margin-${side}`] ?? tableStyle.margin) ?? 0;
	const align = tableStyle.align;
	const fullWidth = room - (align === 'margins' || !align ? marginOf('left') + marginOf('right') : 0);
	const tableWidth = Math.max(
		200,
		align === 'margins' || !align
			? fullWidth
			: (shareOf(tableStyle['rel-width']) ?? 0) * room || (twipsOf(tableStyle.width) ?? fullWidth),
	);
	const colWidths = cols.map(col => twipsOf(col['column-width']));
	const isKnown = colWidths.every(width => width);
	const shares = cols.map(
		(col, index) => Number(/^([\d.]+)\*$/.exec(col['rel-column-width'] ?? '')?.[1] ?? 0) || (isKnown ? colWidths[index]! : 1),
	);
	const shareSum = shares.reduce((sum, value) => sum + value, 0);
	const left = align === 'left' || align === 'margins' || !align ? marginOf('left') : 0;
	const isFixed = isKnown && align && align !== 'margins' && !tableStyle['rel-width'];
	const edges = [left];
	shares.forEach((value, index) =>
		edges.push(edges[index] + Math.max(20, isFixed ? colWidths[index]! : (value / shareSum) * tableWidth)),
	);
	return edges;
}
/** `rowStyle`: what the row's style says of its height. */
export function rowPropsOf(rowStyle: Attributes, isHeader: boolean): Props {
	const rowProps: Props = {};
	const exactHeight = twipsOf(rowStyle['row-height']);
	const minimumHeight = twipsOf(rowStyle['min-row-height']);
	if (exactHeight || minimumHeight) {
		rowProps.trHeight = { val: Math.round((exactHeight ?? minimumHeight)!), hRule: exactHeight ? 'exact' : 'atLeast' };
	}
	if (rowStyle['keep-together'] === 'always') {
		rowProps.cantSplit = {};
	}
	if (isHeader) {
		rowProps.tblHeader = {};
	}
	return rowProps;
}
/** The look of a cell with this style. */
export function cellPropsOf(attributes: Attributes, tableBackground: string | undefined): Props {
	const result: Props = {};
	for (const side of SIDES) {
		const line = borderOf(attributes[`border-${side}`] ?? attributes.border);
		if (line) {
			result[`tcBorders/${side}`] = line;
		}
		result[`tcMar/${side}`] = {
			w: Math.max(0, Math.round(twipsOf(attributes[`padding-${side}`] ?? attributes.padding) ?? 0)),
			type: 'dxa',
		};
	}
	const fill = rgbOf(attributes['background-color']) ?? rgbOf(tableBackground);
	if (fill) {
		result.shd = { val: 'clear', color: 'auto', fill };
	}
	const verticalAlign = { middle: 'center', bottom: 'bottom' }[attributes['vertical-align'] ?? ''];
	if (verticalAlign) {
		result.vAlign = { val: verticalAlign };
	}
	if (attributes['writing-mode']?.startsWith('tb')) {
		result.textDirection = { val: 'tbRl' };
	}
	return result;
}
