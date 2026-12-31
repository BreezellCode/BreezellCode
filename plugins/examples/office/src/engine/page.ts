import { attribute, childNamed, childrenNamed, numberAttribute, tagOf, textOf, withAttrs, Xml } from '../core/xml';
import { escapeText } from '../core/zip';
import type { Book } from './book';
import { setNames } from './names';
import type { Sheet } from './sheet';
import { absoluteArea, Area, MAX_COLS, MAX_ROWS, parseArea, sheetPrefix } from './formula';
import { isTrue } from './ooxml';
import { place } from './place';

/** How a sheet goes on paper. Margins in inches, as the file has them. */
export interface Page {
	readonly paper?: number;
	readonly wide?: boolean;
	readonly left: number;
	readonly right: number;
	readonly top: number;
	readonly bottom: number;
	readonly head: number;
	readonly foot: number;
	/** Percent. */ readonly scale: number;
	/** So many pages across and down; 0: as many as it takes. */ readonly fit?: { readonly w: number; readonly h: number };
	readonly lines?: boolean;
	readonly names?: boolean;
	readonly midH?: boolean;
	readonly midV?: boolean;
	readonly over?: boolean;
	/** With the marks of Office: `&LText&CPage &P of &N`. */ readonly header?: string;
	readonly footer?: string;
	/** The first page's own, and those of even pages. */ readonly first?: { readonly header: string; readonly footer: string };
	readonly even?: { readonly header: string; readonly footer: string };
	readonly from?: number;
	/** The rows and columns a new page begins with. */ readonly rows: readonly number[];
	readonly cols: readonly number[];
}
export const PLAIN_PAGE: Page = { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, head: 0.3, foot: 0.3, scale: 100, rows: [], cols: [] };
export type PageOp = {
	t: 'page';
	s: number;
	set?: Partial<{ -readonly [K in keyof Page]: Page[K] | null }>;
	/** The cells to print; null: all. */ area?: readonly Area[] | null;
	/** Rows and columns every page repeats. */ titles?: { rows?: readonly [number, number]; cols?: readonly [number, number] } | null;
};

export function readPage(root: Xml): Page | undefined {
	const margins = childNamed(root, 'pageMargins');
	const setup = childNamed(root, 'pageSetup');
	const options = childNamed(root, 'printOptions');
	const headerFooter = childNamed(root, 'headerFooter');
	const fit = isTrue(childNamed(childNamed(root, 'sheetPr'), 'pageSetUpPr'), 'fitToPage');
	const breaks = (name: string) =>
		childrenNamed(childNamed(root, name), 'brk')
			.flatMap(b => (attribute(b, 'man') === '0' ? [] : [numberAttribute(b, 'id') ?? 0]))
			.filter(Boolean);
	const rows = breaks('rowBreaks');
	const cols = breaks('colBreaks');
	if (!margins && !setup && !options && !headerFooter && !fit && !rows.length && !cols.length) {
		return undefined;
	}

	const text = (k: string) => textOf(childNamed(headerFooter, k));
	const pair = (k: string) => ({ header: text(`${k}Header`), footer: text(`${k}Footer`) });
	return {
		left: numberAttribute(margins, 'left') ?? 0.7,
		right: numberAttribute(margins, 'right') ?? 0.7,
		top: numberAttribute(margins, 'top') ?? 0.75,
		bottom: numberAttribute(margins, 'bottom') ?? 0.75,
		head: numberAttribute(margins, 'header') ?? 0.3,
		foot: numberAttribute(margins, 'footer') ?? 0.3,
		scale: numberAttribute(setup, 'scale') ?? 100,
		rows,
		cols,
		...(numberAttribute(setup, 'paperSize') ? { paper: numberAttribute(setup, 'paperSize') } : {}),
		...(attribute(setup, 'orientation') === 'landscape' ? { wide: true } : {}),
		...(fit ? { fit: { w: numberAttribute(setup, 'fitToWidth') ?? 1, h: numberAttribute(setup, 'fitToHeight') ?? 1 } } : {}),
		...(isTrue(options, 'gridLines') ? { lines: true } : {}),
		...(isTrue(options, 'headings') ? { names: true } : {}),
		...(isTrue(options, 'horizontalCentered') ? { midH: true } : {}),
		...(isTrue(options, 'verticalCentered') ? { midV: true } : {}),
		...(attribute(setup, 'pageOrder') === 'overThenDown' ? { over: true } : {}),
		...(text('oddHeader') ? { header: text('oddHeader') } : {}),
		...(text('oddFooter') ? { footer: text('oddFooter') } : {}),
		...(isTrue(headerFooter, 'differentFirst') ? { first: pair('first') } : {}),
		...(isTrue(headerFooter, 'differentOddEven') ? { even: pair('even') } : {}),
		...(isTrue(setup, 'useFirstPageNumber') ? { from: numberAttribute(setup, 'firstPageNumber') ?? 1 } : {}),
	};
}
/** The elements of the sheet that say it; `p` is the prefix of its elements. */
export function pageXml(root: Xml, page: Page, prefix: string): Map<string, string> {
	const set = new Map<string, string>();
	const tag = (name: string, attributes: Record<string, string | number | undefined>) => {
		const element = childNamed(root, name);
		return withAttrs((element ? tagOf(element) : `<${prefix}${name}/>`).replace(/\s*\/?>$/, '/>'), attributes);
	};
	const oneIf = (v: unknown) => (v ? 1 : undefined);
	const breaks = (name: string, list: readonly number[], max: number) =>
		list.length
			? `<${prefix}${name} count="${list.length}" manualBreakCount="${list.length}">${[...new Set(list)]
					.sort((a, b) => a - b)
					.map(i => `<${prefix}brk id="${i}" max="${max}" man="1"/>`)
					.join('')}</${prefix}${name}>`
			: '';
	set.set(
		'pageMargins',
		tag('pageMargins', {
			left: page.left,
			right: page.right,
			top: page.top,
			bottom: page.bottom,
			header: page.head,
			footer: page.foot,
		}),
	);
	const oldSetup = childNamed(root, 'pageSetup');
	/* one page is what it means when it is not said */
	const fitPages = (name: string, pages: number | undefined) => (pages === 1 && !attribute(oldSetup, name) ? undefined : pages);
	const pageSetup = tag('pageSetup', {
		paperSize: page.paper,
		orientation: page.wide ? 'landscape' : attribute(oldSetup, 'orientation') && 'portrait',
		scale: page.scale === 100 ? undefined : page.scale,
		fitToWidth: fitPages('fitToWidth', page.fit?.w),
		fitToHeight: fitPages('fitToHeight', page.fit?.h),
		pageOrder: page.over ? 'overThenDown' : undefined,
		useFirstPageNumber: oneIf(page.from !== undefined),
		firstPageNumber: page.from,
	});
	if (oldSetup || /\s\w+=/.test(pageSetup)) {
		set.set('pageSetup', pageSetup);
	}
	if (page.lines || page.names || page.midH || page.midV || childNamed(root, 'printOptions')) {
		const printOptions = tag('printOptions', {
			gridLines: oneIf(page.lines),
			headings: oneIf(page.names),
			horizontalCentered: oneIf(page.midH),
			verticalCentered: oneIf(page.midV),
		});
		set.set('printOptions', /\s\w+=/.test(printOptions) ? printOptions : '');
	}
	const textElement = (n: string, v: string | undefined) => (v ? `<${prefix}${n}>${escapeText(v)}</${prefix}${n}>` : '');
	const inner =
		textElement('oddHeader', page.header) +
		textElement('oddFooter', page.footer) +
		(page.even ? textElement('evenHeader', page.even.header) + textElement('evenFooter', page.even.footer) : '') +
		(page.first ? textElement('firstHeader', page.first.header) + textElement('firstFooter', page.first.footer) : '');
	if (inner || childNamed(root, 'headerFooter')) {
		set.set(
			'headerFooter',
			inner
				? `${tag('headerFooter', { differentFirst: oneIf(page.first), differentOddEven: oneIf(page.even) }).replace(/\/>$/, '>')}${inner}</${prefix}headerFooter>`
				: '',
		);
	}
	set.set('rowBreaks', breaks('rowBreaks', page.rows, MAX_COLS - 1));
	set.set('colBreaks', breaks('colBreaks', page.cols, MAX_ROWS - 1));
	return set;
}
/** The first element of a sheet, with what this plugin changes in it. */
export function sheetPr(root: Xml, prefix: string, set: { fit?: boolean; tab?: string | null; outline?: { below?: boolean } }): string {
	const element = childNamed(root, 'sheetPr');
	const source = element ? element.source.slice(element.start, element.end) : `<${prefix}sheetPr/>`;
	const setUp = element && childNamed(element, 'pageSetUpPr');
	const parts = new Map<string, string>();
	if (set.fit !== undefined) {
		const fitElement = withAttrs(setUp ? tagOf(setUp).replace(/\s*\/?>$/, '/>') : `<${prefix}pageSetUpPr/>`, {
			fitToPage: set.fit ? 1 : undefined,
		});
		parts.set('pageSetUpPr', /\s\w+=/.test(fitElement) ? fitElement : '');
	}
	if (set.tab !== undefined) {
		parts.set('tabColor', set.tab ? `<${prefix}tabColor rgb="FF${set.tab.replace('#', '').toUpperCase()}"/>` : '');
	}
	const detached = {
		...(element ?? { children: [], name: `${prefix}sheetPr` }),
		source: source,
		start: 0,
		end: source.length,
		open: element ? element.open - element.start : source.length,
		close: element ? element.close - element.start : source.length,
		children: (element?.children ?? []).map(child => ({
			...child,
			source: source,
			start: child.start - element!.start,
			end: child.end - element!.start,
			open: child.open - element!.start,
			close: child.close - element!.start,
		})),
	} as Xml;
	const xml = place(source, detached, parts, ['tabColor', 'outlinePr', 'pageSetUpPr']);
	return /^<[\w:.-]+\s*\/?>(<\/[^>]*>)?$/.test(xml) ? '' : xml;
}

const AREA = '_xlnm.Print_Area';
const TITLES = '_xlnm.Print_Titles';
/** An area of the sheet with `$` before all its rows and columns. */
const pinned = (sheet: Sheet, area: Area) =>
	sheetPrefix(sheet.name) +
	absoluteArea(area)
		.replace(/^([A-Z]+):([A-Z]+)$/, '$$$1:$$$2')
		.replace(/^(\d+):(\d+)$/, '$$$1:$$$2');
/** The cells to print, when the sheet says so. */
export const printAreas = (book: Book, sheet: Sheet): Area[] => {
	const named = book.names.find(x => x.scope === sheet.id && x.name.toLowerCase() === AREA.toLowerCase());
	return named ? (book.places(named.text) ?? []).filter(p => p.s === sheet).map(p => p.a) : [];
};
export function printTitles(book: Book, sheet: Sheet): { rows?: [number, number]; cols?: [number, number] } {
	const named = book.names.find(x => x.scope === sheet.id && x.name.toLowerCase() === TITLES.toLowerCase());
	const titles: { rows?: [number, number]; cols?: [number, number] } = {};
	for (const part of (named?.text ?? '').split(/,(?=(?:[^']*'[^']*')*[^']*$)/)) {
		const area = parseArea(part.slice(part.lastIndexOf('!') + 1).replace(/\$/g, ''));
		if (!area) {
			continue;
		}
		if (area.c1 === 0 && area.c2 >= MAX_COLS - 1) {
			titles.rows = [area.r1, area.r2];
		} else if (area.r1 === 0 && area.r2 >= MAX_ROWS - 1) {
			titles.cols = [area.c1, area.c2];
		}
	}
	return titles;
}
export function doPage(book: Book, op: PageOp): void {
	const sheet = book.sheet(op.s);
	if (op.set) {
		const page: Record<string, unknown> = { ...(sheet.meta.page ?? PLAIN_PAGE) };
		for (const [name, value] of Object.entries(op.set)) {
			if (value === null) {
				delete page[name];
			} else {
				page[name] = value;
			}
		}
		book.meta(sheet, { page: page as unknown as Page });
	}
	const setName = (name: string, text: string | undefined) =>
		setNames(book, [
			...book.names.filter(named => !(named.scope === sheet.id && named.name.toLowerCase() === name.toLowerCase())),
			...(text ? [{ name, scope: sheet.id, text }] : []),
		]);
	if (op.area !== undefined) {
		setName(AREA, op.area?.map(area => pinned(sheet, area)).join(','));
	}
	if (op.titles !== undefined) {
		const { rows, cols } = op.titles ?? {};
		setName(
			TITLES,
			[
				cols && pinned(sheet, { r1: 0, c1: cols[0], r2: MAX_ROWS - 1, c2: cols[1] }),
				rows && pinned(sheet, { r1: rows[0], c1: 0, r2: rows[1], c2: MAX_COLS - 1 }),
			]
				.filter(Boolean)
				.join(',') || undefined,
		);
	}
}
