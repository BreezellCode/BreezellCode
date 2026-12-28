import type { Node } from 'prosemirror-model';
import { EditorState, TextSelection, Transaction } from 'prosemirror-state';
import { ReplaceStep, Transform } from 'prosemirror-transform';
import { differ } from '../word/edit';
import { bodyEnd, storeOf } from '../word/schema';
import { Change, changesOf, record, settleChanges, timeStamp } from '../word/track';
import type { Page } from './document';

/** Recorded changes: whether what is done here becomes one, and what is done with them. */
export class Tracking {
	/** The text before an input method began to write in it. */ private textBefore?: Node;
	constructor(private readonly page: Page) {}
	get isOn(): boolean {
		const { page } = this;
		return (storeOf(page.main.state.doc).attrs.set as { track?: boolean }).track ?? page.facts.track;
	}
	setOn(isOn: boolean): void {
		this.page.editDocument(tr => {
			tr.setNodeAttribute(bodyEnd(tr.doc), 'set', { ...(storeOf(tr.doc).attrs.set as object), track: isOn });
		});
	}
	/** Whether an input method is writing, or what it wrote is not recorded yet. */
	get isComposing(): boolean {
		return this.page.view.composing || !!this.textBefore;
	}
	/** What someone does while changes are recorded, as recorded changes. */
	recorded(state: EditorState, tr: Transaction): Transaction {
		if (
			!tr.docChanged ||
			!this.isOn ||
			tr.getMeta('remote') !== undefined ||
			tr.getMeta('outer') ||
			tr.getMeta('inner') ||
			tr.getMeta('plain')
		) {
			return tr;
		}
		if (this.isComposing || tr.getMeta('composition') !== undefined) {
			this.textBefore ??= state.doc;
			return tr;
		}
		const recordedTr = state.tr;
		const mapping = record(tr, recordedTr, { name: this.page.user, at: timeStamp() });
		const selection = tr.selection;
		const firstStep = tr.steps[0];
		const afterDeleted =
			state.selection.empty &&
			firstStep instanceof ReplaceStep &&
			firstStep.from === state.selection.from &&
			firstStep.to > firstStep.from &&
			!firstStep.slice.size
				? recordedTr.mapping.map(firstStep.to, 1)
				: undefined;
		const resolveMapped = (pos: number) =>
			recordedTr.doc.resolve(Math.min(recordedTr.doc.content.size, afterDeleted ?? mapping.map(pos, -1)));
		recordedTr.setSelection(
			selection instanceof TextSelection || afterDeleted !== undefined
				? TextSelection.between(resolveMapped(selection.anchor), resolveMapped(selection.head))
				: selection.map(recordedTr.doc, mapping),
		);
		if (tr.storedMarksSet) {
			recordedTr.setStoredMarks(tr.storedMarks);
		}
		if (tr.scrolledIntoView) {
			recordedTr.scrollIntoView();
		}
		// what a composition and the plugins here say with their changes
		Object.assign((recordedTr as unknown as { meta: object }).meta, (tr as unknown as { meta: object }).meta);
		return recordedTr;
	}
	/** What an input method wrote is recorded when it is done: while it writes, its letters must stay as it left them. */
	recordComposed(isForced = false): void {
		const { textBefore } = this;
		const { view, user } = this.page;
		if (!textBefore || (view.composing && !isForced)) {
			return;
		}
		this.textBefore = undefined;
		const { tr, doc, selection } = view.state;
		const difference = differ(textBefore, doc);
		if (!difference) {
			return;
		}
		const composition = new Transform(textBefore).replace(difference.from, difference.a, doc.slice(difference.from, difference.b));
		tr.replace(difference.from, difference.b, textBefore.slice(difference.from, difference.a));
		const mapping = record(composition, tr, { name: user, at: timeStamp() });
		const resolveMapped = (pos: number) => tr.doc.resolve(Math.min(tr.doc.content.size, mapping.map(pos, -1)));
		view.dispatch(
			tr.setSelection(TextSelection.between(resolveMapped(selection.anchor), resolveMapped(selection.head))).setMeta('plain', true),
		);
	}

	/** The recorded changes that the selection touches, or the one at the caret. */
	changesHere(): Change[] {
		const { doc, selection } = this.page.main.state;
		return changesOf(doc).filter(change => change.from <= selection.to && change.to >= selection.from);
	}
	decide(isAccepted: boolean): void {
		const changes = this.changesHere();
		this.page.editDocument(tr => {
			for (const change of changes.reverse()) {
				settleChanges(tr, isAccepted, change);
			}
		});
	}
	/** To the next recorded change, or the one before, round the text. */
	goToChange(direction: 1 | -1): void {
		const { doc, selection } = this.page.main.state;
		const changes = changesOf(doc);
		const next =
			direction > 0
				? (changes.find(change => change.from >= selection.to && change.to > selection.to) ?? changes[0])
				: (changes.filter(change => change.from < selection.from).pop() ?? changes[changes.length - 1]);
		if (next) {
			this.page.showRange(next.from, next.to);
		}
	}
}
