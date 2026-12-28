import { decodeCodePage } from '../core/legacy';
import { ASIAN_CODE_PAGES } from './rtf-fonts';
import type { GroupState } from './rtf-state';
import { isLeadByte } from './word-names';

/** What the scanner tells of, and what it has to know for that. */
export interface ScannerTarget {
	readonly state: GroupState;
	/** Nothing counts until the group ends. */
	readonly isIgnoring: boolean;
	/** The code page of the file, and that of the letters that come next. */
	readonly filePage: number;
	codePageNow(): number;
	openGroup(): void;
	/** False when it was the last one. */
	closeGroup(): boolean;
	/** `isFirst`: the group begins with it. `isStarred`: whoever does not know it leaves the group out. */
	word(name: string, value: number | undefined, isFirst: boolean, isStarred: boolean): void;
	/** Text that came together, before anything changes. */
	writeText(text: string): void;
}

/** Words that stand for one sign. */
const SIGN_WORDS: Record<string, string> = {
	tab: '\t',
	line: '\n',
	emdash: '\u2014',
	endash: '\u2013',
	emspace: '\u2003',
	enspace: '\u2002',
	qmspace: '\u2005',
	bullet: '\u2022',
	lquote: '\u2018',
	rquote: '\u2019',
	ldblquote: '\u201c',
	rdblquote: '\u201d',
	zwj: '\u200d',
	zwnj: '\u200c',
	ltrmark: '\u200e',
	rtlmark: '\u200f',
};

/** Takes a file apart into groups, words and text. */
export class Scanner {
	private index = 0;
	/** Nothing stood in the group so far. */
	private isFirst = false;
	private isStarred = false;
	/** Bytes of text that are not decoded yet. */
	private pending = Buffer.alloc(4096);
	private pendingLength = 0;
	private text = '';
	/** How many signs do not count, as they only stand for the Unicode sign before them. */
	private toSkip = 0;

	constructor(
		private readonly bytes: Buffer,
		private readonly target: ScannerTarget,
	) {}
	read(start: number): void {
		const { bytes, target } = this;
		this.index = start;
		while (this.index < bytes.length) {
			const byte = bytes[this.index];
			if (byte === 123) {
				this.flush();
				this.toSkip = 0;
				target.openGroup();
				this.isFirst = true;
				this.isStarred = false;
				this.index++;
			} else if (byte === 125) {
				this.flush();
				this.toSkip = 0;
				if (!target.closeGroup()) {
					return;
				}
				this.isFirst = false;
				this.index++;
			} else if (target.isIgnoring) {
				this.passIgnored();
			} else if (byte === 10 || byte === 13 || byte === 0) {
				this.index++;
			} else if (byte !== 92) {
				this.readText();
			} else {
				const next = bytes[++this.index];
				if ((next >= 97 && next <= 122) || (next >= 65 && next <= 90)) {
					this.readWord();
				} else {
					this.readSign(next);
				}
			}
		}
	}
	/** To the next brace. */
	private passIgnored(): void {
		const { bytes } = this;
		const end = bytes.length;
		while (this.index < end && bytes[this.index] !== 123 && bytes[this.index] !== 125 && bytes[this.index] !== 92) {
			this.index++;
		}
		if (bytes[this.index] === 92) {
			const binMatch =
				bytes[this.index + 1] === 98 ? /^\\bin(\d+) ?/.exec(bytes.toString('latin1', this.index, this.index + 16)) : null;
			this.index += binMatch ? binMatch[0].length + +binMatch[1] : 2;
		}
	}
	private readText(): void {
		const { bytes } = this;
		const end = bytes.length;
		const { picture, onText } = this.target.state;
		let textEnd = this.index;
		if (picture && !onText) {
			while (textEnd < end && bytes[textEnd] !== 92 && bytes[textEnd] !== 123 && bytes[textEnd] !== 125) {
				textEnd++;
			}
			picture.hex.push(bytes.toString('latin1', this.index, textEnd));
			this.index = textEnd;
			return;
		}
		this.isFirst = false;
		while (
			textEnd < end &&
			bytes[textEnd] < 128 &&
			bytes[textEnd] !== 92 &&
			bytes[textEnd] !== 123 &&
			bytes[textEnd] !== 125 &&
			bytes[textEnd] !== 10 &&
			bytes[textEnd] !== 13 &&
			bytes[textEnd]
		) {
			textEnd++;
		}
		if (textEnd > this.index) {
			const skipped = Math.min(this.toSkip, textEnd - this.index);
			this.toSkip -= skipped;
			this.add(bytes.subarray(this.index + skipped, textEnd));
			this.index = textEnd;
			return;
		}
		const signLength = isLeadByte(bytes[this.index], this.target.codePageNow()) && this.index + 1 < end ? 2 : 1;
		if (this.toSkip) {
			this.toSkip--;
		} else {
			this.add(bytes.subarray(this.index, this.index + signLength));
		}
		this.index += signLength;
	}
	/** A word with its number, and the space that ends it. */
	private readWord(): void {
		const { bytes } = this;
		const end = bytes.length;
		let wordEnd = this.index;
		while (
			wordEnd < end &&
			wordEnd - this.index < 32 &&
			((bytes[wordEnd] >= 97 && bytes[wordEnd] <= 122) || (bytes[wordEnd] >= 65 && bytes[wordEnd] <= 90))
		) {
			wordEnd++;
		}
		const name = bytes.toString('latin1', this.index, wordEnd);
		let value: number | undefined;
		let digitsEnd = bytes[wordEnd] === 45 ? wordEnd + 1 : wordEnd;
		if (bytes[digitsEnd] >= 48 && bytes[digitsEnd] <= 57) {
			const digitsStart = digitsEnd;
			while (bytes[digitsEnd] >= 48 && bytes[digitsEnd] <= 57) {
				digitsEnd++;
			}
			value =
				Math.min(2147483647, +bytes.toString('latin1', digitsStart, Math.min(digitsEnd, digitsStart + 12))) *
				(bytes[wordEnd] === 45 ? -1 : 1);
			wordEnd = digitsEnd;
		}
		this.index = bytes[wordEnd] === 32 ? wordEnd + 1 : wordEnd;
		this.applyWord(name, value);
	}
	private applyWord(name: string, value: number | undefined): void {
		const { bytes } = this;
		if (name === 'u') {
			this.decodePending();
			this.text += String.fromCharCode((value ?? 63) & 0xffff);
			this.toSkip = this.target.state.fallbackLength;
			this.isFirst = false;
			return;
		}
		this.toSkip = 0;
		if (name === 'bin') {
			const size = Math.max(0, value ?? 0);
			if (this.target.state.picture) {
				this.target.state.picture.bytes = bytes.subarray(this.index, this.index + size);
			}
			this.index += size;
			return;
		}
		if (name === 'upr') {
			// the same text twice: the second one is Unicode
			const unicodeText = bytes.indexOf('{\\*\\ud', this.index);
			if (unicodeText >= 0 && unicodeText - this.index < 65536) {
				this.index = unicodeText;
			}
			return;
		}
		if (Object.hasOwn(SIGN_WORDS, name)) {
			this.decodePending();
			this.text += SIGN_WORDS[name];
			this.isFirst = false;
			return;
		}
		this.flush();
		this.target.word(name, value, this.isFirst, this.isStarred);
		this.isFirst = this.isStarred = false;
	}
	/** A sign of the format that is no word, or one that only stands for itself. */
	private readSign(next: number): void {
		const { bytes } = this;
		this.index++;
		if (next === 39) {
			const code = parseInt(bytes.toString('latin1', this.index, this.index + 2), 16);
			this.index += 2;
			this.isFirst = false;
			if (this.toSkip) {
				this.toSkip--;
			} else if (!Number.isNaN(code)) {
				this.add(Buffer.from([code]));
			}
			return;
		}
		if (next === 42) {
			this.isStarred = true;
			return;
		}
		this.isFirst = false;
		if (next === 10 || next === 13) {
			this.flush();
			this.target.word('par', undefined, false, false);
			return;
		}
		const sign =
			next === 126
				? '\u00a0'
				: next === 45
					? '\u00ad'
					: next === 95
						? '\u2011'
						: next === 9 || next === 58 || next === 92 || next === 123 || next === 125
							? String.fromCharCode(next)
							: '';
		if (!sign) {
			return;
		}
		if (this.toSkip) {
			this.toSkip--;
		} else if (sign > '\u007f') {
			this.decodePending();
			this.text += sign;
		} else {
			this.add(Buffer.from([next]));
		}
	}
	private add(added: Buffer): void {
		if (this.pendingLength + added.length > this.pending.length) {
			const larger = Buffer.alloc((this.pendingLength + added.length) * 2);
			this.pending.copy(larger, 0, 0, this.pendingLength);
			this.pending = larger;
		}
		added.copy(this.pending, this.pendingLength);
		this.pendingLength += added.length;
	}
	/** The bytes so far as text. Chinese bytes in a Western font are a slip of the program that wrote them: they count as such when they make whole signs of the file's own code page. */
	private decodePending(): void {
		if (!this.pendingLength) {
			return;
		}
		const bytes = this.pending.subarray(0, this.pendingLength);
		const codePage = this.target.codePageNow();
		this.pendingLength = 0;
		if (codePage === 1252 && ASIAN_CODE_PAGES.has(this.target.filePage)) {
			let asianSigns = 0;
			let index = 0;
			for (; index < bytes.length; index++) {
				if (bytes[index] > 127) {
					if (!isLeadByte(bytes[index], this.target.filePage) || !(bytes[index + 1] >= 0x40)) {
						break;
					}
					asianSigns++;
					index++;
				}
			}
			const asianText = asianSigns && index >= bytes.length ? decodeCodePage(bytes, this.target.filePage) : '';
			if (asianText && !asianText.includes('\ufffd')) {
				this.text += asianText;
				return;
			}
		}
		this.text += codePage ? decodeCodePage(bytes, codePage) : bytes.toString('latin1'); // signs of a font of pictures stay as they are
	}
	/** Text that came together goes where it belongs, before anything changes. */
	flush(): void {
		this.decodePending();
		const { text } = this;
		if (text) {
			this.text = '';
			this.target.writeText(text);
		}
	}
}
