import type { Grid } from './sheet';
import { askTool, colors, command, el, keyText, menu, divider, t, tool } from './kit';
import { panelMenus } from './sheet-panels';
import { openFind } from './sheet-find';
import { changeDecimals, formatMenu } from './sheet-formats';
import { insertSum, setBrush, setLook, sort, toggleFilter } from './sheet-edits';

export function toolbar(grid: Grid): HTMLElement {
	const isFixed = grid.file.readonly;
	const edit = editButtons(grid);
	const styled = lookButtons(grid);
	const data = dataButtons(grid);
	return el(
		'div',
		{ class: 'bar', role: 'toolbar' },
		...(isFixed
			? [el('span', { class: 'quiet-text' }, t('ui.readonly'))]
			: [
					...edit,
					divider(),
					...(grid.file.overview.flat ? [] : styled),
					...data,
					...(grid.file.overview.flat ? [] : [divider(), ...panelMenus(grid)]),
				]),
		tool('find', `${t('ui.find')} (${keyText('Ctrl+F')})`, () => openFind(grid, false)),
		el('span', { class: 'gap' }),
		askTool(),
		tool('window', t('ui.ownWindow'), () => command('office.openInWindow')),
	);
}
const focusCells = (grid: Grid) => grid.editor.cellField.focus();
/** Keeps a button whose state follows the cells. */
function keepButton(grid: Grid, id: string, button: HTMLElement): HTMLElement {
	grid.buttons[id] = button;
	return button;
}
/** A button with the colour it gives as a line below its sign. */
function inkButton(grid: Grid, id: 'color' | 'fill', name: string, title: string, none: string): HTMLElement {
	const button = tool(
		name,
		title,
		() =>
			colors(
				button,
				none,
				color => setLook(grid, id === 'color' ? { color: color } : { fill: color }),
				() => focusCells(grid),
			),
		{
			class: 'color',
		},
	);
	button.append(el('span', { class: 'ink' }));
	return button;
}
function editButtons(grid: Grid): HTMLElement[] {
	return [
		tool('undo', `${t('ui.undo')} (${keyText('Ctrl+Z')})`, () => command('undo')),
		tool('redo', `${t('ui.redo')} (${keyText('Ctrl+Y')})`, () => command('redo')),
		...(grid.file.overview.flat
			? []
			: [
					keepButton(
						grid,
						'brush',
						tool('brush', t('sheet.painter'), event =>
							setBrush(grid, grid.brush && event.detail < 2 ? undefined : grid.range, event.detail > 1),
						),
					),
				]),
	];
}
/** What cells look like: font, colours, borders, alignment and the format of numbers. */
function lookButtons(grid: Grid): HTMLElement[] {
	const buttons = grid.buttons;
	const size = el(
		'select',
		{
			class: 'pick',
			title: t('ui.fontSize'),
			'aria-label': t('ui.fontSize'),
			onchange: () => setLook(grid, { size: Number(size.value) }),
		},
		...[8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72].map(points => el('option', { value: String(points) }, String(points))),
	);
	keepButton(grid, 'size', size);
	return [
		size,
		keepButton(
			grid,
			'bold',
			tool('bold', `${t('ui.bold')} (${keyText('Ctrl+B')})`, () => setLook(grid, { bold: !grid.activeLook.bold })),
		),
		keepButton(
			grid,
			'italic',
			tool('italic', `${t('ui.italic')} (${keyText('Ctrl+I')})`, () => setLook(grid, { italic: !grid.activeLook.italic })),
		),
		keepButton(
			grid,
			'underline',
			tool('underline', `${t('ui.underline')} (${keyText('Ctrl+U')})`, () =>
				setLook(grid, { underline: !grid.activeLook.underline }),
			),
		),
		keepButton(
			grid,
			'strike',
			tool('strike', t('ui.strike'), () => setLook(grid, { strike: !grid.activeLook.strike })),
		),
		keepButton(grid, 'color', inkButton(grid, 'color', 'ink', t('ui.textColor'), t('ui.automatic'))),
		keepButton(grid, 'fill', inkButton(grid, 'fill', 'fill', t('ui.fillColor'), t('ui.noFill'))),
		keepButton(
			grid,
			'borders',
			tool(
				'borders',
				t('sheet.borders'),
				() =>
					menu(
						(['all', 'outer', 'bottom', 'top', 'none'] as const).map(edge => ({
							text: t(`sheet.border.${edge}`),
							act: () => setLook(grid, {}, edge),
						})),
						buttons.borders,
						() => focusCells(grid),
					),
				{ menu: true },
			),
		),
		divider(),
		...(['left', 'center', 'right'] as const).map(side =>
			keepButton(
				grid,
				side,
				tool(side, t(`ui.${side}`), () => setLook(grid, { h: grid.activeLook.h === side ? null : side })),
			),
		),
		keepButton(
			grid,
			'wrap',
			tool('wrap', t('sheet.wrap'), () => setLook(grid, { wrap: !grid.activeLook.wrap })),
		),
		keepButton(
			grid,
			'merge',
			tool('merge', t('sheet.merge'), () => {
				const range = grid.range;
				void grid.run({ t: 'merge', s: grid.id, area: range, on: !grid.mergeAt(range.r1, range.c1) });
			}),
		),
		divider(),
		keepButton(
			grid,
			'format',
			tool('', t('sheet.numberFormat'), () => formatMenu(grid, buttons.format), { text: '123', menu: true, class: 'plain-text' }),
		),
		tool('percent', t('sheet.percent'), () => setLook(grid, { fmt: '0%' })),
		tool('more0', t('sheet.moreDecimals'), () => changeDecimals(grid, 1)),
		tool('less0', t('sheet.lessDecimals'), () => changeDecimals(grid, -1)),
		divider(),
	];
}
/** Sums, order, filter and what stays in view. */
function dataButtons(grid: Grid): HTMLElement[] {
	const buttons = grid.buttons;
	return [
		tool('sum', `${t('sheet.sum')} (${keyText('Alt+=')})`, () => void insertSum(grid)),
		tool('sortUp', t('sheet.sortUp'), () => void sort(grid, false)),
		tool('sortDown', t('sheet.sortDown'), () => void sort(grid, true)),
		keepButton(
			grid,
			'filter',
			tool('filter', `${t('sheet.filter')} (${keyText('Ctrl+Shift+L')})`, () => toggleFilter(grid)),
		),
		keepButton(
			grid,
			'freeze',
			tool(
				'freeze',
				t('sheet.freeze'),
				() =>
					menu(
						[
							{
								text: t('sheet.freezeHere'),
								act: () => void grid.run({ t: 'freeze', s: grid.id, r: grid.active.r, c: grid.active.c }),
							},
							{ text: t('sheet.freezeRow'), act: () => void grid.run({ t: 'freeze', s: grid.id, r: 1, c: 0 }) },
							{ text: t('sheet.freezeCol'), act: () => void grid.run({ t: 'freeze', s: grid.id, r: 0, c: 1 }) },
							{
								text: t('sheet.unfreeze'),
								off: !grid.view.freeze.r && !grid.view.freeze.c,
								act: () => void grid.run({ t: 'freeze', s: grid.id, r: 0, c: 0 }),
							},
						],
						buttons.freeze,
						() => focusCells(grid),
					),
				{ menu: true },
			),
		),
	];
}
export function updateToolbar(grid: Grid): void {
	const look = grid.activeLook;
	const buttons = grid.buttons;
	const setPressed = (name: string, isOn: unknown) => {
		buttons[name]?.classList.toggle('on', !!isOn);
		buttons[name]?.setAttribute('aria-pressed', String(!!isOn));
	};
	setPressed('filter', grid.view?.filter);
	setPressed('freeze', grid.view?.freeze.r || grid.view?.freeze.c);
	if (!buttons.bold || !buttons.bold.isConnected) {
		return;
	}
	setPressed('bold', look.bold);
	setPressed('italic', look.italic);
	setPressed('underline', look.underline);
	setPressed('strike', look.strike);
	setPressed('wrap', look.wrap);
	for (const side of ['left', 'center', 'right']) {
		setPressed(side, look.h === side);
	}
	setPressed('merge', grid.mergeAt(grid.active.r, grid.active.c));
	(buttons.color.lastElementChild as HTMLElement).style.background = look.color ?? 'currentColor';
	(buttons.fill.lastElementChild as HTMLElement).style.background = look.fill ?? 'transparent';
	const field = buttons.size as HTMLSelectElement;
	const size = String(look.size);
	if (![...field.options].some(option => option.value === size)) {
		field.append(el('option', { value: size }, size));
	}
	field.value = size;
}
