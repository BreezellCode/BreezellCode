import type { EditorView } from 'prosemirror-view';
import type { Line } from '../word/paginate';

/** A line of a paragraph as it is drawn, from the paragraph's first line's top. */
export interface DrawnLine extends Line {
	top: number;
	mid: number;
	right: number;
	size: number;
	/** What it begins with, and where that is on the screen now. */ dom: Node;
	y: number;
}
/** Things beside or over the text, which make no line. */
const OUTSIDE = ['beside', 'over', 'under', 'ProseMirror-separator'];

/** The lines of a paragraph as they are drawn; room left for a page break is taken out. `inset` is what lies above the first one in it. */
export const linesOf = (para: HTMLElement, inset: number, zoom: number): DrawnLine[] => new LineReader(para, inset, zoom).lines;

class LineReader {
	readonly lines: DrawnLine[] = [];
	private readonly origin: number;
	private readonly range = document.createRange();
	/** How far down page breaks have moved what comes now. */ private shift = 0;
	/** How far it was moved aside, into another column. */ private aside = [0, 0];
	private readonly lineHeights = new Map<Element, number>();
	constructor(
		para: HTMLElement,
		inset: number,
		private readonly zoom: number,
	) {
		this.origin = para.getBoundingClientRect().top / zoom + inset;
		this.visit(para);
	}
	private lineHeightOf(element: Element): number {
		let height = this.lineHeights.get(element);
		if (height === undefined) {
			height = parseFloat(getComputedStyle(element).lineHeight) || 0;
			this.lineHeights.set(element, height);
		}
		return height;
	}
	/** Adds a piece of text or a thing to the line it is in, or begins a new one with it. */
	private add(rect: DOMRect, lineHeight: number | undefined, dom: Node): DrawnLine | undefined {
		const { lines, zoom, origin, shift, aside } = this;
		if (!rect.width && !rect.height) {
			return lines[lines.length - 1];
		}
		const top = rect.top / zoom - origin - shift - aside[1];
		const bottom = rect.bottom / zoom - origin - shift - aside[1];
		const mid = (top + bottom) / 2;
		const size = bottom - top;
		const end = lineHeight ? mid + lineHeight / 2 : bottom;
		const left = rect.left / zoom - aside[0];
		const right = rect.right / zoom - aside[0];
		let line = lines[lines.length - 1];
		if (
			!line ||
			(mid > line.mid &&
				((left < line.right - 0.5 && mid - line.mid > 0.3 * line.size) || mid - line.mid > 0.8 * Math.max(line.size, size)))
		) {
			line = {
				top: line?.end ?? 0,
				end,
				mid,
				right,
				size,
				dom,
				y: (rect.top + rect.bottom) / 2,
			};
			lines.push(line);
		} else {
			line.end = Math.max(line.end, end);
			line.right = right;
			if (size > line.size) {
				line.size = size;
				line.mid = mid;
			}
		}
		return line;
	}
	private visit(element: Element): void {
		for (let child = element.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === 3) {
				this.range.selectNodeContents(child);
				const lineHeight = this.lineHeightOf(element);
				for (const rect of this.range.getClientRects()) {
					this.add(rect, lineHeight, child);
				}
			} else if (child instanceof Element) {
				this.visitElement(child, element);
			}
		}
	}
	private visitElement(element: Element, parent: Element): void {
		const classes = element.classList;
		if (classes.contains('aside')) {
			const style = (element as HTMLElement).style;
			this.aside = [parseFloat(style.left), parseFloat(style.top)];
			this.visit(element);
			this.aside = [0, 0];
		} else if (classes.contains('fold')) {
			if (element.getClientRects().length) {
				this.shift += (element as HTMLElement & { high: number }).high;
			}
		} else if (OUTSIDE.some(name => classes.contains(name))) {
			return;
		} else if (classes.contains('break')) {
			const line = this.add(element.getBoundingClientRect(), this.lineHeightOf(parent), element);
			if (line && classes.contains('turn')) {
				line.cut = classes.contains('column') ? 'column' : 'page';
			}
		} else if (classes.contains('mark')) {
			const line = this.add(element.getBoundingClientRect(), undefined, element);
			const id = (element as HTMLElement).dataset.note ?? '';
			if (line && id.startsWith('footnote:')) {
				(line.notes ??= []).push(id.slice(9));
			}
		} else if (element.tagName === 'BR' || classes.contains('point')) {
			this.add(element.getBoundingClientRect(), this.lineHeightOf(parent), element);
		} else if (classes.contains('pic') || classes.contains('bit') || element.tagName === 'RUBY') {
			this.add(element.getBoundingClientRect(), undefined, element);
		} else {
			this.visit(element);
		}
	}
}

/** The place in the document where a drawn line begins. */
export function startOf(line: DrawnLine, view: EditorView): number {
	if (line.dom.nodeType !== 3) {
		const parent = line.dom.parentNode!;
		return view.posAtDOM(parent, [...parent.childNodes].indexOf(line.dom as ChildNode));
	}
	const textNode = line.dom as Text;
	const range = document.createRange();
	let low = 0;
	let high = textNode.length - 1;
	while (low < high) {
		const middle = (low + high) >> 1;
		range.setStart(textNode, middle);
		range.setEnd(textNode, middle + 1);
		const rects = range.getClientRects();
		const rect = rects[rects.length - 1];
		if (rect && (rect.top + rect.bottom) / 2 >= line.y - rect.height * 0.3) {
			high = middle;
		} else {
			low = middle + 1;
		}
	}
	return view.posAtDOM(textNode, low);
}
