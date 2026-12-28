import { Problem } from '../core/problem';
import { textOf } from '../core/xml';
import {
	emptyElement,
	Deck,
	emu,
	Fill,
	fillXml,
	freeId,
	insert,
	childNamed,
	childrenNamed,
	LineSet,
	lineXml,
	NS,
	numberAttribute,
	ORDER,
	Patch,
	descendantAt,
	savePatch,
	rawOf,
	Slide,
	slideById,
	requireUsualPrefix,
	tagOf,
	shapeElement,
	tidily,
	shapeTree,
	withAttrs,
	withKids,
	Xml,
} from './parts';
import { isTrue } from './theme';

/** Places in a table, both ends with it: row, column, row, column. */
export type Span = [number, number, number, number];
export type GridOp =
	| { t: 'table'; s: number; rows: number; cols: number; x: number; y: number; w: number; h: number; style?: string; text?: string[][] }
	| { t: 'rows'; s: number; id: string; /** Before this one; undefined at `n` below zero takes them away. */ at: number; n: number }
	| { t: 'cols'; s: number; id: string; at: number; n: number }
	| { t: 'join'; s: number; id: string; area: Span }
	| { t: 'part'; s: number; id: string; at: [number, number]; rows: number; cols: number }
	| { t: 'cells'; s: number; id: string; area: Span; fill?: Fill; line?: LineSet | null; sides?: string }
	| { t: 'sizes'; s: number; id: string; cols?: number[]; rows?: number[] }
	| { t: 'tableLook'; s: number; id: string; style?: string; on?: Partial<Record<Band, boolean>> };
export type Band = 'firstRow' | 'lastRow' | 'firstCol' | 'lastCol' | 'bandRow' | 'bandCol';
export const MEDIUM_STYLE_ID = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';

/** A table as rows of cells while it is being changed. */
interface Cell {
	element?: Xml;
	colSpan: number;
	rowSpan: number;
	/** Covered by the one it belongs to: where that is. */
	coveredBy?: [number, number];
	/** The look and text where they are not the file's any more. */
	newXml?: string;
}
interface Table {
	element: Xml;
	cols: { e?: Xml; w: number }[];
	rows: { e?: Xml; h: number }[];
	cells: Cell[][];
}
/** The cells that one reaches over, itself left out. */
function reachedFrom(table: Table, row: number, col: number): Cell[] {
	const { colSpan: colSpan, rowSpan: rowSpan } = table.cells[row][col];
	const reached: Cell[] = [];
	for (let reachedRow = row; reachedRow < Math.min(row + rowSpan, table.cells.length); reachedRow++) {
		for (let reachedCol = col; reachedCol < Math.min(col + colSpan, table.cols.length); reachedCol++) {
			if (reachedCol !== col || reachedRow !== row) {
				reached.push(table.cells[reachedRow][reachedCol]);
			}
		}
	}
	return reached;
}
function readTable(element: Xml): Table {
	const rowElements = childrenNamed(element, 'tr');
	const table: Table = {
		element: element,
		cols: childrenNamed(childNamed(element, 'tblGrid'), 'gridCol').map(column => ({ e: column, w: numberAttribute(column, 'w') ?? 0 })),
		rows: rowElements.map(row => ({ e: row, h: numberAttribute(row, 'h') ?? 0 })),
		cells: rowElements.map(row =>
			childrenNamed(row, 'tc').map((cell): Cell => ({
				element: cell,
				colSpan: numberAttribute(cell, 'gridSpan') ?? 1,
				rowSpan: numberAttribute(cell, 'rowSpan') ?? 1,
			})),
		),
	};
	table.cells.forEach(cells => {
		while (cells.length < table.cols.length) {
			cells.push({ colSpan: 1, rowSpan: 1 });
		}
	});
	table.cells.forEach((cells, row) =>
		cells.forEach((cell, col) => {
			if (cell.coveredBy || isTrue(cell.element, 'hMerge') || isTrue(cell.element, 'vMerge')) {
				return;
			}
			for (const covered of reachedFrom(table, row, col)) {
				covered.coveredBy = [row, col];
			}
		}),
	);
	return table;
}
const EMPTY_TEXT = '<a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr/></a:p></a:txBody>';
function tableXml(table: Table): string {
	const cellXml = (cell: Cell, row: number, col: number): string => {
		const xml = cell.newXml ?? (cell.element ? rawOf(cell.element) : `<a:tc>${EMPTY_TEXT}<a:tcPr/></a:tc>`);
		const tag = /^<[^>]*>/.exec(xml)![0];
		const origin = cell.coveredBy;
		return (
			withAttrs(tag, {
				gridSpan:
					!origin && cell.colSpan > 1
						? cell.colSpan
						: origin && origin[1] === col && table.cells[origin[0]][origin[1]].colSpan > 1
							? table.cells[origin[0]][origin[1]].colSpan
							: undefined,
				rowSpan:
					!origin && cell.rowSpan > 1
						? cell.rowSpan
						: origin && origin[0] === row && table.cells[origin[0]][origin[1]].rowSpan > 1
							? table.cells[origin[0]][origin[1]].rowSpan
							: undefined,
				hMerge: origin && origin[1] !== col ? 1 : undefined,
				vMerge: origin && origin[0] !== row ? 1 : undefined,
			}) + xml.slice(tag.length)
		);
	};
	const properties = childNamed(table.element, 'tblPr');
	const grid = childNamed(table.element, 'tblGrid');
	return `${tagOf(table.element)}${properties ? rawOf(properties) : ''}${grid ? tagOf(grid).replace(/\s*\/>$/, '>') : '<a:tblGrid>'}${table.cols.map(column => (column.e ? withAttrs(tagOf(column.e), { w: column.w }) + column.e.source.slice(column.e.open, column.e.end) : `<a:gridCol w="${column.w}"/>`)).join('')}</${grid?.name ?? 'a:tblGrid'}>${table.rows
		.map(
			(row, rowIndex) =>
				`${row.e ? withAttrs(tagOf(row.e), { h: row.h }) : `<a:tr h="${row.h}">`}${table.cells[rowIndex].map((cell, col) => cellXml(cell, rowIndex, col)).join('')}${
					row.e
						? row.e.children
								.filter(child => !/(^|:)tc$/.test(child.name))
								.map(rawOf)
								.join('')
						: ''
				}</${row.e?.name ?? 'a:tr'}>`,
		)
		.join('')}</${table.element.name}>`;
}
/** An empty cell that looks as this one. */
function emptyLike(cell: Cell): Cell {
	if (!cell.element) {
		return { colSpan: 1, rowSpan: 1 };
	}
	const properties = childNamed(cell.element, 'tcPr');
	const textBody = childNamed(cell.element, 'txBody');
	const para = childNamed(textBody, 'p');
	const paraProperties = childNamed(para, 'pPr');
	const runProperties = childNamed(childNamed(para, 'r'), 'rPr') ?? childNamed(para, 'endParaRPr');
	const endProperties = runProperties
		? withKids(runProperties, ORDER.r, { hlinkClick: undefined }, {}, `${runProperties.name.replace(/\w+$/, '')}endParaRPr`)
		: '<a:endParaRPr/>';
	const prefix = cell.element.name.replace(/\w+$/, '');
	return {
		colSpan: 1,
		rowSpan: 1,
		newXml: `<${prefix}tc><${prefix}txBody><${prefix}bodyPr/><${prefix}lstStyle/><${prefix}p>${paraProperties ? rawOf(paraProperties) : ''}${prefix === 'a:' || runProperties ? endProperties : ''}</${prefix}p></${prefix}txBody>${properties ? rawOf(properties) : `<${prefix}tcPr/>`}</${prefix}tc>`,
	};
}
/** Rows or columns put in or taken away; cells that reach over the place grow or shrink with it. */
function changeLines(table: Table, isRows: boolean, at: number, amount: number): void {
	const count = isRows ? table.rows.length : table.cols.length;
	if (amount < 0 ? at < 0 || at - amount > count : at < 0 || at > count) {
		throw new Problem('badEdit');
	}
	if (amount < 0 && count + amount < 1) {
		throw new Problem('lastRow');
	}
	const heads = table.cells.flatMap((cells, row) => cells.flatMap((cell, col) => (cell.coveredBy ? [] : [{ c: cell, y: row, x: col }])));
	const spanOf = (cell: Cell) => (isRows ? cell.rowSpan : cell.colSpan);
	const setSpan = (cell: Cell, span: number) => {
		if (isRows) {
			cell.rowSpan = span;
		} else {
			cell.colSpan = span;
		}
	};
	const placeOf = (head: { y: number; x: number }) => (isRows ? head.y : head.x);
	if (amount > 0) {
		for (const head of heads) {
			if (placeOf(head) < at && placeOf(head) + spanOf(head.c) > at) {
				setSpan(head.c, spanOf(head.c) + amount);
			}
		}
		const modelIndex = Math.min(at > 0 ? at - 1 : 0, count - 1);
		if (isRows) {
			const modelRow = table.cells[modelIndex];
			const newRows = Array.from({ length: amount }, () => modelRow.map(emptyLike));
			table.cells.splice(at, 0, ...newRows);
			table.rows.splice(at, 0, ...Array.from({ length: amount }, () => ({ h: table.rows[modelIndex].h })));
		} else {
			table.cells.forEach(cells => cells.splice(at, 0, ...Array.from({ length: amount }, () => emptyLike(cells[modelIndex]))));
			table.cols.splice(at, 0, ...Array.from({ length: amount }, () => ({ w: table.cols[modelIndex].w })));
		}
	} else {
		const goneEnd = at - amount;
		for (const head of heads) {
			const start = placeOf(head);
			const stop = start + spanOf(head.c);
			const overlap = Math.max(0, Math.min(stop, goneEnd) - Math.max(start, at));
			if (!overlap) {
				continue;
			}
			if (start >= at && start < goneEnd && stop > goneEnd) {
				/* what is left of it begins after the ones that go */
				const heir = isRows ? table.cells[goneEnd][head.x] : table.cells[head.y][goneEnd];
				heir.element = head.c.element;
				heir.newXml = head.c.newXml;
				heir.colSpan = isRows ? head.c.colSpan : stop - goneEnd;
				heir.rowSpan = isRows ? stop - goneEnd : head.c.rowSpan;
				delete heir.coveredBy;
			} else {
				setSpan(head.c, spanOf(head.c) - overlap);
			}
		}
		if (isRows) {
			table.cells.splice(at, -amount);
			table.rows.splice(at, -amount);
		} else {
			table.cells.forEach(cells => cells.splice(at, -amount));
			table.cols.splice(at, -amount);
		}
	}
	markCovered(table);
}
function markCovered(table: Table): void {
	table.cells.forEach(cells =>
		cells.forEach(cell => {
			delete cell.coveredBy;
		}),
	);
	table.cells.forEach((cells, row) =>
		cells.forEach((cell, col) => {
			if (cell.coveredBy) {
				return;
			}
			for (const covered of reachedFrom(table, row, col)) {
				covered.coveredBy = [row, col];
				covered.colSpan = 1;
				covered.rowSpan = 1;
			}
		}),
	);
}
const hasText = (element: Xml | undefined): boolean =>
	!!element && childrenNamed(childNamed(element, 'txBody'), 'p').some(para => textOf(para).trim());
function joinCells(table: Table, [firstRow, firstCol, lastRow, lastCol]: Span): void {
	for (let hasGrown = true; hasGrown;) {
		hasGrown = false;
		table.cells.forEach((cells, row) =>
			cells.forEach((cell, col) => {
				if (
					cell.coveredBy ||
					row > lastRow ||
					col > lastCol ||
					row + cell.rowSpan - 1 < firstRow ||
					col + cell.colSpan - 1 < firstCol
				) {
					return;
				}
				const wider = [
					Math.min(firstRow, row),
					Math.min(firstCol, col),
					Math.max(lastRow, row + cell.rowSpan - 1),
					Math.max(lastCol, col + cell.colSpan - 1),
				];
				if (wider[0] !== firstRow || wider[1] !== firstCol || wider[2] !== lastRow || wider[3] !== lastCol) {
					[firstRow, firstCol, lastRow, lastCol] = wider;
					hasGrown = true;
				}
			}),
		);
	}
	const head = table.cells[firstRow]?.[firstCol];
	if (!head || !table.cells[lastRow]?.[lastCol] || (firstRow === lastRow && firstCol === lastCol)) {
		throw new Problem('badEdit');
	}
	const withText: Xml[] = [];
	for (let row = firstRow; row <= lastRow; row++) {
		for (let col = firstCol; col <= lastCol; col++) {
			const cell = table.cells[row][col];
			if (hasText(cell.element)) {
				withText.push(cell.element!);
			}
			if (cell !== head) {
				cell.colSpan = 1;
				cell.rowSpan = 1;
				if (hasText(cell.element)) {
					cell.newXml = emptyLike(cell).newXml;
				}
			}
		}
	}
	if (withText.length && head.element && (withText.length > 1 || withText[0] !== head.element)) {
		const textBody = childNamed(head.element, 'txBody')!;
		head.newXml = rawOf(head.element).replace(
			rawOf(textBody),
			() =>
				`${tagOf(textBody)}${textBody.children
					.filter(child => !/(^|:)p$/.test(child.name))
					.map(rawOf)
					.join('')}${withText
					.flatMap(element => childrenNamed(childNamed(element, 'txBody'), 'p'))
					.map(rawOf)
					.join('')}</${textBody.name}>`,
		);
	}
	head.colSpan = lastCol - firstCol + 1;
	head.rowSpan = lastRow - firstRow + 1;
	markCovered(table);
}
/** One cell becomes several: one that was merged gives its places back, one that is not gets new ones, as in PowerPoint. */
function splitCell(table: Table, [row, col]: [number, number], rows: number, cols: number): void {
	const cell = table.cells[row]?.[col];
	if (!cell || cell.coveredBy) {
		throw new Problem('badEdit');
	}
	if (cell.colSpan === 1 && cols > 1) {
		const width = table.cols[col].w;
		changeLines(table, false, col + 1, cols - 1);
		for (let i = 0; i < cols; i++) {
			table.cols[col + i].w = Math.round(width / cols);
		}
		table.cells.forEach((cells, otherRow) => {
			if ((otherRow >= row && otherRow < row + cell.rowSpan) || cells[col].coveredBy) {
				return;
			}
			cells[col].colSpan += cols - 1;
		});
		markCovered(table);
	}
	if (cell.rowSpan === 1 && rows > 1) {
		const height = table.rows[row].h;
		changeLines(table, true, row + 1, rows - 1);
		for (let i = 0; i < rows; i++) {
			table.rows[row + i].h = Math.round(height / rows);
		}
		const ownSpan = cell.colSpan;
		table.cells[row].forEach((other, otherCol) => {
			if ((otherCol >= col && otherCol < col + ownSpan) || other.coveredBy) {
				return;
			}
			other.rowSpan += rows - 1;
		});
		markCovered(table);
	}
	const colSpan = cell.colSpan;
	const rowSpan = cell.rowSpan;
	const stepX = cols > 1 ? Math.max(1, Math.ceil(colSpan / cols)) : colSpan;
	const stepY = rows > 1 ? Math.max(1, Math.ceil(rowSpan / rows)) : rowSpan;
	if (stepX === colSpan && stepY === rowSpan) {
		return;
	}
	for (let rowOffset = 0; rowOffset < rowSpan; rowOffset += stepY) {
		for (let colOffset = 0; colOffset < colSpan; colOffset += stepX) {
			const piece = table.cells[row + rowOffset][col + colOffset];
			piece.colSpan = Math.min(stepX, colSpan - colOffset);
			piece.rowSpan = Math.min(stepY, rowSpan - rowOffset);
			if (piece !== cell) {
				piece.newXml = emptyLike(cell).newXml;
			}
		}
	}
	markCovered(table);
}

export function runGrid(deck: Deck, op: GridOp): void {
	switch (op.t) {
		case 'table':
			addTable(deck, op);
			return;
		case 'tableLook':
			styleTable(deck, op);
			return;
		case 'cells':
			styleCells(deck, op);
			return;
		default:
			reshapeTable(deck, op);
	}
}
function addTable(deck: Deck, op: GridOp & { t: 'table' }): void {
	const target = slideById(deck, op.s);
	requireUsualPrefix(deck);
	const id = freeId(shapeTree(deck, target));
	const rows = Math.min(75, Math.max(1, Math.round(op.rows)));
	const cols = Math.min(75, Math.max(1, Math.round(op.cols)));
	const colWidth = Math.round(emu(op.w) / cols);
	const rowHeight = Math.round(emu(op.h) / rows);
	const rowsXml = Array.from({ length: rows }, (_, row) => {
		const cellsXml = Array.from({ length: cols }, (_cell, col) => newCellXml(op.text?.[row]?.[col])).join('');
		return `<a:tr h="${rowHeight}">${cellsXml}</a:tr>`;
	}).join('');
	insert(
		deck,
		target,
		`<p:graphicFrame ${NS}><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${emu(op.x)}" y="${emu(op.y)}"/><a:ext cx="${colWidth * cols}" cy="${rowHeight * rows}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>${op.style ?? MEDIUM_STYLE_ID}</a:tableStyleId></a:tblPr><a:tblGrid>${`<a:gridCol w="${colWidth}"/>`.repeat(cols)}</a:tblGrid>${rowsXml}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
	);
}
function newCellXml(text: string | undefined): string {
	if (!text) {
		return `<a:tc>${EMPTY_TEXT}<a:tcPr/></a:tc>`;
	}
	const escape = (line: string) =>
		line
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '');
	const parasXml = text
		.split('\n')
		.map(line => `<a:p>${line ? `<a:r><a:rPr/><a:t>${escape(line)}</a:t></a:r>` : ''}</a:p>`)
		.join('');
	return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${parasXml}</a:txBody><a:tcPr/></a:tc>`;
}

/** The frame a table stands in, and its own element. */
function tableAt(deck: Deck, slide: Slide, id: string): { frame: Xml; element: Xml } {
	const frame = shapeElement(deck, slide, id);
	const element = descendantAt(frame, 'graphic', 'graphicData', 'tbl');
	if (!element) {
		throw new Problem('badEdit');
	}
	return { frame, element };
}
function styleTable(deck: Deck, op: GridOp & { t: 'tableLook' }): void {
	const target = slideById(deck, op.s);
	const { frame, element } = tableAt(deck, target, op.id);
	const patch = new Patch(frame.source);
	const properties = childNamed(element, 'tblPr');
	const attrs = Object.fromEntries(Object.entries(op.on ?? {}).map(([flag, isSet]) => [flag, isSet ? 1 : undefined]));
	const style = op.style ? { tableStyleId: `<a:tableStyleId>${op.style}</a:tableStyleId>` } : {};
	if (properties) {
		patch.replace(
			properties.start,
			properties.end,
			withKids(
				properties,
				['noFill|solidFill|gradFill|blipFill|pattFill|grpFill', 'effectLst|effectDag', 'tableStyle|tableStyleId', 'extLst'],
				style,
				attrs,
			),
		);
	} else {
		patch.replace(element.open, element.open, withKids(emptyElement('a:tblPr'), ['tableStyleId'], style, attrs));
	}
	savePatch(deck, target.part, patch);
}
function styleCells(deck: Deck, op: GridOp & { t: 'cells' }): void {
	const target = slideById(deck, op.s);
	const { frame, element } = tableAt(deck, target, op.id);
	const [firstRow, firstCol, lastRow, lastCol] = op.area;
	const patch = new Patch(frame.source);
	tidily(deck, target.part, () => {
		readTable(element).cells.forEach((cells, row) =>
			cells.forEach((cell, col) => {
				// covered cells carry their part of the lines around a merged one
				const isInArea = row >= firstRow && row <= lastRow && col >= firstCol && col <= lastCol;
				if (!cell.element || (cell.coveredBy && !(op.line !== undefined && isInArea))) {
					return;
				}
				const properties = childNamed(cell.element, 'tcPr');
				const reachesArea = row + cell.rowSpan > firstRow && row <= lastRow && col + cell.colSpan > firstCol && col <= lastCol;
				const changed: Record<string, string | undefined> = {};
				if (reachesArea && op.fill !== undefined) {
					changed.solidFill = fillXml(deck, target.part, op.fill);
				}
				if (op.line !== undefined) {
					for (const [name, side] of bordersAt(cell, row, col, op.area)) {
						if ((op.sides ?? 'lrtbhv').includes(side)) {
							changed[name] = lineXml(childNamed(properties, name), op.line, `a:${name}`, !childNamed(properties, name));
						}
					}
				}
				if (!Object.keys(changed).length) {
					return;
				}
				if (properties) {
					patch.replace(properties.start, properties.end, withKids(properties, ORDER.tc, changed));
				} else {
					patch.replace(cell.element.close, cell.element.close, withKids(emptyElement('a:tcPr'), ORDER.tc, changed));
				}
			}),
		);
		savePatch(deck, target.part, patch);
	});
}
/** The lines of a cell in an area or next to it, each with the side of the area that it is: around it `l r t b`, between its cells `h v`. */
function bordersAt(cell: Cell, row: number, col: number, [firstRow, firstCol, lastRow, lastCol]: Span): [name: string, side: string][] {
	const isInRows = row + cell.rowSpan > firstRow && row <= lastRow;
	const isInCols = col + cell.colSpan > firstCol && col <= lastCol;
	const endRow = row + cell.rowSpan - 1;
	const endCol = col + cell.colSpan - 1;
	if (isInRows && isInCols) {
		return [
			['lnL', col <= firstCol ? 'l' : 'v'],
			['lnR', endCol >= lastCol ? 'r' : 'v'],
			['lnT', row <= firstRow ? 't' : 'h'],
			['lnB', endRow >= lastRow ? 'b' : 'h'],
		];
	}
	const found: [name: string, side: string][] = [];
	if (isInRows) {
		if (endCol + 1 === firstCol) {
			found.push(['lnR', 'l']);
		}
		if (col === lastCol + 1) {
			found.push(['lnL', 'r']);
		}
	} else if (isInCols) {
		if (endRow + 1 === firstRow) {
			found.push(['lnB', 't']);
		}
		if (row === lastRow + 1) {
			found.push(['lnT', 'b']);
		}
	}
	return found;
}
/** Everything that changes the rows and columns themselves; the frame gets the size of the table. */
function reshapeTable(deck: Deck, op: Exclude<GridOp, { t: 'table' | 'tableLook' | 'cells' }>): void {
	const target = slideById(deck, op.s);
	const { frame, element } = tableAt(deck, target, op.id);
	const table = readTable(element);
	switch (op.t) {
		case 'rows':
			changeLines(table, true, op.at, op.n);
			break;
		case 'cols':
			changeLines(table, false, op.at, op.n);
			break;
		case 'join':
			joinCells(table, op.area);
			break;
		case 'part':
			splitCell(table, op.at, Math.min(20, op.rows), Math.min(20, op.cols));
			break;
		case 'sizes':
			op.cols?.forEach((width, index) => {
				if (table.cols[index]) {
					table.cols[index].w = Math.max(emu(6), emu(width));
				}
			});
			op.rows?.forEach((height, index) => {
				if (table.rows[index]) {
					table.rows[index].h = Math.max(emu(6), emu(height));
				}
			});
			break;
	}
	const patch = new Patch(frame.source).replace(element.start, element.end, tableXml(table));
	const extent = descendantAt(frame, 'xfrm', 'ext');
	if (extent) {
		patch.replace(
			extent.start,
			extent.open,
			withAttrs(tagOf(extent), {
				cx: table.cols.reduce((sum, column) => sum + column.w, 0),
				cy: table.rows.reduce((sum, row) => sum + row.h, 0),
			}),
		);
	}
	tidily(deck, target.part, () => savePatch(deck, target.part, patch));
}
