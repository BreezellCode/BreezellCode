import {
	defineMany,
	eachNumber,
	ensure,
	Env,
	requireFinite,
	formulaFunctions,
	defineLazy,
	numberOr,
	neat,
	numberFunction,
	numbersOf,
	numbersAndFlagsOf,
	defineSingle,
	pairs,
	ranges,
	single,
	singleArguments,
	raiseError,
	stepsOf,
	sumOf,
	total,
	defineWhole,
} from './functions';
import { bell, betaPart, binomial, choose, gamma, gammaPart, lnGamma, normal, normalAt, student, studentAt, where } from './special';
import { DIV0, Err, isMany, many, Many, NA, NUM, One, REF, toBool, toNum, Val, VALUE } from './values';
import { grid, solve } from './functions-math';

const numberOf = (value: Val | undefined): number => toNum(single(value) ?? null);
const mean = (values: number[]) => sumOf(values) / values.length;
const probability = (value: number) => {
	ensure(value > 0 && value < 1);
	return value;
};
/** The same, whose last argument says whether everything up to the value counts, or just the value. */
const distribution = (names: string, argCount: number, calculate: (up: boolean, ...x: number[]) => number) =>
	defineSingle(names, argCount, argCount, args =>
		requireFinite(calculate(toBool(args[argCount - 1]), ...args.slice(0, -1).map(value => toNum(value)))),
	);

// --- statistics ---
export const sorted = (args: Val[]) => numbersOf(args).sort((x, y) => x - y);
export const quantile = (values: number[], part: number): Val => {
	if (!values.length || part < 0 || part > 1) {
		return NUM;
	}
	const position = (values.length - 1) * part;
	const lower = Math.floor(position);
	return values[lower] + (position - lower) * ((values[lower + 1] ?? values[lower]) - values[lower]);
};
defineMany('MEDIAN', 1, 255, args => quantile(sorted(args), 0.5));
defineMany('PERCENTILE PERCENTILE.INC', 2, 2, args => quantile(sorted([args[0]]), toNum(single(args[1]))));
defineMany('QUARTILE QUARTILE.INC', 2, 2, args => quantile(sorted([args[0]]), Math.floor(toNum(single(args[1]))) / 4));
defineMany('LARGE', 2, 2, args => {
	const values = sorted([args[0]]);
	const rank = Math.ceil(toNum(single(args[1])));
	return rank < 1 || rank > values.length ? NUM : values[values.length - rank];
});
defineMany('SMALL', 2, 2, args => {
	const values = sorted([args[0]]);
	const rank = Math.ceil(toNum(single(args[1])));
	return rank < 1 || rank > values.length ? NUM : values[rank - 1];
});
defineMany('MODE MODE.SNGL', 1, 255, args => {
	const counts = new Map<number, number>();
	let best: number | undefined;
	let highest = 1;
	for (const value of numbersOf(args)) {
		const count = (counts.get(value) ?? 0) + 1;
		counts.set(value, count);
		if (count > highest) {
			highest = count;
			best = value;
		}
	}
	return best ?? NA;
});
export const squaredDeviations = (values: number[]) => {
	const mean = values.reduce((sum, n) => sum + n, 0) / values.length;
	return values.reduce((sum, n) => sum + (n - mean) ** 2, 0);
};
export const variance = (values: number[]): One => (values.length ? squaredDeviations(values) / values.length : DIV0);
export const sampleVariance = (values: number[]): One => (values.length > 1 ? squaredDeviations(values) / (values.length - 1) : DIV0);
export const deviation = (values: number[]): One => (values.length ? Math.sqrt(squaredDeviations(values) / values.length) : DIV0);
export const sampleDeviation = (values: number[]): One =>
	values.length > 1 ? Math.sqrt(squaredDeviations(values) / (values.length - 1)) : DIV0;
defineMany('VAR VAR.S', 1, 255, args => sampleVariance(numbersOf(args)));
defineMany('VARP VAR.P', 1, 255, args => variance(numbersOf(args)));
defineMany('STDEV STDEV.S', 1, 255, args => sampleDeviation(numbersOf(args)));
defineMany('STDEVP STDEV.P', 1, 255, args => deviation(numbersOf(args)));
defineMany('DEVSQ', 1, 255, args => {
	const values = numbersOf(args);
	return values.length ? neat(squaredDeviations(values)) : NUM;
});
defineMany('AVEDEV', 1, 255, args => {
	const values = numbersOf(args);
	const mean = values.reduce((sum, n) => sum + n, 0) / values.length;
	return values.length ? values.reduce((sum, n) => sum + Math.abs(n - mean), 0) / values.length : NUM;
});
defineMany('GEOMEAN', 1, 255, args => {
	const values = numbersOf(args);
	return values.length && values.every(n => n > 0) ? Math.exp(values.reduce((sum, n) => sum + Math.log(n), 0) / values.length) : NUM;
});
defineMany('RANK RANK.EQ', 2, 3, args => {
	const number = toNum(single(args[0]));
	const ascending = numberOr(single(args[2]), 0) !== 0;
	let rank = 1;
	let isFound = false;
	eachNumber([args[1]], x => {
		if (x === number) {
			isFound = true;
		} else if (ascending ? x < number : x > number) {
			rank++;
		}
	});
	return isFound ? rank : NA;
});
export const regression = (points: [number, number][]) => {
	const count = points.length;
	const meanX = points.reduce((sum, point) => sum + point[0], 0) / count;
	const meanY = points.reduce((sum, point) => sum + point[1], 0) / count;
	let xy = 0;
	let xx = 0;
	let yy = 0;
	for (const [x, y] of points) {
		xy += (x - meanX) * (y - meanY);
		xx += (x - meanX) ** 2;
		yy += (y - meanY) ** 2;
	}
	return { n: count, mx: meanX, my: meanY, xy, xx, yy };
};
defineMany('CORREL PEARSON', 2, 2, args => {
	const line = regression(pairs(args[0], args[1]));
	return line.xx && line.yy ? line.xy / Math.sqrt(line.xx * line.yy) : DIV0;
});
defineMany('RSQ', 2, 2, args => {
	const line = regression(pairs(args[0], args[1]));
	return line.xx && line.yy ? line.xy ** 2 / (line.xx * line.yy) : DIV0;
});
defineMany('SLOPE', 2, 2, args => {
	const line = regression(pairs(args[1], args[0]));
	return line.xx ? line.xy / line.xx : DIV0;
});
defineMany('INTERCEPT', 2, 2, args => {
	const line = regression(pairs(args[1], args[0]));
	return line.xx ? line.my - (line.xy / line.xx) * line.mx : DIV0;
});
defineMany('FORECAST FORECAST.LINEAR', 3, 3, args => {
	const line = regression(pairs(args[2], args[1]));
	return line.xx ? line.my + (line.xy / line.xx) * (toNum(single(args[0])) - line.mx) : DIV0;
});
defineMany('COVAR COVARIANCE.P', 2, 2, args => {
	const line = regression(pairs(args[0], args[1]));
	return line.n ? line.xy / line.n : DIV0;
});
defineMany('COVARIANCE.S', 2, 2, args => {
	const line = regression(pairs(args[0], args[1]));
	return line.n > 1 ? line.xy / (line.n - 1) : DIV0;
});
singleArguments('LARGE SMALL PERCENTILE PERCENTILE.INC QUARTILE QUARTILE.INC', [1]);
singleArguments('FORECAST FORECAST.LINEAR', [0]);
/** SUBTOTAL and AGGREGATE leave out other subtotals and rows a filter hides, and those hidden by hand if asked so. */
const countedValues = (args: Val[], env: Env, hidden: boolean, errors: boolean): Many => {
	const found: One[] = [];
	for (const value of args) {
		const block = isMany(value) ? value : many([[value]]);
		block.each((cell, r, c) => {
			if (errors && cell instanceof Err) {
				return;
			}
			if (
				block.at &&
				(env.hidden(block.at.s, block.at.r1 + r, !hidden) || env.isSubtotal(block.at.s, block.at.r1 + r, block.at.c1 + c))
			) {
				return;
			}
			found.push(cell);
		});
	}
	return many([found]);
};
const SUBTOTAL_NAMES = [
	,
	'AVERAGE',
	'COUNT',
	'COUNTA',
	'MAX',
	'MIN',
	'PRODUCT',
	'STDEV',
	'STDEVP',
	'SUM',
	'VAR',
	'VARP',
	'MEDIAN',
	'MODE',
	'LARGE',
	'SMALL',
	'PERCENTILE.INC',
	'QUARTILE.INC',
	'PERCENTILE.EXC',
	'QUARTILE.EXC',
];
defineMany('SUBTOTAL', 2, 255, (args, env) => {
	const code = toNum(single(args[0]));
	const name = code % 100 < 12 ? SUBTOTAL_NAMES[code % 100] : undefined;
	return name ? formulaFunctions[name].many!([countedValues(ranges(args.slice(1)), env, code > 100, false)], env) : VALUE;
});
defineLazy('AGGREGATE', 3, 255, (args, env) => {
	const code = toNum(env.one(args[0]));
	const option = toNum(env.one(args[1]));
	const name = SUBTOTAL_NAMES[code];
	const hidden = option % 2 === 1;
	const errors = option === 2 || option === 3 || option === 6 || option === 7;
	return !name || option < 0 || option > 7
		? VALUE
		: code < 14
			? formulaFunctions[name].many!([countedValues(ranges(args.slice(2).map(node => env.evaluate(node))), env, hidden, errors)], env)
			: formulaFunctions[name].many!(
					[countedValues([env.whole(() => env.evaluate(args[2]))], env, hidden, errors), env.one(args[3])],
					env,
				);
});

// --- what a list is like ---
defineMany('STDEVA', 1, 255, args => sampleDeviation(numbersAndFlagsOf(args)));
defineMany('STDEVPA', 1, 255, args => deviation(numbersAndFlagsOf(args)));
defineMany('VARA', 1, 255, args => sampleVariance(numbersAndFlagsOf(args)));
defineMany('VARPA', 1, 255, args => variance(numbersAndFlagsOf(args)));
defineMany('HARMEAN', 1, 255, args => {
	const values = numbersOf(args);
	return values.length && values.every(n => n > 0) ? values.length / values.reduce((sum, n) => sum + 1 / n, 0) : NUM;
});
defineMany('TRIMMEAN', 2, 2, args => {
	const values = sorted([args[0]]);
	const trimmed = numberOf(args[1]);
	ensure(values.length > 0 && trimmed >= 0 && trimmed < 1);
	const cut = Math.floor(+((values.length * trimmed) / 2).toPrecision(12));
	return mean(values.slice(cut, values.length - cut));
});
const standardMoment = (values: number[], power: number, deviation: number) => {
	const mean = values.reduce((sum, n) => sum + n, 0) / values.length;
	return values.reduce((sum, n) => sum + ((n - mean) / deviation) ** power, 0);
};
defineMany('SKEW', 1, 255, args => {
	const values = numbersOf(args);
	const count = values.length;
	const deviation = Math.sqrt(squaredDeviations(values) / (count - 1));
	return count < 3 || !deviation ? DIV0 : (count / ((count - 1) * (count - 2))) * standardMoment(values, 3, deviation);
});
defineMany('SKEW.P', 1, 255, args => {
	const values = numbersOf(args);
	const count = values.length;
	const deviation = Math.sqrt(squaredDeviations(values) / count);
	return count < 3 || !deviation ? DIV0 : standardMoment(values, 3, deviation) / count;
});
defineMany('KURT', 1, 255, args => {
	const values = numbersOf(args);
	const count = values.length;
	const deviation = Math.sqrt(squaredDeviations(values) / (count - 1));
	return count < 4 || !deviation
		? DIV0
		: ((count * (count + 1)) / ((count - 1) * (count - 2) * (count - 3))) * standardMoment(values, 4, deviation) -
				(3 * (count - 1) ** 2) / ((count - 2) * (count - 3));
});
const exclusiveQuantile = (values: number[], part: number): number => {
	const position = part * (values.length + 1) - 1;
	ensure(values.length > 0 && part > 0 && part < 1 && position >= -1e-12 && position <= values.length - 1 + 1e-12);
	const lower = Math.max(0, Math.floor(position));
	return values[lower] + (position - lower) * ((values[lower + 1] ?? values[lower]) - values[lower]);
};
defineMany('PERCENTILE.EXC', 2, 2, args => exclusiveQuantile(sorted([args[0]]), numberOf(args[1])));
defineMany('QUARTILE.EXC', 2, 2, args => exclusiveQuantile(sorted([args[0]]), Math.floor(numberOf(args[1])) / 4));
/** What share of a list lies below a value; between two of them by its distance. */
const percentRank =
	(exclusive: boolean) =>
	(args: Val[]): Val => {
		const values = sorted([args[0]]);
		const value = numberOf(args[1]);
		const digits = Math.floor(numberOr(single(args[2]), 3));
		const count = values.length;
		ensure(count > 0 && digits > 0);
		if (value < values[0] || value > values[count - 1]) {
			return NA;
		}
		let i = 0;
		while (i < count && values[i] < value) {
			i++;
		}
		const position = values[i] === value ? i : i - 1 + (value - values[i - 1]) / (values[i] - values[i - 1]);
		const rank = exclusive ? (position + 1) / (count + 1) : count === 1 ? 1 : position / (count - 1);
		const scale = 10 ** digits;
		return Math.floor(+(rank * scale).toPrecision(14)) / scale;
	};
defineMany('PERCENTRANK PERCENTRANK.INC', 2, 3, percentRank(false));
defineMany('PERCENTRANK.EXC', 2, 3, percentRank(true));
defineMany('MODE.MULT', 1, 255, args => {
	const counts = new Map<number, number>();
	let highest = 2;
	for (const value of numbersOf(args)) {
		const count = (counts.get(value) ?? 0) + 1;
		counts.set(value, count);
		highest = Math.max(highest, count);
	}
	const modes = [...counts].filter(([, count]) => count === highest);
	return modes.length ? many(modes.map(([value]) => [value])) : NA;
});
defineMany('PERCENTOF', 2, 2, args => {
	const whole = total([args[1]]);
	return whole ? total([args[0]]) / whole : DIV0;
});
defineMany('RANK.AVG', 2, 3, args => {
	const number = numberOf(args[0]);
	const ascending = numberOr(single(args[2]), 0) !== 0;
	let before = 0;
	let same = 0;
	eachNumber([args[1]], x => {
		if (x === number) {
			same++;
		} else if (ascending ? x < number : x > number) {
			before++;
		}
	});
	return same ? before + (same + 1) / 2 : NA;
});
singleArguments('RANK RANK.EQ RANK.AVG', [0, 2]);
defineMany('STEYX', 2, 2, args => {
	const line = regression(pairs(args[1], args[0]));
	return line.n < 3 || !line.xx ? DIV0 : Math.sqrt((line.yy - line.xy ** 2 / line.xx) / (line.n - 2));
});
defineMany('PROB', 3, 4, args => {
	const [values, probabilities] = ranges([args[0], args[1]]);
	const low = numberOf(args[2]);
	const high = args[3] === undefined ? low : numberOf(args[3]);
	const weighted = pairs(values, probabilities);
	ensure(
		weighted.every(([, probability]) => probability > 0 && probability <= 1) &&
			Math.abs(weighted.reduce((sum, [, probability]) => sum + probability, 0) - 1) < 1e-9,
	);
	return neat(weighted.reduce((sum, [value, probability]) => (value >= low && value <= high ? sum + probability : sum), 0));
});
singleArguments('TRIMMEAN PERCENTILE.EXC QUARTILE.EXC PERCENTRANK PERCENTRANK.INC PERCENTRANK.EXC', [1, 2]);

// --- distributions ---
numberFunction('STANDARDIZE', 3, 3, (x, mean, deviation) => {
	ensure(deviation > 0);
	return (x - mean) / deviation;
});
numberFunction('FISHER', 1, 1, x => {
	ensure(Math.abs(x) < 1);
	return Math.atanh(x);
});
numberFunction('FISHERINV', 1, 1, Math.tanh);
numberFunction('GAUSS', 1, 1, z => normal(z) - 0.5);
numberFunction('PHI', 1, 1, bell);
numberFunction('GAMMA', 1, 1, x => {
	ensure((x > 0 || !Number.isInteger(x)) && x < 172); // from there on it is larger than any number
	return x < -200 ? 0 : gamma(x); // and before there, closer to 0 than any
});
numberFunction('GAMMALN GAMMALN.PRECISE', 1, 1, x => {
	ensure(x > 0);
	return lnGamma(x);
});
numberFunction('NORMSDIST', 1, 1, normal);
distribution('NORM.S.DIST', 2, (cumulative, z) => (cumulative ? normal(z) : bell(z)));
distribution('NORM.DIST NORMDIST', 4, (cumulative, x, mean, deviation) => {
	ensure(deviation > 0);
	const z = (x - mean) / deviation;
	return cumulative ? normal(z) : bell(z) / deviation;
});
numberFunction('NORM.S.INV NORMSINV', 1, 1, part => normalAt(probability(part)));
numberFunction('NORM.INV NORMINV', 3, 3, (part, mean, deviation) => {
	ensure(deviation > 0);
	return mean + deviation * normalAt(probability(part));
});
distribution('LOGNORM.DIST', 4, (cumulative, x, mean, deviation) => {
	ensure(x > 0 && deviation > 0);
	const z = (Math.log(x) - mean) / deviation;
	return cumulative ? normal(z) : bell(z) / (x * deviation);
});
numberFunction('LOGNORMDIST', 3, 3, (x, mean, deviation) => {
	ensure(x > 0 && deviation > 0);
	return normal((Math.log(x) - mean) / deviation);
});
numberFunction('LOGNORM.INV LOGINV', 3, 3, (part, mean, deviation) => {
	ensure(deviation > 0);
	return Math.exp(mean + deviation * normalAt(probability(part)));
});
numberFunction('CONFIDENCE CONFIDENCE.NORM', 3, 3, (alpha, deviation, size) => {
	ensure(deviation > 0 && size >= 1);
	return (-normalAt(probability(alpha) / 2) * deviation) / Math.sqrt(Math.floor(size));
});
numberFunction('CONFIDENCE.T', 3, 3, (alpha, deviation, size) => {
	ensure(deviation > 0 && size >= 1);
	return size < 2 ? DIV0 : (-studentAt(probability(alpha) / 2, Math.floor(size) - 1) * deviation) / Math.sqrt(Math.floor(size));
});
/** The chances of all counts from `from` to `last` together. */
const chancesOf = (from: number, last: number, chanceOf: (i: number) => number): number => {
	let sum = 0;
	for (let i = 0; i <= last - from; i++) {
		sum += chanceOf(from + i);
	}
	return Math.min(1, sum);
};
/** From here on counts are too many to work out the chance of each. */
const MANY = 2000;
/**
 * The same where they are many: from the likeliest on both ways, until the rest adds nothing.
 * `ratio`: how much likelier `i + 1` is than `i`.
 */
const chancesAround = (
	likeliest: number,
	from: number,
	last: number,
	chanceOf: (i: number) => number,
	ratio: (i: number) => number,
): number => {
	const start = Math.min(last, Math.max(from, Math.floor(likeliest)));
	const atStart = chanceOf(start);
	let sum = atStart;
	let steps = 0;
	const isWorthwhile = (chance: number) => chance > sum * 1e-17;
	for (let i = start, chance = atStart; i > from && isWorthwhile(chance); i--) {
		chance /= ratio(i - 1);
		sum += chance;
		stepsOf(++steps);
	}
	for (let i = start, chance = atStart; i < last && isWorthwhile(chance); i++) {
		chance *= ratio(i);
		sum += chance;
		stepsOf(++steps);
	}
	return Math.min(1, sum);
};
const binomialRatio = (trials: number, chance: number) => (i: number) => (((trials - i) / (i + 1)) * chance) / (1 - chance);
distribution('BINOM.DIST BINOMDIST', 4, (cumulative, successes, trials, chance) => {
	[successes, trials] = [Math.floor(successes), Math.floor(trials)];
	ensure(successes >= 0 && successes <= trials && chance >= 0 && chance <= 1);
	return cumulative
		? trials > MANY
			? successes >= trials
				? 1
				: betaPart(1 - chance, trials - successes, successes + 1)
			: chancesOf(0, successes, i => binomial(i, trials, chance))
		: binomial(successes, trials, chance);
});
numberFunction('BINOM.DIST.RANGE', 3, 4, (trials, chance, low, high = low) => {
	[trials, low, high] = [Math.floor(trials), Math.floor(low), Math.floor(high)];
	ensure(trials >= 0 && chance >= 0 && chance <= 1 && low >= 0 && low <= high && high <= trials);
	const chanceOf = (i: number) => binomial(i, trials, chance);
	return high - low < MANY
		? chancesOf(low, high, chanceOf)
		: chancesAround(trials * chance, low, high, chanceOf, binomialRatio(trials, chance));
});
/** How many successes have the chance wanted together, counted up from where chances are large enough to be exact. */
const manyTrialsFor = (wanted: number, trials: number, chance: number): number => {
	const mean = trials * chance;
	const ratio = binomialRatio(trials, chance);
	let successes = Math.max(0, Math.floor(mean - 40 * Math.sqrt(mean * (1 - chance))));
	let chanceHere = binomial(successes, trials, chance);
	while (chanceHere < 1e-290 && successes < Math.floor(mean)) {
		successes = Math.ceil((successes + Math.floor(mean)) / 2);
		chanceHere = binomial(successes, trials, chance);
	}
	let sum = chanceHere;
	for (let steps = 0; sum < wanted && successes < trials && chanceHere; successes++) {
		stepsOf(++steps);
		chanceHere *= ratio(successes);
		sum += chanceHere;
	}
	return successes;
};
numberFunction('BINOM.INV CRITBINOM', 3, 3, (trials, chance, alpha) => {
	trials = Math.floor(trials);
	ensure(trials >= 0 && chance >= 0 && chance <= 1 && alpha > 0 && alpha < 1);
	const wanted = alpha * (1 - 1e-14);
	if (trials > MANY) {
		return manyTrialsFor(wanted, trials, chance);
	}
	let sum = 0;
	for (let successes = 0; successes <= trials; successes++) {
		sum += binomial(successes, trials, chance);
		if (sum >= wanted) {
			return successes;
		}
	}
	return trials;
});
/** The logarithm of `choose`, also where there are more ways than the largest number. */
const lnChoose = (count: number, chosen: number): number => {
	const ways = choose(count, chosen);
	return Number.isFinite(ways) ? Math.log(ways) : lnGamma(count + 1) - lnGamma(chosen + 1) - lnGamma(count - chosen + 1);
};
const negativeBinomial = (failures: number, successes: number, chance: number): number => {
	const ways = choose(failures + successes - 1, successes - 1);
	return Number.isFinite(ways)
		? ways * chance ** successes * (1 - chance) ** failures
		: Math.exp(lnChoose(failures + successes - 1, successes - 1) + successes * Math.log(chance) + failures * Math.log1p(-chance));
};
distribution('NEGBINOM.DIST', 4, (cumulative, failures, successes, chance) => {
	[failures, successes] = [Math.floor(failures), Math.floor(successes)];
	ensure(failures >= 0 && successes >= 1 && chance > 0 && chance < 1);
	return cumulative ? betaPart(chance, successes, failures + 1) : negativeBinomial(failures, successes, chance);
});
numberFunction('NEGBINOMDIST', 3, 3, (failures, successes, chance) => {
	[failures, successes] = [Math.floor(failures), Math.floor(successes)];
	ensure(failures >= 0 && successes >= 1 && chance > 0 && chance < 1);
	return negativeBinomial(failures, successes, chance);
});
const hypergeometric = (drawn: number, draws: number, marked: number, population: number) => {
	ensure(drawn >= 0 && drawn <= draws && draws > 0 && draws <= population && marked > 0 && marked <= population);
	return Math.exp(lnChoose(marked, drawn) + lnChoose(population - marked, draws - drawn) - lnChoose(population, draws));
};
distribution('HYPGEOM.DIST', 5, (cumulative, drawn, draws, marked, population) => {
	[drawn, draws, marked, population] = [drawn, draws, marked, population].map(Math.floor);
	const chanceOf = (i: number) => hypergeometric(i, draws, marked, population);
	const chance = chanceOf(drawn); // says too whether there are such numbers at all
	if (!cumulative) {
		return chance;
	}
	const fewest = Math.max(0, draws - population + marked);
	return drawn - fewest < MANY
		? chancesOf(fewest, drawn, chanceOf)
		: chancesAround(
				((draws + 1) * (marked + 1)) / (population + 2),
				fewest,
				drawn,
				chanceOf,
				i => (((marked - i) / (i + 1)) * (draws - i)) / (population - marked - draws + i + 1),
			);
});
numberFunction('HYPGEOMDIST', 4, 4, (drawn, draws, marked, population) =>
	hypergeometric(Math.floor(drawn), Math.floor(draws), Math.floor(marked), Math.floor(population)),
);
distribution('POISSON.DIST POISSON', 3, (cumulative, events, mean) => {
	events = Math.floor(events);
	ensure(events >= 0 && mean >= 0);
	return cumulative
		? gammaPart(events + 1, mean, true)
		: Math.exp(events * Math.log(mean) - mean - lnGamma(events + 1)) || (mean === 0 && events === 0 ? 1 : 0);
});
distribution('EXPON.DIST EXPONDIST', 3, (cumulative, x, rate) => {
	ensure(x >= 0 && rate > 0);
	return cumulative ? -Math.expm1(-rate * x) : rate * Math.exp(-rate * x);
});
distribution('WEIBULL.DIST WEIBULL', 4, (cumulative, x, shape, scale) => {
	ensure(x >= 0 && shape > 0 && scale > 0);
	return cumulative
		? -Math.expm1(-((x / scale) ** shape))
		: (shape / scale ** shape) * x ** (shape - 1) * Math.exp(-((x / scale) ** shape));
});
distribution('GAMMA.DIST GAMMADIST', 4, (cumulative, x, shape, scale) => {
	ensure(x >= 0 && shape > 0 && scale > 0);
	return cumulative
		? gammaPart(shape, x / scale)
		: Math.exp((shape - 1) * Math.log(x) - x / scale - shape * Math.log(scale) - lnGamma(shape));
});
numberFunction('GAMMA.INV GAMMAINV', 3, 3, (part, shape, scale) => {
	ensure(part >= 0 && part < 1 && shape > 0 && scale > 0);
	return part === 0 ? 0 : scale * where(x => gammaPart(shape, x), part, 0, shape + 10);
});
defineSingle('BETA.DIST', 4, 6, args => {
	const [x, alpha, beta] = args.slice(0, 3).map(toNum);
	const cumulative = toBool(args[3]);
	const low = numberOr(args[4], 0);
	const high = numberOr(args[5], 1);
	const z = (x - low) / (high - low);
	ensure(alpha > 0 && beta > 0 && z >= 0 && z <= 1 && high !== low);
	return requireFinite(
		cumulative
			? betaPart(z, alpha, beta)
			: Math.exp((alpha - 1) * Math.log(z) + (beta - 1) * Math.log1p(-z) + lnGamma(alpha + beta) - lnGamma(alpha) - lnGamma(beta)) /
					(high - low),
	);
});
numberFunction('BETADIST', 3, 5, (x, alpha, beta, low = 0, high = 1) => {
	const z = (x - low) / (high - low);
	ensure(alpha > 0 && beta > 0 && z >= 0 && z <= 1);
	return betaPart(z, alpha, beta);
});
numberFunction('BETA.INV BETAINV', 3, 5, (part, alpha, beta, low = 0, high = 1) => {
	ensure(part > 0 && part < 1 && alpha > 0 && beta > 0);
	return low + (high - low) * where(x => betaPart(x, alpha, beta), part, 0, 1);
});
const freedomOf = (value: number) => {
	value = Math.floor(value);
	ensure(value >= 1 && value <= 1e10);
	return value;
};
distribution('CHISQ.DIST', 3, (cumulative, x, freedom) => {
	freedom = freedomOf(freedom);
	ensure(x >= 0);
	return cumulative
		? gammaPart(freedom / 2, x / 2)
		: Math.exp((freedom / 2 - 1) * Math.log(x) - x / 2 - (freedom / 2) * Math.LN2 - lnGamma(freedom / 2));
});
numberFunction('CHISQ.DIST.RT CHIDIST', 2, 2, (x, freedom) => {
	ensure(x >= 0);
	return gammaPart(freedomOf(freedom) / 2, x / 2, true);
});
numberFunction('CHISQ.INV', 2, 2, (part, freedom) => {
	freedom = freedomOf(freedom);
	ensure(part >= 0 && part < 1);
	return part === 0 ? 0 : 2 * where(x => gammaPart(freedom / 2, x), part, 0, freedom + 10);
});
numberFunction('CHISQ.INV.RT CHIINV', 2, 2, (part, freedom) => {
	freedom = freedomOf(freedom);
	ensure(part > 0 && part <= 1);
	return part === 1 ? 0 : 2 * where(x => -gammaPart(freedom / 2, x, true), -part, 0, freedom + 10);
});
distribution('T.DIST', 3, (cumulative, x, freedom) => {
	freedom = freedomOf(freedom);
	return cumulative
		? student(x, freedom)
		: Math.exp(lnGamma((freedom + 1) / 2) - lnGamma(freedom / 2) - ((freedom + 1) / 2) * Math.log1p((x * x) / freedom)) /
				Math.sqrt(freedom * Math.PI);
});
const studentTail = (x: number, freedom: number) => betaPart(freedom / (freedom + x * x), freedom / 2, 0.5) / 2;
numberFunction('T.DIST.RT', 2, 2, (x, freedom) => {
	freedom = freedomOf(freedom);
	return x < 0 ? 1 - studentTail(x, freedom) : studentTail(x, freedom);
});
numberFunction('T.DIST.2T', 2, 2, (x, freedom) => {
	ensure(x >= 0);
	return 2 * studentTail(x, freedomOf(freedom));
});
numberFunction('TDIST', 3, 3, (x, freedom, sides) => {
	ensure(x >= 0 && (Math.floor(sides) === 1 || Math.floor(sides) === 2));
	return Math.floor(sides) * studentTail(x, freedomOf(freedom));
});
numberFunction('T.INV', 2, 2, (part, freedom) => studentAt(probability(part), freedomOf(freedom)));
numberFunction('T.INV.2T TINV', 2, 2, (part, freedom) => {
	ensure(part > 0 && part <= 1);
	return part === 1 ? 0 : -studentAt(part / 2, freedomOf(freedom));
});
const fisher = (x: number, freedom1: number, freedom2: number, upper = false) =>
	upper
		? betaPart(freedom2 / (freedom2 + freedom1 * x), freedom2 / 2, freedom1 / 2)
		: betaPart((freedom1 * x) / (freedom1 * x + freedom2), freedom1 / 2, freedom2 / 2);
distribution('F.DIST', 4, (cumulative, x, freedom1, freedom2) => {
	[freedom1, freedom2] = [freedomOf(freedom1), freedomOf(freedom2)];
	ensure(x >= 0);
	return cumulative
		? fisher(x, freedom1, freedom2)
		: Math.exp(
				lnGamma((freedom1 + freedom2) / 2) -
					lnGamma(freedom1 / 2) -
					lnGamma(freedom2 / 2) +
					(freedom1 / 2) * Math.log(freedom1 / freedom2) +
					(freedom1 / 2 - 1) * Math.log(x) -
					((freedom1 + freedom2) / 2) * Math.log1p((freedom1 * x) / freedom2),
			);
});
numberFunction('F.DIST.RT FDIST', 3, 3, (x, freedom1, freedom2) => {
	ensure(x >= 0);
	return fisher(x, freedomOf(freedom1), freedomOf(freedom2), true);
});
numberFunction('F.INV', 3, 3, (part, freedom1, freedom2) => {
	ensure(part >= 0 && part < 1);
	[freedom1, freedom2] = [freedomOf(freedom1), freedomOf(freedom2)];
	return part === 0 ? 0 : where(x => fisher(x, freedom1, freedom2), part, 0, 10);
});
numberFunction('F.INV.RT FINV', 3, 3, (part, freedom1, freedom2) => {
	ensure(part > 0 && part <= 1);
	[freedom1, freedom2] = [freedomOf(freedom1), freedomOf(freedom2)];
	return part === 1 ? 0 : where(x => -fisher(x, freedom1, freedom2, true), -part, 0, 10);
});

// --- tests ---
defineMany('CHISQ.TEST CHITEST', 2, 2, args => {
	const [observedBlock, expectedBlock] = ranges(args);
	if (
		observedBlock.rows !== expectedBlock.rows ||
		observedBlock.cols !== expectedBlock.cols ||
		observedBlock.rows * observedBlock.cols < 2
	) {
		return NA;
	}
	const observed = grid(observedBlock);
	const expected = grid(expectedBlock);
	let sum = 0;
	observed.forEach((row, i) =>
		row.forEach((value, j) => {
			if (!expected[i][j]) {
				raiseError(DIV0);
			}
			sum += (value - expected[i][j]) ** 2 / expected[i][j];
		}),
	);
	const freedom =
		observedBlock.rows > 1 && observedBlock.cols > 1
			? (observedBlock.rows - 1) * (observedBlock.cols - 1)
			: observedBlock.rows * observedBlock.cols - 1;
	return gammaPart(freedom / 2, sum / 2, true);
});
defineMany('F.TEST FTEST', 2, 2, args => {
	const first = numbersOf([args[0]]);
	const second = numbersOf([args[1]]);
	if (first.length < 2 || second.length < 2) {
		return DIV0;
	}
	const firstVariance = squaredDeviations(first) / (first.length - 1);
	const secondVariance = squaredDeviations(second) / (second.length - 1);
	if (!firstVariance || !secondVariance) {
		return DIV0;
	}
	const upper = fisher(firstVariance / secondVariance, first.length - 1, second.length - 1, true);
	return 2 * Math.min(upper, 1 - upper);
});
defineMany('T.TEST TTEST', 4, 4, args => {
	const first = numbersOf([args[0]]);
	const second = numbersOf([args[1]]);
	const sides = Math.floor(numberOf(args[2]));
	const kind = Math.floor(numberOf(args[3]));
	ensure(sides === 1 || sides === 2);
	let t: number;
	let freedom: number;
	if (kind === 1) {
		const differences = pairs(args[0], args[1]).map(([x, y]) => x - y);
		freedom = differences.length - 1;
		if (first.length !== second.length) {
			return NA;
		}
		if (freedom < 1) {
			return DIV0;
		}
		t = mean(differences) / Math.sqrt(squaredDeviations(differences) / freedom / differences.length);
	} else {
		const firstCount = first.length;
		const secondCount = second.length;
		if (firstCount < 2 || secondCount < 2) {
			return DIV0;
		}
		const firstVariance = squaredDeviations(first) / (firstCount - 1);
		const secondVariance = squaredDeviations(second) / (secondCount - 1);
		if (kind === 2) {
			freedom = firstCount + secondCount - 2;
			t =
				(mean(first) - mean(second)) /
				Math.sqrt(((squaredDeviations(first) + squaredDeviations(second)) / freedom) * (1 / firstCount + 1 / secondCount));
		} else {
			ensure(kind === 3);
			const firstError = firstVariance / firstCount;
			const secondError = secondVariance / secondCount;
			freedom = (firstError + secondError) ** 2 / (firstError ** 2 / (firstCount - 1) + secondError ** 2 / (secondCount - 1));
			t = (mean(first) - mean(second)) / Math.sqrt(firstError + secondError);
		}
	}
	return sides * studentTail(Math.abs(t), freedom);
});
defineMany('Z.TEST ZTEST', 2, 3, args => {
	const values = numbersOf([args[0]]);
	if (!values.length) {
		return NA;
	}
	const deviation = args[2] === undefined ? Math.sqrt(squaredDeviations(values) / (values.length - 1)) : numberOf(args[2]);
	return deviation ? 1 - normal((mean(values) - numberOf(args[1])) / (deviation / Math.sqrt(values.length))) : DIV0;
});

// --- lines through points ---
/** Least squares over one or more columns: factors, their faults, and how good it is. `factorRows`: a row for each point. */
function leastSquares(y: number[], factorRows: number[][], hasIntercept: boolean) {
	const count = y.length;
	const factorCount = factorRows[0].length;
	const rows = factorRows.map(row => (hasIntercept ? [...row, 1] : row));
	const width = factorCount + (hasIntercept ? 1 : 0);
	const products = Array.from({ length: width }, (_, i) =>
		Array.from({ length: width }, (_, j) => rows.reduce((sum, row) => sum + row[i] * row[j], 0)),
	);
	const targets = Array.from({ length: width }, (_, i) => rows.reduce((sum, row, index) => sum + row[i] * y[index], 0));
	const scale = products.map((row, i) => 1 / Math.sqrt(row[i] || 1));
	const { det, inv } = solve(products.map((row, i) => row.map((value, j) => value * scale[i] * scale[j])));
	if (!det) {
		raiseError(NUM);
	}
	const inverse = inv.map((row, i) => row.map((value, j) => value * scale[i] * scale[j]));
	const coefficients = inverse.map(row => row.reduce((sum, value, j) => sum + value * targets[j], 0));
	const valueAt = (row: number[]) =>
		row.reduce((sum, factor, i) => sum + factor * coefficients[i], 0) + (hasIntercept ? coefficients[factorCount] : 0);
	const meanY = hasIntercept ? y.reduce((sum, value) => sum + value, 0) / count : 0;
	const residual = y.reduce((sum, value, i) => sum + (value - valueAt(factorRows[i])) ** 2, 0);
	const totalSquares = y.reduce((sum, value) => sum + (value - meanY) ** 2, 0);
	const freedom = count - width;
	return {
		b: coefficients,
		at: valueAt,
		df: freedom,
		rest: residual,
		reg: totalSquares - residual,
		r2: totalSquares ? 1 - residual / totalSquares : 1,
		se: inverse.map((row, i) => Math.sqrt(Math.max(0, (row[i] * residual) / freedom))),
		sey: Math.sqrt(residual / freedom),
	};
}
/** Known values: points down or across, with a row of factors for each. */
function knownPoints(yBlock: Many, xBlock: Many | undefined): { ys: number[]; xs: number[][]; down: boolean } {
	const yRows = grid(yBlock);
	const isColumn = yBlock.cols === 1;
	const ys = yRows.flat();
	const count = ys.length;
	if (!xBlock) {
		return { ys, xs: ys.map((_, i) => [i + 1]), down: isColumn };
	}
	const xRows = grid(xBlock);
	if (xBlock.rows === yBlock.rows && xBlock.cols === yBlock.cols) {
		return { ys, xs: xRows.flat().map(value => [value]), down: isColumn };
	}
	if (isColumn ? xBlock.rows !== count : yBlock.rows !== 1 || xBlock.cols !== count) {
		raiseError(REF);
	}
	return { ys, xs: isColumn ? xRows : ys.map((_, i) => xRows.map(row => row[i])), down: isColumn };
}
const blockOf = (value: Val | undefined): Many | undefined =>
	isMany(value) ? value : value === undefined || value === null ? undefined : many([[value]]);
const isOn = (value: Val | undefined, fallback: boolean) => (value === undefined || value === null ? fallback : toBool(single(value)!));
for (const [name, isExponential] of [
	['LINEST', false],
	['LOGEST', true],
] as const) {
	defineWhole(name, 1, 4, args => {
		const { ys, xs } = knownPoints(blockOf(args[0]) ?? raiseError(VALUE), blockOf(args[1]));
		if (isExponential) {
			ensure(ys.every(y => y > 0));
		}
		const hasIntercept = isOn(args[2], true);
		const line = leastSquares(isExponential ? ys.map(Math.log) : ys, xs, hasIntercept);
		const factorCount = xs[0].length;
		const inOrder = (values: number[]) => [...values.slice(0, factorCount).reverse(), hasIntercept ? values[factorCount] : 0];
		const coefficients = inOrder(line.b).map((value, i) =>
			isExponential ? (i === factorCount && !hasIntercept ? 1 : Math.exp(value)) : value,
		);
		if (!isOn(args[3], false)) {
			return many([coefficients]);
		}
		const padded = (row: One[]): One[] => [...row, ...Array.from({ length: factorCount + 1 - row.length }, () => NA)];
		return many(
			[
				coefficients,
				hasIntercept ? inOrder(line.se) : [...inOrder(line.se).slice(0, factorCount), NA],
				padded([line.r2, line.sey]),
				padded([line.df ? line.reg / factorCount / (line.rest / line.df) : NUM, line.df]),
				padded([line.reg, line.rest]),
			].map(row => row.slice(0, factorCount + 1)),
		);
	});
}
for (const [name, isExponential] of [
	['TREND', false],
	['GROWTH', true],
] as const) {
	defineWhole(name, 1, 4, args => {
		const yBlock = blockOf(args[0]) ?? raiseError(VALUE);
		const { ys, xs, down: isColumn } = knownPoints(yBlock, blockOf(args[1]));
		const line = leastSquares(
			isExponential
				? ys.map(y => {
						ensure(y > 0);
						return Math.log(y);
					})
				: ys,
			xs,
			isOn(args[3], true),
		);
		const newBlock = blockOf(args[2]) ?? blockOf(args[1]);
		const factorCount = xs[0].length;
		const resultOf = (value: number) => (isExponential ? Math.exp(value) : value);
		if (!newBlock) {
			return many(isColumn ? xs.map(row => [resultOf(line.at(row))]) : [xs.map(row => resultOf(line.at(row)))]);
		}
		const newRows = grid(newBlock);
		if (factorCount === 1) {
			return many(newRows.map(row => row.map(value => resultOf(line.at([value])))));
		}
		return isColumn
			? many(newRows.map(row => [resultOf(line.at(row))]))
			: many([newRows[0].map((_, i) => resultOf(line.at(newRows.map(row => row[i]))))]);
	});
}
