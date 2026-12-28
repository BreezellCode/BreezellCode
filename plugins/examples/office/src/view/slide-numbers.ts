import type { GraphInfo } from '../slides/graphs';
import { ask, el, reportProblem, openFloating, keepTypingInField, t } from './kit';
import type { View } from './slides';

type Cell = string | number | null;

/** The table with a chart's numbers: it gets a new row or column as soon as the last one is written in. */
class NumberGrid {
	readonly body = el('tbody');

	constructor(private readonly graph: GraphInfo) {
		graph.data.forEach(row => this.body.append(el('tr', {}, ...row.map(value => this.cell(value)))));
		this.grow();
		this.body.addEventListener('input', () => this.grow());
		this.body.addEventListener('keydown', event => this.move(event));
		this.body.addEventListener('paste', event => this.paste(event));
	}
	fields(): HTMLInputElement[][] {
		return [...this.body.rows].map(row => [...row.cells].map(cell => cell.firstElementChild as HTMLInputElement));
	}
	private cell(value: Cell): HTMLElement {
		const input = el('input', { value: value === null ? '' : String(value), spellcheck: false });
		return el('td', {}, input);
	}
	private grow(): void {
		if (this.graph.fixed) {
			return;
		}
		const fields = this.fields();
		if (fields.at(-1)!.some(field => field.value)) {
			this.body.append(el('tr', {}, ...fields[0].map(() => this.cell(null))));
		}
		if (this.fields().some(row => row.at(-1)!.value)) {
			for (const row of this.body.rows) {
				row.append(this.cell(null));
			}
		}
	}
	private move(event: KeyboardEvent): void {
		keepTypingInField(event);
		const fields = this.fields();
		const y = fields.findIndex(row => row.includes(event.target as HTMLInputElement));
		const x = fields[y]?.indexOf(event.target as HTMLInputElement) ?? -1;
		const field = event.target as HTMLInputElement;
		const target =
			event.key === 'Enter' || event.key === 'ArrowDown'
				? [y + 1, x]
				: event.key === 'ArrowUp'
					? [y - 1, x]
					: event.key === 'ArrowRight' && field.selectionStart === field.value.length
						? [y, x + 1]
						: event.key === 'ArrowLeft' && !field.selectionEnd
							? [y, x - 1]
							: undefined;
		const next = target && fields[target[0]]?.[target[1]];
		if (next) {
			event.preventDefault();
			next.focus();
			next.select();
		}
	}
	private paste(event: ClipboardEvent): void {
		const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
		if (!/[\t\n]/.test(text)) {
			return;
		}
		event.preventDefault();
		const fields = this.fields();
		const firstRow = fields.findIndex(row => row.includes(event.target as HTMLInputElement));
		const firstCol = fields[firstRow]?.indexOf(event.target as HTMLInputElement) ?? 0;
		text.split('\n').forEach((line, row) =>
			line.split('\t').forEach((word, col) => {
				const field = this.fields()[firstRow + row]?.[firstCol + col];
				if (field) {
					field.value = word;
					this.grow();
				}
			}),
		);
	}
	/** What is written there, without the empty rows and columns at the end. */
	numbers(): Cell[][] {
		const { graph } = this;
		const rows = this.fields().map(row => row.map(field => field.value.trim()));
		while (rows.length > 2 && rows.at(-1)!.every(text => !text)) {
			rows.pop();
		}
		const colCount = Math.max(2, ...rows.map(row => row.reduce((count, text, index) => (text ? index + 1 : count), 0)));
		return rows.map((row, rowIndex) =>
			Array.from({ length: graph.fixed ? graph.data[0].length : colCount }, (_unused, col) => {
				const text = row[col] ?? '';
				if (!text) {
					return null;
				}
				const value = Number(text.replace(/,(?=\d{3}(\D|$))/g, ''));
				return rowIndex && Number.isFinite(value) && (col || graph.kind === 'scatter') ? value : text;
			}),
		);
	}
}

/** Lets the person change the numbers of the chart that is selected. */
export async function editNumbers(view: View, anchor: HTMLElement): Promise<void> {
	const item = view.selected[0];
	if (item?.k !== 'chart' || view.readOnly) {
		return;
	}
	let graph: GraphInfo;
	try {
		graph = await ask<GraphInfo>('graph', { id: view.slideId, at: item.id });
	} catch (error) {
		reportProblem(error);
		return;
	}
	const { slideId: cur } = view;
	const grid = new NumberGrid(graph);
	const close = openFloating(
		el(
			'div',
			{ class: 'panel numbers', role: 'dialog', 'aria-label': t('slides.numbers') },
			el('b', {}, t('slides.numbers')),
			el('div', { class: 'gridbox' }, el('table', {}, grid.body)),
			el(
				'div',
				{ class: 'row end' },
				el('button', { class: 'do quiet', type: 'button', onclick: () => close() }, t('ui.cancel')),
				el(
					'button',
					{
						class: 'do',
						type: 'button',
						onclick: () => {
							const numbers = grid.numbers();
							close();
							void view.run({ t: 'numbers', s: cur, id: item.id, data: numbers });
						},
					},
					t('ui.ok'),
				),
			),
		),
		anchor,
		view.back,
	);
	grid.fields()[1]?.[1]?.focus();
}
