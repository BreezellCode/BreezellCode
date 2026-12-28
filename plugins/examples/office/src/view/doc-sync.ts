import { collab, getVersion, receiveTransaction, sendableSteps } from 'prosemirror-collab';
import { Plugin, Selection } from 'prosemirror-state';
import { ReplaceStep, Step } from 'prosemirror-transform';
import type { Media } from '../word/docx';
import { contentsOf } from '../word/insert';
import { bodyEnd } from '../word/schema';
import { updatePageNumbers as pageNumbers } from './doc-insert';
import { Range, setSpots } from './doc-overlay';
import type { Page } from './document';
import { ask, call, command, Failed, reportProblem, t } from './kit';

/** The document as the file has it: every change makes a version, and `epoch` is another one when it was read anew. */
export interface DocumentState {
	epoch: string;
	version: number;
	doc: object;
	marks: Range[];
	by: string;
}

/** Keeps the page and the file at the same state: what is typed goes there, what the agent, undo or the disk change comes back. */
export class Sync {
	private readonly client = Math.random().toString(36).slice(2);
	/** Pictures that were put in here, by the names they have until the file is saved. */ readonly media: Media = {};
	private readonly sentMedia = new Set<string>();
	/** One thing at a time goes over the line. */ private lastTransfer: Promise<unknown> = Promise.resolve();
	private flushTimer = 0;
	private waitsSince = 0;
	/** A table of contents of the agent waits for its page numbers. */ private owesPageNumbers = false;
	constructor(
		private readonly page: Page,
		private epoch: string,
	) {}
	plugin(version: number): Plugin {
		return collab({ version, clientID: this.client });
	}
	/** Sends what was typed after a short rest, so one stretch of typing is one step of undo. */
	flushSoon(): void {
		clearTimeout(this.flushTimer);
		this.waitsSince ||= Date.now();
		this.flushTimer = window.setTimeout(() => void this.flush(), Date.now() - this.waitsSince > 1500 ? 0 : 320);
	}
	/** Whether something was written that the file does not know yet. */
	get hasUnsent(): boolean {
		return !!sendableSteps(this.page.main.state);
	}
	flush(): Promise<void> {
		clearTimeout(this.flushTimer);
		const sending = this.lastTransfer.then(async () => {
			for (let round = 0; round < 20 && !this.page.tracking.isComposing; round++) {
				const unsent = sendableSteps(this.page.main.state);
				if (!unsent) {
					break;
				}
				this.waitsSince = 0;
				await this.send(unsent);
				await this.take(round > 5);
			}
		});
		this.lastTransfer = sending.catch(() => {});
		return sending;
	}
	private async send({ steps, version }: { steps: readonly Step[]; version: number }): Promise<void> {
		const media: Media = {};
		for (const key of Object.keys(this.media)) {
			if (!this.sentMedia.has(key)) {
				media[key] = this.media[key];
			}
		}
		const hasText = steps.some(step => step instanceof ReplaceStep);
		try {
			await call('run', {
				t: hasText ? 'set' : 'look',
				steps: steps.map(step => step.toJSON()),
				epoch: this.epoch,
				version,
				client: this.client,
				media,
			});
			Object.keys(media).forEach(key => this.sentMedia.add(key));
		} catch (error) {
			if (!(error instanceof Failed && error.key === 'stale')) {
				reportProblem(error);
				this.epoch = '';
			}
		}
	}
	private async take(startsOver = false): Promise<void> {
		const { page } = this;
		const view = page.main;
		const answer = await ask<DocumentState & { steps?: object[]; clients: string[] }>('pull', {
			epoch: startsOver ? '' : this.epoch,
			version: getVersion(view.state),
		});
		this.epoch = answer.epoch;
		if (!answer.steps) {
			const topBefore = page.viewport.top();
			const caret = view.state.selection.from;
			page.load(answer.doc, answer.version);
			this.mark(answer.marks);
			const { tr } = page.main.state;
			page.main.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(Math.min(caret, bodyEnd(tr.doc))))));
			page.viewport.scrollTo(topBefore);
			return;
		}
		if (answer.steps.length) {
			view.dispatch(
				receiveTransaction(
					view.state,
					answer.steps.map(step => Step.fromJSON(page.schema, step)),
					answer.clients,
					{ mapSelectionBackward: true },
				).setMeta('remote', true),
			);
		}
	}
	/** After the file was changed by someone else; `changedAt` is where. */
	pull(by: string, changedAt?: number): Promise<void> {
		const { page } = this;
		const pulling = this.lastTransfer.then(async () => {
			while (page.tracking.isComposing) {
				await new Promise(done => setTimeout(done, 60));
			}
			const marks =
				by === 'ai' || by === 'disk'
					? await ask<DocumentState>('pull', { epoch: this.epoch, version: 1e15 }).then(
							answer => answer.marks,
							() => [],
						)
					: undefined;
			await this.take();
			if (by === 'ai' && page.pages) {
				// the agent cannot know on which pages things are
				this.owesPageNumbers = contentsOf(page.main.state.doc).some(contents => contents.stale);
			}
			if (marks) {
				this.mark(marks);
				if (marks.length) {
					this.offerUndo(by);
				}
			} else if (by === 'undo') {
				this.mark([]);
				page.hints.hide('changed');
				if (changedAt !== undefined) {
					const state = page.main.state;
					const pos = Math.min(changedAt, bodyEnd(state.doc));
					page.main.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(pos), -1)).scrollIntoView());
				}
			}
		});
		this.lastTransfer = pulling.catch(() => {});
		return pulling;
	}
	/** Runs a command of the program when the file has everything. */
	run(id: string): void {
		const { phone } = this.page;
		void (phone ? phone.endWord().then(() => this.flush()) : this.flush()).then(() => command(id));
	}
	/** Everything is in the file when this is done. */
	async settle(): Promise<void> {
		await this.page.phone?.endWord();
		await this.lastTransfer;
		if (this.owesPageNumbers) {
			this.owesPageNumbers = false;
			pageNumbers(this.page);
		}
		await this.flush();
	}
	/** Shows which paragraphs were changed from elsewhere. */
	mark(marks: Range[]): void {
		const { main } = this.page;
		main.dispatch(setSpots(main.state.tr, { marks }).setMeta('remote', true));
	}
	/** Says who has changed the marked paragraphs. */
	offerUndo(by: string): void {
		const { hints } = this.page;
		hints.show('changed', t(by === 'disk' ? 'ui.diskReloaded' : 'ui.aiChanged'), [
			...(by === 'ai' ? [[t('ui.undoIt'), () => this.run('undo')] as [string, () => void]] : []),
			[
				t('ui.clearMarks'),
				() => {
					hints.hide('changed');
					this.mark([]);
					void ask('clearMarks');
				},
			],
		]);
	}
}
