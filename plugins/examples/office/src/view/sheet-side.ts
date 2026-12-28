import type { Area } from '../engine/formula';
import { colors, el, reportProblem, keepTypingInField, t, tool } from './kit';
import type { Grid } from './sheet';
import { areaName, parseAreas } from './sheet-areas';
import { followMouse } from './drag';
import { dragAsMouse, onPhone } from './touch';

type Kid = Node | string | undefined | false;
/** A panel beside the cells that stays open while people go on in them; one at a time. */
export class Side {
	readonly box = el('aside', { class: 'side', hidden: true });
	/** What is open in it. */ kind = '';
	private onDone?: () => void;
	/** Runs when other cells are selected. */ onSelection?: () => void;
	/** The field that takes the next selected cells. */ waitingField?: HTMLInputElement;
	constructor(private readonly focusCells: () => void) {
		this.box.addEventListener('keydown', event => {
			if (event.key === 'Escape') {
				event.preventDefault();
				this.close();
			}
			keepTypingInField(event);
		});
		this.box.addEventListener('focusin', event =>
			this.waitForCells((event.target as HTMLElement).classList.contains('cells') ? (event.target as HTMLInputElement) : undefined),
		);
		if (onPhone()) {
			dragAsMouse(this.box, target => !!target.closest('.head') && !target.closest('button'));
			this.box.addEventListener('mousedown', event => this.pull(event));
		}
	}
	/** On a phone it comes from below: pulled up it is higher, pulled down it goes. */
	private pull(event: MouseEvent): void {
		if (!(event.target as HTMLElement).closest('.head') || (event.target as HTMLElement).closest('button')) {
			return;
		}
		const room = this.box.parentElement!.clientHeight;
		const from = this.box.offsetHeight + event.clientY;
		let share = this.box.offsetHeight / room;
		followMouse(
			move => {
				share = (from - move.clientY) / room;
				this.box.style.setProperty('--share', String(Math.min(1, Math.max(0.12, share))));
			},
			() => {
				if (share < 0.25) {
					this.close();
				}
			},
		);
	}
	open(kind: string, title: string, children: Kid[], onDone?: () => void): void {
		if (this.kind !== kind) {
			this.onDone?.();
		}
		this.waitingField = undefined;
		if (!this.kind) {
			this.box.style.removeProperty('--share');
		}
		this.kind = this.box.dataset.kind = kind;
		this.onDone = onDone;
		this.onSelection = undefined;
		const scrollTop = this.box.querySelector('.body')?.scrollTop ?? 0;
		this.box.hidden = false;
		document.documentElement.classList.add('beside');
		title = title.replace(/…$/, '');
		this.box.setAttribute('aria-label', title);
		const body = el('div', { class: 'body' }, ...children);
		this.box.replaceChildren(
			el(
				'div',
				{ class: 'head' },
				el('b', {}, title),
				tool('close', t('ui.close'), () => this.close()),
			),
			body,
		);
		body.scrollTop = scrollTop;
	}
	close(): void {
		if (!this.kind) {
			return;
		}
		const onDone = this.onDone;
		this.kind = '';
		this.onDone = this.onSelection = undefined;
		this.waitingField = undefined;
		this.box.hidden = true;
		document.documentElement.classList.remove('beside');
		this.box.replaceChildren();
		onDone?.();
		this.focusCells();
	}
	private waitForCells(field: HTMLInputElement | undefined): void {
		this.waitingField?.classList.remove('taking');
		this.waitingField = field;
		field?.classList.add('taking');
	}
	/** The cells people selected go into the field that waits for them. */
	takeCells(text: string, isLast: boolean): void {
		const field = this.waitingField;
		if (!field) {
			return;
		}
		if (field.value !== text) {
			field.value = text;
			field.dataset.new = '1';
		}
		if (isLast && field.dataset.new) {
			delete field.dataset.new;
			field.dispatchEvent(new Event('change'));
		}
	}
}
export const labelled = (label: string, ...children: Kid[]): HTMLElement => el('label', { class: 'f' }, el('span', {}, label), ...children);
export const section = (title: string, ...children: Kid[]): HTMLElement => el('section', {}, el('h4', {}, title), ...children);
export function choiceField(
	list: readonly (readonly [string, string])[],
	value: string,
	onChange: (v: string) => void,
	label = '',
): HTMLSelectElement {
	const box = el(
		'select',
		{ class: 'pick', 'aria-label': label || undefined, onchange: () => onChange(box.value) },
		...list.map(([id, name]) => el('option', { value: id }, name)),
	);
	box.value = value;
	return box;
}
export function checkbox(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
	const box = el('input', { type: 'checkbox', checked: value, onchange: () => onChange(box.checked) });
	return el('label', { class: 'c' }, box, el('span', {}, label));
}
/** A line of text that tells when it was changed. */
export function textField(value: string, onChange: (v: string) => void, attributes: Record<string, unknown> = {}): HTMLInputElement {
	const field = el('input', {
		class: 'field',
		value,
		spellcheck: false,
		...attributes,
		onchange: () => onChange(field.value),
		onkeydown: (event: KeyboardEvent) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				field.blur();
				field.focus();
			}
		},
	});
	return field;
}
/** A field for cells: while it has the focus, what is selected in the sheet goes into it. `isWritten`: more often something is typed. */
export const cellsField = (
	value: string,
	onChange: (v: string) => void,
	attributes: Record<string, unknown> = {},
	isWritten = false,
): HTMLInputElement => {
	const field = textField(value, onChange, attributes);
	field.classList.add('cells');
	field.title = t('sheet.takeCells');
	if (onPhone() && !isWritten) {
		typeOnSecondTap(field);
	}
	return field;
};
/** The first tap waits for cells that a finger selects, without a keyboard over them; one more brings it, to write them. */
function typeOnSecondTap(field: HTMLInputElement): void {
	let isTapped = false;
	const waitForFinger = () => {
		isTapped = false;
		field.inputMode = 'none';
	};
	field.addEventListener('click', () => {
		if (isTapped && field.inputMode === 'none') {
			/* a phone asks for the kind of keyboard when a field is come to */
			field.removeEventListener('blur', waitForFinger);
			field.blur();
			field.inputMode = 'text';
			field.focus();
			field.addEventListener('blur', waitForFinger);
		}
		isTapped = true;
	});
	field.addEventListener('blur', waitForFinger);
	waitForFinger();
}
/** A button that shows a colour and lets people pick another, or none. */
export const colorField = (value: string | undefined, noneLabel: string, onPick: (color: string | null) => void): HTMLElement => {
	const button = el('button', {
		class: 'hue',
		type: 'button',
		title: t('sheet.color'),
		'aria-label': t('sheet.color'),
		onclick: () => colors(button, noneLabel, onPick),
	});
	button.style.background = value ?? 'transparent';
	return button;
};
/** A field for the cells a rule is for: several areas, with spaces or commas between them. */
export const areasField = (grid: Grid, areas: readonly Area[], onChange: (areas: Area[]) => void): HTMLInputElement =>
	cellsField(areas.map(areaName).join(' '), typed => {
		const changed = parseAreas(grid, typed);
		if (changed) {
			onChange(changed);
		} else {
			reportProblem(t('problem.badRange', typed));
		}
	});
export const actionRow = (...children: Kid[]): HTMLElement => el('div', { class: 'row end' }, ...children);
export const actionButton = (label: string, onClick: () => void, quiet = false): HTMLElement =>
	el('button', { class: `do ${quiet ? 'quiet' : ''}`, type: 'button', onclick: onClick }, label);
