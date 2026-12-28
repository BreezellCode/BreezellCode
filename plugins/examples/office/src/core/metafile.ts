import { emf } from './emf';
import { PLACEABLE, wmf } from './wmf';

/*
 * The pictures of old Windows programs, WMF and EMF, as svg: a list of drawing orders in the order they were given.
 * Newer EMF files hold a second list (EMF+); the first one, which every program understands, is the one that is read.
 */

/** The picture as svg; undefined for another kind, or when there is nothing in it that can be drawn. */
export function metafileToSvg(bytes: Uint8Array): string | undefined {
	const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (data.length < 40) {
		return undefined;
	}
	try {
		if (data.readUInt32LE(0) === 1 && data.length > 88 && data.readUInt32LE(40) === 0x464d4520) {
			return emf(data);
		}
		const isWmf = (data.readUInt16LE(0) === 1 || data.readUInt16LE(0) === 2) && data.readUInt16LE(2) === 9;
		return data.readUInt32LE(0) === PLACEABLE || isWmf ? wmf(data) : undefined;
	} catch {
		return undefined;
	} // damaged: the file around it still opens
}
/** What a page can show of a picture in a file. */
export function showablePicture(bytes: Uint8Array): Uint8Array {
	const svg = metafileToSvg(bytes);
	return svg ? new TextEncoder().encode(svg) : new Uint8Array(bytes);
}
