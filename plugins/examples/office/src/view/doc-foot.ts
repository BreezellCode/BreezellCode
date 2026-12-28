import { textIn } from '../word/edit';
import { partsOf } from '../word/schema';
import { wordsIn } from './brush';
import type { Page } from './document';
import { el, menu, t } from './kit';

/** The line below the document: the page at the caret, how much is written, whether changes are recorded, how it is shown. */
export class Foot {
	private readonly info = el('span', { class: 'info' });
	private readonly reviewButton: HTMLElement;
	private readonly kindButton: HTMLElement;
	private readonly zoomButton: HTMLElement;
	readonly dom: HTMLElement;
	private words = '';
	private countTimer = 0;
	constructor(private readonly page: Page) {
		this.reviewButton = el('button', {
			class: 'zoom',
			hidden: true,
			onclick: () => page.toggleSide(page.openTab === 'review' ? undefined : 'review'),
		});
		this.zoomButton = el('button', {
			class: 'zoom',
			title: t('ui.zoom'),
			onclick: () => (page.phone ? page.phone.changeSize() : page.viewport.setZoom(1)),
		});
		this.kindButton = el('button', {
			class: 'zoom',
			'aria-haspopup': 'menu',
			onclick: () =>
				menu(
					[
						{ text: t('document.pages'), on: !page.isFlowing, act: () => page.setFlowing(false) },
						{ text: t('document.noPages'), on: page.isFlowing, act: () => page.setFlowing(true) },
						'-',
						{ text: t('document.themePaper'), on: page.isDark, off: page.isFlowing, act: () => page.setDark(!page.isDark) },
					],
					this.kindButton,
					() => page.view.focus(),
				),
		});
		this.dom = el('div', { class: 'foot' }, this.info, this.reviewButton, this.kindButton, this.zoomButton);
	}
	showKind(): void {
		this.kindButton.textContent = t(this.page.isFlowing ? 'document.noPages' : 'document.pages');
	}
	showZoom(zoom: number): void {
		this.zoomButton.textContent = `${Math.round(zoom * 100)}%`;
	}
	showPlace(): void {
		const { main, pages, phone, isEditing, viewport } = this.page;
		/* who only reads has no caret: then it is the page on the screen */
		const pageNow = pages && (phone && !isEditing ? pages.pageOf(viewport.middle) : pages.pageAt(main.state.selection.head));
		const text = [pages?.pageCount ? t('document.pageOf', pageNow! + 1, pages.pageCount) : '', this.words].filter(Boolean).join('  ·  ');
		if (this.info.textContent !== text) {
			this.info.textContent = text;
		}
	}
	/** Counts the words when nothing has been typed for a moment. */
	countSoon(): void {
		clearTimeout(this.countTimer);
		this.countTimer = window.setTimeout(() => {
			const wordCount = wordsIn(textIn(this.page.main.state.doc));
			this.words = t('document.words', wordCount.toLocaleString(document.documentElement.lang));
			this.showPlace();
		}, 500);
	}
	/** Says that changes are recorded, or that there are comments. */
	showReview(): void {
		const { main, tracking } = this.page;
		const commentCount = partsOf(main.state.doc).filter(part => part.kind === 'comment').length;
		const label = tracking.isOn ? t('document.tracking') : commentCount ? t('document.commentCount', commentCount) : '';
		if (this.reviewButton.textContent !== label) {
			this.reviewButton.textContent = label;
			this.reviewButton.hidden = !label;
		}
	}
}
