import { unescapeXml } from '../core/escape';
import { tagOf, Xml } from '../core/xml';
import { XmlAttributes, Props } from './docx-props';

/** Reading the values of OpenDocument text: lengths, shares, colours, lines and numbers. */
export type Attributes = Record<string, string | undefined>;
export const NO_ATTRIBUTES: Attributes = {};
export const SIDES = ['top', 'left', 'bottom', 'right'];
/** All attributes of an element by their names without prefix; the first of two that are called the same counts. */
export const attributesOf = (element: Xml | undefined): Attributes => {
	if (!element) {
		return NO_ATTRIBUTES;
	}
	const attributes: Attributes = {};
	for (const match of tagOf(element).matchAll(/\s(?:[\w.-]+:)?([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
		attributes[match[1]] ??= unescapeXml(match[2] ?? match[3]);
	}
	return attributes;
};
const UNIT_TWIPS: Record<string, number> = { in: 1440, inch: 1440, cm: 1440 / 2.54, mm: 144 / 2.54, pt: 20, pc: 240, px: 15 };
/** A length in twips; undefined for shares and words. */
export const twipsOf = (text: string | undefined): number | undefined => {
	const match = text === undefined ? null : /^\s*([-+]?[\d.]+)\s*([a-z]+)\s*$/.exec(text);
	const twips = match ? +match[1] * (UNIT_TWIPS[match[2]] ?? NaN) : NaN;
	return Number.isFinite(twips) ? Math.max(-1e6, Math.min(1e6, twips)) : undefined;
};
export const shareOf = (text: string | undefined): number | undefined => {
	const match = text === undefined ? null : /^\s*([-+]?[\d.]+)%\s*$/.exec(text);
	return match && Number.isFinite(+match[1]) ? +match[1] / 100 : undefined;
};
export const rounded = (value: number | undefined): number | undefined => (value === undefined ? undefined : Math.round(value));
export const rgbOf = (text: string | undefined): string | undefined => {
	const match = /^#([\da-f]{6})$/i.exec(text ?? '');
	return match?.[1].toUpperCase();
};
export const countOf = (text: string | undefined, fallback: number, most: number): number => {
	const value = Math.trunc(+(text ?? fallback));
	return value >= 0 ? Math.min(value, most) : fallback;
};
export const toggle = (isSet: boolean): XmlAttributes => (isSet ? {} : { val: 0 });
const BORDER_STYLES: Record<string, string> = {
	solid: 'single',
	double: 'double',
	'double-thin': 'double',
	dotted: 'dotted',
	dashed: 'dashed',
	'dash-dot': 'dotDash',
	'dash-dot-dot': 'dotDotDash',
	'fine-dashed': 'dashSmallGap',
	groove: 'threeDEngrave',
	ridge: 'threeDEmboss',
	inset: 'inset',
	outset: 'outset',
};
/** `0.5pt solid #000000` as Word has it; its width in twips comes along. */
export const borderOf = (text: string | undefined, gap?: number): (XmlAttributes & { sz?: number }) | undefined => {
	if (text === undefined) {
		return undefined;
	}
	const [width, kind, color] = text.trim().split(/\s+/);
	const style = BORDER_STYLES[kind];
	if (!style) {
		return { val: 'nil' };
	}
	const twips = twipsOf(width) ?? 10;
	return {
		val: style,
		sz: Math.max(2, Math.min(96, Math.round((twips * 0.4) / (style === 'double' ? 3 : 1)))),
		space: Math.max(0, Math.min(31, Math.round((gap ?? 0) / 20))),
		color: rgbOf(color) ?? 'auto',
	};
};
export const shadingOf = (text: string | undefined): XmlAttributes | undefined =>
	text === undefined ? undefined : { val: 'clear', color: 'auto', fill: rgbOf(text) ?? 'auto' };
/** Two sets of properties, the second one closer to the text; what an element says in several attributes is put together. */
export const merged = (outer: Props, inner: Props): Props => {
	const result = { ...outer, ...inner };
	for (const key of ['spacing', 'ind', 'rFonts', 'lang']) {
		if (outer[key] && inner[key]) {
			const attributes = { ...(outer[key] as XmlAttributes), ...(inner[key] as XmlAttributes) };
			if (key === 'ind') {
				delete attributes[
					(inner[key] as XmlAttributes).hanging === undefined
						? (inner[key] as XmlAttributes).firstLine === undefined
							? ''
							: 'hanging'
						: 'firstLine'
				];
			}
			result[key] = attributes;
		}
	}
	return result;
};
export const isOn = (property: Props[string] | undefined): boolean => !!property && (property as XmlAttributes).val !== 0;
/** Numbers by how the first one looks. */
const NUMBER_FORMATS: Record<string, string> = {
	1: 'decimal',
	a: 'lowerLetter',
	A: 'upperLetter',
	i: 'lowerRoman',
	I: 'upperRoman',
	0: 'decimalZero',
	'１': 'decimalFullWidth',
	'①': 'decimalEnclosedCircle',
	一: 'taiwaneseCountingThousand',
	壹: 'ideographLegalTraditional',
	甲: 'ideographTraditional',
	子: 'ideographZodiac',
	ア: 'aiueoFullWidth',
	イ: 'irohaFullWidth',
	가: 'ganada',
	ㄱ: 'chosung',
	א: 'hebrew1',
	أ: 'arabicAlpha',
	А: 'russianUpper',
	а: 'russianLower',
};
export const numberFormatOf = (sample: string | undefined): string => (sample ? (NUMBER_FORMATS[sample[0]] ?? 'decimal') : 'none');
