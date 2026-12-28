import type { Area } from '../engine/formula';
import { ICON_SETS, iconOf } from '../engine/icons';
import type { NewRule, Point } from '../engine/marks';
import { BARS, LOOKS, scale, SCALES, steps, usual } from '../engine/rule-kinds';
import type { Look } from '../engine/styles';
import { ask, el, Item, menu, t, tool } from './kit';
import type { Grid } from './sheet';
import {
	actionButton,
	actionRow,
	areasField,
	cellsField,
	checkbox,
	choiceField,
	colorField,
	labelled,
	section,
	textField,
} from './sheet-side';
import { areaName } from './sheet-areas';

type Kept = NewRule & { at: number; formulas: string[] };
/** The comparisons a rule can make. */
export const COMPARISONS = [
	'greaterThan',
	'greaterThanOrEqual',
	'lessThan',
	'lessThanOrEqual',
	'equal',
	'notEqual',
	'between',
	'notBetween',
];
const WORDS = ['containsText', 'notContainsText', 'beginsWith', 'endsWith'];
const DAYS = ['yesterday', 'today', 'tomorrow', 'last7Days', 'lastWeek', 'thisWeek', 'nextWeek', 'lastMonth', 'thisMonth', 'nextMonth'];
const KINDS = [
	'cellIs',
	'text',
	'timePeriod',
	'top10',
	'aboveAverage',
	'duplicateValues',
	'uniqueValues',
	'containsBlanks',
	'notContainsBlanks',
	'containsErrors',
	'expression',
	'colorScale',
	'dataBar',
	'iconSet',
];
export const ruleName = (name: string) => t(`sheet.rule.${name}`);
const kindOf = (rule: NewRule) => (WORDS.includes(rule.type) ? 'text' : rule.type);

export function rulesMenu(grid: Grid, button: HTMLElement): void {
	const add =
		(kind: string, changes: Partial<NewRule> = {}) =>
		() =>
			void editRule(grid, undefined, { ...usual(kind, grid.areas()), ...changes });
	const clear = (areas?: Area[]) => () => void grid.run({ t: 'rule', s: grid.id, do: 'clear', areas });
	const addNow = (kind: string) => () => {
		const areas = grid.areas();
		void grid.run({ t: 'rule', s: grid.id, do: 'add', rule: usual(kind, areas) }).then(() => editRule(grid, 0, usual(kind, areas)));
	};
	menu(
		[
			{ text: ruleName('greaterThan'), act: add('cellIs') },
			{ text: ruleName('lessThan'), act: add('cellIs', { op: 'lessThan' }) },
			{ text: ruleName('between'), act: add('cellIs', { op: 'between', formulas: ['', ''] }) },
			{ text: ruleName('equal'), act: add('cellIs', { op: 'equal', formulas: [''] }) },
			{ text: ruleName('containsText'), act: add('text') },
			{ text: ruleName('timePeriod'), act: add('timePeriod') },
			{ text: ruleName('duplicateValues'), act: add('duplicateValues') },
			'-',
			{ text: ruleName('top10'), act: add('top10') },
			{ text: ruleName('bottom10'), act: add('top10', { text: 'rank=10;bottom;' }) },
			{ text: ruleName('aboveAverage'), act: add('aboveAverage') },
			'-',
			{ text: ruleName('dataBar'), icon: 'bars', act: addNow('dataBar') },
			{ text: ruleName('colorScale'), icon: 'fill', act: addNow('colorScale') },
			{ text: ruleName('iconSet'), icon: 'marker', act: addNow('iconSet') },
			{ text: ruleName('expression'), act: add('expression') },
			'-',
			{ text: t('sheet.manageRules'), act: () => void rulesPanel(grid) },
			{ text: t('sheet.clearRulesHere'), act: clear(grid.areas()) },
			{ text: t('sheet.clearRulesAll'), act: clear() },
		] as Item[],
		button,
		() => grid.focus(),
	);
}

/** What a rule does, in a line. */
function described(rule: Kept): string {
	const kind = kindOf(rule);
	const text = rule.text ?? '';
	const rank = /rank=(\d+)/.exec(text)?.[1] ?? '10';
	if (kind === 'cellIs') {
		return `${t(`sheet.rule.${rule.op}`)} ${rule.formulas.join(' – ')}`;
	}
	if (kind === 'text') {
		return `${t(`sheet.rule.${rule.type}`)} "${text}"`;
	}
	if (kind === 'timePeriod') {
		return t(`sheet.day.${text}`);
	}
	if (kind === 'top10') {
		return `${t(text.includes('bottom;') ? 'sheet.rule.lowest' : 'sheet.rule.highest')} ${rank}${text.includes('percent;') ? ' %' : ''}`;
	}
	if (kind === 'aboveAverage') {
		return t(text.includes('below;') ? 'sheet.rule.belowAverage' : 'sheet.rule.aboveAverage');
	}
	if (kind === 'expression') {
		return `=${rule.formulas[0] ?? ''}`;
	}
	return KINDS.includes(kind) ? t(`sheet.rule.${kind}`) : rule.type;
}
function sample(rule: NewRule): HTMLElement {
	const swatch = el('span', { class: 'swatch' }, rule.scale ? '' : 'Aa');
	if (rule.icons) {
		swatch.append(...[0, 1, 2].map(index => glyph(rule.icons!.set, index === 2 ? rule.scale!.length - 1 : index)));
	} else if (rule.scale) {
		swatch.style.background =
			rule.type === 'dataBar'
				? `linear-gradient(90deg, ${rule.bar}, ${rule.bar}${rule.solid ? '' : '44'})`
				: `linear-gradient(90deg, ${rule.scale.map(point => point.color).join(',')})`;
	}
	if (rule.look) {
		const look = rule.look;
		Object.assign(swatch.style, {
			background: look.fill ?? '',
			color: look.color ?? '',
			fontWeight: look.bold ? '700' : '',
			fontStyle: look.italic ? 'italic' : '',
			textDecoration: `${look.underline ? 'underline ' : ''}${look.strike ? 'line-through' : ''}`,
		});
	}
	return swatch;
}
export function glyph(set: string, index: number): SVGSVGElement {
	const SVG = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(SVG, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', '15');
	svg.setAttribute('height', '15');
	for (const stroke of iconOf(set, index)) {
		const path = document.createElementNS(SVG, 'path');
		path.setAttribute('d', stroke.d);
		path.setAttribute('fill', stroke.fill ?? 'none');
		if (stroke.line) {
			path.setAttribute('stroke', stroke.line);
			path.setAttribute('stroke-width', String(stroke.w ?? 1));
		}
		svg.append(path);
	}
	return svg;
}

export async function rulesPanel(grid: Grid): Promise<void> {
	const sheetId = grid.id;
	const rules = await ask<Kept[]>('rules', { s: sheetId });
	const change = (action: object) => void grid.run({ t: 'rule', s: sheetId, ...action } as never).then(() => rulesPanel(grid));
	grid.side.open(
		'rules',
		t('sheet.condFormat'),
		[
			actionRow(actionButton(t('sheet.newRule'), () => void editRule(grid, undefined, usual('cellIs', grid.areas())))),
			!rules.length && el('div', { class: 'quiet-text' }, t('sheet.noRules')),
			...rules.map((rule, index) =>
				el(
					'div',
					{ class: 'card' },
					el(
						'div',
						{ class: 'one' },
						sample(rule),
						el('span', { title: described(rule) }, described(rule)),
						tool('up', t('sheet.sooner'), () => change({ do: 'move', at: rule.at, to: rule.at - 1 }), {
							class: index ? '' : 'off',
						}),
						tool('pen', t('sheet.editRule'), () => void editRule(grid, rule.at, rule)),
						tool('trash', t('sheet.delete'), () => change({ do: 'remove', at: rule.at })),
					),
					el('div', { class: 'quiet-text' }, rule.areas.map(areaName).join(' ')),
				),
			),
		],
		() => grid.focus(),
	);
}
/** Makes or changes one rule. */
async function editRule(grid: Grid, index: number | undefined, rule: NewRule): Promise<void> {
	new RuleEditor(grid, index, rule).draw();
}
/** The panel for one rule: a draft that every field changes. */
class RuleEditor {
	private readonly sheetId: number;
	private draft: NewRule;
	constructor(
		private readonly grid: Grid,
		private readonly ruleIndex: number | undefined,
		rule: NewRule,
	) {
		this.sheetId = grid.id;
		this.draft = { ...rule, formulas: [...(rule.formulas ?? [])] };
	}
	draw(): void {
		const kind = kindOf(this.draft);
		this.grid.side.open(
			'rule',
			t(this.ruleIndex === undefined ? 'sheet.newRule' : 'sheet.editRule'),
			[
				labelled(
					t('sheet.appliesTo'),
					areasField(this.grid, this.draft.areas, areas => {
						this.set({ areas }, false);
					}),
				),
				section(
					t('sheet.ruleWhen'),
					choiceField(
						KINDS.map(name => [name, ruleName(name === 'cellIs' ? 'value' : name)]),
						kind,
						kindName => {
							this.draft = usual(kindName, this.draft.areas);
							this.draw();
						},
					),
					...this.kindFields(),
				),
				!this.draft.scale && this.lookSection(),
				checkbox(t('sheet.stopIfTrue'), !!this.draft.stop, isOn => this.set({ stop: isOn || undefined }, false)),
				actionRow(
					actionButton(t('ui.cancel'), () => void rulesPanel(this.grid), true),
					actionButton(t('ui.ok'), () => this.save()),
				),
			],
			() => this.grid.focus(),
		);
	}
	/** Puts the rule into the sheet; its empty looks are left out. */
	private save(): void {
		const rule = {
			...this.draft,
			look: this.draft.look && Object.fromEntries(Object.entries(this.draft.look).filter(([, value]) => value !== undefined)),
		};
		void this.grid
			.runChecked({
				t: 'rule',
				s: this.sheetId,
				...(this.ruleIndex === undefined ? { do: 'add', rule } : { do: 'set', at: this.ruleIndex, rule }),
			})
			.then(isDone => {
				if (isDone) {
					void rulesPanel(this.grid);
				}
			});
	}
	private set(changes: Partial<NewRule>, redraw = true): void {
		this.draft = { ...this.draft, ...changes };
		if (redraw) {
			this.draw();
		}
	}
	private rankOf(): string {
		return /rank=(\d+)/.exec(this.draft.text ?? '')?.[1] ?? '10';
	}
	/** Rules for the first or last values keep their three choices in one text. */
	private setTop(changes: { rank?: string; percent?: boolean; bottom?: boolean }): void {
		this.set(
			{
				text: `rank=${changes.rank ?? this.rankOf()};${(changes.percent ?? this.draft.text?.includes('percent;')) ? 'percent;' : ''}${(changes.bottom ?? this.draft.text?.includes('bottom;')) ? 'bottom;' : ''}`,
			},
			false,
		);
	}
	private setLook(changes: Partial<Look>): void {
		this.set({ look: { ...this.draft.look, ...changes } });
	}
	/** What each kind of rule asks for. */
	private kindFields(): (Node | false | undefined)[] {
		const kind = kindOf(this.draft);
		const formulaField = (index: number) =>
			cellsField(
				this.draft.formulas?.[index] ?? '',
				typed => this.set({ formulas: Object.assign([...(this.draft.formulas ?? [])], { [index]: typed }) }, false),
				{},
				true,
			);
		switch (kind) {
			case 'cellIs':
				return [
					choiceField(
						COMPARISONS.map(op => [op, ruleName(op)]),
						this.draft.op ?? 'greaterThan',
						op =>
							this.set({
								op: op,
								formulas: /etween/.test(op)
									? [this.draft.formulas?.[0] ?? '', this.draft.formulas?.[1] ?? '']
									: [this.draft.formulas?.[0] ?? ''],
							}),
					),
					formulaField(0),
					/etween/.test(this.draft.op ?? '') && formulaField(1),
				];
			case 'text':
				return [
					choiceField(
						WORDS.map(name => [name, ruleName(name)]),
						this.draft.type,
						type => this.set({ type }),
					),
					textField(this.draft.text ?? '', typed => this.set({ text: typed }, false)),
				];
			case 'timePeriod':
				return [
					choiceField(
						DAYS.map(day => [day, t(`sheet.day.${day}`)]),
						this.draft.text ?? 'today',
						day => this.set({ text: day }, false),
					),
				];
			case 'top10':
				return [
					choiceField(
						[
							['', ruleName('highest')],
							['b', ruleName('lowest')],
						],
						this.draft.text?.includes('bottom;') ? 'b' : '',
						end => this.setTop({ bottom: !!end }),
					),
					textField(this.rankOf(), typed =>
						this.setTop({ rank: String(Math.min(1000, Math.max(1, Math.floor(Number(typed)) || 10))) }),
					),
					checkbox(t('sheet.percentOf'), !!this.draft.text?.includes('percent;'), isOn => this.setTop({ percent: isOn })),
				];
			case 'aboveAverage':
				return [
					choiceField(
						[
							['', ruleName('aboveAverage')],
							['below;', ruleName('belowAverage')],
						],
						this.draft.text?.includes('below;') ? 'below;' : '',
						side => this.set({ text: side || undefined }, false),
					),
				];
			case 'expression':
				return [formulaField(0), el('div', { class: 'quiet-text' }, t('sheet.ruleFormula'))];
			case 'colorScale':
				return this.colorScaleFields();
			case 'dataBar':
				return this.dataBarFields();
			case 'iconSet':
				return this.iconSetFields();
		}
		return [];
	}
	private colorScaleFields(): (Node | false | undefined)[] {
		return [
			el(
				'div',
				{ class: 'swatches' },
				...SCALES.map(palette => {
					const button = el('button', {
						class: 'swatch',
						type: 'button',
						'aria-label': t('sheet.rule.colorScale'),
						onclick: () => this.set({ scale: scale(palette) }),
					});
					button.style.background = `linear-gradient(90deg, ${palette.join(',')})`;
					return button;
				}),
			),
			...this.pointRows(0),
		];
	}
	private dataBarFields(): (Node | false | undefined)[] {
		return [
			el(
				'div',
				{ class: 'swatches' },
				...BARS.map(color => {
					const button = el('button', {
						class: `swatch ${this.draft.bar === color ? 'on' : ''}`,
						type: 'button',
						'aria-label': t('sheet.color'),
						onclick: () => this.set({ bar: color }),
					});
					button.style.background = `linear-gradient(90deg, ${color}, ${color}44)`;
					return button;
				}),
				colorField(this.draft.bar, t('ui.cancel'), color => {
					if (color) {
						this.set({ bar: color });
					}
				}),
			),
			checkbox(t('sheet.solidBar'), !!this.draft.solid, isOn => this.set({ solid: isOn || undefined }, false)),
			...this.pointRows(0),
		];
	}
	private iconSetFields(): (Node | false | undefined)[] {
		return [
			el(
				'div',
				{ class: 'swatches icons' },
				...ICON_SETS.filter(name => !/^3Stars|^3Triangles|^5Boxes/.test(name)).map(iconSet =>
					el(
						'button',
						{
							class: `swatch ${this.draft.icons!.set === iconSet ? 'on' : ''}`,
							type: 'button',
							'aria-label': iconSet,
							onclick: () =>
								this.set({
									icons: { ...this.draft.icons!, set: iconSet },
									scale: +iconSet[0] === this.draft.scale!.length ? this.draft.scale : steps(+iconSet[0]),
								}),
						},
						...Array.from({ length: +iconSet[0] }, (_, index) => glyph(iconSet, +iconSet[0] - 1 - index)),
					),
				),
			),
			checkbox(t('sheet.iconsBack'), !!this.draft.icons!.back, isOn => this.set({ icons: { ...this.draft.icons!, back: isOn } })),
			checkbox(t('sheet.iconsOnly'), !!this.draft.icons!.bare, isOn =>
				this.set({ icons: { ...this.draft.icons!, bare: isOn } }, false),
			),
			...this.pointRows(1),
		];
	}
	/** The points of a scale, a bar or a set of signs, each with its kind and value. */
	private pointRows(from: number): HTMLElement[] {
		return this.draft.scale!.slice(from).map((point, offset) => {
			const index = offset + from;
			const setPoint = (changes: Partial<Point>) =>
				this.set({
					scale: this.draft.scale!.map((other, otherIndex) => (otherIndex === index ? { ...other, ...changes } : other)),
				});
			const kinds = this.draft.icons
				? ['percent', 'num', 'percentile', 'formula']
				: ['min', 'max', 'num', 'percent', 'percentile', 'formula'];
			return el(
				'div',
				{ class: 'one' },
				this.draft.icons
					? glyph(this.draft.icons.set, this.draft.icons.back ? this.draft.scale!.length - 1 - index : index)
					: this.draft.type === 'colorScale' &&
							colorField(point.color, t('ui.cancel'), color => {
								if (color) {
									setPoint({ color });
								}
							}),
				choiceField(
					kinds.map(kind => [kind, t(`sheet.point.${kind}`)]),
					point.type,
					type => setPoint({ type: type, val: /^(min|max)$/.test(type) ? '' : point.val || '50' }),
				),
				!/^(min|max)$/.test(point.type) && textField(point.val, value => setPoint({ val: value })),
			);
		});
	}
	private lookSection(): HTMLElement {
		return section(
			t('sheet.ruleLook'),
			el(
				'div',
				{ class: 'swatches' },
				...LOOKS.map(look => {
					const swatch = sample({ areas: [], type: '', look });
					const button = el(
						'button',
						{
							class: `bare ${JSON.stringify(look) === JSON.stringify(this.draft.look) ? 'on' : ''}`,
							type: 'button',
							'aria-label': t('sheet.ruleLook'),
							onclick: () => this.set({ look }),
						},
						swatch,
					);
					return button;
				}),
			),
			labelled(
				t('ui.fillColor'),
				colorField(this.draft.look?.fill, t('ui.noFill'), color => this.setLook({ fill: color ?? undefined })),
			),
			labelled(
				t('ui.textColor'),
				colorField(this.draft.look?.color, t('ui.automatic'), color => this.setLook({ color: color ?? undefined })),
			),
			el(
				'div',
				{ class: 'row' },
				...(['bold', 'italic', 'underline', 'strike'] as const).map(style =>
					tool(style, t(`ui.${style}`), () => this.setLook({ [style]: this.draft.look?.[style] ? undefined : true }), {
						class: this.draft.look?.[style] ? 'on' : '',
					}),
				),
				sample(this.draft),
			),
		);
	}
}
