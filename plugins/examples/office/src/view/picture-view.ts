import { fold, keepsPixels, Matrix, multiply, Op, State, step, untouched } from '../picture/edits';
import { Facts, factsOf, Type, typeOf } from '../picture/look';
import type { Overview } from '../worker/picture';
import {
	ask,
	askItems,
	askTool,
	call,
	Changed,
	command,
	el,
	reportProblem,
	keepTypingInField,
	icon,
	Item,
	keyText,
	mac,
	menu,
	Notes,
	onTheme,
	pdfOf,
	print,
	PrintJob,
	divider,
	reducedMotion,
	sentEditsDone,
	Start,
	style,
	t,
	tool,
} from './kit';
import { clamp } from './geometry';
import { aboutPanel } from './picture-about';
import { canCopy, canvas, encodeEdited, paint, Place, Shown, Source } from './picture-draw';
import { Crop, Desk, Drawing, Lights, Mode } from './picture-edit';
import { exportPanel, printJob } from './picture-export';
import { Hands, Page } from './picture-hands';
import { resizePanel } from './picture-resize';
import { Strip } from './picture-strip';
import css from './picture.css';
import { onPhone } from './touch';

export const CLOSEST = 40;
const FOLLOW = 160;
const REST = 450;
const SLIDE = 4000;
/** Another picture of the folder. */
interface Peeked {
	bytes: Uint8Array;
	mark: string;
}
/** The folder that a file is in. */
const folderOf = (uri: string): string => uri.slice(0, uri.lastIndexOf('/'));
export const remembered = {
	get(key: string): string | null {
		try {
			return localStorage.getItem(`picture.${key}`);
		} catch {
			return null;
		}
	},
	set(key: string, value: string): void {
		try {
			localStorage.setItem(`picture.${key}`, value);
		} catch {
			/* it is forgotten then */
		}
	},
};

/** What lies over the picture, from each side of the canvas. */
export interface Room {
	left: number;
	top: number;
	right: number;
	bottom: number;
}
export const NO_ROOM: Room = { left: 0, top: 0, right: 0, bottom: 0 };
/** How a picture is shown. */
export interface Manner {
	/** Left free around it, in points. */ margin: number;
	/** The size from which on its pixels are seen as squares. */ squares(): number;
	/** No larger by itself. */ largest(): number;
	/** How long it takes to its place, in milliseconds. */ glide: number;
	/** Whether it does so also when a way of editing begins and ends. */ isGliding: boolean;
}
/** The page of a picture. A phone has another one, made from it (`PhoneView`). */
export class View implements Desk, Page {
	file!: Start<Overview>;
	protected overview!: Overview;
	protected shown?: Shown;
	protected edits: Op[] = [];
	/** Those of the file of this page while another one is looked at, and whether they are in the file on disk by now, which is another one then. */
	protected editsOfFile: Op[] = [];
	private written = false;
	protected loading?: Promise<void>;
	private pending?: { o: Op; at: number };
	protected made!: State;
	private page = 0;
	private newer?: string;
	protected clean = true;
	readonly stage = el('div', { class: 'stage', tabIndex: 0 });
	protected readonly canvas = el('canvas', { class: 'paper' });
	protected readonly ctx = this.canvas.getContext('2d', { colorSpace: matchMedia('(color-gamut: p3)').matches ? 'display-p3' : 'srgb' })!;
	protected live?: HTMLImageElement;
	protected bar: HTMLElement = el('div', { class: 'bar' });
	protected readonly foot = el('div', { class: 'foot' });
	protected readonly film: Strip;
	info?: HTMLElement;
	protected notes!: Notes;
	mode?: Mode;
	place: Place = { scale: 1, x: 0, y: 0 };
	fitted = true;
	/** What lies over the canvas at its sides. */
	protected room: Room = NO_ROOM;
	/** How it is shown; a phone has it otherwise. */
	protected readonly manner: Manner = { margin: 10, squares: () => 3, largest: () => 1, glide: 130, isGliding: false };
	private glide?: { from: Place; to: Place; at: number; time: number };
	private pivot?: { x: number; y: number; at: [number, number]; then: Place };
	private frame = 0;
	dots = devicePixelRatio;
	private squares?: CanvasPattern;
	names: readonly string[] = [];
	protected target = -1;
	private going = false;
	private follow?: number;
	private readonly ahead = new Map<string, Promise<Shown>>();
	private arrived: (() => void)[] = [];
	protected showing?: number;
	private quiet?: number;
	private readonly tipLabel = el('div', { class: 'tip', role: 'status' });
	private readonly field = el('input', {
		class: 'field zoom',
		'aria-label': t('picture.zoom'),
		title: t('picture.zoom'),
		spellcheck: false,
	});
	protected readonly count = el('span', { class: 'of' });
	private readonly name = el('span', { class: 'name' });
	protected readonly pages = el('span', { class: 'pages' });
	protected readonly undo = tool('undo', '', () => this.command('undo'));
	protected readonly redo = tool('redo', '', () => this.command('redo'));
	private undone = 0;

	constructor() {
		this.film = new Strip(
			async name => (await call<Peeked>('peek', name)).bytes,
			index => void this.go(index),
		);
		this.film.box.hidden = true;
		style(css);
		this.stage.append(
			this.canvas,
			this.side(-1),
			this.side(1),
			el(
				'button',
				{
					class: 'out',
					type: 'button',
					title: `${t('picture.leaveFull')} (Esc)`,
					'aria-label': t('picture.leaveFull'),
					onclick: () => void this.spread(false),
				},
				icon('close'),
			),
			this.tipLabel,
		);
		const zoomBy = (factor: number) => () => this.zoom(this.aim.scale * factor);
		this.field.addEventListener('keydown', event => {
			keepTypingInField(event);
			if (event.key === 'Enter') {
				const percent = parseFloat(this.field.value.replace(',', '.'));
				if (percent > 0) {
					this.zoom(percent / 100);
				}
				this.stage.focus();
			} else if (event.key === 'Escape') {
				this.stage.focus();
			}
		});
		this.field.addEventListener('focus', () => this.field.select());
		this.field.addEventListener('blur', () => this.tell());
		this.foot.append(
			this.count,
			this.name,
			this.pages,
			el('span', { class: 'gap' }),
			tool('fit', `${t('picture.fit')} (0)`, () => this.fit(true)),
			tool('minus', `${t('picture.smaller')} (−)`, zoomBy(1 / 1.25)),
			this.field,
			tool('plus', `${t('picture.larger')} (+)`, zoomBy(1.25)),
		);
		this.listen();
	}
	/** Also again, after something else had to be said here. */
	protected build(): void {
		if (!this.foot.isConnected) {
			document.querySelectorAll('body > .state').forEach(element => element.remove());
			document.body.append(this.bar, el('div', { class: 'work' }, this.stage), this.film.box, this.foot);
		}
	}
	private side(direction: number): HTMLElement {
		return el(
			'button',
			{
				class: `turn ${direction < 0 ? 'to-left' : 'to-right'}`,
				type: 'button',
				title: t(direction < 0 ? 'ui.previous' : 'ui.next'),
				'aria-label': t(direction < 0 ? 'ui.previous' : 'ui.next'),
				hidden: true,
				onclick: () => this.goBy(direction),
				onpointerdown: (event: Event) => event.stopPropagation(),
				ondblclick: (event: Event) => event.stopPropagation(),
			},
			icon(direction < 0 ? 'prev' : 'next'),
		);
	}

	// --- the file of this page ---
	/** The host has a file for this page: the first one, or the next one in the same place. */
	begin(file: Start<Overview>, bytes?: Promise<Uint8Array>): void {
		this.build();
		if (this.file && this.file.uri !== file.uri) {
			/* what is still pending was for the last file; leaving the page has sent it (`blur`) */
			clearTimeout(this.pending?.at);
			this.pending = undefined;
		}
		this.flush();
		const isElsewhere = !!this.file && folderOf(this.file.uri) !== folderOf(file.uri);
		const old = (isElsewhere ? [...this.ahead.keys()] : this.written ? [this.file.name] : []).map(name => this.forget(name));
		const releaseOld = () => old.forEach(release => release());
		if (isElsewhere) {
			/* the same name is another picture there */
			this.names = [];
			this.target = -1;
			this.film.clear();
		}
		this.written = false;
		this.keepEdits();
		this.file = file;
		this.overview = file.overview;
		this.newer = file.newer;
		file.newer = undefined;
		/* said when it matters, at the first edit */
		this.clean = !file.cameBack;
		this.undone = 0;
		const isAhead =
			this.shown && this.shown.name !== file.name && this.names[this.target] === this.shown.name && this.follow !== undefined;
		if (!isAhead) {
			this.edits = file.overview.edits;
		}
		this.editsOfFile = file.overview.edits;
		if (!isAhead) {
			this.page = 0;
			this.leave();
		}
		document.querySelectorAll('.note').forEach(note => note.remove());
		const bar = this.tools();
		this.bar.replaceWith(bar);
		this.bar = bar;
		this.notes = new Notes(bar.nextElementSibling as HTMLElement);
		this.notes.conflict(file.conflict);
		if (this.edits.length) {
			this.warn();
		}
		if (!isAhead) {
			const unchanged = !isElsewhere && !old.length && this.shown?.name === file.name && this.isStill(this.shown, file) && this.shown;
			if (unchanged) {
				unchanged.facts = { ...file.overview.facts, clear: unchanged.facts.clear };
				this.settle();
				this.half();
				this.tell();
				this.draw();
				void this.refresh();
			} else {
				this.loading = this.first(bytes).then(releaseOld);
			}
		} else {
			releaseOld();
		}
		this.arrived.splice(0).forEach(arrive => arrive());
	}
	/** Whether the file is as it was when this was read of it. */
	private isStill(shown: Shown, file: Start<Overview>): boolean {
		return !!file.mark && shown.mark === file.mark;
	}
	/** What was read of a file is no longer what is in it; the answer lets go of it, once something else is on the screen. */
	private forget(name: string): () => void {
		const reading = this.ahead.get(name);
		this.ahead.delete(name);
		return () =>
			void reading?.then(shown => {
				if (shown !== this.shown) {
					shown.source?.close();
				}
			});
	}
	/** Puts the file of the host on the screen. */
	private async first(bytes?: Promise<Uint8Array>): Promise<void> {
		const { file: file, overview: overview } = this;
		const reading = this.ahead.get(file.name);
		let shown = reading && overview.facts.type !== 'tif' ? await reading : undefined;
		if (!shown || !this.isStill(shown, file)) {
			if (shown) {
				this.film.forget(file.name);
			}
			shown = await this.open(file.name, overview.facts, overview.bytes, file.mark, bytes ?? ask<Uint8Array>('bytes', { page: this.page }));
		}
		if (this.file !== file) {
			if (shown !== (await reading)) {
				shown.source?.close();
			}
			return;
		}
		if (shown.facts.type !== 'tif') {
			shown.facts = overview.facts;
		}
		this.edits = this.editsOfFile;
		/* the agent may have been quicker */
		this.ahead.set(file.name, Promise.resolve(shown));
		this.show(shown);
		if (!file.untitled) {
			void call<string[]>('folder').then(
				names => {
					if (this.file !== file) {
						return;
					}
					this.names = names;
					this.target = names.indexOf(file.name);
					this.stage.classList.toggle('many', names.length > 1);
					this.wide();
					this.tell();
					this.ready();
				},
				() => {},
			);
		}
	}
	private async open(name: string, facts: Facts | undefined, size: number, mark: string, bytes: Promise<Uint8Array>): Promise<Shown> {
		let content: Uint8Array | undefined;
		try {
			content = await bytes;
		} catch (error) {
			return {
				name,
				bytes: size,
				mark,
				facts: facts ?? { w: 0, h: 0, turned: 1 },
				why: error instanceof Error ? error.message : String(error),
			};
		}
		const found = facts?.type === 'tif' ? { ...facts, clear: factsOf(content).clear } : (facts ?? factsOf(content));
		const shown: Shown = { name, bytes: size || content.length, mark, facts: found };
		if (found.unshownReason) {
			return { ...shown, why: t(`picture.not.${found.unshownReason}`) };
		}
		if (found.type === 'tif' && !facts) {
			return shown;
		}
		try {
			shown.source = await Source.open(content, found, (width, height) => this.fitting(width, height, found.type === 'svg', NO_ROOM));
			if (shown.source.torn) {
				shown.why = t('picture.torn');
			}
		} catch {
			shown.why = t('picture.broken');
		}
		return shown;
	}
	protected show(shown: Shown, isFading = true): void {
		const before = this.shown;
		this.shown = shown;
		if (isFading && this.showing !== undefined && before?.source && shown.source && !reducedMotion.matches) {
			this.fade();
		}
		this.live?.remove();
		this.live = undefined;
		this.stage.querySelector('.state')?.remove();
		this.settle();
		this.fit();
		if (!shown.source) {
			this.stage.append(el('div', { class: 'state' }, el('p', { role: 'alert' }, shown.why ?? '')));
		}
		this.half();
		for (const button of document.querySelectorAll<HTMLButtonElement>('.edit')) {
			button.disabled = !shown.source || this.file.readonly;
		}
		this.tell();
		this.about();
		this.paintNow();
	}

	/** Says that a part of it is missing. */
	private half(): void {
		if (this.shown?.source && this.shown.why) {
			this.notes.show('torn', this.shown.why, [], true);
		} else {
			this.notes.hide('torn');
		}
	}

	// --- edits ---
	get state(): State {
		return this.made;
	}
	get source(): Source {
		return this.shown!.source!;
	}
	get view(): Matrix {
		const { scale: scale, x, y } = this.place;
		return [scale, 0, 0, scale, x, y];
	}
	get next(): number {
		let highest = 0;
		const visit = (op: Op) => {
			if (op.t === 'draw') {
				highest = Math.max(highest, op.id);
			} else if (op.t === 'many') {
				op.ops.forEach(visit);
			}
		};
		this.edits.forEach(visit);
		return highest + 1;
	}
	/** What the edits come to now. */
	private settle(): void {
		const { source: source, facts } = this.shown ?? {};
		const width = source?.w || facts?.w || 1;
		const height = source?.h || facts?.h || 1;
		const pageEdits = this.edits.filter(op => (op.page ?? 0) === this.page);
		const before = this.made;
		this.made = fold(width, height, this.pending ? [...pageEdits, this.pending.o] : pageEdits);
		if (before && (before.w !== this.made.w || before.h !== this.made.h)) {
			this.fit();
		}
		this.buttons();
	}
	/** Edits are for the file that the host has: where the page is ahead, it waits until that is the same one. */
	private async mine(): Promise<boolean> {
		if (!this.shown?.source || this.file.readonly) {
			return false;
		}
		if (this.file.name !== this.shown.name) {
			this.trail(0);
			await new Promise<void>(resolve => {
				this.arrived.push(resolve);
				setTimeout(resolve, 3000);
			});
		}
		return this.file.name === this.shown?.name;
	}
	run(op: Op): void {
		this.flush();
		this.put(op);
	}
	private put(op: Op): void {
		const first = !this.edits.length;
		if (this.overview.pages > 1) {
			op = { ...op, page: this.page };
		}
		this.edits = [...this.edits, op];
		this.undone = 0;
		this.clean = false;
		this.settle();
		this.draw();
		call('run', op).catch(error => {
			reportProblem(error);
			void this.again();
		});
		if (first) {
			this.warn();
		}
	}
	/** An edit that goes on changing is one step: it is done when it rests, or something else begins. */
	later(op: Op): void {
		const waiting = this.pending?.o;
		if (waiting && (waiting.t !== op.t || (waiting.t === 'draw' && waiting.id !== (op as typeof waiting).id))) {
			this.flush();
		}
		clearTimeout(this.pending?.at);
		this.pending = { o: op, at: window.setTimeout(() => this.flush(), REST) };
		this.settle();
		this.draw();
	}
	flush(): void {
		const waiting = this.pending;
		if (!waiting) {
			return;
		}
		clearTimeout(waiting.at);
		this.pending = undefined;
		if (waiting.o.t === 'rotate' && !(waiting.o.by % 4)) {
			this.settle();
			return;
		}
		this.put(waiting.o);
	}
	private async again(): Promise<void> {
		this.editsOfFile = await ask<Op[]>('edits');
		if (this.shown?.name !== this.file.name) {
			return;
		}
		this.edits = this.editsOfFile;
		this.settle();
		this.mode?.renew();
		this.draw();
	}
	async rotate(quarters: number): Promise<void> {
		if (!(await this.mine())) {
			return;
		}
		const waiting = this.pending?.o;
		this.later({ t: 'rotate', by: (waiting?.t === 'rotate' ? waiting.by : 0) + quarters });
		this.mode?.renew();
	}
	protected async do(op: Op): Promise<void> {
		if (await this.mine()) {
			this.run(op);
			this.mode?.renew();
		}
	}
	private command(name: string): void {
		this.flush();
		this.undone += name === 'undo' ? 1 : -1;
		command(name);
	}
	protected buttons(): void {
		const isLocked = this.file?.readonly || !this.shown?.source;
		this.undo.disabled = (!this.edits.length && !this.pending) || isLocked;
		this.redo.disabled = this.undone < 1 || isLocked;
		const resetButton = this.bar.querySelector<HTMLButtonElement>('.back');
		if (resetButton) {
			resetButton.hidden = untouched(this.made) || isLocked;
		}
	}
	/** Says what an edited picture loses, before it is saved. */
	private warn(): void {
		const { facts } = this.shown ?? this.overview;
		if (facts.moves) {
			this.notes.show(
				'moves',
				t('picture.losesMotion'),
				[
					[
						t('ui.undoIt'),
						() => {
							this.notes.hide('moves');
							this.command('undo');
						},
					],
				],
				true,
			);
		}
		if (this.newer) {
			this.notes.show('newer', t(this.overview.pages > 1 ? 'picture.savedPage' : 'picture.savedAs', this.newer), []);
		}
	}
	async heard(change: Changed): Promise<void> {
		if (change.conflict !== undefined) {
			this.notes.conflict(change.conflict);
		}
		if (change.by === 'saved') {
			this.clean = true;
			this.written = true;
			this.film.forget(this.file.name);
			return;
		}
		if (change.mine) {
			return;
		}
		if (change.by === 'disk') {
			this.overview = await ask<Overview>('overview');
			this.editsOfFile = this.overview.edits;
			this.clean = true;
			this.film.forget(this.file.name);
			this.written = false;
			const releaseOld = this.forget(this.file.name);
			this.leave();
			await this.first();
			releaseOld();
			return;
		}
		const page = (change.at as { page?: number } | undefined)?.page;
		if (page !== undefined && page !== this.page) {
			await this.leaf(page);
		}
		await this.again();
		this.clean = false;
		if (change.by === 'ai') {
			this.notes.show('changed', t('ui.aiChanged'), [
				[
					t('ui.undoIt'),
					() => {
						this.notes.hide('changed');
						this.command('undo');
					},
				],
			]);
			this.warn();
		} else {
			this.notes.hide('changed');
			if (!this.edits.length) {
				this.notes.hide('moves');
				this.notes.hide('newer');
			}
		}
	}

	// --- ways of editing ---
	protected async enter(name: Mode['name']): Promise<void> {
		if (this.mode?.name === name) {
			this.leave();
			return;
		}
		this.leave();
		if (!(await this.mine())) {
			return;
		}
		this.flush();
		this.mode = name === 'crop' ? new Crop(this) : name === 'light' ? new Lights(this) : new Drawing(this);
		this.putStrip(this.mode.strip);
		this.marks();
		if (name === 'crop') {
			this.fit(this.manner.isGliding);
		}
		this.draw();
		this.stage.focus({ preventScroll: true });
	}
	protected putStrip(strip: HTMLElement): void {
		this.bar.after(strip);
	}
	/** Leaves what is being done, with what was made so far. */
	leave(): void {
		const mode = this.mode;
		if (!mode) {
			return;
		}
		this.mode = undefined;
		mode.end(false);
		mode.strip.remove();
		this.flush();
		this.marks();
		if (mode.name === 'crop') {
			this.fit(this.manner.isGliding);
		}
		this.draw();
		this.stage.focus({ preventScroll: true });
	}
	protected marks(): void {
		this.stage.classList.toggle('busy', !!this.mode);
		for (const button of this.bar.querySelectorAll<HTMLElement>('[data-mode]')) {
			button.classList.toggle('on', button.dataset.mode === this.mode?.name);
		}
	}

	// --- on the screen ---
	get aim(): Place {
		return this.glide?.to ?? this.place;
	}
	get hasPicture(): boolean {
		return !!this.shown?.source;
	}
	protected get size(): { w: number; h: number } {
		return this.mode?.state ?? this.made;
	}
	/** Canvas pixels for one of the picture, so that all of it is seen; a drawing may be larger than it says it is. */
	protected fitting(width: number, height: number, isVector: boolean, { left, top, right, bottom } = this.room): number {
		const isFull = document.body.classList.contains('full');
		const margin = this.mode?.name === 'crop' ? 26 : isFull ? 0 : this.manner.margin;
		const stageWidth = this.stage.clientWidth * this.dots - left - right;
		const stageHeight = this.stage.clientHeight * this.dots - top - bottom;
		const margins = margin * 2 * this.dots;
		return Math.min(isVector ? 1e3 : this.manner.largest(), Math.max(0.001, Math.min((stageWidth - margins) / width, (stageHeight - margins) / height)));
	}
	get smallest(): number {
		const { w: width, h: height } = this.size;
		return this.fitting(width, height, this.shown?.facts.type === 'svg');
	}
	/** Keeps the picture in the middle, or its edges outside. */
	protected held(place: Place, { w: width, h: height } = this.size): Place {
		const { left, top, right, bottom } = this.room;
		const along = (at: number, size: number, room: number) => (size <= room ? (room - size) / 2 : clamp(at, room - size, 0));
		const margin = this.mode?.name === 'crop' ? 26 * this.dots : 0;
		const x = along(place.x - margin - left, width * place.scale, this.canvas.width - left - right - margin * 2) + margin + left;
		const y = along(place.y - margin - top, height * place.scale, this.canvas.height - top - bottom - margin * 2) + margin + top;
		return { scale: place.scale, x: place.scale === 1 ? Math.round(x) : x, y: place.scale === 1 ? Math.round(y) : y };
	}
	moveTo(place: Place): void {
		this.place = this.held(place);
	}
	halt(): void {
		this.glide = undefined;
	}
	fit(isSlow = false): void {
		this.fitted = true;
		this.move(this.held({ scale: this.smallest, x: 0, y: 0 }), isSlow);
	}
	/** To this size, about a point of the canvas. What lay under it at the first step comes back there, also after steps in which the edges did not let it. */
	zoom(
		scale: number,
		x = (this.canvas.width + this.room.left - this.room.right) / 2,
		y = (this.canvas.height + this.room.top - this.room.bottom) / 2,
		isSlow = true,
	): void {
		if (!this.shown?.source) {
			return;
		}
		const least = this.smallest;
		const target = clamp(scale, least, Math.max(CLOSEST, least));
		const aim = this.aim;
		const pivot = this.pivot;
		const [pictureX, pictureY] =
			pivot?.then === aim && Math.hypot(pivot.x - x, pivot.y - y) < 4 * this.dots
				? pivot.at
				: [(x - aim.x) / aim.scale, (y - aim.y) / aim.scale];
		this.fitted = target <= least;
		this.move(this.held({ scale: target, x: x - pictureX * target, y: y - pictureY * target }), isSlow);
		this.pivot = { x, y, at: [pictureX, pictureY], then: this.aim };
	}
	protected move(to: Place, isSlow: boolean, time = this.manner.glide): void {
		if (isSlow && !reducedMotion.matches && !document.hidden && this.shown) {
			this.glide = { from: this.place, to, at: performance.now(), time };
		} else {
			this.glide = undefined;
			this.place = to;
		}
		this.draw();
		this.tell();
	}
	draw(): void {
		this.frame ||= requestAnimationFrame(() => {
			this.frame = 0;
			this.paintNow();
		});
	}
	protected paintNow(): void {
		const { ctx: ctx, canvas: paper, shown: shown } = this;
		const glide = this.glide;
		if (!paper.width) {
			return;
		}
		if (glide) {
			const progress = Math.min(1, (performance.now() - glide.at) / glide.time);
			const eased = 1 - (1 - progress) ** 3;
			const between = (from: number, to: number) => from + (to - from) * eased;
			this.place =
				progress < 1
					? {
							scale: between(glide.from.scale, glide.to.scale),
							x: between(glide.from.x, glide.to.x),
							y: between(glide.from.y, glide.to.y),
						}
					: glide.to;
			if (progress < 1) {
				this.draw();
			} else {
				this.glide = undefined;
			}
		}
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, paper.width, paper.height);
		this.paintBeside();
		const source = shown?.source;
		if (!source) {
			return;
		}
		const mode = this.mode;
		const state = mode?.state ?? this.made;
		const view = this.view;
		const need = this.aim.scale * Math.hypot(state.m[0], state.m[1]);
		const isLive = (!!shown.facts.moves || shown.facts.type === 'svg') && keepsPixels(state) && !mode;
		this.layer(shown, state, view, this.isPainted(isLive), mode);
		mode?.over?.(ctx, view);
		this.alive(isLive, state, view);
		this.better(shown, source, need);
	}
	/** Whether it is drawn, or only shown by the browser itself. */
	protected isPainted(isLive: boolean): boolean {
		return !isLive;
	}
	/** What else is on the canvas. */
	protected paintBeside(): void {}
	/** Gets the pixels that this size needs, and gives back those that it does not. */
	protected better(shown: Shown, source: Source, need: number): void {
		if (!source.enough(need)) {
			void source.fetchFor(need).then(
				better => {
					if (better && this.shown === shown) {
						this.draw();
					}
				},
				() => {},
			);
		} else if (this.fitted && !this.mode) {
			source.rest();
		}
	}
	/** A picture and what is behind it, cut off at its edges. */
	protected layer(shown: Shown, state: State, view: Matrix, isPainted: boolean, mode?: Mode): void {
		const { ctx, canvas: paper } = this;
		ctx.save();
		ctx.setTransform(...multiply(view, mode?.turnMatrix ?? [1, 0, 0, 1, 0, 0]));
		ctx.beginPath();
		if (mode?.turnMatrix[1]) {
			ctx.rect(0, 0, state.w, state.h);
		} else {
			/* whole points, so that the edge is sharp */
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			const left = Math.round(view[4]);
			const top = Math.round(view[5]);
			ctx.rect(left, top, Math.max(1, Math.round(state.w * view[0])), Math.max(1, Math.round(state.h * view[0])));
		}
		ctx.clip();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		if (shown.facts.clear) {
			ctx.fillStyle = this.squares ??= this.chess();
			ctx.fillRect(0, 0, paper.width, paper.height);
		}
		if (isPainted) {
			paint(ctx, shown.source!, state, view, { without: mode?.without, squaresFrom: this.manner.squares() });
		}
		ctx.restore();
	}
	/** What moves, or is made of lines, is shown by the browser itself. */
	private alive(isLive: boolean, state: State, view: Matrix): void {
		if (!isLive) {
			this.live?.remove();
			this.live = undefined;
			return;
		}
		const source = this.source;
		if (!this.live) {
			this.live = el('img', { class: 'live', alt: '', draggable: false, src: source.url });
			this.live.style.width = `${source.w}px`;
			this.live.style.height = `${source.h}px`;
			this.canvas.after(this.live);
		}
		const [a, b, c, d, e, f] = multiply([1 / this.dots, 0, 0, 1 / this.dots, 0, 0], multiply(view, state.m));
		this.live.style.transform = `matrix(${a},${b},${c},${d},${e},${f})`;
		this.live.classList.toggle('dots', view[0] >= this.manner.squares() && this.shown!.facts.type !== 'svg');
	}
	private chess(): CanvasPattern {
		const square = Math.round(8 * this.dots);
		const tile = canvas(square * 2, square * 2);
		const ctx = tile.getContext('2d')!;
		const [bright, dark] = /vscode-(light|high-contrast-light)/.test(document.body.className)
			? ['#ffffff', '#e4e4e4']
			: /* light enough for black drawings, dark enough for white ones */ ['#bdbdbd', '#a8a8a8'];
		ctx.fillStyle = bright;
		ctx.fillRect(0, 0, square * 2, square * 2);
		ctx.fillStyle = dark;
		ctx.fillRect(0, 0, square, square);
		ctx.fillRect(square, square, square, square);
		return this.ctx.createPattern(tile, 'repeat')!;
	}
	/** What the bars cover of the canvas now: here they are beside it. */
	protected get covered(): Room {
		return NO_ROOM;
	}
	look(): void {}
	protected sized(): void {
		const width = Math.round(this.stage.clientWidth * devicePixelRatio);
		const height = Math.round(this.stage.clientHeight * devicePixelRatio);
		if (document.hidden || !width || !height) {
			return;
		}
		if (width === this.canvas.width && height === this.canvas.height) {
			return;
		}
		if (this.dots !== devicePixelRatio) {
			this.dots = devicePixelRatio;
			this.squares = undefined;
		}
		this.canvas.width = width;
		this.canvas.height = height;
		if (!this.made) {
			return;
		}
		this.room = this.covered;
		if (this.fitted) {
			this.fit();
		} else {
			this.place = this.held(this.place);
			this.glide = undefined;
		}
		this.paintNow();
		this.tell();
	}
	private tell(): void {
		const { shown: shown } = this;
		if (!shown) {
			return;
		}
		if (document.activeElement !== this.field) {
			this.field.value = shown.source
				? `${this.aim.scale * 100 < 10 ? (this.aim.scale * 100).toFixed(1) : Math.round(this.aim.scale * 100)}%`
				: '';
		}
		this.stage.classList.toggle('far', this.aim.scale > this.smallest * 1.001);
		const index = this.names.indexOf(shown.name);
		this.count.textContent = this.names.length > 1 && index >= 0 ? `${index + 1} / ${this.names.length}` : '';
		this.name.textContent = shown.source && this.made ? `${this.made.w} × ${this.made.h}` : '';
		this.name.title = shown.name;
		document.title = shown.name;
		const pageCount = shown.name === this.file.name ? this.overview.pages : 1;
		this.pages.replaceChildren(
			...(pageCount > 1
				? [
						tool('prev', t('ui.previous'), () => void this.leaf(this.page - 1)),
						t('picture.page', this.page + 1, pageCount),
						tool('next', t('ui.next'), () => void this.leaf(this.page + 1)),
					]
				: []),
		);
	}
	protected tip(text: string): void {
		this.tipLabel.textContent = text;
		this.tipLabel.classList.add('on');
		clearTimeout(+this.tipLabel.dataset.at!);
		this.tipLabel.dataset.at = String(setTimeout(() => this.tipLabel.classList.remove('on'), 1600));
	}
	/** Another page of a TIFF. */
	private async leaf(page: number): Promise<void> {
		if (page < 0 || page >= this.overview.pages || page === this.page) {
			return;
		}
		this.leave();
		this.page = page;
		const { file: file } = this;
		const shown = await this.open(
			file.name,
			{ ...this.overview.facts, ...(await ask<{ w: number; h: number }>('size', { page })) },
			this.overview.bytes,
			file.mark,
			ask<Uint8Array>('bytes', { page }),
		);
		if (this.file !== file || this.page !== page) {
			shown.source?.close();
			return;
		}
		const before = this.shown;
		this.ahead.set(file.name, Promise.resolve(shown));
		this.show(shown);
		before?.source?.close();
	}

	// --- the folder ---
	goBy(offset: number): void {
		const count = this.names.length;
		if (count < 2 || this.target < 0) {
			return;
		}
		let target = this.target + offset;
		if (this.showing !== undefined) {
			target = (target + count) % count;
		}
		void this.go(clamp(target, 0, count - 1));
	}
	/** To another picture of the folder. It is on the screen at once; the host comes after when the keys rest. */
	async go(wanted: number): Promise<void> {
		if (wanted === this.target || !this.names[wanted]) {
			return;
		}
		this.flush();
		this.leave();
		if (this.edits.length && !this.clean && !this.isShowInEditor) {
			/* the host asks what becomes of them, or keeps them in their tab: it has to know of the last one first */
			const name = this.names[wanted];
			void (async () => {
				await sentEditsDone();
				await call('go', name);
			})().catch(error => this.stayed(error));
			return;
		}
		this.target = wanted;
		this.film.show(this.names, wanted);
		if (this.going) {
			return;
		}
		this.going = true;
		clearTimeout(this.follow);
		this.follow = 0;
		try {
			for (let current = -1; current !== this.target;) {
				current = this.target;
				const name = this.names[current];
				const shown = await this.fetch(name);
				if (shown.facts.type === 'tif' && !shown.source) {
					continue;
				}
				this.keepEdits();
				this.edits = name === this.file.name ? this.editsOfFile : (shown.edits ?? []);
				this.page = 0;
				this.show(shown);
			}
		} finally {
			this.going = false;
		}
		this.followOn();
		this.ready();
	}
	/** For when it is on the screen again, before the host has said anything. */
	private keepEdits(): void {
		if (this.shown && this.shown.name === this.file?.name) {
			this.editsOfFile = this.edits;
			/* a window of its own has asked what becomes of them */
			this.shown.edits = this.file.alone ? undefined : this.edits;
		}
	}
	/** The way to another picture did not work. */
	protected stayed(error: unknown): void {
		reportProblem(error);
	}
	/** The host comes after what is shown. */
	protected followOn(): void {
		if (!this.isShowInEditor) {
			this.trail(FOLLOW);
		}
	}
	protected fetch(name: string): Promise<Shown> {
		let reading = this.ahead.get(name);
		if (!reading) {
			reading =
				name === this.file.name
					? this.open(name, this.overview.facts, this.overview.bytes, this.file.mark, ask<Uint8Array>('bytes'))
					: this.peek(name);
			this.ahead.set(name, reading);
		}
		return reading;
	}
	private async peek(name: string): Promise<Shown> {
		const peeked = call<Peeked>('peek', name);
		const shown = await this.open(
			name,
			undefined,
			0,
			'',
			peeked.then(({ bytes }) => bytes),
		);
		shown.mark = await peeked.then(
			({ mark }) => mark,
			() => '',
		);
		return shown;
	}
	/** Has the host open what is shown. */
	protected trail(after: number): void {
		clearTimeout(this.follow);
		this.follow = window.setTimeout(() => {
			this.follow = undefined;
			const name = this.names[this.target];
			if (name !== undefined && name !== this.file.name) {
				call('go', name).catch(reportProblem);
			}
		}, after);
	}
	/** The next ones are read ahead, one on each side; the others are let go. */
	private ready(): void {
		const names = this.names;
		const current = this.target;
		if (current < 0) {
			return;
		}
		this.film.show(names, current);
		const nearby = [current, current + 1, current - 1].map(index => names[(index + names.length) % names.length]);
		for (const [name, reading] of this.ahead) {
			if (!nearby.includes(name)) {
				this.ahead.delete(name);
				void reading.then(shown => {
					if (shown !== this.shown) {
						shown.source?.close();
					}
				});
			}
		}
		if (document.hidden || names.length < 2) {
			return;
		}
		void (async () => {
			for (const name of nearby.slice(1)) {
				if (this.target !== current || document.hidden) {
					return;
				}
				if (typeOf(name) !== 'tif') {
					await this.fetch(name);
				}
			}
			this.film.stop(false);
		})();
	}
	protected wide(): void {
		const isOn = this.names.length > 1 && (remembered.get('film') ?? (this.file.alone ? '1' : '')) === '1';
		this.film.box.hidden = !isOn;
		this.bar.querySelector('.films')?.classList.toggle('on', isOn);
		if (isOn) {
			this.film.show(this.names, this.target);
		}
	}
	async trash(): Promise<void> {
		if ((await this.mine()) || (this.shown && !this.shown.source && this.file.name === this.shown.name)) {
			await call('trash');
		}
	}

	// --- the whole screen, slide show ---
	get full(): boolean {
		return document.body.classList.contains('full');
	}
	/** In the editor the next picture is another tab, and going there ends the show: it waits until the show is over. */
	protected get isShowInEditor(): boolean {
		return this.full && !this.file.alone;
	}
	async spread(isOn: boolean): Promise<void> {
		if (onPhone()) {
			window.officeApp.whole(isOn);
		} else if (isOn !== !!document.fullscreenElement && document.fullscreenEnabled) {
			/* an editor does not give the screen; then the page is all there is */
			await (isOn ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => {});
		}
		this.cover(isOn);
	}
	protected cover(isOn: boolean): void {
		if (isOn === this.full) {
			return;
		}
		document.body.classList.toggle('full', isOn);
		if (!isOn) {
			this.play(false);
			if (!this.file.alone) {
				this.trail(0);
			}
		} else {
			this.leave();
			this.awake();
		}
		this.settleSize();
	}
	/** The whole screen is another place. */
	protected settleSize(): void {
		this.sized();
		this.fit();
	}
	get isPlaying(): boolean {
		return this.showing !== undefined;
	}
	play(isOn: boolean): void {
		clearInterval(this.showing);
		this.showing = undefined;
		if (isOn) {
			this.showing = window.setInterval(() => {
				if (!document.hidden && !this.going) {
					this.goBy(1);
				}
			}, SLIDE);
			void this.spread(true);
		}
	}
	pause(): void {
		if (this.showing !== undefined) {
			clearInterval(this.showing);
			this.showing = undefined;
			this.tip(t('picture.paused'));
		} else {
			this.play(true);
		}
	}
	/** The old picture goes while the new one is there already. */
	private fade(): void {
		const ghost = canvas(this.canvas.width, this.canvas.height);
		ghost.className = 'paper';
		ghost.getContext('2d')!.drawImage(this.canvas, 0, 0);
		this.canvas.after(ghost);
		void ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 500, easing: 'ease-in-out' }).finished.finally(() => {
			ghost.remove();
			ghost.width = 0;
		});
	}
	/** On the whole screen the arrow and the buttons go when the mouse rests. */
	awake(): void {
		this.stage.classList.remove('asleep');
		clearTimeout(this.quiet);
		if (this.full) {
			this.quiet = window.setTimeout(() => this.stage.classList.add('asleep'), 1800);
		}
	}

	// --- out of the page ---
	/** The edited picture, or a part of it, as a file. */
	protected drawn(type: Type, options: { quality?: number; scale?: number; more?: Op } = {}): Promise<Uint8Array> {
		return encodeEdited(this.source, options.more ? step(this.made, options.more) : this.made, type, options.quality, options.scale);
	}
	async write(ending: string): Promise<Uint8Array> {
		await this.loading;
		this.flush();
		if (!this.shown?.source || this.shown.name !== this.file.name) {
			throw new Error('nothing to draw');
		}
		await this.again();
		/* the agent's last edit may be on its way still */
		return this.drawn(typeOf(ending) ?? 'png');
	}
	copy(part: Op | undefined): void {
		this.flush();
		if (!this.shown?.source) {
			return;
		}
		const blob = this.drawn('png', { more: part }).then(bytes => new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
		const put = (content: Blob | Promise<Blob>) => navigator.clipboard.write([new ClipboardItem({ 'image/png': content })]);
		/* Safari wants it within the tap, engines before Chromium 97 not before it is made */
		(async () => put(blob))()
			.catch(async error => {
				if (!(error instanceof TypeError)) {
					throw error;
				}
				await put(await blob);
			})
			.then(() => this.tip(t('picture.copied')), reportProblem);
	}
	keep(part: Op): void {
		this.export(this.bar, part);
	}
	/** A copy in another format or size; the file of this page stays as it is. */
	protected export(anchor: HTMLElement, more?: Op): void {
		exportPanel(anchor, {
			state: more ? step(this.made, more) : this.made,
			ownType: this.shown!.facts.type,
			isPart: !!more,
			fileName: () => this.file.name,
			draw: (type, quality, scale) => this.drawn(type, { quality, scale, more }),
			saved: () => {
				this.tip(t('picture.saved'));
				void this.refresh();
			},
		});
	}
	private async refresh(): Promise<void> {
		const names = await call<string[]>('folder').catch(() => this.names);
		if (names.join('/') !== this.names.join('/')) {
			const name = this.shown?.name ?? this.file.name;
			this.names = names;
			this.target = names.indexOf(name);
			this.wide();
			this.tell();
			this.ready();
		}
	}
	private printJob(): Promise<PrintJob> {
		return printJob(
			() => this.file.name,
			this.made,
			!!this.shown!.facts.clear,
			(type, quality, scale) => this.drawn(type, { quality, scale }),
		);
	}
	async print(): Promise<void> {
		this.flush();
		if (this.shown?.source) {
			await print(await this.printJob());
		}
	}
	private async pdf(): Promise<void> {
		this.flush();
		const bytes = await pdfOf(await this.printJob());
		await call('saveBytes', { name: `${this.file.name.replace(/\.[^.]*$/, '')}.pdf`, bytes });
	}

	// --- around it ---
	contextMenu(event: MouseEvent): void {
		event.preventDefault();
		if (this.mode?.name === 'draw') {
			return;
		}
		menu(
			[
				...this.copies(() => this.bar),
				'-',
				...askItems(),
				{ text: t('ui.reveal'), act: () => void call('reveal').catch(reportProblem) },
				...(this.file.untitled
					? []
					: ['-' as const, { text: t('picture.trash'), icon: 'trash', act: () => void this.trash().catch(reportProblem) }]),
			],
			{ x: event.clientX, y: event.clientY },
		);
	}
	protected tools(): HTMLElement {
		const edit = (button: HTMLButtonElement, mode?: string) => {
			button.classList.add('edit');
			button.disabled = !this.shown?.source || this.file.readonly;
			if (mode) {
				button.dataset.mode = mode;
			}
			return button;
		};
		const { file: file } = this;
		this.undo.title = this.undo.ariaLabel = `${t('ui.undo')} (${keyText('Ctrl+Z')})`;
		this.redo.title = this.redo.ariaLabel = `${t('ui.redo')} (${keyText(mac ? 'Ctrl+Shift+Z' : 'Ctrl+Y')})`;
		const more = tool('more', t('picture.more'), () => menu(this.more(more), more));
		const back = tool('reset', t('picture.reset'), () => void this.do({ t: 'reset' }));
		back.classList.add('back');
		back.hidden = true;
		return el(
			'div',
			{ class: 'bar' },
			this.undo,
			this.redo,
			back,
			divider(),
			edit(tool('turnLeft', `${t('picture.left')} (Shift+R)`, () => void this.rotate(-1))),
			edit(tool('rotate', `${t('picture.right')} (R)`, () => void this.rotate(1))),
			edit(
				tool(
					'flip',
					t('picture.flip'),
					event =>
						menu(
							[
								{ text: t('picture.flipH'), act: () => void this.do({ t: 'flip', how: 'h' }) },
								{ text: t('picture.flipV'), act: () => void this.do({ t: 'flip', how: 'v' }) },
							],
							event.currentTarget as HTMLElement,
						),
					{ menu: true },
				),
			),
			divider(),
			edit(
				tool('crop', t('picture.crop'), () => void this.enter('crop')),
				'crop',
			),
			edit(
				tool('light', t('picture.light'), () => void this.enter('light')),
				'light',
			),
			edit(
				tool('pen', t('picture.draw'), () => void this.enter('draw')),
				'draw',
			),
			more,
			el('span', { class: 'gap' }),
			tool('info', `${t('picture.info')} (I)`, () => this.about(!this.info), { class: this.info ? 'on infos' : 'infos' }),
			tool(
				'film',
				t('picture.film'),
				() => {
					remembered.set('film', this.film.box.hidden ? '1' : '0');
					this.wide();
				},
				{ class: this.film.box.hidden ? 'films' : 'films on' },
			),
			tool('play', `${t('picture.show')}${file.alone ? ' (F5)' : /* the editor has that key for something else */ ''}`, () =>
				this.play(true),
			),
			tool('full', `${t('picture.full')} (F)`, () => void this.spread(true)),
			!file.untitled &&
				tool('trash', `${t('picture.trash')} (${mac ? '⌫' : 'Delete'})`, () => void this.trash().catch(reportProblem)),
			divider(),
			askTool(),
			tool('window', t('ui.ownWindow'), () => {
				this.flush();
				command('office.openInWindow');
			}),
		);
	}
	/** The ways to a copy, which are in both menus. */
	protected copies(anchor: () => HTMLElement): Item[] {
		const isEmpty = !this.shown?.source;
		return [
			{ text: t('picture.copyIt'), icon: 'copy', key: keyText('Ctrl+C'), act: () => this.copy(undefined), off: isEmpty || !canCopy },
			{
				text: `${t('picture.export')}…`,
				icon: 'save',
				act: () =>
					void this.mine().then(isMine => {
						if (isMine) {
							this.export(anchor());
						}
					}),
				off: isEmpty,
			},
		];
	}
	protected more(anchor: HTMLElement): Item[] {
		const isOff = !this.shown?.source || this.file.readonly;
		const isEmpty = !this.shown?.source;
		return [
			{
				text: `${t('picture.resize')}…`,
				icon: 'size',
				act: () =>
					void this.mine().then(isMine => {
						if (isMine) {
							resizePanel(anchor, this.made.w, this.made.h, (w, h) => void this.do({ t: 'resize', w, h }));
						}
					}),
				off: isOff,
			},
			'-',
			...this.copies(() => anchor),
			{ text: `${t('picture.pdf')}…`, icon: 'page', act: () => void this.pdf().catch(reportProblem), off: isEmpty },
			'-',
			{
				text: t('picture.bare'),
				icon: 'hide',
				act: () => void this.do({ t: 'bare' }).then(() => this.about()),
				off: isOff || !this.known || this.made.bare,
			},
		];
	}
	protected get known(): boolean {
		return Object.keys(this.overview.details).length > 0;
	}
	/** What is known about the picture, beside it. */
	about(isOpen = !!this.info): void {
		this.info?.remove();
		this.info = undefined;
		this.bar.querySelector('.infos')?.classList.toggle('on', isOpen);
		if (isOpen && this.shown) {
			this.info = aboutPanel(
				this.shown,
				this.shown.name === this.file.name ? this.made : undefined,
				this.overview.details,
				this.file.lang,
			);
			this.putInfo(this.info);
		}
		this.sized();
	}
	protected putInfo(info: HTMLElement): void {
		this.stage.after(info);
	}

	// --- the page around it ---
	private listen(): void {
		const { stage } = this;
		new ResizeObserver(() => this.sized()).observe(stage);
		onTheme(() => {
			this.squares = undefined;
			this.draw();
		});
		addEventListener('pagehide', () => this.flush());
		addEventListener('blur', () => this.flush());
		document.addEventListener('fullscreenchange', () => {
			if (!document.fullscreenElement && this.full) {
				this.cover(false);
			}
		});
		document.addEventListener('visibilitychange', () => {
			this.film.stop(document.hidden);
			if (document.hidden) {
				this.rest();
			} else {
				this.wake();
			}
		});
		addEventListener('blur', () => this.flush());
		new Hands(this);
	}
	/** Out of sight: what is only for the eye is let go. */
	private rest(): void {
		this.flush();
		this.shown?.source?.rest(true);
		for (const [name, reading] of this.ahead) {
			if (name !== this.shown?.name) {
				this.ahead.delete(name);
				void reading.then(shown => shown.source?.close());
			}
		}
		this.canvas.width = this.canvas.height = 0;
	}
	private wake(): void {
		if (!this.file.alone && this.shown && this.shown.name !== this.file.name) {
			/* another tab went on from here; this one is still that of its own file */
			this.page = 0;
			void this.first();
		}
		this.sized();
		this.ready();
	}
	/** For the chat: the picture, or the part that the frame of the crop marks. */
	asked(): { label: string; query: unknown } | undefined {
		this.flush();
		const part = this.mode?.part;
		return part?.t === 'crop' && !part.turn
			? {
					label: `${part.w} × ${part.h}, ${part.x}, ${part.y}`,
					query: { x: part.x, y: part.y, w: part.w, h: part.h, page: this.page },
				}
			: undefined;
	}
}
