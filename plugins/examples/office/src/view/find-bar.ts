import { el, keepTypingInField, keyText, t, tool } from './kit';

/** Who looks for the words of a bar and goes from hit to hit. */
interface Seeker {
	seek(): unknown;
	step(by: number): void;
	close(): void;
}
/** The bar over a page in which words are looked for. */
export class FindBar {
	readonly want = el('input', { class: 'field', placeholder: t('ui.find'), 'aria-label': t('ui.find'), spellcheck: false, enterkeyhint: 'search' });
	readonly count = el('span', { class: 'count', role: 'status' });
	private readonly exact = el(
		'button',
		{
			class: 'tool',
			title: t('ui.matchCase'),
			'aria-pressed': 'false',
			onclick: () => {
				this.exact.setAttribute('aria-pressed', String(this.exact.classList.toggle('on')));
				this.seeker.seek();
			},
		},
		'Aa',
	);
	readonly box = el(
		'div',
		{ class: 'find', hidden: true },
		el(
			'div',
			{},
			this.want,
			this.count,
			this.exact,
			tool('up', `${t('ui.previous')} (${keyText('Shift+Enter')})`, () => this.seeker.step(-1)),
			tool('down', `${t('ui.next')} (Enter)`, () => this.seeker.step(1)),
			tool('close', t('ui.close'), () => this.close()),
		),
	);
	private rest = 0;
	constructor(private readonly seeker: Seeker) {}
	get isExact(): boolean {
		return this.exact.classList.contains('on');
	}
	/** Puts it on a page; what is written is looked for after a short rest. */
	putOn(desk: HTMLElement): void {
		desk.append(this.box);
		this.want.addEventListener('input', () => {
			clearTimeout(this.rest);
			this.rest = window.setTimeout(() => this.seeker.seek(), 180);
		});
	}
	/** Shows it, with the words that are selected on the page. */
	show(selected: string | undefined): void {
		clearTimeout(this.rest);
		this.box.hidden = false;
		if (selected && selected.length < 80 && !selected.includes('\n')) {
			this.want.value = selected;
		}
		this.want.focus();
		this.want.select();
		if (this.want.value) {
			this.seeker.seek();
		}
	}
	private close(): void {
		clearTimeout(this.rest);
		this.seeker.close();
	}
	/** Enter and Escape in a field of the bar; the other keys stay in it. */
	keyIn(event: KeyboardEvent, enter: () => void): void {
		if (event.isComposing) {
			keepTypingInField(event);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			event.stopPropagation();
			enter();
		} else if (event.key === 'Escape') {
			event.stopPropagation();
			this.close();
		} else {
			keepTypingInField(event);
		}
	}
}
