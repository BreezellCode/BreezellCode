import { escapeAttr, escapeText } from '../core/escape';
import type { DocxOut, Part } from './docx-out';
import { Cell, Row, tableXml } from './docx-table';

/** Tracked: who put this in or took it out, and when. */
export interface Revision {
	kind: 'ins' | 'del';
	author: string;
	date?: string;
}
interface Run {
	rpr: string;
	rev?: Revision;
	xml: string;
	alone?: boolean;
}
interface Field {
	code: boolean;
	at: number;
	mid: number;
	text: string;
	deep: boolean;
}
interface Table {
	rows: Row[];
	bodies: string[][];
	cells: string[];
	blocks: string[];
}
const sameRevision = (first: Revision | undefined, second: Revision | undefined): boolean =>
	first === second || (!!first && !!second && first.kind === second.kind && first.author === second.author && first.date === second.date);
const SPECIAL_SIGNS = /([\t\n\u001e\u001f\u2011\u00ad])/;
const SIGN_XML: Record<string, string> = {
	'\t': '<w:tab/>',
	'\n': '<w:br/>',
	'\u001e': '<w:noBreakHyphen/>',
	'\u2011': '<w:noBreakHyphen/>',
	'\u001f': '<w:softHyphen/>',
	'\u00ad': '<w:softHyphen/>',
};
/** A row of blocks being written: the document, a header, a note, a text box. Paragraphs come in the order of the text; those of tables say how deep they lie. */
export class Flow {
	private readonly levels: Table[] = [{ rows: [], bodies: [], cells: [], blocks: [] }];
	private line: (string | Run)[] = [];
	private fields: Field[] = [];
	private space = 0;
	constructor(
		readonly out: DocxOut,
		readonly part: Part,
	) {}
	/** Whether the paragraph has nothing yet. */
	get isEmpty(): boolean {
		return !this.line.length;
	}
	/** Whether nothing was written so far, or the last block is a table, so a paragraph has to come. */
	get needsParagraph(): boolean {
		const blocks = this.levels[0].blocks;
		return !blocks.length || blocks[blocks.length - 1].endsWith('</w:tbl>');
	}
	get depth(): number {
		return this.levels.length - 1;
	}

	/** Something in the line that is not part of a run: a bookmark's end, the range of a comment. */
	mark(xml: string): void {
		this.line.push(xml);
	}
	/** Content of a run as it is. */
	run(xml: string, rpr = '', rev?: Revision, isAlone?: boolean): void {
		const last = this.line[this.line.length - 1];
		if (last && typeof last === 'object' && !isAlone && !last.alone && last.rpr === rpr && sameRevision(last.rev, rev)) {
			last.xml += xml;
		} else {
			this.line.push({ rpr, rev, xml, alone: isAlone });
		}
	}
	/** Text; tabs, line breaks and hyphens in it become what Word has for them. In a field's first half it is the instruction. */
	text(text: string, rpr = '', rev?: Revision): void {
		if (!text) {
			return;
		}
		const field = this.fields[this.fields.length - 1];
		const isDeleted = rev?.kind === 'del';
		if (field?.code) {
			field.text += text;
			const escaped = escapeText(text);
			if (escaped) {
				const tag = isDeleted ? 'delInstrText' : 'instrText';
				this.run(`<w:${tag} xml:space="preserve">${escaped}</w:${tag}>`, rpr, rev);
			}
			return;
		}
		const tag = isDeleted ? 'delText' : 't';
		const textXml = (part: string): string => {
			const escaped = escapeText(part);
			return escaped ? `<w:${tag}${/^\s|\s$/.test(escaped) ? ' xml:space="preserve"' : ''}>${escaped}</w:${tag}>` : '';
		};
		const xml = SPECIAL_SIGNS.test(text)
			? text
					.split(SPECIAL_SIGNS)
					.map(part => SIGN_XML[part] ?? textXml(part))
					.join('')
			: textXml(text);
		if (xml) {
			this.run(xml, rpr, rev);
		}
	}
	/** Letters of a font that has pictures instead, in runs of their own: some programs give their font to all that shares the run. */
	symbols(text: string, font: string, rpr = '', rev?: Revision): void {
		let xml = '';
		const flush = () => {
			if (xml) {
				this.run(xml, rpr, rev, true);
				xml = '';
			}
		};
		for (const char of text) {
			const code = char.charCodeAt(0);
			if (code < 33) {
				flush();
				this.text(char, rpr, rev);
			} else {
				xml += `<w:sym w:font="${escapeAttr(font)}" w:char="${(code < 256 ? code + 0xf000 : code).toString(16).toUpperCase().padStart(4, '0')}"/>`;
			}
		}
		flush();
	}
	/** The beginning, the middle or the end of a field: between the first two is its instruction, then what it shows. */
	field(part: 'begin' | 'separate' | 'end', rpr = '', rev?: Revision): void {
		const field = this.fields[this.fields.length - 1];
		const pushMark = () => {
			this.line.push({ rpr, rev, xml: `<w:fldChar w:fldCharType="${part}"/>`, alone: true });
		};
		if (part === 'begin') {
			if (field) {
				field.deep = field.deep || field.code;
			}
			if (this.fields.length > 50) {
				return;
			}
			this.fields.push({ code: true, at: this.line.length, mid: -1, text: '', deep: false });
			pushMark();
			return;
		}
		if (!field) {
			return;
		}
		if (part === 'separate') {
			if (field.code) {
				field.code = false;
				field.mid = this.line.length;
				pushMark();
			}
			return;
		}
		this.fields.pop();
		const isWhole = field.at >= 0 && field.mid >= 0 && !field.deep;
		if (isWhole && /^\s*(EMBED|SHAPE|CONTROL|HTMLCONTROL)\b/.test(field.text)) {
			this.line.splice(field.at, field.mid + 1 - field.at);
			return;
		} // the object is not carried over, its picture is
		const symbolMatch = isWhole || (field.at >= 0 && !field.deep) ? /^\s*SYMBOL\s+(0x[\da-f]+|\d+)([\s\S]*)/i.exec(field.text) : null;
		if (symbolMatch) {
			const beginRun = this.line[field.at] as Run;
			const font = /\\f\s*"?([^"\\]+)/i.exec(symbolMatch[2])?.[1].trim() ?? 'Symbol';
			const code = parseInt(symbolMatch[1]);
			this.line.length = field.at;
			if (/\\u/i.test(symbolMatch[2])) {
				this.text(String.fromCharCode(code), beginRun.rpr, beginRun.rev);
			} else {
				this.symbols(String.fromCharCode(code & 0xffff), font, beginRun.rpr, beginRun.rev);
			}
			return;
		}
		const link = isWhole ? this.link(field.text) : undefined;
		if (link) {
			this.line.splice(field.at, field.mid + 1 - field.at, link);
			this.line.push('</w:hyperlink>');
			return;
		}
		pushMark();
	}
	/** The start of a link from the instruction of its field, as Word itself writes one that lies in a paragraph. */
	private link(code: string): string | undefined {
		const match = /^\s*HYPERLINK\b/i.exec(code);
		if (!match) {
			return undefined;
		}
		let url = '';
		let anchor = '';
		let tip = '';
		const unescaped = (text: string) => text.replace(/\\(.)/g, '$1');
		for (const token of code
			.slice(match[0].length)
			.matchAll(/\\([a-z])(?:\s*"((?:[^"\\]|\\.)*)"|\s+([^\s"\\]+))?|"((?:[^"\\]|\\.)*)"|([^\s"]+)/gi)) {
			const value = unescaped(token[2] ?? token[3] ?? '');
			if (token[1] === 'l') {
				anchor = value;
			} else if (token[1] === 'o') {
				tip = value;
			} else if (!token[1]) {
				url ||= unescaped(token[4] ?? token[5]);
			}
		}
		return url || anchor ? this.linkStartXml(url, anchor, tip) : undefined;
	}
	/** Makes the field that was begun last a form field. */
	form(xml: string): void {
		const field = this.fields[this.fields.length - 1];
		const beginRun = field && field.at >= 0 ? this.line[field.at] : undefined;
		if (beginRun && typeof beginRun === 'object') {
			beginRun.xml = `<w:fldChar w:fldCharType="begin">${xml}</w:fldChar>`;
		}
	}
	linkStartXml(url: string, anchor = '', tip = ''): string {
		const target = url.trim().replace(/[\s<>"{}|^`\u0000-\u001f]/g, char => encodeURIComponent(char));
		return `<w:hyperlink${target ? ` r:id="${this.part.relate('hyperlink', target, true)}"` : ''}${anchor ? ` w:anchor="${escapeAttr(anchor)}"` : ''}${tip ? ` w:tooltip="${escapeAttr(tip.slice(0, 260))}"` : ''} w:history="1">`;
	}

	/** Ends the paragraph: `ppr` are its properties, `mark` those of its end sign, `sect` the section that ends with it. */
	endParagraph(ppr = '', depth = 0, markProps = '', rev?: Revision, sectionXml = ''): void {
		this.to(depth);
		const propsXml = `${ppr}${markProps || rev ? `<w:rPr>${rev ? this.rev(rev, '/>') : ''}${markProps}</w:rPr>` : ''}${sectionXml && depth === 0 ? sectionXml : ''}`;
		this.levels[depth].blocks.push(`<w:p>${propsXml ? `<w:pPr>${propsXml}</w:pPr>` : ''}${this.inline()}</w:p>`);
		this.out.spend(this.levels[depth].blocks[this.levels[depth].blocks.length - 1].length + 100);
	}
	/** The section ends with the paragraph written last, when that is one. */
	section(sectionXml: string): void {
		this.to(0);
		const blocks = this.levels[0].blocks;
		const lastBlock = blocks[blocks.length - 1];
		if (!lastBlock?.endsWith('</w:p>') || lastBlock.includes('<w:sectPr')) {
			blocks.push(`<w:p><w:pPr>${sectionXml}</w:pPr></w:p>`);
			return;
		}
		const propsEnd = lastBlock.startsWith('<w:p><w:pPr>') ? lastBlock.indexOf('</w:pPr>') : -1;
		blocks[blocks.length - 1] =
			propsEnd < 0
				? `<w:p><w:pPr>${sectionXml}</w:pPr>${lastBlock.slice(5)}`
				: lastBlock.slice(0, propsEnd) + sectionXml + lastBlock.slice(propsEnd);
	}
	/** Ends the cell. Its last paragraph was ended before. */
	endCell(depth: number): void {
		this.to(depth);
		const table = this.levels[depth];
		this.close(table.blocks);
		if (table.cells.length < 63) {
			table.cells.push(endedByParagraph(table.blocks));
		} else {
			table.cells[62] += endedByParagraph(table.blocks);
		}
		table.blocks = [];
	}
	/** Ends the row; `row` says where its cells are. */
	endRow(depth: number, row: Row): void {
		this.to(depth);
		const table = this.levels[depth];
		if (table.blocks.length) {
			this.endCell(depth);
		}
		if (!table.cells.length) {
			return;
		}
		const cells = row.cells.slice(0, table.cells.length);
		let right = cells.length ? cells[cells.length - 1].right : row.left;
		while (cells.length < table.cells.length) {
			right += 1440;
			cells.push({ right, props: {} });
		}
		const joinedCells: Cell[] = [];
		const bodies: string[] = [];
		cells.forEach((cell, index) => {
			if (cell.joined && joinedCells.length) {
				joinedCells[joinedCells.length - 1] = { ...joinedCells[joinedCells.length - 1], right: cell.right };
			} else {
				joinedCells.push(cell);
				bodies.push(table.cells[index]);
			}
		});
		table.rows.push({ ...row, cells: joinedCells });
		table.bodies.push(bodies);
		this.out.spend(joinedCells.length * 400);
		table.cells = [];
	}
	/** Ends the tables deeper than this, with so much room under them if another one follows. */
	endTable(depth: number, space = 0): void {
		this.to(depth);
		this.space = space;
	}
	/** A finished table among the blocks. */
	table(xml: string): void {
		const blocks = this.levels[this.levels.length - 1].blocks;
		if (blocks[blocks.length - 1]?.endsWith('</w:tbl>')) {
			blocks.push(
				`<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${Math.max(20, this.space)}" w:lineRule="exact"/></w:pPr></w:p>`,
			);
		}
		blocks.push(xml);
	}
	/** Opens or ends tables until the text lies this deep. */
	private to(depth: number): void {
		while (this.levels.length - 1 > depth) {
			const table = this.levels[this.levels.length - 1];
			if (table.blocks.length || table.cells.length) {
				const previousRow = table.rows[table.rows.length - 1];
				this.endRow(
					this.levels.length - 1,
					previousRow
						? { ...previousRow, cells: previousRow.cells.map(cell => ({ ...cell, merge: undefined })) }
						: { left: 0, props: {}, tableProps: {}, cells: [] },
				);
			}
			this.levels.pop();
			if (table.rows.length) {
				this.table(tableXml(table.rows, table.bodies));
			}
		}
		while (this.levels.length - 1 < depth) {
			this.levels.push({ rows: [], bodies: [], cells: [], blocks: [] });
		}
	}
	/** Ends the fields that were begun and never ended, in the last paragraph. */
	private close(blocks: string[]): void {
		if (!this.fields.length) {
			return;
		}
		const ends = this.fields
			.map(field => `<w:r>${field.code ? '<w:fldChar w:fldCharType="separate"/>' : ''}<w:fldChar w:fldCharType="end"/></w:r>`)
			.join('');
		const lastBlock = blocks[blocks.length - 1];
		this.fields = [];
		if (lastBlock?.endsWith('</w:p>')) {
			blocks[blocks.length - 1] = `${lastBlock.slice(0, -6)}${ends}</w:p>`;
		} else {
			blocks.push(`<w:p>${ends}</w:p>`);
		}
	}
	/** All blocks. What stands in the line still becomes a paragraph. */
	finish(): string {
		if (this.line.length) {
			this.endParagraph('', this.depth);
		}
		this.to(0);
		this.close(this.levels[0].blocks);
		return endedByParagraph(this.levels[0].blocks);
	}

	private rev(revision: Revision, tagEnd: string): string {
		return `<w:${revision.kind} w:id="${this.out.nextId()}" w:author="${escapeAttr(revision.author || 'Unknown')}"${revision.date ? ` w:date="${revision.date}"` : ''}${tagEnd}`;
	}
	private inline(): string {
		let xml = '';
		let openRevision: Revision | undefined;
		const switchTo = (revision: Revision | undefined) => {
			if (sameRevision(revision, openRevision)) {
				return;
			}
			if (openRevision) {
				xml += `</w:${openRevision.kind}>`;
			}
			if (revision) {
				xml += this.rev(revision, '>');
			}
			openRevision = revision;
		};
		for (const piece of this.line) {
			if (typeof piece === 'string') {
				switchTo(undefined);
				xml += piece;
			} else {
				switchTo(piece.rev);
				xml += `<w:r>${piece.rpr ? `<w:rPr>${piece.rpr}</w:rPr>` : ''}${piece.xml}</w:r>`;
			}
		}
		switchTo(undefined);
		this.line = [];
		for (const field of this.fields) {
			field.at = field.mid = -1;
		}
		return xml;
	}
}
/** Word asks for a paragraph behind the last table. */
const endedByParagraph = (blocks: string[]): string => {
	if (!blocks[blocks.length - 1]?.endsWith('</w:p>')) {
		blocks.push('<w:p/>');
	}
	return blocks.join('');
};
/** What a form field asks and holds, for the beginning of its field. */
export function formField(form: {
	kind: 'text' | 'check' | 'list';
	name: string;
	help?: string;
	value?: string;
	on?: boolean;
	items?: string[];
	pick?: number;
}): string {
	const valueXml = (tag: string, value: string | number) => `<w:${tag} w:val="${escapeAttr(String(value))}"/>`;
	return `<w:ffData>${valueXml('name', form.name.slice(0, 65))}<w:enabled/>${valueXml('calcOnExit', 0)}${form.help ? `<w:helpText w:type="text" w:val="${escapeAttr(form.help.slice(0, 255))}"/>` : ''}${
		form.kind === 'check'
			? `<w:checkBox><w:sizeAuto/>${valueXml('default', form.on ? 1 : 0)}</w:checkBox>`
			: form.kind === 'list'
				? `<w:ddList>${valueXml('result', form.pick ?? 0)}${(form.items ?? [])
						.slice(0, 25)
						.map(item => valueXml('listEntry', item))
						.join('')}</w:ddList>`
				: `<w:textInput>${form.value ? valueXml('default', form.value.slice(0, 255)) : ''}</w:textInput>`
	}</w:ffData>`;
}
