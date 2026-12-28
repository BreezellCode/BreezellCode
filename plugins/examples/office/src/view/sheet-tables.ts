import type { Grid } from './sheet';
import { areaName, colLetters, isInside, oneCell } from './sheet-areas';
import { ask, el, reportProblem, t } from './kit';
import { actionButton, actionRow, cellsField, checkbox, choiceField, labelled, section, textField } from './sheet-side';
import { STYLES, tableLook, TableStyle } from '../engine/table-look';
import type { Area } from '../engine/formula';

const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];
export function tablePanel(grid: Grid): void {
	const { r, c } = grid.active;
	const here = grid.view.tables.find(table => isInside(table.area, r, c));
	if (!here) {
		void newTablePanel(grid).catch(reportProblem);
		return;
	}
	const style = here.style ?? { name: '', rows: true, cols: false, first: false, last: false };
	const set = (changes: object) =>
		void grid.runChecked({ t: 'table', do: 'set', name: here.name, ...changes } as never).then(() => {
			setTimeout(() => {
				if (grid.side.kind === 'table') {
					tablePanel(grid);
				}
			}, 150);
		});
	const groups = ['Light', 'Medium', 'Dark'].map(tone =>
		section(
			t(`sheet.tone.${tone.toLowerCase()}`),
			el(
				'div',
				{ class: 'looks' },
				...STYLES.filter(name => name.includes(tone)).map(name => styleSwatch(style, name, () => set({ style: { name } }))),
			),
		),
	);
	grid.side.open(
		'table',
		t('sheet.table'),
		[
			labelled(
				t('sheet.nameWord'),
				textField(here.name, typed => set({ as: typed.trim() })),
			),
			labelled(
				t('sheet.dataRange'),
				cellsField(areaName(here.area), typed => {
					const place = grid.parseArea(typed);
					if (place) {
						set({ area: place.area });
					}
				}),
			),
			checkbox(t('sheet.totalRow'), here.foot, isOn => set({ foot: isOn, total: t('sheet.totalWord') })),
			checkbox(t('sheet.bandRows'), style.rows, isOn => set({ style: { rows: isOn } })),
			checkbox(t('sheet.bandCols'), style.cols, isOn => set({ style: { cols: isOn } })),
			checkbox(t('sheet.firstCol'), style.first, isOn => set({ style: { first: isOn } })),
			checkbox(t('sheet.lastCol'), style.last, isOn => set({ style: { last: isOn } })),
			here.foot && totalsOf(grid, here),
			...groups,
			actionRow(
				actionButton(
					t('sheet.plainRange'),
					() => void grid.run({ t: 'table', do: 'remove', name: here.name }).then(() => grid.side.close()),
					true,
				),
			),
		],
		() => grid.focus(),
	);
	grid.side.onSelection = () => {
		const active = grid.active;
		if (active.c !== c && isInside(here.area, active.r, active.c) && !grid.editor.edit) {
			tablePanel(grid);
		}
	};
}
/** Asks which cells become a table. */
async function newTablePanel(grid: Grid): Promise<void> {
	const sheetId = grid.id;
	const found = await grid.findData();
	let head = found.head || found.area.r1 === found.area.r2;
	let area = found.area;
	grid.side.open(
		'newTable',
		t('sheet.table'),
		[
			section(
				t('sheet.dataRange'),
				cellsField(areaName(area), typed => {
					const place = grid.parseArea(typed);
					if (place) {
						area = place.area;
					} else {
						reportProblem(t('problem.badRange', typed));
					}
				}),
				checkbox(t('sheet.hasHeads'), head, isOn => {
					head = isOn;
				}),
			),
			actionRow(
				actionButton(t('ui.ok'), () =>
					setTimeout(
						() =>
							void grid
								.runChecked({
									t: 'table',
									do: 'add',
									s: sheetId,
									area,
									head,
									words: { column: t('sheet.columnWord'), table: t('sheet.tableWord') },
								})
								.then(isDone => {
									if (isDone) {
										grid.select(oneCell(area.r1, area.c1));
										setTimeout(() => tablePanel(grid), 300);
									}
								}),
					),
				),
			),
		],
		() => grid.focus(),
	);
}
/** A button with a small picture of a table style. */
function styleSwatch(style: TableStyle, name: string, onPick: () => void): HTMLElement {
	const sample = {
		name: '',
		part: '',
		s: 0,
		area: { r1: 0, c1: 0, r2: 4, c2: 3 },
		head: true,
		foot: false,
		cols: [],
		ids: [],
		style: { ...style, name, rows: true, cols: false, first: false, last: false },
	};
	const button = el('button', {
		class: `look ${style.name === name ? 'on' : ''}`,
		type: 'button',
		'aria-label': name.replace('TableStyle', ''),
		title: name.replace('TableStyle', ''),
		onclick: onPick,
	});
	for (let row = 0; row < 5; row++) {
		for (let col = 0; col < 4; col++) {
			const look = tableLook(sample, row, col, THEME, new Map());
			const cell = el('i');
			Object.assign(cell.style, {
				background: look?.fill ?? '#fff',
				borderBottom: look?.bottom ? `1px solid ${look.bottom.color}` : '',
				borderRight: look?.right ? `1px solid ${look.right.color}` : '',
				color: look?.color ?? '#444',
			});
			button.append(cell);
		}
	}
	return button;
}
/** What the last row of a table works out, for the column of the active cell. */
function totalsOf(grid: Grid, table: { name: string; area: Area }): HTMLElement {
	const c = grid.active.c;
	const r = table.area.r2;
	const TOTALS: [string, string][] = [
		['', 'sheet.none'],
		['109', 'sheet.sum'],
		['101', 'sheet.average'],
		['103', 'sheet.count'],
		['104', 'sheet.max'],
		['105', 'sheet.min'],
	];
	const field = choiceField(
		TOTALS.map(([code, label]) => [code, t(label)]),
		'',
		code => {
			void ask<string[]>('heads', { s: grid.id, area: { ...table.area, r2: table.area.r1 } }).then(heads =>
				grid.run({
					t: 'set',
					s: grid.id,
					cells: [
						{
							r,
							c,
							v: code ? `=SUBTOTAL(${code},${table.name}[${heads[c - table.area.c1].replace(/['#[\]@]/g, "'$&")}])` : null,
						},
					],
				}),
			);
		},
	);
	void ask<{ text: string }>('input', { s: grid.id, r, c }).then(input => {
		field.value = /^=SUBTOTAL\((\d+),/i.exec(input.text)?.[1] ?? '';
	});
	return labelled(t('sheet.totalOf', colLetters(c)), field);
}
