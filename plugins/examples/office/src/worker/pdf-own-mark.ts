import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from '@cantoo/pdf-lib';
import type { Mark, MarkKind } from '../pdf/model';

const hexColor = (channels: number[]): string =>
	`#${channels
		.slice(0, 3)
		.map(channel =>
			Math.round(channel * 255)
				.toString(16)
				.padStart(2, '0'),
		)
		.join('')}`;
const numberOr0 = (value: unknown): number => (value instanceof PDFNumber ? value.asNumber() : 0);
const widthOf = (value: unknown): number => {
	const width = value instanceof PDFDict ? value.lookup(PDFName.of('W')) : undefined;
	return width instanceof PDFNumber ? width.asNumber() : 2;
};

/** A note or marking that this plugin wrote earlier, as it can be edited again. */
export function ownMark(doc: PDFDocument, key: string): Omit<Mark, 'id' | 'page'> | undefined {
	const match = /^(\d+)R(\d*)$/.exec(key);
	const dict = match && doc.context.lookup(PDFRef.of(+match[1], +(match[2] || 0)));
	if (!(dict instanceof PDFDict)) {
		return undefined;
	}
	const entry = (name: string) => dict.lookup(PDFName.of(name));
	const textEntry = (name: string) => {
		const value = entry(name);
		return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '';
	};
	const numbersOf = (value: unknown) =>
		value instanceof PDFArray ? value.asArray().map(number => (number instanceof PDFNumber ? number.asNumber() : 0)) : [];
	if (!textEntry('NM').startsWith('office-')) {
		return undefined;
	}
	const kind = (
		{
			'/Highlight': 'highlight',
			'/Underline': 'underline',
			'/StrikeOut': 'strike',
			'/Text': 'note',
			'/FreeText': 'text',
			'/Ink': 'ink',
			'/Square': 'rect',
			'/Circle': 'ellipse',
			'/Line': dict.has(PDFName.of('LE')) ? 'arrow' : 'line',
			'/Stamp': 'stamp',
		} as Record<string, MarkKind>
	)[String(entry('Subtype'))];
	if (!kind || (kind === 'stamp' && !textEntry('Contents'))) {
		return undefined;
	}
	const color = numbersOf(entry('C'));
	const quads = numbersOf(entry('QuadPoints'));
	const ink = entry('InkList');
	const lineEnds = numbersOf(entry('L'));
	const fillColor = numbersOf(entry('IC'));
	const rect = numbersOf(entry('Rect')) as Mark['rect'];
	return {
		kind,
		color: hexColor(color),
		...(dict.has(PDFName.of('Contents')) ? { text: textEntry('Contents') } : {}),
		...(quads.length
			? { quads: Array.from({ length: quads.length / 8 }, (_quad, index) => quads.slice(index * 8, index * 8 + 8)) }
			: ink instanceof PDFArray
				? {
						lines: ink.asArray().map(line => numbersOf(line instanceof PDFRef ? doc.context.lookup(line) : line)),
						width: widthOf(entry('BS')),
					}
				: lineEnds.length
					? { lines: [lineEnds], width: widthOf(entry('BS')) }
					: { rect }),
		...(kind === 'rect' || kind === 'ellipse'
			? { width: widthOf(entry('BS')), ...(fillColor.length === 3 ? { fill: hexColor(fillColor) } : {}) }
			: {}),
		...(kind === 'stamp' ? { turn: numberOr0(entry('Rotate')) } : {}),
		...(kind === 'text' ? { size: +(/([\d.]+) Tf/.exec(textEntry('DA'))?.[1] ?? 12), turn: numberOr0(entry('Rotate')) } : {}),
	};
}
