import { criterion, dateLike, Err, isMany, Many, NUM, numeric, One, Stop, toNum, toText, Val, VALUE } from './values';
import { defineMany, average, Env, formulaFunctions, ranges, single, raiseError, sumOf } from './functions';
import { Unread } from './formula';
import { deviation, sampleDeviation, sampleVariance, variance } from './functions-stats';

// --- by condition ---
/** What a value counts as for a condition: numbers written as text are numbers, capitals make no difference. */
const comparable = (value: One): One => (typeof value === 'string' ? (numeric(value) ?? value.toLowerCase()) : value);
/** The same for a condition that asks for one plain value; undefined for the others. */
const plainCriterion = (value: One): One | undefined => {
	if (typeof value !== 'string') {
		return value === null ? 0 : value instanceof Err ? undefined : value;
	}
	const text = value.replace(/^=/, '');
	return !text || /^[<>=]|[*?~]/.test(text)
		? undefined
		: /^true$/i.test(text)
			? true
			: /^false$/i.test(text)
				? false
				: (numeric(text) ?? dateLike(text)?.v ?? text.toLowerCase());
};
/** The places where every pair of range and condition holds. */
function eachMatch(args: Val[], env: Env, visit: (r: number, c: number) => void): void {
	const blocks = ranges(args.filter((_, i) => i % 2 === 0));
	const criteria = args.filter((_, i) => i % 2 === 1).map(value => single(value));
	const tests = criteria.map(criterion);
	if (blocks.length !== tests.length || blocks.some(block => block.rows !== blocks[0].rows || block.cols !== blocks[0].cols)) {
		raiseError(VALUE);
	}
	const width = blocks[0].cols;
	let candidates: readonly number[] | undefined;
	criteria.forEach((value, i) => {
		const wanted = plainCriterion(value);
		if (wanted === undefined || (candidates && candidates.length < 9)) {
			return;
		}
		const placesOf = env.kept(
			blocks[i],
			'alike',
			() => {
				const places = new Map<One, number[]>();
				blocks[i].each((item, r, c) => {
					const key = comparable(item);
					const list = places.get(key);
					if (list) {
						list.push(r * width + c);
					} else {
						places.set(key, [r * width + c]);
					}
				});
				return places;
			},
			3,
		);
		if (placesOf) {
			const list = placesOf.get(wanted) ?? [];
			if (!candidates || list.length < candidates.length) {
				candidates = list;
			}
		}
	});
	if (candidates) {
		for (const place of candidates) {
			const r = Math.floor(place / width);
			const c = place % width;
			if (tests.every((test, i) => test(blocks[i].get(r, c)))) {
				visit(r, c);
			}
		}
		return;
	}
	const empty = tests.map(test => test(null));
	const leading = empty.indexOf(false);
	if (leading >= 0) {
		blocks[leading].each((value, r, c) => {
			if (tests[leading](value) && tests.every((test, i) => i === leading || test(blocks[i].get(r, c)))) {
				visit(r, c);
			}
		});
		return;
	}
	for (let r = 0; r < blocks[0].rows; r++) {
		for (let c = 0; c < width; c++) {
			if (tests.every((test, i) => test(blocks[i].get(r, c)))) {
				visit(r, c);
			}
		}
	}
}
/** One outcome, or one for each condition where a list of conditions is given: SUM(COUNTIF(A:A,{"x","y"})), SUMPRODUCT(1/COUNTIF(A1:A9,A1:A9)). */
const byCriteria = (args: Val[], first: number, env: Env, calculate: (a: Val[]) => One): Val => {
	const indexes = args.map((_, i) => i).filter(i => i >= first && (i - first) % 2 === 0);
	const criteria = indexes.map(i => env.wanted(args[i]));
	if (!criteria.some(isMany)) {
		const singleArgs = [...args];
		indexes.forEach((i, k) => {
			singleArgs[i] = criteria[k];
		});
		return calculate(singleArgs);
	}
	const known = new Map<string, One>();
	return env.lift(criteria, values => {
		const key = values.map(value => `${typeof value}${value instanceof Err ? value.code : value}`).join('\u0001');
		let outcome = known.get(key);
		if (outcome === undefined) {
			const singleArgs = [...args];
			indexes.forEach((i, k) => {
				singleArgs[i] = values[k];
			});
			try {
				outcome = calculate(singleArgs);
			} catch (error) {
				if (!(error instanceof Stop)) {
					throw error;
				}
				outcome = error.err;
			}
			known.set(key, outcome);
		}
		return outcome;
	});
};
defineMany('COUNTIF COUNTIFS', 2, 254, (args, env) =>
	byCriteria(args, 1, env, singleArgs => {
		let count = 0;
		eachMatch(singleArgs, env, () => {
			count++;
		});
		return count;
	}),
);
const matchingNumbers = (source: Many, args: Val[], env: Env): number[] => {
	const found: number[] = [];
	eachMatch(args, env, (r, c) => {
		const value = source.get(r, c);
		if (value instanceof Err) {
			raiseError(value);
		}
		if (typeof value === 'number') {
			found.push(value);
		}
	});
	return found;
};
const sumRange = (value: Val | undefined, criteriaRange: Val, env: Env): Many => {
	const shape = isMany(criteriaRange) ? criteriaRange : raiseError(VALUE);
	return !value
		? shape
		: isMany(value)
			? value.at && (value.rows !== shape.rows || value.cols !== shape.cols)
				? env.area(value.at.s, value.at.r1, value.at.c1, value.at.r1 + shape.rows - 1, value.at.c1 + shape.cols - 1)
				: value
			: raiseError(VALUE);
};
defineMany('SUMIF', 2, 3, (args, env) => {
	const source = sumRange(args[2], args[0], env);
	return byCriteria([args[0], args[1]], 1, env, singleArgs => sumOf(matchingNumbers(source, singleArgs, env)));
});
defineMany('SUMIFS', 3, 255, (args, env) =>
	byCriteria(args, 2, env, singleArgs => sumOf(matchingNumbers(ranges([singleArgs[0]])[0], singleArgs.slice(1), env))),
);
defineMany('AVERAGEIF', 2, 3, (args, env) => {
	const source = sumRange(args[2], args[0], env);
	return byCriteria([args[0], args[1]], 1, env, singleArgs => average(matchingNumbers(source, singleArgs, env)));
});
defineMany('AVERAGEIFS', 3, 255, (args, env) =>
	byCriteria(args, 2, env, singleArgs => average(matchingNumbers(ranges([singleArgs[0]])[0], singleArgs.slice(1), env))),
);
for (const [name, sign] of [
	['MAXIFS', 1],
	['MINIFS', -1],
] as const) {
	defineMany(name, 3, 255, (args, env) =>
		byCriteria(args, 2, env, singleArgs => {
			const values = matchingNumbers(ranges([singleArgs[0]])[0], singleArgs.slice(1), env);
			return values.length ? values.reduce((best, n) => ((n - best) * sign > 0 ? n : best)) : 0;
		}),
	);
}
for (const [names, cases] of [
	['COUNTIF COUNTIFS SUMIF AVERAGEIF', 1],
	['SUMIFS AVERAGEIFS MAXIFS MINIFS', 2],
] as const) {
	for (const name of names.split(' ')) {
		formulaFunctions[name].cases = cases;
	}
}

// --- lists asked like a database ---
/** The values of one field in the rows that meet the conditions: a row of names, below it rows of which one must hold whole. */
function records(args: Val[]): One[] {
	const [table, , criteria] = args;
	if (!isMany(table) || !isMany(criteria)) {
		return raiseError(VALUE);
	}
	const heads = Array.from({ length: table.cols }, (_, c) => toText(table.get(0, c)).trim().toLowerCase());
	const field = single(args[1]);
	const col =
		field === null || field === undefined
			? -1
			: typeof field === 'string'
				? heads.indexOf(field.trim().toLowerCase())
				: Math.trunc(toNum(field)) - 1;
	if (col >= table.cols || (col < 0 && field !== null && field !== undefined)) {
		return raiseError(VALUE);
	}
	const alternatives: { c: number; ok: (v: One) => boolean }[][] = [];
	for (let r = 1; r < criteria.rows; r++) {
		const conditions: { c: number; ok: (v: One) => boolean }[] = [];
		for (let c = 0; c < criteria.cols; c++) {
			const value = criteria.get(r, c);
			if (value === null) {
				continue;
			}
			const col = heads.indexOf(toText(criteria.get(0, c)).trim().toLowerCase());
			if (col < 0) {
				throw new Unread();
			}
			conditions.push({
				c: col,
				ok: criterion(typeof value === 'string' && value && !/^(?:[<>=])/.test(value) ? `${value}*` : value),
			});
		}
		alternatives.push(conditions);
	}
	const found: One[] = [];
	let lastRow = 0;
	table.each((_, r) => {
		lastRow = Math.max(lastRow, r);
	});
	for (let r = 1; r <= lastRow; r++) {
		if (alternatives.some(conditions => conditions.every(condition => condition.ok(table.get(r, condition.c))))) {
			found.push(col < 0 ? 1 : table.get(r, col));
		}
	}
	return found;
}
const databaseFunction = (name: string, calculate: (x: number[], all: One[]) => One) =>
	defineMany(name, 3, 3, args => {
		const values = records(args);
		return calculate(
			values.map(value => (value instanceof Err ? raiseError(value) : value)).filter(value => typeof value === 'number'),
			values,
		);
	});
databaseFunction('DSUM', sumOf);
databaseFunction('DCOUNT', numbers => numbers.length);
databaseFunction('DCOUNTA', (_, values) => values.filter(value => value !== null).length);
databaseFunction('DAVERAGE', average);
databaseFunction('DMAX', numbers => (numbers.length ? numbers.reduce((best, n) => Math.max(best, n)) : 0));
databaseFunction('DMIN', numbers => (numbers.length ? numbers.reduce((best, n) => Math.min(best, n)) : 0));
databaseFunction('DPRODUCT', numbers => (numbers.length ? numbers.reduce((product, n) => product * n, 1) : 0));
databaseFunction('DGET', (_, values) => (values.length === 1 ? values[0] : values.length ? NUM : VALUE));
databaseFunction('DVAR', sampleVariance);
databaseFunction('DVARP', variance);
databaseFunction('DSTDEV', sampleDeviation);
databaseFunction('DSTDEVP', deviation);
