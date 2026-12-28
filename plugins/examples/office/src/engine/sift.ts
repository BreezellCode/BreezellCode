import { attribute, childNamed, childrenNamed, localName, numberAttribute, rawOf, Xml } from '../core/xml';
import { escapeAttr } from '../core/zip';
import type { Book } from './book';
import { areaName, parseArea } from './formula';
import { isTrue } from './ooxml';
import type { Filter, Sheet } from './sheet';
import { criterion, detached, Err, general } from './values';

/** A condition of a filtered column: one or two comparisons, or the largest or smallest so many. `v` may hold the signs * and ?. */
export interface Test {
	readonly and?: boolean;
	readonly parts: readonly { readonly op: string; readonly v: string }[];
	readonly top?: { readonly n: number; readonly percent?: boolean; readonly low?: boolean };
}
const SIGN: Record<string, string> = {
	equal: '=',
	notEqual: '<>',
	greaterThan: '>',
	greaterThanOrEqual: '>=',
	lessThan: '<',
	lessThanOrEqual: '<=',
};

function readTest(el: Xml): Test | undefined {
	const custom = childNamed(el, 'customFilters');
	const top = childNamed(el, 'top10');
	if (top) {
		const n = Number(attribute(top, 'val'));
		return n > 0
			? {
					parts: [],
					top: {
						n,
						...(isTrue(top, 'percent') ? { percent: true } : {}),
						...(attribute(top, 'top') !== undefined && !isTrue(top, 'top') ? { low: true } : {}),
					},
				}
			: undefined;
	}
	const parts = childrenNamed(custom, 'customFilter').map(element => ({
		op: attribute(element, 'operator') ?? 'equal',
		v: attribute(element, 'val') ?? '',
	}));
	return parts.length && parts.every(x => SIGN[x.op]) ? { parts, ...(isTrue(custom, 'and') ? { and: true } : {}) } : undefined;
}
/** What a person typed as the file has it: numbers and dates by their value. */
export const plainTest = (book: Book, test: Test): Test => ({
	...test,
	parts: test.parts.map(part => {
		const { v: value } = book.read(part.v.trim());
		return { op: part.op, v: typeof value === 'number' ? general(value) : part.v };
	}),
});
const testXml = (prefix: string, test: Test, at: number | undefined): string =>
	test.top
		? `<${prefix}top10${test.top.low ? ' top="0"' : ''}${test.top.percent ? ' percent="1"' : ''} val="${test.top.n}"${at === undefined ? '' : ` filterVal="${at}"`}/>`
		: `<${prefix}customFilters${test.and ? ' and="1"' : ''}>${test.parts.map(x => `<${prefix}customFilter${x.op === 'equal' ? '' : ` operator="${x.op}"`} val="${escapeAttr(x.v)}"/>`).join('')}</${prefix}customFilters>`;

/** The smallest (or largest) value the top or bottom so many let through. */
function edgeOf(book: Book, sheet: Sheet, filter: Filter, c: number, top: NonNullable<Test['top']>): number | undefined {
	const values: number[] = [];
	for (let r = filter.area.r1 + 1; r <= Math.min(filter.area.r2, sheet.meta.usedR - 1); r++) {
		const value = book.value(sheet, r, c);
		if (typeof value === 'number') {
			values.push(value);
		}
	}
	values.sort((a, b) => (top.low ? a - b : b - a));
	return values[Math.min(values.length, Math.max(1, top.percent ? Math.floor((values.length * Math.min(100, top.n)) / 100) : top.n)) - 1];
}
export function readFilter(element: Xml | undefined, table?: string): Filter | undefined {
	const area = parseArea(attribute(element, 'ref') ?? '');
	if (!element || !area) {
		return undefined;
	}
	const by = new Map<number, string[]>();
	const kept = new Map<number, string>();
	const tests = new Map<number, Test>();
	for (const column of childrenNamed(element, 'filterColumn')) {
		const offset = numberAttribute(column, 'colId') ?? 0;
		const filters = childNamed(column, 'filters');
		const test = filters ? undefined : readTest(column);
		if (test) {
			tests.set(offset, test);
		} else if (filters && filters.children.every(child => localName(child) === 'filter')) {
			by.set(offset, [...filters.children.map(child => attribute(child, 'val') ?? ''), ...(isTrue(filters, 'blank') ? [''] : [])]);
		} else if (column.children.length) {
			kept.set(offset, detached(rawOf(column)));
		}
	}
	return { area, by, tests, kept, ...(table ? { table } : {}) };
}
export function filterXml(book: Book, sheet: Sheet, prefix: string, filter: Filter): string {
	const columns: (readonly [offset: number, xml: string])[] = [];
	const add = (offset: number, conditions: string) =>
		columns.push([offset, `<${prefix}filterColumn colId="${offset}">${conditions}</${prefix}filterColumn>`]);
	for (const [offset, texts] of filter.by) {
		const filters = texts.filter(Boolean).map(text => `<${prefix}filter val="${escapeAttr(text)}"/>`);
		add(offset, `<${prefix}filters${texts.includes('') ? ' blank="1"' : ''}>${filters.join('')}</${prefix}filters>`);
	}
	for (const [offset, test] of filter.tests ?? []) {
		add(offset, testXml(prefix, test, test.top && edgeOf(book, sheet, filter, filter.area.c1 + offset, test.top)));
	}
	for (const [offset, xml] of filter.kept ?? []) {
		columns.push([offset, xml.replace(/\scolId\s*=\s*["'][^"']*["']/, ` colId="${offset}"`)]);
	}
	columns.sort((a, b) => a[0] - b[0]);
	return `<${prefix}autoFilter ref="${areaName(filter.area)}"${columns.length ? `>${columns.map(([, xml]) => xml).join('')}</${prefix}autoFilter>` : '/>'}`;
}
/** Whether a row gets through each filtered column but `not`. */
export function rowFilter(book: Book, sheet: Sheet, filter: Filter, not?: number): (r: number) => boolean {
	const conditions: ((r: number) => boolean)[] = [];
	for (const [offset, texts] of filter.by) {
		if (offset !== not) {
			const c = filter.area.c1 + offset;
			const allowed = new Set(texts.map(x => x.toLowerCase()));
			conditions.push(r => allowed.has(book.shown(sheet, r, c).toLowerCase()));
		}
	}
	for (const [offset, test] of filter.tests ?? []) {
		if (offset === not) {
			continue;
		}
		const c = filter.area.c1 + offset;
		if (test.top) {
			const edge = edgeOf(book, sheet, filter, c, test.top);
			const { low } = test.top;
			conditions.push(r => {
				const value = book.value(sheet, r, c);
				return typeof value === 'number' && edge !== undefined && (low ? value <= edge : value >= edge);
			});
			continue;
		}
		const comparisons = test.parts.map(part => {
			const matches = criterion(SIGN[part.op] + part.v);
			const asText = /^(equal|notEqual)$/.test(part.op) && /[*?]/.test(part.v);
			return (r: number) => {
				const value = book.value(sheet, r, c);
				return !(value instanceof Err) && matches(asText && typeof value === 'number' ? book.shown(sheet, r, c) : value);
			};
		});
		conditions.push(r => (test.and ? comparisons.every(x => x(r)) : comparisons.some(x => x(r))));
	}
	return r => conditions.every(x => x(r));
}
