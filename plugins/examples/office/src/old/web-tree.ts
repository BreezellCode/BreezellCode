import { unescapeXml } from '../core/escape';
import { attributesOf as attributesIn } from './ods-styles';

export interface Tag {
	name: string;
	attributes: Record<string, string>;
	children: (Tag | string)[];
}
const VOID_TAGS = /^(br|hr|img|meta|link|input|col|base|area|wbr|param|source|embed)$/;
export const BLOCK_TAGS =
	/^(p|div|h[1-6]|[uod]l|li|d[td]|table|hr|pre|blockquote|center|address|section|article|header|footer|main|nav|aside|figure|figcaption|form|fieldset|legend|caption|body|html)$/;
/** What ends when something begins, and how far up that goes: a page need not say these ends. */
const IMPLIED_ENDS: [RegExp, RegExp, RegExp][] = [
	[/^li$/, /^li$/, /^[uo]l$/],
	[/^d[td]$/, /^d[td]$/, /^dl$/],
	[/^t[dh]$/, /^t[dh]$/, /^(tr|table)$/],
	[/^tr$/, /^t[rdh]$/, /^table$/],
	[/^t(head|body|foot)$/, /^t([rdh]|head|body|foot)$/, /^table$/],
	[BLOCK_TAGS, /^p$/, /^(t[dh]|li|table|div|blockquote)$/],
];
const ENTITIES: Record<string, string> = {
	nbsp: '\u00a0',
	ensp: '\u2002',
	emsp: '\u2003',
	copy: '\u00a9',
	reg: '\u00ae',
	trade: '\u2122',
	mdash: '\u2014',
	ndash: '\u2013',
	hellip: '\u2026',
	middot: '\u00b7',
	bull: '\u2022',
	ldquo: '\u201c',
	rdquo: '\u201d',
	lsquo: '\u2018',
	rsquo: '\u2019',
	laquo: '\u00ab',
	raquo: '\u00bb',
	times: '\u00d7',
	divide: '\u00f7',
	plusmn: '\u00b1',
	deg: '\u00b0',
	euro: '\u20ac',
	yen: '\u00a5',
	pound: '\u00a3',
	sect: '\u00a7',
	para: '\u00b6',
	permil: '\u2030',
	le: '\u2264',
	ge: '\u2265',
	ne: '\u2260',
	rarr: '\u2192',
	larr: '\u2190',
};
export const unescaped = (text: string): string =>
	unescapeXml(text.replace(/&([a-z]+);/gi, (entity, name: string) => ENTITIES[name] ?? entity));
/** The page as a tree, however it is written. */
export function treeOf(text: string): Tag {
	const root: Tag = { name: '', attributes: {}, children: [] };
	const open = [root];
	const highestOpen = (wanted: RegExp, limit?: RegExp) => {
		let index = -1;
		for (let i = open.length - 1; i > 0 && !limit?.test(open[i].name); i--) {
			if (wanted.test(open[i].name)) {
				index = i;
			}
		}
		return index;
	};
	for (const match of text
		.replace(/<!--[^]*?(?:-->|$)|<(script|style|xml|title)\b[^]*?(?:<\/\1\s*>|$)|<[!?][^>]*>/gi, '')
		.matchAll(/<(\/?)([a-z][\w:]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/gi)) {
		if (match[4] !== undefined) {
			open[open.length - 1].children.push(match[4]);
			continue;
		}
		const name = match[2].toLowerCase();
		if (match[1]) {
			let index = open.length - 1;
			while (
				index > 0 &&
				open[index].name !== name &&
				!(/^t[dh]$/.test(open[index].name) && !/^t(able|r|head|body|foot|d|h)$/.test(name))
			) {
				index--;
			}
			if (index > 0 && open[index].name === name) {
				open.length = index;
			}
			continue;
		}
		for (const [begins, ends, limit] of IMPLIED_ENDS) {
			const index = begins.test(name) ? highestOpen(ends, limit) : -1;
			if (index > 0) {
				open.length = index;
			}
		}
		const tag: Tag = {
			name,
			attributes: attributesIn(
				match[3]
					.replace(/\/$/, '')
					.replace(/\s([\w:-]+)\s*=\s*([^\s"'>]+)/g, ' $1="$2"')
					.replace(/\s([\w:-]+)\s*=/g, (_, name: string) => ` ${name.toLowerCase()}=`),
			),
			children: [],
		};
		open[open.length - 1].children.push(tag);
		if (!VOID_TAGS.test(name) && open.length < 200) {
			open.push(tag);
		}
	}
	return root;
}
export const textOf = (node: Tag | string): string => (typeof node === 'string' ? unescaped(node) : node.children.map(textOf).join(''));
export const contains = (tag: Tag, name: RegExp): boolean =>
	tag.children.some(child => typeof child !== 'string' && (name.test(child.name) || contains(child, name)));
