import type { Node } from 'prosemirror-model';
import { EditorState, NodeSelection, Selection, TextSelection } from 'prosemirror-state';
import { isInTable } from 'prosemirror-tables';
import { Decoration, DecorationSet, DirectEditorProps } from 'prosemirror-view';
import { tableItems } from './doc-cells';
import { linkAt } from './doc-link';
import { clipboardItems, menuHere } from './doc-menu';
import { partOf } from './doc-part';
import { pictureItems, selectedThing } from './doc-picture';
import { CellHands, Zooming } from './doc-touch';
import type { Page } from './document';
import phoneCss from './document-phone.css';
import { buttonLine, formButton, panel } from './form';
import { askItems, el, icon, Item, menu, onBack, showWriting, style, t, tool } from './kit';
import { onTwoTaps, Point, pressForMenu } from './touch';

/** Smaller letters than on paper at this size cannot be hit by a finger. */
const WRITABLE = 0.85;
/** The room beside the text without pages, in pixels of the screen; the stylesheet has the same. */
const SIDE = 18;
/** How long an input method takes to hand over the word it holds. */
const HANDS_OVER_MS = 90;
const THINGS = '.pic, .bit.shape, .bit.chart';

/**
 * A document on a phone. It is opened to be read: the text is as wide as the screen, a finger scrolls,
 * and nothing that is touched changes anything or brings the keyboard up. The pen, or two taps on the
 * text, begin to write there; the hook in the bar or the way back end it. So a hand that only holds
 * the phone or scrolls edits nothing, which a tap that begins to write at once would do.
 */
export class Phone {
	isEditing = false;
	private readonly zooming: Zooming;
	private readonly cellHands: CellHands;
	/** What can be done with what is selected. It takes the place of the foot: beside the text it would cover the browser's own handles. */
	private readonly strip = el('div', { class: 'strip-low', role: 'toolbar', hidden: true });
	private stripKey = '';
	private foot?: HTMLElement;
	private width = 0;
	private height = 0;
	private topBlock = 0;
	/** Where the text was, when a header or a note is written that only pages have. */
	private textTop?: number;
	constructor(private readonly page: Page) {
		this.zooming = new Zooming(page);
		this.cellHands = new CellHands(page);
	}
	dress(): void {
		style(phoneCss);
	}
	/** The parts of its own, once the others are there. */
	build(foot: HTMLElement): void {
		const { page } = this;
		this.foot = foot;
		foot.before(this.strip);
		if (!page.isReadonly) {
			page.desk.append(
				el('button', { class: 'pen', type: 'button', 'aria-label': t('document.write'), onclick: () => this.write() }, icon('pen')),
			);
		}
	}
	/** Who reads finds other things in the bar than who writes. */
	dressBar(bar: HTMLElement, forWriting: HTMLElement[]): void {
		const { page } = this;
		const pagesButton = tool('page', t('document.pages'), () => page.setFlowing(!page.isFlowing), { class: 'as-pages' });
		const forReading = [
			pagesButton,
			tool('list', t('document.outline'), () => this.toggleSide('outline')),
			tool('comment', t('document.reviewPane'), () => this.toggleSide('review')),
		];
		bar.prepend(...forReading);
		if (!page.isReadonly) {
			const done = tool('check', t('document.done'), () => this.read(), { class: 'done' });
			bar.append(done);
			/* bold and its like are wanted more often than another font */
			bar.querySelectorAll('.rule')[1].before(...bar.querySelectorAll('.pick.font, .pick.size'));
			forWriting = [...forWriting, done];
			forReading.forEach(button => button.classList.add('reads'));
			forWriting.forEach(button => button.classList.add('writes'));
		}
	}
	private toggleSide(tab: 'outline' | 'review'): void {
		const { page } = this;
		page.toggleSide(page.openTab === tab ? undefined : tab);
	}
	/** The keyboard stays away from what no letters go into; what is written stays some way above it. */
	editorProps(name: string): Partial<DirectEditorProps> {
		const room = { top: 20, right: 24, bottom: 34, left: 12 };
		return {
			attributes: ({ selection }: EditorState) => ({
				spellcheck: 'false',
				'aria-label': name,
				...(selection instanceof TextSelection ? {} : { inputmode: 'none' }),
			}),
			/* a paragraph that is only drawn near the window cuts off the handles of the picture in it */
			decorations: ({ selection, doc }) => {
				const { $from } = selection;
				return selection instanceof NodeSelection && $from.parent.isTextblock
					? DecorationSet.create(doc, [Decoration.node($from.before(), $from.after(), { class: 'free' })])
					: undefined;
			},
			scrollThreshold: room,
			scrollMargin: room,
		};
	}

	listen(): void {
		const { page } = this;
		const { paper, scroller } = page;
		this.width = innerWidth;
		this.height = innerHeight;
		this.zooming.listen();
		this.cellHands.listen();
		pressForMenu(paper, target => this.isEditing && !!target.closest(THINGS) && !target.dataset.side);
		onTwoTaps(
			scroller,
			at => {
				if (!page.isFlowing) {
					this.changeSize(at);
				} else {
					this.write(at);
				}
			},
			() => !this.isEditing,
		);
		paper.addEventListener('click', event => this.tap(event));
		paper.addEventListener('beforeinput', event => this.splitOurselves(event), true);
		addEventListener('resize', () => this.resized());
		onBack(() => {
			if (page.writing) {
				page.stopWriting();
			} else if (this.isEditing) {
				this.read();
			} else {
				return false;
			}
			return true;
		});
		onBack(() => {
			const isOpen = !!page.openTab;
			if (isOpen) {
				page.toggleSide();
			}
			return isOpen;
		});
		onBack(() => page.finder.close());
	}

	// --- reading and writing ---
	/** Lets the text be written in: where a finger was, at what is selected, or on what is on the screen. */
	write(at?: Point): void {
		const { page } = this;
		if (page.isReadonly || this.isEditing) {
			return;
		}
		this.isEditing = true;
		document.body.classList.add('editing');
		const { left, top, width, height } = page.scroller.getBoundingClientRect();
		/* where lines begin, which has to stay in sight on a larger page */
		const onScreen = at ?? { x: left + width * 0.12, y: top + height * 0.3 };
		if (!page.isFlowing && page.zoom < WRITABLE) {
			this.zooming.jump(1, onScreen);
		}
		const { main } = page;
		main.setProps({}); /* asks again whether it can be written in */
		if (at || !this.isInWindow(main.state.selection.head)) {
			const place = main.posAtCoords({ left: onScreen.x, top: onScreen.y });
			if (place) {
				main.dispatch(main.state.tr.setSelection(Selection.near(main.state.doc.resolve(place.pos))));
			}
		}
		main.focus();
		this.show();
	}
	private isInWindow(pos: number): boolean {
		const { main, scroller } = this.page;
		const { top, bottom } = scroller.getBoundingClientRect();
		const place = main.coordsAtPos(pos);
		return place.top >= top && place.bottom <= bottom;
	}
	/** Back to reading. */
	read(): void {
		const { page } = this;
		page.stopWriting();
		page.format.letGo();
		void this.endWord().then(() => page.sync.flush());
		this.isEditing = false;
		document.body.classList.remove('editing');
		const { main } = page;
		main.dom.blur();
		main.setProps({});
		getSelection()?.removeAllRanges();
		main.dispatch(main.state.tr.setSelection(Selection.near(main.state.selection.$head)));
		this.show();
	}
	/** Before the pages are shown for a header, a footer or a note. */
	leaveText(): void {
		if (this.page.isFlowing) {
			this.textTop = this.page.viewport.top();
		}
	}
	/** What is written there is as large as text at least, and above the keyboard. */
	enlargePart(part: HTMLElement): void {
		const { page } = this;
		if (page.zoom < WRITABLE) {
			const { left, top } = part.getBoundingClientRect();
			this.zooming.jump(1, { x: left, y: top });
		}
		page.viewport.bring(part, 0.25);
	}
	/** The text as it was before, once it is clear that no other part is written in. */
	returnToText(): void {
		setTimeout(() => {
			const { page, textTop } = this;
			if (textTop === undefined || page.writing) {
				return;
			}
			this.textTop = undefined;
			page.setFlowing(true);
			page.viewport.scrollTo(textTop);
			if (this.isEditing) {
				page.main.focus();
			}
		});
	}
	/** Takes the word that an input method still holds as written; else it would not be saved, and undo would take back what was before it. */
	async endWord(): Promise<void> {
		const { tracking, view } = this.page;
		if (tracking.isComposing) {
			view.dom.blur();
			if (this.isEditing) {
				view.focus();
			}
			await new Promise(done => setTimeout(done, HANDS_OVER_MS));
		}
	}
	/** Enter from the screen's keyboard: Chromium splits the paragraph itself, and puts a space before what it has not laid out yet. On an iPhone ProseMirror sees to it. */
	private splitOurselves(event: InputEvent): void {
		if (event.inputType === 'insertParagraph' && event.cancelable && /Android/.test(navigator.userAgent)) {
			event.preventDefault();
			const { view } = this.page;
			const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter' });
			view.someProp('handleKeyDown', handle => handle(view, enter));
		}
	}
	/** A tap where there is something to see: a note, a comment. */
	private tap(event: MouseEvent): void {
		const target = event.target as HTMLElement;
		const note = target.closest<HTMLElement>('.ProseMirror .bit.mark')?.dataset.note;
		if (note) {
			this.showNote(note);
		} else if (!this.isEditing && target.closest('.said') && !target.closest('a.link')) {
			const place = this.page.main.posAtCoords({ left: event.clientX, top: event.clientY });
			if (place) {
				this.page.toggleSide('review');
				this.page.showRange(place.pos, place.pos);
			}
		}
	}
	/** A footnote or an endnote, without going to where it stands. */
	private showNote(key: string): void {
		const { page } = this;
		const note = partOf(page.main.state.doc, key);
		if (!note) {
			return;
		}
		const [kind, id] = key.split(':') as ['footnote' | 'endnote', string];
		const paper = el('div', { class: `paper ${page.paper.classList.contains('white') ? 'white' : ''}` });
		paper.append(page.brush.still(note.node.content.content as Node[]));
		page.fillStill(paper);
		const close = panel(
			this.strip,
			() => {},
			`${t(`document.${kind}`)} ${page.notes.get(key) ?? ''}`,
			paper,
			buttonLine(
				this.isEditing &&
					formButton(
						t('document.write'),
						() => {
							close();
							page.writeNote(kind, id);
						},
						true,
					),
				formButton(t('ui.close'), () => close()),
			),
		);
	}

	// --- how large ---
	/** How wide the text is without pages. */
	measure(): void {
		const { brush, isFlowing, paper, scroller, zoom } = this.page;
		const most = parseFloat(getComputedStyle(paper).maxWidth) || Infinity;
		brush.narrow = isFlowing ? (Math.min(most, scroller.clientWidth / zoom) * zoom - 2 * SIDE) / zoom : 0;
	}
	/** Between a page as wide as the screen and one as large as on paper; text without pages goes back to its own size. */
	changeSize(at?: Point): void {
		const { page } = this;
		const { left, top, width, height } = page.scroller.getBoundingClientRect();
		const { viewport } = page;
		const isSmall = page.isFlowing || viewport.isFitted();
		this.zooming.glide(isSmall ? 1 : viewport.fit(), at ?? { x: left + width / 2, y: top + height / 3 });
	}
	/** The keyboard came up or went, or the phone was turned. */
	private resized(): void {
		const { page } = this;
		const { view, viewport } = page;
		if (innerWidth !== this.width) {
			this.width = innerWidth;
			this.measure();
			if (page.isFlowing) {
				viewport.scrollTo(this.topBlock);
			}
		} else if (innerHeight < this.height && this.isEditing && view.hasFocus()) {
			/* once what the smaller window shows has been drawn */
			requestAnimationFrame(() => requestAnimationFrame(() => view.isDestroyed || view.dispatch(view.state.tr.scrollIntoView())));
		}
		this.height = innerHeight;
		this.placeHands();
	}
	scrolled(): void {
		if (!this.isEditing) {
			this.page.foot.showPlace();
		}
	}
	/** What is at the top of the window, for when the phone is turned. */
	keepTop(pos: number): void {
		this.topBlock = pos;
	}
	placeHands(): void {
		this.cellHands.placeSoon();
	}

	// --- what is selected ---
	/** After the caret or the text have changed. */
	show(): void {
		this.placeHands();
		const { page } = this;
		if (!this.foot) {
			return;
		}
		/* the file hears of a word when the keyboard lets go of it, and of the rest after a short pause */
		showWriting(page.sync.hasUnsent);
		const items = this.items();
		const isShown = this.isEditing || !page.view.state.selection.empty;
		if (this.strip.hidden === isShown) {
			this.strip.hidden = !isShown;
			this.foot.hidden = isShown;
		}
		const key = isShown ? JSON.stringify([this.isEditing, items]) : '';
		if (key === this.stripKey) {
			return;
		}
		this.stripKey = key;
		this.strip.replaceChildren(
			...items.map(item => {
				const button = tool(item.icon ?? '', item.text, () => item.act(), this.isEditing && item.icon ? {} : { text: item.text });
				button.disabled = !!item.off;
				return button;
			}),
		);
	}
	private items(): Exclude<Item, '-'>[] {
		const { page, strip } = this;
		const items: (Item | false)[] = [];
		const [cut, copy, paste] = clipboardItems(page);
		const comment = { text: t('document.newComment'), icon: 'comment', off: !!page.writing, act: () => page.comment() };
		const menuOf = (text: string, iconName: string, itemsNow: () => Item[]) => ({
			text,
			icon: iconName,
			act: () => void menu(itemsNow(), strip, () => page.view.focus()),
		});
		if (this.isEditing) {
			items.push(
				cut,
				copy,
				paste,
				!!page.format.picked && { text: t('document.brush'), icon: 'brush', act: () => page.format.applyPicked() },
				comment,
				!!linkAt(page) && { text: t('document.openLink'), icon: 'link', act: () => menuHere(page, strip) },
				isInTable(page.view.state) && menuOf(t('document.table'), 'table', () => tableItems(page)),
				!!selectedThing(page) && menuOf(t('document.picture'), 'picture', () => pictureItems(page)),
				{ text: t('document.more'), icon: 'more', act: () => menuHere(page, strip) },
			);
		} else {
			items.push(copy, !page.isReadonly && comment, ...askItems());
		}
		return items.filter((item): item is Exclude<Item, '-'> => !!item && item !== '-');
	}
}
