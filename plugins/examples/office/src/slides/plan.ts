import { Hand, isInherited, nameOf, shorten } from './agent';
import { bad, CHART_WAYS, Input, POINTS_PER_PIXEL } from './agent-fields';
import { MOTION_ACTIONS } from './agent-motion';
import { SHAPE_ACTIONS } from './agent-shapes';
import { SLIDE_ACTIONS } from './agent-slides';
import { TABLE_ACTIONS } from './agent-tables';
import { TEXT_ACTIONS } from './agent-text';
import { Deck, Item, plain, Slide, texts } from './deck';
import { layouts, SlideOp } from './edit';
import { readGraph } from './graphs';
import { effectsOf } from './stage';

const points = (pixels: number) => Math.round(pixels * POINTS_PER_PIXEL * 10) / 10;

const ACTIONS = new Map(Object.entries({ ...TEXT_ACTIONS, ...SHAPE_ACTIONS, ...TABLE_ACTIONS, ...SLIDE_ACTIONS, ...MOTION_ACTIONS }));

/** The agent's edits as one operation. Slide numbers in an edit count as the slides lie after the edits before it. */
export function plan(deck: Deck, input: Input): { op: SlideOp; said: string } {
	const edits = input.edits as Input[];
	if (!Array.isArray(edits) || !edits.length) {
		bad('edits is missing');
	}
	const start = deck.pkg.snapshot();
	const hand = new Hand(deck);
	const { ops } = hand;
	const said: string[] = [];
	try {
		for (const edit of edits) {
			const act = ACTIONS.get(edit.action as string) ?? bad(`unknown action "${String(edit.action)}"`);
			said.push(act(hand, edit));
		}
	} finally {
		deck.pkg.restore(start);
	}
	return {
		op: ops.length === 1 ? ops[0] : { t: 'many', ops },
		said: `${said.join('; ')}. The presentation has ${slideCountAfter(deck, ops, start)} slides.`,
	};
}
function slideCountAfter(deck: Deck, ops: SlideOp[], start: ReturnType<Deck['pkg']['snapshot']>): number {
	let slideCount = deck.slides().length;
	deck.pkg.restore(start);
	for (const op of ops) {
		slideCount += op.t === 'slide' || op.t === 'twin' ? 1 : op.t === 'cut' ? -op.ids.length : 0;
	}
	return slideCount;
}

// --- what the agent reads ---

/** Each slide with its shapes, their places in points and their text. */
export function read(deck: Deck, input: Input): string {
	const slides = deck.slides();
	if (input.find) {
		return placesOf(deck, String(input.find));
	}
	const limit = Math.min(Math.max(Number(input.max) || 40000, 500), 200000);
	const first = Math.max(1, Number(input.from) || 1);
	const last = Math.min(slides.length, Number(input.to) || slides.length);
	const layoutNames = layouts(deck, slides[0]).map(layout => layout.name);
	let told = `Presentation: ${slides.length} slides of ${points(deck.w)} x ${points(deck.h)} points. Layouts: ${shorten(layoutNames.join(', '), 600)}.\nEach shape: #number name (kind) left,top width x height, then its text; a tab in front of a line is its level.`;
	for (let no = first; no <= last; no++) {
		const slideText = textOfSlide(deck, slides[no - 1], no);
		if (told.length + slideText.length > limit && no > first) {
			return `${told}\n(the rest left out: slides ${no} to ${last}; ask for them with from and to)`;
		}
		told += `\n${slideText}`;
	}
	return shorten(told, limit + 2000);
}
/** Where a text stands: slide, shape and line. */
function placesOf(deck: Deck, text: string): string {
	const wanted = text.toLowerCase();
	const found: string[] = [];
	deck.slides().forEach((slide, index) => {
		const scene = deck.scene(slide, index + 1);
		for (const { it: item, at, b: body } of texts(scene.items)) {
			for (const line of plain(body).split('\n')) {
				if (line.toLowerCase().includes(wanted)) {
					found.push(`slide ${index + 1}\t${nameOf(item)}${cellName(at)}\t${shorten(line.trim(), 300)}`);
				}
			}
		}
		if (scene.notes.toLowerCase().includes(wanted)) {
			found.push(`slide ${index + 1}\tnotes\t${shorten(scene.notes, 300)}`);
		}
	});
	return `${found.length} places contain "${text}":\n${found.slice(0, 300).join('\n')}`;
}
/** The cell of a place such as `3/0,1`, counted from 1. */
function cellName(at: string): string {
	const cell = at.split('/')[1];
	return cell === undefined
		? ''
		: ` cell ${cell
				.split(',')
				.map(index => +index + 1)
				.join(',')}`;
}
export function textOfSlide(deck: Deck, slide: Slide, no: number): string {
	const scene = deck.scene(slide, no);
	const lines = [`--- slide ${no}${slide.hidden ? ' (hidden)' : ''} ---`];
	const tell = (items: Item[], indent: string) => {
		for (const item of items.filter(item => !isInherited(item))) {
			lines.push(`${indent}${itemLine(item, indent)}`, ...tableLines(item).map(line => `${indent}  ${line}`));
			if (item.k === 'chart') {
				lines.push(...chartLines(deck, slide, item).map(line => `${indent}  ${line}`));
			}
			if (item.kids && item.k === 'group') {
				tell(item.kids, `${indent}  `);
			} else if (item.kids) {
				lines.push(`${indent}  ${shorten(words(item.kids).join(' / '), 1000)}`);
			}
		}
	};
	tell(scene.items, '');
	const effects = effectsOf(deck, slide);
	if (effects.length) {
		lines.push(
			`Animations: ${effects.map(effect => `#${effect.i} ${effect.cls === 'exit' ? 'exit ' : ''}${effect.cls === 'path' ? 'move' : effect.kind} (${effect.start})`).join(', ')}`,
		);
	}
	if (scene.turn && scene.turn.k !== 'none') {
		lines.push(`Transition: ${scene.turn.k}`);
	}
	if (scene.notes.trim()) {
		lines.push(`Notes: ${scene.notes}`);
	}
	return lines.join('\n');
}
/** A shape with its place and its text; the lines of the text begin further in than the shape. */
function itemLine(item: Item, indent: string): string {
	const text = item.b ? plain(item.b) : '';
	const kind = item.ph ?? (item.k === 'shape' ? (text.trim() ? 'text' : 'shape') : item.k);
	const place = `${points(item.x)},${points(item.y)} ${points(item.w)} x ${points(item.h)}`;
	const about = `${item.alt ? ` [${shorten(item.alt, 120)}]` : ''}${item.said ? `: ${item.said}` : ''}`;
	const inside = text.trim()
		? `:\n${text
				.split('\n')
				.map(line => `${indent}  ${line}`)
				.join('\n')}`
		: item.ph && item.b
			? ': empty'
			: '';
	return `${nameOf(item)} (${kind}) ${place}${about}${inside}`;
}
const tableLines = (item: Item): string[] =>
	(item.rows ?? []).map((row, index) => {
		const cells = row.c.map(cell =>
			cell
				? plain(cell.b)
						.replace(/\s*\n\s*/g, ' / ')
						.trim()
				: '(merged)',
		);
		return `row ${index + 1}: ${cells.join(' | ')}`;
	});
/** A chart in words: how it is drawn and its numbers. */
function chartLines(deck: Deck, slide: Slide, item: Item): string[] {
	try {
		const graph = readGraph(deck, slide, item.id);
		const kind =
			Object.entries(CHART_WAYS).find(
				([, way]) => way.kind === graph.kind && !!way.flat === !!graph.way.flat && (way.stack ?? '') === (graph.way.stack ?? ''),
			)?.[0] ?? graph.kind;
		const rows = graph.data.map(row => row.map(value => value ?? '').join(' | '));
		return [
			`${kind} chart${graph.title ? `, title "${shorten(graph.title, 200)}"` : ''}; its data:`,
			...rows.slice(0, 40),
			...(rows.length > 40 ? [`(${rows.length - 40} more rows)`] : []),
		];
	} catch {
		return [];
	}
}
const words = (items: Item[]): string[] =>
	items.flatMap(item => [...(item.b && plain(item.b).trim() ? [plain(item.b).trim()] : []), ...(item.kids ? words(item.kids) : [])]);
