import { PDFArray, PDFDict, PDFDocument, PDFImage, PDFName, PDFNumber, PDFObject } from '@cantoo/pdf-lib';

export const pdfName = (name: string): PDFName => PDFName.of(name);
export const numberOf = (object: PDFObject | undefined, fallback: number): number =>
	object instanceof PDFNumber ? object.asNumber() : fallback;
export const numbersIn = (array: PDFArray): number[] => array.asArray().map((_, index) => numberOf(array.lookup(index), 0));

/** A jpg or png as an object of the file. */
export async function embedPicture(doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage> {
	const image = bytes[0] === 0xff ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
	await image.embed();
	return image;
}
export const refsOf = (dict: PDFDict, key: string): PDFObject[] => {
	const array = dict.lookup(pdfName(key));
	return array instanceof PDFArray ? array.asArray() : [];
};

export const twoDigits = (value: number): string => String(+value.toFixed(2));
/** Numbers as they stand before an operator. */
export const operands = (...values: number[]): string => values.map(twoDigits).join(' ');
export const rgbOf = (color: string): [number, number, number] =>
	[1, 3, 5].map(start => +(parseInt(color.slice(start, start + 2), 16) / 255).toFixed(3)) as [number, number, number];
