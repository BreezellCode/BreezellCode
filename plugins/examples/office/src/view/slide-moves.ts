import type { EffectEdit, EffectInfo, Start } from '../slides/stage';
import { el, keepTypingInField, Item as Entry, menu, t, tool } from './kit';
import type { View } from './slides';

type Class = 'entr' | 'emph' | 'exit' | 'path';
const KINDS: Record<Class, string[]> = {
	entr: ['appear', 'fade', 'fly', 'float', 'wipe', 'zoom'],
	emph: ['pulse', 'spin', 'grow'],
	exit: ['appear', 'fade', 'fly', 'float', 'wipe', 'zoom'],
	path: ['l', 'r', 'u', 'd'],
};
const STARTS: Start[] = ['click', 'with', 'after'];

/** The animations of the slide in their order, beside it. */
export class Moves {
	readonly box = el('div', { class: 'moves', hidden: true });
	private at?: number;
	constructor(private readonly view: View) {}
	get shown(): boolean {
		return !this.box.hidden;
	}
	toggle(on = !this.shown): void {
		this.box.hidden = !on;
		if (on && this.view.phone) {
			this.view.speaking.hidden = true; /* they have one place there */
		}
		this.show();
		this.view.fit();
		this.view.updateBar();
	}
	private get list(): EffectInfo[] {
		return this.view.look?.motions ?? [];
	}
	/** The list is written as a whole: those that stay are named by their number. */
	private write(list: EffectEdit[]): void {
		const { view: view } = this;
		if (view.readOnly) {
			return;
		}
		void view.leave().then(() => view.run({ t: 'motion', s: view.slideId, list }));
	}
	private change(index: number, changes: Partial<EffectEdit>): void {
		this.write(this.list.map((effect, position) => ({ k: effect.k, ...(position === index ? changes : {}) })));
	}
	private move(index: number, by: number): void {
		const edits = this.list.map(effect => ({ k: effect.k }));
		const target = index + by;
		if (target < 0 || target >= edits.length) {
			return;
		}
		[edits[index], edits[target]] = [edits[target], edits[index]];
		this.at = target;
		this.write(edits);
	}
	/** What is selected gets an effect; several things move together. */
	private add(effectClass: Class, kind: string, byParagraph: boolean): void {
		const items = this.view.selected.filter(item => item.i && !item.id.includes('.'));
		if (!items.length) {
			return;
		}
		this.at = this.list.length;
		this.write([
			...this.list.map(effect => ({ k: effect.k })),
			...items.map((item, index): EffectEdit => ({
				i: item.i,
				cls: effectClass,
				...(effectClass === 'path' ? { dir: kind as 'l' } : { kind }),
				start: index ? 'with' : 'click',
				...(byParagraph && item.b ? { paras: byParagraph } : {}),
			})),
		]);
	}
	/** The effects to choose from, by what they do. */
	items(): Entry[] {
		const { view: view } = this;
		const isOff = view.readOnly || !view.selected.some(item => item.i && !item.id.includes('.'));
		const hasLines =
			view.selected.length === 1 && (view.selected[0].b?.paras.filter(paragraph => paragraph.runs.length).length ?? 0) > 1;
		return [
			...(Object.keys(KINDS) as Class[]).flatMap((effectClass): Entry[] => [
				...KINDS[effectClass].map(kind => ({
					text: `${t(`slides.fx.${effectClass}`)}: ${t(`slides.fx.${kind}`)}`,
					off: isOff,
					act: () => this.add(effectClass, kind, false),
				})),
				'-',
			]),
			{ text: t('slides.fx.lines'), off: isOff || !hasLines, act: () => this.add('entr', 'fade', true) },
		];
	}
	/** Marks the effects of what is selected on the slide. */
	chosen(): void {
		if (!this.shown) {
			return;
		}
		const itemNumbers = new Set(this.view.selected.map(item => item.i));
		this.box.querySelectorAll<HTMLElement>('.fx').forEach(row => row.classList.toggle('own', itemNumbers.has(+row.dataset.i!)));
		const addButton = this.box.querySelector<HTMLButtonElement>('.addfx');
		if (addButton) {
			addButton.disabled = this.view.readOnly || !itemNumbers.size;
		}
	}
	/** What can be set for the effect that is open. */
	private settings(effect: EffectInfo, index: number): HTMLElement {
		const { view: view, list } = this;
		const startSelect = el(
			'select',
			{
				class: 'pick',
				'aria-label': t('slides.fx.start'),
				disabled: view.readOnly,
				onchange: () => this.change(index, { start: startSelect.value as Start }),
			},
			...STARTS.map(start => el('option', { value: start, selected: start === effect.start }, t(`slides.fx.${start}`))),
		);
		return el(
			'div',
			{ class: 'more' },
			el('label', { class: 'row' }, el('span', {}, t('slides.fx.start')), startSelect),
			effect.kind !== 'appear' &&
				this.seconds(t('slides.fx.ms'), effect.ms, duration => this.change(index, { ms: Math.max(1, duration) })),
			this.seconds(t('slides.fx.delay'), effect.delay, delay => this.change(index, { delay })),
			!view.readOnly &&
				el(
					'div',
					{ class: 'row end' },
					tool('up', t('slides.moveUp'), () => this.move(index, -1)),
					tool('down', t('slides.moveDown'), () => this.move(index, 1)),
					tool('trash', t('slides.delete'), () => {
						this.at = undefined;
						this.write(list.filter((_effect, position) => position !== index).map(other => ({ k: other.k })));
					}),
				),
		);
	}
	private seconds(label: string, ms: number, apply: (ms: number) => void): HTMLElement {
		const field = el('input', {
			class: 'field',
			type: 'number',
			min: '0',
			max: '60',
			step: '0.25',
			value: String(Math.round(ms) / 1000),
			'aria-label': label,
			disabled: this.view.readOnly,
		});
		field.addEventListener('keydown', keepTypingInField);
		field.addEventListener('change', () => {
			const value = Number(field.value);
			if (Number.isFinite(value) && value >= 0) {
				apply(Math.round(Math.min(value, 60) * 1000));
			}
		});
		return el('label', { class: 'row' }, el('span', {}, label), field);
	}
	show(): void {
		if (!this.shown) {
			return;
		}
		const { view: view, list } = this;
		const { readOnly: off } = view;
		const back = view.back;
		if (this.at !== undefined && this.at >= list.length) {
			this.at = undefined;
		}
		const addButton = el(
			'button',
			{ class: 'do addfx', type: 'button', onclick: () => menu(this.items(), addButton, back) },
			t('slides.fx.add'),
		);
		let clickCount = 0;
		const rows = list.map((effect, index) => {
			if (effect.start === 'click') {
				clickCount++;
			}
			const item = view.byNumber(effect.i);
			const name = `${item?.n ?? '?'}${effect.p !== undefined ? ` (${effect.p + 1})` : ''}`;
			const description = `${t(`slides.fx.${effect.cls}`)}: ${t(`slides.fx.${effect.kind}`)}`;
			const row = el(
				'div',
				{ class: `fx ${effect.cls} ${index === this.at ? 'on' : ''}` },
				el(
					'button',
					{
						class: 'head',
						type: 'button',
						'aria-expanded': String(index === this.at),
						onclick: () => {
							this.at = index === this.at ? undefined : index;
							if (item && !item.fixed) {
								view.pick([item]);
							}
							this.show();
						},
					},
					el('span', { class: 'no' }, effect.start === 'click' ? String(clickCount) : ''),
					el('span', { class: 'what' }, name, el('small', {}, description)),
				),
			);
			row.dataset.i = String(effect.i);
			if (index === this.at) {
				row.append(this.settings(effect, index));
			}
			return row;
		});
		this.box.replaceChildren(
			el(
				'div',
				{ class: 'top' },
				el('b', {}, t('slides.fx')),
				el('span', { class: 'gap' }),
				tool('play', t('slides.playHere'), () => void view.startShow(true)),
				tool('close', t('ui.close'), () => {
					this.toggle(false);
					back();
				}),
			),
			...(off ? [] : [addButton]),
			list.length ? el('div', { class: 'list' }, ...rows) : el('p', { class: 'quiet-text' }, t('slides.fx.none')),
		);
		this.chosen();
	}
}
