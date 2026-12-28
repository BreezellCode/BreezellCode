import type { Item, Scene } from '../slides/deck';
import { el, floating, Item as Entry, keyText, hasMainKey, menu, t, tell, tool } from './kit';
import { drawSlide, Pictures, SVG_NAMESPACE } from './slide-draw';
import { Films } from './slide-film';
import { finishTransitions, Player, turnTo } from './slide-motion';
import { onPhone, Point, pressForMenu, TAP_ROOM } from './touch';

/** What the show needs of the page around it. */
export interface Stage {
	w: number;
	h: number;
	slides: { id: number; hidden: boolean }[];
	loop?: boolean;
	scene(id: number): Promise<Scene>;
	pictures: Pictures;
	/** On a phone that is held upright the show may lie on its side. */ sideways?: { is: boolean };
	/** The slide that was shown last. */ ended(id: number): void;
}
interface Leaf {
	id: number;
	box: HTMLElement;
	slide: HTMLElement;
	scene: Scene;
	play?: Player;
}
interface Stroke {
	c: string;
	w: number;
	o: number;
	d: number[];
}
type Hand = 'arrow' | 'laser' | 'pen' | 'marker' | 'rubber';
const PENS = ['#e03131', '#f08c00', '#ffe066', '#2f9e44', '#1971c2', '#ffffff', '#000000'];
const twoDigits = (number: number) => String(number).padStart(2, '0');

/** The slide show: one slide after the other over the whole page, with what moves on them, a pointer and a pen. */
export class Show {
	private readonly stage = el('div', { class: 'stage' });
	private readonly strip = el('div', { class: 'strip' });
	private readonly laser = el('div', { class: 'laser', hidden: true });
	private readonly ink = document.createElementNS(SVG_NAMESPACE, 'svg');
	private readonly dark = el('div', { class: 'dark', hidden: true });
	private readonly next = el('div', { class: 'coming' });
	private readonly said = el('div', { class: 'said' });
	private readonly clock = el('div', { class: 'clock' });
	private readonly helper = el(
		'aside',
		{ class: 'helper', hidden: true },
		el('div', { class: 'cap' }, t('slides.nextSlide')),
		this.next,
		el('div', { class: 'cap' }, t('slides.notes')),
		this.said,
		this.clock,
	);
	private readonly root = el(
		'div',
		{ class: 'show', tabIndex: -1, role: 'application', 'aria-label': t('slides.show2') },
		el('div', { class: 'field2' }, this.stage, this.dark, this.strip),
		this.helper,
	);
	private leaf?: Leaf;
	private ahead?: Promise<Leaf | undefined>;
	private aheadId = 0;
	private no = 0;
	private isOver = false;
	private busy = false;
	private hand: Hand = 'arrow';
	private pen = PENS[0];
	private readonly strokes = new Map<number, Stroke[]>();
	private digits = '';
	private idle = 0;
	private timer = 0;
	private tick = 0;
	private readonly begun = Date.now();
	private paused = false;
	private readonly films = new Films();
	private size = 1;
	private readonly own = new AbortController();
	private full = false;
	private readonly phone = onPhone();
	private closeAll?: () => void;
	constructor(
		private readonly options: Stage,
		private readonly done: () => void,
	) {
		this.ink.setAttribute('class', 'ink');
		this.ink.setAttribute('viewBox', `0 0 ${options.w} ${options.h}`);
		this.stage.append(this.ink, this.laser);
	}

	async open(from: number, helper = false): Promise<void> {
		document.body.append(this.root);
		this.root.focus();
		this.listen();
		this.strips();
		this.showHelper(helper);
		await this.fill();
		this.fit();
		this.no = from;
		if (this.options.slides[from]?.hidden && !this.shown(from, 1, true)) {
			this.no = from;
		}
		await this.go(this.no, 0, false);
		this.rest();
		if (this.phone) {
			/* nobody touches it while somebody speaks */
			const light = await navigator.wakeLock?.request('screen').catch(() => undefined);
			this.own.signal.addEventListener('abort', () => void light?.release());
			if (this.own.signal.aborted) {
				void light?.release();
			}
		}
	}
	private async fill(): Promise<void> {
		if (this.phone) {
			window.officeApp.whole(true, this.options.w > this.options.h);
			return;
		}
		try {
			await document.documentElement.requestFullscreen();
			this.full = true;
		} catch {
			tell('full', true); /* the host makes the window as large as the screen */
		}
	}
	/** The way back, one step each time. */
	escape(): void {
		if (this.closeAll) {
			this.closeAll();
		} else if (this.hand !== 'arrow') {
			this.take('arrow');
		} else {
			this.close();
		}
	}
	close(): void {
		if (this.own.signal.aborted) {
			return;
		}
		this.own.abort();
		clearTimeout(this.idle);
		clearTimeout(this.timer);
		clearInterval(this.tick);
		this.leaf?.play?.close();
		if (this.phone) {
			window.officeApp.whole(false);
		} else if (this.full && document.fullscreenElement) {
			void document.exitFullscreen().catch(() => {});
		} else {
			tell('full', false);
		}
		this.root.remove();
		this.options.ended(this.leaf?.id ?? this.options.slides[this.no]?.id ?? 0);
		this.done();
	}

	// --- slides ---
	private shown(from: number, by: number, own = false): number | undefined {
		for (let index = own ? from : from + by; index >= 0 && index < this.options.slides.length; index += by) {
			if (!this.options.slides[index].hidden) {
				return index;
			}
		}
		return undefined;
	}
	private async make(id: number): Promise<Leaf | undefined> {
		const scene = await this.options.scene(id).catch(() => undefined);
		if (!scene) {
			return undefined;
		}
		const slide = drawSlide(scene, this.options.w, this.options.h, this.options.pictures);
		const box = el('div', { class: 'leaf' }, slide);
		slide.style.transform = `scale(${this.size})`;
		return { id, box, slide, scene };
	}
	/** Shows a slide; `at` is how far what moves on it has gone: 0 for the beginning, -1 for its end. */
	private async go(no: number, at: number, turn = true): Promise<void> {
		const target = this.options.slides[no];
		if (!target || this.busy) {
			return;
		}
		this.busy = true;
		clearTimeout(this.timer);
		finishTransitions();
		try {
			const nextLeaf = this.aheadId === target.id && this.ahead ? await this.ahead : await this.make(target.id);
			this.ahead = undefined;
			this.aheadId = 0;
			if (!nextLeaf || this.own.signal.aborted) {
				return;
			}
			const before = this.leaf;
			nextLeaf.slide.style.transform = `scale(${this.size})`;
			await Promise.race([
				Promise.all([...nextLeaf.slide.querySelectorAll('img')].map(image => image.decode().catch(() => {}))),
				new Promise(resolve => setTimeout(resolve, 400)),
			]);
			if (this.isOver) {
				this.takeAwayFinish();
			}
			this.stage.insertBefore(nextLeaf.box, this.ink as unknown as Node);
			nextLeaf.play = new Player(nextLeaf.slide, nextLeaf.scene, this.options.w, this.options.h, this.films);
			if (at < 0) {
				nextLeaf.play.end();
			}
			this.leaf = nextLeaf;
			this.no = no;
			this.paint();
			this.tell();
			this.busy = false;
			const { turn: transition } = nextLeaf.scene;
			if (turn && at === 0) {
				await turnTo(before?.box, nextLeaf.box, transition);
			}
			before?.play?.close();
			before?.box.remove();
			if (this.leaf !== nextLeaf || this.own.signal.aborted) {
				return;
			}
			if (at === 0) {
				nextLeaf.play.begin();
			}
			this.wait();
			const nextIndex = this.shown(no, 1);
			if (nextIndex !== undefined && !this.ahead) {
				this.aheadId = this.options.slides[nextIndex].id;
				this.ahead = this.make(this.aheadId);
			}
		} finally {
			this.busy = false;
		}
	}
	/** A slide with a time of its own goes on by itself. */
	private wait(): void {
		clearTimeout(this.timer);
		const after = this.leaf?.scene.turn?.after;
		if (after === undefined || this.paused || this.isOver) {
			return;
		}
		this.timer = window.setTimeout(
			() => {
				const player = this.leaf?.play;
				if (player && player.left > 0 && player.next()) {
					this.wait();
					return;
				}
				void this.forward(true);
			},
			Math.max(after, 200),
		);
	}
	/** The card that says the show is over. */
	private takeAwayFinish(): void {
		this.isOver = false;
		this.stage.classList.remove('over');
		this.stage.querySelector('.finish')?.remove();
	}
	private async forward(timed = false): Promise<void> {
		if (!this.dark.hidden) {
			this.black('');
			return;
		}
		if (this.isOver) {
			this.close();
			return;
		}
		if (!timed && this.leaf?.scene.turn?.still && !this.leaf.play?.left) {
			return;
		}
		if (this.leaf?.play?.next()) {
			this.wait();
			return;
		}
		const nextIndex = this.shown(this.no, 1) ?? (this.options.loop ? this.shown(0, 1, true) : undefined);
		if (nextIndex === undefined) {
			this.finish();
		} else {
			await this.go(nextIndex, 0);
		}
	}
	private async back(): Promise<void> {
		if (!this.dark.hidden) {
			this.black('');
			return;
		}
		if (this.isOver) {
			this.takeAwayFinish();
			return;
		}
		if (this.leaf?.play?.back()) {
			return;
		}
		const previousIndex = this.shown(this.no, -1);
		if (previousIndex !== undefined) {
			await this.go(previousIndex, -1, false);
		}
	}
	private finish(): void {
		this.isOver = true;
		clearTimeout(this.timer);
		this.stage.classList.add('over');
		this.stage.append(el('div', { class: 'finish' }, t('slides.endOfShow')));
	}
	private async to(no: number): Promise<void> {
		this.black('');
		await this.go(Math.max(0, Math.min(no, this.options.slides.length - 1)), 0);
	}
	private black(color: string): void {
		this.dark.hidden = !color;
		this.dark.style.background = color;
	}

	// --- what is around the slide ---
	private get isTurned(): boolean {
		return this.phone && !!this.options.sideways?.is && innerHeight > innerWidth;
	}
	/** A place on the screen as it is in an element of the show, which may lie on its side. */
	private within(element: HTMLElement): (at: { clientX: number; clientY: number }) => Point {
		const { left, top, right } = element.getBoundingClientRect();
		return this.isTurned
			? ({ clientX, clientY }) => ({ x: clientY - top, y: right - clientX })
			: ({ clientX, clientY }) => ({ x: clientX - left, y: clientY - top });
	}
	private fit(): void {
		const field = this.stage.parentElement!;
		this.root.classList.toggle('turned', this.isTurned);
		const scale = Math.min(field.clientWidth / this.options.w, field.clientHeight / this.options.h);
		this.size = scale;
		this.stage.style.width = `${this.options.w * scale}px`;
		this.stage.style.height = `${this.options.h * scale}px`;
		if (this.leaf) {
			this.leaf.slide.style.transform = `scale(${scale})`;
		}
		if (!this.helper.hidden) {
			this.coming();
		}
	}
	private helped = 0;
	private coming(): void {
		const nextIndex = this.shown(this.no, 1);
		const request = ++this.helped;
		if (nextIndex === undefined) {
			this.next.replaceChildren(el('div', { class: 'finish' }, t('slides.endOfShow')));
			return;
		}
		const id = this.options.slides[nextIndex].id;
		void this.make(id).then(leaf => {
			if (!leaf || request !== this.helped) {
				return;
			}
			const scale = this.next.clientWidth / this.options.w;
			leaf.slide.style.transform = `scale(${scale})`;
			leaf.box.style.height = `${this.options.h * scale}px`;
			this.next.replaceChildren(leaf.box);
		});
	}
	private tell(): void {
		if (this.helper.hidden) {
			return;
		}
		this.said.textContent = this.leaf?.scene.notes || t('slides.noNotes');
		this.coming();
		this.time();
	}
	private time(): void {
		const seconds = Math.floor((Date.now() - this.begun) / 1000);
		const now = new Date();
		this.clock.replaceChildren(
			el(
				'b',
				{},
				`${seconds >= 3600 ? `${Math.floor(seconds / 3600)}:` : ''}${twoDigits(Math.floor(seconds / 60) % 60)}:${twoDigits(seconds % 60)}`,
			),
			el('span', {}, `${this.no + 1} / ${this.options.slides.length}`),
			el('span', {}, now.toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' })),
		);
	}
	private help(): void {
		this.showHelper(this.helper.hidden);
		this.fit();
		this.tell();
	}
	/** The presenter's view; its clock runs while it is seen. */
	private showHelper(isShown: boolean): void {
		this.helper.hidden = !isShown;
		clearInterval(this.tick);
		if (isShown) {
			this.tick = window.setInterval(() => this.time(), 1000);
		}
	}
	private strips(): void {
		const handEntry = (hand: Hand, text: string, key: string): Entry => ({
			text,
			key,
			on: this.hand === hand,
			act: () => this.take(hand),
		});
		const pens = tool(
			'pen',
			t('slides.pens'),
			() =>
				this.openMenu(
					[
						handEntry('arrow', t('slides.arrow'), 'A'),
						handEntry('laser', t('slides.laser'), 'L'),
						handEntry('pen', t('slides.pen'), keyText('Ctrl+P')),
						handEntry('marker', t('slides.marker'), 'I'),
						handEntry('rubber', t('slides.rubber'), keyText('Ctrl+E')),
						{
							text: t('slides.eraseAll'),
							key: 'E',
							off: !this.strokes.get(this.leaf?.id ?? 0)?.length,
							act: () => this.erase(),
						},
					],
					pens,
					true,
				),
			{ menu: true },
		);
		this.strip.append(
			tool('prev', t('slides.before'), () => void this.back()),
			tool('next', t('slides.after'), () => void this.forward()),
			pens,
			tool('rows', t('slides.all'), () => this.all()),
			tool('side', t('slides.helper'), () => this.help()),
			tool('close', t('slides.endShow'), () => this.close()),
		);
		const { sideways } = this.options;
		if (this.phone && sideways) {
			const turn = tool('rotate', t('slides.sideways'), () => {
				sideways.is = !sideways.is;
				this.fit();
			});
			turn.classList.add('upright-only');
			this.strip.lastElementChild!.before(turn);
		}
	}
	/** A menu in the show, with the colours of the pens under it. */
	private openMenu(items: Entry[], at: HTMLElement | { x: number; y: number }, pens = false): void {
		const close = menu(items, at, () => this.root.focus());
		const menuBox = document.querySelector<HTMLElement>('.menu');
		if (!pens || !menuBox) {
			return;
		}
		menuBox.append(
			el(
				'div',
				{ class: 'swatches pens' },
				...PENS.map((color, index) => {
					const button = el('button', {
						class: this.pen === color ? 'now' : '',
						title: t('slides.penColor', index + 1),
						'aria-label': t('slides.penColor', index + 1),
						onclick: () => {
							this.pen = color;
							if (this.hand !== 'pen' && this.hand !== 'marker') {
								this.take('pen');
							}
							close();
						},
					});
					button.style.background = color;
					return button;
				}),
			),
		);
		if (at instanceof HTMLElement) {
			menuBox.style.top = `${at.getBoundingClientRect().top - menuBox.offsetHeight - 6}px`;
		}
	}
	private take(hand: Hand): void {
		this.hand = this.hand === hand ? 'arrow' : hand;
		this.root.dataset.hand = this.hand;
		this.laser.hidden = this.hand !== 'laser' || this.phone;
		this.rest();
	}
	/** The pointer and the buttons go when the mouse lies still. */
	private rest(): void {
		this.root.classList.remove('still');
		clearTimeout(this.idle);
		if (this.hand === 'arrow') {
			this.idle = window.setTimeout(() => {
				if (!document.querySelector('.menu')) {
					this.root.classList.add('still');
				}
			}, 2500);
		}
	}
	private all(): void {
		const box = el('div', { class: 'grid', tabIndex: 0 });
		/* on a phone two in a row, with what is between them and beside them */
		const width = this.phone ? Math.min(220, Math.floor((this.root.clientWidth - 66) / 2)) : 220;
		const height = (width * this.options.h) / this.options.w;
		const observer = new IntersectionObserver(
			entries =>
				entries.forEach(entry => {
					if (!entry.isIntersecting) {
						return;
					}
					observer.unobserve(entry.target);
					const id = +(entry.target as HTMLElement).dataset.id!;
					void this.make(id).then(leaf => {
						if (leaf) {
							leaf.slide.style.transform = `scale(${width / this.options.w})`;
							entry.target.querySelector('.hold')!.replaceChildren(leaf.slide);
						}
					});
				}),
			{ root: box, rootMargin: '200px' },
		);
		const close = () => {
			this.closeAll = undefined;
			observer.disconnect();
			box.remove();
			this.root.focus();
		};
		this.closeAll = close;
		this.options.slides.forEach((slide, index) => {
			const holder = el('div', { class: 'hold' });
			const button = el(
				'button',
				{
					class: `${index === this.no ? 'now' : ''} ${slide.hidden ? 'off' : ''}`,
					onclick: () => {
						close();
						void this.to(index);
					},
				},
				holder,
				String(index + 1),
			);
			holder.style.cssText = `width:${width}px;height:${height}px`;
			button.dataset.id = String(slide.id);
			box.append(button);
			observer.observe(button);
		});
		box.addEventListener('keydown', event => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				close();
			}
		});
		this.root.append(box);
		(box.children[this.no] as HTMLElement | undefined)?.focus();
		box.children[this.no]?.scrollIntoView({ block: 'center' });
	}

	// --- hands ---
	private listen(): void {
		const { signal } = this.own;
		const listenTo = <K extends keyof WindowEventMap>(
			name: K,
			handler: (event: WindowEventMap[K]) => void,
			options: AddEventListenerOptions = {},
		) => addEventListener(name, handler, { ...options, signal });
		listenTo('resize', () => this.fit());
		listenTo('keydown', event => this.key(event), { capture: true });
		document.addEventListener(
			'fullscreenchange',
			() => {
				if (!document.fullscreenElement && this.full) {
					this.close();
				}
			},
			{ signal },
		);
		let lastTurn = 0;
		this.root.addEventListener(
			'wheel',
			event => {
				if ((event.target as HTMLElement).closest('.grid, .said')) {
					return;
				}
				event.preventDefault();
				const now = Date.now();
				if (now - lastTurn < 350 || Math.abs(event.deltaY) < 8) {
					return;
				}
				lastTurn = now;
				void (event.deltaY > 0 ? this.forward() : this.back());
			},
			{ passive: false },
		);
		this.root.addEventListener('mousemove', event => {
			this.rest();
			if (this.hand === 'laser') {
				this.shine(event);
			}
		});
		const field = this.stage.parentElement!;
		field.addEventListener('contextmenu', event => {
			event.preventDefault();
			this.contextMenu(event);
		});
		field.addEventListener('pointerdown', event => {
			const target = event.target as HTMLElement;
			if (
				event.button ||
				target.closest('.strip') ||
				(this.hand !== 'pen' && this.hand !== 'marker' && this.hand !== 'rubber') ||
				!this.dark.hidden
			) {
				return;
			}
			event.preventDefault();
			this.draw(event);
		});
		field.addEventListener('click', event => this.click(event));
		if (this.phone) {
			this.listenToFingers(field);
		}
	}
	private shine(event: MouseEvent): void {
		const { x, y } = this.within(this.stage)(event);
		this.laser.style.transform = `translate(${x}px,${y}px)`;
	}
	/** A finger across the slide goes on or back; the laser is there as long as it stays down. */
	private listenToFingers(field: HTMLElement): void {
		pressForMenu(field, target => this.hand === 'arrow' && !target.closest('.strip, .film'));
		const onLaser = (event: PointerEvent) => {
			if (this.hand === 'laser' && !(event.target as HTMLElement).closest('.strip')) {
				this.laser.hidden = event.type === 'pointerup' || event.type === 'pointercancel';
				this.shine(event);
			}
		};
		for (const name of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) {
			field.addEventListener(name, onLaser);
		}
		let from: Point | undefined;
		field.addEventListener(
			'touchstart',
			event => {
				const isFree = this.hand === 'arrow' && event.touches.length === 1 && !(event.target as HTMLElement).closest('.strip, .film');
				from = isFree ? this.within(field)(event.touches[0]) : undefined;
			},
			{ passive: true },
		);
		field.addEventListener('touchend', event => {
			this.rest();
			if (!from || floating()) {
				return;
			}
			const to = this.within(field)(event.changedTouches[0]);
			const by = to.x - from.x;
			if (Math.abs(by) > 4 * TAP_ROOM && Math.abs(by) > Math.abs(to.y - from.y)) {
				void (by < 0 ? this.forward() : this.back());
			}
			from = undefined;
		});
	}
	private item(itemNumber: number): Item | undefined {
		const findIn = (items: Item[]): Item | undefined => {
			for (const item of items) {
				if (item.i === itemNumber) {
					return item;
				}
				const child = item.kids && findIn(item.kids);
				if (child) {
					return child;
				}
			}
			return undefined;
		};
		return findIn(this.leaf?.scene.items ?? []);
	}
	private follow(link: string): void {
		if (!link.startsWith('#')) {
			tell('open', link);
			return;
		}
		const target = link.slice(1);
		const index =
			target === 'first'
				? this.shown(0, 1, true)
				: target === 'last'
					? this.shown(this.options.slides.length - 1, -1, true)
					: this.options.slides.findIndex(slide => slide.id === +target);
		if (target === 'end') {
			this.close();
		} else if (target === 'next') {
			void this.go(this.shown(this.no, 1) ?? this.no, 0);
		} else if (target === 'prev') {
			void this.go(this.shown(this.no, -1) ?? this.no, 0);
		} else if (index !== undefined && index >= 0) {
			void this.to(index);
		}
	}
	private contextMenu(event: MouseEvent): void {
		this.openMenu(
			[
				{ text: t('slides.after'), icon: 'next', act: () => void this.forward() },
				{ text: t('slides.before'), icon: 'prev', act: () => void this.back() },
				{ text: t('slides.all'), icon: 'rows', key: 'G', act: () => this.all() },
				'-',
				{ text: t('slides.helper'), icon: 'side', key: 'V', on: !this.helper.hidden, act: () => this.help() },
				{ text: t('slides.black'), key: 'B', act: () => this.black('#000') },
				{ text: t('slides.white'), key: 'W', act: () => this.black('#fff') },
				'-',
				{ text: t('slides.endShow'), icon: 'close', key: 'Esc', act: () => this.close() },
			],
			{ x: event.clientX, y: event.clientY },
		);
	}
	/** A click goes on, unless it is on a link, a film or something with an effect of its own. */
	private click(event: MouseEvent): void {
		const target = event.target as HTMLElement;
		if (this.phone && this.hand === 'laser') {
			return;
		}
		if (target.closest('.strip, .film') || this.hand === 'pen' || this.hand === 'marker' || this.hand === 'rubber') {
			return;
		}
		if (this.dark.hidden && !this.isOver) {
			const link = target.closest<HTMLElement>('[data-a]')?.dataset.a;
			if (link) {
				this.follow(link);
				return;
			}
			for (
				let element = target.closest<HTMLElement>('.item');
				element;
				element = element.parentElement!.closest<HTMLElement>('.item')
			) {
				const itemNumber = +(element.dataset.i ?? 0);
				const item = this.item(itemNumber);
				if (this.leaf?.play?.press(itemNumber)) {
					return;
				}
				if (item?.k === 'media') {
					void this.films.act(element, item, 'pause');
					return;
				}
			}
		}
		const field = this.stage.parentElement!;
		if (this.phone && this.within(field)(event).x < field.clientWidth / 4) {
			void this.back();
			return;
		}
		void this.forward();
	}
	private key(event: KeyboardEvent): void {
		if ((event.target as HTMLElement).closest?.('.menu, .grid') || event.isComposing) {
			return;
		}
		const key = event.key.toLowerCase();
		const stopEvent = () => {
			event.preventDefault();
			event.stopPropagation();
		};
		stopEvent();
		this.rest();
		if (event.altKey && key === 'f4') {
			this.close();
			return;
		}
		if (hasMainKey(event)) {
			const hand = ({ p: 'pen', a: 'arrow', e: 'rubber', i: 'marker' } as Record<string, Hand>)[key];
			if (hand) {
				this.hand = 'arrow';
				if (hand !== 'arrow') {
					this.take(hand);
				} else {
					this.root.dataset.hand = 'arrow';
					this.laser.hidden = true;
				}
			} else if (key === 's') {
				this.all();
			}
			return;
		}
		if (/^\d$/.test(key)) {
			this.digits += key;
			return;
		}
		const number = +this.digits;
		this.digits = '';
		if (key === 'enter' && number) {
			void this.to(number - 1);
			return;
		}
		switch (key) {
			case 'arrowright':
			case 'arrowdown':
			case 'pagedown':
			case ' ':
			case 'enter':
			case 'n':
				void this.forward();
				break;
			case 'arrowleft':
			case 'arrowup':
			case 'pageup':
			case 'backspace':
			case 'p':
				void this.back();
				break;
			case 'home':
				void this.to(this.shown(0, 1, true) ?? 0);
				break;
			case 'end':
				void this.to(this.shown(this.options.slides.length - 1, -1, true) ?? 0);
				break;
			case 'b':
			case '.':
				this.black(this.dark.hidden ? '#000' : '');
				break;
			case 'w':
			case ',':
				this.black(this.dark.hidden ? '#fff' : '');
				break;
			case 'escape':
			case '-':
				if (this.hand !== 'arrow') {
					this.take('arrow');
				} else {
					this.close();
				}
				break;
			case 'g':
				this.all();
				break;
			case 'v':
				this.help();
				break;
			case 'l':
				this.take('laser');
				break;
			case 'i':
				this.take('marker');
				break;
			case 'a':
			case '=':
				this.take('arrow');
				break;
			case 'e':
				this.erase();
				break;
			case 's':
			case '+':
				this.paused = !this.paused;
				this.wait();
				break;
			case 'h':
				if (this.options.slides[this.no + 1]?.hidden) {
					void this.to(this.no + 1);
				}
				break;
			default:
		}
	}

	// --- drawing on the slide ---
	private paint(): void {
		this.ink.replaceChildren(
			...(this.strokes.get(this.leaf?.id ?? 0) ?? []).map(stroke => {
				const line = document.createElementNS(SVG_NAMESPACE, 'polyline');
				for (const [name, value] of Object.entries({
					points: stroke.d.join(),
					fill: 'none',
					stroke: stroke.c,
					'stroke-width': stroke.w,
					'stroke-opacity': stroke.o,
					'stroke-linecap': 'round',
					'stroke-linejoin': 'round',
				})) {
					line.setAttribute(name, String(value));
				}
				return line;
			}),
		);
	}
	private erase(): void {
		this.strokes.delete(this.leaf?.id ?? 0);
		this.paint();
	}
	private draw(event: PointerEvent): void {
		const id = this.leaf?.id ?? 0;
		const onStage = this.within(this.stage);
		const pointOf = (pointer: PointerEvent): [number, number] => {
			const { x, y } = onStage(pointer);
			return [+(x / this.size).toFixed(1), +(y / this.size).toFixed(1)];
		};
		const strokes = this.strokes.get(id) ?? [];
		this.strokes.set(id, strokes);
		const field = this.stage.parentElement!;
		field.setPointerCapture(event.pointerId);
		const unit = this.options.w / 960;
		const rubOut = (pointer: PointerEvent) => {
			const [x, y] = pointOf(pointer);
			const kept = strokes.filter(
				stroke => !stroke.d.some((value, index) => index % 2 === 0 && Math.hypot(value - x, stroke.d[index + 1] - y) < 10 * unit),
			);
			if (kept.length < strokes.length) {
				strokes.splice(0, strokes.length, ...kept);
				this.paint();
			}
		};
		if (this.hand === 'rubber') {
			rubOut(event);
		} else {
			strokes.push({
				c: this.hand === 'marker' && this.pen === PENS[0] ? '#ffe066' : this.pen,
				w: (this.hand === 'marker' ? 16 : 3) * unit,
				o: this.hand === 'marker' ? 0.45 : 1,
				d: [...pointOf(event), ...pointOf(event)],
			});
			this.paint();
		}
		const stroke = strokes.at(-1);
		const shape = this.ink.lastElementChild;
		const onMove = (pointer: PointerEvent) => {
			if (this.hand === 'rubber') {
				rubOut(pointer);
				return;
			}
			for (const point of pointer.getCoalescedEvents?.() ?? [pointer]) {
				stroke!.d.push(...pointOf(point));
			}
			shape?.setAttribute('points', stroke!.d.join());
		};
		const onUp = () => {
			field.removeEventListener('pointermove', onMove);
			field.removeEventListener('pointerup', onUp);
			field.removeEventListener('pointercancel', onUp);
		};
		field.addEventListener('pointermove', onMove);
		field.addEventListener('pointerup', onUp);
		field.addEventListener('pointercancel', onUp);
	}
}
