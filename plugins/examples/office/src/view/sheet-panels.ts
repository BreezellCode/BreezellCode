import { icons, Item, menu, onPrint, t, tool } from './kit';
import type { Grid } from './sheet';
import { functionsPanel } from './sheet-functions';
import { pagePanel, printMenu, printOut } from './sheet-page';
import { rulesMenu } from './sheet-rules';
import { CHART_KINDS } from './sheet-chart-kinds';
import { cellsPanel } from './sheet-cells';
import { linkPanel, notePanel } from './sheet-links';
import { tablePanel } from './sheet-tables';
import { namesPanel } from './sheet-names';
import { dedupePanel, sortPanel, splitPanel } from './sheet-columns';
import { summaryPanel } from './sheet-summary';
import { guardPanel } from './sheet-guard';
import { validPanel } from './sheet-validity';
import { group } from './sheet-edits';

icons({
	dedupe: 'M2.500 3h11v3.500h-11zM2.500 10h5v3h-5M10 9.500l3.500 3.500M13.500 9.500 10 13',
	tag: 'M2.500 2.500h5l6 6-5 5-6-6zM5.200 5.200h.01',
});
const PANELS: Record<string, (grid: Grid) => void> = {
	cells: cellsPanel,
	link: linkPanel,
	note: notePanel,
	table: tablePanel,
	names: grid => void namesPanel(grid),
	valid: grid => void validPanel(grid),
	split: grid => void splitPanel(grid),
	dedupe: grid => void dedupePanel(grid),
	sort: grid => void sortPanel(grid),
	summary: grid => void summaryPanel(grid),
	functions: functionsPanel,
	page: grid => void pagePanel(grid),
	guard: guardPanel,
};
/** Opens one of the panels beside the cells. */
export function openPanel(grid: Grid, what: string): void {
	if (!grid.isReadonly) {
		PANELS[what](grid);
	}
}

/** The menus of the bar for what is not used at every step. */
export function panelMenus(grid: Grid): HTMLElement[] {
	const focusGrid = () => grid.focus();
	const opener = (what: string) => () => openPanel(grid, what);
	const dropDown = (name: string, title: string, items: () => Item[], showTitle = true) => {
		const button = tool(name, title, () => menu(items(), button, focusGrid), { text: showTitle ? title : undefined, menu: true });
		return button;
	};
	const rules = tool('marker', t('sheet.condFormat'), () => rulesMenu(grid, rules), { menu: true });
	const insert = dropDown('plus', t('sheet.insert'), () => [
		...CHART_KINDS.map(group => ({
			text: t(`sheet.way.${group.id}`),
			icon: group.id,
			act: () => void grid.things.addChart(group.ways[0].way),
		})),
		'-',
		{ text: t('sheet.picture'), icon: 'picture', act: () => void grid.things.pickPicture() },
		{ text: t('sheet.table'), icon: 'table', key: 'Ctrl+T', act: opener('table') },
		{ text: t('sheet.summary'), icon: 'rows', act: opener('summary') },
		'-',
		{ text: t('sheet.link'), icon: 'link', key: 'Ctrl+K', act: opener('link') },
		{ text: t('sheet.note'), icon: 'comment', key: 'Shift+F2', act: opener('note') },
		{ text: t('sheet.function'), icon: 'sum', key: 'Shift+F3', act: opener('functions') },
	]);
	const data = dropDown('table', t('sheet.data'), () => [
		{ text: t('sheet.sortBy'), icon: 'sortUp', act: opener('sort') },
		{ text: t('sheet.validation'), icon: 'list', act: opener('valid') },
		{ text: t('sheet.split'), icon: 'split', act: opener('split') },
		{ text: t('sheet.dedupe'), icon: 'dedupe', act: opener('dedupe') },
		{ text: t('sheet.names'), icon: 'tag', act: opener('names') },
		'-',
		{ text: t('sheet.group'), icon: 'indent', key: 'Alt+Shift+→', act: () => group(grid, 1) },
		{ text: t('sheet.ungroup'), icon: 'outdent', key: 'Alt+Shift+←', act: () => group(grid, -1) },
	]);
	const view = dropDown(
		'page',
		t('sheet.page'),
		() => {
			const view = grid.view;
			const active = grid.active;
			const isFirstCell = !active.r && !active.c;
			const hasBreaks = !!view.breaks && (view.breaks.rows.length > 0 || view.breaks.cols.length > 0);
			return [
				{ text: t('sheet.pageSetup'), icon: 'page', act: opener('page') },
				{
					text: t('sheet.breakHere'),
					off: isFirstCell,
					act: () =>
						void grid.run({
							t: 'page',
							s: grid.id,
							set: {
								rows: [...new Set([...(view.breaks?.rows ?? []), ...(active.r ? [active.r] : [])])],
								cols: [
									...new Set([
										...(view.breaks?.cols ?? []),
										...(active.c && active.c !== grid.view.freeze.c ? [active.c] : []),
									]),
								],
							},
						}),
				},
				{
					text: t('sheet.noBreaks'),
					off: !hasBreaks,
					act: () => void grid.run({ t: 'page', s: grid.id, set: { rows: [], cols: [] } }),
				},
				'-',
				{ text: t('sheet.gridlines'), on: !view.bare, act: () => void grid.run({ t: 'lines', s: grid.id, on: !!view.bare }) },
				'-',
				view.guard ? { text: t('sheet.unprotect'), act: opener('guard') } : { text: t('sheet.protect'), act: opener('guard') },
			];
		},
		false,
	);
	view.title = t('sheet.page');
	const printButton = (grid.buttons.print = tool('print', t('sheet.print'), () => menu(printMenu(grid), printButton, focusGrid), {
		menu: true,
	}));
	onPrint(() => printOut(grid, 'sheet', false));
	return [rules, insert, data, view, printButton];
}
