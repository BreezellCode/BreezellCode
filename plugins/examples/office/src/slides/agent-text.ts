import { childNamed, childrenNamed, localName, numberAttribute, textOf } from '../core/xml';
import { Action, Hand, isInherited, nameOf, Target } from './agent';
import { bad, Input, looksIn, pixelsIn, POINTS_PER_PIXEL } from './agent-fields';
import type { Deck, Slide } from './deck';
import { bodyAt, ParaEdit } from './edit';

/** The paragraphs of a text body as an edit that changes nothing. */
export function asIs(deck: Deck, slide: Slide, at: string): ParaEdit[] {
	const { tb: textBody } = bodyAt(deck, slide, at);
	return childrenNamed(textBody, 'p').map((para, index): ParaEdit => ({
		p: index,
		runs: para.children
			.filter(child => !/^(pPr|endParaRPr)$/.test(localName(child)))
			.map((child, runIndex) =>
				localName(child) === 'r'
					? { k: `${index}.${runIndex}`, t: textOf(childNamed(child, 't')) }
					: localName(child) === 'br'
						? { k: `${index}.${runIndex}`, br: true as const }
						: { k: `${index}.${runIndex}`, keep: true as const },
			),
	}));
}
/** New text for a body. Each line takes the look of the line that stood there, tabs in front of it are its level. */
export function rewrite(deck: Deck, slide: Slide, at: string, text: string): ParaEdit[] {
	const { tb: textBody } = bodyAt(deck, slide, at);
	const paras = asIs(deck, slide, at);
	const levels = childrenNamed(textBody, 'p').map(para => numberAttribute(childNamed(para, 'pPr'), 'lvl') ?? 0);
	return text
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((line, lineIndex): ParaEdit => {
			const paraIndex = Math.max(0, Math.min(lineIndex, paras.length - 1));
			const level = /^\t*/.exec(line)![0].length;
			const words = line.slice(level);
			const before = paras[paraIndex];
			if (
				before &&
				before.runs.length &&
				before.runs.every(run => run.t !== undefined) &&
				before.runs.map(run => run.t).join('') === words &&
				level === levels[paraIndex]
			) {
				return before;
			}
			const firstRun = before?.runs.find(run => run.t !== undefined)?.k;
			return {
				p: paraIndex,
				...(level !== (levels[paraIndex] ?? 0) ? { lvl: Math.min(8, level) } : {}),
				runs: words ? [{ ...(firstRun ? { k: firstRun } : {}), t: words }] : [],
			};
		});
}

function textTarget(hand: Hand, edit: Input): Target {
	const target = hand.target(edit);
	const { item, at } = target;
	if (item.k === 'table' ? !at.includes('/') : item.k !== 'shape') {
		bad(item.k === 'table' ? 'give cell as row,column for a table' : `a ${item.k} holds no text`);
	}
	return target;
}
function setText(hand: Hand, edit: Input): string {
	const { slide, no, item, at } = textTarget(hand, edit);
	if (typeof edit.text !== 'string') {
		return bad('text is missing');
	}
	hand.put({ t: 'words', s: slide.id, at, paras: rewrite(hand.deck, slide, at, edit.text) });
	return `slide ${no}: text of ${nameOf(item)} set`;
}
function format(hand: Hand, edit: Input): string {
	const { slide, no, item, at } = textTarget(hand, edit);
	const { letters, para: paraLook } = looksIn(edit);
	const frame = {
		...(edit.anchor !== undefined
			? {
					anchor: /^(top|middle|bottom)$/.test(String(edit.anchor))
						? (edit.anchor as 'top')
						: bad('anchor is top, middle or bottom'),
				}
			: {}),
		...(edit.columns !== undefined ? { cols: Math.max(1, Math.min(16, Number(edit.columns) || 1)) } : {}),
	};
	if (Object.keys(frame).length) {
		hand.put({ t: 'frame', s: slide.id, at, ...frame });
	}
	hand.put({
		t: 'words',
		s: slide.id,
		at,
		paras: asIs(hand.deck, slide, at).map(para => ({
			...para,
			...paraLook,
			runs: para.runs.map(run => (run.t === undefined ? run : { ...run, set: letters })),
		})),
	});
	return `slide ${no}: look of ${nameOf(item)} changed`;
}
function replace(hand: Hand, edit: Input): string {
	if (!edit.find || typeof edit.with !== 'string') {
		return bad('find or with is missing');
	}
	const count = hand.put({
		t: 'replace',
		find: String(edit.find),
		put: edit.with,
		...(edit.match_case ? { exact: true } : {}),
		...(edit.slide !== undefined ? { ids: hand.slideIds(edit.slide) } : {}),
	});
	return `${count} replaced`;
}

/** Heights to try for a text box without a place, in parts of the slide: from below the title down, then above it. */
const TOPS = [0.4, 0.5, 0.6, 0.7, 0.8, 0.88, 0.3, 0.2, 0.1, 0.03];
function addText(hand: Hand, edit: Input): string {
	const { deck } = hand;
	const { slide, no } = hand.slideAt(edit.slide);
	if (!edit.text) {
		bad('text is missing');
	}
	const size = Number(edit.size) || 18;
	const width = pixelsIn(edit, 'width', deck.w * 0.4);
	const height = pixelsIn(edit, 'height', (String(edit.text).split('\n').length * size * 1.2 + 7.2) / POINTS_PER_PIXEL);
	const left = pixelsIn(edit, 'left', deck.w * 0.3);
	const placed = deck.scene(slide, no).items.filter(item => !isInherited(item));
	const isFree = (top: number) =>
		!placed.some(item => item.x < left + width && item.x + item.w > left && item.y < top + height && item.y + item.h > top);
	const freeTop = TOPS.map(share => share * deck.h).find(top => top + height <= deck.h && isFree(top));
	hand.put({
		t: 'box',
		s: slide.id,
		x: left,
		y: pixelsIn(edit, 'top', freeTop ?? deck.h * 0.4),
		w: width,
		h: height,
		text: String(edit.text),
		size,
	});
	const made = deck.scene(slide, no).items.at(-1)!;
	if (edit.name) {
		hand.put({ t: 'alt', s: slide.id, id: made.id, text: '', name: String(edit.name) });
	}
	return `slide ${no}: text box ${edit.name ? `#${made.i} ${String(edit.name)}` : nameOf(made)} added`;
}

export const TEXT_ACTIONS: Record<string, Action> = { set_text: setText, format, replace, add_text: addText };
