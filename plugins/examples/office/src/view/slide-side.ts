import type { Scene } from '../slides/deck';
import type { SlideOp } from '../slides/edit';
import { ask, el, reportProblem, Item as Entry, keyText, hasMainKey, menu, prompt, t } from './kit';
import { drawSlide } from './slide-draw';
import { clamp, View } from './slides';

/** Where each slide and each heading of a section stands in the list. */
interface Spot {
	id?: number;
	/** A section's place in the list of them. */ part?: number;
	n: number;
	x: number;
	y: number;
}
const NARROW = 142;
const WIDE = 208;
const HEAD = 26;
/** On a phone: between the small slides, the least width of one in a row, and room for a finger at a heading. */
const PHONE = { gap: 12, least: 170, head: 40 };

/** The slides, small: beside the slide that is open, or all over the page to put them in order. */
export class Side {
	readonly box = el('div', { class: 'side' });
	readonly thumbs = el('div', { class: 'thumbs', tabIndex: 0, role: 'listbox', 'aria-label': t('slides.side') });
	wide = false;
	readonly chosen = new Set<number>();
	lead = 0;
	private readonly small = new Map<number, { box: HTMLElement; leaf: HTMLElement; v: string; w: number }>();
	private readonly heads = new Map<number, HTMLElement>();
	private readonly shut = new Set<string>();
	private filling = false;
	private wait = 0;
	constructor(private readonly view: View) {
		this.box.append(this.thumbs);
		this.thumbs.addEventListener('scroll', () => this.place(), { passive: true });
		new ResizeObserver(() => this.place()).observe(this.thumbs);
		this.thumbs.addEventListener('mousedown', event => this.down(event));
		this.thumbs.addEventListener('dblclick', event => {
			if (this.wide && (event.target as HTMLElement).closest('.thumb')) {
				this.sorter(false);
			}
		});
		this.thumbs.addEventListener('contextmenu', event => {
			event.preventDefault();
			const place = { x: event.clientX, y: event.clientY };
			const heading = (event.target as HTMLElement).closest<HTMLElement>('.part');
			if (heading) {
				menu(this.partItems(+heading.dataset.n!, place), place, () => this.thumbs.focus());
				return;
			}
			const id = +((event.target as HTMLElement).closest<HTMLElement>('.thumb')?.dataset.id ?? 0);
			if (id && !this.chosen.has(id) && !view.phone?.gathering) {
				void view.show(id);
			}
			menu(this.items(place), place, () => this.thumbs.focus());
		});
	}
	/** They stand in rows: all over the page, or below the open slide on a phone. */
	private get inRows(): boolean {
		return this.wide || !!this.view.phone?.upright;
	}
	private get perRow(): number {
		if (!this.inRows) {
			return 1;
		}
		const { clientWidth } = this.thumbs;
		return this.view.phone
			? Math.max(2, Math.floor((clientWidth - PHONE.gap) / (PHONE.least + PHONE.gap)))
			: Math.max(1, Math.floor((clientWidth - 34) / (WIDE + 28)));
	}
	private get width(): number {
		return !this.inRows
			? NARROW
			: this.view.phone
				? Math.max(60, Math.floor((this.thumbs.clientWidth - PHONE.gap) / this.perRow) - PHONE.gap)
				: WIDE;
	}
	private get height(): number {
		return Math.round((this.width * this.view.overview.h) / this.view.overview.w);
	}
	/** All over the page, or beside the slide. */
	sorter(on: boolean): void {
		this.wide = on;
		if (on) {
			this.box.hidden = false;
			void this.view.leave();
			this.view.pick([]);
		}
		this.view.work.classList.toggle('sorting', on);
		this.view.keep();
		this.view.updateBar();
		this.place();
		this.see();
		if (on) {
			this.thumbs.focus({ preventScroll: true });
		} else {
			this.view.fit();
			this.view.roll.focus({ preventScroll: true });
		}
	}
	/** Where everything stands. A slide in a section that is shut has no place. */
	private spots(): { list: Spot[]; high: number } {
		const { overview: overview, phone } = this.view;
		const { width, height, perRow, inRows } = this;
		const gapX = !inRows ? 0 : phone ? PHONE.gap : 28;
		const gapY = !inRows ? 14 : phone ? PHONE.gap : 30;
		const left = !inRows ? 0 : phone ? PHONE.gap : 34;
		const head = phone ? PHONE.head : HEAD;
		const firstSlides = new Map(
			overview.sections.flatMap((section, index) => (section.slides.length ? [[section.slides[0], index] as const] : [])),
		);
		const list: Spot[] = [];
		let y = 10;
		let col = 0;
		let isShut = false;
		const endRow = () => {
			if (col) {
				y += height + gapY;
				col = 0;
			}
		};
		const emptySections = new Set(overview.sections.map((_section, index) => index));
		for (const part of firstSlides.values()) {
			emptySections.delete(part);
		}
		overview.slides.forEach((slide, index) => {
			const part = firstSlides.get(slide.id);
			if (part !== undefined) {
				endRow();
				list.push({ part, n: index, x: 0, y });
				y += head;
				isShut = this.shut.has(overview.sections[part].id);
			}
			if (isShut) {
				return;
			}
			list.push({ id: slide.id, n: index, x: left + col * (width + gapX), y });
			if (++col === perRow) {
				endRow();
			}
		});
		endRow();
		for (const part of emptySections) {
			list.push({ part, n: overview.slides.length, x: 0, y });
			y += head;
		}
		return { list, high: y };
	}
	choose(id: number): void {
		this.chosen.clear();
		if (id) {
			this.chosen.add(id);
		}
		this.lead = id;
		this.place();
	}
	chooseAll(): void {
		this.view.overview.slides.forEach(slide => this.chosen.add(slide.id));
		this.place();
	}
	tidy(): void {
		for (const id of [...this.chosen]) {
			if (this.view.indexOf(id) < 0) {
				this.chosen.delete(id);
			}
		}
		if (!this.chosen.size) {
			this.choose(this.view.slideId);
		}
	}
	/** Draws them all again when next seen. */
	forget(): void {
		this.small.forEach(thumb => {
			thumb.v = '';
		});
	}
	clear(): void {
		this.small.forEach(thumb => thumb.box.remove());
		this.small.clear();
	}
	later(): void {
		clearTimeout(this.wait);
		this.wait = window.setTimeout(() => void this.view.line.then(() => this.view.recount()).catch(() => {}), 500);
	}
	see(): void {
		const spot = this.spots().list.find(candidate => candidate.id === this.view.slideId);
		if (!spot) {
			return;
		}
		const { scrollTop, clientHeight } = this.thumbs;
		const height = this.height + (this.wide ? 26 : 8);
		if (spot.y < scrollTop + 10) {
			this.thumbs.scrollTop = spot.y - 10;
		} else if (spot.y + height > scrollTop + clientHeight) {
			this.thumbs.scrollTop = spot.y + height - clientHeight;
		}
	}
	place(): void {
		if (this.box.hidden || document.hidden || !this.thumbs.isConnected) {
			return;
		}
		const { overview: overview, slideId: cur } = this.view;
		const { list, high } = this.spots();
		const width = this.width;
		const height = this.height;
		const top = this.thumbs.scrollTop;
		const end = top + this.thumbs.clientHeight;
		const keptIds = new Set<number>();
		const keptHeads = new Set<number>();
		const fresh = new Set([...overview.fresh.slides, ...overview.fresh.items.map(item => item.s)]);
		let tail = this.thumbs.querySelector<HTMLElement>('.end');
		if (!tail) {
			tail = el('div', { class: 'end' });
			this.thumbs.append(tail);
		}
		tail.style.top = `${high}px`;
		for (const spot of list) {
			if (spot.y > end + height || spot.y + height + 30 < top - height) {
				continue;
			}
			if (spot.part !== undefined) {
				const section = overview.sections[spot.part];
				keptHeads.add(spot.part);
				let heading = this.heads.get(spot.part);
				if (!heading) {
					heading = el('div', { class: 'part' });
					heading.dataset.n = String(spot.part);
					this.heads.set(spot.part, heading);
					this.thumbs.append(heading);
				}
				const words = `${section.name} (${section.slides.length})`;
				if (heading.textContent !== words) {
					heading.textContent = words;
					heading.title = section.name;
				}
				heading.classList.toggle('shut', this.shut.has(section.id));
				heading.style.top = `${spot.y}px`;
				continue;
			}
			const id = spot.id!;
			const slide = overview.slides[spot.n];
			keptIds.add(id);
			let thumb = this.small.get(id);
			if (!thumb) {
				const leaf = el('div', { class: 'leaf' });
				const box = el('div', { class: 'thumb', role: 'option' }, el('div', { class: 'no' }), leaf);
				box.dataset.id = String(id);
				this.small.set(id, (thumb = { box, leaf, v: '', w: 0 }));
				this.thumbs.append(box);
			}
			if (thumb.w !== width || thumb.leaf.style.height !== `${height}px`) {
				thumb.w = width;
				thumb.leaf.style.width = `${width}px`;
				thumb.leaf.style.height = `${height}px`;
				const drawn = thumb.leaf.firstElementChild as HTMLElement | null;
				if (drawn) {
					drawn.style.transform = `scale(${width / overview.w})`;
				}
			}
			thumb.box.style.top = `${spot.y}px`;
			thumb.box.style.left = `${spot.x}px`;
			thumb.box.firstElementChild!.textContent = String(spot.n + 1);
			thumb.box.className = `thumb ${this.chosen.has(id) ? 'on' : ''} ${id === cur ? 'now' : ''} ${slide.hidden ? 'off' : ''} ${fresh.has(id) ? 'fresh' : ''}`;
			thumb.box.title = slide.hidden ? t('slides.hidden') : '';
			thumb.box.setAttribute('aria-label', t('slides.slide', spot.n + 1));
			thumb.box.setAttribute('aria-selected', String(this.chosen.has(id)));
		}
		for (const [id, thumb] of this.small) {
			if (!keptIds.has(id)) {
				thumb.box.remove();
				this.small.delete(id);
			}
		}
		for (const [part, heading] of this.heads) {
			if (!keptHeads.has(part)) {
				heading.remove();
				this.heads.delete(part);
			}
		}
		void this.fill();
	}
	/** Draws the small slides one after the other. */
	private async fill(): Promise<void> {
		if (this.filling) {
			return;
		}
		this.filling = true;
		try {
			for (;;) {
				const { overview: overview } = this.view;
				const next = overview.slides.find(slide => {
					const thumb = this.small.get(slide.id);
					return thumb && thumb.v !== slide.v;
				});
				if (!next) {
					return;
				}
				const scene = await ask<Scene>('slide', { id: next.id }).catch(() => undefined);
				const thumb = this.small.get(next.id);
				if (!thumb) {
					continue;
				}
				thumb.v = next.v;
				if (!scene) {
					continue;
				}
				const drawn = drawSlide(scene, overview.w, overview.h, this.view.pictures);
				drawn.style.transform = `scale(${this.width / overview.w})`;
				thumb.leaf.replaceChildren(drawn);
				await new Promise(resolve => requestAnimationFrame(resolve));
			}
		} finally {
			this.filling = false;
		}
	}
	/** Takes the chosen slides to where the mouse lets them go; `clicked` when it did not move. */
	private dragSlides(event: MouseEvent, clicked: () => void): void {
		const { view: view } = this;
		let marker: HTMLElement | undefined;
		let target: Spot | undefined;
		let after = false;
		const { width, height, inRows } = this;
		/* on a phone the number lies on the slide and not beside it */
		const [behind, front] = view.phone ? [width + PHONE.gap / 2 - 2, -PHONE.gap / 2 - 2] : [width + 12, -16];
		this.thumbs.classList.toggle('carrying', !!view.phone);
		view.hands.followMouse(
			event,
			(_dx, _dy, mouse) => {
				const bounds = this.thumbs.getBoundingClientRect();
				if (mouse.clientY < bounds.top + 24) {
					this.thumbs.scrollTop -= 14;
				} else if (mouse.clientY > bounds.bottom - 24) {
					this.thumbs.scrollTop += 14;
				}
				const y = mouse.clientY - bounds.top + this.thumbs.scrollTop;
				const x = mouse.clientX - bounds.left;
				const spots = this.spots().list.filter(spot => spot.id !== undefined);
				let nearest = Infinity;
				for (const spot of spots) {
					const distance = inRows
						? Math.hypot((spot.x + width / 2 - x) / 2, spot.y + height / 2 - y)
						: Math.abs(spot.y + height / 2 - y);
					if (distance < nearest) {
						nearest = distance;
						target = spot;
						after = inRows ? x > spot.x + width / 2 : y > spot.y + height / 2;
					}
				}
				if (!marker) {
					marker = el('div', { class: 'drop' });
					this.thumbs.append(marker);
				}
				if (target) {
					Object.assign(
						marker.style,
						inRows
							? {
									left: `${target.x + (after ? behind : front)}px`,
									top: `${target.y}px`,
									width: '3px',
									height: `${height}px`,
								}
							: { top: `${target.y + (after ? height + 5 : -9)}px` },
					);
				}
			},
			hasMoved => {
				marker?.remove();
				this.thumbs.classList.remove('carrying');
				if (!hasMoved) {
					clicked();
					return;
				}
				if (!target) {
					return;
				}
				const ids = this.ids();
				const slides = view.overview.slides;
				let index = target.n + (after ? 1 : 0);
				while (index < slides.length && ids.includes(slides[index].id)) {
					index++;
				}
				this.order(ids, slides[index]?.id);
			},
		);
	}
	private down(event: MouseEvent): void {
		const { view: view } = this;
		const heading = (event.target as HTMLElement).closest<HTMLElement>('.part');
		const thumb = (event.target as HTMLElement).closest<HTMLElement>('.thumb');
		if (event.button) {
			return;
		}
		if (heading) {
			event.preventDefault();
			const { id } = view.overview.sections[+heading.dataset.n!];
			if (!this.shut.delete(id)) {
				this.shut.add(id);
			}
			this.place();
			return;
		}
		if (!thumb) {
			return;
		}
		event.preventDefault();
		this.thumbs.focus({ preventScroll: true });
		const id = +thumb.dataset.id!;
		if (event.shiftKey) {
			const from = view.indexOf(this.lead);
			const to = view.indexOf(id);
			this.chosen.clear();
			view.overview.slides.slice(Math.min(from, to), Math.max(from, to) + 1).forEach(slide => this.chosen.add(slide.id));
			this.place();
			return;
		}
		if (hasMainKey(event) || view.phone?.gathering) {
			if (this.chosen.has(id) && this.chosen.size > 1) {
				this.chosen.delete(id);
			} else {
				this.chosen.add(id);
				this.lead = id;
			}
			this.place();
			return;
		}
		const isMany = this.chosen.has(id) && this.chosen.size > 1;
		if (!isMany) {
			void view.show(id);
		}
		if (view.readOnly && !view.phone) {
			return;
		}
		const onClick = () => {
			if (isMany) {
				void view.show(id);
			}
			if (this.wide && view.phone) {
				this.sorter(false); /* a mouse needs a second click for it */
			}
		};
		if (view.readOnly) {
			onClick();
		} else {
			this.dragSlides(event, onClick);
		}
	}
	key(event: KeyboardEvent, key: string, stop: () => void): void {
		const { view: view } = this;
		const slides = view.overview.slides;
		if (/^arrow|^home$|^end$/.test(key)) {
			stop();
			const count = slides.length;
			const current = view.indexOf(this.lead);
			const spots = this.spots().list.filter(spot => spot.id !== undefined);
			const here = spots.find(spot => spot.id === this.lead);
			let target = key === 'home' ? 0 : key === 'end' ? count - 1 : current + (key === 'arrowdown' || key === 'arrowright' ? 1 : -1);
			if (this.wide && here && (key === 'arrowdown' || key === 'arrowup')) {
				const goesDown = key === 'arrowdown';
				const beyond = spots.filter(spot => (goesDown ? spot.y > here.y : spot.y < here.y));
				const y = goesDown ? Math.min(...beyond.map(spot => spot.y)) : Math.max(...beyond.map(spot => spot.y));
				const nearest = beyond
					.filter(spot => spot.y === y)
					.sort((first, second) => Math.abs(first.x - here.x) - Math.abs(second.x - here.x))[0];
				target = nearest?.n ?? current;
			}
			const slide = slides[clamp(target, 0, count - 1)];
			if (!slide) {
				return;
			}
			if (event.shiftKey) {
				this.chosen.add(slide.id);
				this.lead = slide.id;
				void view.show(slide.id, false);
			} else {
				void view.show(slide.id);
			}
		} else if (key === 'delete' || key === 'backspace') {
			stop();
			this.cut();
		} else if (key === 'enter') {
			stop();
			if (this.wide) {
				this.sorter(false);
			} else {
				this.add();
			}
		}
	}

	// --- what is done with slides ---
	ids(): number[] {
		const chosen = this.view.overview.slides.filter(slide => this.chosen.has(slide.id)).map(slide => slide.id);
		return chosen.length ? chosen : this.view.slideId ? [this.view.slideId] : [];
	}
	order(ids: number[], before: number | undefined): void {
		const { view: view } = this;
		const rest = view.overview.slides.filter(slide => !ids.includes(slide.id)).map(slide => slide.id);
		const place = before === undefined ? rest.length : rest.indexOf(before);
		const order = [...rest.slice(0, place), ...ids, ...rest.slice(place)];
		if (view.readOnly || order.every((id, index) => id === view.overview.slides[index].id)) {
			return;
		}
		void view
			.leave()
			.then(() => view.run({ t: 'order', ids, ...(before !== undefined ? { before } : {}) }))
			.then(() => this.see());
	}
	/** Does something that makes slides, and goes to the first of them. */
	async make(op: SlideOp): Promise<void> {
		const { view: view } = this;
		if (view.readOnly) {
			return;
		}
		await view.leave();
		const oldIds = new Set(view.overview.slides.map(slide => slide.id));
		await view.run(op);
		const made = view.overview.slides.filter(slide => !oldIds.has(slide.id));
		if (made.length) {
			await view.show(made[0].id);
			for (const slide of made) {
				this.chosen.add(slide.id);
			}
			this.place();
			this.see();
		}
	}
	add(layout?: string): void {
		void this.make({
			t: 'slide',
			...(this.view.overview.slides.length ? { after: this.lead || this.view.slideId } : {}),
			...(layout ? { layout } : {}),
		});
	}
	twin(): void {
		const ids = this.ids();
		void this.make(ids.length === 1 ? { t: 'twin', id: ids[0] } : { t: 'many', ops: ids.map(id => ({ t: 'twin', id })) });
	}
	cut(): void {
		const { view: view } = this;
		const ids = this.ids();
		if (view.readOnly || !ids.length) {
			return;
		}
		if (ids.length >= view.overview.slides.length) {
			reportProblem(new Error(t('problem.lastSlide')));
			return;
		}
		void view.leave().then(() => {
			this.chosen.clear();
			return view.run({ t: 'cut', ids });
		});
	}
	hide(): void {
		const { view: view } = this;
		const ids = this.ids();
		const allHidden = ids.every(id => view.overview.slides[view.indexOf(id)]?.hidden);
		void view.leave().then(() => view.run({ t: 'hide', ids, on: !allHidden }));
	}
	items(at?: { x: number; y: number }): Entry[] {
		const { view: view } = this;
		const { readOnly: off } = view;
		const ids = this.ids();
		const slides = view.overview.slides;
		const first = view.indexOf(ids[0]);
		const last = view.indexOf(ids.at(-1));
		const allHidden = ids.length > 0 && ids.every(id => slides[view.indexOf(id)]?.hidden);
		const isIdle = off || !slides.length;
		return [
			{ text: t('slides.new'), icon: 'newslide', key: keyText('Ctrl+M'), off, act: () => this.add() },
			{ text: t('slides.copy'), icon: 'copy', key: keyText('Ctrl+D'), off: isIdle, act: () => this.twin() },
			'-',
			{
				text: t('ui.cut'),
				icon: 'cut',
				key: keyText('Ctrl+X'),
				off: isIdle || ids.length >= slides.length,
				act: () => void view.clip.take(true, true),
			},
			{ text: t('ui.copy'), icon: 'copy', key: keyText('Ctrl+C'), off: !slides.length, act: () => void view.clip.take(false, true) },
			...view.bar.byFinger(),
			'-',
			{ text: t('slides.moveUp'), icon: 'up', off: isIdle || first <= 0, act: () => this.order(ids, slides[first - 1]?.id) },
			{
				text: t('slides.moveDown'),
				icon: 'down',
				off: isIdle || last >= slides.length - 1,
				act: () => this.order(ids, slides[last + 2]?.id),
			},
			{ text: t(allHidden ? 'slides.show' : 'slides.hide'), icon: 'hide', off: isIdle, act: () => this.hide() },
			...(at ? [{ text: t('slides.newPart'), icon: 'section', off: isIdle, act: () => this.part(at) }] : []),
			'-',
			{ text: t('slides.delete'), icon: 'trash', off: isIdle || ids.length >= slides.length, act: () => this.cut() },
		];
	}

	// --- sections ---
	private parts(list: { name: string; id?: string; slides: number[] }[]): void {
		void this.view.leave().then(() => this.view.run({ t: 'sections', list }));
	}
	/** A section that begins at the slide. */
	part(at: { x: number; y: number } | HTMLElement): void {
		const { view: view } = this;
		const id = this.ids()[0];
		const oldSections = view.overview.sections;
		prompt(
			t('slides.newPart'),
			t('slides.partName'),
			at,
			name => {
				const slideIds = view.overview.slides.map(slide => slide.id);
				const index = slideIds.indexOf(id);
				if (!name.trim() || index < 0) {
					return;
				}
				if (!oldSections.length) {
					this.parts([
						...(index ? [{ name: t('slides.firstPart'), slides: slideIds.slice(0, index) }] : []),
						{ name, slides: slideIds.slice(index) },
					]);
					return;
				}
				this.parts(
					oldSections.flatMap(section => {
						const start = section.slides.indexOf(id);
						return start < 0
							? [section]
							: start
								? [
										{ ...section, slides: section.slides.slice(0, start) },
										{ name, slides: section.slides.slice(start) },
									]
								: [{ name, slides: section.slides }];
					}),
				);
			},
			() => this.thumbs.focus(),
		);
	}
	private partItems(index: number, at: { x: number; y: number }): Entry[] {
		const { view: view } = this;
		const { readOnly: off } = view;
		const sections = view.overview.sections;
		const section = sections[index];
		const swap = (from: number, to: number) => {
			const swapped = [...sections];
			[swapped[from], swapped[to]] = [swapped[to], swapped[from]];
			const slides = swapped.flatMap(other => other.slides);
			void view.leave().then(() =>
				view.run({
					t: 'many',
					ops: [
						{ t: 'order', ids: slides },
						{ t: 'sections', list: swapped },
					],
				}),
			);
		};
		return [
			{
				text: t('slides.renamePart'),
				icon: 'text',
				off,
				act: () =>
					prompt(t('slides.renamePart'), section.name, at, name => {
						if (name.trim()) {
							this.parts(sections.map(other => (other === section ? { ...other, name } : other)));
						}
					}),
			},
			'-',
			{ text: t('slides.moveUp'), icon: 'up', off: off || !index, act: () => swap(index, index - 1) },
			{ text: t('slides.moveDown'), icon: 'down', off: off || index === sections.length - 1, act: () => swap(index, index + 1) },
			'-',
			{
				text: t('slides.dropPart'),
				icon: 'close',
				off,
				act: () => {
					const rest = sections.filter(other => other !== section);
					if (rest.length) {
						const receiver = rest[Math.max(0, index - 1)];
						this.parts(
							rest.map(other =>
								other === receiver
									? {
											...other,
											slides: index ? [...other.slides, ...section.slides] : [...section.slides, ...other.slides],
										}
									: other,
							),
						);
					} else {
						this.parts([]);
					}
				},
			},
			{
				text: t('slides.dropPartSlides'),
				icon: 'trash',
				off: off || !section.slides.length || section.slides.length >= view.overview.slides.length,
				act: () =>
					void view.leave().then(() => {
						this.chosen.clear();
						return view.run({
							t: 'many',
							ops: [
								{ t: 'cut', ids: section.slides },
								{ t: 'sections', list: sections.filter(other => other !== section) },
							],
						});
					}),
			},
			{ text: t('slides.dropParts'), off, act: () => this.parts([]) },
		];
	}
}
