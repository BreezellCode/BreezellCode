import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { Kind } from '../core/kinds';
import { Around, declined, hear, changeFor, Page, PrintJob, problemText, save, saveAs } from './around';
import { Backups } from './backup';
import { Picked, referTo } from './chat';
import { Change, Edit, OfficeDocument } from './document';
import { offerSystem } from './system';
import { say } from './words';
import { Memory } from './memory';

/** A page in an editor tab. */
export class Shown extends Page {
	constructor(
		id: number,
		doc: OfficeDocument,
		readonly panel: vscode.WebviewPanel,
	) {
		super(id, doc, m => void panel.webview.postMessage(m));
	}
}

export const VIEW: Record<Kind, string> = {
	sheet: 'office.sheet',
	document: 'office.document',
	pdf: 'office.pdf',
	slides: 'office.slides',
	picture: 'office.picture',
};

/** All open files of the plugin and the pages that show them. */
export class Editors implements vscode.Disposable {
	readonly docs = new Map<string, OfficeDocument>();
	readonly pages = new Set<Shown>();
	private next = 1;
	/** When the person last wrote something in an editor. */
	private wrote = 0;
	private readonly opened = new vscode.EventEmitter<OfficeDocument>();
	readonly onDidOpen = this.opened.event;
	front?: Shown;
	readonly key = randomBytes(16).toString('hex');
	private readonly own: vscode.Disposable[] = [];
	private readonly providers = new Map<Kind, Provider>();
	readonly backups: Backups;
	readonly memory: Memory;
	constructor(readonly context: vscode.ExtensionContext) {
		this.backups = new Backups(context.globalStorageUri, context.extensionPath);
		this.memory = new Memory(context.globalStorageUri.fsPath);
		for (const kind of Object.keys(VIEW) as Kind[]) {
			const provider = new Provider(this, kind);
			this.providers.set(kind, provider);
			this.own.push(
				vscode.window.registerCustomEditorProvider(VIEW[kind], provider, {
					supportsMultipleEditorsPerDocument: true,
					webviewOptions: { retainContextWhenHidden: false },
				}),
			);
		}
		this.own.push(
			vscode.workspace.onDidChangeTextDocument(event => {
				if (event.contentChanges.length && event.document === vscode.window.activeTextEditor?.document) {
					this.writing();
				}
			}),
		);
	}
	writing(): void {
		this.wrote = Date.now();
	}
	/** Shows a file for the agent. The keyboard stays where it is, and what someone is just writing in is not covered. */
	async show(uri: vscode.Uri, kind: Kind): Promise<void> {
		await vscode.commands.executeCommand('vscode.openWith', uri, VIEW[kind], {
			preserveFocus: true,
			preview: false,
			...(Date.now() - this.wrote < 20_000 ? { viewColumn: vscode.ViewColumn.Beside } : {}),
		});
	}
	add(doc: OfficeDocument): void {
		this.docs.set(doc.uri.toString(), doc);
		doc.watch();
		doc.onDidDispose(() => {
			if (this.docs.get(doc.uri.toString()) === doc) {
				this.docs.delete(doc.uri.toString());
			}
		});
		this.opened.fire(doc);
	}
	page(doc: OfficeDocument): Shown | undefined {
		return this.front?.doc === doc
			? this.front
			: ([...this.pages].find(page => page.doc === doc && page.panel.visible) ?? [...this.pages].find(page => page.doc === doc));
	}
	/** Does an edit on an open file as the user would, so it can be undone and shows the file as edited. */
	edit(doc: OfficeDocument, edit: Edit, from?: number) {
		return this.providers.get(doc.kind)!.edit(doc, edit, from);
	}
	number(): number {
		return this.next++;
	}
	dispose(): void {
		void this.memory.write();
		this.own.forEach(disposable => disposable.dispose());
		this.docs.forEach(doc => doc.dispose());
		this.opened.dispose();
	}
}

/** Breezell's editor around a file. */
class InEditor implements Around {
	readonly can = { ask: true, print: true, pdf: true };
	readonly alone = false;
	readonly key: string;
	readonly memory: Memory;
	constructor(
		private readonly all: Editors,
		private readonly provider: Provider,
		private readonly doc: OfficeDocument,
		private readonly page?: Shown,
	) {
		this.key = all.key;
		this.memory = all.memory;
	}
	async choose(text: string, ...answers: string[]): Promise<string | undefined> {
		return vscode.window.showWarningMessage(text, { modal: true }, ...answers);
	}
	tell(text: string): void {
		void vscode.window.showErrorMessage(text);
	}
	async pick(many: boolean, filters: Record<string, string[]>): Promise<vscode.Uri[]> {
		return (await vscode.window.showOpenDialog({ canSelectMany: many, filters })) ?? [];
	}
	async place(proposed: vscode.Uri): Promise<vscode.Uri | undefined> {
		return vscode.window.showSaveDialog({ defaultUri: proposed });
	}
	async outside(url: string): Promise<unknown> {
		return vscode.env.openExternal(vscode.Uri.parse(url));
	}
	async copy(text: string): Promise<unknown> {
		return vscode.env.clipboard.writeText(text);
	}
	async paste(): Promise<string> {
		return vscode.env.clipboard.readText();
	}
	async print(job: PrintJob): Promise<unknown> {
		return vscode.breezell.printing.print(job);
	}
	async toPdf(job: PrintJob): Promise<Uint8Array> {
		return vscode.breezell.printing.toPdf(job);
	}
	async edit(edit: Edit): Promise<unknown> {
		return this.all.edit(this.doc, edit, this.page?.id);
	}
	writing(): void {
		this.all.writing();
	}
	async save(): Promise<unknown> {
		await this.provider.saveCustomDocument(this.doc);
		/* the editor may still take it for edited */
		return vscode.workspace.save(this.doc.uri);
	}
	async reload(): Promise<unknown> {
		this.page?.panel.reveal();
		return vscode.commands.executeCommand('workbench.action.files.revert');
	}
	async refer(picked: Picked | undefined): Promise<unknown> {
		return referTo(this.doc, picked);
	}
	/** For this file, whichever window is in front. */
	async command(name: string, rest: unknown[]): Promise<unknown> {
		return name.endsWith('.save')
			? vscode.workspace.save(this.doc.uri)
			: name.endsWith('.saveAs')
				? vscode.workspace.saveAs(this.doc.uri)
				: vscode.commands.executeCommand(name, ...(name.startsWith('office.') && !rest.length ? [this.doc.uri] : rest));
	}
	async go(to: vscode.Uri): Promise<unknown> {
		return vscode.commands.executeCommand('vscode.openWith', to, VIEW[this.doc.kind], {
			preview: true,
			viewColumn: this.page?.panel.viewColumn,
		});
	}
	async trash(): Promise<unknown> {
		return vscode.workspace.fs.delete(this.doc.uri, { useTrash: true });
	}
	async reveal(): Promise<unknown> {
		return vscode.commands.executeCommand('revealFileInOS', this.doc.uri);
	}
}

class Provider implements vscode.CustomEditorProvider<OfficeDocument> {
	private readonly edits = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<OfficeDocument>>();
	readonly onDidChangeCustomDocument = this.edits.event;
	/** The next picture comes to the page of the last one: nothing goes dark in between. An older Breezell does not ask for this. */
	readonly showCustomDocument?: (doc: OfficeDocument, panel: vscode.WebviewPanel) => void;
	constructor(
		private readonly all: Editors,
		private readonly kind: Kind,
	) {
		if (kind === 'picture') {
			this.showCustomDocument = (doc, panel) => this.connect(doc, panel).post({ m: 'again' });
		}
	}

	async openCustomDocument(uri: vscode.Uri, open: vscode.CustomDocumentOpenContext): Promise<OfficeDocument> {
		let doc: OfficeDocument | undefined;
		if (open.backupId) {
			try {
				doc = await this.all.backups.read(vscode.Uri.parse(open.backupId), uri, this.kind);
				this.unsaved.add(doc);
			} catch {
				void vscode.window.showWarningMessage(say('backupLost', uri.path.split('/').pop()!));
			}
		}
		if (!doc) {
			try {
				doc = await OfficeDocument.load(uri, this.kind, this.all.context.extensionPath);
			} catch (error) {
				throw new Error(problemText(error));
			}
		}
		this.all.add(doc);
		setTimeout(() => void offerSystem(this.all.context.globalState), 3000);
		return doc;
	}
	async edit(doc: OfficeDocument, edit: Edit, from?: number) {
		return doc.run(
			edit,
			(label, undo, redo) => {
				const withPlainError = (action: () => Promise<void>) => async () => {
					try {
						await action();
					} catch (error) {
						throw new Error(problemText(error));
					}
				};
				this.edits.fire({ document: doc, label, undo: withPlainError(undo), redo: withPlainError(redo) });
			},
			from,
		);
	}

	/** The page that draws a changed picture; a hidden one is brought to the front, because the editor keeps no hidden pages. */
	private async pageOf(doc: OfficeDocument): Promise<Shown | undefined> {
		const page = this.all.page(doc);
		if (page && doc.kind === 'picture' && !page.panel.visible) {
			page.panel.reveal(undefined, true);
			for (let tries = 0; tries < 50 && !page.panel.visible; tries++) {
				await new Promise(done => setTimeout(done, 50));
			}
		}
		return page;
	}
	private around(doc: OfficeDocument): Around {
		return new InEditor(this.all, this, doc, this.all.page(doc));
	}
	async saveCustomDocument(doc: OfficeDocument): Promise<void> {
		try {
			const to = await save(doc, this.around(doc), () => this.pageOf(doc));
			if (to) {
				await vscode.commands.executeCommand('vscode.openWith', to, VIEW[doc.kind]);
				const oldTabs = vscode.window.tabGroups.all
					.flatMap(group => group.tabs)
					.filter(tab => tab.input instanceof vscode.TabInputCustom && tab.input.uri.toString() === doc.uri.toString());
				/* once the editor knows that it was saved */
				setTimeout(() => void vscode.window.tabGroups.close(oldTabs), 100);
			}
		} catch (error) {
			throw declined(error) ? error : new Error(problemText(error));
		}
	}
	async saveCustomDocumentAs(doc: OfficeDocument, to: vscode.Uri): Promise<void> {
		try {
			await saveAs(doc, to, this.around(doc), () => this.pageOf(doc));
		} catch (error) {
			throw declined(error) ? error : new Error(problemText(error));
		}
	}
	async revertCustomDocument(doc: OfficeDocument): Promise<void> {
		try {
			await doc.revert();
		} catch (error) {
			throw new Error(problemText(error));
		}
	}
	async backupCustomDocument(doc: OfficeDocument, context: vscode.CustomDocumentBackupContext): Promise<vscode.CustomDocumentBackup> {
		const to = context.destination;
		await this.all.backups.write(doc, to);
		return { id: to.toString(), delete: () => this.all.backups.forget(doc, to, doc.disposed) };
	}

	/** Came back from a backup: the editor would take it for saved once the edits since then are undone, so it is told otherwise. */
	private readonly unsaved = new WeakSet<OfficeDocument>();
	private readonly disconnects = new WeakMap<vscode.WebviewPanel, () => void>();
	/** From here on the page of this panel is the one of this file. */
	private connect(doc: OfficeDocument, panel: vscode.WebviewPanel): Shown {
		this.disconnects.get(panel)?.();
		const { all } = this;
		const page = new Shown(all.number(), doc, panel);
		const around = new InEditor(all, this, doc, page);
		const visibility = { visible: panel.visible };
		all.pages.add(page);
		doc.shown.add(visibility);
		const tellChange = (change: Change) => {
			if (panel.visible) {
				page.post(changeFor(change, page));
			}
		};
		const listeners = [
			doc.onDidChange(tellChange),
			panel.onDidChangeViewState(() => {
				if (visibility.visible !== panel.visible) {
					visibility.visible = panel.visible;
					if (!panel.visible) {
						doc.settle();
					}
				}
				if (panel.active) {
					all.front = page;
				} else if (all.front === page && !panel.visible) {
					all.front = undefined;
				}
			}),
			panel.webview.onDidReceiveMessage((message: { id?: number; m: string; a?: unknown; q?: string }) => hear(page, message, around)),
		];
		if (this.unsaved.delete(doc)) {
			this.edits.fire({ document: doc } as vscode.CustomDocumentEditEvent<OfficeDocument>);
		}
		this.disconnects.set(panel, () => {
			this.disconnects.delete(panel);
			listeners.forEach(listener => listener.dispose());
			all.pages.delete(page);
			page.gone();
			doc.shown.delete(visibility);
			doc.settle();
			if (all.front === page) {
				all.front = undefined;
			}
		});
		if (panel.active) {
			all.front = page;
		}
		return page;
	}
	async resolveCustomEditor(doc: OfficeDocument, panel: vscode.WebviewPanel): Promise<void> {
		const view = panel.webview;
		const dist = vscode.Uri.joinPath(this.all.context.extensionUri, 'dist');
		view.options = { enableScripts: true, localResourceRoots: [dist] };
		this.connect(doc, panel);
		panel.onDidDispose(() => this.disconnects.get(panel)?.());
		const nonce = randomBytes(18).toString('base64');
		const script = view.asWebviewUri(vscode.Uri.joinPath(dist, 'view', `${this.kind}.js`));
		const isPdf = this.kind === 'pdf';
		const csp = `default-src 'none'; script-src 'nonce-${nonce}'${isPdf ? ` ${view.cspSource} 'wasm-unsafe-eval'` : ''}; style-src 'nonce-${nonce}' ${view.cspSource}; style-src-attr 'unsafe-inline'; img-src blob: data:; media-src blob: data:; font-src blob: data: ${view.cspSource}; worker-src blob:; connect-src ${isPdf ? view.cspSource : "'none'"};`;
		view.html = `<!DOCTYPE html><html lang="${vscode.env.language}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width"><title></title></head><body data-nonce="${nonce}"${isPdf ? ` data-pdf="${view.asWebviewUri(vscode.Uri.joinPath(dist, 'pdf'))}"` : ''}><script nonce="${nonce}" src="${script}"${isPdf ? ' type="module"' : ''}></script></body></html>`;
	}
}
