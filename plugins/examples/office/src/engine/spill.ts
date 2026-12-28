import type { Book } from './book';
import type { Node } from './formula';
import { formulaFunctions } from './functions';

/** Functions that give more than one value whatever they are given. */
const MANY = new Set(
	'FILTER UNIQUE SORT SORTBY SEQUENCE RANDARRAY TRANSPOSE MMULT MINVERSE MUNIT FREQUENCY LINEST LOGEST TREND GROWTH MODE.MULT TAKE DROP CHOOSECOLS CHOOSEROWS VSTACK HSTACK TOCOL TOROW WRAPROWS WRAPCOLS EXPAND TEXTSPLIT MAP SCAN REDUCE BYROW BYCOL MAKEARRAY ANCHORARRAY REGEXEXTRACT TRIMRANGE GROUPBY PIVOTBY'.split(
		' ',
	),
);
/** Functions that Excel takes a range from where one value is meant, unless the formula is marked as one that may fill cells. */
const MARKED = new Set([...MANY, 'LET', 'LAMBDA', 'XLOOKUP', 'SINGLE']);
interface Shape {
	/** It may give more than one value. */ many: boolean;
	/** Somewhere in it a range stands where one value is meant. */ over: boolean;
}
const ONE: Shape = { many: false, over: false };
const joined = (shapes: readonly (Shape | undefined)[]): Shape => ({
	many: shapes.some(shape => shape?.many),
	over: shapes.some(shape => shape?.over),
});

/** Whether a typed formula has to be worked out with whole ranges, and may fill more cells than its own. */
export function spills(book: Book, tree: Node, scope: number): boolean {
	const shapes = new Shapes(book, scope);
	const { many, over } = shapes.of(tree);
	return many || over || shapes.isMarked;
}

const perCell = (shape: Shape): Shape => ({ many: shape.many, over: shape.over || shape.many });
const isZero = (node: Node | undefined): boolean => !node || (node.k === 'n' && node.v === 0);
/** Whether a text in the formula names a range. */
const hasRange = (node: Node | undefined): boolean =>
	node?.k === 's' ? node.v.includes(':') : node?.k === 'op' ? hasRange(node.l) || hasRange(node.r) : false;
/** Whether an argument of a function that chooses is what it chooses by. */
const isCondition = (name: 'IFS' | 'SWITCH' | 'CHOOSE', i: number, count: number): boolean =>
	name === 'IFS' ? i % 2 === 0 : name === 'CHOOSE' ? i === 0 : i === 0 || (i % 2 === 1 && i < count - 1);

/** Finds out what the parts of a formula give. */
class Shapes {
	/** A function that needs the mark was met. */ isMarked = false;
	/** What LET gave names to. */ private readonly declared = new Map<string, Shape>();
	private nameDepth = 0;
	constructor(
		private readonly book: Book,
		private readonly scope: number,
	) {}
	of(node: Node | undefined): Shape {
		if (!node) {
			return ONE;
		}
		switch (node.k) {
			case 'ref':
				return { many: !node.one, over: false };
			case 'arr':
				return { many: node.rows.length > 1 || node.rows[0].length > 1, over: false };
			case 'neg':
			case 'pct':
				return perCell(this.of(node.x));
			case 'op':
				return perCell(joined([this.of(node.l), this.of(node.r)]));
			case 'one':
				return { many: false, over: this.of(node.x).over };
			case 'span':
				return { many: true, over: false };
			case 'table':
				return { many: !/@|#this row/i.test(node.v), over: false };
			case 'name':
				return this.ofName(node.v);
			case 'call':
				return { many: true, over: true };
			case 'fn':
				return this.ofFunction(node.name, node.args);
			default:
				return ONE;
		}
	}

	private ofName(name: string): Shape {
		const declared = this.declared.get(name.toLowerCase().replace(/^_xl[pa-z]*\./, ''));
		if (declared) {
			return declared;
		}
		const named = this.nameDepth < 10 ? this.book.named(name, this.scope) : undefined;
		if (!named) {
			return ONE;
		}
		this.nameDepth++;
		const definition = this.book.templates.of(named.text, 0, 0).tree;
		const shape = definition ? this.of(definition) : ONE;
		this.nameDepth--;
		return shape;
	}
	private ofFunction(name: string, args: readonly (Node | undefined)[]): Shape {
		this.isMarked ||= MARKED.has(name);
		if (name === 'LAMBDA') {
			return ONE;
		}
		if (name === 'LET') {
			return this.ofLet(args);
		}
		const def = formulaFunctions[name];
		if (!def) {
			return { many: true, over: true };
		}
		/* once for each: a part looked at twice on every level costs twice as much with every level */
		const shapes = args.map(arg => this.of(arg));
		const inArgs = joined(shapes);
		if (def.whole) {
			return { many: MANY.has(name), over: false };
		}
		if (MANY.has(name)) {
			return { many: true, over: inArgs.over };
		}
		if (def.one || def.each) {
			return perCell(inArgs);
		}
		const own = ofSpecial(name, args, shapes);
		if (own) {
			return own;
		}
		const singles = def.single
			? joined(def.single.map(i => shapes[i]))
			: def.cases !== undefined
				? joined(shapes.filter((_, i) => i >= def.cases! && (i - def.cases!) % 2 === 0))
				: ONE;
		return { many: singles.many, over: inArgs.over || singles.many };
	}
	private ofLet(args: readonly (Node | undefined)[]): Shape {
		let anyOver = false;
		for (let i = 0; i + 1 < args.length; i += 2) {
			const declaration = args[i];
			const given = this.of(args[i + 1]);
			anyOver ||= given.over;
			if (declaration?.k === 'name') {
				this.declared.set(declaration.v.toLowerCase(), given);
			}
		}
		const body = this.of(args[args.length - 1]);
		return { many: body.many, over: anyOver || body.over };
	}
}

/** Functions that choose or find what they give; undefined for all others. `shapes`: what their arguments give. */
function ofSpecial(name: string, args: readonly (Node | undefined)[], shapes: readonly Shape[]): Shape | undefined {
	const { many, over } = joined(shapes);
	const first = shapes[0] ?? ONE;
	const others = joined(shapes.slice(1));
	switch (name) {
		case 'IF':
			return { many, over: over || first.many };
		case 'IFERROR':
		case 'IFNA':
			return { many, over };
		case 'IFS':
		case 'SWITCH':
		case 'CHOOSE': {
			const conditions = joined(shapes.filter((_, i) => isCondition(name, i, args.length)));
			return { many, over: over || conditions.many };
		}
		case 'ROW':
		case 'COLUMN':
			return perCell({ many, over });
		case 'INDEX': {
			const source = args[0];
			return {
				many:
					others.many ||
					isZero(args[1]) ||
					(args.length > 2 && isZero(args[2])) ||
					(args.length === 2 && source?.k === 'ref' && !source.whole && source.r1 !== source.r2 && source.c1 !== source.c2),
				over: over || others.many,
			};
		}
		case 'XLOOKUP': {
			const returned = args[2];
			return {
				many:
					first.many ||
					(returned?.k === 'ref'
						? (returned.c1 !== returned.c2 && returned.r1 !== returned.r2) ||
							(returned.whole !== undefined && returned.c1 !== returned.c2)
						: returned?.k !== 'table' && returned?.k !== 'name' && !!shapes[2]?.many),
				over: over || first.many,
			};
		}
		case 'OFFSET': {
			const hasSize = (a: Node | undefined) => !!a && !(a.k === 'n' && a.v === 1);
			return {
				many: hasSize(args[3]) || hasSize(args[4]) || (first.many && !args[3] && !args[4]),
				over: over || others.many,
			};
		}
		case 'INDIRECT':
			return { many: hasRange(args[0]), over: over || first.many };
		default:
			return undefined;
	}
}
