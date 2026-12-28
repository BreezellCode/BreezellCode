import { HIGHLIGHT_NAMES } from './word-names';
import { XmlAttributes, Props } from './docx-props';
import { Attributes, borderOf, isOn, rgbOf, rounded, shadingOf, shareOf, toggle, twipsOf } from './odt-values';

const UNDERLINES: Record<string, [string, string]> = {
	solid: ['single', 'thick'],
	dotted: ['dotted', 'dottedHeavy'],
	dash: ['dash', 'dashedHeavy'],
	'long-dash': ['dashLong', 'dashLongHeavy'],
	'dot-dash': ['dotDash', 'dashDotHeavy'],
	'dot-dot-dash': ['dotDotDash', 'dashDotDotHeavy'],
	wave: ['wave', 'wavyHeavy'],
};
/** What OpenDocument text says of letters, as Word has it. `inherited`: what holds without it. */
export function letterProps(attributes: Attributes, inherited: Props, fontNames: ReadonlyMap<string, string>): Props {
	const result: Props = {};
	setFonts(result, attributes, fontNames);
	setSizes(result, attributes, inherited);
	setWeights(result, attributes);
	setLines(result, attributes);
	setPosition(result, attributes, inherited);
	setColors(result, attributes, inherited);
	setEffects(result, attributes, inherited);
	setSpacing(result, attributes, inherited);
	setEmphasis(result, attributes);
	setLanguages(result, attributes);
	return result;
}
function setFonts(result: Props, attributes: Attributes, fontNames: ReadonlyMap<string, string>): void {
	const fontName = (script: string) => {
		const declared = attributes[`font-name${script}`];
		const family = attributes[`font-family${script}`];
		return (declared !== undefined && fontNames.get(declared)) || family?.split(',')[0].replace(/["']/g, '').trim() || undefined;
	};
	const fonts: XmlAttributes = { ascii: fontName(''), hAnsi: fontName(''), eastAsia: fontName('-asian'), cs: fontName('-complex') };
	for (const slot in fonts) {
		if (!fonts[slot]) {
			delete fonts[slot];
		}
	}
	if (Object.keys(fonts).length) {
		result.rFonts = fonts;
	}
}
function setSizes(result: Props, attributes: Attributes, inherited: Props): void {
	const setSize = (text: string | undefined, target: string) => {
		const relative = shareOf(text);
		const twips =
			relative === undefined ? twipsOf(text) : relative * Number((inherited[target] as XmlAttributes | undefined)?.val ?? 24) * 10;
		if (twips && twips > 0) {
			result[target] = { val: Math.max(2, Math.min(3276, Math.round(twips / 10))) };
		}
	};
	setSize(attributes['font-size'] ?? attributes['font-size-asian'], 'sz');
	setSize(attributes['font-size-complex'], 'szCs');
}
function setWeights(result: Props, attributes: Attributes): void {
	const setWeight = (text: string | undefined, target: string) => {
		if (text) {
			result[target] = toggle(text === 'bold' || +text > 500);
		}
	};
	const setSlant = (text: string | undefined, target: string) => {
		if (text) {
			result[target] = toggle(text !== 'normal');
		}
	};
	setWeight(attributes['font-weight'], 'b');
	setWeight(attributes['font-weight-complex'], 'bCs');
	setSlant(attributes['font-style'], 'i');
	setSlant(attributes['font-style-complex'], 'iCs');
}
/** Lines under and through the letters. */
function setLines(result: Props, attributes: Attributes): void {
	const underline = attributes['text-underline-style'];
	const isDouble = attributes['text-underline-type'] === 'double';
	const underlineColor = rgbOf(attributes['text-underline-color']);
	if (underline || attributes['text-underline-type']) {
		const styles =
			underline === 'none' || attributes['text-underline-type'] === 'none'
				? undefined
				: (UNDERLINES[underline ?? 'solid'] ?? UNDERLINES.solid);
		result.u = !styles
			? { val: 'none' }
			: {
					val: isDouble
						? underline === 'wave'
							? 'wavyDouble'
							: 'double'
						: attributes['text-underline-mode'] === 'skip-white-space' && styles[0] === 'single'
							? 'words'
							: styles[/^(bold|thick)$/.test(attributes['text-underline-width'] ?? '') ? 1 : 0],
					color: underlineColor,
				};
	}
	const strikeStyle = attributes['text-line-through-style'];
	const strikeType = attributes['text-line-through-type'];
	if (strikeStyle || strikeType) {
		const isNone = strikeStyle === 'none' || strikeType === 'none';
		if (isNone || strikeType !== 'double') {
			result.strike = toggle(!isNone);
		}
		if (isNone || strikeType === 'double') {
			result.dstrike = toggle(!isNone);
		}
	}
}
/** Raised and lowered letters. */
function setPosition(result: Props, attributes: Attributes, inherited: Props): void {
	const position = attributes['text-position']?.trim().split(/\s+/);
	if (position) {
		const raised = shareOf(position[0]);
		const isSmaller = (shareOf(position[1]) ?? 1) < 1;
		if (position[0] === 'super' || position[0] === 'sub' || (raised && isSmaller)) {
			result.vertAlign = { val: position[0] === 'sub' || (raised && raised < 0) ? 'subscript' : 'superscript' };
		} else if (raised) {
			result.position = { val: Math.round(raised * Number(((result.sz ?? inherited.sz) as XmlAttributes | undefined)?.val ?? 24)) };
		} else {
			result.vertAlign = { val: 'baseline' };
		}
	}
}
function setColors(result: Props, attributes: Attributes, inherited: Props): void {
	const letterColor = rgbOf(attributes.color);
	if (letterColor) {
		result.color = { val: letterColor };
	} else if (attributes['use-window-font-color'] === 'true') {
		result.color = { val: 'auto' };
	}
	const background = attributes['background-color'];
	if (background) {
		const rgb = rgbOf(background);
		const marker = rgb && HIGHLIGHT_NAMES[rgb];
		if (marker) {
			result.highlight = { val: marker };
		} else {
			result.shd = shadingOf(background)!;
			if (inherited.highlight) {
				result.highlight = { val: 'none' };
			}
		}
	}
}
/** Capitals, outlines, shadows and letters that are not shown. */
function setEffects(result: Props, attributes: Attributes, inherited: Props): void {
	const setUnless = (name: string, target: string, offValue: string) => {
		if (attributes[name]) {
			result[target] = toggle(attributes[name] !== offValue);
		}
	};
	if (attributes['font-variant']) {
		result.smallCaps = toggle(attributes['font-variant'] === 'small-caps');
	}
	if (attributes['text-transform']) {
		result.caps = toggle(attributes['text-transform'] === 'uppercase');
	}
	setUnless('text-outline', 'outline', 'false');
	setUnless('text-shadow', 'shadow', 'none');
	if (attributes.display) {
		result.vanish = toggle(attributes.display === 'none');
	}
	if (attributes['font-relief']) {
		for (const [target, relief] of [
			['emboss', 'embossed'],
			['imprint', 'engraved'],
		]) {
			if (attributes['font-relief'] === relief || isOn(inherited[target])) {
				result[target] = toggle(attributes['font-relief'] === relief);
			}
		}
	}
}
function setSpacing(result: Props, attributes: Attributes, inherited: Props): void {
	const letterSpacing = attributes['letter-spacing'];
	if (letterSpacing) {
		result.spacing = { val: rounded(twipsOf(letterSpacing)) ?? 0 };
	}
	const textScale = shareOf(attributes['text-scale']);
	if (textScale) {
		result.w = { val: Math.max(1, Math.min(600, Math.round(textScale * 100))) };
	}
	if (attributes['letter-kerning'] === 'true') {
		result.kern = { val: 2 };
	} else if (inherited.kern && attributes['letter-kerning']) {
		result.kern = { val: 0 };
	}
}
/** Marks at each letter, and a line around them all. */
function setEmphasis(result: Props, attributes: Attributes): void {
	const emphasis = attributes['text-emphasize'];
	if (emphasis) {
		result.em = {
			val:
				emphasis === 'none'
					? 'none'
					: /below/.test(emphasis)
						? 'underDot'
						: /^circle/.test(emphasis)
							? 'circle'
							: /^accent/.test(emphasis)
								? 'comma'
								: 'dot',
		};
	}
	const letterBorder = borderOf(attributes.border ?? attributes['border-top'], twipsOf(attributes.padding));
	if (letterBorder) {
		result.bdr = letterBorder;
	}
}
function setLanguages(result: Props, attributes: Attributes): void {
	const lang: XmlAttributes = {};
	for (const [script, target] of [
		['', 'val'],
		['-asian', 'eastAsia'],
		['-complex', 'bidi'],
	]) {
		const languageCode = attributes[`language${script}`];
		const country = attributes[`country${script}`];
		if (languageCode && /^[a-z]{2,3}$/.test(languageCode) && languageCode !== 'zxx') {
			lang[target] = country && /^[A-Z]{2}$/.test(country) ? `${languageCode}-${country}` : languageCode;
		}
	}
	if (Object.keys(lang).length) {
		result.lang = lang;
	}
}
