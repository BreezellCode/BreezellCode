import type { XmlAttributes, Props } from './docx-props';

/** How the lengths of a paragraph are said in Word's way; always all of them, so that two can be compared. */
export const lengthProps = (lengths: Record<string, number>): Props => {
	const first = lengths.fi ?? 0;
	const firstChars = lengths.cufi ?? 0;
	const lineHeight = lengths.sl ?? 0;
	return {
		ind: {
			left: lengths.lin ?? lengths.li ?? 0,
			right: lengths.rin ?? lengths.ri ?? 0,
			[first < 0 ? 'hanging' : 'firstLine']: Math.abs(first),
			leftChars: lengths.culi || undefined,
			rightChars: lengths.curi || undefined,
			[firstChars < 0 ? 'hangingChars' : 'firstLineChars']: Math.abs(firstChars) || undefined,
		},
		spacing: {
			before: Math.max(0, lengths.sb ?? 0),
			after: Math.max(0, lengths.sa ?? 0),
			beforeLines: lengths.lisb || undefined,
			afterLines: lengths.lisa || undefined,
			beforeAutospacing: lengths.sbauto || undefined,
			afterAutospacing: lengths.saauto || undefined,
			line: Math.abs(lineHeight) || 240,
			lineRule: !lineHeight || lengths.slmult ? 'auto' : lineHeight < 0 ? 'exact' : 'atLeast',
		},
	};
};
export const shadingOf = (shading: XmlAttributes): XmlAttributes => ({ val: 'clear', color: 'auto', fill: 'auto', ...shading });
export const hexByte = (value: number): string => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0').toUpperCase();
