import type { Way } from '../charts/edit';
import { Problem } from '../core/problem';
import type { Book } from '../engine/book';
import type { SheetOp } from '../engine/ops';
import type { Sheet } from '../engine/sheet';
import { show } from '../engine/format';
import { Area, areaName, cellName, colIndex, MAX_COLS, MAX_ROWS } from '../engine/formula';
import { ICON_SETS } from '../engine/icons';
import { choices, NewRule, Rule, Valid } from '../engine/marks';
import { Digest, digests } from '../engine/digest';
import { printAreas, printTitles } from '../engine/page';
import { PAPERS } from '../engine/papers';
import { ends, scale, steps, usual } from '../engine/rule-kinds';
import type { Test } from '../engine/sift';
import type { Look } from '../engine/styles';
import { chartFacts, Thing } from '../engine/things';

export type EditInput = Record<string, unknown>;
/** What an edit needs to understand its places. */
export interface Resolver {
	sheet(edit: EditInput): Pick<Sheet, 'id'>;
	area(value: unknown): Area;
	color(value: unknown): string | null;
}
export const textOf = (value: unknown): string =>
	typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const fail = (what: string): never => {
	throw new Problem('badEdit', what);
};
const columnOf = (value: unknown): number => {
	const letters = textOf(value).toUpperCase();
	return /^[A-Z]{1,3}$/.test(letters) ? colIndex(letters) : fail(`column ${textOf(value)}`);
};

const CHARTS: Record<string, Way> = {
	column: { kind: 'bar' },
	stacked_column: { kind: 'bar', stack: 'stacked' },
	percent_column: { kind: 'bar', stack: 'percent' },
	bar: { kind: 'bar', flat: true },
	stacked_bar: { kind: 'bar', flat: true, stack: 'stacked' },
	percent_bar: { kind: 'bar', flat: true, stack: 'percent' },
	line: { kind: 'line' },
	line_markers: { kind: 'line', marks: true },
	area: { kind: 'area' },
	stacked_area: { kind: 'area', stack: 'stacked' },
	percent_area: { kind: 'area', stack: 'percent' },
	pie: { kind: 'pie' },
	doughnut: { kind: 'doughnut' },
	scatter: { kind: 'scatter', marks: true },
	scatter_lines: { kind: 'scatter', marks: true, lines: true },
	bubble: { kind: 'bubble' },
	radar: { kind: 'radar', marks: true },
};
const COMPARE: Record<string, string> = {
	greater_than: 'greaterThan',
	greater_or_equal: 'greaterThanOrEqual',
	less_than: 'lessThan',
	less_or_equal: 'lessThanOrEqual',
	equal: 'equal',
	not_equal: 'notEqual',
	between: 'between',
	not_between: 'notBetween',
};
const WORDS: Record<string, string> = {
	contains: 'containsText',
	not_contains: 'notContainsText',
	begins_with: 'beginsWith',
	ends_with: 'endsWith',
};
const PLAIN: Record<string, string> = {
	duplicates: 'duplicateValues',
	unique: 'uniqueValues',
	blanks: 'containsBlanks',
	not_blanks: 'notContainsBlanks',
	errors: 'containsErrors',
};
const INPUT: Record<string, string> = {
	list: 'list',
	whole: 'whole',
	decimal: 'decimal',
	date: 'date',
	time: 'time',
	length: 'textLength',
	formula: 'custom',
};
const LEGEND: Record<string, 'r' | 'b' | 't' | 'l' | null> = { right: 'r', bottom: 'b', top: 't', left: 'l', none: null };
const LABELS: Record<string, 'val' | 'pct' | 'cat' | null> = { value: 'val', percent: 'pct', name: 'cat', none: null };
const keyOf = (table: Record<string, unknown>, value: unknown): string =>
	Object.keys(table).find(key => table[key] === value) ?? textOf(value);
const oneOf = <T>(table: Record<string, T>, value: unknown, what: string): T => {
	const key = textOf(value).toLowerCase();
	return key in table ? table[key] : fail(`${what} ${textOf(value)} (one of ${Object.keys(table).join(', ')})`);
};

function makeRule(edit: EditInput, areas: Area[], resolve: Resolver): NewRule {
	const ruleName = textOf(edit.rule).toLowerCase();
	const value = textOf(edit.value);
	const colorOf = (value: unknown) => (value === undefined ? undefined : (resolve.color(value) ?? undefined));
	const look =
		edit.color !== undefined || edit.background !== undefined || edit.bold !== undefined
			? {
					look: {
						...(edit.color !== undefined ? { color: colorOf(edit.color) } : {}),
						...(edit.background !== undefined ? { fill: colorOf(edit.background) } : {}),
						...(edit.bold ? { bold: true } : {}),
					} as Partial<Look>,
				}
			: {};
	const withLook = (kind: string, more: Partial<NewRule>): NewRule => ({ ...usual(kind, areas), ...more, ...look });
	const requiredValue = () => value || fail(`rule ${ruleName} needs value`);
	if (COMPARE[ruleName]) {
		return withLook('cellIs', {
			op: COMPARE[ruleName],
			formulas: /between/.test(ruleName)
				? [requiredValue(), textOf(edit.value2) || fail(`rule ${ruleName} needs value2`)]
				: [requiredValue()],
		});
	}
	if (WORDS[ruleName]) {
		return withLook('text', { type: WORDS[ruleName], text: requiredValue() });
	}
	if (PLAIN[ruleName]) {
		return withLook(PLAIN[ruleName], {});
	}
	switch (ruleName) {
		case 'top':
		case 'bottom':
			return withLook('top10', {
				text: `rank=${Math.min(1000, Math.max(1, Math.floor(Number(edit.value ?? 10)) || 10))};${edit.percent ? 'percent;' : ''}${ruleName === 'bottom' ? 'bottom;' : ''}`,
			});
		case 'above_average':
		case 'below_average':
			return withLook('aboveAverage', ruleName === 'below_average' ? { text: 'below;' } : {});
		case 'date':
			return withLook('timePeriod', { text: requiredValue() });
		case 'formula':
			return withLook('expression', { formulas: [requiredValue()] });
		case 'color_scale': {
			const colors = listOf(edit.colors).map(color => resolve.color(color) ?? '#FFFFFF');
			return { areas, type: 'colorScale', scale: colors.length > 1 ? scale(colors.slice(0, 3)) : usual('colorScale', areas).scale };
		}
		case 'data_bar':
			return { areas, type: 'dataBar', scale: ends(), bar: colorOf(edit.color) ?? '#638EC6', solid: !!edit.solid };
		case 'icons': {
			const iconSet = value || '3TrafficLights1';
			return ICON_SETS.includes(iconSet)
				? { areas, type: 'iconSet', scale: steps(+iconSet[0]), icons: { set: iconSet } }
				: fail(`icons ${iconSet} (one of ${ICON_SETS.join(', ')})`);
		}
	}
	return fail(
		`rule ${textOf(edit.rule)} (one of ${[...Object.keys(COMPARE), ...Object.keys(WORDS), ...Object.keys(PLAIN), 'top', 'bottom', 'above_average', 'below_average', 'date', 'formula', 'color_scale', 'data_bar', 'icons'].join(', ')})`,
	);
}
/** The condition of a filtered column, in the words of the rules. */
export function filterTest(edit: EditInput): Test | undefined {
	if (edit.rule === undefined) {
		return undefined;
	}
	const ruleName = textOf(edit.rule).toLowerCase();
	const value = textOf(edit.value);
	const single = (op: string, value: string): Test => ({ parts: [{ op, v: value }] });
	if (ruleName === 'between') {
		return {
			and: true,
			parts: [
				{ op: 'greaterThanOrEqual', v: value },
				{ op: 'lessThanOrEqual', v: textOf(edit.value2) },
			],
		};
	}
	if (COMPARE[ruleName] && ruleName !== 'not_between') {
		return single(COMPARE[ruleName], value);
	}
	switch (ruleName) {
		case 'contains':
			return single('equal', `*${value}*`);
		case 'not_contains':
			return single('notEqual', `*${value}*`);
		case 'begins_with':
			return single('equal', `${value}*`);
		case 'ends_with':
			return single('equal', `*${value}`);
		case 'top':
		case 'bottom':
			return {
				parts: [],
				top: {
					n: Math.max(1, Math.floor(Number(edit.value ?? 10)) || 10),
					...(ruleName === 'bottom' ? { low: true } : {}),
					...(edit.percent ? { percent: true } : {}),
				},
			};
	}
	return fail(`rule ${ruleName} for a filter`);
}

const anchorsOf = (area: Area) => ({
	from: { r: area.r1, c: area.c1, x: 0, y: 0 },
	to: { r: area.r2 + 1, c: area.c2 + 1, x: 0, y: 0 },
});
const wholeLines = (area: Area): { axis: 'r' | 'c'; from: number; to: number } =>
	area.c1 === 0 && area.c2 === MAX_COLS - 1
		? { axis: 'r', from: area.r1, to: area.r2 }
		: area.r1 === 0 && area.r2 === MAX_ROWS - 1
			? { axis: 'c', from: area.c1, to: area.c2 }
			: fail('range must be whole rows such as 3:8 or whole columns such as C:E');

function chartOp(edit: EditInput, resolve: Resolver): SheetOp {
	const source = textOf(edit.range);
	const sheetEnd = source.lastIndexOf('!');
	const sourceSheet =
		sheetEnd > 0 ? resolve.sheet({ sheet: source.slice(0, sheetEnd).replace(/^'|'$/g, '').replace(/''/g, "'") }).id : undefined;
	const sourceArea = source ? resolve.area(source) : undefined;
	const targetArea = edit.to !== undefined ? resolve.area(edit.to) : undefined;
	const title = (name: string) =>
		edit[name] === undefined
			? {}
			: {
					[name === 'title' ? name : name === 'x_title' ? 'xTitle' : 'yTitle']: edit[name] === null ? null : textOf(edit[name]),
				};
	const limit = (name: string) => (edit[name] === undefined ? {} : { [name]: edit[name] === null ? null : Number(edit[name]) });
	const settings = {
		...(edit.type !== undefined ? { way: oneOf(CHARTS, edit.type, 'type') } : {}),
		...title('title'),
		...title('x_title'),
		...title('y_title'),
		...(edit.legend !== undefined ? { legend: oneOf(LEGEND, edit.legend, 'legend') } : {}),
		...(edit.labels !== undefined ? { labels: oneOf(LABELS, edit.labels, 'labels') } : {}),
		...(edit.gridlines !== undefined ? { grid: !!edit.gridlines } : {}),
		...limit('min'),
		...limit('max'),
		...(edit.colors !== undefined
			? {
					colors: listOf(edit.colors).flatMap((color, index) =>
						color === null ? [] : [{ n: index, color: resolve.color(color)! }],
					),
				}
			: {}),
		...(edit.series !== undefined
			? {
					mix: (listOf(edit.series) as EditInput[]).map(series => ({
						n: Number(series.number) - 1,
						...(series.type !== undefined ? { way: oneOf(CHARTS, series.type, 'type') } : {}),
						...(series.second_axis !== undefined ? { second: !!series.second_axis } : {}),
					})),
				}
			: {}),
	};
	const shared = {
		t: 'chart' as const,
		s: resolve.sheet(edit).id,
		set: settings,
		area: sourceArea,
		of: sourceSheet,
		...(edit.by_rows !== undefined ? { rows: !!edit.by_rows } : {}),
	};
	if (edit.id !== undefined) {
		const op: SheetOp = { ...shared, id: Number(edit.id) };
		return targetArea
			? { t: 'many', ops: [op, { t: 'thing', do: 'move', s: shared.s, id: Number(edit.id), ...anchorsOf(targetArea) }] }
			: op;
	}
	if (!sourceArea) {
		return fail('chart needs range');
	}
	const chartArea =
		targetArea && (targetArea.r2 > targetArea.r1 || targetArea.c2 > targetArea.c1)
			? targetArea
			: {
					r1: targetArea?.r1 ?? sourceArea.r1,
					c1: targetArea?.c1 ?? (sourceSheet === undefined || sourceSheet === shared.s ? sourceArea.c2 + 2 : 1),
					r2: (targetArea?.r1 ?? sourceArea.r1) + 14,
					c2: (targetArea?.c1 ?? sourceArea.c2 + 2) + 6,
				};
	return { ...shared, ...anchorsOf(chartArea) };
}
function validationOp(edit: EditInput, resolve: Resolver): SheetOp {
	const areas = [resolve.area(edit.range)];
	const allowed = textOf(edit.allow).toLowerCase();
	if (allowed === 'any') {
		return { t: 'valid', s: resolve.sheet(edit).id, areas, set: null };
	}
	const type = oneOf(INPUT, allowed, 'allow');
	const message = textOf(edit.message);
	const title = textOf(edit.title);
	const errorText = textOf(edit.error);
	const comparison = type === 'list' || type === 'custom' ? {} : { op: oneOf(COMPARE, edit.rule ?? 'between', 'rule') };
	const firstValue =
		type === 'list'
			? Array.isArray(edit.values)
				? edit.values.map(textOf).join(',')
				: textOf(edit.value ?? edit.values).replace(/^(?!=)/, '=')
			: textOf(edit.value);
	if (!firstValue || firstValue === '=') {
		return fail('validation needs value, or values for a list');
	}
	return {
		t: 'valid',
		s: resolve.sheet(edit).id,
		areas,
		set: {
			type,
			...comparison,
			a: firstValue,
			...(edit.value2 !== undefined ? { b: textOf(edit.value2) } : {}),
			blank: true,
			stop: { style: edit.strict === false ? 'warning' : 'stop', ...(errorText ? { text: errorText } : {}) },
			...(message || title ? { tip: { ...(title ? { title } : {}), text: message } } : {}),
		},
	};
}
function tableOp(book: Book, edit: EditInput, resolve: Resolver): SheetOp {
	const name = textOf(edit.name);
	const existing = book.tables.find(table => table.name.toLowerCase() === name.toLowerCase());
	const style =
		edit.style !== undefined
			? {
					style: {
						name: /^(light|medium|dark)\s*\d+$/i.test(textOf(edit.style))
							? `TableStyle${textOf(edit.style)
									.replace(/\s/g, '')
									.replace(/^./, letter => letter.toUpperCase())}`
							: textOf(edit.style),
					},
				}
			: {};
	const totalRow = edit.total_row !== undefined ? { foot: !!edit.total_row, total: 'Total' } : {};
	if (existing) {
		return {
			t: 'table',
			do: 'set',
			name: existing.name,
			...style,
			...totalRow,
			...(edit.new_name !== undefined ? { as: textOf(edit.new_name) } : {}),
			...(edit.range !== undefined ? { area: resolve.area(edit.range) } : {}),
		};
	}
	let number = 1;
	while (
		book.tables.some(table => table.name.toLowerCase() === `table${number}`) ||
		book.names.some(name => name.name.toLowerCase() === `table${number}`)
	) {
		number++;
	}
	const addTable: SheetOp = {
		t: 'table',
		do: 'add',
		s: resolve.sheet(edit).id,
		area: resolve.area(edit.range),
		head: edit.header !== false,
		...style,
		words: { column: 'Column', table: 'Table' },
	};
	return name || edit.total_row
		? {
				t: 'many',
				ops: [addTable, { t: 'table', do: 'set', name: `Table${number}`, ...(name ? { as: name } : {}), ...totalRow }],
			}
		: addTable;
}
function groupOp(book: Book, act: string, edit: EditInput, resolve: Resolver): SheetOp {
	const lines = wholeLines(resolve.area(edit.range));
	const groupSheet = resolve.sheet(edit).id;
	const groupOp: SheetOp = { t: 'group', s: groupSheet, ...lines, by: act === 'group' ? 1 : -1 };
	return edit.collapsed && act === 'group'
		? {
				t: 'many',
				ops: [
					groupOp,
					{
						t: 'fold',
						s: groupSheet,
						axis: lines.axis,
						at: book.sheets.find(sheet => sheet.id === groupSheet)?.meta.above ? lines.from - 1 : lines.to + 1,
						open: false,
					},
				],
			}
		: groupOp;
}
function pageOp(edit: EditInput, resolve: Resolver): SheetOp {
	const paper =
		edit.paper === undefined
			? undefined
			: Number(
					Object.keys(PAPERS).find(code => PAPERS[+code][0].toLowerCase() === textOf(edit.paper).toLowerCase()) ??
						fail(
							`paper ${textOf(edit.paper)} (one of ${Object.values(PAPERS)
								.map(paper => paper[0])
								.join(', ')})`,
						),
				);
	const breaksAt = (value: unknown, axis: 'r' | 'c') =>
		listOf(value).map(position => (axis === 'r' ? Number(position) - 1 : columnOf(position)));
	const setsTitles = edit.repeat_rows !== undefined || edit.repeat_columns !== undefined;
	const titleRows = edit.repeat_rows ? wholeLines(resolve.area(edit.repeat_rows)) : undefined;
	const titleCols = edit.repeat_columns ? wholeLines(resolve.area(edit.repeat_columns)) : undefined;
	const headerCode = (value: unknown) => (value === null ? null : /&[LCR]/.test(textOf(value)) ? textOf(value) : `&C${textOf(value)}`);
	return {
		t: 'page',
		s: resolve.sheet(edit).id,
		set: {
			...(paper ? { paper } : {}),
			...(edit.landscape !== undefined ? { wide: !!edit.landscape } : {}),
			...(edit.fit_width !== undefined || edit.fit_height !== undefined
				? { fit: { w: Number(edit.fit_width) || 0, h: Number(edit.fit_height) || 0 } }
				: {}),
			...(edit.scale !== undefined ? { scale: Math.min(400, Math.max(10, Number(edit.scale) || 100)), fit: null } : {}),
			...(edit.header_text !== undefined ? { header: headerCode(edit.header_text) } : {}),
			...(edit.footer_text !== undefined ? { footer: headerCode(edit.footer_text) } : {}),
			...(edit.gridlines !== undefined ? { lines: !!edit.gridlines } : {}),
			...(edit.break_rows !== undefined ? { rows: breaksAt(edit.break_rows, 'r') } : {}),
			...(edit.break_columns !== undefined ? { cols: breaksAt(edit.break_columns, 'c') } : {}),
		},
		...(edit.print_area !== undefined
			? { area: edit.print_area === null ? null : textOf(edit.print_area).split(',').map(resolve.area) }
			: {}),
		...(setsTitles
			? {
					titles:
						titleRows || titleCols
							? {
									...(titleRows ? { rows: [titleRows.from, titleRows.to] as const } : {}),
									...(titleCols ? { cols: [titleCols.from, titleCols.to] as const } : {}),
								}
							: null,
				}
			: {}),
	};
}
function summaryOp(edit: EditInput, resolve: Resolver): SheetOp {
	const from = resolve.sheet(edit).id;
	const targetSheet = edit.to_sheet !== undefined ? resolve.sheet({ sheet: edit.to_sheet }).id : from;
	const target = resolve.area(edit.to);
	const fields = (value: unknown) => listOf(value).map(columnOf);
	const values = (listOf(edit.values) as EditInput[]).map(value => {
		const statistic = textOf(value.by ?? 'sum').toLowerCase();
		return {
			c: columnOf(value.column),
			f: (/^(sum|count|average|min|max)$/.test(statistic) ? statistic : fail(`by ${statistic}`)) as Digest['vals'][number]['f'],
		};
	});
	if (!values.length) {
		return fail('summary needs values, such as [{"column":"D","by":"sum"}]');
	}
	return {
		t: 'digest',
		s: targetSheet,
		r: target.r1,
		c: target.c1,
		set: {
			from,
			area: resolve.area(edit.range),
			rows: fields(edit.row_fields),
			cols: fields(edit.column_fields),
			vals: values,
			words: {
				total: 'Total',
				by: { sum: 'Sum of {0}', count: 'Count of {0}', average: 'Average of {0}', min: 'Min of {0}', max: 'Max of {0}' },
			},
		},
	};
}
function refreshSummaryOp(book: Book, edit: EditInput, resolve: Resolver): SheetOp {
	const summarySheet = resolve.sheet(edit).id;
	const sheet = book.sheets.find(candidate => candidate.id === summarySheet);
	const area = edit.range !== undefined ? resolve.area(edit.range) : undefined;
	const found =
		sheet &&
		digests(book, sheet).filter(
			digest =>
				!area || (digest.area.r1 <= area.r2 && digest.area.r2 >= area.r1 && digest.area.c1 <= area.c2 && digest.area.c2 >= area.c1),
		);
	return found?.length
		? { t: 'many', ops: found.map(digest => ({ t: 'digest', s: summarySheet, id: digest.id })) }
		: fail('no summary there');
}
function dedupeOp(edit: EditInput, resolve: Resolver): SheetOp {
	const area = resolve.area(edit.range);
	const columns = (listOf(edit.by) as EditInput[]).map(key => columnOf(key.column ?? key));
	return {
		t: 'dedupe',
		s: resolve.sheet(edit).id,
		area,
		head: edit.header !== false,
		cols: columns.length ? columns : Array.from({ length: Math.min(area.c2 - area.c1 + 1, 1000) }, (_col, index) => area.c1 + index),
	};
}
function transposeOp(edit: EditInput, resolve: Resolver): SheetOp {
	const from = resolve.sheet(edit).id;
	const target = resolve.area(edit.to);
	return {
		t: 'flip',
		from,
		area: resolve.area(edit.from ?? edit.range),
		s: edit.to_sheet !== undefined ? resolve.sheet({ sheet: edit.to_sheet }).id : from,
		r: target.r1,
		c: target.c1,
	};
}

/** Edits of what lies on a sheet or belongs to it; undefined: no such action. */
export function agentOp(book: Book, act: string, edit: EditInput, resolve: Resolver): SheetOp | undefined {
	const sheetId = () => resolve.sheet(edit).id;
	const objectId = () => Number(edit.id);
	switch (act) {
		case 'chart':
			return chartOp(edit, resolve);
		case 'move_object':
			return { t: 'thing', do: 'move', s: sheetId(), id: objectId(), ...anchorsOf(resolve.area(edit.to)) };
		case 'delete_object':
			return { t: 'thing', do: 'remove', s: sheetId(), id: objectId() };
		case 'rule':
			return { t: 'rule', s: sheetId(), do: 'add', rule: makeRule(edit, [resolve.area(edit.range)], resolve) };
		case 'clear_rules':
			return { t: 'rule', s: sheetId(), do: 'clear', ...(edit.range !== undefined ? { areas: [resolve.area(edit.range)] } : {}) };
		case 'validation':
			return validationOp(edit, resolve);
		case 'note': {
			const area = resolve.area(edit.range);
			return { t: 'note', s: sheetId(), r: area.r1, c: area.c1, text: edit.text === null ? null : textOf(edit.text) };
		}
		case 'link':
			return {
				t: 'link',
				s: sheetId(),
				area: resolve.area(edit.range),
				to: edit.url === null ? null : textOf(edit.url) || fail('link needs url'),
				...(edit.text !== undefined ? { text: textOf(edit.text) } : {}),
			};
		case 'name':
			return edit.refers_to === null
				? { t: 'name', do: 'remove', name: textOf(edit.name) }
				: { t: 'name', do: 'set', name: textOf(edit.name), text: textOf(edit.refers_to), was: textOf(edit.name) };
		case 'table':
			return tableOp(book, edit, resolve);
		case 'delete_table':
			return { t: 'table', do: 'remove', name: textOf(edit.name) };
		case 'group':
		case 'ungroup':
			return groupOp(book, act, edit, resolve);
		case 'page':
			return pageOp(edit, resolve);
		case 'summary':
			return summaryOp(edit, resolve);
		case 'refresh_summary':
			return refreshSummaryOp(book, edit, resolve);
		case 'tab_color':
			return { t: 'tab', s: sheetId(), color: resolve.color(edit.color ?? null) };
		case 'hide_sheet':
		case 'show_sheet':
			return { t: 'sheet', do: act === 'hide_sheet' ? 'hide' : 'show', s: sheetId() };
		case 'move_sheet':
			return { t: 'sheet', do: 'move', s: sheetId(), at: Math.max(0, Number(edit.at) - 1 || 0) };
		case 'remove_duplicates':
			return dedupeOp(edit, resolve);
		case 'split_text':
			return { t: 'split', s: sheetId(), area: resolve.area(edit.range), by: textOf(edit.delimiter) || ',', quote: true };
		case 'transpose':
			return transposeOp(edit, resolve);
	}
	return undefined;
}

// --- what the agent is told of them ---
const shortList = <T>(items: readonly T[], describe: (item: T) => string, max = 20): string =>
	`${items.slice(0, max).map(describe).join('; ')}${items.length > max ? `; and ${items.length - max} more` : ''}`;
const areaNames = (areas: readonly Area[]) => areas.map(areaName).join(' ');
function ruleSaid(rule: Rule): string {
	const ruleText = rule.text ?? '';
	const condition =
		rule.type === 'cellIs'
			? `${keyOf(COMPARE, rule.op)} ${rule.formulas.join(' and ')}`
			: Object.values(WORDS).includes(rule.type)
				? `${keyOf(WORDS, rule.type)} "${ruleText}"`
				: Object.values(PLAIN).includes(rule.type)
					? keyOf(PLAIN, rule.type)
					: ((
							{
								top10: `${ruleText.includes('bottom;') ? 'bottom' : 'top'} ${/rank=(\d+)/.exec(ruleText)?.[1] ?? 10}${ruleText.includes('percent;') ? ' percent' : ''}`,
								aboveAverage: ruleText.includes('below;') ? 'below_average' : 'above_average',
								timePeriod: `date ${ruleText}`,
								expression: `formula =${rule.formulas[0] ?? ''}`,
								colorScale: 'color_scale',
								dataBar: 'data_bar',
								iconSet: `icons ${rule.icons?.set ?? ''}`,
							} as Record<string, string>
						)[rule.type] ?? rule.type);
	return `${areaNames(rule.areas)} ${condition}`;
}
function validSaid(book: Book, sheet: Sheet, check: Valid): string {
	return `${areaNames(check.areas)} ${check.type === 'list' ? `list ${check.a?.startsWith('"') ? choices(book, sheet, check, check.from.r, check.from.c).join(', ') : `=${check.a ?? ''}`}` : check.type === 'custom' ? `formula =${check.a ?? ''}` : `${keyOf(INPUT, check.type)} ${keyOf(COMPARE, check.op ?? 'between')} ${[check.a, check.b].flatMap(value => (value === undefined ? [] : [check.type === 'date' && /^\d+$/.test(value) ? show(Number(value), 'yyyy-mm-dd').text : value])).join(' and ')}`}`;
}
function thingSaid(book: Book, sheet: Sheet, thing: Thing): string {
	const place = thing.to
		? `${cellName(thing.from.r, thing.from.c)}:${cellName(Math.max(thing.from.r, thing.to.r - (thing.to.y ? 0 : 1)), Math.max(thing.from.c, thing.to.c - (thing.to.x ? 0 : 1)))}`
		: cellName(thing.from.r, thing.from.c);
	if (thing.kind !== 'chart') {
		return `${thing.kind === 'picture' ? 'picture' : 'object'} ${thing.id}${thing.title ? ` "${thing.title}"` : ''} at ${place}`;
	}
	if (!thing.xml) {
		return `chart ${thing.id} at ${place} (kept as it is, of a kind that cannot be changed here)`;
	}
	const facts = chartFacts(book, sheet, thing);
	const { way } = facts;
	const kind =
		Object.keys(CHARTS).find(name => {
			const candidate = CHARTS[name];
			return (
				candidate.kind === way.kind &&
				!!candidate.flat === !!way.flat &&
				candidate.stack === way.stack &&
				((way.kind !== 'line' && way.kind !== 'scatter') ||
					(!!candidate.marks === !!way.marks && !!candidate.lines === !!way.lines))
			);
		}) ??
		keyOf(
			CHARTS,
			Object.values(CHARTS).find(candidate => candidate.kind === way.kind),
		);
	return `chart ${thing.id} ${kind}${facts.title ? ` "${facts.title}"` : ''} at ${place}${facts.area ? `, data ${facts.area}` : ''}, series ${shortList(facts.series, series => series.name || '(no name)', 8)}`;
}
/** The lines of a sheet's overview about what lies on it and belongs to it. */
export function sheetFacts(book: Book, sheet: Sheet): string[] {
	const meta = sheet.meta;
	const lines: string[] = [];
	const add = (title: string, items: readonly unknown[], describe: () => string) => {
		if (items.length) {
			lines.push(`  ${title}: ${describe()}`);
		}
	};
	const notes = [...meta.notes].map(([key, note]) => {
		const [row, col] = key.split(',').map(Number);
		return `${cellName(row, col)} "${note.text.replace(/\s+/g, ' ').slice(0, 120)}"`;
	});
	add('objects', meta.things, () => shortList(meta.things, thing => thingSaid(book, sheet, thing)));
	add('conditional formats', meta.rules, () => shortList(meta.rules, ruleSaid));
	add('input checks', meta.valid, () => shortList(meta.valid, check => validSaid(book, sheet, check)));
	add('notes', notes, () => shortList(notes, note => note));
	add('links', meta.links, () => shortList(meta.links, link => `${areaName(link.area)} to ${link.to}`));
	const summaries = digests(book, sheet);
	add('summaries', summaries, () =>
		shortList(summaries, summary => `${areaName(summary.area)} of ${book.sheetName(summary.set.from)}!${areaName(summary.set.area)}`),
	);
	const page = meta.page;
	const printed = printAreas(book, sheet);
	const titles = printTitles(book, sheet);
	const settings = [
		page?.wide && 'landscape',
		page?.fit && `fit to ${page.fit.w || 'any'} pages wide and ${page.fit.h || 'any'} tall`,
		printed?.length && `print area ${areaNames(printed)}`,
		titles?.rows && `repeats rows ${titles.rows[0] + 1}:${titles.rows[1] + 1}`,
		page?.header && `header ${page.header}`,
		page?.footer && `footer ${page.footer}`,
	].filter(Boolean);
	add('page', settings, () => settings.join(', '));
	if (meta.guard) {
		lines.push(`  protected${meta.guard.pass ? ' with a password' : ''}`);
	}
	return lines;
}
