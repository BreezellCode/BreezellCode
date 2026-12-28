import { forFile, forPeople } from '../engine/spelling';
import { sheetPrefix } from './tokens';

/** Places and formulas of OpenDocument as Excel writes them. */
const PLACE = /^(?:(\$?(?:'(?:[^']|'')*'|[^.'\s:]+))?\.)?(\$?[A-Z]{1,3}\$?\d+|\$?[A-Z]{1,3}|\$?\d+|#REF!)$/;
/** What a place needs to know of the file: how its sheets are called now, and the number of another file. */
export interface Surroundings {
	titleOf(sheet: string): string;
	has(sheet: string): boolean;
	fileNumber(path: string, sheet: string): number;
}
const NO_SURROUNDINGS: Surroundings = { titleOf: name => name, has: () => false, fileNumber: () => 1 };
/** `$Sheet1.$A$1:.$B$2` as Excel writes it; undefined for what is no place. */
export function placeOf(text: string, around = NO_SURROUNDINGS): string | undefined {
	const foreign = /^'((?:[^']|'')*)'#([^]*)$/.exec(text);
	if (foreign) {
		const file = foreign[1].replace(/''/g, "'");
		return placeOf(foreign[2], { ...around, titleOf: sheet => `[${around.fileNumber(file, sheet)}]${sheet}` });
	}
	const parts = text.match(/(?:'(?:[^']|'')*'|[^':])+/g) ?? [];
	const places = parts.map(part => PLACE.exec(part));
	if (!places.length || places.length > 2 || places.some(place => !place)) {
		return undefined;
	}
	const [first, last] = places as RegExpExecArray[];
	const sheetOf = (place: RegExpExecArray | undefined) =>
		place?.[1]
			?.replace(/^\$/, '')
			.replace(/^'|'$/g, '')
			.replace(/''/g, "'")
			.replace(/^(?!#REF!$)[^]+$/, name => around.titleOf(name));
	const firstSheet = sheetOf(first);
	const lastSheet = sheetOf(last);
	if (first[2] === '#REF!' || last?.[2] === '#REF!' || firstSheet === '#REF!') {
		return '#REF!';
	}
	const prefix =
		firstSheet === undefined
			? ''
			: sheetPrefix(lastSheet !== undefined && lastSheet !== firstSheet ? `${firstSheet}:${lastSheet}` : firstSheet);
	if (!last || (first[2] === last[2] && /[A-Z]\$?\d/.test(first[2]))) {
		return prefix + first[2];
	}
	const rowOf = (place: string) => /\d+$/.exec(place)?.[0];
	const colOf = (place: string) => /^\$?[A-Z]+/.exec(place)?.[0];
	if (rowOf(first[2]) === '1' && rowOf(last[2]) === '1048576') {
		return `${prefix}${colOf(first[2])}:${colOf(last[2])}`;
	}
	if (/^\$?A\$?\d/.test(first[2]) && /^\$?XFD\$?\d/.test(last[2])) {
		return `${prefix}${first[2].replace(/^\$?A/, '')}:${last[2].replace(/^\$?XFD/, '')}`;
	}
	return `${prefix}${first[2]}:${last[2]}`;
}
const RENAMED: Record<string, string> = {
	'LEGACY.NORMSDIST': 'NORMSDIST',
	'LEGACY.NORMSINV': 'NORMSINV',
	'LEGACY.CHIDIST': 'CHIDIST',
	'LEGACY.CHIINV': 'CHIINV',
	'LEGACY.CHITEST': 'CHITEST',
	'LEGACY.FDIST': 'FDIST',
	'LEGACY.FINV': 'FINV',
	ERRORTYPE: 'ERROR.TYPE',
	FORMULA: 'FORMULATEXT',
	SKEWP: 'SKEW.P',
};
/** A formula with its parts named and set apart as Excel does it, without `=`; undefined when there is something in it that Excel has not. */
export function formulaOf(formula: string, around = NO_SURROUNDINGS): string | undefined {
	const source = formula.replace(/^(?:of|oooc|msoxl)?:?=/, '');
	if (formula.startsWith('msoxl:')) {
		return forFile(forPeople(source));
	}
	let result = '';
	let listDepth = 0;
	let position = 0;
	const token = /"(?:[^"]|"")*"|\[(?:'(?:[^']|'')*'|[^\]'])*\]|#[A-Z/0!?]+[!?A]|[A-Z_][\w.]*(?=\()|\w[\w.]*|[^]/iy;
	while (position < source.length) {
		token.lastIndex = position;
		const part = token.exec(source)![0];
		position += part.length;
		if (part[0] === '[' && part.length > 1) {
			const place = placeOf(part.slice(1, -1), around);
			if (place === undefined) {
				return undefined;
			}
			result += place;
		} else if (part === '[' || part === ']') {
			return undefined;
		} else if (part === '{' || part === '}') {
			listDepth += part === '{' ? 1 : -1;
			result += part;
		} else if (part === ';') {
			result += ',';
		} else if (part === '|' && listDepth) {
			result += ';';
		} else if (part === '~') {
			result += ',';
		} else if (part === '!') {
			result += ' ';
		} else if (source[position] === '(' && /^[A-Z_]/i.test(part)) {
			const name = part.replace(/^COM\.MICROSOFT\./i, '');
			if (/^(MULTIPLE\.OPERATIONS|DDE|ORG\.\w+OFFICE\..*)$/i.test(name)) {
				return undefined;
			}
			result += RENAMED[name.toUpperCase()] ?? name;
		} else {
			const dot = part.lastIndexOf('.');
			result +=
				dot > 0 && around.has(part.slice(0, dot)) ? sheetPrefix(around.titleOf(part.slice(0, dot))) + part.slice(dot + 1) : part;
		}
	}
	return forFile(forPeople(result));
}

/** How conditions compare, as xlsx calls it. */
export const SIGNS: Record<string, string> = {
	'>': 'greaterThan',
	'<': 'lessThan',
	'>=': 'greaterThanOrEqual',
	'<=': 'lessThanOrEqual',
	'=': 'equal',
	'!=': 'notEqual',
	'<>': 'notEqual',
};
/** The parts of a call, where a comma or semicolon is not inside something else. */
export function partsOf(text: string): string[] {
	const list = [''];
	let depth = 0;
	for (const [piece] of text.matchAll(/"(?:[^"]|"")*"|\[(?:'(?:[^']|'')*'|[^\]'])*\]|[^]/g)) {
		if (piece === '(' || piece === '{') {
			depth++;
		} else if (piece === ')' || piece === '}') {
			depth--;
		}
		if (!depth && (piece === ',' || piece === ';')) {
			list.push('');
		} else {
			list[list.length - 1] += piece;
		}
	}
	return list.map(part => part.trim());
}
