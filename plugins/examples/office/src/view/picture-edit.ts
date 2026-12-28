import {
	Box,
	covers,
	isCover,
	largestCropBox,
	inverse,
	isPlain,
	Light,
	Mark,
	Matrix,
	multiply,
	Op,
	PLAIN,
	Placed,
	transformPoint,
	IDENTITY,
	rotation,
	scaleOf,
	State,
} from '../picture/edits';
import { letterSize, lineWidth } from '../picture/plan';
import { clamp, snapLine } from './geometry';
import { colors, el, keepTypingInField, divider, t, tool } from './kit';
import { boxOf, canCopy, fontOf, hits, Source } from './picture-draw';
import { slideByFinger } from './picture-fingers';
import { onPhone } from './touch';

/** What a way of editing knows of the page around it. Lengths on the screen are those of the canvas. */
export interface Desk {
	readonly state: State;
	readonly source: Source;
	readonly stage: HTMLElement;
	/** From the picture to the canvas. */
	readonly view: Matrix;
	/** Canvas pixels for one of the page. */
	readonly dots: number;
	/** The next number for something drawn. */
	readonly next: number;
	run(o: Op): void;
	/** An edit that goes on changing: done when it rests. */
	later(o: Op): void;
	draw(): void;
	leave(): void;
	/** The marked part as a new file, or on the clipboard. */
	keep(o: Op): void;
	copy(o: Op | undefined): void;
	/** Brings what is being written into sight; without it, what was to be seen before. */
	look(): void;
}
export interface Drag {
	move(x: number, y: number, e: PointerEvent): void;
	end(done: boolean): void;
}
export interface Mode {
	readonly name: 'crop' | 'light' | 'draw';
	readonly strip: HTMLElement;
	/** What is shown meanwhile. */
	readonly state: State;
	/** How the picture lies turned under its frame. */
	readonly turnMatrix: Matrix;
	readonly without?: number;
	/** What is marked. */
	readonly part?: Op;
	/** What is being written, in the picture, and how large its letters are there. */
	readonly focus?: Box & { letter: number };
	over?(x: CanvasRenderingContext2D, v: Matrix): void;
	/** Points are pixels of the picture; nothing: the picture itself is moved. */
	down?(x: number, y: number, e: PointerEvent): Drag | undefined;
	cursor?(x: number, y: number): string;
	twice?(x: number, y: number): boolean;
	key?(e: KeyboardEvent): boolean;
	/** The picture is another one now. */
	renew(): void;
	/** Ends it, with what was made or without. */
	end(done: boolean): void;
}
const blend = (from: Box, to: Box, part: number): Box => ({
	x: from.x + (to.x - from.x) * part,
	y: from.y + (to.y - from.y) * part,
	w: from.w + (to.w - from.w) * part,
	h: from.h + (to.h - from.h) * part,
});
/** How near is near enough, in points: a finger covers more than an arrow. */
const reachOf = (arrow: number, finger: number): number => (onPhone() ? finger : arrow);
/** A slider with its name and its number; a double click on it goes back to the middle. On a phone with a button for one step at each end. */
function slider(
	text: string,
	from: number,
	to: number,
	step: number,
	unit: string,
	onChange: (v: number) => void,
	onRest: () => void = () => {},
): { row: HTMLElement; put(v: number): void } {
	const input = el('input', { type: 'range', min: String(from), max: String(to), step: String(step), 'aria-label': text, title: text });
	const output = el('output', {});
	const setValue = (value: number) => {
		input.value = String(value);
		output.textContent = `${value > 0 && from < 0 ? '+' : ''}${value}${unit}`;
		input.style.setProperty('--at', `${((value - from) / (to - from)) * 100}%`);
	};
	input.addEventListener('input', () => {
		setValue(+input.value);
		onChange(+input.value);
	});
	input.addEventListener('change', onRest);
	input.addEventListener('dblclick', () => {
		setValue(0);
		onChange(0);
		onRest();
	});
	input.addEventListener('keydown', event => {
		if (/^(Arrow|Home|End|Page)/.test(event.key)) {
			event.stopPropagation();
		}
	});
	setValue(0);
	if (!onPhone()) {
		return { row: el('label', { class: 'slide' }, el('span', {}, text), input, output), put: setValue };
	}
	slideByFinger(input);
	const stepBy = (sign: 1 | -1) =>
		tool(sign < 0 ? 'minus' : 'plus', `${text} ${sign < 0 ? '−' : '+'}`, () => {
			setValue(clamp(+(+input.value + sign * step).toFixed(1), from, to));
			onChange(+input.value);
			onRest();
		});
	return { row: el('div', { class: 'slide' }, el('span', {}, text), stepBy(-1), input, stepBy(1), output), put: setValue };
}
const endButtons = (desk: Desk, extras: (HTMLElement | false)[], done: () => void): HTMLElement[] => {
	const buttons = [
		el('span', { class: 'gap' }),
		...extras.filter(extra => !!extra),
		el('button', { class: 'do quiet', type: 'button', title: 'Esc', onclick: () => desk.leave() }, t('ui.cancel')),
		el('button', { class: 'do', type: 'button', title: 'Enter', onclick: done }, t('picture.done')),
	];
	return onPhone() ? [el('div', { class: 'ends' }, ...buttons)] : buttons;
};

// --- crop and straighten ---
const RATIOS: [string, number][] = [
	['1:1', 1],
	['4:3', 4 / 3],
	['3:2', 3 / 2],
	['16:9', 16 / 9],
];
export class Crop implements Mode {
	readonly name = 'crop';
	readonly strip: HTMLElement;
	private base!: { w: number; h: number; m: Matrix };
	private again = false;
	private frame!: Box;
	private turn = 0;
	private ratio = 0;
	private tall = false;
	/** The frame as it was set by hand; a turned picture may have less room. */
	private wish!: Box;
	private fine = false;
	private readonly size = el('span', { class: 'about' });
	private readonly ratios: HTMLElement;
	private readonly level: ReturnType<typeof slider>;
	constructor(private readonly desk: Desk) {
		this.level = slider(
			t('picture.straighten'),
			-45,
			45,
			0.1,
			'°',
			degrees => {
				this.fine = true;
				this.turnTo(degrees);
			},
			() => {
				this.fine = false;
				desk.draw();
			},
		);
		this.ratios = el(
			'span',
			{ class: 'seg' },
			...([[t('picture.free'), 0], [t('picture.original'), -1], ...RATIOS] as [string, number][]).map(([label, ratio]) =>
				el('button', { class: 'tool words', type: 'button', 'data-r': String(ratio), onclick: () => this.take(ratio) }, label),
			),
			tool('swap', t('picture.swap'), () => {
				this.tall = !this.tall;
				this.take(this.ratio);
			}),
		);
		this.strip = el(
			'div',
			{ class: 'strip' },
			this.ratios,
			divider(),
			this.level.row,
			!onPhone() && this.size,
			...endButtons(
				desk,
				[
					onPhone() && this.size,
					canCopy && tool('copy', t('picture.copyPart'), () => desk.copy(this.part)),
					tool('save', t('picture.keepPart'), () => desk.keep(this.part ?? { t: 'crop', ...this.frame })),
				],
				() => this.end(true),
			),
		);
		this.renew();
	}
	renew(): void {
		const state = this.desk.state;
		const before = state.before;
		this.again = !!before;
		this.base = before ?? state;
		this.frame = before
			? { x: before.crop.x, y: before.crop.y, w: before.crop.w, h: before.crop.h }
			: { x: 0, y: 0, w: state.w, h: state.h };
		this.turn = before?.crop.turn ?? 0;
		this.wish = this.frame;
		this.ratio = 0;
		this.level.put(this.turn);
		this.showSize();
	}
	get turnMatrix(): Matrix {
		return this.turn ? rotation(this.turn, this.base.w / 2, this.base.h / 2) : IDENTITY;
	}
	get state(): State {
		return { ...this.desk.state, w: this.base.w, h: this.base.h, m: multiply(this.turnMatrix, this.base.m) };
	}
	private showSize(): void {
		this.size.textContent = `${Math.round(this.frame.w)} × ${Math.round(this.frame.h)}`;
		for (const button of this.ratios.querySelectorAll<HTMLElement>('[data-r]')) {
			button.classList.toggle('on', +button.dataset.r! === this.ratio);
		}
	}
	private put(frame: Box): void {
		this.frame = frame;
		this.showSize();
		this.desk.draw();
	}
	private fits(frame: Box): boolean {
		return covers(this.base.w, this.base.h, this.turn, frame, 0.01);
	}
	/** As far as it goes from one frame to another. */
	private reach(from: Box, to: Box): Box {
		if (this.fits(to)) {
			return to;
		}
		let low = 0;
		let high = 1;
		for (let i = 0; i < 24; i++) {
			const middle = (low + high) / 2;
			if (this.fits(blend(from, to, middle))) {
				low = middle;
			} else {
				high = middle;
			}
		}
		return blend(from, to, low);
	}
	private get aspect(): number {
		const { w: width, h: height } = this.base;
		const ratio = this.ratio < 0 ? width / height : this.ratio;
		return !ratio ? 0 : this.tall ? 1 / ratio : ratio;
	}
	private take(ratio: number): void {
		this.ratio = ratio;
		const { w: width, h: height } = this.base;
		if (this.aspect) {
			const box = largestCropBox(width, height, this.turn, this.aspect);
			this.wish = { x: (width - box.w) / 2, y: (height - box.h) / 2, ...box };
			this.put(this.wish);
		} else {
			this.showSize();
		}
	}
	private turnTo(degrees: number): void {
		this.turn = degrees;
		const { w: width, h: height } = this.base;
		const middle: Box = { x: width / 2, y: height / 2, w: 0, h: 0 };
		this.put(this.reach(middle, this.wish));
	}
	get part(): Op | undefined {
		const { frame: frame, turn, base } = this;
		const x = Math.max(0, Math.round(frame.x));
		const y = Math.max(0, Math.round(frame.y));
		const rounded = turn
			? { x: Math.ceil(frame.x - 0.01), y: Math.ceil(frame.y - 0.01), w: Math.floor(frame.w + 0.01), h: Math.floor(frame.h + 0.01) }
			: { x, y, w: Math.min(base.w - x, Math.round(frame.w)), h: Math.min(base.h - y, Math.round(frame.h)) };
		return !this.again && !turn && !x && !y && rounded.w === base.w && rounded.h === base.h
			? undefined
			: { t: 'crop', ...rounded, ...(turn ? { turn } : {}), ...(this.again ? { again: true } : {}) };
	}
	end(isDone: boolean): void {
		if (isDone) {
			const op = this.part;
			const cropBefore = this.desk.state.before?.crop;
			if (
				op &&
				!(
					op.t === 'crop' &&
					cropBefore &&
					cropBefore.x === op.x &&
					cropBefore.y === op.y &&
					cropBefore.w === op.w &&
					cropBefore.h === op.h &&
					cropBefore.turn === (op.turn ?? 0)
				)
			) {
				this.desk.run(op);
			}
			this.desk.leave();
		}
	}

	over(ctx: CanvasRenderingContext2D, view: Matrix): void {
		const { frame: frame, desk } = this;
		const [left, top] = transformPoint(view, frame.x, frame.y);
		const [right, bottom] = transformPoint(view, frame.x + frame.w, frame.y + frame.h);
		const dots = desk.dots;
		const width = right - left;
		const height = bottom - top;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.fillStyle = '#0009';
		ctx.beginPath();
		ctx.rect(0, 0, ctx.canvas.width, ctx.canvas.height);
		ctx.rect(left, top, width, height);
		ctx.fill('evenodd');
		ctx.lineWidth = Math.max(1, Math.round(dots));
		ctx.strokeStyle = '#ffffff66';
		ctx.beginPath();
		for (let i = 1, parts = this.fine ? 9 : 3; i < parts; i++) {
			const lineX = Math.round(left + (width * i) / parts) + 0.5;
			const lineY = Math.round(top + (height * i) / parts) + 0.5;
			ctx.moveTo(lineX, top);
			ctx.lineTo(lineX, bottom);
			ctx.moveTo(left, lineY);
			ctx.lineTo(right, lineY);
		}
		ctx.stroke();
		ctx.strokeStyle = '#fff';
		ctx.strokeRect(left, top, width, height);
		const cornerLength = Math.min(18 * dots, width / 3, height / 3);
		ctx.lineWidth = 3.5 * dots;
		ctx.lineCap = 'butt';
		ctx.beginPath();
		for (const [x, y, inX, inY] of [
			[left, top, 1, 1],
			[right, top, -1, 1],
			[left, bottom, 1, -1],
			[right, bottom, -1, -1],
		]) {
			ctx.moveTo(x + inX * cornerLength, y);
			ctx.lineTo(x - inX * 1.75 * dots, y);
			ctx.moveTo(x, y);
			ctx.lineTo(x, y + inY * cornerLength);
		}
		if (width > cornerLength * 5) {
			for (const y of [top, bottom]) {
				ctx.moveTo(left + width / 2 - cornerLength * 0.7, y);
				ctx.lineTo(left + width / 2 + cornerLength * 0.7, y);
			}
		}
		if (height > cornerLength * 5) {
			for (const x of [left, right]) {
				ctx.moveTo(x, top + height / 2 - cornerLength * 0.7);
				ctx.lineTo(x, top + height / 2 + cornerLength * 0.7);
			}
		}
		ctx.shadowColor = '#000a';
		ctx.shadowBlur = 3 * dots;
		ctx.stroke();
		ctx.shadowBlur = 0;
		ctx.shadowColor = 'transparent';
	}
	/** Which side of the frame is at a point: -1, 0 or 1 across and down; nothing outside of it. */
	private side(x: number, y: number): [number, number] | undefined {
		const { frame: frame } = this;
		const scale = this.desk.dots / this.desk.view[0];
		const reach = reachOf(14, 24) * scale;
		const reachX = Math.min(reach, frame.w / 3);
		const reachY = Math.min(reach, frame.h / 3);
		if (x < frame.x - reach || y < frame.y - reach || x > frame.x + frame.w + reach || y > frame.y + frame.h + reach) {
			return undefined;
		}
		return [
			x < frame.x + reachX ? -1 : x > frame.x + frame.w - reachX ? 1 : 0,
			y < frame.y + reachY ? -1 : y > frame.y + frame.h - reachY ? 1 : 0,
		];
	}
	cursor(x: number, y: number): string {
		const side = this.side(x, y);
		return !side
			? ''
			: !side[0] && !side[1]
				? 'move'
				: !side[0]
					? 'ns-resize'
					: !side[1]
						? 'ew-resize'
						: side[0] === side[1]
							? 'nwse-resize'
							: 'nesw-resize';
	}
	down(startX: number, startY: number): Drag | undefined {
		const side = this.side(startX, startY);
		if (!side) {
			return undefined;
		}
		const frame = this.frame;
		const [sideX, sideY] = side;
		if (onPhone() && !sideX && !sideY && frame.w >= this.base.w - 1 && frame.h >= this.base.h - 1) {
			/* it has nowhere to go: the finger moves the picture */
			return undefined;
		}
		const least = Math.max(1, (reachOf(20, 44) * this.desk.dots) / this.desk.view[0]);
		const before = [this.frame, this.wish] as const;
		return {
			end: isDone => {
				if (!isDone) {
					[this.frame, this.wish] = before;
				}
				this.put(this.frame);
			},
			move: (x, y) => {
				const dx = x - startX;
				const dy = y - startY;
				let pulled: Box;
				if (!sideX && !sideY) {
					pulled = this.reach(frame, { ...frame, x: frame.x + dx });
					pulled = this.reach(pulled, { ...pulled, y: frame.y + dy });
				} else {
					const width = Math.max(least, frame.w + sideX * dx);
					const height = Math.max(least, frame.h + sideY * dy);
					const aspect = this.aspect;
					if (aspect) {
						const fullWidth = !sideX ? height * aspect : !sideY ? width : Math.max(width, height * aspect);
						const fullHeight = fullWidth / aspect;
						pulled = this.reach(frame, {
							x: sideX < 0 ? frame.x + frame.w - fullWidth : sideX ? frame.x : frame.x + (frame.w - fullWidth) / 2,
							y: sideY < 0 ? frame.y + frame.h - fullHeight : sideY ? frame.y : frame.y + (frame.h - fullHeight) / 2,
							w: fullWidth,
							h: fullHeight,
						});
					} else {
						pulled = this.reach(frame, {
							...frame,
							x: sideX < 0 ? frame.x + frame.w - width : frame.x,
							w: sideX ? width : frame.w,
						});
						pulled = this.reach(pulled, {
							...pulled,
							y: sideY < 0 ? frame.y + frame.h - height : frame.y,
							h: sideY ? height : frame.h,
						});
					}
				}
				this.wish = pulled;
				this.put(pulled);
			},
		};
	}
	key(event: KeyboardEvent): boolean {
		if (event.key === 'Enter') {
			this.end(true);
			return true;
		}
		return false;
	}
}

// --- light and colour ---
export class Lights implements Mode {
	readonly name = 'light';
	readonly strip: HTMLElement;
	readonly turnMatrix = IDENTITY;
	private hidden = false;
	private readonly rows: [keyof Light, ReturnType<typeof slider>][] = [];
	private readonly looks: [keyof Light, HTMLElement][] = [];
	/** On a phone one slider is there at a time; these choose which, and say what the others are at. */
	private readonly choices: [keyof Light, HTMLElement][] = [];
	private readonly back: HTMLButtonElement;
	constructor(private readonly desk: Desk) {
		const setLight = (name: keyof Light, value: number | boolean) => {
			desk.later({ t: 'light', light: { ...desk.state.light, [name]: value } });
			this.said();
		};
		const rows = (['brightness', 'contrast', 'saturation', 'warmth', 'sharpness'] as const).map(name => {
			const control = slider(t(`picture.${name}`), name === 'sharpness' ? 0 : -100, 100, 1, '', value => setLight(name, value));
			this.rows.push([name, control]);
			return control.row;
		});
		for (const name of ['grey', 'sepia', 'invert'] as const) {
			this.looks.push([
				name,
				el(
					'button',
					{ class: 'tool words', type: 'button', onclick: () => setLight(name, !desk.state.light[name]) },
					t(`picture.${name}`),
				),
			]);
		}
		const setHidden = (isHidden: boolean) => {
			this.hidden = isHidden;
			desk.draw();
		};
		const eyeButton = tool('eye', t('picture.compare'), () => {});
		eyeButton.classList.add('hold');
		eyeButton.addEventListener('pointerdown', () => {
			setHidden(true);
			const onLift = () => {
				removeEventListener('pointerup', onLift);
				removeEventListener('pointercancel', onLift);
				setHidden(false);
			};
			addEventListener('pointerup', onLift);
			addEventListener('pointercancel', onLift);
		});
		this.back = tool('reset', t('picture.lightReset'), () => {
			desk.later({ t: 'light', light: PLAIN });
			this.said();
			this.renew();
		});
		const looks = this.looks.map(look => look[1]);
		this.strip = el(
			'div',
			{ class: 'strip' },
			...(onPhone()
				? [el('div', { class: 'seg' }, ...this.chooser(), divider(), ...looks), ...rows]
				: [...rows, el('span', { class: 'seg' }, ...looks)]),
			...endButtons(desk, [eyeButton, this.back], () => desk.leave()),
		);
		this.strip.querySelector('.do.quiet')!.remove();
		this.renew();
	}
	private chooser(): HTMLElement[] {
		const choose = (chosen: keyof Light) => {
			for (const [index, [name, { row }]] of this.rows.entries()) {
				row.hidden = name !== chosen;
				this.choices[index][1].classList.toggle('on', name === chosen);
			}
		};
		for (const [name] of this.rows) {
			this.choices.push([
				name,
				el('button', { class: 'tool words', type: 'button', onclick: () => choose(name) }, t(`picture.${name}`), el('small')),
			]);
		}
		choose(this.rows[0][0]);
		return this.choices.map(choice => choice[1]);
	}
	get state(): State {
		const state = this.desk.state;
		return this.hidden ? { ...state, light: PLAIN } : state;
	}
	private said(): void {
		const light = this.desk.state.light;
		this.back.disabled = isPlain(light);
		for (const [name, button] of this.looks) {
			button.classList.toggle('on', !!light[name]);
			button.setAttribute('aria-pressed', String(!!light[name]));
		}
		for (const [name, button] of this.choices) {
			const value = light[name] as number;
			button.lastElementChild!.textContent = value > 0 ? `+${value}` : value ? String(value) : '';
		}
	}
	renew(): void {
		for (const [name, control] of this.rows) {
			control.put(this.desk.state.light[name] as number);
		}
		this.said();
	}
	end(): void {}
}

// --- drawing over it ---
type Kind = Mark['k'] | 'pointer';
const INK_COLORS = ['#e5342a', '#ffd400', '#2f9e44', '#1c7ed6', '#000000', '#ffffff'];
const KINDS: [Kind, string][] = [
	['pointer', 'pointer'],
	['pen', 'pen'],
	['marker', 'marker'],
	['line', 'line'],
	['arrow', 'arrow'],
	['box', 'box'],
	['ellipse', 'ellipse'],
	['text', 'text'],
	['mosaic', 'mosaic'],
	['blur', 'blur'],
];
/** Stays as it was chosen, for the next picture too. */
const chosen = { kind: 'pen' as Kind, ink: INK_COLORS[0], marker: INK_COLORS[1], size: 2, filled: false };
export class Drawing implements Mode {
	readonly name = 'draw';
	readonly strip: HTMLElement;
	readonly turnMatrix = IDENTITY;
	private selectedId?: number;
	/** What is being drawn or moved, before it is done. */
	private draft?: Placed;
	private writing?: { box: HTMLTextAreaElement; p: Placed; had: boolean };
	private readonly kinds: HTMLElement;
	private readonly inks: HTMLElement;
	private readonly sizes: HTMLElement;
	private readonly fill: HTMLElement;
	private readonly drop: HTMLButtonElement;
	constructor(private readonly desk: Desk) {
		this.kinds = el(
			'span',
			{ class: 'seg' },
			...KINDS.map(([kind, iconName]) => {
				const button = tool(iconName, t(`picture.tool.${kind}`), () => {
					this.close();
					chosen.kind = kind;
					if (kind !== 'pointer') {
						this.selectedId = undefined;
					}
					this.said();
					desk.draw();
				});
				button.dataset.k = kind;
				return button;
			}),
		);
		this.inks = el(
			'span',
			{ class: 'inks' },
			...INK_COLORS.map(ink => {
				const dot = el('button', {
					class: 'dot',
					type: 'button',
					title: ink,
					'aria-label': ink,
					'data-c': ink,
					onmousedown: (event: Event) => event.preventDefault(),
					onclick: () => this.setColor(ink),
				});
				dot.style.background = ink;
				return dot;
			}),
			tool('brush', t('ui.otherColor'), event =>
				colors(event.currentTarget as HTMLElement, t('ui.cancel'), color => {
					if (color) {
						this.setColor(color);
					}
				}),
			),
		);
		this.sizes = el(
			'span',
			{ class: 'sizes' },
			...[1, 2, 3, 4].map(step =>
				el(
					'button',
					{
						class: 'tool',
						type: 'button',
						title: t('picture.size', step),
						'aria-label': t('picture.size', step),
						'data-n': String(step),
						onmousedown: (event: Event) => event.preventDefault(),
						onclick: () => this.setSize(step),
					},
					el('i', { class: `s${step}` }),
				),
			),
		);
		this.fill = tool('fill', t('picture.filled'), () => {
			chosen.filled = !chosen.filled;
			this.change(mark => (mark.k === 'box' || mark.k === 'ellipse' ? { ...mark, filled: chosen.filled } : mark));
			this.said();
		});
		this.drop = tool('trash', t('picture.eraseIt'), () => this.erase());
		this.strip = el(
			'div',
			{ class: 'strip' },
			this.kinds,
			divider(),
			this.inks,
			divider(),
			...(onPhone()
				? endButtons(desk, [this.sizes, this.fill, this.drop], () => desk.leave())
				: [this.sizes, this.fill, this.drop, ...endButtons(desk, [], () => desk.leave())]),
		);
		this.strip.querySelector('.do.quiet')!.remove();
		this.said();
	}
	private get mark(): Placed | undefined {
		return this.selectedId === undefined
			? undefined
			: this.draft?.id === this.selectedId
				? this.draft
				: this.desk.state.marks.find(placed => placed.id === this.selectedId);
	}
	get without(): number | undefined {
		return this.writing?.p.id;
	}
	get focus(): (Box & { letter: number }) | undefined {
		const { writing } = this;
		if (writing?.p.mark.k !== 'text') {
			return undefined;
		}
		const { mark } = writing.p;
		const box = boxOf({ ...mark, text: mark.text || ' ' });
		const matrix = this.from(writing.p);
		const [x1, y1] = transformPoint(matrix, box.x, box.y);
		const [x2, y2] = transformPoint(matrix, box.x + box.w, box.y + box.h);
		return { ...boxBetween(x1, y1, x2, y2, false), letter: mark.size * scaleOf(matrix) };
	}
	get state(): State {
		const state = this.desk.state;
		const draft = this.draft;
		if (!draft) {
			return state;
		}
		const index = state.marks.findIndex(placed => placed.id === draft.id);
		return { ...state, marks: index < 0 ? [...state.marks, draft] : state.marks.map((placed, at) => (at === index ? draft : placed)) };
	}
	private said(): void {
		const mark = this.mark?.mark;
		const kind = mark?.k ?? chosen.kind;
		const ink = mark && 'color' in mark ? mark.color : kind === 'marker' ? chosen.marker : chosen.ink;
		const isCover = kind === 'mosaic' || kind === 'blur';
		for (const button of this.kinds.children) {
			const isOn = (button as HTMLElement).dataset.k === chosen.kind;
			button.classList.toggle('on', isOn);
			button.setAttribute('aria-pressed', String(isOn));
		}
		for (const button of this.inks.children) {
			button.classList.toggle('on', (button as HTMLElement).dataset.c === ink);
		}
		const { w: width, h: height } = this.desk.state;
		const weight =
			mark && 'width' in mark
				? mark.width / lineWidth(width, height, 1)
				: mark?.k === 'text'
					? mark.size / letterSize(width, height, 1)
					: 0;
		const step = weight
			? [1, 2, 3, 4].reduce((best, other) => {
					const distance = (candidate: number) =>
						Math.abs(
							Math.log(
								weight *
									(mark!.k === 'text'
										? letterSize(width, height, 1) / letterSize(width, height, candidate)
										: lineWidth(width, height, 1) / lineWidth(width, height, candidate)),
							),
						);
					return distance(other) < distance(best) ? other : best;
				})
			: chosen.size;
		for (const button of this.sizes.children) {
			button.classList.toggle('on', +(button as HTMLElement).dataset.n! === step);
		}
		this.inks.classList.toggle('off', isCover);
		this.sizes.classList.toggle('off', isCover);
		this.fill.hidden = kind !== 'box' && kind !== 'ellipse';
		this.fill.classList.toggle('on', mark && 'filled' in mark ? !!mark.filled : chosen.filled);
		this.drop.hidden = !this.mark;
		this.strip.classList.toggle('writing', !!this.writing);
	}
	/** Changes what is selected, or what is being written. */
	private change(edit: (m: Mark) => Mark): void {
		const writing = this.writing;
		if (writing) {
			writing.p = { ...writing.p, mark: edit(writing.p.mark) };
			this.lay();
			return;
		}
		const placed = this.mark;
		const changed = placed && edit(placed.mark);
		if (placed && changed !== placed.mark) {
			this.desk.run({ t: 'draw', id: placed.id, mark: changed! });
		}
	}
	private setColor(color: string): void {
		if ((this.mark?.mark.k ?? chosen.kind) === 'marker') {
			chosen.marker = color;
		} else {
			chosen.ink = color;
		}
		this.change(mark => ('color' in mark ? { ...mark, color } : mark));
		this.said();
	}
	private setSize(step: number): void {
		chosen.size = step;
		const { w: width, h: height } = this.desk.state;
		this.change(mark =>
			mark.k === 'text'
				? { ...mark, size: letterSize(width, height, step) }
				: 'width' in mark
					? { ...mark, width: lineWidth(width, height, step) * (mark.k === 'marker' ? 4 : 1) }
					: mark,
		);
		this.said();
	}
	private pick(id: number | undefined): void {
		this.selectedId = id;
		this.said();
		this.desk.draw();
	}
	private erase(): void {
		if (this.selectedId !== undefined) {
			this.desk.run({ t: 'erase', id: this.selectedId });
			this.pick(undefined);
		}
	}
	renew(): void {
		this.draft = undefined;
		if (!this.mark) {
			this.selectedId = undefined;
		}
		this.said();
	}
	end(): void {
		this.close();
	}

	// Where a mark was drawn on a picture that lay otherwise, it is changed in the pixels of then
	private from(placed: Placed): Matrix {
		return multiply(this.desk.state.m, inverse(placed.m));
	}
	/** The points at which a mark is taken to change its size. */
	private grips(mark: Mark): [number, number][] {
		if (mark.k === 'pen' || mark.k === 'marker') {
			return [];
		}
		if (mark.k === 'line' || mark.k === 'arrow') {
			return [
				[mark.x1, mark.y1],
				[mark.x2, mark.y2],
			];
		}
		const box = boxOf(mark);
		return [
			[box.x, box.y],
			[box.x + box.w, box.y],
			[box.x + box.w, box.y + box.h],
			[box.x, box.y + box.h],
		];
	}
	private at(x: number, y: number): Placed | undefined {
		const slack = (reachOf(7, 14) * this.desk.dots) / this.desk.view[0];
		return this.desk.state.marks.findLast(placed => hits(placed.mark, ...transformPoint(inverse(this.from(placed)), x, y), slack));
	}
	private grip(x: number, y: number): number {
		const placed = this.mark;
		if (!placed || this.writing) {
			return -1;
		}
		const matrix = this.from(placed);
		const pixel = this.desk.dots / this.desk.view[0];
		const box = boxOf(placed.mark);
		/* something small keeps a middle to be taken at */
		const reach = onPhone() ? clamp((Math.hypot(box.w, box.h) * scaleOf(matrix)) / 3, 14 * pixel, 26 * pixel) : 11 * pixel;
		return this.grips(placed.mark).findIndex(grip => {
			const [gripX, gripY] = transformPoint(matrix, ...grip);
			return Math.hypot(gripX - x, gripY - y) < reach;
		});
	}
	over(ctx: CanvasRenderingContext2D, view: Matrix): void {
		if (this.writing) {
			this.lay();
			return;
		}
		const placed = this.mark;
		if (!placed) {
			return;
		}
		const matrix = multiply(view, this.from(placed));
		const dots = this.desk.dots;
		const box = boxOf(placed.mark);
		const margin = 'width' in placed.mark ? placed.mark.width / 2 : 0;
		const toCanvas = (x: number, y: number) => transformPoint(matrix, x, y);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		if (placed.mark.k !== 'line' && placed.mark.k !== 'arrow') {
			ctx.beginPath();
			[
				[box.x - margin, box.y - margin],
				[box.x + box.w + margin, box.y - margin],
				[box.x + box.w + margin, box.y + box.h + margin],
				[box.x - margin, box.y + box.h + margin],
			].forEach(([x, y], index) => {
				if (index) {
					ctx.lineTo(...toCanvas(x, y));
				} else {
					ctx.moveTo(...toCanvas(x, y));
				}
			});
			ctx.closePath();
			ctx.lineWidth = dots;
			ctx.strokeStyle = '#fff';
			ctx.stroke();
			ctx.setLineDash([4 * dots, 4 * dots]);
			ctx.strokeStyle = '#1c7ed6';
			ctx.stroke();
			ctx.setLineDash([]);
		}
		for (const grip of this.grips(placed.mark)) {
			ctx.beginPath();
			ctx.arc(...toCanvas(...grip), reachOf(5, 8) * dots, 0, 7);
			ctx.fillStyle = '#fff';
			ctx.fill();
			ctx.lineWidth = 1.5 * dots;
			ctx.strokeStyle = '#1c7ed6';
			ctx.stroke();
		}
	}
	cursor(x: number, y: number): string {
		if (this.grip(x, y) >= 0) {
			return 'pointer';
		}
		const placed = this.at(x, y);
		if (chosen.kind === 'pointer' ? placed : placed && placed.id === this.selectedId) {
			return 'move';
		}
		return chosen.kind === 'pointer' ? '' : chosen.kind === 'text' ? 'text' : 'crosshair';
	}
	twice(x: number, y: number): boolean {
		const placed = this.at(x, y);
		if (placed?.mark.k === 'text') {
			this.write(placed, true);
			return true;
		}
		return chosen.kind !== 'pointer';
	}

	down(x: number, y: number): Drag | undefined {
		const isFinger = onPhone();
		if (this.writing) {
			this.close();
			return { move() {}, end() {} };
		}
		const gripIndex = this.grip(x, y);
		const hit = this.at(x, y);
		if (gripIndex >= 0) {
			return this.size(this.mark!, gripIndex);
		}
		if (hit && (chosen.kind === 'pointer' || hit.id === this.selectedId)) {
			const wasSelected = hit.id === this.selectedId;
			this.pick(hit.id);
			return this.shift(hit, x, y, () => {
				if (isFinger && wasSelected && hit.mark.k === 'text') {
					this.write(hit, true);
				}
			});
		}
		if (chosen.kind === 'pointer') {
			this.pick(undefined);
			return undefined;
		}
		if (chosen.kind === 'text') {
			this.selectedId = undefined;
			const { w: width, h: height } = this.desk.state;
			const begin = () => {
				if (hit?.mark.k === 'text') {
					this.write(hit, true);
					return;
				}
				const size = letterSize(width, height, chosen.size);
				this.write(
					{
						id: this.desk.next,
						m: this.desk.state.m,
						mark: { k: 'text', x, y: y - size * 0.6, text: '', size, color: chosen.ink },
					},
					false,
				);
			};
			if (isFinger) {
				/* the screen's keyboard only comes when the finger goes; until then it may be the first of two */
				return { move() {}, end: isDone => isDone && begin() };
			}
			begin();
			return { move() {}, end() {} };
		}
		return this.fresh(chosen.kind, x, y);
	}
	private hold(placed: Placed, mark: Mark): void {
		this.draft = { ...placed, mark };
		this.desk.draw();
	}
	private done(placed: Placed, isDone: boolean): void {
		const draft = this.draft;
		this.draft = undefined;
		if (isDone && draft && draft.mark !== placed.mark) {
			this.desk.run({ t: 'draw', id: draft.id, mark: draft.mark });
		}
		this.desk.draw();
	}
	/** Moves it, or hears that it was only touched. */
	private shift(placed: Placed, startX: number, startY: number, onTouched: () => void): Drag {
		const toMark = inverse(this.from(placed));
		const [fromX, fromY] = transformPoint(toMark, startX, startY);
		const slack = (reachOf(3, 6) * this.desk.dots) / this.desk.view[0];
		let hasMoved = false;
		return {
			move: (x, y) => {
				hasMoved ||= Math.hypot(x - startX, y - startY) > slack;
				if (hasMoved) {
					const [toX, toY] = transformPoint(toMark, x, y);
					this.hold(placed, moved(placed.mark, toX - fromX, toY - fromY));
				}
			},
			end: isDone => {
				this.done(placed, isDone);
				if (isDone && !hasMoved) {
					onTouched();
				}
			},
		};
	}
	private size(placed: Placed, gripIndex: number): Drag {
		const toMark = inverse(this.from(placed));
		const mark = placed.mark;
		const grips = this.grips(mark);
		return {
			end: isDone => this.done(placed, isDone),
			move: (x, y, event) => {
				let [toX, toY] = transformPoint(toMark, x, y);
				if (mark.k === 'line' || mark.k === 'arrow') {
					const [fixedX, fixedY] = grips[1 - gripIndex];
					if (event.shiftKey) {
						[toX, toY] = snapLine(fixedX, fixedY, toX, toY);
					}
					this.hold(placed, gripIndex ? { ...mark, x2: toX, y2: toY } : { ...mark, x1: toX, y1: toY });
					return;
				}
				const [fixedX, fixedY] = grips[(gripIndex + 2) % 4];
				if (mark.k === 'text') {
					const boxBefore = boxOf(mark);
					const scale = Math.max(0.1, Math.max(Math.abs(toX - fixedX) / boxBefore.w, Math.abs(toY - fixedY) / boxBefore.h));
					const size = clamp(mark.size * scale, 4, 4000);
					const ratio = size / mark.size;
					this.hold(placed, {
						...mark,
						size,
						x: grips[gripIndex][0] < fixedX ? fixedX - boxBefore.w * ratio : fixedX,
						y: grips[gripIndex][1] < fixedY ? fixedY - boxBefore.h * ratio : fixedY,
					});
				} else if (mark.k === 'box' || mark.k === 'ellipse' || isCover(mark)) {
					this.hold(placed, { ...mark, ...boxBetween(fixedX, fixedY, toX, toY, event.shiftKey) });
				}
			},
		};
	}
	private fresh(kind: Exclude<Kind, 'pointer' | 'text'>, startX: number, startY: number): Drag {
		const { w: width, h: height, m: matrix } = this.desk.state;
		const strokeWidth = lineWidth(width, height, chosen.size);
		const color = chosen.ink;
		const pixel = this.desk.dots / this.desk.view[0];
		const round = (value: number) => Math.round(value * 10) / 10;
		const id = this.desk.next;
		const placed: Placed = { id, m: matrix, mark: { k: 'pen', pts: [], color, width: strokeWidth } };
		const points: number[] = [round(startX), round(startY)];
		this.selectedId = undefined;
		let hasMoved = false;
		if (kind === 'pen' || kind === 'marker') {
			this.hold(placed, {
				k: kind,
				pts: points,
				color: kind === 'marker' ? chosen.marker : color,
				width: kind === 'marker' ? strokeWidth * 4 : strokeWidth,
			});
			hasMoved = true;
		}
		return {
			move: (x, y, event) => {
				if (kind === 'pen' || kind === 'marker') {
					if (event.shiftKey) {
						points.length = 2;
						points.push(...snapLine(startX, startY, x, y).map(round));
					} else if (Math.hypot(x - points[points.length - 2], y - points[points.length - 1]) > pixel * 1.5) {
						points.push(round(x), round(y));
					}
					this.hold(placed, { ...this.draft!.mark, pts: points } as Mark);
					return;
				}
				hasMoved ||= Math.hypot(x - startX, y - startY) > pixel * reachOf(5, 9);
				if (!hasMoved) {
					return;
				}
				const [endX, endY] = event.shiftKey ? snapLine(startX, startY, x, y) : [x, y];
				this.hold(
					placed,
					kind === 'line' || kind === 'arrow'
						? { k: kind, x1: startX, y1: startY, x2: endX, y2: endY, color, width: strokeWidth }
						: kind === 'mosaic' || kind === 'blur'
							? { k: kind, ...boxBetween(startX, startY, x, y, event.shiftKey) }
							: {
									k: kind,
									...boxBetween(startX, startY, x, y, event.shiftKey),
									color,
									width: strokeWidth,
									...(chosen.filled ? { filled: true } : {}),
								},
				);
			},
			end: isDone => {
				this.done(placed, isDone && hasMoved);
				if (isDone && hasMoved && kind !== 'pen' && kind !== 'marker') {
					this.pick(id);
				}
			},
		};
	}
	key(event: KeyboardEvent): boolean {
		const placed = this.mark;
		if (!placed || event.ctrlKey || event.metaKey || event.altKey) {
			return false;
		}
		if (event.key === 'Delete' || event.key === 'Backspace') {
			this.erase();
			return true;
		}
		if (event.key === 'Escape') {
			this.pick(undefined);
			return true;
		}
		if (event.key === 'Enter' && placed.mark.k === 'text') {
			this.write(placed, true);
			return true;
		}
		const direction = (
			{ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>
		)[event.key];
		if (!direction) {
			return false;
		}
		const distance = (this.desk.dots / this.desk.view[0]) * (event.shiftKey ? 10 : 1);
		const matrix = inverse(this.from(placed));
		this.desk.later({
			t: 'draw',
			id: placed.id,
			mark: moved(
				placed.mark,
				(matrix[0] * direction[0] + matrix[2] * direction[1]) * distance,
				(matrix[1] * direction[0] + matrix[3] * direction[1]) * distance,
			),
		});
		return true;
	}

	// --- text ---
	/** Written in its place on the picture, as it will look. */
	private write(placed: Placed, existed: boolean): void {
		this.selectedId = existed ? placed.id : undefined;
		const field = el('textarea', {
			class: 'write',
			spellcheck: false,
			'aria-label': t('picture.tool.text'),
			value: (placed.mark as { text: string }).text,
		});
		this.writing = { box: field, p: placed, had: existed };
		field.addEventListener('keydown', event => {
			keepTypingInField(event);
			if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
				event.preventDefault();
				this.close();
				this.desk.stage.focus({ preventScroll: true });
			}
		});
		field.addEventListener('input', () => {
			this.lay();
			if (onPhone()) {
				this.keepInside(placed);
				this.lay();
			}
			this.desk.look();
		});
		field.addEventListener('pointerdown', event => event.stopPropagation());
		field.addEventListener('blur', () => this.close());
		this.desk.stage.append(field);
		this.said();
		this.desk.draw();
		this.lay();
		field.focus({ preventScroll: true });
		field.select();
		this.desk.look();
	}
	private lay(): void {
		const writing = this.writing;
		if (!writing || writing.p.mark.k !== 'text') {
			return;
		}
		const mark = (writing.p.mark = { ...writing.p.mark, text: writing.box.value });
		const dots = this.desk.dots;
		const [a, b, c, d, e, f] = multiply(
			[1 / dots, 0, 0, 1 / dots, 0, 0],
			multiply(this.desk.view, multiply(this.from(writing.p), [1, 0, 0, 1, mark.x, mark.y])),
		);
		const size = boxOf({ ...mark, text: mark.text || ' ' });
		/* an iPhone zooms into a field with smaller letters than 16: such a one is larger, and drawn smaller */
		const factor = onPhone() ? Math.max(1, 16 / mark.size) : 1;
		Object.assign(writing.box.style, {
			transform: `matrix(${a / factor},${b / factor},${c / factor},${d / factor},${e},${f})`,
			font: fontOf(mark.size * factor),
			lineHeight: '1.25',
			color: mark.color,
			width: `${(size.w + mark.size) * factor}px`,
			height: `${size.h * factor}px`,
			outlineWidth: `${((1.5 * dots) / this.desk.view[0]) * factor}px`,
		});
	}
	/** On a small screen one begins to write where there is room for a finger, not for the text: what grows over the edge goes back into the picture. */
	private keepInside(placed: Placed): void {
		const box = this.focus!;
		const { w: width, h: height } = this.state;
		const back = (at: number, size: number, room: number) => -clamp(at + size - room, 0, Math.max(at, 0));
		const [a, b, c, d] = inverse(this.from(placed));
		const dx = back(box.x, box.w, width);
		const dy = back(box.y, box.h, height);
		placed.mark = moved(placed.mark, a * dx + c * dy, b * dx + d * dy);
	}
	/** Takes what was written. */
	private close(): void {
		const writing = this.writing;
		if (!writing) {
			return;
		}
		this.lay();
		this.writing = undefined;
		writing.box.remove();
		this.desk.look();
		const { id, mark } = writing.p;
		const text = (mark as { text: string }).text.replace(/\s+$/, '');
		const markBefore = this.desk.state.marks.find(placed => placed.id === id)?.mark;
		if (!text) {
			if (writing.had) {
				this.desk.run({ t: 'erase', id });
			}
			this.pick(undefined);
			return;
		}
		const written = { ...mark, text } as Mark;
		if (JSON.stringify(markBefore) !== JSON.stringify(written)) {
			this.desk.run({ t: 'draw', id, mark: written });
		}
		this.pick(id);
	}
}
const boxBetween = (startX: number, startY: number, endX: number, endY: number, isSquare: boolean): Box => {
	let width = Math.abs(endX - startX);
	let height = Math.abs(endY - startY);
	if (isSquare) {
		width = height = Math.max(width, height);
	}
	return {
		x: endX < startX ? startX - width : startX,
		y: endY < startY ? startY - height : startY,
		w: Math.max(width, 1),
		h: Math.max(height, 1),
	};
};
const moved = (mark: Mark, dx: number, dy: number): Mark =>
	'pts' in mark
		? { ...mark, pts: mark.pts.map((value, index) => value + (index % 2 ? dy : dx)) }
		: 'x1' in mark
			? { ...mark, x1: mark.x1 + dx, y1: mark.y1 + dy, x2: mark.x2 + dx, y2: mark.y2 + dy }
			: { ...mark, x: mark.x + dx, y: mark.y + dy };
