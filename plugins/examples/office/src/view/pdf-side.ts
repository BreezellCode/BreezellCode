import { AnnotationMode } from 'pdfjs-dist';
import type { Leaf } from '../pdf/model';
import { el, reportProblem, icon, Item, hasMainKey, menu, t, tell, tool } from './kit';
import type { View } from './pdf';
import { clamp, Note, PIXELS_PER_POINT, Size } from './pdf-sheet';
import { dragged, holdsSomething } from './pdf-sheet';
import { followMouse } from './drag';
import { onPhone } from './touch';

const THUMB_WIDTH = 112;
/** Of a small page with the room around it, on a phone, where they lie side by side. */
const CELL_WIDTH = 119;
/** How fast the list goes on under a finger that holds a page at its end. */
const EDGE = 44;
const EDGE_STEP = 9;
/** What stands beside the pages: small pages to choose and move, the table of contents, the notes. */
export class Side {
	constructor(private readonly view: View) {}
	readonly box = el('div', { class: 'side', hidden: true });
	readonly thumbs = el('div', { class: 'thumbs', tabIndex: 0, role: 'listbox', 'aria-multiselectable': 'true' });
	readonly lines = el('div', { class: 'lines', hidden: true });
	readonly thumbsById = new Map<number, { box: HTMLElement; done: boolean }>();
	thumbTops = new Float64Array(1);
	readonly chosen = new Set<number>();
	lead = 0;
	tab = 'pages';
	/** How many small pages lie side by side. */
	private columns = 1;
	/** On a phone: what can be done with the chosen pages. */
	private readonly acts = el('div', { class: 'acts', role: 'toolbar', hidden: true });
	/** The way back: first to no page chosen, then to the pages. */
	back(): void {
		if (this.chosen.size) {
			this.chosen.clear();
			this.place();
		} else {
			this.openTab('');
			this.view.keep();
		}
	}
	/** Where one goes to from here is under the panel, on a phone. */
	private leave(): void {
		if (onPhone()) {
			this.chosen.clear();
			this.openTab('');
			this.view.keep();
		}
	}
	openTab(tab: string): void {
		this.box.hidden = !tab;
		this.view.tools.get('side')?.classList.toggle('on', !!tab);
		if (tab) {
			this.tab = tab;
			if (!this.box.firstChild) {
				const tabButton = (id: string, iconName: string, text: string) =>
					el(
						'button',
						{
							title: text,
							'aria-label': text,
							'data-tab': id,
							onclick: () => {
								this.openTab(id);
								this.view.keep();
							},
						},
						icon(iconName),
					);
				this.box.append(
					el(
						'div',
						{ class: 'tabs' },
						tabButton('pages', 'page', t('pdf.tab.pages')),
						tabButton('contents', 'list', t('pdf.tab.contents')),
						tabButton('notes', 'note', t('pdf.tab.notes')),
						tabButton('files', 'clip', t('pdf.tab.files')),
						onPhone() && tool('close', t('ui.close'), () => this.leave()),
					),
					this.thumbs,
					this.lines,
					...(onPhone() ? [this.acts] : []),
				);
				this.listenOnThumbs();
			}
			this.box
				.querySelectorAll('.tabs button[data-tab]')
				.forEach(button => button.classList.toggle('on', (button as HTMLElement).dataset.tab === tab));
			this.thumbs.hidden = tab !== 'pages';
			this.lines.hidden = tab === 'pages';
			this.acts.hidden = tab !== 'pages';
			if (tab === 'pages') {
				this.places();
				this.scrollToCurrent(true);
			} else {
				this.lines.replaceChildren();
				void (tab === 'contents' ? this.contents() : tab === 'files' ? this.attached() : this.listNotes()).catch(reportProblem);
			}
		} else {
			this.thumbsById.forEach(thumb => thumb.box.remove());
			this.thumbsById.clear();
		}
	}
	cell(leaf: Leaf): Size {
		const { w: width, h: height } = this.view.sizeOf(leaf);
		const scale = Math.min(THUMB_WIDTH / width, 158 / height);
		return { w: width * scale, h: height * scale };
	}
	places(): void {
		if (this.box.hidden || this.tab !== 'pages') {
			return;
		}
		const { leaves } = this.view.model;
		let y = 8;
		this.columns = onPhone() ? Math.max(2, Math.floor(this.thumbs.clientWidth / CELL_WIDTH)) : 1;
		this.thumbTops = new Float64Array(leaves.length + 1);
		for (let first = 0; first < leaves.length; first += this.columns) {
			const row = leaves.slice(first, first + this.columns);
			this.thumbTops.fill(y, first, first + row.length);
			y += Math.max(...row.map(leaf => this.cell(leaf).h)) + 30;
		}
		this.thumbTops[leaves.length] = y;
		let endMark = this.thumbs.querySelector('.end') as HTMLElement | null;
		if (!endMark) {
			endMark = el('div', { class: 'end' });
			endMark.style.cssText = 'position:absolute;width:1px;height:1px';
			this.thumbs.append(endMark);
		}
		endMark.style.top = `${y}px`;
		this.place();
	}
	place(): void {
		const { leaves } = this.view.model;
		const top = this.thumbs.scrollTop;
		const viewHeight = this.thumbs.clientHeight || 600;
		const current = this.view.front();
		const wanted = new Set<number>();
		leaves.forEach((leaf, index) => {
			if (this.thumbTops[this.nextRow(index)] < top - viewHeight * 0.5 || this.thumbTops[index] > top + viewHeight * 1.5) {
				return;
			}
			wanted.add(leaf.id);
			let thumb = this.thumbsById.get(leaf.id);
			const { w: width, h: height } = this.cell(leaf);
			const key = this.view.key(leaf);
			if (!thumb) {
				thumb = {
					box: el('div', { class: 'thumb', role: 'option' }, el('div', { class: 'leaf' }), el('div', { class: 'no' })),
					done: false,
				};
				this.thumbsById.set(leaf.id, thumb);
				this.thumbs.append(thumb.box);
			}
			if (thumb.box.dataset.key !== key) {
				thumb.box.dataset.key = key;
				thumb.done = false;
			}
			thumb.box.dataset.id = String(leaf.id);
			thumb.box.style.top = `${this.thumbTops[index]}px`;
			if (this.columns > 1) {
				thumb.box.style.left = `${((index % this.columns) / this.columns) * 100}%`;
				thumb.box.style.width = `${100 / this.columns}%`;
			}
			const paper = thumb.box.firstElementChild as HTMLElement;
			paper.style.width = `${width}px`;
			paper.style.height = `${height}px`;
			thumb.box.lastElementChild!.textContent = String(index + 1);
			thumb.box.className = `thumb${this.chosen.has(leaf.id) ? ' on' : ''}${index === current ? ' now' : ''}${this.view.fresh.leaves.includes(leaf.id) ? ' fresh' : ''}`;
			thumb.box.setAttribute('aria-selected', String(this.chosen.has(leaf.id)));
			thumb.box.setAttribute('aria-label', t('pdf.page', index + 1));
		});
		for (const [id, thumb] of this.thumbsById) {
			if (!wanted.has(id)) {
				thumb.box.remove();
				this.thumbsById.delete(id);
			}
		}
		this.showActs();
		this.view.pump();
	}
	/** The first page below the row of this one. */
	private nextRow(index: number): number {
		return Math.min(this.view.model.leaves.length, (Math.floor(index / this.columns) + 1) * this.columns);
	}
	private showActs(): void {
		const { chosen, view } = this;
		const ids = [...chosen];
		const state = ids.join();
		if (!onPhone() || (this.acts.dataset.state === state && this.acts.firstChild)) {
			return;
		}
		this.acts.dataset.state = state;
		const canArrange = view.can('arrange');
		if (!ids.length) {
			this.acts.replaceChildren(
				el('span', { class: 'hint' }, canArrange ? t('pdf.finger.pages') : ''),
				...(canArrange ? [tool('plus', t('pdf.insertEnd'), () => view.toolbox.insert())] : []),
			);
			return;
		}
		const more = tool('more', t('pdf.pagesMenu'), () => menu(this.items(), more));
		this.acts.replaceChildren(
			tool('close', t('ui.close'), () => this.back()),
			el('span', { class: 'hint' }, t('pdf.someChosen', ids.length)),
			...(canArrange
				? [
						tool('rotate', t('pdf.rotateRight'), () => void view.run({ t: 'turn', ids: this.ids(), by: 90 })),
						tool('trash', t('pdf.deletePages'), () => this.removePages()),
					]
				: []),
			more,
		);
	}
	async draw(): Promise<void> {
		if (this.box.hidden || this.tab !== 'pages' || this.view.busy) {
			return;
		}
		const top = this.thumbs.scrollTop;
		const next = [...this.thumbsById]
			.filter(([, thumb]) => !thumb.done)
			.sort((a, b) => Math.abs(parseFloat(a[1].box.style.top) - top) - Math.abs(parseFloat(b[1].box.style.top) - top))[0];
		if (!next) {
			return;
		}
		const [id, thumb] = next;
		const leaf = this.view.model.leaves.find(candidate => candidate.id === id);
		thumb.done = true;
		if (!leaf) {
			return;
		}
		this.view.busy = true;
		try {
			const { page: pdfPage, turn } = await this.view.sheetOf(leaf);
			const viewport = pdfPage.getViewport({ scale: PIXELS_PER_POINT, rotation: turn });
			this.view.learn(leaf, pdfPage, turn);
			const thumbViewport = pdfPage.getViewport({
				scale: ((PIXELS_PER_POINT * this.cell(leaf).w) / viewport.width) * (devicePixelRatio || 1),
				rotation: turn,
			});
			const canvas = el('canvas', {
				width: Math.max(1, Math.floor(thumbViewport.width)),
				height: Math.max(1, Math.floor(thumbViewport.height)),
			});
			await pdfPage.render({ canvas, viewport: thumbViewport, annotationMode: AnnotationMode.ENABLE }).promise;
			thumb.box.firstElementChild!.replaceChildren(canvas);
			if (!this.view.sheets.has(id)) {
				pdfPage.cleanup();
			}
		} catch (error) {
			console.error(error);
		} finally {
			this.view.busy = false;
			this.view.pump();
		}
	}
	scrollToCurrent(mustShow = false): void {
		if (this.box.hidden || this.tab !== 'pages') {
			return;
		}
		const index = this.view.front();
		const y = this.thumbTops[index];
		const { scrollTop, clientHeight } = this.thumbs;
		if (
			mustShow ||
			(!this.dragging &&
				document.activeElement !== this.thumbs &&
				(y < scrollTop || this.thumbTops[this.nextRow(index)] > scrollTop + clientHeight))
		) {
			this.thumbs.scrollTop = y - clientHeight / 3;
		}
		this.place();
	}
	choose(id: number, isAdding: boolean, isRange: boolean): void {
		const { leaves } = this.view.model;
		if (isRange) {
			const from = leaves.findIndex(leaf => leaf.id === this.lead);
			const to = leaves.findIndex(leaf => leaf.id === id);
			this.chosen.clear();
			leaves.slice(Math.min(from, to), Math.max(from, to) + 1).forEach(leaf => this.chosen.add(leaf.id));
		} else if (isAdding) {
			if (!this.chosen.delete(id)) {
				this.chosen.add(id);
			}
			this.lead = id;
		} else {
			this.chosen.clear();
			this.chosen.add(id);
			this.lead = id;
		}
		this.place();
	}
	dragging = false;
	listenOnThumbs(): void {
		this.thumbs.addEventListener('scroll', () => requestAnimationFrame(() => this.place()), { passive: true });
		const idUnder = (event: Event) => {
			const thumb = (event.target as HTMLElement).closest('.thumb') as HTMLElement | null;
			return thumb ? +thumb.dataset.id! : undefined;
		};
		if (onPhone()) {
			this.listenForFingers(idUnder);
			return;
		}
		this.thumbs.addEventListener('contextmenu', event => {
			event.preventDefault();
			const id = idUnder(event);
			if (id !== undefined && !this.chosen.has(id)) {
				this.choose(id, false, false);
			}
			menu(this.items(), { x: event.clientX, y: event.clientY }, () => this.thumbs.focus());
		});
		this.thumbs.addEventListener('mousedown', down => {
			const id = idUnder(down);
			if (id === undefined || down.button) {
				return;
			}
			down.preventDefault();
			this.thumbs.focus({ preventScroll: true });
			const isMulti = hasMainKey(down) || down.shiftKey;
			const wasChosen = this.chosen.has(id);
			if (!wasChosen || isMulti) {
				this.choose(id, hasMainKey(down), down.shiftKey);
			}
			const startY = down.clientY;
			const carried = this.carry();
			followMouse(
				event => {
					if (this.dragging || Math.abs(event.clientY - startY) >= 5) {
						carried.move(event);
					}
				},
				() => {
					if (carried.drop()) {
						return;
					}
					if (wasChosen && !isMulti) {
						this.choose(id, false, false);
					}
					if (!isMulti) {
						void this.view.jump(this.view.model.leaves.findIndex(leaf => leaf.id === id));
					}
				},
			);
		});
	}
	/** The chosen pages on their way to another place in the list, with a line where they would go. */
	private carry(): { move(event: MouseEvent): void; drop(): boolean; dropped(): void } {
		let before: number | undefined;
		let line: HTMLElement | undefined;
		const { leaves } = this.view.model;
		const move = (event: MouseEvent) => {
			if (!this.view.can('arrange')) {
				return;
			}
			if (!line) {
				line = el('div', { class: 'drop' });
				this.thumbs.append(line);
				this.dragging = true;
			}
			const listRect = this.thumbs.getBoundingClientRect();
			if (this.columns === 1) {
				if (event.clientY < listRect.top + 24) {
					this.thumbs.scrollTop -= 14;
				} else if (event.clientY > listRect.bottom - 24) {
					this.thumbs.scrollTop += 14;
				}
			}
			const y = event.clientY - listRect.top + this.thumbs.scrollTop;
			if (this.columns > 1) {
				before = this.placeInRows((event.clientX - listRect.left) / listRect.width, y, line);
				return;
			}
			before = 0;
			while (before < leaves.length && this.thumbTops[before] + (this.thumbTops[before + 1] - this.thumbTops[before]) / 2 < y) {
				before++;
			}
			line.style.top = `${this.thumbTops[before] - 6}px`;
		};
		const dropped = () => {
			this.dragging = false;
			line?.remove();
		};
		const drop = () => {
			dropped();
			if (!line) {
				return false;
			}
			const ids = leaves.filter(leaf => this.chosen.has(leaf.id)).map(leaf => leaf.id);
			while (before! < leaves.length && ids.includes(leaves[before!].id)) {
				before!++;
			}
			const next = leaves[before!]?.id;
			const rest = leaves.filter(leaf => !ids.includes(leaf.id));
			const insertAt = next === undefined ? rest.length : rest.findIndex(leaf => leaf.id === next);
			const after = [...rest.slice(0, insertAt).map(leaf => leaf.id), ...ids, ...rest.slice(insertAt).map(leaf => leaf.id)];
			if (after.some((id, index) => id !== leaves[index].id)) {
				void this.view.run({ t: 'move', ids, before: next });
			}
			return true;
		};
		return { move, drop, dropped };
	}
	/** Which page the carried ones would stand before when they are let go here, in rows; the line goes there. */
	private placeInRows(across: number, y: number, line: HTMLElement): number {
		const { length } = this.view.model.leaves;
		const { columns, thumbTops } = this;
		let first = 0;
		while (first + columns < length && thumbTops[first + columns] <= y) {
			first += columns;
		}
		const column = clamp(Math.round(across * columns), 0, Math.min(columns, length - first));
		Object.assign(line.style, {
			top: `${thumbTops[first]}px`,
			height: `${thumbTops[this.nextRow(first)] - thumbTops[first] - 30}px`,
			left: `calc(${(column / columns) * 100}% - 2px)`,
		});
		return first + column;
	}
	/** A tap goes to a page. One that is held is chosen and can be carried to another place; then a tap chooses more. */
	private listenForFingers(idUnder: (event: Event) => number | undefined): void {
		const { thumbs } = this;
		let wasHeld = false;
		thumbs.addEventListener('contextmenu', event => event.preventDefault());
		thumbs.addEventListener('touchmove', event => holdsSomething() && event.preventDefault(), { passive: false });
		thumbs.addEventListener('pointerdown', down => {
			const id = idUnder(down);
			wasHeld = false;
			if (id === undefined || down.button) {
				return;
			}
			const carried = this.carry();
			const isAlone = !this.chosen.size;
			let last = down;
			let frame = 0;
			/* a finger at the end of the list does not move, and the list has to go on under it */
			const goOn = () => {
				const { top, bottom } = thumbs.getBoundingClientRect();
				const step = last.clientY < top + EDGE ? -EDGE_STEP : last.clientY > bottom - EDGE ? EDGE_STEP : 0;
				frame = step ? requestAnimationFrame(goOn) : 0;
				if (step) {
					thumbs.scrollTop += step;
					carried.move(last);
				}
			};
			const stop = () => {
				cancelAnimationFrame(frame);
				frame = 0;
			};
			dragged(
				down,
				event => {
					last = event;
					carried.move(event);
					frame ||= requestAnimationFrame(goOn);
				},
				() => {
					stop();
					if (carried.drop() && isAlone) {
						this.chosen.clear();
						this.place();
					}
				},
				{
					dropped: () => {
						stop();
						carried.dropped();
					},
					held: () => {
						wasHeld = true;
						if (!this.chosen.has(id)) {
							this.choose(id, true, false);
						}
					},
				},
			);
		});
		thumbs.addEventListener('click', event => {
			const id = idUnder(event);
			if (id === undefined || wasHeld) {
				return;
			}
			if (this.chosen.size) {
				this.choose(id, true, false);
				return;
			}
			const index = this.view.indexOf(id);
			this.leave();
			void this.view.jump(index);
		});
	}
	ids(): number[] {
		const chosen = this.view.model.leaves.filter(leaf => this.chosen.has(leaf.id)).map(leaf => leaf.id);
		return chosen.length && !this.box.hidden && this.tab === 'pages' ? chosen : [this.view.model.leaves[this.view.front()].id];
	}
	removePages(): void {
		const ids = this.ids();
		if (ids.length >= this.view.model.leaves.length) {
			reportProblem(new Error(t('problem.lastPage')));
			return;
		}
		this.chosen.clear();
		void this.view.run({ t: 'remove', ids });
	}
	/** What can be done with whole pages: the ones that are chosen, or the one that is looked at. */
	items(): Item[] {
		const ids = this.ids();
		const { view: view } = this;
		const isOff = !view.can('arrange');
		const count = ids.length;
		const lastIndex = view.indexOf(ids[count - 1]);
		const which = count > 1 ? t('pdf.someChosen', count) : t('pdf.page', lastIndex + 1);
		const cannotSave = !view.rights.owner && !(view.rights.copy && view.rights.arrange);
		return [
			{
				text: `${t('pdf.rotateRight')} · ${which}`,
				icon: 'rotate',
				off: isOff,
				act: () => void view.run({ t: 'turn', ids, by: 90 }),
			},
			{ text: `${t('pdf.rotateLeft')} · ${which}`, off: isOff, act: () => void view.run({ t: 'turn', ids, by: 270 }) },
			'-',
			{
				text: t('pdf.insertAfter', lastIndex + 1),
				icon: 'merge2',
				off: isOff,
				act: () => view.toolbox.insert(view.model.leaves[lastIndex + 1]?.id),
			},
			{ text: t('pdf.insertBefore', view.indexOf(ids[0]) + 1), off: isOff, act: () => view.toolbox.insert(ids[0]) },
			{ text: t('pdf.insertEnd'), off: isOff, act: () => view.toolbox.insert() },
			'-',
			{ text: `${t('pdf.savePages')} · ${which}`, icon: 'split', off: cannotSave, act: () => view.paper.extract(ids) },
			{
				text: `${t('pdf.savePictures')} · ${which}`,
				icon: 'picture',
				off: !view.rights.owner && !view.rights.copy,
				act: () => view.paper.pictures(ids),
			},
			{ text: t('pdf.split'), off: cannotSave || view.model.leaves.length < 2, act: () => view.paper.split() },
			'-',
			{
				text: `${t('pdf.deletePages')} · ${which}`,
				icon: 'trash',
				off: isOff || count >= view.model.leaves.length,
				act: () => this.removePages(),
			},
		];
	}
	/** The files that are carried along in this one. */
	async attached(): Promise<void> {
		const pdf = await this.view.pdf(0);
		const attachments = await pdf.getAttachments().catch(() => null);
		if (this.tab !== 'files') {
			return;
		}
		this.lines.replaceChildren(
			...(attachments?.size
				? [...attachments].map(([id, attachment]) =>
						el(
							'button',
							{ title: t('pdf.saveFile'), onclick: () => void this.view.paper.attachment(id, attachment.filename) },
							attachment.filename,
							el('small', {}, attachment.description || t('pdf.saveFile')),
						),
					)
				: [el('p', {}, t('pdf.noFiles'))]),
		);
	}
	/** All pages are chosen. */
	all(): void {
		this.view.model.leaves.forEach(leaf => this.chosen.add(leaf.id));
		this.scrollToCurrent();
	}
	/** Pages that are gone are let go of here too. */
	tidy(): void {
		const present = new Set(this.view.model.leaves.map(leaf => leaf.id));
		for (const [id, thumb] of this.thumbsById) {
			if (!present.has(id)) {
				thumb.box.remove();
				this.thumbsById.delete(id);
			}
		}
		for (const id of this.chosen) {
			if (!present.has(id)) {
				this.chosen.delete(id);
			}
		}
	}
	press(event: KeyboardEvent, key: string): boolean {
		if (document.activeElement !== this.thumbs || (key !== 'arrowdown' && key !== 'arrowup')) {
			return false;
		}
		const { leaves } = this.view.model;
		const index = clamp(leaves.findIndex(leaf => leaf.id === this.lead) + (key === 'arrowdown' ? 1 : -1), 0, leaves.length - 1);
		this.choose(leaves[index].id, false, event.shiftKey);
		void this.view.jump(index);
		return true;
	}
	async contents(): Promise<void> {
		const pdf = await this.view.pdf(0);
		const outline = (await pdf.getOutline().catch(() => null)) as
			{ title: string; dest: unknown; url?: string; items: unknown[] }[] | null;
		const rows: HTMLElement[] = [];
		const walk = (entries: typeof outline, depth: number) =>
			entries?.forEach(entry => {
				if (rows.length > 3000) {
					return;
				}
				const button = el(
					'button',
					{
						title: entry.title,
						onclick: () => {
							if (entry.url) {
								tell('open', entry.url);
							} else {
								this.leave();
								void this.view.follow(0, entry.dest);
							}
						},
					},
					entry.title,
				);
				button.style.paddingLeft = `${6 + depth * 12}px`;
				rows.push(button);
				walk(entry.items as typeof outline, depth + 1);
			});
		walk(outline, 0);
		if (this.tab === 'contents') {
			this.lines.replaceChildren(...(rows.length ? rows : [el('p', {}, t('pdf.noContents'))]));
		}
	}
	listing = 0;
	async listNotes(): Promise<void> {
		const run = ++this.listing;
		const rows: [number, HTMLElement][] = [];
		const { leaves, marks, gone } = this.view.model;
		const addRow = (index: number, id: string, kind: string, text: string) =>
			rows.push([
				index,
				el(
					'button',
					{
						onclick: () => {
							this.leave();
							void this.view.jump(index).then(() => {
								if (this.view.model.marks.some(mark => mark.id === id)) {
									this.view.marks.pick(id);
								}
							});
						},
					},
					text || kind,
					el('small', {}, `${t('pdf.page', index + 1)}${text ? ` · ${kind}` : ''}`),
				),
			]);
		marks.forEach(mark => {
			const index = leaves.findIndex(leaf => leaf.id === mark.page);
			addRow(index, mark.id, t(`pdf.${mark.kind}`), mark.text ?? '');
		});
		const show = () => {
			if (run === this.listing && this.tab === 'notes') {
				this.lines.replaceChildren(
					...(rows.length ? rows.sort((a, b) => a[0] - b[0]).map(row => row[1]) : [el('p', {}, t('pdf.noNotes'))]),
				);
			}
		};
		show();
		for (let i = 0; i < leaves.length && i < 1500; i++) {
			const leaf = leaves[i];
			const { page: pdfPage } = await this.view.sheetOf(leaf);
			if (run !== this.listing) {
				return;
			}
			for (const note of (await pdfPage.getAnnotations()) as Note[]) {
				if (['Widget', 'Link', 'Popup'].includes(note.subtype) || gone.includes(`${leaf.file}:${note.id}`)) {
					continue;
				}
				const kind = (
					{
						Highlight: 'highlight',
						Underline: 'underline',
						StrikeOut: 'strike',
						Text: 'note',
						FreeText: 'text',
						Ink: 'ink',
						Square: 'rect',
						Circle: 'ellipse',
						Line: 'line',
						Stamp: 'stamp',
					} as Record<string, string>
				)[note.subtype];
				addRow(i, '', kind ? t(`pdf.${kind}`) : note.subtype, note.contentsObj?.str ?? '');
			}
			if (!this.view.sheets.has(leaf.id)) {
				pdfPage.cleanup();
			}
			if (i % 40 === 39) {
				show();
			}
		}
		show();
	}
}
