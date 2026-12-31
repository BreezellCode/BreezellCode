import { textWidth } from '../charts/measure';
import type { Book } from '../engine/book';
import type { Sheet } from '../engine/sheet';
import { Area, cellName } from '../engine/formula';
import { Page, PLAIN_PAGE, printAreas, printTitles } from '../engine/page';
import { PAPERS } from '../engine/papers';
import type { Dress } from '../engine/rules';
import type { Thing } from '../engine/things';
import type { Track } from '../engine/track';
import { boxOf, CellPrinter, escapeHtml, FALLBACK_FONTS, GRID_COLOR, POINTS_PER_PIXEL, round2 } from './sheet-print-cells';

/** What is to be printed. `digit`: how wide a figure is for each font of the page, in parts of its size; the worker has no fonts to measure. */
export interface PrintAsk {
	sheets: number[];
	area?: Area;
	digit: Record<string, number>;
	/** How much smaller the font in Calibri's place is drawn where that is missing. */ slim: number;
	lang: string;
	file: string;
	/** The paper where the sheet names none is Letter. */ letter?: boolean;
	/** Only how many pages it takes. */ count?: boolean;
	/** One of the pages, for the preview. */ only?: number;
}
export interface PrintFrom {
	sizes(sheet: Sheet): { rows: Track; cols: Track };
	dress(sheet: Sheet, row: number, col: number, style: number): Dress | undefined;
	bytes(thing: Pick<Thing, 'data' | 'part'>): Buffer | undefined;
}
/** The cells of one page, with the rows and columns that are repeated on it. */
interface SheetPage {
	area: Area;
	headR?: [number, number];
	headC?: [number, number];
}
interface Paged {
	page: Page;
	width: number;
	height: number;
	/** Pixels of the sheet to points of the paper. */ k: number;
	left: number;
	top: number;
	room: { w: number; h: number };
	list: SheetPage[];
}
const HEADING_WIDTH = 34;
const HEADING_HEIGHT = 20;

/** Cuts a run of rows or columns into pages. */
function pageCuts(
	track: Track,
	from: number,
	to: number,
	room: number,
	breaks: readonly number[],
	head?: [number, number],
): [number, number][] {
	const pieces: [number, number][] = [];
	const breakSet = new Set(breaks);
	const headSize = head ? track.start(head[1] + 1) - track.start(head[0]) : 0;
	let first = from;
	while (first <= to) {
		const available = Math.max(1, room - (head && first > head[1] ? headSize : 0));
		let last = first;
		let usedSize = track.size(first);
		while (last < to && !breakSet.has(last + 1) && usedSize + track.size(last + 1) <= available + 0.01) {
			usedSize += track.size(++last);
		}
		pieces.push([first, last]);
		first = last + 1;
	}
	return pieces;
}
/** What of a sheet has something to show, with the text that runs on over the last column. */
function usedArea(book: Book, sheet: Sheet, from: PrintFrom): Area | undefined {
	const meta = sheet.meta;
	const isPlainStyle = book.styles.looks.map(look => !(look.fill || look.left || look.right || look.top || look.bottom));
	let lastRow = -1;
	let lastCol = -1;
	const lastTextCols = new Map<number, number>();
	for (const [key, block] of sheet.blocks) {
		for (let index = 0; index < 512; index++) {
			if (!(block.kinds[index] & 7) && isPlainStyle[block.styles[index]]) {
				continue;
			}
			const row = meta.rows.shownAt(Math.floor(key / 2048) * 64 + (index >> 3));
			const col = meta.cols.shownAt((key % 2048) * 8 + (index & 7));
			if (row > lastRow) {
				lastRow = row;
			}
			if (col > lastCol) {
				lastCol = col;
			}
			if (block.kinds[index] & 7 && col > (lastTextCols.get(row) ?? -1)) {
				lastTextCols.set(row, col);
			}
		}
	}
	const { rows, cols } = from.sizes(sheet);
	for (const [row, col] of lastTextCols) {
		const painted = book.paint(sheet, row, col);
		const look = book.styles.looks[painted.style];
		if (painted.kind === 2 && !look.wrap && !look.turn && (!look.h || look.h === 'left')) {
			const textEnd = cols.start(col) + 3 + (look.indent ?? 0) * 9 + textWidth(painted.text, look.size / POINTS_PER_PIXEL, look.bold);
			if (textEnd > cols.start(lastCol + 1)) {
				lastCol = Math.min(col + 60, cols.find(textEnd));
			}
		}
	}
	for (const thing of meta.things) {
		const box = boxOf(thing, rows, cols);
		lastRow = Math.max(lastRow, rows.find(box.y + box.h - 1));
		lastCol = Math.max(lastCol, cols.find(box.x + box.w - 1));
	}
	for (const merge of meta.merges) {
		if (merge.r1 <= lastRow && merge.c1 <= lastCol) {
			lastRow = Math.max(lastRow, merge.r2);
			lastCol = Math.max(lastCol, merge.c2);
		}
	}
	return lastRow < 0 ? undefined : { r1: 0, c1: 0, r2: lastRow, c2: lastCol };
}

function layOut(book: Book, sheet: Sheet, from: PrintFrom, area?: Area, letter = false): Paged | undefined {
	const page = sheet.meta.page ?? PLAIN_PAGE;
	const [, paperWidth, paperHeight] = PAPERS[page.paper ?? (letter ? 1 : 9)] ?? PAPERS[9];
	const [width, height] = page.wide ? [paperHeight, paperWidth] : [paperWidth, paperHeight];
	const ownAreas = printAreas(book, sheet);
	const shownArea = usedArea(book, sheet, from);
	const areas = area ? [area] : ownAreas.length ? ownAreas : shownArea ? [shownArea] : [];
	if (!areas.length) {
		return undefined;
	}
	const { rows, cols } = from.sizes(sheet);
	const titles = printTitles(book, sheet);
	const left = page.left * 72;
	const top = page.top * 72;
	const roomWidth = Math.max(36, width - left - page.right * 72);
	const roomHeight = Math.max(36, height - top - page.bottom * 72);
	const headingSize = page.names ? { w: HEADING_WIDTH, h: HEADING_HEIGHT } : { w: 0, h: 0 };
	const layAt = (percent: number) => {
		const scale = (percent / 100) * POINTS_PER_PIXEL;
		const list: Paged['list'] = [];
		let pagesAcross = 0;
		let pagesDown = 0;
		for (const printed of areas) {
			const last = shownArea ?? printed;
			const trimmed = {
				...printed,
				r2: Math.min(printed.r2, Math.max(printed.r1, last.r2)),
				c2: Math.min(printed.c2, Math.max(printed.c1, last.c2)),
			};
			const rowCuts = pageCuts(
				rows,
				trimmed.r1,
				trimmed.r2,
				roomHeight / scale - headingSize.h,
				page.fit ? [] : page.rows,
				titles.rows,
			);
			const colCuts = pageCuts(
				cols,
				trimmed.c1,
				trimmed.c2,
				roomWidth / scale - headingSize.w,
				page.fit ? [] : page.cols,
				titles.cols,
			);
			const addPage = (rows: [number, number], cols: [number, number]) =>
				list.push({
					area: { r1: rows[0], c1: cols[0], r2: rows[1], c2: cols[1] },
					headR: titles.rows && rows[0] > titles.rows[0] ? titles.rows : undefined,
					headC: titles.cols && cols[0] > titles.cols[0] ? titles.cols : undefined,
				});
			pagesAcross = Math.max(pagesAcross, colCuts.length);
			pagesDown += rowCuts.length;
			if (page.over) {
				rowCuts.forEach(rowCut => colCuts.forEach(colCut => addPage(rowCut, colCut)));
			} else {
				colCuts.forEach(colCut => rowCuts.forEach(rowCut => addPage(rowCut, colCut)));
			}
		}
		return { k: scale, list, across: pagesAcross, down: pagesDown };
	};
	let best = layAt(page.fit ? 100 : Math.min(400, Math.max(10, page.scale)));
	const { fit } = page;
	if (fit && ((fit.w && best.across > fit.w) || (fit.h && best.down > fit.h))) {
		let low = 10;
		let high = 100;
		best = layAt(low);
		while (high - low > 1) {
			const middle = (low + high) >> 1;
			const candidate = layAt(middle);
			if ((fit.w && candidate.across > fit.w) || (fit.h && candidate.down > fit.h)) {
				high = middle;
			} else {
				low = middle;
				best = candidate;
			}
		}
	}
	return { page, width, height, k: best.k, left, top, room: { w: roomWidth, h: roomHeight }, list: best.list };
}

export function printout(
	book: Book,
	from: PrintFrom,
	ask: PrintAsk,
): { css: string; pages: { width: number; height: number; html: string }[]; count: number } {
	const layouts = ask.sheets
		.map(id => book.sheet(id))
		.filter(sheet => !sheet.other)
		.flatMap(sheet => {
			const layout = layOut(book, sheet, from, ask.area, ask.letter);
			return layout ? [{ sheet, layout }] : [];
		});
	const count = layouts.reduce((sum, { layout }) => sum + layout.list.length, 0);
	if (ask.count) {
		return { css: '', pages: [], count };
	}
	const printer = new CellPrinter(book, from, ask);
	const pages: { width: number; height: number; html: string }[] = [];
	let pageIndex = 0;
	for (const { sheet, layout } of layouts) {
		const { page } = layout;
		const { rows, cols } = from.sizes(sheet);
		const firstNumber = page.from ?? pageIndex + 1;
		layout.list.forEach((sheetPage, index) => {
			const thisPage = pageIndex++;
			if (ask.only !== undefined && ask.only !== thisPage) {
				return;
			}
			const body = pageBody(sheetPage, layout, rows, cols, part => printer.block(sheet, part, page));
			const pageNumber = firstNumber + index;
			const headerFooter =
				page.first && !index
					? page.first
					: page.even && pageNumber % 2 === 0
						? page.even
						: { header: page.header ?? '', footer: page.footer ?? '' };
			pages.push({
				width: layout.width,
				height: layout.height,
				html:
					body +
					band(headerFooter.header, true, layout, pageNumber, count, sheet, ask) +
					band(headerFooter.footer, false, layout, pageNumber, count, sheet, ask),
			});
		});
	}
	return { css: printer.css, pages, count };
}
/** The cells of one page with the rows and columns that are repeated on it, and the names of both. */
function pageBody(sheetPage: SheetPage, layout: Paged, rows: Track, cols: Track, blockHtml: (part: Area) => string): string {
	const { page, k: scale } = layout;
	const { area, headR, headC } = sheetPage;
	const headRows = headR ? { ...area, r1: headR[0], r2: Math.min(headR[1], area.r1 - 1) } : undefined;
	const headCols = headC ? { ...area, c1: headC[0], c2: Math.min(headC[1], area.c1 - 1) } : undefined;
	const widthOf = (part: Area) => cols.start(part.c2 + 1) - cols.start(part.c1);
	const heightOf = (part: Area) => rows.start(part.r2 + 1) - rows.start(part.r1);
	const namesWidth = page.names ? HEADING_WIDTH : 0;
	const namesHeight = page.names ? HEADING_HEIGHT : 0;
	const headColsWidth = headCols ? widthOf(headCols) : 0;
	const headRowsHeight = headRows ? heightOf(headRows) : 0;
	const fullWidth = namesWidth + headColsWidth + widthOf(area);
	const fullHeight = namesHeight + headRowsHeight + heightOf(area);
	const x = layout.left + (page.midH ? Math.max(0, (layout.room.w - fullWidth * scale) / 2) : 0);
	const y = layout.top + (page.midV ? Math.max(0, (layout.room.h - fullHeight * scale) / 2) : 0);
	const pane = (part: Area, left: number, top: number) =>
		`<div class="g" style="left:${round2(left)}px;top:${round2(top)}px;width:${round2(widthOf(part))}px;height:${round2(heightOf(part))}px">${blockHtml(part)}</div>`;
	const headingsHtml = page.names
		? headings(
				rows,
				cols,
				[...(headRows ? [headRows] : []), area],
				[...(headCols ? [headCols] : []), area],
				namesWidth,
				namesHeight,
				fullWidth,
				fullHeight,
			)
		: '';
	// `zoom` and not a transform: pages are cut by where things lie before one
	return `<div style="position:absolute;left:${round2(x)}pt;top:${round2(y)}pt"><div style="position:relative;zoom:${(scale / POINTS_PER_PIXEL).toFixed(4)};width:${round2(fullWidth)}px;height:${round2(fullHeight)}px">${headingsHtml}${headRows && headCols ? pane({ ...headRows, c1: headCols.c1, c2: headCols.c2 }, namesWidth, namesHeight) : ''}${headRows ? pane(headRows, namesWidth + headColsWidth, namesHeight) : ''}${headCols ? pane(headCols, namesWidth, namesHeight + headRowsHeight) : ''}${pane(area, namesWidth + headColsWidth, namesHeight + headRowsHeight)}</div></div>`;
}
/** The letters of the columns and the numbers of the rows, when the page is to have them. */
function headings(
	rows: Track,
	cols: Track,
	rowAreas: Area[],
	colAreas: Area[],
	namesWidth: number,
	namesHeight: number,
	fullWidth: number,
	fullHeight: number,
): string {
	const labels: string[] = [];
	const gridLines: string[] = [];
	let x = namesWidth;
	let y = namesHeight;
	const addLabel = (text: string, left: number, top: number, width: number, height: number) =>
		labels.push(
			`<p style="left:${round2(left)}px;top:${round2(top)}px;width:${round2(width)}px;height:${round2(height)}px;font:11px ${FALLBACK_FONTS.replace(/"/g, "'")};align-items:center;justify-content:center;padding:0">${text}</p>`,
		);
	for (const area of colAreas) {
		for (let c = area.c1; c <= area.c2; c++) {
			const width = cols.size(c);
			if (width) {
				addLabel(cellName(0, c).slice(0, -1), x, 0, width, namesHeight);
				x += width;
				gridLines.push(`M${round2(x - 0.5)} 0V${round2(namesHeight)}`);
			}
		}
	}
	for (const area of rowAreas) {
		for (let r = area.r1; r <= area.r2; r++) {
			const height = rows.size(r);
			if (height) {
				addLabel(String(r + 1), 0, y, namesWidth, height);
				y += height;
				gridLines.push(`M0 ${round2(y - 0.5)}H${round2(namesWidth)}`);
			}
		}
	}
	return `<div class="g" style="left:0;top:0;width:${round2(fullWidth)}px;height:${round2(fullHeight)}px"><svg width="${round2(fullWidth)}" height="${round2(fullHeight)}"><path fill="none" stroke="${GRID_COLOR}" d="${gridLines.join('')}M0 .5H${round2(fullWidth)}M.5 0V${round2(fullHeight)}M0 ${round2(namesHeight - 0.5)}H${round2(fullWidth)}M${round2(namesWidth - 0.5)} 0V${round2(fullHeight)}"/></svg>${labels.join('')}</div>`;
}
/** A header or a footer with Office's marks: three parts, and what stands for the page, the date and the names. */
function band(code: string, atTop: boolean, layout: Paged, pageNumber: number, total: number, sheet: Sheet, ask: PrintAsk): string {
	if (!code) {
		return '';
	}
	const parts: Record<string, string> = { L: '', C: '', R: '' };
	let part = 'C';
	let style: { b?: boolean; i?: boolean; u?: boolean; s?: boolean; size?: number; font?: string; color?: string } = {};
	const now = new Date();
	const addText = (text: string) => {
		if (text) {
			parts[part] +=
				`<span style="${style.b ? 'font-weight:bold;' : ''}${style.i ? 'font-style:italic;' : ''}${style.u || style.s ? `text-decoration:${style.u ? 'underline ' : ''}${style.s ? 'line-through' : ''};` : ''}${style.size ? `font-size:${style.size}pt;` : ''}${style.font ? `font-family:'${style.font}',sans-serif;` : ''}${style.color ? `color:#${style.color};` : ''}">${escapeHtml(text)}</span>`;
		}
	};
	for (const match of code.matchAll(
		/&(?:([LCR])|"([^"]*)"|(\d{1,3})|K([0-9A-Fa-f]{6}|\d\d[+-]\d{3})|P([+-]\d+)?|([NDTAFZGBIUESXY&]))|([^&]+)|&/g,
	)) {
		if (match[1]) {
			part = match[1];
			style = {};
		} else if (match[2] !== undefined) {
			const [font, weight = ''] = match[2].split(',');
			style = {
				...style,
				font: font === '-' ? style.font : font.replace(/[^\p{L}\p{N}\s-]/gu, ''),
				b: /bold/i.test(weight),
				i: /italic/i.test(weight),
			};
		} else if (match[3]) {
			style = { ...style, size: +match[3] };
		} else if (match[4]) {
			style = { ...style, color: match[4].length === 6 ? match[4] : undefined };
		} else if (match[0].startsWith('&P')) {
			addText(String(pageNumber + (+(match[5] ?? 0) || 0)));
		} else if (match[6]) {
			switch (match[6]) {
				case 'N':
					addText(String(total));
					break;
				case 'D':
					addText(now.toLocaleDateString(ask.lang));
					break;
				case 'T':
					addText(now.toLocaleTimeString(ask.lang, { hour: '2-digit', minute: '2-digit' }));
					break;
				case 'A':
					addText(sheet.name);
					break;
				case 'F':
					addText(ask.file);
					break;
				case 'B':
					style = { ...style, b: !style.b };
					break;
				case 'I':
					style = { ...style, i: !style.i };
					break;
				case 'U':
				case 'E':
					style = { ...style, u: !style.u };
					break;
				case 'S':
					style = { ...style, s: !style.s };
					break;
				case '&':
					addText('&');
					break;
			}
		} else {
			addText(match[7] ?? '&');
		}
	}
	const edge = atTop ? `top:${round2(layout.page.head * 72)}pt` : `bottom:${round2(layout.page.foot * 72)}pt`;
	return (['L', 'C', 'R'] as const)
		.map((side, index) =>
			parts[side]
				? `<div class="m" style="${edge};left:${round2(layout.page.left * 72)}pt;width:${round2(layout.room.w)}pt;text-align:${['left', 'center', 'right'][index]}">${parts[side]}</div>`
				: '',
		)
		.join('');
}
