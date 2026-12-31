import { attribute, childNamed, localName, tagOf, textOf, Xml } from '../core/xml';
import { escapeText, Package } from '../core/zip';

// what the parts of a spreadsheet file have in common

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export const RELATIONS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** The content types of its parts begin so. */ export const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';

/** What the names of the file's own elements have before them, with the colon. */
export const prefixOf = (element: Xml): string => /^([\w.-]+:)/.exec(element.name)?.[1] ?? '';
/** What the names of a relation's attributes have before them, when the element says so. */
export const relationsPrefixOf = (element: Xml): string | undefined =>
	/xmlns:(\w+)="http:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/relationships"/.exec(
		tagOf(element),
	)?.[1];
/** Signs that xml cannot hold, as a spreadsheet writes them. */
export const escapeControls = (raw: string): string =>
	raw
		.replace(/_x(?=[0-9A-Fa-f]{4}_)/g, '_x005F_x')
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, c => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);
/** Text Office wrote with `_x000D_` for what XML cannot hold. */
export const unescapeControls = (written: string): string =>
	written.includes('_x') ? written.replace(/_x([0-9A-Fa-f]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16))) : written;
export const cellText = (text: string): string => escapeText(escapeControls(text));
/** The text of an element that has it whole (`t`) or in pieces with looks of their own (`r`). */
function textOfRuns(element: Xml): string {
	let text = '';
	for (const child of element.children) {
		const name = localName(child);
		if (name === 't') {
			text += textOf(child);
		} else if (name === 'r') {
			text += textOf(childNamed(child, 't'));
		}
	}
	return text;
}
export const itemText = (element: Xml): string => unescapeControls(textOfRuns(element));

/** Pixels of a width (in signs) or a height (in points) of the file. */
export const pixelsOf = { col: (w: number): number => Math.trunc(((256 * w + 18) / 256) * 7), row: (pt: number): number => (pt * 96) / 72 };
export const colWidth = (pixels: number): number => Math.trunc((pixels / 7) * 256) / 256;

/** A name for one more part of a kind: `xl/tables/table3.xml`. */
export function freePart(pkg: Package, head: string, tail: string): string {
	let n = 1;
	while (pkg.has(`${head}${n}${tail}`)) {
		n++;
	}
	return `${head}${n}${tail}`;
}
export const isTrue = (element: Xml | undefined, name: string, byDefault = false): boolean => {
	const text = attribute(element, name);
	return text === undefined ? byDefault : /^(1|true)$/.test(text);
};
/** A colour as the files of Excel have it. */
export const colorXml = (prefix: string, color: string, name = 'color') => `<${prefix}${name} rgb="FF${color.slice(1).toUpperCase()}"/>`;
