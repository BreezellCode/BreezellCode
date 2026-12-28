import type { Grid } from './sheet';
import { ask, el, reportProblem, t } from './kit';
import type { Area } from '../engine/formula';
import { actionButton, actionRow, cellsField, choiceField, section } from './sheet-side';
import { areaName } from './sheet-areas';
import type { Digest } from '../engine/digest';

type Role = '' | 'row' | 'col' | 'sum' | 'count' | 'average' | 'min' | 'max';
/** A summary there is, with what it is made of. */
interface Existing {
	id: number;
	set: Digest;
}
export async function summaryPanel(grid: Grid): Promise<void> {
	const sheetId = grid.id;
	const digestId = grid.info?.digest;
	const existing =
		digestId === undefined ? undefined : (await ask<Existing[]>('digests', { s: sheetId })).find(digest => digest.id === digestId);
	const area = existing ? existing.set.area : (await grid.findData()).area;
	const fromSheet = existing?.set.from ?? sheetId;
	const heads = await ask<string[]>('heads', { s: fromSheet, area });
	new SummaryPanel(grid, sheetId, existing, fromSheet, area, heads).draw();
}
class SummaryPanel {
	/** What each column is used for. */
	private roles: Role[];
	private intoNewSheet = true;
	constructor(
		private readonly grid: Grid,
		private readonly sheetId: number,
		private readonly existing: Existing | undefined,
		private fromSheet: number,
		private area: Area,
		private heads: string[],
	) {
		this.roles = this.heads.map(() => '');
		if (this.existing) {
			this.existing.set.rows.forEach(col => {
				this.roles[col - this.area.c1] = 'row';
			});
			this.existing.set.cols.forEach(col => {
				this.roles[col - this.area.c1] = 'col';
			});
			this.existing.set.vals.forEach(value => {
				this.roles[value.c - this.area.c1] = value.f;
			});
		}
	}
	draw(): void {
		this.grid.side.open(
			'summary',
			t('sheet.summary'),
			[
				this.existing &&
					actionRow(
						actionButton(t('sheet.refresh'), () => void this.grid.run({ t: 'digest', s: this.sheetId, id: this.existing!.id })),
					),
				section(
					t('sheet.dataRange'),
					cellsField(
						`${this.fromSheet === this.sheetId ? '' : `${this.grid.sheets.find(sheet => sheet.id === this.fromSheet)?.name}!`}${areaName(this.area)}`,
						typed => {
							const place = this.grid.parseArea(typed);
							if (place) {
								this.fromSheet = place.s;
								this.area = place.area;
								void ask<{ area: Area }>('block', { s: this.fromSheet, area: this.area }).then(async block => {
									this.area = block.area;
									this.heads = await ask<string[]>('heads', { s: this.fromSheet, area: this.area });
									this.roles = this.heads.map(() => '');
									this.draw();
								});
							}
						},
					),
				),
				this.fieldsSection(),
				!this.existing &&
					section(
						t('sheet.putInto'),
						choiceField(
							[
								['new', t('sheet.newSheet')],
								['here', t('sheet.atActive')],
							],
							this.intoNewSheet ? 'new' : 'here',
							choice => {
								this.intoNewSheet = choice === 'new';
							},
						),
					),
				el('div', { class: 'quiet-text' }, t('sheet.summaryWhy')),
				!this.existing && actionRow(actionButton(t('ui.ok'), () => void this.make())),
			],
			() => this.grid.focus(),
		);
	}
	private fieldsSection(): HTMLElement {
		return section(
			t('sheet.fields'),
			...this.heads.map((title, i) =>
				el(
					'div',
					{ class: 'one' },
					el('span', { title }, title),
					choiceField(
						[
							['', t('sheet.none')],
							['row', t('sheet.asRow')],
							['col', t('sheet.asCol')],
							['sum', t('sheet.sum')],
							['count', t('sheet.count')],
							['average', t('sheet.average')],
							['min', t('sheet.min')],
							['max', t('sheet.max')],
						],
						this.roles[i],
						role => {
							this.roles[i] = role as Role;
							if (this.existing) {
								void this.make();
							}
						},
					),
				),
			),
		);
	}
	private digestSpec(): Digest {
		const words = {
			total: t('sheet.grandTotal'),
			by: Object.fromEntries(['sum', 'count', 'average', 'min', 'max'].map(kind => [kind, t(`sheet.by.${kind}`, '{0}')])),
		};
		return {
			from: this.fromSheet,
			area: this.area,
			rows: this.roles.flatMap((role, i) => (role === 'row' ? [this.area.c1 + i] : [])),
			cols: this.roles.flatMap((role, i) => (role === 'col' ? [this.area.c1 + i] : [])),
			vals: this.roles.flatMap((role, i) => (role && role !== 'row' && role !== 'col' ? [{ c: this.area.c1 + i, f: role }] : [])),
			words,
		};
	}
	/** Puts the summary in: over the one there is, into a new sheet, or at the active cell. */
	private async make(): Promise<void> {
		const digest = this.digestSpec();
		if (!digest.vals.length) {
			reportProblem(t('sheet.summaryNeeds'));
			return;
		}
		if (this.existing) {
			const sheet = this.grid.sheets.find(sheet => sheet.id === this.sheetId)!;
			const place = (await ask<{ id: number; area: Area }[]>('digests', { s: this.sheetId })).find(
				digest => digest.id === this.existing!.id,
			);
			if (place && sheet) {
				await this.grid.runChecked({
					t: 'many',
					ops: [
						{ t: 'clear', s: this.sheetId, areas: [place.area], what: 'all' },
						{ t: 'digest', s: this.sheetId, r: place.area.r1, c: place.area.c1, set: digest },
					],
				});
			}
			return;
		}
		const target = this.intoNewSheet ? await ask<number>('nextSheet') : this.sheetId;
		const isDone = await this.grid.runChecked(
			this.intoNewSheet
				? {
						t: 'many',
						ops: [
							{ t: 'sheet', do: 'add', at: this.grid.sheets.findIndex(sheet => sheet.id === this.sheetId) + 1 },
							{ t: 'digest', s: target, r: 0, c: 0, set: digest },
						],
					}
				: { t: 'digest', s: this.sheetId, r: this.grid.active.r, c: this.grid.active.c, set: digest },
		);
		if (isDone) {
			this.grid.side.close();
		}
	}
}
