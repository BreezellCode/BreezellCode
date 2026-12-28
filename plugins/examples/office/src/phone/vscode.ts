import type * as vscode from 'vscode';
import { EventEmitter, RelativePattern, Uri } from '../alone/vscode-parts';
import type { PhoneApp, PlacedFile } from './app';

/*
 * The part of `vscode` that the plugin's file code uses, on a phone: files are the app's to read and to
 * write, and what is kept (`kept:`) lies in its memory.
 */

export * from '../alone/vscode-parts';

let app: PhoneApp;
export const env = { language: 'en' };
export function setApp(ours: PhoneApp): void {
	app = ours;
	env.language = ours.language;
}

const notThere = (uri: Uri): Error => Object.assign(new Error(`${uri.path} is not there`), { code: 'ENOENT' });
/** The bytes as this window's own: what comes from the app's window is of another kind to `instanceof`. */
const own = (bytes: Uint8Array): Uint8Array => new Uint8Array(bytes);
/** A number that is another one for other bytes: it stands for the time of a file, which places do not tell. */
const stampOf = (hash: string): number => parseInt(hash.replace(/[^0-9a-f]/gi, '').slice(0, 12) || '0', 16);

/** What the app's own files are called here. */
export const PLACED = 'phone';
/** An address as the rest of the plugin knows it: its type is the editor's own. */
const asVscode = (uri: Uri): vscode.Uri => uri as unknown as vscode.Uri;
export const placed = (path: string): vscode.Uri => asVscode(Uri.from({ scheme: PLACED, path: `/${path}` }));
export const pathOf = (uri: { readonly path: string }): string => uri.path.slice(1);

/** Each file as it was last read or written: the bytes that are written next go over these. */
const known = new Map<string, { readonly hash: string; readonly size: number }>();
/** Just written, so nobody has to ask what is there. */
const fresh = new Set<string>();
const read = async (uri: Uri): Promise<PlacedFile> => {
	const file = await app.files.read(pathOf(uri));
	known.set(uri.path, { hash: file.hash, size: file.bytes.length });
	return file;
};
const changes = new EventEmitter<Uri>();
/** The file may be another one by now. */
export const look = (uri: { readonly path: string }): void => changes.fire(Uri.from({ scheme: PLACED, path: uri.path }));

const KEPT = 'kept';
const GIVEN = 'given';
const givenFiles: Uint8Array[] = [];
/** A file that somebody chose on the phone: it has a name and its bytes, and no place. */
export const given = (file: { readonly name: string; readonly bytes: Uint8Array }): vscode.Uri =>
	asVscode(Uri.from({ scheme: GIVEN, path: `/${givenFiles.push(own(file.bytes)) - 1}/${file.name}` }));

export const workspace = {
	fs: {
		async stat(target: Uri): Promise<{ type: number; ctime: number; mtime: number; size: number }> {
			if (target.scheme === KEPT) {
				const [entry] = (await app.store.list(target.path)).filter(({ key }) => key === target.path);
				if (!entry) {
					throw notThere(target);
				}
				return { type: 1, ctime: entry.at, mtime: entry.at, size: 0 };
			}
			if (!fresh.delete(target.path)) {
				await read(target);
			}
			const { hash, size } = known.get(target.path)!;
			return { type: 1, ctime: 0, mtime: stampOf(hash), size };
		},
		async readFile(target: Uri): Promise<Uint8Array> {
			if (target.scheme === KEPT) {
				const bytes = await app.store.get(target.path);
				if (!bytes) {
					throw notThere(target);
				}
				return own(bytes);
			}
			if (target.scheme === GIVEN) {
				return givenFiles[+target.path.split('/')[1]];
			}
			return own((await read(target)).bytes);
		},
		async writeFile(target: Uri, bytes: Uint8Array): Promise<void> {
			if (target.scheme === KEPT) {
				return app.store.set(target.path, bytes);
			}
			const { hash } = await app.files.write!(pathOf(target), bytes, known.get(target.path)?.hash);
			known.set(target.path, { hash, size: bytes.length });
			fresh.add(target.path);
		},
		async createDirectory(): Promise<void> {},
		async delete(target: Uri): Promise<void> {
			await app.store.delete(target.path);
		},
		async readDirectory(target: Uri): Promise<[string, number][]> {
			if (target.scheme !== KEPT) {
				return (await app.files.beside(pathOf(target))).map(name => [name, 1]);
			}
			const folder = `${target.path}/`;
			return (await app.store.list(folder)).map(({ key }) => [key.slice(folder.length), 1]);
		},
		isWritableFileSystem: (): boolean => !!app.files.write,
	},
	createFileSystemWatcher: ({ base, pattern }: RelativePattern) => {
		const uri = Uri.joinPath(base, pattern);
		const never = new EventEmitter<Uri>();
		return {
			onDidChange: (listener: (uri: Uri) => unknown) =>
				changes.event(changed => {
					if (changed.path === uri.path) {
						listener(changed);
					}
				}),
			onDidCreate: never.event,
			dispose: () => changes.dispose(),
		};
	},
};
export const breezell = undefined;
