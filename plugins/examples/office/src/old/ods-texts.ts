import { attribute, localName, textOf, Xml } from '../core/xml';

/** The texts of OpenDocument, where spaces and breaks are elements. */
export const plainText = (element: Xml, from: number, to: number): string =>
	textOf({ name: 'x', start: from, open: from, close: to, end: to, children: [], source: element.source }).replace(/ *[\t\r\n]\s*/g, ' ');
/** What an element inside a text stands for. */
export const markText = (element: Xml): string =>
	element.name === 'text:s'
		? ' '.repeat(+(attribute(element, 'text:c') ?? 1))
		: element.name === 'text:tab'
			? '\t'
			: element.name === 'text:line-break'
				? '\n'
				: element.name === 'office:annotation'
					? ''
					: textIn(element);
/** The text of a paragraph, with its gaps, tabs and line breaks. */
export function textIn(element: Xml): string {
	let text = '';
	let at = element.open;
	for (const child of element.children) {
		text += plainText(element, at, child.start) + markText(child);
		at = child.end;
	}
	return text + plainText(element, at, element.close);
}
const HEADER_FIELDS: Record<string, string> = {
	'page-number': '&P',
	'page-count': '&N',
	'sheet-name': '&A',
	title: '&F',
	'file-name': '&F',
	date: '&D',
	time: '&T',
};
/** A line of a header, with Office's marks for page numbers and the like. */
export function headerLine(element: Xml): string {
	let text = '';
	let at = element.open;
	const plainUntil = (to: number) => plainText(element, at, to).replace(/&/g, '&&');
	for (const child of element.children) {
		text +=
			plainUntil(child.start) +
			(HEADER_FIELDS[localName(child)] ?? (/^(s|tab|line-break)$/.test(localName(child)) ? markText(child) : headerLine(child)));
		at = child.end;
	}
	return text + plainUntil(element.close);
}
