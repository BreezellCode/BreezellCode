import type { Node } from 'prosemirror-model';
import type { Line, Row } from '../word/paginate';
import { PT } from './brush';
import type { Host } from './pages';
import type { Leaf } from './pages-blocks';
import { readCells, RowSize } from './pages-cells';
import { linesOf } from './pages-lines';
import { setTabs } from './pages-tabs';
import { DrawnText, drawnRowsIn, snap } from './pages-text';

/** What was measured of a block. */
interface Size {
	/** The width it was measured for, and what else it depended on. */ key: string;
	height: number;
	lines?: Line[];
	rows?: Row[];
	/** What a table is higher than its rows. */ edge: number;
	/** How far down things beside the text reach. */ reach: number;
}
/** What was measured of a block before it changed. */
interface Previous {
	size: Size;
	lastLineEnd: number;
	likeness: string;
	cuts: string;
}
/** With fewer blocks than these it is worth looking whether each has really become higher or lower. */
export const FEW = 20;

/** Rows that a tall cell holds together stay on one page if they can, up to this height. */
const MAX_TOGETHER = 500;
const CANNOT_SPLIT = /<w:cantSplit(?!\s+w:val="(?:0|false|off)")/;

const sumOfHeights = (rows: Row[], start = 0): number => rows.reduce((sum, row) => sum + row.high, start);

/** Measures blocks as the browser has laid them out, once and again when they change. */
export class Measurer {
	private sizes = new WeakMap<Node, Size>();
	private rows = new WeakMap<Node, RowSize>();
	/** By the element that shows a block, which stays when the block changes. */
	private readonly previous = new WeakMap<HTMLElement, Previous>();
	constructor(
		private readonly host: Host,
		private readonly text: DrawnText,
		/** The room a block has, in pixels. */ private readonly widthOf: (leaf: Leaf) => number,
	) {}
	/** Everything is measured anew: other fonts, other styles. */
	forget(): void {
		this.sizes = new WeakMap();
		this.rows = new WeakMap();
	}
	sizeOf(node: Node): Size | undefined {
		return this.sizes.get(node);
	}
	/** Whether the block was measured for the width it has now, beside something or not. */
	isMeasured(leaf: Leaf): boolean {
		const key = this.sizes.get(leaf.node)?.key;
		const widthKey = `${this.widthOf(leaf)}`;
		return key === widthKey || !!key?.startsWith(`${widthKey}~`);
	}

	/** True when blocks have lost the height they were given. */
	measure(leaves: Leaf[], keySuffixes?: Map<Leaf, string>): boolean {
		const { text } = this;
		const isFew = leaves.length < FEW;
		const keyOf = (leaf: Leaf) => `${this.widthOf(leaf)}${keySuffixes?.get(leaf) ?? ''}`;
		text.quiet(() =>
			leaves.forEach(leaf => {
				if (leaf.traits.look) {
					this.host.brush.tune(text.element(leaf), leaf.node);
				}
			}),
		);
		if (isFew) {
			this.setTabs(leaves);
			leaves = leaves.filter(leaf => !this.keepsHeight(leaf, text.element(leaf), keyOf(leaf)));
		}
		if (!leaves.length) {
			return false;
		}
		text.setVisibility(
			leaves.map(leaf => text.element(leaf)),
			'visible',
		);
		this.setTabs(leaves);
		const measured = leaves.map(leaf => ({
			element: text.element(leaf),
			leaf,
			key: keyOf(leaf),
		}));
		const folded = measured
			.filter(({ element, leaf }) => leaf.traits.look && element.getElementsByClassName('fold').length)
			.map(({ element }) => element);
		text.quiet(() => {
			measured.forEach(({ element }) => text.free(element));
			folded.forEach(element => element.classList.add('raw'));
		});
		for (const { element, leaf, key } of measured) {
			this.sizes.set(
				leaf.node,
				leaf.node.type.name === 'table' ? this.tableSize(leaf, element, key) : this.paraSize(leaf, element, key),
			);
		}
		text.quiet(() => folded.forEach(element => element.classList.remove('raw')));
		if (isFew) {
			for (const { element, leaf } of measured) {
				this.previous.set(element, {
					size: this.sizes.get(leaf.node)!,
					lastLineEnd: this.footOf(element),
					likeness: this.likeOf(leaf),
					cuts: cutsOf(element),
				});
			}
		}
		text.setVisibility(
			leaves.map(leaf => text.element(leaf)),
			'',
		);
		return true;
	}
	/** Sets the tabs of these blocks. */
	private setTabs(leaves: Leaf[]): void {
		setTabs(
			this.host.main,
			leaves.flatMap(leaf => leaf.traits.tabs.map(offset => leaf.pos + offset)),
			this.host,
		);
	}
	private tableSize(leaf: Leaf, element: HTMLElement, key: string): Size {
		const { zoom } = this.host;
		const height = element.getBoundingClientRect().height / zoom;
		const rows = this.rowsOf(leaf, element, key);
		const drawnRows = [...element.querySelector('table')!.tBodies[0].rows];
		const edge = Math.max(0, height - drawnRows.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0) / zoom);
		return { key, height: sumOfHeights(rows, edge), rows, edge, reach: 0 };
	}
	private paraSize(leaf: Leaf, element: HTMLElement, key: string): Size {
		const { zoom } = this.host;
		const box = element.getBoundingClientRect();
		const above = spaceAbove(leaf, getComputedStyle(element));
		let reach = 0;
		if (leaf.traits.hasFloats) {
			for (const beside of element.querySelectorAll('.beside, .alone')) {
				reach = Math.max(reach, (beside.getBoundingClientRect().bottom - box.top) / zoom - above);
			}
		}
		return { key, height: snap(box.height / zoom - above), edge: 0, reach };
	}

	/** While someone types, most letters change no height. A block keeps its height then, and nothing after it has to be laid out again. */
	private keepsHeight(leaf: Leaf, element: HTMLElement, key: string): boolean {
		const previous = this.previous.get(element);
		if (
			!previous ||
			previous.size.key !== key ||
			previous.likeness !== this.likeOf(leaf) ||
			!element.style.height ||
			leaf.traits.hasFloats ||
			previous.cuts !== cutsOf(element) ||
			previous.cuts.includes('left')
		) {
			return false;
		}
		if (leaf.traits.look) {
			if (Math.abs(this.footOf(element) - previous.lastLineEnd) > 0.3) {
				return false;
			}
			this.sizes.set(leaf.node, {
				key,
				height: previous.size.height,
				edge: 0,
				reach: 0,
			});
			return true;
		}
		const { edge } = previous.size;
		const rows = this.rowsOf(leaf, element, key);
		this.sizes.set(leaf.node, {
			key,
			height: sumOfHeights(rows, edge),
			rows,
			edge,
			reach: 0,
		});
		return true;
	}
	/** What the height of a block depends on besides its text. */
	private likeOf(leaf: Leaf): string {
		return leaf.traits.look
			? `${leaf.node.attrs.ppr}|${this.host.brush.leading(leaf.node).css}`
			: `${leaf.node.childCount}|${leaf.node.attrs.tblpr}|${leaf.node.attrs.grid}`;
	}
	/** Where the last line of a block ends. */
	private footOf(element: HTMLElement): number {
		const range = document.createRange();
		const top = element.getBoundingClientRect().top;
		let lowest = 0;
		range.selectNodeContents(element);
		for (const rect of range.getClientRects()) {
			lowest = Math.max(lowest, rect.bottom - top);
		}
		return lowest / this.host.zoom;
	}

	// --- rows of tables ---
	private rowsOf(leaf: Leaf, element: HTMLElement, key: string): Row[] {
		this.measureRows(leaf, element, `${key}|${leaf.node.attrs.tblpr}|${leaf.node.attrs.grid}`);
		const rows: Row[] = [];
		let rowsLeft = 0;
		let group: number[] = [];
		leaf.node.forEach((row, _offset, index) => {
			const size = this.rows.get(row);
			if (!size) {
				return;
			}
			rows.push(size);
			row.forEach(cell => {
				rowsLeft = Math.max(rowsLeft, cell.attrs.rowspan as number);
			});
			rowsLeft--;
			group.push(index);
			if (rowsLeft <= 0) {
				if (group.length > 1 && group.reduce((sum, index) => sum + rows[index].high, 0) < MAX_TOGETHER) {
					for (const index of group.slice(0, -1)) {
						rows[index] = { ...rows[index], stay: true };
					}
				}
				group = [];
				rowsLeft = 0;
			}
		});
		return rows;
	}
	/** Measures the rows of a table that are new or have another width or look. */
	private measureRows(leaf: Leaf, element: HTMLElement, key: string): void {
		const drawnRows = drawnRowsIn(element);
		const toMeasure: [HTMLTableRowElement, Node][] = [];
		leaf.node.forEach((row, _offset, index) => {
			const known = this.rows.get(row);
			if (drawnRows[index] && (!known || known.key !== key)) {
				toMeasure.push([drawnRows[index], row]);
			}
		});
		const cutRows = toMeasure.filter(([drawnRow]) => drawnRow.classList.contains('cut'));
		if (cutRows.length) {
			this.text.quiet(() => cutRows.forEach(([drawnRow]) => drawnRow.classList.add('raw')));
		}
		for (const [drawnRow, row] of toMeasure) {
			this.rows.set(row, {
				key,
				high: snap(drawnRow.getBoundingClientRect().height / this.host.zoom),
				...this.rowTraits(row),
			});
		}
		if (cutRows.length) {
			this.text.quiet(() => cutRows.forEach(([drawnRow]) => drawnRow.classList.remove('raw')));
		}
	}
	/** What a row says about breaks. */
	private rowTraits(row: Node): Omit<Row, 'high'> {
		const firstPara = row.firstChild?.firstChild;
		const notes: string[] = [];
		let hasTallCell = false;
		row.descendants(node => {
			if (node.attrs.kind === 'footnote') {
				notes.push(node.attrs.title as string);
			}
			return true;
		});
		row.forEach(cell => {
			hasTallCell = hasTallCell || cell.attrs.rowspan > 1;
		});
		return {
			whole: hasTallCell || CANNOT_SPLIT.test(row.attrs.trpr as string),
			stay: firstPara?.type.name === 'para' && !!this.host.looks.para(firstPara.attrs.ppr as string).stay,
			...(notes.length ? { notes } : {}),
		};
	}
	hasCells(row: Node): boolean {
		return !!this.rows.get(row)?.cells;
	}
	/** A row with the lines in its cells, from the row's top. */
	withCells(leaf: Leaf, rowIndex: number): RowSize {
		const { text } = this;
		const row = leaf.node.child(rowIndex);
		const rowSize = this.rows.get(row)!;
		if (!rowSize.cells) {
			const element = text.element(leaf);
			text.setVisibility([element], 'visible');
			const drawnRow = drawnRowsIn(element)[rowIndex];
			text.quiet(() => drawnRow.classList.add('raw'));
			readCells(rowSize, row, drawnRow, this.host.zoom);
			text.quiet(() => {
				drawnRow.classList.remove('raw');
				element.style.contentVisibility = '';
			});
		}
		return rowSize;
	}

	// --- lines of paragraphs ---
	linesOf(leaf: Leaf): Line[] {
		const { text } = this;
		const size = this.sizes.get(leaf.node)!;
		if (size.lines) {
			return size.lines;
		}
		if (leaf.traits.hasEvenLines && !leaf.traits.hasBreak && !leaf.traits.footnotes && !leaf.traits.hasFloats) {
			const lineHeight = this.host.brush.leading(leaf.node).high * PT;
			const lineCount = Math.max(1, Math.round(size.height / lineHeight));
			if (Math.abs(size.height / lineCount - lineHeight) < 0.6) {
				return Array.from({ length: lineCount }, (_, index) => ({
					end: ((index + 1) * size.height) / lineCount,
				}));
			}
		}
		const element = text.element(leaf);
		text.setVisibility([element], 'visible');
		const lines: Line[] = (size.lines = linesOf(element, insetOf(leaf, element), this.host.zoom).map(({ end, notes, cut }) => ({
			end,
			notes,
			cut,
		})));
		text.setVisibility([element], '');
		// a break ends its line, so the next one has to begin elsewhere
		for (let index = lines.length - 1; index >= 0; index--) {
			lines[index].cut = lines[index - 1]?.cut;
		}
		if (lines.length) {
			lines[lines.length - 1].end = size.height;
		}
		return lines;
	}
}
/** The space before a paragraph as it is drawn now; the room between a box and its text is not part of it. */
const spaceAbove = (leaf: Leaf, css: CSSStyleDeclaration): number =>
	leaf.traits.look ? Math.max(0, parseFloat(css.paddingTop) - (leaf.traits.look.top?.space ?? 0) * PT) : 0;
/** What lies above the first line in the element of a paragraph. */
export function insetOf(leaf: Leaf, element: HTMLElement): number {
	const css = getComputedStyle(element);
	return spaceAbove(leaf, css) + parseFloat(css.borderTopWidth) + (leaf.traits.look?.top?.space ?? 0) * PT;
}
/** Where a page or a column cuts a block, as it is drawn now: the lowest line says nothing about the height after that has changed, and nothing at all if the rest is in the next column. */
const cutsOf = (element: HTMLElement): string =>
	Array.from(element.querySelectorAll<HTMLElement & { high?: number }>('.fold,.aside'), fold => fold.high ?? fold.style.cssText).join(
		'|',
	);
