import { Problem } from '../core/problem';
import { Book } from './book';
import { newMeta, Sheet } from './sheet';
import { MAX_COLS, MAX_ROWS } from './formula';
import { Block, blockKey, slotOf, KIND, SET, T_NUM, T_STR } from './grid';
import { show } from './format';
import type { Look } from './styles';
import { dateLike, detached, general, numeric } from './values';

export type Encoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'gb18030' | 'big5' | 'shift_jis' | 'euc-kr' | 'windows-1252';
const COMMON =
	'的一是不了在人有我他中大上个国到时年月日元人民公司地址姓名電話电话們个這这來来為为會会說说對对後后學学實实產产業业數数價价格金額额單单號号類类備备註注合計计總总部門门客戶户商品名稱称市區区路';
/** How a text file's bytes are to be read: by its mark, as UTF-8 when that fits, otherwise the reading with the most everyday characters. */
export function detect(bytes: Buffer): Encoding {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return 'utf-8-bom';
	}
	if (bytes[0] === 0xff && bytes[1] === 0xfe) {
		return 'utf-16le';
	}
	if (bytes[0] === 0xfe && bytes[1] === 0xff) {
		return 'utf-16be';
	}
	try {
		new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		return 'utf-8';
	} catch {
		/* another one */
	}
	const sample = bytes.subarray(0, 200000);
	let best: Encoding = 'windows-1252';
	let bestScore = 0;
	for (const encoding of ['gb18030', 'big5', 'shift_jis', 'euc-kr'] as const) {
		const text = new TextDecoder(encoding).decode(sample);
		let score = 0;
		for (const char of text) {
			if (COMMON.includes(char)) {
				score += 5;
			} else if (
				(encoding === 'shift_jis' && /[\u3040-\u30ff]/.test(char)) ||
				(encoding === 'euc-kr' && /[\uac00-\ud7a3]/.test(char))
			) {
				score += 3;
			} else if (char === '\ufffd') {
				score -= 20;
			} else if (/[\u4e00-\u9fff]/.test(char)) {
				score += 0.5;
			} else if (/[\ue000-\uf8ff\uff66-\uff9f]/.test(char)) {
				score -= 3;
			}
		}
		if (score > bestScore) {
			bestScore = score;
			best = encoding;
		}
	}
	return best;
}
export const decode = (bytes: Buffer, encoding: Encoding): string =>
	encoding === 'utf-8'
		? bytes.toString('utf8')
		: encoding === 'utf-8-bom'
			? bytes.toString('utf8', 3)
			: encoding === 'utf-16le'
				? bytes.toString('utf16le', 2)
				: new TextDecoder(encoding).decode(bytes);
const tables = new Map<Encoding, Map<string, number>>();
export function encode(text: string, encoding: Encoding): Buffer {
	switch (encoding) {
		case 'utf-8':
			return Buffer.from(text, 'utf8');
		case 'utf-8-bom':
			return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
		case 'utf-16le':
			return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
		case 'utf-16be':
			return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
	}
	let codes = tables.get(encoding);
	if (!codes) {
		codes = new Map();
		const decoder = new TextDecoder(encoding, { fatal: true });
		const put = (bytes: number[], code: number) => {
			try {
				const char = decoder.decode(Uint8Array.from(bytes));
				if ([...char].length === 1 && !codes!.has(char)) {
					codes!.set(char, code);
				}
			} catch {
				/* not a character */
			}
		};
		for (let byte = 0x80; byte < 0x100; byte++) {
			put([byte], byte);
		}
		if (encoding !== 'windows-1252') {
			for (let lead = 0x81; lead < 0xff; lead++) {
				for (let trail = 0x40; trail < 0xff; trail++) {
					put([lead, trail], (lead << 8) | trail);
				}
			}
		}
		tables.set(encoding, codes);
	}
	const output = Buffer.alloc(text.length * 2);
	let length = 0;
	for (const char of text) {
		const code = char.charCodeAt(0);
		if (code < 0x80) {
			output[length++] = code;
			continue;
		}
		const encoded = codes.get(char);
		if (encoded === undefined) {
			throw new Problem('encoding', char);
		}
		if (encoded > 255) {
			output[length++] = encoded >> 8;
		}
		output[length++] = encoded & 255;
	}
	return output.subarray(0, length);
}

/** Goes through the fields of a delimited text. `field`: its raw text's ends; `line`: ends of the line without its break, and with it. */
export function scan(
	text: string,
	sep: string,
	field: (r: number, c: number, from: number, to: number) => void,
	line: (r: number, from: number, to: number, end: number) => void,
): void {
	const sepCode = sep.charCodeAt(0);
	const length = text.length;
	let i = 0;
	let r = 0;
	while (i < length) {
		const start = i;
		let c = 0;
		for (;;) {
			const from = i;
			if (text.charCodeAt(i) === 34) {
				for (i++; ;) {
					const quote = text.indexOf('"', i);
					if (quote < 0) {
						i = length;
						break;
					}
					if (text.charCodeAt(quote + 1) === 34) {
						i = quote + 2;
						continue;
					}
					i = quote + 1;
					break;
				}
			}
			let code = 0;
			while (i < length && (code = text.charCodeAt(i)) !== sepCode && code !== 10 && code !== 13) {
				i++;
			}
			field(r, c++, from, i);
			if (i < length && code === sepCode) {
				i++;
				continue;
			}
			break;
		}
		const end = i;
		if (text.charCodeAt(i) === 13) {
			i++;
		}
		if (text.charCodeAt(i) === 10 && (i === end || text.charCodeAt(i - 1) === 13)) {
			i++;
		}
		line(r++, start, end, i);
		if (r > MAX_ROWS) {
			throw new Problem('tooManyRows');
		}
	}
}
function separator(text: string, name: string): string {
	const match = /^sep=(.)\r?\n/i.exec(text);
	if (match) {
		return match[1];
	}
	if (/\.(tsv|tab)$/i.test(name)) {
		return '\t';
	}
	let best = ',';
	let bestScore = 0;
	const sample = text.slice(0, 100000);
	for (const candidate of [',', ';', '\t', '|']) {
		const counts: number[] = [];
		let fields = 0;
		scan(
			sample,
			candidate,
			() => {
				fields++;
			},
			() => {
				counts.push(fields);
				fields = 0;
			},
		);
		if (counts.length > 1) {
			counts.pop();
		}
		const withSeveral = counts.filter(v => v > 1).length;
		const commonest = counts.sort((a, b) => a - b)[counts.length >> 1];
		const score =
			(withSeveral / counts.length) * (counts.filter(v => v === commonest).length / counts.length) * (commonest > 1 ? 1 : 0.1) +
			(candidate === ',' ? 0.01 : 0);
		if (withSeveral && score > bestScore) {
			bestScore = score;
			best = candidate;
		}
	}
	return best;
}
const unquote = (field: string): string =>
	field.charCodeAt(0) === 34 ? field.replace(/^"((?:[^"]|"")*)"?/, (_, s) => s.replace(/""/g, '"')) : field;

/** A csv or tsv file as one sheet. Lines nobody touched keep their text, and so do untouched fields in the others. */
export class CsvFile {
	readonly book = new Book();
	readonly sheet: Sheet;
	readonly sep: string;
	encoding: Encoding;
	private constructor(
		private readonly source: Buffer,
		name: string,
	) {
		this.encoding = detect(source);
		const text = this.text();
		const book = this.book;
		this.sep = separator(text, name);
		book.flat = true;
		const sheet = (this.sheet = book.addSheet(
			name
				.replace(/\.[^.]*$/, '')
				.replace(/[\\/?*[\]:]/g, '_')
				.replace(/^'+|'+$/g, '')
				.slice(0, 31) || 'Sheet1',
		));
		sheet.baseW = 11;
		let usedC = 0;
		let rows = 0;
		let blockRow = -1;
		let rowBlocks: Block[] = [];
		const looks = new Map<string, number>();
		const styleFor = (format: string) => {
			let style = looks.get(format);
			if (style === undefined) {
				looks.set(format, (style = book.styles.with(0, { fmt: format })));
			}
			return style;
		};
		scan(
			text,
			this.sep,
			(r, c, from, to) => {
				if (from === to) {
					return;
				}
				if (c >= MAX_COLS) {
					throw new Problem('tooManyRows');
				}
				if (r >> 6 !== blockRow) {
					blockRow = r >> 6;
					rowBlocks = [];
				}
				let block = rowBlocks[c >> 3];
				if (!block) {
					sheet.blocks.set(blockKey(r, c), (block = rowBlocks[c >> 3] = new Block()));
				}
				const i = slotOf(r, c);
				const field = unquote(text.slice(from, to));
				if (c >= usedC) {
					usedC = c + 1;
				}
				// a value is read as a number or date only when it shows again just as it is written
				if (to - from < 25 && /^-?[\d.]/.test(field)) {
					const match = /^-?(?:0|[1-9]\d{0,14})(?:\.(\d{1,10}))?$/.exec(field);
					if (match && field.length < 17) {
						block.kinds[i] = T_NUM;
						block.values[i] = +field;
						if (match[1] && general(+field) !== field) {
							block.styles[i] = styleFor(`0.${'0'.repeat(match[1].length)}`);
						}
						return;
					}
					const parsed = /[-/:%]/.test(field)
						? (dateLike(field) ??
							(field.endsWith('%') && numeric(field) !== undefined
								? {
										v: numeric(field)!,
										format: `0${/\.(\d+)/.test(field) ? '.' + '0'.repeat(/\.(\d+)/.exec(field)![1].length) : ''}%`,
									}
								: undefined))
						: undefined;
					if (parsed) {
						for (const format of [
							parsed.format,
							'yyyy/mm/dd',
							'mm/dd/yyyy',
							'dd/mm/yyyy',
							parsed.format.replace('h:', 'hh:'),
							'yyyy/mm/dd hh:mm',
							'yyyy/mm/dd hh:mm:ss',
						]) {
							if (show(parsed.v, format).text === field) {
								block.kinds[i] = T_NUM;
								block.values[i] = parsed.v;
								block.styles[i] = styleFor(format);
								return;
							}
						}
					}
				}
				block.kinds[i] = T_STR;
				block.values[i] = book.intern(detached(field));
			},
			r => {
				rows = r + 1;
			},
		);
		const colProps = new Map<number, { size: number }>();
		for (let c = 0; c < Math.min(usedC, 200); c++) {
			let widest = 4;
			for (let r = 0; r < Math.min(rows, 200); r++) {
				const painted = book.paint(sheet, r, c);
				let width = 0;
				for (const char of painted.text.slice(0, 60)) {
					width += char.charCodeAt(0) > 0x2e7f ? 2 : 1;
				}
				if (width > widest) {
					widest = width;
				}
			}
			colProps.set(c, { size: Math.min(360, widest * 7.4 + 18) });
		}
		sheet.meta = newMeta({ usedR: rows, usedC, colProps });
	}
	static open(source: Buffer, name: string): CsvFile {
		return new CsvFile(source, name);
	}
	/** Whether something was made here that a text file has no place for: looks of cells, merged cells, charts and pictures, rules. */
	hasLooks(): boolean {
		const { book } = this;
		const { merges, things, rules, rowProps, colProps } = this.sheet.meta;
		if (merges.length || things.length || rules.length || book.sheets.length > 1) {
			return true;
		}
		const [plain, ...others] = book.styles.looks;
		const isDressed = [
			false,
			...others.map(look => (Object.keys(look) as (keyof Look)[]).some(part => part !== 'fmt' && look[part] !== plain[part])),
		];
		return (
			[...rowProps.values(), ...colProps.values()].some(prop => isDressed[prop.style ?? 0]) ||
			[...this.sheet.blocks.values()].some(block => block.styles.some(style => isDressed[style]))
		);
	}
	private text(): string {
		return decode(this.source, this.encoding === 'utf-8-bom' && this.source[0] !== 0xef ? detect(this.source) : this.encoding);
	}
	save(): Buffer {
		const sourceEncoding = detect(this.source);
		const text = decode(this.source, sourceEncoding);
		const { sheet, sep } = this;
		const { rows, cols, usedR, usedC } = sheet.meta;
		const starts: number[] = [];
		const stops: number[] = [];
		const ends: number[] = [];
		scan(
			text,
			sep,
			() => {},
			(_, start, stop, end) => {
				starts.push(start);
				stops.push(stop);
				ends.push(end);
			},
		);
		const eol = starts.length ? text.slice(stops[0], ends[0]) || '\r\n' : '\r\n';
		const endsWithBreak = !starts.length || ends[starts.length - 1] > stops[starts.length - 1];
		const quote = (t: string) => (t.includes(sep) || /["\r\n]|^\s|\s$/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
		let rowCount = usedR;
		while (rowCount > 0 && rows.keptAt(rowCount - 1) >= starts.length && this.empty(rowCount - 1, usedC)) {
			rowCount--;
		}
		const lines: string[] = [];
		for (let r = 0; r < rowCount; r++) {
			const keptRow = rows.keptAt(r);
			const isOriginal = keptRow < starts.length;
			let touched = !isOriginal || !cols.isPlain;
			for (let c = 0; c < usedC && !touched; c += 8) {
				touched = !!sheet.blocks.get(blockKey(keptRow, cols.keptAt(c)))?.touchedRows?.[keptRow & 63];
			}
			if (!touched) {
				lines.push(text.slice(starts[keptRow], stops[keptRow]));
				continue;
			}
			const rawFields: string[] = [];
			if (isOriginal) {
				scan(
					text.slice(starts[keptRow], stops[keptRow]),
					sep,
					(_, c, from, to) => {
						rawFields[c] = text.slice(starts[keptRow] + from, starts[keptRow] + to);
					},
					() => {},
				);
			}
			const fields: string[] = [];
			let fieldCount = 0;
			for (let c = 0; c < Math.max(usedC, rawFields.length); c++) {
				const keptCol = cols.keptAt(c);
				const block = sheet.blocks.get(blockKey(keptRow, keptCol));
				const i = slotOf(keptRow, keptCol);
				const kind = block?.kinds[i] ?? 0;
				let field = '';
				if (block && (kind & SET || block.formulas?.[i])) {
					if (kind & KIND) {
						field = quote(this.shown(r, c));
					}
					if (field || keptCol < rawFields.length) {
						fieldCount = c + 1;
					}
				} else {
					field = rawFields[keptCol] ?? '';
					if (keptCol < rawFields.length) {
						fieldCount = c + 1;
					}
				}
				fields.push(field);
			}
			fields.length = Math.max(fieldCount, 1);
			lines.push(fields.join(sep));
		}
		return encode(lines.join(eol) + (endsWithBreak && lines.length ? eol : ''), this.encoding);
	}
	/** A number is written in full when its format would round it. */
	private shown(r: number, c: number): string {
		const { book, sheet } = this;
		const value = book.value(sheet, r, c);
		const text = book.shown(sheet, r, c);
		return typeof value === 'number' && !dateLike(text) && numeric(text) !== value ? general(value) : text;
	}
	private empty(r: number, usedC: number): boolean {
		for (let c = 0; c < usedC; c++) {
			if (this.book.value(this.sheet, r, c) !== null) {
				return false;
			}
		}
		return true;
	}
}
