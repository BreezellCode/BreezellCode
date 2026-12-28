import type { Fill, LineSet } from '../slides/parts';
import type { Path } from '../slides/shapes';
import type { Turn } from '../slides/motion';
import { formButton, AnchorPlace, checkRow, Child, buttonLine, whenEnter, numberInput, panel, row, select, wideField } from './form';
import { ask, el, keepTypingInField, t } from './kit';
import { inkOf } from './slide-text';
import { SVG_NAMESPACE } from './slide-draw';
import type { View } from './slides';

// --- colours ---
const THEME_COLORS = ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
const USUAL_COLORS = '#c00000 #ff0000 #ffc000 #ffff00 #92d050 #00b050 #00b0f0 #0070c0 #002060 #7030a0'.split(' ');
const brightness = (color: string): number =>
	[1, 3, 5].reduce(
		(sum, start, channel) => sum + (parseInt(color.slice(start, start + 2), 16) / 255) * [0.299, 0.587, 0.114][channel],
		0,
	);
const tones = (color: string): number[] => {
	const light = brightness(color);
	return light > 0.85 ? [-5, -15, -25, -35, -50] : light < 0.15 ? [50, 35, 25, 15, 5] : [80, 60, 40, -25, -50];
};
export interface Palette {
	/** What stands for no colour, or for the colour the file has by itself. */ none?: string;
	auto?: string;
	/** Blends and pictures too. */ rich?: boolean;
	clear?: number;
	onClear?: (n: number) => void;
	more?: Child[];
}
/** The colours of the slide's theme with their tones, the usual ones, and any other. */
export function palette(view: View, at: AnchorPlace, title: string, options: Palette, pick: (fill: Fill | undefined) => void): void {
	const colors = view.look?.colors ?? {};
	const choose = (fill: Fill | undefined) => {
		close();
		pick(fill);
	};
	const chip = (color: string) => {
		const button = el('button', { type: 'button', title: color, 'aria-label': color, onclick: () => choose(color) });
		button.style.background = inkOf(color);
		return button;
	};
	const otherColor = el('input', {
		type: 'color',
		value: '#3b82f6',
		'aria-label': t('ui.otherColor'),
		onchange: () => choose(otherColor.value),
	});
	const transparency = el('input', {
		type: 'range',
		min: '0',
		max: '100',
		value: String(options.clear ?? 0),
		'aria-label': t('slides.clear'),
	});
	const percent = el('span', { class: 'num' }, `${options.clear ?? 0}%`);
	transparency.addEventListener('input', () => {
		percent.textContent = `${transparency.value}%`;
	});
	transparency.addEventListener('change', () => options.onClear?.(+transparency.value));
	transparency.addEventListener('keydown', keepTypingInField);
	const tone = (index: number) =>
		THEME_COLORS.map(name => {
			const tone = tones(colors[name] ?? '#888888')[index];
			return chip(`${name}${tone > 0 ? '+' : ''}${tone}`);
		});
	const blend = (from: string, to: string, angle: number) => {
		const button = el('button', {
			type: 'button',
			'aria-label': t('slides.blend'),
			title: t('slides.blend'),
			onclick: () => choose({ g: [from, to], a: angle }),
		});
		button.style.background = `linear-gradient(${angle + 90}deg,${inkOf(from)},${inkOf(to)})`;
		return button;
	};
	const close = panel(
		at,
		view.back,
		title,
		el(
			'div',
			{ class: 'row' },
			options.none !== undefined && formButton(options.none, () => choose(null), true),
			options.auto !== undefined && formButton(options.auto, () => choose(undefined), true),
		),
		el('small', {}, t('slides.themeColors')),
		el('div', { class: 'swatches' }, ...THEME_COLORS.map(chip)),
		el('div', { class: 'swatches tones' }, ...[0, 1, 2, 3, 4].flatMap(tone)),
		el('small', {}, t('slides.usualColors')),
		el('div', { class: 'swatches' }, ...USUAL_COLORS.map(chip)),
		!!options.rich && el('small', {}, t('slides.blend')),
		!!options.rich &&
			el(
				'div',
				{ class: 'swatches' },
				...['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map(accent => blend(accent, `${accent}+60`, 90)),
				blend('accent1', 'accent2', 45),
				blend('accent3', 'accent4', 45),
				blend('accent5', 'accent6', 45),
				blend('tx2', 'accent1', 90),
			),
		el(
			'div',
			{ class: 'row' },
			otherColor,
			el('span', { class: 'quiet-text' }, t('ui.otherColor')),
			!!options.rich &&
				formButton(
					t('slides.pictureFill'),
					() =>
						void (async () => {
							close();
							const file = await view.pickPicture();
							const picture = file && (await view.clip.usable(file.bytes, file.name));
							if (picture) {
								pick({ p: picture.bytes, kind: picture.kind });
							}
						})(),
					true,
				),
		),
		!!options.onClear && el('div', { class: 'row' }, el('span', {}, t('slides.clear')), transparency, percent),
		...(options.more ?? []),
	);
}
/** The line around a shape or of a line: colour, weight, dashes, and what it ends in. */
export function linePanel(view: View, at: AnchorPlace): void {
	const item = view.selected[0];
	const stroke = item?.l;
	const isLine = !!item?.cx;
	const setLine = (changes: LineSet) => view.paintShapes({ line: changes });
	const heads = [
		['', t('slides.none')],
		['triangle', '▶'],
		['arrow', '→'],
		['stealth', '➤'],
		['diamond', '◆'],
		['oval', '●'],
	] as const;
	const dashes = [
		['solid', '────'],
		['sysDot', '· · · ·'],
		['dash', '– – –'],
		['lgDash', '── ──'],
		['dashDot', '– · –'],
		['lgDashDotDot', '── · ·'],
	] as const;
	palette(
		view,
		at,
		t('slides.line'),
		{
			none: t('slides.noLine'),
			more: [
				row(
					t('slides.lineWeight'),
					numberInput(
						t('slides.lineWeight'),
						stroke ? Math.round(stroke.w * 0.75 * 100) / 100 : 1,
						weight => setLine({ w: weight }),
						{
							min: 0.25,
							max: 60,
							step: 0.25,
						},
					),
					'pt',
				),
				row(
					t('slides.lineDash'),
					select(t('slides.lineDash'), dashes, 'solid', dash => setLine({ dash })),
				),
				...(isLine
					? [
							row(
								t('slides.lineFrom'),
								select(t('slides.lineFrom'), heads, stroke?.head ?? '', head => setLine({ head })),
							),
							row(
								t('slides.lineTo'),
								select(t('slides.lineTo'), heads, stroke?.tail ?? '', tail => setLine({ tail })),
							),
						]
					: []),
			],
		},
		color => view.paintShapes({ line: typeof color === 'string' ? { c: color } : null }),
	);
}

// --- shapes and tables ---
export const FORMS: Record<string, string[]> = Object.fromEntries(
	Object.entries({
		lines: 'line straightConnector1 bentConnector3 curvedConnector3',
		boxes: 'rect roundRect snip1Rect snip2SameRect round1Rect round2SameRect round2DiagRect',
		basic: 'ellipse triangle rtTriangle parallelogram trapezoid diamond pentagon hexagon heptagon octagon decagon dodecagon pie chord teardrop frame halfFrame corner diagStripe plus plaque can cube bevel donut noSmoking blockArc foldedCorner smileyFace heart lightningBolt sun moon cloud arc bracketPair bracePair leftBracket rightBracket leftBrace rightBrace',
		arrows: 'rightArrow leftArrow upArrow downArrow leftRightArrow upDownArrow quadArrow leftRightUpArrow bentArrow uturnArrow leftUpArrow bentUpArrow curvedRightArrow curvedLeftArrow curvedUpArrow curvedDownArrow stripedRightArrow notchedRightArrow homePlate chevron rightArrowCallout downArrowCallout leftArrowCallout upArrowCallout circularArrow',
		maths: 'mathPlus mathMinus mathMultiply mathDivide mathEqual mathNotEqual',
		flow: 'flowChartProcess flowChartAlternateProcess flowChartDecision flowChartInputOutput flowChartPredefinedProcess flowChartInternalStorage flowChartDocument flowChartMultidocument flowChartTerminator flowChartPreparation flowChartManualInput flowChartManualOperation flowChartConnector flowChartOffpageConnector flowChartPunchedCard flowChartPunchedTape flowChartSummingJunction flowChartOr flowChartCollate flowChartSort flowChartExtract flowChartMerge flowChartOnlineStorage flowChartDelay flowChartMagneticTape flowChartMagneticDisk flowChartMagneticDrum flowChartDisplay',
		stars: 'irregularSeal1 irregularSeal2 star4 star5 star6 star7 star8 star10 star12 star16 star24 star32 ribbon2 ribbon ellipseRibbon2 ellipseRibbon verticalScroll horizontalScroll wave doubleWave',
		callouts: 'wedgeRectCallout wedgeRoundRectCallout wedgeEllipseCallout cloudCallout borderCallout1 borderCallout2 borderCallout3',
	}).map(([group, names]) => [group, names.split(' ')]),
);
let knownForms: Record<string, Path[]> | undefined;
/** All ready-made shapes, drawn by their own outlines. */
export async function gallery(view: View, at: AnchorPlace, pick: (kind: string) => void, withLines = true): Promise<void> {
	knownForms ??= await ask<Record<string, Path[]>>('forms', { list: Object.values(FORMS).flat(), w: 20, h: 16 });
	const outlines = knownForms;
	const shapeButton = (kind: string, isOpen: boolean) => {
		const icon = document.createElementNS(SVG_NAMESPACE, 'svg');
		icon.setAttribute('viewBox', '-1 -1 22 18');
		for (const path of outlines[kind] ?? []) {
			const outline = document.createElementNS(SVG_NAMESPACE, 'path');
			outline.setAttribute('d', path.d);
			outline.setAttribute('fill', isOpen || path.fill === 'none' ? 'none' : 'currentColor');
			outline.setAttribute('fill-opacity', '0.14');
			outline.setAttribute('stroke', path.line === false ? 'none' : 'currentColor');
			icon.append(outline);
		}
		const name = kind.replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase();
		return el(
			'button',
			{
				class: 'tool',
				type: 'button',
				title: name,
				'aria-label': name,
				onclick: () => {
					close();
					pick(kind);
				},
			},
			icon as unknown as Node,
		);
	};
	const close = panel(
		at,
		view.back,
		t('slides.shapes'),
		...Object.entries(FORMS)
			.filter(([group]) => withLines || group !== 'lines')
			.flatMap(([group, names]) => [
				el('small', {}, t(`slides.forms.${group}`)),
				el('div', { class: 'gallery' }, ...names.map(name => shapeButton(name, group === 'lines'))),
			]),
	);
}
/** How many rows and columns a new table has. */
export function tablePicker(view: View, at: AnchorPlace, pick: (rows: number, cols: number) => void): void {
	const words = el('div', { class: 'quiet-text' }, t('slides.tableSize'));
	const grid = el('div', { class: 'tablegrid' });
	const mark = (rows: number, cols: number) => {
		[...grid.children].forEach((cell, index) => cell.classList.toggle('on', Math.floor(index / 10) < rows && index % 10 < cols));
		words.textContent = `${cols} × ${rows}`;
	};
	for (let index = 0; index < 80; index++) {
		const rows = Math.floor(index / 10) + 1;
		const cols = (index % 10) + 1;
		grid.append(
			el('button', {
				type: 'button',
				'aria-label': `${cols} × ${rows}`,
				onmouseenter: () => mark(rows, cols),
				onfocus: () => mark(rows, cols),
				onclick: () => {
					close();
					pick(rows, cols);
				},
			}),
		);
	}
	/* a finger slides over them, and what it lifts from is taken */
	let last: HTMLElement | undefined;
	grid.addEventListener(
		'touchmove',
		({ touches: [{ clientX, clientY }] }) => {
			const cell = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
			if (cell && cell.parentElement === grid) {
				last = cell;
				cell.focus();
			}
		},
		{ passive: true },
	);
	grid.addEventListener('touchend', event => {
		if (last) {
			event.preventDefault();
			last.click();
		}
	});
	const close = panel(at, view.back, t('slides.table'), grid, words);
}

// --- texts and links ---
/** Where the text stands in its box, and what the box does with it. */
export function boxPanel(view: View, at: AnchorPlace): void {
	const { body } = view.format.now();
	const key = view.edit?.at ?? view.selected[0]?.id;
	if (!body || !key) {
		return;
	}
	const isCell = key.includes('/');
	const setFrame = (changes: object) => void view.leave().then(() => view.run({ t: 'frame', s: view.slideId, at: key, ...changes }));
	const toCentimetres = (px: number) => Math.round(((px * 2.54) / 96) * 100) / 100;
	const insets = [...body.ins] as [number, number, number, number];
	const side = (index: number, name: string) =>
		row(
			t(`slides.${name}`),
			numberInput(
				t(`slides.${name}`),
				toCentimetres(insets[index]),
				centimetres => {
					insets[index] = (centimetres * 96) / 2.54;
					setFrame({ ins: insets });
				},
				{ max: 20, step: 0.1 },
			),
			'cm',
		);
	panel(
		at,
		view.back,
		t('slides.boxOptions'),
		row(
			t('slides.anchor'),
			select(
				t('slides.anchor'),
				[
					['top', t('slides.top')],
					['middle', t('slides.middle')],
					['bottom', t('slides.bottom')],
				],
				body.anchor,
				anchor => setFrame({ anchor }),
			),
		),
		!isCell &&
			row(
				t('slides.fitText'),
				select(
					t('slides.fitText'),
					[
						['none', t('slides.fitNone')],
						['shrink', t('slides.fitShrink')],
						['grow', t('slides.fitGrow')],
					],
					body.grow ? 'grow' : body.shrink ? 'shrink' : 'none',
					fit => setFrame({ fit }),
				),
			),
		!isCell &&
			row(
				t('slides.columns'),
				numberInput(t('slides.columns'), body.cols ?? 1, cols => setFrame({ cols }), { min: 1, max: 9 }),
			),
		!isCell &&
			row(
				t('slides.direction'),
				select(
					t('slides.direction'),
					[
						['horz', t('slides.across')],
						['eaVert', t('slides.upright')],
						['vert', t('slides.turned')],
						['vert270', t('slides.turnedLeft')],
					],
					body.vert ?? 'horz',
					vert => setFrame({ vert }),
				),
			),
		side(0, 'atLeft'),
		side(1, 'atTop'),
		side(2, 'atRight'),
		side(3, 'atBottom'),
		!isCell && checkRow(t('slides.wrapText'), body.wrap, wrap => setFrame({ wrap })),
	);
}
/** Where a click leads: an address, a slide, or the next one and so on. */
export function linkPanel(view: View, at: AnchorPlace, current: string | null, done: (to: string | null) => void): void {
	const isSlide = !!current?.startsWith('#');
	const url = wideField(t('slides.linkTo'), isSlide ? '' : (current ?? ''));
	const target = select(
		t('slides.linkSlide'),
		[
			['', ''],
			['#next', t('slides.nextSlide')],
			['#prev', t('slides.before')],
			['#first', t('slides.firstSlide')],
			['#last', t('slides.lastSlide')],
			['#end', t('slides.endShow')],
			...view.overview.slides.map((slide, index) => [`#${slide.id}`, t('slides.slide', index + 1)] as const),
		],
		/^#\d+$/.test(current ?? '') ? `#${view.overview.slides[+current!.slice(1) - 1]?.id ?? ''}` : isSlide ? current! : '',
		() => {
			url.value = '';
		},
	);
	const confirm = () => {
		const link = url.value.trim() || target.value;
		close();
		if (link) {
			done(link);
		}
	};
	url.placeholder = 'https://';
	url.addEventListener('input', () => {
		target.value = '';
	});
	whenEnter(url, confirm);
	const close = panel(
		at,
		view.back,
		t('slides.link'),
		row(t('slides.linkTo'), url),
		row(t('slides.linkSlide'), target),
		buttonLine(
			...(current
				? [
						formButton(
							t('slides.unlink'),
							() => {
								close();
								done(null);
							},
							true,
						),
					]
				: []),
			formButton(t('ui.ok'), confirm),
		),
	);
	url.focus();
}
export function altPanel(view: View, at: AnchorPlace): void {
	const item = view.selected[0];
	if (!item) {
		return;
	}
	const field = el('textarea', { class: 'field tall', value: item.alt ?? '', 'aria-label': t('slides.alt') });
	field.addEventListener('keydown', keepTypingInField);
	const confirm = () => {
		close();
		void view.run({ t: 'alt', s: view.slideId, id: item.id, text: field.value.trim() });
	};
	const close = panel(
		at,
		view.back,
		t('slides.alt'),
		el('p', { class: 'quiet-text' }, t('slides.altWhy')),
		field,
		buttonLine(
			formButton(t('ui.cancel'), () => close(), true),
			formButton(t('ui.ok'), confirm),
		),
	);
	field.focus();
}

// --- the slide and the whole presentation ---
export const TURNS = ['none', 'fade', 'push', 'wipe', 'split', 'cover', 'pull', 'zoom', 'flip', 'black', 'cut'];
export const WAYS: Record<string, string[]> = {
	push: ['l', 'r', 'u', 'd'],
	wipe: ['l', 'r', 'u', 'd'],
	cover: ['l', 'r', 'u', 'd'],
	pull: ['l', 'r', 'u', 'd'],
	flip: ['l', 'r'],
};
/** How the slide comes on, for it alone or for all. */
export function turnPanel(view: View, at: AnchorPlace): void {
	const transition: Turn = { ...(view.scene?.turn ?? { k: 'none', ms: 700 }) };
	const chosenIds = view.side.ids();
	const send = (forAll = false) =>
		void view.leave().then(() =>
			view.run({
				t: 'transition',
				ids: forAll ? view.overview.slides.map(slide => slide.id) : chosenIds,
				turn: transition.k === 'none' && transition.after === undefined && !transition.still ? null : transition,
			}),
		);
	const directions = el('div');
	const showDirections = () =>
		directions.replaceChildren(
			...(WAYS[transition.k]
				? [
						row(
							t('slides.goes'),
							select(
								t('slides.goes'),
								WAYS[transition.k].map(direction => [direction, t(`slides.fx.${direction}`)] as const),
								transition.dir ?? 'l',
								direction => {
									transition.dir = direction;
									send();
								},
							),
						),
					]
				: []),
		);
	const advanceAfter = numberInput(
		t('slides.turnAfter'),
		(transition.after ?? 0) / 1000,
		seconds => {
			transition.after = Math.round(seconds * 1000);
			send();
		},
		{ max: 3600, step: 0.5 },
	);
	advanceAfter.disabled = transition.after === undefined;
	showDirections();
	panel(
		at,
		view.back,
		t('slides.turn'),
		row(
			t('slides.turnKind'),
			select(
				t('slides.turnKind'),
				TURNS.map(kind => [kind, t(`slides.turn.${kind}`)] as const),
				TURNS.includes(transition.k) ? transition.k : 'fade',
				kind => {
					transition.k = kind;
					delete transition.dir;
					showDirections();
					send();
				},
			),
		),
		directions,
		row(
			t('slides.fx.ms'),
			numberInput(
				t('slides.fx.ms'),
				transition.ms / 1000,
				seconds => {
					transition.ms = Math.max(10, Math.round(seconds * 1000));
					send();
				},
				{ max: 20, step: 0.1 },
			),
			's',
		),
		checkRow(t('slides.turnClick'), !transition.still, advances => {
			if (advances) {
				delete transition.still;
			} else {
				transition.still = true;
			}
			send();
		}),
		el(
			'div',
			{ class: 'row' },
			checkRow(t('slides.turnAfter'), transition.after !== undefined, advances => {
				advanceAfter.disabled = !advances;
				if (advances) {
					transition.after = Number(advanceAfter.value) * 1000;
				} else {
					delete transition.after;
				}
				send();
			}),
			advanceAfter,
			's',
		),
		buttonLine(formButton(t('slides.forAll'), () => send(true), true)),
	);
}
const PAPER: [string, number, number][] = [
	['16:9', 1280, 720],
	['4:3', 960, 720],
	['16:10', 960, 600],
	['A4', 1040, 720],
	['A4 ↕', 720, 1040],
	['1:1', 720, 720],
	['9:16', 720, 1280],
];
export function sizePanel(view: View, at: AnchorPlace): void {
	const toCentimetres = (pixels: number) => Math.round(((pixels * 2.54) / 96) * 10) / 10;
	let { w, h } = view.overview;
	const widthField = numberInput(
		t('slides.width'),
		toCentimetres(w),
		centimetres => {
			w = (centimetres * 96) / 2.54;
		},
		{ min: 2.6, max: 142, step: 0.1 },
	);
	const heightField = numberInput(
		t('slides.height'),
		toCentimetres(h),
		centimetres => {
			h = (centimetres * 96) / 2.54;
		},
		{ min: 2.6, max: 142, step: 0.1 },
	);
	const setSize = (width: number, height: number) => {
		close();
		void view.leave().then(() => view.run({ t: 'slideSize', w: width, h: height }));
	};
	const close = panel(
		at,
		view.back,
		t('slides.slideSize'),
		el('div', { class: 'row wraps' }, ...PAPER.map(([name, width, height]) => formButton(name, () => setSize(width, height), true))),
		row(t('slides.width'), widthField, 'cm'),
		row(t('slides.height'), heightField, 'cm'),
		buttonLine(
			formButton(t('ui.ok'), () => {
				widthField.dispatchEvent(new Event('change'));
				heightField.dispatchEvent(new Event('change'));
				setSize(w, h);
			}),
		),
	);
}
/** Date, number and words at the foot of the slides. */
export function footPanel(view: View, at: AnchorPlace): void {
	const items = view.scene?.items ?? [];
	const placeholder = (kind: string) => items.find(item => item.ph === kind && !item.fixed);
	const words = (kind: string) =>
		placeholder(kind)
			?.b?.paras.flatMap(paragraph => paragraph.runs.map(run => run.t))
			.join('') ?? '';
	const isAuto = !!placeholder('dt')?.b?.paras.some(paragraph => paragraph.runs.some(run => run.atom));
	const date = wideField(t('slides.date'), words('dt') || new Date().toLocaleDateString(document.documentElement.lang || undefined));
	const footer = wideField(t('slides.footer'), words('ftr'));
	const shown = { dt: !!placeholder('dt'), auto: !placeholder('dt') || isAuto, no: !!placeholder('sldNum'), ftr: !!placeholder('ftr') };
	const send = (ids: number[]) => {
		close();
		void view.leave().then(() =>
			view.run({
				t: 'footer',
				ids,
				no: shown.no,
				text: shown.ftr && footer.value.trim() ? footer.value.trim() : null,
				date: shown.dt ? { text: date.value, ...(shown.auto ? { auto: true } : {}) } : null,
			}),
		);
	};
	const close = panel(
		at,
		view.back,
		t('slides.foot'),
		checkRow(t('slides.date'), shown.dt, isOn => {
			shown.dt = isOn;
		}),
		el('div', { class: 'row' }, date),
		checkRow(t('slides.dateAuto'), shown.auto, isOn => {
			shown.auto = isOn;
		}),
		checkRow(t('slides.slideNumber'), shown.no, isOn => {
			shown.no = isOn;
		}),
		checkRow(t('slides.footer'), shown.ftr, isOn => {
			shown.ftr = isOn;
		}),
		el('div', { class: 'row' }, footer),
		buttonLine(
			formButton(t('slides.forThis'), () => send(view.side.ids()), true),
			formButton(t('slides.forAll'), () => send(view.overview.slides.map(slide => slide.id))),
		),
	);
	footer.addEventListener('input', () => {
		shown.ftr = !!footer.value.trim();
	});
}
/** Ready-made sets of colours and pairs of fonts for all slides. */
const COLOR_SETS: string[] = [
	'ffffff 000000 e7e6e6 44546a 4472c4 ed7d31 a5a5a5 ffc000 5b9bd5 70ad47',
	'ffffff 1f2a37 f1f5f4 1f5f54 1f5f54 e2552b 3d7ea6 f0b429 7a9e7e 8a5a83',
	'ffffff 22223b f2e9e4 4a4e69 4a4e69 c9ada7 9a8c98 e07a5f 81b29a f2cc8f',
	'ffffff 0b132b e8f1f2 13315c 13315c 0fa3b1 f7a072 eddea4 b5e2fa 5f0f40',
	'fffdf7 2b2118 f3e9dc 5e3023 c08552 895737 5e3023 dab49d 7f9172 283d3b',
	'ffffff 101010 ededed 303030 d7263d 1b998b 2e294e f46036 c5d86d 7d7d7d',
	'14181f f4f6f8 232a34 c9d3df 5aa9e6 ff6392 ffe45e 7fc8f8 9bdeac f9a03f',
	'1d1a26 f7f3ff 2c2740 d9cfff a78bfa f472b6 34d399 fbbf24 60a5fa fb7185',
];
const FONT_PAIRS: [string, string, string?][] = [
	['Calibri Light', 'Calibri'],
	['Arial', 'Arial', '微軟正黑體'],
	['Georgia', 'Verdana', '微軟正黑體'],
	['Cambria', 'Calibri', '新細明體'],
	['Times New Roman', 'Times New Roman', '標楷體'],
	['Segoe UI', 'Segoe UI', '微软雅黑'],
	['Verdana', 'Verdana', 'Yu Gothic'],
	['Arial', 'Arial', '맑은 고딕'],
];
export function themePanel(view: View, at: AnchorPlace): void {
	const names = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
	const send = (changes: object) => void view.leave().then(() => view.run({ t: 'theme', s: view.slideId, ...changes }));
	const sets = COLOR_SETS.map((colorSet, index) => {
		const colors = colorSet.split(' ').map(hex => `#${hex}`);
		const button = el(
			'button',
			{
				class: 'set',
				type: 'button',
				'aria-label': `${t('slides.themeColors')} ${index + 1}`,
				onclick: () => send({ colors: Object.fromEntries(names.map((name, index) => [name, colors[index]])) }),
			},
			...colors.map(color => {
				const swatch = el('i');
				swatch.style.background = color;
				return swatch;
			}),
		);
		return button;
	});
	const colorInputs = names.map((name, index) => {
		const input = el('input', {
			type: 'color',
			value: view.look?.colors[THEME_COLORS[index]] ?? '#888888',
			title: t(`slides.ink.${THEME_COLORS[index]}`),
			'aria-label': t(`slides.ink.${THEME_COLORS[index]}`),
			onchange: () => send({ colors: { [name]: input.value } }),
		});
		return input;
	});
	panel(
		at,
		view.back,
		t('slides.theme'),
		el('small', {}, t('slides.themeColors')),
		el('div', { class: 'sets' }, ...sets),
		el('div', { class: 'swatches' }, ...colorInputs),
		el('small', {}, t('slides.themeFonts')),
		el(
			'div',
			{ class: 'fonts' },
			...FONT_PAIRS.map(([major, minor, eastAsian]) => {
				const button = el(
					'button',
					{ type: 'button', onclick: () => send({ fonts: { major, minor, ...(eastAsian ? { ea: eastAsian } : {}) } }) },
					el('span', {}, major),
					el('small', {}, eastAsian ? `${minor} · ${eastAsian}` : minor),
				);
				(button.firstElementChild as HTMLElement).style.fontFamily = `"${major}"`;
				return button;
			}),
		),
	);
}
