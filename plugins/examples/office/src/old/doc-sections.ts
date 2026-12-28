import { forEachChange, i16, i32, slice, u16, u32 } from './doc-bytes';
import type { WriteStory } from './doc';
import { borderAt, oldBorderAt, SIDES } from './doc-colors';
import { DocFile } from './doc-file';
import type { DocxOut } from './docx-out';
import { XmlAttributes, propsXml, Props } from './docx-props';
import { numberFormat } from './word-names';

/** What the six stories that belong to each section are. */
const HEADER_SLOTS = [
	['header', 'even'],
	['header', 'default'],
	['footer', 'even'],
	['footer', 'default'],
	['header', 'first'],
	['footer', 'first'],
] as const;

/** The sections of an old Word file: their pages, columns, numbers and headers. */
export class Sections {
	/** Headers of a section without text, which count for the next one. */
	private heads: string[] = [];
	/** Up to where headers were read: none is read twice. */
	private headed = 0;

	constructor(
		private readonly file: DocFile,
		private readonly out: DocxOut,
		private readonly writeStory: WriteStory,
		private readonly hasFacingPages: boolean,
	) {}
	/** The sections by the place of their last sign, and the last one, which ends the document. */
	read(mainLength: number): { ends: Map<number, string>; last: string } {
		const sections = this.file.places(6, 12);
		const ends = new Map<number, string>();
		let last = '';
		let from = 0;
		const count = Math.max(1, Math.min(sections.count, 5000));
		for (let index = 0; index < count; index++) {
			const end = index === count - 1 ? mainLength : Math.min(mainLength, sections.placeOf(index + 1));
			const sectionXml = this.section(
				sections.count ? u32(sections.item(index), 2) : 0xffffffff,
				index,
				index < count - 1 && end <= from,
			);
			if (index === count - 1) {
				last = sectionXml;
			} else if (end > from) {
				ends.set(end - 1, sectionXml);
				from = end;
			}
		}
		return { ends, last };
	}
	private section(fileOffset: number, index: number, isEmpty: boolean): string {
		const { main } = this.file;
		const look = new SectionLook();
		if (fileOffset !== 0xffffffff) {
			forEachChange(slice(main, fileOffset + 2, u16(main, fileOffset)), (code, operand) => look.change(code, operand));
		}
		const sectionXml = look.finish(this.file.table(31));
		return `<w:sectPr>${this.references(index, isEmpty).join('')}${sectionXml}</w:sectPr>`;
	}
	private references(index: number, isEmpty: boolean): string[] {
		const headerPlaces = this.file.table(11);
		const headerStart = this.file.start(2);
		const references = HEADER_SLOTS.map(([kind, type], slot) => {
			const offset = (6 + index * 6 + slot) * 4;
			const from = u32(headerPlaces, offset);
			const to = Math.min(this.file.length(2), u32(headerPlaces, offset + 4));
			if (offset + 8 > headerPlaces.length || to - from < 2 || from < this.headed || (type === 'even' && !this.hasFacingPages)) {
				return '';
			}
			this.headed = to;
			const flow = this.out.newHead(kind);
			this.writeStory({ flow, base: headerStart, boxed: false }, headerStart + from, headerStart + to - 1);
			return this.out.addHead(kind, type, flow);
		}).map((reference, slot) => reference || this.heads[slot] || '');
		this.heads = isEmpty ? references : [];
		return references;
	}
}
/** What a section says of its pages, gathered change by change. */
class SectionLook {
	private readonly pageSize: XmlAttributes = { w: 12240, h: 15840 };
	private readonly margins: XmlAttributes = { top: 1440, right: 1800, bottom: 1440, left: 1800, header: 720, footer: 720, gutter: 0 };
	private readonly section: Props = { pgSz: this.pageSize, pgMar: this.margins };
	private readonly pageNumbers: XmlAttributes = {};
	private readonly cols: XmlAttributes = { space: 720 };
	private readonly widths: number[] = [];
	private readonly gaps: number[] = [];
	private readonly grid: XmlAttributes = {};
	private readonly lineNumbers: XmlAttributes = {};
	private readonly borders: string[] = [];
	private isEven = true;
	private restarts = false;
	private hasFirstPage = false;
	private borderFlags = 0;

	change(code: number, operand: Buffer): void {
		this.changePage(code, operand);
		this.changeColumns(code, operand);
		this.changeNumbers(code, operand);
		this.changeNotes(code, operand);
	}
	private changePage(code: number, operand: Buffer): void {
		const value = u16(operand, 0);
		switch (code) {
			case 0x3009:
				this.section.type = { val: ['continuous', 'nextColumn', 'nextPage', 'evenPage', 'oddPage'][operand[0]] ?? 'nextPage' };
				break;
			case 0xb01f:
				this.pageSize.w = value;
				break;
			case 0xb020:
				this.pageSize.h = value;
				break;
			case 0x301d:
				if (operand[0] === 2) {
					this.pageSize.orient = 'landscape';
				}
				break;
			case 0xb021:
				this.margins.left = value;
				break;
			case 0xb022:
				this.margins.right = value;
				break;
			case 0x9023:
				this.margins.top = i16(operand, 0);
				break;
			case 0x9024:
				this.margins.bottom = i16(operand, 0);
				break;
			case 0xb025:
				this.margins.gutter = value;
				break;
			case 0xb017:
				this.margins.header = value;
				break;
			case 0xb018:
				this.margins.footer = value;
				break;
			case 0x301a:
				if (operand[0]) {
					this.section.vAlign = { val: ['top', 'center', 'both', 'bottom'][operand[0]] ?? 'top' };
				}
				break;
			case 0x3228:
				if (operand[0]) {
					this.section.bidi = {};
				}
				break;
			case 0x322a:
				if (operand[0]) {
					this.section.rtlGutter = {};
				}
				break;
			case 0x5033:
				if (value === 1 || value === 3) {
					this.section.textDirection = { val: value === 1 ? 'tbRl' : 'btLr' };
				}
				break;
			case 0x702b:
			case 0x702c:
			case 0x702d:
			case 0x702e:
				this.setPageBorder(code - 0x702b, oldBorderAt(operand, 0));
				break;
			case 0xd234:
			case 0xd235:
			case 0xd236:
			case 0xd237:
				this.setPageBorder(code - 0xd234, borderAt(operand, 0));
				break;
			case 0x522f:
				this.borderFlags = value;
				break;
			case 0x300a:
				this.hasFirstPage = !!operand[0];
				break;
		}
	}
	private setPageBorder(side: number, border: XmlAttributes | undefined): void {
		if (border && border.val !== 'nil') {
			this.borders[side] = propsXml({ [SIDES[side]]: border }, 'row');
		}
	}
	private changeColumns(code: number, operand: Buffer): void {
		const value = u16(operand, 0);
		switch (code) {
			case 0x500b:
				this.cols.num = Math.min(45, value + 1);
				break;
			case 0x900c:
				this.cols.space = value;
				break;
			case 0x3005:
				this.isEven = !!operand[0];
				break;
			case 0xf203:
				this.widths[operand[0]] = u16(operand, 1);
				break;
			case 0xf204:
				this.gaps[operand[0]] = u16(operand, 1);
				break;
			case 0x3019:
				if (operand[0]) {
					this.cols.sep = 1;
				}
				break;
		}
	}
	/** The numbers of pages and lines, and the grid that the text stands on. */
	private changeNumbers(code: number, operand: Buffer): void {
		const value = u16(operand, 0);
		switch (code) {
			case 0x300e:
				if (operand[0]) {
					this.pageNumbers.fmt = numberFormat(operand[0]);
				}
				break;
			case 0x3011:
				this.restarts = !!operand[0];
				break;
			case 0x501c:
				this.pageNumbers.start = value;
				break;
			case 0x7044:
				this.pageNumbers.start = u32(operand, 0);
				break;
			case 0x5032:
				this.grid.type = [undefined, 'linesAndChars', 'lines', 'snapToChars'][value];
				break;
			case 0x9031:
				this.grid.linePitch = value;
				break;
			case 0x7030:
				this.grid.charSpace = i32(operand, 0) || undefined;
				break;
			case 0x5015:
				if (value) {
					this.lineNumbers.countBy = value;
				}
				break;
			case 0x3013:
				this.lineNumbers.restart = ['newPage', 'newSection', 'continuous'][operand[0]];
				break;
			case 0x9016:
				this.lineNumbers.distance = value || undefined;
				break;
			case 0x501b:
				this.lineNumbers.start = value || undefined;
				break;
		}
	}
	private changeNotes(code: number, operand: Buffer): void {
		const { section } = this;
		const value = u16(operand, 0);
		switch (code) {
			case 0x303c:
				section['footnotePr/numRestart'] = { val: ['continuous', 'eachSect', 'eachPage'][operand[0]] ?? 'continuous' };
				break;
			case 0x503f:
				section['footnotePr/numStart'] = { val: value || 1 };
				break;
			case 0x5040:
				section['footnotePr/numFmt'] = { val: numberFormat(value) };
				break;
			case 0x303e:
				section['endnotePr/numRestart'] = { val: operand[0] ? 'eachSect' : 'continuous' };
				break;
			case 0x5041:
				section['endnotePr/numStart'] = { val: value || 1 };
				break;
			case 0x5042:
				section['endnotePr/numFmt'] = { val: numberFormat(value) };
				break;
		}
	}
	/** The section's properties. `docProps`: those of the whole document, which say how its notes are counted. */
	finish(docProps: Buffer): string {
		const { section, pageSize, pageNumbers, lineNumbers, grid, borders, borderFlags, cols, widths, gaps } = this;
		for (const side of ['w', 'h']) {
			if (+pageSize[side]! < 144) {
				pageSize[side] = side === 'w' ? 12240 : 15840;
			}
		}
		if (!this.restarts) {
			delete pageNumbers.start;
		}
		if (Object.keys(pageNumbers).length) {
			section.pgNumType = pageNumbers;
		}
		if (lineNumbers.countBy) {
			section.lnNumType = lineNumbers;
		}
		if (grid.linePitch) {
			section.docGrid = grid;
		}
		if (borders.length) {
			section.pgBorders = `<w:pgBorders${[' ', ' w:display="firstPage"', ' w:display="notFirstPage"'][borderFlags & 7]?.trimEnd() ?? ''}${borderFlags & 8 ? ' w:zOrder="back"' : ''}${(borderFlags >> 5) & 7 ? ' w:offsetFrom="page"' : ''}>${borders.join('')}</w:pgBorders>`;
		}
		section.cols =
			this.isEven || !(+(cols.num ?? 1) > 1)
				? cols
				: `<w:cols w:num="${cols.num}" w:equalWidth="0"${cols.sep ? ' w:sep="1"' : ''}>${Array.from({ length: +cols.num! }, (_, col) => `<w:col w:w="${widths[col] || 720}"${col + 1 < +cols.num! ? ` w:space="${gaps[col] ?? 0}"` : ''}/>`).join('')}</w:cols>`;
		if (this.hasFirstPage) {
			section.titlePg = {};
		}
		this.addNoteProps('footnotePr', u16(docProps, 2) & 3, u16(docProps, 2) >> 2, (u16(docProps, 0x36) >> 2) & 15, 0);
		this.addNoteProps('endnotePr', u16(docProps, 0x34) & 3, u16(docProps, 0x34) >> 2, (u16(docProps, 0x36) >> 6) & 15, 2);
		return propsXml(section, 's');
	}
	private addNoteProps(element: string, restartCode: number, start: number, format: number, defaultFormat: number): void {
		const { section } = this;
		if (restartCode) {
			section[`${element}/numRestart`] ??= { val: restartCode === 1 ? 'eachSect' : 'eachPage' };
		}
		if (start > 1) {
			section[`${element}/numStart`] ??= { val: start };
		}
		if (format !== defaultFormat) {
			section[`${element}/numFmt`] ??= { val: numberFormat(format) };
		}
	}
}
