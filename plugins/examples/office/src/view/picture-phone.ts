import { fold, Matrix, untouched } from '../picture/edits';
import type { Overview } from '../worker/picture';
import { clamp } from './geometry';
import { askItems, askTool, call, el, icon, icons, Item, menu, onBack, reportProblem, Start, style, t, tool } from './kit';
import { isUnsaved, keepPressed, noteUnsaved, pressedFor } from './picture-between';
import { CannotWrite, Place, Shown, Source } from './picture-draw';
import { Fingers, Touchable } from './picture-fingers';
import css from './picture-phone.css';
import { Pull } from './picture-pull';
import { resizePanel } from './picture-resize';
import { CLOSEST, NO_ROOM, reducedMotion, remembered, Room, View } from './picture-view';

icons({
	flipV: 'M2 8h12M4.500 6h7V2zM4.500 10h7v4z',
});
/** How far a picture rolls on, from its speed. */
const ROLL = 300;
/** Letters are no smaller than this while they are written. */
const LETTER = 19;

/**
 * The page of a picture on a phone, as people know it from the phone's gallery: the picture has the whole
 * page and the bars lie over it until a tap sends them away; a finger pulls in the pictures beside it.
 */
export class PhoneView extends View implements Touchable {
	protected override readonly manner = {
		margin: 0,
		squares: () => 3 * this.dots,
		/* the points of a phone are so small that a little picture would be tiny */
		largest: () => this.dots,
		glide: 240,
		isGliding: true,
	};
	private readonly head = el('div', { class: 'head' });
	private readonly tail = el('div', { class: 'tail' });
	/** While fingers hold the picture nothing better is fetched for it. */
	private isHeld = false;
	private pulled?: Pull;
	/** Where it lay before something was written. */
	private before?: { place: Place; fitted: boolean };
	private lit?: Promise<WakeLockSentinel | undefined>;

	constructor() {
		super();
		style(css);
		this.foot.replaceChildren();
		this.stage.querySelectorAll('.turn, .out').forEach(button => button.remove());
		/* the browser would scroll the page to what is being written; the picture goes there instead */
		this.stage.addEventListener('scroll', () => this.stage.scrollTo(0, 0));
		const observer = new ResizeObserver(() => this.measure());
		observer.observe(this.head);
		observer.observe(this.tail);
		new Fingers(this);
		for (const bar of [this.head, this.tail]) {
			bar.addEventListener('click', event => this.mayPassOn(event), true);
		}
		onBack(() => this.goBack());
	}
	protected override build(): void {
		if (this.foot.isConnected) {
			return;
		}
		document.querySelectorAll('body > .state').forEach(element => element.remove());
		/* notes go between the bar and what is after it */
		this.head.append(this.bar, el('span'));
		this.tail.append(this.film.box, this.pages, this.foot);
		document.body.append(this.head, el('div', { class: 'work' }, this.stage), this.tail);
	}
	override begin(file: Start<Overview>, bytes?: Promise<Uint8Array>): void {
		super.begin(file, bytes);
		const pressed = pressedFor(file.name);
		if (pressed) {
			void this.loading?.then(() => document.querySelector<HTMLElement>(`button[title="${CSS.escape(pressed)}"]`)?.click());
		}
	}
	/** What is open is closed first, the last thing first. */
	private goBack(): boolean {
		if (this.mode?.focus) {
			this.stage.focus({ preventScroll: true });
		} else if (this.mode) {
			this.leave();
		} else if (this.info) {
			this.about(false);
		} else if (this.full) {
			void this.spread(false);
		} else {
			return false;
		}
		return true;
	}

	// --- the bars ---
	protected override get covered(): Room {
		if (this.full) {
			return NO_ROOM;
		}
		const { head, tail, dots } = this;
		/* where the phone lies on its side the lower bar is at the right */
		const isBeside = tail.offsetLeft > 0;
		return {
			left: 0,
			top: head.offsetHeight * dots,
			right: isBeside ? tail.offsetWidth * dots : 0,
			bottom: isBeside ? 0 : tail.offsetHeight * dots,
		};
	}
	/** The bars are others, or gone: the picture finds its place between them. */
	private measure(): void {
		const room = this.covered;
		if (!this.made || !this.canvas.width || JSON.stringify(room) === JSON.stringify(this.room)) {
			return;
		}
		this.room = room;
		if (this.mode?.focus) {
			this.look();
		} else if (this.fitted) {
			this.fit(true);
		} else {
			this.move(this.held(this.aim), true);
		}
	}
	protected override settleSize(): void {
		this.about(false);
		this.measure();
	}
	protected override sized(): void {
		super.sized();
		this.look();
	}
	protected override putStrip(strip: HTMLElement): void {
		this.tail.append(strip);
	}
	protected override putInfo(info: HTMLElement): void {
		info.prepend(el('header', {}, t('picture.info'), tool('close', t('ui.close'), () => this.about(false))));
		this.tail.append(info);
	}
	override about(isOpen?: boolean): void {
		super.about(isOpen);
		this.marks();
	}
	protected override marks(): void {
		super.marks();
		document.body.classList.toggle('busy', !!this.mode || !!this.info);
	}
	tapped(): void {
		if (this.info) {
			this.about(false);
		} else if (this.full) {
			void this.spread(false);
		} else {
			this.cover(true);
		}
	}
	protected override tools(): HTMLElement {
		this.undo.title = this.undo.ariaLabel = t('ui.undo');
		this.redo.title = this.redo.ariaLabel = t('ui.redo');
		const { file } = this;
		const edit = (iconName: string, short: string, title: string, onPress: () => void) => {
			const button = named(iconName, t(`picture.short.${short}`), title, onPress);
			button.classList.add('edit');
			button.disabled = !this.shown?.source || file.readonly;
			return button;
		};
		const more = named('more', t('picture.more'), t('picture.more'), () => menu(this.more(more), more));
		this.foot.replaceChildren(
			edit('crop', 'crop', t('picture.crop'), () => void this.enter('crop')),
			edit('light', 'light', t('picture.light'), () => void this.enter('light')),
			edit('pen', 'draw', t('picture.draw'), () => void this.enter('draw')),
			edit('rotate', 'turn', t('picture.right'), () => void this.rotate(1)),
			more,
		);
		return el(
			'div',
			{ class: 'bar' },
			this.undo,
			this.redo,
			el('span', { class: 'gap' }),
			this.count,
			askTool(),
			tool('info', t('picture.info'), () => this.about(!this.info), { class: 'infos' }),
		);
	}
	/** Nothing to take back yet: no buttons for it. */
	protected override buttons(): void {
		super.buttons();
		if (this.shown?.name === this.file?.name) {
			noteUnsaved(this.file.name, !!this.edits.length && !this.clean);
		}
		this.undo.hidden = this.redo.hidden = this.undo.disabled && this.redo.disabled;
	}
	protected override more(anchor: HTMLElement): Item[] {
		const isEmpty = !this.shown?.source;
		const isOff = isEmpty || this.file.readonly;
		const isMany = this.names.length > 1;
		const isFilm = !this.film.box.hidden;
		return [
			{ text: t('picture.left'), icon: 'turnLeft', act: () => void this.rotate(-1), off: isOff },
			{ text: t('picture.flipH'), icon: 'flip', act: () => void this.do({ t: 'flip', how: 'h' }), off: isOff },
			{ text: t('picture.flipV'), icon: 'flipV', act: () => void this.do({ t: 'flip', how: 'v' }), off: isOff },
			{
				text: `${t('picture.resize')}…`,
				icon: 'size',
				act: () => resizePanel(anchor, this.made.w, this.made.h, (w, h) => void this.do({ t: 'resize', w, h })),
				off: isOff,
			},
			{ text: t('picture.reset'), icon: 'reset', act: () => void this.do({ t: 'reset' }), off: isOff || untouched(this.made) },
			'-',
			...this.copies(() => anchor),
			'-',
			...(isMany
				? ([
						{ text: t('picture.show'), icon: 'play', act: () => this.play(true) },
						{
							text: t('picture.film'),
							icon: 'film',
							on: isFilm,
							act: () => {
								remembered.set('film', isFilm ? '0' : '1');
								this.wide();
							},
						},
						'-',
					] satisfies Item[])
				: []),
			{
				text: t('picture.bare'),
				icon: 'hide',
				act: () => void this.do({ t: 'bare' }).then(() => this.about()),
				off: isOff || !this.known || this.made.bare,
			},
		];
	}
	override async write(ending: string): Promise<Uint8Array> {
		try {
			return await super.write(ending);
		} catch (error) {
			if (error instanceof CannotWrite) {
				/* the host only says that it did not work */
				this.tip(error.message);
			}
			throw error;
		}
	}
	override contextMenu(event: MouseEvent): void {
		event.preventDefault();
		const name = t('picture.more');
		if (this.mode || this.isPlaying || this.passOn(name)) {
			return;
		}
		menu([...this.copies(() => this.bar), ...askItems()], { x: event.clientX, y: event.clientY });
	}
	/** The app opens another file in a page of its own, so the host only goes on to the shown picture when it is needed: what was pressed is done there. */
	private passOn(title: string): boolean {
		const name = this.shown?.name;
		if (!name || name === this.file.name) {
			return false;
		}
		keepPressed(name, title);
		call('go', name).catch(reportProblem);
		return true;
	}
	private mayPassOn(event: Event): void {
		const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.bar button, .foot button');
		if (button && this.passOn(button.title)) {
			event.stopPropagation();
		}
	}
	protected override followOn(): void {
		this.trail(0);
	}
	/** Only for what this page cannot show by itself, or must not leave behind. */
	protected override trail(after: number): void {
		if (this.shown?.name !== this.names[this.target] || (isUnsaved(this.file.name) && !this.isPlaying)) {
			super.trail(after);
		}
	}
	protected override get isShowInEditor(): boolean {
		return this.isPlaying;
	}
	override async go(wanted: number): Promise<void> {
		const name = this.names[wanted];
		if (name && name !== this.file.name && wanted !== this.target && isUnsaved(name) && !this.isPlaying) {
			await call('go', name).catch(error => this.stayed(error));
			return;
		}
		await super.go(wanted);
	}

	// --- the slide show ---
	override play(isOn: boolean): void {
		super.play(isOn);
		/* the screen goes dark when nobody touches it, also in the middle of a show */
		if (isOn) {
			this.lit ??= Promise.resolve(navigator.wakeLock?.request('screen')).catch(() => undefined);
		} else {
			void this.lit?.then(lock => lock?.release());
			this.lit = undefined;
		}
	}

	// --- the picture under the fingers ---
	canPan(dx: number): boolean {
		return Math.abs(this.held({ ...this.place, x: this.place.x + Math.sign(dx) * 4 }).x - this.place.x) > 1;
	}
	soft(scale: number): number {
		const least = this.smallest;
		const most = Math.max(CLOSEST, least);
		return scale < least ? least * (scale / least) ** 0.4 : scale > most ? most * (scale / most) ** 0.4 : scale;
	}
	hold(place: Place, isFree: boolean): void {
		this.isHeld = true;
		this.halt();
		if (!isFree) {
			const held = this.held(place);
			const { left, top, right, bottom } = this.room;
			const { w: width, h: height } = this.size;
			const along = (at: number, kept: number, size: number, room: number) => (size <= room ? kept : kept + (at - kept) * 0.35);
			place = {
				scale: place.scale,
				x: along(place.x, held.x, width * place.scale, this.canvas.width - left - right),
				y: along(place.y, held.y, height * place.scale, this.canvas.height - top - bottom),
			};
		}
		this.place = place;
		this.fitted = false;
		this.draw();
	}
	release(speedX = 0, speedY = 0, [x, y]: readonly [number, number] = [0, 0]): void {
		const { place } = this;
		const least = this.smallest;
		const scale = clamp(place.scale, least, Math.max(CLOSEST, least));
		const factor = scale / place.scale;
		this.isHeld = false;
		this.fitted = scale <= least * 1.001;
		const to = this.held({ scale, x: x - (x - place.x) * factor + speedX * ROLL, y: y - (y - place.y) * factor + speedY * ROLL });
		const way = Math.hypot(to.x - place.x, to.y - place.y);
		const speed = Math.hypot(speedX, speedY);
		/* it goes on as fast as the finger went */
		this.move(to, way > 0.5 || factor !== 1, speed ? clamp((3 * way) / speed, 160, ROLL * 3) : undefined);
	}
	protected override better(shown: Shown, source: Source, need: number): void {
		if (this.isHeld) {
			return;
		}
		super.better(shown, source, need);
		if (this.fitted && this.mode && source.enough(need)) {
			/* a phone has no room for what nobody looks at closely */
			source.rest();
		}
	}
	/** The first picture of what moves is there until the browser shows it by itself: nothing goes dark in between. */
	protected override isPainted(isLive: boolean): boolean {
		if (isLive && !this.live) {
			requestAnimationFrame(() => void this.live?.decode().then(() => this.draw(), () => {}));
		}
		return !isLive || !this.live?.complete;
	}
	/** Brings what is being written into sight, above the keyboard, and at the end back what was to be seen before. */
	override look(): void {
		const focus = this.mode?.focus;
		const { before, dots, aim } = this;
		if (!focus) {
			this.before = undefined;
			if (before?.fitted) {
				this.fit(true);
			} else if (before) {
				this.move(this.held(before.place), true);
			}
			return;
		}
		this.before ??= { place: aim, fitted: this.fitted };
		const margin = 14 * dots;
		const { left, top, right, bottom } = this.room;
		const width = this.canvas.width - left - right - margin * 2;
		const height = this.canvas.height - top - bottom - margin * 2;
		const most = Math.max(aim.scale, width / Math.max(focus.w + focus.letter, focus.letter * 4));
		const scale = clamp((LETTER * dots) / focus.letter, aim.scale, most);
		/* no further than it has to be; of what is too long its end is seen, where one writes */
		const along = (at: number, size: number, from: number, room: number) => Math.min(Math.max(at, from), from + room - size);
		const x = along(aim.x + focus.x * aim.scale, (focus.w + focus.letter) * scale, left + margin, width);
		const y = along(aim.y + focus.y * aim.scale, focus.h * scale, top + margin, height);
		const to = this.held({ scale, x: x - focus.x * scale, y: y - focus.y * scale });
		if (Math.hypot(to.x - aim.x, to.y - aim.y) > 1 || to.scale !== aim.scale) {
			this.fitted = false;
			this.move(to, true);
		}
	}

	// --- the pictures beside it ---
	/** The number of the picture on this side; -1: there is none. */
	private beside(side: 1 | -1): number {
		const count = this.names.length;
		const index = this.target + side;
		if (count < 2 || this.target < 0) {
			return -1;
		}
		return this.isPlaying ? (index + count) % count : index < count ? index : -1;
	}
	pull(by: number): void {
		const side = by < 0 ? 1 : -1;
		if (this.pulled?.side !== side) {
			const pulled = new Pull(side, this.beside(side));
			this.pulled = pulled;
			if (pulled.index >= 0) {
				void this.fetch(this.names[pulled.index]).then(shown => {
					pulled.shown = shown;
					this.draw();
				});
			}
		}
		this.pulled.move(by);
		this.draw();
	}
	letGo(speed: number): void {
		this.pulled?.letGo(speed, this.canvas.width, this.dots, !reducedMotion.matches);
		this.draw();
	}
	override halt(): void {
		super.halt();
		if (this.pulled?.isSliding) {
			this.pulled.end();
			this.slide(this.pulled);
		}
	}
	/** Between two pictures, after the finger is gone. */
	private slide(pulled: Pull): void {
		if (!pulled.step()) {
			this.draw();
		} else if (!pulled.isOn) {
			this.pulled = undefined;
		} else if (this.target !== pulled.index) {
			void this.go(pulled.index);
		}
	}
	protected override stayed(error: unknown): void {
		this.pulled = undefined;
		this.draw();
		super.stayed(error);
	}
	protected override show(shown: Shown): void {
		const wasPulled = !!this.pulled;
		this.pulled = undefined;
		super.show(shown, !wasPulled);
	}
	override get view(): Matrix {
		const [a, b, c, d, x, y] = super.view;
		return [a, b, c, d, x + (this.pulled?.by ?? 0), y];
	}
	protected override paintBeside(): void {
		if (this.pulled?.isSliding) {
			this.slide(this.pulled);
		}
		const { pulled } = this;
		const { shown } = pulled ?? {};
		if (!pulled || !shown?.source) {
			return;
		}
		const { source, facts } = shown;
		const edits = shown.name === this.file.name ? this.editsOfFile.filter(op => !op.page) : [];
		const state = fold(source.w, source.h, edits);
		const { scale, x, y } = this.held({ scale: this.fitting(state.w, state.h, facts.type === 'svg'), x: 0, y: 0 }, state);
		this.layer(shown, state, [scale, 0, 0, scale, x + pulled.by + pulled.side * Pull.distance(this.canvas.width, this.dots), y], true);
	}
}
/** A button of the lower bar, with its name under it. */
const named = (iconName: string, name: string, title: string, onPress: () => void): HTMLButtonElement =>
	el('button', { class: 'tool named', type: 'button', title, 'aria-label': title, onclick: onPress }, icon(iconName), el('span', {}, name));
