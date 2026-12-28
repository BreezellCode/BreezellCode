import { attribute, childNamed, childrenNamed, Xml } from '../core/xml';
import { PAPERS } from '../engine/papers';
import type { OdsFile } from './ods-file';
import { pointsOf, Props } from './ods-styles';
import { headerLine } from './ods-texts';
import type { SheetOut } from './xlsx-out';

/** Where the pages of a sheet end, and the rows and columns that stand on each of them. */
export interface PageParts {
	rowBreaks: number[];
	colBreaks: number[];
	repeatedRows?: [number, number];
	repeatedCols?: [number, number];
}
const USUAL_MARGIN = 0.79;
/** The room that a header or footer takes, in inches. */
const HEADER_HEIGHT = 0.4;

/** How a sheet is printed. `own`: the attributes of its table. */
export function addPage(file: OdsFile, sheet: SheetOut, own: Props, masterName: string | undefined, parts: PageParts): void {
	const layout = file.pageLayout(masterName);
	const paper = layout?.paper ?? {};
	const inches = (key: string) => {
		const points = pointsOf(paper[key]);
		return points === undefined ? undefined : +(points / 72).toFixed(4);
	};
	const margin = inches('fo:margin');
	const paperNumber = paperNumberOf(paper);
	const isWide = paper['style:print-orientation'] === 'landscape';
	const printed = paper['style:print'] ?? '';
	const centering = paper['style:table-centering'] ?? '';
	const header = headerText(layout?.master, 'header');
	const footer = headerText(layout?.master, 'footer');
	const scale = parseFloat(paper['style:scale-to'] ?? '');
	const pagesWide = +(paper['style:scale-to-X'] ?? 0);
	const pagesHigh = +(paper['style:scale-to-Y'] ?? 0);
	const pages = +(paper['style:scale-to-pages'] ?? 0);
	const firstPage = +(paper['style:first-page-number'] ?? NaN);
	const top = margin ?? inches('fo:margin-top') ?? USUAL_MARGIN;
	const bottom = margin ?? inches('fo:margin-bottom') ?? USUAL_MARGIN;
	const { rowBreaks, colBreaks, repeatedRows, repeatedCols } = parts;
	sheet.ops.push({
		t: 'page',
		s: sheet.id,
		set: {
			left: margin ?? inches('fo:margin-left') ?? USUAL_MARGIN,
			right: margin ?? inches('fo:margin-right') ?? USUAL_MARGIN,
			top: header ? top + HEADER_HEIGHT : top,
			bottom: footer ? bottom + HEADER_HEIGHT : bottom,
			head: top,
			foot: bottom,
			rows: rowBreaks,
			cols: colBreaks,
			...(paperNumber ? { paper: +paperNumber } : {}),
			...(isWide ? { wide: isWide } : {}),
			...(scale >= 10 && scale <= 400 ? { scale } : {}),
			...(pagesWide || pagesHigh ? { fit: { w: pagesWide, h: pagesHigh } } : pages ? { fit: { w: 1, h: pages } } : {}),
			...(header ? { header } : {}),
			...(footer ? { footer } : {}),
			...(firstPage ? { from: firstPage } : {}),
			...(printed.includes('grid') ? { lines: true } : {}),
			...(printed.includes('headers') ? { names: true } : {}),
			...(centering === 'horizontal' || centering === 'both' ? { midH: true } : {}),
			...(centering === 'vertical' || centering === 'both' ? { midV: true } : {}),
			...(paper['style:print-page-order'] === 'ltr' ? { over: true } : {}),
		},
		...(own['table:print-ranges'] ? { area: file.areas(own['table:print-ranges']) } : {}),
		...(repeatedRows || repeatedCols ? { titles: { rows: repeatedRows, cols: repeatedCols } } : {}),
	});
}
/** Excel's number for a paper of this size, whichever way it lies. */
function paperNumberOf(paper: Props): string | undefined {
	const width = pointsOf(paper['fo:page-width']);
	const height = pointsOf(paper['fo:page-height']);
	const isNear = (a: number, b: number | undefined) => b !== undefined && Math.abs(a - b) < 4;
	return Object.entries(PAPERS).find(
		([, [, paperWidth, paperHeight]]) =>
			(isNear(paperWidth, width) && isNear(paperHeight, height)) || (isNear(paperHeight, width) && isNear(paperWidth, height)),
	)?.[0];
}
/** A header or footer in one text, with marks for its three parts. */
function headerText(master: Xml | undefined, part: 'header' | 'footer'): string | undefined {
	const element = childNamed(master, part);
	if (!element || attribute(element, 'style:display') === 'false') {
		return undefined;
	}
	const textOfAll = (parent: Xml | undefined) => childrenNamed(parent, 'p').map(headerLine).join('\n');
	const region = (name: string, mark: string, fallback = '') => {
		const text = textOfAll(childNamed(element, name)) || fallback;
		return text ? mark + text : '';
	};
	return region('region-left', '&L') + region('region-center', '&C', textOfAll(element)) + region('region-right', '&R') || undefined;
}
