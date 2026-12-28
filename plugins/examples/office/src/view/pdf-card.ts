import type { Mark } from '../pdf/model';
import { el, openFloating, keepTypingInField, icon, hasMainKey, t } from './kit';
import { COLORS, measureText } from './pdf-files';
import type { Marks } from './pdf-marks';
import { KINDS_WITH_WIDTH, Note, resizedRect, SHAPE_KINDS, Sheet } from './pdf-sheet';
import { onPhone } from './touch';

/** A button that shows its colour. */
export const colorDot = (color: string, isOn: boolean, choose: (dot: HTMLButtonElement) => void): HTMLButtonElement => {
	const dot = el('button', { class: isOn ? 'on' : '', title: color, 'aria-label': color, onclick: () => choose(dot) });
	dot.style.background = color;
	return dot;
};
export function widthSelect(current: number, apply: (n: number) => void): HTMLSelectElement {
	return el(
		'select',
		{
			class: 'pick',
			'aria-label': t('pdf.penWidth'),
			title: t('pdf.penWidth'),
			onchange: (event: Event) => apply(+(event.target as HTMLSelectElement).value),
		},
		...[...new Set([1, 2, 3, 5, 8, 12, current])]
			.sort((a, b) => a - b)
			.map(width => el('option', { value: String(width), selected: width === current }, `${width} pt`)),
	);
}

/** What a card is about. */
interface Subject {
	readonly sheet: Sheet;
	/** Missing for a mark of the file that cannot be changed. */
	readonly mark?: Mark;
	readonly note?: Note;
	/** Which mark of the file it stands for; empty for one of the program's own. */
	readonly key: string;
	readonly mayNote: boolean;
	/** Just put on the page: the card asks for its comment. */
	readonly isNew: boolean;
}
/** The card of a mark: its comment, colour, width, and taking it away. */
export class Card {
	/** Something was chosen: closing the card has nothing left to keep. */
	private isDone = false;
	private readonly canComment: boolean;
	private readonly commentField: HTMLTextAreaElement;
	private readonly close: () => void;

	constructor(
		private readonly marks: Marks,
		private readonly of: Subject,
		event: MouseEvent,
	) {
		const { mark, note, key, mayNote, isNew } = of;
		if (mark && !key && !isNew) {
			marks.pick(mark.id);
		}
		const commentBefore = mark?.text ?? note?.contentsObj?.str ?? '';
		const isLettering = mark?.kind === 'text' || mark?.kind === 'stamp';
		this.canComment = !!mark && mayNote && !isLettering && mark.kind !== 'image';
		this.commentField = el('textarea', { value: commentBefore, 'aria-label': t('pdf.comment'), placeholder: t('pdf.comment') });
		this.commentField.addEventListener('keydown', event => {
			if (event.key !== 'Escape') {
				keepTypingInField(event);
			}
			if (event.key === 'Enter' && hasMainKey(event)) {
				event.preventDefault();
				this.close();
			}
		});
		const card = el(
			'div',
			{ class: 'panel mark' },
			note?.titleObj?.str && el('p', { class: 'quiet-text' }, note.titleObj.str),
			this.canComment
				? this.commentField
				: !isLettering && mark?.kind !== 'image' && el('p', {}, commentBefore || t('pdf.noComment')),
			...(mark && mayNote ? this.looks(mark) : [el('div', { class: 'row' })]),
			mayNote && this.buttons(),
		);
		card.addEventListener('keydown', event => {
			if ((event.key === 'Delete' || event.key === 'Backspace') && event.target !== this.commentField && mayNote) {
				event.preventDefault();
				event.stopPropagation();
				this.finish();
				this.remove();
			}
		});
		this.close = openFloating(card, { x: event.clientX + 6, y: event.clientY + 10 }, () => {
			marks.pick('');
			if (!this.isDone && this.canComment && (isNew ? this.commentField.value.trim() : this.commentField.value !== commentBefore)) {
				this.save({ ...mark!, text: this.commentField.value });
			}
		});
		/* on a phone the keyboard would hide the comment that somebody wants to read */
		if (this.canComment && !SHAPE_KINDS.includes(mark!.kind) && mark!.kind !== 'ink' && (isNew || !onPhone())) {
			this.commentField.focus();
			this.commentField.setSelectionRange(this.commentField.value.length, this.commentField.value.length);
		} else {
			card.tabIndex = -1;
			card.focus();
		}
	}
	private finish(): void {
		this.isDone = true;
		this.close();
	}
	private save(changed: Mark): void {
		const { key } = this.of;
		void this.marks.view.run(
			key
				? {
						t: 'many',
						ops: [
							{ t: 'gone', key },
							{ t: 'mark', put: [changed] },
						],
					}
				: { t: 'mark', put: [changed] },
		);
	}
	private remove(): void {
		const { key, mark } = this.of;
		void this.marks.view.run(key ? { t: 'gone', key } : { t: 'mark', drop: [mark!.id] });
	}
	private apply(change: Partial<Mark>): void {
		const { mark } = this.of;
		this.finish();
		if (mark) {
			this.save({ ...mark, ...change, ...(this.canComment ? { text: this.commentField.value } : {}) });
		}
	}
	/** Its colour, the size of its letters or the width of its line, and what fills it. */
	private looks(mark: Mark): (HTMLElement | false)[] {
		const dots = mark.kind !== 'image' && this.colorDots(mark);
		const fillRow = (mark.kind === 'rect' || mark.kind === 'ellipse') && this.fillRow(mark);
		const width = KINDS_WITH_WIDTH.includes(mark.kind) && widthSelect(mark.width ?? 2, width => this.apply({ width }));
		const size = mark.kind === 'text' && this.sizeSelect(mark);
		return [el('div', { class: 'row' }, dots, size, width), fillRow];
	}
	private colorDots(mark: Mark): HTMLElement {
		const dots = el(
			'div',
			{ class: 'dots' },
			...COLORS.map(color =>
				colorDot(color, color === mark.color, dot => {
					if (this.of.isNew) {
						mark.color = color;
						this.marks.colorOfKind[mark.kind] = color;
						dots.querySelectorAll('button').forEach(button => button.classList.toggle('on', button === dot));
					} else {
						this.apply({ color });
					}
				}),
			),
		);
		return dots;
	}
	private fillRow(mark: Mark): HTMLElement {
		return el(
			'div',
			{ class: 'row' },
			el('span', { class: 'quiet-text' }, t('pdf.fill')),
			el(
				'div',
				{ class: 'dots' },
				el(
					'button',
					{
						class: `none ${mark.fill ? '' : 'on'}`,
						title: t('pdf.noFill'),
						'aria-label': t('pdf.noFill'),
						onclick: () => this.apply({ fill: undefined }),
					},
					icon('close'),
				),
				...['#ffffff', ...COLORS.slice(0, 6)].map(color => colorDot(color, color === mark.fill, () => this.apply({ fill: color }))),
			),
		);
	}
	private sizeSelect(mark: Mark): HTMLSelectElement {
		return el(
			'select',
			{
				class: 'pick',
				'aria-label': t('pdf.size'),
				onchange: (event: Event) => {
					const size = +(event.target as HTMLSelectElement).value;
					const textSize = measureText(mark.text ?? '', size);
					const rect = resizedRect(mark, textSize);
					this.finish();
					void (async () =>
						this.save({
							...mark,
							size,
							rect,
							look: undefined,
							...(await this.marks.look(mark.text ?? '', textSize.w, textSize.h, size, mark.color)),
						}))();
				},
			},
			...[8, 9, 10, 11, 12, 14, 16, 18, 24, 32, 48].map(size =>
				el('option', { value: String(size), selected: size === Math.round(mark.size ?? 12) }, String(size)),
			),
		);
	}
	private buttons(): HTMLElement {
		const { sheet, mark, key, isNew } = this.of;
		return el(
			'div',
			{ class: 'row end' },
			mark?.kind === 'text' &&
				el(
					'button',
					{
						class: 'do quiet',
						onclick: () => {
							this.finish();
							this.marks.typeText(sheet, key ? undefined : mark);
						},
					},
					t('pdf.editText'),
				),
			el(
				'button',
				{
					class: 'do quiet',
					onclick: () => {
						this.finish();
						if (!isNew) {
							this.remove();
						}
					},
				},
				t('pdf.remove'),
			),
			this.canComment && el('button', { class: 'do', onclick: () => this.close() }, t('ui.ok')),
		);
	}
}
