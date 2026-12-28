import type { Node } from 'prosemirror-model';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { formatNumber, Line, Looks, ParaLook } from '../word/looks';
import { partsOf, Said } from '../word/schema';
import { PT } from './brush';

/** What a paragraph's neighbours change of its look: the space above and below it, in points, and lines that go on. */
export interface ParaSpacing {
	before: number;
	after: number;
	/** The box goes on from the one above, or into the one below. */ up?: boolean;
	down?: boolean;
}
const lineKey = (line: Line | undefined) => (line ? `${line.style}${line.width}${line.color}` : '');
const frameOf = (look: ParaLook) =>
	look.top || look.bottom || look.leftLine || look.rightLine
		? [look.top, look.bottom, look.leftLine, look.rightLine].map(lineKey).join() + (look.left ?? 0) + (look.right ?? 0)
		: '';
export function spacingOf(look: ParaLook, previous: ParaLook | undefined, next: ParaLook | undefined): ParaSpacing {
	const frame = frameOf(look);
	const up = !!frame && !!previous && frameOf(previous) === frame;
	const down = !!frame && !!next && frameOf(next) === frame;
	const isSameStyle = (other: ParaLook | undefined) => !!look.snug && !!other && other.style === look.style;
	let before = isSameStyle(previous) ? 0 : (look.before ?? 0);
	let after = isSameStyle(next) ? 0 : (look.after ?? 0);
	// space above a box lies outside of it, so the paragraph before it has it
	if (frame && previous && !up) {
		before = 0;
	}
	if (next && !down && frameOf(next)) {
		after += next.snug && next.style === look.style ? 0 : (next.before ?? 0);
	}
	return { before, after, ...(up ? { up } : {}), ...(down ? { down } : {}) };
}
/** The same for a child of a block, asked for only where neighbours can matter. */
export function nearOf(parent: Node, index: number, look: ParaLook, looks: Looks): ParaSpacing | undefined {
	const lookOf = (node: Node | null) => (node?.type.name === 'para' ? looks.para(node.attrs.ppr as string) : undefined);
	const next = lookOf(parent.maybeChild(index + 1));
	return look.snug ||
		look.top ||
		look.bottom ||
		look.leftLine ||
		look.rightLine ||
		(next && (next.top || next.bottom || next.leftLine || next.rightLine))
		? spacingOf(look, lookOf(parent.maybeChild(index - 1)), next)
		: undefined;
}
/** List numbers, note numbers (also put into `notes`), and what neighbours change, as decorations of the paragraphs. */
export function labels(doc: Node, looks: Looks, notes: Map<string, string>): DecorationSet {
	notes.clear();
	const decorations: Decoration[] = [];
	const counters = new Map<string, number[]>();
	const noteCounts = { footnote: 0, endnote: 0 };
	const settledComments = new Set(
		partsOf(doc)
			.filter(
				part => part.kind === 'comment' && ((part.node.attrs.info as Said).done || (part.node.attrs.info as Said).up !== undefined),
			)
			.map(part => part.id),
	);
	const openComments = new Set<string>();
	const label = (parent: Node, start: number) => {
		let pos = start;
		for (let index = 0; index < parent.childCount; index++) {
			const child = parent.child(index);
			const start = pos;
			pos += child.nodeSize;
			if (child.type.name !== 'para') {
				if (!child.isAtom) {
					label(child, start + 1);
				}
				continue;
			}
			const look = looks.para(child.attrs.ppr as string);
			const attributes: Record<string, string> = {};
			const near = nearOf(parent, index, look, looks);
			if (look.num) {
				const label = looks.label(counters, look.num);
				if (label) {
					attributes['data-label'] = label.text;
				}
			}
			if (near) {
				const styles: string[] = [];
				if (near.before !== (look.before ?? 0)) {
					styles.push('--xb:0');
				}
				if (near.after !== (look.after ?? 0)) {
					styles.push(near.after ? `--pa:${near.after - (look.after ?? 0)}pt` : '--xa:0');
				}
				if (styles.length) {
					attributes.style = styles.join(';');
				}
				if (near.up || near.down) {
					attributes.class = [near.up && 'up', near.down && 'down'].filter(Boolean).join(' ');
				}
			}
			if (Object.keys(attributes).length) {
				decorations.push(Decoration.node(start, pos, attributes));
			}
			let commentStart = openComments.size ? start + 1 : -1;
			const markComment = (to: number) => {
				if (commentStart >= 0 && to > commentStart) {
					decorations.push(Decoration.inline(commentStart, to, { class: 'said' }));
				}
			};
			child.forEach((inline, offset, inlineIndex) => {
				if (inline.type.name === 'point') {
					const mark = /^<w:commentRange(Start|End)\b[^>]*?\sw:id="([^"]*)"/.exec(inline.attrs.xml as string);
					if (mark && !settledComments.has(mark[2])) {
						if (mark[1] === 'Start') {
							openComments.add(mark[2]);
							if (commentStart < 0) {
								commentStart = start + 1 + offset;
							}
						} else {
							openComments.delete(mark[2]);
							if (!openComments.size) {
								markComment(start + 1 + offset);
								commentStart = -1;
							}
						}
					}
					return;
				}
				if (inline.type.name !== 'bit') {
					return;
				}
				const kind = inline.attrs.kind as string;
				if (kind === 'footnote' || kind === 'endnote') {
					const number = kind === 'footnote' ? String(++noteCounts.footnote) : formatNumber(++noteCounts.endnote, 'lowerRoman');
					notes.set(`${kind}:${inline.attrs.title}`, number);
					decorations.push(Decoration.node(start + 1 + offset, start + 2 + offset, { 'data-no': number }));
				} else if ((kind === 'page' || kind === 'column') && inlineIndex < child.childCount - 1) {
					decorations.push(Decoration.node(start + 1 + offset, start + 2 + offset, { class: 'turn' }));
				}
			});
			markComment(pos - 1);
		}
	};
	label(doc, 0);
	return decorations.length ? lightSet(DecorationSet.create(doc, decorations)) : DecorationSet.empty;
}
/** The set asks each of its decorations again for every block of the document, in case one goes on into it. None of these does. */
export function lightSet(set: DecorationSet): DecorationSet {
	const inner = set as unknown as { children: (number | DecorationSet)[]; forChild(at: number, n: Node): DecorationSet };
	const { children } = inner;
	inner.forChild = (at, node) => {
		if (node.isLeaf) {
			return DecorationSet.empty;
		}
		let low = 0;
		let high = children.length / 3;
		while (low < high) {
			const middle = (low + high) >> 1;
			if ((children[middle * 3] as number) < at) {
				low = middle + 1;
			} else {
				high = middle;
			}
		}
		return children[low * 3] === at ? (children[low * 3 + 2] as DecorationSet) : DecorationSet.empty;
	};
	return set;
}

/** How wide each tab of a paragraph has to be, worked out from where it is now. `stops` are the paragraph's own, in points. */
export function tabWidths(
	para: HTMLElement,
	tabs: { rect: DOMRect; after: () => DOMRect[] }[],
	look: ParaLook,
	every: number,
	scale: number,
): { width: number; lead?: string }[] {
	const box = para.getBoundingClientRect();
	const style = getComputedStyle(para);
	const left =
		box.left / scale +
		parseFloat(style.paddingLeft) +
		parseFloat(style.borderLeftWidth) -
		(look.left && look.left > 0 ? look.left * PT : 0);
	const lineWidth = box.right / scale - parseFloat(style.paddingRight) - left;
	const stops = [...(look.tabs ?? [])].filter(tab => tab.kind !== 'bar');
	const widths: { width: number; lead?: string }[] = [];
	if ((look.first ?? 0) < 0 && look.left && !stops.some(tab => tab.at === look.left)) {
		stops.push({ at: look.left, kind: 'left' });
		stops.sort((first, second) => first.at - second.at);
	}
	let moved = 0;
	let lastTop = -1e9;
	for (const { rect, after } of tabs) {
		if (Math.abs(rect.top / scale - lastTop) > 4) {
			moved = 0;
		}
		lastTop = rect.top / scale;
		const x = rect.left / scale - left + moved;
		const stop = stops.find(tab => tab.at * PT > x + 0.5);
		const next = stop ? stop.at * PT : (Math.floor((x + 0.5) / (every * PT)) + 1) * every * PT;
		let width = Math.min(next, Math.max(lineWidth, x)) - x;
		if (stop && stop.kind !== 'left' && stop.kind !== 'num') {
			const rects = after();
			const onLineOf = (line: DOMRect) => rects.filter(other => Math.abs(other.bottom - line.bottom) < rect.height);
			const following = onLineOf(rect);
			/* the tab was as wide as the line, so what comes after it went to the next one */ const below =
				following.some(other => other.width) || !rects.length ? [] : onLineOf(rects[rects.length - 1]);
			const textWidth = below.length
				? (Math.max(...below.map(other => other.right)) - Math.min(...below.map(other => other.left))) / scale
				: following.length
					? (Math.max(...following.map(other => other.right)) - rect.right) / scale
					: 0;
			width = Math.max(0, Math.min(next, lineWidth) - x - (stop.kind === 'center' ? textWidth / 2 : textWidth));
		}
		widths.push({ width, lead: stop?.lead && stop.lead !== 'none' ? stop.lead : undefined });
		moved += width - rect.width / scale;
	}
	return widths;
}
/** Sets the tabs of text that is only looked at, once it is in the page. */
export function stillTabs(box: HTMLElement, every: number, scale = 1): void {
	for (const para of box.querySelectorAll<HTMLElement>('p[data-tabs]')) {
		const walker = document.createTreeWalker(para, NodeFilter.SHOW_TEXT);
		const texts: Text[] = [];
		for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
			if (text.data.includes('\t')) {
				texts.push(text);
			}
		}
		for (const text of texts) {
			const pieces = document.createDocumentFragment();
			text.data.split(/(\t)/).forEach(piece => {
				if (piece === '\t') {
					const tab = document.createElement('span');
					tab.className = 'tab';
					pieces.append(tab);
				} else if (piece) {
					pieces.append(piece);
				}
			});
			text.replaceWith(pieces);
		}
		const tabs = [...para.querySelectorAll<HTMLElement>('.tab')];
		const style = getComputedStyle(para);
		const look: ParaLook = {
			tabs: JSON.parse(para.dataset.tabs!) as ParaLook['tabs'],
			left: parseFloat(style.paddingLeft) / PT,
			first: parseFloat(style.textIndent) / PT,
		};
		tabWidths(
			para,
			tabs.map((tab, i) => ({
				rect: tab.getBoundingClientRect(),
				after: () => {
					const range = document.createRange();
					range.setStartAfter(tab);
					if (tabs[i + 1]) {
						range.setEndBefore(tabs[i + 1]);
					} else {
						range.setEnd(para, para.childNodes.length);
					}
					return [...range.getClientRects()];
				},
			})),
			look,
			every,
			scale,
		).forEach((tab, i) => {
			tabs[i].style.width = `${tab.width}px`;
			if (tab.lead) {
				tabs[i].dataset.lead = tab.lead;
			}
		});
	}
}
