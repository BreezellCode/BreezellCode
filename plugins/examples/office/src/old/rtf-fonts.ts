import type { XmlAttributes, Props } from './docx-props';
import { shadingOf } from './rtf-props';
import { Font, LetterState, newLetters } from './rtf-state';

/** The code pages of the character sets that fonts name. */
export const CHARSETS: Record<number, number> = {
	0: 1252,
	2: 0,
	77: 10000,
	128: 932,
	129: 949,
	134: 936,
	136: 950,
	161: 1253,
	162: 1254,
	163: 1258,
	177: 1255,
	178: 1256,
	186: 1257,
	204: 1251,
	222: 874,
	238: 1250,
};
export const ASIAN_CODE_PAGES = new Set([932, 936, 949, 950]);

/** The fonts of the file, and what letters look like with them. */
export class Fonts {
	/** By their numbers in the file. */
	readonly all = new Map<number, Font>();
	defaultFont = 0;
	/** The one for East Asian letters where nothing else is said. */
	asianFont?: number;

	constructor(private startLook?: Props) {}
	/** The font that counts for the letters that come next. */
	forLetters(letters: LetterState): Font | undefined {
		return this.all.get(
			[letters.font, letters.latin ?? letters.font, letters.high ?? letters.font, letters.asia ?? letters.font][letters.script] ??
				this.defaultFont,
		);
	}
	/** Everything the letters say, fonts included; `withDefaults`: also what they take when they say nothing. */
	letterProps(letters: LetterState, withDefaults: boolean): Props {
		const fontName = (number: number | undefined) => (number === undefined ? undefined : this.all.get(number)?.name || undefined);
		const font = letters.font ?? (withDefaults ? this.defaultFont : undefined);
		const asianFont =
			letters.asia ?? (font !== undefined && this.all.get(font)?.isAsian ? font : withDefaults ? this.asianFont : undefined);
		const letterProps: Props = { ...letters.props };
		const fonts: XmlAttributes = letters.isRightToLeft
			? {
					ascii: fontName(letters.complex ?? font),
					hAnsi: fontName(letters.complex ?? font),
					eastAsia: fontName(asianFont),
					cs: fontName(font),
				}
			: {
					ascii: fontName(letters.latin ?? font),
					hAnsi: fontName(letters.high ?? letters.latin ?? font),
					eastAsia: fontName(asianFont),
					cs: fontName(letters.complex ?? font),
				};
		if (Object.values(fonts).some(Boolean)) {
			letterProps.rFonts = fonts;
		}
		if (letterProps.sz) {
			letterProps.szCs ??= letterProps.sz;
		}
		if (letters.isRightToLeft) {
			letterProps.rtl = {};
			for (const [western, complex] of [
				['b', 'bCs'],
				['i', 'iCs'],
				['sz', 'szCs'],
			]) {
				if (letterProps[western]) {
					letterProps[complex] = letterProps[western];
				}
			}
		}
		const shading = letters.shade;
		// Word 97 writes black on black where it means nothing
		if (Object.keys(shading).length && !(shading.fill && shading.fill === shading.color && (shading.val ?? 'clear') === 'clear')) {
			letterProps.shd = shadingOf(shading);
		}
		return letterProps;
	}
	/** What letters are when no style says anything. */
	startProps(): Props {
		return (this.startLook ??= this.usualProps(newLetters(24)));
	}
	usualProps(letters: LetterState): Props {
		const allProps = this.letterProps(letters, true);
		return Object.fromEntries(['rFonts', 'sz', 'szCs', 'lang'].filter(name => allProps[name]).map(name => [name, allProps[name]]));
	}
}
/** The fonts of `fonts`, and those of `fallback` where it names none. */
export const fontsOf = (fallback: Props[string] | undefined, fonts: Props[string] | undefined): XmlAttributes =>
	Object.fromEntries(
		['ascii', 'hAnsi', 'eastAsia', 'cs'].map(script => [
			script,
			(fonts as XmlAttributes | undefined)?.[script] ?? (fallback as XmlAttributes | undefined)?.[script],
		]),
	);
