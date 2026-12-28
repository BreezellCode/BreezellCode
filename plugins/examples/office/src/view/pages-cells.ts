import type { Node } from 'prosemirror-model';
import type { Cut, Row } from '../word/paginate';
import { linesOf } from './pages-lines';
import { drawnRowsIn } from './pages-text';

/** A line in a cell, from the row's top: a page can begin with it. */
interface BreakPlace {
	top: number;
	end: number;
	/** What moves when a page begins here: one place, or one in each cell of a table inside. */ to: PushedBlock[];
}
/** A block, from the row's beginning, and which line of it; -1 for a row of a table in the cell. `space` lies between it and the block before. */
interface PushedBlock {
	at: number;
	line: number;
	space: number;
}
/** What was measured of a row, for one width and look of the table; its cells only when a page may cut it. */
export interface RowSize extends Row {
	key: string;
	cells?: { stops: BreakPlace[]; end: number }[];
	/** The widest room above and below the text of its cells. */ pad?: [number, number];
}
/** A row of a table in a cell is cut only when it is at least this high. */
const MIN_CUT_HEIGHT = 60;

/** Finds the lines in the cells of a row, which has to be drawn without cuts. */
export function readCells(rowSize: RowSize, row: Node, drawnRow: HTMLTableRowElement, zoom: number): void {
	const reader = new CellReader(drawnRow.getBoundingClientRect().top / zoom, zoom);
	let padding: [number, number] = [0, 0];
	rowSize.cells = [];
	row.forEach((cell, offset, cellIndex) => {
		const cellElement = drawnRow.cells[cellIndex];
		const css = getComputedStyle(cellElement);
		const top = parseFloat(css.paddingTop) + parseFloat(css.borderTopWidth) / 2;
		const bottom = parseFloat(css.paddingBottom) + parseFloat(css.borderBottomWidth) / 2;
		padding = [Math.max(padding[0], top), Math.max(padding[1], bottom)];
		const places: BreakPlace[] = [];
		reader.addPlaces(places, cell, cellElement, 2 + offset, cellElement.getBoundingClientRect().top / zoom + top);
		rowSize.cells!.push({
			stops: places,
			end: Math.max(top, ...places.map(place => place.end)),
		});
	});
	rowSize.pad = padding;
}

class CellReader {
	constructor(
		private readonly rowTop: number,
		private readonly zoom: number,
	) {}
	/** Adds the places in the blocks of a cell or of a box in it; `bottomBefore` is where the one before ends. */
	addPlaces(places: BreakPlace[], container: Node, element: HTMLElement, basePos: number, bottomBefore: number): void {
		const { rowTop, zoom } = this;
		container.forEach((block, offset, index) => {
			const drawn = element.children[index] as HTMLElement | undefined;
			if (!drawn) {
				return;
			}
			const box = drawn.getBoundingClientRect();
			const top = box.top / zoom;
			const at = basePos + offset;
			const space = Math.max(0, top - bottomBefore);
			bottomBefore = box.bottom / zoom;
			if (block.type.name === 'wrap') {
				this.addPlaces(places, block, drawn, at + 1, top);
			} else if (block.type.name === 'para') {
				this.addLines(places, drawn, box, at, space);
			} else if (block.type.name === 'table') {
				this.addRows(places, block, drawn, at, space);
			} else {
				places.push({
					top: top - rowTop,
					end: box.bottom / zoom - rowTop,
					to: [{ at, line: 0, space }],
				});
			}
		});
	}
	private addLines(places: BreakPlace[], para: HTMLElement, box: DOMRect, at: number, space: number): void {
		const { rowTop, zoom } = this;
		const top = box.top / zoom - rowTop;
		const css = getComputedStyle(para);
		const inset = parseFloat(css.paddingTop) + parseFloat(css.borderTopWidth);
		const lines = linesOf(para, inset, zoom);
		const textHeight = box.height / zoom - inset - parseFloat(css.paddingBottom) - parseFloat(css.borderBottomWidth);
		if (lines.length) {
			lines[lines.length - 1].end = textHeight;
		}
		lines.forEach((line, index) =>
			places.push({
				top: top + (index ? inset + line.top : 0),
				end: top + inset + line.end,
				to: [{ at, line: index, space }],
			}),
		);
	}
	/** The rows of a table in a cell, and the lines in the high ones. */
	private addRows(places: BreakPlace[], table: Node, drawn: HTMLElement, at: number, space: number): void {
		const { rowTop, zoom } = this;
		const drawnRows = drawnRowsIn(drawn);
		table.forEach((row, rowOffset, index) => {
			const rect = drawnRows[index].getBoundingClientRect();
			const whole: BreakPlace = {
				top: rect.top / zoom - rowTop,
				end: rect.bottom / zoom - rowTop,
				to: [{ at: index ? at + 1 + rowOffset : at, line: index ? -1 : 0, space }],
			};
			if (rect.height / zoom < MIN_CUT_HEIGHT) {
				places.push(whole);
				return;
			}
			const cellPlaces: BreakPlace[][] = [];
			row.forEach((cell, cellOffset, cellIndex) => {
				const cellElement = drawnRows[index].cells[cellIndex];
				const textTop = cellElement.getBoundingClientRect().top / zoom + parseFloat(getComputedStyle(cellElement).paddingTop);
				const ownPlaces: BreakPlace[] = [];
				this.addPlaces(ownPlaces, cell, cellElement, at + 1 + rowOffset + 2 + cellOffset, textTop);
				cellPlaces.push(ownPlaces);
			});
			addCommonPlaces(places, whole, cellPlaces);
		});
	}
}
/** Adds the places of a row in a cell: a page can begin where no line in any of its cells is cut through. */
function addCommonPlaces(places: BreakPlace[], whole: BreakPlace, cellPlaces: BreakPlace[][]): void {
	let end = -1e9;
	for (const place of cellPlaces.flat().sort((first, second) => first.top - second.top)) {
		if (place.top < end - 1) {
			end = Math.max(end, place.end);
			places[places.length - 1].end = end;
			continue;
		}
		end = place.end;
		places.push(
			(places.length && place.top > whole.top + 12) || cellPlaces.length === 1
				? {
						top: place.top,
						end,
						to: cellPlaces.flatMap(ownPlaces => ownPlaces.find(other => other.top >= place.top - 0.5)?.to ?? []),
					}
				: { ...whole, end },
		);
	}
}

/** The first line of a cell that is not shown yet. */
export const nextPlace = (places: BreakPlace[], shown: number): number => places.findIndex(place => place.end > shown + 0.1);
/** Cuts a row so that no more than `room` of it is shown; undefined when nothing or all of it fits. */
export function cutRow({ cells, pad }: RowSize, room: number, from?: Cut): Cut | undefined {
	const [top, bottom] = pad!;
	let used = 0;
	let rest = 0;
	let hasSome = false;
	let hasAll = true;
	const shown = cells!.map((cell, cellIndex) => {
		const shownBefore = from?.cells[cellIndex] ?? 0;
		const first = nextPlace(cell.stops, shownBefore);
		if (first < 0) {
			return shownBefore;
		}
		const offset = from ? cell.stops[first].top - top : 0;
		let next = first;
		while (next < cell.stops.length && cell.stops[next].end - offset <= room - bottom) {
			next++;
		}
		if (next < cell.stops.length) {
			hasAll = false;
			rest = Math.max(rest, cell.end - cell.stops[next].top);
		}
		if (next === first) {
			return shownBefore;
		}
		hasSome = true;
		used = Math.max(used, cell.stops[next - 1].end - offset + bottom);
		return cell.stops[next - 1].end;
	});
	return hasSome && !hasAll ? { cells: shown, rest: rest + top + bottom, took: Math.min(room, used) } : undefined;
}
