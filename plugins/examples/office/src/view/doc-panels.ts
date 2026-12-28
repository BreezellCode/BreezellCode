import { PAPERS } from '../engine/papers';
import { Case, ParagraphChange, changeParagraph, recase } from '../word/edit';
import { pageNumbers } from '../word/insert';
import { formatNumber, Line, ParaLook, Tab } from '../word/looks';
import { Paper, Section, sectionsOf, setSections, setup, Setup } from '../word/section';
import { nameOf } from './doc-part';
import type { Page } from './document';
import { formButton, checkRow, buttonLine, numberInput, panel, row, select, wideField } from './form';
import { el, openFloating, Item, t, tool } from './kit';

const POINTS_PER_CM = 72 / 2.54;
export const PIXELS_PER_CM = 96 / 2.54;
const toCm = (points: number): number => +(points / POINTS_PER_CM).toFixed(2);
const INCH = 72;
const MARGIN_PRESETS: [string, Setup][] = [
	['normal', { top: INCH, bottom: INCH, left: INCH, right: INCH }],
	['narrow', { top: INCH / 2, bottom: INCH / 2, left: INCH / 2, right: INCH / 2 }],
	['wide', { top: INCH, bottom: INCH, left: 2 * INCH, right: 2 * INCH }],
];
const isNear = (a: number, b: number) => Math.abs(a - b) < 1;

/** A field with its name before it. */
export const choiceRow = (
	label: string,
	options: readonly (readonly [string, string])[],
	value: string,
	onPick: (value: string) => void,
): HTMLElement => row(label, select(label, options, value, onPick));
const amount = (label: string, value: number, onChange: (value: number) => void, limits: Limits): HTMLElement =>
	row(label, numberInput(label, value, onChange, limits));
type Limits = Parameters<typeof numberInput>[3];

/** Changes the section, and shows the panel anew when other fields depend on it. */
type SetUp = (change: Setup, redraws?: boolean) => void;
/** Paper, edges, columns and where a section begins. Everything is done as it is chosen. */
export function pagePanel(page: Page, button: HTMLElement): void {
	let appliesToAll = false;
	const box = el('div');
	const close = panel(button, () => page.view.focus(), t('document.pageSetup'), box);
	const draw = () => {
		const sections = sectionsOf(page.main.state.doc);
		const index = page.sectionHere();
		const section = sections[index].at;
		const apply: SetUp = (change, redraws = true) => {
			page.editDocument(tr =>
				setSections(
					tr,
					other => appliesToAll || other === index,
					found => setup(found, change),
				),
			);
			if (redraws) {
				draw();
			}
		};
		box.replaceChildren(
			...[
				...paperRows(section.paper, apply),
				...marginRows(section.paper, apply),
				...columnRows(section, apply),
				index > 0 &&
					choiceRow(
						t('document.sectionStart'),
						(['nextPage', 'continuous', 'evenPage', 'oddPage'] as const).map(
							start => [start, t(`document.start.${start}`)] as const,
						),
						section.type,
						start => apply({ type: start as Section['type'] }),
					),
				sections.length > 1 &&
					choiceRow(
						t('document.applyTo'),
						[
							['', t('document.thisSection')],
							['all', t('document.wholeText')],
						],
						appliesToAll ? 'all' : '',
						value => {
							appliesToAll = !!value;
						},
					),
				buttonLine(formButton(t('ui.close'), () => close())),
			].filter(part => !!part),
		);
	};
	draw();
}
/** The same paper lying the other way: its margins turn with it. */
export const turned = (paper: Paper): Setup => ({
	w: paper.h,
	h: paper.w,
	top: paper.left,
	bottom: paper.right,
	left: paper.bottom,
	right: paper.top,
});
/** The size of the paper, and which way it lies. */
function paperRows(paper: Paper, apply: SetUp): HTMLElement[] {
	const isSideways = paper.w > paper.h;
	const size =
		Object.entries(PAPERS).find(
			([, [, width, height]]) => isNear(Math.min(paper.w, paper.h), width) && isNear(Math.max(paper.w, paper.h), height),
		)?.[0] ?? '';
	return [
		choiceRow(
			t('document.paper'),
			[
				...Object.entries(PAPERS).map(([id, [name]]) => [id, name] as const),
				...(size ? [] : [['', `${toCm(paper.w)} × ${toCm(paper.h)} cm`] as const]),
			],
			size,
			id => {
				const [, width, height] = PAPERS[+id];
				apply(isSideways ? { w: height, h: width } : { w: width, h: height });
			},
		),
		choiceRow(
			t('document.direction'),
			[
				['', t('document.upright')],
				['wide', t('document.sideways')],
			],
			isSideways ? 'wide' : '',
			() => apply(turned(paper)),
		),
	];
}
function marginRows(paper: Paper, apply: SetUp): HTMLElement[] {
	const preset =
		MARGIN_PRESETS.find(([, margins]) =>
			(['top', 'bottom', 'left', 'right'] as const).every(side => isNear(margins[side]!, paper[side])),
		)?.[0] ?? 'own';
	const lengthRow = (label: string, side: 'left' | 'right' | 'top' | 'bottom' | 'header' | 'footer') =>
		amount(label, toCm(paper[side]), centimeters => apply({ [side]: centimeters * POINTS_PER_CM }, false), { max: 50, step: 0.1 });
	return [
		choiceRow(
			t('document.margins'),
			[
				...MARGIN_PRESETS.map(([id]) => [id, t(`document.margins.${id}`)] as const),
				...(preset === 'own' ? [['own', t('document.margins.own')] as const] : []),
			],
			preset,
			id => apply(MARGIN_PRESETS.find(preset => preset[0] === id)![1]),
		),
		...(['top', 'bottom', 'left', 'right'] as const).map(side => lengthRow(t(`document.margin.${side}`), side)),
		el('small', {}, t('document.fromEdge')),
		...(['header', 'footer'] as const).map(kind => lengthRow(t(`document.${kind}`), kind)),
	];
}
function columnRows({ cols: columns, line }: Section, apply: SetUp): HTMLElement[] {
	return [
		el('small', {}, t('document.columnsOf')),
		amount(t('document.columnCount'), columns.length, count => apply({ cols: Math.round(count) }), { min: 1, max: 6 }),
		...(columns.length > 1
			? [
					amount(
						t('document.columnGap'),
						toCm(columns[0].gap),
						centimeters => apply({ gap: centimeters * POINTS_PER_CM }, false),
						{
							max: 20,
							step: 0.1,
						},
					),
					checkRow(t('document.columnLine'), line, isOn => apply({ line: isOn }, false)),
				]
			: []),
	];
}

const NUMBER_PLACES = ['bottom.center', 'bottom.right', 'bottom.left', 'top.center', 'top.right', 'top.left'];
const NUMBER_FORMATS = ['decimal', 'numberInDash', 'lowerRoman', 'upperRoman', 'lowerLetter', 'upperLetter'];
/** Numbers for the pages: where, how they are written, and what the first one is. */
export function numberPanel(page: Page, button: HTMLElement): void {
	const index = page.sectionHere();
	const section = sectionsOf(page.main.state.doc)[index].at;
	let place = NUMBER_PLACES[0];
	let format = section.format;
	let start = section.start;
	let withTotal = false;
	let onFirst = !section.first;
	const startField = el('input', {
		class: 'field',
		style: 'width:120px',
		type: 'number',
		min: '0',
		placeholder: t('document.goesOn'),
		value: start === undefined ? '' : String(start),
		'aria-label': t('document.startAt'),
		onchange: () => {
			start = startField.value.trim() ? Math.max(0, Math.round(+startField.value)) : undefined;
		},
	});
	const apply = () => {
		close();
		page.editDocument(tr => pageNumbers(tr, page.looks, index, place, withTotal, format, nameOf()));
		page.editDocument(tr =>
			setSections(
				tr,
				other => other === index,
				found => setup(found, { format, start: start ?? null, first: !onFirst }),
			),
		);
	};
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.pageNumberMore'),
		choiceRow(
			t('document.numberPlace'),
			NUMBER_PLACES.map(option => [option, t(`document.place.${option}`)] as const),
			place,
			picked => {
				place = picked;
			},
		),
		choiceRow(
			t('document.numberFormat'),
			NUMBER_FORMATS.map(option => [option, [1, 2, 3].map(example => formatNumber(example, option)).join(', ')] as const),
			format,
			picked => {
				format = picked;
			},
		),
		row(t('document.startAt'), startField),
		checkRow(t('document.withTotal'), withTotal, isOn => {
			withTotal = isOn;
		}),
		checkRow(t('document.onFirst'), onFirst, isOn => {
			onFirst = isOn;
		}),
		buttonLine(
			formButton(t('ui.cancel'), () => close(), true),
			formButton(t('ui.ok'), apply),
		),
	);
}

/** A colour, or none. */
export function colorRow(label: string, value: string | undefined, onPick: (color: string | null) => void): HTMLElement {
	const field = el('input', {
		type: 'color',
		class: 'hue',
		value: value ?? '#ffffff',
		'aria-label': label,
		onchange: () => onPick(field.value),
	});
	return row(
		label,
		field,
		tool('close', t('ui.noFill'), () => {
			field.value = '#ffffff';
			onPick(null);
		}),
	);
}
/** Changes the paragraphs that are selected, and shows the panel anew when other fields depend on it. */
type Shape = (change: ParagraphChange, redraws?: boolean) => void;
/** Everything about the paragraphs that are selected. What several of them differ in shows as it is in the first one. */
export function paragraphPanel(page: Page, button: HTMLElement): void {
	const box = el('div');
	const close = panel(button, () => page.view.focus(), t('document.paragraphMore'), box);
	const draw = () => {
		const look = page.looks.para(page.format.pprHere() ?? '');
		const apply: Shape = (change, redraws = false) => {
			page.format.changeParas(para => changeParagraph(para, change, page.looks));
			if (redraws) {
				draw();
			}
		};
		const tabs = look.tabs?.filter(tab => tab.kind !== 'clear') ?? [];
		const applyTabs = (next: Tab[]) => apply({ tabs: next }, true);
		box.replaceChildren(
			...indentRows(look, apply),
			...spaceRows(look, apply),
			el('small', {}, t('document.onPages')),
			checkRow(t('document.stay'), !!look.stay, isOn => apply({ stay: isOn })),
			checkRow(t('document.whole'), !!look.whole, isOn => apply({ whole: isOn })),
			checkRow(t('document.newPage'), !!look.newPage, isOn => apply({ newPage: isOn })),
			checkRow(t('document.widow'), look.widow !== false, isOn => apply({ widow: isOn })),
			el('small', {}, t('document.borderAndFill')),
			borderRow(look, apply),
			colorRow(t('document.shade'), look.back, color => apply({ back: color })),
			el('small', {}, t('document.tabs')),
			...tabs.map((_, index) => tabRow(tabs, index, applyTabs)),
			buttonLine(
				formButton(
					t('document.newTab'),
					() => applyTabs([...tabs, { at: (tabs[tabs.length - 1]?.at ?? 0) + INCH, kind: 'left' }]),
					true,
				),
				formButton(t('ui.close'), () => close()),
			),
		);
	};
	draw();
}
const FIRST_LINE_INDENT = 21;
function indentRows(look: ParaLook, apply: Shape): HTMLElement[] {
	const firstIndent = look.first ?? 0;
	const lengthRow = (label: string, value: number, onChange: (points: number) => void) =>
		amount(label, toCm(value), centimeters => onChange(centimeters * POINTS_PER_CM), { min: -20, max: 50, step: 0.1 });
	return [
		el('small', {}, t('document.indentCm')),
		lengthRow(t('document.left'), look.left ?? 0, points => apply({ left: points })),
		lengthRow(t('document.right'), look.right ?? 0, points => apply({ right: points })),
		row(
			t('document.firstLine'),
			select(
				t('document.firstLine'),
				[
					['', t('document.none')],
					['in', t('document.first.in')],
					['out', t('document.first.out')],
				],
				firstIndent > 0 ? 'in' : firstIndent < 0 ? 'out' : '',
				kind => apply({ first: kind === 'in' ? FIRST_LINE_INDENT : kind === 'out' ? -FIRST_LINE_INDENT : 0 }, true),
			),
			firstIndent !== 0 &&
				numberInput(
					t('document.firstLine'),
					toCm(Math.abs(firstIndent)),
					centimeters => apply({ first: centimeters * POINTS_PER_CM * Math.sign(firstIndent) }),
					{ max: 30, step: 0.1 },
				),
		),
	];
}
function spaceRows(look: ParaLook, apply: Shape): HTMLElement[] {
	const pointsRow = (label: string, value: number, onChange: (points: number) => void) =>
		amount(label, +value.toFixed(1), onChange, { max: 1584 });
	const lineKind = look.exact ? 'exact' : look.least ? 'least' : 'lines';
	const lineHeight = (kind: string, value: number): ParagraphChange =>
		kind === 'exact' ? { exact: value } : kind === 'least' ? { least: value } : { line: value };
	return [
		el('small', {}, t('document.spacePt')),
		pointsRow(t('document.before'), look.before ?? 0, points => apply({ before: points })),
		pointsRow(t('document.after'), look.after ?? 0, points => apply({ after: points })),
		row(
			t('document.lineHeight'),
			select(
				t('document.lineHeight'),
				['lines', 'least', 'exact'].map(kind => [kind, t(`document.line.${kind}`)] as const),
				lineKind,
				kind => apply(lineHeight(kind, kind === 'lines' ? 1 : look.exact || look.least || 16), true),
			),
			numberInput(
				t('document.lineHeight'),
				+(look.exact || look.least || (look.line ?? 1)).toFixed(2),
				value => apply(lineHeight(lineKind, value)),
				lineKind === 'lines' ? { min: 0.1, max: 20, step: 0.05 } : { min: 1, max: 1584, step: 1 },
			),
		),
		checkRow(t('document.snug'), !!look.snug, isOn => apply({ snug: isOn })),
	];
}
/** Which sides have a line; '' for a combination that cannot be chosen here. */
function bordersOf(look: ParaLook): string {
	if (!(look.top ?? look.bottom ?? look.leftLine ?? look.rightLine)) {
		return 'none';
	}
	if (!!look.top && !!look.bottom && !!look.leftLine && !!look.rightLine) {
		return 'all';
	}
	return look.top && !look.bottom ? 'top' : look.bottom && !look.top ? 'bottom' : '';
}
function borderRow(look: ParaLook, apply: Shape): HTMLElement {
	const line = look.top ?? look.bottom ?? look.leftLine ?? look.rightLine;
	const stroke: Line = { style: 'single', width: line?.width ?? 0.5, space: 1, color: line?.color };
	const borderChoices: Record<string, ParagraphChange['box']> = {
		none: null,
		all: { top: stroke, bottom: stroke, left: { ...stroke, space: 4 }, right: { ...stroke, space: 4 } },
		top: { top: stroke, bottom: null, left: null, right: null },
		bottom: { bottom: stroke, top: null, left: null, right: null },
	};
	const bordersNow = bordersOf(look);
	return choiceRow(
		t('document.border'),
		[
			...Object.keys(borderChoices).map(sides => [sides, t(`document.box.${sides}`)] as const),
			...(bordersNow ? [] : [['', t('document.margins.own')] as const]),
		],
		bordersNow,
		sides => {
			if (sides) {
				apply({ box: borderChoices[sides] });
			}
		},
	);
}
const TAB_KINDS = ['left', 'center', 'right', 'decimal'];
const TAB_LEADS = { none: '', dot: '.....', hyphen: '-----', underscore: '____' };
/** One of the tabs: where it is, how text stands at it, and what leads to it. */
function tabRow(tabs: Tab[], index: number, apply: (next: Tab[]) => void): HTMLElement {
	const tab = tabs[index];
	const change = (difference: Partial<Tab>) =>
		apply(tabs.map((other, otherIndex) => (otherIndex === index ? { ...other, ...difference } : other)));
	return row(
		'',
		numberInput(t('document.tabs'), toCm(tab.at), centimeters => change({ at: centimeters * POINTS_PER_CM }), { max: 55, step: 0.1 }),
		select(
			t('document.tabKind'),
			TAB_KINDS.map(kind => [kind, t(`document.tab.${kind}`)] as const),
			tab.kind === 'num' ? 'left' : tab.kind,
			kind => change({ kind }),
		),
		select(
			t('document.tabLead'),
			Object.entries(TAB_LEADS).map(([lead, sample]) => [lead, sample || t('document.none')] as const),
			tab.lead ?? 'none',
			lead => change({ lead: lead === 'none' ? undefined : lead }),
		),
		tool('close', t('document.takeAway'), () => apply(tabs.filter((_, otherIndex) => otherIndex !== index))),
	);
}
/** What letters can have besides what the bar shows. */
export function lettersPanel(page: Page, button: HTMLElement): void {
	const look = page.format.lookHere();
	const fontField = wideField(t('document.font'), look.font ?? look.asia ?? '');
	fontField.addEventListener('change', () => {
		if (fontField.value.trim()) {
			page.format.changeLetters({ font: fontField.value.trim() });
		}
	});
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.lettersMore'),
		row(t('document.font')),
		fontField,
		amount(t('ui.fontSize'), look.size ?? 11, size => page.format.changeLetters({ size }), { min: 1, max: 1638, step: 0.5 }),
		choiceRow(
			t('ui.underline'),
			['none', 'single', 'words', 'double', 'thick', 'dotted', 'dash', 'wave'].map(
				kind => [kind, t(`document.under.${kind}`)] as const,
			),
			look.under ?? 'none',
			kind => page.format.changeLetters({ line: kind }),
		),
		amount(t('document.letterSpace'), look.space ?? 0, points => page.format.changeLetters({ space: points }), {
			min: -20,
			max: 200,
			step: 0.1,
		}),
		amount(t('document.letterRise'), look.rise ?? 0, points => page.format.changeLetters({ rise: points }), {
			min: -200,
			max: 200,
			step: 0.5,
		}),
		checkRow(t('document.smallCaps'), !!look.small, isOn => page.format.changeLetters({ small: isOn })),
		checkRow(t('document.allCaps'), !!look.caps, isOn => page.format.changeLetters({ caps: isOn })),
		buttonLine(formButton(t('ui.close'), () => close())),
	);
}
export const caseItems = (page: Page): Item[] =>
	(['sentence', 'lower', 'upper', 'words', 'swap'] as Case[]).map(letterCase => ({
		text: t(`document.case.${letterCase}`),
		act: () => page.format.changeWords((tr, from, to) => recase(tr, from, to, letterCase, document.documentElement.lang)),
	}));

const SIGNS =
	'，。、；：？！…—～·《》「」『』【】〈〉“”‘’«»‹›§¶†‡•●○■□▲△▼▽◆◇★☆✓✗☑☐©®™°′″‰№℃℉€£¥₩₽₹¢$←→↑↓↔⇒⇔±×÷=≠≈≡≤≥<>∞√∑∏∫∂∆∇∈∉∪∩⊂⊃∀∃∧∨¬∠⊥∥αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ¹²³⁴⁵₀₁₂₃½⅓¼¾①②③④⑤⑥⑦⑧⑨⑩';
/** Signs that are not on the keyboard; the panel stays, for more than one. */
export function signPanel(page: Page, button: HTMLElement): void {
	const insert = (char: string) => page.format.insertText(char);
	openFloating(
		el(
			'div',
			{ class: 'panel signs' },
			...[...new Set(SIGNS)].map(char =>
				el(
					'button',
					{
						title: `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`,
						onmousedown: (event: Event) => event.preventDefault(),
						onclick: () => insert(char),
					},
					char,
				),
			),
		),
		button,
		() => page.view.focus(),
	);
}
