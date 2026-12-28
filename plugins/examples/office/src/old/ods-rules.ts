import { attribute, childrenNamed, localName, Xml } from '../core/xml';
import type { NewRule } from '../engine/marks';
import type { OdsFile } from './ods-file';
import { partsOf, SIGNS } from './ods-formulas';
import type { SheetOut } from './xlsx-out';

type Rule = Omit<NewRule, 'areas'>;
/** A place on a scale of colours, bars or icons. */
interface ScalePoint {
	type: string;
	val: string;
	color?: string;
}
const POINT_TYPES: Record<string, string> = {
	minimum: 'min',
	maximum: 'max',
	'auto-minimum': 'min',
	'auto-maximum': 'max',
	number: 'num',
	percent: 'percent',
	percentile: 'percentile',
	formula: 'formula',
};
const PERIODS: Record<string, string> = {
	yesterday: 'yesterday',
	today: 'today',
	tomorrow: 'tomorrow',
	'last-7-days': 'last7Days',
	'this-week': 'thisWeek',
	'last-week': 'lastWeek',
	'next-week': 'nextWeek',
	'this-month': 'thisMonth',
	'last-month': 'lastMonth',
	'next-month': 'nextMonth',
};

/** Looks that depend on the values of cells. */
export function addRules(file: OdsFile, sheet: SheetOut, root: Xml): void {
	for (const format of childrenNamed(root, 'conditional-format')) {
		const areas = file.areas(attribute(format, 'target-range-address'));
		if (!areas.length) {
			continue;
		}
		for (const element of format.children) {
			const rule = ruleIn(file, element);
			if (rule) {
				sheet.ops.push({ t: 'rule', s: sheet.id, do: 'add', rule: { areas, ...rule } });
			} else if (localName(element) === 'condition') {
				file.out.lost.add('rules');
			}
		}
	}
}
function scalePoints(file: OdsFile, rule: Xml): ScalePoint[] {
	return childrenNamed(rule, localName(rule) === 'color-scale' ? 'color-scale-entry' : 'formatting-entry').map(point => {
		const type = POINT_TYPES[attribute(point, 'calcext:type') ?? ''] ?? 'num';
		const value = attribute(point, 'calcext:value') ?? '0';
		return { type, val: type === 'formula' ? (file.formula(value) ?? '0') : value, color: attribute(point, 'calcext:color') };
	});
}
/** Undefined for a condition that Excel has not, and for an element that is no rule. */
function ruleIn(file: OdsFile, element: Xml): Rule | undefined {
	const points = scalePoints(file, element);
	const scale = points.map(({ type, val }) => ({ type, val }));
	switch (localName(element)) {
		case 'color-scale':
			return {
				type: 'colorScale',
				formulas: [],
				scale: points.map(point => ({ ...point, color: point.color?.toUpperCase() })),
			};
		case 'data-bar':
			return {
				type: 'dataBar',
				formulas: [],
				scale,
				bar: attribute(element, 'positive-color')?.toUpperCase() ?? '#638EC6',
				solid: attribute(element, 'gradient') === 'false',
			};
		case 'icon-set':
			return {
				type: 'iconSet',
				formulas: [],
				scale,
				icons: {
					set: attribute(element, 'icon-set-type') ?? '3TrafficLights1',
					bare: attribute(element, 'show-value') === 'false',
				},
			};
		case 'date-is':
			return {
				type: 'timePeriod',
				formulas: [],
				text: PERIODS[attribute(element, 'calcext:date') ?? ''] ?? 'today',
				look: file.styles.ruleLook(attribute(element, 'calcext:style') ?? ''),
			};
		case 'condition':
			return conditionRule(
				file,
				attribute(element, 'calcext:value') ?? '',
				file.styles.ruleLook(attribute(element, 'apply-style-name') ?? ''),
			);
		default:
			return undefined;
	}
}
function conditionRule(file: OdsFile, value: string, look: NewRule['look']): Rule | undefined {
	const call = /^([\w-]+)(?:\(([^]*)\))?$/.exec(value.trim());
	const comparison = /^(<=|>=|!=|<>|=|<|>)([^]*)$/.exec(value.trim());
	const formulaIn = (text: string) => file.formula(text);
	if (comparison) {
		const operand = formulaIn(comparison[2]);
		return operand === undefined ? undefined : { type: 'cellIs', op: SIGNS[comparison[1]], formulas: [operand], look };
	}
	if (!call) {
		return undefined;
	}
	const args = partsOf(call[2] ?? '');
	const word = (args[0] ?? '').replace(/^"|"$/g, '').replace(/""/g, '"');
	const simpleRule = (type: string, text?: string) => ({ type, formulas: [], text, look });
	switch (call[1]) {
		case 'between':
		case 'not-between': {
			const [first, second] = args.map(formulaIn);
			return first === undefined || second === undefined
				? undefined
				: { type: 'cellIs', op: call[1] === 'between' ? 'between' : 'notBetween', formulas: [first, second], look };
		}
		case 'formula-is': {
			const formula = formulaIn(call[2] ?? '');
			return formula === undefined ? undefined : { type: 'expression', formulas: [formula], look };
		}
		case 'duplicate':
			return simpleRule('duplicateValues');
		case 'unique':
			return simpleRule('uniqueValues');
		case 'top-elements':
			return simpleRule('top10', `rank=${word};`);
		case 'bottom-elements':
			return simpleRule('top10', `rank=${word};bottom;`);
		case 'top-percent':
			return simpleRule('top10', `rank=${word};percent;`);
		case 'bottom-percent':
			return simpleRule('top10', `rank=${word};percent;bottom;`);
		case 'above-average':
			return simpleRule('aboveAverage');
		case 'below-average':
			return simpleRule('aboveAverage', 'below;');
		case 'is-error':
			return simpleRule('containsErrors');
		case 'is-no-error':
			return simpleRule('notContainsErrors');
		case 'begins-with':
			return simpleRule('beginsWith', word);
		case 'ends-with':
			return simpleRule('endsWith', word);
		case 'contains-text':
			return simpleRule('containsText', word);
		case 'not-contains-text':
			return simpleRule('notContainsText', word);
		default:
			return undefined;
	}
}
