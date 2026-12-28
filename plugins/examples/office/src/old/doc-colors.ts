import { u16, u32, u8 } from './doc-bytes';
import { XmlAttributes, Props } from './docx-props';
import { shadingPattern } from './word-names';

/** Colours, lines and shadings of old Word files. */
export const COLORS = [
	'auto',
	'000000',
	'0000FF',
	'00FFFF',
	'00FF00',
	'FF00FF',
	'FF0000',
	'FFFF00',
	'FFFFFF',
	'000080',
	'008080',
	'008000',
	'800080',
	'800000',
	'808000',
	'808080',
	'C0C0C0',
];
export const rgbAt = (bytes: Buffer, offset: number): string =>
	u8(bytes, offset + 3) === 255 || offset + 4 > bytes.length ? 'auto' : bytes.toString('hex', offset, offset + 3).toUpperCase();
const BORDER_STYLES = [
	'nil',
	'single',
	'thick',
	'double',
	'single',
	'single',
	'dotted',
	'dashed',
	'dotDash',
	'dotDotDash',
	'triple',
	'thinThickSmallGap',
	'thickThinSmallGap',
	'thinThickThinSmallGap',
	'thinThickMediumGap',
	'thickThinMediumGap',
	'thinThickThinMediumGap',
	'thinThickLargeGap',
	'thickThinLargeGap',
	'thinThickThinLargeGap',
	'wave',
	'doubleWave',
	'dashSmallGap',
	'dashDotStroked',
	'threeDEmboss',
	'threeDEngrave',
	'outset',
	'inset',
];
const borderOf = (width: number, type: number, color: string, flags: number): XmlAttributes =>
	type
		? { val: BORDER_STYLES[type] ?? 'single', sz: Math.max(2, width), space: flags & 31, color, ...(flags & 32 ? { shadow: 1 } : {}) }
		: { val: 'nil' };
/** A line in the short form of Word 97 and in the long one with any colour; undefined when it says that it is not set. */
export const oldBorderAt = (bytes: Buffer, offset: number): XmlAttributes | undefined =>
	offset + 4 > bytes.length || u32(bytes, offset) === 0xffffffff
		? undefined
		: borderOf(bytes[offset], bytes[offset + 1], COLORS[bytes[offset + 2]] ?? 'auto', bytes[offset + 3]);
export const borderAt = (bytes: Buffer, offset: number): XmlAttributes | undefined =>
	offset + 8 > bytes.length || u32(bytes, offset + 4) === 0xffffffff
		? undefined
		: borderOf(bytes[offset + 4], bytes[offset + 5], rgbAt(bytes, offset), bytes[offset + 6]);
const STRIPES = [
	'horzStripe',
	'vertStripe',
	'reverseDiagStripe',
	'diagStripe',
	'horzCross',
	'diagCross',
	'thinHorzStripe',
	'thinVertStripe',
	'thinReverseDiagStripe',
	'thinDiagStripe',
	'thinHorzCross',
	'thinDiagCross',
];
const PATTERN_SHARES = [
	2.5, 7.5, 12.5, 15, 17.5, 22.5, 27.5, 32.5, 35, 37.5, 42.5, 45, 47.5, 52.5, 55, 57.5, 62.5, 65, 67.5, 72.5, 77.5, 82.5, 85, 87.5, 92.5,
	95, 97.5, 97,
];
const patternName = (code: number): string =>
	code === 0 || code === 0xffff
		? 'clear'
		: code === 1
			? 'solid'
			: code < 14
				? shadingPattern([5, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90][code - 2])
				: (STRIPES[code - 14] ?? shadingPattern(PATTERN_SHARES[code - 35] ?? 0));
export const oldShadingOf = (code: number): XmlAttributes | undefined =>
	code === 0xffff
		? undefined
		: { val: patternName(code >> 10), color: COLORS[code & 31] ?? 'auto', fill: COLORS[(code >> 5) & 31] ?? 'auto' };
export const shadingAt = (bytes: Buffer, offset: number): XmlAttributes | undefined =>
	offset + 10 > bytes.length || u16(bytes, offset + 8) === 0xffff
		? undefined
		: { val: patternName(u16(bytes, offset + 8)), color: rgbAt(bytes, offset), fill: rgbAt(bytes, offset + 4) };
export const SIDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];
export const putIfSet = (target: Props, key: string, value: XmlAttributes | undefined): void => {
	if (value) {
		target[key] = value;
	}
};
