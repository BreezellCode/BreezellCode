import { unwatchFile, watch, watchFile } from 'node:fs';
import * as fs from 'node:fs/promises';
import { putFile } from '../core/put';
import { EventEmitter, FileType, RelativePattern, Uri } from './vscode-parts';

/*
 * The part of `vscode` that the plugin's file code uses, for a window without the editor
 * (tools/build.mjs puts it in the place of `vscode` there): files, events, the language.
 */

export * from './vscode-parts';

/** Told of a file that is written, made or put in the place of another one. */
function watchOne({ base, pattern }: RelativePattern) {
	const changed = new EventEmitter<Uri>();
	const made = new EventEmitter<Uri>();
	const uri = Uri.joinPath(base, pattern);
	let stop: () => void;
	try {
		const watcher = watch(base.fsPath, { persistent: false }, (_kind, name) => {
			if (name === null || name === pattern) {
				changed.fire(uri);
			}
		});
		watcher.on('error', () => watcher.close());
		stop = () => watcher.close();
	} catch {
		/* some network folders tell nothing */
		const file = uri.fsPath;
		const onChange = () => changed.fire(uri);
		watchFile(file, { interval: 4000, persistent: false }, onChange);
		stop = () => unwatchFile(file, onChange);
	}
	return {
		onDidChange: changed.event,
		onDidCreate: made.event,
		dispose: () => {
			stop();
			changed.dispose();
			made.dispose();
		},
	};
}
export const workspace = {
	fs: {
		async stat(target: Uri) {
			const stats = await fs.stat(target.fsPath);
			return {
				type: stats.isDirectory() ? FileType.Directory : FileType.File,
				ctime: stats.birthtimeMs,
				mtime: stats.mtimeMs,
				size: stats.size,
			};
		},
		async readFile(target: Uri): Promise<Uint8Array> {
			return fs.readFile(target.fsPath);
		},
		/** On the disk for good when this is done: until then the backup of the edits is kept. */
		async writeFile(target: Uri, bytes: Uint8Array): Promise<void> {
			await putFile(target.fsPath, bytes);
		},
		async createDirectory(target: Uri): Promise<void> {
			await fs.mkdir(target.fsPath, { recursive: true });
		},
		async delete(target: Uri): Promise<void> {
			await fs.rm(target.fsPath);
		},
		async readDirectory(target: Uri): Promise<[string, number][]> {
			return (await fs.readdir(target.fsPath, { withFileTypes: true })).map(entry => [
				entry.name,
				entry.isDirectory() ? FileType.Directory : FileType.File,
			]);
		},
		isWritableFileSystem: (): boolean => true,
	},
	createFileSystemWatcher: watchOne,
};
export const env = { language: 'en' };
export const breezell = undefined;
