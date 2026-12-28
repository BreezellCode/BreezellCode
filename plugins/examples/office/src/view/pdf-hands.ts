import { askInChat, can, command, el, onBack, t, tool } from './kit';
import type { View } from './pdf';
import { Letters } from './pdf-letters';
import { clamp, Detail, dragged, dropDrag, Fit, holdsSomething, isDragging, KINDS_WITH_WIDTH, MARKUP_KINDS, Mode, placeAt, SHAPE_KINDS, Sheet } from './pdf-sheet';
import { widthSelect } from './pdf-card';
import { onPinch, onTwoTaps, Point, pressForMenu, TAP_ROOM } from './touch';

/** Letters are typed no smaller than this on the screen. */
const TYPED_SIZE = 16;
/** What can be missed by a finger and still be meant, on the screen. */
const NEAR = 14;
const NEAR_TICK = 24;
/** Of the part of a large page that is drawn by itself. */
const MOST_PART_PIXELS = 7e6;
const REST_MS = 130;
/** Later than the browser selects a word by itself. */
const WORD_MS = 750;
const WRITES = '.fill:not(.tick):not(select), .typing, .retype';

/** How the pages stand while they are pulled: larger by this, their upper left moved to there in the window. */
interface Pose {
	readonly by: number;
	readonly left: number;
	readonly top: number;
}
/** A frame on a page that is pulled right before something is done with what is in it. */
interface Framed {
	readonly box: HTMLElement;
	readonly mode: 'blot' | 'crop';
	/** Left, top, right, bottom of the page as it is seen. */ edges: number[];
	apply(edges: number[]): void;
}

/** The PDF under fingers: two of them scale the pages, two taps go to a column and back, and what is chosen has its tools at the lower edge, where a thumb is. */
export class Hands {
	private readonly dock = el('div', { class: 'dock', role: 'toolbar', hidden: true });
	/** Fingers, or a glide, scale the pages: nothing is drawn until that is over. */
	isPulling = false;
	private pose: Pose = { by: 1, left: 0, top: 0 };
	private glide?: { play: Animation; end: () => void };
	private isResting = true;
	/** A finger is on the pages. */
	private isTouched = false;
	private rest = 0;
	private framed?: Framed;
	private shownState = '';
	/** What was selected last: a tap on a button may take the selection away first. */
	private range?: Range;
	constructor(private readonly view: View) {}

	listen(): void {
		const { roll, desk, pane } = this.view;
		desk.append(this.dock);
		let base = 1;
		onPinch(roll, {
			begin: () => {
				this.settle();
				dropDrag();
				if (!this.view.model.leaves.length) {
					return false;
				}
				base = this.view.scale;
				this.lift();
				return true;
			},
			move: (by, from, at) => {
				const { least, most } = this.limits();
				this.take(this.poseAt(clamp(base * by, least, most) / base, from, at));
			},
			end: () => {
				/* close to the width of the screen means the width of the screen */
				const fitting = this.view.fitScale('auto');
				const scale = base * this.pose.by;
				this.put(Math.abs(scale / fitting - 1) < 0.05 ? 'auto' : scale);
			},
		});
		/* two quick taps into a field are for the field, and on a chosen mark for the mark */
		onTwoTaps(roll, (at, target) => this.twoTaps(at, target as HTMLElement), target => !target.closest('input, textarea, select, .hold'));
		/* a finger on a mark takes the mark along, and one on the text selects a word */
		pressForMenu(
			roll,
			target => !this.view.marks.mode && !isDragging() && !this.isOnText(target) && !target.closest('input, textarea, select, .pull'),
		);
		this.listenForWords();
		roll.addEventListener('scroll', () => this.waitForRest(), { passive: true });
		pane.addEventListener('focusin', event => {
			if ((event.target as HTMLElement).matches(WRITES)) {
				this.goNear(event.target as HTMLElement);
			}
		});
		document.addEventListener('selectionchange', () => this.onSelection());
		onBack(() => this.back());
	}
	isOnText(target: EventTarget | null): boolean {
		return !!(target as HTMLElement).closest?.('.textLayer > :not(.end)');
	}

	// --- scaling ---
	/** From the whole page, or the width of the screen, to eight times its size. */
	private limits(): { least: number; most: number } {
		return { least: Math.min(this.view.fitScale('auto'), this.view.fitScale('page')), most: 8 };
	}
	/** The pages are scaled as a whole, as a picture, until they are put down. */
	private lift(): void {
		const { roll, pane } = this.view;
		this.isPulling = true;
		/* what can be scrolled stays as large as it is, or the browser scrolls when the pages get smaller */
		roll.style.setProperty('--wide', `${pane.clientWidth}px`);
		roll.style.setProperty('--high', `${pane.clientHeight}px`);
		roll.classList.add('pulled');
		this.pose = { by: 1, left: -roll.scrollLeft, top: -roll.scrollTop };
	}
	/** What lies under `from` when the pages are as they were lies under `at`; no farther than they can be scrolled. */
	private poseAt(by: number, from: Point, at: Point): Pose {
		const { roll, pane, widest } = this.view;
		const { left, top } = roll.getBoundingClientRect();
		const beside = (pane.clientWidth - widest) / 2;
		const [width, height] = [widest * by, pane.clientHeight * by];
		const within = (start: number, length: number, room: number) => clamp(start, Math.min(0, room - length), 0);
		const x = at.x - left - (from.x - left + roll.scrollLeft - beside) * by;
		const y = at.y - top - (from.y - top + roll.scrollTop) * by;
		return {
			by,
			left: (width <= roll.clientWidth ? (roll.clientWidth - width) / 2 : within(x, width, roll.clientWidth)) - beside * by,
			top: within(y, height, roll.clientHeight),
		};
	}
	private transformOf({ by, left, top }: Pose): string {
		const { roll } = this.view;
		return `translate(${left + roll.scrollLeft}px, ${top + roll.scrollTop}px) scale(${by})`;
	}
	private take(pose: Pose): void {
		const { pane, roll } = this.view;
		this.pose = pose;
		pane.style.transform = this.transformOf(pose);
		if (pose.by < 1) {
			/* pages come into sight that were too far away before */
			this.view.place({ top: -pose.top / pose.by, height: roll.clientHeight / pose.by });
		}
	}
	/** The pages get the size that they were pulled to, and are drawn sharp in it. */
	private put(to: number | Fit): void {
		const { view, pose } = this;
		const { roll, pane } = view;
		const beside = (pane.clientWidth - view.widest) / 2;
		/* it may be a little larger or smaller than it was pulled */
		const rest = (typeof to === 'number' ? to : view.fitScale(to)) / (view.scale * pose.by);
		pane.style.transform = '';
		roll.classList.remove('pulled');
		this.isPulling = false;
		this.isResting = true;
		view.sizeTo(to, -(pose.left + beside * pose.by) * rest, -pose.top * rest);
		if (typeof to === 'string') {
			roll.scrollLeft = this.middle;
		}
		view.finder.glow();
	}
	/** Ends a glide where it goes to. */
	settle(): void {
		this.glide?.end();
	}
	private glideTo(to: number | Fit, from: Point, at: Point): void {
		this.settle();
		const scale = typeof to === 'number' ? clamp(to, 0.1, 8) : this.view.fitScale(to);
		this.lift();
		const { pane } = this.view;
		const start = this.transformOf(this.pose);
		this.pose = this.poseAt(scale / this.view.scale, from, at);
		if (this.pose.by < 1) {
			this.view.place({ top: -this.pose.top / this.pose.by, height: this.view.roll.clientHeight / this.pose.by });
		}
		const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches;
		const play = pane.animate([{ transform: start }, { transform: this.transformOf(this.pose) }], {
			duration: isStill ? 0 : 230,
			easing: 'cubic-bezier(.3, 0, .1, 1)',
			fill: 'forwards',
		});
		const end = () => {
			if (this.glide?.play === play) {
				this.glide = undefined;
				play.cancel();
				this.put(to);
			}
		};
		this.glide = { play, end };
		play.onfinish = end;
	}
	/** To a size, around the middle of the window. */
	zoom(to: number | Fit): void {
		const { left, top, width, height } = this.view.roll.getBoundingClientRect();
		const middle = { x: left + width / 2, y: to === 'page' ? top : top + height / 2 };
		this.glideTo(to, middle, middle);
	}
	/** Into the column under the finger, and out again. */
	private twoTaps(at: Point, target: HTMLElement): void {
		const { view } = this;
		const box = target.closest('.page');
		if (view.marks.mode || !box || target.closest('.hold, .grip, .pull')) {
			return;
		}
		const whole = view.fitScale('auto');
		if (view.scale > whole * 1.15) {
			this.glideTo('auto', at, at);
			return;
		}
		const { left, width } = view.roll.getBoundingClientRect();
		const sheet = [...view.sheets.values()].find(one => one.box === box);
		const column = sheet?.textDivs && new Letters(sheet).column(at.x, at.y);
		if (!column) {
			this.glideTo(view.scale * 2.5, at, at);
			return;
		}
		const room = 14;
		const by = clamp((width - 2 * room) / (column.right - column.left), 1.6, 3.5);
		const isWhole = (column.right - column.left) * by <= width - room;
		/* a column that fits stands in the middle; of a wider one the place under the finger is seen */
		this.glideTo(
			view.scale * by,
			{ x: isWhole ? (column.left + column.right) / 2 : at.x, y: at.y },
			{ x: isWhole ? left + width / 2 : at.x, y: at.y },
		);
	}

	// --- where the pages come to rest ---
	private get middle(): number {
		const { pane, roll } = this.view;
		return (pane.clientWidth - roll.clientWidth) / 2;
	}
	/** The page that one looks at lies in the middle of the screen when it fits, also where others are wider. */
	private centre(): void {
		const { roll, sheets } = this.view;
		if (this.isTouched || this.isPulling || Math.abs(this.middle - roll.scrollLeft) <= 1) {
			return;
		}
		const window = roll.getBoundingClientRect();
		const y = (window.top + window.bottom) / 2;
		const isWide = [...sheets.values()].some(({ box }) => {
			const { top, bottom, width } = box.getBoundingClientRect();
			return bottom > y && top < y && width > window.width + 2;
		});
		if (!isWide) {
			roll.scrollTo({ left: this.middle, behavior: 'smooth' });
		}
	}
	private waitForRest(): void {
		this.isResting = false;
		clearTimeout(this.rest);
		this.rest = window.setTimeout(() => {
			this.isResting = true;
			this.centre();
			this.view.pump();
		}, REST_MS);
	}

	// --- the part of a large page that is looked at ---
	/** A page that is too large to be drawn sharp as a whole: what is seen of it, with some room around. */
	partToDraw(): { sheet: Sheet; box: Detail['box']; scale: number } | undefined {
		const { view } = this;
		const wanted = view.scale * (devicePixelRatio || 1);
		if (!this.isResting) {
			return undefined;
		}
		const window = view.roll.getBoundingClientRect();
		for (const sheet of view.sheets.values()) {
			if (!sheet.view || !sheet.canvas) {
				continue;
			}
			if (sheet.drawn > wanted * 0.85) {
				sheet.dropDetail();
				continue;
			}
			const page = sheet.box.getBoundingClientRect();
			const within = (room: number): number[] => [
				clamp((window.left - page.left - room * window.width) / view.scale, 0, sheet.view!.width),
				clamp((window.top - page.top - room * window.height) / view.scale, 0, sheet.view!.height),
				clamp((window.right - page.left + room * window.width) / view.scale, 0, sheet.view!.width),
				clamp((window.bottom - page.top + room * window.height) / view.scale, 0, sheet.view!.height),
			];
			const seen = within(0);
			if (seen[2] - seen[0] < 1 || seen[3] - seen[1] < 1) {
				continue;
			}
			const { detail } = sheet;
			if (
				detail?.page === sheet.page &&
				Math.abs(detail!.scale / wanted - 1) < 0.02 &&
				seen.every((edge, index) => (index < 2 ? detail!.box[index] <= edge + 1 : detail!.box[index] >= edge - 1))
			) {
				continue;
			}
			const box = within(0.25);
			const pixels = (box[2] - box[0]) * (box[3] - box[1]) * wanted ** 2;
			return { sheet, box: pixels > MOST_PART_PIXELS ? seen : box, scale: wanted };
		}
		return undefined;
	}

	// --- typing on the pages ---
	/** Scales the pages until what is typed can be read, and brings the field to the left and up, out of the keyboard's way. */
	private goNear(field: HTMLElement): void {
		const { view } = this;
		const letters = parseFloat(getComputedStyle(field).fontSize);
		if (!letters || this.isPulling) {
			return;
		}
		const by = Math.min(TYPED_SIZE / letters, 4 / view.scale);
		const box = field.getBoundingClientRect();
		const window = view.roll.getBoundingClientRect();
		if (by < 1.04) {
			this.showTyped();
			return;
		}
		const room = 14;
		const isWhole = box.width * by <= window.width - 2 * room;
		/* what a field is for is written before it, and that is to be read, too */
		const before = field.matches('.fill') ? Math.min((box.left - window.left) * by, window.width * 0.3) : 0;
		this.glideTo(
			view.scale * by,
			{ x: isWhole ? (box.left + box.right) / 2 : box.left, y: box.top },
			{ x: isWhole ? window.left + window.width / 2 : window.left + Math.max(room, before), y: window.top + Math.min(window.height * 0.25, 120) },
		);
	}
	/** What is typed in stays in sight when the keyboard takes its room. */
	showTyped(): void {
		const field = document.activeElement;
		const { roll } = this.view;
		if (!field?.matches(WRITES) || !roll.contains(field)) {
			return;
		}
		const box = field.getBoundingClientRect();
		const window = roll.getBoundingClientRect();
		const bottom = window.bottom - 12 - (this.view.desk.querySelector('.partbar') ?? this.dock).clientHeight;
		if (box.top < window.top + 12 || box.height > bottom - window.top - 24) {
			roll.scrollTop += box.top - window.top - 12;
		} else if (box.bottom > bottom) {
			roll.scrollTop += box.bottom - bottom;
		}
	}
	/** How far beside a mark a finger still means it, in points of the page. */
	get reach(): number {
		return (NEAR / this.view.scale) * 0.75;
	}
	/** A tap beside a small box or field of a form is for it. */
	fieldNear(sheet: Sheet, { clientX: x, clientY: y }: MouseEvent): boolean {
		let best: HTMLElement | undefined;
		let least = Infinity;
		for (const field of sheet.over.querySelectorAll<HTMLInputElement>('.fill:not(:disabled)')) {
			const { left, top, right, bottom } = field.getBoundingClientRect();
			const far = Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));
			if (far < least && far < (field.matches('.tick') ? NEAR_TICK : NEAR)) {
				[best, least] = [field, far];
			}
		}
		if (best?.matches('.tick')) {
			best.click();
		} else {
			best?.focus({ preventScroll: true });
		}
		return !!best;
	}

	// --- selecting text ---
	/**
	 * The browser selects the word under a finger that stays, and has handles for it. Where it does not,
	 * the word is selected here, and a finger that goes on takes more of the text.
	 */
	private listenForWords(): void {
		const { roll } = this.view;
		let pressed: { at: Point; timer: number } | undefined;
		let taking: { letters: Letters; from: ReturnType<Letters['word']> } | undefined;
		const forget = () => {
			clearTimeout(pressed?.timer);
			pressed = taking = undefined;
		};
		const select = (range: Range) => {
			const selection = getSelection()!;
			selection.removeAllRanges();
			selection.addRange(range);
		};
		roll.addEventListener(
			'touchstart',
			event => {
				forget();
				this.isTouched = true;
				const target = event.target as HTMLElement;
				if (event.touches.length !== 1 || this.view.marks.mode || !this.isOnText(target)) {
					return;
				}
				const at = { x: event.touches[0].clientX, y: event.touches[0].clientY };
				pressed = {
					at,
					timer: window.setTimeout(() => {
						const sheet = [...this.view.sheets.values()].find(one => one.box.contains(target));
						if (!sheet || holdsSomething() || !getSelection()?.isCollapsed) {
							return;
						}
						const letters = new Letters(sheet);
						const letter = letters.at(at.x, at.y);
						if (letter) {
							const from = letters.word(letter);
							select(letters.between(from, from));
							taking = { letters, from };
						}
					}, WORD_MS),
				};
			},
			{ passive: true },
		);
		roll.addEventListener(
			'touchmove',
			event => {
				if (holdsSomething()) {
					event.preventDefault();
					return;
				}
				const { clientX: x, clientY: y } = event.touches[0];
				if (taking) {
					event.preventDefault();
					select(taking.letters.between(taking.from, taking.letters.at(x, y)!));
				} else if (pressed && Math.hypot(x - pressed.at.x, y - pressed.at.y) > TAP_ROOM) {
					forget();
				}
			},
			{ passive: false },
		);
		roll.addEventListener('touchend', event => {
			if (taking) {
				/* a click would take the selection away */
				event.preventDefault();
			}
			this.isTouched = !!event.touches.length;
			if (this.isResting) {
				this.centre();
			}
			forget();
		});
		roll.addEventListener('touchcancel', () => {
			this.isTouched = false;
			forget();
		});
	}
	private onSelection(): void {
		const selection = getSelection();
		const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
		if (range && this.view.pane.contains(range.commonAncestorContainer)) {
			this.keepWithin(range);
			this.range = range.cloneRange();
			this.refresh();
		} else {
			/* not yet: the button that was tapped needs it */
			setTimeout(() => this.refresh(), 60);
		}
	}
	private lastRange?: Range;
	/** Between the lines a handle would take everything up to the end of the page: the end of the page is put behind the letters that the handle is at. */
	private keepWithin(range: Range): void {
		const last = this.lastRange;
		const isStart =
			!!last &&
			(range.compareBoundaryPoints(Range.END_TO_END, last) === 0 || range.compareBoundaryPoints(Range.START_TO_END, last) === 0);
		this.lastRange = range.cloneRange();
		const node = isStart ? range.startContainer : range.endContainer;
		const piece = (node instanceof Text ? node.parentElement : (node as HTMLElement))?.closest('.textLayer > :not(.end)');
		const layer = piece?.parentElement;
		const end = layer?.querySelector('.end');
		if (!piece || !end || (!isStart && !range.endOffset)) {
			return;
		}
		layer!.classList.add('picking');
		if (isStart ? piece.previousSibling !== end : piece.nextSibling !== end) {
			layer!.insertBefore(end, isStart ? piece : piece.nextSibling);
		}
	}
	private withSelection(act: () => void): () => void {
		return () => {
			const selection = getSelection()!;
			if (selection.isCollapsed && this.range) {
				selection.removeAllRanges();
				selection.addRange(this.range);
			}
			act();
			this.unselect();
		};
	}
	private unselect(): void {
		getSelection()?.removeAllRanges();
		this.range = this.lastRange = undefined;
		this.view.pane.querySelectorAll('.picking').forEach(layer => layer.classList.remove('picking'));
	}

	// --- a frame that is pulled right before it counts ---
	/** `edges`: left, top, right, bottom of the page as it is seen. */
	adjust(sheet: Sheet, box: HTMLElement, mode: 'blot' | 'crop', edges: number[], apply: (edges: number[]) => void): void {
		this.framed?.box.remove();
		const framed: Framed = { box, mode, edges, apply };
		this.framed = framed;
		const { view } = this;
		const { width, height } = sheet.view!;
		const show = () => placeAt(box, [framed.edges[0], framed.edges[1], framed.edges[2] - framed.edges[0], framed.edges[3] - framed.edges[1]]);
		/** `sides`: which of the edges go along with the finger. */
		const pullBy = (sides: number[]) => (down: PointerEvent) => {
			down.preventDefault();
			down.stopPropagation();
			const from = sheet.point(down, view.scale);
			const before = framed.edges;
			const goTo = (event: PointerEvent) => {
				const point = sheet.point(event, view.scale);
				const way = [point.vx - from.vx, point.vy - from.vy];
				const next = [...before];
				if (sides.length === 4) {
					const x = clamp(way[0], -before[0], width - before[2]);
					const y = clamp(way[1], -before[1], height - before[3]);
					framed.edges = before.map((edge, index) => edge + (index % 2 ? y : x));
				} else {
					const least = 12;
					for (const side of sides) {
						const other = before[(side + 2) % 4];
						const edge = before[side] + way[side % 2];
						next[side] = side < 2 ? clamp(edge, 0, other - least) : clamp(edge, other + least, side % 2 ? height : width);
					}
					framed.edges = next;
				}
				show();
			};
			dragged(down, goTo, () => {}, {
				dropped: () => {
					framed.edges = before;
					show();
				},
			});
		};
		box.classList.add('set');
		box.replaceChildren(
			...[
				[0, 1],
				[2, 1],
				[2, 3],
				[0, 3],
			].map((sides, index) => {
				const grip = el('div', { class: 'grip', 'data-name': `grip ${index}` });
				grip.style.left = sides[0] ? '100%' : '0';
				grip.style.top = sides[1] === 3 ? '100%' : '0';
				grip.addEventListener('pointerdown', pullBy(sides));
				return grip;
			}),
		);
		box.addEventListener('pointerdown', pullBy([0, 1, 2, 3]));
		if (!box.isConnected) {
			sheet.over.append(box);
		}
		show();
		this.refresh();
	}
	/** Takes the frame away; what was asked about it is over. */
	unframe(): void {
		this.framed?.box.remove();
		this.framed = undefined;
		this.refresh();
	}

	// --- the tools at the lower edge ---
	/** What the page is in the middle of, with a word for each state, or nothing. */
	private state(): [name: string, tools: () => (HTMLElement | false | undefined)[]] | undefined {
		const { marks, sheets } = this.view;
		const { mode } = marks;
		const done = (act: () => void) => tool('check', t('ui.ok'), act, { class: 'done' });
		if (this.framed) {
			const { framed } = this;
			return [
				'frame',
				() => [
					el('span', { class: 'hint' }, t('pdf.finger.frame')),
					tool('close', t('ui.cancel'), () => {
						this.unframe();
						marks.setMode(undefined);
					}),
					el('button', { class: 'do', onclick: () => framed.apply(framed.edges) }, t(framed.mode === 'blot' ? 'pdf.blot' : 'pdf.crop')),
				],
			];
		}
		if (marks.typing) {
			return ['typing', () => [el('span', { class: 'hint' }, t('pdf.text')), done(() => marks.commit())]];
		}
		if (mode) {
			return [`mode ${mode} ${marks.penWidth}`, () => this.modeTools(mode, done(() => marks.setMode(undefined)))];
		}
		const picked = marks.pickedTools();
		if (picked.length) {
			return [`mark ${marks.picked}`, () => picked];
		}
		const selection = getSelection();
		if (selection && !selection.isCollapsed && [...sheets.values()].some(sheet => sheet.box.contains(selection.anchorNode))) {
			return ['text', () => this.textTools()];
		}
		return undefined;
	}
	private modeTools(mode: Mode & string, done: HTMLElement): (HTMLElement | false | undefined)[] {
		const { marks, tools } = this.view;
		const hasWidth = KINDS_WITH_WIDTH.includes(mode);
		const hint = MARKUP_KINDS.includes(mode)
			? 'mark'
			: SHAPE_KINDS.includes(mode)
				? 'shape'
				: ['ink', 'edit', 'blot', 'crop'].includes(mode)
					? mode
					: 'put';
		return [
			el('span', { class: 'hint' }, t(`pdf.finger.${hint}`)),
			!!marks.colorOfKind[mode] && tools.get('color'),
			hasWidth &&
				widthSelect(marks.penWidth, width => {
					marks.penWidth = width;
					this.view.keep();
				}),
			(mode === 'ink' || MARKUP_KINDS.includes(mode)) &&
				tool('undo', t('ui.undo'), () => void this.view.flush().then(() => command('undo'))),
			done,
		];
	}
	private textTools(): (HTMLElement | false | undefined)[] {
		const { view } = this;
		const { marks } = view;
		const mark = (kind: 'highlight' | 'underline' | 'strike', iconName: string) =>
			tool(iconName, t(`pdf.${kind}`), this.withSelection(() => marks.markText(kind)));
		return [
			view.can('copy') && tool('copy', t('ui.copy'), this.withSelection(() => view.copy())),
			...(view.can('note')
				? [
						mark('highlight', 'marker'),
						mark('underline', 'underline'),
						mark('strike', 'strike'),
						tool('note', t('pdf.note'), this.withSelection(() => marks.noteText())),
					]
				: []),
			view.can('change') && tool('blot', t('pdf.blot'), this.withSelection(() => void view.toolbox.blotText())),
			can.ask && tool('chat', t('ui.askInChat'), this.withSelection(askInChat)),
			tool('close', t('ui.close'), () => this.unselect()),
		];
	}
	/** Shows the tools for what is going on. */
	refresh(): void {
		if (this.framed && !this.framed.box.isConnected) {
			this.framed = undefined;
		}
		const state = this.state();
		const { dock } = this;
		const { desk } = this.view;
		desk.classList.toggle('framed', !!this.framed);
		const name = state?.[0] ?? '';
		if (name === this.shownState) {
			return;
		}
		this.shownState = name;
		dock.hidden = !state;
		desk.classList.toggle('docked', !!state);
		dock.replaceChildren(...(state?.[1]() ?? []).filter((one): one is HTMLElement => !!one));
	}
	/** The way back leaves what the page is in the middle of. */
	private back(): boolean {
		const { marks, editor, finder, side } = this.view;
		if (this.framed) {
			this.unframe();
			marks.setMode(undefined);
		} else if (marks.typing) {
			marks.commit();
		} else if (editor.leave()) {
			/* one step back is enough */
		} else if (marks.mode) {
			marks.setMode(undefined);
		} else if (marks.picked) {
			marks.pick('');
		} else if (!getSelection()?.isCollapsed) {
			this.unselect();
		} else if (!side.box.hidden) {
			side.back();
		} else if (finder.bars.isConnected && !finder.bars.hidden) {
			finder.close();
		} else {
			return false;
		}
		return true;
	}
}
