import { Action, counted, Hand, nameOf } from './agent';
import { Input, isGiven, numberIn, oneOf } from './agent-fields';
import type { Turn } from './motion';
import { EffectEdit, effectsOf, Start } from './stage';

const DIRECTIONS = { left: 'l', right: 'r', up: 'u', down: 'd' } as const;

function setTransition(hand: Hand, edit: Input): string {
	const ids = hand.slideIds(edit.slide);
	const effect = oneOf(edit.effect, ['none', 'fade', 'push', 'wipe', 'split', 'cover', 'pull', 'zoom', 'flip', 'black', 'cut'], 'effect');
	const after = numberIn(edit, 'advance_after');
	const turn: Turn = {
		k: effect,
		ms: (numberIn(edit, 'seconds') ?? 0.7) * 1000,
		...(effect === 'split' ? { dir: 'vout' } : isGiven(edit.direction) ? { dir: directionIn(edit) } : {}),
		...(after !== undefined ? { after: after * 1000 } : {}),
	};
	hand.put({ t: 'transition', ids, turn });
	return `transition of ${counted(ids.length, 'slide')} set`;
}
const directionIn = (edit: Input): string | undefined =>
	edit.direction
		? oneOf(
				(DIRECTIONS as Record<string, string>)[String(edit.direction)] ?? '',
				['l', 'r', 'u', 'd'],
				'direction (left, right, up, down)',
			)
		: undefined;

function animate(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	const kind = oneOf(edit.effect, ['appear', 'fade', 'fly', 'float', 'wipe', 'zoom', 'pulse', 'spin', 'grow', 'move'], 'effect');
	const effectClass = kind === 'move' ? 'path' : /^(pulse|spin|grow)$/.test(kind) ? 'emph' : edit.exit ? 'exit' : 'entr';
	const dir = isGiven(edit.direction) ? DIRECTIONS[oneOf(edit.direction, ['left', 'right', 'up', 'down'], 'direction')] : undefined;
	const existing = effectsOf(hand.deck, slide).map(({ k: index }): EffectEdit => ({ k: index }));
	hand.put({
		t: 'motion',
		s: slide.id,
		list: [
			...existing,
			{
				i: item.i,
				cls: effectClass,
				kind,
				...(dir ? { dir } : {}),
				...(edit.by_paragraph ? { paras: true } : {}),
				start: isGiven(edit.start) ? oneOf<Start>(edit.start, ['click', 'with', 'after'], 'start') : 'click',
				ms: (numberIn(edit, 'seconds') ?? 0.5) * 1000,
				delay: (numberIn(edit, 'delay') ?? 0) * 1000,
			},
		],
	});
	return `slide ${no}: ${nameOf(item)} animated`;
}
function clearAnimations(hand: Hand, edit: Input): string {
	const { slide, no } = hand.slideAt(edit.slide);
	const only = isGiven(edit.shape) ? hand.target(edit).item.i : undefined;
	const existing = effectsOf(hand.deck, slide);
	const remaining = only === undefined ? [] : existing.filter(effect => effect.i !== only);
	hand.put({ t: 'motion', s: slide.id, list: remaining.map(({ k: index }) => ({ k: index })) });
	return `slide ${no}: ${counted(existing.length - remaining.length, 'animation')} removed`;
}

export const MOTION_ACTIONS: Record<string, Action> = { transition: setTransition, animate, clear_animations: clearAnimations };
