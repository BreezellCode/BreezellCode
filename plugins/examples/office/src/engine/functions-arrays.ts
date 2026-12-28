import type { Node } from './formula';
import {
	defineMany,
	Env,
	held,
	defineLazy,
	MOST_STEPS,
	numberOrIfEmpty,
	rowsOf,
	single,
	singleArguments,
	raiseError,
	wayOf,
	defineWhole,
} from './functions';
import { compare, Err, errorOf, isMany, many, Many, NA, NUM, One, REF, Stop, toBool, toNum, toText, Val, VALUE } from './values';

const CALC = errorOf('#CALC!');
const asBlock = (value: Val | undefined): Many => (isMany(value) ? value : many([[value ?? null]]));
const isGiven = (value: Val | undefined) => value !== undefined && value !== null;
const blockOrError = (rows: One[][]): Val => (rows.length && rows[0].length ? many(rows) : CALC);
/** A part of a block; cells of a sheet stay cells. */
const subBlock = (env: Env, block: Many, r: number, c: number, height: number, width: number): Many =>
	block.at
		? env.area(block.at.s, block.at.r1 + r, block.at.c1 + c, block.at.r1 + r + height - 1, block.at.c1 + c + width - 1)
		: many(Array.from({ length: height }, (_, i) => Array.from({ length: width }, (_, j) => block.get(r + i, c + j))));
/** Whole columns end where the sheet does. */
const usedPart = (env: Env, value: Val | undefined): Many => {
	const block = asBlock(value);
	if (!block.at || (block.rows < 1048576 && block.cols < 16384)) {
		return block;
	}
	let rowCount = 1;
	let colCount = 1;
	block.each((_, i, j) => {
		rowCount = Math.max(rowCount, i + 1);
		colCount = Math.max(colCount, j + 1);
	});
	return subBlock(env, block, 0, 0, block.rows < 1048576 ? block.rows : rowCount, block.cols < 16384 ? block.cols : colCount);
};

// --- order and choice ---
const sortedIndexes = (count: number, keys: { get(i: number): One; down: boolean }[]): number[] =>
	Array.from({ length: count }, (_, i) => i).sort((x, y) => {
		for (const key of keys) {
			const first = key.get(x);
			const second = key.get(y);
			if (first === null || second === null) {
				if (first !== second) {
					return first === null ? 1 : -1;
				}
				continue;
			}
			const difference =
				first instanceof Err || second instanceof Err
					? Number(first instanceof Err) - Number(second instanceof Err)
					: compare(first, second);
			if (difference) {
				return key.down ? -difference : difference;
			}
		}
		return x - y;
	});
const isDescending = (value: One | undefined): boolean => {
	const direction = value === undefined || value === null ? 1 : toNum(value);
	return direction === -1 || (direction !== 1 && raiseError(VALUE));
};
const sortedBlock = (source: Many, keys: { get(i: number): One; down: boolean }[], byColumn: boolean): Val => {
	const order = sortedIndexes(byColumn ? source.cols : source.rows, keys);
	return blockOrError(
		byColumn
			? Array.from({ length: source.rows }, (_, r) => order.map(c => source.get(r, c)))
			: order.map(r => Array.from({ length: source.cols }, (_, c) => source.get(r, c))),
	);
};
defineWhole('SORT', 1, 4, (args, env) => {
	const source = usedPart(env, args[0]);
	const byColumn = isGiven(args[3]) && toBool(single(args[3])!);
	const indexes = asBlock(args[1] ?? 1);
	const directions = asBlock(args[2] ?? 1);
	const lineLength = byColumn ? source.rows : source.cols;
	const keyCount = indexes.rows * indexes.cols;
	const item = (block: Many, i: number) => block.get(Math.floor(i / block.cols), i % block.cols);
	const keys = Array.from({ length: keyCount }, (_, i) => {
		const lineNumber = Math.floor(numberOrIfEmpty(item(indexes, i), 1));
		if (lineNumber < 1 || lineNumber > lineLength) {
			raiseError(VALUE);
		}
		return {
			get: byColumn ? (x: number) => source.get(lineNumber - 1, x) : (x: number) => source.get(x, lineNumber - 1),
			down: isDescending(item(directions, directions.rows * directions.cols === 1 ? 0 : i)),
		};
	});
	return sortedBlock(source, keys, byColumn);
});
defineWhole('SORTBY', 2, 255, (args, env) => {
	const source = usedPart(env, args[0]);
	const keys: { get(i: number): One; down: boolean }[] = [];
	let byColumn = false;
	for (let i = 1; i < args.length; i += 2) {
		const keyBlock = asBlock(args[i]);
		const down = isDescending(single(args[i + 1]));
		if (
			(keyBlock.cols === 1 && keyBlock.rows >= source.rows && source.rows > 1) ||
			(keyBlock.cols === 1 && keyBlock.rows === source.rows)
		) {
			keys.push({ get: r => keyBlock.get(r, 0), down });
		} else if (keyBlock.rows === 1 && keyBlock.cols >= source.cols) {
			byColumn = true;
			keys.push({ get: c => keyBlock.get(0, c), down });
		} else {
			return VALUE;
		}
	}
	return sortedBlock(source, keys, byColumn);
});
defineWhole('FILTER', 2, 3, (args, env) => {
	const source = usedPart(env, args[0]);
	const mask = asBlock(args[1]);
	const keep = (value: One) => (value instanceof Err ? raiseError(value) : typeof value === 'string' ? raiseError(VALUE) : toBool(value));
	if (mask.rows === 1 && mask.cols === 1) {
		return keep(mask.get(0, 0)) ? source : (args[2] ?? CALC);
	}
	if (mask.cols === 1 && mask.rows >= source.rows) {
		const rows = Array.from({ length: source.rows }, (_, r) => r).filter(r => keep(mask.get(r, 0)));
		return rows.length ? many(rows.map(r => Array.from({ length: source.cols }, (_, c) => source.get(r, c)))) : (args[2] ?? CALC);
	}
	if (mask.rows !== 1 || mask.cols < source.cols) {
		return VALUE;
	}
	const cols = Array.from({ length: source.cols }, (_, c) => c).filter(c => keep(mask.get(0, c)));
	return cols.length ? many(Array.from({ length: source.rows }, (_, r) => cols.map(c => source.get(r, c)))) : (args[2] ?? CALC);
});
defineWhole('UNIQUE', 1, 3, (args, env) => {
	const source = usedPart(env, args[0]);
	const byColumn = isGiven(args[1]) && toBool(single(args[1])!);
	const onlyOnce = isGiven(args[2]) && toBool(single(args[2])!);
	const lines = byColumn
		? Array.from({ length: source.cols }, (_, c) => Array.from({ length: source.rows }, (_, r) => source.get(r, c)))
		: Array.from({ length: source.rows }, (_, r) => Array.from({ length: source.cols }, (_, c) => source.get(r, c)));
	const counts = new Map<string, number>();
	const lineKey = (line: One[]) =>
		line.map(value => (value instanceof Err ? `e${value.code}` : `${typeof value}${String(value).toLowerCase()}`)).join('\u0001');
	const keys = lines.map(lineKey);
	for (const key of keys) {
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const seen = new Set<string>();
	const distinct = lines.filter((_, i) => {
		const key = keys[i];
		if (seen.has(key) || (onlyOnce && counts.get(key)! > 1)) {
			return false;
		}
		seen.add(key);
		return true;
	});
	return !distinct.length ? CALC : byColumn ? many(distinct[0].map((_, r) => distinct.map(line => line[r]))) : many(distinct);
});
/** Whether a sheet has room for a block of this size, and a formula may fill as many cells. */
const hasRoom = (height: number, width: number) => height <= 1048576 && width <= 16384 && height * width <= 2e6;
/** A block worked out cell by cell. In one list: a million rows of one cell each would take ten times as long. */
const newBlock = (height: number, width: number, valueAt: (r: number, c: number) => One): Many => {
	const values: One[] = [];
	for (let r = 0; r < height; r++) {
		for (let c = 0; c < width; c++) {
			values.push(valueAt(r, c));
		}
	}
	return {
		rows: height,
		cols: width,
		get: (r, c) => (c >= 0 && c < width ? (values[r * width + c] ?? null) : null),
		each(visit) {
			for (let i = 0; i < values.length; i++) {
				const value = values[i];
				if (value !== null && value !== undefined && visit(value, Math.floor(i / width), i % width)) {
					return;
				}
			}
		},
	};
};
defineMany('SEQUENCE', 1, 4, args => {
	const [rowsArg, colsArg, startArg, stepArg] = args.map(value => single(value));
	const height = Math.floor(numberOrIfEmpty(rowsArg, 1));
	const width = Math.floor(numberOrIfEmpty(colsArg, 1));
	const from = numberOrIfEmpty(startArg, 1);
	const step = numberOrIfEmpty(stepArg, 1);
	if (height < 1 || width < 1) {
		return CALC;
	}
	if (!hasRoom(height, width)) {
		return NUM;
	}
	return newBlock(height, width, (r, c) => {
		const value = from + (r * width + c) * step;
		return Number.isInteger(value) && Math.abs(value) < 1e15 ? value : (held(+value.toPrecision(15)) as One);
	});
});
defineMany('RANDARRAY', 0, 5, args => {
	const [rowsArg, colsArg, minArg, maxArg, wholeArg] = args.map(value => single(value));
	const height = Math.floor(numberOrIfEmpty(rowsArg, 1));
	const width = Math.floor(numberOrIfEmpty(colsArg, 1));
	const min = numberOrIfEmpty(minArg, 0);
	const max = numberOrIfEmpty(maxArg, 1);
	const isWhole = wholeArg !== undefined && wholeArg !== null && toBool(wholeArg);
	if (height < 1 || width < 1) {
		return CALC;
	}
	if (min > max || !hasRoom(height, width)) {
		return VALUE;
	}
	return newBlock(height, width, () =>
		isWhole ? Math.ceil(min) + Math.floor(Math.random() * (Math.floor(max) - Math.ceil(min) + 1)) : min + Math.random() * (max - min),
	);
});

// --- parts of blocks, and blocks put together ---
/** How much of `length` stays: so many from the start, or from the end for numbers below 0. */
const keptRange = (value: Val | undefined, length: number, isDrop: boolean): [number, number] => {
	if (!isGiven(value)) {
		return [0, length];
	}
	const count = Math.trunc(toNum(single(value)!));
	if (isDrop) {
		const kept = Math.max(0, length - Math.abs(count));
		return count < 0 ? [0, kept] : [length - kept, kept];
	}
	const kept = Math.min(length, Math.abs(count));
	return count < 0 ? [length - kept, kept] : [0, kept];
};
for (const [name, isDrop] of [
	['TAKE', false],
	['DROP', true],
] as const) {
	defineWhole(name, 2, 3, (args, env) => {
		const source = usedPart(env, args[0]);
		const [firstRow, height] = keptRange(args[1], source.rows, isDrop);
		const [firstCol, width] = keptRange(args[2], source.cols, isDrop);
		return height && width ? subBlock(env, source, firstRow, firstCol, height, width) : CALC;
	});
}
const pickedIndexes = (args: Val[], length: number): number[] =>
	args.flatMap(value => {
		const indexes = asBlock(value);
		const picked: number[] = [];
		for (let r = 0; r < indexes.rows; r++) {
			for (let c = 0; c < indexes.cols; c++) {
				const index = Math.trunc(toNum(indexes.get(r, c)));
				if (!index || Math.abs(index) > length) {
					raiseError(VALUE);
				}
				picked.push(index < 0 ? length + index : index - 1);
			}
		}
		return picked;
	});
defineWhole('CHOOSEROWS', 2, 254, (args, env) => {
	const source = usedPart(env, args[0]);
	return many(pickedIndexes(args.slice(1), source.rows).map(r => Array.from({ length: source.cols }, (_, c) => source.get(r, c))));
});
defineWhole('CHOOSECOLS', 2, 254, (args, env) => {
	const source = usedPart(env, args[0]);
	const picked = pickedIndexes(args.slice(1), source.cols);
	return many(Array.from({ length: source.rows }, (_, r) => picked.map(c => source.get(r, c))));
});
defineWhole('VSTACK', 1, 254, (args, env) => {
	const blocks = args.map(value => usedPart(env, value));
	const width = Math.max(...blocks.map(block => block.cols));
	return many(
		blocks.flatMap(block =>
			Array.from({ length: block.rows }, (_, r) => Array.from({ length: width }, (_, c) => (c < block.cols ? block.get(r, c) : NA))),
		),
	);
});
defineWhole('HSTACK', 1, 254, (args, env) => {
	const blocks = args.map(value => usedPart(env, value));
	const height = Math.max(...blocks.map(block => block.rows));
	return many(
		Array.from({ length: height }, (_, r) =>
			blocks.flatMap(block => Array.from({ length: block.cols }, (_, c) => (r < block.rows ? block.get(r, c) : NA))),
		),
	);
});
const flatValues = (env: Env, args: Val[]): One[] => {
	const source = usedPart(env, args[0]);
	const skipped = wayOf(single(args[1]), 3);
	const byColumn = isGiven(args[2]) && toBool(single(args[2])!);
	const values: One[] = [];
	for (let i = 0; i < (byColumn ? source.cols : source.rows); i++) {
		for (let j = 0; j < (byColumn ? source.rows : source.cols); j++) {
			const value = byColumn ? source.get(j, i) : source.get(i, j);
			if (!((skipped & 1 && value === null) || (skipped & 2 && value instanceof Err))) {
				values.push(value);
			}
		}
	}
	return values;
};
defineWhole('TOCOL', 1, 3, (args, env) => blockOrError(flatValues(env, args).map(value => [value])));
defineWhole('TOROW', 1, 3, (args, env) => blockOrError([flatValues(env, args)]));
for (const name of ['WRAPROWS', 'WRAPCOLS']) {
	defineWhole(name, 2, 3, (args, env) => {
		const source = usedPart(env, args[0]);
		const wanted = Math.floor(toNum(single(args[1])!));
		const fill = args[2] === undefined ? NA : single(args[2])!;
		if (source.rows > 1 && source.cols > 1) {
			return VALUE;
		}
		if (wanted < 1) {
			return NUM;
		}
		const values = flatValues(env, [source]);
		const lineLength = Math.min(wanted, values.length); // a longer line is not filled up
		const lineCount = Math.ceil(values.length / lineLength);
		const valueAt = (i: number) => (i < values.length ? values[i] : fill);
		return name === 'WRAPROWS'
			? newBlock(lineCount, lineLength, (r, c) => valueAt(r * lineLength + c))
			: newBlock(lineLength, lineCount, (r, c) => valueAt(c * lineLength + r));
	});
}
defineWhole('EXPAND', 2, 4, (args, env) => {
	const source = usedPart(env, args[0]);
	const height = isGiven(args[1]) ? Math.trunc(toNum(single(args[1])!)) : source.rows;
	const width = isGiven(args[2]) ? Math.trunc(toNum(single(args[2])!)) : source.cols;
	const fill = args[3] === undefined ? NA : single(args[3])!;
	return height < source.rows || width < source.cols
		? VALUE
		: hasRoom(height, width)
			? newBlock(height, width, (r, c) => (r < source.rows && c < source.cols ? source.get(r, c) : fill))
			: NUM;
});
defineWhole('TRIMRANGE', 1, 3, (args, env) => {
	const source = asBlock(args[0]);
	const trimmedSides = (value: Val | undefined) => (isGiven(value) ? toNum(single(value)!) : 3);
	const rowSides = trimmedSides(args[1]);
	const colSides = trimmedSides(args[2]);
	let r1 = Infinity;
	let r2 = -1;
	let c1 = Infinity;
	let c2 = -1;
	source.each((_, r, c) => {
		r1 = Math.min(r1, r);
		r2 = Math.max(r2, r);
		c1 = Math.min(c1, c);
		c2 = Math.max(c2, c);
	});
	if (r2 < 0) {
		return REF;
	}
	const top = rowSides & 1 ? r1 : 0;
	const left = colSides & 1 ? c1 : 0;
	return subBlock(env, source, top, left, (rowSides & 2 ? r2 + 1 : source.rows) - top, (colSides & 2 ? c2 + 1 : source.cols) - left);
});
defineWhole('FREQUENCY', 2, 2, args => {
	const numbers: number[] = [];
	const bins: number[] = [];
	asBlock(args[0]).each(value => {
		if (typeof value === 'number') {
			numbers.push(value);
		}
	});
	asBlock(args[1]).each(value => {
		if (typeof value === 'number') {
			bins.push(value);
		}
	});
	const binOrder = bins.map((_, i) => i).sort((x, y) => bins[x] - bins[y]);
	const counts = new Array<number>(bins.length + 1).fill(0);
	for (const number of numbers) {
		let low = 0;
		let high = binOrder.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (bins[binOrder[middle]] >= number) {
				high = middle;
			} else {
				low = middle + 1;
			}
		}
		counts[low < binOrder.length ? binOrder[low] : bins.length]++;
	}
	return many(counts.map(count => [count]));
});
defineWhole('MUNIT', 1, 1, args => {
	const size = Math.floor(toNum(single(args[0])!));
	return size < 1 || size > 1000 ? VALUE : newBlock(size, size, (r, c) => (r === c ? 1 : 0));
});

// --- functions that are given to functions ---
const lambdaOf = (value: Val | undefined): ((given: Val[]) => Val) => (isMany(value) && value.fun) || raiseError(VALUE);
const asSingle = (value: Val): One => (isMany(value) ? (value.fun || value.rows * value.cols > 1 ? CALC : value.get(0, 0)) : value);
const valueOrError = (calculate: () => Val): One => {
	try {
		return asSingle(calculate());
	} catch (error) {
		if (!(error instanceof Stop)) {
			throw error;
		}
		return error.err;
	}
};
defineWhole('MAP', 2, 254, (args, env) => {
	const lambda = lambdaOf(args[args.length - 1]);
	const sources = args.slice(0, -1).map(value => usedPart(env, value));
	const height = Math.max(...sources.map(source => source.rows));
	const width = Math.max(...sources.map(source => source.cols));
	return many(
		Array.from({ length: height }, (_, r) =>
			Array.from({ length: width }, (_, c) =>
				valueOrError(() =>
					lambda(
						sources.map(source =>
							r < source.rows && c < source.cols ? (source.at ? subBlock(env, source, r, c, 1, 1) : source.get(r, c)) : NA,
						),
					),
				),
			),
		),
	);
});
defineWhole('REDUCE', 2, 3, (args, env) => {
	const lambda = lambdaOf(args[args.length - 1]);
	const source = usedPart(env, args[args.length - 2]);
	let result: Val = args.length > 2 ? (args[0] ?? null) : source.get(0, 0);
	let isFirst = args.length < 3;
	for (let r = 0; r < source.rows; r++) {
		for (let c = 0; c < source.cols; c++) {
			if (isFirst) {
				isFirst = false;
				continue;
			}
			result = lambda([result, source.at ? subBlock(env, source, r, c, 1, 1) : source.get(r, c)]);
		}
	}
	return result;
});
defineWhole('SCAN', 2, 3, (args, env) => {
	const lambda = lambdaOf(args[args.length - 1]);
	const source = usedPart(env, args[args.length - 2]);
	let result: One = args.length > 2 ? asSingle(args[0] ?? null) : null;
	let isFirst = args.length < 3;
	return many(
		Array.from({ length: source.rows }, (_, r) =>
			Array.from({ length: source.cols }, (_, c) => {
				if (isFirst) {
					isFirst = false;
					return (result = source.get(r, c));
				}
				const previous = result;
				return (result = valueOrError(() => lambda([previous, source.at ? subBlock(env, source, r, c, 1, 1) : source.get(r, c)])));
			}),
		),
	);
});
defineWhole('BYROW', 2, 2, (args, env) => {
	const lambda = lambdaOf(args[1]);
	const source = usedPart(env, args[0]);
	return many(Array.from({ length: source.rows }, (_, r) => [valueOrError(() => lambda([subBlock(env, source, r, 0, 1, source.cols)]))]));
});
defineWhole('BYCOL', 2, 2, (args, env) => {
	const lambda = lambdaOf(args[1]);
	const source = usedPart(env, args[0]);
	return many([Array.from({ length: source.cols }, (_, c) => valueOrError(() => lambda([subBlock(env, source, 0, c, source.rows, 1)])))]);
});
defineWhole('MAKEARRAY', 3, 3, args => {
	const lambda = lambdaOf(args[2]);
	const height = Math.floor(toNum(single(args[0])!));
	const width = Math.floor(toNum(single(args[1])!));
	return height < 1 || width < 1
		? VALUE
		: hasRoom(height, width) && height * width <= MOST_STEPS
			? newBlock(height, width, (r, c) => valueOrError(() => lambda([r + 1, c + 1])))
			: NUM;
});

// --- places ---
defineLazy('ANCHORARRAY', 1, 1, ([node]: (Node | undefined)[], env) => {
	const value = env.evaluate(node);
	return isMany(value) && value.at ? env.spilled(value.at.s, value.at.r1, value.at.c1) : REF;
});
defineLazy('SINGLE', 1, 1, ([node], env) => env.evaluate(node && { k: 'one', x: node }));
defineLazy('AREAS', 1, 1, () => 1);

// --- texts cut up ---
/** The texts of an argument that may hold several. */
const texts = (value: Val | undefined): string[] => {
	const found: string[] = [];
	const block = asBlock(value);
	for (let r = 0; r < block.rows; r++) {
		for (let c = 0; c < block.cols; c++) {
			found.push(toText(block.get(r, c)));
		}
	}
	return found;
};
/** Where the next of the marks is, the longest of those at one place. */
const nextDelimiter = (text: string, delimiters: readonly string[], from: number, ignoreCase: boolean): [number, number] | undefined => {
	const searched = ignoreCase ? text.toLowerCase() : text;
	let best: [number, number] | undefined;
	for (const delimiter of delimiters) {
		if (!delimiter) {
			continue;
		}
		const index = searched.indexOf(ignoreCase ? delimiter.toLowerCase() : delimiter, from);
		if (index >= 0 && (!best || index < best[0] || (index === best[0] && delimiter.length > best[1]))) {
			best = [index, delimiter.length];
		}
	}
	return best;
};
const splitText = (text: string, delimiters: readonly string[], ignoreCase: boolean, skipEmpty: boolean): string[] => {
	const pieces: string[] = [];
	let start = 0;
	for (;;) {
		const delimiter = nextDelimiter(text, delimiters, start, ignoreCase);
		const piece = text.slice(start, delimiter ? delimiter[0] : undefined);
		if (piece || !skipEmpty) {
			pieces.push(piece);
		}
		if (!delimiter) {
			return pieces;
		}
		start = delimiter[0] + delimiter[1];
	}
};
defineMany('TEXTSPLIT', 2, 6, (args, env) => {
	const ignoreCase = isGiven(args[4]) && toNum(single(args[4])!) === 1;
	const skipEmpty = isGiven(args[3]) && toBool(single(args[3])!);
	const fill = args[5] === undefined ? NA : single(args[5])!;
	const colDelimiters = isGiven(args[1]) ? texts(args[1]) : undefined;
	const rowDelimiters = isGiven(args[2]) ? texts(args[2]) : undefined;
	const source = env.wanted(args[0]);
	if (isMany(source)) {
		return env.lift(
			[source],
			([value]) => splitText(toText(value), colDelimiters ?? rowDelimiters ?? [], ignoreCase, skipEmpty)[0] ?? '',
		);
	}
	if (
		colDelimiters?.some(delimiter => !delimiter) ||
		rowDelimiters?.some(delimiter => !delimiter) ||
		(!colDelimiters && !rowDelimiters)
	) {
		return VALUE;
	}
	const rowTexts = rowDelimiters ? splitText(toText(source), rowDelimiters, ignoreCase, skipEmpty) : [toText(source)];
	const cells = rowTexts.map(rowText => (colDelimiters ? splitText(rowText, colDelimiters, ignoreCase, skipEmpty) : [rowText]));
	const width = Math.max(...cells.map(row => row.length));
	return width ? many(cells.map(row => Array.from({ length: width }, (_, i): One => (i < row.length ? row[i] : fill)))) : CALC;
});
for (const [name, isAfter] of [
	['TEXTBEFORE', false],
	['TEXTAFTER', true],
] as const) {
	defineMany(name, 2, 6, args => {
		const text = toText(single(args[0])!);
		const delimiters = texts(args[1]);
		const instance = isGiven(args[2]) ? Math.trunc(toNum(single(args[2])!)) : 1;
		const ignoreCase = isGiven(args[3]) && toNum(single(args[3])!) === 1;
		const matchEnd = isGiven(args[4]) && toNum(single(args[4])!) === 1;
		if (!instance) {
			return VALUE;
		}
		if (delimiters.some(delimiter => !delimiter)) {
			return instance > 0 === isAfter ? text : '';
		}
		const found: [number, number][] = [];
		for (
			let start = 0, next = nextDelimiter(text, delimiters, 0, ignoreCase);
			next;
			next = nextDelimiter(text, delimiters, start, ignoreCase)
		) {
			found.push(next);
			start = next[0] + next[1];
		}
		if (matchEnd) {
			if (instance > 0) {
				found.push([text.length, 0]);
			} else {
				found.unshift([0, 0]);
			}
		}
		const delimiter = found[instance > 0 ? instance - 1 : found.length + instance];
		return delimiter
			? isAfter
				? text.slice(delimiter[0] + delimiter[1])
				: text.slice(0, delimiter[0])
			: args[5] === undefined
				? NA
				: single(args[5])!;
	});
	singleArguments(name, [0, 2, 3, 4, 5]);
}
const written = (value: One, strict: boolean): string =>
	typeof value === 'string' && strict ? `"${value.replace(/"/g, '""')}"` : value instanceof Err ? value.code : toText(value);
defineMany('ARRAYTOTEXT', 1, 2, (args, env) => {
	const source = usedPart(env, args[0]);
	const strict = wayOf(single(args[1]), 1) === 1;
	const lines = rowsOf(source);
	return strict
		? `{${lines.map(line => line.map(value => written(value, true)).join(',')).join(';')}}`
		: lines
				.flat()
				.map(value => written(value, false))
				.join(', ');
});
defineMany('VALUETOTEXT', 1, 2, args => written(single(args[0])!, wayOf(single(args[1]), 1) === 1));
singleArguments('VALUETOTEXT', [0]);
