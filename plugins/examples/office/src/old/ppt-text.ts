import { bytesOf, firstOf, childrenOf, DrawingRecord } from './escher';
import { RECORD } from './ppt-records';

/** The texts of an old presentation ([MS-PPT] 2.9): plain letters, and lists of runs that say how paragraphs and letters differ from the master's. */
export interface ParagraphLook {
	bullet?: boolean;
	/** Whether a bullet has a font, colour and size of its own. */ ownFont?: boolean;
	ownColor?: boolean;
	ownSize?: boolean;
	/** The bullet's letter, and how that looks. */ char?: number;
	font?: number;
	size?: number;
	color?: number;
	align?: number;
	/** Spacing: in percent, or below zero in units. */ line?: number;
	before?: number;
	after?: number;
	left?: number;
	indent?: number;
	defaultTab?: number;
	tabs?: [position: number, kind: number][];
	isRightToLeft?: boolean;
	numbering?: { kind: number; from: number };
}
export interface LetterLook {
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	shadow?: boolean;
	emboss?: boolean;
	/** Fonts by their numbers. */ font?: number;
	eastAsian?: number;
	ansi?: number;
	symbol?: number;
	size?: number;
	color?: number;
	/** Above or below the line, in percent. */ raise?: number;
	/** Which of the block's extras the paragraph has. */ extra?: number;
}
export interface Level {
	paragraph: ParagraphLook;
	letters: LetterLook;
}
export interface Font {
	name: string;
	charset: number;
}
/** One text with all that is said of it. */
export interface Block {
	type: number;
	text: string;
	paragraphs: { length: number; level: number; look: ParagraphLook }[];
	runs: { length: number; look: LetterLook }[];
	/** Letters that stand for a number, a date or a footer. */ marks: { at: number; kind: string }[];
	links: { from: number; to: number; action: DrawingRecord }[];
	/** Numbering and picture bullets, which came later. */ extras: ParagraphLook[];
	/** Tabs and indents by level. */ ruler: ParagraphLook[];
}
/** What a text is for ([MS-PPT] 2.13.33). */
export const TEXT = { title: 0, body: 1, other: 4, centerBody: 5, centerTitle: 6, halfBody: 7, quarterBody: 8 };
/** The kinds of text that take over from another kind. */
export const BASE_TEXT: Record<number, number> = {
	[TEXT.centerBody]: TEXT.body,
	[TEXT.centerTitle]: TEXT.title,
	[TEXT.halfBody]: TEXT.body,
	[TEXT.quarterBody]: TEXT.body,
};
const MAX_LEVEL = 4;
const MAX_TABS = 200;

/** Reads numbers one after the other; behind the end there are only zeros. */
class Cursor {
	constructor(
		readonly bytes: Buffer,
		public at = 0,
	) {}
	get left(): number {
		return this.bytes.length - this.at;
	}
	u16(): number {
		const value = this.left >= 2 ? this.bytes.readUInt16LE(this.at) : 0;
		this.at += 2;
		return value;
	}
	s16(): number {
		return (this.u16() << 16) >> 16;
	}
	u32(): number {
		const value = this.left >= 4 ? this.bytes.readUInt32LE(this.at) : 0;
		this.at += 4;
		return value;
	}
}
const withoutUndefined = <T extends object>(object: T): T => {
	for (const key of Object.keys(object) as (keyof T)[]) {
		if (object[key] === undefined) {
			delete object[key];
		}
	}
	return object;
};
const bitOf = (mask: number, bit: number): boolean => !!((mask >>> bit) & 1);

const readTabs = (cursor: Cursor): [number, number][] =>
	Array.from({ length: Math.min(cursor.u16(), MAX_TABS) }, () => [cursor.s16(), cursor.u16()]);
/** The order of the fields is that of the file; the mask in front says which of them are there. */
function readParagraphLook(cursor: Cursor): ParagraphLook {
	const mask = cursor.u32();
	const readS16 = (bit: number) => (bitOf(mask, bit) ? cursor.s16() : undefined);
	const readU16 = (bit: number) => (bitOf(mask, bit) ? cursor.u16() : undefined);
	const flags = mask & 15 ? cursor.u16() : 0;
	const flagOf = (bit: number) => (bitOf(mask, bit) ? bitOf(flags, bit) : undefined);
	const look: ParagraphLook = {
		bullet: flagOf(0),
		ownFont: flagOf(1),
		ownColor: flagOf(2),
		ownSize: flagOf(3),
		char: readU16(7),
		font: readU16(4),
		size: readS16(6),
		color: bitOf(mask, 5) ? cursor.u32() : undefined,
		align: readU16(11),
		line: readS16(12),
		before: readS16(13),
		after: readS16(14),
		left: readS16(8),
		indent: readS16(10),
		defaultTab: readS16(15),
	};
	if (bitOf(mask, 20)) {
		look.tabs = readTabs(cursor);
	}
	if (bitOf(mask, 16)) {
		cursor.u16();
	}
	if ((mask >>> 17) & 7) {
		cursor.u16();
	}
	if (bitOf(mask, 21)) {
		look.isRightToLeft = !!(cursor.u16() & 1);
	}
	return withoutUndefined(look);
}
function readLetterLook(cursor: Cursor): LetterLook {
	const mask = cursor.u32();
	const readU16 = (bit: number) => (bitOf(mask, bit) ? cursor.u16() : undefined);
	const flags = mask & 0x3eb7 ? cursor.u16() : 0;
	const flagOf = (bit: number) => (bitOf(mask, bit) ? bitOf(flags, bit) : undefined);
	return withoutUndefined({
		bold: flagOf(0),
		italic: flagOf(1),
		underline: flagOf(2),
		shadow: flagOf(4),
		emboss: flagOf(9),
		extra: mask & 0x3c00 ? (flags >> 10) & 15 : undefined,
		font: readU16(16),
		eastAsian: readU16(21),
		ansi: readU16(22),
		symbol: readU16(23),
		size: readU16(17),
		color: bitOf(mask, 18) ? cursor.u32() : undefined,
		raise: bitOf(mask, 19) ? cursor.s16() : undefined,
	});
}
/** The five levels of a master's text of one kind. */
export function readLevels(record: DrawingRecord): Level[] {
	const cursor = new Cursor(bytesOf(record));
	const count = Math.min(cursor.u16(), 5);
	const levels: Level[] = [];
	for (let i = 0; i < count; i++) {
		if (record.instance >= 5) {
			cursor.u16();
		}
		// a deeper level says only what is different
		const above = record.instance < 5 ? levels.at(-1) : undefined;
		const paragraph = { ...above?.paragraph, ...readParagraphLook(cursor) };
		levels.push({ paragraph, letters: { ...above?.letters, ...readLetterLook(cursor) } });
	}
	return levels;
}
/** Numbering and picture bullets. Of the pictures and the letters' part nothing is used; they are only read over. */
export function readExtras(record: DrawingRecord | undefined): ParagraphLook[] {
	if (!record) {
		return [];
	}
	const cursor = new Cursor(bytesOf(record));
	const looks: ParagraphLook[] = [];
	while (cursor.left >= 12) {
		const mask = cursor.u32();
		if (bitOf(mask, 23)) {
			cursor.u16();
		}
		const isNumbered = bitOf(mask, 25) ? cursor.u16() : 0;
		const numbering = bitOf(mask, 24) ? { kind: cursor.u16(), from: cursor.u16() } : undefined;
		looks.push(isNumbered ? { numbering: numbering ?? { kind: 3, from: 1 } } : {});
		const letterMask = cursor.u32();
		if (bitOf(letterMask, 20)) {
			cursor.u32();
		}
		skipTextInfo(cursor);
	}
	return looks;
}
/** Language and spelling of a run. */
function skipTextInfo(cursor: Cursor): void {
	const mask = cursor.u32();
	for (const bit of [0, 1, 2, 6]) {
		if (bitOf(mask, bit)) {
			cursor.u16();
		}
	}
	if (bitOf(mask, 5)) {
		cursor.u32();
	}
	if (bitOf(mask, 9)) {
		const count = cursor.u32();
		cursor.at += Math.min(count, 1000) * 4;
	}
}

const MARK_KINDS: Record<number, string> = {
	0xfd8: 'slidenum',
	0xff7: 'datetime',
	0xff8: 'datetime1',
	0xff9: 'header',
	0xffa: 'footer',
	0x1015: 'datetime1',
};
/** Texts out of a row of records; each begins with its kind. */
export function readBlocks(records: DrawingRecord[]): Block[] {
	const blocks: Block[] = [];
	for (const record of records) {
		const block = blocks.at(-1);
		if (record.type === RECORD.textHeader) {
			const type = record.end - record.start >= 4 ? record.buffer.readUInt32LE(record.start) : TEXT.other;
			blocks.push({ type, text: '', paragraphs: [], runs: [], marks: [], links: [], extras: [], ruler: [] });
		} else if (block) {
			readIntoBlock(block, record);
		}
	}
	for (const block of blocks) {
		block.links = block.links.filter(link => link.to > link.from);
	}
	return blocks;
}
function readIntoBlock(block: Block, record: DrawingRecord): void {
	switch (record.type) {
		case RECORD.textUnicode:
			block.text = record.buffer.toString('utf16le', record.start, record.end - ((record.end - record.start) % 2));
			break;
		case RECORD.textLatin:
			block.text = record.buffer.toString('latin1', record.start, record.end);
			break;
		case RECORD.textRuns:
			readRuns(block, new Cursor(bytesOf(record)));
			break;
		case RECORD.textLevels: {
			const cursor = new Cursor(bytesOf(record));
			block.paragraphs = [];
			while (cursor.left >= 6) {
				block.paragraphs.push({ length: cursor.u32(), level: Math.min(cursor.u16(), MAX_LEVEL), look: {} });
			}
			break;
		}
		case RECORD.textRuler:
			block.ruler = readRuler(new Cursor(bytesOf(record)));
			break;
		case RECORD.click:
			block.links.push({ from: 0, to: 0, action: record });
			break;
		case RECORD.clickRange: {
			const link = block.links.at(-1);
			if (link && record.end - record.start >= 8) {
				link.from = record.buffer.readInt32LE(record.start);
				link.to = record.buffer.readInt32LE(record.start + 4);
			}
			break;
		}
		default: {
			const kind = MARK_KINDS[record.type];
			if (kind && record.end - record.start >= 4) {
				block.marks.push({
					at: record.buffer.readInt32LE(record.start),
					kind: kind === 'datetime' ? `datetime${Math.min(13, (record.buffer[record.start + 4] ?? 0) + 1)}` : kind,
				});
			}
		}
	}
}
/** The looks of the paragraphs, then those of the letters; each list is as long as the text with its end. */
function readRuns(block: Block, cursor: Cursor): void {
	const total = block.text.length + 1;
	for (let read = 0; read < total && cursor.left > 0;) {
		const length = cursor.u32();
		const level = Math.min(cursor.u16(), MAX_LEVEL);
		block.paragraphs.push({ length, level, look: readParagraphLook(cursor) });
		read += length;
		if (!length) {
			break;
		}
	}
	for (let read = 0; read < total && cursor.left > 0;) {
		const length = cursor.u32();
		block.runs.push({ length, look: readLetterLook(cursor) });
		read += length;
		if (!length) {
			break;
		}
	}
}
function readRuler(cursor: Cursor): ParagraphLook[] {
	const mask = cursor.u32();
	if (mask & 2) {
		cursor.u16();
	}
	if (mask & 1) {
		cursor.u16();
	}
	const tabs = mask & 4 ? readTabs(cursor) : undefined;
	return Array.from({ length: MAX_LEVEL + 1 }, (_, level) =>
		withoutUndefined({
			left: bitOf(mask, 3 + level) ? cursor.s16() : undefined,
			indent: bitOf(mask, 8 + level) ? cursor.s16() : undefined,
			tabs,
		}),
	);
}
/** The fonts of the file, by their number. */
export function readFonts(environment: DrawingRecord | undefined): Font[] {
	const fonts: Font[] = [];
	for (const record of childrenOf(firstOf(childrenOf(environment), RECORD.fonts))) {
		if (record.type === RECORD.font && record.end - record.start >= 68) {
			fonts[record.instance] = {
				name: record.buffer.toString('utf16le', record.start, record.start + 64).replace(/\0.*$/s, ''),
				charset: record.buffer[record.start + 64],
			};
		}
	}
	return fonts;
}
