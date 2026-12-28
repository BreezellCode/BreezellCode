import { crc32, deflateSync } from 'node:zlib';
import { onlyOrientation } from './exif';

/** A part of a PNG, with its length, its name and its check sum. */
export const pngChunk = (kind: string, body: Uint8Array): Buffer => {
	const chunkBytes = Buffer.alloc(12 + body.length);
	chunkBytes.writeUInt32BE(body.length);
	chunkBytes.write(kind, 4, 'latin1');
	chunkBytes.set(body, 8);
	chunkBytes.writeUInt32BE(crc32(chunkBytes.subarray(4, 8 + body.length)), 8 + body.length);
	return chunkBytes;
};
const pngFile = (width: number, height: number, bits: number, colorKind: number, rows: Uint8Array): Uint8Array => {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width);
	header.writeUInt32BE(height, 4);
	header[8] = bits;
	header[9] = colorKind;
	return new Uint8Array(
		Buffer.concat([
			Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
			pngChunk('IHDR', header),
			pngChunk('IDAT', deflateSync(rows, { level: 1 })),
			pngChunk('IEND', new Uint8Array()),
		]),
	);
};
/** A page of a fax stays one bit for a point: a sheet has nine million of them. */
export function bilevelPng(data: Uint8Array, width: number, height: number, isInverted: boolean): Uint8Array {
	const rowBytes = (width + 7) >> 3;
	const rows = new Uint8Array((rowBytes + 1) * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0, target = y * (rowBytes + 1) + 1, source = y * rowBytes; x < rowBytes; x++) {
			rows[target + x] = isInverted ? ~data[source + x] : data[source + x];
		}
	}
	return pngFile(width, height, 1, 0, rows);
}
/** Rows are written as the difference to the point before, which packs photos well and quickly. */
export function encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
	let hasAlpha = false;
	for (let i = 3; i < rgba.length; i += 4) {
		if (rgba[i] !== 255) {
			hasAlpha = true;
			break;
		}
	}
	const channels = hasAlpha ? 4 : 3;
	const rows = new Uint8Array((width * channels + 1) * height);
	let target = 0;
	for (let y = 0, source = 0; y < height; y++) {
		rows[target++] = 1;
		for (let x = 0; x < width; x++, source += 4) {
			for (let channel = 0; channel < channels; channel++) {
				rows[target++] = x ? rgba[source + channel] - rgba[source - 4 + channel] : rgba[source + channel];
			}
		}
	}
	return pngFile(width, height, 8, hasAlpha ? 6 : 2, rows);
}
/** Says in the PNG how it has to be turned. */
export const turnedPng = (png: Uint8Array, way: number): Uint8Array =>
	new Uint8Array(Buffer.concat([png.subarray(0, 33), pngChunk('eXIf', onlyOrientation(way)), png.subarray(33)]));
