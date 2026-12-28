import { numeric, serial } from '../engine/values';
import { Value, XlsxOut } from './xlsx-out';

/** What the tables of pages hold, as a sheet has it. */

/** What a text in a table is: numbers stay numbers when they show again as they are written; long ones and those with a zero in front are names of something. */
export function guessValue(text: string): { v: Value | undefined; format?: string } {
	const trimmed = text.trim();
	if (!trimmed) {
		return { v: undefined };
	}
	const numberMatch = /^-?(?:0|[1-9]\d{0,2}(,\d{3})*|[1-9]\d{0,14})(?:\.(\d{1,10}))?(%)?$/.exec(trimmed);
	const dateMatch = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?: (\d{1,2}):(\d\d)(?::(\d\d))?)?$/.exec(trimmed);
	if (numberMatch && trimmed.length < 18) {
		const number = numeric(trimmed);
		if (number !== undefined) {
			const decimals = numberMatch[2] ? `.${'0'.repeat(numberMatch[2].length)}` : '';
			return {
				v: number,
				format:
					numberMatch[1] || decimals || numberMatch[3]
						? `${numberMatch[1] ? '#,##0' : '0'}${decimals}${numberMatch[3] ?? ''}`
						: undefined,
			};
		}
	}
	/* a sheet has no days before 1900: such a date stays a text */
	if (dateMatch && +dateMatch[1] >= 1900 && +dateMatch[3] <= 12 && +dateMatch[4] <= 31) {
		return {
			v:
				serial(+dateMatch[1], +dateMatch[3], +dateMatch[4]) +
				(+(dateMatch[5] ?? 0) + (+(dateMatch[6] ?? 0) + +(dateMatch[7] ?? 0) / 60) / 60) / 24,
			format: `yyyy${dateMatch[2]}${dateMatch[3].length > 1 ? 'mm' : 'm'}${dateMatch[2]}${dateMatch[4].length > 1 ? 'dd' : 'd'}${dateMatch[5] ? ` hh:mm${dateMatch[7] ? ':ss' : ''}` : ''}`,
		};
	}
	return { v: text };
}
export const storedValue = (workbook: XlsxOut, value: Value | undefined): Value | undefined =>
	typeof value === 'string' ? { text: workbook.textIndex(value) } : value;
/** A column's width in letters, from one in points. */
export const widthInLetters = (points: number): number => +((points * 4) / 3 / 7).toFixed(2);
