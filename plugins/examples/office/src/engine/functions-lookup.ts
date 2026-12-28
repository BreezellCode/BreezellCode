import { compare, Err, isMany, Many, many, NA, One, REF, toBool, toNum, toText, VALUE, wild } from './values';
import {
	defineMany,
	Env,
	defineLazy,
	numberOr,
	numberOrIfEmpty,
	defineSingle,
	ranges,
	single,
	singleArguments,
	raiseError,
	usedLength,
	wayOf,
} from './functions';

// --- finding ---
/** A row or column to look in. */
interface Line {
	m: Many;
	n: number;
	get(i: number): One;
}
const lineOf = (block: Many, env: Env): Line => {
	const isColumn = block.cols === 1;
	return {
		m: block,
		n: env.kept(block, 'used', () => usedLength(block, isColumn), 0) ?? usedLength(block, isColumn),
		get: i => (isColumn ? block.get(i, 0) : block.get(0, i)),
	};
};
/** The first column of a block, or its first row; the one at `index` for another. */
const lineOfBlock = (block: Many, env: Env, asColumn: boolean, index = 0): Many =>
	(asColumn ? block.cols : block.rows) === 1
		? block
		: block.at
			? asColumn
				? env.area(block.at.s, block.at.r1, block.at.c1 + index, block.at.r1 + block.rows - 1, block.at.c1 + index)
				: env.area(block.at.s, block.at.r1 + index, block.at.c1, block.at.r1 + index, block.at.c1 + block.cols - 1)
			: asColumn
				? many(Array.from({ length: block.rows }, (_, r) => [block.get(r, index)]))
				: many([Array.from({ length: block.cols }, (_, c) => block.get(index, c))]);
/** Where exactly `wanted` is, first or last. */
function exactIndex(wanted: One, line: Line, env: Env, last = false, wildcards = true): number {
	if (wanted instanceof Err) {
		raiseError(wanted);
	}
	if (wildcards && typeof wanted === 'string' && /[*?~]/.test(wanted)) {
		const pattern = wild(wanted);
		for (let k = 0; k < line.n; k++) {
			const i = last ? line.n - 1 - k : k;
			const item = line.get(i);
			if (typeof item === 'string' && pattern.test(item)) {
				return i;
			}
		}
		return -1;
	}
	const key = (value: One) => (typeof value === 'string' ? value.toLowerCase() : value);
	const wantedKey = key(wanted ?? 0);
	const indexes = env.kept(
		line.m,
		last ? 'last' : 'first',
		() => {
			const map = new Map<One, number>();
			line.m.each((item, r, c) => {
				const itemKey = key(item);
				if (last || !map.has(itemKey)) {
					map.set(itemKey, r + c);
				}
			});
			return map;
		},
		3,
	);
	if (indexes) {
		return indexes.get(wantedKey) ?? -1;
	}
	for (let k = 0; k < line.n; k++) {
		const i = last ? line.n - 1 - k : k;
		if (key(line.get(i)) === wantedKey) {
			return i;
		}
	}
	return -1;
}
/** The last value not above `wanted` in values that go up (down for -1). */
function nearestIndex(wanted: One, { n, get }: Line, mode: number): number {
	if (wanted instanceof Err) {
		raiseError(wanted);
	}
	let low = 0;
	let high = n - 1;
	let best = -1;
	while (low <= high) {
		const middle = (low + high) >> 1;
		let i = middle;
		while (i <= high && (get(i) === null || typeof get(i) !== typeof (wanted ?? 0))) {
			i++;
		}
		if (i > high) {
			high = middle - 1;
			continue;
		}
		const difference = compare(get(i), wanted) * mode;
		if (difference === 0) {
			while (i + 1 < n && get(i + 1) !== null && compare(get(i + 1), wanted) === 0) {
				i++;
			}
			return i;
		}
		if (difference < 0) {
			best = i;
			low = i + 1;
		} else {
			high = middle - 1;
		}
	}
	return best;
}
for (const [name, isVertical] of [
	['VLOOKUP', true],
	['HLOOKUP', false],
] as const) {
	defineMany(name, 3, 4, (args, env) => {
		const table = ranges([args[1]])[0];
		const index = Math.floor(toNum(single(args[2]))) - 1;
		if (index < 0) {
			return VALUE;
		}
		if (index >= (isVertical ? table.cols : table.rows)) {
			return REF;
		}
		const line = lineOf(lineOfBlock(table, env, isVertical), env);
		const wanted = single(args[0]);
		const found = args[3] === undefined || toBool(single(args[3])) ? nearestIndex(wanted, line, 1) : exactIndex(wanted, line, env);
		return found < 0 ? NA : isVertical ? table.get(found, index) : table.get(index, found);
	});
}
defineMany('MATCH', 2, 3, (args, env) => {
	const line = lineOf(isMany(args[1]) ? args[1] : many([[args[1]]]), env);
	const mode = Math.sign(numberOr(single(args[2]), 1));
	const wanted = single(args[0]);
	const found = mode ? nearestIndex(wanted, line, mode) : exactIndex(wanted, line, env);
	return found < 0 ? NA : found + 1;
});
const foundIndex = (wanted: One, line: Line, env: Env, mode: number, search: number): number => {
	if (wanted === null) {
		wanted = '';
	}
	let found = exactIndex(wanted, line, env, search < 0, mode === 2);
	if (found < 0 && Math.abs(mode) === 1) {
		let best: One = null;
		for (let k = 0; k < line.n; k++) {
			const item = line.get(k);
			if (item === null || typeof item !== typeof wanted) {
				continue;
			}
			const difference = compare(item, wanted) * mode;
			if (difference > 0 && (best === null || compare(item, best) * mode < 0)) {
				best = item;
				found = k;
			}
		}
	}
	return found;
};
defineMany('XMATCH', 2, 4, (args, env) => {
	const found = foundIndex(
		single(args[0]),
		lineOf(ranges([args[1]])[0], env),
		env,
		numberOr(single(args[2]), 0),
		numberOrIfEmpty(single(args[3]), 1),
	);
	return found < 0 ? NA : found + 1;
});
defineMany('XLOOKUP', 3, 6, (args, env) => {
	const lookIn = ranges([args[1]])[0];
	const results = ranges([args[2]])[0];
	const found = foundIndex(single(args[0]), lineOf(lookIn, env), env, numberOr(single(args[4]), 0), numberOrIfEmpty(single(args[5]), 1));
	return found < 0
		? (args[3] ?? NA)
		: lookIn.cols === 1
			? results.cols === 1
				? results.get(found, 0)
				: lineOfBlock(results, env, false, found)
			: results.rows === 1
				? results.get(0, found)
				: lineOfBlock(results, env, true, found);
});
defineMany('LOOKUP', 2, 3, (args, env) => {
	const lookIn = ranges([args[1]])[0];
	const isVertical = lookIn.cols === 1 || (lookIn.rows > 1 && lookIn.rows >= lookIn.cols);
	const found = nearestIndex(single(args[0]), lineOf(lineOfBlock(lookIn, env, isVertical), env), 1);
	if (found < 0) {
		return NA;
	}
	if (!args[2]) {
		return isVertical ? lookIn.get(found, lookIn.cols - 1) : lookIn.get(lookIn.rows - 1, found);
	}
	const results = ranges([args[2]])[0];
	return results.cols === 1 ? results.get(found, 0) : results.get(0, found);
});
defineMany('INDEX', 2, 4, (args, env) => {
	const source = isMany(args[0]) ? args[0] : many([[args[0]]]);
	let r = Math.floor(numberOr(single(args[1]), 0));
	let c = Math.floor(numberOr(single(args[2]), 0));
	if (args[2] === undefined && source.rows === 1) {
		c = r;
		r = 1;
	}
	if (r < 0 || c < 0 || r > source.rows || c > source.cols) {
		return REF;
	}
	if (r && (c || source.cols === 1)) {
		return source.at
			? env.area(source.at.s, source.at.r1 + r - 1, source.at.c1 + (c || 1) - 1, source.at.r1 + r - 1, source.at.c1 + (c || 1) - 1)
			: source.get(r - 1, (c || 1) - 1);
	}
	if (source.at) {
		return env.area(
			source.at.s,
			source.at.r1 + (r ? r - 1 : 0),
			source.at.c1 + (c ? c - 1 : 0),
			source.at.r1 + (r || source.rows) - 1,
			source.at.c1 + (c || source.cols) - 1,
		);
	}
	return r
		? many([Array.from({ length: source.cols }, (_, k) => source.get(r - 1, k))])
		: many(Array.from({ length: source.rows }, (_, k) => [source.get(k, Math.max(0, c - 1))]));
});
defineMany('OFFSET', 3, 5, (args, env) => {
	const origin = args[0];
	if (!isMany(origin) || !origin.at) {
		return VALUE;
	}
	const r = origin.at.r1 + Math.trunc(toNum(single(args[1])));
	const c = origin.at.c1 + Math.trunc(toNum(single(args[2])));
	const height = Math.trunc(numberOrIfEmpty(single(args[3]), origin.rows));
	const width = Math.trunc(numberOrIfEmpty(single(args[4]), origin.cols));
	if (!height || !width) {
		return REF;
	}
	const r1 = height < 0 ? r + height + 1 : r;
	const c1 = width < 0 ? c + width + 1 : c;
	return r1 < 0 || c1 < 0 ? REF : env.area(origin.at.s, r1, c1, r1 + Math.abs(height) - 1, c1 + Math.abs(width) - 1);
});
defineMany('INDIRECT', 1, 2, (args, env) => env.refOf(toText(single(args[0]))));
defineMany('ROWS', 1, 1, ([value]) => (isMany(value) ? value.rows : 1));
defineMany('COLUMNS', 1, 1, ([value]) => (isMany(value) ? value.cols : 1));
defineLazy('ROW', 0, 1, ([node], env) => {
	if (!node) {
		return env.r + 1;
	}
	const value = env.whole(() => env.evaluate(node));
	return isMany(value) && value.at
		? value.rows === 1
			? value.at.r1 + 1
			: many(Array.from({ length: Math.min(value.rows, 100000) }, (_, i) => [value.at!.r1 + i + 1]))
		: VALUE;
});
defineLazy('COLUMN', 0, 1, ([node], env) => {
	if (!node) {
		return env.c + 1;
	}
	const value = env.whole(() => env.evaluate(node));
	return isMany(value) && value.at
		? value.cols === 1
			? value.at.c1 + 1
			: many([Array.from({ length: value.cols }, (_, i) => value.at!.c1 + i + 1)])
		: VALUE;
});
defineSingle('ADDRESS', 2, 5, args => {
	const r = Math.trunc(toNum(args[0]));
	const c = Math.trunc(toNum(args[1]));
	if (r < 1 || r > 1048576 || c < 1 || c > 16384) {
		return VALUE;
	}
	const mode = wayOf(args[2], 4, 1);
	if (!mode) {
		return VALUE;
	}
	let letters = '';
	let rest = c;
	while (rest > 0) {
		letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
		rest = Math.floor((rest - 1) / 26);
	}
	return `${args[4] ? `${toText(args[4])}!` : ''}${mode === 1 || mode === 3 ? '$' : ''}${letters}${mode < 3 ? '$' : ''}${r}`;
});
defineMany('SHEET', 0, 1, (args, env) => env.sheetIndex(isMany(args[0]) && args[0].at ? args[0].at.s : env.s) + 1);
defineMany('SHEETS', 0, 0, (_, env) => env.sheetCount());
singleArguments('VLOOKUP HLOOKUP MATCH XMATCH', [0, 2, 3]);
singleArguments('LOOKUP', [0]);
singleArguments('XLOOKUP', [0, 4, 5]);
singleArguments('INDEX', [1, 2, 3]);
