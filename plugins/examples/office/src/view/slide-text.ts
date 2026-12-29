import type { ParaEdit, RunEdit, LetterLook } from '../slides/edit';
/** What whole paragraphs are given: how deep they lie, their side, their mark, their spacing. */
export type ParaSet = Omit<ParaEdit, 'p' | 'runs'>;
import type { Body } from '../slides/text';
import { el } from './kit';

/** A stretch of text on the page and the element that shows it. */
interface Segment extends RunEdit {
	from?: HTMLElement;
}
interface Line {
	e?: HTMLElement;
	p: number;
	set?: ParaSet;
	segs: Segment[];
	loose?: Node[];
}
/** It holds the place of letters that are typed next in a look of their own; it is no letter itself. */
const PLACE = '\u200b';
const ZERO_WIDTH = /\u200b/g;
const sameLook = (first: LetterLook | undefined, second: LetterLook | undefined): boolean =>
	JSON.stringify(first ?? {}) === JSON.stringify(second ?? {});
/** The slide's own colours, for looks that name one of them. */
let themeColors: Record<string, string> = {};
export const setInks = (colors: Record<string, string>): void => {
	themeColors = colors;
};
/** A colour such as `accent1+40` as the page shows it. */
export function inkOf(color: string): string {
	const match = /^([a-z]+[1-6]?)(?:([+-])(\d+))?$/i.exec(color);
	const base = match && themeColors[match[1]];
	if (!base) {
		return color;
	}
	const share = +(match[3] ?? 0) / 100;
	const [red, green, blue] = [1, 3, 5].map(start => parseInt(base.slice(start, start + 2), 16) / 255);
	const highest = Math.max(red, green, blue);
	const lowest = Math.min(red, green, blue);
	const lightness = (highest + lowest) / 2;
	const spread = highest - lowest;
	const saturation = spread ? spread / (1 - Math.abs(2 * lightness - 1)) : 0;
	const hue = !spread
		? 0
		: highest === red
			? ((green - blue) / spread + 6) % 6
			: highest === green
				? (blue - red) / spread + 2
				: (red - green) / spread + 4;
	const toned = match[2] === '+' ? lightness * (1 - share) + share : lightness * (1 - share);
	return share ? `hsl(${(hue * 60).toFixed(1)} ${(saturation * 100).toFixed(1)}% ${(toned * 100).toFixed(1)}%)` : base;
}
export function applyLook(element: HTMLElement, look: LetterLook, scale: number): void {
	const style = element.style;
	if (look.b !== undefined) {
		style.fontWeight = look.b ? '700' : '400';
	}
	if (look.i !== undefined) {
		style.fontStyle = look.i ? 'italic' : 'normal';
	}
	if (look.u !== undefined || look.x !== undefined) {
		const lines = new Set(style.textDecorationLine.split(' ').filter(line => line && line !== 'none'));
		for (const [isOn, name] of [
			[look.u, 'underline'],
			[look.x, 'line-through'],
		] as const) {
			if (isOn !== undefined) {
				lines[isOn ? 'add' : 'delete'](name);
			}
		}
		style.textDecorationLine = [...lines].join(' ') || 'none';
	}
	if (look.s) {
		style.fontSize = `${((look.s / 0.75) * scale).toFixed(2)}px`;
		element.dataset.s = String(look.s);
	}
	if (look.c !== undefined) {
		style.color = look.c ? inkOf(look.c) : '';
	}
	if (look.f !== undefined) {
		style.fontFamily = look.f ? `"${look.f}"` : '';
	}
	if (look.hl !== undefined) {
		style.backgroundColor = look.hl ?? '';
	}
	if (look.r !== undefined) {
		style.verticalAlign = look.r ?? '';
		const size = parseFloat(style.fontSize);
		if (size && !look.s) {
			style.fontSize = `${(look.r ? size * 0.66 : size / 0.66).toFixed(2)}px`;
		}
	}
	element.dataset.set = JSON.stringify({ ...(JSON.parse(element.dataset.set ?? '{}') as LetterLook), ...look });
}

/** What stands in a text on the page now, whatever the browser made of its elements. */
function parse(body: HTMLElement): Line[] {
	const result: Line[] = [];
	let loose: Line | undefined;
	const collect = (
		node: Node,
		line: Line,
		key: string | undefined,
		look: LetterLook | undefined,
		from: HTMLElement | undefined,
	): void => {
		if (node.nodeType === 3) {
			line.segs.push({ k: key, set: look, t: node.nodeValue!.replace(ZERO_WIDTH, '').replace(/\n/g, ' '), from });
			return;
		}
		if (!(node instanceof HTMLElement)) {
			return;
		}
		if (node.tagName === 'BR') {
			line.segs.push({ k: node.dataset.k, br: true, from: node });
			return;
		}
		if (node.dataset.atom) {
			line.segs.push({ k: node.dataset.k, keep: true, from: node });
			return;
		}
		const ownLook = node.dataset.set ? { ...look, ...(JSON.parse(node.dataset.set) as LetterLook) } : look;
		const nearest = node.tagName === 'SPAN' ? node : from;
		node.childNodes.forEach(child => collect(child, line, node.dataset.k ?? key, ownLook, nearest));
	};
	for (const node of [...body.childNodes]) {
		if (node instanceof HTMLElement && /^(DIV|P|LI|UL|OL)$/.test(node.tagName)) {
			loose = undefined;
			const line: Line = {
				e: node,
				p: Number(node.dataset.p ?? result.at(-1)?.p ?? 0),
				segs: [],
				...(node.dataset.pset ? { set: JSON.parse(node.dataset.pset) as ParaSet } : {}),
			};
			node.childNodes.forEach(child => collect(child, line, undefined, undefined, undefined));
			result.push(line);
		} else {
			if (!loose) {
				result.push((loose = { p: Number(result.at(-1)?.p ?? 0), segs: [], loose: [] }));
			}
			loose.loose!.push(node);
			collect(node, loose, undefined, undefined, undefined);
		}
	}
	for (const line of result) {
		if (line.segs.at(-1)?.br) {
			line.segs.pop();
		}
		const kept: Segment[] = [];
		for (const segment of line.segs) {
			if (segment.t === '') {
				continue;
			}
			const last = kept.at(-1);
			if (last && segment.t !== undefined && last.t !== undefined && last.k === segment.k && sameLook(last.set, segment.set)) {
				last.t += segment.t;
			} else {
				kept.push({ ...segment });
			}
		}
		line.segs = kept;
	}
	return result;
}
const plainOf = (line: Line): ParaEdit => ({
	p: line.p,
	...line.set,
	runs: line.segs.map(({ k: key, t: text, br: isBreak, keep, set: look }) => ({
		...(key ? { k: key } : {}),
		...(text !== undefined ? { t: text } : {}),
		...(isBreak ? { br: isBreak } : {}),
		...(keep ? { keep } : {}),
		...(look && Object.keys(look).length ? { set: look } : {}),
	})),
});
export const readBody = (body: HTMLElement): ParaEdit[] => parse(body).map(plainOf);
/** Names each stretch as it will be named in the file once this text is written, so the next edit fits what is there then. */
export function markAsWritten(body: HTMLElement): void {
	keepingCaret(body, () => nameRuns(body));
}
/** Whether elements had to be made anew for it. */
function nameRuns(body: HTMLElement): boolean {
	const lines = parse(body);
	let isChanged = false;
	lines.forEach((line, index) => {
		let element = line.e;
		if (!element) {
			element = el('div', { class: 'p' });
			line.loose![0].parentNode!.insertBefore(element, line.loose![0]);
			line.loose!.forEach(node => node.parentNode?.removeChild(node));
			isChanged = true;
		}
		element.classList.add('p');
		element.dataset.p = String(index);
		if (line.set?.lvl !== undefined) {
			element.dataset.lvl = String(line.set.lvl);
		}
		delete element.dataset.pset;
		const children = [...element.childNodes];
		const tail = children.at(-1);
		const shown =
			tail instanceof HTMLElement && (tail.tagName === 'BR' || (tail.tagName === 'SPAN' && !tail.textContent))
				? children.slice(0, -1)
				: children;
		const isNeat =
			line.e &&
			line.segs.length > 0 &&
			shown.length === line.segs.length &&
			line.segs.every(
				(segment, position) =>
					segment.from === shown[position] &&
					(segment.t === undefined || (segment.from!.childNodes.length === 1 && segment.from!.textContent === segment.t)),
			);
		if (!isNeat && line.segs.length) {
			isChanged = true;
			element.replaceChildren(
				...line.segs.map(segment => {
					if (segment.br) {
						return el('br');
					}
					if (segment.keep) {
						return segment.from!;
					}
					const span = segment.from ? (segment.from.cloneNode(false) as HTMLElement) : el('span');
					span.textContent = segment.t!;
					segment.from = span;
					return span;
				}),
				...(line.segs.at(-1)!.br ? [el('br', { class: 'tail' })] : []),
			);
		}
		line.segs.forEach((segment, position) => {
			const span = element!.childNodes[position] as HTMLElement;
			span.dataset.k = `${index}.${position}`;
			delete span.dataset.set;
		});
		if (!line.segs.length) {
			element.querySelectorAll('[data-k]').forEach(span => delete (span as HTMLElement).dataset.k);
		}
	});
	return isChanged;
}

export type Spot = [number, number];
export interface Caret {
	a: Spot;
	b: Spot;
}
const lineOf = (body: HTMLElement, node: Node | null): number => {
	let top = node;
	while (top && top.parentNode !== body) {
		top = top.parentNode;
	}
	return top ? [...body.children].indexOf(top as Element) : -1;
};
const lengthOf = (node: Node): number =>
	node.nodeType === 3
		? node.nodeValue!.replace(ZERO_WIDTH, '').length
		: node.nodeName === 'BR'
			? (node as HTMLElement).className === 'tail'
				? 0
				: 1
			: [...node.childNodes].reduce((sum, child) => sum + lengthOf(child), 0);
function spotAt(body: HTMLElement, node: Node, offset: number): Spot | undefined {
	if (node === body) {
		const index = Math.min(offset, body.children.length - 1);
		return index < 0 ? undefined : offset > index ? [index, lengthOf(body.children[index])] : [index, 0];
	}
	const index = lineOf(body, node);
	if (index < 0) {
		return undefined;
	}
	let sum =
		node.nodeType === 3
			? node.nodeValue!.slice(0, offset).replace(ZERO_WIDTH, '').length
			: [...node.childNodes].slice(0, offset).reduce((length, child) => length + lengthOf(child), 0);
	let current: Node = node;
	while (current.parentNode !== body) {
		for (let previous = current.previousSibling; previous; previous = previous.previousSibling) {
			sum += lengthOf(previous);
		}
		current = current.parentNode!;
	}
	return [index, sum];
}
/** Where the caret or the selection is, counted in paragraphs and letters. */
export function caretOf(body: HTMLElement): Caret | undefined {
	const selection = getSelection();
	if (!selection?.rangeCount) {
		return undefined;
	}
	const range = selection.getRangeAt(0);
	if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) {
		return undefined;
	}
	const start = spotAt(body, range.startContainer, range.startOffset);
	const end = spotAt(body, range.endContainer, range.endOffset);
	return start && end && { a: start, b: end };
}
/** Where in a string a letter stands that is counted as `lengthOf` counts them. */
function offsetIn(text: string, letters: number): number {
	let offset = 0;
	for (let left = letters; left > 0 || text[offset] === PLACE; offset++) {
		left -= text[offset] === PLACE ? 0 : 1;
	}
	return offset;
}
function nodeAt(body: HTMLElement, [index, offset]: Spot, end: boolean): [Node, number] {
	const line = body.children[Math.max(0, Math.min(index, body.children.length - 1))];
	if (!line) {
		return [body, 0];
	}
	let left = offset;
	let last: [Node, number] = [line, 0];
	const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.nodeName === 'BR') {
			const position = [...node.parentNode!.childNodes].indexOf(node as ChildNode);
			if (!left) {
				return [node.parentNode!, position];
			}
			if ((node as HTMLElement).className !== 'tail') {
				left--;
				last = [node.parentNode!, position + 1];
			}
			continue;
		}
		if (node.nodeType !== 3) {
			continue;
		}
		const length = lengthOf(node);
		if (left < length || (end && left === length)) {
			return [node, offsetIn(node.nodeValue!, left)];
		}
		left -= length;
		last = [node, node.nodeValue!.length];
	}
	return last;
}
export function rangeOf(body: HTMLElement, caretAt: Caret): Range {
	const range = document.createRange();
	const isCollapsed = caretAt.a[0] === caretAt.b[0] && caretAt.a[1] === caretAt.b[1];
	range.setStart(...nodeAt(body, caretAt.a, isCollapsed));
	range.setEnd(...nodeAt(body, caretAt.b, true));
	return range;
}
export function setCaret(body: HTMLElement, caretAt: Caret): void {
	const selection = getSelection();
	selection?.removeAllRanges();
	selection?.addRange(rangeOf(body, caretAt));
}

/** The stretch the caret is in. */
function spanAtCaret(body: HTMLElement): HTMLElement | null {
	const node = getSelection()?.anchorNode;
	const span = (node?.nodeType === 3 ? node.parentElement : (node as HTMLElement | null | undefined))?.closest<HTMLElement>('span[data-k], .p span');
	return span && body.contains(span) ? span : null;
}
/** Whether a stretch waits for letters that are typed next. */
const isWaiting = (span: HTMLElement): boolean => span.textContent === PLACE;
/** Opens a stretch at the caret for the letters typed next. */
function openSpan(body: HTMLElement, span: HTMLElement): void {
	const selection = getSelection()!;
	const { startContainer, startOffset } = selection.getRangeAt(0);
	const near = spanAtCaret(body);
	span.textContent = PLACE;
	if (!near) {
		body.children[caretOf(body)!.a[0]].append(span);
	} else {
		if (near.dataset.k) {
			span.dataset.k = near.dataset.k;
		}
		if (startContainer.nodeType === 3) {
			const rest = (startContainer as Text).splitText(startOffset);
			const after = near.cloneNode(false) as HTMLElement;
			near.after(span);
			if (rest.length || rest.nextSibling) {
				while (rest.parentNode === near && rest.nextSibling) {
					after.append(rest.nextSibling);
				}
				after.prepend(rest);
				span.after(after);
			} else {
				rest.remove();
			}
			if (!near.textContent) {
				near.remove();
			}
		} else if (!near.textContent) {
			near.replaceWith(span);
		} else {
			near.after(span);
		}
	}
	selection.collapse(span.firstChild, 1);
}
/** Changes the elements of a text and puts the caret back, with the look that waits there for the letters typed next. */
export function keepingCaret(body: HTMLElement, change: () => boolean | void): void {
	const caret = caretOf(body);
	const span = spanAtCaret(body);
	const isKept = change() === false;
	if (!isKept && caret) {
		setCaret(body, caret);
		if (span && isWaiting(span) && !body.contains(span)) {
			openSpan(body, span);
		}
	}
}
/** Takes away the stretches that wait for letters where the caret is no more; `all`: it is about to go. */
export function dropWaiting(body: HTMLElement, all = false): void {
	const caret = caretOf(body);
	if (!caret) {
		return;
	}
	const current = spanAtCaret(body);
	for (const span of body.querySelectorAll('span')) {
		if (isWaiting(span) && (all || span !== current) && lengthOf(body.children[lineOf(body, span)])) {
			span.remove();
			if (span === current) {
				setCaret(body, caret);
			}
		}
	}
}
/** Gives the selected letters a look; with none selected, those typed next. */
export function setLook(body: HTMLElement, look: LetterLook, scale: number): boolean {
	const selected = caretOf(body);
	if (!selected) {
		return false;
	}
	if (selected.a[0] === selected.b[0] && selected.a[1] === selected.b[1]) {
		const near = spanAtCaret(body);
		if (near && isWaiting(near)) {
			applyLook(near, look, scale);
			return false;
		}
		const span = near ? (near.cloneNode(false) as HTMLElement) : el('span');
		applyLook(span, look, scale);
		openSpan(body, span);
		return false;
	}
	for (let index = selected.a[0]; index <= selected.b[0]; index++) {
		const line = body.children[index] as HTMLElement;
		const start = index === selected.a[0] ? selected.a[1] : 0;
		const end = index === selected.b[0] ? selected.b[1] : Infinity;
		let length = 0;
		const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
		const texts: [Text, number][] = [];
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.nodeName === 'BR') {
				length += (node as HTMLElement).className === 'tail' ? 0 : 1;
			} else if (node.nodeType === 3) {
				/* letters are counted, and what only held a place is no letter */
				node.nodeValue = node.nodeValue!.replace(ZERO_WIDTH, '');
				texts.push([node as Text, length]);
				length += node.nodeValue.length;
			}
		}
		for (const [text, textStart] of texts) {
			const from = Math.max(0, start - textStart);
			const to = Math.min(text.length, end - textStart);
			if (to <= from || (text.parentElement as HTMLElement).dataset.atom) {
				continue;
			}
			let holder = text.parentElement as HTMLElement;
			if (holder === line || holder.childNodes.length > 1) {
				const span = holder === line ? el('span') : (holder.cloneNode(false) as HTMLElement);
				text.replaceWith(span);
				span.append(text);
				holder = span;
			}
			if (from > 0) {
				const before = holder.cloneNode(false) as HTMLElement;
				before.append(text.nodeValue!.slice(0, from));
				holder.before(before);
			}
			if (to < text.length) {
				const after = holder.cloneNode(false) as HTMLElement;
				after.append(text.nodeValue!.slice(to));
				holder.after(after);
			}
			text.nodeValue = text.nodeValue!.slice(from, to);
			applyLook(holder, look, scale);
		}
	}
	setCaret(body, selected);
	return true;
}
/** The paragraphs of a text of the file as an edit, with a look for all of it, or with other words at one place. */
export const wholeText = (body: Body, look?: LetterLook): ParaEdit[] =>
	body.paras.map((paragraph, index) => ({
		p: index,
		runs: paragraph.runs.length
			? paragraph.runs.map(run => ({
					k: run.k,
					...(run.br ? { br: true as const } : run.atom ? { keep: true as const } : { t: run.t, ...(look ? { set: look } : {}) }),
				}))
			: look
				? [{ t: '', set: look }]
				: [],
	}));
export function replaceText(body: Body, paragraph: number, from: number, to: number, text: string): ParaEdit[] {
	const edits = wholeText(body);
	let position = 0;
	let isPut = false;
	edits[paragraph].runs = body.paras[paragraph].runs.map((run, index): RunEdit => {
		const start = position;
		const edit = edits[paragraph].runs[index];
		position += run.t.length;
		if (position <= from || start >= to || run.br || run.atom) {
			return edit;
		}
		const newText = run.t.slice(0, Math.max(0, from - start)) + (isPut ? '' : text) + run.t.slice(Math.max(0, to - start));
		isPut = true;
		return { ...edit, t: newText };
	});
	return edits;
}
