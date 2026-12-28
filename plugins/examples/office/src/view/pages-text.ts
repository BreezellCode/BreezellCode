import type { EditorView } from 'prosemirror-view';
import type { Leaf } from './pages-blocks';

/** Lengths as the browser keeps them, or many pages would add up to a visible error: margins cut off, the rest rounded. */
export const snap = (value: number): number => Math.round(value * 64) / 64;
export const truncate = (value: number): number => Math.trunc(value * 64 + (value < 0 ? -0.01 : 0.01)) / 64;
/** The rows of a drawn table, without the room that was put between them. */
export const drawnRowsIn = (block: Element): HTMLTableRowElement[] =>
	[...block.querySelector('table')!.tBodies[0].rows].filter(row => !row.classList.contains('gap'));

type Styles = Record<string, string>;
/** The blocks of the text as the editor has drawn them, and what the pages have changed on them: their place and height. */
export class DrawnText {
	/** What a block was given, as JSON. */ private readonly given = new WeakMap<HTMLElement, string>();
	constructor(private readonly host: { main: EditorView }) {}
	element(leaf: Leaf): HTMLElement {
		return this.boxOf(leaf.box).children[leaf.index] as HTMLElement;
	}
	private boxOf(wrapper: Leaf['box']): Element {
		return wrapper.up ? this.boxOf(wrapper.up).children[wrapper.index] : this.host.main.dom;
	}
	/** Lets the page be changed without the editor taking it for typing. */
	quiet(change: () => void): void {
		const domObserver = (
			this.host.main as unknown as {
				domObserver: { stop(): void; start(): void };
			}
		).domObserver;
		domObserver.stop();
		try {
			change();
		} finally {
			domObserver.start();
		}
	}
	/** The browser lays out what is far from the window only when it is told to: 'visible' for that, '' when it is done. */
	setVisibility(elements: HTMLElement[], value: 'visible' | ''): void {
		this.quiet(() =>
			elements.forEach(element => {
				element.style.contentVisibility = value;
			}),
		);
	}
	has(element: HTMLElement, styles: Styles): boolean {
		return this.given.get(element) === JSON.stringify(styles);
	}
	/** Gives blocks these styles, in place of those they were given before. */
	give(changes: [HTMLElement, Styles][]): void {
		this.quiet(() => {
			for (const [element, styles] of changes) {
				const before = this.given.get(element);
				if (before) {
					for (const property of Object.keys(JSON.parse(before) as object)) {
						if (!(property in styles)) {
							element.style.removeProperty(property);
						}
					}
				}
				for (const [property, value] of Object.entries(styles)) {
					element.style.setProperty(property, value);
				}
				this.given.set(element, JSON.stringify(styles));
			}
		});
	}
	/** Takes away the height a block was given. */
	free(element: HTMLElement): void {
		const before = this.given.get(element);
		element.style.height = element.style.contain = '';
		if (before) {
			const { height: _height, contain: _contain, ...rest } = JSON.parse(before) as Styles;
			this.given.set(element, JSON.stringify(rest));
		}
	}
	/** A paragraph that is being composed grows as it likes; its height is taken again afterwards. */
	freeAround(place: Node): void {
		let element = place instanceof HTMLElement ? place : place.parentElement;
		while (element && element !== this.host.main.dom) {
			if (this.given.has(element)) {
				const block = element;
				this.quiet(() => this.free(block));
			}
			element = element.parentElement;
		}
	}
}
