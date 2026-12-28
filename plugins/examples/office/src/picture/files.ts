import { orientation, exifForRedrawn, exifTurned } from './exif';
import { chunks, exifIn, segmentIsNamed, Segment, segments, Type } from './look';
import { pngChunk } from './png';

/* What is beside the picture in its file: kept, changed or left out when the file is written. */

const join = (...parts: Uint8Array[]): Uint8Array => {
	const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let target = 0;
	for (const part of parts) {
		joined.set(part, target);
		target += part.length;
	}
	return joined;
};
const latin1 = (text: string): Uint8Array => Uint8Array.from(text, char => char.charCodeAt(0));
const segment = (kind: number, body: Uint8Array): Uint8Array => {
	const length = body.length + 2;
	return join(Uint8Array.of(0xff, kind, length >> 8, length & 255), body);
};
const exifPart = (exif: Uint8Array): Uint8Array =>
	exif.length > 65_500 ? new Uint8Array() : segment(0xe1, join(latin1('Exif\0\0'), exif));
const XMP = 'http://ns.adobe.com/xap/1.0/\0';
const isExif = (bytes: Uint8Array, part: Segment) => part.kind === 0xe1 && segmentIsNamed(bytes, part, 'Exif\0');
const isXmp = (bytes: Uint8Array, part: Segment) => part.kind === 0xe1 && segmentIsNamed(bytes, part, XMP);
/** XMP says the orientation a second time, some programs go by it. */
const xmpTurned = (part: Uint8Array, way: number): Uint8Array => {
	const text = Buffer.from(part).toString('latin1');
	const changed = text.replace(/(tiff:Orientation(?:="|>))[1-8]/, `$1${way}`);
	return changed === text ? part : new Uint8Array(Buffer.from(changed, 'latin1'));
};

/** The same JPEG, turned: not one pixel is touched. `isBare`: without what the camera and the programs wrote into it. */
export function turnJpeg(bytes: Uint8Array, way: number, isBare: boolean): Uint8Array {
	const parts = segments(bytes);
	const start = parts[0]?.kind === 0xe0 ? parts[0].end : 2;
	const rest = parts.filter(part => part.at >= start);
	const bodyAt = parts[parts.length - 1]?.end ?? 2;
	const exif = isBare ? undefined : exifIn(bytes, 'jpg');
	const block = way === orientation(exif) ? exif : exifTurned(exif, way);
	const keep = rest
		.filter(part => !isExif(bytes, part) && !(isBare && (part.kind === 0xe1 || part.kind === 0xed || part.kind === 0xfe)))
		.map(part => {
			const partBytes = bytes.subarray(part.at, part.end);
			return isXmp(bytes, part) ? xmpTurned(partBytes, way) : partBytes;
		});
	return join(bytes.subarray(0, start), ...(block ? [exifPart(block)] : []), ...keep, bytes.subarray(bodyAt));
}
/** The same PNG or WebP without what programs wrote into it. */
export function withoutMetadata(bytes: Uint8Array, type: Type): Uint8Array {
	if (type === 'png') {
		return join(
			bytes.subarray(0, 8),
			...chunks(bytes)
				.filter(chunk => !/^([tzi]TXt|tEXt|eXIf|tIME)$/.test(chunk.kind))
				.map(chunk => bytes.subarray(chunk.at, chunk.end)),
		);
	}
	const file = join(
		bytes.subarray(0, 12),
		...chunks(bytes, true)
			.filter(chunk => !/^(EXIF|XMP )$/.test(chunk.kind))
			.map(chunk => bytes.subarray(chunk.at, chunk.end)),
	);
	const header = chunks(file, true).find(chunk => chunk.kind === 'VP8X');
	if (header) {
		file[header.from] &= ~0x0c;
	}
	new DataView(file.buffer).setUint32(4, file.length - 8, true);
	return file;
}

function jpegWith(bytes: Uint8Array, oldBytes: Uint8Array, oldType: Type | undefined, exif: Uint8Array | undefined): Uint8Array {
	// a packet that holds pictures or places in the old file would be wrong in the new one
	const parts = segments(bytes);
	const insertAt = parts[0]?.kind === 0xe0 ? parts[0].end : 2;
	const otherParts =
		oldType !== 'jpg'
			? []
			: segments(oldBytes)
					.filter(part => {
						const has = (name: string) =>
							Buffer.from(oldBytes.buffer, oldBytes.byteOffset + part.at, part.end - part.at).includes(name);
						return isXmp(oldBytes, part)
							? !/thumbnails|MotionPhoto|MicroVideo|hdrgm|Container|HasExtendedXMP/i.test(
									Buffer.from(oldBytes.subarray(part.at, part.end)).toString('latin1'),
								)
							: part.kind === 0xed
								? segmentIsNamed(oldBytes, part, 'Photoshop 3.0\0') && !has('8BIM\x04\x0C') && !has('8BIM\x04\x09')
								: part.kind === 0xfe;
					})
					.map(part =>
						isXmp(oldBytes, part) ? xmpTurned(oldBytes.subarray(part.at, part.end), 1) : oldBytes.subarray(part.at, part.end),
					);
	return exif || otherParts.length
		? join(bytes.subarray(0, insertAt), ...(exif ? [exifPart(exif)] : []), ...otherParts, bytes.subarray(insertAt))
		: bytes;
}
function pngWith(bytes: Uint8Array, oldBytes: Uint8Array, oldType: Type | undefined, exif: Uint8Array | undefined): Uint8Array {
	const textChunks =
		oldType === 'png'
			? chunks(oldBytes)
					.filter(chunk => /^(tEXt|zTXt|iTXt|pHYs)$/.test(chunk.kind))
					.map(chunk => oldBytes.subarray(chunk.at, chunk.end))
			: [];
	return exif || textChunks.length
		? join(bytes.subarray(0, 33), ...textChunks, ...(exif ? [pngChunk('eXIf', exif)] : []), bytes.subarray(33))
		: bytes;
}
function webpWith(bytes: Uint8Array, exif: Uint8Array, fresh: Fresh): Uint8Array {
	const chunkList = chunks(bytes, true);
	const chunk = (kind: string, body: Uint8Array) => {
		const chunkHead = new Uint8Array(8);
		chunkHead.set(latin1(kind));
		new DataView(chunkHead.buffer).setUint32(4, body.length, true);
		return join(chunkHead, body, new Uint8Array(body.length % 2));
	};
	const oldHeader = chunkList.find(chunk => chunk.kind === 'VP8X');
	const header = oldHeader ? new Uint8Array(bytes.subarray(oldHeader.from, oldHeader.to)) : new Uint8Array(10);
	if (!oldHeader) {
		const lossless = chunkList.find(chunk => chunk.kind === 'VP8L');
		const putSize = (at: number, value: number) => {
			header[at] = (value - 1) & 255;
			header[at + 1] = ((value - 1) >> 8) & 255;
			header[at + 2] = (value - 1) >> 16;
		};
		putSize(4, fresh.w);
		putSize(7, fresh.h);
		if (lossless && bytes[lossless.from + 4] & 16) {
			header[0] |= 16;
		}
	}
	header[0] |= 8;
	const file = join(
		bytes.subarray(0, 12),
		chunk('VP8X', header),
		...chunkList.filter(chunk => chunk !== oldHeader).map(chunk => bytes.subarray(chunk.at, chunk.end)),
		chunk('EXIF', exif),
	);
	new DataView(file.buffer).setUint32(4, file.length - 8, true);
	return file;
}
export interface Fresh {
	w: number;
	h: number;
	/** Something was covered or cut away on purpose: no older picture may stay in the file. */
	hidden: boolean;
}
/** Puts what the old file said about the picture into the one that was drawn anew. */
export function withMetadata(bytes: Uint8Array, type: Type, oldBytes: Uint8Array, oldType: Type | undefined, fresh: Fresh): Uint8Array {
	const oldExif = exifIn(oldBytes, oldType);
	let exif: Uint8Array | undefined;
	try {
		exif = oldExif && exifForRedrawn(oldExif, fresh.w, fresh.h, fresh.hidden);
	} catch {
		/* damaged, so there is nothing to keep of it */
	}
	if (type === 'jpg') {
		return jpegWith(bytes, oldBytes, oldType, exif);
	}
	if (type === 'png') {
		return pngWith(bytes, oldBytes, oldType, exif);
	}
	if (type === 'webp' && exif) {
		return webpWith(bytes, exif, fresh);
	}
	return bytes;
}
