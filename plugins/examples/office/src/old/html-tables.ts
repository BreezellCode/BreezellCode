import { unescapeXml } from '../core/escape';
import { cellName } from '../engine/formula';
import { rgbOf, pointsOf, rulesOf, styleOf } from './css';
import { Props, attributesOf } from './ods-styles';
import { guessValue, widthInLetters, storedValue } from './table-values';
import { Attrs, borderXml, fillXml, fontXml, SheetOut, Side, XlsxOut } from './xlsx-out';

const PLAIN = { font: fontXml({ name: 'Calibri', size: 11 }) };
/** The tables of a web page, one under the other on one sheet. */
export function readHtmlTables(text: string, workbook: XlsxOut): void {
	new HtmlTables(text, workbook).read();
}
interface OpenCell {
	r: number;
	c: number;
	look: Attrs;
	head: boolean;
	text: string;
	bold: boolean;
}
class HtmlTables {
	private readonly css: Map<string, Attrs>;
	private readonly sheet: SheetOut;
	private row = -1;
	private col = 0;
	private cell: OpenCell | undefined;
	private rowStyle: Attrs = {};
	private readonly coveredCells = new Set<string>();
	private readonly widths = new Map<number, number>();

	constructor(
		private readonly text: string,
		private readonly workbook: XlsxOut,
	) {
		this.css = rulesOf(text);
		this.sheet = workbook.addSheet(
			(/<x:Name>([^<]*)</.exec(text)?.[1] ?? 'Sheet1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sheet1',
		);
		workbook.lookId(PLAIN);
	}
	read(): void {
		const body = this.text.replace(/<!--[^]*?-->|<(script|style|title|xml)\b[^]*?<\/\1>|<[!?][^>]*>/gi, '');
		const tagOrText = /<(\/?)([a-z][\w:]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/gi;
		for (const match of body.matchAll(tagOrText)) {
			if (match[4] !== undefined) {
				this.readText(match[4]);
			} else {
				this.readTag(match[2].toLowerCase(), !!match[1], match[1] ? {} : attributesIn(match[3]));
			}
		}
		this.finishCell();
		for (const [col, width] of [...this.widths].sort((first, second) => first[0] - second[0])) {
			this.sheet.cols.push({ min: col + 1, max: col + 1, width: widthInLetters(width), customWidth: 1 });
		}
	}
	/** Text in a cell belongs to it; the first text before all tables is a title. */
	private readText(text: string): void {
		if (this.cell) {
			this.cell.text += text;
		} else if (text.trim() && this.row < 0 && !/^\s*(&nbsp;\s*)*$/.test(text)) {
			this.row++;
			this.sheet.put(this.row, 0, 0, storedValue(this.workbook, unescapeXml(text).trim()));
		}
	}
	private readTag(name: string, isEnd: boolean, attributes: Props): void {
		const { cell } = this;
		if (name === 'table') {
			this.finishCell();
			if (!isEnd && this.row >= 0) {
				this.row++;
			}
		} else if (name === 'tr') {
			this.finishCell();
			if (!isEnd) {
				this.startRow(attributes);
			}
		} else if (name === 'td' || name === 'th') {
			this.finishCell();
			if (!isEnd) {
				this.startCell(name, attributes);
			}
		} else if (cell && (name === 'br' || ((name === 'p' || name === 'div') && cell.text.trim() && !isEnd))) {
			cell.text += '\u0001';
		} else if (cell && (name === 'b' || name === 'strong') && !isEnd) {
			cell.bold = true;
		} else if (cell && name === 'font' && attributes.color) {
			cell.look = { ...cell.look, color: attributes.color };
		} else if (cell && name === 'a' && attributes.href && /^(https?|mailto):/i.test(attributes.href)) {
			this.sheet.links.push({ area: { r1: cell.r, r2: cell.r, c1: cell.c, c2: cell.c }, to: attributes.href });
		}
	}
	private startRow(attributes: Props): void {
		this.row++;
		this.col = 0;
		this.rowStyle = this.styleFor('tr', attributes, ['tr']);
		const height = pointsOf((this.rowStyle.height ?? attributes.height) as string);
		if (height) {
			this.sheet.rows.set(this.row, { ht: height, customHeight: 1 });
		}
	}
	private startCell(name: string, attributes: Props): void {
		if (this.row < 0) {
			this.row = 0;
		}
		const { row, coveredCells, widths } = this;
		while (coveredCells.has(`${row},${this.col}`)) {
			this.col++;
		}
		const { col } = this;
		const colSpan = Math.min(500, +(attributes.colspan ?? 1) || 1);
		const rowSpan = Math.min(5000, +(attributes.rowspan ?? 1) || 1);
		const width = pointsOf(attributes.width) ?? pointsOf(this.styleFor(name, attributes, []).width as string);
		if (colSpan > 1 || rowSpan > 1) {
			this.sheet.merges.push(`${cellName(row, col)}:${cellName(row + rowSpan - 1, col + colSpan - 1)}`);
			for (let rowOffset = 0; rowOffset < rowSpan; rowOffset++) {
				for (let colOffset = 0; colOffset < colSpan; colOffset++) {
					coveredCells.add(`${row + rowOffset},${col + colOffset}`);
				}
			}
		} else if (width && !/%/.test(attributes.width ?? '')) {
			widths.set(col, Math.max(widths.get(col) ?? 0, width));
		}
		this.cell = {
			r: row,
			c: col,
			look: { ...this.css.get('table'), ...this.rowStyle, ...this.styleFor(name, attributes, [name]) },
			head: name === 'th',
			text: '',
			bold: false,
		};
		this.col += colSpan;
	}
	/** What an element says of its look: the page's rules for these tags, those for its classes, its attributes, its own style. */
	private styleFor(name: string, attributes: Props, tags: string[]): Attrs {
		const { css } = this;
		return {
			...Object.assign({}, ...tags.map(tag => css.get(tag))),
			...Object.assign(
				{},
				...(attributes.class ?? '')
					.split(/\s+/)
					.flatMap(className => [css.get(`.${className.toLowerCase()}`), css.get(`${name}.${className.toLowerCase()}`)]),
			),
			...(attributes.bgcolor ? { background: attributes.bgcolor } : {}),
			...(attributes.align ? { 'text-align': attributes.align.toLowerCase() } : {}),
			...(attributes.valign ? { 'vertical-align': attributes.valign.toLowerCase() } : {}),
			...styleOf(attributes.style ?? ''),
		};
	}
	private finishCell(): void {
		const { cell } = this;
		if (!cell) {
			return;
		}
		const { look } = cell;
		const cellText = shownText(cell.text);
		const msoFormat = excelFormat(look);
		const guessed = guessValue(cellText);
		const isTextFormat = msoFormat === '@';
		const value = isTextFormat ? cellText || undefined : guessed.v;
		const background = rgbOf(String(look['background-color'] ?? look.background ?? ''));
		const side = borderSide(look);
		const lookId = this.workbook.lookId({
			font: fontXml({
				name: String(look['font-family'] ?? 'Calibri')
					.split(',')[0]
					.replace(/["']/g, ''),
				size: pointsOf(look['font-size'] as string) ?? 11,
				bold: cell.head || cell.bold || /bold|[6-9]00/.test(String(look['font-weight'] ?? '')),
				italic: /italic/.test(String(look['font-style'] ?? '')),
				line: /underline/.test(String(look['text-decoration'] ?? '')) ? 'single' : undefined,
				color: rgbOf(look.color as string),
			}),
			fill: background && background !== 'FFFFFF' ? fillXml('solid', background) : undefined,
			border: side && borderXml({ left: side, right: side, top: side, bottom: side }),
			format: isTextFormat
				? '@'
				: msoFormat && !/^General$/i.test(msoFormat) && typeof value === 'number'
					? msoFormat
					: guessed.format,
			align: {
				horizontal: /^(left|center|right)$/.exec(String(look['text-align'] ?? (cell.head ? 'center' : '')))?.[0],
				vertical: ({ top: 'top', middle: 'center' } as Record<string, string>)[String(look['vertical-align'] ?? '')],
				wrapText: cellText.includes('\n') ? 1 : undefined,
			},
		});
		this.sheet.put(cell.r, cell.c, lookId, storedValue(this.workbook, value));
		this.cell = undefined;
	}
}
const attributesIn = (tag: string): Props =>
	attributesOf(
		tag.replace(/\s([\w:-]+)\s*=\s*([^\s"'>]+)/g, ' $1="$2"').replace(/\s([\w:-]+)=/g, (_, name: string) => ` ${name.toLowerCase()}=`),
	);
/** Line ends of the page are spaces; those that it means (kept as \u0001) are line ends. */
const shownText = (text: string): string =>
	unescapeXml(text.replace(/&nbsp;/g, '\u00a0'))
		.replace(/[ \t\r\n]+/g, ' ')
		.replace(/ ?\u0001 ?/g, '\n')
		.replace(/\u00a0/g, ' ')
		.trim();
/** The number format that Excel itself writes into its pages. */
const excelFormat = (look: Attrs): string =>
	String(look['mso-number-format'] ?? '')
		.replace(/^"|"$/g, '')
		.replace(/\\([\da-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
		.replace(/\\(.)/g, '$1');
const borderSide = (look: Attrs): Side | undefined => {
	const borderColor = rgbOf(String(look['border-color'] ?? look.border ?? ''));
	return look.border && !/none|^0/.test(String(look.border))
		? {
				style: /double/.test(String(look.border)) ? 'double' : (pointsOf(String(look.border)) ?? 0.75) > 1 ? 'medium' : 'thin',
				color: borderColor,
			}
		: undefined;
};
