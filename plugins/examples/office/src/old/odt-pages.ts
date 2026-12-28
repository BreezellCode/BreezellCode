import { childNamed, childrenNamed, textOf, Xml } from '../core/xml';
import type { Flow } from './docx-flow';
import type { DocxOut } from './docx-out';
import { propsXml, Props } from './docx-props';
import { OdtFile } from './odt-file';
import { Attributes, attributesOf, borderOf, countOf, numberFormatOf, rounded, SIDES, twipsOf } from './odt-values';

interface Section {
	/** The kind of page. */ master: string;
	cols?: Xml;
	/** How it begins: on the next page, or where the one before ends. */ begins?: string;
	/** The number of its first page. */ from?: string;
	/** Its headers are not those of the one before. */ fresh: boolean;
}
interface PageLayout {
	width: number;
	height: number;
	isLandscape: boolean;
	top: number;
	bottom: number;
	left: number;
	right: number;
	header: number;
	footer: number;
	element?: Xml;
	attributes: Attributes;
}

/** The kinds of pages of an OpenDocument text as sections of the new one. */
export class Pages {
	section: Section = { master: '', fresh: true };
	/** Something was written since the section began. */
	hasText = false;
	/** The column of the page that the text is in. */
	column = 0;
	private readonly hasEvenPages: boolean;
	/** Headers and footers that a section before this one has, which count until another says something else. */
	private readonly writtenBands = new Set<string>();
	private readonly headReferences = new Map<string, string>();

	/** `body`: where the document's own text goes; its room is kept right here. */
	constructor(
		private readonly file: OdtFile,
		private readonly out: DocxOut,
		private readonly body: { readonly flow: Flow; room: number },
		private readonly writeHead: (flow: Flow, elements: readonly Xml[]) => void,
	) {
		this.hasEvenPages = [...this.file.masters.values()].some(master =>
			['header-left', 'footer-left'].some(name => {
				const element = childNamed(master, name);
				return element && attributesOf(element).display !== 'false';
			}),
		);
		this.section.master = this.file.masters.has('Standard') ? 'Standard' : ([...this.file.masters.keys()][0] ?? '');
		body.room = this.width();
	}
	private layout(master: string): PageLayout {
		const masterPage = this.file.masters.get(master);
		const pageLayout = this.layoutOf(masterPage);
		const element = childNamed(pageLayout, 'page-layout-properties');
		const attributes = attributesOf(element);
		const allMargins = twipsOf(attributes.margin);
		const marginOf = (side: string) => Math.max(0, twipsOf(attributes[`margin-${side}`]) ?? allMargins ?? 1134);
		const width = Math.max(720, Math.min(31680, twipsOf(attributes['page-width']) ?? 11906));
		const height = Math.max(720, Math.min(31680, twipsOf(attributes['page-height']) ?? 16838));
		const bandHeight = (kind: 'header' | 'footer') => {
			const band = childNamed(masterPage, kind);
			if (!band || attributesOf(band).display === 'false') {
				return 0;
			}
			const bandStyle = attributesOf(childNamed(childNamed(pageLayout, `${kind}-style`), 'header-footer-properties'));
			return twipsOf(bandStyle.height ?? bandStyle['min-height']) ?? 0;
		};
		const top = marginOf('top');
		const bottom = marginOf('bottom');
		const headerHeight = bandHeight('header');
		const footerHeight = bandHeight('footer');
		return {
			width,
			height,
			isLandscape: attributes['print-orientation'] === 'landscape' || width > height,
			top: top + headerHeight,
			bottom: bottom + footerHeight,
			left: marginOf('left'),
			right: marginOf('right'),
			header: headerHeight ? top : Math.min(top, 720),
			footer: footerHeight ? bottom : Math.min(bottom, 720),
			element,
			attributes,
		};
	}
	/** How wide a column of the text is, in twips. */
	width(column = 0): number {
		const page = this.layout(this.section.master);
		const textWidth = Math.max(720, page.width - page.left - page.right);
		const columns = this.section.cols ?? childNamed(page.element, 'columns');
		const colCount = Math.max(1, countOf(attributesOf(columns)['column-count'], 1, 45));
		const cols = childrenNamed(columns, 'column').map(attributesOf);
		const shareOfCol = (col: Attributes) => parseFloat(col['rel-width'] ?? '') || 0;
		const current = cols[column % colCount];
		if (current && cols.length === colCount && cols.every(shareOfCol)) {
			return Math.max(
				360,
				(shareOfCol(current) / cols.reduce((sum, col) => sum + shareOfCol(col), 0)) * textWidth -
					(twipsOf(current['start-indent']) ?? 0) -
					(twipsOf(current['end-indent']) ?? 0),
			);
		}
		return Math.max(360, (textWidth - (colCount - 1) * (twipsOf(attributesOf(columns)['column-gap']) ?? 0)) / colCount);
	}
	/** Ends the section and begins another, unless nothing is in it yet. */
	startSection(next: Section): void {
		if (this.hasText) {
			this.body.flow.section(this.sectionXml());
			this.section = next;
		} else {
			this.section = {
				...next,
				begins: next.begins === 'continuous' ? this.section.begins : next.begins,
				fresh: next.fresh || this.section.fresh,
				from: next.from ?? this.section.from,
			};
		}
		this.hasText = false;
		this.column = 0;
		this.body.room = this.width();
	}
	/** How much lower the text begins on the first page than on those after it, when nothing but an empty header says so: Word has one margin for both. */
	extraTop(): number {
		const { master } = this.section;
		const followingName = this.following(master);
		if (followingName === undefined || textOf(childNamed(this.file.masters.get(master), 'header')).trim()) {
			return 0;
		}
		const first = this.layout(master);
		const later = this.layout(followingName);
		return first.width === later.width && first.height === later.height ? Math.max(0, Math.round(first.top - later.top)) : 0;
	}
	/** The text goes on with this kind of page. Says whether a new page began. */
	startPage(master: string, number: string | undefined): boolean {
		if (!master || !this.file.masters.has(master)) {
			return false;
		}
		const firstNumber = number && number !== 'auto' ? number : undefined;
		if (!this.hasText && !this.writtenBands.size && !this.section.begins) {
			this.section = { ...this.section, master, from: firstNumber };
			this.body.room = this.width();
			return true;
		}
		this.startSection({ master, cols: this.section.cols, from: firstNumber, fresh: true, begins: 'nextPage' });
		return true;
	}
	private headReference(master: string, kind: 'header' | 'footer', type: string, element: Xml | undefined): string {
		const key = `${master} ${kind} ${type}`;
		let reference = this.headReferences.get(key);
		if (reference === undefined) {
			const flow = this.out.newHead(kind);
			this.writeHead(flow, element?.children ?? []);
			reference = this.out.addHead(kind, type, flow);
			this.headReferences.set(key, reference);
		}
		return reference;
	}
	sectionXml(): string {
		const { master, cols, begins, from: firstNumber, fresh: isFresh } = this.section;
		const masterPage = this.file.masters.get(master);
		const firstPage = this.layout(master);
		const followingName = this.following(master);
		const followingPage = followingName === undefined ? undefined : this.layout(followingName);
		const isSplit = !!followingPage && followingPage.width === firstPage.width && followingPage.height === firstPage.height;
		const sectionProps: Props = {};
		const { refs, hasFirst } = isFresh ? this.headersXml(master, isSplit ? followingName : undefined) : { refs: '', hasFirst: false };
		const page = isSplit ? { ...followingPage, isLandscape: firstPage.isLandscape } : firstPage;
		const usage = attributesOf(this.layoutOf(masterPage))['page-usage'];
		if (begins && begins !== 'nextPage') {
			sectionProps.type = { val: begins };
		} else if (begins && /^(left|right)$/.test(usage ?? '')) {
			sectionProps.type = {
				val: usage === 'left' ? 'evenPage' : 'oddPage',
			};
		}
		if (usage === 'mirrored') {
			this.out.settings.mirrorMargins = '<w:mirrorMargins/>';
		}
		this.setPage(sectionProps, page);
		this.setNumbers(sectionProps, page.attributes, firstNumber);
		this.setColumns(sectionProps, page, cols);
		if (hasFirst) {
			sectionProps.titlePg = {};
		}
		setGrid(sectionProps, page.attributes);
		this.setNotes(sectionProps);
		return `<w:sectPr>${refs}${propsXml(sectionProps, 's')}</w:sectPr>`;
	}
	/** The kind of page that comes after the first one of this kind. */
	private following(master: string): string | undefined {
		const name = attributesOf(this.file.masters.get(master))['next-style-name'];
		return name && name !== master && this.file.masters.has(name) ? name : undefined;
	}
	private layoutOf(masterPage: Xml | undefined): Xml | undefined {
		return this.file.layouts.get(attributesOf(masterPage)['page-layout-name'] ?? '');
	}
	/** The headers and footers of a section. `followingName`: the pages after the first are of another kind. */
	private headersXml(master: string, followingName: string | undefined): { refs: string; hasFirst: boolean } {
		const masterPage = this.file.masters.get(master);
		const main = followingName === undefined ? masterPage : this.file.masters.get(followingName);
		const hasFirst = followingName !== undefined || ['header-first', 'footer-first'].some(name => shownBand(main, name));
		let refs = '';
		for (const [type, suffix] of [
			['even', '-left'],
			['default', ''],
			['first', '-first'],
		]) {
			if (type === 'even' ? !this.hasEvenPages : type === 'first' && !hasFirst) {
				continue;
			}
			for (const kind of ['header', 'footer'] as const) {
				const band =
					type === 'first' && followingName !== undefined
						? shownBand(masterPage, kind)
						: (shownBand(main, kind) && shownBand(main, kind + suffix)) ||
							(type === 'even' ? shownBand(main, kind) : undefined);
				const key = `${kind} ${type}`;
				if (band || this.writtenBands.has(key) || (type === 'first' && shownBand(main, kind))) {
					refs += this.headReference(followingName !== undefined && type !== 'first' ? followingName : master, kind, type, band);
					this.writtenBands.add(key);
				}
			}
		}
		return { refs, hasFirst };
	}
	/** The properties of the pages themselves. */
	private setPage(sectionProps: Props, page: PageLayout): void {
		const { attributes } = page;
		sectionProps.pgSz = { w: rounded(page.width), h: rounded(page.height), orient: page.isLandscape ? 'landscape' : undefined };
		sectionProps.pgMar = {
			top: rounded(page.top),
			right: rounded(page.right),
			bottom: rounded(page.bottom),
			left: rounded(page.left),
			header: rounded(page.header),
			footer: rounded(page.footer),
			gutter: 0,
		};
		for (const side of SIDES) {
			const line = borderOf(
				attributes[`border-${side}`] ?? attributes.border,
				twipsOf(attributes[`padding-${side}`] ?? attributes.padding),
			);
			if (line && line.val !== 'nil') {
				sectionProps[`pgBorders/${side}`] = line;
			}
		}
	}
	private setNumbers(sectionProps: Props, attributes: Attributes, firstNumber: string | undefined): void {
		const lineNumbers = attributesOf(childNamed(childNamed(this.file.styles, 'styles'), 'linenumbering-configuration'));
		if (lineNumbers['number-lines'] !== 'false' && lineNumbers.increment) {
			sectionProps.lnNumType = {
				countBy: Math.max(1, countOf(lineNumbers.increment, 5, 100)),
				restart: lineNumbers['restart-on-page'] === 'true' ? undefined : 'continuous',
			};
		}
		const format = attributes['num-format'] ? numberFormatOf(attributes['num-format']) : undefined;
		if (firstNumber !== undefined || (format && format !== 'decimal')) {
			sectionProps.pgNumType = {
				fmt: format === 'decimal' ? undefined : format,
				start: firstNumber === undefined ? undefined : countOf(firstNumber, 1, 32767),
			};
		}
	}
	private setColumns(sectionProps: Props, page: PageLayout, ownCols: Xml | undefined): void {
		const columns = ownCols ?? childNamed(page.element, 'columns');
		const colCount = Math.max(1, countOf(attributesOf(columns)['column-count'], 1, 45));
		const separator = childNamed(columns, 'column-sep');
		const hasLine = separator && attributesOf(separator).height !== '0%' ? 1 : undefined;
		const cols = childrenNamed(columns, 'column').map(attributesOf);
		const space = rounded(twipsOf(attributesOf(columns)['column-gap'])) ?? 0;
		if (colCount < 2) {
			sectionProps.cols = { space: 720 };
		} else {
			const shares = cols.map(col => parseFloat(col['rel-width'] ?? '') || 0);
			const shareSum = shares.reduce((sum, share) => sum + share, 0);
			const room = page.width - page.left - page.right;
			const isEven = cols.length !== colCount || !shareSum || shares.every(share => Math.abs(share / shareSum - 1 / colCount) < 0.01);
			const indentOf = (col: Attributes | undefined, name: string) => twipsOf(col?.[name]) ?? 0;
			sectionProps.cols = isEven
				? {
						num: colCount,
						sep: hasLine,
						space: space || rounded(indentOf(cols[0], 'end-indent') + indentOf(cols[1], 'start-indent')),
					}
				: `<w:cols w:num="${colCount}"${hasLine ? ' w:sep="1"' : ''} w:equalWidth="0">${cols.map((col, index) => `<w:col w:w="${Math.max(1, Math.round((shares[index] / shareSum) * room - indentOf(col, 'start-indent') - indentOf(col, 'end-indent')))}" w:space="${index < colCount - 1 ? Math.max(0, Math.round(indentOf(col, 'end-indent') + indentOf(cols[index + 1], 'start-indent'))) : 0}"/>`).join('')}</w:cols>`;
		}
	}
	private setNotes(sectionProps: Props): void {
		for (const notes of childrenNamed(childNamed(this.file.styles, 'styles'), 'notes-configuration')) {
			const noteAttributes = attributesOf(notes);
			const element = noteAttributes['note-class'] === 'endnote' ? 'endnotePr' : 'footnotePr';
			const noteFormat = numberFormatOf(noteAttributes['num-format']);
			const start = countOf(noteAttributes['start-value'], 0, 32766);
			if (noteFormat !== 'none' && noteFormat !== (element === 'footnotePr' ? 'decimal' : 'lowerRoman')) {
				sectionProps[`${element}/numFmt`] = { val: noteFormat };
			}
			if (start) {
				sectionProps[`${element}/numStart`] = { val: start + 1 };
			}
			if (element === 'footnotePr' && noteAttributes['start-numbering-at'] === 'page') {
				sectionProps[`${element}/numRestart`] = { val: 'eachPage' };
			}
		}
	}
}
/** A header or a footer, if the page shows it. */
const shownBand = (owner: Xml | undefined, name: string) => {
	const band = childNamed(owner, name);
	return band && attributesOf(band).display !== 'false' ? band : undefined;
};
/** The direction of the text, and the lines that it stands on. */
function setGrid(sectionProps: Props, attributes: Attributes): void {
	if (attributes['writing-mode']?.startsWith('tb')) {
		sectionProps.textDirection = { val: 'tbRl' };
	}
	if (attributes['layout-grid-mode'] === 'line' || attributes['layout-grid-mode'] === 'both') {
		const pitch = (twipsOf(attributes['layout-grid-base-height']) ?? 0) + (twipsOf(attributes['layout-grid-ruby-height']) ?? 0);
		if (pitch) {
			sectionProps.docGrid = { type: 'lines', linePitch: Math.round(pitch) };
		}
	}
}
