import type { ChartChange } from '../charts/edit';
import { Action, counted, Hand, nameOf, Target } from './agent';
import { bad, cellAt, CHART_WAYS, fillOf, Input, isGiven, lineOf, numberIn, oneOf, pixelsIn, rowsOf, tableStyleOf } from './agent-fields';
import { placeIn } from './agent-shapes';

const MAX_ROWS = 75;
const MAX_COLS = 40;

function addTable(hand: Hand, edit: Input): string {
	const { deck } = hand;
	const target = hand.slideAt(edit.slide);
	const data = rowsOf(edit.data);
	const rows = Math.min(data.length, MAX_ROWS);
	const cols = Math.min(Math.max(...data.map(row => row.length)), MAX_COLS);
	const width = pixelsIn(edit, 'width', deck.w * 0.8);
	const height = pixelsIn(edit, 'height', rows * 37);
	hand.put({
		t: 'table',
		s: target.slide.id,
		rows,
		cols,
		x: pixelsIn(edit, 'left', (deck.w - width) / 2),
		y: pixelsIn(edit, 'top', deck.h * 0.28),
		w: width,
		h: height,
		...(isGiven(edit.style) ? { style: tableStyleOf(edit.style) } : {}),
		text: data.slice(0, rows).map(row => row.slice(0, cols).map(value => (value === null ? '' : String(value)))),
	});
	return hand.added(edit, target, 'table');
}
/** More or fewer rows, or columns. */
const changeLines =
	(isRow: boolean): Action =>
	(hand, edit) => {
		const { slide, no, item } = hand.target(edit);
		const total = isRow ? item.rows?.length : item.cols?.length;
		if (!total) {
			return bad(`${nameOf(item)} is no table`);
		}
		const amount = numberIn(edit, 'count') ?? 1;
		const at = numberIn(edit, 'at') ?? bad('at is missing');
		const last = total + (amount > 0 ? 1 : 0);
		if (!amount || at < 1 || at > last) {
			bad(`at is from 1 to ${last}`);
		}
		hand.put({ t: isRow ? 'rows' : 'cols', s: slide.id, id: item.id, at: at - 1, n: Math.round(amount) });
		return `slide ${no}: ${counted(Math.abs(amount), isRow ? 'row' : 'column')} ${amount > 0 ? 'added to' : 'taken from'} ${nameOf(item)}`;
	};

type Area = [firstRow: number, firstCol: number, lastRow: number, lastCol: number];
/** The table of an edit and the cells from `cell` to `to_cell`: all of them when it names none. */
function cellsOf(hand: Hand, edit: Input): Target & { firstCell: number[]; area: Area } {
	const target = hand.target({ ...edit, cell: undefined });
	const { rows, cols } = target.item;
	if (!rows) {
		return bad(`${nameOf(target.item)} is no table`);
	}
	const firstCell = isGiven(edit.cell) ? cellAt(edit.cell) : [0, 0];
	const lastCell = isGiven(edit.to_cell) ? cellAt(edit.to_cell) : isGiven(edit.cell) ? firstCell : [rows.length - 1, cols!.length - 1];
	const area: Area = [
		Math.min(firstCell[0], lastCell[0]),
		Math.min(firstCell[1], lastCell[1]),
		Math.max(firstCell[0], lastCell[0]),
		Math.max(firstCell[1], lastCell[1]),
	];
	return { ...target, firstCell, area };
}
const cellsChanged = ({ no, item }: Target): string => `slide ${no}: cells of ${nameOf(item)} changed`;
function mergeCells(hand: Hand, edit: Input): string {
	const target = cellsOf(hand, edit);
	hand.put({ t: 'join', s: target.slide.id, id: target.item.id, area: target.area });
	return cellsChanged(target);
}
function splitCell(hand: Hand, edit: Input): string {
	const target = cellsOf(hand, edit);
	const [row, col] = target.firstCell;
	const cell = target.item.rows![row]?.c[col];
	hand.put({
		t: 'part',
		s: target.slide.id,
		id: target.item.id,
		at: [row, col],
		rows: numberIn(edit, 'rows') ?? cell?.rs ?? 1,
		cols: numberIn(edit, 'columns') ?? (cell && cell.rs * cell.cs > 1 ? cell.cs : 2),
	});
	return cellsChanged(target);
}
function styleCells(hand: Hand, edit: Input): string {
	const target = cellsOf(hand, edit);
	const place = { s: target.slide.id, id: target.item.id };
	const line = lineOf(edit);
	if (isGiven(edit.style)) {
		hand.put({ t: 'tableLook', ...place, style: tableStyleOf(edit.style) });
	}
	if (isGiven(edit.fill) || line !== undefined) {
		hand.put({
			t: 'cells',
			...place,
			area: target.area,
			...(isGiven(edit.fill) ? { fill: fillOf(edit.fill) } : {}),
			...(line !== undefined ? { line, sides: 'lrtbhv' } : {}),
		});
	}
	return cellsChanged(target);
}

// --- charts ---

const chartWayOf = (value: unknown) => CHART_WAYS[oneOf(value, Object.keys(CHART_WAYS), 'kind')];
function addChart(hand: Hand, edit: Input): string {
	const target = hand.slideAt(edit.slide);
	const way = chartWayOf(edit.kind);
	hand.put({
		t: 'chart',
		s: target.slide.id,
		...placeIn(hand, edit, 640, 400),
		way,
		data: rowsOf(edit.data),
		...(isGiven(edit.title) ? { title: String(edit.title) } : {}),
	});
	return hand.added(edit, target, 'chart');
}
const LEGENDS = { none: null, right: 'r', bottom: 'b', top: 't', left: 'l' } as const;
const LABELS = { none: null, value: 'val', percent: 'pct', category: 'cat' } as const;
function chartChangeIn(edit: Input): Omit<ChartChange, 'from'> {
	return {
		...(isGiven(edit.kind) ? { way: chartWayOf(edit.kind) } : {}),
		...(isGiven(edit.title) ? { title: String(edit.title) || null } : {}),
		...(isGiven(edit.legend) ? { legend: LEGENDS[oneOf(edit.legend, ['none', 'right', 'bottom', 'top', 'left'], 'legend')] } : {}),
		...(isGiven(edit.labels) ? { labels: LABELS[oneOf(edit.labels, ['none', 'value', 'percent', 'category'], 'labels')] } : {}),
		...(isGiven(edit.x_title) ? { xTitle: String(edit.x_title) || null } : {}),
		...(isGiven(edit.y_title) ? { yTitle: String(edit.y_title) || null } : {}),
	};
}
function editChart(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	if (item.k !== 'chart') {
		bad(`${nameOf(item)} is no chart`);
	}
	if (isGiven(edit.data)) {
		hand.put({ t: 'numbers', s: slide.id, id: item.id, data: rowsOf(edit.data) });
	}
	const change = chartChangeIn(edit);
	if (Object.keys(change).length) {
		hand.put({ t: 'graph', s: slide.id, id: item.id, change });
	}
	return `slide ${no}: chart ${nameOf(item)} changed`;
}

export const TABLE_ACTIONS: Record<string, Action> = {
	add_table: addTable,
	table_rows: changeLines(true),
	table_columns: changeLines(false),
	merge_cells: mergeCells,
	split_cell: splitCell,
	style_cells: styleCells,
	add_chart: addChart,
	edit_chart: editChart,
};
