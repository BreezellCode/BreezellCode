import { decodePDFRawStream, PDFRawStream, PDFStream } from '@cantoo/pdf-lib';

/** What is in a stream, unpacked. */
export function bytesOf(stream: PDFStream): Uint8Array {
	if (stream instanceof PDFRawStream) {
		return decodePDFRawStream(stream).decode();
	}
	const unpacked = stream as unknown as { getUnencodedContents?(): Uint8Array };
	return unpacked.getUnencodedContents?.() ?? stream.getContents();
}
