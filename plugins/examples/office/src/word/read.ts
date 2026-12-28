import { Mark, Node, Schema } from 'prosemirror-model';
import { attribute, innerOf, childNamed, childrenNamed, localName, numberAttribute, rawOf, tagOf, textOf, walk, Xml } from '../core/xml';
import { picture } from './looks';

export const EMU = 9525;
export const TWIP = 15;
/** The pieces of the file by the `src` of the nodes made from them. */
export type Source = { node: Node; el: Xml }[];
export type Relations = { get(id: string): { target: string; external?: boolean } | undefined };
const BLOCKS = /^(p|tbl|sdt|bookmarkStart|bookmarkEnd)$/;

const innerOfKid = (element: Xml, name: string): string => {
	const child = childNamed(element, name);
	return child ? innerOf(child) : '';
};

// --- tables ---

/** A row or cell with the content controls that are around it alone. */
interface Held {
	element: Xml;
	open: string;
	close: string;
}
interface TableCell {
	element: Xml;
	/** What stands in the file between the cell before and this one, and right after it. */
	pre: string;
	post: string;
	col: number;
	span: number;
	rows: number;
	/** The cells under it that it covers, as they are in the file. */
	below: string[];
}
interface TableRow {
	element: Xml;
	pre: string;
	end: string;
	/** Before its first cell, and after its last one. */
	head: string;
	post: string;
	cells: TableCell[];
	colCount: number;
	/** It does not begin or end where the table does. */
	isOffset: boolean;
}
/** A content control around one row or cell goes along with it; anything else around them is too much for an editor. */
function unwrapped(outer: Xml, name: string): Held | undefined {
	let inner = outer;
	let open = '';
	let close = '';
	while (localName(inner) === 'sdt') {
		const content = childNamed(inner, 'sdtContent');
		if (!content || content.children.length !== 1) {
			return undefined;
		}
		open += inner.source.slice(inner.start, content.open);
		close = inner.source.slice(content.close, inner.end) + close;
		inner = content.children[0];
	}
	return localName(inner) === name ? { element: inner, open, close } : undefined;
}
const TOO_MUCH = /^(sdt|customXml|ins|del|moveFrom|moveTo|AlternateContent)$/;
const canBeEdited = (table: Xml): boolean =>
	table.children.every(child => {
		const row = unwrapped(child, 'tr');
		return row
			? row.element.children.every(inRow => {
					const cell = unwrapped(inRow, 'tc');
					return cell ? cell.element.children.some(block => localName(block) === 'p') : !TOO_MUCH.test(localName(inRow));
				})
			: !TOO_MUCH.test(localName(child));
	});
/** The rows of a table, and what stands after the last one. */
function rowsOf(table: Xml): { rows: TableRow[]; tail: string } {
	const rows: TableRow[] = [];
	/** The merged cell that reaches down to here, for each column. */
	const openCells: (TableCell | undefined)[] = [];
	let between = '';
	for (const child of table.children) {
		if (/^(tblPr|tblGrid)$/.test(localName(child))) {
			continue;
		}
		const held = unwrapped(child, 'tr');
		if (held) {
			rows.push(readRow(held, between, openCells));
			between = '';
		} else {
			between += rawOf(child);
		}
	}
	return { rows, tail: between };
}
function readRow(held: Held, between: string, openCells: (TableCell | undefined)[]): TableRow {
	const properties = childNamed(held.element, 'trPr');
	const row: TableRow = {
		element: held.element,
		pre: between + held.open,
		end: held.close,
		head: '',
		post: '',
		cells: [],
		colCount: 0,
		isOffset: !!childNamed(properties, 'gridBefore') || !!childNamed(properties, 'gridAfter'),
	};
	let col = 0;
	let loose = '';
	let isBeforeCells = true;
	for (const child of held.element.children) {
		const heldCell = unwrapped(child, 'tc');
		if (!heldCell) {
			if (isBeforeCells) {
				row.head += rawOf(child);
			} else {
				loose += rawOf(child);
			}
			continue;
		}
		isBeforeCells = false;
		loose += heldCell.open;
		const cellProperties = childNamed(heldCell.element, 'tcPr');
		const span = Math.max(1, Math.min(63, numberAttribute(childNamed(cellProperties, 'gridSpan'), 'val') ?? 1));
		const merge = childNamed(cellProperties, 'vMerge');
		const isMergeStart = !!merge && attribute(merge, 'val') === 'restart';
		const above = openCells[col];
		if (merge && !isMergeStart && above && above.col === col && above.span === span) {
			above.rows++;
			above.below.push(loose + rawOf(heldCell.element) + heldCell.close);
		} else {
			const cell: TableCell = { element: heldCell.element, pre: loose, post: heldCell.close, col, span, rows: 1, below: [] };
			row.cells.push(cell);
			for (let i = 0; i < span; i++) {
				openCells[col + i] = isMergeStart ? cell : undefined;
			}
		}
		loose = '';
		col += span;
	}
	row.post = loose;
	row.colCount = col;
	return row;
}

/** Makes nodes of the text of one part of the file: the body, a header, a note, or a text box. */
export class Reader {
	private hold: number;
	constructor(
		private readonly schema: Schema,
		private readonly rels: Relations,
		private readonly from: Source = [],
		hold = 1,
	) {
		this.hold = hold;
	}
	private keep(element: Xml, make: (src: number) => Node): Node {
		const src = this.from.length;
		this.from.push(undefined!);
		const node = make(src);
		this.from[src] = { node, el: element };
		return node;
	}
	/** The place in the source of a piece that is no node of the text itself, such as a whole header. */
	whole(element: Xml, make: (src: number) => Node): Node {
		return this.keep(element, make);
	}
	blocks(element: Xml, skipped?: Xml): Node[] {
		const { nodes } = this.schema;
		const found: Node[] = [];
		for (const child of element.children) {
			if (child === skipped) {
				continue;
			}
			const kind = localName(child);
			if (kind === 'p') {
				found.push(
					this.keep(child, src => {
						const properties = childNamed(child, 'pPr');
						const content: Node[] = [];
						this.inline(child, [], content);
						return nodes.para.create({ src, ppr: properties ? innerOf(properties) : '' }, content);
					}),
				);
				continue;
			}
			if (kind === 'tcPr') {
				continue;
			}
			if (kind === 'tbl') {
				const table = this.table(child);
				if (table) {
					found.push(table);
					continue;
				}
			}
			if (kind === 'sdt') {
				const content = childNamed(child, 'sdtContent');
				if (content?.children.length && content.children.every(inner => BLOCKS.test(localName(inner)))) {
					found.push(
						this.keep(child, src =>
							nodes.wrap.create(
								{
									src,
									open: child.source.slice(child.start, content.open),
									close: child.source.slice(content.close, child.end),
								},
								this.blocks(content),
							),
						),
					);
					continue;
				}
			}
			found.push(
				this.keep(child, src =>
					nodes.other.create({
						src,
						xml: rawOf(child),
						text: /^(bookmark|comment|perm|move|proof|customXml(Ins|Del|Move))/.test(kind)
							? ''
							: textOf(child).trim().slice(0, 2000) || kind,
					}),
				),
			);
		}
		return found;
	}
	private table(element: Xml): Node | undefined {
		if (!canBeEdited(element)) {
			return undefined;
		}
		const { rows, tail } = rowsOf(element);
		if (!rows.length) {
			return undefined;
		}
		const widths = childrenNamed(childNamed(element, 'tblGrid'), 'gridCol').map(column =>
			Math.round((numberAttribute(column, 'w') ?? 0) / TWIP),
		);
		const hasWidths = widths.length === rows[0].colCount && widths.every(width => width > 0);
		return this.keep(element, src =>
			this.schema.nodes.table.create(
				{
					src,
					tblpr: innerOfKid(element, 'tblPr'),
					grid: innerOfKid(element, 'tblGrid'),
					tail,
					odd: rows.some(row => row.isOffset || row.colCount !== rows[0].colCount),
				},
				rows.map(row => this.row(row, hasWidths ? widths : undefined)),
			),
		);
	}
	private row(row: TableRow, widths: number[] | undefined): Node {
		return this.keep(row.element, src =>
			this.schema.nodes.row.create(
				{ src, pre: row.pre, trpr: row.head, post: row.post, end: row.end },
				row.cells.map(cell => this.cell(cell, widths)),
			),
		);
	}
	private cell(cell: TableCell, widths: number[] | undefined): Node {
		return this.keep(cell.element, src =>
			this.schema.nodes.cell.create(
				{
					src,
					pre: cell.pre,
					post: cell.post,
					tcpr: innerOfKid(cell.element, 'tcPr'),
					colspan: cell.span,
					rowspan: cell.rows,
					below: cell.below,
					colwidth: widths ? widths.slice(cell.col, cell.col + cell.span) : null,
				},
				this.blocks(cell.element),
			),
		);
	}
	private inline(element: Xml, outerMarks: Mark[], into: Node[]): void {
		const {
			nodes: { bit, point },
			marks,
		} = this.schema;
		const putWhole = (child: Xml, kind: string, text = '') =>
			into.push(bit.create({ xml: rawOf(child), whole: true, kind, text }, null, outerMarks));
		const putGroup = (child: Xml, inner: Xml, from: number, kind: string, href = '') => {
			const before = into.length;
			const id = this.hold++;
			this.inline(
				inner,
				[
					...outerMarks,
					marks.hold.create({
						id,
						open: child.source.slice(child.start, from),
						close: child.source.slice(inner.close, child.end),
						kind,
						href,
					}),
				],
				into,
			);
			if (into.length === before) {
				putWhole(child, kind);
			}
		};
		for (const child of element.children) {
			const kind = localName(child);
			switch (kind) {
				case 'pPr':
				case 'proofErr':
				case 'sdtPr':
				case 'sdtEndPr':
				case 'smartTagPr':
				case 'customXmlPr':
					break;
				case 'r':
					this.run(child, outerMarks, into);
					break;
				case 'hyperlink': {
					const relation = this.rels.get(attribute(child, 'r:id') ?? '');
					const anchor = attribute(child, 'w:anchor');
					putGroup(
						child,
						child,
						child.open,
						'link',
						relation ? relation.target + (anchor ? `#${anchor}` : '') : anchor ? `#${anchor}` : '',
					);
					break;
				}
				case 'ins':
				case 'moveTo':
					putGroup(child, child, child.open, 'ins');
					break;
				case 'del':
				case 'moveFrom':
					putGroup(child, child, child.open, 'del');
					break;
				case 'sdt': {
					const inner = childNamed(child, 'sdtContent');
					if (inner) {
						putGroup(child, inner, inner.open, 'sdt');
					} else {
						putWhole(child, 'other');
					}
					break;
				}
				case 'smartTag':
				case 'customXml':
				case 'fldSimple':
				case 'dir':
				case 'bdo':
					putGroup(
						child,
						child,
						(childNamed(child, 'smartTagPr') ?? childNamed(child, 'customXmlPr'))?.end ?? child.open,
						kind === 'fldSimple' ? 'field' : '',
					);
					break;
				case 'oMath':
				case 'oMathPara':
					putWhole(child, 'math', textOf(child));
					break;
				case 'AlternateContent':
					putWhole(child, 'shape', boxText(child));
					break;
				default:
					if (/Start$|End$/.test(kind)) {
						into.push(point.create({ xml: rawOf(child), whole: true }, null, outerMarks));
					} else {
						putWhole(child, 'other', visibleText(child));
					}
			}
		}
	}
	private run(run: Xml, outerMarks: Mark[], into: Node[]): void {
		const {
			nodes: { br, bit, point },
			marks: schemaMarks,
		} = this.schema;
		const properties = childNamed(run, 'rPr');
		const rpr = properties ? innerOf(properties) : '';
		const marks = rpr ? [...outerMarks, schemaMarks.run.create({ rpr })] : outerMarks;
		let text = '';
		const flush = () => {
			if (text) {
				into.push(this.schema.text(text, marks));
				text = '';
			}
		};
		const put = (node: Node) => {
			flush();
			into.push(node);
		};
		for (const child of run.children) {
			const kind = localName(child);
			switch (kind) {
				case 'rPr':
				case 'lastRenderedPageBreak':
					break;
				case 't':
				case 'delText': {
					const words = textOf(child).replace(/[\r\n]+/g, ' ');
					text += attribute(child, 'xml:space') === 'preserve' ? words : words.trim();
					break;
				}
				case 'tab':
					text += '\t';
					break;
				case 'noBreakHyphen':
					text += '\u2011';
					break;
				case 'softHyphen':
					text += '\u00ad';
					break;
				case 'cr':
					put(br.create({ xml: rawOf(child) }, null, marks));
					break;
				case 'br': {
					const type = attribute(child, 'type');
					put(
						type === 'page' || type === 'column'
							? bit.create({ xml: rawOf(child), kind: type }, null, marks)
							: br.create({ xml: rawOf(child) }, null, marks),
					);
					break;
				}
				case 'fldChar':
				case 'instrText':
				case 'delInstrText':
					put(point.create({ xml: rawOf(child), whole: false }, null, marks));
					break;
				case 'sym': {
					const sign = String.fromCharCode(parseInt(attribute(child, 'char') ?? '2022', 16));
					put(
						bit.create(
							{ xml: rawOf(child), kind: 'sym', text: /[\uf000-\uf0ff]/.test(sign) ? picture(sign) : sign },
							null,
							marks,
						),
					);
					break;
				}
				case 'footnoteReference':
				case 'endnoteReference':
				case 'commentReference':
					put(
						bit.create(
							{ xml: rawOf(child), kind: kind.replace('Reference', ''), title: attribute(child, 'id') ?? '' },
							null,
							marks,
						),
					);
					break;
				case 'footnoteRef':
				case 'endnoteRef':
				case 'annotationRef':
					put(bit.create({ xml: rawOf(child), kind: 'ref' }, null, marks));
					break;
				case 'drawing':
				case 'pict':
				case 'object':
				case 'AlternateContent':
					put(this.drawing(child, marks));
					break;
				case 'ruby':
					put(
						bit.create(
							{
								xml: rawOf(child),
								kind: 'ruby',
								text: visibleText(childNamed(child, 'rubyBase') ?? child),
								title: visibleText(childNamed(child, 'rt') ?? child),
							},
							null,
							marks,
						),
					);
					break;
				default:
					put(bit.create({ xml: rawOf(child), kind: 'other' }, null, marks));
			}
		}
		flush();
	}
	private drawing(element: Xml, marks: readonly Mark[]): Node {
		const shown = localName(element) === 'AlternateContent' ? (childNamed(element, 'Choice') ?? element) : element;
		const inside = [...walk(shown)];
		const blips = inside.filter(child => localName(child) === 'blip');
		const oldPictures = inside.filter(child => localName(child) === 'imagedata');
		const id =
			blips.length === 1
				? attribute(blips[0], 'r:embed')
				: !blips.length && oldPictures.length === 1
					? attribute(oldPictures[0], 'r:id')
					: undefined;
		const relation = id ? this.rels.get(id) : undefined;
		const naming = inside.find(child => localName(child) === 'docPr');
		const alt = attribute(naming, 'descr') ?? attribute(naming, 'title') ?? '';
		if (relation && !relation.external && !inside.some(e => /^(txbxContent|wsp|wgp|wpc)$/.test(localName(e)))) {
			const extent = inside.find(child => localName(child) === 'extent');
			const style =
				attribute(
					inside.find(child => localName(child) === 'shape'),
					'style',
				) ?? '';
			const lengthOf = (name: string) => {
				const match = new RegExp(`(?:^|;)\\s*${name}:([\\d.]+)(pt|in|px)?`).exec(style);
				return match ? +match[1] * (match[2] === 'in' ? 96 : match[2] === 'px' ? 1 : 4 / 3) : 100;
			};
			return this.schema.nodes.pic.create(
				{
					xml: rawOf(element),
					part: relation.target,
					w: Math.max(1, Math.round(extent ? (numberAttribute(extent, 'cx') ?? 0) / EMU : lengthOf('width'))),
					h: Math.max(1, Math.round(extent ? (numberAttribute(extent, 'cy') ?? 0) / EMU : lengthOf('height'))),
					alt,
				},
				null,
				marks,
			);
		}
		const chart = inside.find(child => child.name === 'c:chart');
		return this.schema.nodes.bit.create(
			{
				xml: rawOf(element),
				kind: chart ? 'chart' : 'shape',
				text: boxText(shown),
				title: chart ? (this.rels.get(attribute(chart, 'r:id') ?? '')?.target ?? '') : alt,
			},
			null,
			marks,
		);
	}
}
export const visibleText = (element: Xml): string => {
	let text = '';
	for (const child of walk(element)) {
		const kind = localName(child);
		if (kind === 't' || kind === 'delText') {
			text += textOf(child);
		} else if (kind === 'tab' && !child.children.length && !/\sw:pos=/.test(tagOf(child))) {
			text += '\t';
		} else if (kind === 'br' || kind === 'cr') {
			text += '\n';
		}
	}
	return text;
};
const boxText = (element: Xml): string => {
	const textBox = [...walk(element)].find(child => localName(child) === 'txbxContent');
	return textBox ? childrenNamed(textBox, 'p').map(visibleText).join('\n').slice(0, 4000) : '';
};
