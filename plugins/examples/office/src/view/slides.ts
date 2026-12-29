import type { Fill, LineSet } from '../slides/parts';
import type { SlideOp } from '../slides/edit';
import type { Item, Scene } from '../slides/deck';
import type { EffectInfo } from '../slides/stage';
import type { Body } from '../slides/text';
import {
	ask,
	call,
	Changed,
	hostApi,
	command,
	el,
	reportProblem,
	keepTypingInField,
	focusOnEntry,
	hasMainKey,
	menu,
	Notes,
	onAsk,
	onSettle,
	onChanged,
	onPrint,
	Picked,
	start,
	Start,
	style,
	t,
} from './kit';
import { Bar } from './slide-bar';
import { Clips } from './slide-clip';
import { drawSlide, drawParagraphs, Pictures, drawText } from './slide-draw';
import { Finder } from './slide-find';
import { growBox, shrinkText } from './slide-fit';
import { Format } from './slide-format';
import { Hands } from './slide-hands';
import { Keys } from './slide-keys';
import { Moves } from './slide-moves';
import { Press } from './slide-press';
import { Phone } from './slide-phone';
import { Paper } from './slide-print';
import { Show } from './slide-show';
import { Side } from './slide-side';
import { Caret, caretOf, dropWaiting, keepingCaret, readBody, setCaret, setInks, markAsWritten } from './slide-text';
import drawing from './slide.css';
import showing from './slide-show.css';
import css from './slides.css';
import phoneCss from './slides-phone.css';
import { onPhone } from './touch';

export interface Overview {
	w: number;
	h: number;
	slides: { id: number; hidden: boolean; v: string }[];
	fresh: { slides: number[]; items: { s: number; id: string }[]; by: string };
	loop: boolean;
	sections: { name: string; id: string; slides: number[] }[];
}
/** What the tools offer for a slide. */
export interface Look {
	layouts: { part: string; name: string; type: string }[];
	layout?: string;
	colors: Record<string, string>;
	fonts: { major?: string; minor?: string; majorEa?: string; minorEa?: string };
	motions: EffectInfo[];
}
export interface Edit {
	body: HTMLElement;
	at: string;
	item: Item;
	fileBody: Body;
	base: string;
	dirty: boolean;
	typed: number;
}
interface Kept {
	s?: number;
	zoom?: number;
	side?: boolean;
	notes?: boolean;
	sorter?: boolean;
}
export const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
/** A presentation on the page: the slide that is open, what is selected on it, and what is being typed. The parts around it have files of their own. */
export class View {
	overview: Overview;
	slideId = 0;
	scene?: Scene;
	look?: Look;
	readonly readOnly: boolean;
	readonly name: string;
	zoom?: number;
	scale = 1;
	line: Promise<unknown> = Promise.resolve();
	readonly pictures = new Pictures();
	/** When something was last done here, and not by the agent. */ actedAt = 0;
	private drawn = 0;
	private readonly kept = (hostApi.getState() ?? {}) as Kept;
	readonly alone: boolean;
	readonly roll = el('div', { class: 'roll', tabIndex: 0 });
	readonly sheet = el('div', { class: 'sheet' });
	readonly desk = el('div', { class: 'desk' }, this.roll);
	private readonly notes = new Notes(this.desk);
	readonly speak = el('textarea', { placeholder: t('slides.notes'), 'aria-label': t('slides.notes') });
	readonly speaking = el('div', { class: 'speak', hidden: true }, this.speak);
	readonly work = el('div', { class: 'work' });
	slide?: HTMLElement;
	selected: Item[] = [];
	edit?: Edit;
	/** Cells of a table that are chosen together. */ area?: { id: string; a: [number, number, number, number] };
	private commitTimer = 0;
	private composing = false;
	private notesTimer = 0;
	currentShow?: Show;
	/** What is another way for fingers and on a small screen; nothing elsewhere. */
	readonly phone = onPhone() ? new Phone(this) : undefined;
	readonly format = new Format(this);
	readonly keys = new Keys(this);
	readonly press = new Press(this);
	readonly hands = new Hands(this);
	readonly side = new Side(this);
	readonly finder = new Finder(this);
	readonly clip = new Clips(this);
	readonly moves = new Moves(this);
	readonly paper = new Paper(this);
	readonly bar: Bar;
	constructor(private readonly session: Start<Overview>) {
		this.overview = session.overview;
		this.readOnly = session.readonly;
		this.name = session.name;
		this.alone = !!session.alone;
		/* which buttons there are depends on what may be done here */
		this.bar = new Bar(this);
	}

	async open(): Promise<void> {
		style(drawing + css + showing + (this.phone ? phoneCss : ''));
		this.sheet.append(this.hands.overlay);
		this.roll.append(this.sheet);
		if (this.readOnly) {
			document.body.classList.add('ro');
			this.speak.readOnly = true;
		}
		this.side.box.hidden = this.kept.side === false || (innerWidth < 520 && !this.phone);
		this.speaking.hidden = !this.kept.notes;
		this.work.append(this.side.box, el('div', { class: 'main' }, this.desk, this.speaking), this.moves.box);
		document.body.append(...this.bar.boxes, this.work);
		this.phone?.open();
		this.zoom = this.kept.zoom;
		this.slideId = this.overview.slides.some(slide => slide.id === this.kept.s) ? this.kept.s! : (this.overview.slides[0]?.id ?? 0);
		if (this.kept.sorter) {
			this.side.sorter(true);
		}
		this.side.choose(this.slideId);
		this.listen();
		await this.load();
		this.notes.conflict(this.session.conflict);
		if (this.news()) {
			this.marked();
		}
		focusOnEntry(() => this.back());
	}
	/** The keyboard goes back to the text or the slide. */
	readonly back = (): void => {
		(this.edit?.body ?? (this.side.wide ? this.side.thumbs : this.roll)).focus({ preventScroll: true });
	};
	private news(): boolean {
		return !!(this.overview.fresh.slides.length || this.overview.fresh.items.length);
	}
	private marked(): void {
		const { by } = this.overview.fresh;
		this.notes.show('changed', t(by === 'disk' ? 'ui.diskReloaded' : 'ui.aiChanged'), [
			...(by === 'ai' ? [[t('ui.undoIt'), () => void this.flush().then(() => command('undo'))] as [string, () => void]] : []),
			[
				t('ui.clearMarks'),
				() => {
					this.notes.hide('changed');
					this.overview.fresh = { slides: [], items: [], by: '' };
					this.slide?.querySelectorAll('.fresh').forEach(element => element.classList.remove('fresh'));
					this.side.place();
					void ask('clearMarks');
				},
			],
		]);
	}
	indexOf(id = this.slideId): number {
		return this.overview.slides.findIndex(slide => slide.id === id);
	}
	private tipBox?: HTMLElement;
	/** A few words by the mouse while something is turned or sized. */
	tip(text?: string, mouse?: MouseEvent): void {
		if (!text || !mouse) {
			this.tipBox?.remove();
			this.tipBox = undefined;
			return;
		}
		this.tipBox ??= document.body.appendChild(el('div', { class: 'tip' }));
		this.tipBox.textContent = text;
		this.tipBox.style.left = `${mouse.clientX + 14}px`;
		this.tipBox.style.top = `${mouse.clientY + (this.phone ? -64 : 14)}px`;
	}

	// --- the slide ---
	async load(): Promise<void> {
		const id = this.slideId;
		const request = ++this.drawn;
		const [scene, look] = this.overview.slides.length
			? await Promise.all([ask<Scene>('slide', { id }), ask<Look>('style', { id }).catch(() => undefined)])
			: [];
		if (this.hands.holding) {
			/* what is under the mouse is not drawn anew at its old place; an edit made with it brings the slide again */
			const { line } = this;
			await this.hands.letGo;
			if (line !== this.line) {
				return;
			}
		}
		if (request !== this.drawn) {
			return;
		}
		this.scene = scene;
		this.styled(look);
		this.draw();
	}
	private styled(look: Look | undefined): void {
		this.look = look;
		setInks(look?.colors ?? {});
	}
	private draw(): void {
		const scene = this.scene;
		const editBefore = this.edit;
		const caretBefore = editBefore && caretOf(editBefore.body);
		const selectedBefore = this.selected;
		this.edit = undefined;
		this.selected = [];
		this.slide?.remove();
		document.getElementById('state')?.remove();
		if (!scene) {
			this.slide = undefined;
			this.desk.append(el('div', { class: 'state', id: 'state' }, el('p', {}, t('slides.empty'))));
			this.hands.frame();
			this.updateBar();
			this.side.place();
			return;
		}
		this.slide = drawSlide(scene, this.overview.w, this.overview.h, this.pictures);
		this.sheet.prepend(this.slide);
		for (const mark of this.overview.fresh.items) {
			if (mark.s === this.slideId) {
				this.box(mark.id)?.classList.add('fresh');
			}
		}
		if (document.activeElement !== this.speak && !this.notesTimer) {
			this.speak.value = scene.notes;
		}
		this.selected = selectedBefore.flatMap(item => this.same(item) ?? []);
		this.fit();
		if (editBefore) {
			const body = this.bodyOf(editBefore.at);
			if (body) {
				this.enter(body, caretBefore ?? undefined);
			}
		}
		this.paintArea();
		this.finder.glow();
		this.updateBar();
		this.side.place();
		this.moves.show();
	}
	private *all(items: readonly Item[] = this.scene?.items ?? []): Generator<Item> {
		for (const item of items) {
			yield item;
			if (item.kids) {
				yield* this.all(item.kids);
			}
		}
	}
	item(id: string): Item | undefined {
		for (const item of this.all()) {
			if (item.id === id) {
				return item;
			}
		}
		return undefined;
	}
	byNumber(itemNumber: number): Item | undefined {
		for (const item of this.all()) {
			if (item.i === itemNumber) {
				return item;
			}
		}
		return undefined;
	}
	/** What a shape is now: its place among the others may be another one. */
	private same(before: Item): Item | undefined {
		const items = [...this.all()].filter(item => !item.fixed);
		return (
			(before.i ? items.find(item => item.i === before.i) : undefined) ??
			items.find(item => item.id === before.id && item.k === before.k)
		);
	}
	box(id: string): HTMLElement | null {
		return this.slide?.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(id)}"]`) ?? null;
	}
	bodyOf(at: string): HTMLElement | null {
		return this.slide?.querySelector<HTMLElement>(`.body[data-at="${CSS.escape(at)}"]`) ?? null;
	}
	fit(): void {
		if (!this.roll.clientWidth) {
			return;
		}
		const { w, h } = this.overview;
		const edges = this.phone ? 16 : 48;
		const roomWidth = this.roll.clientWidth - edges;
		const roomHeight = this.roll.clientHeight - edges;
		this.scale = this.zoom ?? clamp(Math.min(roomWidth / w, roomHeight / h), 0.05, 6);
		this.sheet.style.width = `${w * this.scale}px`;
		this.sheet.style.height = `${h * this.scale}px`;
		if (this.slide) {
			this.slide.style.transform = `scale(${this.scale})`;
		}
		this.bar.zoomed(this.scale);
		this.hands.frame();
	}
	zoomTo(zoom: number | undefined): void {
		this.zoom = zoom === undefined ? undefined : clamp(zoom, 0.1, 6);
		const { roll } = this;
		const x = (roll.scrollLeft + roll.clientWidth / 2) / Math.max(1, roll.scrollWidth);
		const y = (roll.scrollTop + roll.clientHeight / 2) / Math.max(1, roll.scrollHeight);
		this.fit();
		roll.scrollLeft = x * roll.scrollWidth - roll.clientWidth / 2;
		roll.scrollTop = y * roll.scrollHeight - roll.clientHeight / 2;
		this.keep();
	}
	keep(): void {
		hostApi.setState({
			s: this.slideId,
			zoom: this.zoom,
			side: !this.side.box.hidden,
			notes: !this.speaking.hidden,
			sorter: this.side.wide,
		} satisfies Kept);
	}
	async show(id: number, alone = true): Promise<void> {
		if (alone) {
			this.side.choose(id);
		}
		if (id === this.slideId && this.scene) {
			return;
		}
		await this.leave();
		this.slideId = id;
		this.selected = [];
		this.area = undefined;
		this.phone?.whole();
		this.keep();
		await this.load();
		this.roll.scrollTop = 0;
		this.side.see();
	}
	turn(by: number): void {
		if (this.hands.holding) {
			return;
		}
		const slide = this.overview.slides[clamp(this.indexOf() + by, 0, this.overview.slides.length - 1)];
		if (slide && slide.id !== this.slideId) {
			void this.show(slide.id);
		}
	}
	updateBar(): void {
		this.phone?.arrange();
		this.bar.state();
	}
	/** For the chat: the slide, or the shape or words selected on it. */
	private async asked(): Promise<Picked> {
		const words = this.edit
			? (getSelection()
					?.toString()
					.replace(/\u200b/g, '') ?? '')
			: '';
		const single = this.selected.length === 1 ? this.selected[0] : undefined;
		const at = this.edit?.at ?? (single?.b ? single.id : undefined);
		await this.flush();
		const name = at !== undefined && this.scene ? (single?.n ?? '') : '';
		return {
			label: `${t('slides.slide', this.indexOf() + 1)}${name ? ` · ${name.slice(0, 40)}` : ''}`,
			query: { s: this.slideId, ...(at !== undefined ? { at } : {}), ...(words ? { text: words.slice(0, 100_000) } : {}) },
		};
	}
	/** The slide show, from the first slide or from the one that is open. */
	async startShow(here: boolean, helper = false): Promise<void> {
		if (this.currentShow || !this.overview.slides.length) {
			return;
		}
		await this.flush();
		const { overview: overview } = this;
		this.currentShow = new Show(
			{
				w: overview.w,
				h: overview.h,
				slides: overview.slides,
				loop: overview.loop,
				scene: id => ask<Scene>('slide', { id }),
				pictures: this.pictures,
				sideways: this.phone?.sideways,
				ended: id => {
					void this.show(id);
				},
			},
			() => {
				this.currentShow = undefined;
				this.back();
			},
		);
		await this.currentShow.open(here ? this.indexOf() : 0, helper);
	}

	// --- edits ---
	run(op: SlideOp, redraw = true): Promise<void> {
		this.actedAt = Date.now();
		const done = this.line.then(async () => {
			try {
				await call('run', op);
				await (redraw ? this.refresh() : this.renew());
			} catch (error) {
				reportProblem(error);
				await this.refresh();
			}
		});
		this.line = done.catch(() => {});
		return done;
	}
	/** Does something that puts new things on the slide, and selects them. */
	async runAndSelect(op: SlideOp): Promise<Item | undefined> {
		if (this.readOnly) {
			return undefined;
		}
		await this.leave();
		const oldNumbers = new Set([...this.all()].map(item => item.i));
		await this.run(op);
		const added = (this.scene?.items ?? []).filter(item => !oldNumbers.has(item.i) && !item.fixed);
		if (added.length) {
			this.pick(added);
		}
		return added[0];
	}
	/** Takes what the file says now without drawing it: the page shows it already, but the next edit builds on it. */
	private async renew(): Promise<void> {
		const id = this.slideId;
		const request = this.drawn;
		const scene = await ask<Scene>('slide', { id });
		if (id !== this.slideId || request !== this.drawn) {
			return;
		}
		this.scene = scene;
		const { selected: sel, edit } = this;
		if (!this.hands.holding) {
			this.selected = sel.flatMap(item => {
				const current = this.same(item);
				if (current && this.hands.nudging) {
					current.x = item.x;
					current.y = item.y;
				}
				return current ?? [];
			});
		}
		const found = edit && this.find(scene, edit.at);
		if (found?.b) {
			edit!.item = found.it;
			edit!.fileBody = found.b;
		}
		this.updateBar();
	}
	private async refresh(change?: Changed): Promise<void> {
		const typed = this.edit?.typed;
		const slidesBefore = this.overview.slides;
		const index = this.indexOf();
		if (change?.by === 'disk') {
			this.pictures.drop();
			this.side.forget();
		}
		this.overview = await ask<Overview>('overview');
		const at = change?.at as { s?: number; id?: string } | undefined;
		if (
			at?.s &&
			this.indexOf(at.s) >= 0 &&
			(change!.by === 'undo' || (change!.by === 'ai' && Date.now() - this.actedAt > 3000)) &&
			at.s !== this.slideId
		) {
			this.edit = undefined;
			this.selected = [];
			this.slideId = at.s;
			this.side.choose(at.s);
		}
		if (this.indexOf() < 0) {
			this.edit = undefined;
			this.selected = [];
			this.slideId = this.overview.slides[clamp(index, 0, this.overview.slides.length - 1)]?.id ?? 0;
		}
		this.side.tidy();
		if (this.overview.slides.length !== slidesBefore.length) {
			this.side.see();
		}
		if (this.news()) {
			this.marked();
		} else {
			this.notes.hide('changed');
		}
		if (this.edit && (this.edit.dirty || this.composing || this.edit.typed !== typed)) {
			this.side.place();
			return;
		}
		await this.load();
	}
	/** The list of slides as it is now, without the slide itself. */
	async recount(): Promise<void> {
		this.overview = await ask<Overview>('overview');
		this.side.place();
	}
	/** Writes what was typed; what is on the page stays as it is, so typing goes on without a break. */
	commit(): void {
		clearTimeout(this.commitTimer);
		this.commitTimer = 0;
		const edit = this.edit;
		if (!edit?.dirty || this.composing) {
			return;
		}
		edit.dirty = false;
		const paras = readBody(edit.body);
		const written = JSON.stringify(paras);
		if (written === edit.base) {
			return;
		}
		const countBefore = edit.fileBody.paras.length;
		const setsParagraphs = paras.some(paragraph => Object.keys(paragraph).length > 2);
		markAsWritten(edit.body);
		edit.base = JSON.stringify(readBody(edit.body));
		const grownHeight = growBox(this, edit);
		const fit = shrinkText(edit);
		const typed = edit.typed;
		const done = this.run(
			{ t: 'words', s: this.slideId, at: edit.at, paras, ...(grownHeight ? { h: grownHeight } : {}), ...(fit ? { fit } : {}) },
			false,
		);
		void done.then(() => {
			if (this.edit !== edit || edit.typed !== typed || this.composing) {
				return;
			}
			if (paras.length !== countBefore || setsParagraphs) {
				this.relay(edit);
			}
			this.side.later();
		});
	}
	/** Draws the text anew from the file, for the signs and indents of lists, with the caret where it was. */
	private relay(edit: Edit): void {
		const fileBody = this.find(this.scene, edit.at)?.b;
		if (!fileBody) {
			return;
		}
		edit.fileBody = fileBody;
		keepingCaret(edit.body, () => edit.body.replaceChildren(...drawParagraphs(fileBody)));
		edit.base = JSON.stringify(readBody(edit.body));
		this.mark(edit);
	}
	find(scene: Scene | undefined, at: string): { it: Item; b?: Body } | undefined {
		const [id, cell] = at.split('/');
		const item = scene && [...this.all(scene.items)].find(item => item.id === id);
		if (!item) {
			return undefined;
		}
		if (!cell) {
			return { it: item, b: item.b };
		}
		const [row, col] = cell.split(',').map(Number);
		return { it: item, b: item.rows?.[row]?.c[col]?.b };
	}
	async flush(): Promise<void> {
		if (this.composing) {
			this.edit?.body.blur();
			this.composing = false;
		}
		this.commit();
		this.hands.nudged();
		this.speakNow();
		await this.line;
	}
	private speakNow(): void {
		if (!this.notesTimer) {
			return;
		}
		clearTimeout(this.notesTimer);
		this.notesTimer = 0;
		if (this.scene && this.speak.value !== this.scene.notes) {
			this.scene.notes = this.speak.value;
			void this.run({ t: 'notes', s: this.slideId, text: this.speak.value }, false);
		}
	}
	private mark(edit: Edit): void {
		const empty = !edit.body.textContent?.replace(/\u200b/g, '') && edit.fileBody.paras.length > 0;
		if (edit.body.dataset.hint) {
			edit.body.classList.toggle('empty', empty && edit.body.children.length < 2);
		}
		for (const line of edit.body.children) {
			line.classList.toggle('void', !line.textContent?.replace(/\u200b/g, ''));
		}
	}

	enter(body: HTMLElement, at?: Caret, point?: { x: number; y: number }): void {
		const key = body.dataset.at!;
		const found = this.find(this.scene, key);
		if (!found?.b) {
			return;
		}
		if (this.edit?.body !== body) {
			void this.leave();
			this.pick([this.selected.length === 1 && key.startsWith(this.selected[0].id) ? this.selected[0] : found.it]);
			body.contentEditable = this.readOnly ? 'false' : 'true';
			body.closest('.item')?.classList.add('editing');
			this.edit = { body, at: key, item: found.it, fileBody: found.b, base: JSON.stringify(readBody(body)), dirty: false, typed: 0 };
			this.mark(this.edit);
			this.hands.frame();
		}
		if (!this.readOnly) {
			body.focus({ preventScroll: true });
		}
		if (at) {
			setCaret(body, at);
		} else {
			const range = point && document.caretRangeFromPoint(point.x, point.y);
			if (range && body.contains(range.startContainer)) {
				const selection = getSelection();
				selection?.removeAllRanges();
				selection?.addRange(range);
			} else {
				const lastLine = body.children.length - 1;
				setCaret(body, { a: [lastLine, 1e9], b: [lastLine, 1e9] });
			}
		}
		this.phone?.closerTo(body);
		this.updateBar();
	}
	async leave(): Promise<void> {
		this.hands.cutEnd(true);
		const edit = this.edit;
		if (!edit) {
			this.hands.nudged();
			this.speakNow();
			return;
		}
		this.composing = false;
		this.commit();
		this.edit = undefined;
		edit.body.contentEditable = 'false';
		edit.body.closest('.item')?.classList.remove('editing');
		getSelection()?.removeAllRanges();
		this.hands.frame();
		this.updateBar();
		await this.line;
	}
	pick(items: Item[]): void {
		this.hands.cutEnd(true);
		if (this.area && !items.some(item => item.id === this.area!.id)) {
			this.area = undefined;
			this.paintArea();
		}
		this.selected = items;
		this.hands.frame();
		this.updateBar();
		this.moves.chosen();
	}
	paintArea(): void {
		this.slide?.querySelectorAll('td.picked').forEach(cell => cell.classList.remove('picked'));
		const { area } = this;
		if (!area) {
			return;
		}
		const item = this.item(area.id);
		const [r1, c1, r2, c2] = area.a;
		if (!item?.rows) {
			this.area = undefined;
			return;
		}
		for (let row = r1; row <= r2; row++) {
			for (let col = c1; col <= c2; col++) {
				this.bodyOf(`${area.id}/${row},${col}`)?.closest('td')?.classList.add('picked');
			}
		}
	}
	/** The cells that a tool for tables works on: those chosen, or the one with the caret, or all. */
	cells(): { it: Item; a: [number, number, number, number]; all?: true } | undefined {
		const table = this.selected.length === 1 && this.selected[0].k === 'table' ? this.selected[0] : undefined;
		if (!table?.rows || !table.cols) {
			return undefined;
		}
		if (this.area?.id === table.id) {
			return { it: table, a: this.area.a };
		}
		const match = /\/(\d+),(\d+)$/.exec(this.edit?.at ?? '');
		if (match) {
			const row = +match[1];
			const col = +match[2];
			const cell = table.rows[row]?.c[col];
			return { it: table, a: [row, col, row + (cell?.rs ?? 1) - 1, col + (cell?.cs ?? 1) - 1] };
		}
		return { it: table, a: [0, 0, table.rows.length - 1, table.cols.length - 1], all: true };
	}

	/** Writes something about what is selected: `f` makes the edit from the shapes, or from each of them. */
	editSelected(makeOp: (ids: string[]) => SlideOp): void {
		if (this.readOnly || !this.selected.length) {
			return;
		}
		this.hands.nudged();
		void this.line.then(() => {
			if (this.selected.length) {
				void this.run(makeOp(this.selected.map(item => item.id)));
			}
		});
	}
	paintShapes(changes: { fill?: Fill; clear?: number; line?: LineSet | null; shadow?: boolean; geo?: string }): void {
		this.editSelected(ids => ({ t: 'look', s: this.slideId, ids, ...changes }));
	}

	// --- shapes ---
	deleteSelected(): void {
		if (this.readOnly || !this.selected.length) {
			return;
		}
		this.hands.forget();
		const ids = this.selected.map(item => item.id);
		this.selected = [];
		void this.run({ t: 'drop', s: this.slideId, ids });
	}
	/** Where something new goes: in the empty holder of the slide when there is one, else in the middle. */
	spot(width: number, height: number, fill = false): { x: number; y: number; w: number; h: number; drop?: string } {
		const { overview: overview } = this;
		const holder = (this.scene?.items ?? []).find(
			item =>
				item.hint !== undefined &&
				!item.fixed &&
				item.ph !== 'title' &&
				!/^(subTitle|dt|ftr|sldNum)$/.test(item.ph ?? '') &&
				!!item.b &&
				!item.b.paras.some(paragraph => paragraph.runs.length) &&
				item.h > 120,
		);
		const box = holder ?? { x: overview.w * 0.15, y: overview.h * 0.15, w: overview.w * 0.7, h: overview.h * 0.7 };
		const scale = fill && holder ? 1 : Math.min(holder ? Infinity : 1, box.w / width, box.h / height);
		const boxWidth = fill && holder ? box.w : width * scale;
		const boxHeight = fill && holder ? box.h : height * scale;
		return {
			x: box.x + (box.w - boxWidth) / 2,
			y: box.y + (box.h - boxHeight) / 2,
			w: boxWidth,
			h: boxHeight,
			...(holder ? { drop: holder.id } : {}),
		};
	}
	/** Puts something new on the slide, in place of an empty holder when it takes that one's room. */
	async add(
		width: number,
		height: number,
		make: (box: { x: number; y: number; w: number; h: number }) => SlideOp,
		fill = false,
	): Promise<Item | undefined> {
		await this.leave();
		const { drop, ...box } = this.spot(width, height, fill);
		const op = make(box);
		return this.runAndSelect(drop ? { t: 'many', ops: [op, { t: 'drop', s: this.slideId, ids: [drop] }] } : op);
	}
	async picture(bytes: Uint8Array, name = ''): Promise<void> {
		try {
			const usable = await this.clip.usable(bytes, name);
			if (usable) {
				await this.add(usable.w, usable.h, box => ({
					t: 'picture',
					s: this.slideId,
					bytes: usable.bytes,
					kind: usable.kind,
					...box,
					...(name ? { name: name.replace(/\.\w+$/, '') } : {}),
				}));
			}
		} catch (error) {
			reportProblem(error);
		}
	}
	async pickPicture(): Promise<{ bytes: Uint8Array; name: string } | undefined> {
		try {
			return await call<{ name: string; bytes: Uint8Array } | undefined>('pickPicture');
		} catch (error) {
			reportProblem(error);
			return undefined;
		}
	}
	textBox(): void {
		this.hands.draw(
			'text',
			box =>
				void this.runAndSelect({
					t: 'box',
					s: this.slideId,
					...box,
					w: Math.max(box.w, 40),
					h: Math.max(box.h, 34),
					size: 18,
				}).then(item => {
					const body = item && this.bodyOf(item.id);
					if (body) {
						this.enter(body);
					}
				}),
		);
	}
	/** Begins text in a shape that has none yet. */
	typeInShape(item: Item): void {
		let body = this.bodyOf(item.id);
		if (!body && item.rows) {
			body = this.box(item.id)?.querySelector('.body') ?? null;
		}
		if (!body && item.k === 'shape' && item.tr && !item.cx && !this.readOnly && item.w > 8 && item.h > 8) {
			const emptyBody: Body = {
				paras: [
					{
						lvl: 0,
						al: 'center',
						l: 0,
						i: 0,
						runs: [],
						end: { s: 18, c: item.f?.c && /^#/.test(item.f.c) ? '#ffffff' : '#000000' },
					},
				],
				anchor: 'middle',
				ins: [9.6, 4.8, 9.6, 4.8],
				wrap: true,
			};
			item.b = emptyBody;
			const element = drawText(emptyBody, item.id);
			const [left, top, right, bottom] = item.tr;
			Object.assign(element.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
			this.box(item.id)?.append(element);
			body = this.bodyOf(item.id);
		}
		if (body) {
			this.enter(body);
		}
	}

	private listen(): void {
		new ResizeObserver(() => {
			this.fit();
			this.side.place();
		}).observe(this.roll);
		addEventListener('keydown', event => this.keys.press(event), true);
		onAsk(() => this.asked());
		onSettle(() => this.flush());
		onPrint(() => this.paper.open());
		addEventListener('blur', () => void this.flush());
		document.addEventListener('visibilitychange', () => {
			void this.flush();
			if (document.hidden) {
				this.pictures.drop();
				this.side.clear();
			} else {
				this.side.place();
				if (this.slide?.querySelector('img')) {
					void this.load();
				}
			}
		});
		addEventListener('pagehide', () => void this.flush());
		onChanged(change => {
			this.notes.conflict(!!change.conflict);
			if (change.by === 'saved' || change.mine) {
				return;
			}
			this.line = this.line.then(() => this.refresh(change)).catch(reportProblem);
		});
		this.listenToWheel();
		this.listenToMouse();
		this.listenToText();
		this.listenToNotes();
	}
	private listenToWheel(): void {
		let rolledBy = 0;
		let lastRoll = 0;
		this.roll.addEventListener(
			'wheel',
			event => {
				if (hasMainKey(event) || event.ctrlKey) {
					event.preventDefault();
					this.zoomTo(this.scale * Math.exp(-clamp(event.deltaY, -120, 120) * 0.0022));
					return;
				}
				if (this.roll.scrollHeight > this.roll.clientHeight + 2) {
					return;
				}
				const now = Date.now();
				if (now - lastRoll > 400) {
					rolledBy = 0;
				}
				lastRoll = now;
				rolledBy += event.deltaY * (event.deltaMode ? 30 : 1);
				if (Math.abs(rolledBy) >= 60) {
					this.turn(Math.sign(rolledBy));
					rolledBy = 0;
				}
			},
			{ passive: false },
		);
	}
	private listenToMouse(): void {
		this.roll.addEventListener('mousedown', event => this.press.down(event));
		this.roll.addEventListener('dblclick', event => {
			const item = this.selected.length === 1 ? this.selected[0] : undefined;
			if (item?.k === 'chart' && !this.readOnly) {
				event.preventDefault();
				void this.bar.numbers();
			} else if (item?.kids && !this.readOnly) {
				const address = (event.target as HTMLElement).closest<HTMLElement>('.body')?.dataset.at;
				const body = address && this.bodyOf(address);
				if (body) {
					this.enter(body, undefined, { x: event.clientX, y: event.clientY });
				}
			}
		});
		this.roll.addEventListener('contextmenu', event => {
			if (this.phone && !this.phone.asksMenu(event)) {
				return;
			}
			event.preventDefault();
			menu(this.bar.context(), { x: event.clientX, y: event.clientY }, this.back);
		});
		this.roll.addEventListener('dragstart', event => event.preventDefault());
		this.roll.addEventListener('dragover', event => {
			if (!this.readOnly && event.dataTransfer?.types.includes('Files')) {
				event.preventDefault();
			}
		});
		this.roll.addEventListener('drop', event => {
			event.preventDefault();
			void this.clip.files([...(event.dataTransfer?.files ?? [])]);
		});
	}
	private listenToText(): void {
		this.roll.addEventListener('input', () => {
			const edit = this.edit;
			if (!edit) {
				return;
			}
			this.actedAt = Date.now();
			edit.dirty = true;
			edit.typed++;
			this.mark(edit);
			clearTimeout(this.commitTimer);
			this.commitTimer = window.setTimeout(() => {
				this.commit();
			}, 450);
		});
		this.roll.addEventListener('compositionstart', () => {
			this.composing = true;
		});
		this.roll.addEventListener('compositionend', () => {
			this.composing = false;
			const edit = this.edit;
			if (edit) {
				edit.dirty = true;
				clearTimeout(this.commitTimer);
				this.commitTimer = window.setTimeout(() => this.commit(), 450);
			}
		});
		this.roll.addEventListener('beforeinput', event => {
			const attribute = { formatBold: 'b', formatItalic: 'i', formatUnderline: 'u' }[event.inputType] as 'b' | undefined;
			if (attribute) {
				event.preventDefault();
				this.format.toggle(attribute);
			} else if (this.phone && this.area && /^deleteContent/.test(event.inputType)) {
				/* a phone's keyboard does not say which key it was */
				event.preventDefault();
				this.format.emptyCells();
			} else if (/^format|^history|^insertFromDrop/.test(event.inputType)) {
				event.preventDefault();
			} else if (this.edit && !event.isComposing && event.inputType.startsWith('delete')) {
				dropWaiting(this.edit.body, true);
			}
		});
		let timer = 0;
		document.addEventListener('selectionchange', () => {
			if (this.edit) {
				if (!this.composing) {
					dropWaiting(this.edit.body);
				}
				clearTimeout(timer);
				timer = window.setTimeout(() => this.updateBar(), 120);
			}
		});
	}
	private listenToNotes(): void {
		this.speak.addEventListener('input', () => {
			this.actedAt = Date.now();
			clearTimeout(this.notesTimer);
			this.notesTimer = window.setTimeout(() => this.speakNow(), 700);
		});
		this.speak.addEventListener('keydown', keepTypingInField);
		this.speak.addEventListener('blur', () => this.speakNow());
	}
}
void start<Overview>('slides', async session => {
	await new View(session).open();
});
