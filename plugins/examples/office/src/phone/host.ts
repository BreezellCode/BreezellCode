import * as vscode from 'vscode';
import { FileAlone } from '../alone/file';
import { extensionOf, kindOf, WRITABLE_EXTENSIONS } from '../core/kinds';
import { hear, PrintJob, problemText } from '../host/around';
import type { Picked } from '../host/chat';
import { Memory } from '../host/memory';
import { say, wordsFor } from '../host/words';
import { FOR_ALL, OF_FILE, type PhoneApp, type PhonePage } from './app';
import * as files from './vscode';

/*
 * The host of a page on a phone. A computer has a process of its own for it; here it is in the page's
 * window. What the two say to each other goes through a channel all the same, so that neither can
 * change what the other holds.
 */

/** Where someone stopped reading, by the file and the place that it lies in. */
class PlacesMemory extends Memory {
	constructor(private readonly place: string) {
		super(FOR_ALL);
	}
	override of(key: string): ReturnType<Memory['of']> {
		return super.of(`${this.place} ${key}`);
	}
	override keep(key: string, told: Parameters<Memory['keep']>[1]): void {
		super.keep(`${this.place} ${key}`, told);
	}
}
const LONGEST_TEXT = 18_000;
interface Asked {
	id?: number;
	m: string;
	a?: unknown;
	q?: string;
}

class PhoneFile extends FileAlone {
	override readonly phone = true;
	readonly person;
	override readonly can;
	readonly key = Math.random().toString(36).slice(2);
	readonly memory;
	constructor(
		private readonly app: PhoneApp,
		private readonly port: MessagePort,
	) {
		super(vscode.Uri.from({ scheme: 'kept', path: OF_FILE }), '');
		this.memory = new PlacesMemory(app.files.place);
		this.person = app.person;
		this.can = { ask: !!app.refer, print: !!app.print, pdf: false };
		port.onmessage = ({ data }) => void this.hear(data as Asked);
		this.open(files.placed(app.path));
	}
	private async hear(message: Asked): Promise<void> {
		if (!this.opening) {
			return;
		}
		let page;
		try {
			page = await this.opening;
		} catch (error) {
			if (message.id !== undefined) {
				this.post({ id: message.id, e: { key: 'failed', text: problemText(error), words: wordsFor('start') } });
			}
			return;
		}
		await hear(page, message, this);
	}
	/** The app keeps what belongs to each file by itself. */
	protected override placeFor(): vscode.Uri {
		return vscode.Uri.joinPath(this.folder, 'unsaved');
	}
	protected post(message: unknown): void {
		this.port.postMessage(message);
	}
	/** Another file has a page of its own in the app. */
	protected override open(to: vscode.Uri, again = false): void {
		if (again) {
			/* what was not saved here went into that one */
			this.app.edited(false);
			this.leave();
			this.app.open(files.pathOf(to));
		} else {
			super.open(to);
		}
	}
	protected onOpen(): void {}
	protected named(): void {
		const on = !!this.doc?.dirty;
		this.app.edited(on);
		this.post({ m: 'edited', on });
	}

	// --- what the app does with it ---
	look(): void {
		if (this.doc) {
			files.look(this.doc.uri);
		}
	}
	/** Whether the page is in front. A phone may end what is not, so what is not saved is put away at once. */
	seen(on: boolean): void {
		this.visibility.visible = on;
		if (on) {
			return;
		}
		this.doc?.settle();
		void this.put();
	}
	async put(): Promise<void> {
		await this.settle();
		await this.keepNow();
	}
	async store(): Promise<boolean> {
		await this.settle();
		const { doc } = this;
		if (!doc?.dirty) {
			return true;
		}
		try {
			await this.command('workbench.action.files.save');
		} catch (error) {
			this.tell(problemText(error));
			return false;
		}
		return this.doc !== doc || !doc.dirty;
	}
	end(): void {
		this.leave();
		void this.memory.write();
		this.port.close();
	}

	// --- around the page ---
	async choose(text: string, ...answers: string[]): Promise<string | undefined> {
		const chosen = await this.app.choose(text, answers);
		return chosen === undefined ? undefined : answers[chosen];
	}
	tell(text: string): void {
		this.app.tell(text);
	}
	async pick(many: boolean, filters: Record<string, string[]>): Promise<vscode.Uri[]> {
		const chosen = await this.app.pick(many, Object.values(filters).flat());
		return chosen.map(files.given);
	}
	async place(proposed: vscode.Uri): Promise<vscode.Uri | undefined> {
		const ending = extensionOf(proposed.path);
		const kind = this.kind && kindOf(proposed.path) === this.kind ? this.kind : undefined;
		const endings = kind ? [ending, ...WRITABLE_EXTENSIONS[kind].filter(other => other !== ending)] : [ending];
		const path = await this.app.place(files.pathOf(proposed), endings);
		return path === undefined ? undefined : files.placed(path);
	}
	async outside(url: string): Promise<unknown> {
		return this.app.openLink(url);
	}
	async copy(text: string): Promise<unknown> {
		return this.app.copy(text);
	}
	async paste(): Promise<string> {
		return this.app.paste();
	}
	async print(job: PrintJob): Promise<unknown> {
		return this.app.print?.(job);
	}
	/** The phone's print dialog is what makes PDFs. */
	async toPdf(): Promise<Uint8Array> {
		throw new Error(say('problem.failed'));
	}
	async refer(picked: Picked | undefined): Promise<unknown> {
		const text = picked && (await this.doc!.call<string>('excerpt', { ...picked.query, max: LONGEST_TEXT }).catch(() => undefined));
		return this.app.refer?.(picked && { label: picked.label.slice(0, 120), text });
	}
	/** The one that is left keeps its unsaved changes until somebody comes back to it. */
	override async go(to: vscode.Uri): Promise<unknown> {
		await this.put();
		return this.app.open(files.pathOf(to));
	}
	async trash(): Promise<unknown> {
		return undefined;
	}
	async reveal(): Promise<unknown> {
		return undefined;
	}
}

export function host(app: PhoneApp, port: MessagePort): Omit<PhonePage, 'theme' | 'back'> {
	files.setApp(app);
	const file = new PhoneFile(app, port);
	const onSeen = () => file.seen(document.visibilityState === 'visible');
	document.addEventListener('visibilitychange', onSeen);
	return {
		look: () => file.look(),
		keep: () => file.put(),
		save: () => file.store(),
		close: () => {
			document.removeEventListener('visibilitychange', onSeen);
			file.end();
		},
	};
}
