import type { Book } from './book';
import { show } from './format';
import { areaOf, MAX_COLS, MAX_ROWS, Node, Unread } from './formula';
import { Env, formulaFunctions } from './functions';
import './functions-arrays';
import './functions-criteria';
import './functions-dates';
import './functions-engineering';
import './functions-logic';
import './functions-lookup';
import './functions-math';
import './functions-money';
import './functions-stats';
import './functions-text';
import { tableArea } from './names';
import type { Sheet } from './sheet';
import { forPeople } from './spelling';
import { compare, Err, errorOf, isMany, many, Many, One, REF, Stop, toNum, toText, Val, VALUE } from './values';

/** One formula being worked out. */
export class Run implements Env {
	full = false;
	let = new Map<string, Val>();
	readonly s: number;
	/** How many names deep it is. */ private deep = 0;
	constructor(
		private readonly book: Book,
		private readonly sheet: Sheet,
		readonly r: number,
		readonly c: number,
	) {
		this.s = sheet.id;
	}
	get now(): number {
		return this.book.now;
	}
	whole<T>(work: () => T): T {
		const before = this.full;
		this.full = true;
		try {
			return work();
		} finally {
			this.full = before;
		}
	}
	/** The value in line with the formula's cell, as Excel takes one from a range where one is wanted. */
	private line(value: Val): One {
		if (!isMany(value)) {
			return value;
		}
		if (!value.at || (value.rows === 1 && value.cols === 1)) {
			return value.get(0, 0);
		}
		if (value.cols === 1 && this.r >= value.at.r1 && this.r < value.at.r1 + value.rows) {
			return value.get(this.r - value.at.r1, 0);
		}
		if (value.rows === 1 && this.c >= value.at.c1 && this.c < value.at.c1 + value.cols) {
			return value.get(0, this.c - value.at.c1);
		}
		return VALUE;
	}
	one(node: Node | undefined): One {
		if (node?.k === 'ref' && node.one && !node.gone) {
			const area = areaOf(node, this.r, this.c);
			return area ? this.book.need(node.sheet === undefined ? this.sheet : this.book.sheet(node.sheet), area.r1, area.c1) : REF;
		}
		return this.line(this.evaluate(node));
	}
	test(node: Node | undefined): Val {
		return this.full ? this.evaluate(node) : this.one(node);
	}
	wanted(value: Val): Val {
		return isMany(value) && value.at && !this.full
			? this.line(value)
			: isMany(value) && value.rows === 1 && value.cols === 1
				? value.get(0, 0)
				: value;
	}
	lift(values: Val[], combine: (a: One[]) => One): Val {
		const arrays = values.filter(isMany);
		if (!arrays.length) {
			return combine(values as One[]);
		}
		const sizes = arrays.map(values => this.book.usedSize(values));
		const rows = Math.max(...sizes.map(size => size.rows), 1);
		const cols = Math.max(...sizes.map(size => size.cols), 1);
		return many(
			Array.from({ length: rows }, (_, r) =>
				Array.from({ length: cols }, (_, c) => {
					try {
						return combine(
							values.map(value => {
								if (!isMany(value)) {
									return value;
								}
								const row = value.rows === 1 ? 0 : r;
								const col = value.cols === 1 ? 0 : c;
								return row < value.rows && col < value.cols ? value.get(row, col) : errorOf('#N/A');
							}),
						);
					} catch (error) {
						if (error instanceof Stop) {
							return error.err;
						}
						throw error;
					}
				}),
			),
		);
	}
	evaluate(node: Node | undefined): Val {
		if (!node) {
			return null;
		}
		switch (node.k) {
			case 'n':
			case 's':
			case 'b':
				return node.v;
			case 'e':
				return errorOf(node.v);
			case 'ref':
				return this.cellsOf(node, this.r, this.c);
			case 'neg':
				return this.lift([this.test(node.x)], a => -toNum(a[0]));
			case 'pct':
				return this.lift([this.test(node.x)], a => toNum(a[0]) / 100);
			case 'one':
				return this.line(this.evaluate(node.x));
			case 'arr':
				return many(node.rows.map(r => r.map(x => this.one(x))));
			case 'op': {
				const op = node.op;
				return this.lift([this.test(node.l), this.test(node.r)], ([left, right]) => binary(op, left, right));
			}
			case 'name':
				return this.nameValue(node.v);
			case 'table': {
				const place = tableArea(this.book, node.v, this.s, this.r, this.c);
				if (!place) {
					throw new Unread();
				}
				return this.book.cells(this.book.sheet(place.s), place.a);
			}
			case 'span': {
				const left = this.evaluate(node.l);
				const right = this.evaluate(node.r);
				if (!isMany(left) || !isMany(right) || !left.at || !right.at || left.at.s !== right.at.s) {
					return left instanceof Err ? left : right instanceof Err ? right : REF;
				}
				return this.area(
					left.at.s,
					Math.min(left.at.r1, right.at.r1),
					Math.min(left.at.c1, right.at.c1),
					Math.max(left.at.r1 + left.rows, right.at.r1 + right.rows) - 1,
					Math.max(left.at.c1 + left.cols, right.at.c1 + right.cols) - 1,
				);
			}
			case 'call':
				return this.call(this.evaluate(node.f), node.args);
			case 'fn':
				return this.functionValue(node.name, node.args);
		}
	}
	private cellsOf(ref: Extract<Node, { k: 'ref' }>, r: number, c: number): Val {
		const area = areaOf(ref, r, c);
		return area ? this.book.cells(ref.sheet === undefined ? this.sheet : this.book.sheet(ref.sheet), area) : REF;
	}
	/** What a word stands for: a value the formula gave it, a name of the book, or a function that is handed on. */
	private nameValue(word: string): Val {
		const name = word.toUpperCase().replace(/^_XL(?:PM|OP|ETA)\./, '');
		const bound = this.let.get(name);
		if (bound !== undefined) {
			return bound;
		}
		const named = this.book.named(word, this.s);
		if (!named) {
			const def = formulaFunctions[name];
			if (!def || def.lazy) {
				throw new Unread();
			}
			return { ...many([[errorOf('#CALC!')]]), fun: args => this.apply(def, args) };
		}
		const { tree } = this.book.templates.of(named.text, 0, 0);
		if (!tree || this.deep > 20) {
			throw new Unread();
		}
		if (tree.k === 'ref') {
			return this.cellsOf(tree, 0, 0);
		}
		this.deep++;
		try {
			return this.evaluate(tree);
		} finally {
			this.deep--;
		}
	}
	private functionValue(name: string, args: (Node | undefined)[]): Val {
		const def = formulaFunctions[name];
		if (!def) {
			return this.call(this.evaluate({ k: 'name', v: name }), args);
		}
		if (args.length < def.min || args.length > def.max) {
			throw new Stop(VALUE);
		}
		if (def.lazy) {
			return def.lazy(args, this);
		}
		const allValues = () => args.map(arg => this.evaluate(arg));
		return def.one
			? this.apply(
					def,
					args.map(arg => this.test(arg)),
				)
			: def.whole
				? this.whole(() => this.apply(def, allValues()))
				: this.apply(def, allValues());
	}
	/** Calls what a formula gave as a function. */
	private call(callee: Val, args: readonly (Node | undefined)[]): Val {
		if (!isMany(callee)) {
			return callee instanceof Err ? callee : VALUE;
		}
		if (!callee.fun) {
			throw new Unread();
		}
		return callee.fun(args.map(a => this.evaluate(a)));
	}
	/** A function with its arguments worked out. */
	private apply(def: (typeof formulaFunctions)[string], args: Val[]): Val {
		if (args.length < def.min || args.length > def.max) {
			return VALUE;
		}
		if (def.one) {
			const one = def.one;
			return this.lift(args, x => one(x, this));
		}
		if (def.whole) {
			return def.whole(args, this);
		}
		if (!def.many) {
			throw new Unread();
		}
		const singles = def.single?.filter(i => i < args.length);
		if (!singles) {
			return def.many(args, this);
		}
		const compute = def.many;
		const wanted = singles.map(i => this.wanted(args[i]));
		const callWith = (singleValues: readonly Val[]) => {
			const allArgs = [...args];
			singles.forEach((i, k) => {
				allArgs[i] = singleValues[k];
			});
			return compute(allArgs, this);
		};
		return wanted.some(isMany)
			? this.lift(wanted, singleValues => {
					const value = callWith(singleValues);
					return isMany(value) ? value.get(0, 0) : value;
				})
			: callWith(wanted);
	}
	kept<T>(values: Many, what: string, make: () => T, after?: number): T | undefined {
		return this.book.keep(values, what, make, after);
	}
	spilled(s: number, r: number, c: number): Val {
		return this.book.spilled(this.book.sheet(s), r, c) ?? REF;
	}
	format(value: One, code: string): string {
		return show(value, code, this.book.y1904).text;
	}
	area(sheetId: number, r1: number, c1: number, r2: number, c2: number): Many {
		if (r1 < 0 || c1 < 0 || r2 >= MAX_ROWS || c2 >= MAX_COLS) {
			throw new Stop(REF);
		}
		return this.book.cells(this.book.sheet(sheetId), { r1, c1, r2, c2 });
	}
	refOf(text: string): Val {
		const { tree } = this.book.templates.of(text, this.r, this.c);
		return tree && (tree.k === 'ref' || tree.k === 'name' || tree.k === 'table') ? this.evaluate(tree) : REF;
	}
	isFormula(sheetId: number, r: number, c: number): string | undefined {
		const formula = this.book.formula(this.book.sheet(sheetId), r, c);
		return formula === undefined ? undefined : `=${forPeople(formula)}`;
	}
	sheetIndex(id: number): number {
		return this.book.sheets.findIndex(sheet => sheet.id === id);
	}
	sheetCount(): number {
		return this.book.sheets.length;
	}
	hidden(sheetId: number, r: number, filtered: boolean): boolean {
		const sheet = this.book.sheet(sheetId);
		const filter = sheet.meta.filter;
		return (
			!!sheet.meta.rowProps.get(sheet.meta.rows.keptAt(r))?.hidden &&
			(!filtered ||
				(!!filter &&
					r > filter.area.r1 &&
					r <= filter.area.r2 &&
					(filter.by.size > 0 || !!filter.tests?.size || !!filter.kept?.size)) ||
				this.book.tables.some(table => table.hasOwnFilter && table.s === sheetId && r > table.area.r1 && r <= table.area.r2))
		);
	}
	isSubtotal(sheetId: number, r: number, c: number): boolean {
		const formula = this.book.formula(this.book.sheet(sheetId), r, c);
		return !!formula && /\b(?:SUBTOTAL|AGGREGATE)\(/i.test(formula);
	}
}
function binary(op: string, a: One, b: One): One {
	if (a instanceof Err) {
		return a;
	}
	if (b instanceof Err) {
		return b;
	}
	switch (op) {
		case '+': {
			const sum = toNum(a) + toNum(b);
			return Math.abs(sum) < 1e-10 && sum !== 0
				? +sum.toPrecision(15) * (Math.abs(sum) < 1e-15 * Math.max(Math.abs(toNum(a)), 1) ? 0 : 1)
				: sum;
		}
		case '-': {
			const left = toNum(a);
			const right = toNum(b);
			const difference = left - right;
			return difference !== 0 && Math.abs(difference) < Math.abs(left) * 1e-15 ? 0 : difference;
		}
		case '*':
			return toNum(a) * toNum(b);
		case '/': {
			const divisor = toNum(b);
			const dividend = toNum(a);
			return divisor === 0 ? errorOf('#DIV/0!') : dividend / divisor;
		}
		case '^':
			return Math.pow(toNum(a), toNum(b));
		case '&':
			return toText(a) + toText(b);
		case '=':
			return compare(a, b) === 0;
		case '<>':
			return compare(a, b) !== 0;
		case '<':
			return compare(a, b) < 0;
		case '>':
			return compare(a, b) > 0;
		case '<=':
			return compare(a, b) <= 0;
		case '>=':
			return compare(a, b) >= 0;
		default:
			return VALUE;
	}
}
