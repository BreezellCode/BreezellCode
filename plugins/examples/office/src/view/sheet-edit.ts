import type { Area } from '../engine/formula';
import { ask, call, el, reportProblem, Failed, openFloating, t } from './kit';
import type { Grid } from './sheet';
import { areaName, oneCell } from './sheet-areas';
import { Info, PLAIN_LOOK } from './sheet-data';
import { functionHint } from './sheet-functions';
import type { SheetOp } from '../engine/ops';
import { onPhone } from './touch';

/** What is being typed into a cell. */
export interface Edit {
	s: number;
	r: number;
	c: number;
	was: string;
	/** Begun by typing, so that arrows leave the cell. */ typed: boolean;
	/** It goes on in the bar above the cells. */ bar: boolean;
	/** Its input is checked. */ stop?: boolean;
	/** The place in the formula that pointing at cells writes, and the cells of which sheet are in it. */
	ref?: { from: number; to: number; r: number; c: number; s: number; area: Area };
}
/** The cells a formula being typed names, and where in it. */
export interface Reference {
	s: number;
	area: Area;
	from: number;
	to: number;
}
const REFERENCES =
	/(?:'(?:[^']|'')+'!|[A-Za-z_\u0080-\uffff][\w.\u0080-\uffff]*!)?\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?(?![\w(])/g;

/** The cell being typed in, in its place or in the bar above the cells. */
export class CellEditor {
	edit?: Edit;
	private isAsking = false;
	readonly cellField = el('textarea', { class: 'cell idle', rows: 1, spellcheck: false, autocomplete: 'off', wrap: 'off' });
	readonly formulaField = el('textarea', { rows: 1, spellcheck: false, 'aria-label': t('sheet.formulaBar') });
	readonly suggestions = el('div', { class: 'menu words-list', role: 'listbox' });
	/** Hears of every change of what is being typed, and of its end. */ onWriting?: () => void;

	constructor(private readonly grid: Grid) {}
	get editField(): HTMLTextAreaElement {
		return this.edit?.bar ? this.formulaField : this.cellField;
	}
	placeField(): void {
		if (!this.grid.view) {
			return;
		}
		const edit = this.edit;
		const r = edit?.r ?? this.grid.active.r;
		const c = edit?.c ?? this.grid.active.c;
		const box = this.grid.boxOf(this.grid.mergeAt(r, c) ?? oneCell(r, c));
		const zoom = this.grid.zoom;
		const isLive = !!edit && edit.s === this.grid.id;
		this.cellField.className = `cell ${isLive ? 'live' : 'idle'}`;
		const shown = this.grid.cell(r, c);
		const look = this.grid.looks[shown?.lookIndex ?? 0] ?? PLAIN_LOOK;
		Object.assign(this.cellField.style, {
			left: `${box.x * zoom}px`,
			top: `${box.y * zoom}px`,
			font: this.grid.measure.font(look).replace(/([\d.]+)px/, (_, size) => `${size * zoom}px`),
			padding: `${1 * zoom}px ${2 * zoom}px`,
			lineHeight: '1.25',
			textAlign: isLive && look.h === 'center' ? 'center' : '',
		});
		if (!isLive || (edit.bar && onPhone())) {
			this.cellField.style.width = `${Math.max(20, box.w * zoom)}px`;
			this.cellField.style.height = `${box.h * zoom}px`;
			/* the line below the cells shows all of it, here is its end */
			if (isLive) {
				this.cellField.scrollLeft = this.cellField.scrollWidth;
			}
			return;
		}
		const maxWidth = this.grid.stage.clientWidth - box.x * zoom - 20;
		this.cellField.style.width = '0';
		this.cellField.wrap = 'off';
		const neededWidth = this.cellField.scrollWidth + 14 * zoom;
		this.cellField.wrap = neededWidth > maxWidth ? 'soft' : 'off';
		this.cellField.style.width = `${Math.min(Math.max(box.w * zoom, neededWidth), Math.max(maxWidth, box.w * zoom))}px`;
		this.cellField.style.height = '0';
		this.cellField.style.height = `${Math.max(box.h * zoom, this.cellField.scrollHeight)}px`;
	}
	/** Whether a cell holds what the formula of another one filled it with. */
	isFilledByOther(info: Info, r: number, c: number): boolean {
		return !!info.array?.spill && (info.array.r1 !== r || info.array.c1 !== c);
	}
	/** On a phone it goes on in the bar: that is where the keyboard of the screen belongs to. */
	async beginEdit(typed: boolean, text?: string, bar = onPhone()): Promise<void> {
		if (this.edit || this.grid.file.readonly || this.grid.sheets.find(sheet => sheet.id === this.grid.id)?.other) {
			return;
		}
		const { r, c } = this.grid.active;
		const edit: Edit = (this.edit = { s: this.grid.id, r, c, was: '', typed, bar, stop: this.grid.info?.valid?.stop });
		this.onWriting?.();
		if (text === undefined) {
			const shown = this.formulaField.value;
			const info = await ask<Info>('input', { s: this.grid.id, r, c });
			if (this.edit !== edit) {
				return;
			}
			if (this.isFilledByOther(info, r, c)) {
				info.text = '';
			}
			this.formulaField.classList.remove('filled');
			this.edit.was = info.text;
			if (!onPhone() || this.formulaField.value === shown) {
				/* what somebody typed on in the meantime stays */
				this.formulaField.value = info.text;
			}
			this.cellField.value = this.formulaField.value;
		} else {
			this.edit.was = '\u0000';
			if (this.cellField.value !== text) {
				this.cellField.value = text;
			}
			this.formulaField.value = text;
		}
		this.grid.reveal(r, c);
		this.placeField();
		if (!bar) {
			this.cellField.focus();
			if (text === undefined) {
				this.cellField.setSelectionRange(this.cellField.value.length, this.cellField.value.length);
			}
		} else if (onPhone()) {
			this.formulaField.focus();
			this.formulaField.setSelectionRange(this.formulaField.value.length, this.formulaField.value.length);
		}
		this.onWriting?.();
		this.suggest();
		this.grid.painter.draw();
	}
	mirrorFields(): void {
		const field = this.editField;
		const other = field === this.cellField ? this.formulaField : this.cellField;
		other.value = field.value;
		if (this.edit) {
			this.edit.ref = undefined;
		}
		this.placeField();
		this.onWriting?.();
		this.suggest();
		this.grid.painter.draw();
	}
	/** `goesOn`: the next cell is written at once, and the keyboard of the screen stays. */
	async commit(rows = 0, cols = 0, everywhere = false, goesOn = false): Promise<void> {
		const edit = this.edit;
		if (!edit || this.isAsking) {
			return;
		}
		const value = this.editField.value;
		if (edit.stop && value !== edit.was && !everywhere && !(await this.isInputAllowed(edit, value))) {
			return;
		}
		this.grid.copied = undefined;
		this.closeEdit(goesOn);
		if (edit.s !== this.grid.id) {
			await this.grid.show(edit.s);
		}
		if (rows || cols) {
			this.grid.moveOn(rows, cols);
		} else {
			this.grid.afterSelection(false);
		}
		if (goesOn) {
			void this.beginEdit(false);
		}
		if (value === edit.was && !everywhere) {
			return;
		}
		const cells: { r: number; c: number; v: string }[] = [];
		if (everywhere) {
			let count = 0;
			for (const area of this.grid.ranges) {
				count += (area.r2 - area.r1 + 1) * (area.c2 - area.c1 + 1);
			}
			if (count > 100000) {
				reportProblem(t('problem.tooMany'));
				return;
			}
			if (value.startsWith('=') && count > 1) {
				const range = this.grid.range;
				await this.grid.run({
					t: 'many',
					ops: [
						{ t: 'set', s: edit.s, cells: [{ r: range.r1, c: range.c1, v: value }] },
						{
							t: 'copy',
							from: edit.s,
							area: oneCell(range.r1, range.c1),
							s: edit.s,
							r: range.r1,
							c: range.c1,
							times: { r: range.r2 - range.r1 + 1, c: range.c2 - range.c1 + 1 },
						},
					],
				});
				return;
			}
			for (const area of this.grid.ranges) {
				for (let r = area.r1; r <= area.r2; r++) {
					for (let c = area.c1; c <= area.c2; c++) {
						cells.push({ r, c, v: value });
					}
				}
			}
		} else {
			cells.push({ r: edit.r, c: edit.c, v: value });
		}
		try {
			await call('run', { t: 'set', s: edit.s, cells, lang: this.grid.file.lang } satisfies SheetOp);
		} catch (error) {
			reportProblem(error);
			if (error instanceof Failed && (!this.edit || goesOn)) {
				this.edit = undefined;
				this.grid.select(oneCell(edit.r, edit.c));
				this.grid.reveal(edit.r, edit.c);
				await this.beginEdit(false, value);
			}
		}
	}
	/** Asks whether the cell takes this; people can put it right, or keep it where the rule only warns. */
	private async isInputAllowed(edit: Edit, text: string): Promise<boolean> {
		this.isAsking = true;
		let isAllowed = true;
		try {
			const refusal = await ask<{ style: string; title?: string; text?: string } | undefined>('refuses', {
				s: edit.s,
				r: edit.r,
				c: edit.c,
				text,
			});
			if (refusal && this.edit === edit) {
				this.grid.active = { r: edit.r, c: edit.c };
				this.grid.ranges = [oneCell(edit.r, edit.c)];
				this.grid.painter.draw();
				isAllowed = await new Promise<boolean>(resolve => {
					let hasAnswered = false;
					const answer = (keep: boolean) => {
						if (!hasAnswered) {
							hasAnswered = true;
							resolve(keep);
						}
					};
					const fieldBox = this.editField.getBoundingClientRect();
					const closePanel = openFloating(
						el(
							'div',
							{ class: 'panel' },
							el('b', {}, refusal.title || t('sheet.notAllowed')),
							el(
								'div',
								{ style: 'margin-top:4px;max-width:280px;white-space:pre-wrap' },
								refusal.text || t('sheet.notAllowedWhy'),
							),
							el(
								'div',
								{ class: 'row end' },
								refusal.style !== 'stop' &&
									el(
										'button',
										{
											class: 'do quiet',
											onclick: () => {
												answer(true);
												closePanel();
											},
										},
										t('sheet.keepInput'),
									),
								el('button', { class: 'do', onclick: () => closePanel() }, t('sheet.changeInput')),
							),
						),
						{ x: fieldBox.left, y: fieldBox.bottom + 6 },
						() => answer(false),
					);
				});
				if (!isAllowed) {
					this.editField.focus();
					this.editField.select();
				}
			}
		} catch (error) {
			reportProblem(error);
		} finally {
			this.isAsking = false;
		}
		return isAllowed && this.edit === edit;
	}
	private closeEdit(goesOn = false): void {
		this.edit = undefined;
		this.cellField.value = '';
		this.suggestions.hidden = true;
		if (goesOn) {
			this.formulaField.value = '';
		} else {
			this.cellField.focus({ preventScroll: true });
			this.onWriting?.();
		}
		this.placeField();
		this.grid.painter.draw();
	}
	cancelEdit(): void {
		const edit = this.edit;
		this.closeEdit();
		if (edit && edit.s !== this.grid.id) {
			void this.grid.show(edit.s);
		} else {
			this.grid.afterSelection(false);
		}
	}
	references(): Reference[] {
		const formula = this.editField.value.replace(/"(?:[^"]|"")*"?/g, quoted => ' '.repeat(quoted.length));
		const references: Reference[] = [];
		const seen = new Set<string>();
		for (const match of formula.matchAll(REFERENCES)) {
			const bang = match[0].lastIndexOf('!');
			const sheetName = bang < 0 ? undefined : match[0].slice(0, bang).replace(/^'|'$/g, '').replace(/''/g, "'");
			const sheetId =
				sheetName === undefined
					? this.edit!.s
					: this.grid.sheets.find(sheet => sheet.name.toLowerCase() === sheetName.toLowerCase())?.id;
			const corners = match[0]
				.slice(bang + 1)
				.replace(/\$/g, '')
				.toUpperCase()
				.split(':')
				.map(corner => {
					const parts = /^([A-Z]+)(\d+)$/.exec(corner)!;
					let c = 0;
					for (const char of parts[1]) {
						c = c * 26 + char.charCodeAt(0) - 64;
					}
					return { r: +parts[2] - 1, c: c - 1 };
				});
			if (sheetId === undefined) {
				continue;
			}
			const first = corners[0];
			const second = corners[1] ?? first;
			const area = {
				r1: Math.min(first.r, second.r),
				c1: Math.min(first.c, second.c),
				r2: Math.max(first.r, second.r),
				c2: Math.max(first.c, second.c),
			};
			const key = `${sheetId}${areaName(area)}`;
			if (area.r1 < 0 || seen.has(key)) {
				continue;
			}
			seen.add(key);
			references.push({ s: sheetId, area, from: match.index, to: match.index + match[0].length });
		}
		return references;
	}
	/** While a formula waits for a place, pointing at cells writes them into it. */
	isPointing(): boolean {
		const edit = this.edit;
		if (!edit) {
			return false;
		}
		const field = this.editField;
		return field.value.startsWith('=') && (!!edit.ref || /[=(,;+\-*/^&<>:{]\s*$/.test(field.value.slice(0, field.selectionStart)));
	}
	writeReference(area: Area): void {
		const edit = this.edit!;
		const field = this.editField;
		const from = edit.ref?.from ?? field.selectionStart;
		const to = edit.ref?.to ?? field.selectionEnd;
		const sheet = this.grid.sheets.find(candidate => candidate.id === this.grid.id)!;
		const reference =
			(this.grid.id === edit.s
				? ''
				: `${/^[A-Za-z_\u0080-\uffff][\w.\u0080-\uffff]*$/.test(sheet.name) && !/^[A-Za-z]{1,3}\d+$/.test(sheet.name) ? sheet.name : `'${sheet.name.replace(/'/g, "''")}'`}!`) +
			areaName(area);
		field.setRangeText(reference, from, to, 'end');
		const other = field === this.cellField ? this.formulaField : this.cellField;
		other.value = field.value;
		edit.ref = { from, to: from + reference.length, r: area.r1, c: area.c1, s: this.grid.id, area };
		this.placeField();
		this.onWriting?.();
		this.grid.painter.draw();
		field.focus();
	}
	private suggest(): void {
		const field = this.editField;
		const match =
			this.edit && field.value.startsWith('=')
				? /(?<![\w.'!])([A-Za-z][A-Za-z.\d]*)$/.exec(field.value.slice(0, field.selectionStart))
				: null;
		const prefix = match?.[1].toUpperCase();
		const names = prefix ? this.grid.file.overview.functions.filter(name => name.startsWith(prefix)).slice(0, 8) : [];
		const signature = this.edit && field.value.startsWith('=') ? functionHint(field.value, field.selectionStart) : undefined;
		if (!names.length && !signature) {
			this.suggestions.hidden = true;
			return;
		}
		const accept = (name: string) => {
			const caret = field.selectionStart;
			field.setRangeText(`${name}(`, caret - match![1].length, caret, 'end');
			this.mirrorFields();
			field.focus();
		};
		this.suggestions.replaceChildren(
			...names.map((name, index) =>
				el(
					'button',
					{
						class: index ? '' : 'on',
						role: 'option',
						onmousedown: (event: Event) => {
							event.preventDefault();
							accept(name);
						},
					},
					name,
				),
			),
			...(signature ? [el('div', { class: 'hint' }, signature)] : []),
		);
		this.suggestions.hidden = false;
		const place =
			field === this.formulaField
				? { x: 130, y: 0 }
				: { x: this.cellField.offsetLeft, y: this.cellField.offsetTop + this.cellField.offsetHeight + 4 };
		this.suggestions.style.left = `${place.x}px`;
		this.suggestions.style.top = `${place.y + this.suggestions.offsetHeight + 8 <= this.grid.stage.clientHeight || field === this.formulaField ? place.y : Math.max(0, this.cellField.offsetTop - this.suggestions.offsetHeight - 4)}px`;
	}
	suggestionKey(event: KeyboardEvent): boolean {
		if (this.suggestions.hidden) {
			return false;
		}
		const buttons = [...this.suggestions.querySelectorAll('button')];
		const current = buttons.findIndex(button => button.classList.contains('on'));
		if (event.key === 'Escape') {
			this.suggestions.hidden = true;
			return !!buttons.length;
		}
		if (!buttons.length) {
			return false;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			buttons[current]?.classList.remove('on');
			buttons[(current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].classList.add('on');
			return true;
		}
		if (event.key === 'Tab') {
			buttons[Math.max(0, current)].dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
			return true;
		}
		return false;
	}
	/** Puts a function where the caret is, or begins a formula with it. */
	async putFunction(name: string): Promise<void> {
		if (onPhone() && !this.edit) {
			/* here and now, or its keyboard does not come */
			this.formulaField.focus();
			this.formulaField.value = '=';
		}
		if (this.edit && this.editField.value.startsWith('=')) {
			const field = this.editField;
			field.setRangeText(`${name}(`, field.selectionStart, field.selectionEnd, 'end');
		} else {
			await this.commit();
			await this.beginEdit(true, `=${name}(`);
		}
		this.mirrorFields();
		this.editField.focus();
	}
}
