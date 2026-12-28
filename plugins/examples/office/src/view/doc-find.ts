import { TextSelection } from 'prosemirror-state';
import { findIn, putText, textIn } from '../word/edit';
import { Range, setSpots } from './doc-overlay';
import type { Page } from './document';
import { el, hasMainKey, t, tool } from './kit';

/** More than these are counted, but not marked in the text. */
const MAX_MARKED = 3000;

/** Search and replace in the text, or in the header or note that is being written. */
export class Finder {
	private bar?: FindBar;
	private searchTimer = 0;
	constructor(private readonly page: Page) {}
	open(replaces: boolean): void {
		clearTimeout(this.searchTimer);
		this.page.stopWriting();
		this.bar?.dom.remove();
		this.bar = new FindBar(this.page, replaces, () => this.close());
		this.bar.begin();
	}
	/** Whether it was open. */
	close(): boolean {
		clearTimeout(this.searchTimer);
		const { page } = this;
		if (!this.bar) {
			return false;
		}
		this.bar.dom.remove();
		this.bar = undefined;
		page.view.dispatch(setSpots(page.view.state.tr, { hits: [], now: -1 }));
		if (!page.phone) {
			page.view.focus();
		}
		return true;
	}
	/** After the text has changed. */
	searchSoon(): void {
		const { bar } = this;
		if (bar) {
			clearTimeout(this.searchTimer);
			this.searchTimer = window.setTimeout(() => bar.search(false), 200);
		}
	}
}

class FindBar {
	readonly dom: HTMLElement;
	private readonly selectedText: string;
	private readonly findField: HTMLInputElement;
	private readonly replaceField: HTMLInputElement;
	private readonly countText = el('span', { class: 'count', 'aria-live': 'polite' });
	private readonly caseButton: HTMLElement;
	private hits: Range[] = [];
	private current = -1;
	constructor(
		private readonly page: Page,
		replaces: boolean,
		private readonly onClose: () => void,
	) {
		const { doc, selection } = page.view.state;
		this.selectedText =
			selection instanceof TextSelection && selection.$from.sameParent(selection.$to)
				? textIn(doc, selection.from, selection.to)
				: '';
		this.findField = el('input', { class: 'field', placeholder: t('ui.find'), value: this.selectedText, spellcheck: false });
		this.replaceField = el('input', { class: 'field', placeholder: t('ui.replaceWith'), spellcheck: false });
		this.caseButton = tool(
			'',
			t('ui.matchCase'),
			() => {
				this.caseButton.classList.toggle('on');
				this.search();
			},
			{ text: 'Aa' },
		);
		this.dom = el(
			'div',
			{ class: 'find', role: 'search', onkeydown: (event: KeyboardEvent) => this.key(event) },
			el(
				'div',
				{},
				this.findField,
				this.caseButton,
				this.countText,
				page.phone &&
					page.isEditing &&
					!replaces &&
					tool('swap', t('ui.replace'), () => page.finder.open(true)) /* a phone has no key for it */,
				tool('up', t('ui.previous'), () => this.step(-1)),
				tool('down', t('ui.next'), () => this.step(1)),
				tool('close', t('ui.close'), onClose),
			),
			replaces &&
				!page.isReadonly &&
				el(
					'div',
					{},
					this.replaceField,
					el('button', { class: 'do quiet', onclick: () => this.replace(false) }, t('ui.replace')),
					el('button', { class: 'do quiet', onclick: () => this.replace(true) }, t('ui.replaceAll')),
				),
		);
		this.findField.oninput = () => this.search();
	}
	/** Comes up, with what is selected as the first thing to look for. */
	begin(): void {
		this.page.desk.append(this.dom);
		this.findField.focus();
		this.findField.select();
		if (this.selectedText) {
			this.search(false);
		}
	}
	search(goesThere = true): void {
		const { state } = this.page.view;
		const { value } = this.findField;
		this.hits = value ? findIn(state.doc, value, this.caseButton.classList.contains('on')) : [];
		const caret = state.selection.from;
		this.current = this.hits.findIndex(hit => hit.from >= caret);
		if (this.current < 0 && this.hits.length) {
			this.current = 0;
		}
		this.showHit(goesThere);
	}
	private showHit(goesThere: boolean): void {
		const { hits, current } = this;
		const { view, viewport } = this.page;
		const tr = setSpots(view.state.tr, { hits: hits.slice(0, MAX_MARKED), now: current });
		if (goesThere && hits[current]) {
			tr.setSelection(TextSelection.create(tr.doc, hits[current].from, hits[current].to));
		}
		view.dispatch(tr);
		this.countText.textContent = !this.findField.value ? '' : hits.length ? `${current + 1} / ${hits.length}` : t('ui.noHits');
		if (goesThere && hits[current]) {
			viewport.show(view, hits[current].from, 0.4);
		}
	}
	private step(direction: number): void {
		if (this.hits.length) {
			this.current = (this.current + direction + this.hits.length) % this.hits.length;
			this.showHit(true);
		}
	}
	private replace(replacesAll: boolean): void {
		const { hits, current } = this;
		if (!hits.length) {
			return;
		}
		const { view } = this.page;
		const replaced = replacesAll ? hits : [hits[current]];
		const replacedAt = hits[current]?.from ?? 0;
		const tr = view.state.tr;
		for (const hit of [...replaced].reverse()) {
			putText(tr, hit.from, hit.to, this.replaceField.value);
		}
		tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, tr.mapping.map(replacedAt, 1)))));
		view.dispatch(tr);
		const count = replaced.length;
		this.search();
		if (replacesAll) {
			this.countText.textContent = t('ui.replaced', count);
		}
	}
	private key(event: KeyboardEvent): void {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			if (event.target === this.replaceField) {
				this.replace(false);
			} else {
				this.step(event.shiftKey ? -1 : 1);
			}
		}
		if (event.key === 'Escape') {
			this.onClose();
		}
		if (hasMainKey(event) && event.key.toLowerCase() === 's') {
			event.preventDefault();
			this.page.sync.run('workbench.action.files.save');
		}
		event.stopPropagation();
	}
}
