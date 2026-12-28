import { Cfb } from '../core/cfb';
import { decodeCodePage } from '../core/legacy';
import { Problem } from '../core/problem';
import { i16, i32, lastAtOrBelow, NO_BYTES, slice, u16, u32, u8 } from './doc-bytes';

/** What a file saved in haste writes with one byte instead of two, for the changes that lie on whole pieces of text. */
const SHORT_CODES: Record<number, number> = {
	0x05: 0x2403,
	0x07: 0x2405,
	0x08: 0x2406,
	0x09: 0x2407,
	0x0c: 0x260a,
	0x0e: 0x240c,
	0x18: 0x2416,
	0x19: 0x2417,
	0x2c: 0x242a,
	0x33: 0x2431,
	0x35: 0x2433,
	0x36: 0x2434,
	0x37: 0x2435,
	0x38: 0x2436,
	0x39: 0x2437,
	0x3a: 0x2438,
	0x41: 0x0800,
	0x42: 0x0801,
	0x4d: 0x2a0c,
	0x4e: 0x0858,
	0x55: 0x0835,
	0x56: 0x0836,
	0x57: 0x0837,
	0x58: 0x0838,
	0x59: 0x0839,
	0x5a: 0x083a,
	0x5b: 0x083b,
	0x5c: 0x083c,
	0x5e: 0x2a3e,
	0x62: 0x2a42,
	0x68: 0x2a48,
	0x73: 0x2a53,
	0x74: 0x0854,
	0x75: 0x0855,
	0x78: 0x2640,
};
export interface Piece {
	from: number;
	to: number;
	/** Where it lies in the main stream. */ offset: number;
	/** Two bytes to a letter. */ wide: boolean;
	/** Changes that lie on the whole piece. */ changes: Buffer;
}
/** Where the pages of character or paragraph formatting say that something begins, and what. */
interface FormattingRuns {
	from: number[];
	to: number[];
	changes: Buffer[];
}
/** Places in the text and for each something: as many as are there. */
export interface PlaceList {
	count: number;
	placeOf: (entry: number) => number;
	item: (entry: number) => Buffer;
}

/** An old Word file: its streams, its text and where the formatting of the text lies. */
export class DocFile {
	readonly main: Buffer;
	readonly tables: Buffer;
	readonly data: Buffer;
	text = '';
	private readonly tableCount: number;
	private readonly pieces: Piece[] = [];
	private readonly starts: number[] = [];
	private letterRuns!: FormattingRuns;
	private paragraphRuns!: FormattingRuns;

	constructor(cfb: Cfb) {
		this.main = cfb.read('WordDocument');
		const { main } = this;
		const id = u16(main, 0);
		const flags = u16(main, 10);
		if (id !== 0xa5ec) {
			throw new Problem(id === 0xa5dc || id === 0xa5db ? 'oldWord' : 'damaged');
		}
		if (flags & 0x100) {
			throw new Problem('locked');
		}
		if (u16(main, 2) < 0xc0) {
			throw new Problem('oldWord');
		}
		const table = flags & 0x200 ? '1Table' : '0Table';
		this.tables = cfb.read(table);
		this.data = cfb.has('Data') ? cfb.read('Data') : NO_BYTES;
		this.tableCount = u16(main, 152);
	}
	/** One of the pieces of the table stream that the file's head lists. */
	table(index: number): Buffer {
		return index < this.tableCount ? slice(this.tables, u32(this.main, 154 + index * 8), u32(this.main, 158 + index * 8)) : NO_BYTES;
	}
	/** Places in the text and for each something of `size` bytes: as many as are there. */
	places(index: number, size: number): PlaceList {
		const bytes = this.table(index);
		const count = Math.max(0, Math.floor((bytes.length - 4) / (4 + size)));
		return { count, placeOf: entry => u32(bytes, entry * 4), item: entry => slice(bytes, (count + 1) * 4 + entry * size, size) };
	}
	/** A table of names: each with its length before it. */
	names(index: number): string[] {
		const bytes = this.table(index);
		const names: string[] = [];
		if (u16(bytes, 0) !== 0xffff) {
			return names;
		}
		const count = u16(bytes, 2);
		const extra = u16(bytes, 4);
		let offset = 6;
		for (let index = 0; index < count && offset < bytes.length; index++) {
			const length = u16(bytes, offset);
			names.push(slice(bytes, offset + 2, length * 2).toString('utf16le'));
			offset += 2 + length * 2 + extra;
		}
		return names;
	}
	/** How long the parts of the text are: the document, footnotes, headers, macros, comments, endnotes, boxes, boxes of headers. */
	length(part: number): number {
		return Math.max(0, i32(this.main, 76 + part * 4));
	}
	start(part: number): number {
		let start = 0;
		for (let earlier = 0; earlier < part; earlier++) {
			start += this.length(earlier);
		}
		return start;
	}
	readText(): void {
		const pieceTable = this.table(33);
		const changeLists: Buffer[] = [];
		let offset = 0;
		while (pieceTable[offset] === 1) {
			const length = i16(pieceTable, offset + 1);
			if (length < 0) {
				throw new Problem('damaged');
			}
			changeLists.push(slice(pieceTable, offset + 3, length));
			offset += 3 + length;
		}
		if (pieceTable[offset] !== 2) {
			throw new Problem('damaged');
		}
		const places = slice(pieceTable, offset + 5, u32(pieceTable, offset + 1));
		const count = Math.floor((places.length - 4) / 12);
		const texts: string[] = [];
		let expected = 0;
		for (let index = 0; index < count; index++) {
			const from = u32(places, index * 4);
			const to = u32(places, index * 4 + 4);
			const descriptor = (count + 1) * 4 + index * 8;
			const address = u32(places, descriptor + 2);
			const isWide = !(address & 0x40000000);
			const fileOffset = isWide ? address & 0x3fffffff : (address & 0x3fffffff) >>> 1;
			const changeCode = u16(places, descriptor + 6);
			if (to <= from) {
				continue;
			}
			if (from !== expected || to > this.main.length * 2) {
				break;
			}
			const bytes = slice(this.main, fileOffset, isWide ? (to - from) * 2 : to - from);
			let text = isWide ? bytes.toString('utf16le') : decodeCodePage(bytes, 1252);
			if (text.length < to - from) {
				text = text.padEnd(to - from, '\0');
			}
			if (expected + text.length > this.main.length * 2) {
				throw new Problem('damaged');
			}
			texts.push(text);
			expected = to;
			const shortCode = changeCode & 1 ? undefined : SHORT_CODES[(changeCode >> 1) & 127];
			this.pieces.push({
				from,
				to,
				offset: fileOffset,
				wide: isWide,
				changes:
					changeCode & 1
						? (changeLists[changeCode >> 1] ?? NO_BYTES)
						: shortCode
							? Buffer.from([shortCode & 255, shortCode >> 8, changeCode >> 8])
							: NO_BYTES,
			});
			this.starts.push(from);
		}
		this.text = texts.join('');
		if (!this.text) {
			throw new Problem('damaged');
		}
	}
	readFormatting(): void {
		this.letterRuns = this.readRuns(12, false);
		this.paragraphRuns = this.readRuns(13, true);
	}
	/** Reads the pages of 512 bytes that hold formatting, each once. */
	private readRuns(index: number, isParagraph: boolean): FormattingRuns {
		const pageList = this.places(index, 4);
		const visited = new Set<number>();
		const runs: { from: number; to: number; changes: Buffer }[] = [];
		for (let index = 0; index < pageList.count; index++) {
			const pageNumber = u32(pageList.item(index), 0) & 0x3fffff;
			const page = slice(this.main, pageNumber * 512, 512);
			if (visited.has(pageNumber) || page.length < 512) {
				continue;
			}
			visited.add(pageNumber);
			const count = page[511];
			const entrySize = isParagraph ? 13 : 1;
			for (let entry = 0; entry < count && (count + 1) * 4 + (entry + 1) * entrySize <= 511; entry++) {
				const offset = page[(count + 1) * 4 + entry * entrySize] * 2;
				const from = u32(page, entry * 4);
				const to = u32(page, entry * 4 + 4);
				if (to <= from) {
					continue;
				}
				const size = !offset ? 0 : isParagraph ? (page[offset] ? page[offset] * 2 - 1 : u8(page, offset + 1) * 2) : page[offset];
				runs.push({ from, to, changes: slice(page, offset + (isParagraph && !page[offset] ? 2 : 1), size) });
			}
		}
		if (runs.some((run, index) => index > 0 && run.from < runs[index - 1].from)) {
			runs.sort((first, second) => first.from - second.from);
		}
		return { from: runs.map(run => run.from), to: runs.map(run => run.to), changes: runs.map(run => run.changes) };
	}
	pieceAt(position: number): Piece | undefined {
		const index = lastAtOrBelow(this.starts, position);
		return index < 0 ? undefined : this.pieces[index];
	}
	/** What the paragraph's formatting says at a place that is in this piece. */
	paragraphChanges(piece: Piece, position: number): Buffer {
		return lookup(this.paragraphRuns, offsetIn(piece, position));
	}
	/** Whether a paragraph ends with the break at this place, as LibreOffice writes one: Word itself has the break inside a paragraph. */
	endsParagraph(position: number): boolean {
		const piece = this.pieceAt(position);
		if (!piece) {
			return false;
		}
		const fileOffset = offsetIn(piece, position);
		const index = lastAtOrBelow(this.paragraphRuns.from, fileOffset);
		return index >= 0 && this.paragraphRuns.to[index] === fileOffset + sizeOfLetter(piece);
	}
	/** The changes to the letters at a place that is in this piece, and up to where they go. */
	letterChanges(piece: Piece, position: number): { changes: Buffer; end: number } {
		const runs = this.letterRuns;
		const fileOffset = offsetIn(piece, position);
		const index = lastAtOrBelow(runs.from, fileOffset);
		const isInside = index >= 0 && fileOffset < runs.to[index];
		const next = isInside ? runs.to[index] : (runs.from[index + 1] ?? Infinity);
		return {
			changes: isInside ? runs.changes[index] : NO_BYTES,
			end: Math.min(piece.to, position + Math.ceil((next - fileOffset) / sizeOfLetter(piece))),
		};
	}
}
const sizeOfLetter = (piece: Piece): number => (piece.wide ? 2 : 1);
const offsetIn = (piece: Piece, position: number): number => piece.offset + (position - piece.from) * sizeOfLetter(piece);
function lookup(runs: FormattingRuns, fileOffset: number): Buffer {
	const index = lastAtOrBelow(runs.from, fileOffset);
	return index >= 0 && fileOffset < runs.to[index] ? runs.changes[index] : NO_BYTES;
}
/** Title, author and so on, by the names that the new files have for them. */
export function readInfo(cfb: Cfb, info: Record<string, string>): void {
	if (!cfb.has('\u0005SummaryInformation')) {
		return;
	}
	const bytes = cfb.read('\u0005SummaryInformation');
	const start = u32(bytes, 44);
	const count = Math.min(100, u32(bytes, start + 4));
	const offsets = new Map<number, number>();
	for (let index = 0; index < count; index++) {
		offsets.set(u32(bytes, start + 8 + index * 8), start + u32(bytes, start + 12 + index * 8));
	}
	const codePage = u16(bytes, (offsets.get(1) ?? -9) + 4) || 1252;
	for (const [id, key] of [
		[2, 'title'],
		[3, 'subject'],
		[4, 'creator'],
		[5, 'keywords'],
		[6, 'description'],
	] as const) {
		const offset = offsets.get(id);
		if (offset !== undefined && u32(bytes, offset) === 30) {
			info[key] = decodeCodePage(slice(bytes, offset + 8, Math.min(4000, u32(bytes, offset + 4))), codePage)
				.split('\0')[0]
				.trim();
		}
	}
}
