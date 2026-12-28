import { Node } from 'prosemirror-model';
import { Command, EditorState, Plugin, Selection, TextSelection, Transaction } from 'prosemirror-state';
import { DecorationSet, DirectEditorProps, EditorView, NodeView, NodeViewConstructor } from 'prosemirror-view';
import type { Facts } from '../word/docx';
import { addNote } from '../word/insert';
import { Looks, Sheet } from '../word/looks';
import { bodyEnd, makeSchema, storeOf } from '../word/schema';
import { Paper, partFor, sectionOf, sectionsOf } from '../word/section';
import { sheetWith } from '../word/styles';
import { Brush, PAPER } from './brush';
import { Bar } from './doc-bar';
import { copySelection, pasteData } from './doc-clip';
import { Finder } from './doc-find';
import { Foot } from './doc-foot';
import { Format } from './doc-format';
import { Graphs } from './doc-graph';
import { textKeys, windowKey } from './doc-keys';
import { followLink } from './doc-link';
import { contextMenu } from './doc-menu';
import { labelPlugin, recountLabels, setsSpots, spotPlugin } from './doc-overlay';
import { nameOf, Writing } from './doc-part';
import { Box, Picture } from './doc-picture';
import { printPages } from './doc-print';
import { Side, Tab } from './doc-side';
import { DocumentState, Sync } from './doc-sync';
import { resizing, tablePlugin, tableView } from './doc-table';
import { Tracking } from './doc-track';
import { Viewport } from './doc-viewport';
import css from './document.css';
import { kindOf } from './inline';
import {
	ask,
	hostApi,
	el,
	focusOnEntry,
	hasMainKey,
	Notes,
	onAsk,
	onChanged,
	onPrint,
	onSettle,
	onTheme,
	Picked,
	Start,
	start,
	style,
	readTheme,
	tell,
} from './kit';
import { Host, Pages } from './pages';
import { Phone } from './doc-phone';
import { FOLDS_KEY } from './pages-folds';
import { decorationPlugin, TABS_KEY } from './pages-tabs';
import { onPhone } from './touch';

interface Overview extends DocumentState {
	sheet: Sheet;
	facts: Facts;
	/** Who changes and comments, until another name is given. */ me: string;
}
/** What the page looks like again after its window was closed or moved. */
interface KeptView {
	top?: number;
	from?: number;
	to?: number;
	zoom?: number;
	flow?: boolean;
	dark?: boolean;
	side?: Tab;
	name?: string;
}

/** The page of a Word document: the editor of its text with what stands around it, and what an edit is made with, wherever the caret is: in the text, or in a header, a note or a comment. */
export class Page implements Host {
	readonly name: string;
	readonly facts: Facts;
	/** Who changes and comments. */ user: string;
	looks: Looks;
	readonly brush: Brush;
	readonly graphs: Graphs;
	readonly schema;
	/** Numbers of notes by their kind and id. */ readonly notes = new Map<string, string>();

	/** The editor of the text. */ main!: EditorView;
	/** The header, footer or note that is being written. */ writing?: Writing;
	pages?: Pages;
	/** One long page as wide as the window instead of page by page. */ isFlowing = false;
	/** Paper in the colours of the theme. */ isDark = false;
	/** Without the signs of recorded changes, as if all were accepted. */ final = false;

	/** What is different where fingers read and write. */ readonly phone = onPhone() ? new Phone(this) : undefined;
	readonly viewport = new Viewport(this);
	readonly paper = this.viewport.paper;
	readonly scroller = this.viewport.scroller;
	readonly desk = el('div', { class: 'desk' }, this.scroller);
	readonly format = new Format(this);
	readonly tracking = new Tracking(this);
	readonly finder = new Finder(this);
	readonly sync: Sync;
	readonly bar: Bar;
	readonly foot: Foot;
	readonly hints: Notes;
	private readonly sidePane: Side;
	private keepTimer = 0;
	constructor(readonly start: Start<Overview> & { memory?: { name?: string; place?: KeptView } }) {
		style(css);
		this.phone?.dress();
		const { overview } = start;
		const keptView = {
			...(this.phone ? { flow: true, ...start.memory?.place } : {}),
			...((hostApi.getState() ?? {}) as KeptView),
		};
		this.isFlowing = !!keptView.flow;
		this.isDark = !!keptView.dark;
		this.facts = overview.facts;
		this.name = start.name;
		this.user = keptView.name ?? start.memory?.name ?? start.person ?? overview.me;
		this.sync = new Sync(this, overview.epoch);
		this.looks = new Looks(overview.sheet);
		this.brush = new Brush(this.looks);
		this.graphs = new Graphs(this.brush, part => this.bytes(part, ''));
		this.schema = makeSchema(this.brush);
		this.brush.schema = this.schema;
		this.brush.pictures = this.facts.pictures;
		this.brush.old = this.facts.mode < 15;
		this.foot = new Foot(this);
		this.bar = new Bar(this);
		this.sidePane = new Side(this);
		const middle = el('div', { class: 'across' }, this.desk, this.sidePane.dom);
		document.body.append(this.bar.dom, middle, this.foot.dom);
		this.phone?.build(this.foot.dom);
		this.hints = new Notes(middle);
		const doc = Node.fromJSON(this.schema, overview.doc);
		this.restyle(doc);
		this.applyColors();
		this.mount(this.stateWith(doc, overview.version));
		this.viewport.setZoom((this.phone && !this.isFlowing ? undefined : keptView.zoom) ?? this.viewport.fit());
		this.sync.mark(overview.marks);
		this.returnTo(keptView);
		this.listenToHost();
		this.hints.conflict(start.conflict);
		if (keptView.side) {
			this.toggleSide(keptView.side);
		}
		this.foot.showReview();
		if (overview.marks.length) {
			this.sync.offerUndo(overview.by);
		}
		this.listenToUser();
	}
	/** The caret and the place on the screen as they were left. */
	private returnTo({ from, to, top }: KeptView): void {
		if (from !== undefined) {
			const { doc, tr } = this.main.state;
			const textEnd = bodyEnd(doc);
			const resolveInText = (pos: number) => doc.resolve(Math.min(textEnd, pos));
			try {
				this.main.dispatch(tr.setSelection(TextSelection.between(resolveInText(from), resolveInText(to ?? from))));
			} catch {
				/* the document is another one by now */
			}
		}
		focusOnEntry(() => this.view.focus());
		if (top) {
			this.viewport.returnTo(top);
		}
	}
	private listenToHost(): void {
		let shownTheme = JSON.stringify(readTheme());
		onTheme(() => {
			const currentTheme = JSON.stringify(readTheme());
			if (currentTheme !== shownTheme) {
				shownTheme = currentTheme;
				this.redraw();
			}
		});
		onPrint(
			() => printPages(this, false),
			() => printPages(this, true),
		);
		onAsk(() => this.asked());
		this.viewport.keepFitted();
		onSettle(() => this.sync.settle());
		onChanged(change => {
			if (change.by === 'saved') {
				return;
			}
			this.hints.conflict(!!change.conflict);
			if (change.conflict && change.by === 'disk') {
				return;
			}
			void this.sync.pull(change.by, change.mine ? undefined : (change.at as number | undefined));
		});
	}
	private listenToUser(): void {
		const { paper, sync } = this;
		addEventListener('blur', () => void sync.flush());
		document.addEventListener('visibilitychange', () => void sync.flush());
		addEventListener('pagehide', () => void sync.flush());
		addEventListener('keydown', event => windowKey(this, event), true);
		this.viewport.listen();
		this.phone?.listen();
		paper.addEventListener('mouseup', () => {
			if (this.format.picked) {
				setTimeout(() => this.format.applyPicked());
			}
		});
		paper.addEventListener('mousedown', event => this.press(event), true);
		paper.addEventListener('contextmenu', event => contextMenu(this, event));
		paper.addEventListener('dblclick', event => {
			const noteKey = (event.target as HTMLElement).closest<HTMLElement>('.ProseMirror .bit.mark')?.dataset.note?.split(':');
			if (noteKey && !this.isReadonly) {
				this.writeNote(noteKey[0] as 'footnote', noteKey[1]);
			}
		});
		paper.addEventListener('click', event => {
			const link = (event.target as HTMLElement).closest('a.link');
			if (link) {
				event.preventDefault();
				if (hasMainKey(event) || (this.phone && !this.isEditing)) {
					followLink(this, link.getAttribute('data-to') ?? '');
				}
			}
		});
	}
	/** The editor that has the caret. */
	get view(): EditorView {
		return this.writing?.view ?? this.main;
	}
	get isReadonly(): boolean {
		return this.start.readonly;
	}
	/** Whether what is touched can be changed; on a phone the text is only read until somebody wants to write. */
	get isEditing(): boolean {
		return !this.isReadonly && (!this.phone || this.phone.isEditing);
	}
	get zoom(): number {
		return this.viewport.zoom;
	}

	// --- the editor ---
	private stateWith(doc: Node, version: number): EditorState {
		return EditorState.create({
			doc,
			plugins: [...this.plugins(this.notes), this.sync.plugin(version), decorationPlugin(FOLDS_KEY), spotPlugin()],
		});
	}
	/** A header, footer or note by itself. */
	stateOf(doc: Node, ...more: Plugin[]): EditorState {
		return EditorState.create({
			doc,
			plugins: [...this.plugins(new Map()), ...more],
		});
	}
	/** What every editor here has; `notes` is where the numbers of its notes go. */
	private plugins(notes: Map<string, string>): Plugin[] {
		return [
			...textKeys(this),
			resizing(
				() => this.zoom,
				() => this.isReadonly,
			),
			tablePlugin(),
			decorationPlugin(TABS_KEY),
			labelPlugin(this, notes),
		];
	}
	editor(state: EditorState, dispatchTransaction: (tr: Transaction) => void): DirectEditorProps {
		return {
			state,
			editable: () => this.isEditing,
			dispatchTransaction,
			nodeViews: this.views(),
			attributes: { spellcheck: 'false', 'aria-label': this.name },
			...this.phone?.editorProps(this.name),
			...this.inputProps(),
		};
	}
	private views(): Record<string, NodeViewConstructor> {
		const DocumentTable = tableView(this.brush);
		return {
			table: node => new DocumentTable(node),
			bit: (node, view, getPos) =>
				/^(chart|shape)$/.test(node.attrs.kind as string)
					? new Box(node, view, getPos as () => number | undefined, this)
					: (undefined as unknown as NodeView),
			pic: (node, view, getPos) => new Picture(node, view, getPos as () => number | undefined, this),
		};
	}
	/** What happens to things that are pasted, dropped, copied and composed, the same in every editor of this page. */
	private inputProps() {
		return {
			handlePaste: (_v: EditorView, event: ClipboardEvent) => {
				pasteData(this, event.clipboardData);
				return true;
			},
			handleDrop: (view: EditorView, event: DragEvent, _slice: unknown, isMoved: boolean) => {
				if (isMoved || !event.dataTransfer) {
					return false;
				}
				const place = view.posAtCoords({
					left: event.clientX,
					top: event.clientY,
				});
				if (place) {
					view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(place.pos))));
					pasteData(this, event.dataTransfer);
				}
				return true;
			},
			handleDOMEvents: {
				copy: (_v: EditorView, event: ClipboardEvent) => {
					copySelection(this, event, false);
					return true;
				},
				cut: (_v: EditorView, event: ClipboardEvent) => {
					copySelection(this, event, true);
					return true;
				},
				compositionstart: () => {
					const focused = document.getSelection()?.focusNode;
					if (focused) {
						this.pages?.text.freeAround(focused);
					}
					return false;
				},
				compositionend: () => {
					setTimeout(() => {
						this.tracking.recordComposed();
						this.sync.flushSoon();
						this.pages?.runSoon();
					}, 50);
					return false;
				},
			},
		};
	}
	private mount(state: EditorState): void {
		this.stopWriting();
		this.pages?.destroy();
		this.pages = undefined;
		this.main?.destroy();
		this.main = new EditorView(
			this.paper,
			this.editor(state, tr => this.dispatch(tr)),
		);
		if (!this.isFlowing) {
			this.pages = new Pages(this);
			this.pages.run();
		}
		this.showTools();
		this.foot.countSoon();
	}
	/** Shows the document as it was read anew. */
	load(json: object, version: number): void {
		const doc = Node.fromJSON(this.schema, json);
		this.restyle(doc);
		this.mount(this.stateWith(doc, version));
	}
	private dispatch(tr: Transaction): void {
		const before = this.main.state;
		tr = this.tracking.recorded(before, tr);
		this.main.updateState(before.apply(tr));
		const { doc } = this.main.state;
		if (tr.docChanged) {
			if (!tr.getMeta('inner')) {
				this.writing?.follow();
			}
			const storedBefore = storeOf(before.doc).attrs;
			const stored = storeOf(doc).attrs;
			if (storedBefore.styles !== stored.styles || storedBefore.lists !== stored.lists) {
				this.restyle(doc);
				this.redraw();
			}
			this.foot.countSoon();
			this.sidePane.drawSoon();
			this.foot.showReview();
			if (tr.getMeta('remote') === undefined) {
				this.sync.flushSoon();
			}
			if (!setsSpots(tr)) {
				this.finder.searchSoon();
			}
			this.pages?.runSoon();
		}
		if (tr.docChanged || !before.selection.eq(this.main.state.selection) || tr.storedMarksSet) {
			this.showTools();
			this.rememberView();
			this.sidePane.markPlace(this.main.state.selection.head);
		}
	}

	// --- how it is drawn ---
	/** The document's own styles with those made or changed here. */
	private restyle(doc: Node): void {
		this.looks = this.brush.looks = new Looks(sheetWith(this.start.overview.sheet, doc));
		const sections = sectionsOf(doc);
		this.brush.pitch = sections.find(section => section.at.pitch)?.at.pitch ?? 0;
		this.brush.lay(sections[0].at.paper);
		this.brush.clear();
	}
	/** The colours of the paper: white, or those of the theme. */
	private applyColors(): void {
		const isWhite = !this.isFlowing && !this.isDark;
		const colorTheme = readTheme();
		this.brush.hue = isWhite ? { ...colorTheme, ...PAPER } : colorTheme;
		this.brush.paged = !this.isFlowing;
		this.phone?.measure();
		this.brush.clear();
		if (!this.isFlowing) {
			// before the pages are measured
			for (const property of ['zoom', 'max-width', 'padding']) {
				this.paper.style.removeProperty(property);
			}
		}
		this.paper.classList.toggle('white', isWhite);
		document.body.classList.toggle('paged', !this.isFlowing);
		document.body.classList.toggle('flowing', this.isFlowing);
		this.foot.showKind();
	}
	/** Page by page or not, on white paper or not; the zoom is left to the caller. */
	showAs(flow: boolean, dark: boolean): void {
		this.isFlowing = flow;
		this.isDark = dark;
		this.applyColors();
		const { state } = this.main;
		const nothing = DecorationSet.empty;
		this.mount(state.apply(recountLabels(state.tr.setMeta(FOLDS_KEY, nothing).setMeta(TABS_KEY, nothing))));
	}
	/** Page by page, or without pages. */
	setFlowing(flow: boolean): void {
		if (flow === this.isFlowing) {
			return;
		}
		const topBefore = this.viewport.top();
		this.showAs(flow, this.isDark);
		this.viewport.setZoom(this.viewport.fit());
		this.viewport.scrollTo(topBefore);
		this.rememberView();
	}
	/** With pages, which some things need. */
	showPages(): void {
		if (this.isFlowing) {
			this.setFlowing(false);
		}
	}
	setDark(isOn: boolean): void {
		this.isDark = isOn;
		this.redraw();
		this.rememberView();
	}
	setFinal(isOn: boolean): void {
		this.final = isOn;
		document.body.classList.toggle('final', isOn);
		this.redraw();
	}
	/** Draws everything anew: another theme, other styles. */
	redraw(): void {
		const topBefore = this.viewport.top();
		this.applyColors();
		for (const view of new Set([this.main, this.view])) {
			view.setProps({ nodeViews: this.views() });
			view.dispatch(recountLabels(view.state.tr).setMeta('look', true));
		}
		this.pages?.forget();
		this.pages?.run();
		this.viewport.scrollTo(topBefore);
	}
	/** After the pages came out differently. */
	pagesChanged(): void {
		this.viewport.pagesChanged();
		this.foot.showPlace();
		this.writing?.place();
	}
	fillStill(box: HTMLElement): void {
		void this.graphs.fillFrames(box);
		for (const frame of box.querySelectorAll<HTMLElement>('.pic')) {
			void this.bytes(frame.dataset.part ?? '', frame.dataset.key ?? '')
				.then(bytes => {
					const img = frame.querySelector('img');
					if (bytes && img && frame.isConnected) {
						const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: kindOf(bytes) }));
						img.onload = img.onerror = () => URL.revokeObjectURL(url);
						img.src = url;
					}
				})
				.catch(() => {});
		}
	}
	async bytes(part: string, key: string): Promise<Uint8Array | undefined> {
		return this.sync.media[key]?.bytes ?? (await ask<Uint8Array | undefined>('picture', { part, key }));
	}
	/** Shows in the bar what is true at the caret. */
	showTools(): void {
		if (this.view && this.bar) {
			this.bar.show();
			this.phone?.show();
		}
	}

	// --- headers, footers and notes ---
	/** Writes in a header, footer or note at its place on this page. */
	write(key: string, pageIndex: number, point?: { left: number; top: number }): void {
		this.stopWriting();
		this.writing = new Writing(this, pageIndex, key, point);
		this.phone?.enlargePart(this.writing.view.dom);
		this.showTools();
	}
	/** Writes in the header or footer of a page, which is made if there is none. `changeBefore`: what to change first. */
	writeMargin(
		pageIndex: number,
		kind: 'header' | 'footer',
		changeBefore?: (tr: Transaction) => void,
		point?: { left: number; top: number },
	): void {
		this.stopWriting();
		this.phone?.leaveText();
		this.showPages();
		const pages = this.pages!;
		if (changeBefore) {
			this.editDocument(changeBefore);
		}
		const laidPage = pages.laid.pages[Math.min(pageIndex, pages.laid.pages.length - 1)];
		let id = '';
		this.editDocument(tr => {
			id = partFor(tr, laidPage.section, kind, pages.parts.which(laidPage.section, laidPage.first, laidPage.no), nameOf());
		});
		this.write(`${kind}:${id}`, pageIndex, point);
	}
	/** Puts a note at the caret, or goes to one that is there, and writes in it. */
	writeNote(kind: 'footnote' | 'endnote', id?: string): void {
		this.stopWriting();
		this.phone?.leaveText();
		this.showPages();
		const pos = this.main.state.selection.to;
		if (id === undefined) {
			if (!this.main.state.selection.$to.parent.isTextblock) {
				return;
			}
			this.editDocument(tr => {
				id = addNote(tr, pos, kind, this.looks);
			}, true);
		}
		this.pages!.run();
		this.write(`${kind}:${id}`, this.pages!.pageAt(pos));
		if (this.writing && !this.phone) {
			this.viewport.bring(this.writing.view.dom, 0.7);
		}
	}
	/** Back to the text. */
	stopWriting(): void {
		const closed = this.writing;
		if (!closed) {
			return;
		}
		this.tracking.recordComposed(true);
		this.writing = undefined;
		closed.destroy();
		this.main.focus();
		this.phone?.returnToText();
		this.showTools();
	}
	/** A press on a header, a footer or a note goes into it; into an empty margin it takes two. */
	private press(event: MouseEvent): void {
		if (event.button || !this.isEditing || !this.pages || (event.target as HTMLElement).closest('.writing')) {
			return;
		}
		const pageIndex = this.pages.pageOf((event.clientY - this.paper.getBoundingClientRect().top) / this.zoom);
		const hit = this.pages.sheets.at(pageIndex, event.clientX, event.clientY);
		const point = { left: event.clientX, top: event.clientY };
		if (!hit || (hit.startsWith('+') && event.detail !== 2)) {
			this.stopWriting();
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		const kind = hit.replace('+', '');
		if (kind === 'header' || kind === 'footer') {
			this.writeMargin(pageIndex, kind, undefined, point);
		} else {
			this.write(kind, pageIndex, point);
		}
	}

	// --- places ---
	/** The number of the section at the caret. */
	sectionHere(): number {
		const state = this.main.state;
		return this.writing && this.pages
			? this.pages.laid.pages[this.writing.pageIndex].section
			: sectionsOf(state.doc).findIndex(section => section.end > state.selection.head);
	}
	/** The paper at the caret. */
	paperHere(): Paper {
		const state = this.main.state;
		const caret = state.selection.head;
		return (sectionsOf(state.doc).find(section => section.end > caret)?.at ?? sectionOf(storeOf(state.doc).attrs.sect as string)).paper;
	}
	/** Selects a piece of the text and brings it onto the screen. */
	showRange(from: number, to: number): void {
		this.stopWriting();
		const { doc, tr } = this.main.state;
		const textEnd = bodyEnd(doc);
		this.main.dispatch(
			tr.setSelection(TextSelection.between(doc.resolve(Math.min(from, textEnd)), doc.resolve(Math.min(to, textEnd)))),
		);
		this.viewport.show(this.main, this.main.state.selection.from, this.phone ? 0.2 : 0.35);
		if (!this.phone) {
			this.main.focus();
		}
	}
	/** Remembers what is on the screen, for when the page is opened again. */
	rememberView(): void {
		clearTimeout(this.keepTimer);
		this.keepTimer = window.setTimeout(() => {
			if (document.hidden || !this.scroller.clientHeight) {
				return;
			}
			const { from, to } = this.main.state.selection;
			const view = { top: this.viewport.top(), zoom: this.zoom, flow: this.isFlowing, dark: this.isDark };
			hostApi.setState({ ...view, from, to, side: this.sidePane.tab, name: this.user } satisfies KeptView);
			if (this.phone) {
				/* an app that was closed opens the file like this again */
				tell('remember', { place: view });
				this.phone.keepTop(view.top);
			}
		}, 180);
	}
	/** For the chat: the paragraphs the selection is in, and its text. */
	private async asked(): Promise<Picked | undefined> {
		await this.sync.flush();
		const { from, to } = this.main.state.selection;
		if (from === to || this.writing) {
			return undefined;
		}
		let firstPara = 0;
		let lastPara = 0;
		let paraCount = 0;
		this.main.state.doc.descendants((node, pos) => {
			if (node.type.name !== 'para') {
				return !node.isAtom;
			}
			paraCount++;
			if (pos <= from) {
				firstPara = paraCount;
			}
			if (pos < to) {
				lastPara = paraCount;
			}
			return false;
		});
		return {
			label: `¶${firstPara}${lastPara > firstPara ? `–${lastPara}` : ''}`,
			query: { from, to },
		};
	}

	// --- the pane at the side ---
	/** Opens the pane at the side, or closes it. */
	toggleSide(tab?: Tab): void {
		const { viewport } = this;
		const wasFitted = viewport.isFitted();
		const topBefore = viewport.top();
		this.sidePane.show(tab);
		document.body.classList.toggle('sided', !!tab);
		if (wasFitted) {
			viewport.setZoom(viewport.fit());
		} else {
			viewport.size();
		}
		viewport.scrollTo(topBefore);
		this.rememberView();
		this.showTools();
	}
	get openTab(): Tab | undefined {
		return this.sidePane.tab;
	}
	comment(): void {
		this.sidePane.comment();
	}

	// --- edits ---
	/** Changes what is being written in, and gives it the focus again. */
	edit(edit: (tr: Transaction) => Transaction | void): void {
		if (this.isReadonly) {
			return;
		}
		const tr = this.view.state.tr;
		edit(tr);
		if (tr.docChanged || tr.storedMarksSet) {
			this.view.dispatch(tr);
		}
		this.view.focus();
	}
	/** Changes the document itself, whatever is being written in; as a recorded change only if `isTracked`. */
	editDocument(edit: (tr: Transaction) => void, isTracked = false): void {
		if (this.isReadonly) {
			return;
		}
		const { tr } = this.main.state;
		edit(tr);
		if (tr.docChanged) {
			this.main.dispatch(recountLabels(isTracked ? tr : tr.setMeta('plain', true)));
			this.pages?.run();
		}
	}
	runnerOf(command: Command): () => void {
		return () => {
			command(this.view.state, tr => this.view.dispatch(tr), this.view);
			this.view.focus();
		};
	}
	/** A number for something new, unlike those of all others. */
	newId(): number {
		return Math.floor(Math.random() * 1e12) + 1e6;
	}
}

void start<Overview>('document', page => {
	new Page(page);
});
