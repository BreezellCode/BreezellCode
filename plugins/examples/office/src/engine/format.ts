import SSF from 'ssf';
import { Err, general, One } from './values';

/** One part of a number format: which numbers it is for, its colour, and what it writes. */
interface Part {
	holds?: (v: number) => boolean;
	/** Only numbers below zero come here, so their sign is left to the format. */ below?: boolean;
	color?: string;
	kind: 'digits' | 'date' | 'other' | 'text';
	code: string;
	bits: Bit[];
	group?: boolean;
	/** Powers of ten the number is moved by, for percent and thousands. */ shift: number;
	places: number;
}
type Bit = { t: 'lit' | '0' | '#' | '?' | '.' | ',' | '@'; v: string };
/** The formats a file names by their number alone. */
export const BUILTIN_FORMATS: Record<number, string> = {
	0: 'General',
	1: '0',
	2: '0.00',
	3: '#,##0',
	4: '#,##0.00',
	9: '0%',
	10: '0.00%',
	11: '0.00E+00',
	12: '# ?/?',
	13: '# ??/??',
	14: 'yyyy/m/d',
	15: 'd-mmm-yy',
	16: 'd-mmm',
	17: 'mmm-yy',
	18: 'h:mm AM/PM',
	19: 'h:mm:ss AM/PM',
	20: 'h:mm',
	21: 'h:mm:ss',
	22: 'yyyy/m/d h:mm',
	37: '#,##0 ;(#,##0)',
	38: '#,##0 ;[Red](#,##0)',
	39: '#,##0.00;(#,##0.00)',
	40: '#,##0.00;[Red](#,##0.00)',
	41: '_(* #,##0_);_(* \\(#,##0\\);_(* "-"_);_(@_)',
	42: '_($* #,##0_);_($* \\(#,##0\\);_($* "-"_);_(@_)',
	43: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)',
	44: '_($* #,##0.00_);_($* \\(#,##0.00\\);_($* "-"??_);_(@_)',
	45: 'mm:ss',
	46: '[h]:mm:ss',
	47: 'mmss.0',
	48: '##0.0E+0',
	49: '@',
};
const COLORS: Record<string, string> = {
	red: '#FF0000',
	blue: '#0000FF',
	green: '#00A000',
	magenta: '#FF00FF',
	cyan: '#00A0A0',
	yellow: '#C0A000',
};
const TOKEN = /"([^"]*)"?|\\([\s\S])|_([\s\S])|\*([\s\S])|\[([^\]]*)\]|(;)|(General|AM\/PM|A\/P|E[+-])|([\s\S])/giy;
const known = new Map<string, Part[]>();
const literal = (s: string) => [...s].map(c => `\\${c}`).join('');

const isSlot = (bit: Bit): boolean => /[0#?]/.test(bit.t);
const CONDITIONS: Record<string, (limit: number) => (v: number) => boolean> = {
	'<': limit => v => v < limit,
	'>': limit => v => v > limit,
	'<=': limit => v => v <= limit,
	'>=': limit => v => v >= limit,
	'=': limit => v => v === limit,
	'<>': limit => v => v !== limit,
};
const newPart = (): Part => ({ kind: 'digits', code: '', bits: [], shift: 0, places: 0 });

/** Cuts a format into its parts. */
class FormatReader {
	private readonly parts: Part[] = [];
	private part = newPart();
	private isDate = false;
	private isOther = false;
	read(format: string): Part[] {
		TOKEN.lastIndex = 0;
		for (let match: RegExpExecArray | null; TOKEN.lastIndex < format.length && (match = TOKEN.exec(format));) {
			const [all, quoted, escaped, gap, fill, bracket, semicolon, word, char] = match;
			if (semicolon) {
				this.finishPart();
			} else if (quoted !== undefined) {
				this.addLiteral(quoted);
			} else if (escaped !== undefined) {
				this.addLiteral(escaped);
			} else if (gap !== undefined) {
				this.addLiteral(' ');
			} else if (fill !== undefined) {
				continue;
			} else if (bracket !== undefined) {
				this.readBracket(bracket, all);
			} else if (word) {
				this.readWord(word);
			} else {
				this.readSign(char);
			}
		}
		this.finishPart();
		return this.parts;
	}
	private addLiteral(text: string): void {
		this.part.code += literal(text);
		this.part.bits.push({ t: 'lit', v: text });
	}
	/** A sign that is both in the code and one of the bits. */
	private addBit(t: Bit['t'], char: string): void {
		this.part.code += char;
		this.part.bits.push({ t, v: char });
	}
	/** Adds the part that was read and begins the next. */
	private finishPart(): void {
		const { part } = this;
		const { bits } = part;
		part.kind = this.isDate ? 'date' : this.isOther ? 'other' : bits.some(bit => bit.t === '@') ? 'text' : 'digits';
		const pointAt = bits.findIndex(bit => bit.t === '.');
		const wholeEnd = pointAt < 0 ? bits.length : pointAt;
		const firstSlot = bits.findIndex(isSlot);
		const lastSlot = bits.slice(0, wholeEnd).findLastIndex(isSlot);
		// a comma between digits groups them, one after them divides by a thousand, one before them is only a sign
		part.bits = bits.filter((bit, i) => {
			if (bit.t !== ',') {
				return true;
			}
			if (firstSlot < 0 || i < firstSlot) {
				bit.t = 'lit';
				return true;
			}
			if (i < lastSlot) {
				part.group = true;
			} else {
				part.shift -= 3;
			}
			return false;
		});
		const newPointAt = part.bits.findIndex(bit => bit.t === '.');
		part.places = newPointAt < 0 ? 0 : part.bits.slice(newPointAt).filter(isSlot).length;
		this.parts.push(part);
		this.part = newPart();
		this.isDate = this.isOther = false;
	}
	/** A currency, a time that goes past its limit, a colour or a condition. */
	private readBracket(text: string, all: string): void {
		const { part } = this;
		const currency = /^\$([^-]*)/.exec(text);
		const condition = /^\s*(<=|>=|<>|=|<|>)\s*(-?[\d.]+)\s*$/.exec(text);
		if (currency) {
			this.addLiteral(currency[1]);
		} else if (/^(h+|m+|s+)$/i.test(text)) {
			part.code += all;
			this.isDate = true;
		} else if (COLORS[text.toLowerCase()]) {
			part.color = COLORS[text.toLowerCase()];
		} else if (condition) {
			const [, op, number] = condition;
			const limit = Number(number);
			part.holds = CONDITIONS[op](limit);
			part.below = (op[0] === '<' && op !== '<>' && limit <= 0) || (op === '=' && limit < 0);
		}
	}
	private readWord(word: string): void {
		if (/^a/i.test(word)) {
			this.isDate = true;
			this.part.code += word === word.toLowerCase() && word.length === 3 ? `\\\u0002${word}` : word;
		} else {
			this.isOther = true;
			this.part.code += /^e/i.test(word) ? word.toUpperCase() : word;
		}
	}
	private readSign(char: string): void {
		if (/[0#?.,@]/.test(char)) {
			this.addBit(char as Bit['t'], char);
		} else if (char === '%') {
			this.part.shift += 2;
			this.addBit('lit', char);
		} else if (/[ymdhsbe]/i.test(char)) {
			this.isDate = true;
			this.part.code += char;
		} else if (char === '/') {
			this.isOther ||= !this.isDate;
			this.addBit('lit', char);
		} else if (/[1-9]/.test(char) && this.isOther) {
			this.part.code += char;
		} else {
			this.addLiteral(char);
		}
	}
}

/** The decimal digits before and after the point, rounded as Excel does it: on the fifteen digits it knows, a five goes up. */
function decimal(value: number, shift: number, places: number): [string, string] {
	const [mantissa, exponent] = Math.abs(value).toExponential(14).split('e');
	let figures = mantissa.replace('.', '');
	let pointAt = +exponent + 1 + shift;
	const kept = pointAt + places;
	if (kept < 0) {
		return ['', '0'.repeat(places)];
	}
	if (kept < figures.length) {
		const roundUp = figures[kept] >= '5';
		figures = figures.slice(0, kept);
		if (roundUp) {
			let i = kept - 1;
			while (i >= 0 && figures[i] === '9') {
				i--;
			}
			if (i < 0) {
				figures = `1${'0'.repeat(kept)}`;
				pointAt++;
			} else {
				figures = figures.slice(0, i) + (+figures[i] + 1) + '0'.repeat(kept - 1 - i);
			}
		}
	}
	const all = pointAt < 0 ? '0'.repeat(-pointAt) + figures : figures.padEnd(pointAt + places, '0');
	const wholeLength = Math.max(pointAt, 0);
	return [all.slice(0, wholeLength).replace(/^0+/, ''), all.slice(wholeLength).padEnd(places, '0').slice(0, places)];
}
function digits(part: Part, value: number): string {
	const [whole, after] = decimal(value, part.shift, part.places);
	const pointAt = part.bits.findIndex(b => b.t === '.');
	const left = pointAt < 0 ? part.bits : part.bits.slice(0, pointAt);
	const slotCount = left.filter(b => b.t !== 'lit').length;
	let out = '';
	let used = 0;
	let slotsSeen = 0;
	const putDigit = (digit: string) => {
		if (part.group && used && used % 3 === 0) {
			out = (digit === ' ' ? ' ' : ',') + out;
		}
		out = digit + out;
		used++;
	};
	const putRest = () => {
		while (used < whole.length) {
			putDigit(whole[whole.length - 1 - used]);
		}
	};
	if (!slotCount && pointAt >= 0) {
		putRest();
	}
	for (let i = left.length - 1; i >= 0; i--) {
		const bit = left[i];
		if (bit.t === 'lit') {
			out = bit.v + out;
			continue;
		}
		slotsSeen++;
		if (used < whole.length) {
			putDigit(whole[whole.length - 1 - used]);
		} else if (bit.t !== '#') {
			putDigit(bit.t === '0' ? '0' : ' ');
		}
		if (slotsSeen === slotCount) {
			putRest();
		}
	}
	if (pointAt >= 0) {
		const needed = after.replace(/0+$/, '').length;
		let position = 0;
		for (const bit of part.bits.slice(pointAt)) {
			if (bit.t === '.') {
				out += '.';
			} else if (bit.t === 'lit') {
				out += bit.v;
			} else {
				out += position < needed ? after[position] : bit.t === '0' ? '0' : bit.t === '?' ? ' ' : '';
				position++;
			}
		}
	}
	return out;
}
/** Dates, fractions and powers of ten, which the library writes. */
function library(part: Part, value: number, y1904: boolean): string {
	let code = part.code.replace(/(^|[^s\]\\])s(\.0+)/gi, '$1\\\u0001ss$2');
	if (part.kind === 'date') {
		/* a full stop between the parts of a date, as in 31.12.2026 */ code = code.replace(
			/(\\[\s\S])|\.(?!0)/g,
			(_, escaped: string | undefined) => escaped ?? '\\.',
		);
	}
	return SSF.format(code, value, { date1904: y1904 })
		.replace(/\u0001 ?0?/g, '')
		.replace(/\u0002(.)/g, (_, c: string) => c.toLowerCase())
		.replace(/\u0000/g, '');
}

/** A number as a cell without a format shows it, with at most eleven signs. */
const short = (v: number): string => SSF.format('General', v);
/** A value as its cell shows it, with the colour its format names (`[Red]`). */
export function show(value: One, format: string, y1904 = false): { text: string; color?: string } {
	if (value === null) {
		return { text: '' };
	}
	if (value instanceof Err) {
		return { text: value.code };
	}
	const plainText = typeof value === 'number' ? '' : typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : value;
	if (!format || format === 'General') {
		return { text: typeof value === 'number' ? short(value) : plainText };
	}
	let parts = known.get(format);
	if (!parts) {
		if (known.size > 1000) {
			known.clear();
		}
		known.set(format, (parts = new FormatReader().read(format)));
	}
	const last = parts[parts.length - 1];
	const forText = parts[3] ?? (last.kind === 'text' ? last : undefined);
	const write = (f: Part, s: string) => f.bits.map(b => (b.t === '@' ? s : b.v)).join('');
	if (typeof value !== 'number') {
		return forText ? { text: write(forText, plainText), color: forText.color } : { text: plainText };
	}
	const numberParts = parts.slice(0, 3).filter(f => f !== forText);
	if (!numberParts.length) {
		return { text: write(forText!, general(value)), color: forText!.color };
	}
	const hasConditions = numberParts.some(f => f.holds);
	const index = hasConditions
		? numberParts[0].holds?.(value)
			? 0
			: numberParts[1]?.holds?.(value)
				? 1
				: numberParts[0].holds && numberParts[1]?.holds
					? 2
					: 1
		: numberParts.length > 1 && value < 0
			? 1
			: numberParts.length > 2 && value === 0
				? 2
				: 0;
	const part = numberParts[index];
	if (!part) {
		return { text: short(value) };
	}
	const absolute = Math.abs(value);
	const minus = value < 0 && (hasConditions ? !part.below : index !== 1) ? '-' : '';
	let text: string;
	if (part.kind === 'date') {
		if (value < 0 && !/\[[hms]/i.test(part.code)) {
			return { text: '########' };
		}
		try {
			text = minus + library(part, absolute, y1904);
		} catch {
			text = short(value);
		}
	} else if (part.kind === 'other') {
		try {
			text = minus + library(part, absolute, y1904);
		} catch {
			text = short(value);
		}
	} else {
		text = minus + digits(part, absolute);
	}
	return { text, color: part.color };
}
