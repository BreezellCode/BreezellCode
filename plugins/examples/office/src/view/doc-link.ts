import type { Mark, Node } from 'prosemirror-model';
import { LetterChange, setLetters } from '../word/edit';
import type { Page } from './document';
import { prompt, t, tell } from './kit';

/** The link at the caret, and how far it reaches. */
export function linkAt(page: Page): { mark: Mark; from: number; to: number } | undefined {
	const { $from } = page.view.state.selection;
	const linkMarkOf = (node: Node | null | undefined) => node?.marks.find(mark => mark.type.name === 'hold' && mark.attrs.kind === 'link');
	const mark = linkMarkOf($from.nodeAfter) ?? linkMarkOf($from.nodeBefore);
	if (!mark) {
		return undefined;
	}
	let from = -1;
	let to = -1;
	$from.parent.forEach((node, offset) => {
		if (mark.isInSet(node.marks)) {
			if (from < 0) {
				from = $from.start() + offset;
			}
			to = $from.start() + offset + node.nodeSize;
		}
	});
	return { mark, from, to };
}
/** The address someone means with what was typed. */
function hrefOf(typed: string): string {
	return !typed || typed === 'https://'
		? ''
		: /^(https?:|mailto:|#)/i.test(typed)
			? typed
			: /^[^\s@]+@[^\s@]+$/.test(typed)
				? `mailto:${typed}`
				: `https://${typed}`;
}
/** Asks where the link at the caret goes, or makes one of what is selected. */
export function editLink(page: Page): void {
	if (page.isReadonly) {
		return;
	}
	const current = linkAt(page);
	const { from, to, empty } = page.view.state.selection;
	const linkLook: LetterChange = { color: '#0563c1', under: true };
	prompt(
		t('document.linkTo'),
		(current?.mark.attrs.href as string) ?? 'https://',
		page.bar.buttonNamed('insert'),
		answer => {
			const typed = answer.trim();
			const href = hrefOf(typed);
			const makeLink = () => page.schema.marks.hold.create({ id: page.newId(), kind: 'link', href });
			page.edit(tr => {
				if (current) {
					tr.removeMark(current.from, current.to, current.mark);
					if (!href) {
						setLetters(tr, current.from, current.to, page.looks, { color: null, under: false });
						return;
					}
					tr.addMark(current.from, current.to, makeLink());
					return;
				}
				if (!href) {
					return;
				}
				const mark = makeLink();
				let linkTo = to;
				if (empty) {
					tr.insertText(typed, from);
					linkTo = from + typed.length;
				} else if (!tr.doc.resolve(from).sameParent(tr.doc.resolve(to))) {
					linkTo = tr.doc.resolve(from).end();
				}
				tr.addMark(from, linkTo, mark);
				setLetters(tr, from, linkTo, page.looks, linkLook);
			});
		},
		() => page.view.focus(),
	);
}
/** Goes where a link leads: to a page of the web, or to a bookmark. */
export function followLink(page: Page, target: string): void {
	if (/^(https?|mailto):/i.test(target)) {
		tell('open', target);
		return;
	}
	if (target.startsWith('#')) {
		const name = target.slice(1);
		const { doc } = page.main.state;
		let bookmarkPos = -1;
		doc.descendants((node, pos) => {
			if (node.type.name === 'point' && (node.attrs.xml as string).includes(`w:name="${name}"`)) {
				bookmarkPos = pos;
			}
			return bookmarkPos < 0;
		});
		if (bookmarkPos >= 0) {
			page.viewport.scrollTo(doc.resolve(bookmarkPos).before(1));
		}
	}
}
