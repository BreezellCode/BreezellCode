/** An error value of a cell. */
export class Err {
	constructor(readonly code: string) {}
}
export const REF = new Err('#REF!');
export const NA = new Err('#N/A');
export const NAME = new Err('#NAME?');
export const VALUE = new Err('#VALUE!');
export const DIV0 = new Err('#DIV/0!');
export const NUM = new Err('#NUM!');
export const NULL = new Err('#NULL!');
export const CIRC = new Err('#CIRC!');
export const ERRORS: readonly Err[] = [
	REF,
	NA,
	NAME,
	VALUE,
	DIV0,
	NUM,
	NULL,
	CIRC,
	new Err('#SPILL!'),
	new Err('#CALC!'),
	new Err('#GETTING_DATA'),
];
export const errorOf = (code: string): Err => ERRORS.find(e => e.code === code) ?? VALUE;
export type One = number | string | boolean | null | Err;
/** Many values: cells of a sheet (read when asked for) or the outcome of a calculation. */
export interface Many {
	readonly rows: number;
	readonly cols: number;
	get(r: number, c: number): One;
	/** Its place, for cells of a sheet. */ readonly at?: { s: number; r1: number; c1: number };
	/** It is a function (LAMBDA) that stands where a value is. */ readonly fun?: (given: Val[]) => Val;
	/** Every value that is not empty; `f` may stop it with true. */ each(f: (v: One, r: number, c: number) => boolean | void): void;
}
export type Val = One | Many;
export const isMany = (value: Val | undefined): value is Many => typeof value === 'object' && value !== null && !(value instanceof Err);
export function many(rows: One[][]): Many {
	const cols = rows[0]?.length ?? 0;
	return {
		rows: rows.length,
		cols,
		get: (r, c) => rows[r]?.[c] ?? null,
		each(visit) {
			for (let r = 0; r < rows.length; r++) {
				for (let c = 0; c < cols; c++) {
					const value = rows[r][c];
					if (value !== null && value !== undefined && visit(value, r, c)) {
						return;
					}
				}
			}
		},
	};
}
/** Stops a calculation with an error value as its outcome. */
export class Stop extends Error {
	constructor(readonly err: Err) {
		super(err.code);
	}
}

export function numeric(text: string): number | undefined {
	let trimmed = text.trim();
	if (!trimmed) {
		return undefined;
	}
	let factor = 1;
	if (trimmed.endsWith('%')) {
		factor = 0.01;
		trimmed = trimmed.slice(0, -1).trim();
	}
	if (/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?\.?\d*(?:e[+-]?\d+)?$/i.test(trimmed) && /\d/.test(trimmed)) {
		const n = Number(trimmed.replace(/,/g, ''));
		return Number.isFinite(n) ? (factor === 1 ? n : +(n * factor).toPrecision(15)) : undefined;
	}
	return undefined;
}
const DAY = 86400000;
const EPOCH = Date.UTC(1899, 11, 30);
/** The calendar repeats after 400 years, which have so many days. */ const CYCLE = 146097;
/** The number of a day; below zero before 1900. The year is meant as it is: who takes 24 for 2024 or 1924 says so before. */
export const serial = (year: number, month: number, day: number): number => {
	/* asked for the same day 400 years on, as Date.UTC takes a year below 100 for one of the 1900s */
	const days = Math.round((Date.UTC(year + 400, month - 1, day) - EPOCH) / DAY) - CYCLE;
	return days < 61 ? days - 1 : days;
};
export function parts(moment: number): { y: number; m: number; d: number; w: number; h: number; mi: number; s: number } {
	const day = Math.floor(moment + 1e-9);
	const date = new Date(EPOCH + (day < 61 ? day + 1 : day) * DAY);
	let seconds = Math.round((moment - day) * 86400);
	if (seconds >= 86400) {
		seconds = 86399;
	}
	const [year, month, dayOfMonth] =
		day === 60 ? [1900, 2, 29] : day === 0 ? [1900, 1, 0] : [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
	return {
		y: year,
		m: month,
		d: dayOfMonth,
		w: (day + 6) % 7,
		h: Math.floor(seconds / 3600),
		mi: Math.floor(seconds / 60) % 60,
		s: seconds % 60,
	};
}
/** How a language writes dates: the order of day, month and year, its names of months, and its short form as a number format. */
export interface Habit {
	readonly order: string;
	readonly months: ReadonlyMap<string, number>;
	readonly short: string;
}
const habits = new Map<string, Habit>();
export function habit(lang: string): Habit {
	let found = habits.get(lang);
	if (found) {
		return found;
	}
	let example: Intl.DateTimeFormatPart[];
	try {
		example = new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(2026, 0, 3));
	} catch {
		return habit('en');
	}
	const months = new Map<string, number>();
	for (const language of [lang, 'en']) {
		for (const month of ['long', 'short'] as const) {
			for (const options of [{ month, day: 'numeric' }, { month }] as const) {
				const formatter = new Intl.DateTimeFormat(language, options);
				for (let monthIndex = 0; monthIndex < 12; monthIndex++) {
					const name = formatter
						.formatToParts(new Date(2026, monthIndex, 5))
						.find(p => p.type === 'month')
						?.value.toLowerCase()
						.replace(/\.$/, '');
					if (name && !/^\d/.test(name)) {
						months.set(name, monthIndex + 1);
					}
				}
			}
		}
	}
	found = {
		order: example.map(p => (({ year: 'y', month: 'm', day: 'd' }) as Record<string, string>)[p.type] ?? '').join(''),
		months,
		short: lang.startsWith('ko')
			? 'yyyy-mm-dd'
			: example
					.map(part =>
						part.type === 'year'
							? 'yyyy'
							: part.type === 'month'
								? 'm'.repeat(part.value.length)
								: part.type === 'day'
									? 'd'.repeat(part.value.length)
									: part.value,
					)
					.join(''),
	};
	habits.set(lang, found);
	return found;
}
/** The day, time or both a text stands for. `lang`: as someone who writes this language means it. */
export function dateLike(text: string, lang?: string): { v: number; format: string } | undefined {
	const trimmed = text.trim();
	let match: RegExpExecArray | null;
	let day: number | undefined;
	let format = '';
	const dayOf = (year: number, month: number, dayOfMonth: number) => {
		if (year < 1900 || year > 9999 || month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) {
			return undefined;
		}
		const date = new Date(Date.UTC(year, month - 1, dayOfMonth));
		return date.getUTCMonth() === month - 1 ? serial(year, month, dayOfMonth) : undefined;
	};
	const language = lang === undefined ? undefined : habit(lang);
	const fullYear = (year: string) => (year.length > 2 ? +year : +year + (+year < 30 ? 2000 : 1900));
	const monthNamed = (name: string) => language?.months.get(name.toLowerCase().replace(/\.$/, ''));
	let month: number | undefined;
	let rest = trimmed;
	if ((match = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?=$|[ T])/.exec(trimmed))) {
		day = dayOf(+match[1], +match[3], +match[4]);
		format = match[2] === '-' ? 'yyyy-mm-dd' : 'yyyy/m/d';
		rest = trimmed.slice(match[0].length).trim().replace(/^T/, '');
	} else if (language && (match = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?=$| )/.exec(trimmed))) {
		const [first, second] = [+match[1], +match[3]];
		const dayFirst = language.order.indexOf('d') < language.order.indexOf('m') ? second <= 12 : first > 12;
		if (language.order[0] === 'y' && match[4].length === 2) {
			day = dayOf(fullYear(match[1]), second, +match[4]);
		} else {
			day = dayFirst ? dayOf(fullYear(match[4]), second, first) : dayOf(fullYear(match[4]), first, second);
		}
		format = language.short;
		rest = trimmed.slice(match[0].length).trim();
	} else if (language && (match = /^(\d{1,2})\/(\d{1,2})$/.exec(trimmed))) {
		const [first, second] = [+match[1], +match[2]];
		const dayFirst = language.order.indexOf('d') < language.order.indexOf('m') ? second <= 12 : first > 12;
		const year = new Date().getFullYear();
		day = dayFirst ? dayOf(year, second, first) : dayOf(year, first, second);
		format = dayFirst ? 'd/m' : 'm/d';
		rest = '';
	} else if (language && (match = /^(?:(\d{4})[년年]\s*)?(\d{1,2})[월月]\s*(\d{1,2})[일日]$/.exec(trimmed))) {
		day = dayOf(match[1] ? +match[1] : new Date().getFullYear(), +match[2], +match[3]);
		format = `${match[1] ? `yyyy"${trimmed[4]}"${/\s/.test(trimmed[5]) ? ' ' : ''}` : ''}m"${/[월月]/.exec(trimmed)![0]}"${/[월月]\s/.test(trimmed) ? ' ' : ''}d"${trimmed.slice(-1)}"`;
		rest = '';
	} else if (
		language &&
		(match = /^(\d{1,2})(?:[-\s]|\s+de\s+)([\p{L}.]{3,})(?:(?:[-\s,]|\s+de\s+)\s*(\d{4}|\d{2}))?$/u.exec(trimmed)) &&
		(month = monthNamed(match[2]))
	) {
		day = dayOf(match[3] ? fullYear(match[3]) : new Date().getFullYear(), month, +match[1]);
		format = match[3] ? 'd-mmm-yy' : 'd-mmm';
		rest = '';
	} else if (language && (match = /^([\p{L}.]{3,})\s+(\d{1,2})(?:,?\s+(\d{4}))?$/u.exec(trimmed)) && (month = monthNamed(match[1]))) {
		day = dayOf(match[3] ? +match[3] : new Date().getFullYear(), month, +match[2]);
		format = match[3] ? 'd-mmm-yy' : 'd-mmm';
		rest = '';
	} else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?=$| )/.exec(trimmed))) {
		day = +match[1] > 12 ? dayOf(+match[3], +match[2], +match[1]) : dayOf(+match[3], +match[1], +match[2]);
		format = +match[1] > 12 ? 'd/m/yyyy' : 'm/d/yyyy';
		rest = trimmed.slice(match[0].length).trim();
	} else if ((match = /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(trimmed))) {
		day = dayOf(+match[1], +match[2], +match[3]);
		format = 'yyyy"年"m"月"d"日"';
		rest = trimmed.slice(match[0].length).trim();
	}
	if (match && day === undefined) {
		return undefined;
	}
	if (day !== undefined && !rest) {
		return { v: day, format };
	}
	const clock = /^(\d{1,3}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?\s*([ap]m)?$/i.exec(rest);
	if (!clock || +clock[2] > 59 || +(clock[3] ?? 0) > 59) {
		return undefined;
	}
	let hours = +clock[1];
	if (clock[5]) {
		if (hours < 1 || hours > 12) {
			return undefined;
		}
		hours = (hours % 12) + (/p/i.test(clock[5]) ? 12 : 0);
	}
	if (day !== undefined && hours > 23) {
		return undefined;
	}
	const time = (hours * 3600 + +clock[2] * 60 + +(clock[3] ?? 0) + +`0.${clock[4] ?? 0}`) / 86400;
	return {
		v: (day ?? 0) + time,
		format: `${format}${format ? ' ' : ''}${hours > 23 ? '[h]' : 'h'}:mm${clock[3] ? ':ss' : ''}${clock[5] ? ' AM/PM' : ''}`,
	};
}
export function toNum(value: One): number {
	if (typeof value === 'number') {
		return value;
	}
	if (value === null) {
		return 0;
	}
	if (typeof value === 'boolean') {
		return value ? 1 : 0;
	}
	if (value instanceof Err) {
		throw new Stop(value);
	}
	const number = numeric(value) ?? dateLike(value)?.v ?? numeric(value.replace(/^(\s*[-+]?)\s*[$€£¥￥]/, '$1'));
	if (number === undefined) {
		throw new Stop(VALUE);
	}
	return number;
}
export function toText(value: One): string {
	if (typeof value === 'string') {
		return value;
	}
	if (value === null) {
		return '';
	}
	if (typeof value === 'boolean') {
		return value ? 'TRUE' : 'FALSE';
	}
	if (value instanceof Err) {
		throw new Stop(value);
	}
	return general(value);
}
export function general(value: number): string {
	if (Number.isInteger(value) && Math.abs(value) < 1e15) {
		return String(value);
	}
	const text = String(+value.toPrecision(15));
	return text.replace(/e([+-])(\d)$/, 'E$10$2').replace('e', 'E');
}
export function toBool(value: One): boolean {
	if (typeof value === 'boolean') {
		return value;
	}
	if (value === null) {
		return false;
	}
	if (typeof value === 'number') {
		return value !== 0;
	}
	if (value instanceof Err) {
		throw new Stop(value);
	}
	if (/^true$/i.test(value)) {
		return true;
	}
	if (/^false$/i.test(value)) {
		return false;
	}
	throw new Stop(VALUE);
}
const rank = (value: One) => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : typeof value === 'boolean' ? 2 : 3);
const collator = new Intl.Collator('en', { sensitivity: 'accent', numeric: false });
export const sameText = (a: string, b: string): boolean => a === b || a.toLowerCase() === b.toLowerCase();
/** Order as Excel has it: numbers, then text without regard to case, then FALSE and TRUE. */
export function compare(a: One, b: One): number {
	if (a === null) {
		a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
	}
	if (b === null) {
		b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
	}
	const rankA = rank(a);
	const rankB = rank(b);
	if (rankA !== rankB) {
		return rankA - rankB;
	}
	if (typeof a === 'string') {
		return sameText(a, b as string)
			? 0
			: collator.compare(a.toLowerCase(), (b as string).toLowerCase()) || (a.toLowerCase() < (b as string).toLowerCase() ? -1 : 1);
	}
	const left = Number(a);
	const right = Number(b);
	const difference = left - right;
	return difference !== 0 && Math.abs(difference) < Math.abs(left) * 1e-14 && left.toPrecision(15) === right.toPrecision(15)
		? 0
		: difference;
}
/**
 * `*`, `?` and `~` as Excel reads them. Every piece between two stars is taken at the first place it
 * fits and not tried anywhere else (that is what the look-ahead does): the later ones have the most
 * room then, and many stars cost no more than one.
 */
export function wild(pattern: string): RegExp {
	const pieces = [''];
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i];
		if (char === '~' && i + 1 < pattern.length && '*?~'.includes(pattern[i + 1])) {
			pieces[pieces.length - 1] += `\\${pattern[++i]}`;
		} else if (char === '*') {
			pieces.push('');
		} else {
			pieces[pieces.length - 1] += char === '?' ? '[\\s\\S]' : char.replace(/[.+^${}()|[\]\\/-]/g, '\\$&');
		}
	}
	const first = pieces[0];
	const last = pieces.length > 1 ? `[\\s\\S]*${pieces[pieces.length - 1]}` : '';
	const between = pieces
		.slice(1, -1)
		.filter(Boolean)
		.map((piece, i) => `(?=([\\s\\S]*?${piece}))\\${i + 1}(?:)`);
	return new RegExp(`^${first}${between.join('')}${last}$`, 'i');
}
/** What COUNTIF and its like take: `">5"`, `"<>x"`, `"a*"` or a plain value. */
export function criterion(value: One): (x: One) => boolean {
	if (value === null) {
		value = 0;
	}
	if (value instanceof Err) {
		const code = value.code;
		return x => x instanceof Err && x.code === code;
	}
	if (typeof value !== 'string') {
		const wanted = value;
		return x =>
			typeof x === typeof wanted ? x === wanted : typeof x === 'string' && typeof wanted === 'number' && numeric(x) === wanted;
	}
	const match = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(value)!;
	const op = match[1] ?? '=';
	const operand = match[2];
	const number = numeric(operand) ?? dateLike(operand)?.v;
	const bool = /^(true|false)$/i.test(operand) ? /^true$/i.test(operand) : undefined;
	if (op === '=' || op === '<>') {
		const equals: (x: One) => boolean =
			operand === ''
				? match[1]
					? x => x === null || (x === '' && op === '<>')
					: x => x === null || x === ''
				: number !== undefined
					? x => (typeof x === 'number' ? x === number : typeof x === 'string' && numeric(x) === number)
					: bool !== undefined
						? x => x === bool
						: /[*?~]/.test(operand)
							? (
									pattern => x =>
										typeof x === 'string' && pattern.test(x)
								)(wild(operand))
							: x => typeof x === 'string' && sameText(x, operand);
		return op === '=' ? equals : x => !equals(x);
	}
	const wanted: One = number ?? operand;
	const fits = (order: number) => (op === '<' ? order < 0 : op === '>' ? order > 0 : op === '<=' ? order <= 0 : order >= 0);
	return x => typeof x === typeof wanted && fits(compare(x, wanted));
}
/** A copy of its own: a piece cut from a long text keeps all of that text in memory. */
export const detached = (text: string): string => (text.length < 13 ? text : Buffer.from(text, 'utf8').toString('utf8'));
