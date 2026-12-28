import { attribute, childNamed, childrenNamed, localName, numberAttribute, descendantAt, textOf, Xml } from '../core/xml';

/** How a slide comes on, brought down to what the show can do smoothly; `dir` is where it moves to. */
export interface Turn {
	k: string;
	dir?: string;
	ms: number;
	/** Goes on by itself after so many milliseconds. */
	after?: number;
	/** A click does not go on. */
	still?: true;
}
/** One change of a thing on the slide. `keys`: the time from 0 to 1, the value, and a formula in which `$` is the value. */
export interface Act {
	a: 'show' | 'hide' | 'fade' | 'wipe' | 'x' | 'y' | 'w' | 'h' | 'r' | 'o' | 'path' | 'scale' | 'spin' | 'play' | 'pause' | 'stop';
	at: number;
	ms: number;
	out?: true;
	dir?: string;
	keys?: [number, string, string?][];
	way?: string;
	by?: [number, number];
	from?: [number, number];
	soft?: [number, number];
	times?: number;
	back?: true;
}
/** `i` is the thing's own number in the file, `p` the paragraphs of it, `bg` only its form without the text. */
export interface Effect {
	i: number;
	p?: [number, number];
	bg?: true;
	k: string;
	at: number;
	ms: number;
	acts: Act[];
	times?: number;
	back?: true;
}
/** What one click starts; `auto`: it starts by itself. */
export interface Step {
	auto?: true;
	fx: Effect[];
}
export interface Motion {
	steps: Step[];
	/** What a click on a certain thing starts. */
	on: { i: number; steps: Step[] }[];
}

const TURNS: Record<string, string> = {
	cut: 'cut',
	fade: 'fade',
	push: 'push',
	pan: 'push',
	conveyor: 'push',
	gallery: 'push',
	cover: 'cover',
	pull: 'pull',
	wipe: 'wipe',
	split: 'split',
	doors: 'split',
	window: 'split',
	zoom: 'zoom',
	flythrough: 'zoom',
	warp: 'zoom',
	flip: 'flip',
	prism: 'flip',
	switch: 'flip',
};
const truth = (value: string | undefined): boolean => value === '1' || value === 'true';
export function readTurn(root: Xml): Turn | undefined {
	const transitionIn = (element: Xml | undefined): { t: Xml; k?: Xml } | undefined => {
		const transition = childNamed(element, 'transition');
		return transition && { t: transition, k: transition.children.find(child => !/^(sndAc|extLst)$/.test(localName(child))) };
	};
	const alternate = root.children.find(
		child =>
			localName(child) === 'AlternateContent' &&
			(childNamed(childNamed(child, 'Choice'), 'transition') || childNamed(childNamed(child, 'Fallback'), 'transition')),
	);
	const newer = transitionIn(root) ?? transitionIn(childNamed(alternate, 'Choice'));
	const older = transitionIn(childNamed(alternate, 'Fallback'));
	const found = (newer?.k && TURNS[localName(newer.k)]) || !older?.k ? newer : { t: newer?.t ?? older.t, k: older.k };
	if (!found) {
		return undefined;
	}
	const { t: transition, k: effect } = found;
	const name = effect ? localName(effect) : 'none';
	const after = numberAttribute(transition, 'advTm');
	const ms =
		numberAttribute(transition, 'dur') ??
		({ fast: 500, med: 750 } as Record<string, number>)[attribute(transition, 'spd') ?? 'fast'] ??
		1000;
	const dir =
		attribute(effect, 'orient') === 'vert'
			? `v${attribute(effect, 'dir') ?? 'out'}`
			: name === 'split' || name === 'doors' || name === 'window'
				? `${name === 'split' ? 'h' : 'v'}${attribute(effect, 'dir') ?? 'out'}`
				: attribute(effect, 'dir');
	if (!effect && after === undefined && attribute(transition, 'advClick') === undefined) {
		return undefined;
	}
	return {
		k: name === 'fade' && truth(attribute(effect, 'thruBlk')) ? 'black' : effect ? (TURNS[name] ?? 'fade') : 'none',
		ms: Math.min(Math.max(ms, 0), 6000),
		...(dir ? { dir } : {}),
		...(after !== undefined ? { after } : {}),
		...(attribute(transition, 'advClick') !== undefined && !truth(attribute(transition, 'advClick')) ? { still: true as const } : {}),
	};
}

const delayOf = (timeNode: Xml | undefined): number => {
	const delay = Number(
		attribute(
			childrenNamed(childNamed(timeNode, 'stCondLst'), 'cond').find(condition => attribute(condition, 'delay') !== undefined),
			'delay',
		),
	);
	return Number.isFinite(delay) ? delay : 0;
};
const childrenOf = (element: Xml): Xml[] => childNamed(childNamed(element, 'cTn'), 'childTnLst')?.children ?? [];
const repeatsOf = (timeNode: Xml | undefined): number | undefined => {
	const value = attribute(timeNode, 'repeatCount');
	return value === 'indefinite' ? -1 : value && +value > 1000 ? +value / 1000 : undefined;
};
const repetition = (timeNode: Xml | undefined): { times?: number; back?: true } => {
	const times = repeatsOf(timeNode);
	return { ...(times ? { times: times } : {}), ...(truth(attribute(timeNode, 'autoRev')) ? { back: true as const } : {}) };
};
const pairOf = (element: Xml | undefined): [number, number] | undefined =>
	element && [(numberAttribute(element, 'x') ?? 0) / 100000, (numberAttribute(element, 'y') ?? 0) / 100000];
function readAct(element: Xml): Act | undefined {
	const behavior = childNamed(element, 'cBhvr');
	const timeNode = childNamed(behavior, 'cTn');
	const at = delayOf(timeNode);
	const duration = Number(attribute(timeNode, 'dur'));
	const ms = Number.isFinite(duration) ? duration : 0;
	const animated = textOf(descendantAt(behavior, 'attrNameLst', 'attrName'));
	const accel = numberAttribute(timeNode, 'accel') ?? 0;
	const decel = numberAttribute(timeNode, 'decel') ?? 0;
	const common = {
		at,
		ms,
		...(accel || decel ? { soft: [accel / 100000, decel / 100000] as [number, number] } : {}),
		...repetition(timeNode),
	};
	const to = attribute(childNamed(childNamed(element, 'to'), 'strVal'), 'val');
	switch (localName(element)) {
		case 'set':
			return /visibility/.test(animated)
				? { a: to === 'hidden' ? 'hide' : 'show', ...common }
				: /opacity/.test(animated)
					? {
							a: 'o',
							...common,
							keys: [
								[0, to ?? '1'],
								[1, to ?? '1'],
							],
						}
					: undefined;
		case 'animEffect': {
			const filter = attribute(element, 'filter') ?? '';
			const out = attribute(element, 'transition') === 'out' ? { out: true as const } : {};
			const match = /^(?:wipe|slide)\((?:from)?(\w+)\)/i.exec(filter);
			return match
				? { a: 'wipe', ...common, ...out, dir: match[1].toLowerCase() }
				: attribute(element, 'transition') === 'none'
					? undefined
					: { a: 'fade', ...common, ...out };
		}
		case 'anim': {
			const property = (
				{ ppt_x: 'x', ppt_y: 'y', ppt_w: 'w', ppt_h: 'h', r: 'r', 'style.rotation': 'r', 'style.opacity': 'o' } as Record<
					string,
					Act['a']
				>
			)[animated];
			const valueOf = (value: Xml | undefined) => {
				const inner = value?.children[0];
				return attribute(inner, 'val') ?? '';
			};
			if (!property) {
				return undefined;
			}
			const frames = childrenNamed(childNamed(element, 'tavLst'), 'tav').map((frame): [number, string, string?] => {
				const formula = attribute(frame, 'fmla');
				return [Math.min(1, (numberAttribute(frame, 'tm') ?? 0) / 100000), valueOf(childNamed(frame, 'val')), formula];
			});
			const by = attribute(element, 'by');
			const restValue = `#ppt_${property}`;
			const keys = frames.length
				? frames
				: ([
						[0, attribute(element, 'from') ?? (property === 'r' || property === 'o' ? '0' : restValue)],
						[
							1,
							attribute(element, 'to') ??
								(by ? (property === 'r' || property === 'o' ? by : `${restValue}+${by}`) : restValue),
						],
					] as [number, string][]);
			return { a: property, ...common, keys };
		}
		case 'animScale':
			return {
				a: 'scale',
				...common,
				by: pairOf(childNamed(element, 'by')) ?? pairOf(childNamed(element, 'to')) ?? [1, 1],
				...(pairOf(childNamed(element, 'from')) ? { from: pairOf(childNamed(element, 'from')) } : {}),
			};
		case 'animRot':
			return { a: 'spin', ...common, by: [(numberAttribute(element, 'by') ?? numberAttribute(element, 'to') ?? 0) / 60000, 0] };
		case 'animMotion':
			return attribute(element, 'path')
				? { a: 'path', ...common, way: attribute(element, 'path')!.replace(/E\s*$/i, '').trim() }
				: undefined;
		case 'cmd': {
			const command = attribute(element, 'cmd') ?? '';
			return { a: /^playFrom/.test(command) ? 'play' : /^stop/.test(command) ? 'stop' : 'pause', ...common };
		}
		default:
			return undefined;
	}
}
/** A thing's effect: what it does to every target that it names. */
function readEffect(element: Xml, start: number): Effect[] {
	const timeNode = childNamed(element, 'cTn');
	const begin = start + delayOf(timeNode);
	const byTarget = new Map<string, Effect>();
	const presetClass = attribute(timeNode, 'presetClass') ?? 'verb';
	for (const child of childrenOf(element)) {
		const target = descendantAt(child, 'cBhvr', 'tgtEl', 'spTgt');
		const act = target && readAct(child);
		const shapeId = numberAttribute(target, 'spid');
		if (!act || shapeId === undefined) {
			continue;
		}
		const range = descendantAt(target, 'txEl', 'pRg');
		const paras = range && ([numberAttribute(range, 'st') ?? 0, numberAttribute(range, 'end') ?? 0] as [number, number]);
		const formOnly = !!childNamed(target, 'bg');
		const key = `${shapeId} ${paras?.join() ?? formOnly}`;
		let effect = byTarget.get(key);
		if (!effect) {
			byTarget.set(
				key,
				(effect = {
					i: shapeId,
					k: presetClass,
					at: begin,
					ms: 0,
					acts: [],
					...(paras ? { p: paras } : {}),
					...(formOnly ? { bg: true as const } : {}),
					...repetition(timeNode),
				}),
			);
		}
		effect.acts.push(act);
		effect.ms = Math.max(effect.ms, act.at + act.ms * (act.times && act.times > 0 ? act.times : 1) * (act.back ? 2 : 1));
	}
	return [...byTarget.values()];
}
const nodeType = (element: Xml): string => attribute(childNamed(element, 'cTn'), 'nodeType') ?? '';
function readSteps(sequence: Xml): Step[] {
	return childrenOf(sequence)
		.map((click): Step => {
			const effects: Effect[] = [];
			let auto: boolean | undefined;
			const collect = (element: Xml, start: number): void => {
				const timeNode = childNamed(element, 'cTn');
				if (attribute(timeNode, 'presetClass') !== undefined || /Effect$/.test(nodeType(element))) {
					auto ??= !/^click/.test(nodeType(element));
					effects.push(...readEffect(element, start));
					return;
				}
				const begin = start + delayOf(timeNode);
				childrenOf(element).forEach(child => {
					if (/^(par|seq|excl)$/.test(localName(child))) {
						collect(child, begin);
					}
				});
			};
			collect(click, 0);
			return { ...(auto ? { auto: true as const } : {}), fx: effects };
		})
		.filter(step => step.fx.length);
}
export function readMotion(root: Xml): Motion | undefined {
	const motion: Motion = { steps: [], on: [] };
	const findSequences = (element: Xml): void => {
		for (const child of childrenOf(element)) {
			if (localName(child) !== 'seq') {
				findSequences(child);
			} else if (nodeType(child) === 'mainSeq') {
				motion.steps.push(...readSteps(child));
			} else if (nodeType(child) === 'interactiveSeq') {
				const shapeId = numberAttribute(
					childrenNamed(descendantAt(child, 'cTn', 'stCondLst'), 'cond')
						.map(condition => descendantAt(condition, 'tgtEl', 'spTgt'))
						.find(target => target),
					'spid',
				);
				if (shapeId !== undefined) {
					motion.on.push({ i: shapeId, steps: readSteps(child) });
				}
			}
		}
	};
	childrenNamed(descendantAt(root, 'timing', 'tnLst'), 'par').forEach(findSequences);
	return motion.steps.length || motion.on.length ? motion : undefined;
}

// --- where a thing is at a moment of its effect ---

/** How a thing is seen besides its own place: moved in parts of the slide, sized, turned in degrees. */
export interface Pose {
	x: number;
	y: number;
	w: number;
	h: number;
	r: number;
	o: number;
	seen: boolean;
}
export const REST: Pose = { x: 0, y: 0, w: 1, h: 1, r: 0, o: 1, seen: true };
/** A formula of an animation, such as `1+#ppt_w/2`. */
export function reckon(text: string, names: Record<string, number>): number {
	const tokens = text.replace(/#/g, '').match(/\d*\.?\d+(?:e[-+]?\d+)?|[a-z_$][\w.$]*|[-+*/%^(),]/gi) ?? [];
	let pos = 0;
	const sum = (): number => {
		let value = product();
		while (tokens[pos] === '+' || tokens[pos] === '-') {
			value = tokens[pos++] === '+' ? value + product() : value - product();
		}
		return value;
	};
	const product = (): number => {
		let value = power();
		while (tokens[pos] === '*' || tokens[pos] === '/' || tokens[pos] === '%') {
			const operator = tokens[pos++];
			const right = power();
			value = operator === '*' ? value * right : operator === '/' ? value / (right || 1) : value % (right || 1);
		}
		return value;
	};
	const power = (): number => {
		const value = one();
		if (tokens[pos] === '^') {
			pos++;
			return value ** power();
		}
		return value;
	};
	const one = (): number => {
		const token = tokens[pos++];
		if (token === undefined) {
			return 0;
		}
		if (token === '-') {
			return -one();
		}
		if (token === '+') {
			return one();
		}
		if (token === '(') {
			const value = sum();
			pos++;
			return value;
		}
		if (/^[\d.]/.test(token)) {
			return Number(token);
		}
		if (tokens[pos] === '(') {
			pos++;
			const args = [sum()];
			while (tokens[pos] === ',') {
				pos++;
				args.push(sum());
			}
			pos++;
			const fn = (Math as unknown as Record<string, (...values: number[]) => number>)[
				({ ln: 'log', deg: '', rad: '' } as Record<string, string>)[token] ?? token
			];
			return typeof fn === 'function' ? fn(...args) : args[0];
		}
		return token === 'pi' ? Math.PI : token === 'e' ? Math.E : (names[token] ?? 0);
	};
	const result = sum();
	return Number.isFinite(result) ? result : 0;
}
const ease = (share: number, soft: [number, number] | undefined): number => {
	if (!soft || !(soft[0] + soft[1])) {
		return share;
	}
	const [accel, decel] = soft[0] + soft[1] > 1 ? [soft[0] / (soft[0] + soft[1]), soft[1] / (soft[0] + soft[1])] : soft;
	const topSpeed = 1 / (1 - accel / 2 - decel / 2);
	return share < accel
		? (topSpeed * share * share) / 2 / accel
		: share <= 1 - decel
			? topSpeed * (share - accel / 2)
			: 1 - (topSpeed * (1 - share) ** 2) / 2 / (decel || 1);
};
/** The thing at `ms` of its effect; `box` is its middle and size in parts of the slide, `way` a point on the way it goes, from 0 to 1. */
export function poseAt(
	effect: Effect,
	ms: number,
	was: Pose,
	box: { x: number; y: number; w: number; h: number },
	pointOnWay: (act: Act, share: number) => [number, number],
): Pose {
	const pose = { ...was };
	const names = {
		ppt_x: box.x + was.x,
		ppt_y: box.y + was.y,
		ppt_w: box.w * was.w,
		ppt_h: box.h * was.h,
		ppt_r: was.r,
		'style.rotation': was.r,
		r: was.r,
	};
	for (const act of effect.acts) {
		const duration = act.ms || 1e-6;
		const elapsed = (ms - act.at) / duration;
		if (elapsed < 0) {
			if (act.a === 'fade' && !act.out) {
				pose.o = 0;
			}
			continue;
		}
		const runs = (act.times && act.times > 0 ? act.times : act.times ? Infinity : 1) * (act.back ? 2 : 1);
		const done = Math.min(elapsed, runs);
		let share = done >= runs ? (act.back || runs % 1 ? (runs % 2) % 1 : 1) : done % 1;
		if (act.back && Math.floor(done) % 2 === 1 && done < runs) {
			share = 1 - share;
		}
		share = ease(share, act.soft);
		switch (act.a) {
			case 'show':
				pose.seen = true;
				break;
			case 'hide':
				pose.seen = false;
				break;
			case 'fade':
				pose.o = act.out ? was.o * (1 - share) : (was.o || 1) * share;
				break;
			case 'scale': {
				const [fromX, fromY] = act.from ?? [1, 1];
				pose.w = was.w * (fromX + (act.by![0] - fromX) * share);
				pose.h = was.h * (fromY + (act.by![1] - fromY) * share);
				break;
			}
			case 'spin':
				pose.r = was.r + act.by![0] * share;
				break;
			case 'path': {
				const [dx, dy] = pointOnWay(act, share);
				pose.x = was.x + dx;
				pose.y = was.y + dy;
				break;
			}
			case 'x':
			case 'y':
			case 'w':
			case 'h':
			case 'r':
			case 'o': {
				const keys = act.keys!;
				let index = keys.length - 1;
				while (index > 0 && keys[index][0] > share) {
					index--;
				}
				const [time, value, formula] = keys[index];
				const next = keys[index + 1];
				const valueOf = (text: string) => reckon(text, names);
				const between = next
					? valueOf(value) + ((valueOf(next[1]) - valueOf(value)) * (share - time)) / (next[0] - time || 1)
					: valueOf(value);
				const result = formula ? reckon(formula, { ...names, $: between }) : between;
				if (act.a === 'x') {
					pose.x = result - box.x;
				} else if (act.a === 'y') {
					pose.y = result - box.y;
				} else if (act.a === 'w') {
					pose.w = result / (box.w || 1);
				} else if (act.a === 'h') {
					pose.h = result / (box.h || 1);
				} else if (act.a === 'r') {
					pose.r = result;
				} else {
					pose.o = result;
				}
				break;
			}
			default:
				break;
		}
	}
	return pose;
}
