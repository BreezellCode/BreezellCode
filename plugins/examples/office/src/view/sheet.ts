import type { Area } from '../engine/formula';
import type { Look } from '../engine/styles';
import type { SheetOp } from '../engine/ops';
import type { Tile } from '../worker/sheet';
import {
	ask,
	call,
	Changed,
	hostApi,
	command,
	el,
	reportProblem,
	Item,
	focusOnEntry,
	hasMainKey,
	menu,
	Notes,
	onAsk,
	onChanged,
	onSettle,
	onTheme,
	Picked,
	Start,
	start,
	style,
	t,
	tell,
	readTheme,
	tool,
} from './kit';
import css from './sheet.css';
import phoneCss from './sheet-phone.css';
import { Side } from './sheet-side';
import { Things } from './sheet-things';
import { Track } from '../engine/track';
import { HAS_LIST, Info, Overview, PLAIN_LOOK, Sheet, Shown, View } from './sheet-data';
import {
	areaName,
	Box,
	cellName,
	GROUP_GAP,
	HEAD_HEIGHT,
	isInside,
	isOneCell,
	MAX_COLS,
	MAX_ROWS,
	oneCell,
	overlap,
	Place,
	Spot,
} from './sheet-areas';
import { Painter } from './sheet-paint';
import { TextMeasure } from './sheet-measure';
import { CellEditor } from './sheet-edit';
import { listenToMouse } from './sheet-mouse';
import { listenToKeys } from './sheet-keys';
import { drawTabs } from './sheet-tabs';
import { toolbar, updateToolbar } from './sheet-bar';
import { Fingers } from './sheet-fingers';
import { WritingLine } from './sheet-writing';
import { onPhone } from './touch';

/** A block of cells as the worker sends it, with the place of each cell in its lists. */
type Drawn = Tile & { at: Int16Array; ver: number };
/** What the page remembers while it is hidden. */
interface Saved {
	id?: number;
	zoom?: number;
	x?: number;
	y?: number;
	ranges?: Area[];
	active?: { r: number; c: number };
}
const TILE_ROWS = 64;
const TILE_COLS = 16;
/** Browsers scroll no further than this many pixels. */
const TALLEST = 3e7;

void start<Overview>('sheet', page => {
	style(css);
	if (onPhone()) {
		style(phoneCss);
	}
	new Grid(page);
});

export class Grid {
	sheets: Sheet[];
	view!: View;
	rows!: Track;
	cols!: Track;
	private readonly tiles = new Map<string, Drawn>();
	looks: Look[] = [];
	version = 1;
	private readonly askedTiles = new Set<string>();
	id = 0;
	ranges: Area[] = [oneCell(0, 0)];
	active = { r: 0, c: 0 };
	anchor = { r: 0, c: 0 };
	zoom = 1;
	endRow = 200;
	endCol = 40;
	private readonly savedViews = new Map<number, { x: number; y: number; ranges: Area[]; active: { r: number; c: number } }>();
	copied?: { s: number; area: Area; cut: boolean; text: string };
	readonly painter = new Painter(this);
	readonly measure = new TextMeasure(this.painter.ctx);
	readonly editor = new CellEditor(this);
	private readonly space = el('div', { class: 'space' });
	readonly scroll = el('div', { class: 'scroll', tabIndex: -1 }, this.painter.canvas, this.space);
	readonly stage = el('div', { class: 'stage' }, this.scroll, this.editor.cellField);
	readonly side = new Side(() => {
		this.focus();
	});
	readonly things = new Things(this);
	/** What fingers do on the cells; on a phone. */ fingers?: Fingers;
	readonly nameBox = el('input', { class: 'name', spellcheck: false, 'aria-label': t('sheet.nameBox') });
	readonly tabs = el('div', { class: 'tabs', role: 'tablist' });
	private readonly summary = el('div', { class: 'sums' });
	private readonly zoomButton = el(
		'button',
		{
			class: 'zoom',
			title: t('ui.zoom'),
			onclick: () =>
				menu(
					[
						...[50, 75, 100, 125, 150, 200].map((percent): Item => ({
							text: `${percent}%`,
							on: Math.round(this.zoom * 100) === percent,
							act: () => this.setZoom(percent / 100),
						})),
						'-',
						{
							text: t('sheet.zoomTo'),
							act: () => {
								const range = this.range;
								const width = this.cols.start(Math.min(range.c2, range.c1 + 200) + 1) - this.cols.start(range.c1);
								const height = this.rows.start(Math.min(range.r2, range.r1 + 500) + 1) - this.rows.start(range.r1);
								this.setZoom(Math.min((this.stage.clientWidth - 70) / width, (this.stage.clientHeight - 50) / height));
								this.reveal(range.r1, range.c1);
							},
						},
					],
					this.zoomButton,
					() => this.focus(),
				),
		},
		'100%',
	);
	readonly notes: Notes;
	readonly buttons: Record<string, HTMLElement> = {};
	private tooltip?: HTMLElement;
	findBox?: HTMLElement;
	constructor(readonly file: Start<Overview>) {
		const saved = hostApi.getState() as Saved | undefined;
		this.sheets = file.overview.sheets;
		this.zoom = saved?.zoom ?? 1;
		const bar = toolbar(this);
		const formulaBar = el('div', { class: 'fx' }, this.nameBox, el('span', { class: 'sign' }, 'fx'), this.editor.formulaField);
		const bottomBar = el(
			'div',
			{ class: 'foot' },
			tool('plus', t('sheet.addSheet'), () =>
				this.run({ t: 'sheet', do: 'add', at: this.sheets.findIndex(sheet => sheet.id === this.id) + 1 }),
			),
			this.tabs,
			this.summary,
			this.zoomButton,
		);
		if (file.overview.flat) {
			bottomBar.firstElementChild!.remove();
			this.tabs.hidden = true;
			bottomBar.prepend(el('span', { style: 'flex:1' }));
		}
		document.body.append(bar, formulaBar, el('div', { class: 'middle' }, this.stage, this.side.box), bottomBar);
		this.notes = new Notes(formulaBar);
		this.editor.suggestions.hidden = true;
		this.stage.append(this.editor.suggestions);
		onAsk(() => this.selectionForChat());
		onSettle(() => this.editor.commit());
		this.listenToStage();
		onTheme(() => {
			this.painter.palette = readTheme();
			this.painter.draw();
		});
		onChanged(change => void this.takeChange(change));
		listenToMouse(this);
		listenToKeys(this);
		if (onPhone()) {
			this.fingers = new Fingers(this);
			new WritingLine(this, formulaBar);
		}
		this.bars();
		this.notes.conflict(file.conflict);
		if (file.overview.left.length) {
			this.notes.show(
				'old',
				t('sheet.old', file.overview.left.map(reason => t(`sheet.left.${reason}`)).join(t('sheet.left.and'))),
				[],
			);
		}
		if (file.overview.marks) {
			this.showChangeNote(file.overview.marks === 'disk');
		}
		this.showFirst(saved);
		this.setZoom(this.zoom);
	}

	/** What is known of the active cell. */ info?: Info;
	/** Cells whose look the next selection takes; `keep`: and the ones after it. */ brush?: { s: number; area: Area; keep: boolean };
	private rowMarks = 0;
	private colMarks = 0;
	/** On a phone the headings keep their size, however small the cells are: a finger has to meet them. */
	get headScale(): number {
		return this.fingers ? 1 / this.zoom : 1;
	}
	get rowGroupsWidth(): number {
		return this.rowMarks * this.headScale;
	}
	get colGroupsHeight(): number {
		return this.colMarks * this.headScale;
	}
	private listenToStage(): void {
		new ResizeObserver(() => {
			this.resize();
			if (this.fingers) {
				/* at once: a keyboard that slides in changes the size at every step, and a canvas of another size is empty */
				this.fingers.keepInView();
				this.painter.drawNow();
			} else {
				this.painter.draw();
			}
		}).observe(this.stage);
		this.scroll.addEventListener(
			'scroll',
			() => {
				this.hideTip();
				this.painter.draw();
				this.editor.placeField();
			},
			{ passive: true },
		);
		this.scroll.addEventListener(
			'wheel',
			event => {
				if (hasMainKey(event)) {
					event.preventDefault();
					this.setZoom(this.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
				}
			},
			{ passive: false },
		);
	}
	/** Begins on the sheet people last had open, where they were. */
	private showFirst(saved: Saved | undefined): void {
		const first =
			this.sheets.find(sheet => sheet.id === saved?.id) ??
			this.sheets.find(sheet => sheet.state === 'visible' && !sheet.other) ??
			this.sheets[0];
		if (saved?.id === first.id && saved.ranges) {
			this.savedViews.set(first.id, { x: saved.x ?? 0, y: saved.y ?? 0, ranges: saved.ranges, active: saved.active! });
		}
		void this.show(first.id);
	}
	// --- what is shown ---
	async show(id: number): Promise<void> {
		if (this.view) {
			this.savedViews.set(this.id, { x: this.scroll.scrollLeft, y: this.scroll.scrollTop, ranges: this.ranges, active: this.active });
		}
		const view = await ask<View>('view', { s: id });
		if (this.id !== id) {
			this.tiles.clear();
			this.askedTiles.clear();
		}
		this.id = id;
		this.takeView(view);
		const spot = this.savedViews.get(id);
		this.ranges = spot?.ranges ?? [oneCell(0, 0)];
		this.active = spot?.active ?? { r: 0, c: 0 };
		this.anchor = this.active;
		this.extendTo(this.ranges[0].r2 < MAX_ROWS - 1 ? this.active.r : 0, 0);
		this.resize();
		this.scroll.scrollLeft = spot?.x ?? 0;
		this.scroll.scrollTop = spot?.y ?? 0;
		drawTabs(this);
		this.painter.draw();
		this.afterSelection();
	}
	/** Nothing can be changed. */
	get isReadonly(): boolean {
		return this.file.readonly;
	}
	/** Does an edit and says whether it went through. */
	runChecked(edit: SheetOp): Promise<boolean> {
		return call('run', this.withLanguage(edit)).then(
			() => true,
			error => {
				reportProblem(error);
				return false;
			},
		);
	}
	/** Does an edit and, when it went through, closes the panel it was made in. */
	runAndClose(edit: SheetOp): void {
		void this.runChecked(edit).then(isDone => {
			if (isDone) {
				this.side.close();
			}
		});
	}
	/** What an edit of a whole table of cells is about: the cells around the active one, or those selected. */
	findData(): Promise<{ area: Area; head: boolean }> {
		const selected = this.range;
		return ask(isOneCell(selected) ? 'region' : 'block', { s: this.id, ...this.active, area: selected });
	}
	/** The block the active cell is in, or the part of the selection that holds something. */
	findBlock(): Promise<{ area: Area; head: boolean }> {
		return isOneCell(this.range) ? ask('region', { s: this.id, ...this.active }) : ask('block', { s: this.id, area: this.range });
	}
	focus(): void {
		this.editor.cellField.focus({ preventScroll: true });
	}
	/** The cells a text means, on this sheet or another. */
	parseArea(text: string): { s: number; area: Area } | undefined {
		const bang = text.lastIndexOf('!');
		const sheetName = bang > 0 ? text.slice(0, bang).replace(/^'|'$/g, '').replace(/''/g, "'") : undefined;
		const cells = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})(?::\$?([A-Za-z]{1,3})\$?(\d{1,7}))?$/.exec(text.slice(bang + 1).trim());
		const wholeCols = /^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})$/.exec(text.slice(bang + 1).trim());
		const wholeRows = /^\$?(\d{1,7}):\$?(\d{1,7})$/.exec(text.slice(bang + 1).trim());
		const colNumber = (letters: string) =>
			[...letters.toUpperCase()].reduce((number, char) => number * 26 + char.charCodeAt(0) - 64, 0) - 1;
		const sheetId =
			sheetName === undefined ? this.id : this.sheets.find(sheet => sheet.name.toLowerCase() === sheetName.toLowerCase())?.id;
		const corners = cells
			? [+cells[2] - 1, colNumber(cells[1]), +(cells[4] ?? cells[2]) - 1, colNumber(cells[3] ?? cells[1])]
			: wholeCols
				? [0, colNumber(wholeCols[1]), MAX_ROWS - 1, colNumber(wholeCols[2])]
				: wholeRows
					? [+wholeRows[1] - 1, 0, +wholeRows[2] - 1, MAX_COLS - 1]
					: undefined;
		if (!corners || sheetId === undefined) {
			return undefined;
		}
		const area = {
			r1: Math.min(corners[0], corners[2]),
			c1: Math.min(corners[1], corners[3]),
			r2: Math.max(corners[0], corners[2]),
			c2: Math.max(corners[1], corners[3]),
		};
		return area.r1 < 0 || area.r2 >= MAX_ROWS || area.c2 >= MAX_COLS ? undefined : { s: sheetId, area: area };
	}
	private takeView(view: View): void {
		this.view = view;
		const marksWidth = (groups?: number[][]) =>
			groups?.length ? (groups.reduce((deepest, group) => Math.max(deepest, group[2]), 0) + 1) * GROUP_GAP + 3 : 0;
		this.rowMarks = marksWidth(view.groups?.r);
		this.colMarks = marksWidth(view.groups?.c);
		const cols: [number, number][] = [];
		for (let i = 0; i < view.cols.length; i += 2) {
			cols.push([view.cols[i], view.cols[i + 1]]);
		}
		cols.sort((first, second) => first[0] - second[0]);
		this.cols = new Track(
			view.baseW,
			cols.map(col => col[0]),
			cols.map(col => col[1]),
		);
		this.rows = new Track(view.baseH, view.rowAt, view.rowPx);
		this.endRow = Math.min(MAX_ROWS, Math.max(this.endRow, view.usedR + 100));
		this.endCol = Math.min(MAX_COLS, Math.max(this.endCol, view.usedC + 12));
	}
	private async takeChange(change: Changed): Promise<void> {
		this.notes.conflict(!!change.conflict);
		if (change.by === 'saved' || (change.by === 'disk' && change.conflict)) {
			return;
		}
		const overview = await call<Overview>('ask', undefined, 'overview');
		this.sheets = overview.sheets;
		this.version++;
		const place = change.at as { s: number; area: Area; thing?: number } | undefined;
		let id = this.id;
		if (!this.sheets.some(sheet => sheet.id === id)) {
			id = this.sheets[0].id;
		}
		if (
			place &&
			this.sheets.some(sheet => sheet.id === place.s) &&
			(change.by !== 'ai' || !this.editor.edit) &&
			(change.mine || change.by !== 'user')
		) {
			id = place.s;
		}
		if (id !== this.id) {
			await this.show(id);
		} else {
			this.takeView(await ask<View>('view', { s: id }));
			this.resize();
			drawTabs(this);
		}
		if (
			place &&
			place.s === this.id &&
			change.by !== 'user' &&
			!this.editor.edit &&
			!(place.area.r1 === 0 && place.area.c1 === 0 && place.area.r2 === 0)
		) {
			if (change.by === 'undo') {
				this.select(place.area);
			}
			this.reveal(place.area.r1, place.area.c1);
		}
		this.painter.draw();
		this.afterSelection(false);
		this.things.afterChange(change.mine && change.by === 'user' && place?.s === this.id ? place.thing : undefined);
		if (change.by === 'ai' || change.by === 'disk') {
			if (overview.marks) {
				this.showChangeNote(change.by === 'disk');
			}
		} else {
			this.notes.hide('ai');
		}
	}
	private showChangeNote(disk = false): void {
		this.notes.show('ai', t(disk ? 'ui.diskReloaded' : 'ui.aiChanged'), [
			...(disk ? [] : [[t('ui.undoIt'), () => command('undo')] as [string, () => void]]),
			[
				t('ui.clearMarks'),
				() => {
					this.notes.hide('ai');
					void ask('clearMarks').then(() => {
						this.version++;
						this.painter.draw();
					});
				},
			],
		]);
	}
	run(edit: SheetOp): Promise<void> {
		if (this.file.readonly) {
			return Promise.resolve();
		}
		this.copied = edit.t === 'copy' && !edit.cut ? this.copied : undefined;
		return call('run', this.withLanguage(edit)).then(
			() => {},
			error => {
				reportProblem(error);
			},
		);
	}
	/** Dates in what people typed are in the order of their language. */
	private withLanguage(edit: SheetOp): SheetOp {
		return (edit.t === 'rule' && (edit.do === 'add' || edit.do === 'set')) || edit.t === 'valid' || edit.t === 'filter'
			? { ...edit, lang: this.file.lang }
			: edit;
	}
	cell(r: number, c: number): Shown | undefined {
		const tile = this.tiles.get(`${r >> 6},${c >> 4}`);
		if (!tile) {
			return undefined;
		}
		const index = tile.at[(r & 63) * TILE_COLS + (c & 15)];
		return index < 0
			? undefined
			: { text: tile.t[index], lookIndex: tile.s[index], flags: tile.k[index], extra: tile.x[(r & 63) * TILE_COLS + (c & 15)] };
	}
	fetchTiles(places: [number, number][]): void {
		const missing = places.filter(([r, c]) => {
			const key = `${r},${c}`;
			return !this.askedTiles.has(key) && this.tiles.get(key)?.ver !== this.version;
		});
		if (!missing.length) {
			return;
		}
		const ver = this.version;
		const id = this.id;
		missing.forEach(([r, c]) => this.askedTiles.add(`${r},${c}`));
		ask<{ tiles: Tile[]; looks: Look[]; from: number }>('tiles', { s: id, tiles: missing, n: this.looks.length }).then(
			answer => {
				missing.forEach(([r, c]) => this.askedTiles.delete(`${r},${c}`));
				answer.looks.forEach((look, i) => {
					this.looks[answer.from + i] = look;
				});
				if (this.id !== id) {
					return;
				}
				for (const tile of answer.tiles) {
					const indexes = new Int16Array(TILE_ROWS * TILE_COLS).fill(-1);
					tile.i.forEach((place, i) => {
						indexes[place] = i;
					});
					const key = `${tile.r},${tile.c}`;
					this.tiles.delete(key);
					this.tiles.set(key, { ...tile, at: indexes, ver });
				}
				while (this.tiles.size > 160) {
					this.tiles.delete(this.tiles.keys().next().value!);
				}
				this.painter.draw();
				updateToolbar(this);
			},
			() => {
				missing.forEach(([r, c]) => this.askedTiles.delete(`${r},${c}`));
			},
		);
	}

	// --- places ---
	get headWidth(): number {
		return Math.max(38, String(this.bottom()).length * 7.4 + 14) * this.headScale + this.rowGroupsWidth;
	}
	/** The height of the letters, and of the marks of groups over them. */ get headHeight(): number {
		return HEAD_HEIGHT * this.headScale + this.colGroupsHeight;
	}
	private bottom(): number {
		return Math.max(this.rows.find(this.scrollY + this.height) + 1, 99);
	}
	private measured?: { width: number; height: number; left: number; top: number };
	/** What is drawn asks thousands of times where it is: the page is asked once, before it. */
	measureOnce(draw: () => void): void {
		const { stage, scroll } = this;
		this.measured = { width: stage.clientWidth, height: stage.clientHeight, left: scroll.scrollLeft, top: scroll.scrollTop };
		try {
			draw();
		} finally {
			this.measured = undefined;
		}
	}
	get width(): number {
		return (this.measured?.width ?? this.stage.clientWidth) / this.zoom;
	}
	get height(): number {
		return (this.measured?.height ?? this.stage.clientHeight) / this.zoom;
	}
	get frozen(): { r: number; c: number } {
		const freeze = this.view.freeze;
		const most = this.fingers ? 0.6 : 0.75;
		return {
			r: this.rows.start(freeze.r) > this.height * most ? 0 : freeze.r,
			c: this.cols.start(freeze.c) > this.width * most ? 0 : freeze.c,
		};
	}
	get factor(): number {
		return Math.max(1, (this.rows.start(this.endRow) * this.zoom) / TALLEST);
	}
	get scrollX(): number {
		return (this.measured?.left ?? this.scroll.scrollLeft) / this.zoom;
	}
	get scrollY(): number {
		return ((this.measured?.top ?? this.scroll.scrollTop) * this.factor) / this.zoom;
	}
	x(c: number): number {
		return this.headWidth + this.cols.start(c) - (c < this.frozen.c ? 0 : this.scrollX);
	}
	y(r: number): number {
		return this.headHeight + this.rows.start(r) - (r < this.frozen.r ? 0 : this.scrollY);
	}
	private resize(): void {
		const density = devicePixelRatio;
		const width = this.scroll.clientWidth;
		const height = this.scroll.clientHeight;
		if (this.painter.canvas.width !== Math.round(width * density) || this.painter.canvas.height !== Math.round(height * density)) {
			this.painter.canvas.width = Math.round(width * density);
			this.painter.canvas.height = Math.round(height * density);
			this.painter.canvas.style.width = `${width}px`;
			this.painter.canvas.style.height = `${height}px`;
		}
		if (this.view) {
			this.space.style.width = `${(this.cols.start(this.endCol) + 60) * this.zoom}px`;
			this.space.style.height = `${((this.rows.start(this.endRow) + this.headHeight) * this.zoom) / this.factor}px`;
		}
	}
	extendTo(r: number, c: number): void {
		const lastRow = Math.min(MAX_ROWS, Math.max(this.endRow, r + 60));
		const lastCol = Math.min(MAX_COLS, Math.max(this.endCol, c + 10));
		if (lastRow !== this.endRow || lastCol !== this.endCol) {
			this.endRow = lastRow;
			this.endCol = lastCol;
			this.resize();
		}
	}
	reveal(r: number, c?: number): void {
		this.extendTo(r, c ?? 0);
		const frozen = this.frozen;
		const zoom = this.zoom;
		const factor = this.factor;
		if (r >= frozen.r) {
			const top = this.rows.start(frozen.r);
			const y = this.rows.start(r);
			const bottom = y + this.rows.size(r);
			const space = this.height - this.headHeight - 2 - (this.scroll.offsetHeight - this.scroll.clientHeight) / zoom;
			if (y - this.scrollY < top) {
				this.scroll.scrollTop = ((y - top) * zoom) / factor;
			} else if (bottom - this.scrollY > space) {
				this.scroll.scrollTop = Math.ceil((Math.min(bottom - space, y - top) * zoom) / factor);
			}
		}
		if (c !== undefined && c >= frozen.c) {
			const left = this.cols.start(frozen.c);
			const x = this.cols.start(c);
			const right = x + this.cols.size(c);
			const space = this.width - this.headWidth - 2 - (this.scroll.offsetWidth - this.scroll.clientWidth) / zoom;
			if (x - this.scrollX < left) {
				this.scroll.scrollLeft = (x - left) * zoom;
			} else if (right - this.scrollX > space) {
				this.scroll.scrollLeft = Math.ceil(Math.min(right - space, x - left) * zoom);
			}
		}
	}
	/** The point under the mouse in the measure of the sheet, from the corner of the headings. */
	stagePoint({ clientX, clientY }: Spot): { x: number; y: number } {
		const stage = this.stage.getBoundingClientRect();
		return { x: (clientX - stage.left) / this.zoom, y: (clientY - stage.top) / this.zoom };
	}
	cellAt(clientX: number, clientY: number): Place {
		const point = this.stagePoint({ clientX, clientY });
		const x = point.x - this.headWidth;
		const y = point.y - this.headHeight;
		const frozen = this.frozen;
		const c = x < this.cols.start(frozen.c) ? this.cols.find(Math.max(0, x)) : this.cols.find(x + this.scrollX);
		const r = y < this.rows.start(frozen.r) ? this.rows.find(Math.max(0, y)) : this.rows.find(y + this.scrollY);
		return {
			r: Math.min(MAX_ROWS - 1, r),
			c: Math.min(MAX_COLS - 1, c),
			head: x < 0 && y < 0 ? 'all' : x < 0 ? 'r' : y < 0 ? 'c' : undefined,
		};
	}
	/** The same point on the unscrolled sheet; nothing on the headings. */
	sheetPoint(event: Spot): [number, number] | undefined {
		const point = this.stagePoint(event);
		const x = point.x - this.headWidth;
		const y = point.y - this.headHeight;
		const frozen = this.frozen;
		return x < 0 || y < 0
			? undefined
			: [x < this.cols.start(frozen.c) ? x : x + this.scrollX, y < this.rows.start(frozen.r) ? y : y + this.scrollY];
	}
	mergeAt(r: number, c: number): Area | undefined {
		return this.view.merges.find(merged => isInside(merged, r, c));
	}
	boxOf(area: Area): Box {
		const x = this.x(area.c1);
		const y = this.y(area.r1);
		return { x, y, w: this.x(area.c2) + this.cols.size(area.c2) - x, h: this.y(area.r2) + this.rows.size(area.r2) - y };
	}
	setZoom(zoom: number): void {
		this.zoom = Math.min(4, Math.max(0.4, Math.abs(zoom - 1) < 0.04 ? 1 : zoom));
		this.zoomButton.textContent = `${Math.round(this.zoom * 100)}%`;
		if (this.view) {
			this.resize();
			this.painter.draw();
			this.editor.placeField();
			this.saveState();
		}
	}
	private saveState(): void {
		hostApi.setState({
			id: this.id,
			zoom: this.zoom,
			x: this.scroll.scrollLeft,
			y: this.scroll.scrollTop,
			ranges: this.ranges,
			active: this.active,
		});
	}

	// --- selection ---
	select(area: Area, active = { r: area.r1, c: area.c1 }, add = false): void {
		if (isOneCell(area)) {
			const merged = this.mergeAt(area.r1, area.c1);
			if (merged) {
				area = merged;
				active = { r: merged.r1, c: merged.c1 };
			}
		}
		this.ranges = add ? [...this.ranges, area] : [area];
		this.active = active;
		this.anchor = active;
		this.afterSelection();
		this.painter.draw();
	}
	extendSelection(r: number, c: number): void {
		const anchor = this.anchor;
		let stretched = { r1: Math.min(anchor.r, r), c1: Math.min(anchor.c, c), r2: Math.max(anchor.r, r), c2: Math.max(anchor.c, c) };
		for (let more = true; more;) {
			more = false;
			for (const merged of this.view.merges) {
				if (
					overlap(merged, stretched) &&
					!(merged.r1 >= stretched.r1 && merged.r2 <= stretched.r2 && merged.c1 >= stretched.c1 && merged.c2 <= stretched.c2)
				) {
					stretched = {
						r1: Math.min(stretched.r1, merged.r1),
						c1: Math.min(stretched.c1, merged.c1),
						r2: Math.max(stretched.r2, merged.r2),
						c2: Math.max(stretched.c2, merged.c2),
					};
					more = true;
				}
			}
		}
		this.ranges[this.ranges.length - 1] = stretched;
		this.afterSelection();
		this.painter.draw();
	}
	/** For the chat: the cells that are selected; one empty cell is nothing in particular. */
	private selectionForChat(): Picked | undefined {
		const range = this.range;
		return isOneCell(range) && !this.cell(range.r1, range.c1)?.text
			? undefined
			: {
					label: `${this.file.overview.flat ? '' : `${this.sheets.find(sheet => sheet.id === this.id)!.name}!`}${areaName(range)}`,
					query: { s: this.id, area: range },
				};
	}
	get range(): Area {
		return this.ranges[this.ranges.length - 1];
	}
	private reportTimer = 0;
	private lastRequest = 0;
	afterSelection(report = true): void {
		this.side.onSelection?.();
		const { r, c } = this.active;
		const range = this.range;
		if (document.activeElement !== this.nameBox) {
			this.nameBox.value = isOneCell(range) || this.mergeAt(r, c) ? cellName(r, c) : areaName(range);
		}
		updateToolbar(this);
		this.editor.placeField();
		this.hideTip();
		const request = ++this.lastRequest;
		const sideText = this.side.waitingField && areaName(range);
		if (sideText) {
			this.side.takeCells(sideText, false);
		}
		if (!this.editor.edit) {
			this.loadInfo(request, r, c);
		}
		clearTimeout(this.reportTimer);
		this.reportTimer = window.setTimeout(() => {
			if (sideText) {
				this.side.takeCells(sideText, true);
			}
			this.saveState();
			if (report) {
				tell('select', { s: this.id, area: range });
			}
			if (this.ranges.length === 1 && isOneCell(range)) {
				this.summary.replaceChildren();
				return;
			}
			this.loadStats(request);
		}, 160);
	}
	/** What the active cell holds, in the bar and beside it. */
	private loadInfo(request: number, r: number, c: number): void {
		ask<Info>('input', { s: this.id, r, c }).then(
			info => {
				if (request !== this.lastRequest || this.editor.edit) {
					return;
				}
				const wasFilled = this.info?.array?.spill;
				this.info = info;
				this.editor.formulaField.value = info.text;
				this.editor.formulaField.classList.toggle('filled', this.editor.isFilledByOther(info, r, c));
				if (wasFilled || info.array?.spill) {
					this.painter.draw();
				}
				this.editor.cellField.setAttribute('aria-label', `${cellName(r, c)} ${info.text}`);
				const tip = info.valid?.tip;
				if (info.note) {
					this.showTip(r, c, info.note);
				} else if (tip) {
					this.showTip(r, c, [tip.title, tip.text].filter(Boolean).join('\n'));
				} else if (info.kept && info.text.startsWith('=')) {
					this.showTip(r, c, t('sheet.keptFormula'));
				}
			},
			() => {},
		);
	}
	/** Sum, average and the like of what is selected, in the last line. */
	private loadStats(request: number): void {
		ask<{ n: number; nums: number; sum: number; avg: number; min: number; max: number }>('stats', {
			s: this.id,
			areas: this.ranges,
		}).then(
			stats => {
				if (request !== this.lastRequest) {
					return;
				}
				const written = (value: number) => value.toLocaleString(document.documentElement.lang, { maximumFractionDigits: this.fingers ? 2 : 6 });
				const texts = stats.nums
					? [
							`${t('sheet.average')} ${written(stats.avg)}`,
							`${t('sheet.count')} ${written(stats.n)}`,
							`${t('sheet.min')} ${written(stats.min)}`,
							`${t('sheet.max')} ${written(stats.max)}`,
							`${t('sheet.sum')} ${written(stats.sum)}`,
						]
					: stats.n
						? [`${t('sheet.count')} ${written(stats.n)}`]
						: [];
				if (this.fingers && texts.length) {
					this.showOneStat(texts);
				} else {
					this.summary.replaceChildren(...texts.map(text => el('span', {}, text)));
				}
			},
			() => {},
		);
	}
	/** On a phone there is room for one of them; a tap shows the others. */
	private showOneStat(texts: string[]): void {
		const shown = texts[Math.min(this.shownStat, texts.length - 1)];
		const button = el(
			'button',
			{
				class: 'tool words',
				onclick: () =>
					menu(
						texts.map((text, i) => ({
							text,
							on: text === shown,
							act: () => {
								this.shownStat = i;
								this.showOneStat(texts);
							},
						})),
						button,
						() => this.focus(),
					),
			},
			shown,
		);
		this.summary.replaceChildren(button);
	}
	private shownStat = 4;
	private showTip(r: number, c: number, text: string): void {
		this.hideTip();
		const box = this.boxOf(this.mergeAt(r, c) ?? oneCell(r, c));
		this.tooltip = el('div', { class: 'tip' }, text);
		this.stage.append(this.tooltip);
		const x = (box.x + box.w + ((this.cell(r, c)?.flags ?? 0) & HAS_LIST ? 18 : 0)) * this.zoom + 8;
		this.tooltip.style.left = `${x + this.tooltip.offsetWidth > this.stage.clientWidth - 16 ? Math.max(4, box.x * this.zoom - this.tooltip.offsetWidth - 8) : x}px`;
		this.tooltip.style.top = `${Math.max(4, Math.min(box.y * this.zoom, this.stage.clientHeight - this.tooltip.offsetHeight - 20))}px`;
	}
	private hideTip(): void {
		this.tooltip?.remove();
		this.tooltip = undefined;
	}
	moveActive(rows: number, cols: number, ignoreMerge = false): void {
		let { r, c } = this.active;
		const merged = this.mergeAt(r, c);
		if (merged && !ignoreMerge) {
			if (rows > 0) {
				r = merged.r2;
			}
			if (cols > 0) {
				c = merged.c2;
			}
		}
		r = Math.min(MAX_ROWS - 1, Math.max(0, r + rows));
		c = Math.min(MAX_COLS - 1, Math.max(0, c + cols));
		if (rows) {
			const next = this.rows.shown(r, Math.sign(rows), MAX_ROWS - 1);
			r = next < 0 || next >= MAX_ROWS ? this.active.r : next;
		}
		if (cols) {
			const next = this.cols.shown(c, Math.sign(cols), MAX_COLS - 1);
			c = next < 0 || next >= MAX_COLS ? this.active.c : next;
		}
		this.select(oneCell(r, c));
		this.reveal(this.active.r, this.active.c);
	}
	/** Tab and Enter go through a selection of several cells and stay in it. */
	moveOn(rows: number, cols: number): void {
		const range = this.range;
		if (
			this.ranges.length === 1 &&
			(isOneCell(range) || (this.mergeAt(range.r1, range.c1)?.r2 === range.r2 && this.mergeAt(range.r1, range.c1)?.c2 === range.c2))
		) {
			if (rows && this.tabCol !== undefined) {
				this.active = { r: this.active.r, c: this.tabCol };
				this.tabCol = undefined;
			} else if (cols && this.tabCol === undefined) {
				this.tabCol = this.active.c;
			}
			const startCol = this.tabCol;
			this.moveActive(rows, cols);
			this.tabCol = cols ? startCol : undefined;
			return;
		}
		let { r, c } = this.active;
		if (cols) {
			c += cols;
			if (c > range.c2) {
				c = range.c1;
				r++;
			}
			if (c < range.c1) {
				c = range.c2;
				r--;
			}
			if (r > range.r2) {
				r = range.r1;
			}
			if (r < range.r1) {
				r = range.r2;
			}
		} else {
			r += rows;
			if (r > range.r2) {
				r = range.r1;
				c++;
			}
			if (r < range.r1) {
				r = range.r2;
				c--;
			}
			if (c > range.c2) {
				c = range.c1;
			}
			if (c < range.c1) {
				c = range.c2;
			}
		}
		this.active = { r, c };
		this.afterSelection(false);
		this.reveal(r, c);
		this.painter.draw();
	}
	tabCol?: number;
	async goTo(text: string): Promise<void> {
		let target = this.parseArea(text);
		this.editor.cellField.focus();
		if (!target) {
			const named = (await ask<{ name: string; s: number; area: Area }[]>('names')).find(
				item => item.name.toLowerCase() === text.trim().toLowerCase(),
			);
			target = named && { s: named.s, area: named.area };
		}
		if (!target) {
			this.afterSelection(false);
			return;
		}
		if (target.s !== this.id) {
			await this.show(target.s);
		}
		this.select(target.area);
		this.reveal(target.area.r1, target.area.c1);
	}
	get activeLook(): Look {
		return this.looks[this.cell(this.active.r, this.active.c)?.lookIndex ?? 0] ?? PLAIN_LOOK;
	}

	// --- edits ---
	areas(): Area[] {
		return this.ranges.map(area => ({ ...area }));
	}
	async selectRegion(): Promise<void> {
		const found = await ask<{ area: Area }>('region', { s: this.id, ...this.active });
		const range = this.range;
		const region = found.area;
		this.select(
			isOneCell(region) || (range.r1 === region.r1 && range.r2 === region.r2 && range.c1 === region.c1 && range.c2 === region.c2)
				? { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }
				: region,
			this.active,
		);
	}
	private bars(): void {
		for (const field of [this.editor.cellField, this.editor.formulaField]) {
			field.addEventListener('input', () => tell('writing'));
		}
		focusOnEntry(() => this.editor.cellField.focus({ preventScroll: true }));
	}
}
