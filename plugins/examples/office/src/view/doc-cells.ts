import { Command, Selection, TextSelection } from 'prosemirror-state';
import {
	addColumnAfter,
	addColumnBefore,
	addRowAfter,
	addRowBefore,
	CellSelection,
	deleteColumn,
	deleteRow,
	deleteTable,
	mergeCells,
	selectedRect,
	splitCell,
} from 'prosemirror-tables';
import { makeTable } from '../word/edit';
import { newField } from '../word/fields';
import { parsedProperties, Line, val } from '../word/looks';
import {
	divide,
	fillCells,
	rowHas,
	setBorders,
	setCells,
	setPlace,
	setRowHigh,
	setRows,
	setWidths,
	sortRows,
	styledTable,
	sumFor,
	Where,
	widthsOf,
} from '../word/table';
import { attribute, childNamed } from '../core/xml';
import type { Page } from './document';
import { formButton, checkRow, buttonLine, numberInput, panel, row } from './form';
import { colorRow, PIXELS_PER_CM } from './doc-panels';
import { el, openFloating, icons, Item, t, tool, picker } from './kit';

const BORDER_PLACES = ['all', 'outside', 'inside', 'none', 'top', 'bottom', 'left', 'right'] as const;
const EDGE_PATHS: Record<string, string> = {
	top: 'M2.500 2.500h11',
	bottom: 'M2.500 13.500h11',
	left: 'M2.500 2.500v11',
	right: 'M13.500 2.500v11',
	inside: 'M8 2.500v11M2.500 8h11',
};
const DOTS = [2.5, 5.25, 8, 10.75, 13.5]
	.flatMap(x =>
		[2.5, 5.25, 8, 10.75, 13.5]
			.filter(y => [x, y].some(value => value === 2.5 || value === 8 || value === 13.5))
			.map(y => `M${x} ${y}h.01`),
	)
	.join('');
icons({
	edge_all: `${EDGE_PATHS.top}v11h-11z${EDGE_PATHS.inside}`,
	edge_outside: `${EDGE_PATHS.top}v11h-11z${DOTS}`,
	edge_none: DOTS,
	...Object.fromEntries(
		(['inside', 'top', 'bottom', 'left', 'right'] as const).map(edge => [`edge_${edge}`, `${EDGE_PATHS[edge]}${DOTS}`]),
	),
});

/** What can be done with the table at the caret. */
export function tableItems(page: Page): Item[] {
	const state = page.view.state;
	const isImpossible = (command: Command) => !command(state);
	const button = page.bar.buttonNamed('table');
	if (hasOddRows(page)) {
		return [{ text: t('document.oddTable'), off: true, act: () => {} }];
	}
	const rect = selectedRect(state);
	const pos = rect.tableStart - 1;
	const sum = sumFor(rect.table, rect);
	const isOneCell = rect.bottom - rect.top === 1 && rect.right - rect.left === 1;
	return [
		{ text: t('document.rowAbove'), act: page.runnerOf(addRowBefore) },
		{ text: t('document.rowBelow'), act: page.runnerOf(addRowAfter) },
		{ text: t('document.columnLeft'), act: page.runnerOf(addColumnBefore) },
		{ text: t('document.columnRight'), act: page.runnerOf(addColumnAfter) },
		'-',
		...(isImpossible(mergeCells) ? [] : [{ text: t('document.mergeCells'), icon: 'merge', act: page.runnerOf(mergeCells) }]),
		...(isImpossible(splitCell) ? [] : [{ text: t('document.splitCell'), act: page.runnerOf(splitCell) }]),
		...(isOneCell ? [{ text: t('document.divideCell'), icon: 'split', act: () => dividePanel(page, button) }] : []),
		{ text: t('document.tableLook'), icon: 'borders', act: () => lookPanel(page, button) },
		{ text: t('document.tableSize'), icon: 'size', act: () => sizePanel(page, button) },
		{ text: t('document.sort'), icon: 'sortUp', act: () => sortPanel(page, button) },
		...(sum && isOneCell
			? [
					{
						text: t('document.sum'),
						icon: 'sum',
						act: () =>
							page.edit(tr => {
								const cellPos = rect.tableStart + rect.map.map[rect.top * rect.map.width + rect.left];
								const para = tr.doc.nodeAt(cellPos)!.firstChild!;
								tr.replaceWith(
									cellPos + 2,
									cellPos + 1 + para.nodeSize - 1,
									newField(tr.doc.type.schema, sum.code, sum.text),
								);
							}),
					},
				]
			: []),
		'-',
		{
			text: t('document.headRow'),
			on: rowHas(rect.table, 0, 'tblHeader'),
			act: () =>
				page.edit(tr =>
					setRows(tr, pos, 0, Math.max(1, rect.top === 0 ? rect.bottom : 1), 'tblHeader', !rowHas(rect.table, 0, 'tblHeader')),
				),
		},
		'-',
		{ text: t('document.deleteRow'), act: page.runnerOf(deleteRow) },
		{ text: t('document.deleteColumn'), act: page.runnerOf(deleteColumn) },
		{ text: t('document.deleteTable'), icon: 'trash', act: page.runnerOf(deleteTable) },
	];
}
/** The table and the chosen cells as they are now; a panel asks again before each change. */
const tableHere = (page: Page) => {
	const rect = selectedRect(page.view.state);
	return { r: rect, pos: rect.tableStart - 1 };
};
/** Changes the table and leaves the same cells chosen. */
function change(
	page: Page,
	edit: (tr: Parameters<Parameters<Page['edit']>[0]>[0], pos: number, r: ReturnType<typeof selectedRect>) => void,
): void {
	const { r: rect, pos } = tableHere(page);
	const selection = page.view.state.selection;
	page.edit(tr => {
		edit(tr, pos, rect);
		if (selection instanceof CellSelection) {
			tr.setSelection(CellSelection.create(tr.doc, selection.$anchorCell.pos, selection.$headCell.pos));
		} else if (selection instanceof TextSelection) {
			tr.setSelection(
				TextSelection.create(
					tr.doc,
					Math.min(selection.anchor, tr.doc.content.size),
					Math.min(selection.head, tr.doc.content.size),
				),
			);
		}
	});
}
/** Lines and fills of the chosen cells, and the look of the whole table. */
function lookPanel(page: Page, button: HTMLElement): void {
	const { r: rect } = tableHere(page);
	const cellXml = rect.table.nodeAt(rect.map.map[rect.top * rect.map.width + rect.left])!.attrs.tcpr as string;
	const cellProps = parsedProperties(cellXml);
	const ownStyle = /w:tblStyle\s[^>]*w:val="([^"]*)"/.exec(rect.table.attrs.tblpr as string)?.[1] ?? '';
	const styles = Object.values(page.looks.styles).filter(style => style.type === 'table');
	const fill = attribute(childNamed(cellProps, 'shd'), 'fill');
	let line: Line = { style: 'single', width: 0.5, color: '#000000' };
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.tableLook'),
		styles.length > 1 &&
			row(
				t('document.tableStyle'),
				picker(
					t('document.tableStyle'),
					[...(ownStyle ? [] : ([['', '']] as [string, string][])), ...styles.map(style => [style.id, style.name] as const)],
					ownStyle,
					id =>
						change(page, (tr, pos, rect) =>
							tr.setNodeAttribute(pos, 'tblpr', styledTable(rect.table.attrs.tblpr as string, id)),
						),
				),
			),
		row(
			t('document.line'),
			picker(
				t('document.line'),
				(['single', 'double', 'dashed', 'dotted', 'thick'] as const).map(
					style => [style, t(`document.under.${style === 'dashed' ? 'dash' : style}`)] as const,
				),
				'single',
				style => {
					line = { ...line, style };
				},
			),
		),
		row(
			t('document.lineWidth'),
			picker(
				t('document.lineWidth'),
				['0.25', '0.5', '0.75', '1', '1.5', '2.25', '3', '4.5', '6'].map(width => [width, width] as const),
				'0.5',
				width => {
					line = { ...line, width: +width };
				},
			),
		),
		colorRow(t('document.lineColor'), '#000000', color => {
			line = { ...line, color: color ?? undefined };
		}),
		el(
			'div',
			{ class: 'row edges' },
			...BORDER_PLACES.map(place =>
				tool(`edge_${place}`, t(`document.edge.${place}`), () =>
					change(page, (tr, pos, rect) => setBorders(tr, pos, rect, place as Where, line)),
				),
			),
		),
		colorRow(t('document.shade'), fill && fill !== 'auto' ? `#${fill}` : undefined, color =>
			change(page, (tr, pos, rect) => fillCells(tr, pos, rect, color)),
		),
		row(
			t('document.cellAlign'),
			picker(
				t('document.cellAlign'),
				(['top', 'center', 'bottom'] as const).map(align => [align, t(`document.cell.${align}`)] as const),
				attribute(childNamed(cellProps, 'vAlign'), 'val') ?? 'top',
				align =>
					change(page, (tr, pos, rect) => setCells(tr, pos, rect, { vAlign: align === 'top' ? null : val('vAlign', align) })),
			),
		),
		buttonLine(formButton(t('ui.close'), () => close())),
	);
}
function sizePanel(page: Page, button: HTMLElement): void {
	const { r: rect } = tableHere(page);
	const widths = widthsOf(rect.table);
	const height = /<w:trHeight\b[^>]*w:val="(\d+)"/.exec(rect.table.child(rect.top).attrs.trpr as string)?.[1];
	const align = attribute(childNamed(parsedProperties(rect.table.attrs.tblpr as string), 'jc'), 'val') ?? 'left';
	const paper = page.paperHere();
	const room = ((paper.w - paper.left - paper.right) * 4) / 3;
	const setAllWidths = (resized: (w: number[], x: ReturnType<typeof selectedRect>) => number[]) =>
		change(page, (tr, pos, rect) => setWidths(tr, pos, resized(widthsOf(rect.table), rect)));
	const columnField = numberInput(
		t('document.columnWide'),
		+(widths[rect.left] / PIXELS_PER_CM).toFixed(2),
		centimeters =>
			setAllWidths((widths, rect) =>
				widths.map((width, index) => (index >= rect.left && index < rect.right ? centimeters * PIXELS_PER_CM : width)),
			),
		{ min: 0.3, max: 55, step: 0.1 },
	);
	const heightField = numberInput(
		t('document.rowHigh'),
		height ? +(+height / 15 / PIXELS_PER_CM).toFixed(2) : 0,
		centimeters =>
			change(page, (tr, pos, rect) => {
				for (let row = rect.top; row < rect.bottom; row++) {
					setRowHigh(tr, pos, row, centimeters ? centimeters * PIXELS_PER_CM : undefined);
				}
			}),
		{ min: 0, max: 55, step: 0.1 },
	);
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.tableSize'),
		row(t('document.columnWide'), columnField),
		row(t('document.rowHigh'), heightField),
		row(
			t('document.side'),
			picker(
				t('document.side'),
				(['left', 'center', 'right'] as const).map(align => [align, t(`ui.align.${align}`)] as const),
				align === 'end' ? 'right' : align === 'start' ? 'left' : align,
				align => change(page, (tr, pos) => setPlace(tr, pos, align as 'left')),
			),
		),
		checkRow(t('document.rowWhole'), rowHas(rect.table, rect.top, 'cantSplit'), isOn =>
			change(page, (tr, pos, rect) => setRows(tr, pos, rect.top, rect.bottom, 'cantSplit', isOn)),
		),
		buttonLine(
			formButton(
				t('document.evenColumns'),
				() =>
					setAllWidths((widths, rect) => {
						const [firstCol, endCol] = rect.right - rect.left > 1 ? [rect.left, rect.right] : [0, widths.length];
						const average = widths.slice(firstCol, endCol).reduce((sum, width) => sum + width, 0) / (endCol - firstCol);
						return widths.map((width, index) => (index >= firstCol && index < endCol ? average : width));
					}),
				true,
			),
			formButton(
				t('document.fullWidth'),
				() =>
					setAllWidths(widths => {
						const sum = widths.reduce((total, width) => total + width, 0);
						return widths.map(width => (width * room) / sum);
					}),
				true,
			),
			formButton(t('ui.close'), () => close()),
		),
	);
}
function dividePanel(page: Page, button: HTMLElement): void {
	let cols = 2;
	let rows = 1;
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.divideCell'),
		row(
			t('document.columnCount'),
			numberInput(
				t('document.columnCount'),
				cols,
				count => {
					cols = Math.round(count);
				},
				{ min: 1, max: 20 },
			),
		),
		row(
			t('document.rowCount'),
			numberInput(
				t('document.rowCount'),
				rows,
				count => {
					rows = Math.round(count);
				},
				{ min: 1, max: 20 },
			),
		),
		buttonLine(
			formButton(t('ui.cancel'), () => close(), true),
			formButton(t('ui.ok'), () => {
				close();
				change(page, (tr, pos, rect) => divide(tr, pos, rect, cols, rows));
			}),
		),
	);
}
function sortPanel(page: Page, button: HTMLElement): void {
	const { r: rect } = tableHere(page);
	const names = Array.from(
		{ length: rect.map.width },
		(_, i) => `${i + 1}. ${rect.table.nodeAt(rect.map.map[i])!.textContent.slice(0, 24)}`,
	);
	let col = rect.left;
	let isDescending = false;
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.sort'),
		row(
			t('document.sortBy'),
			picker(
				t('document.sortBy'),
				names.map((name, index) => [String(index), name] as const),
				String(col),
				value => {
					col = +value;
				},
			),
		),
		row(
			t('document.sortOrder'),
			picker(
				t('document.sortOrder'),
				[
					['', t('document.sortUp')],
					['down', t('document.sortDown')],
				],
				'',
				value => {
					isDescending = !!value;
				},
			),
		),
		buttonLine(
			formButton(t('ui.cancel'), () => close(), true),
			formButton(t('ui.ok'), () => {
				close();
				change(page, (tr, pos) => {
					if (!sortRows(tr, pos, col, isDescending, document.documentElement.lang)) {
						page.hints.show('odd', t('document.noSort'), []);
					}
				});
			}),
		),
	);
}
/** Whether the caret is in a table whose rows have different widths. */
function hasOddRows(page: Page): boolean {
	const { $from } = page.view.state.selection;
	for (let depth = $from.depth; depth > 0; depth--) {
		if ($from.node(depth).type.name === 'table') {
			return !!$from.node(depth).attrs.odd;
		}
	}
	return false;
}
/** Puts a table in the place of an empty paragraph, or after the one with the caret. */
function insertTable(page: Page, rows: number, cols: number): void {
	page.edit(tr => {
		const { $from } = tr.selection;
		const table = makeTable(page.schema, page.looks, page.paperHere(), rows, cols);
		const isBlank = !$from.parent.content.size;
		const at = isBlank ? $from.before() : $from.after();
		if (isBlank) {
			tr.insert(at, table);
		} else {
			tr.insert(at, [table, ...($from.node(-1).maybeChild($from.indexAfter(-1)) ? [] : [page.schema.nodes.para.create()])]);
		}
		tr.setSelection(Selection.near(tr.doc.resolve(at + 3))).scrollIntoView();
	});
}
/** Squares to choose the size of a new table by. */
export function tablePicker(page: Page, button: HTMLElement): void {
	const sizeText = el('div', { class: 'quiet-text', style: 'margin-bottom:6px' }, t('document.table'));
	const cells: HTMLElement[] = [];
	const markSize = (row: number, col: number) => {
		cells.forEach((cell, index) => cell.classList.toggle('on', Math.floor(index / 8) <= row && index % 8 <= col));
		sizeText.textContent = `${row + 1} × ${col + 1}`;
	};
	for (let index = 0; index < 64; index++) {
		const row = Math.floor(index / 8);
		const col = index % 8;
		cells.push(
			el('button', {
				'aria-label': `${row + 1} × ${col + 1}`,
				onmouseenter: () => markSize(row, col),
				onfocus: () => markSize(row, col),
				onclick: () => {
					close();
					insertTable(page, row + 1, col + 1);
				},
			}),
		);
	}
	/* a finger marks the size as it goes, and takes it when it is lifted */
	let under: HTMLElement | undefined;
	const followFinger = ({ touches: [{ clientX, clientY }] }: TouchEvent) => {
		const index = cells.indexOf(document.elementFromPoint(clientX, clientY) as HTMLElement);
		under = cells[index];
		if (under) {
			markSize(Math.floor(index / 8), index % 8);
		}
	};
	const squares = el(
		'div',
		{
			class: 'squares',
			ontouchstart: followFinger,
			ontouchmove: followFinger,
			ontouchend: (event: TouchEvent) => {
				if (event.cancelable) {
					event.preventDefault();
				}
				under?.click();
			},
		},
		...cells,
	);
	const close = openFloating(
		el('div', { class: 'panel', style: 'min-width:0' }, sizeText, squares),
		button,
		() => page.view.focus(),
	);
}
