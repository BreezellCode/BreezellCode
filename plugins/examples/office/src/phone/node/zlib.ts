import { deflateSync as deflateRaw, gzipSync as gzip, Inflate, Unzlib, zlibSync } from 'fflate';
import { Buffer } from './buffer';

/** The part of `node:zlib` that the workers use, done by fflate. */

type Level = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
interface PackOptions {
	level?: number;
}
interface UnpackOptions {
	/** More than this is a fault: a small file can unpack to more than there is memory for. */ maxOutputLength?: number;
	/** `Z_SYNC_FLUSH`: a stream that breaks off gives what it has. */ finishFlush?: number;
}
export const constants = { Z_SYNC_FLUSH: 2 };
const PART = 1 << 16;

const asBuffer = (bytes: Uint8Array): Buffer => Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);
const levelOf = (options?: PackOptions): { level: Level } => ({ level: (options?.level ?? 6) as Level });

function unpack(Stream: typeof Inflate | typeof Unzlib, packed: Uint8Array, options: UnpackOptions = {}): Buffer {
	const most = options.maxOutputLength ?? Infinity;
	const parts: Uint8Array[] = [];
	let length = 0;
	const stream = new Stream(part => {
		length += part.length;
		if (length > most) {
			throw new RangeError('Cannot create a Buffer larger than asked for');
		}
		parts.push(part);
	});
	const mayBreakOff = options.finishFlush === constants.Z_SYNC_FLUSH;
	for (let at = 0; at < packed.length; at += PART) {
		stream.push(packed.subarray(at, at + PART), !mayBreakOff && at + PART >= packed.length);
	}
	return Buffer.concat(parts, length);
}

export const inflateRawSync = (packed: Uint8Array, options?: UnpackOptions): Buffer => unpack(Inflate, packed, options);
export const inflateSync = (packed: Uint8Array, options?: UnpackOptions): Buffer => unpack(Unzlib, packed, options);
export const deflateRawSync = (bytes: Uint8Array, options?: PackOptions): Buffer => asBuffer(deflateRaw(bytes, levelOf(options)));
export const deflateSync = (bytes: Uint8Array, options?: PackOptions): Buffer => asBuffer(zlibSync(bytes, levelOf(options)));
export const gzipSync = (bytes: Uint8Array, options?: PackOptions): Buffer => asBuffer(gzip(bytes, levelOf(options)));

let table: Uint32Array | undefined;
export function crc32(bytes: Uint8Array): number {
	table ??= Uint32Array.from({ length: 256 }, (_, index) => {
		let value = index;
		for (let bit = 0; bit < 8; bit++) {
			value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		}
		return value;
	});
	let sum = -1;
	for (const byte of bytes) {
		sum = table[(sum ^ byte) & 255] ^ (sum >>> 8);
	}
	return ~sum >>> 0;
}
