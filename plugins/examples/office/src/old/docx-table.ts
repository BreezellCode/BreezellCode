import { XmlAttributes, Props, propsXml } from './docx-props';

/** A cell by its right edge, in twips. `merge`: it is the first of some that are one from top to bottom, or goes on from the one above; `joined`: it is one with the cell before it. */
export interface Cell {
	right: number;
	props: Props;
	merge?: 'restart' | 'continue';
	joined?: boolean;
}
export interface Row {
	left: number;
	props: Props;
	tableProps: Props;
	cells: Cell[];
}
/** Rows whose cells end wherever they like, as one grid. `bodies` holds the blocks of each row's cells. */
export function tableXml(rows: Row[], bodies: string[][]): string {
	const TOLERANCE = 10;
	const limited = (twips: number) => Math.max(-31680, Math.min(31680, Math.round(twips) || 0));
	const rowEdges = rows.map(row => {
		const positions = [limited(row.left)];
		for (const cell of row.cells) {
			positions.push(Math.max(positions[positions.length - 1] + TOLERANCE + 5, limited(cell.right)));
		}
		return positions;
	});
	const sorted = [...new Set(rowEdges.flat())].sort((first, second) => first - second);
	const edges: number[] = [];
	for (const position of sorted) {
		if (!edges.length || position - edges[edges.length - 1] > TOLERANCE) {
			edges.push(position);
		}
	}
	const edgeIndex = (position: number) => {
		let low = 0;
		let high = edges.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (edges[middle] <= position) {
				low = middle;
			} else {
				high = middle - 1;
			}
		}
		return low;
	};
	const lastEdge = edges.length - 1;
	const twipsWidth = (width: number): XmlAttributes => ({ w: width, type: 'dxa' });
	const rowsXml = rows.map((row, rowIndex) => {
		const cellEdges = rowEdges[rowIndex].map(edgeIndex);
		const gaps: Props = {};
		if (cellEdges[0] > 0) {
			gaps.gridBefore = { val: cellEdges[0] };
		}
		const missingEdges = lastEdge - cellEdges[cellEdges.length - 1];
		if (missingEdges > 0) {
			gaps.gridAfter = { val: missingEdges };
		}
		if (cellEdges[0] > 0) {
			gaps.wBefore = twipsWidth(edges[cellEdges[0]] - edges[0]);
		}
		if (missingEdges > 0) {
			gaps.wAfter = twipsWidth(edges[lastEdge] - edges[lastEdge - missingEdges]);
		}
		const rowXml = propsXml({ ...gaps, ...row.props }, 'row');
		return `<w:tr>${rowXml ? `<w:trPr>${rowXml}</w:trPr>` : ''}${row.cells
			.map((cell, cellIndex) => {
				const startEdge = cellEdges[cellIndex];
				const endEdge = cellEdges[cellIndex + 1];
				const cellProps: Props = { tcW: twipsWidth(edges[endEdge] - edges[startEdge]), ...cell.props };
				if (endEdge - startEdge > 1) {
					cellProps.gridSpan = { val: endEdge - startEdge };
				}
				if (cell.merge) {
					cellProps.vMerge = cell.merge === 'restart' ? { val: 'restart' } : {};
				}
				return `<w:tc><w:tcPr>${propsXml(cellProps, 'c')}</w:tcPr>${bodies[rowIndex][cellIndex] || '<w:p/>'}</w:tc>`;
			})
			.join('')}</w:tr>`;
	});
	const tableProps: Props = { tblW: twipsWidth(edges[lastEdge] - edges[0]), tblLayout: { type: 'fixed' }, ...rows[0].tableProps };
	if (edges[0] && !tableProps.jc && !tableProps.tblpPr) {
		tableProps.tblInd ??= twipsWidth(edges[0]);
	}
	return `<w:tbl><w:tblPr>${propsXml(tableProps, 't')}</w:tblPr><w:tblGrid>${edges
		.slice(1)
		.map((edge, index) => `<w:gridCol w:w="${edge - edges[index]}"/>`)
		.join('')}</w:tblGrid>${rowsXml.join('')}</w:tbl>`;
}
