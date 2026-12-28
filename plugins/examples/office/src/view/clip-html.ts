import type { Mark, Node, Schema } from 'prosemirror-model';
import type { Paper } from '../word/section';
import { inList, changeLetters, LetterChange, changeParagraph, makeTable, newList } from '../word/edit';
import type { Looks } from '../word/looks';

const BLOCK = 'p,div,h1,h2,h3,h4,h5,h6,ul,ol,li,table,blockquote,pre,section,article,header,footer,main,hr,dl,dt,dd,figure';
function hexColor(value: string): string | undefined {
	const probe = document.createElement('i');
	probe.style.color = value;
	const match = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(probe.style.color || '');
	if (/^#[0-9a-f]{6}$/i.test(value)) {
		return value.toLowerCase();
	}
	return match && match[4] !== '0'
		? `#${[match[1], match[2], match[3]].map(part => (+part).toString(16).padStart(2, '0')).join('')}`
		: undefined;
}
/** The look an element gives its text; what is black on white is left to the document. */
function lettersOf(element: HTMLElement, inherited: LetterChange): LetterChange {
	const found = { ...inherited };
	const style = element.style;
	const tag = element.tagName;
	if (/^(B|STRONG|TH)$/.test(tag)) {
		found.bold = true;
	}
	if (/^(I|EM|CITE)$/.test(tag)) {
		found.italic = true;
	}
	if (/^(U|INS)$/.test(tag)) {
		found.under = true;
	}
	if (/^(S|DEL|STRIKE)$/.test(tag)) {
		found.strike = true;
	}
	if (tag === 'SUP') {
		found.raise = 'super';
	}
	if (tag === 'SUB') {
		found.raise = 'sub';
	}
	if (/^(CODE|PRE|KBD)$/.test(tag)) {
		found.font = 'Consolas';
	}
	if (style.fontWeight) {
		found.bold = /bold|[6-9]00/.test(style.fontWeight);
	}
	if (style.fontStyle) {
		found.italic = style.fontStyle === 'italic';
	}
	const decoration = style.textDecorationLine || style.textDecoration;
	if (decoration) {
		found.under = decoration.includes('underline');
		found.strike = decoration.includes('line-through');
	}
	if (style.color) {
		const color = hexColor(style.color);
		found.color = color && !/^#(0|1|2|3){6}$/.test(color) && color !== '#000000' ? color : undefined;
	}
	if (style.backgroundColor && !/^(P|DIV|BODY|TD|TH|TABLE)$/.test(tag)) {
		const color = hexColor(style.backgroundColor);
		found.back = color && color !== '#ffffff' ? color : undefined;
	}
	const size = /^([\d.]+)(pt|px)$/.exec(style.fontSize);
	if (size) {
		found.size = Math.round(+size[1] * (size[2] === 'px' ? 0.75 : 1) * 2) / 2;
	}
	return found;
}
/** The outermost list of the same kind around a point: all its levels are one list. */
function outermostList(element: HTMLElement, body: HTMLElement): HTMLElement {
	let outermost: HTMLElement = element.parentElement!;
	for (let parent = outermost.parentElement; parent && parent !== body; parent = parent.parentElement) {
		if (/^[UO]L$/.test(parent.tagName) && parent.tagName === outermost.tagName) {
			outermost = parent;
		}
	}
	return outermost;
}
/** Reads the HTML of other programs as paragraphs and tables of this document. */
export class HtmlReader {
	/** What is being filled: the document, and in a table the cell. */
	private readonly blocks: Node[][] = [[]];
	private readonly takenIds: number[] = [];
	private readonly listIds = new Map<unknown, number>();
	private line: Node[] = [];
	private ppr = '';
	private lost = 0;
	constructor(
		private readonly body: HTMLElement,
		private readonly schema: Schema,
		private readonly looks: Looks,
		private readonly paper: Paper,
		private readonly doc: Node,
	) {}
	readAll(): { nodes: Node[]; lost: number } {
		this.body.childNodes.forEach(child => this.read(child, {}, 0));
		this.endPara();
		return { nodes: this.blocks[0], lost: this.lost };
	}
	private addBlock(node: Node): void {
		this.blocks[this.blocks.length - 1].push(node);
	}
	private endPara(keepEmpty = false): void {
		while (this.line.length && this.line[this.line.length - 1].isText && !this.line[this.line.length - 1].text!.trim() && !keepEmpty) {
			this.line.pop();
		}
		if (this.line.length || keepEmpty) {
			this.addBlock(this.schema.nodes.para.create({ ppr: this.ppr }, this.line));
		}
		this.line = [];
	}
	/** The look of a paragraph in a list; every list of the HTML becomes one of the document. */
	private listPara(root: unknown, kind: 'bullet' | 'number', level: number): string {
		let id = this.listIds.get(root);
		if (id === undefined) {
			id = newList(this.doc, this.looks, kind, this.takenIds);
			this.takenIds.push(id);
			this.listIds.set(root, id);
		}
		return inList('', id, level);
	}
	private read(node: globalThis.Node, inherited: LetterChange, depth: number, link?: Mark): void {
		if (node.nodeType === 3) {
			this.readText(node, inherited, link);
			return;
		}
		if (node.nodeType !== 1) {
			return;
		}
		const element = node as HTMLElement;
		const tag = element.tagName;
		if (
			/^(STYLE|SCRIPT|META|LINK|TITLE|HEAD|TEMPLATE|NOSCRIPT|SVG|IFRAME|OBJECT)$/i.test(tag) ||
			/mso-list:\s*ignore/i.test(element.getAttribute('style') ?? '')
		) {
			return;
		}
		if (tag === 'BR') {
			this.line.push(this.schema.nodes.br.create());
			return;
		}
		if (tag === 'IMG') {
			this.lost++;
			return;
		}
		const own = lettersOf(element, inherited);
		const readChildren = (childDepth = depth) => element.childNodes.forEach(child => this.read(child, own, childDepth, link));
		if (tag === 'A') {
			const href = element.getAttribute('href') ?? '';
			if (/^(https?|mailto):/i.test(href)) {
				const linkMark = this.schema.marks.hold.create({ id: Math.floor(Math.random() * 1e12), kind: 'link', href });
				element.childNodes.forEach(child => this.read(child, { ...own, color: '#0563c1', under: true }, depth, linkMark));
				return;
			}
			readChildren();
			return;
		}
		if (tag === 'TABLE') {
			this.readTable(element as HTMLTableElement);
			return;
		}
		if (tag === 'UL' || tag === 'OL') {
			this.endPara();
			readChildren(depth + 1);
			this.endPara();
			return;
		}
		if (!element.matches(BLOCK) || tag === 'BODY') {
			readChildren();
			return;
		}
		this.readBlock(element, own, depth, link);
	}
	private readText(node: globalThis.Node, inherited: LetterChange, link: Mark | undefined): void {
		const keepsSpaces = node.parentElement?.closest('pre') || /pre/.test(node.parentElement?.style.whiteSpace ?? '');
		let text = (node.textContent ?? '').replace(/\u00a0/g, ' ');
		if (!keepsSpaces) {
			text = text.replace(/[ \t\r\n]+/g, ' ');
			if (!this.line.length) {
				text = text.trimStart();
			}
		}
		if (!text) {
			return;
		}
		const rpr = changeLetters('', inherited, {});
		const marks = [...(link ? [link] : []), ...(rpr ? [this.schema.marks.run.create({ rpr })] : [])];
		text.split('\n').forEach((part, i) => {
			if (i) {
				this.line.push(this.schema.nodes.br.create(null, null, marks));
			}
			if (part) {
				this.line.push(this.schema.text(part, marks));
			}
		});
	}
	private readTable(element: HTMLTableElement): void {
		this.endPara();
		const rows = [...element.rows].slice(0, 2000).map(row => [...row.cells]);
		const width = Math.min(60, Math.max(0, ...rows.map(row => row.reduce((sum, cell) => sum + Math.max(1, cell.colSpan), 0))));
		if (!rows.length || !width) {
			return;
		}
		const table = makeTable(this.schema, this.looks, this.paper, 1, width);
		const colWidth = table.firstChild!.firstChild!.attrs.colwidth as number[];
		this.addBlock(
			table.type.create(
				table.attrs,
				rows.map(cells => this.readRow(cells, width, colWidth)),
			),
		);
	}
	private readRow(cellElements: HTMLTableCellElement[], width: number, colWidth: number[]): Node {
		const { para, cell, row } = this.schema.nodes;
		const cells: Node[] = [];
		let col = 0;
		for (const cellElement of cellElements) {
			const span = Math.min(width - col, Math.max(1, cellElement.colSpan));
			if (span < 1) {
				break;
			}
			this.blocks.push([]);
			const outer = this.ppr;
			this.ppr = '<w:spacing w:after="0"/>';
			cellElement.childNodes.forEach(child => this.read(child, lettersOf(cellElement, {}), 0));
			this.endPara();
			this.ppr = outer;
			const content = this.blocks.pop()!;
			cells.push(cell.create({ colspan: span, colwidth: Array(span).fill(colWidth[0]) }, content.length ? content : [para.create()]));
			col += span;
		}
		while (col < width) {
			cells.push(cell.create({ colwidth: colWidth }, para.create()));
			col++;
		}
		return row.create(null, cells);
	}
	/** A paragraph, a heading, or a point of a list. */
	private readBlock(element: HTMLElement, own: LetterChange, depth: number, link: Mark | undefined): void {
		const tag = element.tagName;
		this.endPara();
		const outer = this.ppr;
		const heading = /^H([1-6])$/.exec(tag);
		const wordList = /mso-list:\s*(l\d+)\s+level(\d+)/i.exec(element.getAttribute('style') ?? '');
		if (heading) {
			this.ppr = changeParagraph('', { style: this.looks.named(`heading ${heading[1]}`)!.id }, this.looks);
			element.childNodes.forEach(child => this.read(child, {}, depth));
			this.endPara();
			this.ppr = outer;
			return;
		}
		if (wordList) {
			const label =
				[...element.querySelectorAll('[style]')].find(child => /mso-list:\s*ignore/i.test(child.getAttribute('style')!))
					?.textContent ?? '';
			this.ppr = this.listPara(wordList[1], /^\s*[\da-z]{1,4}[.)]/i.test(label) ? 'number' : 'bullet', +wordList[2] - 1);
		} else if (tag === 'LI') {
			const kind = element.parentElement!.tagName === 'OL' ? 'number' : 'bullet';
			this.ppr = this.listPara(outermostList(element, this.body), kind, Math.min(8, Math.max(0, depth - 1)));
		} else if (element.style.textAlign && /^(center|right|justify)$/.test(element.style.textAlign)) {
			this.ppr = changeParagraph(this.ppr, { align: element.style.textAlign }, this.looks);
		}
		element.childNodes.forEach(child => this.read(child, own, depth, link));
		this.endPara(
			tag === 'P' &&
				!element.textContent!.replace(/\u00a0/g, '').trim() &&
				!this.line.length &&
				!element.querySelector('*:not(br):not(span)'),
		);
		this.ppr = outer;
	}
}
