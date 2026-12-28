import { Buffer } from 'buffer';

/*
 * Node's Buffer for a browser. The package turns text into bytes and back one letter at a time, which
 * a sheet of some megabytes feels: whole UTF-8 texts go through the engine's own coders instead.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const isUtf8 = (encoding: unknown): boolean => encoding === undefined || /^utf-?8$/i.test(String(encoding));

const { from, prototype } = Buffer;
const { toString } = prototype;
const viewOf = (bytes: Uint8Array): Buffer => from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);

Buffer.from = function (value: unknown, encoding?: unknown, length?: unknown): Buffer {
	return typeof value === 'string' && isUtf8(encoding) ? viewOf(encoder.encode(value)) : from(value as never, encoding as never, length as never);
} as typeof Buffer.from;
prototype.toString = function (this: Buffer, encoding?: BufferEncoding, start?: number, end?: number): string {
	return isUtf8(encoding) ? decoder.decode(this.subarray(start ?? 0, end ?? this.length)) : toString.call(this, encoding, start, end);
};

export { Buffer };
