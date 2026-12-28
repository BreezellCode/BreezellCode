import { CHART_KINDS, ChartKind, isSameWay } from './sheet-chart-kinds';
import type { Grid } from './sheet';
import type { ChartFacts } from '../engine/things';
import { el, reportProblem, icon, t } from './kit';
import type { ChartChange } from '../charts/edit';
import { cellsField, checkbox, choiceField, colorField, labelled, section, textField } from './sheet-side';
import type { Way } from '../charts/edit';

const textOrNull = (text: string) => text.trim() || null;
const numberOrNull = (text: string) => (text.trim() && Number.isFinite(Number(text)) ? Number(text) : null);
/** The panel of a chart: every field changes the chart, and the panel then shows what the file says. */
export class ChartPanel {
	/** The kind of chart, of those people can choose. */
	private readonly current: ChartKind;
	constructor(
		private readonly grid: Grid,
		private readonly sheetId: number,
		private readonly id: number,
		private readonly facts: ChartFacts,
	) {
		this.current =
			CHART_KINDS.find(group => group.ways.some(variant => isSameWay(variant.way, facts.way))) ??
			CHART_KINDS.find(group => group.ways[0].way.kind === facts.way.kind && !!group.ways[0].way.flat === !!facts.way.flat) ??
			CHART_KINDS[0];
	}
	open(): void {
		this.grid.side.open(
			'chart',
			t('sheet.chart'),
			[...this.kindFields(), this.dataSection(), this.titlesSection(), this.partsSection(), this.colorsSection()],
			() => this.grid.focus(),
		);
	}
	private set(changes: ChartChange, more: object = {}): void {
		void this.grid.run({ t: 'chart', s: this.sheetId, id: this.id, set: changes, ...more }).then(() => this.grid.things.openPanel());
	}
	/** The kinds as a row of signs, and the variants of the kind it has. */
	private kindFields(): (HTMLElement | false)[] {
		const kinds = el(
			'div',
			{ class: 'kinds' },
			...CHART_KINDS.map(group =>
				el(
					'button',
					{
						class: `tool ${group === this.current ? 'on' : ''}`,
						title: t(`sheet.way.${group.id}`),
						'aria-label': t(`sheet.way.${group.id}`),
						type: 'button',
						onclick: () => this.set({ way: group.ways[0].way }),
					},
					icon(group.id),
				),
			),
		);
		return [
			kinds,
			this.current.ways.length > 1 &&
				choiceField(
					this.current.ways.map((variant, i) => [String(i), t(`sheet.way.${variant.id}`)] as const),
					String(
						Math.max(
							0,
							this.current.ways.findIndex(variant => isSameWay(variant.way, this.facts.way)),
						),
					),
					index => this.set({ way: this.current.ways[+index].way }),
					t('sheet.chartKind'),
				),
		];
	}
	private dataSection(): HTMLElement {
		return section(
			t('sheet.dataRange'),
			cellsField(this.facts.area ?? '', typed => {
				const place = this.grid.parseArea(typed);
				if (place) {
					this.set({}, { area: place.area, of: place.s });
				} else {
					reportProblem(t('problem.badRange', typed));
				}
			}),
			el(
				'div',
				{ class: 'row' },
				el(
					'button',
					{
						class: 'do quiet',
						type: 'button',
						onclick: () => this.swapRows(),
					},
					t('sheet.swapRows'),
				),
			),
		);
	}
	/** Rows become the series instead of columns, or the other way round. */
	private swapRows(): void {
		const place = this.grid.parseArea(this.facts.area ?? '');
		if (place) {
			const byRows =
				this.facts.series.length === place.area.r2 - place.area.r1 ||
				this.facts.series.length === place.area.r2 - place.area.r1 + 1;
			this.set(
				{},
				{
					area: place.area,
					of: place.s,
					rows: !(byRows && this.facts.series.length !== place.area.c2 - place.area.c1),
				},
			);
		}
	}
	private titlesSection(): HTMLElement {
		return section(
			t('sheet.titles'),
			labelled(
				t('sheet.chartTitle'),
				textField(this.facts.title ?? '', typed => this.set({ title: textOrNull(typed) })),
			),
			this.facts.axes &&
				labelled(
					t('sheet.xTitle'),
					textField(this.facts.xTitle ?? '', typed => this.set({ xTitle: textOrNull(typed) })),
				),
			this.facts.axes &&
				labelled(
					t('sheet.yTitle'),
					textField(this.facts.yTitle ?? '', typed => this.set({ yTitle: textOrNull(typed) })),
				),
		);
	}
	private partsSection(): HTMLElement {
		return section(
			t('sheet.shownParts'),
			labelled(
				t('sheet.legend'),
				choiceField(
					[
						['', t('sheet.none')],
						['r', t('sheet.atRight')],
						['b', t('sheet.atBottom')],
						['t', t('sheet.atTop')],
						['l', t('sheet.atLeft')],
					],
					this.facts.legend === 'tr' ? 'r' : (this.facts.legend ?? ''),
					place => this.set({ legend: (place || null) as ChartChange['legend'] }),
				),
			),
			labelled(
				t('sheet.dataLabels'),
				choiceField(
					[
						['', t('sheet.none')],
						['val', t('sheet.labelValue')],
						...(this.facts.way.kind === 'pie' || this.facts.way.kind === 'doughnut'
							? ([
									['pct', t('sheet.labelPercent')],
									['cat', t('sheet.labelBoth')],
								] as const)
							: []),
					],
					this.facts.labels ?? '',
					label => this.set({ labels: (label || null) as ChartChange['labels'] }),
				),
			),
			this.facts.axes && checkbox(t('sheet.gridlines'), this.facts.grid, isOn => this.set({ grid: isOn })),
			this.facts.axes &&
				labelled(
					t('sheet.axisFrom'),
					textField(this.facts.min === undefined ? '' : String(this.facts.min), typed => this.set({ min: numberOrNull(typed) }), {
						placeholder: t('ui.automatic'),
					}),
				),
			this.facts.axes &&
				labelled(
					t('sheet.axisTo'),
					textField(this.facts.max === undefined ? '' : String(this.facts.max), typed => this.set({ max: numberOrNull(typed) }), {
						placeholder: t('ui.automatic'),
					}),
				),
		);
	}
	private colorsSection(): HTMLElement {
		return this.facts.parts.length
			? section(
					t('sheet.colors'),
					...this.facts.parts.map((slice, i) =>
						el('div', { class: 'one' }, this.colorOf(slice.color, i), el('span', {}, slice.name)),
					),
				)
			: section(t('sheet.series'), ...this.facts.series.map((series, i) => this.seriesRow(series, i)));
	}
	private seriesRow(series: ChartFacts['series'][number], i: number): HTMLElement {
		const canMix = this.facts.series.length > 1 && /^(bar|line|area)$/.test(series.way.kind) && !series.way.flat;
		return el(
			'div',
			{ class: 'one' },
			this.colorOf(series.color, i),
			el('span', { title: series.name }, series.name),
			canMix &&
				choiceField(
					[
						['bar', t('sheet.way.columns')],
						['line', t('sheet.way.lines')],
						['area', t('sheet.way.areas')],
					],
					series.way.kind,
					kind =>
						this.set({
							mix: [
								{
									n: i,
									way: {
										kind: kind as Way['kind'],
										...(kind !== 'line' && this.facts.way.stack ? { stack: this.facts.way.stack } : {}),
									},
								},
							],
						}),
					series.name,
				),
			canMix &&
				el(
					'button',
					{
						class: `tool ${series.second ? 'on' : ''}`,
						type: 'button',
						title: t('sheet.secondAxis'),
						'aria-label': t('sheet.secondAxis'),
						'aria-pressed': String(series.second),
						onclick: () => this.set({ mix: [{ n: i, second: !series.second }] }),
					},
					'2',
				),
		);
	}
	private colorOf(color: string | undefined, index: number): HTMLElement {
		return colorField(color, t('ui.cancel'), picked => {
			if (picked) {
				this.set({ colors: [{ n: index, color: picked }] });
			}
		});
	}
}
