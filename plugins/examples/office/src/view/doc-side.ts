import type { Node } from 'prosemirror-model';
import { addComment, Comment, commentsOf, dropComment, resolveComment, writeComment } from '../word/comments';
import { textIn } from '../word/edit';
import { Change, changesOf, settleChanges, timeStamp } from '../word/track';
import { hash, timeOf } from './brush';
import { wordAt } from './doc-format';
import type { Page } from './document';
import { formButton, buttonLine, panel, row } from './form';
import { el, keepTypingInField, icon, icons, hasMainKey, prompt, t, tool, tell } from './kit';

const timeText = (time: string | undefined): string => {
	const date = timeOf(time);
	return date
		? date.toLocaleString(document.documentElement.lang, {
				month: 'short',
				day: 'numeric',
				hour: '2-digit',
				minute: '2-digit',
				...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
			})
		: '';
};
const MAX_CHANGES = 400;
icons({ check: 'M3 8.500l3.500 3.500L13 5' });
export type Tab = 'review' | 'outline';

/** The pane at the right: comments and recorded changes in the order of the text, or the headings. Nothing is worked out while it is closed. */
export class Side {
	readonly dom = el('aside', { class: 'side', hidden: true });
	tab?: Tab;
	private readonly body = el('div', { class: 'body' });
	private drawTimer = 0;
	private shownKey = '';
	private draft?: { from: number; to: number };
	private heads: { pos: number; e: HTMLElement }[] = [];
	private cards: { from: number; to: number; e: HTMLElement }[] = [];
	constructor(private readonly page: Page) {
		this.dom.addEventListener('focusout', () => this.drawSoon());
	}
	show(tab?: Tab): void {
		this.tab = tab;
		this.shownKey = '';
		this.dom.hidden = !tab;
		this.draft = undefined;
		if (tab) {
			this.dom.replaceChildren(
				el(
					'div',
					{ class: 'head' },
					el('b', {}, t(`document.${tab}`)),
					tool('close', t('ui.close'), () => {
						this.page.toggleSide();
						if (!this.page.phone) {
							this.page.view.focus();
						}
					}),
				),
				this.body,
			);
			this.draw();
		} else {
			this.body.replaceChildren();
		}
	}
	/** After the text has changed. */
	drawSoon(): void {
		if (this.tab) {
			clearTimeout(this.drawTimer);
			this.drawTimer = window.setTimeout(() => this.draw(), 250);
		}
	}
	/** What belongs to the place of the caret. */
	markPlace(pos: number): void {
		if (!this.tab || this.dom.contains(document.activeElement)) {
			return;
		}
		const current =
			this.tab === 'outline'
				? this.heads.filter(heading => heading.pos <= pos).pop()?.e
				: this.cards.find(card => card.from <= pos && pos <= card.to && card.to > card.from)?.e;
		const previous = this.body.querySelector('.now');
		if (current !== previous) {
			previous?.classList.remove('now');
			current?.classList.add('now');
			current?.scrollIntoView({ block: 'nearest' });
		}
	}
	/** A comment on what is selected, to be written. */
	comment(): void {
		const { state } = this.page.main;
		const { from, to, empty, $from } = state.selection;
		this.page.stopWriting();
		let commentFrom = from;
		let commentTo = to;
		if (empty) {
			const word = wordAt($from);
			commentFrom = word.from;
			commentTo = word.to;
			if (commentFrom === commentTo) {
				commentFrom = $from.start();
				commentTo = $from.end();
			}
		}
		if (this.tab !== 'review') {
			this.page.toggleSide('review');
		}
		this.draft = { from: commentFrom, to: commentTo };
		this.shownKey = '';
		this.draw();
		this.body.querySelector<HTMLElement>('.draft textarea')?.focus();
	}

	private draw(): void {
		const focused = document.activeElement;
		if (
			!this.tab ||
			(focused instanceof HTMLTextAreaElement &&
				this.body.contains(focused) &&
				!focused.closest('.draft') &&
				focused.value !== focused.defaultValue)
		) {
			return;
		}
		const { doc } = this.page.main.state;
		if (this.tab === 'outline') {
			this.outline(doc);
			return;
		}
		const comments = commentsOf(doc);
		const changes = changesOf(doc, node => {
			const key =
				node.type.name === 'pic'
					? 'picture'
					: node.attrs.kind === 'footnote' || node.attrs.kind === 'endnote'
						? (node.attrs.kind as string)
						: '';
			return key && `[${t(`document.${key}`)}]`;
		});
		const content = JSON.stringify([comments, changes.slice(0, MAX_CHANGES), changes.length, this.draft, this.page.user]);
		if (content === this.shownKey) {
			return;
		}
		if (this.shownKey && focused instanceof HTMLTextAreaElement && this.body.contains(focused)) {
			return;
		}
		this.shownKey = content;
		const scrollTop = this.body.scrollTop;
		const items = [
			...comments.map(comment => ({ from: comment.from, to: comment.to, make: () => this.commentCard(comment) })),
			...changes.slice(0, MAX_CHANGES).map(change => ({ from: change.from, to: change.to, make: () => this.changeCard(change) })),
		].sort((first, second) => first.from - second.from);
		this.cards = [];
		const cards = items.map(item => {
			const element = item.make();
			this.cards.push({ from: item.from, to: item.to, e: element });
			return element;
		});
		if (this.draft) {
			cards.unshift(this.draftCard());
		}
		this.body.replaceChildren(
			...(this.page.isReadonly
				? []
				: [
						el(
							'button',
							{
								class: 'me',
								title: t('document.yourName'),
								onclick: (event: Event) =>
									prompt(t('document.yourName'), this.page.user, event.currentTarget as HTMLElement, name => {
										if (name.trim()) {
											this.page.user = name.trim();
											tell('remember', { name: name.trim() });
											this.shownKey = '';
											this.draw();
										}
									}),
							},
							icon('pen'),
							this.page.user,
						),
						...(changes.length
							? [
									el(
										'div',
										{ class: 'row' },
										el('span', { class: 'quiet-text' }, t('document.changeCount', changes.length)),
										formButton(t('document.acceptAll'), () => this.decideAll(true), true),
										formButton(t('document.rejectAll'), () => this.decideAll(false), true),
									),
								]
							: []),
					]),
			...cards,
			...(changes.length > MAX_CHANGES
				? [el('p', { class: 'quiet-text' }, t('document.moreChanges', changes.length - MAX_CHANGES))]
				: []),
			...(cards.length ? [] : [el('p', { class: 'quiet-text' }, t('document.nothingToReview'))]),
		);
		this.body.scrollTop = scrollTop;
		this.markPlace(this.page.main.state.selection.head);
	}
	private decideAll(isAccepted: boolean): void {
		this.page.editDocument(tr => settleChanges(tr, isAccepted));
	}
	private authorLine(author: { by?: string; at?: string }, ...acts: (HTMLElement | false)[]): HTMLElement {
		return el(
			'div',
			{ class: 'who' },
			el('i', { class: `by${hash(author.by ?? '')}` }),
			el('b', {}, author.by || '?'),
			el('span', { class: 'time' }, timeText(author.at)),
			el('span', { class: 'gap' }),
			...acts,
		);
	}
	private card(className: string, range: { from: number; to: number }, ...kids: (HTMLElement | false)[]): HTMLElement {
		return el(
			'div',
			{
				class: `card ${className}`,
				onclick: (event: MouseEvent) => {
					if (!(event.target as HTMLElement).closest('button,textarea')) {
						this.page.showRange(range.from, range.to);
					}
				},
			},
			...kids,
		);
	}
	private changeCard(change: Change): HTMLElement {
		const { page } = this;
		const decide = (isAccepted: boolean) => () =>
			page.editDocument(tr => {
				const current = changesOf(tr.doc).find(
					other => other.kind === change.kind && other.from === change.from && other.to === change.to,
				);
				if (current) {
					settleChanges(tr, isAccepted, current);
				}
			});
		const text = change.text.replace(/\n/g, '¶');
		return this.card(
			`change ${change.kind}`,
			change,
			this.authorLine(
				change,
				!page.isReadonly && tool('check', t('document.accept'), decide(true)),
				!page.isReadonly && tool('close', t('document.reject'), decide(false)),
			),
			el(
				'p',
				{},
				el('span', { class: 'quiet-text' }, `${t(`document.change.${change.kind}`)} `),
				el('span', { class: `by${hash(change.by)} text` }, text.length > 160 ? `${text.slice(0, 160)}…` : text),
			),
		);
	}
	private commentCard(comment: Comment): HTMLElement {
		const { page } = this;
		const edit = (change: (tr: Parameters<Parameters<Page['editDocument']>[0]>[0]) => void) => page.editDocument(change);
		const entryOf = (entry: Comment): HTMLElement => {
			const textLine = el('p', { class: 'said-text' }, entry.text);
			const entryBox = el(
				'div',
				{ class: 'said-one' },
				this.authorLine(
					entry,
					!page.isReadonly &&
						tool('pen', t('document.editComment'), () => {
							textLine.replaceWith(
								this.field(
									entry.text,
									t('ui.ok'),
									text => edit(tr => writeComment(tr, entry.id, text)),
									() => {
										this.shownKey = '';
										this.draw();
									},
								),
							);
							entryBox.querySelector('textarea')?.focus();
						}),
					entry === comment &&
						!page.isReadonly &&
						tool(
							'check',
							t(comment.done ? 'document.reopen' : 'document.resolve'),
							() => edit(tr => resolveComment(tr, comment.id, !comment.done)),
							{ class: comment.done ? 'on' : '' },
						),
					!page.isReadonly && tool('trash', t('document.deleteComment'), () => edit(tr => dropComment(tr, entry.id))),
				),
				textLine,
			);
			return entryBox;
		};
		const card = this.card(`talk ${comment.done ? 'done' : ''}`, comment, entryOf(comment), ...comment.answers.map(entryOf));
		const replyButton =
			!page.isReadonly &&
			!comment.done &&
			el(
				'button',
				{
					class: 'reply',
					onclick: () => {
						const field = this.field(
							'',
							t('document.reply'),
							text =>
								edit(tr =>
									addComment(
										tr,
										comment.from,
										comment.to,
										{ by: page.user, initials: initials(page.user), at: timeStamp(), up: comment.id },
										text,
									),
								),
							() => {
								this.shownKey = '';
								this.draw();
							},
						);
						(replyButton as HTMLElement).replaceWith(field);
						field.querySelector('textarea')!.focus();
					},
				},
				t('document.reply'),
			);
		if (replyButton) {
			card.append(replyButton);
		}
		return card;
	}
	private field(value: string, label: string, onDone: (text: string) => void, onStop: () => void): HTMLElement {
		const field = el('textarea', { class: 'field wide', rows: 3, 'aria-label': label });
		const finish = () => {
			const text = field.value.trim();
			field.defaultValue = field.value;
			field.blur();
			if (text && text !== value) {
				onDone(text);
				this.shownKey = '';
				this.draw();
			} else {
				onStop();
			}
		};
		field.value = field.defaultValue = value;
		field.addEventListener('keydown', event => {
			keepTypingInField(event);
			if (event.key === 'Enter' && hasMainKey(event)) {
				event.preventDefault();
				finish();
			}
			if (event.key === 'Escape') {
				field.defaultValue = field.value;
				field.blur();
				onStop();
				this.page.view.focus();
			}
		});
		return el(
			'div',
			{ class: 'writing-one' },
			field,
			buttonLine(
				formButton(
					t('ui.cancel'),
					() => {
						field.defaultValue = field.value;
						field.blur();
						onStop();
					},
					true,
				),
				formButton(label, finish),
			),
		);
	}
	private draftCard(): HTMLElement {
		const draft = this.draft!;
		const { page } = this;
		const discard = () => {
			this.draft = undefined;
			this.shownKey = '';
			this.draw();
		};
		const quoted = page.main.state.doc.textBetween(draft.from, draft.to, ' ').slice(0, 90);
		return el(
			'div',
			{ class: 'card talk draft' },
			this.authorLine({ by: page.user }),
			quoted && el('p', { class: 'quiet-text' }, quoted),
			this.field(
				'',
				t('document.comment'),
				text => {
					this.draft = undefined;
					page.editDocument(tr => {
						addComment(tr, draft.from, draft.to, { by: page.user, initials: initials(page.user), at: timeStamp() }, text);
					});
				},
				discard,
			),
		);
	}

	private outline(doc: Node): void {
		const { page } = this;
		const headings: { pos: number; level: number; text: string }[] = [];
		doc.descendants((node, pos) => {
			if (node.type.name !== 'para') {
				return node.type.name !== 'store' && !node.isAtom;
			}
			const level = page.looks.para(node.attrs.ppr as string).outline ?? 9;
			if (level < 9 && headings.length < 3000) {
				const text = textIn(node).trim();
				if (text) {
					headings.push({ pos, level, text });
				}
			}
			return false;
		});
		const content = JSON.stringify(headings.map(heading => [heading.level, heading.text]));
		if (content === this.shownKey) {
			headings.forEach((heading, index) => {
				this.heads[index].pos = heading.pos;
			});
			return;
		}
		this.shownKey = content;
		this.heads = headings.map((heading, index) => ({
			pos: heading.pos,
			e: el(
				'button',
				{
					class: 'heading',
					style: `padding-left:${10 + heading.level * 14}px`,
					title: heading.text,
					onclick: () => {
						const { pos } = this.heads[index];
						if (page.phone) {
							page.toggleSide();
						}
						page.showRange(pos + 1, pos + 1);
					},
				},
				heading.text,
			),
		}));
		this.body.replaceChildren(
			...this.heads.map(heading => heading.e),
			...(headings.length ? [] : [el('p', { class: 'quiet-text' }, t('document.noHeadings'))]),
		);
		this.markPlace(page.main.state.selection.head);
	}
}
export const initials = (name: string): string =>
	name
		.split(/\s+/)
		.map(word => [...word][0] ?? '')
		.join('')
		.slice(0, 3)
		.toUpperCase();

/** How much is written, in the whole text and in what is selected. */
export function countPanel(page: Page, at: HTMLElement, countWords: (text: string) => number): void {
	const { doc, selection } = page.main.state;
	const countsOf = (from: number, to: number): [string, number][] => {
		const text = textIn(doc, from, to).replace(/\ufffc/g, '');
		let paraCount = 0;
		doc.nodesBetween(from, to, node => {
			if (node.type.name === 'store') {
				return false;
			}
			if (node.isTextblock && node.textContent.trim()) {
				paraCount++;
			}
			return !node.isTextblock;
		});
		return [
			['words', countWords(text)],
			['signs', [...text.replace(/\s/g, '')].length],
			['signsAll', [...text.replace(/\n/g, '')].length],
			['paragraphs', paraCount],
		];
	};
	const total = countsOf(0, doc.content.size);
	const selected = selection.empty ? undefined : countsOf(selection.from, selection.to);
	const numberText = (count: number) => count.toLocaleString(document.documentElement.lang);
	const close = panel(
		at,
		() => page.view.focus(),
		t('document.wordCount'),
		...(page.pages ? [row(t('document.count.pages'), el('b', {}, numberText(page.pages.laid.pages.length)))] : []),
		...total.map(([key, count], index) =>
			row(
				t(`document.count.${key}`),
				el('b', {}, selected ? `${numberText(selected[index][1])} / ${numberText(count)}` : numberText(count)),
			),
		),
		buttonLine(formButton(t('ui.close'), () => close())),
	);
}
