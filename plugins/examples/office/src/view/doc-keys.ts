import {
	baseKeymap,
	chainCommands,
	deleteSelection,
	joinBackward,
	joinForward,
	selectNodeBackward,
	selectNodeForward,
} from 'prosemirror-commands';
import { keymap } from 'prosemirror-keymap';
import { Command, EditorState, Plugin, Selection, TextSelection, Transaction } from 'prosemirror-state';
import { addRowAfter, goToNextCell, isInTable } from 'prosemirror-tables';
import { LetterChange, changeParagraph, outOfList, indentStep } from '../word/edit';
import { parsedProperties, patch } from '../word/looks';
import { bodyEnd } from '../word/schema';
import { isUnderlined } from './doc-format';
import { refresh } from './doc-insert';
import { editLink } from './doc-link';
import type { Page } from './document';
import { hasMainKey } from './kit';

/** What the keys do in the text, and in a header, a note or a comment. */
export function textKeys(page: Page): Plugin[] {
	const { format } = page;
	const lettersKey = (key: string, change: () => LetterChange) => ({
		[key]: () => {
			format.changeLetters(change());
			return true;
		},
	});
	const headingKeys = Object.fromEntries(
		[0, 1, 2, 3, 4, 5, 6].map(level => [
			`Mod-Alt-${level}`,
			() => {
				format.setStyle(level ? page.looks.named(`heading ${level}`)!.id : (page.looks.sheet.normal ?? ''));
				return true;
			},
		]),
	);
	const emptyAll = deleteEverything(page);
	return [
		keymap({
			Enter: splitPara(page),
			'Shift-Enter': (state, dispatch) => {
				const marks = state.storedMarks ?? state.selection.$from.marks();
				dispatch?.(state.tr.replaceSelectionWith(page.schema.nodes.br.create(null, null, marks), false).scrollIntoView());
				return true;
			},
			'Mod-Enter': () => {
				format.insertBreak('page');
				return true;
			},
			Backspace: chainCommands(emptyAll, deleteSelection, undoIndent(page), joinBackward, selectNodeBackward),
			Delete: chainCommands(emptyAll, deleteSelection, stopAtEnd, joinForward, selectNodeForward),
			Tab: (state, dispatch) =>
				isInTable(state)
					? goToNextCell(1)(state, dispatch) || (addRowAfter(state, dispatch), goToNextCell(1)(page.view.state, dispatch))
					: indent(page, 1),
			'Shift-Tab': (state, dispatch) => (isInTable(state) ? goToNextCell(-1)(state, dispatch) : indent(page, -1)),
			'Mod-a': selectEverything,
			'Mod-k': () => {
				editLink(page);
				return true;
			},
			...lettersKey('Mod-b', () => ({ bold: !format.lookHere().bold })),
			...lettersKey('Mod-i', () => ({ italic: !format.lookHere().italic })),
			...lettersKey('Mod-u', () => ({ under: !isUnderlined(format.lookHere()) })),
			...lettersKey('Mod-Shift-x', () => ({ strike: !format.lookHere().strike })),
			'Mod-Shift-8': () => {
				format.toggleList('bullet');
				return true;
			},
			'Mod-Shift-7': () => {
				format.toggleList('number');
				return true;
			},
			...headingKeys,
		}),
		keymap(baseKeymap),
	];
}

/** Enter: a new paragraph, or out of a list whose last item is empty. */
const splitPara =
	(page: Page): Command =>
	(state, dispatch) => {
		const { looks } = page;
		const { $from, empty } = state.selection;
		if (!(state.selection instanceof TextSelection) || $from.parent.type.name !== 'para') {
			return false;
		}
		const ppr = $from.parent.attrs.ppr as string;
		const look = looks.para(ppr);
		if (empty && !$from.parent.content.size && look.num) {
			dispatch?.(
				state.tr.setNodeAttribute($from.before(), 'ppr', look.num.level ? indentStep(ppr, looks, -1) : outOfList(ppr, looks)),
			);
			return true;
		}
		if (!dispatch) {
			return true;
		}
		const tr = state.tr;
		if (!empty) {
			tr.deleteSelection();
		}
		const $split = tr.selection.$from;
		if ($split.parent.type.name !== 'para') {
			dispatch(tr);
			return true;
		}
		const isAtEnd = $split.parentOffset === $split.parent.content.size;
		const nextStyle = look.style ? looks.styles[look.style]?.next : undefined;
		const newStyle = isAtEnd && nextStyle && nextStyle !== look.style ? nextStyle : undefined;
		const marks = state.storedMarks ?? $split.marks().filter(mark => mark.type.name === 'run');
		const first = $split.before();
		const pprAfter = newStyle ? changeParagraph('', { style: newStyle }, looks) : patch(ppr, { pageBreakBefore: null }, 'p');
		tr.split($split.pos, 1, [{ type: page.schema.nodes.para, attrs: { src: -1, ppr: pprAfter } }]);
		if (/<w:sectPr/.test(ppr)) {
			tr.setNodeAttribute(first, 'ppr', patch(ppr, { sectPr: null }, 'p'));
		}
		if (!newStyle) {
			tr.setStoredMarks(marks);
		}
		dispatch(tr.scrollIntoView());
		return true;
	};
/** Backspace at the beginning of a paragraph: out of the list, less far in, or without what stands before it. */
const undoIndent =
	(page: Page): Command =>
	(state, dispatch) => {
		const { looks } = page;
		const { $from, empty } = state.selection;
		if (!empty || $from.parentOffset || $from.parent.type.name !== 'para') {
			return false;
		}
		const ppr = $from.parent.attrs.ppr as string;
		const look = looks.para(ppr);
		if (look.num) {
			dispatch?.(state.tr.setNodeAttribute($from.before(), 'ppr', outOfList(ppr, looks)));
			return true;
		}
		if (parsedProperties(ppr).children.some(child => child.name === 'w:ind') && (look.left ?? 0) > 0) {
			dispatch?.(state.tr.setNodeAttribute($from.before(), 'ppr', indentStep(ppr, looks, -1)));
			return true;
		}
		const previous = $from.node(-1).maybeChild($from.index(-1) - 1);
		if (previous && joinSections(state, $from.before() - previous.nodeSize, dispatch)) {
			return true;
		}
		if (previous?.type.name === 'para' && !previous.content.size) {
			dispatch?.(state.tr.delete($from.before() - previous.nodeSize, $from.before()).scrollIntoView());
			return true;
		}
		return false;
	};
/** Takes away the end of a section that this paragraph is: its pages are then like those after it. */
function joinSections(state: EditorState, pos: number, dispatch?: (tr: Transaction) => void): boolean {
	const ppr = state.doc.nodeAt(pos)?.attrs.ppr as string | undefined;
	if (!ppr?.includes('<w:sectPr')) {
		return false;
	}
	dispatch?.(state.tr.setNodeAttribute(pos, 'ppr', patch(ppr, { sectPr: null }, 'p')));
	return true;
}
/** Everything there is to write in: the text, without what the document keeps besides it. */
const selectEverything: Command = (state, dispatch) => {
	dispatch?.(state.tr.setSelection(TextSelection.between(state.doc.resolve(0), state.doc.resolve(bodyEnd(state.doc)))));
	return true;
};
/** Deleting everything also takes away a table that it begins or ends with. */
const deleteEverything =
	(page: Page): Command =>
	(state, dispatch) => {
		const { from, to } = state.selection;
		const textEnd = bodyEnd(state.doc);
		if (
			state.selection.empty ||
			!(state.selection instanceof TextSelection) ||
			from > Selection.atStart(state.doc).from ||
			to < Selection.near(state.doc.resolve(textEnd), -1).to
		) {
			return false;
		}
		const tr = state.tr.replaceWith(0, textEnd, page.schema.nodes.para.create());
		dispatch?.(tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView());
		return true;
	};
/** At the end of the text there is nothing to take away after the caret. */
const stopAtEnd: Command = (state, dispatch) => {
	const { $from, empty } = state.selection;
	return (
		empty &&
		$from.parentOffset === $from.parent.content.size &&
		($from.pos + $from.depth >= bodyEnd(state.doc) || joinSections(state, $from.before(), dispatch))
	);
};
/** Tab outside a table: a tab, or at the beginning of a list item and with several paragraphs a step in or out. */
function indent(page: Page, direction: 1 | -1): boolean {
	const { state } = page.view;
	const { $from, $to, from, to } = state.selection;
	const look = $from.parent.type.name === 'para' ? page.looks.para($from.parent.attrs.ppr as string) : undefined;
	if (direction < 0 || (look?.num && !$from.parentOffset) || !$from.sameParent($to)) {
		page.format.changeParas(ppr => indentStep(ppr, page.looks, direction));
		return true;
	}
	page.view.dispatch(state.tr.insertText('\t', from, to).scrollIntoView());
	return true;
}

/** The keys of the whole window, before the text gets them. */
export function windowKey(page: Page, event: KeyboardEvent): void {
	if ((event.target as HTMLElement).closest?.('.find,.panel,.menu')) {
		return;
	}
	const key = event.key.toLowerCase();
	const hasMain = hasMainKey(event) && !event.altKey;
	const consume = () => {
		event.preventDefault();
		event.stopPropagation();
	};
	if (hasMain && (key === 'z' || key === 'y')) {
		consume();
		page.sync.run(key === 'y' || event.shiftKey ? 'redo' : 'undo');
		return;
	}
	if (hasMain && key === 's') {
		consume();
		page.sync.run(event.shiftKey ? 'workbench.action.files.saveAs' : 'workbench.action.files.save');
		return;
	}
	if (hasMain && (key === 'f' || key === 'h') && !event.shiftKey) {
		consume();
		page.finder.open(key === 'h');
		return;
	}
	if (event.key === 'F9' && !page.isReadonly) {
		consume();
		refresh(page);
		return;
	}
	if (event.key === 'Escape' && page.format.picked) {
		consume();
		page.format.letGo();
		return;
	}
	if (hasMain && event.shiftKey && key === 'c') {
		consume();
		page.format.pickUp(false);
		return;
	}
	if (hasMainKey(event) || event.metaKey || event.ctrlKey) {
		void page.sync.flush();
	}
	if (hasMain && /^[=+\-0]$/.test(key) && !event.shiftKey) {
		consume();
		page.viewport.setZoom(key === '0' ? 1 : page.viewport.zoom * (key === '-' ? 1 / 1.1 : 1.1));
		return;
	}
	if (page.view.dom.contains(event.target as Node)) {
		const stopIfHandled = (bubbled: KeyboardEvent) => {
			if (bubbled.defaultPrevented) {
				bubbled.stopPropagation();
			}
			document.body.removeEventListener('keydown', stopIfHandled);
		};
		document.body.addEventListener('keydown', stopIfHandled);
	}
}
