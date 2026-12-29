import type { Edge, Look, LookPatch } from '../engine/styles';
import type { Grid } from './sheet';
import { el, t, tool, menu } from './kit';
import { checkbox, choiceField, colorField, labelled, section, textField } from './sheet-side';
import { formatMenu } from './sheet-formats';
import { setBorders, setLook } from './sheet-edits';

const FONTS = [
	'Calibri',
	'Aptos',
	'Arial',
	'Cambria',
	'Consolas',
	'Courier New',
	'Georgia',
	'Tahoma',
	'Times New Roman',
	'Verdana',
	'微軟正黑體',
	'新細明體',
	'標楷體',
	'Microsoft YaHei',
	'SimSun',
	'Yu Gothic',
	'MS Gothic',
	'Malgun Gothic',
];
/** The line the buttons of the panel give as a border. */
let borderLine: Edge = { style: 'thin' };
type Change = (changes: LookPatch) => void;
export function cellsPanel(grid: Grid): void {
	const draw = () => {
		const look = grid.activeLook;
		const change: Change = changes => {
			setLook(grid, changes);
			setTimeout(draw, 250);
		};
		grid.side.open(
			'cells',
			t('sheet.formatCells'),
			[
				numberSection(grid, look, change),
				fontSection(grid, look, change),
				alignmentSection(look, change),
				bordersSection(grid, look, draw),
				section(
					t('sheet.protection'),
					checkbox(t('sheet.lockedCells'), !look.open, isOn => change({ open: isOn ? null : true })),
					el('div', { class: 'quiet-text' }, t('sheet.lockedWhy')),
				),
			],
			() => grid.focus(),
		);
		grid.side.onSelection = draw;
	};
	draw();
}
function numberSection(grid: Grid, look: Look, change: Change): HTMLElement {
	return section(
		t('sheet.numberFormat'),
		el(
			'div',
			{ class: 'row' },
			tool('', t('sheet.numberFormat'), event => formatMenu(grid, event.currentTarget as HTMLElement), {
				text: t('sheet.pickFormat'),
				menu: true,
			}),
		),
		textField(look.fmt, typed => change({ fmt: typed.trim() || null })),
	);
}
function fontSection(grid: Grid, look: Look, change: Change): HTMLElement {
	const fontField = textField(look.font, typed => change({ font: typed.trim() || null }));
	const fontList = () =>
		menu(
			[...new Set([...grid.looks.map(look => look.font), ...FONTS])].map(font => ({
				text: font,
				on: font === look.font,
				act: () => change({ font }),
			})),
			fontField,
			() => fontField.focus(),
			t('sheet.fontName'),
		);
	return section(
		t('sheet.fontPart'),
		labelled(t('sheet.fontName'), el('div', { class: 'typed-or-taken' }, fontField, tool('', t('sheet.fontName'), fontList, { menu: true }))),
		labelled(
			t('ui.fontSize'),
			textField(String(look.size), typed => change({ size: Math.min(409, Math.max(1, Number(typed))) || null })),
		),
	);
}
function alignmentSection(look: Look, change: Change): HTMLElement {
	const alignField = (key: string, current: string, options: string[]) =>
		choiceField(
			options.map(option => [option, t(`sheet.align.${option || 'auto'}`)]),
			current,
			value => change({ [key]: value || null }),
		);
	const degrees = !look.turn ? 0 : look.turn === 255 ? 255 : look.turn > 90 ? 90 - look.turn : look.turn;
	return section(
		t('sheet.alignment'),
		labelled(t('sheet.across'), alignField('h', look.h ?? '', ['', 'left', 'center', 'right', 'justify', 'fill'])),
		labelled(t('sheet.updown'), alignField('v', look.v ?? 'bottom', ['top', 'center', 'bottom'])),
		labelled(
			t('sheet.indent'),
			textField(
				String(look.indent ?? 0),
				typed =>
					change({
						indent: Math.min(15, Math.max(0, Math.floor(Number(typed)) || 0)) || null,
						...(Number(typed) > 0 && !look.h ? { h: 'left' } : {}),
					}),
				{ type: 'number', min: 0, max: 15 },
			),
		),
		labelled(
			t('sheet.turn'),
			choiceField(
				[
					['0', '0°'],
					['45', '45°'],
					['-45', '-45°'],
					['90', '90°'],
					['-90', '-90°'],
					['255', t('sheet.stackedText')],
					...([0, 45, -45, 90, -90, 255].includes(degrees) ? [] : [[String(degrees), `${degrees}°`] as [string, string]]),
				],
				String(degrees),
				value => change({ turn: +value === 255 ? 255 : +value < 0 ? 90 - +value : +value || null }),
			),
		),
		checkbox(t('sheet.wrap'), !!look.wrap, isOn => change({ wrap: isOn || null })),
		checkbox(t('sheet.shrink'), !!look.shrink, isOn => change({ shrink: isOn || null })),
	);
}
function bordersSection(grid: Grid, look: Look, draw: () => void): HTMLElement {
	return section(
		t('sheet.borders'),
		labelled(
			t('sheet.lineStyle'),
			choiceField(
				['thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair'].map(style => [style, t(`sheet.line.${style}`)]),
				borderLine.style,
				style => {
					borderLine = { ...borderLine, style: style };
				},
			),
		),
		labelled(
			t('sheet.color'),
			colorField(borderLine.color, t('ui.automatic'), color => {
				borderLine = { style: borderLine.style, ...(color ? { color: color } : {}) };
				draw();
			}),
		),
		el(
			'div',
			{ class: 'row wraps' },
			...(['all', 'outer', 'inner', 'none'] as const).map(edge =>
				toggle(t(`sheet.border.${edge}`), false, () => setBorders(grid, edge, borderLine)),
			),
		),
		el(
			'div',
			{ class: 'row wraps' },
			...(['left', 'right', 'top', 'bottom'] as const).map(edge =>
				toggle(t(`sheet.border.${edge}`), !!look[edge], () => {
					setBorders(grid, edge, look[edge] ? undefined : borderLine);
					setTimeout(draw, 250);
				}),
			),
		),
	);
}
const toggle = (label: string, isOn: boolean, onClick: () => void): HTMLElement =>
	el('button', { class: `tool words ${isOn ? 'on' : ''}`, type: 'button', 'aria-pressed': String(isOn), onclick: onClick }, label);
