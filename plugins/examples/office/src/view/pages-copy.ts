import type { Laid } from '../word/paginate';
import { el } from './kit';
import type { Pages } from './pages';
import type { Leaf } from './pages-blocks';
import { drawnRowsIn, truncate } from './pages-text';

/** Pages by themselves, for paper: what is on them and what is drawn over it, as copies in the places they have on the screen. */
export function copyPages(pages: Pages, firstPage: number, lastPage: number): HTMLElement[] {
	const { firstSlices, folds, leaves, text } = pages;
	const { slices } = pages.laid;
	const first = slices[firstSlices[firstPage] ?? 0].block;
	const sliceAfter = slices.findIndex(slice => slice.page > lastPage);
	const shown = leaves.slice(first, sliceAfter < 0 ? undefined : slices[sliceAfter].block + 1).map(leaf => text.element(leaf));
	text.setVisibility(shown, 'visible');
	folds.resolve(firstPage, lastPage);
	const copies: HTMLElement[] = [];
	for (let pageIndex = firstPage; pageIndex <= lastPage; pageIndex++) {
		copies.push(copyPage(pages, pageIndex));
	}
	text.setVisibility(shown, '');
	pages.draw();
	return copies;
}
function copyPage(pages: Pages, pageIndex: number): HTMLElement {
	const { laid, sheets } = pages;
	const { back, front } = sheets.make(pageIndex);
	const page = el('div', { class: 'leaf' }, back, front);
	for (const layer of [back, front]) {
		layer.style.left = layer.style.top = '0';
	}
	sheets.front.append(page);
	sheets.setStillTabs(front);
	page.remove();
	if (laid.pages[pageIndex].blank) {
		return page;
	}
	// what goes on from the page before is on this copy too, above its text
	const cover = pageIndex ? sheets.coverOn(pageIndex - 1).split(',')[1] : '';
	if (cover) {
		const { w: width } = pages.sheetOf(pageIndex);
		front.prepend(
			el('div', {
				class: 'cover',
				style: `position:absolute;left:0;top:0;width:${width}px;height:${cover}px`,
			}),
		);
	}
	front.before(...textBoxes(pages, pageIndex));
	for (const element of page.querySelectorAll('.on, .selectedCell, .ProseMirror-selectednode')) {
		element.classList.remove('on', 'selectedCell', 'ProseMirror-selectednode');
	}
	page.querySelectorAll('.grip').forEach(grip => grip.remove());
	return page;
}
/** The blocks of a page as copies. Those that stand in the same box of the text come into one box here, too, as the space between them belongs to them. */
function textBoxes(pages: Pages, pageIndex: number): HTMLElement[] {
	const { blocks, firstSlices, laid, leaves, placements, text } = pages;
	const boxes: HTMLElement[] = [];
	let lastBlock = -1;
	for (let sliceIndex = firstSlices[pageIndex] ?? 1e9; laid.slices[sliceIndex]?.page === pageIndex; sliceIndex++) {
		const slice = laid.slices[sliceIndex];
		const next = laid.slices[sliceIndex + 1] as Laid['slices'][0] | undefined;
		const continuedBlock = next && (next.at || next.cut) ? next.block : -1;
		const endBlock = !next ? leaves.length - 1 : continuedBlock >= 0 ? continuedBlock : next.block - 1;
		for (let blockIndex = Math.max(slice.block, lastBlock + 1); blockIndex <= endBlock; blockIndex++) {
			const leaf = leaves[blockIndex];
			if (!leaf) {
				break;
			}
			let element: HTMLElement;
			let { top } = placements[blockIndex];
			if (blocks[blockIndex].rows) {
				const firstRow = blockIndex === slice.block ? slice.at : 0;
				const endRow = blockIndex === continuedBlock ? next!.at + (next!.cut ? 1 : 0) : leaf.node.childCount;
				const [table, rowsTop] = copyRows(pages, leaf, firstRow, endRow);
				element = table;
				top = rowsTop ?? top;
			} else {
				element = copyBlock(text.element(leaf));
			}
			if (!boxes.length || leaves[lastBlock].box !== leaf.box) {
				boxes.push(textBox(pages, pageIndex, top));
				element.style.marginTop = '0';
			}
			boxes[boxes.length - 1].append(element);
			lastBlock = blockIndex;
		}
	}
	return boxes;
}
/** A box as wide as the text whose first block begins at this height. */
function textBox(pages: Pages, pageIndex: number, top: number): HTMLElement {
	const { x, y } = pages.sheetOf(pageIndex);
	const vars = Object.entries(pages.vars(0, 0))
		.map(entry => entry.join(':'))
		.join(';');
	return el('div', {
		class: 'still',
		style: `position:absolute;left:${-x}px;top:${truncate(top - y)}px;width:${pages.width}px;${vars}`,
	});
}
function copyBlock(element: HTMLElement): HTMLElement {
	const copy = element.cloneNode(true) as HTMLElement;
	copy.style.contentVisibility = '';
	return copy;
}
/** A table with the rows from `firstRow` to before `endRow` only, and where they begin. Rows that a tall cell from above reaches into come with it; what is left out still counts for the look of the others. */
function copyRows({ host, text }: Pages, leaf: Leaf, firstRow: number, endRow: number): [HTMLElement, number | undefined] {
	const source = text.element(leaf);
	if (!firstRow && endRow === leaf.node.childCount) {
		return [copyBlock(source), undefined];
	}
	let from = firstRow;
	leaf.node.forEach((row, _offset, index) => {
		if (index < firstRow) {
			row.forEach(cell => {
				if (index + (cell.attrs.rowspan as number) > firstRow) {
					from = Math.min(from, index);
				}
			});
		}
	});
	const table = source.querySelector('table')!;
	const allRows = [...table.tBodies[0].rows];
	const drawnRows = drawnRowsIn(source);
	const copy = source.cloneNode(false) as HTMLElement;
	const tableCopy = table.cloneNode(false) as HTMLElement;
	const body = document.createElement('tbody');
	const hiddenRow = () => {
		const row = document.createElement('tr');
		row.hidden = true;
		return row;
	};
	for (const property of ['height', 'contain', 'content-visibility']) {
		copy.style.removeProperty(property);
	}
	for (let count = from ? 2 - (from % 2) : 0; count > 0; count--) {
		body.append(hiddenRow());
	}
	for (const row of allRows.slice(allRows.indexOf(drawnRows[from]), allRows.indexOf(drawnRows[endRow - 1]) + 1)) {
		body.append(row.cloneNode(true));
	}
	if (endRow < drawnRows.length) {
		body.append(hiddenRow());
	}
	const columns = table.querySelector(':scope > colgroup');
	if (columns) {
		tableCopy.append(columns.cloneNode(true));
	}
	tableCopy.append(body);
	copy.append(tableCopy);
	return [
		copy,
		from || firstRow ? (drawnRows[from].getBoundingClientRect().top - host.paper.getBoundingClientRect().top) / host.zoom : undefined,
	];
}
