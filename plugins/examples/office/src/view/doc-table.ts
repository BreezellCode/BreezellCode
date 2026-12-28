import { Node } from 'prosemirror-model';
import { Plugin } from 'prosemirror-state';
import { tableEditing, TableMap, TableView } from 'prosemirror-tables';
import { EditorView } from 'prosemirror-view';
import { setRowHigh, setWidths, widthsOf } from '../word/table';
import { Brush, LAST_HEIGHT } from './brush';
import { el } from './kit';
import { followMouse } from './drag';

/** A table as it is drawn: its columns from the document, its borders and fills from its style. */
export const tableView = (brush: Brush) =>
	class extends TableView {
		constructor(node: Node) {
			super(node, 24);
			brush.dress(this.table, node);
			if (brush.narrow) {
				/* a guess until it is drawn, or a long text jumps when it comes near */
				this.dom.style.setProperty('contain-intrinsic-height', `${LAST_HEIGHT}${node.childCount * 38}px`);
			}
		}
		override update(node: Node): boolean {
			const isKept = super.update(node);
			if (isKept) {
				brush.dress(this.table, node);
			}
			return isKept;
		}
		override ignoreMutation(): boolean {
			return false;
		}
	};
/** Editing of tables; one with rows of different widths is left as it is, as the usual repair would change it. */
export function tablePlugin(): Plugin {
	const plugin = tableEditing();
	const appendUsual = plugin.spec.appendTransaction!;
	plugin.spec.appendTransaction = function (transactions, oldState, newState) {
		if (!transactions.some(applied => applied.docChanged)) {
			return null;
		}
		let hasOddTable = false;
		newState.doc.descendants(node => {
			if (node.type.name === 'table' && node.attrs.odd) {
				hasOddTable = true;
			}
			return !hasOddTable && !node.isTextblock && !node.isAtom;
		});
		return hasOddTable ? null : appendUsual.call(plugin, transactions, oldState, newState);
	};
	return plugin;
}

/** A border that can be moved with the mouse: the right one of a column, or the lower one of a row. */
export interface Edge {
	cell: HTMLTableCellElement;
	row: boolean;
}
function edgeAt(cell: HTMLTableCellElement, event: MouseEvent): Edge | undefined {
	const rect = cell.getBoundingClientRect();
	const previous = cell.previousElementSibling as HTMLTableCellElement | null;
	return rect.right - event.clientX < 4
		? { cell, row: false }
		: previous && event.clientX - rect.left < 4
			? { cell: previous, row: false }
			: rect.bottom - event.clientY < 3
				? { cell, row: true }
				: undefined;
}
/** Moves a border as long as the mouse is held, with a line where it will be; false for a table that cannot be changed. `isNarrowed`: the table is drawn narrower than it is, to fit on a phone. */
export function dragEdge(
	view: EditorView,
	down: MouseEvent,
	{ cell, row }: Edge,
	zoom: () => number,
	onEnd: () => void,
	isNarrowed = false,
): boolean {
	const pos = view.posAtDOM(cell, 0) - 1;
	const $cell = view.state.doc.resolve(pos);
	const table = $cell.node(-1);
	const tableStart = $cell.start(-1);
	const map = TableMap.get(table);
	if (table.attrs.odd) {
		return false;
	}
	down.preventDefault();
	const scale = zoom();
	const cellRect = cell.getBoundingClientRect();
	const paper = view.dom.parentElement!;
	const paperRect = paper.getBoundingClientRect();
	const guide = el('div', { class: `guide ${row ? 'low' : ''}` });
	const tableRect = cell.closest('table')!.getBoundingClientRect();
	let offset = 0;
	const placeGuide = () => {
		guide.style.cssText = row
			? `left:${(tableRect.left - paperRect.left) / scale}px;top:${(cellRect.bottom - paperRect.top) / scale + offset}px;width:${tableRect.width / scale}px`
			: `left:${(cellRect.right - paperRect.left) / scale + offset}px;top:${(tableRect.top - paperRect.top) / scale}px;height:${tableRect.height / scale}px`;
	};
	const move = (event: MouseEvent) => {
		offset = row
			? Math.max(8 - cellRect.height / scale, (event.clientY - down.clientY) / scale)
			: Math.max(16 - cellRect.width / scale, (event.clientX - down.clientX) / scale);
		placeGuide();
	};
	const finish = () => {
		guide.remove();
		onEnd();
		if (Math.abs(offset) < 1) {
			return;
		}
		const rect = map.findCell(pos - tableStart);
		const tr = view.state.tr;
		if (row) {
			setRowHigh(tr, tableStart - 1, rect.bottom - 1, cellRect.height / scale + offset);
		} else {
			const col = rect.right - 1;
			const widths = [...cell.closest('table')!.querySelectorAll<HTMLElement>(':scope > colgroup > col')].map(
				col => col.getBoundingClientRect().width / scale,
			);
			if (isNarrowed) {
				const sumOf = (list: number[]) => list.reduce((sum, width) => sum + width, 0);
				const own = widthsOf(table);
				offset *= sumOf(own) / sumOf(widths);
				widths.splice(0, widths.length, ...own);
			}
			const hasNext = widths.length > col + 1 && !down.shiftKey;
			widths[col] += offset;
			if (hasNext) {
				widths[col + 1] -= Math.min(offset, widths[col + 1] - 12);
			}
			setWidths(tr, tableStart - 1, widths);
		}
		view.dispatch(tr);
	};
	placeGuide();
	paper.append(guide);
	followMouse(move, finish);
	return true;
}
/** Lets the mouse move the borders of cells. */
export function resizing(zoom: () => number, isOff: () => boolean): Plugin {
	let hovered: Edge | undefined;
	let isDragging = false;
	const showEdge = (view: EditorView, edge: Edge | undefined) => {
		if (hovered?.cell !== edge?.cell || hovered?.row !== edge?.row) {
			hovered = edge;
			view.dom.classList.toggle('to-side', !!edge && !edge.row);
			view.dom.classList.toggle('to-low', !!edge?.row);
		}
	};
	return new Plugin({
		props: {
			handleDOMEvents: {
				mousemove: (view, event) => {
					if (isDragging || event.buttons || isOff()) {
						return false;
					}
					const cell = (event.target as HTMLElement).closest?.('td');
					showEdge(view, cell && view.dom.contains(cell) ? edgeAt(cell, event) : undefined);
					return false;
				},
				mouseleave: view => {
					if (!isDragging) {
						showEdge(view, undefined);
					}
					return false;
				},
				mousedown: (view, down) => {
					if (!hovered || down.button) {
						return false;
					}
					isDragging = dragEdge(view, down, hovered, zoom, () => {
						isDragging = false;
						showEdge(view, undefined);
					});
					return isDragging;
				},
			},
		},
	});
}
