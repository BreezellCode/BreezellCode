import { Fragment, Node } from 'prosemirror-model';
import { attribute, parseXml, textOf } from '../core/xml';
import { escapeText } from '../core/escape';

/** A place whose text Word works out: from `from` to `to`, its result from `a` to `b` (all in the paragraph). */
export interface Field {
	code: string;
	from: number;
	to: number;
	a: number;
	b: number;
}
const charTypeOf = (xml: string): string | undefined => /w:fldCharType="(\w+)"/.exec(xml)?.[1];
/** The fields that begin and end in one paragraph, without those inside of them. */
export function fieldsIn(paragraph: Node): Field[] {
	const fields: Field[] = [];
	const open: { code: string; from: number; a: number; in: Field[] }[] = [];
	let simple: { id: number; f: Field } | undefined;
	paragraph.forEach((node, offset) => {
		const end = offset + node.nodeSize;
		const hold = node.marks.find(mark => mark.attrs.kind === 'field');
		if (hold && !open.length) {
			if (simple && simple.id === hold.attrs.id) {
				simple.f.to = simple.f.b = end;
			} else {
				const field = {
					code: attribute(parseXml(`${(hold.attrs.open as string).replace(/\s*\/?>[^]*$/, '')}/>`).children[0], 'instr') ?? '',
					from: offset,
					to: end,
					a: offset,
					b: end,
				};
				simple = { id: hold.attrs.id as number, f: field };
				fields.push(field);
			}
			return;
		}
		if (node.type.name !== 'point') {
			return;
		}
		const xml = node.attrs.xml as string;
		const charType = charTypeOf(xml);
		const innermost = open[open.length - 1];
		if (charType === 'begin') {
			open.push({ code: '', from: offset, a: -1, in: [] });
		} else if (charType === 'separate') {
			if (innermost) {
				innermost.a = end;
			}
		} else if (charType === 'end') {
			const field = open.pop();
			if (field) {
				(open[open.length - 1]?.in ?? fields).push({
					code: field.code.trim(),
					from: field.from,
					to: end,
					a: field.a < 0 ? offset : field.a,
					b: offset,
				});
			}
		} else if (innermost && innermost.a < 0 && /^<w:(del)?instrText/i.test(xml)) {
			innermost.code += textOf(parseXml(xml).children[0]);
		}
	});
	for (const field of open) {
		fields.push(...field.in);
	}
	return fields;
}
/** The first word of what a field does, and the rest. */
export const verb = (code: string): string => /^\s*(\S+)/.exec(code)?.[1].toUpperCase() ?? '';
/** What a field needs to know of its place. */
export interface Here {
	page?: string;
	pages?: string;
	sectionPages?: string;
	title?: string;
	author?: string;
	file?: string;
	now: Date;
	lang: string;
	/** The nearest text in this style. */ styled?: (name: string) => string | undefined;
}
/** A field's text now; undefined for those that are not worked out here. */
export function valueOf(code: string, here: Here): string | undefined {
	switch (verb(code)) {
		case 'PAGE':
			return here.page;
		case 'NUMPAGES':
			return here.pages;
		case 'SECTIONPAGES':
			return here.sectionPages;
		case 'TITLE':
			return here.title;
		case 'AUTHOR':
			return here.author;
		case 'FILENAME':
			return here.file;
		case 'DATE':
		case 'TIME':
			return dated(
				/\\@\s*(?:"([^"]*)"|(\S+))/.exec(code)?.slice(1).find(Boolean) ?? (verb(code) === 'TIME' ? 'HH:mm' : ''),
				here.now,
				here.lang,
			);
		case 'STYLEREF':
			return here.styled?.(/^\s*\S+\s+(?:"([^"]*)"|(\S+))/.exec(code)?.slice(1).find(Boolean) ?? '');
		default:
			return undefined;
	}
}
/** A date by one of Word's patterns (`yyyy/M/d`, `MMMM d, yyyy`); without one as the language writes it. */
export function dated(pattern: string, date: Date, lang: string): string {
	if (!pattern) {
		return date.toLocaleDateString(lang);
	}
	const padded = (value: number, width: number) => String(value).padStart(width, '0');
	const localized = (options: Intl.DateTimeFormatOptions) => date.toLocaleDateString(lang, options);
	return pattern.replace(/'([^']*)'|y{1,4}|M{1,4}|d{1,4}|H{1,2}|h{1,2}|m{1,2}|s{1,2}|am\/pm|AM\/PM/g, (token, quoted) => {
		if (quoted !== undefined) {
			return quoted;
		}
		switch (token) {
			case 'M':
				return String(date.getMonth() + 1);
			case 'MM':
				return padded(date.getMonth() + 1, 2);
			case 'MMM':
				return localized({ month: 'short' });
			case 'MMMM':
				return localized({ month: 'long' });
			case 'd':
				return String(date.getDate());
			case 'dd':
				return padded(date.getDate(), 2);
			case 'ddd':
				return localized({ weekday: 'short' });
			case 'dddd':
				return localized({ weekday: 'long' });
			case 'H':
				return String(date.getHours());
			case 'HH':
				return padded(date.getHours(), 2);
			case 'h':
				return String(date.getHours() % 12 || 12);
			case 'hh':
				return padded(date.getHours() % 12 || 12, 2);
			case 'm':
				return String(date.getMinutes());
			case 'mm':
				return padded(date.getMinutes(), 2);
			case 's':
				return String(date.getSeconds());
			case 'ss':
				return padded(date.getSeconds(), 2);
			default:
				return /^y/.test(token)
					? token.length > 2
						? String(date.getFullYear())
						: padded(date.getFullYear() % 100, 2)
					: date.getHours() < 12
						? 'AM'
						: 'PM';
		}
	});
}
/** The same text with its fields worked out, to be looked at: a header on one page. */
export function resolved(node: Node, valueFor: (code: string) => string | undefined): Node {
	if (node.type.name !== 'para') {
		if (node.isLeaf || node.type.name === 'other') {
			return node;
		}
		const list: Node[] = [];
		let isUnchanged = true;
		node.forEach(child => {
			const done = resolved(child, valueFor);
			isUnchanged = isUnchanged && done === child;
			list.push(done);
		});
		return isUnchanged ? node : node.copy(Fragment.fromArray(list));
	}
	const fields = fieldsIn(node);
	if (!fields.length) {
		return node;
	}
	let content = Fragment.empty;
	let at = 0;
	for (const field of fields) {
		const value = valueFor(field.code);
		if (value === undefined) {
			continue;
		}
		let model: Node | undefined;
		node.nodesBetween(field.from, field.to, child => {
			if (child.isText || (child.attrs.xml && !model)) {
				model ??= child;
			}
			return false;
		});
		node.nodesBetween(field.a, field.b, child => {
			if (child.isText) {
				model = child;
			}
			return false;
		});
		content = content.append(node.content.cut(at, field.from));
		if (value) {
			content = content.append(
				Fragment.from(
					node.type.schema.text(
						value,
						model?.marks.filter(mark => mark.type.name === 'run'),
					),
				),
			);
		}
		at = field.to;
	}
	return at ? node.copy(content.append(node.content.cut(at))) : node;
}
/** A new field with its result, as nodes for a paragraph. */
export function newField(schema: Node['type']['schema'], code: string, result: Node[] | string, marks: Node['marks'] = []): Node[] {
	const point = (xml: string) => schema.nodes.point.create({ xml, whole: false }, null, marks);
	return [
		point('<w:fldChar w:fldCharType="begin"/>'),
		point(`<w:instrText xml:space="preserve"> ${escapeText(code)} </w:instrText>`),
		point('<w:fldChar w:fldCharType="separate"/>'),
		...(typeof result === 'string' ? (result ? [schema.text(result, marks)] : []) : result),
		point('<w:fldChar w:fldCharType="end"/>'),
	];
}
