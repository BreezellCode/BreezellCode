import type { Node } from 'prosemirror-model';
import { resolved } from '../word/fields';
import type { PageOut } from '../word/paginate';
import type { Section } from '../word/section';
import { PT } from './brush';
import { el } from './kit';
import { stillTabs } from './near';
import type { Pages } from './pages';

type MarginKind = 'header' | 'footer';
/** A page as it is drawn: its paper behind the text, and what stands over or beside the text. */
export interface Sheet {
	back: HTMLElement;
	front: HTMLElement;
}
/** Puts an element at a place of the page, in pixels. */
function placed(element: HTMLElement, x: number, y: number, width?: number, height?: number): HTMLElement {
	element.style.cssText = `${element.style.cssText};position:absolute;left:${x}px;top:${y}px${width === undefined ? '' : `;width:${width}px`}${height === undefined ? '' : `;height:${height}px`}`;
	return element;
}
/** Pictures in a header are placed on its page. */
function setEdges(element: HTMLElement, { paper }: Section, kind: string): void {
	for (const [name, value] of Object.entries({
		'--gw': paper.w,
		'--gh': paper.h,
		'--gl': paper.left,
		'--gr': paper.right,
		'--gt': paper.top,
		'--gb': paper.bottom,
	})) {
		element.style.setProperty(name, `${value * PT}px`);
	}
	element.style.setProperty('--py', `${kind === 'header' ? paper.header * PT : paper.h * PT - paper.footer * PT - 16}px`);
}
/** The header, footer or note with this key among what is drawn on a page. */
function partIn(front: HTMLElement, key: string): HTMLElement | undefined {
	const [kind] = key.split(':');
	return (
		front.querySelector<HTMLElement>(
			kind === 'header' || kind === 'footer' ? `:scope > .${kind}` : `[data-note=${JSON.stringify(key)}]`,
		) ?? undefined
	);
}

/** Draws the paper, headers, footers and notes of the pages near the window, behind and before the text. */
export class Sheets {
	private readonly back = el('div', { class: 'back' });
	readonly front = el('div', { class: 'front' });
	private readonly shown = new Map<number, Sheet & { key: string }>();
	private readonly ids = new WeakMap<object, number>();
	private nextId = 1;
	constructor(private readonly pages: Pages) {
		pages.host.paper.prepend(this.back);
		pages.host.paper.append(this.front);
	}
	clear(): void {
		for (const sheet of this.shown.values()) {
			sheet.back.remove();
			sheet.front.remove();
		}
		this.shown.clear();
	}
	stop(): void {
		this.clear();
		this.back.remove();
		this.front.remove();
	}
	/** Draws these pages, and only those that come out differently from what is there. */
	draw(first: number, last: number): void {
		for (const [pageIndex, sheet] of this.shown) {
			if (pageIndex < first || pageIndex > last) {
				sheet.back.remove();
				sheet.front.remove();
				this.shown.delete(pageIndex);
			}
		}
		for (let pageIndex = first; pageIndex <= last; pageIndex++) {
			const key = this.keyOf(pageIndex);
			const previous = this.shown.get(pageIndex);
			if (previous?.key === key) {
				continue;
			}
			previous?.back.remove();
			previous?.front.remove();
			const sheet = { key, ...this.make(pageIndex) };
			this.shown.set(pageIndex, sheet);
			this.back.append(sheet.back);
			this.front.append(sheet.front);
			this.setStillTabs(sheet.front);
			this.pages.host.fillStill(sheet.front);
		}
	}
	setStillTabs(front: HTMLElement): void {
		const { facts, zoom } = this.pages.host;
		for (const still of front.querySelectorAll<HTMLElement>('.still')) {
			stillTabs(still, facts.tab, zoom);
		}
	}

	// --- what a page shows ---
	private idOf(object: object | undefined): number {
		if (!object) {
			return 0;
		}
		let id = this.ids.get(object);
		if (!id) {
			this.ids.set(object, (id = this.nextId++));
		}
		return id;
	}
	/** Everything that a drawn page depends on. */
	private keyOf(pageIndex: number): string {
		const { host, laid, parts, sections, tops, hiddenPart: hide } = this.pages;
		const page = laid.pages[pageIndex];
		return [
			tops[pageIndex],
			this.idOf(sections[page.section]),
			page.no,
			page.first,
			laid.pages.length,
			this.idOf(parts.partOf('header', page.section, page.first, page.no)),
			this.idOf(parts.partOf('footer', page.section, page.first, page.no)),
			page.notes.map(id => `${host.notes.get(`footnote:${id}`)}:${this.idOf(parts.note('footnote', id))}`).join(),
			page.bottom,
			hide.startsWith(`${pageIndex}:`) ? hide : '',
			this.repeatsOn(pageIndex)
				.map(repeat => `${this.idOf(repeat.table)}@${repeat.y}`)
				.join(),
			this.coverOn(pageIndex),
			this.endnotesOn(pageIndex)
				.map(endnote => `${endnote.id}@${endnote.y}`)
				.join(),
		].join('|');
	}
	/** Header rows that a page shows again. */
	private repeatsOn(pageIndex: number): { table: Node; heads: number; x: number; y: number }[] {
		const { firstSlices, laid, leaves } = this.pages;
		const repeats: { table: Node; heads: number; x: number; y: number }[] = [];
		for (let index = firstSlices[pageIndex] ?? 1e9; index < laid.slices.length && laid.slices[index].page === pageIndex; index++) {
			const slice = laid.slices[index];
			const leaf = leaves[slice.block];
			if (slice.heads && leaf) {
				repeats.push({
					table: leaf.node,
					heads: slice.heads,
					x: slice.x,
					y: slice.y,
				});
			}
		}
		return repeats;
	}
	/** Endnotes on a page; the one without an id is the line above them. */
	private endnotesOn(pageIndex: number): { id: string; x: number; y: number }[] {
		const { endnotes, laid, leaves } = this.pages;
		const found: { id: string; x: number; y: number }[] = [];
		if (endnotes.length) {
			['', ...endnotes].forEach((id, index) => {
				const place = laid.at[leaves.length + index];
				if (place?.page === pageIndex) {
					found.push({ id, x: place.x, y: place.y });
				}
			});
		}
		return found;
	}
	/** From where to where this page and the next are covered, because something goes on from one to the other. */
	coverOn(pageIndex: number): string {
		const { firstSlices, laid, leaves, sections } = this.pages;
		const nextSlice = laid.slices[firstSlices[pageIndex + 1] ?? 1e9];
		const leaf = nextSlice && leaves[nextSlice.block];
		if (!leaf || (!nextSlice.at && !nextSlice.cut) || sections[leaf.section].cols.length > 1) {
			return '';
		}
		let coveredFrom = 0;
		for (let index = firstSlices[pageIndex]; index < laid.slices.length && laid.slices[index].page === pageIndex; index++) {
			coveredFrom = Math.max(coveredFrom, laid.slices[index].y + laid.slices[index].high);
		}
		return `${coveredFrom.toFixed(1)},${nextSlice.y.toFixed(1)}`;
	}

	// --- drawing it ---
	/** The paper of a page, and what is drawn over its text. */
	make(pageIndex: number): Sheet {
		const { hiddenPart: hide, laid, sections } = this.pages;
		const page = laid.pages[pageIndex];
		const section = sections[page.section];
		const { x, y, w: width, h: height } = this.pages.sheetOf(pageIndex);
		const back = placed(el('div', { class: `sheet ${page.blank ? 'blank' : ''}` }), x, y, width, height);
		const front = placed(el('div', { class: 'over-sheet', 'data-page': String(pageIndex) }), x, y, width, height);
		if (page.blank) {
			return { back, front };
		}
		if (section.borders) {
			back.append(this.frame(section.borders, width, height));
		}
		if (section.line && section.cols.length > 1) {
			back.append(...linesBetween(section, page));
		}
		const cover = this.coverOn(pageIndex);
		if (cover) {
			front.append(...this.covers(pageIndex, cover, x, width, height));
		}
		for (const kind of ['header', 'footer'] as const) {
			const still = this.margin(pageIndex, kind);
			if (still) {
				front.append(still);
			}
		}
		front.append(...this.repeatedRows(pageIndex, section));
		if (page.notes.length) {
			front.append(this.footnotes(page, section));
		}
		front.append(...this.endnotes(pageIndex, section));
		if (hide.startsWith(`${pageIndex}:`)) {
			partIn(front, hide.slice(hide.indexOf(':') + 1))?.style.setProperty('visibility', 'hidden');
		}
		return { back, front };
	}
	private frame(borders: NonNullable<Section['borders']>, width: number, height: number): HTMLElement {
		const frame = el('div', { class: 'frame' });
		const distanceOf = (line: { space?: number } | undefined) => (line?.space ?? 24) * PT;
		placed(
			frame,
			distanceOf(borders.left),
			distanceOf(borders.top),
			width - distanceOf(borders.left) - distanceOf(borders.right),
			height - distanceOf(borders.top) - distanceOf(borders.bottom),
		);
		for (const [side, line] of Object.entries(borders)) {
			frame.style.setProperty(`border-${side}`, this.pages.host.brush.stroke(line));
		}
		return frame;
	}
	/** Covers the end of a page and the beginning of the next, where a block that goes over both is drawn through. */
	private covers(pageIndex: number, cover: string, x: number, width: number, height: number): HTMLElement[] {
		const { tops, width: deskWidth } = this.pages;
		const [from, to] = cover.split(',').map(Number);
		const nextTop = tops[pageIndex + 1] - tops[pageIndex];
		return [
			placed(el('div', { class: 'cover' }), 0, from, width, height - from),
			placed(el('div', { class: 'cover desk-gap' }), -x, height, deskWidth, nextTop - height),
			placed(el('div', { class: 'cover' }), 0, nextTop, width, to),
		];
	}
	private margin(pageIndex: number, kind: MarginKind): HTMLElement | undefined {
		const { host, laid, parts, sections } = this.pages;
		const page = laid.pages[pageIndex];
		const section = sections[page.section];
		const { paper } = section;
		const part = parts.partOf(kind, page.section, page.first, page.no);
		if (!part) {
			return undefined;
		}
		const valueOf = this.pages.fieldValues(pageIndex);
		const still = host.brush.still((part.content.content as Node[]).map(node => resolved(node, valueOf)));
		still.classList.add(kind);
		placed(still, paper.left * PT, 0, section.room * PT);
		if (kind === 'header') {
			still.style.top = `${paper.header * PT}px`;
		} else {
			still.style.top = '';
			still.style.bottom = `${paper.footer * PT}px`;
		}
		setEdges(still, section, kind);
		return still;
	}
	private repeatedRows(pageIndex: number, section: Section): HTMLElement[] {
		return this.repeatsOn(pageIndex).map(({ table, heads, x, y }) => {
			const headSize = table.content.content.slice(0, heads).reduce((sum, row) => sum + row.nodeSize, 0);
			const headRows = this.pages.host.brush.still([table.copy(table.content.cut(0, headSize))]);
			headRows.classList.add('again');
			return placed(headRows, x, y, section.cols[0].w * PT);
		});
	}
	private footnotes(page: PageOut, section: Section): HTMLElement {
		const { parts, sections } = this.pages;
		const { ruleHeight } = parts;
		const noteWidth = sections[0].room * PT;
		const height = page.notes.reduce((sum, id) => sum + parts.noteHeight('footnote', id, noteWidth), ruleHeight);
		const line = el('div', { class: 'line' });
		line.style.height = `${ruleHeight}px`;
		const area = el('div', { class: 'notes' }, line, ...page.notes.map(id => parts.noteBox('footnote', id)));
		return placed(area, section.paper.left * PT, page.bottom - height, section.room * PT);
	}
	private endnotes(pageIndex: number, section: Section): HTMLElement[] {
		const { parts } = this.pages;
		return this.endnotesOn(pageIndex).map(({ id, x, y }) => {
			const element = id ? parts.noteBox('endnote', id) : el('div', { class: 'line' });
			element.style.height = id ? '' : `${parts.ruleHeight}px`;
			return placed(element, x, y, section.cols[0].w * PT);
		});
	}

	// --- questions ---
	/** Where this header, footer or note is drawn on a page (or, for a note, on any page), if it is near the window. */
	drawn(pageIndex: number, key: string): { n: number; e: HTMLElement } | undefined {
		for (const [shownIndex, sheet] of this.shown) {
			const element = shownIndex === pageIndex || /note/.test(key) ? partIn(sheet.front, key) : undefined;
			if (element) {
				return { n: shownIndex, e: element };
			}
		}
		return undefined;
	}
	/** Pictures in a header or footer that is being written find the paper's edges like those in a drawn one. */
	edge(element: HTMLElement, pageIndex: number, kind: string): void {
		const { laid, sections } = this.pages;
		setEdges(element, sections[laid.pages[pageIndex].section], kind);
	}
	/** What of a page's own things is at this point: its header, its footer or a note; in the empty margin at the top or bottom only the kind. */
	at(pageIndex: number, x: number, y: number): string | undefined {
		const { host, laid, parts, sections } = this.pages;
		const front = this.shown.get(pageIndex)?.front;
		const page = laid.pages[pageIndex];
		if (!front || !sections[page?.section] || page.blank) {
			return undefined;
		}
		for (const element of front.querySelectorAll<HTMLElement>('.header, .footer, .noted')) {
			const rect = element.getBoundingClientRect();
			if (rect.height && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
				return element.dataset.note ?? (element.classList.contains('header') ? 'header' : 'footer');
			}
		}
		const rect = front.getBoundingClientRect();
		const { top, bottom } = parts.edges(page.section, page.first, page.no);
		const height = (y - rect.top) / host.zoom;
		return x < rect.left || x > rect.right ? undefined : height < top ? '+header' : height > bottom ? '+footer' : undefined;
	}
}
/** The lines between the columns of a page. */
function linesBetween({ cols: columns, paper }: Section, page: PageOut): HTMLElement[] {
	let x = paper.left;
	return columns.slice(0, -1).map(column => {
		x += column.w + column.gap / 2;
		const line = placed(el('div', { class: 'between' }), x * PT, page.top, 1, page.bottom - page.top);
		x += column.gap / 2;
		return line;
	});
}
