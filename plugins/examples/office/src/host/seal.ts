import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import * as v8 from 'node:v8';
import { Problem } from '../core/problem';
import type { Edit } from './document';

/** What was typed into a file with a password lies on the disk as closed as the file itself. */
export function seal(log: Edit[], password: string): Uint8Array {
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32), iv);
	const data = Buffer.concat([cipher.update(v8.serialize(log)), cipher.final()]);
	return new Uint8Array(Buffer.concat([salt, iv, cipher.getAuthTag(), data]));
}
export function unseal(sealed: Uint8Array, password: string): Edit[] {
	const bytes = Buffer.from(sealed);
	const decipher = createDecipheriv('aes-256-gcm', scryptSync(password, bytes.subarray(0, 16), 32), bytes.subarray(16, 28));
	decipher.setAuthTag(bytes.subarray(28, 44));
	try {
		return v8.deserialize(Buffer.concat([decipher.update(bytes.subarray(44)), decipher.final()])) as Edit[];
	} catch {
		throw new Problem('wrongPassword');
	}
}
