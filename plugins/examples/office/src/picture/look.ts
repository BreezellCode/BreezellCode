import { orientation } from './exif';

/** What a picture file is, found from what is in it: names are often wrong. */
export type Type = 'png' | 'jpg' | 'gif' | 'webp' | 'bmp' | 'avif' | 'svg' | 'ico' | 'tif';
export interface Facts {
	type?: Type;
	/** Why it cannot be shown. */
	unshownReason?: 'empty' | 'heic' | 'raw' | 'other';
	/** Upright, as it is shown; 0 where only decoding it tells. */
	w: number;
	h: number;
	/** How the browser turns it (EXIF). */
	turned: number;
	moves?: boolean;
	/** May have places that can be seen through. */
	clear?: boolean;
	/** Has a colour profile other than sRGB. */
	profile?: boolean;
	/** One with more colours than sRGB. */
	wide?: boolean;
}
export const MIME: Record<Type, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	bmp: 'image/bmp',
	avif: 'image/avif',
	svg: 'image/svg+xml',
	ico: 'image/x-icon',
	tif: 'image/tiff',
};
/** The type that a name says. */
export const typeOf = (name: string): Type | undefined => {
	const extension = /[^.]*$/.exec(name)![0].toLowerCase();
	return extension === 'jpeg' || extension === 'jfif'
		? 'jpg'
		: extension === 'tiff'
			? 'tif'
			: extension in MIME
				? (extension as Type)
				: undefined;
};

const ascii = (bytes: Uint8Array, from: number, length: number): string => {
	let text = '';
	for (let i = from; i < Math.min(bytes.length, from + length); i++) {
		text += String.fromCharCode(bytes[i]);
	}
	return text;
};
const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
/** What a colour profile calls itself. */
const profileFacts = (profile: Uint8Array | string): Pick<Facts, 'profile' | 'wide'> => {
	const name = (typeof profile === 'string' ? profile : ascii(profile, 0, 4096)).replace(/\0/g, '');
	return /sRGB/i.test(name) ? {} : { profile: true, wide: /P3|Adobe ?RGB|ProPhoto|2020|2100|Wide|ACES|eciRGB/i.test(name) || undefined };
};

/** A part of a JPEG before its picture, with its FF, its kind and its length. */
export interface Segment {
	kind: number;
	at: number;
	end: number;
}
export function segments(bytes: Uint8Array): Segment[] {
	const parts: Segment[] = [];
	let at = 2;
	while (at + 4 <= bytes.length) {
		if (bytes[at] !== 0xff) {
			break;
		}
		const kind = bytes[at + 1];
		if (kind === 0xff) {
			at++;
			continue;
		}
		if (kind === 0xda || kind === 0xd9) {
			break;
		}
		const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
		if (end > bytes.length) {
			break;
		}
		parts.push({ kind, at, end });
		at = end;
	}
	return parts;
}
export const segmentIsNamed = (bytes: Uint8Array, segment: Segment, name: string): boolean =>
	ascii(bytes, segment.at + 4, name.length) === name;
export interface Chunk {
	kind: string;
	at: number;
	end: number;
	/** Its contents. */
	from: number;
	to: number;
}
export function chunks(bytes: Uint8Array, webp = false): Chunk[] {
	const found: Chunk[] = [];
	const data = view(bytes);
	let at = webp ? 12 : 8;
	while (at + 8 <= bytes.length) {
		const length = webp ? data.getUint32(at + 4, true) : data.getUint32(at);
		const kind = ascii(bytes, webp ? at : at + 4, 4);
		const end = webp ? at + 8 + length + (length % 2) : at + 12 + length;
		if (webp ? at + 8 + length > bytes.length : end > bytes.length) {
			break;
		}
		found.push({ kind, at, end: Math.min(end, bytes.length), from: at + 8, to: at + 8 + length });
		at = end;
	}
	return found;
}
/** The EXIF of a picture. */
export function exifIn(bytes: Uint8Array, type: Type | undefined): Uint8Array | undefined {
	if (type === 'jpg') {
		const segment = segments(bytes).find(part => part.kind === 0xe1 && segmentIsNamed(bytes, part, 'Exif\0'));
		return segment && bytes.subarray(segment.at + 10, segment.end);
	}
	if (type === 'png' || type === 'webp') {
		const chunk = chunks(bytes, type === 'webp').find(part => /^exif$/i.test(part.kind));
		return chunk && bytes.subarray(ascii(bytes, chunk.from, 5) === 'Exif\0' ? chunk.from + 6 : chunk.from, chunk.to);
	}
	return undefined;
}

/** `inflate` opens the colour profile of a PNG, where there is something to do it with. */
export function factsOf(bytes: Uint8Array, inflate?: (b: Uint8Array) => Uint8Array): Facts {
	let found: Facts;
	try {
		found = facts(bytes, inflate);
	} catch {
		/* it ends too early */
		return { unshownReason: 'other', w: 0, h: 0, turned: 1 };
	}
	if (found.type === 'png' || found.type === 'webp' || found.type === 'jpg') {
		found.turned = orientation(exifIn(bytes, found.type));
		if (found.turned > 4) {
			[found.w, found.h] = [found.h, found.w];
		}
	}
	return found;
}
const unshown = (not: Facts['unshownReason']): Facts => ({ unshownReason: not, w: 0, h: 0, turned: 1 });
function facts(bytes: Uint8Array, inflate?: (b: Uint8Array) => Uint8Array): Facts {
	const data = view(bytes);
	if (!bytes.length) {
		return unshown('empty');
	}
	const head = ascii(bytes, 0, 16);
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return jpegFacts(bytes, data);
	}
	if (head.startsWith('\x89PNG')) {
		return pngFacts(bytes, data, inflate);
	}
	if (/^GIF8[79]a/.test(head)) {
		return {
			type: 'gif',
			w: data.getUint16(6, true),
			h: data.getUint16(8, true),
			turned: 1,
			clear: true,
			moves: gifFrames(bytes) > 1 || undefined,
		};
	}
	if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') {
		return webpFacts(bytes, data);
	}
	if (head.startsWith('BM') && bytes.length > 26) {
		const isOldHeader = data.getUint32(14, true) === 12;
		return {
			type: 'bmp',
			turned: 1,
			w: isOldHeader ? data.getUint16(18, true) : Math.abs(data.getInt32(18, true)),
			h: isOldHeader ? data.getUint16(20, true) : Math.abs(data.getInt32(22, true)),
		};
	}
	if (head.slice(4, 8) === 'ftyp') {
		return heifFacts(bytes, data);
	}
	if (/^\0\0[\x01\x02]\0/.test(head) && bytes[4]) {
		return iconFacts(bytes);
	}
	if (/^(FUJIFILMCCD-RAW|IIU\0|IIR[OS]|MMOR)/.test(head) || (/^(II\*\0|MM\0\*)/.test(head) && isRaw(bytes, data, head))) {
		return unshown('raw');
	}
	if (/^(II[*+]\0|MM\0[*+])/.test(head)) {
		return { type: 'tif', w: 0, h: 0, turned: 1 };
	}
	const text = new TextDecoder().decode(bytes.subarray(0, 65536));
	const root = /^\uFEFF?\s*(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>|\s+)*<(?:\w+:)?svg\b([^>]*)/.exec(text);
	if (root) {
		return { type: 'svg', turned: 1, clear: true, ...drawingSize(root[1]) };
	}
	return unshown('other');
}
function jpegFacts(bytes: Uint8Array, data: DataView): Facts {
	const parts = segments(bytes);
	const frame = parts.find(part => part.kind >= 0xc0 && part.kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(part.kind));
	const [height, width] = frame ? [data.getUint16(frame.at + 5), data.getUint16(frame.at + 7)] : [0, 0];
	const profile = parts.find(part => part.kind === 0xe2 && segmentIsNamed(bytes, part, 'ICC_PROFILE\0'));
	return {
		type: 'jpg',
		turned: 1,
		w: width,
		h: height,
		...(profile && profileFacts(bytes.subarray(profile.at + 18, profile.end))),
		...(frame && bytes[frame.at + 9] === 4 ? { profile: true } : {}),
	};
}
function pngFacts(bytes: Uint8Array, data: DataView, inflate?: (b: Uint8Array) => Uint8Array): Facts {
	if (bytes.length < 33) {
		return { type: 'png', w: 0, h: 0, turned: 1 };
	}
	const chunkList = chunks(bytes);
	const bodyIndex = chunkList.findIndex(chunk => chunk.kind === 'IDAT');
	const headChunks = chunkList.slice(0, bodyIndex < 0 ? chunkList.length : bodyIndex);
	const has = (kind: string) => headChunks.find(chunk => chunk.kind === kind);
	const profile = has('iCCP');
	const colorCode = has('cICP');
	let profileInfo: Pick<Facts, 'profile' | 'wide'> = {};
	if (colorCode) {
		profileInfo = bytes[colorCode.from] === 1 ? {} : { profile: true, wide: true };
	} else if (profile) {
		const name = ascii(bytes, profile.from, 80).split('\0')[0];
		profileInfo = profileFacts(name);
		if (inflate) {
			try {
				profileInfo = profileFacts(inflate(bytes.subarray(profile.from + name.length + 2, profile.to)));
			} catch {
				/* the browser will not read it either */
			}
		}
	}
	return {
		type: 'png',
		w: data.getUint32(16),
		h: data.getUint32(20),
		turned: 1,
		moves: !!has('acTL') || undefined,
		clear: bytes[25] >= 4 || !!has('tRNS') || undefined,
		...profileInfo,
	};
}
function webpFacts(bytes: Uint8Array, data: DataView): Facts {
	const chunkList = chunks(bytes, true);
	const header = chunkList.find(chunk => chunk.kind === 'VP8X');
	const profile = chunkList.find(chunk => chunk.kind === 'ICCP');
	const image = chunkList.find(chunk => /^VP8[ L]$/.test(chunk.kind));
	const uint24 = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
	let width = 0;
	let height = 0;
	let clear = !!header && !!(bytes[header.from] & 16);
	if (header) {
		width = uint24(header.from + 4) + 1;
		height = uint24(header.from + 7) + 1;
	} else if (image?.kind === 'VP8L') {
		const packedSize = data.getUint32(image.from + 1, true);
		width = (packedSize & 0x3fff) + 1;
		height = ((packedSize >> 14) & 0x3fff) + 1;
		clear = !!((packedSize >> 28) & 1);
	} else if (image) {
		width = data.getUint16(image.from + 6, true) & 0x3fff;
		height = data.getUint16(image.from + 8, true) & 0x3fff;
	}
	return {
		type: 'webp',
		w: width,
		h: height,
		turned: 1,
		clear: clear || undefined,
		moves: (!!header && !!(bytes[header.from] & 2)) || undefined,
		...(profile && profileFacts(bytes.subarray(profile.from, profile.to))),
	};
}
/** AVIF, and what is made like it but not shown: HEIC, the raw files of some cameras. */
function heifFacts(bytes: Uint8Array, data: DataView): Facts {
	const brands = ascii(bytes, 8, Math.min(64, data.getUint32(0)) - 8);
	if (/avi[fs]/.test(brands)) {
		const head = ascii(bytes, 0, 4096);
		const sizeAt = head.indexOf('ispe');
		const colorAt = head.indexOf('colr');
		const nclx = colorAt > 0 && head.slice(colorAt + 4, colorAt + 8) === 'nclx' ? data.getUint16(colorAt + 8) : 1;
		return {
			type: 'avif',
			turned: 1,
			clear: true,
			moves: brands.startsWith('avis') || undefined,
			...(sizeAt > 0
				? /* a turn of the picture's own */ bytes[head.indexOf('irot') + 4] & 1 && head.includes('irot')
					? { w: data.getUint32(sizeAt + 12), h: data.getUint32(sizeAt + 8) }
					: { w: data.getUint32(sizeAt + 8), h: data.getUint32(sizeAt + 12) }
				: { w: 0, h: 0 }),
			...(nclx !== 1 && nclx !== 2 ? { profile: true, wide: true } : {}),
		};
	}
	return unshown(/crx /.test(brands) ? 'raw' : /hei|hev|mif1|msf1/.test(brands) ? 'heic' : 'other');
}
function iconFacts(bytes: Uint8Array): Facts {
	let width = 0;
	let height = 0;
	for (let iconIndex = 0; iconIndex < bytes[4] && 6 + iconIndex * 16 + 2 <= bytes.length; iconIndex++) {
		const entry = 6 + iconIndex * 16;
		width = Math.max(width, bytes[entry] || 256);
		height = Math.max(height, bytes[entry + 1] || 256);
	}
	return { type: 'ico', w: width, h: height, turned: 1, clear: true };
}
function gifFrames(bytes: Uint8Array): number {
	let at = 13 + (bytes[10] & 0x80 ? 3 << ((bytes[10] & 7) + 1) : 0);
	let frames = 0;
	const skipBlocks = () => {
		while (at < bytes.length && bytes[at]) {
			at += bytes[at] + 1;
		}
		at++;
	};
	while (at < bytes.length && frames < 2) {
		if (bytes[at] === 0x21) {
			at += 2;
			skipBlocks();
		} else if (bytes[at] === 0x2c) {
			frames++;
			at += 10 + (bytes[at + 9] & 0x80 ? 3 << ((bytes[at + 9] & 7) + 1) : 0) + 1;
			skipBlocks();
		} else {
			break;
		}
	}
	return frames;
}
/** The files of cameras are made like TIFF, too. */
function isRaw(bytes: Uint8Array, data: DataView, head: string): boolean {
	if (head.slice(8, 10) === 'CR') {
		return true;
	}
	const little = bytes[0] === 0x49;
	const listAt = bytes.length > 8 ? data.getUint32(4, little) : 0;
	if (listAt + 2 > bytes.length) {
		return false;
	}
	const fieldCount = data.getUint16(listAt, little);
	const tags = new Map<number, number>();
	for (let i = 0; i < fieldCount && listAt + 14 + i * 12 <= bytes.length; i++) {
		const fieldAt = listAt + 2 + i * 12;
		tags.set(data.getUint16(fieldAt, little), data.getUint32(fieldAt + 8, little));
	}
	return (
		tags.has(0xc612) ||
		(tags.has(0x14a) && tags.has(0x10f) && /NIKON|SONY|Canon|PENTAX|SAMSUNG|Hasselblad/i.test(ascii(bytes, tags.get(0x10f)!, 16)))
	);
}
/** A drawing without a size of its own is shown large: there are no pixels in it that could be counted. */
function drawingSize(tag: string): { w: number; h: number } {
	const attribute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)`).exec(tag)?.[1] ?? '';
	const UNITS: Record<string, number> = { '': 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
	const pixels = (text: string) => {
		const match = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(text);
		return match && UNITS[match[2].toLowerCase()] ? +match[1] * UNITS[match[2].toLowerCase()] : 0;
	};
	const width = pixels(attribute('width'));
	const height = pixels(attribute('height'));
	const viewBox = attribute('viewBox')
		.trim()
		.split(/[\s,]+/)
		.map(Number);
	const ratio = viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0 ? viewBox[2] / viewBox[3] : width && height ? width / height : 2;
	const whole = (size: number) => Math.max(1, Math.round(size));
	if (width && height) {
		return { w: whole(width), h: whole(height) };
	}
	if (width || height) {
		return { w: whole(width || height * ratio), h: whole(height || width / ratio) };
	}
	const longSide = Math.max(800, viewBox[2] || 0, viewBox[3] || 0);
	return ratio > 1 ? { w: whole(longSide), h: whole(longSide / ratio) } : { w: whole(longSide * ratio), h: whole(longSide) };
}
