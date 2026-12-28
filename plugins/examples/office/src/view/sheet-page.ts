import type { Area } from '../engine/formula';
import type { Page } from '../engine/page';
import { PAPERS } from '../engine/papers';
import type { PrintAsk } from '../worker/sheet-print';
import { ask, call, el, reportProblem, openFloating, Item, pdfOf, print, PrintJob, t } from './kit';
import type { Grid } from './sheet';
import { actionButton, actionRow, cellsField, checkbox, choiceField, labelled, section, textField } from './sheet-side';
import { areaName, parseAreas } from './sheet-areas';

export type PrintRange = 'sheet' | 'selection' | 'all';
type Setup = Page & { area: Area[]; titles: { rows?: [number, number]; cols?: [number, number] } };
/** More pages than this are asked about first: a whole sheet of data may not be meant. */
const ASK_ABOVE = 100;
const MOST_PAGES = 3000;
const USES_LETTER = /^America\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone);
let busy = false;

/** What every laying out of pages needs to know. */
const pageBasis = (grid: Grid) => ({
	digit: grid.measure.digitWidths(grid.looks),
	slim: grid.measure.fontScale,
	lang: grid.file.lang,
	file: grid.file.name,
	letter: USES_LETTER,
});
/** The cells as pages. Only what the choice needs is laid out. */
async function printJob(grid: Grid, what: PrintRange, confirm: (pages: number) => Promise<boolean>): Promise<PrintJob | undefined> {
	const visibleSheets = grid.sheets.filter(sheet => sheet.state === 'visible' && !sheet.other);
	const request: PrintAsk = {
		sheets: what === 'all' ? visibleSheets.map(sheet => sheet.id) : [grid.id],
		area: what === 'selection' ? grid.range : undefined,
		...pageBasis(grid),
		count: true,
	};
	const { count } = await ask<{ count: number }>('print', request);
	if (!count) {
		reportProblem(t('sheet.nothingToPrint'));
		return undefined;
	}
	if (count > MOST_PAGES) {
		reportProblem(t('sheet.tooManyPages', String(count)));
		return undefined;
	}
	if (count > ASK_ABOVE && !(await confirm(count))) {
		return undefined;
	}
	const { css, pages } = await ask<{ css: string; pages: PrintJob['pages'] }>('print', { ...request, count: false });
	return { title: grid.file.name.replace(/\.\w+$/, ''), css, pages };
}
export async function printOut(grid: Grid, what: PrintRange, pdf: boolean): Promise<void> {
	if (busy) {
		return;
	}
	busy = true;
	document.body.classList.add('busy');
	try {
		await grid.editor.commit();
		const job = await printJob(
			grid,
			what,
			pages =>
				new Promise(done => {
					let answered = false;
					const answer = (isYes: boolean) => {
						if (!answered) {
							answered = true;
							done(isYes);
						}
					};
					const close = openFloating(
						el(
							'div',
							{ class: 'panel' },
							el('div', { style: 'max-width:260px' }, t('sheet.manyPages', String(pages))),
							actionRow(
								actionButton(t('ui.cancel'), () => close(), true),
								actionButton(t('sheet.printAnyway'), () => {
									answer(true);
									close();
								}),
							),
						),
						grid.buttons.print,
						() => answer(false),
					);
				}),
		);
		if (!job) {
			return;
		}
		if (pdf) {
			await call('saveBytes', { name: `${job.title}.pdf`, bytes: await pdfOf(job) });
		} else {
			await print(job);
		}
	} catch (error) {
		reportProblem(error);
	} finally {
		busy = false;
		document.body.classList.remove('busy');
	}
}
export function printMenu(grid: Grid): Item[] {
	const printer = (what: PrintRange, pdf: boolean) => () => void printOut(grid, what, pdf);
	return [
		{ text: t('sheet.printSheet'), icon: 'print', act: printer('sheet', false) },
		{ text: t('sheet.printSelection'), act: printer('selection', false) },
		{ text: t('sheet.printAll'), act: printer('all', false) },
		'-',
		{ text: t('sheet.pdfSheet'), icon: 'page', act: printer('sheet', true) },
		{ text: t('sheet.pdfSelection'), act: printer('selection', true) },
		{ text: t('sheet.pdfAll'), act: printer('all', true) },
		'-',
		{ text: t('sheet.pageSetup'), act: () => void pagePanel(grid) },
	];
}

const CM_PER_INCH = 2.54;
const MARGINS: [string, Partial<Page>][] = [
	['normal', { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75 }],
	['narrow', { left: 0.25, right: 0.25, top: 0.75, bottom: 0.75 }],
	['wide', { left: 1, right: 1, top: 1, bottom: 1 }],
];
/** The three parts of a header or footer, with Office's marks left in them. */
const splitBand = (code: string): [string, string, string] => {
	const parts: [string, string, string] = ['', '', ''];
	let current = 1;
	for (const piece of code.split(/(&[LCR])/)) {
		const mark = '&L&C&R'.indexOf(piece) / 2;
		if (piece.length === 2 && mark >= 0) {
			current = mark;
		} else {
			parts[current] += piece;
		}
	}
	return parts;
};
const joinBand = (parts: readonly string[]): string => parts.map((part, i) => (part ? `&${'LCR'[i]}${part}` : '')).join('');

/** How the sheet goes on paper, with the pages as they come out. */
export async function pagePanel(grid: Grid): Promise<void> {
	const sheetId = grid.id;
	const setup = await ask<Setup>('page', { s: sheetId });
	const previewBox = el('div', { class: 'pages', 'aria-label': t('sheet.preview') });
	new PageSetup(grid, sheetId, setup).open(previewBox);
	await preview(grid, previewBox);
}
class PageSetup {
	constructor(
		private readonly grid: Grid,
		private readonly sheetId: number,
		private readonly setup: Setup,
	) {}
	open(previewBox: HTMLElement): void {
		this.grid.side.open(
			'page',
			t('sheet.pageSetup'),
			[
				previewBox,
				this.paperSection(),
				this.scalingSection(),
				this.marginsSection(),
				this.contentSection(),
				this.bandSection('header'),
				this.bandSection('footer'),
				actionRow(
					actionButton(t('sheet.savePdf'), () => void printOut(this.grid, 'sheet', true), true),
					actionButton(t('sheet.print'), () => void printOut(this.grid, 'sheet', false)),
				),
			],
			() => this.grid.focus(),
		);
	}
	private set(changes: Record<string, unknown>): void {
		void this.grid.run({ t: 'page', s: this.sheetId, set: changes }).then(() => this.reopen());
	}
	private setPrinted(changes: object): void {
		void this.grid.runChecked({ t: 'page', s: this.sheetId, ...changes }).then(() => this.reopen());
	}
	/** Shows what the file says after a change. */
	private reopen(): void {
		if (this.grid.side.kind === 'page') {
			void pagePanel(this.grid);
		}
	}
	private paperSection(): HTMLElement {
		const paper = this.setup.paper ?? (USES_LETTER ? 1 : 9);
		return section(
			t('sheet.paper'),
			labelled(
				t('sheet.paperSize'),
				choiceField(
					[
						...Object.entries(PAPERS).map(([id, [name]]) => [id, name] as [string, string]),
						...(PAPERS[paper] ? [] : [[String(paper), `#${paper}`] as [string, string]]),
					],
					String(paper),
					paperId => this.set({ paper: +paperId }),
				),
			),
			labelled(
				t('sheet.direction'),
				choiceField(
					[
						['', t('sheet.upright')],
						['wide', t('sheet.sideways')],
					],
					this.setup.wide ? 'wide' : '',
					direction => this.set({ wide: direction ? true : null }),
				),
			),
		);
	}
	private scalingSection(): HTMLElement {
		const fit = this.setup.fit;
		const scaling = !fit
			? 'scale'
			: fit.w === 1 && fit.h === 0
				? 'width'
				: fit.w === 0 && fit.h === 1
					? 'height'
					: fit.w === 1 && fit.h === 1
						? 'one'
						: 'pages';
		return section(
			t('sheet.scaling'),
			choiceField(
				[
					['scale', t('sheet.fit.scale')],
					['width', t('sheet.fit.width')],
					['height', t('sheet.fit.height')],
					['one', t('sheet.fit.one')],
					['pages', t('sheet.fit.pages')],
				],
				scaling,
				choice =>
					this.set({
						fit:
							choice === 'scale'
								? null
								: {
										width: { w: 1, h: 0 },
										height: { w: 0, h: 1 },
										one: { w: 1, h: 1 },
										pages: { w: fit?.w || 1, h: 2 },
									}[choice],
					}),
			),
			scaling === 'scale' &&
				labelled(
					t('sheet.percent'),
					textField(String(this.setup.scale), typed =>
						this.set({ scale: Math.min(400, Math.max(10, Math.round(Number(typed)) || 100)) }),
					),
				),
			scaling === 'pages' &&
				labelled(
					t('sheet.pagesAcross'),
					textField(String(fit!.w || ''), typed =>
						this.set({ fit: { w: Math.max(0, Math.floor(Number(typed)) || 0), h: fit!.h } }),
					),
				),
			scaling === 'pages' &&
				labelled(
					t('sheet.pagesDown'),
					textField(String(fit!.h || ''), typed =>
						this.set({ fit: { w: fit!.w, h: Math.max(0, Math.floor(Number(typed)) || 0) } }),
					),
				),
		);
	}
	private marginsSection(): HTMLElement {
		const marginName =
			MARGINS.find(([, margins]) =>
				(Object.keys(margins) as (keyof Page)[]).every(side => margins[side] === this.setup[side]),
			)?.[0] ?? 'own';
		return section(
			t('sheet.margins'),
			choiceField(
				[...MARGINS.map(([name]) => [name, t(`sheet.margins.${name}`)] as [string, string]), ['own', t('sheet.margins.own')]],
				marginName,
				choice => {
					const margins = MARGINS.find(item => item[0] === choice);
					if (margins) {
						this.set(margins[1]);
					}
				},
			),
			this.marginField('left'),
			this.marginField('right'),
			this.marginField('top'),
			this.marginField('bottom'),
			this.marginField('head'),
			this.marginField('foot'),
			checkbox(t('sheet.centerAcross'), !!this.setup.midH, isOn => this.set({ midH: isOn || null })),
			checkbox(t('sheet.centerDown'), !!this.setup.midV, isOn => this.set({ midV: isOn || null })),
		);
	}
	private marginField(side: 'left' | 'right' | 'top' | 'bottom' | 'head' | 'foot'): HTMLElement {
		return labelled(
			t(`sheet.margin.${side}`),
			textField(String(+(this.setup[side] * CM_PER_INCH).toFixed(2)), typed => {
				const entered = Number(typed.replace(',', '.'));
				this.set({ [side]: Number.isFinite(entered) && entered >= 0 ? Math.min(entered, 25) / CM_PER_INCH : this.setup[side] });
			}),
		);
	}
	private contentSection(): HTMLElement {
		return section(
			t('sheet.whatToPrint'),
			labelled(
				t('sheet.printArea'),
				cellsField(
					this.setup.area.map(areaName).join(' '),
					typed => {
						const areas = typed.trim() ? parseAreas(this.grid, typed) : null;
						if (areas === undefined) {
							reportProblem(t('problem.badRange', typed));
						} else {
							this.setPrinted({ area: areas });
						}
					},
					{ placeholder: t('sheet.everything') },
				),
			),
			labelled(t('sheet.titleRows'), this.titleField('rows')),
			labelled(t('sheet.titleCols'), this.titleField('cols')),
			checkbox(t('sheet.gridlines'), !!this.setup.lines, isOn => this.set({ lines: isOn || null })),
			checkbox(t('sheet.headings'), !!this.setup.names, isOn => this.set({ names: isOn || null })),
			checkbox(t('sheet.overThenDown'), !!this.setup.over, isOn => this.set({ over: isOn || null })),
		);
	}
	private titleField(kind: 'rows' | 'cols'): HTMLElement {
		return cellsField(this.titleText(kind), typed => {
			const area = typed.trim() ? this.grid.parseArea(typed)?.area : undefined;
			if (typed.trim() && !area) {
				reportProblem(t('problem.badRange', typed));
				return;
			}
			this.setPrinted({
				titles: { ...this.setup.titles, [kind]: area ? (kind === 'rows' ? [area.r1, area.r2] : [area.c1, area.c2]) : undefined },
			});
		});
	}
	private titleText(kind: 'rows' | 'cols'): string {
		const lines = this.setup.titles[kind];
		return lines
			? kind === 'rows'
				? `${lines[0] + 1}:${lines[1] + 1}`
				: areaName({ r1: 0, r2: 1048575, c1: lines[0], c2: lines[1] })
			: '';
	}
	private bandSection(kind: 'header' | 'footer'): HTMLElement {
		const parts = splitBand(this.setup[kind] ?? '');
		const setPart = (index: number, part: string) => {
			parts[index] = part;
			this.set({ [kind]: joinBand(parts) || null });
		};
		const fields = [0, 1, 2].map(index =>
			textField(parts[index], typed => setPart(index, typed), {
				'aria-label': t(`sheet.align.${['left', 'center', 'right'][index]}`),
				placeholder: t(`sheet.align.${['left', 'center', 'right'][index]}`),
			}),
		);
		let lastField = fields[1];
		fields.forEach(field =>
			field.addEventListener('focus', () => {
				lastField = field;
			}),
		);
		return section(
			t(`sheet.${kind}`),
			el('div', { class: 'three' }, ...fields),
			choiceField(
				[
					['', t('sheet.insertMark')],
					['&P', t('sheet.mark.page')],
					['&N', t('sheet.mark.pages')],
					['&D', t('sheet.mark.date')],
					['&T', t('sheet.mark.time')],
					['&A', t('sheet.mark.sheet')],
					['&F', t('sheet.mark.file')],
				],
				'',
				mark => {
					if (mark) {
						setPart(fields.indexOf(lastField), lastField.value + mark);
					}
				},
			),
		);
	}
}
/** The first page as it comes out, and how many there are; in a frame of its own, where the page's styles do not reach. */
async function preview(grid: Grid, box: HTMLElement): Promise<void> {
	const request: PrintAsk = {
		sheets: [grid.id],
		...pageBasis(grid),
		only: 0,
	};
	const { css, pages, count } = await ask<{ css: string; pages: PrintJob['pages']; count: number }>('print', request);
	const first = pages[0];
	if (!first) {
		box.replaceChildren(el('div', { class: 'quiet-text' }, t('sheet.nothingToPrint')));
		return;
	}
	const scale = Math.min(232 / first.width, 200 / first.height);
	const frame = el('div', { class: 'paper-view', style: `width:${first.width * scale}px;height:${first.height * scale}px` });
	const root = frame.attachShadow({ mode: 'open' });
	const sheetStyle = new CSSStyleSheet();
	sheetStyle.replaceSync(css);
	root.adoptedStyleSheets = [sheetStyle];
	const page = el('div', {
		style: `position:absolute;left:0;top:0;width:${first.width}pt;height:${first.height}pt;transform:scale(${scale * 0.75});transform-origin:0 0;color:#000`,
	});
	page.innerHTML = first.html;
	root.append(page);
	let pageIndex = 0;
	const pageNumber = el('span', {}, `1 / ${count}`);
	const turn = (step: number) => {
		pageIndex = Math.min(count - 1, Math.max(0, pageIndex + step));
		void ask<{ css: string; pages: PrintJob['pages'] }>('print', { ...request, only: pageIndex }).then(printed => {
			sheetStyle.replaceSync(printed.css);
			page.innerHTML = printed.pages[0].html;
			pageNumber.textContent = `${pageIndex + 1} / ${count}`;
		});
	};
	box.replaceChildren(
		frame,
		el(
			'div',
			{ class: 'row' },
			actionButton('‹', () => turn(-1), true),
			pageNumber,
			actionButton('›', () => turn(1), true),
		),
	);
}
