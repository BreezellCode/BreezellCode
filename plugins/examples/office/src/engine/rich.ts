import { FONT_PARTS, fontChildren } from './xlsx-styles';
import type { ShownRuns } from './letters';
import { cellText, unescapeControls } from './ooxml';
import type { Look, LookPatch, Styles } from './styles';
import { childNamed, innerOf, localName, parseXml, textOf, Xml } from '../core/xml';

/** Some letters of a cell's text that look alike. `font`: the elements that say how, their names without a prefix; undefined where they look as the cell does. */
export interface Run {
	readonly length: number;
	readonly font?: string;
}
export type Runs = readonly Run[];
export const shownRuns = (styles: Styles, runs: Runs): ShownRuns =>
	runs.map(({ length, font }) => (font === undefined ? { length } : { length, look: styles.runLook(font) }));

const withoutPrefix = (xml: string): string => xml.replace(/<(\/?)[\w.-]+:/g, '<$1');
const withPrefix = (xml: string, prefix: string): string => (prefix ? xml.replace(/<(\/?)(?=\w)/g, `<$1${prefix}`) : xml);

/** The looks inside a text (`si`, `is`); undefined when all of it looks as its cell. */
export function runsOf(item: Xml | undefined): Runs | undefined {
	const runs: Run[] = [];
	for (const child of item?.children ?? []) {
		const name = localName(child);
		if (name === 't') {
			runs.push({ length: unescapeControls(textOf(child)).length });
		} else if (name === 'r') {
			const properties = childNamed(child, 'rPr');
			runs.push({
				length: unescapeControls(textOf(childNamed(child, 't'))).length,
				...(properties ? { font: withoutPrefix(innerOf(properties)) } : {}),
			});
		}
	}
	return tidy(runs);
}
/** Without empty ones, and those that look alike as one; undefined when none has a look of its own. */
function tidy(runs: Runs): Runs | undefined {
	const joined: Run[] = [];
	for (const run of runs) {
		const last = joined[joined.length - 1];
		if (last && last.font === run.font) {
			joined[joined.length - 1] = { ...last, length: last.length + run.length };
		} else if (run.length) {
			joined.push(run);
		}
	}
	return joined.some(run => run.font !== undefined) ? joined : undefined;
}
/** The looks after `removed` letters at a place gave way to `added` ones, which look as the first of them did, or as the letter before them. */
export function splicedRuns(runs: Runs, at: number, removed: number, added: number): Runs | undefined {
	const result: Run[] = [];
	const like = removed ? at : Math.max(0, at - 1);
	let isAdded = !added;
	let start = 0;
	for (const run of runs) {
		const end = start + run.length;
		const before = Math.max(0, Math.min(end, at) - start);
		const after = Math.max(0, end - Math.max(start, at + removed));
		result.push({ ...run, length: before });
		if (!isAdded && like < end) {
			isAdded = true;
			result.push({ ...run, length: added });
		}
		result.push({ ...run, length: after });
		start = end;
	}
	return tidy(result);
}
/** The looks of a text after it was typed over: what is the same at both ends keeps its own. */
export function retypedRuns(runs: Runs, before: string, after: string): Runs | undefined {
	const shorter = Math.min(before.length, after.length);
	let head = 0;
	while (head < shorter && before[head] === after[head]) {
		head++;
	}
	let tail = 0;
	while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) {
		tail++;
	}
	return head || tail ? splicedRuns(runs, head, before.length - head - tail, after.length - head - tail) : undefined;
}
/** The looks after the whole cell got another font, size, colour or the like. */
export function dressedRuns(runs: Runs, look: Look, patch: LookPatch): Runs | undefined {
	return FONT_PARTS.some(part => part in patch)
		? tidy(
				runs.map(run =>
					run.font === undefined
						? run
						: { ...run, font: fontChildren('', look, patch, parseXml(`<rPr>${run.font}</rPr>`).children[0], 'rFont') },
				),
			)
		: runs;
}
/** The text with its looks as a cell of the file has it (`is`). */
export function richXml(text: string, runs: Runs, prefix: string): string {
	let at = 0;
	const pieces = runs.map(({ length, font }) => {
		const piece = text.slice(at, (at += length));
		return `<${prefix}r>${font === undefined ? '' : `<${prefix}rPr>${withPrefix(font, prefix)}</${prefix}rPr>`}<${prefix}t xml:space="preserve">${cellText(piece)}</${prefix}t></${prefix}r>`;
	});
	return `<${prefix}is>${pieces.join('')}</${prefix}is>`;
}
