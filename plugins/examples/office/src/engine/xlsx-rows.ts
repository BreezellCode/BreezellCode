import { MAX_COLS, MAX_ROWS } from './formula';
import { Problem } from '../core/problem';

/** A cell's place in the sheet's text: its tag, its formula with the tags around it, its value, its own text (`is`). Offsets below 0: not there. */
export interface RawCell {
	c: number;
	style: number;
	type: string;
	start: number;
	open: number;
	end: number;
	formulaStart: number;
	formulaOpen: number;
	formulaClose: number;
	formulaEnd: number;
	valueOpen: number;
	valueClose: number;
	textOpen: number;
	textClose: number;
}
export interface RowsReader {
	/** Gives false to pass over the row's cells. `isNumbered`: it says itself which row it is. */
	row(r: number, start: number, open: number, isNumbered: boolean): boolean | void;
	/** The same object for every cell: who keeps it makes a copy. */ cell(rawCell: RawCell): void;
	end?(end: number): void;
}
/** Where the rows are in a sheet's text (`from`, `to`), where their list with its tags is, and what the names of elements have before them. */
export interface DataSpan {
	from: number;
	to: number;
	start: number;
	end: number;
	prefix: string;
}

const GREATER = 62;
const SLASH = 47;
const EXCLAMATION = 33;
const DOUBLE_QUOTE = 34;
const SINGLE_QUOTE = 39;
const EQUALS = 61;
const SPACE = 32;
const LETTER = { c: 99, f: 102, i: 105, r: 114, s: 115, t: 116, v: 118 };

const damaged = (): never => {
	throw new Problem('damaged');
};

/** Finds `<sheetData>` without reading the cells in it. */
export function dataSpan(xml: string): DataSpan {
	const tag = /<((?:[\w.-]+:)?)sheetData(\s[^>]*?)?(\/?)>/.exec(xml.length > 5e6 ? xml.slice(0, 5e6) : xml);
	if (!tag) {
		return damaged();
	}
	const start = tag.index;
	const prefix = tag[1];
	const from = start + tag[0].length;
	if (tag[3]) {
		return { from, to: from, start, end: from, prefix };
	}
	const to = xml.lastIndexOf(`</${prefix}sheetData`);
	if (to < from) {
		return damaged();
	}
	return { from, to, start, end: xml.indexOf('>', to) + 1, prefix };
}

/** Goes through the rows of a sheet's text between two offsets. `prefix`: that of the sheet's elements (`x:`). */
export function scanRows(xml: string, from: number, to: number, prefix: string, reader: RowsReader): void {
	new RowScanner(xml, prefix, reader).scan(from, to);
}
/** Reads the text sign by sign: a sheet may have millions of cells, and an element for each would not fit into memory. */
class RowScanner {
	/** From `<` to the element's own name. */ private readonly nameOffset: number;
	private readonly rowClose: string;
	private readonly rawCell: RawCell = {
		c: 0,
		style: 0,
		type: '',
		start: 0,
		open: 0,
		end: 0,
		formulaStart: -1,
		formulaOpen: 0,
		formulaClose: 0,
		formulaEnd: 0,
		valueOpen: -1,
		valueClose: 0,
		textOpen: -1,
		textClose: 0,
	};
	constructor(
		private readonly xml: string,
		prefix: string,
		private readonly reader: RowsReader,
	) {
		this.nameOffset = 1 + prefix.length;
		this.rowClose = `</${prefix}row`;
	}
	scan(from: number, to: number): void {
		const { xml, reader } = this;
		let at = from;
		let r = -1;
		for (;;) {
			const start = xml.indexOf('<', at);
			if (start < 0 || start >= to) {
				return;
			}
			const next = xml.charCodeAt(start + 1);
			if (next === SLASH) {
				return;
			}
			if (next === EXCLAMATION) {
				at = this.commentEnd(start);
				continue;
			}
			if (!xml.startsWith('row', start + this.nameOffset)) {
				damaged();
			}
			const open = this.tagEnd(start);
			const number = /\sr\s*=\s*["'](\d+)/.exec(xml.slice(start, open));
			r = number ? +number[1] - 1 : r + 1;
			if (r < 0 || r >= MAX_ROWS) {
				damaged();
			}
			const wantsCells = reader.row(r, start, open, !!number) !== false;
			at = this.isEmpty(open) ? open : wantsCells ? this.scanCells(open) : this.tagEnd(this.find(this.rowClose, open));
			reader.end?.(at);
		}
	}
	/** Reads the cells of a row; gives where the row ends. */
	private scanCells(from: number): number {
		const { xml, rawCell } = this;
		let at = from;
		let c = 0;
		for (;;) {
			const start = this.find('<', at);
			const next = xml.charCodeAt(start + 1);
			if (next === SLASH) {
				return this.tagEnd(start);
			}
			if (next === EXCLAMATION) {
				at = this.commentEnd(start);
			} else if (xml.charCodeAt(start + this.nameOffset) !== LETTER.c) {
				const open = this.tagEnd(start);
				at = this.isEmpty(open) ? open : this.tagEnd(this.closingTag(start, open));
			} else {
				at = this.scanCell(start, c);
				c = rawCell.c + 1;
				this.reader.cell(rawCell);
			}
		}
	}
	/** Reads a cell, which is in column `c` when it does not say another one; gives where it ends. */
	private scanCell(start: number, c: number): number {
		const { rawCell } = this;
		rawCell.start = start;
		rawCell.style = 0;
		rawCell.type = 'n';
		rawCell.formulaStart = rawCell.valueOpen = rawCell.textOpen = -1;
		rawCell.c = c;
		rawCell.open = this.scanAttributes(start + this.nameOffset + 1);
		if (rawCell.c >= MAX_COLS) {
			damaged();
		}
		rawCell.end = this.isEmpty(rawCell.open) ? rawCell.open : this.scanContent(rawCell.open);
		return rawCell.end;
	}
	/** Reads the attributes of a cell; gives where its tag ends. */
	private scanAttributes(from: number): number {
		const { xml } = this;
		let i = from;
		for (;;) {
			let code = xml.charCodeAt(i);
			while (code === SPACE || code === 10 || code === 13 || code === 9) {
				code = xml.charCodeAt(++i);
			}
			if (code === GREATER) {
				return i + 1;
			}
			if (code === SLASH) {
				return i + 2;
			}
			if (Number.isNaN(code)) {
				damaged();
			}
			const nameStart = i;
			while ((code = xml.charCodeAt(i)) !== EQUALS && code !== SPACE && !Number.isNaN(code)) {
				i++;
			}
			const nameLength = i - nameStart;
			while ((code = xml.charCodeAt(i)) !== DOUBLE_QUOTE && code !== SINGLE_QUOTE && !Number.isNaN(code)) {
				i++;
			}
			const valueStart = i + 1;
			const valueEnd = this.find(code === DOUBLE_QUOTE ? '"' : "'", valueStart);
			i = valueEnd + 1;
			if (nameLength === 1) {
				this.readAttribute(xml.charCodeAt(nameStart), valueStart, valueEnd);
			}
		}
	}
	private readAttribute(name: number, from: number, to: number): void {
		const { xml, rawCell } = this;
		if (name === LETTER.r) {
			let col = 0;
			for (let i = from; i < to; i++) {
				const letter = xml.charCodeAt(i) & 95;
				if (letter < 65 || letter > 90) {
					break;
				}
				col = col * 26 + letter - 64;
			}
			if (col) {
				rawCell.c = col - 1;
			}
		} else if (name === LETTER.s) {
			rawCell.style = +xml.slice(from, to) || 0;
		} else if (name === LETTER.t) {
			rawCell.type = xml.slice(from, to);
		}
	}
	/** Reads what is in a cell; gives where the cell ends. */
	private scanContent(from: number): number {
		const { xml, rawCell } = this;
		let at = from;
		for (;;) {
			const start = this.find('<', at);
			const next = xml.charCodeAt(start + 1);
			if (next === SLASH) {
				return this.tagEnd(start);
			}
			if (next === EXCLAMATION) {
				at = this.commentEnd(start);
				continue;
			}
			const name = xml.charCodeAt(start + this.nameOffset);
			const open = this.tagEnd(start);
			if (this.isEmpty(open)) {
				if (name === LETTER.f) {
					rawCell.formulaStart = start;
					rawCell.formulaOpen = rawCell.formulaClose = rawCell.formulaEnd = open;
				}
				at = open;
			} else if (name === LETTER.f) {
				rawCell.formulaStart = start;
				rawCell.formulaOpen = open;
				rawCell.formulaClose = this.find('</', open);
				rawCell.formulaEnd = at = this.tagEnd(rawCell.formulaClose);
			} else if (name === LETTER.v) {
				rawCell.valueOpen = open;
				rawCell.valueClose = this.find('</', open);
				at = this.tagEnd(rawCell.valueClose);
			} else {
				const close = this.closingTag(start, open);
				if (name === LETTER.i) {
					rawCell.textOpen = open;
					rawCell.textClose = close;
				}
				at = this.tagEnd(close);
			}
		}
	}

	// --- tags ---
	private find(text: string, from: number): number {
		const i = this.xml.indexOf(text, from);
		return i < 0 ? damaged() : i;
	}
	/** Where the tag that begins at `start` ends; a `>` in an attribute does not end it. */
	private tagEnd(start: number): number {
		const { xml } = this;
		for (let i = start; ; i++) {
			const code = xml.charCodeAt(i);
			if (code === GREATER) {
				return i + 1;
			}
			if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) {
				i = this.find(xml[i], i + 1);
			} else if (Number.isNaN(code)) {
				return damaged();
			}
		}
	}
	private commentEnd(start: number): number {
		return this.find('-->', start) + 3;
	}
	/** Whether the tag that ends at `open` has nothing after it that belongs to it. */
	private isEmpty(open: number): boolean {
		return this.xml.charCodeAt(open - 2) === SLASH;
	}
	/** Where the end tag of the element at `start` begins. */
	private closingTag(start: number, open: number): number {
		const name = /^<([^\s>]+)/.exec(this.xml.slice(start, start + 60))![1];
		return this.find(`</${name}`, open);
	}
}
