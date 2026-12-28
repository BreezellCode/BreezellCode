import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Cfb, writeCfb } from './cfb';
import { isLockedXls, unlockXls } from '../old/biff';
import { Problem } from './problem';
import { attribute, localName, parseXml, walk } from './xml';

/** Office files with a password ([MS-OFFCRYPTO]): the file proper lies encrypted in a container. Read in both ways that Office writes since 2007, written in the present one. */
const BLOCK = {
	check: 'fea7d2763b4b9e79',
	value: 'd7aa0f6d3061344e',
	key: '146e0be7abacd0d6',
	macKey: '5fb2ad010cb9e1f6',
	mac: 'a0677f02b22c8433',
} as const;
const CHUNK = 4096;
export const isLocked = (c: Cfb): boolean => (c.has('EncryptionInfo') && c.has('EncryptedPackage')) || isLockedXls(c);

const le32 = (value: number): Buffer => {
	const bytes = Buffer.alloc(4);
	bytes.writeUInt32LE(value >>> 0);
	return bytes;
};
/** The password's hash after its many rounds. */
function spin(hashName: string, salt: Buffer, password: string, rounds: number): Buffer {
	let digest = createHash(hashName).update(salt).update(Buffer.from(password, 'utf16le')).digest();
	const buffer = Buffer.alloc(4 + digest.length);
	for (let i = 0; i < rounds; i++) {
		buffer.writeUInt32LE(i);
		digest.copy(buffer, 4);
		digest = createHash(hashName).update(buffer).digest();
	}
	return digest;
}
const toSize = (bytes: Buffer, size: number, fill = 0x36): Buffer =>
	bytes.length >= size ? bytes.subarray(0, size) : Buffer.concat([bytes, Buffer.alloc(size - bytes.length, fill)]);
const aes = (key: Buffer, iv: Buffer | null, data: Buffer, decrypting: boolean, mode = 'cbc'): Buffer => {
	const createCipher = decrypting ? createDecipheriv : createCipheriv;
	const cipher = createCipher(`aes-${key.length * 8}-${mode}`, key, iv);
	cipher.setAutoPadding(false);
	return Buffer.concat([cipher.update(data), cipher.final()]);
};
const wholeBlocks = (bytes: Buffer): Buffer => (bytes.length % 16 ? Buffer.concat([bytes, Buffer.alloc(16 - (bytes.length % 16))]) : bytes);

interface Agile {
	hash: string;
	salt: Buffer;
	block: number;
	size: number;
	rounds: number;
	keySalt: Buffer;
	keyHash: string;
	keySize: number;
	keyBlock: number;
	check: Buffer;
	value: Buffer;
	key: Buffer;
	macKey: Buffer;
	mac: Buffer;
}
function readAgile(xml: string): Agile {
	const elements = [...walk(parseXml(xml))];
	const keyData = elements.find(element => localName(element) === 'keyData');
	const encryptedKey = elements.find(element => localName(element) === 'encryptedKey' && attribute(element, 'spinCount'));
	const integrity = elements.find(element => localName(element) === 'dataIntegrity');
	const base64Of = (element: typeof keyData, name: string) => Buffer.from(attribute(element, name) ?? '', 'base64');
	const hashOf = (element: typeof keyData) => (attribute(element, 'hashAlgorithm') ?? 'SHA512').replace('-', '').toLowerCase();
	if (
		!keyData ||
		!encryptedKey ||
		!/^AES/.test(attribute(keyData, 'cipherAlgorithm') ?? '') ||
		!/CBC/.test(attribute(keyData, 'cipherChaining') ?? '')
	) {
		throw new Problem('otherLock');
	}
	return {
		hash: hashOf(keyData),
		salt: base64Of(keyData, 'saltValue'),
		block: +attribute(keyData, 'blockSize')!,
		size: +attribute(keyData, 'keyBits')! / 8,
		rounds: Math.min(1e7, +attribute(encryptedKey, 'spinCount')!),
		keySalt: base64Of(encryptedKey, 'saltValue'),
		keyHash: hashOf(encryptedKey),
		keySize: +attribute(encryptedKey, 'keyBits')! / 8,
		keyBlock: +attribute(encryptedKey, 'blockSize')!,
		check: base64Of(encryptedKey, 'encryptedVerifierHashInput'),
		value: base64Of(encryptedKey, 'encryptedVerifierHashValue'),
		key: base64Of(encryptedKey, 'encryptedKeyValue'),
		macKey: base64Of(integrity, 'encryptedHmacKey'),
		mac: base64Of(integrity, 'encryptedHmacValue'),
	};
}
const blockKey = (hash: string, digest: Buffer, block: string, size: number): Buffer =>
	toSize(createHash(hash).update(digest).update(Buffer.from(block, 'hex')).digest(), size);
const ivOf = (agile: Agile, block: Buffer): Buffer => toSize(createHash(agile.hash).update(agile.salt).update(block).digest(), agile.block);
/** The package in pieces of 4096 bytes, each with a start of its own. */
function pieces(agile: Agile, key: Buffer, data: Buffer, decrypting: boolean): Buffer {
	const done: Buffer[] = [];
	for (let i = 0; i * CHUNK < data.length; i++) {
		done.push(aes(key, ivOf(agile, le32(i)), wholeBlocks(data.subarray(i * CHUNK, (i + 1) * CHUNK)), decrypting));
	}
	return Buffer.concat(done);
}

/** Whether the encrypted part is as it was written: a changed bit is not noticed otherwise. */
function isWhole(agile: Agile, key: Buffer, encryptedPackage: Buffer): boolean {
	const length = createHash(agile.hash).digest().length;
	const decrypt = (block: string, value: Buffer): Buffer =>
		aes(key, ivOf(agile, Buffer.from(block, 'hex')), value, true).subarray(0, length);
	const expected = decrypt(BLOCK.mac, agile.mac);
	const actual = createHmac(agile.hash, decrypt(BLOCK.macKey, agile.macKey)).update(encryptedPackage).digest();
	return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** The encrypted file in an encrypted package, which begins with its length; as many whole blocks as there are. */
const blocksIn = (encryptedPackage: Buffer): Buffer => {
	const data = encryptedPackage.subarray(8);
	return data.subarray(0, data.length - (data.length % 16));
};
/** The present way, which describes itself in XML. */
function unlockAgile(info: Buffer, encryptedPackage: Buffer, password: string): Buffer {
	const agile = readAgile(info.toString('utf8', 8));
	const digest = spin(agile.keyHash, agile.keySalt, password, agile.rounds);
	const decrypt = (block: string, value: Buffer) =>
		aes(blockKey(agile.keyHash, digest, block, agile.keySize), toSize(agile.keySalt, agile.keyBlock), value, true);
	const expected = decrypt(BLOCK.value, agile.value);
	const actual = createHash(agile.keyHash).update(decrypt(BLOCK.check, agile.check).subarray(0, agile.keySalt.length)).digest();
	if (!timingSafeEqual(toSize(expected, actual.length, 0), actual)) {
		throw new Problem('wrongPassword');
	}
	const key = decrypt(BLOCK.key, agile.key).subarray(0, agile.size);
	if (agile.mac.length && !isWhole(agile, key, encryptedPackage)) {
		throw new Problem('damaged');
	}
	return pieces(agile, key, blocksIn(encryptedPackage), true);
}
/** The way of Office 2007: one key, no chaining. */
function unlockStandard(info: Buffer, encryptedPackage: Buffer, password: string): Buffer {
	const headSize = info.readUInt32LE(8);
	const keyBits = info.readUInt32LE(12 + 16);
	const algorithm = info.readUInt32LE(12 + 8);
	if (algorithm < 0x660e || algorithm > 0x6610) {
		throw new Problem('otherLock');
	}
	const verifier = info.subarray(12 + headSize);
	const saltSize = verifier.readUInt32LE(0);
	const salt = verifier.subarray(4, 4 + saltSize);
	const check = verifier.subarray(4 + saltSize, 20 + saltSize);
	const value = verifier.subarray(24 + saltSize, 56 + saltSize);
	const digest = createHash('sha1')
		.update(spin('sha1', salt, password, 50000))
		.update(le32(0))
		.digest();
	const deriveKey = (padding: number) => {
		const block = Buffer.alloc(64, padding);
		for (let i = 0; i < 20; i++) {
			block[i] ^= digest[i];
		}
		return createHash('sha1').update(block).digest();
	};
	const key = Buffer.concat([deriveKey(0x36), deriveKey(0x5c)]).subarray(0, keyBits / 8);
	const actual = createHash('sha1')
		.update(aes(key, null, check, true, 'ecb'))
		.digest();
	if (!timingSafeEqual(aes(key, null, value, true, 'ecb').subarray(0, 20), actual)) {
		throw new Problem('wrongPassword');
	}
	return aes(key, null, blocksIn(encryptedPackage), true, 'ecb');
}

/** The file inside. `wrongPassword` when it is not the right one. */
export function decryptPackage(container: Cfb, password: string): Buffer {
	if (!container.has('EncryptionInfo')) {
		return unlockXls(container, password);
	}
	const info = container.read('EncryptionInfo');
	const encryptedPackage = container.read('EncryptedPackage');
	const major = info.readUInt16LE(0);
	const minor = info.readUInt16LE(2);
	const size = Number(encryptedPackage.readBigUInt64LE(0));
	if (major === 4 && minor === 4) {
		return unlockAgile(info, encryptedPackage, password).subarray(0, size);
	}
	if (minor === 2 && major >= 2 && major <= 4) {
		return unlockStandard(info, encryptedPackage, password).subarray(0, size);
	}
	throw new Problem('otherLock');
}

const unicodeField = (text: string): Buffer => {
	const textBytes = Buffer.from(text, 'utf16le');
	const field = Buffer.alloc(4 + textBytes.length + ((4 - (textBytes.length % 4)) % 4));
	field.writeUInt32LE(textBytes.length);
	textBytes.copy(field, 4);
	return field;
};
/** The streams beside an encrypted package that say what it is; they are the same in every file. */
function dataSpaces(): Record<string, Buffer> {
	const versionOne = Buffer.from('01000000', 'hex');
	const spaceName = 'StrongEncryptionDataSpace';
	const transformName = 'StrongEncryptionTransform';
	const mapEntry = Buffer.concat([versionOne, le32(0), unicodeField('EncryptedPackage'), unicodeField(spaceName)]);
	return {
		'\u0006DataSpaces/Version': Buffer.concat([unicodeField('Microsoft.Container.DataSpaces'), versionOne, versionOne, versionOne]),
		'\u0006DataSpaces/DataSpaceMap': Buffer.concat([le32(8), versionOne, le32(mapEntry.length + 4), mapEntry]),
		[`\u0006DataSpaces/DataSpaceInfo/${spaceName}`]: Buffer.concat([le32(8), versionOne, unicodeField(transformName)]),
		[`\u0006DataSpaces/TransformInfo/${transformName}/\u0006Primary`]: Buffer.concat([
			le32(0x58),
			versionOne,
			unicodeField('{FF9A3F03-56EF-4613-BDD5-5A41C1D07246}'),
			unicodeField('Microsoft.Container.EncryptionTransform'),
			versionOne,
			versionOne,
			versionOne,
			le32(0),
			le32(0),
			le32(4),
		]),
	};
}

const base64 = (bytes: Buffer): string => bytes.toString('base64');
/** The file with a password, as Office writes it now: AES-256, SHA-512, 100,000 rounds. */
export function encryptPackage(file: Uint8Array, password: string): Buffer {
	const salt = randomBytes(16);
	const keySalt = randomBytes(16);
	const key = randomBytes(32);
	const agile = { hash: 'sha512', salt, block: 16, size: 32 } as Agile;
	const digest = spin('sha512', keySalt, password, 100000);
	const encryptForKey = (block: string, value: Buffer) => aes(blockKey('sha512', digest, block, 32), keySalt, wholeBlocks(value), false);
	const verifier = randomBytes(16);
	const size = Buffer.alloc(8);
	size.writeBigUInt64LE(BigInt(file.length));
	const encryptedPackage = Buffer.concat([size, pieces(agile, key, Buffer.from(file.buffer, file.byteOffset, file.byteLength), false)]);
	const macKey = randomBytes(64);
	const mac = createHmac('sha512', macKey).update(encryptedPackage).digest();
	const encryptWithKey = (block: string, value: Buffer) => aes(key, ivOf(agile, Buffer.from(block, 'hex')), value, false);
	const cipherAttrs =
		'saltSize="16" blockSize="16" keyBits="256" hashSize="64" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512"';
	const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption" xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password"><keyData ${cipherAttrs} saltValue="${base64(salt)}"/><dataIntegrity encryptedHmacKey="${base64(encryptWithKey(BLOCK.macKey, macKey))}" encryptedHmacValue="${base64(encryptWithKey(BLOCK.mac, mac))}"/><keyEncryptors><keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password"><p:encryptedKey spinCount="100000" ${cipherAttrs} saltValue="${base64(keySalt)}" encryptedVerifierHashInput="${base64(encryptForKey(BLOCK.check, verifier))}" encryptedVerifierHashValue="${base64(encryptForKey(BLOCK.value, createHash('sha512').update(verifier).digest()))}" encryptedKeyValue="${base64(encryptForKey(BLOCK.key, key))}"/></keyEncryptor></keyEncryptors></encryption>`;
	return writeCfb({
		EncryptionInfo: Buffer.concat([Buffer.from('0400040040000000', 'hex'), Buffer.from(xml, 'utf8')]),
		EncryptedPackage: encryptedPackage,
		...dataSpaces(),
	});
}
