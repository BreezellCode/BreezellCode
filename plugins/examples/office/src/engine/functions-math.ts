import {
	defineMany,
	angleOf,
	average,
	eachNumber,
	ensure,
	requireFinite,
	numberOr,
	neat,
	numberBlock,
	numberFunction,
	numbersOf,
	numbersAndFlagsOf,
	defineSingle,
	pairs,
	single,
	singleArguments,
	raiseError,
	total,
	wayOf,
	defineWhole,
} from './functions';
import { dateLike, DIV0, Err, isMany, many, Many, NUM, numeric, One, toNum, toText, Val, VALUE } from './values';
import { choose, erf, erfc } from './special';

const ofOneNumber = (name: string, calculate: (x: number) => number) => numberFunction(name, 1, 1, calculate);
export const round = (n: number, digits: number, rounding: (x: number) => number) => {
	digits = Math.max(-400, Math.trunc(digits)); // no number has as many places before the point
	if (digits > 15) {
		return n;
	}
	const sign = n < 0 ? -1 : 1;
	const size = Math.abs(n);
	const shift = (value: number, exponent: number) => {
		const [mantissa, power = '0'] = String(value).split('e');
		return Number(`${mantissa}e${+power + exponent}`);
	};
	return sign * shift(rounding(+shift(size, digits).toPrecision(15)), -digits) || 0;
};

// --- sums and counts ---
defineMany('SUM', 1, 255, args => total(args));
defineMany('PRODUCT', 1, 255, args => {
	const values = numbersOf(args);
	return values.length ? values.reduce((product, n) => product * n, 1) : 0;
});
defineMany('SUMSQ', 1, 255, args => total(numbersOf(args).map(n => n * n)));
defineMany('MIN', 1, 255, args => {
	let lowest = Infinity;
	eachNumber(args, n => {
		if (n < lowest) {
			lowest = n;
		}
	});
	return lowest === Infinity ? 0 : lowest;
});
defineMany('MAX', 1, 255, args => {
	let highest = -Infinity;
	eachNumber(args, n => {
		if (n > highest) {
			highest = n;
		}
	});
	return highest === -Infinity ? 0 : highest;
});
defineMany('AVERAGE', 1, 255, args => average(numbersOf(args)));
for (const [name, choose] of [
	['MINA', Math.min],
	['MAXA', Math.max],
] as const) {
	defineMany(name, 1, 255, args => {
		const numbers = numbersAndFlagsOf(args);
		return numbers.length ? numbers.reduce((best, n) => choose(best, n)) : 0;
	});
}
defineMany('AVERAGEA', 1, 255, args => {
	const numbers = numbersAndFlagsOf(args);
	return numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : DIV0;
});
defineMany('COUNT', 1, 255, args => {
	let count = 0;
	for (const value of args) {
		if (isMany(value)) {
			value.each(item => {
				if (typeof item === 'number') {
					count++;
				}
			});
		} else if (
			typeof value === 'number' ||
			typeof value === 'boolean' ||
			(typeof value === 'string' && (numeric(value) ?? dateLike(value)) !== undefined)
		) {
			count++;
		}
	}
	return count;
});
defineMany('COUNTA', 1, 255, args => {
	let count = 0;
	for (const value of args) {
		if (isMany(value)) {
			value.each(() => {
				count++;
			});
		} else if (value !== null) {
			count++;
		}
	}
	return count;
});
defineMany('COUNTBLANK', 1, 1, ([value]) => {
	if (!isMany(value)) {
		return value === null || value === '' ? 1 : 0;
	}
	let count = 0;
	value.each(item => {
		if (item !== '') {
			count++;
		}
	});
	return value.rows * value.cols - count;
});

// --- single numbers ---
ofOneNumber('ABS', Math.abs);
ofOneNumber('SIGN', Math.sign);
ofOneNumber('SQRT', Math.sqrt);
ofOneNumber('EXP', Math.exp);
ofOneNumber('LN', Math.log);
ofOneNumber('LOG10', Math.log10);
ofOneNumber('SIN', x => Math.sin(angleOf(x)));
ofOneNumber('COS', x => Math.cos(angleOf(x)));
ofOneNumber('TAN', x => Math.tan(angleOf(x)));
ofOneNumber('ASIN', Math.asin);
ofOneNumber('ACOS', Math.acos);
ofOneNumber('ATAN', Math.atan);
ofOneNumber('SINH', Math.sinh);
ofOneNumber('COSH', Math.cosh);
ofOneNumber('TANH', Math.tanh);
ofOneNumber('ASINH', Math.asinh);
ofOneNumber('ACOSH', Math.acosh);
ofOneNumber('ATANH', Math.atanh);
ofOneNumber('DEGREES', x => (x * 180) / Math.PI);
ofOneNumber('RADIANS', x => (x * Math.PI) / 180);
ofOneNumber('INT', x => Math.floor(+x.toPrecision(15)));
ofOneNumber('EVEN', x => Math.sign(x) * Math.ceil(Math.abs(x) / 2) * 2);
ofOneNumber('ODD', x => {
	const sign = x < 0 ? -1 : 1;
	const y = Math.ceil(Math.abs(x));
	return sign * (y % 2 ? y : y + 1);
});
/** The product of so many factors, as far as it is a number at all: past that the rest changes nothing. */
const productOf = (count: number, factorAt: (i: number) => number): number => {
	let product = 1;
	for (let i = 0; i < count && Number.isFinite(product); i++) {
		product *= factorAt(i);
	}
	return product;
};
ofOneNumber('FACT', x => {
	ensure(x >= 0);
	return productOf(Math.floor(x) - 1, i => i + 2);
});
ofOneNumber('SQRTPI', x => Math.sqrt(x * Math.PI));
defineSingle('PI', 0, 0, () => Math.PI);
defineSingle('RAND', 0, 0, () => Math.random());
defineSingle('RANDBETWEEN', 2, 2, args => {
	const lowest = Math.ceil(toNum(args[0]));
	const highest = Math.floor(toNum(args[1]));
	return lowest > highest ? NUM : lowest + Math.floor(Math.random() * (highest - lowest + 1));
});
defineSingle('POWER', 2, 2, args => requireFinite(Math.pow(toNum(args[0]), toNum(args[1]))));
defineSingle('MOD', 2, 2, args => {
	const number = toNum(args[0]);
	const divisor = toNum(args[1]);
	if (divisor === 0) {
		return DIV0;
	}
	const quotient = number / divisor;
	ensure(Math.abs(quotient) < 1125900000000); // past this Excel does not divide either: nothing would be left of the rest
	return neat(number - divisor * Math.floor(+quotient.toPrecision(15)));
});
defineSingle('QUOTIENT', 2, 2, args => {
	const divisor = toNum(args[1]);
	return divisor === 0 ? DIV0 : Math.trunc(toNum(args[0]) / divisor);
});
numberFunction('LOG', 1, 2, (x, base = 10) => (base === 1 ? DIV0 : Math.log(x) / Math.log(base)));
defineSingle('ATAN2', 2, 2, args => {
	const x = toNum(args[0]);
	const y = toNum(args[1]);
	return x === 0 && y === 0 ? DIV0 : Math.atan2(y, x);
});
defineSingle('ROUND', 2, 2, args => round(toNum(args[0]), toNum(args[1]), Math.round));
defineSingle('ROUNDUP', 2, 2, args => round(toNum(args[0]), toNum(args[1]), Math.ceil));
defineSingle('ROUNDDOWN TRUNC', 1, 2, args => round(toNum(args[0]), numberOr(args[1], 0), Math.floor));
defineSingle('MROUND', 2, 2, args => {
	const x = toNum(args[0]);
	const multiple = toNum(args[1]);
	return multiple === 0 ? 0 : x * multiple < 0 ? NUM : neat(Math.round(+(x / multiple).toPrecision(15)) * multiple);
});
const steps = (x: number, multiple: number, rounding: (n: number) => number) =>
	neat(rounding(+(x / multiple).toPrecision(15)) * multiple) || 0;
defineSingle('CEILING', 2, 2, args => {
	const x = toNum(args[0]);
	const multiple = toNum(args[1]);
	return multiple === 0 || x === 0 ? 0 : x > 0 && multiple < 0 ? NUM : steps(x, multiple, Math.ceil);
});
defineSingle('FLOOR', 2, 2, args => {
	const x = toNum(args[0]);
	const multiple = toNum(args[1]);
	return x === 0 ? 0 : multiple === 0 ? DIV0 : x > 0 && multiple < 0 ? NUM : steps(x, multiple, Math.floor);
});
for (const [name, rounding, roundingAway] of [
	['CEILING', Math.ceil, Math.floor],
	['FLOOR', Math.floor, Math.ceil],
] as const) {
	defineSingle(`${name}.MATH ${name}.PRECISE${name === 'CEILING' ? ' ISO.CEILING' : ''}`, 1, 3, args => {
		const x = toNum(args[0]);
		const multiple = Math.abs(numberOr(args[1], 1));
		return multiple === 0 ? 0 : steps(x, multiple, x < 0 && numberOr(args[2], 0) !== 0 ? roundingAway : rounding);
	});
}
const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
/** Whole numbers from 0 to as far as all of them can be told apart. */
const countables = (args: Val[]): number[] =>
	numbersOf(args).map(n => {
		ensure(n >= 0 && n < 2 ** 53);
		return Math.floor(n);
	});
defineMany('GCD', 1, 255, args => countables(args).reduce(gcd, 0));
defineMany('LCM', 1, 255, args => {
	const multiple = countables(args).reduce((x, y) => (x && y ? (x / gcd(x, y)) * y : 0), 1);
	ensure(multiple < 2 ** 53);
	return multiple;
});
/** How many are chosen of how many, if there are as many. */
const chosenOf = (args: One[]): [number, number] => {
	const count = Math.floor(toNum(args[0]));
	const chosen = Math.floor(toNum(args[1]));
	ensure(chosen >= 0 && count >= chosen);
	return [count, chosen];
};
defineSingle('COMBIN', 2, 2, args => {
	const [count, chosen] = chosenOf(args);
	const factors = Math.min(chosen, count - chosen); // those left out can be chosen in as many ways
	let product = 1;
	for (let i = 1; i <= factors && Number.isFinite(product); i++) {
		const factor = count - factors + i;
		product = product < 1e290 ? (product * factor) / i : (product / i) * factor;
	}
	return Math.round(product);
});
defineSingle('PERMUT', 2, 2, args => {
	const [count, chosen] = chosenOf(args);
	return productOf(chosen, i => count - i);
});
defineSingle('ROMAN', 1, 2, args => {
	wayOf(args[1], 4); // the shorter ways of writing are not made
	let rest = Math.floor(toNum(args[0]));
	let numeral = '';
	if (rest < 0 || rest > 3999) {
		return VALUE;
	}
	for (const [value, letters] of [
		[1000, 'M'],
		[900, 'CM'],
		[500, 'D'],
		[400, 'CD'],
		[100, 'C'],
		[90, 'XC'],
		[50, 'L'],
		[40, 'XL'],
		[10, 'X'],
		[9, 'IX'],
		[5, 'V'],
		[4, 'IV'],
		[1, 'I'],
	] as const) {
		while (rest >= value) {
			numeral += letters;
			rest -= value;
		}
	}
	return numeral;
});

// --- blocks and matrices ---
defineWhole('SUMPRODUCT', 1, 255, args => {
	const blocks = args.map(value => (isMany(value) ? value : many([[value]])));
	const { rows, cols } = blocks[0];
	if (blocks.some(block => block.rows !== rows || block.cols !== cols)) {
		return VALUE;
	}
	let sum = 0;
	blocks[0].each((value, r, c) => {
		if (value instanceof Err) {
			raiseError(value);
		}
		let product = typeof value === 'number' ? value : 0;
		for (let i = 1; i < blocks.length && product !== 0; i++) {
			const factor = blocks[i].get(r, c);
			if (factor instanceof Err) {
				raiseError(factor);
			}
			product *= typeof factor === 'number' ? factor : 0;
		}
		sum += product;
	});
	return neat(sum);
});
defineWhole('MMULT', 2, 2, ([left, right]) => {
	if (!isMany(left) || !isMany(right) || left.cols !== right.rows) {
		return VALUE;
	}
	const leftNumbers = grid(left);
	const rightNumbers = grid(right);
	return numberBlock(leftNumbers.map(row => rightNumbers[0].map((_, c) => row.reduce((sum, v, i) => sum + v * rightNumbers[i][c], 0))));
});
/** The numbers of a matrix; anything else in it is an error. */
export const grid = (matrix: Many): number[][] =>
	Array.from({ length: matrix.rows }, (_, r) =>
		Array.from({ length: matrix.cols }, (_, c) => {
			const value = matrix.get(r, c);
			return typeof value === 'number' ? value : raiseError(value instanceof Err ? value : VALUE);
		}),
	);
/** Solves a square matrix: its determinant, and its inverse beside it. */
export function solve(matrix: number[][]): { det: number; inv: number[][] } {
	const size = matrix.length;
	const rows = matrix.map((row, r) => [...row, ...row.map((_, c) => (c === r ? 1 : 0))]);
	let det = 1;
	for (let c = 0; c < size; c++) {
		let pivot = c;
		for (let r = c + 1; r < size; r++) {
			if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) {
				pivot = r;
			}
		}
		if (Math.abs(rows[pivot][c]) < 1e-14) {
			return { det: 0, inv: [] };
		}
		if (pivot !== c) {
			[rows[pivot], rows[c]] = [rows[c], rows[pivot]];
			det = -det;
		}
		const divisor = rows[c][c];
		det *= divisor;
		for (let k = 0; k < 2 * size; k++) {
			rows[c][k] /= divisor;
		}
		for (let r = 0; r < size; r++) {
			const factor = rows[r][c];
			if (r !== c && factor) {
				for (let k = 0; k < 2 * size; k++) {
					rows[r][k] -= factor * rows[c][k];
				}
			}
		}
	}
	return { det, inv: rows.map(row => row.slice(size)) };
}
defineWhole('MDETERM', 1, 1, ([matrix]) => {
	const numbers = grid(isMany(matrix) ? matrix : many([[matrix]]));
	return numbers.length === numbers[0].length ? neat(solve(numbers).det) : VALUE;
});
defineWhole('MINVERSE', 1, 1, ([matrix]) => {
	const numbers = grid(isMany(matrix) ? matrix : many([[matrix]]));
	if (numbers.length !== numbers[0].length) {
		return VALUE;
	}
	const solved = solve(numbers);
	return solved.det ? numberBlock(solved.inv) : NUM;
});
for (const [name, term] of [
	['SUMX2MY2', (x, y) => x * x - y * y],
	['SUMX2PY2', (x, y) => x * x + y * y],
	['SUMXMY2', (x, y) => (x - y) ** 2],
] as [string, (x: number, y: number) => number][]) {
	defineWhole(name, 2, 2, args => {
		const points = pairs(args[0], args[1]);
		return points.length ? points.reduce((sum, [x, y]) => sum + term(x, y), 0) : DIV0;
	});
}
defineWhole('TRANSPOSE', 1, 1, ([matrix]) =>
	isMany(matrix)
		? many(Array.from({ length: matrix.cols }, (_, r) => Array.from({ length: matrix.rows }, (_, c) => matrix.get(c, r))))
		: matrix,
);

// --- rarer functions of numbers ---
const reciprocal = (calculate: (x: number) => number) => (x: number) => {
	const value = calculate(x);
	return value ? 1 / value : raiseError(DIV0);
};
for (const [name, calculate] of [
	['SEC', Math.cos],
	['CSC', Math.sin],
	['COT', Math.tan],
	['SECH', Math.cosh],
	['CSCH', Math.sinh],
	['COTH', Math.tanh],
] as const) {
	numberFunction(
		name,
		1,
		1,
		reciprocal(x => calculate(angleOf(x))),
	);
}
numberFunction('ACOT', 1, 1, x => Math.PI / 2 - Math.atan(x));
numberFunction('ACOTH', 1, 1, x => {
	ensure(Math.abs(x) > 1);
	return Math.atanh(1 / x);
});
numberFunction('ERF ERF.PRECISE', 1, 2, (x, y) => (y === undefined ? erf(x) : erf(y) - erf(x)));
numberFunction('ERFC ERFC.PRECISE', 1, 1, erfc);
numberFunction('DELTA', 1, 2, (x, y = 0) => (x === y ? 1 : 0));
numberFunction('GESTEP', 1, 2, (x, y = 0) => (x >= y ? 1 : 0));
numberFunction('FACTDOUBLE', 1, 1, x => {
	x = Math.floor(x);
	ensure(x >= -1);
	return productOf(Math.floor(x / 2), i => x - 2 * i);
});
numberFunction('COMBINA', 2, 2, (count, chosen) => {
	count = Math.floor(count);
	chosen = Math.floor(chosen);
	ensure(count >= 0 && chosen >= 0 && (count > 0 || !chosen));
	return chosen ? choose(count + chosen - 1, chosen) : 1;
});
numberFunction('PERMUTATIONA', 2, 2, (count, chosen) => {
	count = Math.floor(count);
	chosen = Math.floor(chosen);
	ensure(count >= 0 && chosen >= 0);
	return count ** chosen;
});
defineMany('MULTINOMIAL', 1, 255, args => {
	let sum = 0;
	let product = 1;
	for (const x of numbersOf(args)) {
		const count = Math.floor(x);
		ensure(count >= 0);
		sum += count;
		product *= choose(sum, count);
	}
	return requireFinite(product);
});
defineMany('SERIESSUM', 4, 4, args => {
	const [x, power, step] = args.slice(0, 3).map(value => toNum(single(value)));
	return requireFinite(numbersOf([args[3]]).reduce((sum, factor, i) => sum + factor * x ** (power + i * step), 0));
});
singleArguments('SERIESSUM', [0, 1, 2]);
defineSingle('ARABIC', 1, 1, args => {
	const text = toText(args[0]).trim().toUpperCase();
	const match = /^(-?)([MDCLXVI]*)$/.exec(text);
	if (!match) {
		return VALUE;
	}
	const LETTER_VALUES: Record<string, number> = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 };
	let sum = 0;
	for (let i = 0; i < match[2].length; i++) {
		const value = LETTER_VALUES[match[2][i]];
		sum += value < (LETTER_VALUES[match[2][i + 1]] ?? 0) ? -value : value;
	}
	return match[1] ? -sum : sum;
});
for (const [name, calculate] of [
	['BITAND', (x, y) => x & y],
	['BITOR', (x, y) => x | y],
	['BITXOR', (x, y) => x ^ y],
] as [string, (x: bigint, y: bigint) => bigint][]) {
	numberFunction(name, 2, 2, (x, y) => {
		ensure(isBitNumber(x) && isBitNumber(y));
		return Number(calculate(BigInt(x), BigInt(y)));
	});
}
function isBitNumber(x: number): boolean {
	return Number.isInteger(x) && x >= 0 && x < 2 ** 48;
}
for (const [name, sign] of [
	['BITLSHIFT', 1],
	['BITRSHIFT', -1],
] as const) {
	numberFunction(name, 2, 2, (x, shift) => {
		shift = Math.trunc(shift) * sign;
		ensure(isBitNumber(x) && Math.abs(shift) <= 53);
		const shifted = Math.floor(x * 2 ** shift);
		ensure(shifted < 2 ** 48);
		return shifted;
	});
}
