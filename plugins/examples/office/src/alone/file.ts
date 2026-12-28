import * as path from 'node:path';
import * as vscode from 'vscode';
import { Kind, kindOf } from '../core/kinds';
import { Problem } from '../core/problem';
import { Abilities, Around, changeFor, declined, Page, PrintJob, problemText, save, saveAs } from '../host/around';
import { Backups, placeOf } from '../host/backup';
import type { Picked } from '../host/chat';
import { Edit, OfficeDocument } from '../host/document';
import type { Memory } from '../host/memory';
import { say } from '../host/words';

interface Step {
	undo(): Promise<void>;
	redo(): Promise<void>;
}

/** An open file with no editor around it: what the editor does for one otherwise (undo, saving, recovery) is done here. */
export abstract class FileAlone implements Around {
	readonly alone = true;
	readonly phone: boolean = false;
	readonly can: Abilities = { ask: true, print: true, pdf: true };
	abstract readonly key: string;
	abstract readonly memory: Memory;
	protected doc?: OfficeDocument;
	protected page?: Page;
	protected kind?: Kind;
	/** The file asked for, also before it is open. */
	protected file?: vscode.Uri;
	protected opening?: Promise<Page>;
	/** It is asked whether the unsaved changes are to be saved. */
	protected closing = false;
	private readonly steps: Step[] = [];
	private at = 0;
	private keeping?: NodeJS.Timeout;
	private kept = false;
	private turn = 0;
	private readonly backups: Backups;
	/** `root`: where the plugin lies. */
	constructor(
		protected readonly folder: vscode.Uri,
		protected readonly root: string,
	) {
		this.backups = new Backups(folder, root);
	}

	/** What is told to the page. */
	protected abstract post(message: unknown): void;
	/** The file's name, or whether it has unsaved changes, is another one. */
	protected abstract named(): void;
	/** The file was read from its place. */
	protected onRead(_file: vscode.Uri): void {}
	/** Another file is shown from now on; `again`: the page is there and has to begin anew. */
	protected abstract onOpen(again: boolean): void;

	// --- which file ---
	/** Shows a file here, or without one nothing. */
	protected open(to: vscode.Uri | undefined, again = false, ready?: Promise<OfficeDocument>): void {
		this.leave();
		this.file = to;
		this.kind = to && kindOf(to.path);
		this.steps.length = this.at = 0;
		const turn = ++this.turn;
		if (to) {
			this.opening = (async () => {
				if (!this.kind) {
					throw new Error(say('unknownKind', path.posix.basename(to.path)));
				}
				const doc = await (ready ?? this.read(to, this.kind));
				if (this.turn !== turn) {
					doc.dispose();
					throw new Error('closed');
				}
				return this.show(doc);
			})();
			this.opening.catch(() => {
				/* told to the page when it asks */
			});
		}
		this.onOpen(again);
	}
	private async read(target: vscode.Uri, kind: Kind): Promise<OfficeDocument> {
		const from = this.placeFor(target);
		try {
			const doc = await this.backups.read(from, target, kind);
			this.kept = true;
			return doc;
		} catch (error) {
			if (
				await vscode.workspace.fs.stat(from).then(
					() => true,
					() => false,
				)
			) {
				console.warn(`office: ${String(error)}`);
				this.tell(say('backupLost', path.posix.basename(target.path)));
				void vscode.workspace.fs.delete(from);
			}
		}
		let doc: OfficeDocument;
		try {
			doc = await OfficeDocument.load(target, kind, this.root);
		} catch (error) {
			throw (error as { code?: string }).code === 'ENOENT' ? new Problem('gone', target.fsPath) : error;
		}
		this.onRead(target);
		return doc;
	}
	private show(doc: OfficeDocument): Page {
		this.doc = doc;
		const page = (this.page = new Page(1, doc, message => this.post(message)));
		doc.shown.add(this.visibility);
		doc.watch();
		doc.onDidChange(change => {
			page.post(changeFor(change, page));
			this.named();
			this.keep();
		});
		this.named();
		return page;
	}
	/** Whether somebody sees the page. */
	protected readonly visibility = { visible: true };
	protected leave(): void {
		clearTimeout(this.keeping);
		this.page?.gone();
		this.doc?.dispose();
		this.page = this.doc = this.opening = undefined;
		this.kept = false;
	}

	// --- unsaved work ---
	private get keptAt(): vscode.Uri {
		return this.placeFor(this.doc!.uri);
	}
	protected placeFor(target: vscode.Uri): vscode.Uri {
		return target.scheme === 'untitled'
			? vscode.Uri.joinPath(this.folder, 'unsaved', target.path.split('/')[1])
			: placeOf(this.folder, target);
	}
	private keep(): void {
		clearTimeout(this.keeping);
		const { doc } = this;
		if (!doc) {
			return;
		}
		if (!doc.dirty) {
			if (this.kept) {
				this.kept = false;
				void this.backups.forget(doc, this.keptAt, false);
			}
			return;
		}
		this.keeping = setTimeout(() => void this.keepNow(), 1200);
	}
	/** Puts the unsaved changes where they are found again. */
	protected async keepNow(): Promise<void> {
		clearTimeout(this.keeping);
		const { doc } = this;
		if (doc?.dirty) {
			this.kept = true;
			await this.backups.write(doc, this.keptAt).catch(error => console.warn(`office: ${String(error)}`));
		}
	}
	/** The unsaved changes are not wanted, or there are none. */
	protected async forget(): Promise<void> {
		clearTimeout(this.keeping);
		if (this.doc) {
			await this.backups.forget(this.doc, this.keptAt, true);
			this.kept = false;
		}
	}
	protected peek(backup: vscode.Uri): ReturnType<Backups['peek']> {
		return this.backups.peek(backup);
	}
	/** The last word may still be on the page. */
	protected async settle(): Promise<void> {
		await Promise.race([this.page?.make('settle'), new Promise(done => setTimeout(done, 1500))]).catch(() => {});
	}
	/** Whether the file may go: asks what becomes of unsaved changes. */
	protected async mayClose(): Promise<boolean> {
		if (this.closing) {
			return false;
		}
		this.closing = true;
		await this.settle();
		this.closing = false;
		const { doc } = this;
		if (!doc?.dirty) {
			return true;
		}
		this.closing = true;
		try {
			const yes = say('save');
			const no = say('dontSave');
			const answer = await this.choose(say('unsaved', doc.name), yes, no);
			if (answer === yes) {
				await this.save();
				return !this.doc?.dirty || this.doc !== doc;
			}
			if (answer !== no) {
				return false;
			}
			await this.forget();
			return true;
		} catch (error) {
			if (!declined(error)) {
				this.tell(problemText(error));
			}
			return false;
		} finally {
			this.closing = false;
		}
	}

	// --- around the page ---
	abstract choose(text: string, ...answers: string[]): Promise<string | undefined>;
	abstract tell(text: string): void;
	abstract pick(many: boolean, filters: Record<string, string[]>): Promise<vscode.Uri[]>;
	abstract place(proposed: vscode.Uri): Promise<vscode.Uri | undefined>;
	abstract outside(url: string): Promise<unknown>;
	abstract copy(text: string): Promise<unknown>;
	abstract paste(): Promise<string>;
	abstract print(job: PrintJob): Promise<unknown>;
	abstract toPdf(job: PrintJob): Promise<Uint8Array>;
	abstract refer(picked: Picked | undefined): Promise<unknown>;
	abstract trash(): Promise<unknown>;
	abstract reveal(): Promise<unknown>;
	writing(): void {}
	async edit(edit: Edit): Promise<unknown> {
		return this.doc!.run(
			edit,
			(_label, undo, redo) => {
				this.steps.length = this.at;
				this.steps.push({ undo, redo });
				this.at++;
			},
			1,
		);
	}
	private async step(back: boolean): Promise<void> {
		const step = this.steps[back ? this.at - 1 : this.at];
		if (!step) {
			return;
		}
		this.at += back ? -1 : 1;
		try {
			await (back ? step.undo() : step.redo());
		} catch (error) {
			this.steps.length = this.at = 0;
			throw error;
		}
	}
	async save(): Promise<void> {
		const doc = this.doc!;
		const was = this.keptAt;
		const to = await save(doc, this, () => this.page);
		if (to) {
			await this.moved(doc, was, to);
		}
	}
	/** It goes on with the file that it was saved as. */
	private async moved(doc: OfficeDocument, was: vscode.Uri, to: vscode.Uri): Promise<void> {
		const { password } = doc;
		clearTimeout(this.keeping);
		await this.backups.forget(doc, was, true);
		if (this.closing) {
			this.leave();
			return;
		}
		this.open(
			to,
			true,
			password === undefined
				? undefined
				: OfficeDocument.load(to, doc.kind, this.root).then(async opened => {
						await opened.unlock(password);
						return opened;
					}),
		);
	}
	async reload(): Promise<unknown> {
		this.steps.length = this.at = 0;
		return this.doc!.revert();
	}
	async go(to: vscode.Uri): Promise<unknown> {
		if (!(await this.mayClose())) {
			return undefined;
		}
		return this.open(to, true);
	}
	async command(name: string, _rest: unknown[] = []): Promise<unknown> {
		switch (name) {
			case 'undo':
				return this.step(true);
			case 'redo':
				return this.step(false);
			case 'workbench.action.files.save':
				await this.settle();
				return this.doc?.dirty || this.doc?.uri.scheme === 'untitled'
					? this.save().catch(error => {
							if (!declined(error)) {
								throw error;
							}
						})
					: undefined;
			case 'workbench.action.files.saveAs': {
				await this.settle();
				const doc = this.doc!;
				const was = this.keptAt;
				const to = await this.place(doc.uri);
				if (to) {
					try {
						await saveAs(doc, to, this, () => this.page);
					} catch (error) {
						if (declined(error)) {
							return undefined;
						}
						throw error;
					}
					await this.moved(doc, was, to);
				}
				return undefined;
			}
		}
		return undefined;
	}
}
