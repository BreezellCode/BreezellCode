import type { Item } from '../slides/deck';
import type { SlideOp } from '../slides/edit';
import type { GraphInfo } from '../slides/graphs';
import {
	ask,
	askItems,
	askTool,
	command,
	el,
	reportProblem,
	keepTypingInField,
	icons,
	Item as Entry,
	keyText,
	menu,
	divider,
	t,
	tool, picker,
} from './kit';
import {
	altPanel,
	boxPanel,
	footPanel,
	gallery,
	linePanel,
	linkPanel,
	palette,
	sizePanel,
	tablePicker,
	themePanel,
	turnPanel,
} from './slide-panels';
import { numberInput, panel, row } from './form';
import { inkOf } from './slide-text';
import { editNumbers } from './slide-numbers';
import { clamp, View } from './slides';

icons({
	shapes: 'M2.500 2.500h7v7h-7zM11 6.600a3.600 3.600 0 1 1-4.400 4.400',
	sorter: 'M2.500 3h4.500v4h-4.500zM9 3h4.500v4H9zM2.500 9.500h4.500v3.500h-4.500zM9 9.500h4.500V13H9z',
	newslide: 'M13.500 8V3h-11v8.500H8M11.500 9.500v5M9 12h5',
	layout: 'M2.500 3h11v10h-11zM2.500 6.500h11M8 6.500V13',
	back: 'M2.500 3h11v10h-11zM2.500 9l4-6M5 13l6.500-10M9.500 13l4-6',
	theme: 'M8 2.500a5.500 5.500 0 1 0 0 11c1 0 1.500-.7 1.200-1.500-.4-1 .2-1.800 1.300-1.800H12a1.800 1.800 0 0 0 1.500-2A5.500 5.500 0 0 0 8 2.500zM5.500 8h.01M7 5.500h.01M10 5.500h.01',
	turn: 'M2.500 4.500h6v7h-6zM10.700 3.500v9M13.200 5v6',
	star: 'M8 2.500l1.600 3.600 3.900.4-2.900 2.600.8 3.900L8 11l-3.400 2 .8-3.900-2.900-2.600 3.900-.4z',
	layers: 'M5.500 5.500h5v5h-5zM2.500 6.500v-4h4M13.500 9.500v4h-4',
	crop: 'M4.500 1.500v10h10M1.500 4.500h10v10',
	group: 'M3.500 3.500h5v4h-5zM7.500 8.500h5v4h-5zM1.500 1.500h.01M14.500 1.500h.01M1.500 14.500h.01M14.500 14.500h.01',
	flip: 'M8 2v12M6 4.500v7H2zM10 4.500v7h4z',
	lineup: 'M2.500 2v12M5 4h8v3H5zM5 9.500h5v3H5z',
	shadow: 'M2.500 2.500h8v8h-8zM12.500 5v7.500H5',
	spacing: 'M7 3h7M7 8h7M7 13h7M3.500 3v10M2 4.500 3.500 3 5 4.500M2 11.500 3.500 13 5 11.500',
	boxed: 'M2.500 2.500h11v11h-11zM5 6h6M5 8.500h6M5 11h3',
	paper: 'M2.500 4h11v8h-11zM5 6.500 3.800 8 5 9.500M11 6.500 12.200 8 11 9.500',
	foot: 'M3 2.500h10v11H3zM3 10.800h10',
	section: 'M2.500 3.500h5l1 1.500h5v7.500h-11z',
	stroke: 'M3 13 13 3',
	letters: 'M2.500 12 5.500 4l3 8M3.500 9.500h4M10.500 12V6.500M10.500 9a1.600 1.500 0 1 1 0 1.500',
	addrow: 'M2.500 2.500h11v5h-11zM8 10v4M6 12h4',
	addcol: 'M2.500 2.500h5v11h-5zM12 6v4M10 8h4',
	image: 'M2.500 3h11v10h-11zM2.500 11l3-3 2.500 2.500L10.500 8l3 3M6 6h.01',
});
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 72, 88, 96];
const FONTS = [
	'Calibri',
	'Arial',
	'Times New Roman',
	'Cambria',
	'Georgia',
	'Verdana',
	'Courier New',
	'微軟正黑體',
	'新細明體',
	'標楷體',
	'微软雅黑',
	'宋体',
	'Yu Gothic',
	'맑은 고딕',
];
const SIGNS = ['•', '▪', '○', '➢', '✓', '–'];
const COUNTS: [string, string][] = [
	['arabicPeriod', '1. 2. 3.'],
	['arabicParenR', '1) 2) 3)'],
	['alphaUcPeriod', 'A. B. C.'],
	['alphaLcParenR', 'a) b) c)'],
	['romanUcPeriod', 'I. II. III.'],
	['romanLcPeriod', 'i. ii. iii.'],
	['ea1ChtPeriod', '一、二、三、'],
	['circleNumDbPlain', '① ② ③'],
];
const STYLES: [string, string][] = [
	['{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}', 'accent1'],
	['{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}', 'accent2'],
	['{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}', 'accent3'],
	['{00A15C55-8517-42AA-B614-E9B94910E393}', 'accent4'],
	['{7DF18680-E054-41AD-8BC1-D1AEF772440D}', 'accent5'],
	['{93296810-A885-4BE3-A3E7-6D5BEEA58F35}', 'accent6'],
	['{5940675A-B579-460E-94D1-54222C63F5DA}', 'grid'],
	['{2D5ABB26-0587-4C30-8999-92F81FD0307C}', 'plain'],
];
export const GRAPHS: [
	string,
	{
		kind: 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter' | 'radar';
		flat?: boolean;
		stack?: 'stacked' | 'percent';
		marks?: boolean;
	},
][] = [
	['columns', { kind: 'bar' }],
	['stacked', { kind: 'bar', stack: 'stacked' }],
	['bars', { kind: 'bar', flat: true }],
	['lines', { kind: 'line', marks: true }],
	['areas', { kind: 'area' }],
	['pie', { kind: 'pie' }],
	['ring', { kind: 'doughnut' }],
	['dots', { kind: 'scatter', marks: true }],
	['radar', { kind: 'radar', marks: true }],
];
/** The kinds with the most tools. */
const LONGEST = ['slide', 'shape', 'table'] as const;
type Kind = 'slide' | 'text' | 'shape' | 'line' | 'picture' | 'table' | 'chart' | 'many' | 'other';

/** The tools: a row that is always the same, and one for what is selected. */
export class Bar {
	readonly top = el('div', { class: 'bar', role: 'toolbar' });
	readonly own = el('div', { class: 'bar two', role: 'toolbar' });
	readonly boxes: HTMLElement[];
	print!: HTMLButtonElement;
	private kind?: string;
	private live: (() => void)[] = [];
	private readonly go = el('input', { class: 'field go', 'aria-label': t('slides.goTo'), title: t('slides.goTo') });
	private readonly of = el('span', { class: 'of' });
	private readonly percent: HTMLButtonElement;
	private readonly fixed: (() => void)[] = [];
	constructor(private readonly view: View) {
		this.percent = el('button', {
			class: 'tool zoom',
			title: t('ui.zoom'),
			onclick: () => view.zoomTo(view.zoom === undefined ? 1 : undefined),
		});
		/* on a phone both are one row */
		this.boxes = view.readOnly || view.phone ? [this.top] : [this.top, el('div', { class: 'bars' }, this.own, ...this.spacers())];
		this.build();
		this.go.addEventListener('focus', () => this.go.select());
		this.go.addEventListener('keydown', event => {
			keepTypingInField(event);
			if (event.key === 'Enter') {
				this.goTo();
				this.state();
				view.back();
			}
		});
		if (view.phone) {
			/* its keyboard for numbers may have no key to end with */
			this.go.inputMode = 'numeric';
			this.go.addEventListener('change', () => this.goTo());
		}
	}
	/** Unseen, below the tools: they give the bar room for the longest rows, so the slide does not move when something else is selected. */
	private spacers(): HTMLElement[] {
		const spacers = LONGEST.map(kind => el('div', { class: 'bar two spacer' }, ...this.tools(kind)));
		this.live = [];
		this.linkAt = undefined;
		return spacers;
	}
	private goTo(): void {
		const { view } = this;
		const slide = view.overview.slides[clamp(Math.round(+this.go.value) || 1, 1, view.overview.slides.length) - 1];
		if (slide) {
			void view.show(slide.id);
		}
	}
	zoomed(scale: number): void {
		this.percent.textContent = `${Math.round(scale * 100)}%`;
	}
	private menu(icon: string, title: string, items: () => Entry[], text?: string): HTMLButtonElement {
		const button = tool(icon, title, () => menu(items(), button, this.view.back), { menu: true, ...(text ? { text } : {}) });
		return button;
	}
	private build(): void {
		const { view: view } = this;
		const { readOnly: off } = view;
		const runCommand = (name: string) => () => void view.flush().then(() => command(name));
		const side = tool('side', t('slides.side'), () => {
			view.side.box.hidden = !view.side.box.hidden;
			if (view.side.wide) {
				view.side.sorter(false);
			}
			view.keep();
			view.side.place();
			view.side.see();
		});
		const sorter = tool('sorter', t('slides.sorter'), () => view.side.sorter(!view.side.wide));
		const notes = tool('note', t('slides.notes'), () => {
			view.speaking.hidden = !view.speaking.hidden;
			view.keep();
			if (view.phone) {
				/* they are read first, and have the place of the other panel */
				view.moves.toggle(false);
			} else if (!view.speaking.hidden) {
				view.speak.focus();
			}
		});
		const shapes = tool('shapes', t('slides.shapes'), () => void gallery(view, shapes, kind => this.draw(kind)).catch(reportProblem), {
			menu: true,
		});
		const table = tool(
			'table',
			t('slides.table'),
			() =>
				tablePicker(
					view,
					table,
					(rows, cols) =>
						void view.add(
							view.overview.w * 0.7,
							rows * 37,
							box => ({ t: 'table', s: view.slideId, rows, cols, ...box, h: rows * 37 }),
							true,
						),
				),
			{ menu: true },
		);
		this.fixed.push(() => {
			side.classList.toggle('on', !view.side.box.hidden);
			sorter.classList.toggle('on', view.side.wide);
			notes.classList.toggle('on', !view.speaking.hidden);
			for (const button of [text, picture, shapes, table, chart]) {
				button.disabled = !view.scene || view.side.wide;
			}
		});
		const text = tool('text', t('slides.textBox'), () => view.textBox());
		const picture = tool(
			'picture',
			t('slides.picture'),
			() => void view.pickPicture().then(file => file && view.picture(file.bytes, file.name)),
		);
		const chart = this.menu('chart', t('slides.chart'), () =>
			GRAPHS.map(([name, way]) => ({
				text: t(`slides.graph.${name}`),
				icon: name === 'stacked' ? 'columns' : name,
				act: () => void this.chart(way),
			})),
		);
		const newSlide = this.menu('newslide', `${t('slides.new')} (${keyText('Ctrl+M')})`, () => [
			{ text: t('slides.new'), icon: 'newslide', key: keyText('Ctrl+M'), act: () => view.side.add() },
			'-',
			...this.layouts(layout => view.side.add(layout)),
		]);
		const undo = [
			tool('undo', `${t('ui.undo')} (${keyText('Ctrl+Z')})`, runCommand('undo')),
			tool('redo', `${t('ui.redo')} (${keyText('Ctrl+Y')})`, runCommand('redo')),
		];
		const find = tool('find', `${t('ui.find')} (${keyText('Ctrl+F')})`, () => view.finder.open());
		this.print = this.menu('print', t('slides.print'), () => view.paper.items());
		const play = this.menu('play', t('slides.play'), () => [
			{ text: t('slides.playStart'), icon: 'play', key: 'F5', act: () => void view.startShow(false) },
			{ text: t('slides.playHere'), key: keyText('Shift+F5'), act: () => void view.startShow(true) },
			{ text: t('slides.playHelper'), icon: 'side', key: keyText('Alt+F5'), act: () => void view.startShow(false, true) },
		]);
		const isReadOnly = el('span', { class: 'quiet-text' }, t('ui.readonly'));
		if (view.phone) {
			view.phone.tools = {
				undo,
				insert: [text, picture, shapes, table, chart],
				others: [find, askTool()],
				slides: [this.go, this.of, el('span', { class: 'gap' }), notes, sorter, newSlide, play],
				newSlide,
				side,
				isReadOnly,
			};
			return;
		}
		this.top.append(
			side,
			sorter,
			this.go,
			this.of,
			divider(),
			...(off
				? [isReadOnly, divider()]
				: [...undo, divider(), newSlide, text, picture, shapes, table, chart]),
			divider(),
			find,
			el('span', { class: 'gap' }),
			tool('', '−', () => view.zoomTo(view.scale / 1.2), { text: '−' }),
			this.percent,
			tool('', '+', () => view.zoomTo(view.scale * 1.2), { text: '+' }),
			tool('fit', t('slides.fit'), () => view.zoomTo(undefined)),
			divider(),
			notes,
			this.print,
			play,
			askTool(),
			tool('window', t('ui.ownWindow'), runCommand('office.openInWindow')),
		);
	}
	private layouts(pick: (part: string) => void): Entry[] {
		const { look } = this.view;
		return (look?.layouts ?? []).map(layout => {
			const key = `slides.layout.${layout.type}`;
			const name = t(key);
			return {
				text: name === key ? layout.name || '?' : name,
				icon: 'layout',
				on: layout.part === look!.layout,
				act: () => pick(layout.part),
			};
		});
	}

	// --- what is there for what is selected ---
	private what(): Kind {
		const { selected: sel, edit } = this.view;
		const first = sel[0];
		if (!sel.length) {
			return 'slide';
		}
		if (sel.length > 1) {
			return 'many';
		}
		if (first.k === 'table') {
			return 'table';
		}
		if (edit) {
			return 'text';
		}
		return first.cx
			? 'line'
			: first.k === 'picture' || first.k === 'chart' || first.k === 'shape'
				? first.k
				: first.k === 'group'
					? 'many'
					: 'other';
	}
	state(): void {
		const { view: view } = this;
		const slideCount = view.overview.slides.length;
		if (document.activeElement !== this.go) {
			this.go.value = String(slideCount ? view.indexOf() + 1 : 0);
		}
		this.of.textContent = `/ ${slideCount}`;
		this.fixed.forEach(update => update());
		if (view.readOnly) {
			return;
		}
		const kind = this.what();
		const key = `${kind}${view.hands.cuts ? ' cut' : ''}`;
		if (key !== this.kind) {
			this.kind = key;
			this.live = [];
			const tools = this.tools(kind);
			const isFolded = view.phone && key === 'slide';
			this.own.replaceChildren(...(isFolded ? [] : tools));
			if (isFolded) {
				view.phone!.fold(tools);
			}
		}
		view.phone?.choosing(key !== 'slide');
		this.live.forEach(update => update());
		this.own.classList.toggle('off', !view.scene);
	}
	private flag(button: HTMLButtonElement, on: () => boolean, off?: () => boolean): HTMLButtonElement {
		this.live.push(() => {
			button.classList.toggle('on', on());
			if (off) {
				button.disabled = off();
			}
		});
		return button;
	}
	private tools(kind: Kind): HTMLElement[] {
		const { view: view } = this;
		if (view.hands.cuts) {
			return [
				this.menu(
					'crop',
					t('slides.cropTo'),
					() =>
						(
							[
								['1:1', 1],
								['4:3', 4 / 3],
								['3:2', 1.5],
								['16:9', 16 / 9],
								['3:4', 0.75],
								['9:16', 9 / 16],
							] as const
						).map(([name, ratio]) => ({ text: name, act: () => view.hands.cutTo(ratio) })),
					t('slides.cropTo'),
				),
				el('button', { class: 'do', type: 'button', onclick: () => view.hands.cutEnd(true) }, t('ui.ok')),
				el('button', { class: 'do quiet', type: 'button', onclick: () => view.hands.cutEnd(false) }, t('ui.cancel')),
			];
		}
		switch (kind) {
			case 'slide':
				return this.slideTools();
			case 'text':
				return [...this.letters(), divider(), this.boxed(), this.linkTool(), divider(), ...this.painting()];
			case 'shape':
				return [
					...this.painting(),
					divider(),
					...this.letters(),
					divider(),
					this.boxed(),
					this.linkTool(),
					divider(),
					...this.arrange(),
				];
			case 'many':
				return [...this.painting(), divider(), ...this.letters(), divider(), ...this.arrange()];
			case 'line':
				return [this.lineTool(), this.shadow(), this.linkTool(), divider(), ...this.arrange()];
			case 'picture':
				return [
					tool('image', t('slides.swap'), () => void this.swap(), { text: t('slides.swap') }),
					tool('crop', t('slides.crop'), () => view.hands.cut(), { text: t('slides.crop') }),
					this.clear(),
					this.lineTool(),
					this.shadow(),
					tool('comment', t('slides.alt'), event => altPanel(view, event.currentTarget as HTMLElement)),
					this.linkTool(),
					divider(),
					...this.arrange(),
				];
			case 'table':
				return [...this.letters(), divider(), ...this.tableTools(), divider(), ...this.arrange()];
			case 'chart':
				return [
					tool('table', t('slides.numbers'), () => void this.numbers(), { text: t('slides.numbers') }),
					...this.graphTools(),
					divider(),
					...this.arrange(),
				];
			default:
				return this.arrange();
		}
	}
	private slideTools(): HTMLElement[] {
		const { view: view } = this;
		const chosenIds = () => view.side.ids();
		const theme = tool('theme', t('slides.theme'), () => themePanel(view, theme), { menu: true, text: t('slides.theme') });
		const back = tool(
			'back',
			t('slides.back'),
			() =>
				palette(
					view,
					back,
					t('slides.back'),
					{
						auto: t('slides.backUsual'),
						rich: true,
						more: [
							el(
								'div',
								{ class: 'row end' },
								el(
									'button',
									{
										class: 'do quiet',
										type: 'button',
										onclick: () =>
											void view.run({
												t: 'back',
												ids: view.overview.slides.map(slide => slide.id),
												fill: this.lastBack,
											}),
									},
									t('slides.forAll'),
								),
							),
						],
					},
					fill => {
						this.lastBack = fill;
						void view.run({ t: 'back', ids: chosenIds(), ...(fill === undefined ? {} : { fill }) });
					},
				),
			{ menu: true, text: t('slides.back') },
		);
		const size = tool('paper', t('slides.slideSize'), () => sizePanel(view, size), { menu: true });
		const transition = tool('turn', t('slides.turn'), () => turnPanel(view, transition), { menu: true, text: t('slides.turn') });
		const footer = tool('foot', t('slides.foot'), () => footPanel(view, footer), { menu: true });
		return [
			this.menu(
				'layout',
				t('slides.layout'),
				() => this.layouts(layout => void view.run({ t: 'layout', ids: chosenIds(), to: layout })),
				t('slides.layout'),
			),
			back,
			theme,
			size,
			footer,
			divider(),
			transition,
			this.moving(),
			divider(),
			tool('section', t('slides.newPart'), event => view.side.part(event.currentTarget as HTMLElement)),
			this.flag(
				tool('hide', t('slides.hide'), () => view.side.hide()),
				() => !!view.overview.slides[view.indexOf()]?.hidden,
			),
		];
	}
	private lastBack: import('../slides/parts').Fill | undefined;
	private moving(): HTMLButtonElement {
		return this.flag(
			tool('star', t('slides.fx'), () => this.view.moves.toggle(), { text: t('slides.fx') }),
			() => this.view.moves.shown,
		);
	}
	private fontTools(): HTMLElement[] {
		const { view: view } = this;
		const theme = () => [
			...new Set(
				[view.look?.fonts.major, view.look?.fonts.minor, view.look?.fonts.majorEa, view.look?.fonts.minorEa].filter(
					(font): font is string => !!font,
				),
			),
		];
		const familyItem = (family: string) => ({
			text: family,
			on: view.format.now().f === family,
			act: () => view.format.setLetters({ f: family }),
		});
		const font = tool(
			'',
			t('slides.font'),
			() =>
				menu(
					[
						...theme().map(familyItem),
						'-',
						...FONTS.map(familyItem),
						'-',
						{ text: t('slides.usualFont'), act: () => view.format.setLetters({ f: null }) },
					],
					font,
					view.back,
					t('slides.font'),
				),
			{ menu: true, class: 'font words' },
		);
		const size = tool(
			'',
			t('slides.size'),
			() =>
				menu(
					SIZES.map(points => ({
						text: String(points),
						on: view.format.now().s === points,
						act: () => view.format.setLetters({ s: points }),
					})),
					size,
					view.back,
					t('slides.size'),
				),
			{ menu: true, class: 'size words' },
		);
		const fontName = el('span', { class: 'name' });
		const sizeText = el('span', { class: 'num' });
		font.prepend(fontName);
		size.prepend(sizeText);
		this.live.push(() => {
			const look = view.format.now();
			fontName.textContent = look.f ?? '–';
			sizeText.textContent = look.s ? String(Math.round(look.s * 10) / 10) : '–';
		});
		return [font, size];
	}
	private letters(): HTMLElement[] {
		const { view: view } = this;
		const toggle = (attribute: 'b' | 'i' | 'u' | 'x', name: string, key?: string) =>
			this.flag(
				tool(name, `${t(`ui.${name}`)}${key ? ` (${keyText(key)})` : ''}`, () => view.format.toggle(attribute)),
				() => !!view.format.now()[attribute],
			);
		const textColor = tool(
			'ink',
			t('slides.color'),
			() =>
				palette(view, textColor, t('slides.color'), { auto: t('slides.usualColor') }, color =>
					view.format.setLetters({ c: typeof color === 'string' ? color : null }),
				),
			{ menu: true },
		);
		const highlight = tool(
			'marker',
			t('slides.highlight'),
			() =>
				palette(view, highlight, t('slides.highlight'), { none: t('slides.none') }, color =>
					view.format.setLetters({ hl: typeof color === 'string' ? this.plain(color) : null }),
				),
			{ menu: true },
		);
		const alignment = this.menu('left', t('slides.align'), () =>
			['left', 'center', 'right', 'justify'].map(align => ({
				text: t(`ui.align.${align}`),
				icon: align,
				on: (view.format.now().p?.al ?? 'left') === align,
				act: () => view.format.setParas({ al: align }),
			})),
		);
		return [
			...this.fontTools(),
			toggle('b', 'bold', 'Ctrl+B'),
			toggle('i', 'italic', 'Ctrl+I'),
			toggle('u', 'underline', 'Ctrl+U'),
			toggle('x', 'strike'),
			this.menu('letters', t('slides.more'), () => [
				{
					text: t('slides.super'),
					on: view.format.now().r === 'super',
					act: () => view.format.setLetters({ r: view.format.now().r === 'super' ? null : 'super' }),
				},
				{
					text: t('slides.sub'),
					on: view.format.now().r === 'sub',
					act: () => view.format.setLetters({ r: view.format.now().r === 'sub' ? null : 'sub' }),
				},
				'-',
				{ text: t('slides.larger'), key: keyText('Ctrl+Shift+>'), act: () => this.larger(1) },
				{ text: t('slides.smaller'), key: keyText('Ctrl+Shift+<'), act: () => this.larger(-1) },
				'-',
				{ text: t('slides.brush'), icon: 'brush', off: !view.selected.length, act: () => view.format.takeBrush(false) },
			]),
			textColor,
			highlight,
			divider(),
			alignment,
			this.menu('list', t('slides.bullets'), () => [
				{ text: t('slides.none'), on: !view.format.now().p?.bu, act: () => view.format.setParas({ bu: 'none' }) },
				...SIGNS.map(sign => ({
					text: sign,
					on: view.format.now().p?.bu?.t === sign,
					act: () => view.format.setParas({ bu: sign }),
				})),
			]),
			this.menu('numbers', t('slides.numbering'), () => [
				{ text: t('slides.none'), act: () => view.format.setParas({ bu: 'none' }) },
				...COUNTS.map(([scheme, sample]) => ({ text: sample, act: () => view.format.setParas({ bu: `#${scheme}` }) })),
			]),
			tool('outdent', t('slides.higher'), () => view.format.indent(-1)),
			tool('indent', t('slides.deeper'), () => view.format.indent(1)),
			this.spacing(),
		];
	}
	/** A colour of the theme as it is now: what is behind letters has no other way to be written. */
	private plain(color: string): string {
		const pixel = el('canvas', { width: 1, height: 1 }).getContext('2d')!;
		pixel.fillStyle = inkOf(color);
		pixel.fillRect(0, 0, 1, 1);
		return `#${[...pixel.getImageData(0, 0, 1, 1).data.subarray(0, 3)].map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
	}
	private spacing(): HTMLButtonElement {
		const { view: view } = this;
		const button = tool(
			'spacing',
			t('slides.spacing'),
			() => {
				const paragraph = view.format.now().p;
				const toPoints = (pixels: number | undefined) => Math.round((pixels && pixels > 0 ? pixels * 0.75 : 0) * 10) / 10;
				panel(
					button,
					view.back,
					t('slides.spacing'),
					row(
						t('slides.lineHeight'),
						numberInput(
							t('slides.lineHeight'),
							Math.round((paragraph?.lh ?? 1) * 100) / 100,
							lineHeight => view.format.setParas({ ls: lineHeight }),
							{
								min: 0.5,
								max: 5,
								step: 0.05,
							},
						),
					),
					row(
						t('slides.before2'),
						numberInput(t('slides.before2'), toPoints(paragraph?.sb), before => view.format.setParas({ sb: before }), {
							max: 200,
						}),
						'pt',
					),
					row(
						t('slides.after2'),
						numberInput(t('slides.after2'), toPoints(paragraph?.sa), after => view.format.setParas({ sa: after }), {
							max: 200,
						}),
						'pt',
					),
				);
			},
			{ menu: true },
		);
		return button;
	}
	private boxed(): HTMLButtonElement {
		const button = tool('boxed', t('slides.boxOptions'), () => boxPanel(this.view, button), { menu: true });
		return button;
	}
	larger(by: number): void {
		const size = this.view.format.now().s;
		if (!size) {
			return;
		}
		const next =
			by > 0
				? (SIZES.find(candidate => candidate > size) ?? size + 10)
				: ([...SIZES].reverse().find(candidate => candidate < size) ?? Math.max(1, size - 1));
		this.view.format.setLetters({ s: next });
	}
	private linkAt?: HTMLElement;
	private linkTool(): HTMLButtonElement {
		const button = tool('link', `${t('slides.link')} (${keyText('Ctrl+K')})`, () => this.link(), { menu: true });
		this.linkAt = button;
		return button;
	}
	/** A link for the letters that are selected, or for the whole shape. */
	link(): void {
		const { view: view } = this;
		const item = view.selected[0];
		const anchor = this.linkAt?.isConnected ? this.linkAt : this.own;
		if (view.readOnly || !item) {
			return;
		}
		if (view.edit) {
			const selection = getSelection();
			const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
			const currentLink = view.format.now().a ?? null;
			if (!range || range.collapsed) {
				return;
			}
			linkPanel(view, anchor, currentLink, link => {
				view.edit?.body.focus({ preventScroll: true });
				selection!.removeAllRanges();
				selection!.addRange(range);
				view.format.setLetters({ a: link });
			});
			return;
		}
		linkPanel(view, anchor, item.a ?? null, link => void view.run({ t: 'link', s: view.slideId, id: item.id, to: link }));
	}
	private painting(): HTMLElement[] {
		const { view: view } = this;
		const button = tool(
			'fill',
			t('slides.fill'),
			() =>
				palette(
					view,
					button,
					t('slides.fill'),
					{
						none: t('ui.noFill'),
						rich: true,
						clear: this.clearOf(view.selected[0]),
						onClear: clear => view.paintShapes({ clear }),
					},
					fill => view.paintShapes({ fill: fill ?? null }),
				),
			{ menu: true },
		);
		return [button, this.lineTool(), this.shadow()];
	}
	private clearOf(item: Item | undefined): number {
		const fill = item?.f;
		const alpha =
			fill?.alpha ??
			Number(
				/^#[0-9a-f]{6}([0-9a-f]{2})$/i.exec(fill?.c ?? '')?.[1] !== undefined
					? parseInt(fill!.c!.slice(7), 16) / 255
					: (/[,/]\s*([\d.]+)\)$/.exec(fill?.c?.startsWith('rgba') ? fill.c : '')?.[1] ?? 1),
			);
		return Math.round((1 - alpha) * 100);
	}
	private clear(): HTMLButtonElement {
		const { view: view } = this;
		return this.menu('back', t('slides.clear'), () =>
			[0, 15, 30, 50, 65, 80, 95].map(percent => ({
				text: `${percent}%`,
				on: this.clearOf(view.selected[0]) === percent,
				act: () => view.paintShapes({ clear: percent }),
			})),
		);
	}
	private lineTool(): HTMLButtonElement {
		const button = tool('stroke', t('slides.line'), () => linePanel(this.view, button), { menu: true });
		return button;
	}
	private shadow(): HTMLButtonElement {
		return this.flag(
			tool('shadow', t('slides.shadow'), () => this.view.paintShapes({ shadow: !this.view.selected[0]?.sh })),
			() => !!this.view.selected[0]?.sh,
		);
	}

	// --- where things lie ---
	together(): void {
		const { view: view } = this;
		if (view.readOnly || view.selected.length < 2) {
			return;
		}
		view.hands.nudged();
		const ids = view.selected.map(item => item.id);
		void view.runAndSelect({ t: 'group', s: view.slideId, ids });
	}
	apart(): void {
		const { view: view } = this;
		const group = view.selected.find(item => item.k === 'group');
		if (view.readOnly || !group) {
			return;
		}
		const childIds = new Set(group.kids?.map(child => child.i));
		void view
			.run({ t: 'ungroup', s: view.slideId, id: group.id })
			.then(() => view.pick((view.scene?.items ?? []).filter(item => childIds.has(item.i))));
	}
	private layer(to: 'front' | 'back' | 'up' | 'down'): void {
		this.view.editSelected(ids => ({ t: 'layer', s: this.view.slideId, ids, to }));
	}
	private order(): Entry[] {
		return [
			{ text: t('slides.toFront'), key: keyText('Ctrl+Shift+]'), act: () => this.layer('front') },
			{ text: t('slides.up'), key: keyText('Ctrl+]'), act: () => this.layer('up') },
			{ text: t('slides.down'), key: keyText('Ctrl+['), act: () => this.layer('down') },
			{ text: t('slides.toBack'), key: keyText('Ctrl+Shift+['), act: () => this.layer('back') },
		];
	}
	private arrange(): HTMLElement[] {
		const { view: view } = this;
		const { hands } = view;
		const alignEntry = (edge: 'l' | 'c' | 'r' | 't' | 'm' | 'b') => ({ text: t(`slides.lay.${edge}`), act: () => hands.align(edge) });
		return [
			this.menu('layers', t('slides.order'), () => this.order()),
			this.menu('lineup', t('slides.lineup'), () => [
				alignEntry('l'),
				alignEntry('c'),
				alignEntry('r'),
				'-',
				alignEntry('t'),
				alignEntry('m'),
				alignEntry('b'),
				'-',
				{ text: t('slides.spreadX'), off: view.selected.length < 2, act: () => hands.spread('x') },
				{ text: t('slides.spreadY'), off: view.selected.length < 2, act: () => hands.spread('y') },
			]),
			this.menu('group', t('slides.group'), () => [
				{
					text: t('slides.group'),
					icon: 'group',
					key: keyText('Ctrl+G'),
					off: view.selected.length < 2,
					act: () => this.together(),
				},
				{
					text: t('slides.ungroup'),
					key: keyText('Ctrl+Shift+G'),
					off: !view.selected.some(item => item.k === 'group'),
					act: () => this.apart(),
				},
			]),
			this.menu('rotate', t('slides.rotate'), () => [
				{ text: t('slides.right90'), act: () => hands.turn(90) },
				{ text: t('slides.left90'), act: () => hands.turn(-90) },
				{ text: t('slides.flipH'), icon: 'flip', act: () => hands.turn('h') },
				{ text: t('slides.flipV'), act: () => hands.turn('v') },
			]),
			this.exact(),
			this.moving(),
			tool('trash', t('slides.delete'), () => view.deleteSelected()),
		];
	}
	/** Place and size in numbers. */
	private exact(): HTMLButtonElement {
		const { view: view } = this;
		const button = tool(
			'paper',
			t('slides.exact'),
			() => {
				const item = view.selected[0];
				if (!item || view.selected.length > 1) {
					return;
				}
				const toCentimetres = (pixels: number) => Math.round(((pixels * 2.54) / 96) * 100) / 100;
				const toPixels = (centimetres: number) => (centimetres * 96) / 2.54;
				const place = { x: item.x, y: item.y, w: item.w, h: item.h, r: item.r ?? 0 };
				const send = () => void view.run({ t: 'place', s: view.slideId, id: item.id, ...place });
				const field = (side: 'x' | 'y' | 'w' | 'h', label: string) =>
					row(
						t(label),
						numberInput(
							t(label),
							toCentimetres(place[side]),
							centimetres => {
								place[side] = toPixels(centimetres);
								send();
							},
							{ min: side === 'x' || side === 'y' ? -200 : 0, step: 0.1 },
						),
						'cm',
					);
				panel(
					button,
					view.back,
					t('slides.exact'),
					field('w', 'slides.width'),
					field('h', 'slides.height'),
					field('x', 'slides.fromLeft'),
					field('y', 'slides.fromTop'),
					item.k !== 'table' &&
						item.k !== 'chart' &&
						row(
							t('slides.rotate'),
							numberInput(
								t('slides.rotate'),
								place.r,
								degrees => {
									place.r = degrees;
									send();
								},
								{ min: -360, max: 360 },
							),
							'°',
						),
				);
			},
			{ menu: true },
		);
		this.live.push(() => {
			button.disabled = view.selected.length !== 1;
		});
		return button;
	}
	private async swap(): Promise<void> {
		const { view: view } = this;
		const item = view.selected[0];
		const file = await view.pickPicture();
		const picture = file && (await view.clip.usable(file.bytes, file.name));
		if (item && picture) {
			void view.run({ t: 'swap', s: view.slideId, id: item.id, bytes: picture.bytes, kind: picture.kind });
		}
	}
	/** A shape or a line drawn with the mouse. */
	draw(kind: string): void {
		const { view: view } = this;
		const isLine = /^line$|Connector/.test(kind);
		view.hands.draw(kind, box => void view.runAndSelect({ t: 'shape', s: view.slideId, kind, ...box }), isLine);
	}

	// --- tables ---
	private tableTools(): HTMLElement[] {
		const { view: view } = this;
		const withCells = (makeOp: (c: NonNullable<ReturnType<View['cells']>>) => SlideOp) => {
			const chosen = view.cells();
			if (chosen) {
				void view.leave().then(() => view.run(makeOp(chosen)));
			}
		};
		const slideId = () => view.slideId;
		const fill = tool(
			'fill',
			t('slides.cellFill'),
			() =>
				palette(view, fill, t('slides.cellFill'), { none: t('ui.noFill') }, color =>
					withCells(chosen => ({ t: 'cells', s: slideId(), id: chosen.it.id, area: chosen.a, fill: color ?? null })),
				),
			{ menu: true },
		);
		let sides = 'lrtbhv';
		const borders = tool(
			'borders',
			t('slides.borders'),
			() => {
				let weight = 1;
				palette(
					view,
					borders,
					t('slides.borders'),
					{
						none: t('slides.noLine'),
						more: [
							row(
								t('slides.where'),
								picker(
									t('slides.where'),
									[
										['lrtbhv', t('slides.allLines')],
										['lrtb', t('slides.outside')],
										['hv', t('slides.inside')],
										['l', t('slides.atLeft')],
										['r', t('slides.atRight')],
										['t', t('slides.atTop')],
										['b', t('slides.atBottom')],
									],
									sides,
									choice => {
										sides = choice;
									},
								),
							),
							row(
								t('slides.lineWeight'),
								numberInput(
									t('slides.lineWeight'),
									weight,
									points => {
										weight = points;
									},
									{ min: 0.25, max: 12, step: 0.25 },
								),
								'pt',
							),
						],
					},
					color =>
						withCells(chosen => ({
							t: 'cells',
							s: slideId(),
							id: chosen.it.id,
							area: chosen.a,
							line: typeof color === 'string' ? { c: color, w: weight } : null,
							sides,
						})),
				);
			},
			{ menu: true },
		);
		return [
			fill,
			borders,
			this.menu('addrow', t('slides.rowsCols'), () => this.gridItems(), t('slides.rowsCols')),
			this.menu('theme', t('slides.tableStyle'), () => [
				...STYLES.map(([style, name]) => ({
					text: t(`slides.style.${name}`),
					act: () => withCells(chosen => ({ t: 'tableLook', s: slideId(), id: chosen.it.id, style })),
				})),
				'-',
				...(['firstRow', 'bandRow', 'firstCol', 'lastRow', 'lastCol'] as const).flatMap((band): Entry[] =>
					[true, false].map(on => ({
						text: `${t(`slides.band.${band}`)}: ${t(on ? 'slides.on' : 'slides.offWord')}`,
						act: () => withCells(chosen => ({ t: 'tableLook', s: slideId(), id: chosen.it.id, on: { [band]: on } })),
					})),
				),
			]),
			this.boxed(),
		];
	}
	private gridItems(): Entry[] {
		const { view: view } = this;
		const chosen = view.cells();
		if (!chosen) {
			return [];
		}
		const {
			it: item,
			a: [r1, c1, r2, c2],
			all: wholeTable,
		} = chosen;
		const slide = view.slideId;
		const id = item.id;
		const runAndLeave = (op: SlideOp) => {
			view.area = undefined;
			void view.leave().then(() => view.run(op));
		};
		const isSingleCell = r1 === r2 && c1 === c2;
		const cell = item.rows![r1]?.c[c1];
		const isJoined = !!cell && (cell.rs > 1 || cell.cs > 1) && r2 - r1 + 1 === cell.rs && c2 - c1 + 1 === cell.cs;
		const rows = r2 - r1 + 1;
		const cols = c2 - c1 + 1;
		return [
			{ text: t('slides.rowAbove'), act: () => runAndLeave({ t: 'rows', s: slide, id, at: r1, n: wholeTable ? 1 : rows }) },
			{ text: t('slides.rowBelow'), act: () => runAndLeave({ t: 'rows', s: slide, id, at: r2 + 1, n: wholeTable ? 1 : rows }) },
			{ text: t('slides.colLeft'), act: () => runAndLeave({ t: 'cols', s: slide, id, at: c1, n: wholeTable ? 1 : cols }) },
			{ text: t('slides.colRight'), act: () => runAndLeave({ t: 'cols', s: slide, id, at: c2 + 1, n: wholeTable ? 1 : cols }) },
			'-',
			{
				text: t('slides.dropRow'),
				off: wholeTable || rows >= item.rows!.length,
				act: () => runAndLeave({ t: 'rows', s: slide, id, at: r1, n: -rows }),
			},
			{
				text: t('slides.dropCol'),
				off: wholeTable || cols >= item.cols!.length,
				act: () => runAndLeave({ t: 'cols', s: slide, id, at: c1, n: -cols }),
			},
			'-',
			{
				text: t('slides.join'),
				icon: 'merge',
				off: wholeTable || isSingleCell || isJoined,
				act: () => runAndLeave({ t: 'join', s: slide, id, area: [r1, c1, r2, c2] }),
			},
			{
				text: t('slides.part2'),
				icon: 'split',
				off: wholeTable || (!isSingleCell && !isJoined),
				act: () =>
					runAndLeave({ t: 'part', s: slide, id, at: [r1, c1], rows: isJoined ? cell!.rs : 1, cols: isJoined ? cell!.cs : 2 }),
			},
			'-',
			{
				text: t('slides.sameRows'),
				act: () => {
					const table = view.box(id)?.querySelector('table');
					const heights = [...(table?.rows ?? [])].map(row => row.offsetHeight);
					const average = heights.reduce((sum, height) => sum + height, 0) / Math.max(1, heights.length);
					runAndLeave({ t: 'sizes', s: slide, id, rows: heights.map(() => average) });
				},
			},
			{
				text: t('slides.sameCols'),
				act: () => {
					const average = item.cols!.reduce((sum, width) => sum + width, 0) / item.cols!.length;
					runAndLeave({ t: 'sizes', s: slide, id, cols: item.cols!.map(() => average) });
				},
			},
		];
	}

	// --- charts ---
	private async chart(way: (typeof GRAPHS)[number][1]): Promise<void> {
		const { view: view } = this;
		const seriesName = (index: number) => t('slides.series', index);
		const isRound = way.kind === 'pie' || way.kind === 'doughnut';
		const categories = [1, 2, 3, 4].map(index => t('slides.category', index));
		const rows = [
			[4.3, 2.4, 2],
			[2.5, 4.4, 2],
			[3.5, 1.8, 3],
			[4.5, 2.8, 5],
		];
		const data = [
			[null, ...(isRound ? [seriesName(1)] : [seriesName(1), seriesName(2), seriesName(3)])],
			...categories.map((category, index) => [
				way.kind === 'scatter' ? index + 1 : category,
				...(isRound ? [rows[index][0]] : rows[index]),
			]),
		];
		const item = await view.add(640, 400, box => ({ t: 'chart', s: view.slideId, ...box, way, data }), true);
		if (item) {
			await this.numbers();
		}
	}
	/** The chart that is selected, as the file has it. */
	private async graph(): Promise<GraphInfo | undefined> {
		const { view: view } = this;
		const item = view.selected[0];
		return item && (await ask<GraphInfo>('graph', { id: view.slideId, at: item.id }));
	}
	private async graphTexts(anchor: HTMLElement, change: (changes: object) => void): Promise<void> {
		const { view: view } = this;
		const graph = await this.graph();
		if (!graph) {
			return;
		}
		const textField = (label: string, value: string, property: string) => {
			const input = el('input', {
				class: 'field wide',
				value,
				'aria-label': label,
				onchange: () => change({ [property]: input.value.trim() || null }),
			});
			input.addEventListener('keydown', keepTypingInField);
			return row(label, input);
		};
		panel(
			anchor,
			view.back,
			t('slides.graphText'),
			textField(t('slides.graphTitle'), graph.title, 'title'),
			textField(t('slides.xTitle'), graph.xTitle, 'xTitle'),
			textField(t('slides.yTitle'), graph.yTitle, 'yTitle'),
			row(
				t('slides.legend'),
				picker(
					t('slides.legend'),
					[
						['', t('slides.none')],
						['r', t('slides.atRight')],
						['b', t('slides.atBottom')],
						['t', t('slides.atTop')],
						['l', t('slides.atLeft')],
					],
					graph.legend ?? '',
					position => change({ legend: position || null }),
				),
			),
			row(
				t('slides.labels'),
				picker(
					t('slides.labels'),
					[
						['', t('slides.none')],
						['val', t('slides.value')],
						...(graph.kind === 'pie' || graph.kind === 'doughnut' ? ([['pct', '%']] as const) : []),
					],
					'',
					kind => change({ labels: kind || null }),
				),
			),
		);
	}
	private graphTools(): HTMLElement[] {
		const { view: view } = this;
		const change = (changes: object) => {
			const item = view.selected[0];
			if (item) {
				void view.run({ t: 'graph', s: view.slideId, id: item.id, change: changes });
			}
		};
		const more = tool('text', t('slides.graphText'), () => void this.graphTexts(more, change).catch(reportProblem), {
			menu: true,
			text: t('slides.graphText'),
		});
		const colors = tool(
			'fill',
			t('slides.graphColors'),
			() =>
				void (async () => {
					const graph = await this.graph();
					if (!graph) {
						return;
					}
					const isRound = graph.kind === 'pie' || graph.kind === 'doughnut';
					const names = isRound
						? graph.data.slice(1).map(row => String(row[0] ?? ''))
						: graph.data[0].slice(1).map(name => String(name ?? ''));
					menu(
						names.map((text, index) => ({
							text,
							act: () =>
								palette(view, colors, text, {}, color => {
									if (typeof color === 'string') {
										change({ colors: [{ n: index, color: this.plain(color) }] });
									}
								}),
						})),
						colors,
						view.back,
					);
				})().catch(reportProblem),
			{ menu: true },
		);
		return [
			this.menu(
				'chart',
				t('slides.graphKind'),
				() =>
					GRAPHS.map(([name, way]) => ({
						text: t(`slides.graph.${name}`),
						icon: name === 'stacked' ? 'columns' : name,
						act: () => change({ way }),
					})),
				t('slides.graphKind'),
			),
			more,
			colors,
			tool('comment', t('slides.alt'), event => altPanel(view, event.currentTarget as HTMLElement)),
		];
	}
	/** The numbers behind a chart, in a small table; typing below or beside it makes it larger. */
	numbers(): Promise<void> {
		return editNumbers(this.view, this.own);
	}

	/** What there is a key for elsewhere. */
	byFinger(): Entry[] {
		const { phone, clip, readOnly: off } = this.view;
		return phone
			? [
					{ text: t('ui.paste'), icon: 'paste', off, act: () => void clip.pasteHere() },
					{ text: t('slides.several'), icon: 'done', on: phone.gathering, off, act: () => phone.gather(!phone.gathering) },
				]
			: [];
	}
	/** The same menu as a tool of the bar; it is for the slides when only those were chosen. */
	contextAt(button: HTMLElement): void {
		const { side, selected, edit, back } = this.view;
		menu(side.chosen.size > 1 && !selected.length && !edit ? side.items() : this.context(), button, back);
	}
	/** What a click with the other button offers. */
	context(): Entry[] {
		const { view: view } = this;
		const { readOnly: off, edit } = view;
		const item = view.selected[0];
		const hasText = !!edit && !getSelection()?.isCollapsed;
		const chat: Entry[] = [...askItems(), '-'];
		if (edit) {
			return [
				{ text: t('ui.cut'), icon: 'cut', key: keyText('Ctrl+X'), off: off || !hasText, act: () => document.execCommand('cut') },
				{ text: t('ui.copy'), icon: 'copy', key: keyText('Ctrl+C'), off: !hasText, act: () => document.execCommand('copy') },
				'-',
				...chat,
				{ text: t('slides.link'), icon: 'link', off: off || !hasText, act: () => this.link() },
				...(view.cells() && !off ? ['-' as const, ...this.gridItems()] : []),
			];
		}
		if (!item) {
			return [...chat, ...view.side.items()];
		}
		const isSingle = view.selected.length === 1;
		return [
			{ text: t('ui.cut'), icon: 'cut', key: keyText('Ctrl+X'), off, act: () => void view.clip.take(true, false) },
			{ text: t('ui.copy'), icon: 'copy', key: keyText('Ctrl+C'), act: () => void view.clip.take(false, false) },
			...this.byFinger(),
			{
				text: t('slides.copy'),
				key: keyText('Ctrl+D'),
				off,
				act: () =>
					void view.clip.again(
						view.selected.map(item => item.id),
						16,
						16,
					),
			},
			'-',
			...chat,
			...(isSingle && item.k === 'picture'
				? [
						{ text: t('slides.swap'), icon: 'image', off, act: () => void this.swap() },
						{ text: t('slides.crop'), icon: 'crop', off, act: () => view.hands.cut() },
					]
				: []),
			...(isSingle && item.k === 'chart' ? [{ text: t('slides.numbers'), icon: 'table', off, act: () => void this.numbers() }] : []),
			...(isSingle && item.k === 'shape' && !item.cx
				? [
						{ text: t('slides.words'), icon: 'text', off, act: () => view.typeInShape(item) },
						{
							text: t('slides.otherShape'),
							icon: 'shapes',
							off,
							act: () =>
								void gallery(view, this.own, geometry => view.paintShapes({ geo: geometry }), false).catch(reportProblem),
						},
					]
				: []),
			...(isSingle
				? [
						{ text: t('slides.alt'), icon: 'comment', off, act: () => altPanel(view, this.own) },
						{ text: t('slides.link'), icon: 'link', off, act: () => this.link() },
					]
				: []),
			'-',
			...(off ? [] : this.order()),
			'-',
			{ text: t('slides.group'), icon: 'group', key: keyText('Ctrl+G'), off: off || isSingle, act: () => this.together() },
			{ text: t('slides.ungroup'), off: off || !view.selected.some(item => item.k === 'group'), act: () => this.apart() },
			'-',
			{ text: t('slides.savePicture'), off: !view.scene, act: () => void view.paper.png() },
			{ text: t('slides.delete'), icon: 'trash', off, act: () => view.deleteSelected() },
		];
	}
}
