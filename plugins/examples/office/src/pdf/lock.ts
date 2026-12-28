import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
	PDFArray,
	PDFBool,
	PDFCatalog,
	PDFContext,
	PDFDict,
	PDFDocument,
	PDFHeader,
	PDFHexString,
	PDFInvalidObject,
	PDFName,
	PDFObject,
	PDFPageLeaf,
	PDFPageTree,
	PDFParser,
	PDFRawStream,
	PDFRef,
	PDFStream,
	PDFString,
} from '@cantoo/pdf-lib';
import { Problem } from '../core/problem';
import { numberOf, pdfName } from './objects';

/** PDFs with a password (ISO 32000, 7.6): every text and every stream in the file is encrypted by itself, what holds them together is not. Read in all the ways of the standard handler, written the way the file was, or in the present one (AES-256) when a password is set here. */
type Way = 'none' | 'rc4' | 'aes' | 'aes256';
/** The protection of a file as its own dictionary says it, and the key once it is open. Plain data, so that a password set by hand can be done again; the password itself is never kept. */
export interface Seal {
	r: number;
	o: Uint8Array;
	u: Uint8Array;
	oe?: Uint8Array;
	ue?: Uint8Array;
	perms?: Uint8Array;
	p: number;
	bits: number;
	streams: Way;
	strings: Way;
	meta: boolean;
	id: Uint8Array;
	key: Uint8Array;
	/** Opened with the password that lifts all limits. */ owner: boolean;
}
export interface Rights {
	print: boolean;
	change: boolean;
	copy: boolean;
	note: boolean;
	fill: boolean;
	arrange: boolean;
	owner: boolean;
}
export const ALL: Rights = { print: true, change: true, copy: true, note: true, fill: true, arrange: true, owner: true };
export function rights(seal: Seal | undefined): Rights {
	if (!seal || seal.owner) {
		return ALL;
	}
	const allows = (bit: number) => ((seal.p >> (bit - 1)) & 1) === 1;
	const change = allows(4);
	const note = allows(6);
	return {
		print: allows(3),
		change,
		copy: allows(5),
		note,
		fill: note || (seal.r >= 3 && allows(9)),
		arrange: change || (seal.r >= 3 && allows(11)),
		owner: false,
	};
}

const PADDING = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const EMPTY = Buffer.alloc(0);
const md5 = (...parts: Uint8Array[]): Buffer => {
	const hash = createHash('md5');
	parts.forEach(part => hash.update(part));
	return hash.digest();
};
const sha2 = (bits: number, ...parts: Uint8Array[]): Buffer => {
	const hash = createHash(`sha${bits}`);
	parts.forEach(part => hash.update(part));
	return hash.digest();
};
/** Not in every build of node any more. */
export function rc4(key: Uint8Array, data: Uint8Array): Buffer {
	const state = new Uint8Array(256);
	const result = Buffer.allocUnsafe(data.length);
	for (let i = 0; i < 256; i++) {
		state[i] = i;
	}
	for (let i = 0, j = 0; i < 256; i++) {
		const swapped = state[i];
		j = (j + swapped + key[i % key.length]) & 255;
		state[i] = state[j];
		state[j] = swapped;
	}
	for (let pos = 0, i = 0, j = 0; pos < data.length; pos++) {
		i = (i + 1) & 255;
		const first = state[i];
		j = (j + first) & 255;
		const second = state[j];
		state[i] = second;
		state[j] = first;
		result[pos] = data[pos] ^ state[(first + second) & 255];
	}
	return result;
}
const aesCbc = (key: Uint8Array, iv: Uint8Array, data: Uint8Array, decrypts: boolean): Buffer => {
	const cipher = (decrypts ? createDecipheriv : createCipheriv)(`aes-${key.length * 8}-cbc`, key, iv);
	cipher.setAutoPadding(false);
	return Buffer.concat([cipher.update(data), cipher.final()]);
};
const aesDecrypt = (key: Uint8Array, data: Uint8Array): Uint8Array => {
	const length = data.length - (data.length % 16);
	if (length < 32) {
		return EMPTY;
	}
	const clear = aesCbc(key, data.subarray(0, 16), data.subarray(16, length), true);
	const padding = clear[clear.length - 1];
	return clear.subarray(0, padding >= 1 && padding <= 16 ? clear.length - padding : clear.length);
};
const aesEncrypt = (key: Uint8Array, data: Uint8Array): Uint8Array => {
	const iv = randomBytes(16);
	const padding = 16 - (data.length % 16);
	return Buffer.concat([iv, aesCbc(key, iv, Buffer.concat([data, Buffer.alloc(padding, padding)]), false)]);
};

const oldPassword = (password: string): Buffer => Buffer.concat([Buffer.from(password, 'latin1'), PADDING]).subarray(0, 32);
const newPassword = (password: string): Buffer => Buffer.from(password.normalize('NFKC'), 'utf8').subarray(0, 127);
const littleEndian = (value: number): Buffer => {
	const buffer = Buffer.alloc(4);
	buffer.writeInt32LE(value | 0);
	return buffer;
};
/** The slow hash of revision 6; revision 5 has only its first step. */
function hash(revision: number, password: Uint8Array, salt: Uint8Array, userEntry: Uint8Array): Buffer {
	let key = sha2(256, password, salt, userEntry);
	if (revision < 6) {
		return key;
	}
	for (let round = 0, lastByte = 0; round < 64 || lastByte > round - 32; round++) {
		const block = Buffer.concat([password, key, userEntry]);
		const encrypted = aesCbc(key.subarray(0, 16), key.subarray(16, 32), Buffer.concat(Array.from({ length: 64 }, () => block)), false);
		let remainder = 0;
		for (let index = 0; index < 16; index++) {
			remainder += encrypted[index];
		}
		key = sha2([256, 384, 512][remainder % 3], encrypted);
		lastByte = encrypted[encrypted.length - 1];
	}
	return key.subarray(0, 32);
}
const startsAlike = (first: Uint8Array, second: Uint8Array, length: number): boolean =>
	first.length >= length && second.length >= length && Buffer.compare(first.subarray(0, length), second.subarray(0, length)) === 0;
function userKey(seal: Seal, password: Uint8Array): Buffer | undefined {
	let key = md5(
		password,
		seal.o.subarray(0, 32),
		littleEndian(seal.p),
		seal.id,
		seal.r >= 4 && !seal.meta ? Buffer.alloc(4, 255) : EMPTY,
	);
	const length = seal.r === 2 ? 5 : seal.bits / 8;
	if (seal.r >= 3) {
		for (let round = 0; round < 50; round++) {
			key = md5(key.subarray(0, length));
		}
	}
	key = key.subarray(0, length);
	if (seal.r === 2) {
		return startsAlike(rc4(key, PADDING), seal.u, 32) ? key : undefined;
	}
	let check = rc4(key, md5(PADDING, seal.id));
	for (let round = 1; round < 20; round++) {
		check = rc4(
			key.map(byte => byte ^ round),
			check,
		);
	}
	return startsAlike(check, seal.u, 16) ? key : undefined;
}
/** The key, when the password is one of the two that open the file. */
function keyFor(seal: Seal, password: string): { key: Uint8Array; owner: boolean } | undefined {
	if (seal.r >= 5) {
		const newForm = newPassword(password);
		const userEntry = seal.u.subarray(0, 48);
		const open = (entry: Uint8Array, wrapped: Uint8Array | undefined, userPart: Uint8Array) =>
			startsAlike(hash(seal.r, newForm, entry.subarray(32, 40), userPart), entry, 32) && wrapped
				? aesCbc(hash(seal.r, newForm, entry.subarray(40, 48), userPart), Buffer.alloc(16), wrapped.subarray(0, 32), true)
				: undefined;
		const ownerKey = open(seal.o, seal.oe, userEntry);
		const key = ownerKey ?? open(seal.u, seal.ue, EMPTY);
		return key && { key, owner: !!ownerKey };
	}
	let ownerHash = md5(oldPassword(password));
	const length = seal.r === 2 ? 5 : seal.bits / 8;
	if (seal.r >= 3) {
		for (let round = 0; round < 50; round++) {
			ownerHash = md5(ownerHash);
		}
	}
	ownerHash = ownerHash.subarray(0, length);
	let userPassword: Buffer = Buffer.from(seal.o.subarray(0, 32));
	for (let round = seal.r === 2 ? 0 : 19; round >= 0; round--) {
		userPassword = rc4(
			ownerHash.map(byte => byte ^ round),
			userPassword,
		);
	}
	const ownerKey = userKey(seal, userPassword);
	const key = ownerKey ?? userKey(seal, oldPassword(password));
	return key && { key, owner: !!ownerKey };
}

const bytesOf = (object: PDFObject | undefined): Uint8Array =>
	object instanceof PDFString || object instanceof PDFHexString ? object.asBytes() : EMPTY;
/** What the file says about its protection; undefined when it has none. */
async function readSeal(file: Uint8Array): Promise<Seal | undefined> {
	const context = await PDFParser.forBytesWithOptions(file, Infinity).parseDocument();
	const encryption = context.lookup(context.trailerInfo.Encrypt);
	if (!(encryption instanceof PDFDict)) {
		return undefined;
	}
	const version = numberOf(encryption.lookup(pdfName('V')), 0);
	const revision = numberOf(encryption.lookup(pdfName('R')), 0);
	const fileIds = context.lookup(context.trailerInfo.ID);
	if (String(encryption.lookup(pdfName('Filter'))) !== '/Standard' || ![1, 2, 4, 5].includes(version) || revision < 2 || revision > 6) {
		throw new Problem('pdfLock');
	}
	const wayOf = (key: string): Way => {
		if (version < 4) {
			return 'rc4';
		}
		const filterName = encryption.lookup(pdfName(key));
		const filters = encryption.lookup(pdfName('CF'));
		const filter = filterName instanceof PDFName && filters instanceof PDFDict ? filters.lookup(filterName) : undefined;
		const method = filter instanceof PDFDict ? String(filter.lookup(pdfName('CFM'))) : '';
		return method === '/AESV3' ? 'aes256' : method === '/AESV2' ? 'aes' : method === '/V2' ? 'rc4' : 'none';
	};
	const encryptsMetadata = encryption.lookup(pdfName('EncryptMetadata'));
	const streams = wayOf('StmF');
	return {
		r: revision,
		o: bytesOf(encryption.lookup(pdfName('O'))),
		u: bytesOf(encryption.lookup(pdfName('U'))),
		oe: version === 5 ? bytesOf(encryption.lookup(pdfName('OE'))) : undefined,
		ue: version === 5 ? bytesOf(encryption.lookup(pdfName('UE'))) : undefined,
		perms: version === 5 ? bytesOf(encryption.lookup(pdfName('Perms'))) : undefined,
		p: numberOf(encryption.lookup(pdfName('P')), -1) | 0,
		bits: version === 1 ? 40 : version === 4 ? 128 : numberOf(encryption.lookup(pdfName('Length')), 40),
		streams,
		strings: wayOf('StrF'),
		meta: !(encryptsMetadata instanceof PDFBool && !encryptsMetadata.asBoolean()),
		id: fileIds instanceof PDFArray ? bytesOf(fileIds.lookup(0)) : EMPTY,
		key: EMPTY,
		owner: false,
	};
}
/** Opens a protected file. Undefined when it has no protection after all; `pdfPassword` when this is not the password. */
export async function unlock(file: Uint8Array, password: string): Promise<Seal | undefined> {
	const found = await readSeal(file);
	if (!found) {
		return undefined;
	}
	const opened = keyFor(found, password);
	if (!opened) {
		throw new Problem('pdfPassword');
	}
	return { ...found, ...opened };
}
/** A new protection: a password to open the file, one that lifts the limits, or both. */
export function seal(password: string, owner: string, rights: Partial<Rights>): Seal {
	const key = randomBytes(32);
	const wrapKey = (password: Buffer, userPart: Uint8Array): [Buffer, Buffer] => {
		const salt = randomBytes(16);
		return [
			Buffer.concat([hash(6, password, salt.subarray(0, 8), userPart), salt]),
			aesCbc(hash(6, password, salt.subarray(8), userPart), Buffer.alloc(16), key, false),
		];
	};
	const [userEntry, userKeyEntry] = wrapKey(newPassword(password), EMPTY);
	const [ownerEntry, ownerKeyEntry] = wrapKey(newPassword(owner || randomBytes(24).toString('hex')), userEntry);
	const forbid = (allowed: boolean | undefined, ...bits: number[]) =>
		allowed === false ? bits.reduce((mask, bit) => mask | (1 << (bit - 1)), 0) : 0;
	const permissions =
		~(
			3 |
			forbid(rights.print, 3, 12) |
			forbid(rights.change, 4, 11) |
			forbid(rights.copy, 5) |
			forbid(rights.note, 6) |
			forbid(rights.fill, 9)
		) | 0;
	return {
		r: 6,
		o: ownerEntry,
		u: userEntry,
		oe: ownerKeyEntry,
		ue: userKeyEntry,
		perms: aesCbc(
			key,
			Buffer.alloc(16),
			Buffer.concat([littleEndian(permissions), Buffer.from([255, 255, 255, 255, 84, 97, 100, 98]), randomBytes(4)]),
			false,
		),
		p: permissions,
		bits: 256,
		streams: 'aes256',
		strings: 'aes256',
		meta: true,
		id: EMPTY,
		key,
		owner: true,
	};
}

function crypt(seal: Seal, way: Way, ref: PDFRef, data: Uint8Array, decrypts: boolean): Uint8Array {
	if (way === 'none') {
		return data;
	}
	if (way === 'aes256') {
		return (decrypts ? aesDecrypt : aesEncrypt)(seal.key, data);
	}
	const { objectNumber: number, generationNumber: generation } = ref;
	const key = md5(
		seal.key,
		Buffer.from([number & 255, (number >> 8) & 255, (number >> 16) & 255, generation & 255, (generation >> 8) & 255]),
		way === 'aes' ? Buffer.from('sAlT') : EMPTY,
	).subarray(0, Math.min(16, seal.key.length + 5));
	return way === 'aes' ? (decrypts ? aesDecrypt : aesEncrypt)(key, data) : rc4(key, data);
}
/** Streams that lie open in a protected file. */
const isOpenStream = (seal: Seal, dict: PDFDict): boolean => {
	const type = dict.lookup(pdfName('Type'));
	if (type === pdfName('XRef') || (type === pdfName('Metadata') && !seal.meta)) {
		return true;
	}
	const filter = dict.lookup(pdfName('Filter'));
	return filter === pdfName('Crypt') || (filter instanceof PDFArray && filter.asArray().includes(pdfName('Crypt')));
};
const hexString = (data: Uint8Array): PDFHexString =>
	PDFHexString.of(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('hex'));

/** Reads a protected file as if it were open: each text and stream is decrypted where it is read. */
class Opened extends PDFParser {
	constructor(
		file: Uint8Array,
		private readonly s: Seal,
		adds: boolean,
	) {
		super(file, Infinity, false, false, false, undefined, adds);
	}
	protected override parseString(ref?: PDFRef): PDFString {
		const string = super.parseString();
		return ref ? (hexString(crypt(this.s, this.s.strings, ref, string.asBytes(), true)) as unknown as PDFString) : string;
	}
	protected override parseHexString(ref?: PDFRef): PDFHexString {
		const string = super.parseHexString();
		return ref ? hexString(crypt(this.s, this.s.strings, ref, string.asBytes(), true)) : string;
	}
	protected override parseDictOrStream(ref?: PDFRef): PDFDict | PDFStream {
		const object = super.parseDictOrStream(ref);
		return ref && object instanceof PDFRawStream && !isOpenStream(this.s, object.dict)
			? PDFRawStream.of(object.dict, crypt(this.s, this.s.streams, ref, object.contents, true))
			: object;
	}
}
/** A document made of objects that were put together here. */
export const documentOf = (context: PDFContext): PDFDocument =>
	new (PDFDocument as unknown as new (c: PDFContext, ignore: boolean, stamp: boolean, xfa: boolean) => PDFDocument)(
		context,
		true,
		false,
		true,
	);
/** The document of a protected file, to read or to add to. */
export async function openSealed(file: Uint8Array, seal: Seal, adds: boolean): Promise<PDFDocument> {
	const context = await new Opened(file, seal, adds).parseDocument();
	context.isDecrypted = true;
	const encryption = context.trailerInfo.Encrypt;
	const doc = documentOf(context);
	if (adds) {
		doc.takeSnapshot();
	}
	encryptionOf.set(doc, encryption);
	return doc;
}
/** Where the protection stands in a file that is added to. */
const encryptionOf = new WeakMap<PDFDocument, PDFObject | undefined>();

const METHODS: Record<Way, string> = { none: 'Identity', rc4: 'V2', aes: 'AESV2', aes256: 'AESV3' };
function encryptionDict(context: PDFContext, seal: Seal): PDFDict {
	const filterName = (way: Way) => (way === 'none' ? 'Identity' : way === seal.streams ? 'StdCF' : 'StrCF');
	const filters: Record<string, unknown> = {};
	if (seal.r >= 4) {
		for (const way of [seal.strings, seal.streams]) {
			if (way !== 'none') {
				filters[filterName(way)] = { AuthEvent: 'DocOpen', CFM: METHODS[way], Length: seal.bits / 8 };
			}
		}
	}
	const dict = context.obj({
		Filter: 'Standard',
		V: seal.r >= 5 ? 5 : seal.r === 4 ? 4 : seal.r === 3 ? 2 : 1,
		R: seal.r,
		Length: seal.bits,
		P: seal.p,
		...(seal.r >= 4
			? {
					CF: filters,
					StmF: filterName(seal.streams),
					StrF: filterName(seal.strings),
					...(seal.meta ? {} : { EncryptMetadata: false }),
				}
			: {}),
	} as never) as unknown as PDFDict;
	for (const [key, value] of [
		['O', seal.o],
		['U', seal.u],
		['OE', seal.oe],
		['UE', seal.ue],
		['Perms', seal.perms],
	] as const) {
		if (value?.length) {
			dict.set(pdfName(key), hexString(value));
		}
	}
	return dict;
}
/** Writes a document with its protection. `whole`: as a new file, not behind the bytes there were. */
export async function saveSealed(doc: PDFDocument, seal: Seal, options: { whole: boolean; packed?: boolean }): Promise<Uint8Array> {
	await doc.flush();
	const { context } = doc;
	const kept = !options.whole && encryptionOf.get(doc);
	const packed = !!(options.packed ?? context.pdfFileDetails.useObjectStreams);
	const encryption = kept || context.register(encryptionDict(context, seal));
	if (seal.r >= 5 && options.whole) {
		markNewer(doc);
	}
	if (options.whole && seal.id.length) {
		context.trailerInfo.ID = context.obj([hexString(seal.id), hexString(seal.id)]);
	}
	context.trailerInfo.Encrypt = encryption;
	const encryptObject = (object: PDFObject, ref: PDFRef, depth = 0): PDFObject => {
		if (object instanceof PDFString || object instanceof PDFHexString) {
			return hexString(crypt(seal, seal.strings, ref, object.asBytes(), false));
		}
		if (depth > 60) {
			return object;
		}
		if (object instanceof PDFArray) {
			for (let index = 0; index < object.size(); index++) {
				const item = object.get(index);
				const locked = encryptObject(item, ref, depth + 1);
				if (locked !== item) {
					object.set(index, locked);
				}
			}
		} else if (object instanceof PDFDict) {
			const signature = object.get(pdfName('Type')) === pdfName('Sig');
			for (const [key, item] of object.entries()) {
				if (signature && key === pdfName('Contents')) {
					continue;
				}
				const locked = encryptObject(item, ref, depth + 1);
				if (locked !== item) {
					object.set(key, locked);
				}
			}
		}
		return object;
	};
	const isSaved = (ref: PDFRef) => options.whole || !context.snapshot || context.snapshot.shouldSave(ref.objectNumber);
	for (const [ref, object] of context.enumerateIndirectObjects()) {
		if (ref === encryption || !isSaved(ref)) {
			continue;
		}
		if (object instanceof PDFStream) {
			encryptObject(object.dict, ref);
		} else if (
			!packed ||
			object instanceof PDFCatalog ||
			object instanceof PDFPageTree ||
			object instanceof PDFPageLeaf ||
			ref.generationNumber ||
			object instanceof PDFInvalidObject ||
			(object instanceof PDFDict && object.lookup(pdfName('Type')) === pdfName('Sig'))
		) {
			const locked = encryptObject(object, ref);
			if (locked !== object) {
				context.assign(ref, locked);
			}
		}
	}
	const openStreams = new Set<string>();
	for (const [ref, object] of context.enumerateIndirectObjects()) {
		if (object instanceof PDFStream && isOpenStream(seal, object.dict)) {
			openStreams.add(ref.tag);
		}
	}
	(context as { security?: unknown }).security = {
		getEncryptFn: (number: number, generation: number) => (data: Uint8Array) =>
			openStreams.has(PDFRef.of(number, generation).tag)
				? data
				: crypt(seal, seal.streams, PDFRef.of(number, generation), data, false),
	};
	return doc.save({
		updateFieldAppearances: false,
		addDefaultPage: false,
		useObjectStreams: packed,
		...(options.whole ? { rewrite: true } : {}),
	});
}
/** AES-256 came with PDF 2.0; a file of an earlier version says that it uses it. */
function markNewer(doc: PDFDocument): void {
	const { context } = doc;
	const version = context.header.getVersionString();
	if (parseFloat(version) >= 2) {
		return;
	}
	if (parseFloat(version) < 1.7) {
		context.header = PDFHeader.forVersion(1, 7);
	}
	const existing = doc.catalog.lookup(pdfName('Extensions'));
	const extensions = existing instanceof PDFDict ? existing : context.obj({});
	extensions.set(pdfName('ADBE'), context.obj({ BaseVersion: '1.7', ExtensionLevel: 8 }));
	doc.catalog.set(pdfName('Extensions'), extensions);
}
