import type { PDFFont } from '@cantoo/pdf-lib';
import { refuse } from '../core/refuse';
import type { Info, LineEdit, LineInfo, PicInfo } from './change';
import { boxOf, Rect } from './content';
import { excerpt, spotsOf } from './find';
import type { Rights, Seal } from './lock';
import { apply, Leaf, Mark, Model, PdfOp, positiveTurn } from './model';
import { FieldInfo, PageText, quads } from './text';

/** What the plan needs to know of the files. */
export interface Source {
	text(l: Leaf): Promise<PageText>;
	info(l: Leaf): Promise<Info>;
	/** Whether there is a font for all these letters. */ can(text: string): boolean;
	seal(open: string, owner: string, may: Partial<Rights>): Seal;
	fields(): Promise<FieldInfo[]>;
	font(): Promise<PDFFont>;
	count(bytes: Uint8Array): Promise<number>;
	id(): string;
}
export type Input = Record<string, unknown>;
/** Does one edit of the agent. */
export type Action = (planner: Planner, edit: Input) => Promise<void> | void;
export interface Hit {
	leaf: Leaf;
	page: PageText;
	quads: number[][];
	/** The words around it. */ text: string;
}
interface PrintedLine {
	leaf: Leaf;
	line: LineInfo;
}

export const COLORS: Record<string, string> = {
	yellow: '#ffe066',
	green: '#8ce99a',
	blue: '#8ecbff',
	pink: '#ffa8d5',
	orange: '#ffc078',
	red: '#e03131',
	black: '#1f1f1f',
	grey: '#868e96',
	gray: '#868e96',
	purple: '#b197fc',
	white: '#ffffff',
};
export const colorOf = (value: unknown, fallback: string): string => {
	if (value === undefined) {
		return fallback;
	}
	const text = String(value).toLowerCase();
	return COLORS[text] ?? (/^#[0-9a-f]{6}$/.test(text) ? text : refuse(`${text} is not a colour; give #rrggbb`));
};
export const requireNumber = (value: unknown, name: string): number => {
	const number = Number(value);
	return value === undefined || !Number.isFinite(number) ? refuse(`${name} is missing or not a number`) : number;
};
export const requirePicture = (bytes: Uint8Array | undefined): Uint8Array =>
	bytes && (bytes[0] === 0x89 || bytes[0] === 0xff) ? bytes : refuse('file must be a png or jpg picture');

/** Page numbers such as `1,3-5`, as they are at this moment. */
export function pages(model: Model, list: unknown): Leaf[] {
	const leaves: Leaf[] = [];
	const pageCount = model.leaves.length;
	for (const part of String(list ?? '')
		.split(',')
		.map(part => part.trim())
		.filter(Boolean)) {
		const match = /^(\d+)(?:\s*[-–]\s*(\d+)?)?$/.exec(part) ?? refuse(`"${part}" is not a page number`);
		const first = +match[1];
		const last = part.length > match[1].length ? +(match[2] ?? pageCount) : first;
		if (first < 1 || last > pageCount || last < first) {
			refuse(`the file has ${pageCount} pages, there is no page ${part}`);
		}
		for (let number = first; number <= last; number++) {
			const leaf = model.leaves[number - 1];
			if (!leaves.includes(leaf)) {
				leaves.push(leaf);
			}
		}
	}
	if (!leaves.length) {
		refuse('give the pages, for example "2,5-7"');
	}
	return leaves;
}

/** The file as it is after the edits so far, and what these find in it. */
export class Planner {
	readonly ops: PdfOp[] = [];
	readonly said: string[] = [];
	constructor(
		public model: Model,
		readonly source: Source,
	) {}

	perform(op: PdfOp): void {
		this.model = apply(this.model, op);
		this.ops.push(op);
	}
	putMarks(marks: Mark[]): void {
		this.perform({ t: 'mark', put: marks });
	}
	changeLine(leaf: Leaf, line: LineInfo, change: LineEdit): void {
		this.perform({ t: 'printed', page: leaf.id, id: line.id, put: change, no: this.source.id() });
	}
	say(text: string): void {
		this.said.push(text);
	}

	pages(list: unknown): Leaf[] {
		return pages(this.model, list);
	}
	pageNumber(leaf: Leaf): number {
		return this.model.leaves.findIndex(other => other.id === leaf.id) + 1;
	}
	pageNumbers(leaves: Leaf[]): string {
		return `page ${[...new Set(leaves.map(leaf => this.pageNumber(leaf)))].join(', ')}`;
	}
	/** What of a page is seen, and how far it is turned in all. */
	async viewOf(leaf: Leaf): Promise<{ view: number[]; turn: number }> {
		const { view, turn } = await this.source.text(leaf);
		return { view, turn: turn + leaf.turn };
	}
	/** A place given from the upper left of the page as it is seen. */
	async placeOf(leaf: Leaf, edit: Input): Promise<{ rect: Rect; turn: number }> {
		const { view, turn } = await this.viewOf(leaf);
		const [first, second] = diagonalOf(view, turn, edit);
		return { rect: boxOf([first, second]), turn: positiveTurn(turn) };
	}

	async findHits(edit: Input): Promise<Hit[]> {
		const find = String(edit.find);
		const hits: Hit[] = [];
		const font = await this.source.font();
		for (const leaf of this.pagesToSearch(edit)) {
			const page = await this.source.text(leaf);
			for (const spot of spotsOf(page.index, find, !!edit.match_case)) {
				hits.push({ leaf, page, quads: quads(page, spot, font), text: excerpt(page.index, spot, 25) });
			}
			if (hits.length > 3000) {
				break;
			}
		}
		if (!hits.length) {
			refuse(`"${find.slice(0, 80)}" is not in the text of ${edit.page === undefined ? 'the file' : `page ${String(edit.page)}`}`);
		}
		return hits;
	}
	async findOne(edit: Input): Promise<Hit> {
		const hits = await this.findHits(edit);
		if (hits.length > 1 && edit.nth === undefined) {
			refuse(
				`"${String(edit.find).slice(0, 60)}" is there ${hits.length} times: ${hits
					.slice(0, 6)
					.map((hit, index) => `${index + 1}. page ${this.pageNumber(hit.leaf)} "${hit.text}"`)
					.join('; ')}. Give page or nth`,
			);
		}
		return hits[Number(edit.nth ?? 1) - 1] ?? refuse(`there are only ${hits.length} of them`);
	}
	async findAllOrOne(edit: Input): Promise<Hit[]> {
		return edit.all ? this.findHits(edit) : [await this.findOne(edit)];
	}
	/** The printed lines that hold a text. */
	async printedLines(edit: Input): Promise<PrintedLine[]> {
		const find = String(edit.find ?? '') || refuse('find is missing');
		const lines: PrintedLine[] = [];
		let why = '';
		for (const leaf of this.pagesToSearch(edit)) {
			const info = await this.source.info(leaf);
			if (info.why) {
				why ||= info.why;
			}
			for (const line of info.lines) {
				if (!line.odd && line.text.includes(find)) {
					lines.push({ leaf, line });
				}
			}
			if (lines.length > 2000) {
				break;
			}
		}
		if (!lines.length) {
			refuse(
				why === 'scan'
					? 'the page is a scanned picture, it has no text to change'
					: `no printed line holds "${find.slice(0, 80)}". A text that runs over several lines is changed line by line, and find is matched exactly; read the page first`,
			);
		}
		if (lines.length > 1 && !edit.all && edit.nth === undefined) {
			refuse(
				`"${find.slice(0, 60)}" is in ${lines.length} lines: ${lines
					.slice(0, 6)
					.map((found, index) => `${index + 1}. page ${this.pageNumber(found.leaf)} "${found.line.text.slice(0, 60)}"`)
					.join('; ')}. Give page, nth or all`,
			);
		}
		return edit.all ? lines : [lines[Number(edit.nth ?? 1) - 1] ?? refuse(`there are only ${lines.length} of them`)];
	}
	async pictureOf(edit: Input): Promise<{ leaf: Leaf; pic: PicInfo }> {
		const [leaf] = this.pages(edit.page);
		const pics = (await this.source.info(leaf)).pics;
		const pic =
			pics[requireNumber(edit.number ?? 1, 'number') - 1] ?? refuse(`page ${this.pageNumber(leaf)} has ${pics.length} pictures`);
		return { leaf, pic };
	}
	private pagesToSearch(edit: Input): readonly Leaf[] {
		return edit.page === undefined ? this.model.leaves : this.pages(edit.page);
	}
}

/** Two corners of the place that an edit gives with left, top, width and height. */
export function diagonalOf(view: number[], turn: number, edit: Input): [[number, number], [number, number]] {
	const left = requireNumber(edit.left, 'left');
	const top = requireNumber(edit.top, 'top');
	const right = left + requireNumber(edit.width, 'width');
	const bottom = top + requireNumber(edit.height, 'height');
	return [seen(view, turn, left, top), seen(view, turn, right, bottom)];
}
/** From points counted from the upper left of the page as it is seen, to the page's own ones, and back. */
export function seen(view: number[], turn: number, x: number, y: number): [number, number] {
	const [x0, y0, x1, y1] = view;
	switch (positiveTurn(turn)) {
		case 90:
			return [x0 + y, y0 + x];
		case 180:
			return [x1 - x, y0 + y];
		case 270:
			return [x1 - y, y1 - x];
		default:
			return [x0 + x, y1 - y];
	}
}
export function shown(view: number[], turn: number, x: number, y: number): [number, number] {
	const [x0, y0, x1, y1] = view;
	switch (positiveTurn(turn)) {
		case 90:
			return [y - y0, x - x0];
		case 180:
			return [x1 - x, y - y0];
		case 270:
			return [y1 - y, x1 - x];
		default:
			return [x - x0, y1 - y];
	}
}
