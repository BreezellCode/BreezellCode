import { defineMany, Env, formulaFunctions, defineLazy, defineSingle, single, raiseError } from './functions';
import { compare, Err, errorOf, isMany, many, Many, NA, One, Stop, toBool, toNum, toText, Val, VALUE } from './values';
import { Node, Unread } from './formula';

// --- logic ---
defineLazy('IF', 2, 3, (args, env) => {
	const [test, whenTrue, whenFalse] = args;
	const otherwise = args.length > 2 ? 0 : false;
	const value = env.test(test);
	if (isMany(value)) {
		const trueValue = whenTrue ? env.evaluate(whenTrue) : 0;
		const falseValue = whenFalse ? env.evaluate(whenFalse) : otherwise;
		const valueAt = (value: Val, r: number, c: number) =>
			isMany(value) ? value.get(value.rows === 1 ? 0 : r, value.cols === 1 ? 0 : c) : value;
		return many(
			Array.from({ length: value.rows }, (_, r) =>
				Array.from({ length: value.cols }, (_, c) => {
					const condition = value.get(r, c);
					return condition instanceof Err ? condition : valueAt(toBool(condition) ? trueValue : falseValue, r, c);
				}),
			),
		);
	}
	return toBool(value) ? (whenTrue ? env.evaluate(whenTrue) : 0) : whenFalse ? env.evaluate(whenFalse) : otherwise;
});
/** The outcome for each value when a whole range is asked about. */
const eachOutcome = (
	args: (Node | undefined)[],
	env: Env,
	isAsked: (i: number) => boolean,
	calculate: (v: One[]) => One,
): Val | undefined => {
	if (
		!env.full ||
		!args.some((node, i) => isAsked(i) && node && node.k !== 'n' && node.k !== 's' && node.k !== 'b' && isMany(valueOrError(node, env)))
	) {
		return undefined;
	}
	return env.lift(
		args.map(node => valueOrError(node, env)),
		calculate,
	);
};
const valueOrError = (node: Node | undefined, env: Env): Val => {
	try {
		return env.evaluate(node);
	} catch (error) {
		if (!(error instanceof Stop)) {
			throw error;
		}
		return error.err;
	}
};
defineLazy('IFS', 2, 254, (args, env) => {
	const each = eachOutcome(
		args,
		env,
		i => i % 2 === 0,
		values => {
			for (let i = 0; i + 1 < values.length; i += 2) {
				if (toBool(values[i])) {
					return values[i + 1];
				}
			}
			return NA;
		},
	);
	if (each !== undefined) {
		return each;
	}
	for (let i = 0; i + 1 < args.length; i += 2) {
		if (toBool(env.one(args[i]))) {
			return env.evaluate(args[i + 1]);
		}
	}
	return NA;
});
const replaceError =
	(test: (v: Err) => boolean) =>
	([node, fallback]: (Node | undefined)[], env: Env): Val => {
		let value: Val;
		try {
			value = env.evaluate(node);
		} catch (error) {
			if (!(error instanceof Stop)) {
				throw error;
			}
			value = error.err;
		}
		if (isMany(value)) {
			const block = value;
			const replacement = env.evaluate(fallback);
			let hasError = false;
			block.each(item => (hasError = item instanceof Err && test(item)));
			return hasError
				? many(
						Array.from({ length: block.rows }, (_, r) =>
							Array.from({ length: block.cols }, (_, c) => {
								const item = block.get(r, c);
								return item instanceof Err && test(item) ? single(replacement) : item;
							}),
						),
					)
				: block;
		}
		return value instanceof Err && test(value) ? (fallback ? env.evaluate(fallback) : 0) : value;
	};
defineLazy(
	'IFERROR',
	2,
	2,
	replaceError(() => true),
);
defineLazy(
	'IFNA',
	2,
	2,
	replaceError(error => error === NA),
);
defineLazy('CHOOSE', 2, 255, (args, env) => {
	const each = eachOutcome(
		args,
		env,
		i => i === 0,
		values => {
			const i = Math.floor(toNum(values[0]));
			return i < 1 || i >= values.length ? VALUE : values[i];
		},
	);
	if (each !== undefined) {
		return each;
	}
	const i = Math.floor(toNum(env.one(args[0])));
	return i < 1 || i >= args.length ? VALUE : env.evaluate(args[i]);
});
defineLazy('SWITCH', 3, 254, (args, env) => {
	const each = eachOutcome(
		args,
		env,
		i => i === 0,
		values => {
			let i = 1;
			for (; i + 1 < values.length; i += 2) {
				if (compare(values[0], values[i]) === 0) {
					return values[i + 1];
				}
			}
			return i < values.length ? values[i] : NA;
		},
	);
	if (each !== undefined) {
		return each;
	}
	const value = env.one(args[0]);
	let i = 1;
	for (; i + 1 < args.length; i += 2) {
		if (compare(value, env.one(args[i])) === 0) {
			return env.evaluate(args[i + 1]);
		}
	}
	return i < args.length ? env.evaluate(args[i]) : NA;
});
/** Names of LET and LAMBDA as they are kept; files write them with a prefix. */
const nameOf = (node: Node | undefined): string =>
	node?.k === 'name'
		? node.v.toUpperCase().replace(/^_XL(?:PM|OP)\./, '')
		: node?.k === 'table' && node.v[0] === '['
			? node.v.slice(1, -1).toUpperCase()
			: raiseError(VALUE);
/** Works out `calculate` while some names stand for values. */
const withNames = (env: Env, names: Map<string, Val>, calculate: () => Val): Val => {
	const outer = env.let;
	env.let = names;
	try {
		return calculate();
	} finally {
		env.let = outer;
	}
};
defineLazy('LET', 3, 253, (args, env) => {
	if (args.length % 2 === 0) {
		return VALUE;
	}
	const names = new Map(env.let);
	for (let i = 0; i + 1 < args.length; i += 2) {
		const name = nameOf(args[i]);
		names.set(
			name,
			withNames(env, names, () => env.evaluate(args[i + 1])),
		);
	}
	return withNames(env, names, () => env.evaluate(args[args.length - 1]));
});
const LEFT_OUT = many([[null]]);
defineLazy('LAMBDA', 1, 254, (args, env) => {
	const names = args.slice(0, -1).map(nameOf);
	const body = args[args.length - 1];
	const outer = new Map(env.let);
	return {
		...many([[errorOf('#CALC!')]]),
		fun: given => {
			if (given.length > names.length) {
				raiseError(VALUE);
			}
			const inner = new Map(outer);
			names.forEach((name, i) => inner.set(name, i < given.length ? given[i] : LEFT_OUT));
			return withNames(env, inner, () => env.evaluate(body));
		},
	};
});
defineLazy('ISOMITTED', 1, 1, ([node], env) => env.let.get(nameOf(node)) === LEFT_OUT);
const booleansOf = (args: Val[]): boolean[] => {
	const found: boolean[] = [];
	for (const value of args) {
		if (isMany(value)) {
			value.each(item => {
				if (item instanceof Err) {
					raiseError(item);
				}
				if (typeof item !== 'string') {
					found.push(toBool(item));
				}
			});
		} else {
			found.push(toBool(value));
		}
	}
	if (!found.length) {
		raiseError(VALUE);
	}
	return found;
};
defineMany('AND', 1, 255, args => booleansOf(args).every(Boolean));
defineMany('OR', 1, 255, args => booleansOf(args).some(Boolean));
defineMany('XOR', 1, 255, args => booleansOf(args).filter(Boolean).length % 2 === 1);
defineSingle('NOT', 1, 1, args => !toBool(args[0]));
defineSingle('TRUE', 0, 0, () => true);
defineSingle('FALSE', 0, 0, () => false);

// --- information ---
const informationFunction = (name: string, test: (v: One) => boolean) => {
	defineLazy(name, 1, 1, ([node], env) => {
		let value: Val;
		try {
			value = env.test(node);
		} catch (error) {
			if (!(error instanceof Stop)) {
				throw error;
			}
			value = error.err;
		}
		return isMany(value)
			? many(
					Array.from({ length: value.rows }, (_, r) =>
						Array.from({ length: (value as Many).cols }, (_, c) => test((value as Many).get(r, c))),
					),
				)
			: test(value);
	});
	formulaFunctions[name].each = true;
};
informationFunction('ISBLANK', value => value === null);
informationFunction('ISNUMBER', value => typeof value === 'number');
informationFunction('ISTEXT', value => typeof value === 'string');
informationFunction('ISNONTEXT', value => typeof value !== 'string');
informationFunction('ISLOGICAL', value => typeof value === 'boolean');
informationFunction('ISERROR', value => value instanceof Err);
informationFunction('ISERR', value => value instanceof Err && value !== NA);
informationFunction('ISNA', value => value === NA);
informationFunction('ISEVEN', value => Math.floor(Math.abs(toNum(value))) % 2 === 0);
informationFunction('ISODD', value => Math.floor(Math.abs(toNum(value))) % 2 === 1);
defineLazy('ISREF', 1, 1, ([node]) => node?.k === 'ref');
defineSingle('NA', 0, 0, () => NA);
defineLazy('ERROR.TYPE', 1, 1, ([node], env) => {
	let value: One;
	try {
		value = env.one(node);
	} catch (error) {
		if (!(error instanceof Stop)) {
			throw error;
		}
		value = error.err;
	}
	const code = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#GETTING_DATA'].indexOf(
		value instanceof Err ? value.code : '',
	);
	return code < 0 ? NA : code + 1;
});
defineSingle('N', 1, 1, args => (typeof args[0] === 'number' ? args[0] : args[0] === true ? 1 : args[0] instanceof Err ? args[0] : 0));
defineSingle('TYPE', 1, 1, args => (typeof args[0] === 'string' ? 2 : typeof args[0] === 'boolean' ? 4 : args[0] instanceof Err ? 16 : 1));
defineLazy('ISFORMULA', 1, 1, ([node], env) => {
	const value = env.evaluate(node);
	return isMany(value) && value.at ? env.isFormula(value.at.s, value.at.r1, value.at.c1) !== undefined : NA;
});
defineLazy('FORMULATEXT', 1, 1, ([node], env) => {
	const value = env.evaluate(node);
	return isMany(value) && value.at ? (env.isFormula(value.at.s, value.at.r1, value.at.c1) ?? NA) : NA;
});

defineLazy('CELL', 1, 2, ([whatNode, node]: (Node | undefined)[], env) => {
	const what = toText(env.one(whatNode)).toLowerCase();
	const value = node ? env.whole(() => env.evaluate(node)) : undefined;
	const at = isMany(value) ? value.at : { s: env.s, r1: env.r, c1: env.c };
	if (!at) {
		return VALUE;
	}
	const firstValue = () => (isMany(value) ? value.get(0, 0) : (value ?? null));
	switch (what) {
		case 'row':
			return at.r1 + 1;
		case 'col':
			return at.c1 + 1;
		case 'address':
			return formulaFunctions.ADDRESS.one!([at.r1 + 1, at.c1 + 1], env);
		case 'contents':
			return firstValue() ?? 0;
		case 'type': {
			const value = firstValue();
			return value === null ? 'b' : typeof value === 'string' ? 'l' : 'v';
		}
		default:
			throw new Unread();
	}
});
