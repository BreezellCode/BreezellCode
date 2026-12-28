import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Problem } from './problem';

/** The folder takes no new files, though the file in it can be written. */
const NO_NEW_FILES = new Set(['EACCES', 'EPERM', 'EROFS']);
/** Windows: a virus scanner, a sync program or another window holds the file. */
const HELD = new Set(['EACCES', 'EPERM', 'EBUSY']);
const TRIES = 8;
let made = 0;

const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException)?.code ?? '');
const notWritten = (error: unknown): Problem => new Problem('notWritten', error instanceof Error ? error.message : String(error));

/** On the disk for good when this is done. */
async function write(file: string, bytes: Uint8Array, flag: 'wx' | 'r+', mode?: number): Promise<void> {
	const handle = await fs.open(file, flag, mode);
	try {
		if (mode !== undefined) {
			await handle.chmod(mode).catch(() => {});
		}
		await handle.writeFile(bytes);
		await handle.truncate(bytes.length);
		await handle.datasync().catch(() => {});
	} finally {
		await handle.close();
	}
}

/** Into the file as it stands. When that fails, what was in it is put back. */
async function overwrite(file: string, bytes: Uint8Array): Promise<void> {
	const before = await fs.readFile(file);
	try {
		await write(file, bytes, 'r+');
	} catch (error) {
		await write(file, before, 'r+').catch(() => {});
		throw error;
	}
}

async function takeName(from: string, to: string): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await fs.rename(from, to);
		} catch (error) {
			if (process.platform !== 'win32' || !HELD.has(codeOf(error)) || attempt === TRIES) {
				throw error;
			}
			await new Promise(done => setTimeout(done, 40 * attempt));
		}
	}
}

/**
 * Puts the bytes in the place of a file, or makes it. They are written beside it first and take its
 * name when they are complete: a full disk, a lost network folder or a crash leaves the old file as
 * it was. `same` is asked right before that: a file that somebody else wrote meanwhile stays theirs
 * (`changed`).
 */
export async function putFile(name: string, bytes: Uint8Array, isUnchanged: () => Promise<boolean> = async () => true): Promise<void> {
	const file = await fs.realpath(name).catch(() => name); // a link stays a link
	const old = await fs.stat(file).catch(() => undefined);
	const asideFile = path.join(path.dirname(file), `.~breezell-${process.pid}-${++made}.tmp`);
	const inPlace = async (): Promise<void> => {
		if (!(await isUnchanged())) {
			throw new Problem('changed');
		}
		await overwrite(file, bytes);
	};
	try {
		// a second name of the same file, or somebody else's file, would not survive a new one in its place
		if (old && (old.nlink > 1 || (process.getuid && old.uid !== process.getuid()))) {
			return await inPlace();
		}
		try {
			await write(asideFile, bytes, 'wx', old ? old.mode & 0o777 : undefined);
		} catch (error) {
			if (!old || !NO_NEW_FILES.has(codeOf(error))) {
				throw error;
			}
			return await inPlace();
		}
		if (!(await isUnchanged())) {
			throw new Problem('changed');
		}
		try {
			await takeName(asideFile, file);
		} catch (error) {
			if (!old || !HELD.has(codeOf(error))) {
				throw error;
			}
			await overwrite(file, bytes);
		}
	} catch (error) {
		throw error instanceof Problem ? error : notWritten(error);
	} finally {
		await fs.rm(asideFile, { force: true }).catch(() => {});
	}
}
