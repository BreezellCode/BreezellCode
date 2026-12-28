import type { Area } from '../engine/formula';
import type { Grid } from './sheet';
import { areaName } from './sheet-areas';
import { ask, el, t, tool } from './kit';
import { actionButton, actionRow, cellsField, choiceField, section, textField } from './sheet-side';

interface DefinedName {
	name: string;
	scope?: number;
	text: string;
}
interface NamedTable {
	name: string;
	s: number;
	area: Area;
}
const sheetName = (grid: Grid, id: number | undefined) => grid.sheets.find(sheet => sheet.id === id)?.name;
const quote = (name: string) => (/^[A-Za-z_]\w*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
/** Cells as a name holds them: with their sheet, and fixed. */
function absolute(grid: Grid, reference: string): string {
	const place = grid.parseArea(reference);
	return place
		? `=${quote(sheetName(grid, place.s)!)}!${areaName(place.area)
				.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')
				.replace(/^([A-Z]+):([A-Z]+)$/, '$$$1:$$$2')
				.replace(/^(\d+):(\d+)$/, '$$$1:$$$2')}`
		: reference;
}
export async function namesPanel(grid: Grid): Promise<void> {
	const { names, tables } = await ask<{ names: DefinedName[]; tables: NamedTable[] }>('allNames');
	grid.side.open(
		'names',
		t('sheet.names'),
		[
			actionRow(actionButton(t('sheet.newName'), () => editName(grid))),
			!names.length && !tables.length && el('div', { class: 'quiet-text' }, t('sheet.noNames')),
			...names.map(defined => nameCard(grid, defined)),
			...tables.map(table => tableCard(grid, table)),
		],
		() => grid.focus(),
	);
}

function nameCard(grid: Grid, defined: DefinedName): HTMLElement {
	return el(
		'div',
		{ class: 'card' },
		el(
			'div',
			{ class: 'one' },
			el('button', { class: 'plain', type: 'button', onclick: () => void grid.goTo(defined.text) }, defined.name),
			el('span', {}),
			tool('pen', t('sheet.editName'), () => editName(grid, defined)),
			tool(
				'trash',
				t('sheet.delete'),
				() => void grid.run({ t: 'name', do: 'remove', name: defined.name, scope: defined.scope }).then(() => namesPanel(grid)),
			),
		),
		el('div', { class: 'quiet-text' }, `=${defined.text}${defined.scope === undefined ? '' : ` · ${sheetName(grid, defined.scope)}`}`),
	);
}
function tableCard(grid: Grid, table: NamedTable): HTMLElement {
	return el(
		'div',
		{ class: 'card' },
		el(
			'div',
			{ class: 'one' },
			el(
				'button',
				{
					class: 'plain',
					type: 'button',
					onclick: () => void grid.goTo(`'${sheetName(grid, table.s)!.replace(/'/g, "''")}'!${areaName(table.area)}`),
				},
				table.name,
			),
		),
		el('div', { class: 'quiet-text' }, `${t('sheet.table')} · ${sheetName(grid, table.s)}!${areaName(table.area)}`),
	);
}
/** The panel for one name, a new one or one there is. */
function editName(grid: Grid, defined?: DefinedName): void {
	let name = defined?.name ?? '';
	let target = defined ? `=${defined.text}` : absolute(grid, areaName(grid.range));
	let scope = defined?.scope;
	grid.side.open(
		'name',
		t(defined ? 'sheet.editName' : 'sheet.newName'),
		[
			section(
				t('sheet.nameWord'),
				textField(name, typed => {
					name = typed;
				}),
			),
			section(
				t('sheet.nameTo'),
				cellsField(target, typed => {
					target = absolute(grid, typed);
				}),
			),
			!defined &&
				section(
					t('sheet.nameScope'),
					choiceField(
						[['', t('sheet.wholeBook')], ...grid.sheets.map(sheet => [String(sheet.id), sheet.name] as [string, string])],
						'',
						choice => {
							scope = choice ? +choice : undefined;
						},
					),
				),
			actionRow(
				actionButton(t('ui.cancel'), () => void namesPanel(grid), true),
				actionButton(t('ui.ok'), () =>
					setTimeout(
						() =>
							void grid.runChecked({ t: 'name', do: 'set', name, text: target, scope, was: defined?.name }).then(isDone => {
								if (isDone) {
									void namesPanel(grid);
								}
							}),
					),
				),
			),
		],
		() => grid.focus(),
	);
}
