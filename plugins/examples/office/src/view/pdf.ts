import { AnnotationMode, PDFPageProxy, TextLayer } from 'pdfjs-dist';
import { indexOf } from '../pdf/find';
import type { Rights } from '../pdf/lock';
import { apply, Leaf, Model, PdfOp, isTouched, Value } from '../pdf/model';
import { arrange } from '../pdf/order';
import {
	ask,
	askItems,
	askTool,
	call,
	Changed,
	hostApi,
	command,
	el,
	Failed,
	reportProblem,
	keepTypingInField,
	icon,
	icons,
	Item,
	keyText,
	focusOnEntry,
	hasMainKey,
	menu,
	Notes,
	onAsk,
	onSettle,
	onChanged,
	onPrint,
	Picked,
	divider,
	Start,
	start,
	style,
	t,
	tell,
	tool,
} from './kit';
import css from './pdf.css';
import phoneCss from './pdf-phone.css';
import { Editor } from './pdf-edit';
import { Files } from './pdf-files';
import { Hands } from './pdf-hands';
import { Finder } from './pdf-find';
import { Forms } from './pdf-forms';
import { Marks } from './pdf-marks';
import { Paper } from './pdf-paper';
import {
	Fit,
	Detail,
	GAP,
	mostPagePixels,
	placeAt,
	MARKUP_KINDS,
	Mode,
	clamp,
	Note,
	PIXELS_PER_POINT,
	SHAPE_KINDS,
	Sheet,
	Size,
	svgElement,
	PageLayout,
} from './pdf-sheet';
import { Side } from './pdf-side';
import { Tools } from './pdf-tools';
import { onPhone } from './touch';

interface Fresh {
	marks: string[];
	fields: string[];
	leaves: number[];
	by: string;
}
interface Overview {
	sizes: number[];
	model?: Omit<Model, 'fields'> & { fields: Record<string, Value> };
	fresh: Fresh;
	/** Not open yet: a password is missing, or it is protected in a way only its own program opens. */
	lock?: 'password' | 'other';
	password?: string;
	rights: Rights;
	sealed: boolean;
}
export interface Kept {
	page?: number;
	into?: number;
	zoom?: number;
	fit?: Fit;
	way?: PageLayout;
	side?: string;
	colors?: Partial<Record<string, string>>;
	width?: number;
}
/** What the plugin keeps from one time to the next, when the extension offers it. */
export interface Memory {
	place?: Kept;
	signatures?: string[];
}
icons({
	edit: 'M2.500 4.500v-2h2M11.500 2.500h2v2M13.500 11.500v2h-2M4.500 13.500h-2v-2M5.500 6V5h5v1M8 5v6M7 11h2',
	shapes: 'M2.500 7.500h6v6h-6zM10.500 2.500a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
	sign: 'M2 13.500h12M3 10.500c2-6 4-8 5-7s-3 6-2 6 2-2.500 3-2 0 2 1 2 1.500-1 2.500-1',
	stamp: 'M6.500 8c0-2-1-2.500-1-4a2.500 2.500 0 0 1 5 0c0 1.500-1 2-1 4M3.500 11V8h9v3zM3 13.500h10',
	blot: 'M2.500 3.500h11M2.500 12.500h11M3 6.500h10v3H3zM5 8h6',
	crop: 'M4.500 1.500v10h10M1.500 4.500h10v10',
	tools: 'M3 4h10M3 8h10M3 12h10M6 2.500v3M10 6.500v3M5 10.500v3',
	lock: 'M4 7.500h8v6H4zM5.500 7.500V5a2.500 2.500 0 0 1 5 0v2.500',
	water: 'M8 2.500c2.500 3 4 5 4 7a4 4 0 0 1-8 0c0-2 1.500-4 4-7z',
	header: 'M3 2.500h10v11H3zM5 5h6M5 11h6',
	shrink: 'M6.500 2.500v4h-4M9.500 2.500v4h4M6.500 13.500v-4h-4M9.500 13.500v-4h4',
	clip: 'M11.500 6.500 7 11a1.800 1.800 0 0 1-2.500-2.500l5-5a2.700 2.700 0 0 1 3.800 3.800L8 12.500A4 4 0 0 1 2.500 7L7 2.500',
	box: 'M3 4h10v8H3z',
	oval: 'M8 4c3 0 5.500 1.800 5.500 4S11 12 8 12s-5.500-1.800-5.500-4S5 4 8 4z',
	line: 'M3 13 13 3',
	arrow: 'M3 13 13 3M8 3h5v5',
	views: 'M2.500 3h5v10h-5zM8.500 3h5v10h-5z',
	check: 'M3 8.500 6.500 12 13 4.500',
});
/** Room beside the pages and between them. On a phone they are as wide as the screen, and the room between them grows and shrinks with them: what two fingers pull is then only scaled. */
const PHONE_GAP = 16;
const roomAt = (scale: number): { side: number; gap: number } =>
	onPhone() ? { side: 0, gap: PHONE_GAP * scale } : { side: GAP, gap: GAP };

export class View {
	readonly roll = el('div', { class: 'roll', tabIndex: 0 });
	readonly pane = el('div', { class: 'pane' });
	readonly desk = el('div', { class: 'desk' }, this.roll);
	readonly work = el('div', { class: 'work' });
	readonly notes = new Notes(this.work);
	readonly files = new Files();
	readonly kept: Kept;
	readonly memory?: Memory;
	model: Model = { leaves: [], marks: [], fields: {}, gone: [], files: 1 };
	sizes: number[] = [];
	fresh: Fresh;
	rights: Rights;
	sealed = false;
	readonly known = new Map<string, Size>();
	common: Size = { w: 794, h: 1123 };
	tops = new Float64Array(1);
	private lefts = new Float64Array(1);
	private indexById = new Map<number, number>();
	readonly sheets = new Map<number, Sheet>();
	scale = 1;
	fit?: Fit;
	way: PageLayout;
	line: Promise<unknown> = Promise.resolve();
	private readiness?: Promise<boolean>;
	/** Headers or watermarks from an earlier time are in the file. */
	banded = false;
	acted = 0;
	private readonly pageField = el('input', { class: 'field go', 'aria-label': t('pdf.goTo'), title: t('pdf.goTo') });
	private readonly pageCountLabel = el('span', { class: 'of' });
	private readonly percent = el('button', { class: 'tool zoom', title: t('pdf.zoom'), onclick: () => this.zoomMenu() });
	readonly tools = new Map<string, HTMLElement>();
	private top: HTMLElement;
	readonly marks: Marks;
	readonly form = new Forms(this);
	readonly side = new Side(this);
	readonly finder = new Finder(this);
	readonly editor = new Editor(this);
	readonly paper = new Paper(this);
	readonly toolbox = new Tools(this);
	/** What fingers do; only on a phone. */
	readonly hands = onPhone() ? new Hands(this) : undefined;

	constructor(readonly start: Start<Overview> & { memory?: Memory }) {
		style(css);
		if (this.hands) {
			style(phoneCss);
		}
		this.memory = start.memory;
		this.kept = { ...start.memory?.place, ...(hostApi.getState() as Kept | undefined) };
		this.fresh = start.overview.fresh;
		this.rights = start.overview.rights;
		this.way = this.kept.way ?? 'flow';
		this.marks = new Marks(this);
		this.roll.append(this.pane);
		this.work.append(this.side.box, this.desk);
		this.top = this.bar();
		document.body.append(this.top, this.work);
	}
	async open(): Promise<void> {
		let overview = this.start.overview;
		if (overview.lock) {
			this.top.hidden = true;
			overview = await this.enter(overview);
			this.top.hidden = false;
		}
		await this.take(overview);
		this.rebar();
		const { page, turn } = await this.sheetOf(this.model.leaves[0]);
		const viewport = page.getViewport({ scale: PIXELS_PER_POINT, rotation: (turn - this.model.leaves[0].turn + 360) % 360 });
		this.common = { w: viewport.width, h: viewport.height };
		this.known.set(this.sizeKey(this.model.leaves[0]), this.common);
		this.fit = this.kept.zoom ? undefined : (this.kept.fit ?? 'auto');
		this.scale = this.kept.zoom ?? 1;
		/* on a phone it covers the pages */
		this.side.openTab((!this.hands && this.kept.side) || '');
		this.layout();
		this.scrollTo(this.kept.page ?? 0, this.kept.into ?? 0);
		this.listen();
		focusOnEntry(() => this.roll.focus({ preventScroll: true }));
		this.keepSoon();
		this.limits();
		if (this.start.conflict) {
			this.notes.conflict(true);
		}
		if (this.news()) {
			this.marked();
		}
	}
	/** Whether this can be done here: the file can be written, and its owner lets it be done. */
	can(what: Exclude<keyof Rights, 'owner'>): boolean {
		return (what === 'print' || what === 'copy' || !this.start.readonly) && (this.rights.owner || this.rights[what]);
	}
	private news(): boolean {
		return !!(this.fresh.marks.length || this.fresh.fields.length || this.fresh.leaves.length);
	}
	/** The password is typed in the page, as often as it takes. */
	private async enter(overview: Overview): Promise<Overview> {
		for (let isWrong = false; overview.lock;) {
			if (overview.lock === 'other') {
				throw new Error(t('problem.pdfLock'));
			}
			const password = await new Promise<string>(resolve => {
				const field = el('input', { class: 'field', type: 'password', 'aria-label': t('pdf.password') });
				const form = el(
					'div',
					{ class: 'state', id: 'password' },
					el('p', { role: 'alert' }, t(isWrong ? 'problem.pdfPassword' : 'pdf.password')),
					el('div', { class: 'ask' }, field, el('button', { class: 'do', onclick: () => submit() }, t('ui.ok'))),
				);
				const submit = () => {
					form.remove();
					resolve(field.value);
				};
				field.addEventListener('keydown', event => {
					keepTypingInField(event);
					if (event.key === 'Enter' && !event.isComposing) {
						event.preventDefault();
						submit();
					}
				});
				this.desk.append(form);
				focusOnEntry(() => field.focus());
			});
			try {
				await ask('unlock', { password });
				/* for a worker that starts anew */
				void call('unlock', password).catch(() => {});
				overview = await ask<Overview>('overview');
			} catch (error) {
				if ((error as Failed).key !== 'pdfPassword') {
					throw error;
				}
				isWrong = true;
			}
		}
		return overview;
	}
	/** What the owner of the file does not want to be done with it. */
	limits(): void {
		const forbidden = (['print', 'change', 'copy', 'note', 'fill', 'arrange'] as const).filter(right => !this.rights[right]);
		if (this.rights.owner || !forbidden.length || this.start.readonly) {
			this.notes.hide('limits');
			return;
		}
		this.notes.show('limits', t('pdf.limits', forbidden.map(right => t(`pdf.may.${right}`)).join(t('pdf.and'))), [
			[t('pdf.ownerWord'), () => this.toolbox.owner()],
		]);
	}

	// --- the file ---
	pdf(file: number) {
		return this.files.get(file, this.sizes[file]);
	}
	/** What tells one look of a page from another. */
	private bandsWere?: unknown;
	private bandKey = '';
	key(leaf: Leaf): string {
		const { model } = this;
		if (model.bands !== this.bandsWere) {
			this.bandsWere = model.bands;
			this.bandKey = JSON.stringify(model.bands ?? [], (key, value) => (key === 'image' || key === 'picture' ? undefined : value));
		}
		return `${this.sizes[leaf.file]} ${leaf.turn} ${leaf.rev ?? ''} ${model.bare ? 1 : 0} ${model.gone.filter(key => key.startsWith(`${leaf.file}:`)).join()} ${model.bands?.length ? `${this.indexOf(leaf.id)}/${model.leaves.length}${this.bandKey}` : ''}`;
	}
	/** The page as it is now, and how it is turned. One that was changed is a small file of its own. */
	async sheetOf(leaf: Leaf): Promise<{ page: PDFPageProxy; turn: number }> {
		if (isTouched(this.model, leaf)) {
			const key = this.key(leaf);
			await this.line;
			const page = await (await this.files.leaf(leaf.id, key)).getPage(1);
			return { page, turn: page.rotate };
		}
		const page = await (await this.pdf(leaf.file)).getPage(leaf.page + 1);
		return { page, turn: (page.rotate + leaf.turn) % 360 };
	}
	private async take(overview: Overview): Promise<void> {
		this.sizes = overview.sizes;
		this.fresh = overview.fresh;
		this.rights = overview.rights;
		this.sealed = overview.sealed;
		this.files.password = overview.password;
		if (overview.model) {
			this.model = {
				...overview.model,
				fields: Object.fromEntries(Object.entries(overview.model.fields).map(([name, value]) => [name, { value }])),
			};
		} else {
			const count = (await this.pdf(0)).numPages;
			this.model = {
				leaves: Array.from({ length: count }, (_, index) => ({ id: index, file: 0, page: index, turn: 0 })),
				marks: [],
				fields: {},
				gone: [],
				files: 1,
			};
		}
	}
	async refresh(change?: Changed): Promise<void> {
		let overview = await ask<Overview>('overview');
		if (change?.by === 'disk') {
			this.files.drop();
			this.known.clear();
			this.sheets.forEach(sheet => sheet.end());
			this.sheets.clear();
			this.readiness = undefined;
		}
		if (overview.lock) {
			overview = await this.enter(overview);
		}
		await this.take(overview);
		this.shown();
		if (this.news()) {
			this.marked();
		} else {
			this.notes.hide('changed');
		}
		const place = change?.at as { page?: number; field?: string } | undefined;
		if (place && (change!.by === 'undo' || (change!.by === 'ai' && Date.now() - this.acted > 3000))) {
			this.reveal(place.page, place.field);
		}
	}
	private marked(): void {
		this.notes.show('changed', t(this.fresh.by === 'disk' ? 'ui.diskReloaded' : 'ui.aiChanged'), [
			...(this.fresh.by === 'ai' ? [[t('ui.undoIt'), () => command('undo')] as [string, () => void]] : []),
			[
				t('ui.clearMarks'),
				() => {
					this.notes.hide('changed');
					this.fresh = { marks: [], fields: [], leaves: [], by: 'ai' };
					this.shown();
					void ask('clearMarks');
				},
			],
		]);
	}
	/** Before the first edit: whether the file can be written at all, and what the user should know first. */
	allowed(): Promise<boolean> {
		return (this.readiness ??= (async () => {
			try {
				const readiness = await ask<{ signed: boolean; xfa: boolean; banded: boolean }>('ready', {
					count: (await this.pdf(0)).numPages,
				});
				this.banded = readiness.banded;
				if (readiness.signed) {
					this.notes.show('signed', t('pdf.signed'), []);
				}
				if (readiness.xfa) {
					this.notes.show('xfa', t('pdf.xfa'), []);
				}
				return true;
			} catch (error) {
				reportProblem(error);
				return false;
			}
		})());
	}
	/** Shows an edit at once and has it done; when it cannot be done the page goes back to what the file is, and this says so. */
	run(op: PdfOp): Promise<boolean> {
		const addsPages = op.t === 'insert';
		const done = this.line.then(async () => {
			if (this.start.readonly || !(await this.allowed())) {
				this.shown();
				return false;
			}
			if (!addsPages) {
				this.model = apply(this.model, op);
				this.shown();
			}
			try {
				await call('run', op);
				if (addsPages) {
					await this.refresh();
				}
				return true;
			} catch (error) {
				reportProblem(error);
				await this.refresh();
				return false;
			}
		});
		this.line = done.catch(() => {});
		return done;
	}
	async flush(): Promise<void> {
		const active = document.activeElement;
		if (active instanceof HTMLElement && active.matches('.fill:not(.tick):not(select)')) {
			active.dispatchEvent(new Event('change'));
		}
		this.commit();
		await this.line;
	}
	/** What is being typed on a page goes in. */
	commit(): void {
		this.marks.commit();
		this.editor.commit();
	}

	// --- where the pages lie ---
	indexOf(id: number): number {
		return this.indexById.get(id) ?? this.model.leaves.findIndex(leaf => leaf.id === id);
	}
	sizeKey(leaf: Leaf): string {
		return leaf.crop || leaf.off ? `${leaf.id} ${leaf.rev}` : `${leaf.file}:${leaf.page}`;
	}
	sizeOf(leaf: Leaf): Size {
		const size = this.known.get(this.sizeKey(leaf)) ?? this.known.get(`${leaf.file}:${leaf.page}`) ?? this.common;
		return leaf.turn % 180 ? { w: size.h, h: size.w } : size;
	}
	/** What a page turned out to be like, once it was read; the others make room. */
	learn(leaf: Leaf, page: PDFPageProxy, turn: number): void {
		const key = this.sizeKey(leaf);
		if (this.known.has(key)) {
			return;
		}
		const before = this.sizeOf(leaf);
		const viewport = page.getViewport({ scale: PIXELS_PER_POINT, rotation: (turn - leaf.turn + 360) % 360 });
		this.known.set(key, { w: viewport.width, h: viewport.height });
		const after = this.sizeOf(leaf);
		if (Math.abs(before.w - after.w) > 0.5 || Math.abs(before.h - after.h) > 0.5) {
			const place = this.position();
			this.layout();
			this.scrollTo(place.i, place.into);
			this.side.places();
		}
	}
	position(top = this.roll.scrollTop): { i: number; into: number } {
		const y = top + 1;
		let low = 0;
		let high = this.model.leaves.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (this.tops[middle] <= y) {
				low = middle;
			} else {
				high = middle - 1;
			}
		}
		while (low && this.tops[low - 1] === this.tops[low]) {
			low--;
		}
		return { i: low, into: Math.max(0, (y - 1 - this.tops[low]) / (this.sizeOf(this.model.leaves[low]).h * this.scale)) };
	}
	/** The page that fills most of the window. */
	front(): number {
		const middle = this.roll.scrollTop + this.roll.clientHeight * 0.4;
		let { i: front } = this.position();
		while (front < this.model.leaves.length - 1 && this.tops[front + 1] <= middle) {
			front++;
		}
		while (front && this.tops[front - 1] === this.tops[front]) {
			front--;
		}
		return front;
	}
	/** The pages that lie side by side. */
	private rows(): number[][] {
		const { leaves } = this.model;
		const isPaired = this.way === 'two' || this.way === 'cover';
		const rows: number[][] = [];
		for (let i = 0; i < leaves.length;) {
			const count = Math.min(leaves.length - i, isPaired && (i || this.way === 'two') ? 2 : 1);
			rows.push(count > 1 ? [i, i + 1] : [i]);
			i += count;
		}
		return rows;
	}
	/** How large the pages are when they fit so. */
	fitScale(fit: Fit, rows = this.rows()): number {
		const { leaves } = this.model;
		const isPaired = this.way === 'two' || this.way === 'cover';
		const viewWidth = this.roll.clientWidth || 800;
		const viewHeight = this.roll.clientHeight || 600;
		const current = Math.min(this.position().i, leaves.length - 1);
		const sizes = (rows.find(row => row.includes(current)) ?? [0]).map(index =>
			leaves[index] ? this.sizeOf(leaves[index]) : this.common,
		);
		const width = isPaired ? 2 * Math.max(...sizes.map(size => size.w)) : sizes[0].w;
		const height = Math.max(...sizes.map(size => size.h));
		const [widthScale, pageScale] = this.hands
			? [viewWidth / (width + (isPaired ? PHONE_GAP : 0)), viewHeight / (height + 2 * PHONE_GAP)]
			: [(viewWidth - (isPaired ? 3 : 2) * GAP) / width, (viewHeight - 2 * GAP) / height];
		return clamp(
			fit === 'width' ? widthScale : fit === 'auto' ? Math.min(widthScale, 1.25) : Math.min(widthScale, pageScale),
			0.1,
			8,
		);
	}
	layout(): void {
		this.measure();
		this.place();
	}
	/** Where each page lies, and how large they are all together. */
	private measure(): void {
		const { leaves } = this.model;
		const { way } = this;
		const viewWidth = this.roll.clientWidth || 800;
		const viewHeight = this.roll.clientHeight || 600;
		const isPaired = way === 'two' || way === 'cover';
		const rows = this.rows();
		this.indexById = new Map(leaves.map((leaf, index) => [leaf.id, index]));
		if (this.fit) {
			this.scale = this.fitScale(this.fit, rows);
		}
		const scale = this.scale;
		const { side: sideRoom, gap } = roomAt(scale);
		let y = sideRoom;
		let widest = 0;
		this.tops = new Float64Array(leaves.length + 1);
		this.lefts = new Float64Array(leaves.length);
		for (const [rowIndex, row] of rows.entries()) {
			const sizes = row.map(index => this.sizeOf(leaves[index]));
			const rowHeight = Math.max(...sizes.map(size => size.h)) * scale;
			const spareHeight = way === 'one' ? Math.max(0, viewHeight - rowHeight - 2 * gap) / 2 : 0;
			row.forEach((index, side) => {
				const width = sizes[side].w * scale;
				const isRight = row.length > 1 ? side === 1 : way === 'cover' && !rowIndex;
				this.tops[index] = y + spareHeight;
				this.lefts[index] = !isPaired ? -width / 2 : isRight ? gap / 2 : -gap / 2 - width;
				widest = Math.max(widest, isPaired ? 2 * width + gap : width);
			});
			y += rowHeight + 2 * spareHeight + gap;
		}
		this.tops[leaves.length] = y;
		this.widest = widest;
		this.pane.style.height = `${y}px`;
		const paneWidth = Math.max(viewWidth, widest + 2 * sideRoom);
		const widthBefore = this.pane.clientWidth;
		this.pane.style.width = `${paneWidth}px`;
		if (this.fit && Math.abs(widthBefore - paneWidth) > 1) {
			this.roll.scrollLeft = (paneWidth - viewWidth) / 2;
		}
		this.pane.style.setProperty('--s', String(scale));
		this.percent.textContent = `${Math.round(scale * 100)}%`;
		this.roll.classList.toggle('leafed', way === 'one' && this.fit === 'page');
	}
	/** How wide the pages are, without what is beside them. */
	widest = 0;
	/** Takes a size with this place of the pages at the upper left of the window, at once. */
	sizeTo(to: number | Fit, left: number, top: number): void {
		this.fit = typeof to === 'string' ? to : undefined;
		if (typeof to === 'number') {
			this.scale = clamp(to, 0.1, 8);
		}
		this.measure();
		this.roll.scrollLeft = left;
		this.roll.scrollTop = top;
		this.place();
		this.keepSoon();
	}
	/** `seen`: what is looked at, when that is not what the pages are scrolled to. */
	place(seen?: { top: number; height: number }): void {
		const { leaves } = this.model;
		const top = seen?.top ?? this.roll.scrollTop;
		const viewHeight = seen?.height ?? this.roll.clientHeight;
		const paneWidth = this.pane.clientWidth;
		const heldSheets = this.held();
		const wanted = new Set<number>();
		let { i } = this.position(top);
		while (i > 0 && this.tops[i] > top - viewHeight * 0.6) {
			i--;
		}
		for (; i < leaves.length && this.tops[i] < top + viewHeight * 1.6; i++) {
			wanted.add(leaves[i].id);
			this.mount(leaves[i], i, paneWidth);
		}
		for (const [id, sheet] of this.sheets) {
			if (!wanted.has(id) && !(heldSheets.has(sheet) && this.indexById.has(id))) {
				sheet.end();
				this.sheets.delete(id);
			}
		}
		this.files.trim(this.sheets);
		const front = this.front();
		if (document.activeElement !== this.pageField) {
			this.pageField.value = String(front + 1);
		}
		this.pageCountLabel.textContent = `/ ${leaves.length}`;
		this.pump();
	}
	/** Pages that something is selected or typed on stay although they are out of sight. */
	private held(): Set<Sheet> {
		const held = new Set<Sheet>();
		const selection = getSelection();
		const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
		for (const sheet of this.sheets.values()) {
			if (held.size < 30 && (range?.intersectsNode(sheet.box) || sheet.box.contains(document.activeElement))) {
				held.add(sheet);
			}
		}
		return held;
	}
	private mount(leaf: Leaf, index: number, paneWidth: number): void {
		let sheet = this.sheets.get(leaf.id);
		if (!sheet) {
			sheet = new Sheet(leaf);
			this.sheets.set(leaf.id, sheet);
			this.pane.append(sheet.box);
			this.marks.listenOn(sheet);
		}
		const { w: width, h: height } = this.sizeOf(leaf);
		const style = sheet.box.style;
		style.setProperty('--w', String(width));
		style.setProperty('--h', String(height));
		style.top = `${this.tops[index]}px`;
		style.left = `${Math.max(roomAt(this.scale).side, paneWidth / 2 + this.lefts[index])}px`;
		sheet.box.classList.toggle('fresh', this.fresh.leaves.includes(leaf.id));
		sheet.box.setAttribute('aria-label', t('pdf.page', index + 1));
		sheet.leaf = leaf;
		const tag = this.key(leaf);
		if (sheet.tag !== tag) {
			sheet.tag = tag;
			void this.load(sheet, tag);
		}
	}
	private async load(sheet: Sheet, tag: string): Promise<void> {
		try {
			const { leaf } = sheet;
			const { page, turn } = await this.sheetOf(leaf);
			if (sheet.isGone || sheet.tag !== tag) {
				return;
			}
			sheet.page = page;
			sheet.view = page.getViewport({ scale: PIXELS_PER_POINT, rotation: turn });
			sheet.isStale = true;
			delete sheet.box.dataset.bad;
			this.learn(leaf, page, turn);
			sheet.textDivs = undefined;
			sheet.index = undefined;
			sheet.box.querySelector('.textLayer')?.remove();
			this.pump();
			sheet.notes = (await page.getAnnotations({ intent: 'display' })) as Note[];
			if (!sheet.isGone && sheet.tag === tag) {
				this.dress(sheet, true);
			}
		} catch (error) {
			if (!sheet.isGone && sheet.tag === tag) {
				sheet.box.dataset.bad = '1';
				console.error(error);
			}
		}
	}

	// --- drawing, one page after the other, the ones in sight first ---
	busy = false;
	pump(): void {
		if (this.busy || this.hands?.isPulling) {
			return;
		}
		const middle = this.roll.scrollTop + this.roll.clientHeight / 2;
		let best: Sheet | undefined;
		let leastDistance = Infinity;
		for (const sheet of this.sheets.values()) {
			if (!sheet.view || (!sheet.isStale && Math.abs(sheet.drawn - this.sharp(sheet)) < 0.01)) {
				continue;
			}
			const top = parseFloat(sheet.box.style.top);
			const height = sheet.box.offsetHeight;
			const distance = Math.max(0, top - middle, middle - top - height);
			if (distance < leastDistance) {
				leastDistance = distance;
				best = sheet;
			}
		}
		const part = best ? undefined : this.hands?.partToDraw();
		if (!best && !part) {
			void this.side.draw();
			return;
		}
		this.busy = true;
		if (part) {
			void this.drawPart(part.sheet, part.box, part.scale)
				.catch(error => {
					if ((error as Error).name !== 'RenderingCancelledException') {
						console.error(error);
					}
				})
				.finally(() => {
					this.busy = false;
					part.sheet.task = undefined;
					this.pump();
				});
			return;
		}
		void this.draw(best!)
			.catch(error => {
				if ((error as Error).name !== 'RenderingCancelledException') {
					console.error(error);
					best!.isStale = false;
					best!.drawn = this.sharp(best);
				}
			})
			.finally(() => {
				this.busy = false;
				best!.task = undefined;
				this.pump();
			});
	}
	private sharp(sheet?: Sheet): number {
		const scale = this.scale * (devicePixelRatio || 1);
		return sheet?.view ? Math.min(scale, Math.sqrt(mostPagePixels() / (sheet.view.width * sheet.view.height))) : scale;
	}
	/** Draws a part of a page by itself, over the page. */
	private async drawPart(sheet: Sheet, box: Detail['box'], scale: number): Promise<void> {
		const page = sheet.page!;
		const [left, top, right, bottom] = box;
		const canvas = el('canvas', {
			width: Math.max(1, Math.floor((right - left) * scale)),
			height: Math.max(1, Math.floor((bottom - top) * scale)),
		});
		/* fields are drawn with the page */
		const others = new Map<string, HTMLCanvasElement>();
		sheet.task = page.render({
			canvas,
			viewport: page.getViewport({ scale: PIXELS_PER_POINT * scale, rotation: sheet.view!.rotation }),
			transform: [1, 0, 0, 1, -left * scale, -top * scale],
			annotationMode: AnnotationMode.ENABLE_FORMS,
			annotationCanvasMap: others,
		});
		try {
			await sheet.task.promise;
		} finally {
			[...others.values()].flat().forEach(other => {
				other.width = 0;
			});
		}
		if (sheet.isGone || sheet.page !== page || !sheet.canvas) {
			canvas.width = 0;
			return;
		}
		placeAt(canvas, [left, top, right - left, bottom - top]);
		sheet.dropDetail();
		sheet.canvas.after(canvas);
		sheet.detail = { canvas, box, scale, page };
	}
	private async draw(sheet: Sheet): Promise<void> {
		const page = sheet.page!;
		const scale = this.sharp(sheet);
		const viewport = page.getViewport({ scale: PIXELS_PER_POINT * scale, rotation: sheet.view!.rotation });
		const canvas = el('canvas', { width: Math.max(1, Math.floor(viewport.width)), height: Math.max(1, Math.floor(viewport.height)) });
		const ownCanvases: Sheet['fieldCanvases'] = new Map();
		sheet.task = page.render({
			canvas,
			viewport,
			annotationMode: AnnotationMode.ENABLE_FORMS,
			annotationCanvasMap: ownCanvases as Map<string, HTMLCanvasElement>,
		});
		await sheet.task.promise;
		if (sheet.isGone || sheet.page !== page) {
			canvas.width = 0;
			return;
		}
		sheet.box.prepend(canvas);
		if (sheet.canvas) {
			sheet.canvas.remove();
			sheet.canvas.width = 0;
		}
		sheet.canvas = canvas;
		if (sheet.detail?.page !== page) {
			sheet.dropDetail();
		}
		sheet.drawn = scale;
		sheet.isStale = false;
		sheet.fieldCanvases = ownCanvases;
		this.ownDrawn(sheet);
		this.editor.show(sheet);
		if (!sheet.textDivs) {
			const content = await page.getTextContent();
			if (sheet.isGone || sheet.page !== page) {
				return;
			}
			const container = el('div', { class: 'textLayer' });
			const layer = new TextLayer({ textContentSource: content, container, viewport: sheet.view! });
			await layer.render();
			if (sheet.isGone || sheet.page !== page) {
				return;
			}
			/* what pdf.js measured the letters in; another language may have another font */
			container.lang = content.lang ?? '';
			if (this.hands) {
				/* it is written with `round`, and without that a turned page has the size that it is seen in */
				if (!CSS.supports('width', 'round(down, 1px, 1px)')) {
					const { pageWidth, pageHeight } = sheet.view!.rawDims as { pageWidth: number; pageHeight: number };
					container.style.width = `calc(var(--total-scale-factor) * ${pageWidth}px)`;
					container.style.height = `calc(var(--total-scale-factor) * ${pageHeight}px)`;
				}
			}
			container.append(el('div', { class: 'end' }));
			sheet.textDivs = layer.textDivs as HTMLElement[];
			sheet.index = indexOf(content.items.filter(item => 'str' in item) as { str: string; hasEOL: boolean }[]);
			sheet.box.querySelector('.textLayer')?.remove();
			sheet.under.after(container);
			this.finder.glow();
		}
	}

	// --- what lies on the pages ---
	shown(): void {
		this.side.tidy();
		this.layout();
		for (const sheet of this.sheets.values()) {
			if (sheet.view) {
				this.dress(sheet, false);
			}
		}
		this.side.places();
		if (this.side.tab === 'notes') {
			void this.side.listNotes();
		}
		this.hands?.refresh();
	}
	dress(sheet: Sheet, isNew: boolean): void {
		const viewport = sheet.view!;
		const matrix = `matrix(${viewport.transform.join()})`;
		const underLayer = svgElement('g', { transform: matrix });
		const overLayer = svgElement('g', { transform: matrix });
		for (const layer of [sheet.under, sheet.above]) {
			layer.setAttribute('viewBox', `0 0 ${viewport.width} ${viewport.height}`);
		}
		this.marks.drawMarks(sheet, underLayer, overLayer);
		sheet.under.replaceChildren(underLayer);
		sheet.above.replaceChildren(overLayer);
		if (isNew) {
			sheet.over.querySelectorAll('a, .fill').forEach(element => element.remove());
			this.links(sheet);
			this.form.lay(sheet);
			this.ownDrawn(sheet);
		}
		this.form.values(sheet);
	}
	/** Lays something on its place that is upright when the page is turned by `up`. */
	turned(sheet: Sheet, element: HTMLElement, rect: readonly number[], up: number): void {
		const [left, top, width, height] = sheet.rectInView(rect);
		const turn = (((sheet.view!.rotation - up) % 360) + 360) % 360;
		placeAt(
			element,
			turn % 180 ? [left + (width - height) / 2, top + (height - width) / 2, height, width] : [left, top, width, height],
		);
		if (turn) {
			element.style.transform = `rotate(${turn}deg)`;
		}
	}
	private ownDrawn(sheet: Sheet): void {
		sheet.over.querySelectorAll('canvas').forEach(canvas => canvas.remove());
		for (const [id, canvases] of sheet.fieldCanvases) {
			const note = sheet.notes.find(candidate => candidate.id === id);
			if (!note) {
				continue;
			}
			for (const canvas of [canvases].flat()) {
				this.turned(sheet, canvas, note.rect, 0);
				canvas.dataset.of = id;
				sheet.over.prepend(canvas);
			}
			sheet.over.querySelector(`.tick[data-id="${id}"]`)?.classList.add('real');
		}
		this.form.values(sheet);
	}
	private links(sheet: Sheet): void {
		for (const note of sheet.notes) {
			if (note.subtype !== 'Link' || (!note.url && !note.dest)) {
				continue;
			}
			const link = el('a', {
				title: note.url ?? '',
				onclick: (event: Event) => {
					event.preventDefault();
					if (!getSelection()?.isCollapsed || this.marks.mode) {
						return;
					}
					if (note.url) {
						tell('open', note.url);
					} else {
						void this.follow(sheet.leaf.file, note.dest);
					}
				},
			});
			link.tabIndex = 0;
			link.setAttribute('role', 'link');
			link.addEventListener('keydown', event => {
				if (event.key === 'Enter') {
					link.click();
				}
			});
			placeAt(link, sheet.rectInView(note.rect));
			sheet.over.append(link);
		}
	}
	/** The page of the document that a link or an entry of the contents leads to, and how far down. */
	async target(file: number, dest: unknown): Promise<{ i: number; into: number } | undefined> {
		const pdf = await this.pdf(file);
		const target = (typeof dest === 'string' ? await pdf.getDestination(dest) : dest) as unknown[] | null;
		if (!target) {
			return undefined;
		}
		const pageIndex = typeof target[0] === 'number' ? target[0] : await pdf.getPageIndex(target[0] as never);
		const index = this.model.leaves.findIndex(leaf => leaf.file === file && leaf.page === pageIndex);
		if (index < 0) {
			return undefined;
		}
		const page = await pdf.getPage(pageIndex + 1);
		const viewport = page.getViewport({ scale: PIXELS_PER_POINT, rotation: (page.rotate + this.model.leaves[index].turn) % 360 });
		const y =
			target[1] && typeof target[3] === 'number' && (target[1] as { name: string }).name === 'XYZ'
				? (viewport.convertToViewportPoint(0, target[3]) as number[])[1] / viewport.height
				: 0;
		return { i: index, into: clamp(y - 0.01, 0, 0.98) };
	}
	async follow(file: number, dest: unknown): Promise<void> {
		try {
			const place = await this.target(file, dest);
			if (place) {
				this.scrollTo(place.i, place.into);
			}
		} catch (error) {
			console.error(error);
		}
	}

	// --- moving about ---
	scrollTo(index: number, into = 0): void {
		const shown = clamp(index, 0, this.model.leaves.length - 1);
		const leaf = this.model.leaves[shown];
		if (!leaf) {
			return;
		}
		const height = this.sizeOf(leaf).h * this.scale;
		const { gap } = roomAt(this.scale);
		this.roll.scrollTop =
			this.tops[shown] +
			(into ? into * height : this.way === 'one' ? -Math.max(gap / 2, (this.roll.clientHeight - height) / 2) : -gap / 2);
		this.place();
	}
	async jump(index: number, into = 0): Promise<void> {
		this.scrollTo(index, into);
		const leaf = this.model.leaves[index];
		if (!leaf || this.known.has(this.sizeKey(leaf))) {
			return;
		}
		for (let tries = 0; tries < 40 && !this.known.has(this.sizeKey(leaf)); tries++) {
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		this.scrollTo(index, into);
	}
	private reveal(page?: number, field?: string): void {
		if (page === undefined && field) {
			for (const sheet of this.sheets.values()) {
				const element = sheet.over.querySelector(`[data-name="${CSS.escape(field)}"]`);
				if (element) {
					element.scrollIntoView({ block: 'nearest' });
					return;
				}
			}
			return;
		}
		const index = page === undefined ? -1 : this.indexOf(page);
		if (
			index >= 0 &&
			(this.tops[index] + this.sizeOf(this.model.leaves[index]).h * this.scale < this.roll.scrollTop + 40 ||
				this.tops[index] > this.roll.scrollTop + this.roll.clientHeight - 40)
		) {
			void this.jump(index);
		}
	}
	zoom(to: number | Fit, pointer?: { x: number; y: number }): void {
		if (this.hands) {
			this.hands.zoom(to);
			return;
		}
		const scaleBefore = this.scale;
		const rollRect = this.roll.getBoundingClientRect();
		const y = pointer ? pointer.y - rollRect.top : this.roll.clientHeight / 2;
		const x = pointer ? pointer.x - rollRect.left : this.roll.clientWidth / 2;
		const position = this.roll.scrollTop + y;
		let index = 0;
		while (index < this.model.leaves.length - 1 && this.tops[index + 1] <= position) {
			index++;
		}
		const height = this.sizeOf(this.model.leaves[index]).h;
		const into = (position - this.tops[index]) / scaleBefore / height;
		const leftPart = (this.roll.scrollLeft + x) / this.pane.clientWidth;
		const place = this.position();
		this.fit = typeof to === 'string' ? to : undefined;
		if (typeof to === 'number') {
			this.scale = clamp(to, 0.1, 8);
		}
		clearTimeout(this.settleTimer);
		const { busy } = this;
		this.busy = true;
		this.layout();
		if (typeof to === 'string') {
			this.scrollTo(place.i, place.into);
		} else {
			this.roll.scrollTop = this.tops[index] + into * height * this.scale - y;
			this.roll.scrollLeft = leftPart * this.pane.clientWidth - x;
		}
		this.busy = busy;
		this.settleTimer = window.setTimeout(() => {
			this.place();
			this.keep();
		}, 160);
	}
	private settleTimer = 0;
	private wayTo(way: PageLayout): void {
		const front = this.front();
		this.way = way;
		if (way === 'one' || (way !== 'flow' && this.fit === 'auto')) {
			this.fit = way === 'one' ? 'page' : 'width';
		}
		this.layout();
		this.scrollTo(front);
		this.keep();
	}
	private zoomMenu(): void {
		const pick = (text: string, to: number | Fit): Item => ({
			text,
			on: this.fit ? this.fit === to : to === Math.round(this.scale * 100) / 100,
			act: () => this.zoom(to),
		});
		const way = (choice: PageLayout): Item => ({
			text: t(`pdf.way.${choice}`),
			on: this.way === choice,
			act: () => this.wayTo(choice),
		});
		menu(
			[
				way('flow'),
				way('one'),
				way('two'),
				way('cover'),
				'-',
				pick(t('pdf.fitWidth'), 'width'),
				pick(t('pdf.fitPage'), 'page'),
				'-',
				/* two fingers do the rest on a phone */
				...(this.hands ? [] : [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]).map(scale => pick(`${scale * 100}%`, scale)),
			],
			this.percent,
		);
	}
	keep(): void {
		const place = this.position();
		const kept = {
			page: place.i,
			into: place.into,
			...(this.fit ? { fit: this.fit } : { zoom: this.scale }),
			way: this.way,
			side: this.side.box.hidden ? '' : this.side.tab,
			colors: this.marks.colorOfKind,
			width: this.marks.penWidth,
		} satisfies Kept;
		hostApi.setState(kept);
		if (this.memory) {
			tell('remember', { place: kept });
		}
	}
	private keepTimer = 0;
	private keepSoon(): void {
		clearTimeout(this.keepTimer);
		this.keepTimer = window.setTimeout(() => this.keep(), 260);
	}

	// --- what is selected ---
	/** The selected text as one reads it, page after page. */
	picked(): string {
		const selection = getSelection();
		if (
			!selection ||
			selection.isCollapsed ||
			!selection.rangeCount ||
			!selection.anchorNode ||
			!this.pane.contains(selection.anchorNode)
		) {
			return '';
		}
		const range = selection.getRangeAt(0);
		const texts: string[] = [];
		for (const sheet of [...this.sheets.values()].sort((a, b) => this.indexOf(a.leaf.id) - this.indexOf(b.leaf.id))) {
			if (!sheet.textDivs || !range.intersectsNode(sheet.box)) {
				continue;
			}
			const pageRect = sheet.box.getBoundingClientRect();
			const turn = sheet.view!.rotation;
			const pieces = sheet.textDivs.flatMap(div => {
				const textNode = div.firstChild;
				if (!textNode || textNode.nodeType !== 3 || !range.intersectsNode(textNode)) {
					return [];
				}
				const startAt = range.startContainer === textNode ? range.startOffset : 0;
				const endAt = range.endContainer === textNode ? range.endOffset : textNode.textContent!.length;
				const text = textNode.textContent!.slice(startAt, endAt).replace(/\0/g, '');
				if (!text) {
					return [];
				}
				const part = document.createRange();
				part.setStart(textNode, startAt);
				part.setEnd(textNode, endAt);
				const partRect = part.getBoundingClientRect();
				const [width, height] = turn % 180 ? [partRect.height, partRect.width] : [partRect.width, partRect.height];
				const [x, y] =
					turn === 90
						? [partRect.top - pageRect.top, pageRect.right - partRect.right]
						: turn === 180
							? [pageRect.right - partRect.right, pageRect.bottom - partRect.bottom]
							: turn === 270
								? [pageRect.bottom - partRect.bottom, partRect.left - pageRect.left]
								: [partRect.left - pageRect.left, partRect.top - pageRect.top];
				return [{ str: text, x, y, w: width, h: height }];
			});
			if (pieces.length) {
				texts.push(arrange(pieces));
			}
		}
		return texts.join('\n\n');
	}
	copy(): void {
		if (!this.can('copy')) {
			reportProblem(new Error(t('problem.notAllowed')));
			return;
		}
		const text = this.picked();
		if (text) {
			tell('copy', text);
		}
	}
	/** For the chat: the text that is selected, and its pages. */
	private async asked(): Promise<Picked | undefined> {
		const selection = getSelection();
		const text = this.can('copy') ? this.picked().slice(0, 200_000) : '';
		const pages = text
			? [...this.sheets.values()]
					.filter(sheet => selection!.getRangeAt(0).intersectsNode(sheet.box))
					.map(sheet => this.indexOf(sheet.leaf.id) + 1)
					.sort((a, b) => a - b)
			: [];
		const first = pages[0] ?? this.front() + 1;
		const last = pages[pages.length - 1] ?? first;
		await this.flush();
		return text ? { label: last > first ? t('pdf.pages', first, last) : t('pdf.page', first), query: { text } } : undefined;
	}

	private listen(): void {
		let frame = 0;
		let turned = 0;
		let lastTurn = 0;
		this.roll.addEventListener(
			'scroll',
			() => {
				frame ||= requestAnimationFrame(() => {
					frame = 0;
					this.place();
					this.side.scrollToCurrent();
					this.keepSoon();
				});
			},
			{ passive: true },
		);
		new ResizeObserver(() => {
			this.hands?.settle();
			const place = this.position();
			this.layout();
			this.scrollTo(place.i, place.into);
			this.side.places();
			this.hands?.showTyped();
		}).observe(this.roll);
		this.hands?.listen();
		this.roll.addEventListener(
			'wheel',
			event => {
				if (event.ctrlKey || event.metaKey) {
					event.preventDefault();
					this.zoom(this.scale * Math.exp(-clamp(event.deltaY, -120, 120) * 0.0022), { x: event.clientX, y: event.clientY });
					return;
				}
				const front = this.front();
				/* one page at a time: a turn of the wheel turns the page */
				if (this.way === 'one' && this.sizeOf(this.model.leaves[front]).h * this.scale + GAP <= this.roll.clientHeight) {
					event.preventDefault();
					if (event.timeStamp - lastTurn > 400 || turned * event.deltaY < 0) {
						turned = 0;
					}
					turned += event.deltaY;
					if (Math.abs(turned) > 50 && event.timeStamp - lastTurn > 160) {
						lastTurn = event.timeStamp;
						void this.jump(front + Math.sign(turned));
						turned = 0;
					}
				}
			},
			{ passive: false },
		);
		document.addEventListener('selectionchange', () => this.keepSoon());
		addEventListener('mouseup', () => {
			const mode = this.marks.mode;
			if (mode && MARKUP_KINDS.includes(mode)) {
				setTimeout(() => this.marks.mode === mode && this.marks.markText(mode as 'highlight'));
			}
		});
		this.roll.addEventListener('contextmenu', event => {
			if ((event.target as HTMLElement).closest('.fill, textarea, input')) {
				return;
			}
			if (this.hands && event.isTrusted && (event as PointerEvent).pointerType !== 'mouse') {
				/* a finger selects a word of the text; where it asks for the menu it does so by itself */
				if (!this.hands.isOnText(event.target)) {
					event.preventDefault();
				}
				return;
			}
			event.preventDefault();
			this.pageMenu(event);
		});
		onAsk(() => this.asked());
		onSettle(() => this.flush());
		onPrint(() => this.paper.open());
		onChanged(change => {
			this.notes.conflict(!!change.conflict);
			if (change.by === 'saved' || change.mine) {
				return;
			}
			this.line = this.line.then(() => this.refresh(change)).catch(reportProblem);
		});
		addEventListener('keydown', event => this.press(event), true);
		addEventListener('copy', event => {
			const text = this.picked();
			if (!text) {
				return;
			}
			event.preventDefault();
			if (this.can('copy')) {
				event.clipboardData!.setData('text/plain', text);
			} else {
				reportProblem(new Error(t('problem.notAllowed')));
			}
		});
	}
	private pressWithControl(
		event: KeyboardEvent,
		key: string,
		field: Element | null | undefined,
		inPage: Element | null | undefined,
		consume: () => void,
	): void {
		const { side } = this;
		if (key === 's' || key === 'z' || key === 'y') {
			/* what is being typed has an undo of its own */
			if (field && (!inPage || (key !== 's' && (event.target as HTMLElement).matches('.retype, .typing')))) {
				event.stopPropagation();
				return;
			}
			consume();
			void this.flush().then(() =>
				command(
					key === 's'
						? event.shiftKey
							? 'workbench.action.files.saveAs'
							: 'workbench.action.files.save'
						: key === 'y' || event.shiftKey
							? 'redo'
							: 'undo',
				),
			);
			return;
		}
		if (key === 'f') {
			consume();
			this.finder.open();
			return;
		}
		if (key === 'g') {
			consume();
			this.finder.step(event.shiftKey ? -1 : 1);
			return;
		}
		if (key === '=' || key === '+') {
			consume();
			this.zoom(this.scale * 1.15);
			return;
		}
		if (key === '-') {
			consume();
			this.zoom(this.scale / 1.15);
			return;
		}
		if (key === '0') {
			consume();
			this.zoom('auto');
			return;
		}
		if (key === 'a' && !field) {
			consume();
			if (side.box.contains(document.activeElement) && side.tab === 'pages') {
				side.all();
				return;
			}
			const sheet = this.sheets.get(this.model.leaves[this.front()].id);
			const textLayer = sheet?.box.querySelector('.textLayer');
			if (textLayer) {
				getSelection()!.selectAllChildren(textLayer);
			}
			return;
		}
		if (field && 'xcv'.includes(key)) {
			event.stopPropagation();
		}
	}
	private press(event: KeyboardEvent): void {
		const key = event.key.toLowerCase();
		const field = (event.target as HTMLElement).closest?.('input, textarea, select');
		const inPage = (event.target as HTMLElement).closest?.('.over, .parts');
		const consume = () => {
			event.preventDefault();
			event.stopPropagation();
		};
		const { side } = this;
		this.acted = Date.now();
		if (hasMainKey(event) && !event.altKey) {
			this.pressWithControl(event, key, field, inPage, consume);
			return;
		}
		if (field) {
			if (inPage && !(event.target as HTMLElement).closest('.parts') && key !== 'escape' && key !== 'tab' && !/^f\d/.test(key)) {
				event.stopPropagation();
				if (this.hands && key === 'enter' && !event.isComposing && field.matches('input.fill:not(.tick)')) {
					event.preventDefault();
					this.form.next(field as HTMLElement);
				}
			}
			return;
		}
		if (this.editor.press(event, key)) {
			consume();
			return;
		}
		if (key === 'escape') {
			if (this.marks.mode) {
				consume();
				this.marks.setMode(undefined);
			} else if (!this.finder.bars.hidden) {
				consume();
				this.finder.close();
			}
			return;
		}
		if (key === 'delete' || key === 'backspace') {
			if (side.box.contains(document.activeElement) && side.chosen.size && this.can('arrange')) {
				consume();
				side.removePages();
			}
			return;
		}
		if (key === 'f3') {
			consume();
			this.finder.step(event.shiftKey ? -1 : 1);
			return;
		}
		if (side.press(event, key)) {
			consume();
			return;
		}
		const jumpBy = (step: number) => {
			consume();
			const { leaves } = this.model;
			let index = this.front() + step;
			while (index > 0 && index < leaves.length && this.tops[index] === this.tops[this.front()]) {
				index += step;
			}
			void this.jump(clamp(index, 0, leaves.length - 1));
		};
		if (event.altKey || event.shiftKey) {
			return;
		}
		if (this.roll.scrollWidth <= this.roll.clientWidth + 2 && (key === 'arrowright' || key === 'arrowleft')) {
			jumpBy(key === 'arrowright' ? 1 : -1);
		} else if (this.way === 'one' && (key === 'pagedown' || key === 'pageup')) {
			jumpBy(key === 'pagedown' ? 1 : -1);
		}
	}

	// --- the bar ---
	pageMenu(event: MouseEvent): void {
		const hasText = !getSelection()?.isCollapsed;
		const cannotNote = !this.can('note');
		const items: Item[] = [
			{ text: t('ui.copy'), icon: 'copy', key: keyText('Ctrl+C'), off: !hasText || !this.can('copy'), act: () => this.copy() },
			...askItems(),
			'-',
			{ text: t('pdf.highlight'), icon: 'marker', off: cannotNote || !hasText, act: () => this.marks.markText('highlight') },
			{ text: t('pdf.underline'), icon: 'underline', off: cannotNote || !hasText, act: () => this.marks.markText('underline') },
			{ text: t('pdf.strike'), icon: 'strike', off: cannotNote || !hasText, act: () => this.marks.markText('strike') },
			{ text: t('pdf.blot'), icon: 'blot', off: !this.can('change') || !hasText, act: () => void this.toolbox.blotText() },
			'-',
			...this.side.items(),
		];
		menu(
			/* a phone has no room for what cannot be done now */
			this.hands ? items.filter(item => item === '-' || !item.off) : items,
			{ x: event.clientX, y: event.clientY },
			() => this.roll.focus({ preventScroll: true }),
		);
	}
	/** To the page whose number was typed. */
	private goTyped(): void {
		const pageNumber = parseInt(this.pageField.value, 10);
		if (pageNumber) {
			void this.jump(clamp(pageNumber, 1, this.model.leaves.length) - 1);
		}
	}
	/** What the bar offers depends on what the file's owner allows. */
	rebar(): void {
		const bar = this.bar();
		this.top.replaceWith(bar);
		this.top = bar;
	}
	private bar(): HTMLElement {
		this.tools.clear();
		const { marks: hand, toolbox: more } = this;
		const register = (id: string, button: HTMLButtonElement) => {
			this.tools.set(id, button);
			return button;
		};
		const modeButton = (mode: Mode & string, iconName: string) =>
			register(
				mode,
				tool(iconName, t(`pdf.${mode}Why`), () => hand.setMode(mode)),
			);
		const sideButton = register(
			'side',
			tool('side', t('pdf.side'), () => {
				this.side.openTab(this.side.box.hidden ? this.side.tab : '');
				this.keep();
			}),
		);
		const colorButton = register(
			'color',
			tool('', t('pdf.color'), () => hand.palette(colorButton), { class: 'color' }),
		);
		sideButton.classList.toggle('on', !this.side.box.hidden);
		colorButton.append(icon('fill'), el('span', { class: 'ink' }));
		if (!this.pageField.dataset.on) {
			this.pageField.dataset.on = '1';
			this.pageField.addEventListener('keydown', event => {
				if (event.key === 'Enter') {
					event.preventDefault();
					this.goTyped();
					this.roll.focus({ preventScroll: true });
				}
				if (event.key !== 'Escape') {
					keepTypingInField(event);
				}
			});
			if (this.hands) {
				/* the keys for numbers have no Enter everywhere */
				this.pageField.inputMode = 'numeric';
				this.pageField.addEventListener('change', () => this.goTyped());
			}
			this.pageField.addEventListener('focus', () => this.pageField.select());
			this.pageField.addEventListener('blur', () => this.place());
		}
		const menuButton = (id: string, iconName: string, title: string, items: () => Item[]) => {
			const button = register(
				id,
				tool(iconName, title, () => menu(items(), button), { menu: true }),
			);
			return button;
		};
		const canNote = this.can('note');
		queueMicrotask(() => hand.tint());
		const history = this.start.readonly
			? []
			: [
					tool('undo', `${t('ui.undo')} (${keyText('Ctrl+Z')})`, () => void this.flush().then(() => command('undo'))),
					tool('redo', `${t('ui.redo')} (${keyText('Ctrl+Y')})`, () => void this.flush().then(() => command('redo'))),
					divider(),
				];
		const marking = canNote
			? [
					modeButton('highlight', 'marker'),
					modeButton('underline', 'underline'),
					modeButton('strike', 'strike'),
					modeButton('note', 'note'),
					modeButton('text', 'text'),
					modeButton('ink', 'pen'),
					menuButton('shapes', 'shapes', t('pdf.shapes'), () =>
						SHAPE_KINDS.map((shape, index) => ({
							text: t(`pdf.${shape}`),
							icon: ['box', 'oval', 'line', 'arrow'][index],
							on: hand.mode === shape,
							act: () => hand.setMode(shape as Mode),
						})),
					),
					/* on a phone it lies beside what is done with it */
					!this.hands && colorButton,
					menuButton('sign', 'sign', t('pdf.sign'), () => more.signItems()),
					divider(),
				]
			: [];
		const changing = [
			this.can('change') && modeButton('edit', 'edit'),
			menuButton('pages', 'page', t('pdf.pagesMenu'), () => this.side.items()),
			menuButton('tools', 'tools', t('pdf.tools'), () => more.items()),
		];
		const printButton = register(
			'print',
			tool('print', `${t('pdf.print')} (${keyText('Ctrl+P')})`, () => this.paper.open()),
		);
		const findButton = tool('find', `${t('ui.find')} (${keyText('Ctrl+F')})`, () => this.finder.open());
		if (this.hands) {
			/* what is used most lies where no finger has to look for it; printing is in the menu of the file */
			return el(
				'div',
				{ class: 'bar', role: 'toolbar' },
				sideButton,
				this.pageField,
				this.pageCountLabel,
				findButton,
				divider(),
				...history,
				...marking,
				...changing,
				this.percent,
				askTool(),
			);
		}
		return el(
			'div',
			{ class: 'bar', role: 'toolbar' },
			sideButton,
			this.pageField,
			this.pageCountLabel,
			divider(),
			tool('', t('pdf.zoomOut'), () => this.zoom(this.scale / 1.2), { text: '−' }),
			this.percent,
			tool('', t('pdf.zoomIn'), () => this.zoom(this.scale * 1.2), { text: '+' }),
			divider(),
			...history,
			...marking,
			...changing,
			printButton,
			findButton,
			el('span', { class: 'gap' }),
			askTool(),
			tool('window', t('ui.ownWindow'), () => void this.flush().then(() => command('office.openInWindow'))),
		);
	}
}
void start<Overview>('pdf', async given => {
	await new View(given).open();
});
