import { PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { el } from './kit';
import type { Pages, Placement } from './pages';
import type { Leaf } from './pages-blocks';
import { nextPlace } from './pages-cells';
import { linesOf, startOf } from './pages-lines';
import { insetOf } from './pages-measure';
import { drawnRowsIn, truncate } from './pages-text';

/** The breaks inside of paragraphs and tables. */
export const FOLDS_KEY = new PluginKey<DecorationSet>('folds');

/** Where something in a block goes on in another column or on another page. */
export interface Break {
	line: number;
	height: number;
	/** Moved aside instead of down. */ dx?: number;
	dy?: number;
	row?: boolean;
	/** A row that is cut: how much of each cell was shown, where it goes on, where it began, and how much higher it gets. */ cut?: {
		row: number;
		shown: number[];
		to: number;
		top: number;
		more: number;
	};
}
/** What has to be done to the text so that the breaks near the window are in it. */
class Changes {
	readonly decorations: Decoration[] = [];
	/** Blocks in cells that begin a page. */ readonly margins = new Map<HTMLElement, string>();
	readonly cutRows = new Set<HTMLElement>();
	/** Cells over several rows that reach over the room between them, too. */ readonly rowSpans = new Map<HTMLTableCellElement, number>();
}

/** Puts the breaks inside paragraphs and tables near the window into the text: room above a line or a row, or a line moved aside. */
export class Folds {
	/** What was changed on elements of the text, to be taken back. */ private readonly changed = new Set<HTMLElement>();
	constructor(private readonly pages: Pages) {}
	resolve(firstPage: number, lastPage: number): void {
		const { firstSlices, laid, leaves, placements } = this.pages;
		const changes = new Changes();
		const firstSlice = laid.slices[firstSlices[firstPage] ?? 0];
		for (
			let index = firstSlice?.block ?? 0;
			index < leaves.length && index < laid.at.length && laid.at[index].page <= lastPage;
			index++
		) {
			const placement = placements[index];
			const leaf = leaves[index];
			if (!placement.splits.length) {
				continue;
			}
			if (leaf.traits.look) {
				this.foldPara(leaf, placement, changes);
			} else {
				this.foldTable(leaf, placement, changes);
			}
		}
		this.setDecorations(changes.decorations);
		this.changeElements(changes);
	}
	private setDecorations(decorations: Decoration[]): void {
		const { main: view } = this.pages.host;
		const previous = FOLDS_KEY.getState(view.state)!.find();
		const isSame =
			previous.length === decorations.length &&
			decorations.every((decoration, index) => {
				const other = previous[index];
				return (
					other.from === decoration.from &&
					other.to === decoration.to &&
					(other.spec as { key?: string }).key === (decoration.spec as { key?: string }).key
				);
			});
		if (!isSame) {
			view.dispatch(
				view.state.tr
					.setMeta(FOLDS_KEY, decorations.length ? DecorationSet.create(view.state.doc, decorations) : DecorationSet.empty)
					.setMeta('look', true),
			);
		}
	}
	private changeElements({ margins, cutRows, rowSpans }: Changes): void {
		const { changed } = this;
		this.pages.text.quiet(() => {
			for (const element of changed) {
				if (!margins.has(element) && !cutRows.has(element)) {
					element.style.removeProperty('margin-top');
					element.classList.remove('cut');
					changed.delete(element);
				}
			}
			for (const [element, margin] of margins) {
				element.style.marginTop = margin;
				changed.add(element);
			}
			for (const element of cutRows) {
				element.classList.add('cut');
				changed.add(element);
			}
			for (const [cellElement, rowSpan] of rowSpans) {
				cellElement.rowSpan = rowSpan;
			}
		});
	}

	private foldPara(leaf: Leaf, { splits }: Placement, { decorations }: Changes): void {
		const { host, text } = this.pages;
		const element = text.element(leaf);
		const lines = linesOf(element, insetOf(leaf, element), host.zoom);
		const textEnd = leaf.pos + leaf.node.nodeSize - 1;
		const starts = splits.map(split => (lines[split.line] ? startOf(lines[split.line], host.main) : -1));
		splits.forEach((split, index) => {
			const from = starts[index];
			const line = lines[split.line];
			if (from < leaf.pos || from > textEnd) {
				return;
			}
			if (split.dx === undefined) {
				decorations.push(fold(from, split.height, leaf.traits.hasFloats ? line.end - line.top : 0));
				return;
			}
			const to = starts[index + 1] > from ? starts[index + 1] : textEnd;
			if (to > from) {
				decorations.push(
					Decoration.inline(
						from,
						to,
						{
							class: 'aside',
							style: `left:${split.dx.toFixed(2)}px;top:${split.dy!.toFixed(2)}px`,
						},
						{ key: `s${split.dx.toFixed(1)},${split.dy!.toFixed(1)}` },
					),
				);
			}
		});
	}
	private foldTable(leaf: Leaf, { splits }: Placement, changes: Changes): void {
		const rowStarts: number[] = [];
		let rowStart = leaf.pos + 1;
		leaf.node.forEach(row => {
			rowStarts.push(rowStart);
			rowStart += row.nodeSize;
		});
		const gaps = splits.filter(split => split.row);
		for (const gap of gaps) {
			changes.decorations.push(gapRow(rowStarts[gap.line], gap.height));
		}
		if (gaps.length) {
			const drawnRows = drawnRowsIn(this.pages.text.element(leaf));
			leaf.node.forEach((row, _offset, rowIndex) =>
				row.forEach((cell, _cellOffset, cellIndex) => {
					const rowSpan = cell.attrs.rowspan as number;
					if (rowSpan > 1) {
						const gapsInside = gaps.filter(gap => gap.line > rowIndex && gap.line < rowIndex + rowSpan).length;
						const cellElement = drawnRows[rowIndex]?.cells[cellIndex];
						if (cellElement && gapsInside) {
							changes.rowSpans.set(cellElement, rowSpan + gapsInside);
						}
					}
				}),
			);
		}
		for (const split of splits) {
			if (split.cut) {
				this.foldRow(leaf, splits, split.cut, rowStarts[split.cut.row], changes);
			}
		}
	}
	/** Moves what a page no longer shows of a row, in each of its cells, down to where it goes on. */
	private foldRow(leaf: Leaf, splits: Break[], cut: NonNullable<Break['cut']>, rowPos: number, changes: Changes): void {
		const { measurer, text } = this.pages;
		const { cells, pad } = measurer.withCells(leaf, cut.row);
		const [top] = pad!;
		const cutsBefore = splits.flatMap(other =>
			other.cut?.row === cut.row && other.cut !== cut && other.cut.to < cut.to ? [other.cut] : [],
		);
		changes.cutRows.add(drawnRowsIn(text.element(leaf))[cut.row]);
		cells!.forEach(({ stops: places }, cellIndex) => {
			const place = places[nextPlace(places, cut.shown[cellIndex])];
			if (!place) {
				return;
			}
			const movedBefore = cutsBefore.reduce((sum, other) => {
				const otherPlace = places[nextPlace(places, other.shown[cellIndex])];
				return otherPlace && otherPlace !== place ? other.to + top - (cut.top + otherPlace.top) : sum;
			}, 0);
			const room = truncate(cut.to + top - (cut.top + place.top) - movedBefore);
			if (room <= 0) {
				return;
			}
			for (const { at, line, space } of place.to) {
				if (line < 0) {
					changes.decorations.push(gapRow(rowPos + at, room));
				} else {
					this.foldBlock(rowPos + at, line, space, room, changes);
				}
			}
		});
	}
	/** Moves a paragraph in a cell down, or its lines from this one on. */
	private foldBlock(pos: number, line: number, space: number, room: number, changes: Changes): void {
		const { main, zoom } = this.pages.host;
		const element = main.nodeDOM(pos) as HTMLElement | null;
		if (!element) {
			return;
		}
		if (!line) {
			changes.margins.set(element, `${space + room}px`);
			return;
		}
		const css = getComputedStyle(element);
		const drawnLine = linesOf(element, parseFloat(css.paddingTop) + parseFloat(css.borderTopWidth), zoom)[line];
		if (drawnLine) {
			changes.decorations.push(fold(startOf(drawnLine, main), room, 0));
		}
	}
}
/** Room above one line: something as wide as the text that the line has to go below. Beside a picture that would go below the picture too, so there it is something as high as the room and the line, held together with the line's first word. */
const fold = (place: number, room: number, lineHeight: number): Decoration =>
	Decoration.widget(
		place,
		() => {
			const filler = el('i');
			const element = el('span', { class: lineHeight ? 'fold in' : 'fold' }, filler, lineHeight ? '\u2060' : false) as HTMLElement & {
				high: number;
			};
			filler.style.height = `${room + lineHeight}px`;
			element.high = room;
			return element;
		},
		{
			side: -1,
			key: `f${room.toFixed(2)},${lineHeight.toFixed(2)}`,
			marks: [],
			ignoreSelection: true,
		},
	);
/** Room between two rows. A row without cells has no lines at its sides. */
const gapRow = (place: number, height: number): Decoration =>
	Decoration.widget(
		place,
		() => {
			const row = document.createElement('tr');
			row.className = 'gap';
			row.style.height = `${height}px`;
			return row;
		},
		{ side: -1, key: `g${height}`, ignoreSelection: true },
	);
