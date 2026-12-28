import { Looks, Rect, DrawnShape } from './escher';
import { EMU_PER_UNIT } from './ppt-letters';
import { attrs, xfrm } from './pptx-out';
import { numbersOf, PROPERTY } from './ppt-properties';

/** Edges this near to each other are one. */
const NEAR = 3 * EMU_PER_UNIT;
const MAX_CELLS = 20000;
const LINE = 20;
const ANCHORS = ['t', 'ctr', 'b', 't', 'ctr', 'b'];
const FLOWS: Record<number, string> = { 2: 'vert270', 3: 'vert' };
const EMPTY_TEXT = '<a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr/></a:p></a:txBody><a:tcPr/>';

/** What a table needs from the slide it is on. */
interface TableSources {
	looks: Looks;
	/** The text of a cell, as a shape has it. */ body(cell: DrawnShape): string;
	name(): string;
}
interface PlacedLine {
	rect: Rect;
	xml: string;
}

/** A table is a group of boxes and lines in the old format; here its grid is put together again. `map`: from the group to the slide. */
export function tableXml(shape: DrawnShape, map: (rect: Rect) => Rect, sources: TableSources): string | undefined {
	const cells = shape.kids.filter(child => child.type !== LINE && child.anchor).map(cell => ({ cell, rect: map(cell.anchor!) }));
	const xs = edgesOf(cells.flatMap(({ rect }) => [rect.x0, rect.x1]));
	const ys = edgesOf(cells.flatMap(({ rect }) => [rect.y0, rect.y1]));
	if (xs.length < 2 || ys.length < 2 || xs.length * ys.length > MAX_CELLS) {
		return undefined;
	}
	const lines = shape.kids
		.filter(child => child.type === LINE && child.anchor)
		.map(child => ({ rect: map(child.anchor!), xml: sources.looks.line(numbersOf(child), false)! }));
	const grid = ys.slice(1).map(() => new Array<string | undefined>(xs.length - 1).fill(undefined));
	for (const { cell, rect } of cells) {
		const firstCol = nearest(xs, rect.x0);
		const endCol = nearest(xs, rect.x1);
		const firstRow = nearest(ys, rect.y0);
		const endRow = nearest(ys, rect.y1);
		if (endCol <= firstCol || endRow <= firstRow) {
			continue;
		}
		const room = { x0: xs[firstCol], y0: ys[firstRow], x1: xs[endCol], y1: ys[endRow] };
		const content = cellContent(cell, room, lines, sources);
		const rowSpan = endRow - firstRow > 1 ? endRow - firstRow : undefined;
		const gridSpan = endCol - firstCol > 1 ? endCol - firstCol : undefined;
		for (let row = firstRow; row < endRow; row++) {
			for (let col = firstCol; col < endCol; col++) {
				const isFirstRow = row === firstRow;
				const isFirstCol = col === firstCol;
				const merging = {
					rowSpan: isFirstRow ? rowSpan : undefined,
					gridSpan: isFirstCol ? gridSpan : undefined,
					hMerge: isFirstCol ? undefined : 1,
					vMerge: isFirstRow ? undefined : 1,
				};
				grid[row][col] = `<a:tc${attrs(merging)}>${isFirstRow && isFirstCol ? content : EMPTY_TEXT}</a:tc>`;
			}
		}
	}
	const place = { x: xs[0], y: ys[0], w: xs.at(-1)! - xs[0], h: ys.at(-1)! - ys[0] };
	const columns = xs.slice(1).map((edge, i) => `<a:gridCol w="${Math.round(edge - xs[i])}"/>`);
	const rows = grid.map((row, i) => {
		const rowCells = row.map(cell => cell ?? `<a:tc>${EMPTY_TEXT}</a:tc>`);
		return `<a:tr h="${Math.round(ys[i + 1] - ys[i])}">${rowCells.join('')}</a:tr>`;
	});
	return `<p:graphicFrame><p:nvGraphicFramePr>${sources.name()}<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(place, 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid>${columns.join('')}</a:tblGrid>${rows.join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}
const nearest = (edges: number[], value: number): number => edges.findIndex(edge => Math.abs(edge - value) < NEAR);
/** The lines of the grid across one direction. */
function edgesOf(values: number[]): number[] {
	const edges: number[] = [];
	for (const value of values.sort((a, b) => a - b)) {
		if (nearest(edges, value) < 0) {
			edges.push(value);
		}
	}
	return edges;
}
/** The text of a cell and how it looks. `room`: where it lies in the grid. */
function cellContent(cell: DrawnShape, { x0, y0, x1, y1 }: Rect, lines: PlacedLine[], { looks, body }: TableSources): string {
	const numbers = numbersOf(cell);
	const text = body(cell)
		.replace(/^<p:txBody><a:bodyPr[^>]*?(\/>|>.*?<\/a:bodyPr>)/, '<a:txBody><a:bodyPr/>')
		.replace(/<\/p:txBody>$/, '</a:txBody>');
	const margin = (id: number, usual: number) => (numbers(id) ?? usual) | 0;
	const attributes = attrs({
		marL: margin(PROPERTY.marginLeft, 91440),
		marR: margin(PROPERTY.marginRight, 91440),
		marT: margin(PROPERTY.marginTop, 45720),
		marB: margin(PROPERTY.marginBottom, 45720),
		anchor: ANCHORS[numbers(PROPERTY.textAnchor) ?? 0],
		vert: FLOWS[numbers(PROPERTY.textFlow) ?? 0],
	});
	const sides =
		sideXml('lnL', { x0, y0, x1: x0, y1 }, lines) +
		sideXml('lnR', { x0: x1, y0, x1, y1 }, lines) +
		sideXml('lnT', { x0, y0, x1, y1: y0 }, lines) +
		sideXml('lnB', { x0, y0: y1, x1, y1 }, lines);
	const fill = looks.fill(numbers, id => cell.data.get(id), false) ?? '';
	return `${text}<a:tcPr${attributes}>${sides}${fill}</a:tcPr>`;
}
/** The line of the table that goes along a side of a cell. */
function sideXml(tag: string, side: Rect, lines: PlacedLine[]): string {
	const isNear = (a: number, b: number) => Math.abs(a - b) < NEAR;
	const covers = (a: number, b: number, from: number, to: number) => Math.min(a, b) <= from + NEAR && Math.max(a, b) >= to - NEAR;
	const line = lines.find(({ rect }) =>
		side.x0 === side.x1
			? isNear(rect.x0, side.x0) && isNear(rect.x1, side.x0) && covers(rect.y0, rect.y1, side.y0, side.y1)
			: isNear(rect.y0, side.y0) && isNear(rect.y1, side.y0) && covers(rect.x0, rect.x1, side.x0, side.x1),
	);
	return line ? line.xml.replace(/^<a:ln/, `<a:${tag}`).replace(/<\/a:ln>$/, `</a:${tag}>`) : `<a:${tag}><a:noFill/></a:${tag}>`;
}
