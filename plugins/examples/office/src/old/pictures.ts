/** What pictures are by their bytes, and what the old files leave out of them. */

/** What a picture's first bytes say it is. */
export function pictureType(bytes: Buffer): [string, string] | undefined {
	if (bytes.length < 16) {
		return undefined;
	}
	const signature = bytes.readUInt32BE(0);
	if (signature === 0x89504e47) {
		return ['png', 'image/png'];
	}
	if (signature >>> 8 === 0xffd8ff) {
		return ['jpeg', 'image/jpeg'];
	}
	if (signature === 0x47494638) {
		return ['gif', 'image/gif'];
	}
	if (signature >>> 16 === 0x424d) {
		return ['bmp', 'image/bmp'];
	}
	if (signature === 0x49492a00 || signature === 0x4d4d002a) {
		return ['tiff', 'image/tiff'];
	}
	if (signature === 0x01000000 && bytes.length > 44 && bytes.readUInt32LE(40) === 0x464d4520) {
		return ['emf', 'image/x-emf'];
	}
	return signature >>> 0 === 0xd7cdc69a || signature >>> 8 === 0x010009 || signature >>> 8 === 0x020009
		? ['wmf', 'image/x-wmf']
		: undefined;
}
/** A Windows metafile with the head that says its size, which the old files keep apart. Sizes are in points. */
export function placeableWmf(bytes: Buffer, width: number, height: number): Buffer {
	if (bytes.length > 4 && bytes.readUInt32LE(0) === 0x9ac6cdd7) {
		return bytes;
	}
	const header = Buffer.alloc(22);
	const toTwips = (points: number) => Math.max(1, Math.min(32767, Math.round(points * 20)));
	header.writeUInt32LE(0x9ac6cdd7, 0);
	header.writeInt16LE(toTwips(width), 10);
	header.writeInt16LE(toTwips(height), 12);
	header.writeUInt16LE(1440, 14);
	let checksum = 0;
	for (let offset = 0; offset < 20; offset += 2) {
		checksum ^= header.readUInt16LE(offset);
	}
	header.writeUInt16LE(checksum, 20);
	return Buffer.concat([header, bytes]);
}
/** The size a picture was made for, in twips. */
export function printedSize(bytes: Buffer): [number, number] | undefined {
	if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47) {
		const chunk = bytes.subarray(0, 4096).indexOf('pHYs');
		const pixelsPerInch =
			chunk > 0 && chunk + 13 <= bytes.length && bytes[chunk + 12] === 1
				? [bytes.readUInt32BE(chunk + 4), bytes.readUInt32BE(chunk + 8)].map(perMeter => perMeter * 0.0254)
				: [96, 96];
		return [(bytes.readUInt32BE(16) / (pixelsPerInch[0] || 96)) * 1440, (bytes.readUInt32BE(20) / (pixelsPerInch[1] || 96)) * 1440];
	}
	if (bytes.length < 20 || bytes.readUInt16BE(0) !== 0xffd8) {
		return undefined;
	}
	let pixelsPerInch = [96, 96];
	for (let offset = 2; offset + 9 < bytes.length && bytes[offset] === 255;) {
		const marker = bytes[offset + 1];
		const length = bytes.readUInt16BE(offset + 2);
		if (marker === 0xe0 && length >= 14 && offset + 16 < bytes.length && bytes[offset + 11]) {
			const factor = bytes[offset + 11] === 2 ? 2.54 : 1;
			pixelsPerInch = [bytes.readUInt16BE(offset + 12) * factor || 96, bytes.readUInt16BE(offset + 14) * factor || 96];
		}
		if (marker >= 0xc0 && marker < 0xd0 && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return [(bytes.readUInt16BE(offset + 7) / pixelsPerInch[0]) * 1440, (bytes.readUInt16BE(offset + 5) / pixelsPerInch[1]) * 1440];
		}
		offset += 2 + Math.max(2, length);
	}
	return undefined;
}
