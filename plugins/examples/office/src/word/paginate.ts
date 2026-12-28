import type { Section } from './section';

/**
 * Where pages and columns break. It knows nothing of the screen: heights come from whoever measured them, and
 * lines are asked for only where a paragraph does not fit. Lengths are in one unit, whatever that is.
 */
export interface Block {
	section: number;
	/** Its height without the space above and below it. */ high: number;
	before: number;
	after: number;
	/** Stays on the page of the next one; in one piece; may leave single lines alone; begins a page. */ stay?: boolean;
	whole?: boolean;
	loose?: boolean;
	newPage?: boolean;
	/** What must begin after it. */ then?: 'page' | 'column';
	/** Where its lines end, from its top; without lines it is never cut. */ lines?: () => Line[];
	/** A line in it has to begin a page or column. */ broken?: boolean;
	rows?: Row[];
	/** Rows at the top that are shown again on each page. */ heads?: number;
	/** Footnotes in it. */ notes?: string[];
	/** How far down things beside the text reach. */ reach?: number;
}
export interface Line {
	end: number;
	cut?: 'page' | 'column';
	notes?: string[];
}
export interface Row {
	high: number;
	whole?: boolean;
	stay?: boolean;
	notes?: string[];
}
/** A row cut in two: how far down each cell was shown, and how high the rest of the row is. */
export interface Cut {
	cells: number[];
	rest: number;
	took: number;
}
/** A stretch of the text in one column of one page. */
export interface Slice {
	page: number;
	col: number;
	/** Its place on the page. */ x: number;
	y: number;
	w: number;
	/** What it begins with; `at` is the line or row in it. */ block: number;
	at: number;
	cut?: Cut;
	/** Rows shown again above it, and their height. */ heads: number;
	headHigh: number;
	/** How much of the column is used. */ high: number;
}
export interface PageOut {
	section: number;
	/** The number it shows. */ no: number;
	/** The first of its section. */ first: boolean;
	notes: string[];
	top: number;
	bottom: number;
	/** An empty one before a section that begins on an odd or even page. */ blank?: boolean;
}
export interface Laid {
	pages: PageOut[];
	slices: Slice[];
	/** Where each block's own part begins, and the space above it that is left there. */ at: {
		page: number;
		x: number;
		y: number;
		gap: number;
	}[];
}
export interface Measures {
	/** The body of a page, between its header and footer. */ edges(
		section: number,
		first: boolean,
		no: number,
	): { top: number; bottom: number };
	note(id: string): number;
	/** Room for the line above footnotes. */ rule: number;
	/** Cuts a row so that no more than `room` of it is shown; `from` is where it was cut before. */ cut(
		block: number,
		row: number,
		room: number,
		from?: Cut,
	): Cut | undefined;
}
const TOLERANCE = 0.05;

/** Everything that changes on the way, so that a try can be taken back. */
interface State {
	/** The block that comes next, the line or row in it, and how that row was cut. */ block: number;
	part: number;
	cut?: Cut;
	page: number;
	col: number;
	/** How much of the column is taken. */ used: number;
	section: number;
	/** Where the part of the page that this section has begins, and how far its longest column goes. */ top: number;
	longest: number;
	/** Nothing is in the column yet. */ isEmpty: boolean;
	/** The column was asked for, so the space above its first paragraph stays. */ isAsked: boolean;
	/** What the footnotes of the page take. */ noted: number;
}
interface Snapshot {
	state: State;
	slices: number;
	pages: number;
	notes?: string[];
}
/** Where a block, or what is left of it, comes to stand. */
interface Spot {
	block: Block;
	isBegin: boolean;
	/** The space above it. */ gap: number;
	/** The height that is left for it. */ room: number;
}

export const paginate = (blocks: Block[], sections: Section[], measures: Measures, scale = 1): Laid =>
	new Paginator(blocks, sections, measures, scale).run();

class Paginator {
	private readonly result: Laid = { pages: [], slices: [], at: [] };
	private state: State = {
		block: 0,
		part: 0,
		page: -1,
		col: 0,
		used: 0,
		section: -1,
		top: 0,
		longest: 0,
		isEmpty: true,
		isAsked: true,
		noted: 0,
	};
	/** How the page was before each block, to go back there. */
	private readonly beforeBlock: { used: number; notes: number; noted: number }[] = [];
	/** Before the first column of the section on this page. */
	private columnsStart = this.snapshot();
	private heightLimit = Infinity;

	constructor(
		private readonly blocks: Block[],
		private readonly sections: Section[],
		private readonly measures: Measures,
		private readonly scale: number,
	) {}

	run(): Laid {
		const { blocks } = this;
		if (!blocks.length) {
			this.beginPage(0);
		}
		for (let guard = blocks.length * 50 + 100000; this.state.block < blocks.length && guard > 0; guard--) {
			this.placeBlock();
		}
		this.endColumn();
		this.alignPage();
		return this.result;
	}

	private snapshot(): Snapshot {
		const { state, result } = this;
		return {
			state: { ...state },
			slices: result.slices.length,
			pages: result.pages.length,
			notes: result.pages[state.page]?.notes.slice(),
		};
	}
	private restore(saved: Snapshot): void {
		const { result } = this;
		this.state = { ...saved.state };
		result.slices.length = saved.slices;
		result.pages.length = saved.pages;
		if (saved.notes) {
			result.pages[this.state.page].notes = saved.notes;
		}
	}

	private currentPage(): PageOut {
		return this.result.pages[this.state.page];
	}
	private currentSlice(): Slice {
		return this.result.slices[this.result.slices.length - 1];
	}
	private columnHeight(): number {
		return Math.min(this.heightLimit, this.currentPage().bottom - this.state.top - this.state.noted);
	}
	private columnCount(): number {
		return this.sections[this.state.section].cols.length;
	}

	private beginPage(sectionIndex: number): void {
		const { state } = this;
		const { pages } = this.result;
		const lastPage = pages[pages.length - 1];
		const section = this.sections[sectionIndex];
		const isNewSection = sectionIndex !== state.section;
		const isFirst = isNewSection || !lastPage;
		let number = (isNewSection && section.start !== undefined) || !lastPage ? (section.start ?? 1) : lastPage.no + 1;
		if (
			isFirst &&
			lastPage &&
			(section.type === 'oddPage' || section.type === 'evenPage') &&
			(number % 2 === 1) !== (section.type === 'oddPage')
		) {
			if (section.start === undefined) {
				number++;
			}
			pages.push({ section: state.section, no: number - 1, first: false, notes: [], top: 0, bottom: 0, blank: true });
		}
		const edges = this.measures.edges(sectionIndex, isFirst, number);
		pages.push({ section: sectionIndex, no: number, first: isFirst, notes: [], ...edges });
		state.page = pages.length - 1;
		state.section = sectionIndex;
		state.top = edges.top;
		state.longest = 0;
		state.noted = 0;
		this.beginColumn(0);
		this.columnsStart = this.snapshot();
	}
	/** The content of a page moves down when its section wants it in the middle or at the bottom. */
	private alignPage(): void {
		const { slices, at } = this.result;
		const page = this.currentPage();
		const alignment = page && this.sections[page.section].middle;
		if (!alignment) {
			return;
		}
		const pageSlices = slices.filter(slice => slice.page === this.state.page);
		const freeHeight = this.columnHeight() - Math.max(...pageSlices.map(slice => slice.high));
		if (freeHeight > 0) {
			const shift = alignment === 'center' ? freeHeight / 2 : freeHeight;
			pageSlices.forEach(slice => {
				slice.y += shift;
			});
			for (let index = at.length - 1; index >= 0 && at[index].page === this.state.page; index--) {
				at[index].y += shift;
			}
		}
	}

	private beginColumn(col: number): void {
		const { state, scale } = this;
		const section = this.sections[state.section];
		const columns = section.cols;
		const x = (section.paper.left + columns.slice(0, col).reduce((sum, column) => sum + column.w + column.gap, 0)) * scale;
		state.col = col;
		state.used = 0;
		state.isEmpty = true;
		const slice: Slice = {
			page: state.page,
			col,
			x,
			y: state.top,
			w: columns[col].w * scale,
			block: state.block,
			at: state.part,
			cut: state.cut,
			heads: 0,
			headHigh: 0,
			high: 0,
		};
		this.result.slices.push(slice);
		const block = this.blocks[state.block];
		if (block?.rows && block.heads && (state.part >= block.heads || state.cut)) {
			const headHigh = block.rows.slice(0, block.heads).reduce((sum, row) => sum + row.high, 0);
			if (headHigh < this.columnHeight() / 2) {
				slice.heads = block.heads;
				slice.headHigh = headHigh;
				state.used = headHigh;
			}
		}
	}
	private endColumn(): void {
		const { state } = this;
		this.currentSlice().high = state.used;
		state.longest = Math.max(state.longest, state.used);
	}
	private breakColumn(isAsked: boolean, wholePage = false): void {
		const { state } = this;
		this.endColumn();
		state.isAsked = isAsked;
		if (!wholePage && state.col < this.columnCount() - 1) {
			this.beginColumn(state.col + 1);
		} else {
			this.alignPage();
			this.beginPage(state.section);
		}
		state.isAsked = isAsked;
	}

	private enterSection(sectionIndex: number): void {
		const section = this.sections[sectionIndex];
		const oldSection = this.sections[this.state.section];
		if (!oldSection) {
			this.beginPage(sectionIndex);
			return;
		}
		const samePaper = section.paper.w === oldSection.paper.w && section.paper.h === oldSection.paper.h;
		if (section.type === 'nextColumn' && samePaper && this.state.col < oldSection.cols.length - 1) {
			this.endColumn();
			this.state.section = sectionIndex;
			this.beginColumn(this.state.col + 1);
			return;
		}
		if (section.type === 'continuous' && samePaper) {
			this.continuePage(sectionIndex);
			return;
		}
		this.endColumn();
		this.alignPage();
		this.beginPage(sectionIndex);
		this.state.isAsked = true;
	}
	/** Begins a section under the one before it, if there is room. */
	private continuePage(sectionIndex: number): void {
		const usedHeight = this.balanceColumns(this.state.block);
		const { state } = this;
		const top = state.top + usedHeight;
		if (this.currentPage().bottom - state.noted - top < 24 * this.scale) {
			this.alignPage();
			this.beginPage(sectionIndex);
			return;
		}
		state.section = sectionIndex;
		state.top = top;
		state.longest = 0;
		this.beginColumn(0);
		state.isAsked = false;
		state.isEmpty = usedHeight === 0;
		this.columnsStart = this.snapshot();
	}
	/** Ends a section that goes on without a new page: its columns become equally long. Returns how far they go. */
	private balanceColumns(endBlock: number): number {
		this.endColumn();
		const columnCount = this.columnCount();
		const start = this.columnsStart;
		if (columnCount > 1 && start.state.section === this.state.section && start.state.page === this.state.page) {
			const { slices } = this.result;
			const usedHeight = slices
				.filter(slice => slice.page === this.state.page && slices.indexOf(slice) >= start.slices - 1)
				.reduce((sum, slice) => sum + slice.high, 0);
			let low = (usedHeight / columnCount) * 0.9;
			let high = this.columnHeight();
			let isBalanced = false;
			for (let round = 0; round < 12 && high - low > 1; round++) {
				const height = (low + high) / 2;
				if (this.fillColumns(start, endBlock, height)) {
					high = height;
					isBalanced = true;
				} else {
					low = height;
				}
			}
			if (!isBalanced || !this.fillColumns(start, endBlock, high)) {
				this.restore(start);
				while (this.state.block < endBlock) {
					this.placeBlock();
				}
				this.endColumn();
			}
			this.columnsStart = start;
		}
		return this.state.longest;
	}
	/** Sets the columns anew with this height; whether everything up to the block has room in them. */
	private fillColumns(start: Snapshot, endBlock: number, height: number): boolean {
		this.restore(start);
		this.heightLimit = height;
		const { page } = this.state;
		while (this.state.block < endBlock && this.state.page === page && this.result.pages.length === start.pages) {
			this.placeBlock();
		}
		this.heightLimit = Infinity;
		if (this.state.page !== page || this.state.block < endBlock) {
			return false;
		}
		this.endColumn();
		return true;
	}

	/** What these footnotes would take on this page, without those that are on it already. */
	private noteHeight(ids: string[] | undefined): number {
		if (!ids?.length) {
			return 0;
		}
		const { measures } = this;
		const shown = this.currentPage().notes;
		const added = ids.filter(id => !shown.includes(id));
		return added.length ? added.reduce((sum, id) => sum + measures.note(id), shown.length ? 0 : measures.rule) : 0;
	}
	private addNotes(ids: string[] | undefined): void {
		if (ids?.length) {
			this.state.noted += this.noteHeight(ids);
			const shown = this.currentPage().notes;
			shown.push(...ids.filter(id => !shown.includes(id)));
		}
	}

	private placeBlock(): void {
		const block = this.blocks[this.state.block];
		if (block.section !== this.state.section) {
			this.enterSection(block.section);
		}
		const { state } = this;
		if (block.newPage && !state.part && !(state.isEmpty && state.col === 0 && state.top === this.currentPage().top)) {
			this.breakColumn(true, true);
		}
		const isBegin = !state.part && !state.cut;
		const gap = isBegin && !(state.isEmpty && !state.isAsked) ? block.before : 0;
		const spot: Spot = { block, isBegin, gap, room: this.columnHeight() - state.used - gap };
		if (isBegin) {
			this.beforeBlock[state.block] = { used: state.used, notes: this.currentPage().notes.length, noted: state.noted };
		}
		if (block.rows) {
			this.placeRows(spot, block.rows);
			return;
		}
		const neededHeight = Math.max(block.high, block.reach ?? 0);
		if (isBegin && !block.broken && neededHeight + this.noteHeight(block.notes) <= spot.room + TOLERANCE) {
			this.placeWhole(spot);
			return;
		}
		const lines = block.lines?.();
		if (lines?.length) {
			this.placeLines(spot, lines);
		} else if (state.isEmpty) {
			this.placeWhole(spot);
		} else {
			this.moveToNextPage();
		}
	}
	private placeWhole(spot: Spot): void {
		const { block } = spot;
		this.addNotes(block.notes);
		this.place(spot, block.high);
		this.finishBlock(block);
	}
	private place({ isBegin, gap }: Spot, height: number): void {
		const { state } = this;
		if (isBegin) {
			this.result.at[state.block] = { page: state.page, x: this.currentSlice().x, y: state.top + state.used + gap, gap };
		}
		state.used += gap + height;
		state.isEmpty = false;
	}
	private finishBlock(block: Block): void {
		const { state, blocks } = this;
		state.used += block.after;
		state.block++;
		state.part = 0;
		state.cut = undefined;
		state.isAsked = false;
		if (block.then && state.block < blocks.length && blocks[state.block].section === state.section) {
			this.breakColumn(true, block.then === 'page');
		}
	}
	/** Goes back to the first of the blocks that must stay with this one, and begins a page there. */
	private moveToNextPage(): void {
		const { state, blocks } = this;
		let index = state.block;
		const first = this.currentSlice();
		const firstMovable = first.at || first.cut ? first.block + 1 : first.block;
		while (index > firstMovable && blocks[index - 1].stay && !blocks[index - 1].then) {
			index--;
		}
		if (index <= firstMovable && !(index === firstMovable && firstMovable > first.block)) {
			index = state.block;
		}
		if (index < state.block) {
			const earlier = this.beforeBlock[index];
			state.used = earlier.used;
			state.noted = earlier.noted;
			this.currentPage().notes.length = earlier.notes;
			state.block = index;
			state.part = 0;
			state.cut = undefined;
		}
		this.breakColumn(false);
	}
	/** Goes on in the next column; a block of which nothing is placed takes those along that must stay with it. */
	private moveOn(hasBegun: boolean): void {
		if (hasBegun) {
			this.breakColumn(false);
		} else {
			this.moveToNextPage();
		}
	}

	private placeLines(spot: Spot, lines: Line[]): void {
		const { state } = this;
		const { block } = spot;
		const firstLine = state.part;
		const shownHeight = firstLine ? lines[firstLine - 1].end : 0;
		let endLine = this.lastLineWithRoom(spot, lines, firstLine, shownHeight);
		if (endLine === lines.length) {
			this.addNotes(notesIn(lines, firstLine, endLine));
			this.place(spot, block.high - shownHeight);
			this.finishBlock(block);
			return;
		}
		const isAsked = endLine > firstLine && !!lines[endLine].cut;
		if (!isAsked) {
			endLine = this.withoutLoneLines(spot, lines.length, firstLine, endLine);
		}
		if (endLine <= firstLine) {
			if (!state.isEmpty) {
				this.moveOn(firstLine > 0);
				return;
			}
			endLine = firstLine + 1;
		}
		this.addNotes(notesIn(lines, firstLine, endLine));
		this.place(spot, lines[endLine - 1].end - shownHeight);
		if (endLine === lines.length) {
			this.finishBlock(block);
			return;
		}
		state.part = endLine;
		this.breakColumn(isAsked, isAsked && lines[endLine].cut === 'page');
	}
	/** The line after the last one that still has room here. */
	private lastLineWithRoom({ block, room }: Spot, lines: Line[], firstLine: number, shownHeight: number): number {
		let endLine = firstLine;
		for (; endLine < lines.length; endLine++) {
			if (
				(endLine > firstLine && lines[endLine].cut) ||
				lines[endLine].end - shownHeight + (block.notes ? this.noteHeight(notesIn(lines, firstLine, endLine + 1)) : 0) >
					room + TOLERANCE
			) {
				break;
			}
		}
		return endLine;
	}
	/** Where a paragraph is cut so that no single line of it stands alone; 0 when all of it moves on. */
	private withoutLoneLines({ block, room }: Spot, lineCount: number, firstLine: number, endLine: number): number {
		const reach = block.reach ?? 0;
		if (!firstLine && !this.state.isEmpty && (block.whole || (reach > block.high && reach > room))) {
			return 0;
		}
		if (block.loose) {
			return endLine;
		}
		let line = endLine;
		if (lineCount - endLine === 1) {
			if (endLine - firstLine > (firstLine ? 1 : 2)) {
				line--;
			} else if (!firstLine) {
				line = 0;
			}
		}
		return !firstLine && line === 1 && lineCount > 1 ? 0 : line;
	}

	private placeRows(spot: Spot, rows: Row[]): void {
		const { state } = this;
		const { block } = spot;
		const headCount = block.heads ?? 0;
		const firstRow = state.part;
		const { endRow, height } = this.rowsWithRoom(spot, rows, firstRow);
		if (endRow === rows.length) {
			this.addNotes(notesIn(rows, firstRow, endRow));
			this.place(spot, height);
			this.finishBlock(block);
			return;
		}
		const oldCut = endRow === firstRow ? state.cut : undefined;
		const cut =
			rows[endRow].whole && !(state.isEmpty && endRow === firstRow)
				? undefined
				: this.measures.cut(state.block, endRow, spot.room - height, oldCut);
		if (cut && endRow >= headCount) {
			this.addNotes(notesIn(rows, firstRow, endRow + 1));
			this.place(spot, height + cut.took);
			state.part = endRow;
			state.cut = cut;
			this.breakColumn(false);
			return;
		}
		let breakRow = rowToBreakAt(rows, firstRow, endRow, headCount);
		if (breakRow <= firstRow) {
			if (!state.isEmpty) {
				this.moveOn(!spot.isBegin);
				return;
			}
			breakRow = Math.max(firstRow + 1, endRow);
		}
		let shownHeight = 0;
		for (let row = firstRow; row < breakRow; row++) {
			shownHeight += this.rowHeight(rows, row, firstRow);
		}
		this.addNotes(notesIn(rows, firstRow, breakRow));
		this.place(spot, shownHeight);
		if (breakRow >= rows.length) {
			this.finishBlock(block);
			return;
		}
		state.part = breakRow;
		state.cut = undefined;
		this.breakColumn(false);
	}
	private rowsWithRoom({ block, room }: Spot, rows: Row[], firstRow: number): { endRow: number; height: number } {
		let endRow = firstRow;
		let height = 0;
		for (; endRow < rows.length; endRow++) {
			const rowHeight = this.rowHeight(rows, endRow, firstRow);
			if (height + rowHeight + (block.notes ? this.noteHeight(notesIn(rows, firstRow, endRow + 1)) : 0) > room + TOLERANCE) {
				break;
			}
			height += rowHeight;
		}
		return { endRow, height };
	}
	private rowHeight(rows: Row[], row: number, firstRow: number): number {
		const { cut } = this.state;
		return row === firstRow && cut ? cut.rest : rows[row].high;
	}
}
const notesIn = (items: { notes?: string[] }[], from: number, to: number): string[] =>
	items.slice(from, to).flatMap(item => item.notes ?? []);
/** Goes up from the first row without room past those that must stay with the next; never right below the rows that are shown again. */
function rowToBreakAt(rows: Row[], firstRow: number, endRow: number, headCount: number): number {
	let row = endRow;
	while (row > firstRow && rows[row - 1].stay) {
		row--;
	}
	if (row === firstRow) {
		row = endRow;
	}
	return row <= headCount && !firstRow && row < rows.length ? 0 : row;
}
