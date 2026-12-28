import { deflateSync, gzipSync } from 'node:zlib';

const UPPER_HALF = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const ENCODING_LABELS: Record<number, string> = {
	866: 'ibm866',
	874: 'windows-874',
	932: 'shift_jis',
	936: 'gb18030',
	949: 'euc-kr',
	950: 'big5',
	10000: 'macintosh',
	65001: 'utf-8',
};
const decoders = new Map<number, TextDecoder | undefined>();
/** Bytes of a Windows code page as text. The Western one is done by hand: some Node versions read its upper half wrongly. */
export function decodeCodePage(bytes: Uint8Array, page: number): string {
	let decoder = decoders.get(page);
	if (!decoder && !decoders.has(page)) {
		const label =
			ENCODING_LABELS[page] ?? ((page > 1252 && page < 1259) || page === 1250 || page === 1251 ? `windows-${page}` : undefined);
		decoder = label ? new TextDecoder(label) : undefined;
		decoders.set(page, decoder);
	}
	return decoder
		? decoder.decode(bytes)
		: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
				.toString('latin1')
				.replace(/[\u0080-\u009f]/g, char => UPPER_HALF[char.charCodeAt(0) - 128]);
}

/** What the head of a bitmap says, with the bytes it stands in. */
interface Bitmap {
	bytes: Buffer;
	width: number;
	height: number;
	/** Its first row is the upper one. */ isTopDown: boolean;
	bitsPerPixel: number;
	compression: number;
	colorCount: number;
	colorSize: number;
	paletteStart: number;
	pixelsStart: number;
	rowSize: number;
	/** Its dots are colors, not places in the palette. */ isTrueColor: boolean;
	withAlpha: boolean;
	/** The bytes of a row in the png, without the one that says how it is packed. */ lineSize: number;
}
const RLE8 = 1;
const RLE4 = 2;
const BITFIELDS = 3;

function readBitmap(dib: Buffer, hasAlpha: boolean): Bitmap | undefined {
	if (dib.length < 16) {
		return undefined;
	}
	if (dib.readUInt16LE(0) === 0x4d42) {
		dib = dib.subarray(14);
		if (dib.length < 16) {
			return undefined;
		}
	}
	const headSize = dib.readUInt32LE(0);
	const isCoreHead = headSize === 12;
	if ((!isCoreHead && (headSize < 40 || headSize > 200)) || headSize > dib.length) {
		return undefined;
	}
	const width = isCoreHead ? dib.readUInt16LE(4) : dib.readInt32LE(4);
	const signedHeight = isCoreHead ? dib.readUInt16LE(6) : dib.readInt32LE(8);
	const height = Math.abs(signedHeight);
	const bitsPerPixel = dib.readUInt16LE(isCoreHead ? 10 : 14);
	const compression = isCoreHead ? 0 : dib.readUInt32LE(16);
	if (
		width < 1 ||
		height < 1 ||
		width > 32767 ||
		height > 32767 ||
		width * height > 5e7 ||
		![1, 4, 8, 16, 24, 32].includes(bitsPerPixel) ||
		compression > 3 ||
		(compression === RLE8 && bitsPerPixel !== 8) ||
		(compression === RLE4 && bitsPerPixel !== 4)
	) {
		return undefined;
	}
	const isTrueColor = bitsPerPixel > 8;
	const usedColors = isCoreHead ? 0 : dib.readUInt32LE(32);
	const maskSize = compression === BITFIELDS && headSize === 40 ? 12 : 0;
	const colorCount = isTrueColor
		? Math.min(usedColors, 256)
		: usedColors > 0 && usedColors <= 1 << bitsPerPixel
			? usedColors
			: 1 << bitsPerPixel;
	const colorSize = isCoreHead ? 3 : 4;
	const paletteStart = headSize + maskSize;
	const pixelsStart = paletteStart + colorCount * colorSize;
	const rowSize = Math.floor((width * bitsPerPixel + 31) / 32) * 4;
	// the size it claims has to fit what is there
	if (rowSize * height > (dib.length - pixelsStart) * (compression === RLE8 || compression === RLE4 ? 255 : 2)) {
		return undefined;
	}
	const withAlpha = hasAlpha && bitsPerPixel === 32;
	return {
		bytes: dib,
		width,
		height,
		isTopDown: signedHeight < 0,
		bitsPerPixel,
		compression,
		colorCount,
		colorSize,
		paletteStart,
		pixelsStart,
		rowSize,
		isTrueColor,
		withAlpha,
		lineSize: withAlpha ? width * 4 : isTrueColor ? width * 3 : width,
	};
}

/** The dots of a bitmap that is packed as runs of the same sign. */
function unpackRuns({ bytes, width, height, compression, pixelsStart, lineSize }: Bitmap, pixels: Buffer): void {
	let x = 0;
	let y = 0;
	const putPixel = (value: number) => {
		if (x < width && y < height) {
			pixels[(height - 1 - y) * (lineSize + 1) + 1 + x] = value;
		}
		x++;
	};
	for (let i = pixelsStart; i + 1 < bytes.length && y < height;) {
		const count = bytes[i++];
		const value = bytes[i++];
		if (count) {
			for (let k = 0; k < count; k++) {
				putPixel(compression === RLE8 ? value : k & 1 ? value & 15 : value >> 4);
			}
		} else if (value === 0) {
			x = 0;
			y++;
		} else if (value === 1) {
			break;
		} else if (value === 2) {
			x += bytes[i++] ?? 0;
			y += bytes[i++] ?? 0;
		} else {
			const byteCount = compression === RLE8 ? value : (value + 1) >> 1;
			for (let k = 0; k < value; k++) {
				const pair = bytes[i + (compression === RLE8 ? k : k >> 1)] ?? 0;
				putPixel(compression === RLE8 ? pair : k & 1 ? pair & 15 : pair >> 4);
			}
			i += byteCount + (byteCount & 1);
		}
	}
}

/** Reads one color out of a dot: the bits under `mask`, as a number up to 255. */
function channelReader(mask: number): (pixel: number) => number {
	if (!mask) {
		return () => 0;
	}
	let shift = 0;
	while (!((mask >>> shift) & 1)) {
		shift++;
	}
	const highest = mask >>> shift;
	return pixel => Math.round((((pixel & mask) >>> shift) * 255) / highest);
}

function copyRows(bitmap: Bitmap, pixels: Buffer): void {
	const { bytes, width, height, isTopDown, bitsPerPixel, compression, pixelsStart, rowSize, isTrueColor, withAlpha, lineSize } = bitmap;
	const masks =
		compression === BITFIELDS
			? [0, 4, 8].map(offset => bytes.readUInt32LE(40 + offset))
			: bitsPerPixel === 16
				? [0x7c00, 0x3e0, 0x1f]
				: [0xff0000, 0xff00, 0xff];
	const [readRed, readGreen, readBlue] = masks.map(channelReader);
	for (let y = 0; y < height; y++) {
		const rowStart = pixelsStart + (isTopDown ? y : height - 1 - y) * rowSize;
		if (rowStart + rowSize > bytes.length) {
			continue;
		}
		let target = y * (lineSize + 1) + 1;
		for (let x = 0; x < width; x++) {
			if (!isTrueColor) {
				pixels[target++] =
					bitsPerPixel === 8
						? bytes[rowStart + x]
						: bitsPerPixel === 4
							? (bytes[rowStart + (x >> 1)] >> (x & 1 ? 0 : 4)) & 15
							: (bytes[rowStart + (x >> 3)] >> (7 - (x & 7))) & 1;
			} else if (bitsPerPixel === 24) {
				const source = rowStart + x * 3;
				pixels[target++] = bytes[source + 2];
				pixels[target++] = bytes[source + 1];
				pixels[target++] = bytes[source];
			} else {
				const pixel = bitsPerPixel === 16 ? bytes.readUInt16LE(rowStart + x * 2) : bytes.readUInt32LE(rowStart + x * 4);
				const alpha = withAlpha ? pixel >>> 24 : 255;
				const unweakened = (value: number): number =>
					alpha === 255 ? value : alpha ? Math.min(255, Math.round((value * 255) / alpha)) : 0;
				pixels[target++] = unweakened(readRed(pixel));
				pixels[target++] = unweakened(readGreen(pixel));
				pixels[target++] = unweakened(readBlue(pixel));
				if (withAlpha) {
					pixels[target++] = alpha;
				}
			}
		}
	}
}

function pngChunk(type: string, data: Buffer): Buffer {
	const typed = Buffer.concat([Buffer.from(type, 'latin1'), data]);
	const size = Buffer.alloc(4);
	// gzip ends with the very sum a png needs
	const zipped = gzipSync(typed, { level: 0 });
	const checksum = Buffer.from(zipped.subarray(zipped.length - 8, zipped.length - 4)).reverse();
	size.writeUInt32BE(data.length);
	return Buffer.concat([size, typed, checksum]);
}

/** The colors of a bitmap as a png has them: always 256, red first. */
function paletteOf({ bytes, colorCount, colorSize, paletteStart }: Bitmap): Buffer {
	const palette = Buffer.alloc(768);
	for (let i = 0; i < colorCount; i++) {
		const source = paletteStart + i * colorSize;
		palette[i * 3] = bytes[source + 2];
		palette[i * 3 + 1] = bytes[source + 1];
		palette[i * 3 + 2] = bytes[source];
	}
	return palette;
}

/** A bitmap of the clipboard kind (without a file head) as png; undefined when it is not one. `hasAlpha`: its fourth byte says how much of a dot shows, and its colors are weakened by it. */
export function dibToPng(dib: Buffer, hasAlpha = false): Buffer | undefined {
	const bitmap = readBitmap(dib, hasAlpha);
	if (!bitmap) {
		return undefined;
	}
	const { width, height, compression, isTrueColor, withAlpha, lineSize } = bitmap;
	const pixels = Buffer.alloc((lineSize + 1) * height);
	if (compression === RLE8 || compression === RLE4) {
		unpackRuns(bitmap, pixels);
	} else {
		copyRows(bitmap, pixels);
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = withAlpha ? 6 : isTrueColor ? 2 : 3;
	return Buffer.concat([
		Buffer.from('89504e470d0a1a0a', 'hex'),
		pngChunk('IHDR', header),
		...(isTrueColor ? [] : [pngChunk('PLTE', paletteOf(bitmap))]),
		pngChunk('IDAT', deflateSync(pixels)),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}
