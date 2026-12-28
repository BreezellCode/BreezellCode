import type { Grid } from './sheet';
import { isInside, MAX_COLS, MAX_ROWS } from './sheet-areas';
import { askItems, Item, keyText, menu, prompt, t, tell } from './kit';
import { copy, pasteClipboard, pasteMenu } from './sheet-clipboard';
import { HAS_LIST } from './sheet-data';
import { openPanel } from './sheet-panels';
import { openList } from './sheet-list';
import { clear, insertOrDelete, sort } from './sheet-edits';

export function contextMenu(grid: Grid, at: { x: number; y: number }, head?: string): void {
	const range = grid.range;
	const isCols = head === 'c' || (range.r1 === 0 && range.r2 >= MAX_ROWS - 1);
	const isRows = head === 'r' || (range.c1 === 0 && range.c2 >= MAX_COLS - 1);
	const count = isCols ? range.c2 - range.c1 + 1 : range.r2 - range.r1 + 1;
	const isFixed = grid.file.readonly;
	const hide = (hidden: boolean) =>
		void grid.run({
			t: 'size',
			s: grid.id,
			axis: isCols ? 'c' : 'r',
			from: Math.max(0, (isCols ? range.c1 : range.r1) - (hidden ? 0 : 1)),
			to: (isCols ? range.c2 : range.r2) + (hidden ? 0 : 1),
			hidden,
		});
	const rowItems: Item[] = [
		{ text: t('sheet.insertRows', count), icon: 'rows', off: isFixed, act: () => insertOrDelete(grid, true, 'r') },
		{ text: t('sheet.deleteRows', count), off: isFixed, act: () => insertOrDelete(grid, false, 'r') },
	];
	const colCount = range.c2 - range.c1 + 1;
	const colItems: Item[] = [
		{ text: t('sheet.insertCols', colCount), icon: 'table', off: isFixed, act: () => insertOrDelete(grid, true, 'c') },
		{ text: t('sheet.deleteCols', colCount), off: isFixed, act: () => insertOrDelete(grid, false, 'c') },
	];
	menu(
		[
			...askItems(),
			'-',
			{ text: t('ui.cut'), icon: 'cut', key: keyText('Ctrl+X'), off: isFixed, act: () => void copy(grid, true) },
			{ text: t('ui.copy'), icon: 'copy', key: keyText('Ctrl+C'), act: () => void copy(grid, false) },
			{ text: t('ui.paste'), icon: 'paste', key: keyText('Ctrl+V'), off: isFixed, act: () => void pasteClipboard(grid) },
			{ text: t('sheet.pasteSpecial'), off: isFixed, act: () => pasteMenu(grid, at) },
			'-',
			...(grid.fingers && !isCols && !isRows ? fingerItems(grid) : []),
			...(isCols ? colItems : isRows ? rowItems : [...rowItems, ...colItems]),
			...(isCols || isRows
				? [
						'-' as const,
						{ text: t('sheet.hide'), icon: 'hide', off: isFixed, act: () => hide(true) },
						{ text: t('sheet.unhide'), off: isFixed, act: () => hide(false) },
						{
							text: t(isCols ? 'sheet.width' : 'sheet.height'),
							off: isFixed,
							act: () =>
								prompt(
									t(isCols ? 'sheet.width' : 'sheet.height'),
									String(Math.round(isCols ? grid.cols.size(range.c1) : grid.rows.size(range.r1))),
									at,
									typed => {
										const size = Number(typed);
										if (size >= 0 && size < 2000) {
											void grid.run({
												t: 'size',
												s: grid.id,
												axis: isCols ? 'c' : 'r',
												from: isCols ? range.c1 : range.r1,
												to: isCols ? range.c2 : range.r2,
												px: size,
												hidden: false,
											});
										}
									},
									() => grid.editor.cellField.focus(),
								),
						},
					]
				: []),
			'-',
			{ text: t('sheet.clearValues'), icon: 'trash', key: 'Del', off: isFixed, act: () => clear(grid) },
			{ text: t('sheet.clearFormats'), icon: 'clear', off: isFixed, act: () => clear(grid, 'formats') },
			'-',
			{ text: t('sheet.sortUp'), icon: 'sortUp', off: isFixed, act: () => void sort(grid, false) },
			{ text: t('sheet.sortDown'), icon: 'sortDown', off: isFixed, act: () => void sort(grid, true) },
			...(grid.file.overview.flat || isFixed ? [] : cellItems(grid)),
		],
		at,
		() => grid.editor.cellField.focus(),
	);
}
/** What a mouse drags and a key does where there is a keyboard. */
const fingerItems = (grid: Grid): Item[] => [
	{ text: t('sheet.fillByDragging'), icon: 'fillDown', off: grid.isReadonly, act: () => grid.fingers!.setFills(true) },
	{ text: t('sheet.selectTable'), icon: 'table', act: () => void grid.selectRegion() },
	'-',
];
export function openLink(grid: Grid, link: string): void {
	if (link.startsWith('#')) {
		void grid.goTo(link.slice(1));
	} else {
		tell('open', link);
	}
}
/** What the menu of a cell offers for what is on it. */
export function cellItems(grid: Grid): Item[] {
	const info = grid.info;
	const { r, c } = grid.active;
	const hasList = (grid.cell(r, c)?.flags ?? 0) & HAS_LIST;
	return [
		'-',
		...(info?.link
			? [
					{ text: t('sheet.openLink'), icon: 'link', act: () => openLink(grid, info.link!) },
					{ text: t('sheet.editLink'), act: () => openPanel(grid, 'link') },
				]
			: [{ text: t('sheet.link'), icon: 'link', key: keyText('Ctrl+K'), act: () => openPanel(grid, 'link') }]),
		{ text: t(info?.note ? 'sheet.editNote' : 'sheet.note'), icon: 'comment', key: 'Shift+F2', act: () => openPanel(grid, 'note') },
		...(info?.note ? [{ text: t('sheet.deleteNote'), act: () => void grid.run({ t: 'note', s: grid.id, r, c, text: null }) }] : []),
		...(hasList ? [{ text: t('sheet.chooseFromList'), icon: 'list', key: keyText('Alt+Down'), act: () => void openList(grid) }] : []),
		...(info?.digest !== undefined
			? [
					{ text: t('sheet.refresh'), act: () => void grid.run({ t: 'digest', s: grid.id, id: info.digest! }) },
					{ text: t('sheet.summary'), act: () => openPanel(grid, 'summary') },
				]
			: []),
		...(grid.view.tables.some(table => isInside(table.area, r, c))
			? [{ text: t('sheet.table'), icon: 'table', act: () => openPanel(grid, 'table') }]
			: []),
		'-',
		{ text: t('sheet.formatCells'), key: keyText('Ctrl+1'), act: () => openPanel(grid, 'cells') },
	];
}
