import {
	PDFArray,
	PDFDict,
	PDFHexString,
	PDFName,
	PDFNumber,
	PDFObject,
	PDFStream,
	PDFString,
	StandardFontEmbedder,
	StandardFonts,
} from '@cantoo/pdf-lib';
import { cffHolds, Family, Script, Sfnt, Style, type1Holds } from './fontfile';
import { numberOf, pdfName } from './objects';
import { bytesOf } from './stream';

/** A font as a page uses it: what its codes mean, how wide they are, and which letters can be written with it. */
export interface Code {
	code: number;
	/** How many bytes it takes. */ byteCount: number;
	text: string;
	/** Width in thousandths of the size. */ width: number;
}
/** The code as it stands in a content. */
export const hexOf = (code: Code): string => code.code.toString(16).padStart(code.byteCount * 2, '0');
const nameOf = (object: PDFObject | undefined): string => (object instanceof PDFName ? object.decodeText() : '');
type Afm = {
	font: { getWidthOfGlyph(n: string): number | undefined };
	encoding: { supportedCodePoints: number[]; encodeUnicodeCodePoint(c: number): { code: number; name: string } };
};
const standardMetrics = (name: string): Afm => StandardFontEmbedder.for(name as never) as unknown as Afm;
let letterByGlyphName: Map<string, string> | undefined;
const ACCENTS: Record<string, string> = {
	grave: '\u0300',
	acute: '\u0301',
	circumflex: '\u0302',
	tilde: '\u0303',
	macron: '\u0304',
	breve: '\u0306',
	dotaccent: '\u0307',
	dieresis: '\u0308',
	ring: '\u030a',
	hungarumlaut: '\u030b',
	caron: '\u030c',
	commaaccent: '\u0327',
	cedilla: '\u0327',
	ogonek: '\u0328',
};
const GLYPH_NAMES: Record<string, string> = {
	fi: 'fi',
	fl: 'fl',
	ff: 'ff',
	ffi: 'ffi',
	ffl: 'ffl',
	dotlessi: 'ı',
	Lslash: 'Ł',
	lslash: 'ł',
	fraction: '⁄',
	minus: '−',
	Euro: '€',
	nbspace: '\u00a0',
	sfthyphen: '\u00ad',
	middot: '·',
	Dcroat: 'Đ',
	dcroat: 'đ',
	Tbar: 'Ŧ',
	tbar: 'ŧ',
	Eng: 'Ŋ',
	eng: 'ŋ',
	kgreenlandic: 'ĸ',
	IJ: 'Ĳ',
	ij: 'ĳ',
	Idotaccent: 'İ',
	quotereversed: '‛',
	'.notdef': '',
};
/** The letter behind the name of a glyph. */
function letterOf(name: string): string {
	if (!letterByGlyphName) {
		letterByGlyphName = new Map(Object.entries(GLYPH_NAMES));
		for (const font of [StandardFonts.ZapfDingbats, StandardFonts.Symbol, StandardFonts.Helvetica]) {
			const { encoding } = standardMetrics(font);
			for (const codePoint of encoding.supportedCodePoints) {
				letterByGlyphName.set(encoding.encodeUnicodeCodePoint(codePoint).name, String.fromCodePoint(codePoint));
			}
		}
		letterByGlyphName.set('space', ' ');
		letterByGlyphName.set('hyphen', '-');
	}
	const known = letterByGlyphName.get(name);
	if (known !== undefined) {
		return known;
	}
	const base = name.split('.')[0];
	if (base !== name && base) {
		return letterOf(base);
	}
	let match = /^uni((?:[0-9A-F]{4})+)$/.exec(name);
	if (match) {
		return match[1]
			.match(/.{4}/g)!
			.map(hex => String.fromCharCode(parseInt(hex, 16)))
			.join('');
	}
	match = /^u([0-9A-F]{4,6})$/.exec(name);
	if (match) {
		return String.fromCodePoint(Math.min(0x10ffff, parseInt(match[1], 16)));
	}
	match = /^afii100(\d\d)$/.exec(name);
	if (match) {
		const index = +match[1];
		return index === 23
			? 'Ё'
			: index === 71
				? 'ё'
				: index >= 17 && index <= 49
					? String.fromCharCode(0x410 + index - 17 - (index > 23 ? 1 : 0))
					: index >= 65 && index <= 97
						? String.fromCharCode(0x430 + index - 65 - (index > 71 ? 1 : 0))
						: '';
	}
	match = /^([A-Za-z])(\w+)$/.exec(name);
	return match && ACCENTS[match[2]] ? (match[1] + ACCENTS[match[2]]).normalize('NFC') : '';
}
/** The codes of Adobe's standard encoding that are not those of Windows. */
const STANDARD: Record<number, string> = Object.fromEntries(
	"27 ’,60 ‘,A1 ¡,A2 ¢,A3 £,A4 ⁄,A5 ¥,A6 ƒ,A7 §,A8 ¤,A9 ',AA “,AB «,AC ‹,AD ›,AE fi,AF fl,B1 –,B2 †,B3 ‡,B4 ·,B6 ¶,B7 •,B8 ‚,B9 „,BA ”,BB »,BC …,BD ‰,BF ¿,C1 `,C2 ´,C3 ˆ,C4 ˜,C5 ¯,C6 ˘,C7 ˙,C8 ¨,CA ˚,CB ¸,CD ˝,CE ˛,CF ˇ,D0 —,E1 Æ,E3 ª,E8 Ł,E9 Ø,EA Œ,EB º,F1 æ,F5 ı,F8 ł,F9 ø,FA œ,FB ß"
		.split(',')
		.map(entry => [parseInt(entry, 16), entry.slice(3)]),
);
const WINDOWS_1252 = new TextDecoder('windows-1252');
const MAC_ROMAN = new TextDecoder('macintosh');

interface CMap {
	map: Map<number, string>;
	cids: Map<number, number>;
	ranges: [number, number, number][];
	spaces: [number, number, number][];
}
const hexText = (hex: string): string => {
	let text = '';
	for (let pos = 0; pos + 3 < hex.length; pos += 4) {
		text += String.fromCharCode(parseInt(hex.slice(pos, pos + 4), 16));
	}
	return hex.length === 2 ? String.fromCharCode(parseInt(hex, 16)) : text;
};
function parseCMap(source: string): CMap {
	const result: CMap = { map: new Map(), cids: new Map(), ranges: [], spaces: [] };
	for (const [, kind, body] of source.matchAll(/begin(codespacerange|bfchar|bfrange|cidchar|cidrange)([\s\S]*?)end\1/g)) {
		if (kind === 'codespacerange') {
			for (const match of body.matchAll(/<\s*([\da-f\s]+)>\s*<\s*([\da-f\s]+)>/gi)) {
				const low = match[1].replace(/\s/g, '');
				result.spaces.push([low.length / 2, parseInt(low, 16), parseInt(match[2].replace(/\s/g, ''), 16)]);
			}
		} else if (kind === 'bfchar') {
			for (const match of body.matchAll(/<\s*([\da-f\s]+)>\s*<\s*([\da-f\s]*)>/gi)) {
				result.map.set(parseInt(match[1].replace(/\s/g, ''), 16), hexText(match[2].replace(/\s/g, '')));
			}
		} else if (kind === 'bfrange') {
			for (const match of body.matchAll(/<\s*([\da-f\s]+)>\s*<\s*([\da-f\s]+)>\s*(?:<\s*([\da-f\s]*)>|\[([^\]]*)\])/gi)) {
				const first = parseInt(match[1].replace(/\s/g, ''), 16);
				const last = Math.min(parseInt(match[2].replace(/\s/g, ''), 16), first + 65535);
				if (match[4] !== undefined) {
					[...match[4].matchAll(/<\s*([\da-f\s]*)>/gi)].forEach((item, index) =>
						result.map.set(first + index, hexText(item[1].replace(/\s/g, ''))),
					);
					continue;
				}
				const text = hexText(match[3].replace(/\s/g, ''));
				const lastCode = text.charCodeAt(text.length - 1);
				for (let code = first; code <= last; code++) {
					result.map.set(code, text.slice(0, -1) + String.fromCharCode(lastCode + code - first));
				}
			}
		} else if (kind === 'cidchar') {
			for (const match of body.matchAll(/<\s*([\da-f\s]+)>\s*(\d+)/gi)) {
				result.cids.set(parseInt(match[1].replace(/\s/g, ''), 16), +match[2]);
			}
		} else {
			for (const match of body.matchAll(/<\s*([\da-f\s]+)>\s*<\s*([\da-f\s]+)>\s*(\d+)/gi)) {
				result.ranges.push([parseInt(match[1].replace(/\s/g, ''), 16), parseInt(match[2].replace(/\s/g, ''), 16), +match[3]]);
			}
		}
	}
	return result;
}
const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
/** The older code pages that fonts for Chinese, Japanese and Korean are addressed with. */
const CODE_PAGES: [RegExp, string][] = [
	[/^(GB|UniGB)/, 'gbk'],
	[/^(B5|ETen|HKscs)/, 'big5'],
	[/RKSJ/, 'shift_jis'],
	[/^(EUC|H$|V$)/, 'euc-jp'],
	[/^KSC/, 'euc-kr'],
];

export class Face {
	readonly style: Style;
	readonly two: boolean;
	readonly tall: boolean;
	readonly ascent: number;
	readonly descent: number;
	readonly unit: number;
	private readonly uni = new Map<number, string>();
	private readonly wide = new Map<number, number>();
	private usual = 0;
	private readonly names = new Map<number, string>();
	private back?: Map<string, number>;
	private code: CMap | undefined;
	private page?: TextDecoder;
	private utf = false;
	private readonly held: (c: number) => boolean;
	private readonly sub: PDFDict | undefined;
	constructor(private readonly d: PDFDict) {
		const subtype = nameOf(d.lookup(pdfName('Subtype')));
		const descendants = d.lookup(pdfName('DescendantFonts'));
		const descendant = subtype === 'Type0' && descendants instanceof PDFArray ? descendants.lookup(0) : undefined;
		this.two = subtype === 'Type0';
		this.sub = descendant instanceof PDFDict ? descendant : undefined;
		const descriptor = (this.sub ?? d).lookup(pdfName('FontDescriptor'));
		const fontInfo = descriptor instanceof PDFDict ? descriptor : undefined;
		const baseName = nameOf(d.lookup(pdfName('BaseFont')));
		const flags = numberOf(fontInfo?.lookup(pdfName('Flags')), 0);
		const lowerName = baseName.toLowerCase();
		const systemInfo = this.sub?.lookup(pdfName('CIDSystemInfo'));
		const ordering = systemInfo instanceof PDFDict ? systemInfo.lookup(pdfName('Ordering')) : undefined;
		const family: Family =
			flags & 1 || /cour|mono|consol|menlo|typewriter/.test(lowerName)
				? 'mono'
				: flags & 2 ||
					  (/times|serif|roman|georgia|garamond|cambria|song|ming|mincho|batang|myeongjo|cmr|minion|palatino|book/.test(
							lowerName,
					  ) &&
							!/sans/.test(lowerName))
					? 'serif'
					: 'sans';
		const script =
			({ GB1: 'sc', CNS1: 'tc', Japan1: 'jp', Korea1: 'kr', KR: 'kr' } as Record<string, Script>)[
				ordering instanceof PDFString || ordering instanceof PDFHexString ? ordering.decodeText() : ''
			] ??
			(/jhenghei|mingliu|dfkai|kaiu/.test(lowerName)
				? 'tc'
				: /yahei|simsun|simhei|dengxian|fangsong|kaiti|song/.test(lowerName)
					? 'sc'
					: /gothic|mincho|meiryo|hiragino/.test(lowerName) && !/malgun/.test(lowerName)
						? 'jp'
						: /malgun|batang|gulim|dotum/.test(lowerName)
							? 'kr'
							: undefined);
		this.style = {
			name: baseName,
			family,
			script,
			bold:
				numberOf(fontInfo?.lookup(pdfName('FontWeight')), 400) >= 600 ||
				!!(flags & 0x40000) ||
				/bold|black|heavy|semibold|-bd|cmbx/.test(lowerName),
			italic: numberOf(fontInfo?.lookup(pdfName('ItalicAngle')), 0) !== 0 || /italic|oblique/.test(lowerName),
		};
		this.ascent = plausible(numberOf(fontInfo?.lookup(pdfName('Ascent')), 0) / 1000, 0.6, 1.1, 0.88);
		this.descent = -plausible(Math.abs(numberOf(fontInfo?.lookup(pdfName('Descent')), 0)) / 1000, 0.1, 0.4, 0.22);
		const matrix = d.lookup(pdfName('FontMatrix'));
		this.unit = subtype === 'Type3' && matrix instanceof PDFArray ? numberOf(matrix.lookup(0), 0.001) * 1000 : 1;
		const toUnicode = d.lookup(pdfName('ToUnicode'));
		if (toUnicode instanceof PDFStream) {
			try {
				for (const [code, text] of parseCMap(latin1(bytesOf(toUnicode))).map) {
					if (text && text !== '\0' && text !== '\ufffd') {
						this.uni.set(code, text);
					}
				}
			} catch {
				/* said as text that cannot be read */
			}
		}
		if (this.two) {
			this.tall = this.readTwo(d.lookup(pdfName('Encoding')));
		} else {
			this.tall = false;
			this.readOne(d, baseName, subtype, flags, fontInfo);
		}
		this.held = this.holds(fontInfo, subtype);
	}
	/** Codes of one byte. */
	private readOne(dict: PDFDict, baseName: string, subtype: string, flags: number, fontInfo?: PDFDict): void {
		const encoding = dict.lookup(pdfName('Encoding'));
		const baseEncoding =
			encoding instanceof PDFName
				? nameOf(encoding)
				: encoding instanceof PDFDict
					? nameOf(encoding.lookup(pdfName('BaseEncoding')))
					: '';
		const plainName = baseName.replace(/^[A-Z]{6}\+/, '');
		const symbolFont = /^(Symbol|ZapfDingbats)/.exec(plainName)?.[1];
		const addLetter = (code: number, text: string) => {
			if (text && !this.uni.has(code)) {
				this.uni.set(code, text);
			}
		};
		const embedded = ['FontFile', 'FontFile2', 'FontFile3'].some(key => fontInfo?.has(pdfName(key)));
		if (encoding instanceof PDFDict) {
			const differences = encoding.lookup(pdfName('Differences'));
			if (differences instanceof PDFArray) {
				let code = 0;
				for (const item of differences.asArray()) {
					if (item instanceof PDFNumber) {
						code = item.asNumber();
					} else if (item instanceof PDFName) {
						this.names.set(code, item.decodeText());
						addLetter(code, letterOf(item.decodeText()));
						code++;
					}
				}
			}
		}
		if (symbolFont && !baseEncoding) {
			const { encoding: symbolEncoding } = standardMetrics(symbolFont);
			for (const codePoint of symbolEncoding.supportedCodePoints) {
				const glyph = symbolEncoding.encodeUnicodeCodePoint(codePoint);
				addLetter(glyph.code, String.fromCodePoint(codePoint));
			}
		} else if (baseEncoding || !embedded || !(flags & 4) || subtype === 'TrueType') {
			for (let code = 32; code < 256; code++) {
				addLetter(
					code,
					baseEncoding === 'MacRomanEncoding'
						? MAC_ROMAN.decode(Uint8Array.of(code))
						: baseEncoding === 'WinAnsiEncoding' || subtype === 'TrueType'
							? WINDOWS_1252.decode(Uint8Array.of(code))
							: (STANDARD[code] ?? (code < 127 ? String.fromCharCode(code) : '')),
				);
			}
		}
		const widths = dict.lookup(pdfName('Widths'));
		const first = numberOf(dict.lookup(pdfName('FirstChar')), 0);
		if (widths instanceof PDFArray) {
			widths.asArray().forEach((_, index) => this.wide.set(first + index, numberOf(widths.lookup(index), 0)));
			this.usual = numberOf(fontInfo?.lookup(pdfName('MissingWidth')), 0);
			return;
		}
		const style = this.style;
		const standardName =
			symbolFont ??
			(style.family === 'mono'
				? ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique']
				: style.family === 'serif'
					? ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic']
					: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'])[+style.bold + 2 * +style.italic];
		const { font, encoding: standardEncoding } = standardMetrics(standardName);
		this.usual = 500;
		for (const [code, text] of this.uni) {
			try {
				this.wide.set(code, font.getWidthOfGlyph(standardEncoding.encodeUnicodeCodePoint(text.codePointAt(0)!).name) ?? 500);
			} catch {
				/* a letter the font does not have */
			}
		}
	}
	/** Codes of two bytes or of changing length. True when the font is written from top to bottom. */
	private readTwo(encoding: PDFObject | undefined): boolean {
		const descendant = this.sub;
		const widths = descendant?.lookup(pdfName('W'));
		this.usual = numberOf(descendant?.lookup(pdfName('DW')), 1000);
		if (widths instanceof PDFArray) {
			for (let pos = 0; pos < widths.size();) {
				const first = numberOf(widths.lookup(pos), 0);
				const next = widths.lookup(pos + 1);
				if (next instanceof PDFArray) {
					next.asArray().forEach((_, index) => this.wide.set(first + index, numberOf(next.lookup(index), 0)));
					pos += 2;
				} else {
					const width = numberOf(widths.lookup(pos + 2), 0);
					for (let code = first, last = Math.min(numberOf(next, 0), first + 65535); code <= last; code++) {
						this.wide.set(code, width);
					}
					pos += 3;
				}
			}
		}
		if (encoding instanceof PDFStream) {
			this.code = parseCMap(latin1(bytesOf(encoding)));
			return numberOf(encoding.dict.lookup(pdfName('WMode')), 0) === 1;
		}
		const name = nameOf(encoding);
		if (!/^Identity/.test(name)) {
			if (/UTF16|UCS2/.test(name)) {
				this.utf = true;
			} else {
				const page = CODE_PAGES.find(([pattern]) => pattern.test(name));
				if (page) {
					this.page = new TextDecoder(page[1]);
				}
			}
		}
		return /(^|-)V$/.test(name);
	}
	private cid(code: number): number {
		if (!this.code) {
			return code;
		}
		const single = this.code.cids.get(code);
		if (single !== undefined) {
			return single;
		}
		const range = this.code.ranges.find(([first, last]) => code >= first && code <= last);
		return range ? range[2] + code - range[0] : code;
	}
	private width(code: number): number {
		return (
			(this.two
				? this.page || this.utf
					? code < 256
						? 500
						: this.usual
					: (this.wide.get(this.cid(code)) ?? this.usual)
				: (this.wide.get(code) ?? this.usual)) * this.unit
		);
	}
	/** What the codes in a text of the page say. */
	read(bytes: Uint8Array): Code[] {
		const codes: Code[] = [];
		if (!this.two) {
			for (const code of bytes) {
				codes.push({ code: code, byteCount: 1, text: this.uni.get(code) ?? '', width: this.width(code) });
			}
			return codes;
		}
		for (let pos = 0; pos < bytes.length;) {
			let byteCount = 2;
			if (this.page) {
				byteCount = bytes[pos] < 0x80 || (this.page.encoding === 'shift_jis' && bytes[pos] >= 0xa1 && bytes[pos] <= 0xdf) ? 1 : 2;
			} else if (this.utf) {
				byteCount = bytes[pos] >= 0xd8 && bytes[pos] <= 0xdb ? 4 : 2;
			} else if (this.code?.spaces.length) {
				byteCount = 0;
				for (let length = 1, value = 0; length <= 4 && pos + length <= bytes.length; length++) {
					value = value * 256 + bytes[pos + length - 1];
					if (this.code.spaces.some(([size, low, high]) => size === length && value >= low && value <= high)) {
						byteCount = length;
						break;
					}
				}
				byteCount ||= this.code.spaces[0][0];
			}
			let code = 0;
			for (let index = 0; index < byteCount; index++) {
				code = code * 256 + (bytes[pos + index] ?? 0);
			}
			const part = bytes.subarray(pos, pos + byteCount);
			codes.push({
				code: code,
				byteCount: byteCount,
				text:
					this.uni.get(code) ??
					(this.page ? this.page.decode(part) : this.utf ? Buffer.from(part).swap16().toString('utf16le') : ''),
				width: this.width(code),
			});
			pos += byteCount;
		}
		return codes;
	}
	/** The code that writes this letter, when the font has it. */
	write(letter: string): Code | undefined {
		if (this.page || this.tall) {
			return undefined;
		}
		if (this.utf) {
			return /[\u2e80-\u9fff\uac00-\ud7a3\uff00-\uffef]/.test(letter) && letter.length === 1
				? { code: letter.charCodeAt(0), byteCount: 2, text: letter, width: this.width(letter.charCodeAt(0)) }
				: undefined;
		}
		if (!this.back) {
			this.back = new Map();
			for (const [code, text] of this.uni) {
				const known = this.back.get(text);
				if (known === undefined || (!this.held(known) && this.held(code))) {
					this.back.set(text, code);
				}
			}
		}
		const code = this.back.get(letter);
		if (code === undefined || !this.held(code)) {
			return undefined;
		}
		return { code: code, byteCount: this.two ? (this.code?.spaces[0]?.[0] ?? 2) : 1, text: letter, width: this.width(code) };
	}
	/** Fonts in a PDF mostly hold only the letters that were used. This looks into the font itself, so nothing is written that would show as an empty box. */
	private holds(fontInfo: PDFDict | undefined, subtype: string): (c: number) => boolean {
		if (subtype === 'Type3') {
			const procedures = this.d.lookup(pdfName('CharProcs'));
			return code => procedures instanceof PDFDict && procedures.has(pdfName(this.names.get(code) ?? ''));
		}
		const files = ['FontFile', 'FontFile2', 'FontFile3'].map(key => fontInfo?.lookup(pdfName(key)));
		const kind = files.findIndex(file => file instanceof PDFStream);
		if (kind < 0) {
			return code => !this.two || this.wide.has(this.cid(code));
		}
		let holdsCode: ((c: number) => boolean) | undefined;
		const isBlank = (code: number) => /^\s$/.test(this.uni.get(code) ?? '');
		const openFont = (): ((c: number) => boolean) => {
			try {
				const raw = bytesOf(files[kind] as PDFStream);
				const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
				if (kind === 1 || bytes.readUInt32BE(0) === 0x00010000) {
					const font = new Sfnt(bytes);
					if (!this.two) {
						return code => {
							const codePoint = this.uni.get(code)?.codePointAt(0) ?? 0;
							return isBlank(code) ? (this.wide.get(code) ?? 0) > 0 : font.cmap && font.drawn(font.gid(codePoint, code));
						};
					}
					const glyphMap = this.sub?.lookup(pdfName('CIDToGIDMap'));
					const glyphIds = glyphMap instanceof PDFStream ? bytesOf(glyphMap) : undefined;
					return code => {
						const cid = this.cid(code);
						const glyph = glyphIds ? (glyphIds[cid * 2] ?? 0) * 256 + (glyphIds[cid * 2 + 1] ?? 0) : cid;
						return font.drawn(glyph) || (isBlank(code) && this.wide.has(cid));
					};
				}
				let names: Set<string> | undefined;
				if (kind === 0) {
					names = type1Holds(bytes);
				} else {
					let cffBytes = bytes;
					if (bytes.toString('latin1', 0, 4) === 'OTTO') {
						const tableCount = bytes.readUInt16BE(4);
						for (let index = 0; index < tableCount; index++) {
							const entry = 12 + index * 16;
							if (bytes.toString('latin1', entry, entry + 4) === 'CFF ') {
								cffBytes = bytes.subarray(
									bytes.readUInt32BE(entry + 8),
									bytes.readUInt32BE(entry + 8) + bytes.readUInt32BE(entry + 12),
								);
							}
						}
					}
					const held = cffHolds(cffBytes);
					if (held.cids) {
						return code => held.cids!.has(this.cid(code));
					}
					names = held.names;
					if (this.two) {
						return code => this.cid(code) < names!.size;
					}
				}
				const heldNames = names!;
				return code => {
					const glyphName = this.names.get(code);
					if (glyphName) {
						return heldNames.has(glyphName);
					}
					const text = this.uni.get(code);
					return !!text && [...heldNames].some(name => letterOf(name) === text);
				};
			} catch {
				return () => false;
			}
		};
		return code => (holdsCode ??= openFont())(code);
	}
}
/** A measure of the font when it makes sense, or the usual one. */
const plausible = (value: number, low: number, high: number, usual: number): number => (value >= low && value <= high ? value : usual);
