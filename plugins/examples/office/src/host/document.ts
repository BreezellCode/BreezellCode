import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Kind } from '../core/kinds';
import { Problem } from '../core/problem';
import { putFile } from '../core/put';
import type { Outcome } from '../worker/serve';
import { Link } from './link';
import { unseal } from './seal';

export interface Edit {
	op: unknown;
	ai: boolean;
	label: string;
}
/** What a change was, for the pages that show the file. */
export interface Change {
	by: 'user' | 'ai' | 'undo' | 'disk' | 'saved';
	at?: unknown;
	from?: number;
	op?: unknown;
}
interface Stamp {
	mtime: number;
	size: number;
}
export const markOf = ({ mtime, size }: Stamp): string => `${mtime}:${size}`;
/** One reading of the file from disk with the edits done on it since. */
interface Era {
	bytes: Uint8Array;
	log: Edit[];
	/** The state on disk that these bytes are; nothing where they came from a backup. */ from?: Stamp;
}
const REST = 90_000;
const MAX_BYTES = 400 * 1024 * 1024;
const KEEP_OLD = 60 * 1024 * 1024;

/**
 * An open file. The file itself is in a worker that is started when something is asked of it and stopped
 * again when nobody looks at it: its state is always the bytes it was read from and the edits since, so
 * a new worker comes to the same state by doing them again.
 */
export class OfficeDocument implements vscode.CustomDocument {
	private link?: Link;
	private starting?: Promise<Link>;
	/** The worker that is still opening the file. */
	private opening?: Link;
	private eras: Era[];
	private saved = 0;
	private savedEra = 0;
	private stamp?: Stamp;
	private rest?: NodeJS.Timeout;
	private watcher?: vscode.FileSystemWatcher;
	private checking?: NodeJS.Timeout;
	private queue: Promise<unknown> = Promise.resolve();
	readonly shown = new Set<{ visible: boolean }>();
	private readonly changes = new vscode.EventEmitter<Change>();
	readonly onDidChange = this.changes.event;
	private readonly closing = new vscode.EventEmitter<void>();
	readonly onDidDispose = this.closing.event;
	/** The file on disk changed while there were edits here. */
	conflict = false;
	disposed = false;
	/** Its unsaved edits were brought back from a backup. */
	cameBack = false;
	/** It is a text file, and was made to look like more than that: it is fine that only its values are saved. */
	valuesAreEnough = false;
	/** What the file is opened and saved with. */
	password?: string;
	/** The edits of a backup that can only be read with the password. */
	sealed?: Uint8Array;
	constructor(
		readonly uri: vscode.Uri,
		readonly kind: Kind,
		private readonly root: string,
		bytes: Uint8Array,
		log: Edit[] = [],
	) {
		this.eras = [{ bytes, log }];
	}

	static async load(uri: vscode.Uri, kind: Kind, root: string): Promise<OfficeDocument> {
		const doc = new OfficeDocument(uri, kind, root, new Uint8Array());
		doc.eras = [await doc.fetch()];
		return doc;
	}
	get name(): string {
		return path.posix.basename(this.uri.path);
	}
	private get era(): Era {
		return this.eras[this.eras.length - 1];
	}
	get dirty(): boolean {
		return this.era.log.length !== this.saved || this.savedEra !== this.eras.length - 1;
	}
	/** What a backup has to hold; the stamp says which file on disk the edits began from. */
	state(): { bytes: Uint8Array; log: Edit[]; stamp?: Stamp } {
		return { bytes: this.era.bytes, log: this.era.log, stamp: this.stamp };
	}
	/** Comes back from a backup: not saved, whatever its edits are, and looks at once whether the file on disk is another one by now. */
	restored(stamp: Stamp | undefined): void {
		this.cameBack = true;
		this.stamp = stamp;
		this.saved = -1;
		void this.check().catch(() => {});
	}
	private async fetch(): Promise<Era> {
		if (this.uri.scheme === 'untitled') {
			return { bytes: new Uint8Array(), log: [] };
		}
		const stat = await vscode.workspace.fs.stat(this.uri);
		if (stat.size > MAX_BYTES) {
			throw new Problem('tooLarge');
		}
		const from = (this.stamp = { mtime: stat.mtime, size: stat.size });
		return { bytes: await vscode.workspace.fs.readFile(this.uri), log: [], from };
	}

	// --- the worker ---
	private worker(): Promise<Link> {
		clearTimeout(this.rest);
		this.settle();
		if (this.link) {
			return Promise.resolve(this.link);
		}
		return (this.starting ??= (async () => {
			const link = new Link(path.join(this.root, 'dist', `${this.kind}-worker.js`), () => {
				if (this.link === link) {
					this.link = undefined;
				}
			});
			this.opening = link;
			try {
				const { bytes, log } = this.era;
				await link.call('open', bytes, this.name, this.password);
				for (const edit of log) {
					await link.call('run', edit.op, edit.ai, true);
				}
				if (this.disposed) {
					throw new Problem('failed', 'closed');
				}
				this.link = link;
				return link;
			} catch (error) {
				link.stop();
				throw error;
			} finally {
				this.starting = this.opening = undefined;
			}
		})());
	}
	/** Lets the worker go when no page has shown the file for a while. */
	settle(): void {
		clearTimeout(this.rest);
		this.rest = setTimeout(() => {
			if ([...this.shown].some(page => page.visible)) {
				return;
			}
			if (this.link?.busy) {
				this.settle();
				return;
			}
			this.link?.stop();
			this.link = undefined;
		}, REST);
		this.rest.unref?.();
	}
	/** Opens a file that has a password with it. */
	async unlock(password: string): Promise<void> {
		this.password = password;
		try {
			if (this.sealed) {
				this.era.log = unseal(this.sealed, password);
				this.sealed = undefined;
			}
			await this.worker();
		} catch (error) {
			this.password = undefined;
			throw error;
		}
	}
	async call<T>(method: string, ...args: unknown[]): Promise<T> {
		const link = await this.worker();
		return link.call<T>(method, ...args);
	}
	/** One thing after the other, so an edit never lands between two halves of a save. */
	private turn<T>(action: () => Promise<T>): Promise<T> {
		const result = this.queue.then(action, action);
		this.queue = result.catch(() => {});
		return result;
	}

	// --- edits ---
	/** Does an edit; `onEdit` gets how to take it back and do it again. */
	run(
		edit: Edit,
		onEdit: (label: string, undo: () => Promise<void>, redo: () => Promise<void>) => void,
		from?: number,
	): Promise<Outcome> {
		return this.turn(async () => {
			const outcome = await this.call<Outcome>('run', edit.op, edit.ai);
			const era = this.era;
			const position = era.log.length;
			era.log.push(edit);
			onEdit(
				edit.label,
				() => this.back(era, position),
				() => this.again(era, position, edit),
			);
			this.changes.fire({ by: edit.ai ? 'ai' : 'user', at: outcome.at, from, op: edit.op });
			return outcome;
		});
	}
	private back(era: Era, position: number): Promise<void> {
		return this.turn(async () => {
			if (this.era !== era) {
				if (!this.eras.includes(era)) {
					throw new Problem('undoGone');
				}
				this.eras = this.eras.slice(0, this.eras.indexOf(era) + 1);
				this.drop();
				this.savedEra = -1;
			}
			let at: unknown;
			if (era.log.length === position + 1) {
				at = (await this.call<Outcome>('undo')).at;
			}
			era.log.length = Math.min(era.log.length, position);
			this.changes.fire({ by: 'undo', at });
		});
	}
	private again(era: Era, position: number, edit: Edit): Promise<void> {
		return this.turn(async () => {
			if (this.era !== era || era.log.length !== position) {
				throw new Problem('undoGone');
			}
			const outcome = await this.call<Outcome>('redo');
			if (outcome.none) {
				this.drop();
			}
			era.log.push(edit);
			this.changes.fire({ by: 'undo', at: outcome.at });
		});
	}
	private drop(): void {
		this.link?.stop();
		this.link = undefined;
	}

	// --- the file on disk ---
	watch(): void {
		if (this.watcher || this.uri.scheme === 'untitled') {
			return;
		}
		const folder = vscode.Uri.joinPath(this.uri, '..');
		this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, this.name.replace(/[[\]{}*?]/g, '?')));
		const onChange = (changed: vscode.Uri) => {
			if (changed.path !== this.uri.path) {
				return;
			}
			clearTimeout(this.checking);
			this.checking = setTimeout(() => void this.check().catch(() => {}), 250);
		};
		this.watcher.onDidChange(onChange);
		this.watcher.onDidCreate(onChange);
	}
	/** Somebody else wrote the file: an unedited one is shown anew at once, an edited one is left and the page says so. */
	private check(tries = 0): Promise<void> {
		return this.turn(async () => {
			if (this.disposed || !(await this.changedOnDisk())) {
				return;
			}
			if (this.dirty) {
				this.conflict = true;
				this.changes.fire({ by: 'disk' });
				return;
			}
			await this.reload(tries);
		});
	}
	/** Which state of the file on disk the edits are done on: after saving, the one from before. */
	get mark(): string {
		return this.era.from ? markOf(this.era.from) : '';
	}
	async changedOnDisk(): Promise<boolean> {
		if (!this.stamp) {
			return false;
		}
		try {
			const stat = await vscode.workspace.fs.stat(this.uri);
			return stat.mtime !== this.stamp.mtime || stat.size !== this.stamp.size;
		} catch {
			return false;
		}
	}
	private async reload(tries: number): Promise<void> {
		const before = this.stamp;
		const next = await this.fetch();
		const current = this.era;
		if (Buffer.compare(next.bytes, current.bytes) === 0 && !current.log.length) {
			current.from = next.from;
			return;
		}
		// a program may still be writing: the old state stays until the file can be read
		if (this.link) {
			try {
				await this.link.call('reload', next.bytes, this.name, this.password);
			} catch {
				if (tries < 8) {
					this.stamp = before;
					setTimeout(() => void this.check(tries + 1).catch(() => {}), 800);
				}
				return;
			}
		}
		this.eras.push(next);
		let room = KEEP_OLD;
		for (let i = this.eras.length - 2; i >= 0; i--) {
			room -= this.eras[i].bytes.length;
			if (room < 0 || !this.eras[i].log.length) {
				this.eras.splice(i, 1);
			}
		}
		this.saved = 0;
		this.savedEra = this.eras.length - 1;
		this.conflict = false;
		this.changes.fire({ by: 'disk' });
	}
	/** Throws the edits away and reads the file again. */
	revert(): Promise<void> {
		return this.turn(async () => {
			const era = await this.fetch();
			this.drop();
			this.eras = [era];
			this.saved = 0;
			this.savedEra = 0;
			this.conflict = this.cameBack = false;
			this.changes.fire({ by: 'disk' });
		});
	}

	/** `over`: also over what somebody else wrote into the file since it was read; without it that is the problem `changed`. */
	async save(to: vscode.Uri, options?: unknown, overwrite = false): Promise<void> {
		return this.turn(async () => {
			const isOwnFile = to.toString() === this.uri.toString();
			const editCount = this.era.log.length;
			const bytes = await this.call<Uint8Array>('save', path.posix.basename(to.path), options, this.password);
			await this.put(to, bytes, isOwnFile && !overwrite);
			const stat = await vscode.workspace.fs.stat(to);
			if (stat.size !== bytes.length) {
				throw new Problem('notWritten');
			}
			if (isOwnFile) {
				this.stamp = { mtime: stat.mtime, size: stat.size };
				this.saved = editCount;
				this.savedEra = this.eras.length - 1;
				this.conflict = this.cameBack = false;
				this.changes.fire({ by: 'saved' });
			}
		});
	}
	private async put(to: vscode.Uri, bytes: Uint8Array, checkFirst: boolean): Promise<void> {
		const isUnchanged = async (): Promise<boolean> => !checkFirst || !(await this.changedOnDisk());
		if (to.scheme === 'file') {
			return putFile(to.fsPath, bytes, isUnchanged);
		}
		if (!(await isUnchanged())) {
			throw new Problem('changed');
		}
		await vscode.workspace.fs.writeFile(to, bytes);
	}
	dispose(): void {
		this.disposed = true;
		clearTimeout(this.rest);
		clearTimeout(this.checking);
		this.opening?.stop();
		this.link?.stop();
		this.link = undefined;
		this.watcher?.dispose();
		this.closing.fire();
		this.changes.dispose();
		this.closing.dispose();
	}
}
