import type { Grid } from './sheet';
import { habit } from '../engine/values';
import { Item, menu, prompt, t } from './kit';
import { setLook } from './sheet-edits';

/** Money as each language writes it: the format and how it looks. */
const MONEY: Record<string, [string, string]> = {
	en: ['$#,##0.00', '$1,234.50'],
	'zh-TW': ['"NT$"#,##0', 'NT$1,235'],
	'zh-CN': ['"¥"#,##0.00', '¥1,234.50'],
	ja: ['"¥"#,##0', '¥1,235'],
	ko: ['"₩"#,##0', '₩1,235'],
	ru: ['#,##0.00" ₽"', '1,234.50 ₽'],
	es: ['#,##0.00" €"', '1,234.50 €'],
	'pt-BR': ['"R$" #,##0.00', 'R$ 1,234.50'],
};

// --- bars ---
export function formatMenu(grid: Grid, at: HTMLElement): void {
	const { lang } = grid.file;
	const isChinese = lang.startsWith('zh');
	const isTaiwan = lang === 'zh-TW';
	const { short: date } = habit(lang);
	const money = MONEY[lang] ?? MONEY.en;
	const sample = (withTime: number) =>
		date
			.replace('yyyy', '2026')
			.replace(/mm?/, digits => (digits.length > 1 ? '01' : '1'))
			.replace(/dd?/, '31') + (withTime ? ' 14:30' : '');
	const current = grid.activeLook.fmt;
	const list: [string, string, string][] = [
		['general', 'General', '1234.5'],
		['number', '#,##0.00', '1,234.50'],
		['whole', '#,##0', '1,235'],
		['money', ...money],
		['accounting', '#,##0.00;[Red](#,##0.00)', '(1,234.50)'],
		['percent', '0.00%', '12.34%'],
		['science', '0.00E+00', '1.23E+03'],
		['date', date, sample(0)],
		...(isChinese || lang === 'ja' ? [['dateLong', 'yyyy"年"m"月"d"日"', '2026年1月31日'] as [string, string, string]] : []),
		...(isTaiwan ? [['dateRoc', '[$-404]e/m/d', '115/1/31'] as [string, string, string]] : []),
		['dateIso', 'yyyy-mm-dd', '2026-01-31'],
		['time', 'h:mm', '14:30'],
		['dateTime', `${date} h:mm`, sample(1)],
		['text', '@', 'abc'],
	];
	menu(
		[
			...list.map(([name, format, example]): Item => ({
				text: t(`sheet.fmt.${name}`),
				key: example,
				on: current === format,
				act: () => setLook(grid, { fmt: format === 'General' ? null : format }),
			})),
			'-',
			{
				text: t('sheet.fmt.other'),
				act: () =>
					prompt(
						t('sheet.fmt.other'),
						current,
						at,
						typed => setLook(grid, { fmt: typed || null }),
						() => grid.editor.cellField.focus(),
					),
			},
		],
		at,
		() => grid.editor.cellField.focus(),
	);
}
export function changeDecimals(grid: Grid, change: number): void {
	const format = grid.activeLook.fmt;
	const text = grid.cell(grid.active.r, grid.active.c)?.text ?? '';
	const count = format === 'General' ? (/\.(\d+)/.exec(text)?.[1].length ?? 0) : (/0\.(0+)/.exec(format)?.[1].length ?? 0);
	const wanted = Math.max(0, Math.min(15, count + change));
	const decimals = wanted ? `.${'0'.repeat(wanted)}` : '';
	setLook(grid, {
		fmt: format === 'General' || !/0/.test(format) ? `0${decimals}` : format.replace(/0(?:\.0+)?(?=[^0.#]|$)/g, `0${decimals}`),
	});
}
