import type { Valid } from '../engine/marks';
import type { Grid } from './sheet';
import { ask, el, t } from './kit';
import type { Area } from '../engine/formula';
import { actionButton, actionRow, areasField, cellsField, checkbox, choiceField, labelled, section, textField } from './sheet-side';
import { COMPARISONS, ruleName } from './sheet-rules';

/* What may be typed into cells. */
const VALID_TYPES = ['none', 'list', 'whole', 'decimal', 'date', 'time', 'textLength', 'custom'];
type Draft = Omit<Valid, 'areas' | 'from'>;
export async function validPanel(grid: Grid): Promise<void> {
	const sheetId = grid.id;
	const areas = grid.areas();
	const before = await ask<Valid | undefined>('valid', { s: sheetId, ...grid.active });
	new ValidityEditor(grid, sheetId, areas, before).draw();
}
/** What the fields begin with: the rule there is, or a list to fill in. */
function draftOf(before: Valid | undefined): Draft {
	const draft: Draft = before
		? {
				type: before.type,
				op: before.op,
				a: before.a?.replace(/^"([\s\S]*)"$/, (_, text: string) => text.replace(/""/g, '"')) ?? undefined,
				b: before.b,
				blank: before.blank,
				bare: before.bare,
				stop: before.stop,
				tip: before.tip,
			}
		: { type: 'list', a: '', blank: true, stop: { style: 'stop' } };
	if (before?.type === 'list' && before.a && !before.a.startsWith('"')) {
		return { ...draft, a: `=${before.a}` };
	}
	return draft;
}
/** The panel for what may be typed into cells. */
class ValidityEditor {
	private draft: Draft;
	constructor(
		private readonly grid: Grid,
		private readonly sheetId: number,
		private appliesTo: Area[],
		private readonly before: Valid | undefined,
	) {
		this.draft = draftOf(before);
	}
	draw(): void {
		this.grid.side.open(
			'valid',
			t('sheet.validation'),
			[
				labelled(
					t('sheet.appliesTo'),
					areasField(this.grid, this.appliesTo, areas => {
						this.appliesTo = areas;
					}),
				),
				this.typeSection(),
				this.tipSection(),
				this.messageSection(),
				actionRow(
					this.before &&
						actionButton(
							t('sheet.delete'),
							() =>
								void this.grid
									.run({ t: 'valid', s: this.sheetId, areas: this.appliesTo, set: null })
									.then(() => this.grid.side.close()),
							true,
						),
					actionButton(t('ui.ok'), () =>
						this.grid.runAndClose({
							t: 'valid',
							s: this.sheetId,
							areas: this.appliesTo,
							set: this.draft.type === 'none' && !this.draft.tip ? null : this.draft,
						}),
					),
				),
			],
			() => this.grid.focus(),
		);
	}
	private set(changes: Partial<Draft>, redraw = false): void {
		this.draft = { ...this.draft, ...changes };
		if (redraw) {
			this.draw();
		}
	}
	private typeSection(): HTMLElement {
		const isComparison = !/^(none|list|custom)$/.test(this.draft.type);
		const hasTwo = isComparison && /etween/.test(this.draft.op ?? 'between');
		return section(
			t('sheet.allow'),
			choiceField(
				VALID_TYPES.map(type => [type, t(`sheet.valid.${type}`)]),
				this.draft.type,
				type => this.set({ type: type, a: '', b: undefined, op: undefined }, true),
			),
			this.draft.type === 'list' &&
				cellsField(
					this.draft.a ?? '',
					typed =>
						this.set({
							a: /^(?:'[^']+'!|[^\s,'!]+!)?\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+$/i.test(typed)
								? `=${typed.replace(/([A-Z]+)(\d+)/gi, '$$$1$$$2')}`
								: typed,
						}),
					{ placeholder: t('sheet.listHint') },
					true,
				),
			this.draft.type === 'list' && el('div', { class: 'quiet-text' }, t('sheet.listWhy')),
			this.draft.type === 'list' && checkbox(t('sheet.listArrow'), !this.draft.bare, isOn => this.set({ bare: !isOn })),
			isComparison &&
				choiceField(
					COMPARISONS.map(op => [op, ruleName(op)]),
					this.draft.op ?? 'between',
					op => this.set({ op }, true),
				),
			isComparison && cellsField(this.draft.a ?? '', typed => this.set({ a: typed }), {}, true),
			hasTwo && cellsField(this.draft.b ?? '', typed => this.set({ b: typed }), {}, true),
			this.draft.type === 'custom' && cellsField(this.draft.a ?? '', typed => this.set({ a: typed }), { placeholder: '=' }, true),
			this.draft.type !== 'none' && checkbox(t('sheet.allowBlank'), !!this.draft.blank, isOn => this.set({ blank: isOn })),
		);
	}
	private tipSection(): HTMLElement {
		return section(
			t('sheet.inputTip'),
			labelled(
				t('sheet.tipTitle'),
				textField(this.draft.tip?.title ?? '', typed =>
					this.set({ tip: typed || this.draft.tip?.text ? { ...this.draft.tip, title: typed } : undefined }),
				),
			),
			labelled(
				t('sheet.tipText'),
				textField(this.draft.tip?.text ?? '', typed =>
					this.set({ tip: typed || this.draft.tip?.title ? { ...this.draft.tip, text: typed } : undefined }),
				),
			),
		);
	}
	private messageSection(): HTMLElement {
		return section(
			t('sheet.wrongInput'),
			choiceField(
				[
					['stop', t('sheet.wrong.stop')],
					['warning', t('sheet.wrong.warning')],
					['information', t('sheet.wrong.information')],
					['', t('sheet.wrong.none')],
				],
				this.draft.stop?.style ?? '',
				style => this.set({ stop: style ? { ...this.draft.stop, style: style } : undefined }, true),
			),
			this.draft.stop &&
				labelled(
					t('sheet.tipTitle'),
					textField(this.draft.stop.title ?? '', typed => this.set({ stop: { ...this.draft.stop!, title: typed } })),
				),
			this.draft.stop &&
				labelled(
					t('sheet.tipText'),
					textField(this.draft.stop.text ?? '', typed => this.set({ stop: { ...this.draft.stop!, text: typed } })),
				),
		);
	}
}
