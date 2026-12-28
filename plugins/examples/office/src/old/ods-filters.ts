import { attribute, childNamed, childrenNamed, localName, walk, Xml } from '../core/xml';
import { areaName } from '../engine/formula';
import type { OdsFile } from './ods-file';
import { SIGNS } from './ods-formulas';
import { sheetPrefix } from './tokens';
import type { SheetOut } from './xlsx-out';

/** An area with a name, and the filter it has. */
export function addFilterRange(file: OdsFile, range: Xml): void {
	const { out } = file;
	const name = attribute(range, 'table:name') ?? '';
	const target = attribute(range, 'target-range-address') ?? '';
	const where = file.place(target);
	const area = file.area(target);
	if (!where || !area) {
		return;
	}
	const sheet = out.sheets.find(candidate => where.startsWith(sheetPrefix(candidate.name)));
	if (name && !/^__Anonymous/.test(name)) {
		out.addName(name, where);
	}
	if (!sheet || attribute(range, 'display-filter-buttons') !== 'true' || sheet.filter) {
		return;
	}
	sheet.filter = areaName(area);
	const filter = childNamed(range, 'filter');
	if (filter) {
		addFilter(file, sheet, filter, area.c1);
	}
}
/** `firstCol`: the column that the filter counts from. */
function addFilter(file: OdsFile, sheet: SheetOut, filter: Xml, firstCol: number): void {
	const elements = [...walk(filter)];
	const conditions = elements.filter(element => localName(element) === 'filter-condition');
	const columnOf = (condition: Xml) => +(attribute(condition, 'field-number') ?? 0);
	// Excel only knows "or" within a column
	if (
		elements.some(element => localName(element) === 'filter-or') &&
		new Set(conditions.map(condition => attribute(condition, 'field-number'))).size > 1
	) {
		file.out.lost.add('details');
		return;
	}
	for (const column of new Set(conditions.map(columnOf))) {
		const own = conditions.filter(condition => columnOf(condition) === column);
		const target = { t: 'filter', s: sheet.id, c: firstCol + column } as const;
		const values = own.flatMap(condition => childrenNamed(condition, 'filter-set-item').map(item => attribute(item, 'value') ?? ''));
		const top = /^(top|bottom) (values|percent)$/.exec(attribute(own[0], 'operator') ?? '');
		const comparisons = own.map(comparisonOf);
		if (values.length) {
			sheet.ops.push({ ...target, keep: values });
		} else if (top) {
			const count = +(attribute(own[0], 'table:value') ?? 10);
			sheet.ops.push({
				...target,
				test: { parts: [], top: { n: count, percent: top[2] === 'percent', low: top[1] === 'bottom' } },
			});
		} else if (comparisons.length > 2 || comparisons.some(comparison => !comparison.op)) {
			file.out.lost.add('details');
		} else {
			sheet.ops.push({ ...target, test: { parts: comparisons, and: !/filter-or/.test(filter.children[0]?.name ?? '') } });
		}
	}
}
/** As Excel writes it, with stars for any letters; without an operator when it has none like it. */
function comparisonOf(condition: Xml): { op: string; v: string } {
	const operator = attribute(condition, 'operator') ?? '';
	const value = attribute(condition, 'table:value') ?? '';
	switch (operator) {
		case 'empty':
			return { op: 'equal', v: '' };
		case '!empty':
			return { op: 'notEqual', v: '' };
		case 'contains':
			return { op: 'equal', v: `*${value}*` };
		case '!contains':
			return { op: 'notEqual', v: `*${value}*` };
		case 'begins-with':
			return { op: 'equal', v: `${value}*` };
		case 'ends-with':
			return { op: 'equal', v: `*${value}` };
		default:
			return { op: SIGNS[operator] ?? '', v: value };
	}
}
