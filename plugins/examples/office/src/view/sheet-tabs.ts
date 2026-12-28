import type { Grid } from './sheet';
import { colors, el, Item, menu, prompt, t } from './kit';
import { followMouse } from './drag';
import type { Sheet } from './sheet-data';
import { onPhone } from './touch';

export function drawTabs(grid: Grid): void {
	grid.tabs.replaceChildren(
		...grid.sheets
			.filter(sheet => sheet.state === 'visible')
			.map(sheet => {
				const button = el(
					'button',
					{
						class: `tab ${sheet.id === grid.id ? 'on' : ''}`,
						role: 'tab',
						'aria-selected': String(sheet.id === grid.id),
						title: sheet.name,
						style: sheet.tab ? `--tab:${sheet.tab}` : undefined,
						onmousedown: (event: MouseEvent) => {
							event.preventDefault();
							dragTab(grid, event, sheet.id);
						},
						onclick: (event: MouseEvent) => {
							if (onPhone() && sheet.id === grid.id && !grid.editor.edit) {
								openTabMenu(grid, sheet, button, rename, event);
							} else {
								openTab(grid, sheet.id);
							}
						},
						ondblclick: () => rename(),
						oncontextmenu: (event: MouseEvent) => {
							event.preventDefault();
							openTabMenu(grid, sheet, button, rename, event);
						},
					},
					sheet.name,
				);
				const rename = () => renameSheet(grid, sheet, button);
				return button;
			}),
	);
	(grid.tabs.querySelector('.on') as HTMLElement | null)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	if (grid.sheets.find(sheet => sheet.id === grid.id)?.other) {
		grid.notes.show('other', t('sheet.chartSheet'), []);
	} else {
		grid.notes.hide('other');
	}
}
function openTab(grid: Grid, id: number): void {
	if (id === grid.id) {
		return;
	}
	if (grid.editor.edit && !grid.editor.isPointing()) {
		void grid.editor.commit().then(() => grid.show(id));
	} else {
		void grid.show(id).then(() => {
			if (grid.editor.edit) {
				grid.editor.edit.bar = true;
				grid.editor.formulaField.value = grid.editor.cellField.value || grid.editor.formulaField.value;
				const value = grid.editor.formulaField.value;
				grid.editor.formulaField.focus();
				grid.editor.formulaField.setSelectionRange(value.length, value.length);
			}
		});
	}
}
function openTabMenu(grid: Grid, sheet: Sheet, button: HTMLElement, rename: () => void, event: MouseEvent): void {
	const sheets = grid.sheets;
	const index = sheets.indexOf(sheet);
	const isFixed = grid.file.readonly;
	const hidden = sheets.filter(other => other.state !== 'visible');
	menu(
		[
			{ text: t('sheet.rename'), off: isFixed, act: rename },
			{
				text: t('sheet.tabColor'),
				off: isFixed || sheet.other,
				act: () =>
					colors(
						button,
						t('sheet.noColor'),
						color => void grid.run({ t: 'tab', s: sheet.id, color: color }),
						() => grid.focus(),
					),
			},
			{
				text: t('sheet.duplicate'),
				off: isFixed || sheet.other,
				act: () => void grid.run({ t: 'sheet', do: 'copy', s: sheet.id }),
			},
			{
				text: t('sheet.moveLeft'),
				off: isFixed || index === 0,
				act: () => void grid.run({ t: 'sheet', do: 'move', s: sheet.id, at: index - 1 }),
			},
			{
				text: t('sheet.moveRight'),
				off: isFixed || index === sheets.length - 1,
				act: () => void grid.run({ t: 'sheet', do: 'move', s: sheet.id, at: index + 1 }),
			},
			'-',
			{
				text: t('sheet.hide'),
				off: isFixed || sheets.length - hidden.length < 2,
				act: () => void grid.run({ t: 'sheet', do: 'hide', s: sheet.id }),
			},
			...hidden.map((other): Item => ({
				text: t('sheet.show', other.name),
				off: isFixed,
				act: () => void grid.run({ t: 'sheet', do: 'show', s: other.id }),
			})),
			'-',
			{
				text: t('sheet.removeSheet'),
				icon: 'trash',
				off: isFixed || sheets.length - hidden.length < 2,
				act: () => void grid.run({ t: 'sheet', do: 'remove', s: sheet.id }),
			},
		],
		{ x: event.clientX, y: event.clientY },
		() => grid.editor.cellField.focus(),
	);
}
function renameSheet(grid: Grid, sheet: Sheet, button: HTMLElement): void {
	prompt(
		t('sheet.rename'),
		sheet.name,
		button,
		typed => {
			if (typed.trim() && typed !== sheet.name) {
				void grid.run({ t: 'sheet', do: 'rename', s: sheet.id, name: typed });
			}
		},
		() => grid.editor.cellField.focus(),
	);
}
/** A tab is taken to another place in the row. */
function dragTab(grid: Grid, event: MouseEvent, id: number): void {
	if (event.button || grid.isReadonly) {
		return;
	}
	const from = event.clientX;
	const tabs = [...grid.tabs.children] as HTMLElement[];
	const dragged = tabs.find(tab => tab.classList.contains('tab') && tab.title === grid.sheets.find(sheet => sheet.id === id)!.name);
	let target: HTMLElement | undefined;
	let after = false;
	followMouse(
		move => {
			if (Math.abs(move.clientX - from) < 8 && !target) {
				return;
			}
			target =
				tabs.find(tab => {
					const box = tab.getBoundingClientRect();
					return move.clientX >= box.left && move.clientX < box.right;
				}) ?? target;
			if (target) {
				const box = target.getBoundingClientRect();
				after = move.clientX > box.left + box.width / 2;
			}
			for (const tab of tabs) {
				tab.classList.toggle('before', tab === target && !after);
				tab.classList.toggle('after', tab === target && after);
			}
		},
		() => {
			tabs.forEach(tab => tab.classList.remove('before', 'after'));
			if (!target || target === dragged) {
				return;
			}
			const visibleSheets = grid.sheets.filter(sheet => sheet.state === 'visible');
			const others = grid.sheets.filter(sheet => sheet.id !== id);
			const nextSheet = visibleSheets[tabs.indexOf(target)];
			const index = others.findIndex(sheet => sheet.id === nextSheet.id) + (after ? 1 : 0);
			if (index >= 0) {
				void grid.run({ t: 'sheet', do: 'move', s: id, at: index });
			}
		},
	);
}
