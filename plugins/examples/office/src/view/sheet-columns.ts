import type { Grid } from './sheet';
import { ask, el, t } from './kit';
import { areaName, colLetters } from './sheet-areas';
import { actionButton, actionRow, checkbox, choiceField, labelled, section, textField } from './sheet-side';
import { pieces } from '../engine/pieces';
import type { Area } from '../engine/formula';

export async function splitPanel(grid: Grid): Promise<void> {
	const area = { ...grid.range, c2: grid.range.c1 };
	const sheetId = grid.id;
	const lines = (await ask<string>('excerpt', { s: sheetId, area: { ...area, r2: Math.min(area.r2, area.r1 + 5) }, max: 1500 }))
		.split('\n')
		.slice(1)
		.map(line => line.slice(line.indexOf('\t') + 1));
	const separators = new Set([lines.some(line => line.includes(',')) ? ',' : lines.some(line => line.includes(';')) ? ';' : ' ']);
	let other = '';
	let join = false;
	let widths: number[] | undefined;
	const options = () => ({ by: [...separators].join('') + other, join, ...(widths ? { widths } : {}) });
	const draw = () =>
		grid.side.open(
			'split',
			t('sheet.split'),
			[
				el('div', { class: 'quiet-text' }, t('sheet.splitWhy', areaName(area))),
				section(
					t('sheet.splitBy'),
					...(
						[
							[',', 'comma'],
							[';', 'semicolon'],
							['\t', 'tab'],
							[' ', 'space'],
						] as const
					).map(([separator, name]) =>
						checkbox(t(`sheet.by.${name}`), !widths && separators.has(separator), isOn => {
							widths = undefined;
							if (isOn) {
								separators.add(separator);
							} else {
								separators.delete(separator);
							}
							draw();
						}),
					),
					labelled(
						t('sheet.by.other'),
						textField(
							other,
							typed => {
								other = typed;
								widths = undefined;
								draw();
							},
							{ maxLength: 3 },
						),
					),
					labelled(
						t('sheet.by.width'),
						textField(
							widths?.join(', ') ?? '',
							typed => {
								const numbers = typed
									.split(/[^\d]+/)
									.filter(Boolean)
									.map(Number)
									.sort((x, y) => x - y);
								widths = numbers.length ? numbers : undefined;
								draw();
							},
							{ placeholder: '4, 10' },
						),
					),
					checkbox(t('sheet.joinSeparators'), join, isOn => {
						join = isOn;
						draw();
					}),
				),
				section(
					t('sheet.preview'),
					el(
						'div',
						{ class: 'preview' },
						el('table', {}, ...lines.map(line => el('tr', {}, ...pieces(line, options()).map(piece => el('td', {}, piece))))),
					),
					el('div', { class: 'quiet-text' }, t('sheet.splitOver')),
				),
				actionRow(actionButton(t('ui.ok'), () => grid.runAndClose({ t: 'split', s: sheetId, area: area, ...options() }))),
			],
			() => grid.focus(),
		);
	draw();
}
/** What the columns of a list are called: by its first row, or by their letters when that is no heading. */
const columnTitles = (heads: string[], area: Area, head: boolean) => heads.map((title, i) => (head ? title : colLetters(area.c1 + i)));
export async function dedupePanel(grid: Grid): Promise<void> {
	const sheetId = grid.id;
	const found = await grid.findData();
	const heads = await ask<string[]>('heads', { s: sheetId, area: found.area });
	const chosen = new Set(heads.map((_, i) => i));
	let { head } = found;
	const draw = () =>
		grid.side.open(
			'dedupe',
			t('sheet.dedupe'),
			[
				el('div', { class: 'quiet-text' }, t('sheet.dedupeWhy', areaName(found.area))),
				checkbox(t('sheet.hasHeads'), head, isOn => {
					head = isOn;
					draw();
				}),
				section(
					t('sheet.columns'),
					...columnTitles(heads, found.area, head).map((title, i) =>
						checkbox(title, chosen.has(i), isOn => {
							if (isOn) {
								chosen.add(i);
							} else {
								chosen.delete(i);
							}
						}),
					),
				),
				actionRow(
					actionButton(t('ui.ok'), () => {
						if (chosen.size) {
							grid.runAndClose({
								t: 'dedupe',
								s: sheetId,
								area: found.area,
								cols: [...chosen].map(i => found.area.c1 + i),
								head,
							});
						}
					}),
				),
			],
			() => grid.focus(),
		);
	draw();
}

/** Sorting by several columns, one after the other. */
export async function sortPanel(grid: Grid): Promise<void> {
	const sheetId = grid.id;
	const found = await grid.findData();
	const heads = await ask<string[]>('heads', { s: sheetId, area: found.area });
	const keys: { c: number; down: boolean }[] = [{ c: Math.max(found.area.c1, grid.active.c), down: false }];
	let { head } = found;
	const draw = () => {
		const names = columnTitles(heads, found.area, head).map((title, i): [string, string] => [String(found.area.c1 + i), title]);
		grid.side.open(
			'sort',
			t('sheet.sortBy'),
			[
				el('div', { class: 'quiet-text' }, areaName(found.area)),
				checkbox(t('sheet.hasHeads'), head, isOn => {
					head = isOn;
					draw();
				}),
				...[...keys, undefined].slice(0, 4).map((key, i) =>
					section(
						t(i ? 'sheet.thenBy' : 'sheet.firstBy'),
						el(
							'div',
							{ class: 'pair' },
							choiceField(
								[...(i ? [['', t('sheet.none')] as [string, string]] : []), ...names],
								key ? String(key.c) : '',
								col => {
									if (!col) {
										keys.splice(i);
									} else {
										keys[i] = { c: +col, down: key?.down ?? false };
									}
									draw();
								},
							),
							key &&
								choiceField(
									[
										['', t('sheet.upward')],
										['d', t('sheet.downward')],
									],
									key.down ? 'd' : '',
									direction => {
										keys[i] = { ...key, down: !!direction };
									},
								),
						),
					),
				),
				actionRow(actionButton(t('ui.ok'), () => grid.runAndClose({ t: 'sort', s: sheetId, area: found.area, head, keys }))),
			],
			() => grid.focus(),
		);
	};
	draw();
}
