import { NodeSelection, Selection } from 'prosemirror-state';
import { CellSelection, isInTable } from 'prosemirror-tables';
import { contentsOf } from '../word/insert';
import { tableItems } from './doc-cells';
import { pasteFromMenu } from './doc-clip';
import { refresh } from './doc-insert';
import { editLink, followLink, linkAt } from './doc-link';
import { pictureItems } from './doc-picture';
import type { Page } from './document';
import { askItems, reportProblem, Item, keyText, menu, t } from './kit';

/** The menu of the right mouse button, for what is under it. */
export function contextMenu(page: Page, event: MouseEvent): void {
	if (page.phone && event.isTrusted) {
		/* a finger that stays on the text selects a word, and the browser shows handles for it */
		return;
	}
	event.preventDefault();
	if (!(event.target as HTMLElement).closest('.writing')) {
		page.stopWriting();
	}
	selectUnder(page, event);
	menuHere(page, { x: event.clientX, y: event.clientY });
}
/** The same for what is selected, or for the place of the caret. */
export function menuHere(page: Page, anchor: { x: number; y: number } | HTMLElement): void {
	menu(
		[...clipboardItems(page), '-', ...reviewItems(page), '-', ...linkItems(page), '-', ...insertedItems(page), '-', ...cellItems(page)],
		anchor,
		() => page.view.focus(),
	);
}
/** Selects a picture that was pressed, or puts the caret there unless what is selected was pressed. */
function selectUnder({ view }: Page, event: MouseEvent): void {
	const place = view.posAtCoords({ left: event.clientX, top: event.clientY });
	const { state } = view;
	const { selection } = state;
	const node = place && place.inside >= 0 ? state.doc.nodeAt(place.inside) : null;
	if (node?.isAtom && NodeSelection.isSelectable(node) && node.isInline) {
		view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, place!.inside)));
	} else if (
		place &&
		!(place.pos >= selection.from && place.pos <= selection.to && !selection.empty) &&
		!(selection instanceof CellSelection)
	) {
		view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(place.pos))));
	}
}
export function clipboardItems(page: Page): Item[] {
	const isEmpty = page.view.state.selection.empty;
	const runCommand = (name: string) => () => {
		page.view.focus();
		document.execCommand(name);
	};
	return [
		{ text: t('ui.cut'), icon: 'cut', key: keyText('Ctrl+X'), off: page.isReadonly || isEmpty, act: runCommand('cut') },
		{ text: t('ui.copy'), icon: 'copy', key: keyText('Ctrl+C'), off: isEmpty, act: runCommand('copy') },
		{
			text: t('ui.paste'),
			icon: 'paste',
			key: keyText('Ctrl+V'),
			off: page.isReadonly,
			act: () => void pasteFromMenu(page).catch(reportProblem),
		},
	];
}
function reviewItems(page: Page): Item[] {
	const { tracking } = page;
	return [
		...askItems(),
		...(page.isReadonly || page.writing
			? []
			: [
					{ text: t('document.newComment'), icon: 'comment', act: () => page.comment() },
					...(tracking.changesHere().length
						? [
								{ text: t('document.accept'), icon: 'check', act: () => tracking.decide(true) },
								{ text: t('document.reject'), icon: 'close', act: () => tracking.decide(false) },
							]
						: []),
				]),
	];
}
function linkItems(page: Page): Item[] {
	const link = linkAt(page);
	const edit = () => editLink(page);
	return link
		? [
				{ text: t('document.openLink'), icon: 'link', act: () => followLink(page, link.mark.attrs.href as string) },
				{ text: t('document.editLink'), off: page.isReadonly, act: edit },
			]
		: [{ text: t('document.link'), icon: 'link', off: page.isReadonly, act: edit }];
}
/** For a picture that is selected, and for a table of contents at the caret. */
function insertedItems(page: Page): Item[] {
	if (page.isReadonly) {
		return [];
	}
	const { doc, selection } = page.main.state;
	const isInContents = !page.writing && contentsOf(doc).some(({ from, to }) => from <= selection.from && selection.from < to);
	return [...pictureItems(page), ...(isInContents ? [{ text: t('document.refresh'), key: 'F9', act: () => refresh(page) }] : [])];
}
const cellItems = (page: Page): Item[] => (!page.isReadonly && isInTable(page.view.state) ? tableItems(page) : []);
