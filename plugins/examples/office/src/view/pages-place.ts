import type { Block, Row, Slice } from '../word/paginate';
import type { Pages, Placement } from './pages';
import type { Leaf } from './pages-blocks';
import type { Break } from './pages-folds';
import { truncate } from './pages-text';

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.02;

/** The breaks in a block, and how much higher they make it. */
interface Breaks {
	splits: Break[];
	added: number;
}

/** Gives every block its place: the room above it, and its height where it goes over pages. */
export function placeBlocks(pages: Pages): Placement[] {
	const { blocks, laid, leaves, measurer, text, tops } = pages;
	const { slices } = laid;
	const placements: Placement[] = [];
	const changes: [HTMLElement, Record<string, string>][] = [];
	const targetOf = (slice: Slice) => tops[slice.page] + slice.y + slice.headHigh;
	let bottomBefore = 0;
	let spaceBefore = 0;
	let sliceIndex = 0;
	leaves.forEach((leaf, index) => {
		const block = blocks[index];
		const start = laid.at[index] ?? { page: 0, x: 0, y: 0, gap: 0 };
		const top = truncate(tops[start.page] + start.y - start.gap);
		const size = measurer.sizeOf(leaf.node);
		const edge = block.rows && size ? size.edge : 0;
		while (sliceIndex < slices.length && slices[sliceIndex].block < index) {
			sliceIndex++;
		}
		const firstSlice = sliceIndex;
		while (sliceIndex < slices.length && slices[sliceIndex].block === index) {
			sliceIndex++;
		}
		const continued = slices.slice(firstSlice, sliceIndex).filter(slice => slice.at || slice.cut);
		const { splits, added } = block.rows
			? breaksInTable(block.rows, continued, top, targetOf)
			: breaksInPara(block, continued, top + start.gap, start.x, targetOf);
		const element = text.element(leaf);
		const isFirstInBox = !index || leaves[index - 1].box !== leaf.box;
		const height = truncate(start.gap + block.high + edge + added);
		const styles: Record<string, string> = {};
		const marginTop = marginAbove(top - bottomBefore, spaceBefore, isFirstInBox);
		if (!near(marginTop, 0)) {
			styles['margin-top'] = `${truncate(marginTop)}px`;
		}
		if (block.before && !start.gap) {
			styles['--tb'] = '0';
		}
		if (size) {
			styles.height = `${height}px`;
			if (!leaf.traits.hasFloats && !element.classList.contains('free') && !element.classList.contains('flow')) {
				styles.contain = 'size layout';
			}
		}
		Object.assign(styles, ownVars(pages, leaf, start, sliceIndex));
		if (leaf.traits.hasFloats) {
			styles['--py'] = `${truncate(start.y - start.gap)}px`;
		}
		if (!text.has(element, styles)) {
			changes.push([element, styles]);
		}
		placements.push({ top, height: height, splits });
		bottomBefore = top + height;
		spaceBefore = block.after - edge;
	});
	if (changes.length) {
		text.give(changes);
	}
	return placements;
}
/** The margin that brings a block to its place. The space below the block before it and its own margin fall together, except at the beginning of a box. */
function marginAbove(gap: number, spaceBefore: number, isFirstInBox: boolean): number {
	if (isFirstInBox || gap < spaceBefore - 0.02) {
		return gap - spaceBefore;
	}
	return near(gap, spaceBefore) ? 0 : gap;
}
/** Room between the rows that a page or column ends after, and rows that are cut. */
function breaksInTable(rows: Row[], continued: Slice[], top: number, targetOf: (slice: Slice) => number): Breaks {
	const splits: Break[] = [];
	let added = 0;
	let cutRow = -1;
	let rowTop = 0;
	let rowHeight = 0;
	const startOfRow = (row: number) => top + rows.slice(0, row).reduce((sum, { high }) => sum + high, 0) + added;
	for (const slice of continued) {
		const row = slice.at;
		const target = targetOf(slice);
		if (!slice.cut) {
			const room = Math.max(0, truncate(target - startOfRow(row)));
			added += room;
			splits.push({ line: row, height: room, row: true });
			continue;
		}
		if (cutRow !== row) {
			rowTop = 0;
			cutRow = row;
		}
		if (!rowTop) {
			rowTop = startOfRow(row);
			rowHeight = rows[row].high;
		}
		const growth = target - rowTop + slice.cut.rest - rowHeight;
		rowHeight += growth;
		added += growth;
		splits.push({
			line: row,
			height: 0,
			cut: {
				row,
				shown: slice.cut.cells,
				to: target,
				top: rowTop,
				more: growth,
			},
		});
	}
	return { splits, added };
}
/** Room above the lines that begin a page; lines that go on in another column are moved aside. */
function breaksInPara(block: Block, continued: Slice[], textTop: number, x: number, targetOf: (slice: Slice) => number): Breaks {
	const splits: Break[] = [];
	let added = 0;
	let isAside = false;
	for (const slice of continued) {
		const target = targetOf(slice);
		const lines = block.lines!();
		const lineStart = textTop + (slice.at ? lines[slice.at - 1].end : 0) + added;
		if (!isAside && Math.abs(slice.x - x) < 0.5 && target > lineStart) {
			const room = truncate(target - lineStart);
			added += room;
			splits.push({ line: slice.at, height: room });
		} else {
			isAside = true;
			splits.push({
				line: slice.at,
				height: 0,
				dx: slice.x - x,
				dy: target - lineStart,
			});
		}
	}
	return { splits, added };
}
/** Margins of its own for a block in columns or on another paper than the first section's. `slicesSoFar` counts those up to the end of the block. */
function ownVars(pages: Pages, leaf: Leaf, start: { page: number; x: number }, slicesSoFar: number): Record<string, string> {
	const hasColumns = pages.sections[leaf.section].cols.length > 1;
	if (!leaf.section && !hasColumns) {
		return {};
	}
	const column = hasColumns
		? pages.laid.slices
				.slice(0, slicesSoFar)
				.reverse()
				.find(slice => slice.page === start.page && Math.abs(slice.x - start.x) < 0.5)?.col
		: 0;
	const vars = pages.vars(leaf.section, Math.max(0, column ?? 0));
	return hasColumns || JSON.stringify(vars) !== JSON.stringify(pages.vars(0, 0)) ? vars : {};
}
