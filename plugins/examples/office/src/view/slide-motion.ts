import type { Item, Scene } from '../slides/deck';
import { Act, Effect, Pose, poseAt, REST, Step, Turn } from '../slides/motion';
import { el } from './kit';
import { SVG_NAMESPACE } from './slide-draw';
import type { Films } from './slide-film';

export const wantsNoMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
const SIDES: Record<string, [number, number]> = {
	l: [-1, 0],
	r: [1, 0],
	u: [0, -1],
	d: [0, 1],
	lu: [-1, -1],
	ld: [-1, 1],
	ru: [1, -1],
	rd: [1, 1],
};
const KNOWS_MOVES = CSS.supports('translate', '0px');
/** What an element's transform says without the animations. */
const ownTransforms = new WeakMap<Element, string>();
interface Moves {
	translate?: string | string[];
	rotate?: string | string[];
	scale?: string | string[];
}
/** Properties of their own for moving, turning and sizing; for an engine without them (before Chromium 104) in front of the element's own transform. */
function fitting<T extends Moves>(element: HTMLElement, moves: T): T {
	if (KNOWS_MOVES) {
		return moves;
	}
	const { translate, rotate, scale, ...others } = moves;
	const own = ownTransforms.get(element) ?? element.style.transform;
	const step = (index: number) => {
		const text = (name: string, value: string | string[] | undefined) => {
			const now = Array.isArray(value) ? value[index] : value;
			return now && `${name}(${now.split(' ').join()})`;
		};
		return [text('translate', translate), text('rotate', rotate), text('scale', scale), own].filter(Boolean).join(' ') || 'none';
	};
	const list = [translate, rotate, scale].find(Array.isArray);
	return { ...others, transform: list ? list.map((_value, index) => step(index)) : step(0) } as unknown as T;
}

/** Uncovers a box from one side: the box comes in and what is in it goes the other way by as much, so it stands still. */
function wipe(
	box: HTMLElement,
	inner: HTMLElement,
	x: number,
	y: number,
	timing: KeyframeAnimationOptions,
	isLeaving = false,
): Animation[] {
	const boxPath = [`${x}px ${y}px`, '0px 0px'];
	const innerPath = [`${-x}px ${-y}px`, '0px 0px'];
	return [
		box.animate(fitting(box, { translate: isLeaving ? boxPath.reverse() : boxPath }), timing),
		inner.animate(fitting(inner, { translate: isLeaving ? innerPath.reverse() : innerPath }), timing),
	];
}

/** Brings a slide on over the one before it. Both are boxes of the same size in one place, what they show is their first child. */
export async function turnTo(before: HTMLElement | undefined, next: HTMLElement, transition: Turn | undefined): Promise<void> {
	if (!before || !transition || !transition.ms || transition.k === 'cut' || transition.k === 'none' || wantsNoMotion()) {
		return;
	}
	const width = next.clientWidth;
	const height = next.clientHeight;
	const timing: KeyframeAnimationOptions = { duration: transition.ms, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'both' };
	const [dx, dy] = SIDES[transition.dir ?? 'l'] ?? SIDES.l;
	const animations: Animation[] = [];
	let twin: HTMLElement | undefined;
	switch (transition.k) {
		case 'push':
			animations.push(
				next.animate(fitting(next, { translate: [`${-dx * width}px ${-dy * height}px`, '0px 0px'] }), timing),
				before.animate(fitting(before, { translate: ['0px 0px', `${dx * width}px ${dy * height}px`] }), timing),
			);
			break;
		case 'cover':
			animations.push(next.animate(fitting(next, { translate: [`${-dx * width}px ${-dy * height}px`, '0px 0px'] }), timing));
			break;
		case 'pull':
			next.after(before);
			animations.push(before.animate(fitting(before, { translate: ['0px 0px', `${dx * width}px ${dy * height}px`] }), timing));
			break;
		case 'wipe':
			animations.push(...wipe(next, next.firstElementChild as HTMLElement, -dx * width, -dy * height, timing));
			break;
		case 'split': {
			const isHorizontal = transition.dir?.[0] === 'h';
			const opens = !transition.dir?.endsWith('in');
			const makeHalf = (isFirst: boolean): [HTMLElement, HTMLElement] => {
				const inner = next.firstElementChild!.cloneNode(true) as HTMLElement;
				const leaf = el('div', { class: 'leaf half' }, inner);
				const start = isFirst ? 0 : 0.5;
				leaf.style.cssText = isHorizontal
					? `left:0;width:${width}px;top:${start * height}px;height:${height / 2}px`
					: `top:0;height:${height}px;left:${start * width}px;width:${width / 2}px`;
				inner.style.margin = isHorizontal ? `${-start * height}px 0 0` : `0 0 0 ${-start * width}px`;
				return [leaf, inner];
			};
			const firstHalf = makeHalf(true);
			const secondHalf = makeHalf(false);
			const shift = (opens ? 1 : -1) / 2;
			twin = el('div', { class: 'leaf' }, firstHalf[0], secondHalf[0]);
			next.before(twin);
			next.style.visibility = 'hidden';
			twin.style.overflow = 'visible';
			animations.push(
				...wipe(...firstHalf, isHorizontal ? 0 : shift * width, isHorizontal ? shift * height : 0, timing),
				...wipe(...secondHalf, isHorizontal ? 0 : -shift * width, isHorizontal ? -shift * height : 0, timing),
			);
			break;
		}
		case 'zoom':
			animations.push(next.animate(fitting(next, { scale: [transition.dir === 'in' ? '1.6' : '.3', '1'], opacity: [0, 1] }), timing));
			break;
		case 'flip':
			animations.push(
				before.animate(
					{
						transform: [`perspective(${2 * width}px) rotateY(0)`, `perspective(${2 * width}px) rotateY(${dx * 90}deg)`],
						easing: 'ease-in',
					},
					{ ...timing, duration: transition.ms / 2 },
				),
				next.animate(
					{
						transform: [`perspective(${2 * width}px) rotateY(${-dx * 90}deg)`, `perspective(${2 * width}px) rotateY(0)`],
						easing: 'ease-out',
					},
					{ ...timing, duration: transition.ms / 2, delay: transition.ms / 2 },
				),
			);
			break;
		case 'black':
			animations.push(
				before.animate({ opacity: [1, 0] }, { ...timing, duration: transition.ms / 2 }),
				next.animate({ opacity: [0, 1] }, { ...timing, duration: transition.ms / 2, delay: transition.ms / 2 }),
			);
			break;
		default:
			animations.push(next.animate({ opacity: [0, 1] }, timing));
	}
	const finish = () => {
		animations.forEach(animation => animation.cancel());
		twin?.remove();
		next.style.visibility = '';
	};
	flying.add(finish);
	await Promise.all(animations.map(animation => animation.finished)).catch(() => {});
	flying.delete(finish);
	finish();
}
const flying = new Set<() => void>();
/** Ends a transition that is still going on. */
export const finishTransitions = (): void => {
	flying.forEach(finish => finish());
	flying.clear();
};

interface Target {
	e: HTMLElement;
	pose: Pose;
	/** Clip and content, when something is wiped. */ box?: [HTMLElement, HTMLElement];
}
/** Plays what is animated on a slide, one click after the other. */
export class Player {
	private readonly targets = new Map<string, Target[]>();
	private at = 0;
	private run: Animation[] = [];
	private waits: number[] = [];
	private readonly begun = new Map<number, number>();
	private readonly items = new Map<number, Item>();
	constructor(
		private readonly slide: HTMLElement,
		private readonly scene: Scene,
		private readonly w: number,
		private readonly h: number,
		private readonly films: Films,
	) {
		const addItems = (items: Item[]) =>
			items.forEach(item => {
				if (!this.items.has(item.i)) {
					this.items.set(item.i, item);
				}
				addItems(item.kids ?? []);
			});
		addItems(scene.items.filter(item => !/^[ml]/.test(item.id)));
		this.reset();
	}
	private get steps(): Step[] {
		return this.scene.motion?.steps ?? [];
	}
	get left(): number {
		return this.steps.length - this.at;
	}
	/** The things a step moves; a paragraph is one of its own. */
	private of(effect: Effect): Target[] {
		const key = `${effect.i} ${effect.p?.join() ?? !!effect.bg}`;
		let targets = this.targets.get(key);
		if (targets) {
			return targets;
		}
		const element = this.slide.querySelector<HTMLElement>(`.item[data-i="${effect.i}"]`);
		const body = element?.querySelector(':scope > .tx > .body, :scope > .clip .body');
		const elements = !element
			? []
			: effect.p
				? [...(body?.querySelectorAll<HTMLElement>('.p') ?? [])].slice(effect.p[0], effect.p[1] + 1)
				: effect.bg
					? [element.querySelector<HTMLElement>('.out') ?? element]
					: [element];
		for (const element of elements) {
			ownTransforms.set(element, ownTransforms.get(element) ?? element.style.transform);
		}
		this.targets.set(key, (targets = elements.map(element => ({ e: element, pose: REST }))));
		return targets;
	}
	private box(element: HTMLElement): { x: number; y: number; w: number; h: number } {
		const bounds = this.slide.getBoundingClientRect();
		let x = element.offsetLeft + element.offsetWidth / 2;
		let y = element.offsetTop + element.offsetHeight / 2;
		for (
			let parent = element.offsetParent as HTMLElement | null;
			parent && parent !== this.slide && this.slide.contains(parent);
			parent = parent.offsetParent as HTMLElement | null
		) {
			x += parent.offsetLeft;
			y += parent.offsetTop;
		}
		if (!element.offsetWidth && !(element instanceof HTMLElement)) {
			const rect = (element as Element).getBoundingClientRect();
			const scale = bounds.width / this.w;
			return {
				x: (rect.left + rect.width / 2 - bounds.left) / scale / this.w,
				y: (rect.top + rect.height / 2 - bounds.top) / scale / this.h,
				w: rect.width / scale / this.w,
				h: rect.height / scale / this.h,
			};
		}
		return { x: x / this.w, y: y / this.h, w: element.offsetWidth / this.w, h: element.offsetHeight / this.h };
	}
	private css(pose: Pose): Record<string, string> {
		return {
			translate: `${(pose.x * this.w).toFixed(2)}px ${(pose.y * this.h).toFixed(2)}px`,
			scale: `${pose.w.toFixed(4)} ${pose.h.toFixed(4)}`,
			rotate: `${pose.r.toFixed(2)}deg`,
			opacity: String(+Math.min(1, Math.max(0, pose.o)).toFixed(3)),
			visibility: pose.seen ? 'visible' : 'hidden',
		};
	}
	private wear(target: Target): void {
		const isAtRest = target.pose === REST;
		Object.assign(
			target.e.style,
			fitting(
				target.e,
				isAtRest
					? { translate: '', scale: '', rotate: '', opacity: '', visibility: '' }
					: { ...this.css(target.pose), ...(target.pose.seen ? { visibility: '' } : {}) },
			),
		);
	}
	/** As the slide is before anything has begun: what comes later is not seen yet. */
	private reset(): void {
		this.stop();
		this.at = 0;
		this.begun.clear();
		const seen = new Set<string>();
		for (const targets of this.targets.values()) {
			targets.forEach(target => {
				target.pose = REST;
				this.wear(target);
			});
		}
		for (const step of [...this.steps, ...(this.scene.motion?.on.flatMap(trigger => trigger.steps) ?? [])]) {
			for (const effect of step.fx) {
				const key = `${effect.i} ${effect.p?.join() ?? !!effect.bg}`;
				const firstShown = effect.acts.find(act => act.a === 'show' || act.a === 'hide');
				if (!firstShown || seen.has(key)) {
					continue;
				}
				seen.add(key);
				if (firstShown.a === 'show') {
					this.of(effect).forEach(target => {
						target.pose = { ...REST, seen: false };
						this.wear(target);
					});
				}
			}
		}
	}
	private stop(): void {
		this.waits.forEach(clearTimeout);
		this.waits = [];
		this.run.forEach(animation => animation.cancel());
		this.run = [];
	}
	private way(act: Act, progress: number): [number, number] {
		let known = motionPaths.get(act);
		if (!known) {
			const path = document.createElementNS(SVG_NAMESPACE, 'path');
			path.setAttribute(
				'd',
				act
					.way!.replace(/[Ee]\s*$/, '')
					.replace(/([\d.])\s*[Ee]\s*(?=[A-Za-z]|$)/g, '$1')
					.replace(/-?\d*\.?\d+(?:e-?\d+)?/gi, number => String(+number * 1000)),
			);
			motionPaths.set(act, (known = { path, l: path.getTotalLength() }));
		}
		const point = known.path.getPointAtLength(known.l * progress);
		return [point.x / 1000, point.y / 1000];
	}
	private play(effect: Effect, quick: boolean): void {
		for (const act of effect.acts) {
			if ((act.a === 'play' || act.a === 'stop' || act.a === 'pause') && !quick) {
				const item = this.items.get(effect.i);
				const element = this.slide.querySelector<HTMLElement>(`.item[data-i="${effect.i}"]`);
				if (item?.mv && element) {
					this.waits.push(window.setTimeout(() => this.films.act(element, item, act.a as 'play'), effect.at + act.at));
				}
			}
		}
		if (effect.acts.every(act => /^(play|stop|pause)$/.test(act.a))) {
			return;
		}
		for (const target of this.of(effect)) {
			const poseBefore = target.pose;
			const box = this.box(target.e);
			const poseAfter = (ms: number) => poseAt(effect, ms, poseBefore, box, (act, progress) => this.way(act, progress));
			const forever = effect.times === -1 || effect.acts.some(act => act.times === -1);
			const times = effect.times && effect.times > 0 ? effect.times : 1;
			target.pose = poseAfter(effect.back ? 0 : effect.ms + 1);
			if (effect.k === 'emph' && effect.back) {
				target.pose = { ...poseBefore };
			}
			const wipeAct = effect.acts.find(act => act.a === 'wipe');
			if (wipeAct?.out && !effect.acts.some(act => act.a === 'hide')) {
				target.pose = { ...target.pose, seen: false };
			}
			if (quick || wantsNoMotion()) {
				this.wear(target);
				continue;
			}
			const duration = Math.max(1, effect.ms);
			const isPlain = effect.acts.every(
				act => /^(show|hide|fade|wipe|play|stop|pause)$/.test(act.a) && !act.soft && !(act.at && act.ms),
			);
			const frameCount = isPlain ? 1 : Math.min(120, Math.max(8, Math.round(duration / 16)));
			const frames = Array.from({ length: frameCount + 1 }, (_frame, index): Keyframe => {
				const pose = poseAfter(index === frameCount ? duration : (duration * index) / frameCount);
				return {
					...fitting(target.e, this.css({ ...pose, seen: pose.seen || (effect.k === 'exit' && index < frameCount) })),
					offset: index / frameCount,
				};
			});
			const timing: KeyframeAnimationOptions = {
				duration,
				delay: effect.at,
				fill: 'both',
				iterations: forever ? Infinity : times,
				direction: effect.back ? 'alternate' : 'normal',
			};
			if (effect.back && Number.isFinite(timing.iterations)) {
				timing.iterations = times * 2;
			}
			if (wipeAct && target.e instanceof HTMLElement) {
				const direction = wipeAct.out ? -1 : 1;
				const width = target.e.offsetWidth;
				const height = target.e.offsetHeight;
				const [clipBox, content] = (target.box ??= clip(target.e, !!effect.p));
				const [x, y] = (
					{ left: [-1, 0], right: [1, 0], up: [0, -1], top: [0, -1], down: [0, 1], bottom: [0, 1] } as Record<
						string,
						[number, number]
					>
				)[wipeAct.dir ?? 'left'] ?? [-1, 0];
				const room = effect.p ? 0 : 2 * EDGE;
				this.run.push(
					...wipe(
						clipBox,
						content,
						direction * x * (width + room),
						direction * y * (height + room),
						{ duration: wipeAct.ms || 1, delay: effect.at + wipeAct.at, fill: 'both' },
						!!wipeAct.out,
					),
				);
			}
			const animation = target.e.animate(frames, timing);
			this.run.push(animation);
			if (!forever) {
				void animation.finished
					.then(() => {
						this.wear(target);
						if (this.run.includes(animation)) {
							animation.cancel();
						}
					})
					.catch(() => {});
			}
		}
	}
	/** Everything that is moving comes to its end. */
	private settle(): boolean {
		const isRunning = this.run.some(
			animation => animation.playState === 'running' && animation.effect!.getComputedTiming().endTime !== Infinity,
		);
		if (isRunning || this.waits.length) {
			this.run.forEach(animation => {
				try {
					animation.finish();
				} catch {
					animation.cancel();
				}
			});
			this.stop();
			for (const targets of this.targets.values()) {
				targets.forEach(target => this.wear(target));
			}
		}
		return isRunning;
	}
	private start(step: Step, quick = false): number {
		this.settle();
		step.fx.forEach(effect => this.play(effect, quick));
		return Math.max(
			0,
			...step.fx.map(
				effect =>
					effect.at +
					(effect.times === -1 || effect.acts.some(act => act.times === -1)
						? 0
						: effect.ms * (effect.times ?? 1) * (effect.back ? 2 : 1)),
			),
		);
	}
	private after = 0;
	/** Starts what one click starts, and all that follows by itself. False: nothing is left on this slide. */
	next(): boolean {
		clearTimeout(this.after);
		const step = this.steps[this.at];
		if (!step) {
			return false;
		}
		this.at++;
		const ms = this.start(step);
		this.follow(ms);
		return true;
	}
	private follow(ms: number): void {
		if (this.steps[this.at]?.auto) {
			this.after = window.setTimeout(() => this.next(), ms);
		}
	}
	/** What starts by itself when the slide is there. */
	begin(): void {
		if (this.steps[0]?.auto) {
			this.next();
		}
	}
	/** Goes back to how it was before the last click. */
	back(): boolean {
		clearTimeout(this.after);
		let target = this.at - 1;
		while (target > 0 && this.steps[target]?.auto) {
			target--;
		}
		if (this.at <= 0 || (target === 0 && this.steps[0]?.auto)) {
			return false;
		}
		this.goTo(target);
		return true;
	}
	goTo(count: number): void {
		this.reset();
		for (let index = 0; index < Math.min(count, this.steps.length); index++) {
			this.start(this.steps[index], true);
		}
		this.at = Math.min(count, this.steps.length);
	}
	end(): void {
		this.goTo(this.steps.length);
	}
	/** A click on a thing that others wait for. */
	press(itemNumber: number): boolean {
		const trigger = this.scene.motion?.on.find(entry => entry.i === itemNumber);
		if (!trigger?.steps.length) {
			return false;
		}
		const turn = this.begun.get(itemNumber) ?? 0;
		this.begun.set(itemNumber, (turn + 1) % trigger.steps.length);
		this.start(trigger.steps[turn]);
		return true;
	}
	close(): void {
		clearTimeout(this.after);
		this.stop();
		this.films.quiet(this.slide);
	}
}
const motionPaths = new WeakMap<Act, { path: SVGPathElement; l: number }>();
const EDGE = 24;
/** Puts a clip around what a shape holds, or around a paragraph; shadows and lines at the edge have a little room. */
function clip(element: HTMLElement, isParagraph: boolean): [HTMLElement, HTMLElement] {
	const inner = el('div');
	const box = el('div', { class: 'clip' }, inner);
	box.style.overflow = 'hidden';
	box.style.overflow = 'clip'; /* not known to Safari 15 */
	if (isParagraph) {
		element.replaceWith(box);
		inner.append(element);
	} else {
		box.style.cssText += `position:absolute;inset:${-EDGE}px`;
		inner.style.cssText = `position:absolute;inset:${EDGE}px`;
		inner.append(...element.childNodes);
		element.append(box);
	}
	return [box, inner];
}
