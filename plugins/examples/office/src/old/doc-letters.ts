import { i16, i32, u16, u32 } from './doc-bytes';
import { borderAt, COLORS, oldBorderAt, oldShadingOf, putIfSet, rgbAt, shadingAt } from './doc-colors';
import { XmlAttributes, Props } from './docx-props';
import { languageCode } from './word-names';

const MARKERS = [
	'none',
	'black',
	'blue',
	'cyan',
	'green',
	'magenta',
	'red',
	'yellow',
	'white',
	'darkBlue',
	'darkCyan',
	'darkGreen',
	'darkMagenta',
	'darkRed',
	'darkYellow',
	'darkGray',
	'lightGray',
];
const UNDERLINES: Record<number, string> = {
	0: 'none',
	1: 'single',
	2: 'words',
	3: 'double',
	4: 'dotted',
	6: 'thick',
	7: 'dash',
	9: 'dotDash',
	10: 'dotDotDash',
	11: 'wave',
	20: 'dottedHeavy',
	23: 'dashedHeavy',
	25: 'dashDotHeavy',
	26: 'dashDotDotHeavy',
	27: 'wavyHeavy',
	39: 'dashLong',
	43: 'wavyDouble',
	55: 'dashLongHeavy',
};
const TOGGLES: Record<number, string> = {
	0x0835: 'b',
	0x0836: 'i',
	0x0837: 'strike',
	0x0838: 'outline',
	0x0839: 'shadow',
	0x083a: 'smallCaps',
	0x083b: 'caps',
	0x083c: 'vanish',
	0x0854: 'imprint',
	0x0858: 'emboss',
	0x085c: 'bCs',
	0x085d: 'iCs',
};
const LETTER_SWITCHES: Record<number, string> = {
	0x2a53: 'dstrike',
	0x085a: 'rtl',
	0x0875: 'noProof',
	0x0811: 'webHidden',
	0x0818: 'specVanish',
	0x0868: 'snapToGrid',
	0x0882: 'cs',
};
const FONT_SLOTS: Record<number, string> = { 0x4a4f: 'ascii', 0x4a50: 'eastAsia', 0x4a51: 'hAnsi', 0x4a5e: 'cs' };
const LANGUAGE_SLOTS: Record<number, string> = { 0x4873: 'val', 0x486d: 'val', 0x4874: 'eastAsia', 0x486e: 'eastAsia', 0x485f: 'bidi' };

export interface Font {
	name: string;
	/** Its letters are little pictures. */ pictures: boolean;
}
/** One change to letters. `isOnInStyle`: what the paragraph's style says about a switch, which some switches refer to; none while styles are read. */
export function changeLetters(
	code: number,
	operand: Buffer,
	target: Props,
	fonts: readonly Font[],
	isOnInStyle?: (property: string) => boolean,
): void {
	const value = operand[0];
	if (TOGGLES[code]) {
		setToggle(target, TOGGLES[code], value, isOnInStyle);
		return;
	}
	if (LETTER_SWITCHES[code]) {
		target[LETTER_SWITCHES[code]] = value ? {} : { val: 0 };
		return;
	}
	if (FONT_SLOTS[code]) {
		const fontName = fonts[u16(operand, 0)]?.name;
		if (fontName) {
			target.rFonts = { ...(target.rFonts as XmlAttributes | undefined), [FONT_SLOTS[code]]: fontName };
		}
		return;
	}
	if (LANGUAGE_SLOTS[code]) {
		const languageTag = languageCode(u16(operand, 0));
		if (languageTag) {
			target.lang = { ...(target.lang as XmlAttributes | undefined), [LANGUAGE_SLOTS[code]]: languageTag };
		}
		return;
	}
	switch (code) {
		case 0x4a43:
			if (u16(operand, 0)) {
				target.sz = { val: Math.min(3276, u16(operand, 0)) };
			}
			break;
		case 0x4a61:
			if (u16(operand, 0)) {
				target.szCs = { val: Math.min(3276, u16(operand, 0)) };
			}
			break;
		case 0x2a3e:
			target.u = { ...(target.u as XmlAttributes | undefined), val: UNDERLINES[value] ?? 'single' };
			break;
		case 0x6877:
			target.u = { val: 'single', ...(target.u as XmlAttributes | undefined), color: rgbAt(operand, 0) };
			break;
		case 0x2a42:
			target.color = { val: COLORS[value] ?? 'auto' };
			break;
		case 0x6870:
			target.color = { val: rgbAt(operand, 0) };
			break;
		case 0x2a0c:
			target.highlight = { val: MARKERS[value] ?? 'none' };
			break;
		case 0x2a48:
			target.vertAlign = { val: ['baseline', 'superscript', 'subscript'][value] ?? 'baseline' };
			break;
		case 0x8840:
			target.spacing = { val: i16(operand, 0) };
			break;
		case 0x4845:
			target.position = { val: i16(operand, 0) };
			break;
		case 0x484b:
			target.kern = { val: Math.min(3276, u16(operand, 0)) };
			break;
		case 0x4852:
			if (u16(operand, 0) > 0 && u16(operand, 0) <= 600) {
				target.w = { val: u16(operand, 0) };
			}
			break;
		case 0x2a34:
			target.em = { val: ['none', 'dot', 'comma', 'circle', 'underDot'][value] ?? 'none' };
			break;
		case 0xca76:
			if (u32(operand, 0)) {
				target.fitText = { val: u32(operand, 0) & 0xffff, id: i32(operand, 4) };
			}
			break;
		case 0x4866:
			putIfSet(target, 'shd', oldShadingOf(u16(operand, 0)));
			break;
		case 0xca71:
			putIfSet(target, 'shd', shadingAt(operand, 0));
			break;
		case 0x6865:
			putIfSet(target, 'bdr', oldBorderAt(operand, 0));
			break;
		case 0xca72:
			putIfSet(target, 'bdr', borderAt(operand, 0));
			break;
	}
}
/** A switch of letters is on, off, as the style has it, or the opposite of that. */
function setToggle(target: Props, name: string, value: number, isOnInStyle?: (property: string) => boolean): void {
	if (value === 0x80) {
		delete target[name];
	} else if (value === 0x81 ? !isOnInStyle?.(name) : value === 1) {
		target[name] = {};
	} else {
		target[name] = { val: 0 };
	}
}
