import { createHash, randomBytes } from 'node:crypto';
import * as v8 from 'node:v8';
import * as vscode from 'vscode';
import { isCfb } from '../core/cfb';
import type { Kind } from '../core/kinds';
import { encryptPackage } from '../core/lock';
import { Edit, OfficeDocument } from './document';
import { seal } from './seal';

interface Kept {
	v: number;
	source: string;
	log?: Edit[];
	sealed?: Uint8Array;
	stamp?: { mtime: number; size: number };
	/** Of a file that was never saved. */
	name?: string;
}

/** Unsaved work on the disk: the list of edits, next to one copy of the bytes they are done on; so it is quick for a large file too. */
export class Backups {
	private readonly source = new Map<OfficeDocument, { name: string; bytes: Uint8Array; password?: string }>();
	constructor(
		private readonly folder: vscode.Uri,
		private readonly root: string,
	) {}
	private original(name: string): vscode.Uri {
		return vscode.Uri.joinPath(this.folder, 'originals', name);
	}

	async write(doc: OfficeDocument, to: vscode.Uri): Promise<void> {
		const { bytes, log, stamp } = doc.state();
		const { password } = doc;
		let source = this.source.get(doc);
		if (!source || source.bytes !== bytes || source.password !== password) {
			const oldName = source?.name;
			source = { name: randomBytes(12).toString('hex'), bytes, password };
			await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.folder, 'originals'));
			await vscode.workspace.fs.writeFile(
				this.original(source.name),
				password !== undefined && !isCfb(bytes) ? encryptPackage(bytes, password) : bytes,
			);
			this.source.set(doc, source);
			if (oldName) {
				void this.drop(this.original(oldName));
			}
			void this.tidy();
		}
		await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(to, '..'));
		await vscode.workspace.fs.writeFile(
			to,
			v8.serialize({
				v: 1,
				source: source.name,
				stamp,
				name: doc.uri.scheme === 'untitled' ? doc.name : undefined,
				...(password === undefined ? { log } : { sealed: seal(log, password) }),
			} satisfies Kept),
		);
	}
	/** The file with its unsaved edits. */
	async read(from: vscode.Uri, uri: vscode.Uri, kind: Kind): Promise<OfficeDocument> {
		const kept = await this.peek(from);
		const bytes = await vscode.workspace.fs.readFile(this.original(kept.source));
		const doc = new OfficeDocument(uri, kind, this.root, bytes, kept.log);
		doc.sealed = kept.sealed;
		this.source.set(doc, { name: kept.source, bytes: doc.state().bytes });
		doc.restored(kept.stamp);
		return doc;
	}
	async peek(from: vscode.Uri): Promise<Kept> {
		return v8.deserialize(await vscode.workspace.fs.readFile(from)) as Kept;
	}
	/** `all`: the file is closed as well, and the copy of its bytes is not needed again. */
	async forget(doc: OfficeDocument, at: vscode.Uri, all: boolean): Promise<void> {
		await this.drop(at);
		const source = this.source.get(doc);
		if (all && source) {
			this.source.delete(doc);
			await this.drop(this.original(source.name));
		}
	}
	private async drop(target: vscode.Uri): Promise<void> {
		try {
			await vscode.workspace.fs.delete(target);
		} catch {
			/* gone already */
		}
	}
	/** Copies whose backup is long gone. */
	private async tidy(): Promise<void> {
		try {
			const oldest = Date.now() - 45 * 86400000;
			const usedNames = new Set([...this.source.values()].map(source => source.name));
			for (const [name] of await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(this.folder, 'originals'))) {
				const copy = this.original(name);
				if (!usedNames.has(name) && (await vscode.workspace.fs.stat(copy)).mtime < oldest) {
					await this.drop(copy);
				}
			}
		} catch {
			/* the next time */
		}
	}
}
/** Where the unsaved work of a file lies when there is no editor to say so. */
export const placeOf = (folder: vscode.Uri, uri: vscode.Uri): vscode.Uri =>
	vscode.Uri.joinPath(folder, 'unsaved', createHash('sha256').update(uri.toString()).digest('hex').slice(0, 32));
