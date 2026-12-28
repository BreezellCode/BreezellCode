import type { Template, Templates } from './formula';
import { tidy } from './spelling';
import { isDateFormat } from './styles';
import { dateLike, Err, errorOf, general, numeric, One, parts } from './values';

/** What typed text means: a value, and the number format it brings to a cell that has none. */
export interface Typed {
	v: One;
	fmt?: string;
}
export function readTyped(text: string, y1904: boolean, lang?: string): Typed {
	if (text === '') {
		return { v: null };
	}
	if (text[0] === "'") {
		return { v: text.slice(1) };
	}
	const trimmed = text.trim();
	if (/^true$/i.test(trimmed)) {
		return { v: true };
	}
	if (/^false$/i.test(trimmed)) {
		return { v: false };
	}
	if (/^#(?:REF!|N\/A|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!)$/i.test(trimmed)) {
		return { v: errorOf(trimmed.toUpperCase()) };
	}
	const plainNumber = numeric(trimmed);
	if (plainNumber !== undefined) {
		return {
			v: plainNumber,
			fmt: trimmed.endsWith('%')
				? /\./.test(trimmed)
					? '0.00%'
					: '0%'
				: /^[+-]?\d{1,3}(,\d{3})+/.test(trimmed)
					? /\./.test(trimmed)
						? '#,##0.00'
						: '#,##0'
					: undefined,
		};
	}
	const money = /^([+-]?)(NT\$|US\$|HK\$|[$¥€£₩])\s?([\d,]+(?:\.\d+)?)$/.exec(trimmed);
	const amount = money && numeric(money[3]);
	if (money && amount !== null && amount !== undefined) {
		return {
			v: money[1] === '-' ? -amount : amount,
			fmt: `${money[2] === '$' ? '$' : `"${money[2]}"`}#,##0${money[3].includes('.') ? '.00' : ''}`,
		};
	}
	const date = dateLike(trimmed, lang);
	return date ? { v: date.v - (y1904 && date.v >= 1462 ? 1462 : 0), fmt: date.format } : { v: text };
}
/** What the cell editor starts with for a value that is no text. */
export function editedText(value: number | boolean | Err | null, format: string, y1904: boolean): string {
	if (value === null) {
		return '';
	}
	if (value instanceof Err) {
		return value.code;
	}
	if (typeof value === 'boolean') {
		return value ? 'TRUE' : 'FALSE';
	}
	if (isDateFormat(format) && value >= 0 && value < 2958466) {
		const when = parts(value + (y1904 ? 1462 : 0));
		const twoDigits = (n: number) => String(n).padStart(2, '0');
		const time = `${when.h}:${twoDigits(when.mi)}${when.s ? `:${twoDigits(when.s)}` : ''}`;
		const date = `${when.y}/${when.m}/${when.d}`;
		return value < 1 ? time : value % 1 ? `${date} ${time}` : date;
	}
	return /%/.test(format.replace(/"[^"]*"/g, '')) ? `${general(+(value * 100).toPrecision(15))}%` : general(value);
}
/** A typed formula; brackets left open at its end are closed, and marks of a Chinese keyboard are read as the plain ones. */
export function typedFormula(templates: Templates, text: string, r: number, c: number): Template | undefined {
	const plain = text.replace(/"(?:[^"]|"")*"|[（），；：＋－＊／＝＜＞＆％！“”]/g, m =>
		m[0] === '"' ? m : '(),;:+-*/=<>&%!""'['（），；：＋－＊／＝＜＞＆％！“”'.indexOf(m)],
	);
	const bare = plain.replace(/"(?:[^"]|"")*"/g, '');
	const open = bare.split('(').length - bare.split(')').length;
	for (const candidate of [text, plain, plain + ')'.repeat(Math.max(0, open))]) {
		const template = templates.of(tidy(candidate), r, c);
		if (template.tree) {
			return template;
		}
	}
	return undefined;
}
