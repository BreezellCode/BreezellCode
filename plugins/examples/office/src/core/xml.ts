import { Problem } from './problem';
import { unescapeXml } from './escape';

/** An element with its place in the source text, so what is not changed can be copied as it was. */
export interface Xml {
	readonly name: string;
	readonly start: number;
	end: number;
	readonly open: number;
	close: number;
	readonly children: Xml[];
	readonly source: string;
}
/** An element that says nothing, where one is missing. */
export const NO_ELEMENT: Xml = { name: '', start: 0, end: 0, open: 0, close: 0, children: [], source: '' };

/**
 * Reads XML into elements with their places. Text is read from the source when asked for. There are no
 * entities beyond XML's own five and no document types, so a file cannot expand itself or reach anything.
 */
export function parseXml(src: string): Xml {
	const root: Xml = { name: '', start: 0, end: src.length, open: 0, close: src.length, children: [], source: src };
	const stack: Xml[] = [root];
	let at = 0;
	const placeAfter = (mark: string, from: number): number => {
		const found = src.indexOf(mark, from);
		if (found < 0) {
			throw new Problem('damaged');
		}
		return found + mark.length;
	};
	for (;;) {
		const tagStart = src.indexOf('<', at);
		if (tagStart < 0) {
			break;
		}
		const kindChar = src.charCodeAt(tagStart + 1);
		if (kindChar === 33) {
			if (src.startsWith('<!--', tagStart)) {
				at = placeAfter('-->', tagStart + 4);
				continue;
			}
			if (src.startsWith('<![CDATA[', tagStart)) {
				at = placeAfter(']]>', tagStart + 9);
				continue;
			}
			throw new Problem('damaged', 'DOCTYPE');
		}
		if (kindChar === 63) {
			at = placeAfter('?>', tagStart);
			continue;
		}
		if (kindChar === 47) {
			const tagEnd = src.indexOf('>', tagStart);
			if (tagEnd < 0 || stack.length < 2) {
				throw new Problem('damaged');
			}
			const element = stack.pop()!;
			if (src.slice(tagStart + 2, tagEnd).trim() !== element.name) {
				throw new Problem('damaged');
			}
			element.close = tagStart;
			element.end = tagEnd + 1;
			at = tagEnd + 1;
			continue;
		}
		let pos = tagStart + 1;
		while (pos < src.length && !/[\s/>]/.test(src[pos])) {
			pos++;
		}
		const name = src.slice(tagStart + 1, pos);
		for (; pos < src.length; pos++) {
			const char = src.charCodeAt(pos);
			if (char === 62) {
				break;
			}
			if (char === 34 || char === 39) {
				pos = src.indexOf(src[pos], pos + 1);
				if (pos < 0) {
					throw new Problem('damaged');
				}
			}
		}
		if (pos >= src.length || !name) {
			throw new Problem('damaged');
		}
		const isEmpty = src.charCodeAt(pos - 1) === 47;
		const element: Xml = { name, start: tagStart, end: pos + 1, open: pos + 1, close: pos + 1, children: [], source: src };
		stack[stack.length - 1].children.push(element);
		if (!isEmpty) {
			if (stack.length > 2000) {
				throw new Problem('damaged');
			}
			stack.push(element);
		}
		at = pos + 1;
	}
	if (stack.length !== 1) {
		throw new Problem('damaged');
	}
	return root;
}

export const localName = (element: Xml): string => {
	const colon = element.name.indexOf(':');
	return colon < 0 ? element.name : element.name.slice(colon + 1);
};
export const tagOf = (element: Xml): string => element.source.slice(element.start, element.open);
export const rawOf = (element: Xml): string => element.source.slice(element.start, element.end);
export const innerOf = (element: Xml): string => element.source.slice(element.open, element.close);
export const childNamed = (element: Xml | undefined, name: string): Xml | undefined =>
	element?.children.find(child => localName(child) === name);
export const childrenNamed = (element: Xml | undefined, name: string): Xml[] =>
	element ? element.children.filter(child => localName(child) === name) : [];
export function descendantAt(element: Xml | undefined, ...names: string[]): Xml | undefined {
	for (const name of names) {
		element = childNamed(element, name);
	}
	return element;
}
/** An attribute by its name; without a prefix in `name`, one with any prefix is taken when there is none without. */
export function attribute(element: Xml | undefined, name: string): string | undefined {
	if (!element) {
		return undefined;
	}
	const startTag = tagOf(element);
	const match =
		new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(startTag) ??
		(name.includes(':') ? null : new RegExp(`\\s\\w+:${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(startTag));
	return match ? unescapeXml(match[1] ?? match[2]) : undefined;
}
export const numberAttribute = (element: Xml | undefined, name: string): number | undefined => {
	const text = attribute(element, name);
	if (text === undefined) {
		return undefined;
	}
	const number = Number(text);
	return Number.isFinite(number) ? number : undefined;
};
/** On unless it says otherwise, as Office writes switches (`<b/>`, `<b val="0"/>`). */
export const isSwitchedOn = (element: Xml | undefined): boolean =>
	!!element && !/^(0|false|off|none)$/.test(attribute(element, 'val') ?? '1');
export function textOf(element: Xml | undefined): string {
	if (!element) {
		return '';
	}
	let out = '';
	let pos = element.open;
	const addText = (to: number) => {
		let text = element.source.slice(pos, to);
		if (text.includes('<![CDATA[')) {
			text = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
		}
		out += unescapeXml(text.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g, ''));
	};
	for (const child of element.children) {
		addText(child.start);
		out += textOf(child);
		pos = child.end;
	}
	addText(element.close);
	return out;
}
export function* walk(element: Xml): Generator<Xml> {
	for (const child of element.children) {
		yield child;
		yield* walk(child);
	}
}

/** Replacements in a text, put in at once. They may not overlap. */
export class Patch {
	private readonly parts: { from: number; to: number; text: string }[] = [];
	constructor(private readonly source: string) {}
	replace(from: number, to: number, text: string): this {
		this.parts.push({ from, to, text });
		return this;
	}
	get hasChanges(): boolean {
		return this.parts.length > 0;
	}
	apply(): string {
		this.parts.sort((a, b) => a.from - b.from || a.to - b.to);
		let out = '';
		let pos = 0;
		for (const part of this.parts) {
			if (part.from < pos) {
				throw new Error('overlapping patches');
			}
			out += this.source.slice(pos, part.from) + part.text;
			pos = part.to;
		}
		return out + this.source.slice(pos);
	}
}
/** Finds an attribute in a start tag; kept, because a large sheet asks for a few of them millions of times. */
const attributePatterns = new Map<string, RegExp>();
function attributePattern(name: string): RegExp {
	let pattern = attributePatterns.get(name);
	if (!pattern) {
		attributePatterns.set(name, (pattern = new RegExp(`\\s+${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`)));
	}
	return pattern;
}
/** A start tag with attributes set, changed or (undefined) taken away. */
export function withAttrs(startTag: string, set: Record<string, string | number | undefined>): string {
	for (const [name, value] of Object.entries(set)) {
		const existing = startTag.includes(name) ? attributePattern(name).exec(startTag) : null;
		const text =
			value === undefined ? '' : ` ${name}="${String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')}"`;
		if (existing) {
			startTag = startTag.slice(0, existing.index) + text + startTag.slice(existing.index + existing[0].length);
		} else if (text) {
			startTag = startTag.replace(/\s*(\/?>)$/, (_, end) => text + end);
		}
	}
	return startTag;
}
