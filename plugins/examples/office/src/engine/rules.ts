import type { Book } from './book';
import { inAreas, Point, Rule } from './marks';
import type { Sheet } from './sheet';
import type { Look } from './styles';
import { compare, Err, One, toBool, toNum } from './values';

export interface Dress {
	look: Partial<Look>;
	/** From where to where of the cell's width, and where nought is when some values are below it. */ bar?: {
		from: number;
		to: number;
		color: string;
		solid?: boolean;
		zero?: number;
	};
	icon?: { set: string; n: number };
	/** The value itself is not shown. */ bare?: boolean;
}
interface Facts {
	nums: number[];
	seen: Map<string, number>;
}
const key = (value: One) =>
	typeof value === 'string' ? `s${value.toLowerCase()}` : `n${String(value instanceof Err ? value.code : value)}`;
const mix = (from: string, to: string, share: number) =>
	'#' +
	[1, 3, 5]
		.map(i =>
			Math.round(parseInt(from.slice(i, i + 2), 16) * (1 - share) + parseInt(to.slice(i, i + 2), 16) * share)
				.toString(16)
				.padStart(2, '0'),
		)
		.join('');

/** Works out what the conditional formats of the sheets do to single cells; what a rule needs of all its cells is kept until the next edit. */
export class Rules {
	private readonly facts = new Map<Rule, Facts>();
	constructor(private readonly book: Book) {}
	reset(): void {
		this.facts.clear();
	}
	private fact(sheet: Sheet, rule: Rule): Facts {
		let facts = this.facts.get(rule);
		if (!facts) {
			facts = { nums: [], seen: new Map() };
			for (const area of rule.areas) {
				this.book.eachKept(sheet, area, (r, c) => {
					const value = this.book.value(sheet, r, c);
					if (value === null) {
						return;
					}
					if (typeof value === 'number') {
						facts!.nums.push(value);
					}
					const valueKey = key(value);
					facts!.seen.set(valueKey, (facts!.seen.get(valueKey) ?? 0) + 1);
				});
			}
			facts.nums.sort((a, b) => a - b);
			this.facts.set(rule, facts);
		}
		return facts;
	}
	private point(sheet: Sheet, rule: Rule, point: Point, r: number, c: number): number | undefined {
		const { nums } = this.fact(sheet, rule);
		const given = Number(point.val);
		const last = nums.length - 1;
		if (last < 0) {
			return undefined;
		}
		switch (point.type) {
			case 'min':
			case 'autoMin':
				return point.type === 'min' ? nums[0] : Math.min(0, nums[0]);
			case 'max':
			case 'autoMax':
				return point.type === 'max' ? nums[last] : Math.max(0, nums[last]);
			case 'percent':
				return nums[0] + ((nums[last] - nums[0]) * given) / 100;
			case 'percentile': {
				const position = (last * given) / 100;
				const below = Math.floor(position);
				return nums[below] + (position - below) * ((nums[below + 1] ?? nums[below]) - nums[below]);
			}
			default: {
				if (Number.isFinite(given)) {
					return given;
				}
				const value = this.book.ask(sheet, point.val, r, c, rule.from);
				return typeof value === 'number' ? value : undefined;
			}
		}
	}
	dress(sheet: Sheet, r: number, c: number): Dress | undefined {
		let dress: Dress | undefined;
		for (const rule of sheet.meta.rules) {
			if (!inAreas(rule.areas, r, c)) {
				continue;
			}
			const value = this.book.value(sheet, r, c);
			if (rule.type === 'colorScale' && rule.scale) {
				if (typeof value !== 'number') {
					continue;
				}
				const points = rule.scale.map(p => this.point(sheet, rule, p, r, c));
				if (points.some(p => p === undefined)) {
					continue;
				}
				let i = 1;
				while (i < points.length - 1 && value > points[i]!) {
					i++;
				}
				const from = points[i - 1]!;
				const to = points[i]!;
				const share = to === from ? 1 : Math.min(1, Math.max(0, (value - from) / (to - from)));
				const fromColor = rule.scale[i - 1].color;
				const toColor = rule.scale[i].color;
				if (fromColor && toColor) {
					dress ??= { look: {} };
					dress.look = { fill: mix(fromColor, toColor, share), ...dress.look };
				}
				continue;
			}
			if (rule.type === 'dataBar' && rule.scale) {
				if (typeof value !== 'number') {
					continue;
				}
				const withZero = (p: Point) => (/^(min|max)$/.test(p.type) ? { ...p, type: p.type === 'min' ? 'autoMin' : 'autoMax' } : p);
				const low = this.point(sheet, rule, withZero(rule.scale[0]), r, c);
				const high = this.point(sheet, rule, withZero(rule.scale[1]), r, c);
				if (low === undefined || high === undefined || high <= low) {
					continue;
				}
				const shareOf = (x: number) => Math.min(1, Math.max(0, (x - low) / (high - low)));
				const zero = low < 0 && high > 0 ? shareOf(0) : undefined;
				const start = zero ?? (high <= 0 ? 1 : 0);
				const end = shareOf(value);
				dress ??= { look: {} };
				dress.bar ??= {
					from: Math.min(start, end),
					to: Math.max(start, end),
					color: value < 0 && zero !== undefined ? '#FF5050' : (rule.bar ?? '#638EC6'),
					...(rule.solid ? { solid: true } : {}),
					...(zero !== undefined ? { zero } : {}),
				};
				continue;
			}
			if (rule.type === 'iconSet' && rule.scale && rule.icons) {
				if (typeof value !== 'number') {
					continue;
				}
				let step = 0;
				rule.scale.forEach((point, i) => {
					const threshold = i ? this.point(sheet, rule, point, r, c) : undefined;
					if (threshold !== undefined && (point.over ? value > threshold : value >= threshold)) {
						step = i;
					}
				});
				dress ??= { look: {} };
				dress.icon ??= { set: rule.icons.set, n: rule.icons.back ? rule.scale.length - 1 - step : step };
				if (rule.icons.bare) {
					dress.bare = true;
				}
				continue;
			}
			if (!rule.look || !this.holds(sheet, rule, value, r, c)) {
				continue;
			}
			dress ??= { look: {} };
			dress.look = { ...rule.look, ...dress.look };
			if (rule.stop) {
				break;
			}
		}
		return dress;
	}
	private holds(sheet: Sheet, rule: Rule, value: One, r: number, c: number): boolean {
		const operand = (i: number) => this.book.ask(sheet, rule.formulas[i] ?? '', r, c, rule.from);
		const text =
			typeof value === 'string'
				? value.toLowerCase()
				: value === null || value instanceof Err
					? ''
					: this.book.shown(sheet, r, c).toLowerCase();
		const ruleText = (rule.text ?? '').toLowerCase();
		try {
			switch (rule.type) {
				case 'expression': {
					const result = operand(0);
					return result !== undefined && !(result instanceof Err) && toBool(result);
				}
				case 'cellIs': {
					if (value instanceof Err) {
						return false;
					}
					const bound = operand(0);
					if (
						bound === undefined ||
						bound instanceof Err ||
						(value === null && rule.op !== 'equal' && rule.op !== 'notEqual' && typeof bound !== 'number')
					) {
						return false;
					}
					const order = compare(value, bound);
					switch (rule.op) {
						case 'equal':
							return order === 0;
						case 'notEqual':
							return order !== 0;
						case 'greaterThan':
							return order > 0;
						case 'lessThan':
							return order < 0;
						case 'greaterThanOrEqual':
							return order >= 0;
						case 'lessThanOrEqual':
							return order <= 0;
						case 'between':
						case 'notBetween': {
							const otherBound = operand(1);
							if (otherBound === undefined || otherBound instanceof Err) {
								return false;
							}
							const low = Math.min(toNum(bound), toNum(otherBound));
							const high = Math.max(toNum(bound), toNum(otherBound));
							const isBetween = typeof value === 'number' && value >= low && value <= high;
							return rule.op === 'between' ? isBetween : !isBetween;
						}
					}
					return false;
				}
				case 'containsText':
					return !!ruleText && text.includes(ruleText);
				case 'notContainsText':
					return !text.includes(ruleText);
				case 'beginsWith':
					return !!ruleText && text.startsWith(ruleText);
				case 'endsWith':
					return !!ruleText && text.endsWith(ruleText);
				case 'containsBlanks':
					return value === null || text.trim() === '';
				case 'notContainsBlanks':
					return value !== null && text.trim() !== '';
				case 'containsErrors':
					return value instanceof Err;
				case 'notContainsErrors':
					return !(value instanceof Err);
				case 'duplicateValues':
					return value !== null && (this.fact(sheet, rule).seen.get(key(value)) ?? 0) > 1;
				case 'uniqueValues':
					return value !== null && this.fact(sheet, rule).seen.get(key(value)) === 1;
				case 'top10': {
					if (typeof value !== 'number') {
						return false;
					}
					const { nums } = this.fact(sheet, rule);
					const fromBottom = ruleText.includes('bottom;');
					const rank = Number(/rank=(\d+)/.exec(ruleText)?.[1] ?? 10);
					const count = Math.max(
						1,
						Math.min(nums.length, ruleText.includes('percent;') ? Math.floor((nums.length * rank) / 100) : rank),
					);
					return fromBottom ? value <= nums[count - 1] : value >= nums[nums.length - count];
				}
				case 'aboveAverage': {
					if (typeof value !== 'number') {
						return false;
					}
					const { nums } = this.fact(sheet, rule);
					const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
					const deviations = Number(/dev=(\d)/.exec(ruleText)?.[1] ?? 0);
					const margin = deviations
						? deviations * Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, nums.length - 1))
						: 0;
					const orEqual = ruleText.includes('equal;');
					return ruleText.includes('below;')
						? value < mean - margin || (orEqual && value === mean)
						: value > mean + margin || (orEqual && value === mean);
				}
				case 'timePeriod': {
					const result = operand(0);
					return result === true;
				}
			}
		} catch {
			/* a rule that cannot be worked out does nothing */
		}
		return false;
	}
}
