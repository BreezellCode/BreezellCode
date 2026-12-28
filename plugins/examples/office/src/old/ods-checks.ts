import { attribute, childNamed, childrenNamed, Xml } from '../core/xml';
import type { Area } from '../engine/formula';
import type { OdsFile } from './ods-file';
import { partsOf, SIGNS } from './ods-formulas';
import { textIn } from './ods-texts';
import type { SheetOut } from './xlsx-out';

/** What a check compares with, as formulas. */
interface Limits {
	operator?: string;
	first?: string;
	second?: string;
}
const VALUE_TYPES: Record<string, string> = { 'whole-number': 'whole', 'decimal-number': 'decimal' };

/** What may be put into the cells of these areas. */
export function addCheck(file: OdsFile, sheet: SheetOut, check: Xml | undefined, areas: Area[]): void {
	if (!check || !areas.length) {
		return;
	}
	const condition = (attribute(check, 'condition') ?? '').replace(/^\w+:/, '');
	const type = typeIn(condition);
	const { operator, first, second } = limitsIn(condition, type, file);
	if (type !== 'none' && first === undefined) {
		file.out.lost.add('checks');
		return;
	}
	const helpMessage = childNamed(check, 'help-message');
	const errorMessage = childNamed(check, 'error-message');
	const help = wordsOf(helpMessage);
	if (type === 'none' && !help.title && !help.text) {
		return;
	}
	const errorStyle = attribute(errorMessage, 'message-type') ?? '';
	const stop = { style: errorStyle === 'warning' || errorStyle === 'information' ? errorStyle : 'stop', ...wordsOf(errorMessage) };
	sheet.ops.push({
		t: 'valid',
		s: sheet.id,
		areas,
		set: {
			type,
			op: operator,
			a: first,
			b: second,
			blank: attribute(check, 'allow-empty-cell') !== 'false',
			bare: attribute(check, 'display-list') === 'none',
			...(isShown(errorMessage) ? { stop } : {}),
			...(isShown(helpMessage) && (help.title || help.text) ? { tip: help } : {}),
		},
	});
}
const isShown = (message: Xml | undefined) => attribute(message, 'table:display') === 'true';
const wordsOf = (message: Xml | undefined) => ({
	title: attribute(message, 'table:title') ?? '',
	text: childrenNamed(message, 'p').map(textIn).join('\n'),
});

function typeIn(condition: string): string {
	const valueType = /cell-content-is-(whole-number|decimal-number|date|time)\(\)/.exec(condition)?.[1];
	if (valueType) {
		return VALUE_TYPES[valueType] ?? valueType;
	}
	return /cell-content-text-length/.test(condition)
		? 'textLength'
		: /is-true-formula/.test(condition)
			? 'custom'
			: /cell-content-is-in-list/.test(condition)
				? 'list'
				: 'none';
}
function limitsIn(condition: string, type: string, file: OdsFile): Limits {
	const formulaIn = (text: string | undefined) => (text === undefined ? undefined : file.formula(text));
	if (type === 'none') {
		return {};
	}
	if (type === 'custom') {
		return { first: formulaIn(argumentsOf(condition, 'is-true-formula')?.[0]) };
	}
	if (type === 'list') {
		const items = argumentsOf(condition, 'cell-content-is-in-list') ?? [];
		return { first: items.length === 1 && items[0][0] !== '"' ? formulaIn(items[0]) : listOf(items) };
	}
	const isNot = /not-between/.test(condition);
	const what = type === 'textLength' ? 'cell-content-text-length' : 'cell-content';
	const bounds = argumentsOf(condition, `${what}-is-${isNot ? 'not-' : ''}between`);
	if (bounds) {
		const [first, second] = bounds.map(formulaIn);
		return { operator: isNot ? 'notBetween' : 'between', first, second };
	}
	const comparison = /(?:cell-content(?:-text-length)?\(\))\s*(<=|>=|!=|<>|=|<|>)\s*([^]*)$/.exec(condition);
	return comparison ? { operator: SIGNS[comparison[1]], first: formulaIn(comparison[2]) } : { operator: 'notEqual', first: '""' };
}
/** Texts to choose from as one text with commas. */
const listOf = (items: string[]): string =>
	`"${items
		.map(item => item.replace(/^"|"$/g, '').replace(/""/g, '"'))
		.join(',')
		.replace(/"/g, '""')}"`;
/** What stands between the brackets of a call in the condition. */
function argumentsOf(condition: string, name: string): string[] | undefined {
	const at = condition.indexOf(`${name}(`);
	if (at < 0) {
		return undefined;
	}
	let depth = 0;
	let end = at + name.length;
	for (const [piece] of condition.slice(end).matchAll(/"(?:[^"]|"")*"|[^]/g)) {
		depth += piece === '(' ? 1 : piece === ')' ? -1 : 0;
		if (!depth) {
			break;
		}
		end += piece.length;
	}
	return partsOf(condition.slice(at + name.length + 1, end));
}
