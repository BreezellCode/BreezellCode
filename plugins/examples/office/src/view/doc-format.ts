import type { Mark, ResolvedPos } from 'prosemirror-model';
import { EditorState, NodeSelection, Selection, TextSelection, Transaction } from 'prosemirror-state';
import { LetterChange, changeParagraph, listKind, markLetters, paint, plain, rprOf, setLetters, setList, setParas } from '../word/edit';
import type { RunLook } from '../word/looks';
import { breakSection, Section } from '../word/section';
import type { Range } from './doc-overlay';
import type { Page } from './document';
import { t } from './kit';

export const isUnderlined = (look: RunLook): boolean => !!look.under && look.under !== 'none';

/** The word around a place. */
export function wordAt($pos: ResolvedPos): Range {
	const text = $pos.parent.textBetween(0, $pos.parent.content.size, undefined, '\ufffc');
	const isWordChar = (char: string | undefined) => !!char && /[\p{L}\p{N}_]/u.test(char);
	let start = $pos.parentOffset;
	let end = start;
	while (isWordChar(text[start - 1])) {
		start--;
	}
	while (isWordChar(text[end])) {
		end++;
	}
	return { from: $pos.start() + start, to: $pos.start() + end };
}
/** What is selected, or the word at the caret. */
const wordsOf = ({ from, to, empty, $from }: Selection): Range => (empty ? wordAt($from) : { from, to });
/** Whether what is done to the letters is done to the paragraph, too: nothing is selected, or all of it. */
const isWholePara = ({ from, to, empty, $from }: Selection): boolean => empty || (from <= $from.start() && to >= $from.end());
/** The marks of what would be typed at the caret, or of the first text that is selected. */
function marksHere(state: EditorState): readonly Mark[] {
	const { selection } = state;
	let marks = state.storedMarks ?? selection.$from.marks();
	if (!selection.empty) {
		let isFound = false;
		state.doc.nodesBetween(selection.from, selection.to, node => {
			if (!isFound && node.isText) {
				marks = node.marks;
				isFound = true;
			}
			return !isFound;
		});
	}
	return marks;
}

/** The looks of letters and paragraphs where the caret or the selection is, and changes to them. */
export class Format {
	/** A look that was picked up, for what is selected next; `stays`: also for what is selected after that. */
	picked?: { rpr: string; ppr?: string; stays: boolean };
	constructor(private readonly page: Page) {}

	/** The properties of the paragraph at the caret; undefined where there is none. */
	pprHere(): string | undefined {
		const { state } = this.page.view;
		const { $from } = state.selection;
		const node = state.selection instanceof NodeSelection && $from.nodeAfter?.type.name === 'para' ? $from.nodeAfter : $from.parent;
		return node.type.name === 'para' ? (node.attrs.ppr as string) : (state.doc.nodeAt($from.pos)?.attrs.ppr as string | undefined);
	}
	lookHere(): RunLook {
		return this.page.looks.full(this.pprHere() ?? '', rprOf(marksHere(this.page.view.state)));
	}
	private get spans(): Range[] {
		return this.page.view.state.selection.ranges.map(range => ({ from: range.$from.pos, to: range.$to.pos }));
	}

	changeParas(edit: (ppr: string) => string): void {
		this.page.edit(tr => {
			for (const range of this.spans) {
				setParas(tr, range.from, range.to, edit);
			}
		});
	}
	changeLetters(change: LetterChange): void {
		const { page } = this;
		page.edit(tr => {
			const { selection, storedMarks } = page.view.state;
			if (selection.empty && selection instanceof TextSelection) {
				const $from = selection.$from;
				tr.setStoredMarks(
					markLetters(storedMarks ?? $from.marks(), page.schema, $from.parent.attrs.ppr as string, page.looks, change),
				);
				return;
			}
			for (const range of this.spans) {
				setLetters(tr, range.from, range.to, page.looks, change);
			}
		});
	}
	/** Changes what is selected, or the word at the caret, with all of it selected afterwards. */
	changeWords(edit: (tr: Transaction, from: number, to: number) => void): void {
		const { selection } = this.page.view.state;
		const range = wordsOf(selection);
		if (range.to > range.from) {
			this.page.edit(tr => {
				edit(tr, range.from, range.to);
				if (!selection.empty) {
					tr.setSelection(TextSelection.create(tr.doc, range.from, tr.mapping.map(range.to)));
				}
			});
		}
	}
	/** Takes all formatting away; that of paragraphs too if nothing or a whole one is selected. */
	clear(): void {
		const { selection } = this.page.view.state;
		const { from, to, empty, $from } = selection;
		this.page.edit(tr => {
			plain(tr, empty ? $from.start() : from, empty ? $from.end() : to, this.page.looks, isWholePara(selection));
			tr.setStoredMarks([]);
		});
	}
	setStyle(id: string): void {
		this.changeParas(ppr => changeParagraph(ppr, { style: id }, this.page.looks));
	}
	toggleList(kind: 'bullet' | 'number'): void {
		const { page } = this;
		const ppr = this.pprHere();
		const isOn = ppr && listKind(page.looks, ppr) === kind;
		page.edit(tr => {
			for (const range of this.spans) {
				setList(tr, range.from, range.to, page.looks, isOn ? null : kind, undefined, page.main.state.doc);
			}
		});
	}

	/** Picks up the look at the caret, to be given to what is selected next. */
	pickUp(stays: boolean): void {
		const { state } = this.page.view;
		this.picked = {
			rpr: rprOf(marksHere(state)),
			ppr: isWholePara(state.selection) ? this.pprHere() : undefined,
			stays,
		};
		document.body.classList.add('painting');
		this.page.bar.show();
	}
	letGo(): void {
		if (this.picked) {
			this.picked = undefined;
			document.body.classList.remove('painting');
			this.page.bar.show();
		}
	}
	/** Gives the look that was picked up to what is selected. */
	applyPicked(): void {
		const { picked } = this;
		const { selection } = this.page.view.state;
		if (!picked || !(selection instanceof TextSelection)) {
			return;
		}
		const range = wordsOf(selection);
		this.page.edit(tr => {
			paint(tr, range.from, range.to, picked.rpr, isWholePara(selection) ? picked.ppr : undefined);
		});
		if (!picked.stays) {
			this.letGo();
		}
	}

	insertText(text: string): void {
		this.page.edit(tr => {
			tr.insertText(text).scrollIntoView();
		});
	}
	insertBreak(kind: 'page' | 'column'): void {
		const { page } = this;
		page.stopWriting();
		page.edit(tr => {
			tr.replaceSelectionWith(page.schema.nodes.bit.create({ xml: `<w:br w:type="${kind}"/>`, kind }), false).scrollIntoView();
		});
	}
	breakSection(type: Section['type']): void {
		const { page } = this;
		page.stopWriting();
		page.edit(tr => {
			const { $head } = tr.selection;
			if (!breakSection(tr, $head.pos, type)) {
				page.hints.show('odd', t('document.noBreakHere'), []);
				return;
			}
			tr.setSelection(Selection.near(tr.doc.resolve($head.pos + 2))).scrollIntoView();
		});
	}
}
