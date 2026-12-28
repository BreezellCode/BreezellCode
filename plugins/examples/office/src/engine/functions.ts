import type { Node } from './formula';
import { DIV0, Err, isMany, many, Many, NA, NUM, One, Stop, toNum, Val, VALUE } from './values';

/** What a function can ask of the calculation it is in. */
export interface Env {
	evaluate(n: Node | undefined): Val;
	one(n: Node | undefined): One;
	/** A single value, or every value where whole ranges are asked for. */ test(n: Node | undefined): Val;
	/** Works out `f` with whole ranges, not the cell in line with the formula. */ whole<T>(f: () => T): T;
	readonly s: number;
	readonly r: number;
	readonly c: number;
	readonly now: number;
	format(v: One, code: string): string;
	area(s: number, r1: number, c1: number, r2: number, c2: number): Many;
	refOf(text: string): Val;
	isFormula(s: number, r: number, c: number): string | undefined;
	/** What LET and LAMBDA named, in capitals. */ let: Map<string, Val>;
	/** Whether whole ranges are asked for. */ readonly full: boolean;
	/** The cells filled from one. */ spilled(s: number, r: number, c: number): Val;
	/** A value where one is wanted: the one in line with the formula, or all where whole ranges are asked for. */ wanted(v: Val): Val;
	lift(vs: Val[], f: (a: One[]) => One): Val;
	sheetIndex(id: number): number;
	sheetCount(): number;
	/** Whether a row is hidden, by a filter only if asked so. */ hidden(s: number, r: number, filtered: boolean): boolean;
	isSubtotal(s: number, r: number, c: number): boolean;
	/** Something made from cells of a sheet that is used again and again, kept as long as they stay as they are; undefined the first few times it is asked for, when it is not worth making. */ kept<
		T,
	>(
		m: Many,
		what: string,
		make: () => T,
		after?: number,
	): T | undefined;
}
/** one: each argument a single value; many: as they come; whole: the same, with ranges whole inside them; lazy: worked out by the function. */
type Def = {
	min: number;
	max: number;
	one?: (a: One[], e: Env) => One;
	many?: (a: Val[], e: Env) => Val;
	whole?: (a: Val[], e: Env) => Val;
	lazy?: (a: (Node | undefined)[], e: Env) => Val;
	/** Arguments of `many` that are one value; given several, there is an outcome for each. */ single?: readonly number[];
	/** From here on every second argument is a condition, and several of them give several outcomes. */ cases?: number;
	/** A `lazy` one that gives an outcome for each value of a range. */ each?: boolean;
};
export const formulaFunctions: Record<string, Def> = Object.create(null);
/** The longest text a cell holds. */
export const MOST_LETTERS = 32767;
/** What a function gives, if a cell can hold it. */
export const held = (value: Val): Val =>
	typeof value === 'number' && !Number.isFinite(value) ? NUM : typeof value === 'string' && value.length > MOST_LETTERS ? VALUE : value;
/** A block of what was worked out, an error in place of each number that is none. */
export const numberBlock = (rows: One[][]): Many => many(rows.map(row => row.map(value => held(value) as One)));
/** A calculation that is never given a number too large to be one, nor gives such a number. */
const bounded =
	<A extends Val, R extends Val>(calculate: (a: A[], e: Env) => R) =>
	(args: A[], env: Env): R => {
		for (const value of args) {
			if (typeof value === 'number') {
				requireFinite(value);
			}
		}
		return held(calculate(args, env)) as R;
	};
export const defineSingle = (names: string, min: number, max: number, calculate: (a: One[], e: Env) => One) => {
	for (const name of names.split(' ')) {
		formulaFunctions[name] = { min, max, one: bounded(calculate) };
	}
};
export const defineMany = (names: string, min: number, max: number, calculate: (a: Val[], e: Env) => Val) => {
	for (const name of names.split(' ')) {
		formulaFunctions[name] = { min, max, many: bounded(calculate) };
	}
};
export const defineWhole = (names: string, min: number, max: number, calculate: (a: Val[], e: Env) => Val) => {
	for (const name of names.split(' ')) {
		formulaFunctions[name] = { min, max, whole: bounded(calculate) };
	}
};
export const defineLazy = (names: string, min: number, max: number, calculate: (a: (Node | undefined)[], e: Env) => Val) => {
	for (const name of names.split(' ')) {
		formulaFunctions[name] = { min, max, lazy: calculate };
	}
};
/** A function of single numbers. */
export const numberFunction = (names: string, min: number, max: number, calculate: (...x: number[]) => One) =>
	defineSingle(names, min, max, args => calculate(...args.map(value => toNum(value))));
/** Arguments of functions registered with `all` that are one value; given several, there is an outcome for each. */
export const singleArguments = (names: string, indexes: readonly number[]) => {
	for (const name of names.split(' ')) {
		formulaFunctions[name].single = indexes;
	}
};

// --- what goes wrong ---
export const requireFinite = (value: number): number => {
	if (!Number.isFinite(value)) {
		throw new Stop(NUM);
	}
	return value;
};
export const raiseError = (error: Err): never => {
	throw new Stop(error);
};
export const ensure = (isValid: boolean): void => {
	if (!isValid) {
		raiseError(NUM);
	}
};

// --- arguments ---
export const numberOr = (value: One | undefined, fallback: number) => (value === undefined ? fallback : toNum(value));
/** For arguments that take their default when left empty too. */ export const numberOrIfEmpty = (
	value: One | undefined,
	fallback: number,
) => (value === undefined || value === null ? fallback : toNum(value));
/** Which of the ways 0 to `last` is asked for; other ways there are none. */
export const wayOf = (value: One | undefined, last: number, fallback = 0): number => {
	const way = Math.trunc(numberOrIfEmpty(value, fallback));
	return way >= 0 && way <= last ? way : raiseError(VALUE);
};
export function single(v: Val): One;
export function single(v: Val | undefined): One | undefined;
export function single(value: Val | undefined): One | undefined {
	return isMany(value) ? value.get(0, 0) : value;
}
/** Every number among the arguments: in ranges only real numbers count, given directly also what reads as one. */
export function eachNumber(args: Val[], visit: (n: number) => void): void {
	for (const value of args) {
		if (isMany(value)) {
			value.each(item => {
				if (typeof item === 'number') {
					visit(item);
				} else if (item instanceof Err) {
					throw new Stop(item);
				}
			});
		} else {
			visit(toNum(value));
		}
	}
}
export const numbersOf = (args: Val[]): number[] => {
	const found: number[] = [];
	eachNumber(args, n => {
		found.push(n);
	});
	return found;
};
/** A sum that does not gather the small faults of adding many decimals (Neumaier). */
export function total(args: Val[]): number {
	let sum = 0;
	let correction = 0;
	eachNumber(args, n => {
		const next = sum + n;
		correction += Math.abs(sum) >= Math.abs(n) ? sum - next + n : n - next + sum;
		sum = next;
	});
	return neat(sum + correction);
}
export const neat = (n: number) => (n === 0 || !Number.isFinite(n) ? n : +n.toPrecision(15));
export const ranges = (args: Val[]): Many[] => args.map(value => (isMany(value) ? value : raiseError(VALUE)));
export const pairs = (first: Val, second: Val): [number, number][] => {
	const [xs, ys] = ranges([first, second]);
	const found: [number, number][] = [];
	if (xs.rows * xs.cols !== ys.rows * ys.cols) {
		raiseError(NA);
	}
	for (let i = 0; i < xs.rows * xs.cols; i++) {
		const x = xs.get(Math.floor(i / xs.cols), i % xs.cols);
		const y = ys.get(Math.floor(i / ys.cols), i % ys.cols);
		if (typeof x === 'number' && typeof y === 'number') {
			found.push([x, y]);
		}
	}
	return found;
};
/** How many rows (or columns) of a block there are up to the last one with something in it. */
export const usedLength = (block: Many, byRow: boolean): number => {
	let length = 0;
	block.each((_, r, c) => {
		const i = (byRow ? r : c) + 1;
		if (i > length) {
			length = i;
		}
	});
	return length;
};
export const rowsOf = (block: Many): One[][] =>
	Array.from({ length: usedLength(block, true) }, (_, r) => Array.from({ length: block.cols }, (_, c) => block.get(r, c)));
/** Numbers as the functions ending in A count them: TRUE is 1, text in cells is 0. */
export const numbersAndFlagsOf = (args: Val[]): number[] => {
	const found: number[] = [];
	for (const value of args) {
		if (isMany(value)) {
			value.each(item => {
				if (item instanceof Err) {
					raiseError(item);
				}
				found.push(typeof item === 'number' ? item : item === true ? 1 : 0);
			});
		} else {
			found.push(toNum(value));
		}
	}
	return found;
};
export const wholeNumber = (value: One | undefined, fallback = 0) => Math.trunc(numberOr(value, fallback));
/** 9999-12-31, after which there are no days. */
const LAST_DAY = 2958465;
/** The day of a date or time; before 1900 and after 9999 there is none. */
export const dayOf = (value: number): number => {
	const day = Math.floor(value);
	ensure(day >= 0 && day <= LAST_DAY);
	return day;
};
/** An angle as large as Excel takes them. */
export const angleOf = (x: number): number => {
	ensure(Math.abs(x) < 2 ** 27);
	return x;
};
/** Works that go through periods or counts one by one take no more of them than this: nobody waits for the rest. */
export const MOST_STEPS = 1e6;
export const stepsOf = (count: number): number => {
	ensure(count <= MOST_STEPS);
	return count;
};
export const sumOf = (values: number[]) => total([many([values])]);
export const average = (values: number[]): One => (values.length ? sumOf(values) / values.length : DIV0);

/** Functions whose outcome changes without any cell changing, or whose places are only known while they run. */
export const VOLATILE = new Set(['NOW', 'TODAY', 'RAND', 'RANDBETWEEN', 'OFFSET', 'INDIRECT', 'INFO', 'CELL', 'RANDARRAY']);
