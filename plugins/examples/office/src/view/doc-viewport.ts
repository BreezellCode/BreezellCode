import type { EditorView } from 'prosemirror-view';
import { bodyEnd } from '../word/schema';
import type { Page } from './document';
import { el, hasMainKey } from './kit';
import { onPhone } from './touch';

/** The part of the paper that is on the screen, and how large it is drawn there. */
export class Viewport {
	readonly paper = el('div', { class: 'paper' });
	private readonly sizer = el('div', { class: 'sizer' }, this.paper);
	readonly scroller = el('div', { class: 'roll' }, this.sizer);
	zoom = 1;
	/** On a phone: how large the text is without pages, where it is as wide as the screen at every size. */ private textZoom = 1;
	/** How wide the paper was when the pages were laid last. */ private paperWidth = 0;
	private readonly onNear = new WeakMap<Element, (isNear: boolean) => void>();
	private readonly nearness = new IntersectionObserver(
		entries => {
			for (const entry of entries) {
				this.onNear.get(entry.target)?.(entry.isIntersecting);
			}
		},
		{ root: this.scroller, rootMargin: '900px 0px' },
	);
	constructor(private readonly page: Page) {}

	/** Bytes of a picture, asked for when it comes near the screen and let go when it is far away. */
	watch(element: Element, onNear: (isNear: boolean) => void): void {
		this.onNear.set(element, onNear);
		this.nearness.observe(element);
	}
	unwatch(element: Element): void {
		this.nearness.unobserve(element);
	}
	/** Wheel and scroll bar, and presses beside the text. */
	listen(): void {
		const { page, scroller: roll } = this;
		roll.addEventListener(
			'wheel',
			event => {
				if (hasMainKey(event)) {
					event.preventDefault();
					this.setZoom(this.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
				}
			},
			{ passive: false },
		);
		let frameRequest = 0;
		roll.addEventListener(
			'scroll',
			() => {
				page.rememberView();
				frameRequest ||= requestAnimationFrame(() => {
					frameRequest = 0;
					page.pages?.draw();
					page.phone?.scrolled();
				});
			},
			{ passive: true },
		);
		new ResizeObserver(() => page.pages?.draw()).observe(roll);
		roll.addEventListener('mousedown', event => {
			if (event.target === this.paper || event.target === roll || event.target === this.sizer) {
				if (event.offsetX < roll.clientWidth) {
					event.preventDefault();
					page.view.focus();
				}
			}
		});
	}

	// --- where ---
	/** The middle of the window as a height of the paper. */
	get middle(): number {
		return (this.scroller.scrollTop + this.scroller.clientHeight / 2) / this.zoom;
	}
	/** The first block that is on the screen. */
	top(): number {
		const { main } = this.page;
		const rollRect = this.scroller.getBoundingClientRect();
		const { doc } = main.state;
		const blocks = main.dom.children;
		let low = 0;
		let high = doc.childCount - 2;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (blocks[middle].getBoundingClientRect().bottom < rollRect.top + 4) {
				low = middle + 1;
			} else {
				high = middle;
			}
		}
		let pos = 0;
		for (let index = 0; index < low; index++) {
			pos += doc.child(index).nodeSize;
		}
		return pos;
	}
	/** Scrolls so that something begins at this part of the height, without moving anything but the paper. */
	bring(element: Element, part: number): void {
		this.scroller.scrollTop +=
			element.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top - this.scroller.clientHeight * part;
	}
	/** Brings a place in the text onto the screen, and once more when what is near it has been drawn. */
	show(view: EditorView, pos: number, part: number): void {
		const { node } = view.domAtPos(pos);
		const element = node instanceof HTMLElement ? node : node.parentElement;
		if (element) {
			this.settle(() => this.bring(element, part));
		}
	}
	/** Scrolls, and again as what is near the place gets its real height: once, or on a phone, where long texts are longer still, until it stays. */
	settle(scroll: () => void): void {
		const { page, scroller } = this;
		let left = page.phone ? 14 : 1;
		let stayed = 0;
		const again = () => {
			const before = scroller.scrollTop;
			scroll();
			stayed = Math.abs(scroller.scrollTop - before) < 1 ? stayed + 1 : 0;
			if (--left && stayed < 3) {
				requestAnimationFrame(again);
			}
		};
		scroll();
		requestAnimationFrame(again);
	}
	/** Keeps the window where it is while the paper gets smaller; `size` ends that. */
	hold(height: number): void {
		if (this.page.isFlowing) {
			this.sizer.style.height = `${height}px`;
		}
	}
	scrollTo(pos: number): void {
		if (!pos) {
			this.scroller.scrollTop = 0;
			return;
		}
		const scroll = () => {
			const { main } = this.page;
			try {
				const dom = main.nodeDOM(Math.min(pos, bodyEnd(main.state.doc) - 1));
				if (dom instanceof HTMLElement) {
					this.bring(dom, 0);
				}
			} catch {
				/* gone */
			}
		};
		this.settle(scroll);
	}
	/** Goes back to the place that was read last. The focus that the editor gives this page a moment later scrolls to the caret; that place comes first, until the user does something. */
	returnTo(top: number): void {
		let ownsScroll = true;
		const release = () => {
			ownsScroll = false;
		};
		for (const eventName of ['wheel', 'keydown', 'pointerdown']) {
			addEventListener(eventName, release, { once: true, capture: true });
		}
		this.scrollTo(top);
		for (const delay of [40, 150, 350, 900]) {
			setTimeout(() => {
				if (ownsScroll) {
					this.scrollTo(top);
				}
			}, delay);
		}
	}

	// --- how large ---
	/** So that a page fits into a narrow window. */
	fit(pageWidth = this.page.pages?.width || 800, innerWidth = this.scroller.clientWidth): number {
		if (this.page.isFlowing) {
			return onPhone() ? this.textZoom : 1;
		}
		const zoom = (innerWidth - (onPhone() ? 12 : 24)) / pageWidth;
		return zoom > 0.96 ? 1 : Math.max(0.4, zoom);
	}
	isFitted(pageWidth?: number, innerWidth?: number): boolean {
		return Math.abs(this.zoom - this.fit(pageWidth, innerWidth)) < 0.01;
	}
	setZoom(zoom: number): void {
		const { page, scroller: roll } = this;
		const zoomBefore = this.zoom;
		const middle = (roll.scrollTop + roll.clientHeight / 2) / zoomBefore;
		this.zoom = Math.max(0.3, Math.min(5, zoom));
		if (Math.abs(this.zoom - 1) < 0.04) {
			this.zoom = 1;
		}
		this.size();
		if (this.zoom !== zoomBefore) {
			roll.scrollTop = middle * this.zoom - roll.clientHeight / 2;
		}
		page.foot.showZoom(this.zoom);
		page.pages?.draw();
		page.rememberView();
	}
	/** The paper is drawn larger or smaller as a whole, so the lines stay the same at every size. */
	size(): void {
		const { paper, sizer, page } = this;
		const { pages } = page;
		const paperStyle = paper.style;
		if (onPhone()) {
			/* handles are as large at every size */
			paperStyle.setProperty('--zoom', String(this.zoom));
		}
		if (pages) {
			paperStyle.transform = this.zoom === 1 ? '' : `scale(${this.zoom})`;
			sizer.style.width = `${pages.width * this.zoom}px`;
			sizer.style.height = `${pages.height * this.zoom}px`;
			page.main.dom.style.minHeight = `${pages.height}px`;
		} else {
			paperStyle.transform = paperStyle.width = '';
			sizer.style.width = sizer.style.height = '';
			const size = page.paperHere();
			if (onPhone()) {
				/* drawn larger as pages are: with `zoom` not every phone's browser says rightly where things are */
				this.textZoom = this.zoom;
				paperStyle.transform = this.zoom === 1 ? '' : `scale(${this.zoom})`;
				paperStyle.setProperty('--most', `${size.w}pt`);
				return;
			}
			paperStyle.setProperty('zoom', String(this.zoom));
			paperStyle.maxWidth = `${size.w}pt`;
			paperStyle.padding = `${Math.min(size.top, 54)}pt min(${size.right}pt, 7vw) ${Math.min(size.bottom, 54)}pt min(${size.left}pt, 7vw)`;
		}
	}
	/** After the pages came out differently: paper that just fitted into the window does so after it was turned, too. */
	pagesChanged(): void {
		const widthBefore = this.paperWidth;
		this.paperWidth = this.page.pages?.width ?? 0;
		if (widthBefore && this.paperWidth !== widthBefore && this.isFitted(widthBefore)) {
			this.setZoom(this.fit());
		} else {
			this.size();
		}
	}
	/** A page that just fits keeps doing so when the window changes; a size the user chose stays. */
	keepFitted(): void {
		let outerWidth = this.scroller.offsetWidth;
		let innerWidth = this.scroller.clientWidth;
		new ResizeObserver(() => {
			const outerNow = this.scroller.offsetWidth;
			const innerBefore = innerWidth;
			if (!outerNow) {
				return;
			}
			innerWidth = this.scroller.clientWidth;
			if (outerNow === outerWidth) {
				return;
			}
			outerWidth = outerNow;
			if (this.isFitted(undefined, innerBefore)) {
				this.setZoom(this.fit());
				innerWidth = this.scroller.clientWidth;
			}
		}).observe(this.scroller);
	}
}
