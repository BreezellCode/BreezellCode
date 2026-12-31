import * as vscode from 'vscode';
import { Kind, kindOf, newerName } from '../core/kinds';
import { actionsOf, how } from '../agent/how';
import { Problem } from '../core/problem';
import type { Outcome } from '../worker/serve';
import { isThere, uriInNewFormat } from './around';
import { Editors } from './editor';
import { OfficeDocument } from './document';
import { fresh } from './create';
import { say } from './words';

type Input = { readonly [name: string]: unknown };
type Files = vscode.breezell.ToolContext;
type ToolCode = (input: Input, files: Files) => Promise<string>;

/** How long a file that is only read stays loaded for the next call. */
const KEEP_READ_MS = 60_000;
/** An edit was planned on a state of the file that is gone: so many times it is planned again. */
const PLAN_TRIES = 6;
const PAGE_NUMBERS_MS = 1500;

const PROBLEMS: Record<string, string> = {
	needsPassword: 'The file is protected with a password. Ask the user to open it and type the password; then it can be read here',
	oldOrLocked: 'The file is protected in a way the plugin cannot open, or comes from an Office version older than 1995',
	oldWord: 'The file is from Word 95 or older, which the plugin cannot read',
	locked: 'The file is protected with a password',
	damaged: 'The file cannot be read: it is damaged or not of this kind',
	tooLarge: 'The file is too large',
	badFormula: 'This formula cannot be read',
	partOfArray: 'The cell belongs to an array formula, which can only be changed as a whole',
	noSheet: 'There is no sheet with this name',
	badRange: 'Not a range',
	sheetName: 'A sheet name must be new, at most 31 characters, without \\ / ? * [ ] :',
	lastSheet: 'A workbook needs one visible sheet',
	mergedSort: 'Merged cells in the range: take the merge away first',
	pivotCut: 'This would cut a pivot table',
	noFilter: 'Set a filter on a range with a heading row first',
	offSheet: 'Outside of the sheet',
	tooMany: 'Too many cells at once',
	notFound: 'This text or place is not in the file',
	readOnlyPdf: 'This PDF is encrypted; it can be read but not changed',
	oddPdf: 'The structure of this PDF is damaged; it can be read but not changed',
	lastPage: 'A PDF needs at least one page',
	lastSlide: 'A presentation needs at least one slide',
	badEdit: 'This edit cannot be read',
};

/** What went wrong, for the agent. */
function english(error: unknown): string {
	if (error instanceof Problem) {
		return `${PROBLEMS[error.key] ?? error.key}${error.detail ? ` (${error.detail})` : ''}`;
	}
	return error instanceof Error ? error.message : String(error);
}

function knownKind(path: string): Kind {
	const kind = kindOf(path);
	if (!kind) {
		throw new Error('Not a file these tools know: spreadsheets, Word documents, PDF, presentations and pictures');
	}
	return kind;
}

const pathIn = (input: Input): string => {
	const path = String(input.path ?? '').trim();
	if (!path) {
		throw new Error('path is missing');
	}
	return path;
};

/** Tools for Breezell's agent: it reads the files and edits them in the open editor, where the user sees and can undo it. */
export class AgentTools implements vscode.Disposable {
	private readonly registered: vscode.Disposable[] = [];
	private readonly listeners: vscode.Disposable[] = [];
	private offered = false;
	private asked = false;
	/** Files that are read without showing them. */
	private readonly quiet = new Map<string, { readonly doc: OfficeDocument; end: NodeJS.Timeout }>();

	constructor(private readonly editors: Editors) {
		const breezell = vscode.breezell as typeof vscode.breezell | undefined;
		if (!breezell?.tools) {
			return;
		}
		void this.offer(false);
		this.listeners.push(
			breezell.onDidChangePermissions(() => void this.offer(false)),
			editors.onDidOpen(() => {
				if (!this.asked) {
					this.asked = true;
					setTimeout(() => void this.offer(true), 1500);
				}
			}),
		);
	}

	/** The first office file that is opened is the moment to ask for the permission; not Breezell's start. */
	private async offer(ask: boolean): Promise<void> {
		if (this.offered) {
			return;
		}
		const state = await vscode.breezell.permissionState('agent.tools');
		if (this.offered || state === 'denied' || (state === 'ask' && !ask)) {
			return;
		}
		this.offered = true;
		this.register('office_read', (input, files) => this.read(input, files));
		this.register('office_create', (input, files) => this.create(input, files));
		this.register('office_edit', (input, files) => this.edit(input, files));
	}

	private register(name: string, code: ToolCode): void {
		const manifest = this.editors.context.extension.packageJSON as { contributes: { breezell: { tools: { name: string }[] } } };
		if (!manifest.contributes.breezell.tools.some(tool => tool.name === name)) {
			return;
		}
		this.registered.push(
			vscode.breezell.tools.register(name, {
				invoke: async (input, _token, files) => {
					try {
						return await code(input, files);
					} catch (error) {
						return { text: english(error), isError: true };
					}
				},
			}),
		);
	}

	/** An open file as it is now, edits included; another one is read without showing it. */
	private async reading(uri: vscode.Uri): Promise<OfficeDocument> {
		const key = uri.toString();
		const open = this.editors.docs.get(key);
		if (open) {
			return open;
		}
		const forget = () => {
			this.quiet.get(key)?.doc.dispose();
			this.quiet.delete(key);
		};
		const kept = this.quiet.get(key);
		if (kept) {
			clearTimeout(kept.end);
			if (!(await kept.doc.changedOnDisk())) {
				kept.end = setTimeout(forget, KEEP_READ_MS);
				return kept.doc;
			}
			forget();
		}
		const doc = await OfficeDocument.load(uri, knownKind(uri.path), this.editors.context.extensionPath);
		this.quiet.set(key, { doc, end: setTimeout(forget, KEEP_READ_MS) });
		return doc;
	}

	private async read(input: Input, files: Files): Promise<string> {
		const path = pathIn(input);
		if (input.how === true) {
			return how(knownKind(path));
		}
		const doc = await this.reading(await files.file(path, 'read'));
		const unsaved = doc.dirty ? '(open in the editor, with changes that are not saved yet)\n' : '';
		return `${unsaved}${await doc.call<string>('read', input)}`;
	}

	private async edit(input: Input, files: Files): Promise<string> {
		const asked = await files.file(pathIn(input), 'write');
		const kind = knownKind(asked.path);
		const edits = this.editsIn(input, kind);
		const said: string[] = [];
		const uri = await this.writable(asked, kind, said);
		const doc = await this.opened(uri, kind);

		const pages = edits.filter(edit => edit.action === 'save_pages');
		const changes = await this.withFiles(
			edits.filter(edit => edit.action !== 'save_pages'),
			files,
		);
		if (changes.length || !pages.length) {
			said.push(await this.change(doc, kind, { ...input, edits: changes }));
		}
		for (const edit of pages) {
			said.push(await this.savePages(doc, edit, files));
		}
		return said.join(' ');
	}

	private editsIn(input: Input, kind: Kind): readonly Input[] {
		if (!Array.isArray(input.edits)) {
			throw new Error(`edits is missing. ${how(kind)}`);
		}
		const edits = input.edits as readonly Input[];
		const strange = edits.find(edit => !actionsOf(kind).includes(String(edit?.action)));
		if (strange) {
			throw new Error(`There is no action "${String(strange.action)}" for this kind of file. ${how(kind)}`);
		}
		return edits;
	}

	/** An old format is only read: the edits go into a new file of today's format beside it. A picture is drawn by its page. */
	private async writable(uri: vscode.Uri, kind: Kind, said: string[]): Promise<vscode.Uri> {
		const today = kind === 'picture' ? undefined : await uriInNewFormat(uri);
		if (!today) {
			return uri;
		}
		await vscode.workspace.fs.writeFile(today, await (await this.reading(uri)).call<Uint8Array>('save', today.path));
		said.push(
			`The old format cannot be written: the edits are in the new file ${today.path}, and ${uri.path} is as it was. Go on with the new file.`,
		);
		return today;
	}

	private async opened(uri: vscode.Uri, kind: Kind): Promise<OfficeDocument> {
		const key = uri.toString();
		if (!this.editors.docs.has(key)) {
			await vscode.workspace.fs.stat(uri);
			await this.editors.show(uri, kind);
			for (let tries = 0; tries < 100 && !this.editors.docs.has(key); tries++) {
				await new Promise(done => setTimeout(done, 100));
			}
		}
		const doc = this.editors.docs.get(key);
		if (!doc) {
			throw new Error('The file could not be opened in the editor');
		}
		return doc;
	}

	/** Edits that bring a file along (a picture, pages of another PDF) get its bytes. */
	private withFiles(edits: readonly Input[], files: Files): Promise<Input[]> {
		return Promise.all(
			edits.map(async edit =>
				typeof edit.file === 'string'
					? { ...edit, bytes: new Uint8Array(await vscode.workspace.fs.readFile(await files.file(edit.file, 'read'))) }
					: edit,
			),
		);
	}

	private async savePages(doc: OfficeDocument, edit: Input, files: Files): Promise<string> {
		const to = await files.file(String(edit.to ?? ''), 'write');
		if (await isThere(to)) {
			throw new Error(`${to.path} exists already; give a new name`);
		}
		await vscode.workspace.fs.writeFile(to, await doc.call<Uint8Array>('extract', { pages: edit.pages }));
		return `Pages ${String(edit.pages)} saved as ${to.path}.`;
	}

	private async change(doc: OfficeDocument, kind: Kind, input: Input): Promise<string> {
		const wasDirty = doc.dirty;
		const outcome = await this.plannedEdit(doc, input);
		return `${outcome.said ?? 'Done.'} ${await this.saveAfter(doc, kind, wasDirty)} The user sees the change marked in the open file and can undo it.`;
	}

	private async plannedEdit(doc: OfficeDocument, input: Input): Promise<Outcome> {
		for (let tries = 1; ; tries++) {
			try {
				return await this.editors.edit(doc, { op: await doc.call<unknown>('plan', input), ai: true, label: say('edit.ai') });
			} catch (error) {
				if (tries > PLAN_TRIES || !(error instanceof Problem) || error.key !== 'stale') {
					throw error;
				}
			}
		}
	}

	/** Saves what the agent changed, unless changes of the user would be saved with it. */
	private async saveAfter(doc: OfficeDocument, kind: Kind, wasDirty: boolean): Promise<string> {
		const today = kind === 'picture' && newerName(doc.name);
		if (today) {
			return `This format can only be read. The edited picture is shown and not saved; the user can save it as ${today}.`;
		}
		if (wasDirty) {
			return 'The file had changes of the user that are not saved, so it was left unsaved for them to look at.';
		}
		if (kind === 'document') {
			// the page works out the page numbers of a contents
			const page = [...this.editors.pages].find(shown => shown.doc === doc);
			await Promise.race([page?.make('settle'), new Promise(done => setTimeout(done, PAGE_NUMBERS_MS))]).catch(() => {});
		}
		const losesLooks = kind === 'sheet' && !doc.valuesAreEnough && (await doc.call<boolean>('losesLooks'));
		try {
			/* the agent is told instead of the user being asked */
			doc.valuesAreEnough ||= losesLooks;
			const isSaved = (await vscode.workspace.save(doc.uri)) || !doc.dirty;
			return isSaved
				? `Saved.${losesLooks ? ' This is a text file: only the values are in it, without formats, merged cells and charts. To keep those, make an .xlsx file.' : ''}`
				: 'It is shown in the editor but could not be saved.';
		} catch (error) {
			return `It is shown in the editor but could not be saved: ${english(error)}.`;
		} finally {
			if (losesLooks) {
				doc.valuesAreEnough = false;
			}
		}
	}

	private async create(input: Input, files: Files): Promise<string> {
		const uri = await files.file(pathIn(input), 'write');
		const kind = knownKind(uri.path);
		if (kind === 'picture') {
			throw new Error('A picture cannot be made with this tool');
		}
		if (await isThere(uri)) {
			throw new Error('This file exists already; edit it instead');
		}
		await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
		await vscode.workspace.fs.writeFile(uri, await fresh(this.editors.context.extensionPath, kind, uri.path));
		if (Array.isArray(input.edits) && input.edits.length) {
			return `Created ${uri.path}. ${await this.edit({ ...input, path: uri.toString() }, files)}`;
		}
		await this.editors.show(uri, kind);
		return `Created ${uri.path} and opened it. It is empty: what goes in is given in edits, here or with the edit tool.`;
	}

	dispose(): void {
		this.registered.forEach(tool => tool.dispose());
		this.listeners.forEach(listener => listener.dispose());
		this.quiet.forEach(({ doc, end }) => {
			clearTimeout(end);
			doc.dispose();
		});
	}
}
