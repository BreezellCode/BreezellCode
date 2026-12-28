import { rgbOf } from './css';
import { XmlAttributes, Props } from './docx-props';

/** How letters look; sizes in points. */
export interface Look {
	font?: string;
	eastFont?: string;
	size: number;
	isBold?: boolean;
	isItalic?: boolean;
	isUnderlined?: boolean;
	isStruck?: boolean;
	raised?: string;
	color?: string;
	background?: string;
	isPreformatted?: boolean;
}
/** How paragraphs lie, in points. */
export interface ParagraphLook {
	align?: string;
	left: number;
	right: number;
	first?: number;
	before?: number;
	after?: number;
	lineHeight?: XmlAttributes;
	background?: string;
	style?: string;
	list?: { num: number; level: number };
	startsPage?: boolean;
	bottomLine?: XmlAttributes;
}
const UNIT_POINTS: Record<string, number> = { pt: 1, px: 0.75, in: 72, cm: 28.35, mm: 2.835, pc: 12 };
/** The sizes that `<font size>` counts, in points. */
export const FONT_SIZES = [7.5, 10, 12, 13.5, 18, 24, 36];
export const HEADING_SIZES = [24, 18, 14, 12, 10, 7.5];
const EAST_ASIAN_FONTS =
	/[^\0-\x7f]|sim(sun|hei)|ming|yahei|jhenghei|kaiti|biaukai|fangsong|heiti|songti|gothic|mincho|meiryo|batang|gulim|dotum|malgun/i;
export const LINK_STYLE: XmlAttributes = { color: '#0563C1', 'text-decoration': 'underline' };
/** What tags say without any style. */
export const TAG_STYLES: Record<string, XmlAttributes> = {
	b: { 'font-weight': 'bold' },
	i: { 'font-style': 'italic' },
	u: { 'text-decoration': 'underline' },
	s: { 'text-decoration': 'line-through' },
	sub: { 'vertical-align': 'sub' },
	sup: { 'vertical-align': 'super' },
	code: { 'font-family': 'Courier New' },
	small: { 'font-size': 'smaller' },
	big: { 'font-size': 'larger' },
	mark: { background: 'yellow' },
};
for (const [model, names] of Object.entries({ b: 'strong', i: 'em cite dfn var', u: 'ins', s: 'strike del', code: 'tt kbd samp' })) {
	for (const name of names.split(' ')) {
		TAG_STYLES[name] = TAG_STYLES[model];
	}
}

export const twips = (points: number): number => Math.round(points * 20);
/** A length in points; a number alone is one of pixels. */
export const lengthOf = (value: string | number | undefined, em = 12, whole?: number): number | undefined => {
	const match = /^\s*(-?[\d.]+)\s*(pt|px|in|cm|mm|pc|r?em|ex|%)?/i.exec(String(value ?? ''));
	const unit = match?.[2]?.toLowerCase();
	return !match || Number.isNaN(+match[1])
		? undefined
		: +match[1] * (!unit ? 0.75 : unit === '%' ? (whole ?? NaN) / 100 : (UNIT_POINTS[unit] ?? (unit === 'ex' ? em / 2 : em))) ||
				(+match[1] === 0 ? 0 : undefined);
};
/** One side of `margin` or `padding`. */
export const sideLength = (style: XmlAttributes, property: string, index: 0 | 1 | 2 | 3, em: number): number | undefined => {
	const single = style[`${property}-${['top', 'right', 'bottom', 'left'][index]}`];
	const values = String(style[property] ?? '')
		.trim()
		.split(/\s+/);
	return lengthOf(single ?? values[index] ?? values[index === 3 ? 1 : 0] ?? values[0], em);
};
export const borderLine = (value: string | number | undefined): XmlAttributes | undefined => {
	const text = String(value ?? '');
	return !text
		? undefined
		: /none|hidden|^\s*0/.test(text)
			? { val: 'nil' }
			: {
					val: /double/.test(text) ? 'double' : /dashed/.test(text) ? 'dashed' : /dotted/.test(text) ? 'dotted' : 'single',
					sz: Math.max(
						2,
						Math.min(
							48,
							Math.round(
								(lengthOf(/[\d.]+(?:pt|px|cm|mm|in)?/.exec(text.replace(/#\w+|rgb\([^)]*\)/g, ''))?.[0]) ?? 0.75) * 8,
							),
						),
					),
					space: 0,
					color: rgbOf(text.split(/\s+/).find(word => rgbOf(word))) ?? 'auto',
				};
};
/** A new page begins with it. */
export const breaksPage = (style: XmlAttributes): boolean =>
	/always|page/.test(String(style['page-break-before'] ?? style['break-before'] ?? ''));
/** How letters look inside of something that has this style. */
export function changedLook(outer: Look, style: XmlAttributes): Look {
	const look = { ...outer };
	const valueOf = (property: string) => (style[property] === undefined ? undefined : String(style[property]).toLowerCase());
	const shorthand = /(?:^|\s)([\d.]+(?:pt|px|em|%))(?:\/\S+)?\s+(.+)$/i.exec(String(style.font ?? ''));
	const firstFamily = (families: string | number | undefined) =>
		String(families ?? '')
			.split(',')
			.map(name => name.replace(/["']/g, '').trim())
			.find(name => name && !/^(sans-serif|serif|monospace|inherit|initial|cursive|fantasy|system-ui|-.*)$/i.test(name));
	const font = firstFamily(style['font-family'] ?? shorthand?.[2]);
	const eastFont = firstFamily(style['mso-fareast-font-family']);
	const size = valueOf('font-size') ?? shorthand?.[1];
	const weight = valueOf('font-weight') ?? valueOf('font');
	const fontStyle = valueOf('font-style') ?? valueOf('font');
	const decoration = valueOf('text-decoration') ?? valueOf('text-decoration-line');
	const raise = valueOf('vertical-align');
	const background = valueOf('background-color') ?? valueOf('background');
	if (font) {
		look.font = font.slice(0, 60);
		look.eastFont = EAST_ASIAN_FONTS.test(font) ? look.font : outer.eastFont;
	}
	if (eastFont) {
		look.eastFont = eastFont.slice(0, 60);
	}
	if (size) {
		const sizeIndex = ['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large'].indexOf(size);
		const points =
			sizeIndex >= 0
				? FONT_SIZES[sizeIndex]
				: size === 'smaller'
					? outer.size / 1.2
					: size === 'larger'
						? outer.size * 1.2
						: lengthOf(size, outer.size, outer.size);
		if (points) {
			look.size = Math.max(1, Math.min(400, Math.round(points * 2) / 2));
		}
	}
	if (weight) {
		look.isBold = /bold|\b[6-9]00\b/.test(weight) || (!/normal|\b[1-5]00\b/.test(weight) && outer.isBold);
	}
	if (fontStyle) {
		look.isItalic = /italic|oblique/.test(fontStyle) || (!/normal/.test(fontStyle) && outer.isItalic);
	}
	if (decoration) {
		look.isUnderlined = /underline/.test(decoration) || (!/none/.test(decoration) && outer.isUnderlined);
		look.isStruck = /line-through/.test(decoration) || outer.isStruck;
	}
	if (raise === 'super' || raise === 'sub') {
		look.raised = `${raise}script`;
	}
	look.color = rgbOf(valueOf('color')) ?? outer.color;
	if (background) {
		look.background = rgbOf(background);
	}
	if (/^pre/.test(valueOf('white-space') ?? '')) {
		look.isPreformatted = true;
	}
	return look;
}
/** What letters say beyond a style. */
export function letterProps(base: Look, look: Look): Props {
	const result: Props = {};
	const setSwitch = (property: 'isBold' | 'isItalic' | 'isStruck', element: string) => {
		if (!!look[property] !== !!base[property]) {
			result[element] = look[property] ? {} : { val: 0 };
		}
	};
	if (look.font !== base.font || look.eastFont !== base.eastFont) {
		result.rFonts = { ascii: look.font, hAnsi: look.font, eastAsia: look.eastFont, cs: look.font };
	}
	setSwitch('isBold', 'b');
	setSwitch('isItalic', 'i');
	setSwitch('isStruck', 'strike');
	if (look.isUnderlined) {
		result.u = { val: 'single' };
	}
	if (look.color) {
		result.color = { val: look.color };
	}
	if (look.size !== base.size) {
		result.sz = { val: Math.round(look.size * 2) };
		result.szCs = result.sz;
	}
	if (look.background) {
		result.shd = { val: 'clear', color: 'auto', fill: look.background };
	}
	if (look.raised) {
		result.vertAlign = { val: look.raised };
	}
	return result;
}
/** How a block lies in what is around it. `background`: its own, if it has one. */
export function blockLook(
	name: string,
	style: XmlAttributes,
	outerLook: ParagraphLook,
	fontSize: number,
	background: string | undefined,
): ParagraphLook {
	const isHeading = /^h\d$/.test(name);
	const hasMargins = /^(p|h\d|pre|li|div|d[td]|blockquote)$/.test(name);
	const align = /^(left|right|center|justify)$/.exec(name === 'center' ? 'center' : String(style['text-align'] ?? '').toLowerCase())?.[0];
	const lineHeight = String(style['line-height'] ?? '');
	const ratio = /^\s*[\d.]+\s*$/.test(lineHeight) ? +lineHeight : /%\s*$/.test(lineHeight) ? parseFloat(lineHeight) / 100 : 0;
	const exactHeight = !ratio && lengthOf(lineHeight, fontSize);
	const defaultMargin = name === 'p' || isHeading ? fontSize * (isHeading ? 0.7 : 1) : 0;
	const look: ParagraphLook = {
		...outerLook,
		first: lengthOf(style['text-indent'], fontSize) ?? (/^(li|table)$/.test(name) ? undefined : outerLook.first),
		align: align === 'justify' ? 'both' : (align ?? outerLook.align),
		lineHeight:
			ratio > 0.2 && ratio < 10
				? { line: Math.round(ratio * 240), lineRule: 'auto' }
				: exactHeight && exactHeight < 1500
					? {
							line: twips(exactHeight),
							lineRule: /exactly/.test(String(style['mso-line-height-rule'] ?? '')) ? 'exact' : 'atLeast',
						}
					: outerLook.lineHeight,
		background: background ?? outerLook.background,
		startsPage: outerLook.startsPage || breaksPage(style) || undefined,
	};
	if (hasMargins) {
		const [top, right, bottom, left] = ([0, 1, 2, 3] as const).map(index => sideLength(style, 'margin', index, fontSize));
		look.left += Math.max(-72, left ?? (name === 'dd' || name === 'blockquote' ? 30 : 0));
		look.right += Math.max(-72, right ?? 0);
		if (/^(p|h\d|pre|li)$/.test(name)) {
			look.before = Math.max(0, top ?? (isHeading ? fontSize * 0.7 : 0));
			look.after = Math.max(0, bottom ?? defaultMargin);
		}
	}
	return look;
}
export function paragraphProps(look: ParagraphLook): Props {
	const result: Props = {};
	if (look.style) {
		result.pStyle = { val: look.style };
	}
	if (look.startsPage) {
		result.pageBreakBefore = {};
	}
	if (look.list) {
		result['numPr/ilvl'] = { val: look.list.level };
		result['numPr/numId'] = { val: look.list.num };
	} else if (look.left || look.right || look.first) {
		result.ind = {
			left: twips(look.left),
			right: look.right ? twips(look.right) : undefined,
			firstLine: look.first && look.first > 0 ? twips(look.first) : undefined,
			hanging: look.first && look.first < 0 ? twips(-look.first) : undefined,
		};
	}
	result.spacing = { before: twips(look.before ?? 0), after: twips(look.after ?? 0), ...look.lineHeight };
	if (look.align && look.align !== 'left') {
		result.jc = { val: look.align };
	}
	if (look.background) {
		result.shd = { val: 'clear', color: 'auto', fill: look.background };
	}
	if (look.bottomLine) {
		result['pBdr/bottom'] = look.bottomLine;
	}
	return result;
}
