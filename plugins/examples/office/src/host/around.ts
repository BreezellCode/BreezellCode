import * as path from 'node:path';
import * as vscode from 'vscode';
import { extensionOf, ENDINGS, kindOf, newerName } from '../core/kinds';
import { Problem } from '../core/problem';
import type { Picked } from './chat';
import { type Change, type Edit, markOf, type OfficeDocument } from './document';
import { say, wordsFor } from './words';
import { Memory } from './memory';

/** What is around a page: Breezell's editor, or a window of its own without one. */
/** What a page can offer only where there is something that does it. */
export interface Abilities {
	/** A conversation that a part of the file can go to. */ readonly ask: boolean;
	/** A print dialog. */ readonly print: boolean;
	/** Pages as a PDF file. */ readonly pdf: boolean;
}
export interface Around {
	/** A window of its own. */
	readonly alone: boolean;
	/** On a phone: the app around it has what a window has otherwise. */
	readonly phone?: boolean;
	/** Who changes and comments, where the system does not know it. */
	readonly person?: string;
	readonly can: Abilities;
	/** Asks, and gives back the answer that was chosen; nothing when it was put away. */
	choose(text: string, ...answers: string[]): Promise<string | undefined>;
	tell(text: string): void;
	readonly memory: Memory;
	/** Known only to our own pages, so they can tell what one of them put on the clipboard. */
	readonly key: string;
	pick(many: boolean, filters: Record<string, string[]>): Promise<vscode.Uri[]>;
	/** Where to save; the name is a proposal. */
	place(proposed: vscode.Uri): Promise<vscode.Uri | undefined>;
	outside(url: string): Promise<unknown>;
	copy(text: string): Promise<unknown>;
	paste(): Promise<string>;
	print(job: PrintJob): Promise<unknown>;
	toPdf(job: PrintJob): Promise<Uint8Array>;
	edit(e: Edit): Promise<unknown>;
	/** Somebody writes in the page. */
	writing(): void;
	save(): Promise<unknown>;
	/** The file on the disk in place of what is shown. */
	reload(): Promise<unknown>;
	/** The file, or what is selected in it, at the message box. */
	refer(picked: Picked | undefined): Promise<unknown>;
	command(name: string, rest: unknown[]): Promise<unknown>;
	/** Another file where this one is shown. */
	go(to: vscode.Uri): Promise<unknown>;
	trash(): Promise<unknown>;
	reveal(): Promise<unknown>;
}
export interface PrintJob {
	title: string;
	html: string;
	page?: { width: number; height: number };
}

/** A page that shows a file. */
export class Page {
	/** The sheet in front and its cells: a csv is saved from it. */
	selection?: unknown;
	private readonly asked = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
	private next = 1;
	constructor(
		readonly id: number,
		readonly doc: OfficeDocument,
		readonly post: (m: unknown) => void,
	) {}
	/** Has the page make something that only a page can, such as a picture. */
	make<T>(what: string, request?: unknown): Promise<T> {
		const no = this.next++;
		return new Promise<T>((resolve, reject) => {
			this.asked.set(no, { ok: resolve as (v: unknown) => void, no: reject });
			this.post({ m: 'make', no, what, a: request });
		});
	}
	made(answered: { no: number; v?: unknown; e?: string }): void {
		const waiting = this.asked.get(answered.no);
		this.asked.delete(answered.no);
		if (answered.e !== undefined) {
			waiting?.no(new Problem('failed', answered.e));
		} else {
			waiting?.ok(answered.v);
		}
	}
	gone(): void {
		for (const waiting of this.asked.values()) {
			waiting.no(new Problem('failed', 'closed'));
		}
		this.asked.clear();
	}
}

/** What a page is told about a change. */
export const changeFor = (change: Change, page: Page): object => ({
	m: 'changed',
	...change,
	op: undefined,
	mine: change.from === page.id,
	conflict: page.doc.conflict,
});

export const problemText = (error: unknown): string =>
	error instanceof Problem
		? (error.key === 'failed' && error.detail && console.warn(`office: ${error.detail}`), say(`problem.${error.key}`, error.detail))
		: error instanceof Error
			? error.message
			: String(error);
/** A file's bytes as a page can get them: a Node buffer would arrive there as a list of numbers. */
const bytesOf = async (uri: vscode.Uri): Promise<Uint8Array> => new Uint8Array(await vscode.workspace.fs.readFile(uri));
/** Another file as it is now, and which state of it that is. */
const peek = async (uri: vscode.Uri): Promise<{ bytes: Uint8Array; mark: string }> => {
	const mark = markOf(await vscode.workspace.fs.stat(uri));
	return { bytes: await bytesOf(uri), mark };
};
const fileName = (uri: vscode.Uri): string => path.posix.basename(uri.path);
const beside = (uri: vscode.Uri, name: string): vscode.Uri => vscode.Uri.joinPath(uri, '..', path.posix.basename(name.replace(/\\/g, '/')));

interface NamedBytes {
	name: string;
	bytes: Uint8Array;
}
/** What a page needs to know before it shows a file. */
async function startOf(doc: OfficeDocument, around: Around): Promise<unknown> {
	const overview = await doc.call('overview');
	return {
		overview,
		name: doc.name,
		words: wordsFor(doc.kind),
		lang: say('lang'),
		readonly: vscode.workspace.fs.isWritableFileSystem(doc.uri.scheme) === false,
		conflict: doc.conflict,
		mac: process.platform === 'darwin',
		key: around.key,
		uri: doc.uri.toString(),
		mark: doc.mark,
		alone: around.alone,
		phone: !!around.phone,
		person: around.person,
		can: around.can,
		cameBack: doc.cameBack,
		locked: doc.password !== undefined,
		newer: newerName(doc.name),
		untitled: doc.uri.scheme === 'untitled',
		...(doc.kind === 'pdf' || doc.kind === 'document' ? { memory: await around.memory.of(doc.uri.toString()) } : {}),
	};
}
/** Saves the file with another password, or without one. */
async function changePassword(doc: OfficeDocument, password: unknown, around: Around): Promise<void> {
	const before = doc.password;
	doc.password = typeof password === 'string' && password ? password : undefined;
	try {
		await around.save();
	} catch (error) {
		doc.password = before;
		throw error;
	}
}
/** The place is asked for once; the others go beside the first, over nothing that is there. */
async function saveFiles(doc: OfficeDocument, files: NamedBytes[], around: Around): Promise<string | undefined> {
	const target = files.length ? await around.place(beside(doc.uri, files[0].name)) : undefined;
	if (!target) {
		return undefined;
	}
	await vscode.workspace.fs.writeFile(target, files[0].bytes);
	for (const file of files.slice(1)) {
		await vscode.workspace.fs.writeFile(await unused(beside(target, file.name)), file.bytes);
	}
	return target.path;
}
/** The files beside this one that show in the same way, in the order of their names. */
async function filesBeside(doc: OfficeDocument): Promise<string[]> {
	if (doc.uri.scheme === 'untitled') {
		return [];
	}
	const collator = new Intl.Collator(undefined, { numeric: true });
	return (await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(doc.uri, '..')))
		.filter(([name, type]) => type !== vscode.FileType.Directory && ENDINGS[doc.kind].includes(extensionOf(name)))
		.map(([name]) => name)
		.sort(collator.compare);
}
/** Answers what a page asks, wherever the page is. */
export async function answer(page: Page, message: { m: string; a?: unknown; q?: string }, around: Around): Promise<unknown> {
	const { doc } = page;
	switch (message.m) {
		case 'start':
			return startOf(doc, around);
		case 'remember':
			around.memory.keep(doc.uri.toString(), message.a as Parameters<Memory['keep']>[1]);
			return undefined;
		case 'unlock':
			return doc.unlock(String(message.a));
		case 'password':
			await changePassword(doc, message.a, around);
			return undefined;
		case 'ask':
			return doc.call(message.q!, message.a);
		case 'writing':
			around.writing();
			return undefined;
		case 'run':
			around.writing();
			return around.edit({ op: message.a, ai: false, label: label(message.a) });
		case 'made':
			page.made(message.a as { no: number });
			return undefined;
		case 'select':
			page.selection = message.a;
			return undefined;
		case 'refer':
			return around.refer(message.a as Picked | undefined);
		case 'command': {
			const [command, ...rest] = message.a as [string, ...unknown[]];
			return /^(office\.\w+|undo|redo|workbench\.action\.files\.save(As)?)$/.test(command)
				? around.command(command, rest)
				: undefined;
		}
		case 'open': {
			const url = String(message.a);
			return /^(https?|mailto):/i.test(url) ? around.outside(url).then(() => undefined) : undefined;
		}
		case 'keepMine':
			doc.conflict = false;
			return undefined;
		case 'reload':
			await around.reload();
			return undefined;
		case 'copy':
			await around.copy(String(message.a));
			return undefined;
		case 'paste':
			return around.paste();
		case 'print':
			await around.print(message.a as PrintJob);
			return undefined;
		case 'pdf':
			return new Uint8Array(await around.toPdf(message.a as PrintJob)); /* a Buffer would reach the page as JSON */
		case 'pickPicture': {
			const [file] = await around.pick(false, { [say('pictures')]: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] });
			return file && { name: fileName(file), bytes: await bytesOf(file) };
		}
		case 'pickFile':
			return Promise.all(
				(await around.pick(true, message.a as Record<string, string[]>)).map(async uri => ({
					name: fileName(uri),
					bytes: await bytesOf(uri),
				})),
			);
		case 'saveBytes': {
			const { name, bytes } = message.a as NamedBytes;
			const target = await around.place(beside(doc.uri, name));
			if (target) {
				await vscode.workspace.fs.writeFile(target, bytes);
			}
			return target?.path;
		}
		case 'saveFiles':
			return saveFiles(doc, message.a as NamedBytes[], around);
		case 'folder':
			return filesBeside(doc);
		case 'peek':
			return peek(beside(doc.uri, String(message.a)));
		case 'go':
			return around.go(beside(doc.uri, String(message.a))).then(() => undefined);
		case 'trash':
			return around.trash().then(() => undefined);
		case 'reveal':
			return around.reveal().then(() => undefined);
		case 'problem':
			around.tell(String(message.a));
			return undefined;
	}
	return undefined;
}
/** What a page does with its own file: never with the next one, which may be here already while the page still shows the last. */
const FOR_ITS_FILE = new Set(['run', 'trash', 'password', 'command', 'refer', 'reveal']);
/** One message of a page, answered to it. */
export async function hear(
	page: Page,
	message: { id?: number; m: string; a?: unknown; q?: string; of?: string },
	around: Around,
): Promise<void> {
	try {
		const isForLastFile = !!message.of && message.of !== page.doc.uri.toString() && FOR_ITS_FILE.has(message.m);
		const result = isForLastFile ? undefined : await answer(page, message, around);
		if (message.id !== undefined) {
			page.post({ id: message.id, v: result });
		}
	} catch (error) {
		if (message.id !== undefined) {
			page.post({
				id: message.id,
				e: {
					key: error instanceof Problem ? error.key : 'failed',
					text: problemText(error),
					/* or it could say nothing itself */
					words: message.m === 'start' ? wordsFor(page.doc.kind) : undefined,
				},
			});
		} else {
			around.tell(problemText(error));
		}
	}
}
const label = (op: unknown): string => say(`edit.${(op as { t?: string }).t ?? 'edit'}`) || say('edit.edit');

// --- saving ---
/** The endings of tables that are only text. */
const PLAIN_TEXT = /^(csv|tsv|tab)$/;
class NotSaved extends Error {
	constructor() {
		super(say('notSaved'));
	}
}
/** Not a fault: the person decided against it. */
export const declined = (e: unknown): boolean => e instanceof NotSaved;

/** Writes the file; a changed picture is drawn by its page. */
async function write(
	doc: OfficeDocument,
	target: vscode.Uri,
	findPage: () => Page | undefined | Promise<Page | undefined>,
	how?: unknown,
	isOverwriting = false,
): Promise<void> {
	if (doc.kind === 'picture' && (await doc.call<boolean>('toDraw', fileName(target)))) {
		const page = await findPage();
		if (!page) {
			throw new Problem('failed', 'no page to draw it');
		}
		how = { bytes: await page.make<Uint8Array>('picture', extensionOf(target.path)) };
	}
	await doc.save(target, how, isOverwriting);
}
/** Saves the file under its own name, and asks first what has to be asked. Gives back the new file when it could only be saved as one. */
export async function save(
	doc: OfficeDocument,
	around: Around,
	findPage: () => Page | undefined | Promise<Page | undefined>,
): Promise<vscode.Uri | undefined> {
	const saveAsNew = async (name: string): Promise<vscode.Uri> => {
		const target = await around.place(beside(doc.uri, name));
		if (!target) {
			throw new NotSaved();
		}
		await write(doc, target, findPage);
		return target;
	};
	const newName = doc.uri.scheme === 'untitled' ? doc.name : newerName(doc.name);
	if (newName) {
		return saveAsNew(newName);
	}
	if (PLAIN_TEXT.test(extensionOf(doc.uri.path)) && !doc.valuesAreEnough && (await doc.call<boolean>('losesLooks'))) {
		const [asWorkbook, asValues] = [say('saveWorkbook'), say('saveValues')];
		const answer = await around.choose(say('loseLooks', doc.name), asWorkbook, asValues);
		if (answer === asWorkbook) {
			return saveAsNew(doc.name.replace(/\.[^.]*$/, '.xlsx'));
		}
		if (answer !== asValues) {
			throw new NotSaved();
		}
		doc.valuesAreEnough = true;
	}
	let isOverwriting = false;
	let encoding: string | undefined;
	const ask = async (question: string, yes: string): Promise<void> => {
		if ((await around.choose(question, yes)) !== yes) {
			throw new NotSaved();
		}
	};
	const askOver = async (): Promise<void> => {
		await ask(say('diskChanged', doc.name), say('overwrite'));
		isOverwriting = true;
	};
	if (await doc.changedOnDisk()) {
		await askOver();
	}
	for (;;) {
		try {
			await write(doc, doc.uri, findPage, encoding, isOverwriting);
			return undefined;
		} catch (error) {
			const key = error instanceof Problem ? error.key : '';
			if (key === 'changed' && !isOverwriting) {
				// written by somebody else while the bytes were made
				await askOver();
			} else if (key === 'encoding' && !encoding) {
				await ask(say('problem.encoding', (error as Problem).detail), say('saveUtf8'));
				encoding = 'utf8';
			} else {
				throw error;
			}
		}
	}
}
/** Saves a copy, after saying what the other format cannot hold. */
export async function saveAs(
	doc: OfficeDocument,
	target: vscode.Uri,
	around: Around,
	findPage: () => Page | undefined | Promise<Page | undefined>,
): Promise<void> {
	const oldEnding = extensionOf(doc.uri.path);
	const newEnding = extensionOf(target.path);
	if (kindOf(target.path) !== doc.kind || newerName(target.path)) {
		throw new Problem('cannotWrite', newEnding);
	}
	const loss =
		PLAIN_TEXT.test(newEnding) && !PLAIN_TEXT.test(oldEnding)
			? 'loseSheets'
			: oldEnding.endsWith('m') && !newEnding.endsWith('m')
				? 'loseMacros'
				: undefined;
	if (loss && (await around.choose(say(loss), say('save'))) !== say('save')) {
		throw new NotSaved();
	}
	await write(doc, target, findPage, (await findPage())?.selection, true);
}
/** The name that an old format is saved under, where there is no file yet. */
export async function uriInNewFormat(uri: vscode.Uri): Promise<vscode.Uri | undefined> {
	const newName = newerName(uri.path);
	return newName ? unused(uri.with({ path: newName })) : undefined;
}
/** Whether there is such a file. A folder that cannot be asked is no answer: nothing is written then. */
export async function isThere(uri: vscode.Uri): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch (error) {
		if (['FileNotFound', 'ENOENT'].includes(String((error as { code?: unknown }).code))) {
			return false;
		}
		throw error;
	}
}
async function unused(uri: vscode.Uri): Promise<vscode.Uri> {
	for (let attempt = 1; ; attempt++) {
		const candidate = attempt > 1 ? uri.with({ path: uri.path.replace(/(\.\w+)$/, ` (${attempt})$1`) }) : uri;
		if (!(await isThere(candidate))) {
			return candidate;
		}
	}
}
