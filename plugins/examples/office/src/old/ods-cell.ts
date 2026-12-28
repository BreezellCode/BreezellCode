import { attribute, childrenNamed, Xml } from '../core/xml';
import type { OdsFile } from './ods-file';
import type { Props } from './ods-styles';
import { markText, plainText, textIn } from './ods-texts';
import type { Font, Value } from './xlsx-out';

/** What stands in a cell. */
export function cellValue(file: OdsFile, cell: Xml, attributes: Props): Value | undefined {
	const type = attributes['office:value-type'];
	switch (type) {
		case 'float':
		case 'percentage':
		case 'currency':
			return +attributes['office:value'];
		case 'boolean':
			return attributes['office:boolean-value'] === 'true';
		case 'time':
			return timeNumber(attributes['office:time-value'] ?? '');
		case 'date':
			return dateNumber(attributes['office:date-value'] ?? '', file.out.date1904);
	}
	const lines = childrenNamed(cell, 'p');
	const errorText = attributes['calcext:value-type'] === 'error' ? lines.map(textIn).join('') : '';
	if (errorText) {
		return { err: errorOf(errorText) };
	}
	const text = attributes['office:string-value'];
	if (attributes['table:formula'] !== undefined) {
		return text ?? lines.map(textIn).join('\n');
	}
	if (text !== undefined) {
		return { text: file.out.textIndex(text) };
	}
	if (!lines.length) {
		return type === undefined ? undefined : '';
	}
	const rich = new RichText(file, attributes['table:style-name']);
	lines.forEach((line, index) => rich.addLine(line, index > 0));
	return { text: rich.write() };
}

/** `PT10H20M30S` in days. */
function timeNumber(text: string): number | undefined {
	const match = /^(-)?PT?(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.,]+)S)?$/.exec(text);
	if (!match) {
		return undefined;
	}
	const [, minus, days, hours, minutes, seconds] = match;
	return (minus ? -1 : 1) * (+(days ?? 0) + (+(hours ?? 0) + (+(minutes ?? 0) + +(seconds ?? '0').replace(',', '.') / 60) / 60) / 24);
}
/** A date as its number of days, counted from the same day also before March 1900. */
function dateNumber(text: string, date1904: boolean): number | undefined {
	const match = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d):([\d.]+))?/.exec(text);
	if (!match) {
		return undefined;
	}
	const [, year, month, day, hours, minutes, seconds] = match;
	return (
		Math.round((Date.UTC(+year, +month - 1, +day) - Date.UTC(1899, 11, 30)) / 864e5) -
		(date1904 ? 1462 : 0) +
		(+(hours ?? 0) + (+(minutes ?? 0) + +(seconds ?? 0) / 60) / 60) / 24
	);
}
/** Errors by the names Excel has for them. */
const errorOf = (text: string): string =>
	/^#(N\/A|REF!|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!)$/.test(text)
		? text
		: 'Err:502 Err:503'.includes(text)
			? '#NUM!'
			: /Err:508|Err:5(09|10|11)/.test(text)
				? '#NAME?'
				: '#VALUE!';

/** A text whose pieces have looks of their own. */
class RichText {
	private text = '';
	private readonly fonts: Font[] = [];
	/** From which letter on which font holds; -1: the one of the cell. */
	private readonly runs: { at: number; font: number }[] = [];
	constructor(
		private readonly file: OdsFile,
		private readonly cellStyle: string | undefined,
	) {}
	addLine(line: Xml, isFurther: boolean): void {
		if (isFurther) {
			this.text += '\n';
		}
		this.add(line, undefined);
	}
	write(): number {
		return this.file.out.richTextIndex(this.text, this.runs, index => this.fonts[index]);
	}
	private add(element: Xml, font: Font | undefined): void {
		let at = element.open;
		for (const child of element.children) {
			this.addPlain(element, at, child.start, font);
			at = child.end;
			if (child.name === 'text:span' || child.name === 'text:a') {
				const ownFont =
					child.name === 'text:span' ? this.file.styles.runFont(attribute(child, 'style-name'), this.cellStyle) : undefined;
				if (ownFont) {
					this.fonts.push(ownFont);
				}
				this.add(child, ownFont ?? font);
			} else {
				this.text += markText(child);
			}
		}
		this.addPlain(element, at, element.close, font);
	}
	private addPlain(element: Xml, from: number, to: number, font: Font | undefined): void {
		const piece = plainText(element, from, to);
		if (piece) {
			const fontIndex = font ? this.fonts.indexOf(font) : -1;
			if (fontIndex !== (this.runs[this.runs.length - 1]?.font ?? -1)) {
				this.runs.push({ at: this.text.length, font: fontIndex });
			}
			this.text += piece;
		}
	}
}
