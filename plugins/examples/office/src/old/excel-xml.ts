import { attribute, childrenNamed, localName, parseXml, tagOf, textOf, walk, Xml } from '../core/xml';
import { cellName, parseArea } from '../engine/formula';
import { forFile } from '../engine/spelling';
import { serial } from '../engine/values';
import { rgbOf } from './css';
import { attributesOf } from './ods-styles';
import { widthInLetters } from './table-values';
import { Attrs, borderXml, fillXml, fontXml, SheetOut, Value, XlsxOut } from './xlsx-out';

/** Excel's own xml of 2003. */
export function readExcelXml(text: string, workbook: XlsxOut): void {
	new ExcelXml(text, workbook).read();
}
const LINE_STYLES: Record<string, string> = {
	Continuous0: 'hair',
	Continuous1: 'thin',
	Continuous2: 'medium',
	Continuous3: 'thick',
	Dash1: 'dashed',
	Dash2: 'mediumDashed',
	Dot1: 'dotted',
	DashDot1: 'dashDot',
	DashDot2: 'mediumDashDot',
	DashDotDot1: 'dashDotDot',
	DashDotDot2: 'mediumDashDotDot',
	SlantDashDot2: 'slantDashDot',
	Double3: 'double',
};
const FORMATS: Record<string, string> = {
	'General Number': 'General',
	'General Date': 'yyyy/m/d h:mm',
	'Short Date': 'yyyy/m/d',
	'Medium Date': 'd-mmm-yy',
	'Long Date': 'yyyy/m/d',
	'Short Time': 'h:mm',
	'Medium Time': 'h:mm AM/PM',
	'Long Time': 'h:mm:ss AM/PM',
	Currency: '#,##0.00',
	'Euro Currency': '[$€] #,##0.00',
	Fixed: '0.00',
	Standard: '#,##0.00',
	Percent: '0.00%',
	Scientific: '0.00E+00',
	'Yes/No': '"Yes";"Yes";"No"',
	'True/False': '"True";"True";"False"',
	'On/Off': '"On";"On";"Off"',
};
const HORIZONTAL: Record<string, string> = {
	Left: 'left',
	Center: 'center',
	Right: 'right',
	Fill: 'fill',
	Justify: 'justify',
	CenterAcrossSelection: 'centerContinuous',
	Distributed: 'distributed',
};
const VERTICAL: Record<string, string> = { Top: 'top', Center: 'center', Justify: 'justify', Distributed: 'distributed' };

class ExcelXml {
	private readonly root: Xml;
	private readonly styles: Map<string, Xml>;
	private readonly looks = new Map<string, number>();

	constructor(
		text: string,
		private readonly workbook: XlsxOut,
	) {
		this.root = parseXml(text.replace(/^\ufeff?\s*/, '').replace(/<!DOCTYPE[^>]*>/, '')).children.find(
			element => localName(element) === 'Workbook',
		)!;
		this.styles = new Map(
			[...walk(this.root)]
				.filter(element => localName(element) === 'Style')
				.map(element => [attribute(element, 'ID') ?? '', element]),
		);
	}
	read(): void {
		this.lookOf('Default');
		for (const worksheet of childrenNamed(this.root, 'Worksheet')) {
			const sheet = this.workbook.addSheet(attribute(worksheet, 'Name') ?? `Sheet${this.workbook.sheets.length + 1}`);
			const table = childrenNamed(worksheet, 'Table')[0];
			this.readColumns(table, sheet);
			this.readRows(table, sheet);
			readSheetOptions(worksheet, sheet);
		}
		this.readNames();
	}

	// looks
	/** What a style says, group by group, with what it takes from those it stands on. */
	private inheritedStyle(id: string | undefined, descendants: readonly string[] = []): Record<string, Attrs> {
		const style = this.styles.get(id ?? 'Default');
		if (!style) {
			return {};
		}
		const parentId = attribute(style, 'Parent');
		const properties: Record<string, Attrs> =
			id && id !== 'Default'
				? {
						...(descendants.includes(id)
							? {} /* styles that stand on each other in a circle */
							: this.inheritedStyle(parentId, [...descendants, id])),
					}
				: {};
		for (const group of style.children) {
			properties[localName(group)] = {
				...properties[localName(group)],
				...Object.fromEntries(
					Object.entries(attributesOf(tagOf(group))).map(([name, value]) => [name.replace(/^\w+:/, ''), value]),
				),
			};
			if (localName(group) === 'Borders') {
				for (const border of childrenNamed(group, 'Border')) {
					properties[`Border${attribute(border, 'Position')}`] = {
						style: `${attribute(border, 'LineStyle')}${attribute(border, 'Weight') ?? '1'}`,
						color: attribute(border, 'Color'),
					};
				}
			}
		}
		return properties;
	}
	private lookOf(id: string | undefined): number {
		const key = id ?? 'Default';
		const known = this.looks.get(key);
		if (known !== undefined) {
			return known;
		}
		const style = this.inheritedStyle(key);
		const font = style.Font ?? {};
		const alignment = style.Alignment ?? {};
		const formatName = style.NumberFormat?.Format as string | undefined;
		const borderSide = (position: string) => {
			const border = style[`Border${position}`];
			const lineStyle = border && LINE_STYLES[String(border.style)];
			return lineStyle ? { style: lineStyle, color: rgbOf(border.color as string) } : undefined;
		};
		const rotation = +(alignment.Rotate ?? 0);
		const lookId = this.workbook.lookId({
			font: fontXml({
				name: String(font.FontName ?? 'Arial'),
				size: +(font.Size ?? 10),
				bold: font.Bold === '1',
				italic: font.Italic === '1',
				strike: font.StrikeThrough === '1',
				line:
					font.Underline && font.Underline !== 'None' ? (/Double/.test(String(font.Underline)) ? 'double' : 'single') : undefined,
				raise: font.VerticalAlign === 'Superscript' ? 'superscript' : font.VerticalAlign === 'Subscript' ? 'subscript' : undefined,
				color: rgbOf(font.Color as string),
			}),
			fill:
				style.Interior && style.Interior.Pattern !== 'None' && style.Interior.Color
					? fillXml('solid', rgbOf(style.Interior.Color as string))
					: undefined,
			border: borderXml({
				left: borderSide('Left'),
				right: borderSide('Right'),
				top: borderSide('Top'),
				bottom: borderSide('Bottom'),
			}),
			format: formatName === undefined ? undefined : (FORMATS[formatName] ?? formatName),
			align: {
				horizontal: HORIZONTAL[String(alignment.Horizontal)],
				vertical: VERTICAL[String(alignment.Vertical)],
				wrapText: alignment.WrapText === '1' ? 1 : undefined,
				indent: +(alignment.Indent ?? 0) || undefined,
				textRotation: rotation ? (rotation < 0 ? 90 - rotation : rotation) : alignment.VerticalText === '1' ? 255 : undefined,
			},
			open: style.Protection?.Protected === '0',
		});
		this.looks.set(key, lookId);
		return lookId;
	}

	// cells
	private readColumns(table: Xml | undefined, sheet: SheetOut): void {
		let col = 0;
		for (const column of childrenNamed(table, 'Column')) {
			col = +(attribute(column, 'Index') ?? col + 1) - 1;
			const span = +(attribute(column, 'Span') ?? 0);
			const width = attribute(column, 'Width');
			sheet.cols.push({
				min: col + 1,
				max: col + span + 1,
				width: width ? widthInLetters(+width) : 9.14,
				customWidth: width ? 1 : undefined,
				hidden: attribute(column, 'Hidden') === '1' ? 1 : undefined,
				style: attribute(column, 'StyleID') ? this.lookOf(attribute(column, 'StyleID')) || undefined : undefined,
			});
			col += span + 1;
		}
	}
	private readRows(table: Xml | undefined, sheet: SheetOut): void {
		let row = 0;
		for (const rowElement of childrenNamed(table, 'Row')) {
			row = +(attribute(rowElement, 'Index') ?? row + 1) - 1;
			const span = +(attribute(rowElement, 'Span') ?? 0);
			const height = attribute(rowElement, 'Height');
			const isHidden = attribute(rowElement, 'Hidden') === '1';
			if (height || isHidden) {
				for (let offset = 0; offset <= span; offset++) {
					sheet.rows.set(row + offset, {
						ht: height,
						customHeight: height && attribute(rowElement, 'AutoFitHeight') === '0' ? 1 : undefined,
						hidden: isHidden ? 1 : undefined,
					});
				}
			}
			let col = 0;
			for (const cell of childrenNamed(rowElement, 'Cell')) {
				col = +(attribute(cell, 'Index') ?? col + 1) - 1;
				this.readCell(cell, attribute(cell, 'StyleID') ?? attribute(rowElement, 'StyleID'), sheet, row, col);
				col += +(attribute(cell, 'MergeAcross') ?? 0) + 1;
			}
			row += span + 1;
		}
	}
	private readCell(cell: Xml, styleId: string | undefined, sheet: SheetOut, row: number, col: number): void {
		const across = +(attribute(cell, 'MergeAcross') ?? 0);
		const down = +(attribute(cell, 'MergeDown') ?? 0);
		const formula = attribute(cell, 'Formula');
		const value = this.valueOf(childrenNamed(cell, 'Data')[0], !!formula);
		if (across || down) {
			sheet.merges.push(`${cellName(row, col)}:${cellName(row + down, col + across)}`);
		}
		const target = attribute(cell, 'HRef');
		const note = childrenNamed(cell, 'Comment')[0];
		if (target) {
			sheet.links.push({
				area: { r1: row, r2: row, c1: col, c2: col },
				to: target[0] === '#' ? `#${fromR1C1(target.slice(1), row, col)}` : target,
			});
		}
		if (note) {
			sheet.ops.push({ t: 'note', s: sheet.id, r: row, c: col, text: textOf(childrenNamed(note, 'Data')[0]) });
		}
		sheet.put(
			row,
			col,
			this.lookOf(styleId),
			value,
			formula === undefined ? undefined : forFile(fromR1C1(formula.replace(/^=/, ''), row, col)),
		);
	}
	private valueOf(data: Xml | undefined, hasFormula: boolean): Value | undefined {
		const text = textOf(data);
		const type = attribute(data, 'Type');
		const dateMatch = type === 'DateTime' ? /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):([\d.]+)/.exec(text) : null;
		/* below 0 it is before 1900 and stays a text; a time alone is written as 1899-12-31, which is 0 */
		const moment = dateMatch
			? serial(+dateMatch[1], +dateMatch[2], +dateMatch[3]) + (+dateMatch[4] + (+dateMatch[5] + +dateMatch[6] / 60) / 60) / 24
			: -1;
		return !data
			? undefined
			: type === 'Number'
				? +text
				: type === 'Boolean'
					? text === '1'
					: type === 'Error'
						? { err: text }
						: moment >= 0
							? moment
							: hasFormula
								? text
								: { text: this.workbook.textIndex(text) };
	}
	private readNames(): void {
		for (const range of [...walk(this.root)].filter(element => localName(element) === 'NamedRange')) {
			const name = attribute(range, 'Name');
			const target = attribute(range, 'RefersTo');
			if (name && target && !/^_FilterDatabase$/.test(name)) {
				this.workbook.addName(name, fromR1C1(target.replace(/^=/, ''), 0, 0));
			}
		}
	}
}
/** Places counted from the cell (`R[-1]C2`) by their names. */
function fromR1C1(formula: string, row: number, col: number): string {
	return formula.replace(
		/"(?:[^"]|"")*"|'(?:[^']|'')*'!|(?<![\w.$])R(\[-?\d+\]|\d+)?C(\[-?\d+\]|\d+)?(?![\w.(])|(?<![\w.$])R(\[-?\d+\]|\d+)?:R(\[-?\d+\]|\d+)?(?![\w.(])|(?<![\w.$])C(\[-?\d+\]|\d+)?:C(\[-?\d+\]|\d+)?(?![\w.(])/g,
		(all, rowPart: string, colPart: string, firstRow: string, lastRow: string, firstCol: string, lastCol: string) => {
			const place = (part: string | undefined, origin: number) =>
				part === undefined
					? { n: origin, d: '' }
					: part[0] === '['
						? { n: origin + +part.slice(1, -1), d: '' }
						: { n: +part - 1, d: '$' };
			const colName = (index: number) => cellName(0, index).slice(0, -1);
			if (/^["']/.test(all)) {
				return all;
			}
			if (all.includes(':')) {
				if (all[0] === 'R') {
					const first = place(firstRow, row);
					const last = place(lastRow, row);
					return `${first.d}${first.n + 1}:${last.d}${last.n + 1}`;
				}
				const first = place(firstCol, col);
				const last = place(lastCol, col);
				return `${first.d}${colName(first.n)}:${last.d}${colName(last.n)}`;
			}
			const rowPlace = place(rowPart, row);
			const colPlace = place(colPart, col);
			return rowPlace.n < 0 || colPlace.n < 0 ? '#REF!' : `${colPlace.d}${colName(colPlace.n)}${rowPlace.d}${rowPlace.n + 1}`;
		},
	);
}
function readSheetOptions(worksheet: ReturnType<typeof childrenNamed>[number], sheet: SheetOut): void {
	const sheetOptions = childrenNamed(worksheet, 'WorksheetOptions')[0];
	const numberIn = (name: string) => +textOf(childrenNamed(sheetOptions, name)[0]) || 0;
	const frozenCols = numberIn('SplitVertical');
	const frozenRows = numberIn('SplitHorizontal');
	if (sheetOptions && childrenNamed(sheetOptions, 'FreezePanes').length && (frozenCols || frozenRows)) {
		sheet.pane = {
			xSplit: frozenCols || undefined,
			ySplit: frozenRows || undefined,
			topLeftCell: cellName(
				frozenRows ? numberIn('TopRowBottomPane') || frozenRows : 0,
				frozenCols ? numberIn('LeftColumnRightPane') || frozenCols : 0,
			),
			activePane: frozenCols && frozenRows ? 'bottomRight' : frozenCols ? 'topRight' : 'bottomLeft',
			state: 'frozen',
		};
	}
	if (sheetOptions && childrenNamed(sheetOptions, 'DoNotDisplayGridlines').length) {
		sheet.view.showGridLines = 0;
	}
	const visibility = textOf(childrenNamed(sheetOptions, 'Visible')[0]);
	if (/^Sheet/.test(visibility)) {
		sheet.state = visibility === 'SheetHidden' ? 'hidden' : 'veryHidden';
	}
	const filterRange = attribute(childrenNamed(worksheet, 'AutoFilter')[0], 'Range');
	const area = filterRange && parseArea(fromR1C1(filterRange, 0, 0).replace(/\$/g, ''));
	if (area) {
		sheet.filter = `${cellName(area.r1, area.c1)}:${cellName(area.r2, area.c2)}`;
	}
}
