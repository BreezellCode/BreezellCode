import type { Node } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import type { Facts } from '../word/docx';
import { formatNumber, Looks } from '../word/looks';
import { Block, Laid, paginate } from '../word/paginate';
import { Section, sectionsOf } from '../word/section';
import { Brush, PT } from './brush';
import { nearOf } from './near';
import { BlockReader, Leaf, Traits } from './pages-blocks';
import { cutRow } from './pages-cells';
import { Break, Folds } from './pages-folds';
import { FEW, Measurer } from './pages-measure';
import { PageParts } from './pages-parts';
import { placeBlocks } from './pages-place';
import { Sheets } from './pages-sheet';
import { DrawnText, snap, truncate } from './pages-text';

/** Room between two pages, and around them, in pixels. */
const GAP = 14;
const EDGE = 14;
/** A long document is measured first where the window is, then in pieces of this many blocks. */
const LONG = 250;
const FIRST_PIECE = 200;
const PIECE = 400;
/** How far above and below the window pages are drawn, in pixels. */
const MARGIN = 500;

/** What the pages need of the document's page. */
export interface Host {
	main: EditorView;
	brush: Brush;
	looks: Looks;
	facts: Facts;
	scroller: HTMLElement;
	paper: HTMLElement;
	zoom: number;
	/** Bytes of pictures in what is only looked at. */ fillStill(box: HTMLElement): void;
	notes: Map<string, string>;
	name: string;
	/** After the pages have changed. */ pagesChanged(): void;
	/** Everything anew: what stands beside the text depends on the paper. */ redraw(): void;
}
/** Where a block is on the paper, how high it is there, and the breaks in it. */
export interface Placement {
	top: number;
	height: number;
	splits: Break[];
}

/**
 * The pages of a document. The text is one editor from top to bottom; between the pages it only leaves room, and the
 * paper, headers, footers and notes are drawn behind and before it, for the pages near the window. Every block is
 * measured once and again when it changes; where pages break is worked out from these numbers for the whole
 * document, and only what comes out differently is touched.
 */
export class Pages {
	leaves: Leaf[] = [];
	blocks: Block[] = [];
	placements: Placement[] = [];
	laid: Laid = { pages: [], slices: [], at: [] };
	/** Where each page begins on the paper, and its first slice. */ tops: number[] = [];
	firstSlices: number[] = [];
	sections: Section[] = [];
	endnotes: string[] = [];
	width = 0;
	height = 0;
	/** The header, footer or note that is being written, with its page: the one drawn here only keeps its place. */ hiddenPart = '';
	readonly text: DrawnText;
	readonly measurer: Measurer;
	readonly folds: Folds;
	readonly sheets: Sheets;
	readonly parts: PageParts;
	private readonly reader: BlockReader;
	private frame = 0;
	/** Some blocks are not measured yet. */ private hasUnmeasured = false;
	/** What is known about blocks that did not change is new. */ private isStale = false;
	/** The document that `laid` belongs to. */ private laidDoc?: Node;
	constructor(readonly host: Host) {
		this.text = new DrawnText(host);
		this.measurer = new Measurer(host, this.text, leaf => this.widthOf(leaf));
		this.reader = new BlockReader(host);
		this.folds = new Folds(this);
		this.sheets = new Sheets(this);
		this.parts = new PageParts(host);
	}
	/** Everything is measured anew: other fonts, other styles. */
	forget(): void {
		this.reader.forget();
		this.measurer.forget();
		this.parts.forget();
		this.isStale = true;
		this.sheets.clear();
	}
	/** Works the pages out again before the next picture is shown. */
	runSoon(): void {
		if (!this.frame) {
			this.nextFrame(() => this.run());
		}
	}
	private nextFrame(act: () => void): void {
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			act();
		});
	}
	destroy(): void {
		cancelAnimationFrame(this.frame);
		this.frame = 0;
		this.sheets.stop();
		this.parts.stop();
	}

	// --- working it out ---
	run(): void {
		const { main: view } = this.host;
		if (view.composing || view.isDestroyed) {
			return;
		}
		const { doc } = view.state;
		const { leaves: leavesBefore, sections: sectionsBefore } = this;
		this.readSections(doc);
		const leaves = (this.leaves = this.reader.leavesOf(doc));
		let toMeasure = leaves.filter(leaf => !this.measurer.isMeasured(leaf));
		this.setWidths();
		if (toMeasure.length > LONG) {
			const [first, last] = this.blocksNearWindow();
			const nearWindow = toMeasure.filter(leaf => leaf.index >= first && leaf.index <= last && !leaf.box.up).slice(0, FIRST_PIECE);
			this.hasUnmeasured = true;
			toMeasure = nearWindow.length ? nearWindow : toMeasure.slice(0, FIRST_PIECE);
		}
		const hasLostHeights = this.measurer.measure(toMeasure);
		if (
			!this.hasUnmeasured &&
			!this.isStale &&
			leavesBefore.length === leaves.length &&
			this.sections.every((section, index) => section === sectionsBefore[index]) &&
			toMeasure.length < FEW &&
			!leaves.some((leaf, index) => this.isOther(leavesBefore[index], leaf))
		) {
			this.laidDoc = doc;
			if (hasLostHeights) {
				this.placements = placeBlocks(this);
			}
			this.draw();
			this.host.pagesChanged();
			return;
		}
		this.isStale = this.hasUnmeasured;
		this.measureBesideFloats();
		this.breakPages();
		this.placements = placeBlocks(this);
		this.draw();
		if (this.hasUnmeasured && !this.frame) {
			this.nextFrame(() => this.measurePiece());
		}
		this.host.pagesChanged();
	}
	/** Measures the rest of a long document piece by piece, then works its pages out once. */
	private measurePiece(): void {
		const { main: view } = this.host;
		if (view.isDestroyed) {
			return;
		}
		if (view.composing || (this.leaves.length && view.state.doc !== this.laidDoc)) {
			this.run();
			return;
		}
		const toMeasure: Leaf[] = [];
		for (const leaf of this.leaves) {
			if (!this.measurer.sizeOf(leaf.node)) {
				toMeasure.push(leaf);
				if (toMeasure.length >= PIECE) {
					break;
				}
			}
		}
		this.measurer.measure(toMeasure);
		if (toMeasure.length >= PIECE) {
			this.nextFrame(() => this.measurePiece());
			return;
		}
		this.hasUnmeasured = false;
		this.run();
	}
	/** Reads the sections with their headers and notes; the paper is as wide as the widest page. */
	private readSections(doc: Node): void {
		const { host, sections: sectionsBefore } = this;
		const spans = sectionsOf(doc);
		this.sections = spans.map(span => span.at);
		this.parts.read(doc, spans);
		const width = Math.max(...this.sections.map(section => section.paper.w)) * PT;
		if (width !== this.width || sectionsBefore[0] !== this.sections[0]) {
			this.width = width;
			if (sectionsBefore.length && host.brush.lay(this.sections[0].paper)) {
				requestAnimationFrame(() => host.redraw());
			}
			this.text.quiet(() => {
				host.paper.style.width = `${width}px`;
				for (const [name, value] of Object.entries(this.vars(0, 0))) {
					host.main.dom.style.setProperty(name, value);
				}
			});
		}
	}
	/** The page's measures as the text needs them: for its margins, and for what is placed on the paper. */
	vars(sectionIndex: number, columnIndex: number): Record<string, string> {
		const { cols: columns, paper } = this.sections[sectionIndex];
		const sheetLeft = (this.width - paper.w * PT) / 2;
		const pixels = (value: number) => `${truncate(value)}px`;
		const paperVars = {
			'--gw': pixels(paper.w * PT),
			'--gh': pixels(paper.h * PT),
			'--gl': pixels(paper.left * PT),
			'--gr': pixels(paper.right * PT),
			'--gt': pixels(paper.top * PT),
			'--gb': pixels(paper.bottom * PT),
		};
		if (columns.length > 1) {
			const left = columns.slice(0, columnIndex).reduce((sum, column) => sum + column.w + column.gap, paper.left);
			return {
				'--ml': pixels(sheetLeft + left * PT),
				'--mr': pixels(this.width - sheetLeft - (left + columns[columnIndex].w) * PT),
				'--sl': '0px',
				'--sr': '0px',
				...paperVars,
			};
		}
		return {
			'--ml': '0px',
			'--mr': '0px',
			'--sl': pixels(sheetLeft + paper.left * PT),
			'--sr': pixels(sheetLeft + paper.right * PT),
			...paperVars,
		};
	}
	/** The room a block has, in pixels. */
	private widthOf(leaf: Leaf): number {
		return this.sections[leaf.section].cols[0].w * PT;
	}
	/** Blocks in columns or on another paper have margins of their own, before they are measured. */
	private setWidths(): void {
		const { leaves, sections, text } = this;
		if (sections.length < 2 && sections[0].cols.length < 2) {
			return;
		}
		const plainVars = JSON.stringify(this.vars(0, 0));
		const varsOfSections = sections.map((_, index) => this.vars(index, 0));
		text.quiet(() =>
			leaves.forEach(leaf => {
				const vars = varsOfSections[leaf.section];
				if (JSON.stringify(vars) !== plainVars || sections[leaf.section].cols.length > 1) {
					const element = text.element(leaf);
					if (!element.style.getPropertyValue('--ml')) {
						for (const [name, value] of Object.entries(vars)) {
							element.style.setProperty(name, value);
						}
					}
				}
			}),
		);
	}
	/** Blocks that are on the screen before anything is known about them. */
	private blocksNearWindow(): [number, number] {
		const blocks = this.host.main.dom.children;
		const rollRect = this.host.scroller.getBoundingClientRect();
		let low = 0;
		let high = blocks.length - 1;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (blocks[middle].getBoundingClientRect().bottom < rollRect.top) {
				low = middle + 1;
			} else {
				high = middle;
			}
		}
		return [Math.max(0, low - 30), low + 120];
	}
	/** Whether a block takes part in the pages in another way than the one that was at its place. */
	private isOther(before: Leaf, after: Leaf): boolean {
		if (before.node === after.node) {
			return false;
		}
		const { measurer } = this;
		const sizeBefore = measurer.sizeOf(before.node);
		const sizeAfter = measurer.sizeOf(after.node);
		const describe = (traits: Traits) =>
			[
				traits.endsSection,
				traits.breakAfter,
				traits.hasBreak,
				traits.footnotes,
				traits.endnotes,
				traits.hasFloats,
				traits.headRows,
			].join('|');
		// which cell of a row is how long counts only when a page may cut the row
		const hasOtherCells = (index: number) => {
			const rowBefore = before.node.child(index);
			return rowBefore !== after.node.child(index) && measurer.hasCells(rowBefore);
		};
		return (
			before.node.type !== after.node.type ||
			before.node.attrs.ppr !== after.node.attrs.ppr ||
			!sizeBefore ||
			!sizeAfter ||
			sizeBefore.key !== sizeAfter.key ||
			Math.abs(sizeBefore.height - sizeAfter.height) > 0.01 ||
			sizeAfter.reach > 0 ||
			describe(before.traits) !== describe(after.traits) ||
			!!sizeAfter.rows?.some(
				(row, index) =>
					row.high !== sizeBefore.rows![index]?.high ||
					hasOtherCells(index) ||
					String(row.notes) !== String(sizeBefore.rows![index].notes),
			)
		);
	}
	/** Text beside a picture of an earlier paragraph has other lines, so it is measured again. */
	private measureBesideFloats(): void {
		const { measurer, text } = this;
		let floatLeft = 0;
		for (const leaf of this.leaves) {
			const size = measurer.sizeOf(leaf.node);
			if (!size) {
				floatLeft = 0;
				continue;
			}
			const widthKey = `${this.widthOf(leaf)}`;
			const key = floatLeft > 1 && !leaf.traits.hasFloats ? `${widthKey}~${Math.round(floatLeft)}` : widthKey;
			const element = floatLeft > 1 || size.key.includes('~') ? text.element(leaf) : undefined;
			if (size.key !== key) {
				text.quiet(() => element!.classList.toggle('flow', floatLeft > 1));
				measurer.measure([leaf], new Map([[leaf, key.slice(widthKey.length)]]));
			}
			const current = measurer.sizeOf(leaf.node)!;
			const height = current.height + (leaf.traits.look ? (leaf.traits.look.before ?? 0) + (leaf.traits.look.after ?? 0) : 0) * PT;
			floatLeft = Math.max(floatLeft - height, current.reach > current.height ? current.reach - height : 0);
		}
	}
	/** Works out where the pages break and where each of them is. */
	private breakPages(): void {
		const { leaves, measurer, parts, sections } = this;
		this.laidDoc = this.host.main.state.doc;
		this.endnotes = leaves.flatMap(leaf => leaf.traits.endnotes ?? []);
		this.blocks = leaves.map(leaf => this.blockOf(leaf));
		parts.measureRule();
		this.blocks.push(...this.endnoteBlocks());
		const noteWidth = sections[0].room * PT;
		this.laid = paginate(
			this.blocks,
			sections,
			{
				edges: (sectionIndex, isFirst, pageNumber) => parts.edges(sectionIndex, isFirst, pageNumber),
				note: id => parts.noteHeight('footnote', id, noteWidth),
				rule: parts.ruleHeight,
				cut: (block, row, room, from) => (leaves[block] ? cutRow(measurer.withCells(leaves[block], row), room, from) : undefined),
			},
			PT,
		);
		this.tops = [];
		let top = EDGE;
		for (const page of this.laid.pages) {
			this.tops.push(top);
			top += Math.round(sections[page.section].paper.h * PT) + GAP;
		}
		this.height = top - GAP + EDGE;
		this.firstSlices = [];
		this.laid.slices.forEach((slice, index) => {
			this.firstSlices[slice.page] ??= index;
		});
	}
	private blockOf(leaf: Leaf): Block {
		const { brush, looks } = this.host;
		const size = this.measurer.sizeOf(leaf.node);
		const look = leaf.traits.look;
		const spacing = look && nearOf(leaf.parent, leaf.index, look, looks);
		const block: Block = {
			section: leaf.section,
			high: size?.height ?? (look ? brush.guess(leaf.node) : leaf.node.childCount * 24),
			before: snap((spacing ? spacing.before : (look?.before ?? 0)) * PT),
			after: truncate((spacing ? spacing.after : (look?.after ?? 0)) * PT),
		};
		if (!size) {
			return block;
		}
		if (look) {
			block.stay = look.stay;
			block.whole = look.whole;
			block.loose = look.widow === false;
			block.newPage = look.newPage;
			block.then = leaf.traits.breakAfter;
			block.broken = leaf.traits.hasBreak;
			block.lines = () => this.measurer.linesOf(leaf);
			if (size.reach > size.height) {
				block.reach = size.reach;
			}
		} else if (size.rows && this.sections[leaf.section].cols.length < 2) {
			block.rows = size.rows;
			block.heads = leaf.traits.headRows;
			if (size.edge) {
				block.after = size.edge;
				block.high -= size.edge;
			}
		}
		if (leaf.traits.footnotes) {
			block.notes = leaf.traits.footnotes;
		}
		return block;
	}
	/** Endnotes come after the text, below a line. */
	private endnoteBlocks(): Block[] {
		const { endnotes, parts, sections } = this;
		if (!endnotes.length) {
			return [];
		}
		const section = sections.length - 1;
		const width = sections[section].cols[0].w * PT;
		return [
			{ section, high: parts.ruleHeight, before: 0, after: 0, stay: true },
			...endnotes.map(id => ({
				section,
				high: parts.noteHeight('endnote', id, width),
				before: 0,
				after: 0,
			})),
		];
	}

	// --- what is near the window ---
	draw(): void {
		if (!this.tops.length) {
			return;
		}
		const [first, last] = this.pagesNearWindow();
		this.folds.resolve(first, last);
		this.sheets.draw(first, last);
	}
	/** The pages on the screen and next to it. */
	private pagesNearWindow(): [number, number] {
		const { tops } = this;
		const { scroller: roll, zoom } = this.host;
		const top = roll.scrollTop / zoom - MARGIN;
		const bottom = (roll.scrollTop + roll.clientHeight) / zoom + MARGIN;
		let first = 0;
		while (first < tops.length - 1 && tops[first + 1] < top) {
			first++;
		}
		let last = first;
		while (last < tops.length - 1 && tops[last + 1] < bottom) {
			last++;
		}
		return [first, last];
	}
	/** The text of fields on this page. */
	fieldValues(pageIndex: number): (code: string) => string | undefined {
		const { host, laid, sections } = this;
		const page = laid.pages[pageIndex];
		const sectionPages = laid.pages.filter(other => other.section === page.section).length;
		return code =>
			host.brush.field(code, {
				page: formatNumber(page.no, sections[page.section].format),
				pages: String(laid.pages.length),
				sectionPages: String(sectionPages),
				title: host.facts.title,
				author: host.facts.author,
				file: host.name,
			});
	}

	// --- questions ---
	/** The page at a place in the text. */
	pageAt(pos: number): number {
		let low = 0;
		let high = this.leaves.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if (this.leaves[middle].pos <= pos) {
				low = middle;
			} else {
				high = middle - 1;
			}
		}
		const place = this.laid.at[low];
		if (!place) {
			return 0;
		}
		if (!this.placements[low]?.splits.length) {
			return place.page;
		}
		try {
			const caretTop = this.host.main.coordsAtPos(pos).top;
			const paperRect = this.host.paper.getBoundingClientRect();
			return this.pageOf((caretTop - paperRect.top) / this.host.zoom);
		} catch {
			return place.page;
		}
	}
	/** The page at a height of the paper. */
	pageOf(height: number): number {
		let pageIndex = 0;
		while (pageIndex < this.tops.length - 1 && this.tops[pageIndex + 1] <= height + 1) {
			pageIndex++;
		}
		return pageIndex;
	}
	get pageCount(): number {
		return this.laid.pages.length;
	}
	get isReady(): boolean {
		return !this.hasUnmeasured && !this.frame;
	}
	sheetOf(pageIndex: number): { x: number; y: number; w: number; h: number } {
		const { paper } = this.sections[this.laid.pages[pageIndex].section];
		return {
			x: (this.width - paper.w * PT) / 2,
			y: this.tops[pageIndex],
			w: paper.w * PT,
			h: paper.h * PT,
		};
	}
}
