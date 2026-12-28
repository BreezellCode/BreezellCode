import { Buffer } from './buffer';

/** `node:v8` for a browser: plain data as bytes. The bytes in it lie one after the other behind the rest, which is JSON. */

const HERE = '\u0000bytes';
export function serialize(value: unknown): Buffer {
	const parts: Uint8Array[] = [];
	let at = 0;
	const text = JSON.stringify(value, function (this: Record<string, unknown>, key: string, plain: unknown) {
		const given = this[key]; /* a Buffer is made into a list of numbers before it comes here */
		if (!ArrayBuffer.isView(given)) {
			return plain;
		}
		const bytes = new Uint8Array(given.buffer, given.byteOffset, given.byteLength);
		parts.push(bytes);
		at += bytes.length;
		return { [HERE]: [at - bytes.length, bytes.length] };
	});
	const head = Buffer.from(text, 'utf8');
	const size = Buffer.alloc(4);
	size.writeUInt32LE(head.length);
	return Buffer.concat([size, head, ...parts]);
}
export function deserialize(given: Uint8Array): unknown {
	const bytes = Buffer.from(given.buffer as ArrayBuffer, given.byteOffset, given.byteLength);
	const start = 4 + bytes.readUInt32LE(0);
	return JSON.parse(bytes.toString('utf8', 4, start), (_key, value: Record<string, [number, number]> | null) => {
		const place = value && typeof value === 'object' ? value[HERE] : undefined;
		return place ? new Uint8Array(bytes.subarray(start + place[0], start + place[0] + place[1])) : value;
	}) as unknown;
}
