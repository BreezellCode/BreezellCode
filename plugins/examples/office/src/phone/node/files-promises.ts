import { workspace } from '../vscode';
import { Uri } from '../../alone/vscode-parts';

/** `node:fs/promises` for what the plugin remembers: it lies in the app's memory. */

const kept = (path: string): Uri => Uri.from({ scheme: 'kept', path });
export const readFile = async (path: string): Promise<string> => new TextDecoder().decode(await workspace.fs.readFile(kept(path)));
export const writeFile = (path: string, text: string): Promise<void> =>
	workspace.fs.writeFile(kept(path), new TextEncoder().encode(text));
export const mkdir = async (): Promise<void> => {};
export async function rename(from: string, to: string): Promise<void> {
	await workspace.fs.writeFile(kept(to), await workspace.fs.readFile(kept(from)));
	await workspace.fs.delete(kept(from));
}
