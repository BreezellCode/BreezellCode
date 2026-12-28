import { escapeAttr, unescapeXml } from '../core/escape';
import { localName, textOf, Xml } from '../core/xml';
import { attributesOf } from './odt-values';

/** Fields that Word has under another name, and what it calls them. */
export const FIELD_CODES: Record<string, string> = {
	'page-number': 'PAGE',
	'page-count': 'NUMPAGES',
	'word-count': 'NUMWORDS',
	'character-count': 'NUMCHARS',
	title: 'TITLE',
	subject: 'SUBJECT',
	'author-name': 'AUTHOR',
	'initial-creator': 'AUTHOR',
	'file-name': 'FILENAME',
};
/** The words between the two ends of a mark for the index. */
export function indexedWords(start: Xml, id: string | undefined): string {
	const following = start.source.slice(start.end, start.end + 2000);
	const index = id ? following.indexOf(`id="${escapeAttr(id)}"`) : -1;
	return index < 0 ? '' : unescapeXml(following.slice(0, following.lastIndexOf('<', index)).replace(/<[^>]*>/g, '')).trim();
}
/** A date's or a time's form in Word's letters. */
export function datePattern(style: Xml | undefined): string {
	let pattern = '';
	for (const element of style?.children ?? []) {
		const attributes = attributesOf(element);
		const isLong = attributes.style === 'long';
		const choose = (shortForm: string, longForm: string) => (isLong ? longForm : shortForm);
		switch (localName(element)) {
			case 'year':
				pattern += choose('yy', 'yyyy');
				break;
			case 'month':
				pattern += attributes.textual === 'true' ? choose('MMM', 'MMMM') : choose('M', 'MM');
				break;
			case 'day':
				pattern += choose('d', 'dd');
				break;
			case 'day-of-week':
				pattern += choose('ddd', 'dddd');
				break;
			case 'hours':
				pattern += choose('h', 'HH');
				break;
			case 'minutes':
				pattern += choose('m', 'mm');
				break;
			case 'seconds':
				pattern += choose('s', 'ss');
				break;
			case 'am-pm':
				pattern += 'AM/PM';
				break;
			case 'text': {
				const literal = textOf(element).replace(/["'\\]/g, '');
				pattern += /\p{L}/u.test(literal) ? `'${literal}'` : literal;
			}
		}
	}
	return pattern;
}
