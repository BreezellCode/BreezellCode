import { Attrs } from './xlsx-out';

/** What web pages say about looks, as far as the readers of pages need it. */

const SIZES: Record<string, number> = { pt: 1, px: 0.75, in: 72, cm: 28.35 };
/** A length in points; a number alone is one of pixels. */
export const pointsOf = (length: string | undefined): number | undefined => {
	const match = /^\s*([\d.]+)\s*(pt|px|in|cm)?/.exec(length ?? '');
	return match ? +match[1] * SIZES[match[2] ?? 'px'] : undefined;
};
const NAMED_COLORS: Record<string, string> = {
	red: 'FF0000',
	blue: '0000FF',
	green: '008000',
	yellow: 'FFFF00',
	white: 'FFFFFF',
	black: '000000',
	gray: '808080',
	grey: '808080',
	silver: 'C0C0C0',
	orange: 'FFA500',
	navy: '000080',
	maroon: '800000',
	purple: '800080',
	teal: '008080',
	lime: '00FF00',
	aqua: '00FFFF',
	lightgrey: 'D3D3D3',
	lightgray: 'D3D3D3',
};
export const rgbOf = (cssColor: string | undefined): string | undefined => {
	const text = cssColor?.trim().toLowerCase() ?? '';
	const hex = /#([\da-f]{6}|[\da-f]{3})\b/.exec(text)?.[1];
	const rgbMatch = /rgb\((\d+),\s*(\d+),\s*(\d+)/.exec(text);
	return hex
		? (hex.length === 3 ? hex.replace(/./g, '$&$&') : hex).toUpperCase()
		: rgbMatch
			? rgbMatch
					.slice(1)
					.map(part => (+part & 255).toString(16).padStart(2, '0'))
					.join('')
					.toUpperCase()
			: NAMED_COLORS[text.split(/\s/)[0]];
};
export const styleOf = (css: string): Attrs => {
	const style: Attrs = {};
	for (const match of css.matchAll(/([\w-]+)\s*:\s*((?:"[^"]*"|'[^']*'|[^;"'])*)/g)) {
		style[match[1].toLowerCase()] = match[2].trim();
	}
	return style;
};
/** The page's own styles, by what they are for. */
export function rulesOf(text: string): Map<string, Attrs> {
	const css = new Map<string, Attrs>();
	for (const styleTag of text.matchAll(/<style[^>]*>([^]*?)<\/style>/gi)) {
		for (const rule of styleTag[1].replace(/<!--|-->|\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) {
			for (const selector of rule[1].split(',')) {
				const name = selector.trim().toLowerCase();
				css.set(name, { ...css.get(name), ...styleOf(rule[2]) });
			}
		}
	}
	return css;
}
