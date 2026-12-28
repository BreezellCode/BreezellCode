import { el, icons, showWriting, t, tool } from './kit';
import type { Grid } from './sheet';
import { fixReference } from './sheet-keys';
import { openPanel } from './sheet-panels';

/** Higher than this the line does not grow; what is longer scrolls in it. */
const TALLEST = 118;
/** What formulas are made of and what the keyboard of a phone hides behind its other faces. */
const SIGNS = ['=', '(', ')', ':', ',', '+', '-', '*', '/', '"', '&', '%', '<', '>', '^'];

icons({ check: 'M3 8.500l3.500 3.500L13 4.500', enter: 'M13 3.500v5H3.500M6 6 3.500 8.500 6 11', tab: 'M2.500 8h8M7.500 5l3 3-3 3M13.500 4v8' });

/**
 * The line of a phone in which cells are written, over the keyboard, with a cross, a tick and a row of
 * signs. While nobody writes it says what the active cell holds.
 */
export class WritingLine {
	private readonly field: HTMLTextAreaElement;
	private readonly digits = tool('', '123', () => this.changeKeyboard(), { text: '123', class: 'digits' });
	constructor(
		private readonly grid: Grid,
		line: HTMLElement,
	) {
		const { editor } = grid;
		this.field = editor.formulaField;
		this.field.enterKeyHint = 'next';
		this.field.autocapitalize = 'none';
		this.field.wrap = 'off';
		this.field.readOnly = grid.isReadonly;
		this.field.placeholder = grid.isReadonly ? '' : t('sheet.typeHere');
		line.append(
			tool('close', t('ui.cancel'), () => editor.cancelEdit(), { class: 'leave' }),
			tool('check', t('ui.ok'), () => void editor.commit(), { class: 'done' }),
		);
		line.after(editor.suggestions);
		document.body.append(this.keys());
		editor.onWriting = () => this.fit();
		this.field.addEventListener('beforeinput', event => {
			/* many keyboards say nothing of the key itself */
			if (editor.edit && (/^insert(?:LineBreak|Paragraph)$/.test(event.inputType) || event.data === '\n')) {
				event.preventDefault();
				void editor.commit(1, 0, false, true);
			}
		});
	}
	private keys(): HTMLElement {
		const { editor } = this.grid;
		const sign = (text: string) => tool('', text, () => this.put(text), { text, class: 'sign' });
		return el(
			'div',
			{ class: 'keys', role: 'toolbar' },
			el(
				'div',
				{ class: 'signs' },
				tool('', t('sheet.function'), () => openPanel(this.grid, 'functions'), { text: 'fx', class: 'sign' }),
				...SIGNS.map(sign),
				tool('', '$', () => fixReference(this.grid, this.field), { text: '$', class: 'sign' }),
			),
			this.digits,
			tool('enter', t('sheet.lineBreak'), () => this.put('\n')),
			tool('tab', t('sheet.nextCell'), () => void editor.commit(0, 1, false, true)),
		);
	}
	private put(text: string): void {
		const { field } = this;
		field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
		this.grid.editor.mirrorFields();
		field.focus();
	}
	/** Figures only, or all letters. */
	private changeKeyboard(): void {
		const isDigits = this.digits.classList.toggle('on');
		this.field.inputMode = isDigits ? 'decimal' : 'text';
		this.digits.setAttribute('aria-pressed', String(isDigits));
	}
	/** Where the line is and how high, as far as it is written. */
	private fit(): void {
		const { edit } = this.grid.editor;
		const { field } = this;
		const { classList } = document.documentElement;
		classList.toggle('writing', !!edit);
		classList.toggle('formula', !!edit && field.value.startsWith('='));
		showWriting(!!edit && field.value !== edit.was);
		field.wrap = edit ? 'soft' : 'off';
		field.style.height = '';
		if (edit) {
			field.style.height = '0';
			field.style.height = `${Math.min(TALLEST, field.scrollHeight)}px`;
		} else {
			field.scrollTop = field.scrollLeft = 0;
		}
	}
}
