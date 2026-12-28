import { createHash } from 'node:crypto';
import { Cfb, writeCfb } from '../core/cfb';
import { Problem } from '../core/problem';

/** The records of old Excel files ([MS-XLS]): a number, a length, and at most 8224 bytes; what is longer goes on in records of the kind "continue". */
export interface BiffRecord {
	id: number;
	at: number;
	data: Buffer;
	/** The pieces that go on from it. */ more?: Buffer[];
}
const CONTINUE = 0x3c;
const ENCODINGS: Record<number, string> = {
	437: 'ibm437',
	850: 'ibm850',
	866: 'ibm866',
	874: 'windows-874',
	932: 'shift_jis',
	936: 'gbk',
	949: 'euc-kr',
	950: 'big5',
	1200: 'utf-16le',
	10000: 'macintosh',
	32768: 'macintosh',
	65001: 'utf-8',
};
/** Reads texts of one byte a letter as the file's own language has them. */
export function decoder(page: number): (b: Buffer) => string {
	const encoding = ENCODINGS[page] ?? (page >= 1250 && page <= 1258 ? `windows-${page}` : 'windows-1252');
	let textDecoder: TextDecoder;
	try {
		textDecoder = new TextDecoder(encoding);
	} catch {
		textDecoder = new TextDecoder('windows-1252');
	}
	return bytes => textDecoder.decode(bytes);
}

export function* records(bytes: Buffer, at = 0): Generator<BiffRecord> {
	let current: BiffRecord | undefined;
	while (at + 4 <= bytes.length) {
		const id = bytes.readUInt16LE(at);
		const length = bytes.readUInt16LE(at + 2);
		const data = bytes.subarray(at + 4, at + 4 + length);
		if (id === CONTINUE && current) {
			(current.more ??= []).push(data);
		} else {
			if (current) {
				yield current;
			}
			if (!id && !length) {
				return;
			}
			current = { id, at, data: data };
		}
		at += 4 + length;
	}
	if (current) {
		yield current;
	}
}

/** Reads on across the pieces of a record. A text that is cut by an end of a piece says anew there how wide its letters are. */
export class Reader {
	private readonly pieces: Buffer[];
	private pieceIndex = 0;
	private offset = 0;
	constructor(record: BiffRecord, at = 0) {
		this.pieces = [record.data, ...(record.more ?? [])];
		this.offset = at;
	}
	private get currentPiece(): Buffer {
		while (this.pieceIndex < this.pieces.length - 1 && this.offset >= this.pieces[this.pieceIndex].length) {
			this.offset -= this.pieces[this.pieceIndex].length;
			this.pieceIndex++;
		}
		return this.pieces[this.pieceIndex];
	}
	get done(): boolean {
		const length = this.currentPiece.length;
		return this.offset >= length;
	}
	bytes(count: number): Buffer {
		const pieces: Buffer[] = [];
		while (count > 0) {
			const piece = this.currentPiece;
			const part = piece.subarray(this.offset, this.offset + count);
			if (!part.length) {
				throw new RangeError('end');
			}
			pieces.push(part);
			this.offset += part.length;
			count -= part.length;
		}
		return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
	}
	u8(): number {
		return this.bytes(1)[0];
	}
	u16(): number {
		return this.bytes(2).readUInt16LE(0);
	}
	u32(): number {
		return this.bytes(4).readUInt32LE(0);
	}
	skip(count: number): void {
		while (count > 0) {
			const piece = this.currentPiece;
			const step = Math.min(count, piece.length - this.offset);
			if (step <= 0) {
				return;
			}
			this.offset += step;
			count -= step;
		}
	}
	/** `count` letters; `flags`: the byte that says how they are written, when it is not in front of them. */
	letters(count: number, flags = this.u8()): string {
		let text = '';
		while (count > 0) {
			const isWide = flags & 1;
			const piece = this.pieces[this.pieceIndex];
			const step = Math.max(0, Math.min(count, Math.floor((piece.length - this.offset) / (isWide ? 2 : 1))));
			if (step > 0) {
				text += piece.toString(isWide ? 'utf16le' : 'latin1', this.offset, this.offset + (isWide ? step * 2 : step));
				this.offset += isWide ? step * 2 : step;
				count -= step;
			}
			if (count > 0) {
				if (this.pieceIndex >= this.pieces.length - 1) {
					return text;
				}
				this.pieceIndex++;
				this.offset = 0;
				flags = this.u8();
			}
		}
		return text;
	}
	/** A text with its runs: from which letter on which font holds. */
	rich(count: number): { s: string; runs: { at: number; font: number }[] } {
		const flags = this.u8();
		const runCount = flags & 8 ? this.u16() : 0;
		const extraLength = flags & 4 ? this.u32() : 0;
		const text = this.letters(count, flags);
		const runs = Array.from({ length: runCount }, () => ({ at: this.u16(), font: this.u16() }));
		this.skip(extraLength);
		return { s: text, runs };
	}
}

// --- files with a password ---
/** RC4, which newer programs no longer bring along. */
function rc4(key: Buffer): () => number {
	const state = Uint8Array.from({ length: 256 }, (_, i) => i);
	let j = 0;
	for (let i = 0; i < 256; i++) {
		j = (j + state[i] + key[i % key.length]) & 255;
		[state[i], state[j]] = [state[j], state[i]];
	}
	let x = 0;
	let y = 0;
	return () => {
		x = (x + 1) & 255;
		y = (y + state[x]) & 255;
		[state[x], state[y]] = [state[y], state[x]];
		return state[(state[x] + state[y]) & 255];
	};
}
const decrypted = (key: Buffer, bytes: Buffer): Buffer => {
	const nextByte = rc4(key);
	return Buffer.from(bytes.map(value => value ^ nextByte()));
};
const littleEndian = (value: number): Buffer => {
	const bytes = Buffer.alloc(4);
	bytes.writeUInt32LE(value);
	return bytes;
};
const digest = (kind: string, ...parts: Buffer[]): Buffer => {
	const hash = createHash(kind);
	parts.forEach(part => hash.update(part));
	return hash.digest();
};
/** The number that old files keep instead of a password; many passwords have the same. */
export const shortHash = (pass: string): number => {
	let hash = 0;
	for (let i = pass.length - 1; i >= 0; i--) {
		hash = (((hash >> 14) & 1) | ((hash << 1) & 0x7fff)) ^ pass.charCodeAt(i);
	}
	return (((hash >> 14) & 1) | ((hash << 1) & 0x7fff)) ^ pass.length ^ 0xce4b;
};
/** Gives a byte of the stream back; asked for every place in turn, `length`: how long its record is. */
type Opener = (byte: number, at: number, length: number) => number;
const FILL = [0xbb, 0xff, 0xff, 0xba, 0xff, 0xff, 0xb9, 0x80, 0, 0xbe, 0x0f, 0, 0xbf, 0x0f, 0];
const rotated = (value: number, bits: number) => ((value << bits) | (value >> (8 - bits))) & 255;
/** How to read the stream, when the password is right; undefined when it is not. `null`: locked in a way this does not know. */
function opener(pass: Buffer, password: string): Opener | null | undefined {
	const kind = pass.length > 4 ? pass.readUInt16LE(0) : 0;
	if (!kind) {
		const check = pass.subarray(pass.length > 4 ? 2 : 0);
		const letters = [...password.slice(0, 15)].map(char => char.charCodeAt(0) & 255 || char.charCodeAt(0) >> 8);
		const keyBytes = [...letters, ...FILL].slice(0, 16).map((value, i) => rotated(value ^ check[i & 1], 2));
		return check.readUInt16LE(2) === shortHash(password)
			? (value, at, length) => rotated(value, 3) ^ keyBytes[(at + length) & 15]
			: undefined;
	}
	const major = pass.readUInt16LE(2);
	const word = Buffer.from(password, 'utf16le');
	const byBlocks = (key: (block: number) => Buffer): Opener => {
		let block = -1;
		let nextByte = () => 0;
		return (value, at) => {
			if (at >> 10 !== block) {
				block = at >> 10;
				nextByte = rc4(key(block));
			}
			return value ^ nextByte();
		};
	};
	if (major === 1) {
		const salt = pass.subarray(6, 22);
		const start = digest('md5', word).subarray(0, 5);
		const middle = digest('md5', ...Array.from({ length: 16 }, () => [start, salt]).flat()).subarray(0, 5);
		const key = (block: number) => digest('md5', middle, littleEndian(block));
		const opened = decrypted(key(0), pass.subarray(22, 54));
		return digest('md5', opened.subarray(0, 16)).equals(opened.subarray(16)) ? byBlocks(key) : undefined;
	}
	const headerLength = pass.readUInt32LE(10);
	const header = pass.subarray(14, 14 + headerLength);
	const verifier = pass.subarray(14 + headerLength);
	if (major < 2 || major > 4 || header.readUInt32LE(8) !== 0x6801) {
		return null;
	}
	const keyBits = header.readUInt32LE(16) || 40;
	const saltSize = verifier.readUInt32LE(0);
	const hashAt = 8 + saltSize + 16;
	const base = digest('sha1', verifier.subarray(4, 4 + saltSize), word);
	const key = (block: number) => {
		const key = digest('sha1', base, littleEndian(block)).subarray(0, keyBits / 8);
		return keyBits === 40 ? Buffer.concat([key, Buffer.alloc(11)]) : key;
	};
	const opened = decrypted(
		key(0),
		Buffer.concat([verifier.subarray(4 + saltSize, 20 + saltSize), verifier.subarray(hashAt, hashAt + 20)]),
	);
	return digest('sha1', opened.subarray(0, 16)).equals(opened.subarray(16)) ? byBlocks(key) : undefined;
}
/** The password of files that only guard their sheets: Excel opens them without asking. */
const USUAL = 'VelvetSweatshop';
const passwordRecord = (bytes: Buffer): BiffRecord | undefined => {
	let seen = 0;
	for (const record of records(bytes)) {
		if (record.id === 0x2f) {
			return record;
		}
		if (record.id === 0x85 || ++seen > 40) {
			return undefined;
		}
	}
	return undefined;
};
/** The stream with the workbook; files that serve two versions have both. */
export const streamOf = (container: Cfb): string | undefined =>
	container.names.find(name => /^workbook$/i.test(name)) ?? container.names.find(name => /^book$/i.test(name));
/** Whether a password has to be asked for. */
export const isLockedXls = (container: Cfb): boolean => {
	const name = streamOf(container);
	const record = name && passwordRecord(container.read(name));
	return !!record && !opener(record.data, USUAL);
};
/** The file without its password; `wrongPassword` when it is not the right one. */
export const unlockXls = (container: Cfb, password: string): Buffer => {
	const book = streamOf(container)!;
	return writeCfb(
		Object.fromEntries(
			container.names.map(name => [name, name === book ? opened(container.read(name), password) : container.read(name)]),
		),
	);
};
/** The stream as it is without its password. */
export function opened(bytes: Buffer, password = USUAL): Buffer {
	const record = passwordRecord(bytes);
	if (!record) {
		return bytes;
	}
	const openByte = opener(record.data, password);
	if (!openByte) {
		throw new Problem(openByte === null ? 'otherLock' : password === USUAL ? 'locked' : 'wrongPassword');
	}
	const plain = Buffer.from(bytes);
	const openRecords = new Set([0x809, 0x2f, 0xe1, 0x194, 0x195, 0x196, 0x138]);
	// Heads of records and some records lie open, but their bytes count.
	for (let at = 0; at + 4 <= bytes.length;) {
		const id = bytes.readUInt16LE(at);
		const length = bytes.readUInt16LE(at + 2);
		const end = Math.min(bytes.length, at + 4 + length);
		const lockedFrom = openRecords.has(id) ? end : at + (id === 0x85 ? 8 : 4);
		for (let i = at; i < end; i++) {
			const value = openByte(bytes[i], i, length);
			if (i >= lockedFrom) {
				plain[i] = value;
			}
		}
		if (id === 0x2f) {
			plain.writeUInt16LE(0xffff, at);
		}
		at = end;
	}
	return plain;
}
