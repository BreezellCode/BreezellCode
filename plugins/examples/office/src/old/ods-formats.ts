import { attribute, childNamed, childrenNamed, localName, textOf, Xml } from '../core/xml';

/** Number formats of OpenDocument, which are little trees, as Excel's codes. */

/** Stands where a number is shown as it is ("General"), until the whole code is known. */
const AS_IT_IS = '\0';
const COLORS: Record<string, string> = {
	'#ff0000': '[Red]',
	'#0000ff': '[Blue]',
	'#00ff00': '[Green]',
	'#ffffff': '[White]',
	'#00ffff': '[Cyan]',
	'#ff00ff': '[Magenta]',
	'#ffff00': '[Yellow]',
	'#000000': '[Black]',
};
/** Windows' numbers of countries, as currencies in codes have them. */
const LOCALES: Record<string, string> = {
	US: '409',
	GB: '809',
	DE: '407',
	FR: '40C',
	JP: '411',
	CN: '804',
	TW: '404',
	KR: '412',
	RU: '419',
	ES: 'C0A',
	BR: '416',
};
/** Letters that mean themselves in a code; all others are put in quotes. */
const PLAIN_LETTERS = /^[ ()\-+/:$]+$/;

const isLong = (element: Xml) => attribute(element, 'style') === 'long';
const numberOf = (element: Xml, name: string) => +(attribute(element, name) ?? 0) || 0;
const quoted = (text: string) => `"${text.replace(/"/g, '')}"`;

/** The code of a style without its conditions. `money`: the sign where a currency does not say its own. */
export const formatCode = (style: Xml, money: string): string => new FormatWriter(style, money).write();

class FormatWriter {
	private readonly kind: string;
	/** Hours may go beyond 24, minutes and seconds beyond 60. */
	private readonly isUnlimited: boolean;
	private isFirstTimePart = true;
	private code: string;
	constructor(
		private readonly style: Xml,
		private readonly money: string,
	) {
		this.kind = localName(style);
		this.isUnlimited = attribute(style, 'truncate-on-overflow') === 'false';
		this.code = COLORS[attribute(childNamed(style, 'text-properties'), 'color')?.toLowerCase() ?? ''] ?? '';
	}
	write(): string {
		const { style } = this;
		for (const child of style.children) {
			this.add(child);
		}
		const { code } = this;
		if (!code && childrenNamed(style, 'text').length) {
			const isPartOfOther = childrenNamed(style, 'map').length || attribute(style, 'volatile') === 'true';
			// a code that shows nothing
			return isPartOfOther ? '' : ';;;';
		}
		return !code.replace(/\0/g, '') || code === `0${AS_IT_IS}` ? 'General' : code.replace(/0\0/g, 'General').replace(/\0/g, '');
	}
	private add(child: Xml): void {
		switch (localName(child)) {
			case 'number':
				this.code += this.digits(child);
				break;
			case 'scientific-number':
				this.code += `${this.digits(child).replace(AS_IT_IS, '')}E+${'0'.repeat(Math.max(1, numberOf(child, 'min-exponent-digits')))}`;
				break;
			case 'fraction':
				this.code += fraction(child);
				break;
			case 'currency-symbol':
				this.code += this.currency(child);
				break;
			case 'text':
				this.addTextWithGaps(textOf(child), attribute(child, 'blank-width-char'));
				break;
			case 'fill-character':
				this.code += `*${textOf(child) || ' '}`;
				break;
			case 'text-content':
				this.code += '@';
				break;
			case 'boolean':
				this.code += AS_IT_IS;
				break;
			case 'day':
				this.code += isLong(child) ? 'dd' : 'd';
				break;
			case 'day-of-week':
				this.code += isLong(child) ? 'dddd' : 'ddd';
				break;
			case 'month':
				this.code += (isLong(child) ? 'mm' : 'm') + (attribute(child, 'textual') === 'true' ? 'mm' : '');
				break;
			case 'year':
				this.code += isLong(child) ? 'yyyy' : 'yy';
				break;
			case 'era':
				this.code += isLong(child) ? 'ggg' : 'g';
				break;
			case 'hours':
				this.code += this.timePart(isLong(child) ? 'hh' : 'h');
				break;
			case 'minutes':
				this.code += this.timePart(isLong(child) ? 'mm' : 'm');
				break;
			case 'seconds': {
				const places = numberOf(child, 'decimal-places');
				this.code += this.timePart(isLong(child) ? 'ss' : 's') + (places ? `.${'0'.repeat(places)}` : '');
				break;
			}
			case 'am-pm':
				this.code += 'AM/PM';
				break;
		}
	}
	private timePart(code: string): string {
		const isOpen = this.isUnlimited && this.isFirstTimePart;
		this.isFirstTimePart = false;
		return isOpen ? `[${code}]` : code;
	}
	private currency(child: Xml): string {
		const country = attribute(child, 'country');
		return `[$${textOf(child) || this.money}${country ? `-${LOCALES[country] ?? '409'}` : ''}]`;
	}
	private digits(child: Xml): string {
		const whole = Math.max(0, numberOf(child, 'min-integer-digits'));
		const isGrouped = attribute(child, 'grouping') === 'true';
		const blanks = numberOf(child, 'max-blank-integer-digits');
		const places = numberOf(child, 'decimal-places');
		const surePlaces = placesAlwaysShown(child, places);
		const zeros = '?'.repeat(blanks) + '0'.repeat(Math.max(0, whole - blanks));
		const integerPart = isGrouped
			? whole < 4
				? '#,' + zeros.padStart(3, '#')
				: zeros.replace(/\B(?=(\d{3})+$)/g, ',')
			: zeros || (places ? '' : '#');
		const factor = numberOf(child, 'display-factor');
		const isAsItIs = attribute(child, 'decimal-places') === undefined && this.kind === 'number-style' && whole === 1 && !isGrouped;
		return (
			withEmbeddedTexts(child, integerPart) +
			(places ? `.${'0'.repeat(surePlaces)}${'#'.repeat(Math.max(0, places - surePlaces))}` : '') +
			','.repeat(factor >= 1000 ? Math.round(Math.log10(factor) / 3) : 0) +
			(isAsItIs ? AS_IT_IS : '')
		);
	}
	private addText(text: string): void {
		this.code +=
			this.kind === 'percentage-style' && text.trim() === '%'
				? text
				: [...text.matchAll(/[ ()\-+/:$]+|[^ ()\-+/:$]+/g)]
						.map(([piece]) => (PLAIN_LETTERS.test(piece) ? piece : quoted(piece)))
						.join('');
	}
	/** `gaps`: the letters that gaps in it are as wide as, each with the place where its one to three spaces begin. */
	private addTextWithGaps(text: string, gaps: string | undefined): void {
		if (!gaps) {
			this.addText(text);
			return;
		}
		let done = 0;
		for (const [, letter, place] of gaps.matchAll(/([^])(\d*)_?/g)) {
			const start = +(place || 0);
			if (start > done) {
				this.addText(text.slice(done, start));
			}
			this.code += `_${letter}`;
			done = start;
			for (let width = spacesFor(letter); width && text[done] === ' '; width--) {
				done++;
			}
		}
		if (done < text.length) {
			this.addText(text.slice(done));
		}
	}
}

/** So many spaces LibreOffice writes for a gap as wide as this letter. */
const spacesFor = (letter: string): number => (/[ -#'-*,-/:;I[-`fijlrt{-}]/.test(letter) ? 1 : /[%@MNOPQWm]/.test(letter) ? 3 : 2);

function placesAlwaysShown(child: Xml, places: number): number {
	if (attribute(child, 'min-decimal-places') !== undefined) {
		return numberOf(child, 'min-decimal-places');
	}
	return /^[^-]*-/.test(attribute(child, 'decimal-replacement') ?? '') ? 0 : places;
}
/** Texts between the digits, counted from the right. */
function withEmbeddedTexts(child: Xml, digits: string): string {
	for (const embedded of childrenNamed(child, 'embedded-text')) {
		const position = numberOf(embedded, 'position');
		const text = textOf(embedded);
		digits = digits.padStart(position + 1, '#');
		const at = digits.length - position;
		digits = digits.slice(0, at) + (PLAIN_LETTERS.test(text) ? text : quoted(text)) + digits.slice(at);
	}
	return digits;
}
function fraction(child: Xml): string {
	const whole = attribute(child, 'min-integer-digits') === undefined ? '' : numberOf(child, 'min-integer-digits') ? '0 ' : '# ';
	const numerator = '?'.repeat(Math.max(1, numberOf(child, 'min-numerator-digits')));
	const denominator = attribute(child, 'denominator-value') ?? '?'.repeat(Math.max(1, numberOf(child, 'min-denominator-digits')));
	return `${whole}${numerator}/${denominator}`;
}
