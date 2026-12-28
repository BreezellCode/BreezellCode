import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { extensionOf, ENDINGS, Kind, kindOf, WRITABLE_EXTENSIONS } from '../core/kinds';
import { answer, hear, Page, PrintJob, problemText } from '../host/around';
import type { Picked } from '../host/chat';
import { fresh } from '../host/create';
import { Memory } from '../host/memory';
import { OfficeDocument } from '../host/document';
import { say, wordsFor } from '../host/words';
import { FileAlone } from './file';
import { Recent } from './recent';

type Hosted = import('vscode').breezell.HostedWindow;
interface Asked {
	id?: number;
	m: string;
	a?: unknown;
	q?: string;
}
let memory: Memory | undefined;
const key = randomBytes(16).toString('hex');
const uri = (file: string): vscode.Uri => vscode.Uri.file(file);
const NEW: Record<string, [Kind, string, string]> = {
	'office.newSheet': ['sheet', 'newSheet', 'xlsx'],
	'office.newDocument': ['document', 'newDocument', 'docx'],
	'office.newSlides': ['slides', 'newSlides', 'pptx'],
};

/** Serves one window that the system or the start page opened. */
class FileWindow extends FileAlone {
	readonly key = key;
	readonly memory: Memory;
	private readonly recent: Recent;
	constructor(private readonly hosted: Hosted) {
		super(uri(hosted.storage), hosted.pluginRoot);
		this.memory = memory ??= new Memory(hosted.storage);
		this.recent = new Recent(path.join(hosted.storage, 'recent.json'));
		hosted.onMessage(message => void this.hear(message as Asked));
		hosted.mayClose = () => this.mayClose();
		hosted.onDidClose(() => this.end());
		this.open(hosted.file === undefined ? undefined : uri(hosted.file));
	}

	// --- which file ---
	protected post(message: unknown): void {
		this.hosted.postMessage(message);
	}
	/** Without a file it is the page to start from. */
	protected onOpen(again: boolean): void {
		const to = this.file;
		void this.hosted.show(to?.scheme === 'file' ? { file: to.fsPath } : { file: '', name: to && path.posix.basename(to.path) });
		if (again) {
			this.hosted.postMessage({ m: 'again', kind: this.kind });
		}
	}
	protected override onRead(file: vscode.Uri): void {
		void this.recent.add(file.fsPath);
	}
	protected named(): void {
		const { doc } = this;
		if (doc) {
			void this.hosted.show({ ...(doc.uri.scheme === 'file' ? { file: doc.uri.fsPath } : {}), name: doc.name, edited: doc.dirty });
		}
	}

	// --- the page ---
	private async hear(message: Asked): Promise<void> {
		if (message.m === 'hello') {
			this.hosted.postMessage({ m: 'page', kind: this.opening ? (this.kind ?? 'none') : 'start' });
			return;
		}
		if (!this.opening) {
			try {
				this.hosted.postMessage({ id: message.id, v: await this.start(message) });
			} catch (error) {
				this.hosted.postMessage({ id: message.id, e: { key: 'failed', text: problemText(error) } });
			}
			return;
		}
		let page: Page;
		try {
			page = await this.opening;
		} catch (error) {
			if (message.id !== undefined) {
				this.hosted.postMessage({ id: message.id, e: { key: 'failed', text: problemText(error), words: wordsFor('start') } });
			}
			return;
		}
		await hear(page, message, this);
	}
	/** What the page to start from asks. */
	private async start(message: Asked): Promise<unknown> {
		switch (message.m) {
			case 'start':
				return {
					overview: { recent: await this.recent.list(), lost: await this.lost(), kinds: await this.hosted.fileKinds() },
					name: '',
					words: { ...wordsFor('start') },
					lang: say('lang'),
					readonly: false,
					conflict: false,
					mac: process.platform === 'darwin',
					key,
					uri: '',
					alone: true,
				};
			case 'openRecent':
				this.open(uri(String(message.a)), true);
				return undefined;
			case 'forgetRecent':
				return this.recent.clear();
			case 'kinds':
				return this.hosted.chooseFileKinds(message.a as string[]);
			case 'openLost': {
				const { id, name } = message.a as { id: string; name: string };
				const target = vscode.Uri.from({ scheme: 'untitled', path: `/${id}/${name}` });
				this.open(target, true);
				return undefined;
			}
			case 'command':
				return this.command((message.a as string[])[0]);
			case 'problem':
				return this.tell(String(message.a));
		}
		return undefined;
	}
	/** New files that were never saved, from a window that ended without asking. */
	private async lost(): Promise<{ id: string; name: string; at: number }[]> {
		const unsavedFolder = vscode.Uri.joinPath(this.folder, 'unsaved');
		const found: { id: string; name: string; at: number }[] = [];
		for (const [folderName] of await vscode.workspace.fs.readDirectory(unsavedFolder).then(
			entries => entries,
			() => [] as [string, number][],
		)) {
			if (!/^new-/.test(folderName)) {
				continue;
			}
			try {
				const backup = vscode.Uri.joinPath(unsavedFolder, folderName);
				found.push({
					id: folderName,
					name: (await this.peek(backup)).name ?? '',
					at: (await vscode.workspace.fs.stat(backup)).mtime,
				});
			} catch {
				/* being written, or not ours */
			}
		}
		return found.filter(file => kindOf(file.name));
	}

	// --- unsaved work ---
	private async end(): Promise<void> {
		if (!this.doc?.dirty) {
			await this.forget();
		}
		this.leave();
		await this.memory.write();
	}

	// --- around the page ---
	async choose(text: string, ...answers: string[]): Promise<string | undefined> {
		const chosen = await this.hosted.confirm({ message: text, type: 'warning', buttons: [...answers, say('cancel')] });
		return answers[chosen];
	}
	tell(text: string): void {
		void this.hosted.confirm({ message: text, type: 'error', buttons: [say('ok')] });
	}
	private get near(): string | undefined {
		return this.doc?.uri.scheme === 'file' ? path.dirname(this.doc.uri.fsPath) : undefined;
	}
	async pick(many: boolean, filters: Record<string, string[]>): Promise<vscode.Uri[]> {
		return (
			await this.hosted.pickFiles({
				many,
				folder: this.near,
				filters: Object.entries(filters).map(([name, extensions]) => ({ name, extensions })),
			})
		).map(uri);
	}
	async place(proposed: vscode.Uri): Promise<vscode.Uri | undefined> {
		const name = path.posix.basename(proposed.path);
		const extension = extensionOf(name);
		const kind = this.kind && kindOf(name) === this.kind ? this.kind : undefined;
		const extensions = kind ? [extension, ...WRITABLE_EXTENSIONS[kind].filter(other => other !== extension)] : [extension];
		const to = await this.hosted.pickSavePlace({
			path: proposed.scheme === 'file' ? proposed.fsPath : name,
			filters: extensions.map(extension => ({ name: extension.toUpperCase(), extensions: [extension] })),
		});
		return to === undefined ? undefined : uri(extensionOf(to) ? to : `${to}.${extension}`);
	}
	async outside(url: string): Promise<unknown> {
		return this.hosted.openExternal(url);
	}
	async copy(text: string): Promise<unknown> {
		return this.hosted.writeClipboard({ text });
	}
	async paste(): Promise<string> {
		return this.hosted.readClipboard();
	}
	async print(job: PrintJob): Promise<unknown> {
		return this.hosted.print(job);
	}
	async toPdf(job: PrintJob): Promise<Uint8Array> {
		return this.hosted.toPdf(job);
	}
	/** The Agent lives in an editor window: the file is opened there, with what is selected at the message box. It reads the file from the disk, so that has to be up to date. */
	async refer(picked: Picked | undefined): Promise<unknown> {
		const doc = this.doc!;
		if (doc.dirty || doc.uri.scheme !== 'file') {
			if ((await this.choose(say('saveToAsk', doc.name), say('save'))) !== say('save')) {
				return undefined;
			}
			await this.save();
		}
		const shown = this.doc ?? doc;
		const text = picked && (await shown.call<string>('excerpt', { ...picked.query, max: 18_000 }).catch(() => undefined));
		return this.hosted.openInEditor(shown.uri.fsPath, { label: picked?.label.slice(0, 120), text });
	}
	async reveal(): Promise<unknown> {
		return this.hosted.revealFile(this.doc!.uri.fsPath);
	}
	async trash(): Promise<unknown> {
		const { uri: file } = this.doc!;
		if ((await this.choose(say('toTrash', path.posix.basename(file.path)), say('trash'))) !== say('trash')) {
			return undefined;
		}
		const names = (await answer(this.page!, { m: 'folder' }, this)) as string[];
		const index = names.indexOf(path.posix.basename(file.path));
		const next = names[index + 1] ?? names[index - 1];
		await this.hosted.trashFile(file.fsPath);
		if (next) {
			this.open(vscode.Uri.joinPath(file, '..', next), true);
		} else {
			this.open(undefined, true);
		}
		return undefined;
	}

	override async command(name: string): Promise<unknown> {
		const made = NEW[name];
		if (made) {
			const [kind, title, extension] = made;
			const target = vscode.Uri.from({
				scheme: 'untitled',
				path: `/new-${randomBytes(8).toString('hex')}/${say(title)}.${extension}`,
			});
			/* the page to start from, in a window of its own */
			if (this.opening) {
				return this.hosted.openFile();
			}
			this.open(
				target,
				true,
				fresh(this.hosted.pluginRoot, kind, target.path).then(
					bytes => new OfficeDocument(target, kind, this.hosted.pluginRoot, bytes),
				),
			);
			return undefined;
		}
		switch (name) {
			case 'office.openFile': {
				const chosen = await this.hosted.pickFiles({
					many: true,
					folder: this.near,
					filters: [{ name: 'Office', extensions: Object.values(ENDINGS).flat() }],
				});
				if (!this.opening && chosen.length === 1) {
					this.open(uri(chosen[0]), true);
					return undefined;
				}
				for (const file of chosen) {
					await this.hosted.openFile(file);
				}
				return undefined;
			}
			case 'office.openInEditor':
			case 'office.openAsText': {
				const target = this.file;
				if (target?.scheme === 'file' && (await this.mayClose())) {
					await this.hosted.openInEditor(target.fsPath);
					await this.hosted.close();
				}
				return undefined;
			}
			case 'office.newWindow':
			case 'office.fromSystem':
				/* the page to start from has the choice */
				return this.hosted.openFile();
			case 'office.close':
				return this.hosted.close();
		}
		return super.command(name);
	}
}

export function open(hosted: Hosted): void {
	(vscode.env as { language: string }).language = hosted.language;
	new FileWindow(hosted);
}
