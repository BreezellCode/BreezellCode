import { NodeSelection } from 'prosemirror-state';
import {
	addBookmark,
	addCaption,
	addContents,
	bookmarks,
	captionWords,
	contentsOf,
	dropBookmark,
	equation,
	pagesOf,
	placeName,
	recountCaptions,
	refreshContents,
} from '../word/insert';
import { formatNumber } from '../word/looks';
import { mathml, typedMath } from '../word/math';
import { newBox } from '../word/picture';
import type { Page } from './document';
import { followLink } from './doc-link';
import { boxPanel, selectedThing } from './doc-picture';
import { formButton, checkRow, buttonLine, whenEnter, panel, row, wideField } from './form';
import { el, Item, t, tool, picker } from './kit';

/** Everything in the menu that is counted, listed or named. */
export function insertItems(page: Page, button: HTMLElement): Item[] {
	const { doc } = page.main.state;
	const isInner = !!page.writing;
	return [
		'-',
		{ text: t('document.footnote'), off: isInner, act: () => page.writeNote('footnote') },
		{ text: t('document.endnote'), off: isInner, act: () => page.writeNote('endnote') },
		'-',
		{ text: t('document.contents'), off: isInner, act: () => insertContents(page) },
		{ text: t('document.captionMore'), off: isInner, act: () => captionPanel(page, button) },
		...(contentsOf(doc).length || captionWords(doc).length
			? [{ text: t('document.refresh'), icon: 'reload', key: 'F9', act: () => refresh(page) }]
			: []),
		{ text: t('document.bookmarkMore'), off: isInner, act: () => bookmarkPanel(page, button) },
		'-',
		{ text: t('document.textBox'), act: () => textBox(page) },
		{ text: t('document.equationMore'), act: () => mathPanel(page, button) },
	];
}
const textWidth = (page: Page): number => {
	const paper = page.paperHere();
	return paper.w - paper.left - paper.right;
};
/** Makes a table of contents where the caret is. */
function insertContents(page: Page, code = 'TOC \\o "1-3" \\h \\z \\u', title = t('document.contents')): void {
	page.stopWriting();
	let isMade = false;
	page.editDocument(tr => {
		const { $from } = tr.selection;
		const at = $from.parentOffset && $from.parent.content.size ? $from.after(1) : $from.before(1);
		isMade = addContents(tr, at, page.looks, code, title, textWidth(page));
	});
	if (isMade) {
		updatePageNumbers(page);
	} else {
		page.hints.show('odd', t('document.noHeadings'), []);
	}
}
/** Lists and counts everything anew. */
export function refresh(page: Page): void {
	page.stopWriting();
	page.editDocument(tr => {
		recountCaptions(tr);
		for (let i = contentsOf(tr.doc).length - 1; i >= 0; i--) {
			refreshContents(tr, page.looks, i, textWidth(page));
		}
	});
	updatePageNumbers(page);
}
/** The numbers of the pages; as the list itself can move them, up to three times. */
export function updatePageNumbers(page: Page): void {
	page.showPages();
	const pages = page.pages!;
	for (let round = 0, hasMoved = true; hasMoved && round < 3; round++) {
		hasMoved = false;
		page.editDocument(tr => {
			contentsOf(tr.doc).forEach((_, index) => {
				hasMoved =
					pagesOf(tr, index, pos => {
						const laidPage = pages.laid.pages[pages.pageAt(pos)];
						return formatNumber(laidPage.no, pages.sections[laidPage.section].format);
					}) || hasMoved;
			});
		});
	}
}
function captionPanel(page: Page, button: HTMLElement): void {
	const { $from } = page.view.state.selection;
	let tableDepth = 0;
	for (let depth = $from.depth; depth > 0; depth--) {
		if ($from.node(depth).type.name === 'table') {
			tableDepth = depth;
		}
	}
	const usedWords = captionWords(page.main.state.doc);
	const words = [...new Set([...usedWords, t('document.figure'), t('document.tableWord'), t('document.formula')])];
	const wordPattern = tableDepth ? /^(tab|표|表|табл)/i : /^(fig|圖|图|図|그림|рис)/i;
	const captionField = wideField(t('document.caption'), (selectedThing(page)?.n.attrs.alt as string) ?? '');
	let word = words.find(candidate => wordPattern.test(candidate)) ?? words[0];
	let isAbove = !!tableDepth;
	const insert = () => {
		close();
		page.editDocument(
			tr =>
				addCaption(
					tr,
					tableDepth ? (isAbove ? $from.before(tableDepth) : $from.after(tableDepth)) : isAbove ? $from.before() : $from.after(),
					page.looks,
					word,
					captionField.value.trim(),
					isAbove,
				),
			true,
		);
	};
	whenEnter(captionField, insert);
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.captionMore'),
		row(
			t('document.captionWord'),
			picker(
				t('document.captionWord'),
				words.map(choice => [choice, choice] as const),
				word,
				choice => {
					word = choice;
				},
			),
		),
		row(t('document.caption')),
		captionField,
		checkRow(t('document.captionAbove'), isAbove, isOn => {
			isAbove = isOn;
		}),
		buttonLine(
			usedWords.length > 0 &&
				formButton(
					t('document.captionList'),
					() => {
						close();
						insertContents(page, `TOC \\h \\z \\c "${word}"`, '');
					},
					true,
				),
			formButton(t('ui.ok'), insert),
		),
	);
	captionField.focus();
}
function bookmarkPanel(page: Page, button: HTMLElement): void {
	const selection = page.main.state.selection;
	const existing = bookmarks(page.main.state.doc);
	const nameField = wideField(
		t('document.bookmarkName'),
		placeName(page.main.state.doc.textBetween(selection.from, Math.min(selection.to, selection.from + 40), ' ')),
	);
	const insert = () => {
		const name = placeName(nameField.value);
		if (!name) {
			nameField.focus();
			return;
		}
		close();
		page.edit(tr => {
			const previous = bookmarks(tr.doc).find(bookmark => bookmark.name === name);
			if (previous) {
				dropBookmark(tr, previous);
			}
			addBookmark(tr, tr.mapping.map(selection.from), tr.mapping.map(selection.to), name);
		});
	};
	whenEnter(nameField, insert);
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.bookmarkMore'),
		el(
			'div',
			{ class: 'places' },
			...existing.map(bookmark =>
				el(
					'div',
					{ class: 'row' },
					el(
						'button',
						{
							class: 'place',
							type: 'button',
							onclick: () => {
								close();
								followLink(page, `#${bookmark.name}`);
							},
						},
						bookmark.name,
					),
					tool('trash', t('document.takeAway'), () => {
						close();
						page.edit(tr => dropBookmark(tr, bookmark));
					}),
				),
			),
		),
		row(t('document.bookmarkName')),
		nameField,
		buttonLine(formButton(t('ui.ok'), insert)),
	);
	nameField.focus();
}
function textBox(page: Page): void {
	page.edit(tr => {
		const at = tr.selection.from;
		tr.replaceSelectionWith(page.schema.nodes.bit.create({ kind: 'shape', xml: newBox(220, 90, '<w:p/>') }), false)
			.setSelection(NodeSelection.create(tr.doc, at))
			.scrollIntoView();
	});
	if (selectedThing(page)) {
		boxPanel(page);
	}
}
/** An equation from the way it is typed, drawn as it is typed. */
function mathPanel(page: Page, button: HTMLElement): void {
	const field = wideField(t('document.formula'), '');
	const preview = el('div', { class: 'formula' });
	const drawPreview = () => {
		preview.innerHTML = field.value.trim() ? mathml(typedMath(field.value)) : '';
	};
	const insert = () => {
		close();
		if (field.value.trim()) {
			page.edit(tr => {
				tr.replaceSelectionWith(equation(page.schema, field.value.trim()), false).scrollIntoView();
			});
		}
	};
	field.placeholder = 'x = (-b +- sqrt(b^2 - 4ac))/(2a)';
	field.oninput = drawPreview;
	whenEnter(field, insert);
	const close = panel(
		button,
		() => page.view.focus(),
		t('document.equationMore'),
		preview,
		field,
		buttonLine(formButton(t('ui.ok'), insert)),
	);
	field.focus();
}
