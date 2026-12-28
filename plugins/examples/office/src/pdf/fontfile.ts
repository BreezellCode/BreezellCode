import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Font files: which letters one holds, and a small copy with only some of them to put into a PDF. */
interface Table {
	at: number;
	size: number;
}
export class Sfnt {
	private readonly tables = new Map<string, Table>();
	readonly count: number;
	readonly em: number;
	private readonly long: boolean;
	private readonly metrics: number;
	private map?: (cp: number) => number;
	/** `member`: which one of a collection. Throws when it is not a font with outlines of its own kind (TrueType). */
	constructor(
		readonly bytes: Buffer,
		member = 0,
	) {
		let at = 0;
		if (bytes.toString('latin1', 0, 4) === 'ttcf') {
			at = bytes.readUInt32BE(12 + 4 * member);
		}
		const tableCount = bytes.readUInt16BE(at + 4);
		for (let index = 0; index < tableCount; index++) {
			const entry = at + 12 + index * 16;
			this.tables.set(bytes.toString('latin1', entry, entry + 4), {
				at: bytes.readUInt32BE(entry + 8),
				size: bytes.readUInt32BE(entry + 12),
			});
		}
		if (!this.tables.has('glyf') || !this.tables.has('loca')) {
			throw new Error('not TrueType');
		}
		const head = this.at('head');
		this.em = bytes.readUInt16BE(head + 18) || 1000;
		this.long = bytes.readInt16BE(head + 50) === 1;
		this.count = bytes.readUInt16BE(this.at('maxp') + 4);
		this.metrics = this.tables.has('hhea') ? bytes.readUInt16BE(this.at('hhea') + 34) : 0;
	}
	private at(tag: string): number {
		const table = this.tables.get(tag);
		if (!table) {
			throw new Error(`no ${tag}`);
		}
		return table.at;
	}
	private range(glyph: number): [number, number] {
		const loca = this.at('loca');
		const glyf = this.at('glyf');
		return this.long
			? [glyf + this.bytes.readUInt32BE(loca + glyph * 4), glyf + this.bytes.readUInt32BE(loca + glyph * 4 + 4)]
			: [glyf + 2 * this.bytes.readUInt16BE(loca + glyph * 2), glyf + 2 * this.bytes.readUInt16BE(loca + glyph * 2 + 2)];
	}
	/** Whether something is drawn for it. */
	drawn(glyph: number): boolean {
		if (glyph < 0 || glyph >= this.count) {
			return false;
		}
		try {
			const [start, end] = this.range(glyph);
			return end > start;
		} catch {
			return false;
		}
	}
	/** In thousandths of the size. */
	width(glyph: number): number {
		return this.metrics ? (this.bytes.readUInt16BE(this.at('hmtx') + 4 * Math.min(glyph, this.metrics - 1)) * 1000) / this.em : 1000;
	}
	get cmap(): boolean {
		return this.tables.has('cmap');
	}
	/** The glyph of a letter; 0 when there is none. `code`: that of a font with an encoding of its own. */
	gid(codePoint: number, code?: number): number {
		this.map ??= this.maps();
		return this.map(codePoint) || (code === undefined ? 0 : this.map(code) || this.map(0xf000 + code));
	}
	private maps(): (cp: number) => number {
		const { bytes: bytes } = this;
		if (!this.cmap) {
			return () => 0;
		}
		const at = this.at('cmap');
		const subtableCount = bytes.readUInt16BE(at + 2);
		const subtables = Array.from({ length: subtableCount }, (_, index) => ({
			p: bytes.readUInt16BE(at + 4 + index * 8),
			e: bytes.readUInt16BE(at + 6 + index * 8),
			at: at + bytes.readUInt32BE(at + 8 + index * 8),
		}));
		const rank = (subtable: { p: number; e: number }) =>
			subtable.p === 3 && subtable.e === 10
				? 5
				: subtable.p === 0 && subtable.e !== 5
					? 4
					: subtable.p === 3 && subtable.e === 1
						? 3
						: subtable.p === 3
							? 2
							: 1;
		const best = subtables
			.filter(subtable => [0, 4, 6, 12].includes(bytes.readUInt16BE(subtable.at)))
			.sort((x, y) => rank(y) - rank(x) || bytes.readUInt16BE(y.at) - bytes.readUInt16BE(x.at))[0];
		if (!best) {
			return () => 0;
		}
		const start = best.at;
		const format = bytes.readUInt16BE(start);
		if (format === 0) {
			return codePoint => (codePoint < 256 ? bytes[start + 6 + codePoint] : 0);
		}
		if (format === 6) {
			const first = bytes.readUInt16BE(start + 6);
			const count = bytes.readUInt16BE(start + 8);
			return codePoint =>
				codePoint >= first && codePoint < first + count ? bytes.readUInt16BE(start + 10 + 2 * (codePoint - first)) : 0;
		}
		if (format === 12) {
			const groups = bytes.readUInt32BE(start + 12);
			return codePoint => {
				let low = 0;
				let high = groups - 1;
				while (low <= high) {
					const middle = (low + high) >> 1;
					const group = start + 16 + middle * 12;
					if (codePoint < bytes.readUInt32BE(group)) {
						high = middle - 1;
					} else if (codePoint > bytes.readUInt32BE(group + 4)) {
						low = middle + 1;
					} else {
						return bytes.readUInt32BE(group + 8) + codePoint - bytes.readUInt32BE(group);
					}
				}
				return 0;
			};
		}
		const segmentCount = bytes.readUInt16BE(start + 6) / 2;
		const ends = start + 14;
		const starts = ends + segmentCount * 2 + 2;
		const deltas = starts + segmentCount * 2;
		const offsets = deltas + segmentCount * 2;
		return codePoint => {
			if (codePoint > 0xffff) {
				return 0;
			}
			let low = 0;
			let high = segmentCount - 1;
			while (low < high) {
				const middle = (low + high) >> 1;
				if (bytes.readUInt16BE(ends + middle * 2) < codePoint) {
					low = middle + 1;
				} else {
					high = middle;
				}
			}
			const firstCode = bytes.readUInt16BE(starts + low * 2);
			if (codePoint < firstCode || codePoint > bytes.readUInt16BE(ends + low * 2)) {
				return 0;
			}
			const offset = bytes.readUInt16BE(offsets + low * 2);
			const delta = bytes.readUInt16BE(deltas + low * 2);
			if (!offset) {
				return (codePoint + delta) & 0xffff;
			}
			const glyphAt = offsets + low * 2 + offset + 2 * (codePoint - firstCode);
			const glyph = glyphAt + 1 < bytes.length ? bytes.readUInt16BE(glyphAt) : 0;
			return glyph ? (glyph + delta) & 0xffff : 0;
		};
	}
	/** What a PDF says about a font, in thousandths of the size. */
	about(): { ascent: number; descent: number; box: number[] } {
		const { bytes: bytes } = this;
		const scale = 1000 / this.em;
		const head = this.at('head');
		const hhea = this.at('hhea');
		const measure = (pos: number) => Math.round(bytes.readInt16BE(pos) * scale);
		return {
			ascent: measure(hhea + 4),
			descent: measure(hhea + 6),
			box: [measure(head + 36), measure(head + 38), measure(head + 40), measure(head + 42)],
		};
	}
	/** The same font with only these glyphs. They keep their numbers. */
	subset(glyphs: Iterable<number>): Buffer {
		const { bytes: bytes } = this;
		const keep = new Set<number>([0]);
		const todo = [...glyphs];
		while (todo.length) {
			const glyph = todo.pop()!;
			if ((keep.has(glyph) && glyph) || glyph >= this.count) {
				continue;
			}
			keep.add(glyph);
			const [start, end] = this.range(glyph);
			if (end - start < 10 || bytes.readInt16BE(start) >= 0) {
				continue;
			}
			for (let pos = start + 10, more = true; more && pos + 4 <= end;) {
				const flags = bytes.readUInt16BE(pos);
				todo.push(bytes.readUInt16BE(pos + 2));
				pos += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
				more = !!(flags & 0x20);
			}
		}
		const count = Math.max(...keep) + 1;
		const loca = Buffer.alloc(4 * (count + 1));
		const hmtx = Buffer.alloc(4 * count);
		const parts: Buffer[] = [];
		let at = 0;
		for (let glyph = 0; glyph < count; glyph++) {
			loca.writeUInt32BE(at, glyph * 4);
			if (!keep.has(glyph)) {
				continue;
			}
			const [start, end] = this.range(glyph);
			const size = (end - start + 3) & ~3;
			const part = Buffer.alloc(size);
			bytes.copy(part, 0, start, end);
			parts.push(part);
			at += size;
			const metrics = this.at('hmtx');
			const measured = Math.min(glyph, this.metrics - 1);
			hmtx.writeUInt16BE(bytes.readUInt16BE(metrics + 4 * measured), glyph * 4);
			hmtx.writeInt16BE(
				glyph < this.metrics
					? bytes.readInt16BE(metrics + 4 * measured + 2)
					: bytes.readInt16BE(metrics + 4 * this.metrics + 2 * (glyph - this.metrics)),
				glyph * 4 + 2,
			);
		}
		loca.writeUInt32BE(at, count * 4);
		const copy = (tag: string): Buffer => {
			const table = this.tables.get(tag)!;
			return Buffer.from(bytes.subarray(table.at, table.at + table.size));
		};
		const head = copy('head');
		const hhea = copy('hhea');
		const maxp = copy('maxp');
		head.writeInt16BE(1, 50);
		head.writeUInt32BE(0, 8);
		hhea.writeUInt16BE(count, 34);
		maxp.writeUInt16BE(count, 4);
		const tables: [string, Buffer][] = [
			['glyf', Buffer.concat(parts)],
			['head', head],
			['hhea', hhea],
			['hmtx', hmtx],
			['loca', loca],
			['maxp', maxp],
			...['cvt ', 'fpgm', 'prep'].filter(tag => this.tables.has(tag)).map((tag): [string, Buffer] => [tag, copy(tag)]),
		];
		tables.sort((first, second) => (first[0] < second[0] ? -1 : 1));
		const checksum = (data: Buffer): number => {
			let sum = 0;
			for (let pos = 0; pos + 3 < data.length; pos += 4) {
				sum = (sum + data.readUInt32BE(pos)) >>> 0;
			}
			return sum;
		};
		const header = Buffer.alloc(12 + 16 * tables.length);
		const log = Math.floor(Math.log2(tables.length));
		header.writeUInt32BE(0x00010000, 0);
		header.writeUInt16BE(tables.length, 4);
		header.writeUInt16BE(16 << log, 6);
		header.writeUInt16BE(log, 8);
		header.writeUInt16BE(tables.length * 16 - (16 << log), 10);
		let pos = header.length;
		const body: Buffer[] = [];
		const heads: number[] = [];
		tables.forEach(([tag, data], index) => {
			const full = data.length % 4 ? Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))]) : data;
			header.write(tag, 12 + index * 16, 'latin1');
			header.writeUInt32BE(checksum(full), 16 + index * 16);
			header.writeUInt32BE(pos, 20 + index * 16);
			header.writeUInt32BE(data.length, 24 + index * 16);
			if (tag === 'head') {
				heads.push(pos);
			}
			body.push(full);
			pos += full.length;
		});
		const file = Buffer.concat([header, ...body]);
		file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, heads[0] + 8);
		return file;
	}
}

/** The names of the glyphs of a font in the format of PostScript (CFF), or the numbers of its characters. */
export function cffHolds(bytes: Buffer): { names?: Set<string>; cids?: Set<number> } {
	const readIndex = (start: number): { list: [number, number][]; end: number } => {
		const count = bytes.readUInt16BE(start);
		if (!count) {
			return { list: [], end: start + 2 };
		}
		const size = bytes[start + 2];
		const offsetOf = (item: number) => bytes.readUIntBE(start + 3 + item * size, size);
		const dataStart = start + 2 + (count + 1) * size;
		return {
			list: Array.from({ length: count }, (_, item) => [dataStart + offsetOf(item), dataStart + offsetOf(item + 1)]),
			end: dataStart + offsetOf(count),
		};
	};
	const name = readIndex(bytes[2]);
	const topDicts = readIndex(name.end);
	const strings = readIndex(topDicts.end);
	const dict = new Map<number, number[]>();
	let args: number[] = [];
	for (let [pos, end] = topDicts.list[0]; pos < end;) {
		const byte = bytes[pos++];
		if (byte <= 21) {
			dict.set(byte === 12 ? 1200 + bytes[pos++] : byte, args);
			args = [];
		} else if (byte === 28) {
			args.push(bytes.readInt16BE(pos));
			pos += 2;
		} else if (byte === 29) {
			args.push(bytes.readInt32BE(pos));
			pos += 4;
		} else if (byte === 30) {
			while (pos < end && (bytes[pos] & 15) !== 15) {
				pos++;
			}
			pos++;
			args.push(0);
		} else if (byte < 247) {
			args.push(byte - 139);
		} else if (byte < 251) {
			args.push((byte - 247) * 256 + bytes[pos++] + 108);
		} else {
			args.push(-(byte - 251) * 256 - bytes[pos++] - 108);
		}
	}
	const glyphCount = readIndex(dict.get(17)?.[0] ?? 0).list.length;
	const charset = dict.get(15)?.[0] ?? 0;
	const glyphNames: number[] = [0];
	if (charset <= 2) {
		for (let id = 1; id < glyphCount; id++) {
			glyphNames.push(id);
		}
	} else {
		let pos = charset + 1;
		const format = bytes[charset];
		while (glyphNames.length < glyphCount) {
			const id = bytes.readUInt16BE(pos);
			pos += 2;
			if (format === 0) {
				glyphNames.push(id);
				continue;
			}
			const following = format === 1 ? bytes[pos] : bytes.readUInt16BE(pos);
			pos += format;
			for (let offset = 0; offset <= following && glyphNames.length < glyphCount; offset++) {
				glyphNames.push(id + offset);
			}
		}
	}
	if (dict.has(1230)) {
		return { cids: new Set(glyphNames) };
	}
	return {
		names: new Set(
			glyphNames.map(id => (id < 391 ? (STANDARD[id] ?? '') : bytes.toString('latin1', ...(strings.list[id - 391] ?? [0, 0])))),
		),
	};
}
/** The first names every CFF font knows by number. */
const STANDARD =
	'.notdef space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand questiondown grave acute circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash AE ordfeminine Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis agrave aring atilde ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ydieresis zcaron'.split(
		' ',
	);
/** The names of the glyphs of a Type 1 font; they lie in its scrambled part. */
export function type1Holds(bytes: Buffer): Set<string> {
	let at = bytes.indexOf('eexec') + 5;
	if (at < 5) {
		return new Set();
	}
	while (bytes[at] === 32 || bytes[at] === 10 || bytes[at] === 13 || bytes[at] === 9) {
		at++;
	}
	let scrambled = bytes.subarray(at);
	if (/^[0-9a-fA-F\s]{8}/.test(scrambled.toString('latin1', 0, 8))) {
		scrambled = Buffer.from(scrambled.toString('latin1').replace(/\s/g, ''), 'hex');
	}
	const clear = Buffer.alloc(scrambled.length);
	for (let index = 0, key = 55665; index < scrambled.length; index++) {
		clear[index] = scrambled[index] ^ (key >> 8);
		key = ((scrambled[index] + key) * 52845 + 22719) & 0xffff;
	}
	const text = clear.toString('latin1');
	const names = new Set<string>();
	for (const match of text.slice(Math.max(0, text.indexOf('/CharStrings'))).matchAll(/\/([\w.]+) \d+ (?:RD|-\||\S{1,3}) /g)) {
		names.add(match[1]);
	}
	return names;
}

export type Family = 'sans' | 'serif' | 'mono';
export interface Style {
	name: string;
	family: Family;
	bold: boolean;
	italic: boolean;
	/** Which writing its letters belong to, when the PDF says so. */ script?: Script;
}
export type Script = 'sc' | 'tc' | 'jp' | 'kr';
interface Installed {
	file: string;
	index: number;
	weight: number;
	italic: boolean;
}
const fontFolders = (): string[] => {
	const home = os.homedir();
	return process.platform === 'win32'
		? [
				path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts'),
				path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts'),
			]
		: process.platform === 'darwin'
			? ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts', path.join(home, 'Library', 'Fonts')]
			: [
					'/usr/share/fonts',
					'/usr/local/share/fonts',
					path.join(home, '.local', 'share', 'fonts'),
					path.join(home, '.fonts'),
					'/mnt/c/Windows/Fonts',
				];
};
const plainName = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
let installedFonts: Map<string, Installed[]> | undefined;
/** The computer's own TrueType fonts by name; only the names are read, and only once somebody needs a font. */
function installed(): Map<string, Installed[]> {
	if (installedFonts) {
		return installedFonts;
	}
	installedFonts = new Map();
	const files: string[] = [];
	const collect = (folder: string, depth: number): void => {
		try {
			for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
				const file = path.join(folder, entry.name);
				if (entry.isDirectory() && depth < 4) {
					collect(file, depth + 1);
				} else if (/\.(ttf|ttc)$/i.test(entry.name)) {
					files.push(file);
				}
			}
		} catch {
			/* not there */
		}
	};
	fontFolders().forEach(folder => collect(folder, 0));
	for (const file of files) {
		let fd = -1;
		try {
			fd = fs.openSync(file, 'r');
			const read = (at: number, length: number) => {
				const buffer = Buffer.alloc(length);
				fs.readSync(fd, buffer, 0, length, at);
				return buffer;
			};
			const head = read(0, 268);
			const inCollection = head.toString('latin1', 0, 4) === 'ttcf' ? Math.min(head.readUInt32BE(8), 64) : 0;
			for (let index = 0; index < (inCollection || 1); index++) {
				const at = inCollection ? head.readUInt32BE(12 + 4 * index) : 0;
				const tableCount = read(at + 4, 2).readUInt16BE(0);
				const directory = read(at + 12, tableCount * 16);
				const table = (tag: string) => {
					for (let entry = 0; entry < tableCount; entry++) {
						if (directory.toString('latin1', entry * 16, entry * 16 + 4) === tag) {
							return { at: directory.readUInt32BE(entry * 16 + 8), size: directory.readUInt32BE(entry * 16 + 12) };
						}
					}
					return undefined;
				};
				const name = table('name');
				const os2Table = table('OS/2');
				if (!table('glyf') || !name) {
					continue;
				}
				const os2 = os2Table ? read(os2Table.at, 64) : Buffer.alloc(64);
				if ((os2.readUInt16BE(8) & 0xf) === 2) {
					continue; /* may not be put into files */
				}
				const nameTable = read(name.at, Math.min(name.size, 200_000));
				const storage = nameTable.readUInt16BE(4);
				const names = new Set<string>();
				let style = '';
				for (let record = 0, recordCount = nameTable.readUInt16BE(2); record < recordCount; record++) {
					const entry = 6 + record * 12;
					const platform = nameTable.readUInt16BE(entry);
					const id = nameTable.readUInt16BE(entry + 6);
					if (![1, 2, 4, 6, 16].includes(id)) {
						continue;
					}
					const raw = nameTable.subarray(
						storage + nameTable.readUInt16BE(entry + 10),
						storage + nameTable.readUInt16BE(entry + 10) + nameTable.readUInt16BE(entry + 8),
					);
					const value = platform === 1 ? raw.toString('latin1') : Buffer.from(raw).swap16().toString('utf16le');
					if (id === 2) {
						style ||= value;
					} else {
						names.add(plainName(value));
					}
				}
				const font: Installed = {
					file,
					index,
					weight: os2Table ? os2.readUInt16BE(4) : /bold/i.test(style) ? 700 : 400,
					italic: os2Table ? !!(os2.readUInt16BE(62) & 1) : /italic|oblique/i.test(style),
				};
				for (const name of names) {
					const fonts = installedFonts.get(name);
					if (fonts) {
						fonts.push(font);
					} else {
						installedFonts.set(name, [font]);
					}
				}
			}
		} catch {
			/* a broken font file */
		} finally {
			if (fd >= 0) {
				fs.closeSync(fd);
			}
		}
	}
	return installedFonts;
}
const loaded = new Map<string, Sfnt>();
let unloadTimer: NodeJS.Timeout | undefined;
/** Font files are large; they are let go when nobody has written for a while. */
function load(installed: Installed): Sfnt | undefined {
	clearTimeout(unloadTimer);
	unloadTimer = setTimeout(() => loaded.clear(), 20_000);
	unloadTimer.unref?.();
	const key = `${installed.file}#${installed.index}`;
	let font = loaded.get(key);
	if (!font) {
		try {
			font = new Sfnt(fs.readFileSync(installed.file), installed.index);
		} catch {
			return undefined;
		}
		if (loaded.size > 3) {
			loaded.clear();
		}
		loaded.set(key, font);
	}
	return font;
}

const HAN_FONTS: Record<Script, Record<'sans' | 'serif', string[]>> = {
	sc: {
		sans: [
			'Microsoft YaHei',
			'DengXian',
			'SimHei',
			'Hiragino Sans GB',
			'STHeiti',
			'WenQuanYi Zen Hei',
			'WenQuanYi Micro Hei',
			'Droid Sans Fallback',
		],
		serif: ['SimSun', 'NSimSun', 'Songti SC', 'STSong', 'FangSong', 'AR PL UMing CN'],
	},
	tc: {
		sans: ['Microsoft JhengHei', 'Heiti TC', 'STHeiti', 'WenQuanYi Zen Hei', 'Droid Sans Fallback'],
		serif: ['PMingLiU', 'MingLiU', 'Songti TC', 'DFKai-SB', 'AR PL UMing TW'],
	},
	jp: {
		sans: ['Yu Gothic', 'Meiryo', 'MS Gothic', 'MS PGothic', 'IPAGothic', 'Droid Sans Fallback'],
		serif: ['Yu Mincho', 'MS Mincho', 'MS PMincho', 'IPAMincho'],
	},
	kr: {
		sans: ['Malgun Gothic', 'Gulim', 'Dotum', 'AppleGothic', 'NanumGothic', 'Droid Sans Fallback'],
		serif: ['Batang', 'AppleMyungjo', 'NanumMyeongjo'],
	},
};
const OTHER_FONTS: Record<Family, string[]> = {
	sans: ['Arial', 'Segoe UI', 'Liberation Sans', 'DejaVu Sans', 'Noto Sans', 'Geneva', 'Arial Unicode MS'],
	serif: ['Times New Roman', 'Liberation Serif', 'DejaVu Serif', 'Noto Serif', 'Arial Unicode MS'],
	mono: ['Courier New', 'Consolas', 'Liberation Mono', 'DejaVu Sans Mono', 'Arial Unicode MS'],
};
const isHan = (text: string): boolean => /[\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/.test(text);
export const scriptOf = (text: string): Script | undefined =>
	/[\u3040-\u30ff]/.test(text) ? 'jp' : /[\uac00-\ud7a3]/.test(text) ? 'kr' : undefined;
/** The installed font that holds this letter and looks most like the one wanted. `sameOnly`: only that very font. */
export function fontFor(
	letter: string,
	style: Style,
	sameOnly = false,
):
	| {
			key: string;
			font: Sfnt;
			/** It has no slanted or bold letters of its own; they have to be made of the plain ones. */ lean: boolean;
			heavy: boolean;
	  }
	| undefined {
	const fonts = installed();
	const codePoint = letter.codePointAt(0)!;
	const chinese: Script = /[-_](TW|HK|MO|Hant)/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'tc' : 'sc';
	const script = scriptOf(letter) ?? style.script ?? chinese;
	const fullName = style.name.replace(/^[A-Z]{6}\+/, '');
	const familyName = fullName.replace(/[,-]?(Bold|Italic|Oblique|Regular|BoldMT|ItalicMT|BoldItalicMT|MT|PSMT|PS-\w+|Roman)+$/i, '');
	const kind = style.family === 'serif' ? ('serif' as const) : ('sans' as const);
	const names = sameOnly
		? [fullName, familyName]
		: isHan(letter)
			? [
					...HAN_FONTS[script][kind],
					...HAN_FONTS[script].sans,
					...HAN_FONTS[script].serif,
					...HAN_FONTS[chinese][kind],
					...HAN_FONTS[chinese].sans,
					'Arial Unicode MS',
				]
			: [...OTHER_FONTS[style.family], ...OTHER_FONTS.sans];
	for (const name of names) {
		const candidates = fonts.get(plainName(name));
		if (!candidates) {
			continue;
		}
		const distance = (candidate: Installed) =>
			Math.abs(candidate.weight - (style.bold ? 700 : 400)) + (candidate.italic === style.italic ? 0 : 150);
		for (const candidate of [...candidates].sort((first, second) => distance(first) - distance(second)).slice(0, 2)) {
			const font = load(candidate);
			const glyph = font?.gid(codePoint);
			if (font && glyph && (font.drawn(glyph) || /\s/.test(letter))) {
				return {
					key: `${candidate.file}#${candidate.index}`,
					font,
					lean: style.italic && !candidate.italic,
					heavy: style.bold && candidate.weight < 600,
				};
			}
		}
	}
	return undefined;
}
