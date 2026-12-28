import { el, openFloating, keepTypingInField, style } from './kit';
import css from './form.css';

/** The small panels with fields that several pages have. */
style(css);
export type AnchorPlace = HTMLElement | { x: number; y: number };
export type Child = Node | string | undefined | false;
/** A small panel by a button; what is in it stays until it is left. */
export function panel(anchor: AnchorPlace, onClose: () => void, title: string, ...rows: Child[]): () => void {
	title = title.replace(/…$/, '');
	const box = el('div', { class: 'panel form', role: 'dialog', 'aria-label': title }, el('b', {}, title), ...rows);
	return openFloating(box, anchor, onClose);
}
export const row = (label: string, ...children: Child[]): HTMLElement => el('label', { class: 'row' }, el('span', {}, label), ...children);
export function numberInput(
	label: string,
	value: number,
	set: (n: number) => void,
	options: { min?: number; max?: number; step?: number } = {},
): HTMLInputElement {
	const field = el('input', {
		class: 'field',
		type: 'number',
		value: String(value),
		min: String(options.min ?? 0),
		...(options.max !== undefined ? { max: String(options.max) } : {}),
		step: String(options.step ?? 1),
		'aria-label': label,
	});
	field.addEventListener('keydown', event => {
		keepTypingInField(event);
		if (event.key === 'Enter') {
			event.preventDefault();
			field.blur();
		}
	});
	field.addEventListener('change', () => {
		const entered = Number(field.value);
		if (field.value.trim() && Number.isFinite(entered)) {
			set(Math.max(options.min ?? 0, Math.min(options.max ?? Infinity, entered)));
		}
	});
	return field;
}
export function select(
	label: string,
	list: readonly (readonly [string, string])[],
	value: string,
	set: (v: string) => void,
): HTMLSelectElement {
	const box = el(
		'select',
		{ class: 'pick', 'aria-label': label, onchange: () => set(box.value) },
		...list.map(([id, name]) => el('option', { value: id, selected: id === value }, name)),
	);
	return box;
}
export function checkRow(label: string, checked: boolean, set: (on: boolean) => void): HTMLElement {
	const box = el('input', { type: 'checkbox', checked: checked, onchange: () => set(box.checked) });
	return el('label', { class: 'check' }, box, el('span', {}, label));
}
export const wideField = (label: string, value: string): HTMLInputElement => {
	const field = el('input', { class: 'field wide', value, spellcheck: false, 'aria-label': label });
	field.addEventListener('keydown', keepTypingInField);
	return field;
};
export const whenEnter = (field: HTMLElement, onEnter: () => void): void =>
	field.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			onEnter();
		}
	});
export const buttonLine = (...children: Child[]): HTMLElement => el('div', { class: 'row end' }, ...children);
export const formButton = (label: string, onClick: () => void, quiet = false): HTMLButtonElement =>
	el('button', { class: `do ${quiet ? 'quiet' : ''}`, type: 'button', onclick: onClick }, label);
/** The numbers in words such as `1-3, 5`, no larger than there are. */
export function parsePages(text: string, count: number): number[] {
	const found = new Set<number>();
	for (const part of text.split(/[,;，、；\s]+/)) {
		const match = /^(\d*)([-–~～]?)(\d*)$/.exec(part);
		if (!match || (!match[1] && !match[3])) {
			continue;
		}
		const first = match[1] ? +match[1] : 1;
		const last = match[2] ? (match[3] ? +match[3] : count) : first;
		for (let i = Math.max(1, Math.min(first, last)); i <= Math.min(count, Math.max(first, last)); i++) {
			found.add(i);
		}
	}
	return [...found].sort((x, y) => x - y);
}
