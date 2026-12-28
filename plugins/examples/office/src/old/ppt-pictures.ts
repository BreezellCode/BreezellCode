import { inflateSync } from 'node:zlib';
import { bytesOf, DrawingRecord } from './escher';
import { DRAWING_RECORD } from './ppt-records';

/** A picture as a file of its own. */
export interface PictureFile {
	bytes: Buffer;
	extension: string;
}
/** What stands in front of a packed metafile. */
const METAFILE_HEAD = 34;
const PLACEABLE_MARK = 0x9ac6cdd7;
const EMU_PER_TWIP = 635;
const TWIPS_PER_INCH = 1440;
const MAX_METAFILE_SIDE = 32000;
const METAFILES: Record<number, string> = {
	[DRAWING_RECORD.emf]: 'emf',
	[DRAWING_RECORD.wmf]: 'wmf',
	[DRAWING_RECORD.pict]: 'pict',
};
const IMAGES: Record<number, string> = {
	[DRAWING_RECORD.jpeg]: 'jpeg',
	[DRAWING_RECORD.cmykJpeg]: 'jpeg',
	[DRAWING_RECORD.png]: 'png',
	[DRAWING_RECORD.tiff]: 'tiff',
};

/** A picture of the file as one of its own: metafiles are packed there, and bitmaps lack their head. */
export function pictureFile(record: DrawingRecord): PictureFile | undefined {
	const content = bytesOf(record);
	const idLength = record.instance & 1 ? 32 : 16;
	const metafile = METAFILES[record.type];
	if (metafile) {
		const data = metafileIn(content.subarray(idLength), record.type);
		return data && { bytes: data, extension: metafile };
	}
	const data = content.subarray(idLength + 1);
	const image = IMAGES[record.type];
	if (image) {
		return { bytes: data, extension: image };
	}
	return record.type === DRAWING_RECORD.bitmap && data.length >= 40 ? { bytes: withBitmapHead(data), extension: 'bmp' } : undefined;
}
function metafileIn(content: Buffer, type: number): Buffer | undefined {
	if (content.length < METAFILE_HEAD) {
		return undefined;
	}
	let data = content.subarray(METAFILE_HEAD);
	const isPacked = !content[32];
	if (isPacked) {
		try {
			data = inflateSync(data);
		} catch {
			return undefined;
		}
	}
	const lacksHead = type === DRAWING_RECORD.wmf && data.length > 4 && data.readUInt32LE(0) !== PLACEABLE_MARK;
	return lacksHead ? withPlaceableHead(data, content.readInt32LE(20), content.readInt32LE(24)) : data;
}
/** The head that tells programs how large a metafile is. */
function withPlaceableHead(data: Buffer, width: number, height: number): Buffer {
	const header = Buffer.alloc(22);
	const scale = Math.min(1, MAX_METAFILE_SIDE / Math.max(1, width / EMU_PER_TWIP, height / EMU_PER_TWIP));
	header.writeUInt32LE(PLACEABLE_MARK, 0);
	header.writeInt16LE(Math.round((width / EMU_PER_TWIP) * scale), 10);
	header.writeInt16LE(Math.round((height / EMU_PER_TWIP) * scale), 12);
	header.writeUInt16LE(Math.max(1, Math.round(TWIPS_PER_INCH * scale)), 14);
	let checksum = 0;
	for (let i = 0; i < 20; i += 2) {
		checksum ^= header.readUInt16LE(i);
	}
	header.writeUInt16LE(checksum, 20);
	return Buffer.concat([header, data]);
}
function withBitmapHead(data: Buffer): Buffer {
	const infoLength = data.readUInt32LE(0);
	const bitsPerPixel = data.readUInt16LE(14);
	const colorCount = data.readUInt32LE(32) || (bitsPerPixel <= 8 ? 1 << bitsPerPixel : 0);
	const masksLength = data.readUInt32LE(16) === 3 && infoLength === 40 ? 12 : 0;
	const header = Buffer.alloc(14);
	header.write('BM', 0, 'latin1');
	header.writeUInt32LE(14 + data.length, 2);
	header.writeUInt32LE(14 + infoLength + colorCount * 4 + masksLength, 10);
	return Buffer.concat([header, data]);
}
