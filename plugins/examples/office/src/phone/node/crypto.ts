import { cbc, ecb, gcm } from '@noble/ciphers/aes.js';
import { hmac } from '@noble/hashes/hmac.js';
import { md5, sha1 } from '@noble/hashes/legacy.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';
import { Buffer } from './buffer';

/** The part of `node:crypto` that the workers and the host use, done by noble (a browser's own answers later, not at once). */

const HASHES = { md5, sha1, sha256, sha384, sha512 };
type Input = Uint8Array | string;
const bytesOf = (value: Input): Uint8Array => (typeof value === 'string' ? Buffer.from(value, 'utf8') : value);
const asBuffer = (bytes: Uint8Array): Buffer => Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);
const hashNamed = (name: string): (typeof HASHES)['sha256'] => {
	const hash = HASHES[name.toLowerCase().replace(/-/g, '') as keyof typeof HASHES];
	if (!hash) {
		throw new Error(`Digest method not supported: ${name}`);
	}
	return hash as (typeof HASHES)['sha256'];
};

interface Running {
	update(bytes: Uint8Array): unknown;
	digest(): Uint8Array;
}
class Digest {
	constructor(private readonly running: Running) {}
	update(value: Input): this {
		this.running.update(bytesOf(value));
		return this;
	}
	digest(): Buffer;
	digest(encoding: BufferEncoding): string;
	digest(encoding?: BufferEncoding): Buffer | string {
		const bytes = asBuffer(this.running.digest());
		return encoding ? bytes.toString(encoding) : bytes;
	}
}
export const createHash = (name: string): Digest => new Digest(hashNamed(name).create());
export const createHmac = (name: string, key: Uint8Array): Digest => new Digest(hmac.create(hashNamed(name), key));

const TAG = 16;
/** All of it is worked on at the end, where Node gives it back in parts. */
class Cipher {
	private readonly parts: Uint8Array[] = [];
	private padding = true;
	private tag?: Buffer;
	constructor(
		private readonly mode: string,
		private readonly key: Uint8Array,
		private readonly iv: Uint8Array | null,
		private readonly decrypts: boolean,
	) {}
	setAutoPadding(on: boolean): this {
		this.padding = on;
		return this;
	}
	setAuthTag(tag: Uint8Array): this {
		this.tag = Buffer.from(tag);
		return this;
	}
	getAuthTag(): Buffer {
		return this.tag!;
	}
	update(bytes: Uint8Array): Buffer {
		this.parts.push(bytes);
		return Buffer.alloc(0);
	}
	final(): Buffer {
		const bytes = Buffer.concat(this.parts);
		if (this.mode === 'gcm') {
			const cipher = gcm(this.key, this.iv!);
			if (this.decrypts) {
				return asBuffer(cipher.decrypt(Buffer.concat([bytes, this.tag!])));
			}
			const sealed = asBuffer(cipher.encrypt(bytes));
			this.tag = sealed.subarray(sealed.length - TAG);
			return sealed.subarray(0, sealed.length - TAG);
		}
		const options = { disablePadding: !this.padding };
		const cipher = this.mode === 'ecb' ? ecb(this.key, options) : cbc(this.key, this.iv!, options);
		return asBuffer(this.decrypts ? cipher.decrypt(bytes) : cipher.encrypt(bytes));
	}
}
const cipherNamed = (name: string, key: Uint8Array, iv: Uint8Array | null, decrypts: boolean): Cipher => {
	const [, bits, mode] = /^aes-(128|192|256)-(cbc|ecb|gcm)$/.exec(name) ?? [];
	if (!mode || key.length * 8 !== +bits) {
		throw new Error(`Unknown cipher: ${name}`);
	}
	return new Cipher(mode, key, iv, decrypts);
};
export const createCipheriv = (name: string, key: Uint8Array, iv: Uint8Array | null): Cipher => cipherNamed(name, key, iv, false);
export const createDecipheriv = (name: string, key: Uint8Array, iv: Uint8Array | null): Cipher => cipherNamed(name, key, iv, true);

export const scryptSync = (password: Input, salt: Input, length: number): Buffer =>
	asBuffer(scrypt(bytesOf(password), bytesOf(salt), { N: 16384, r: 8, p: 1, dkLen: length }));
export const randomBytes = (length: number): Buffer => asBuffer(crypto.getRandomValues(new Uint8Array(length)));
export const timingSafeEqual = (first: Uint8Array, second: Uint8Array): boolean => {
	let differences = first.length ^ second.length;
	first.forEach((byte, index) => (differences |= byte ^ second[index]));
	return differences === 0;
};
