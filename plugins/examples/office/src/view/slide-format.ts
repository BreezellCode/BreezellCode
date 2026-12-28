import type { Item } from '../slides/deck';
import type { ParaEdit, LetterLook, SlideOp } from '../slides/edit';
import type { Body, Para } from '../slides/text';
import { clamp, View } from './slides';
import { caretOf, ParaSet, setLook, wholeText } from './slide-text';

/** Several edits as one, so that undo takes them back together. */
export const inOneStep = (ops: SlideOp[]): SlideOp => (ops.length > 1 ? { t: 'many', ops } : ops[0]);

/** How letters and paragraphs look: those selected in the text being typed, or all of the shapes and cells that are selected. */
export class Format {
	/** The look of a shape, to be given to the one clicked next. */
	brush?: { s: number; id: string; set: LetterLook; keep: boolean };

	constructor(private readonly view: View) {}

	/** Every text that is selected as a whole. */
	private *texts(): Generator<{ at: string; b: Body }> {
		const { area } = this.view;
		const textsOf = function* (items: readonly Item[]): Generator<{ at: string; b: Body }> {
			for (const item of items) {
				if (item.b) {
					yield { at: item.id, b: item.b };
				}
				for (const [row, tableRow] of (item.rows ?? []).entries()) {
					for (const [col, cell] of tableRow.c.entries()) {
						if (
							cell &&
							(!area || area.id !== item.id || (row >= area.a[0] && row <= area.a[2] && col >= area.a[1] && col <= area.a[3]))
						) {
							yield { at: `${item.id}/${row},${col}`, b: cell.b };
						}
					}
				}
				if (item.kids && !item.fixed) {
					yield* textsOf(item.kids);
				}
			}
		};
		yield* textsOf(this.view.selected);
	}
	/** Writes every text that is selected as a whole, once the edits before are done. */
	write(edited: (body: Body) => ParaEdit[]): void {
		const { view } = this;
		void view.line.then(() => {
			const ops = [...this.texts()].map((text): SlideOp => ({ t: 'words', s: view.slideId, at: text.at, paras: edited(text.b) }));
			if (ops.length) {
				void view.run(inOneStep(ops));
			}
		});
	}
	/** Takes the words out of the cells that are chosen; their look stays. */
	emptyCells(): void {
		this.write(body => [{ p: 0, runs: body.paras[0]?.runs[0] ? [{ k: body.paras[0].runs[0].k, t: '' }] : [] }]);
	}
	setLetters(look: LetterLook): void {
		const { view } = this;
		view.actedAt = Date.now();
		const edit = view.edit;
		if (view.readOnly) {
			return;
		}
		if (edit && !view.area) {
			if (!caretOf(edit.body)) {
				edit.body.focus();
			}
			const isApplied = setLook(edit.body, look, edit.fileBody.scale ?? 1);
			edit.body.focus({ preventScroll: true });
			if (isApplied) {
				edit.dirty = true;
				edit.typed++;
				view.commit();
			}
			view.updateBar();
			return;
		}
		this.write(body => wholeText(body, look));
	}
	/** Something for whole paragraphs, the same for all of them or by how each is. */
	setParas(changes: ParaSet | ((paragraph: Para) => ParaSet)): void {
		const { view } = this;
		if (view.readOnly) {
			return;
		}
		const edit = view.edit;
		const selected = edit && !view.area && caretOf(edit.body);
		const changesOf = (paragraph: Para | undefined) =>
			typeof changes === 'function'
				? changes(paragraph ?? edit?.fileBody.paras[0] ?? { lvl: 0, l: 0, i: 0, runs: [], end: {} })
				: changes;
		if (edit && selected) {
			for (let index = selected.a[0]; index <= selected.b[0]; index++) {
				const line = edit.body.children[index] as HTMLElement;
				const lineChanges = changesOf(edit.fileBody.paras[+(line.dataset.p ?? index)]);
				line.dataset.pset = JSON.stringify({ ...(JSON.parse(line.dataset.pset ?? '{}') as ParaSet), ...lineChanges });
				if (lineChanges.al) {
					line.style.textAlign = lineChanges.al;
				}
			}
			edit.dirty = true;
			edit.typed++;
			view.commit();
			view.updateBar();
			return;
		}
		this.write(body => wholeText(body).map((edit, index) => ({ ...edit, ...changesOf(body.paras[index]) })));
	}
	indent(by: number): void {
		this.setParas(paragraph => ({ lvl: clamp(paragraph.lvl + by, 0, 8) }));
	}
	toggle(attribute: 'b' | 'i' | 'u' | 'x'): void {
		this.setLetters({ [attribute]: !this.now()[attribute] });
	}

	/** How the text at the caret, or the first one selected, looks now. */
	now(): LetterLook & { p?: Para; body?: Body } {
		const { edit, area } = this.view;
		const first = [...this.texts()][0];
		const body = edit?.fileBody ?? first?.b;
		if (edit && !area) {
			const node = getSelection()?.focusNode;
			const element = (node?.nodeType === 3 ? node.parentElement : (node as HTMLElement | null))?.closest?.<HTMLElement>('span, .p');
			if (element && edit.body.contains(element)) {
				const style = getComputedStyle(element);
				const size = element.closest<HTMLElement>('[data-s]')?.dataset.s;
				const line = element.closest<HTMLElement>('.p');
				const verticalAlign = style.verticalAlign;
				return {
					b: +style.fontWeight >= 600,
					i: style.fontStyle === 'italic',
					u: style.textDecorationLine.includes('underline'),
					x: style.textDecorationLine.includes('line-through'),
					f: style.fontFamily.split(',')[0].replace(/"/g, ''),
					r: verticalAlign === 'super' || verticalAlign === 'sub' ? verticalAlign : null,
					a: element.dataset.a ?? null,
					...(size ? { s: +size } : {}),
					p: edit.fileBody.paras[+(line?.dataset.p ?? 0)],
					body: edit.fileBody,
				};
			}
		}
		const paragraph = body?.paras[0];
		const run = body?.paras.flatMap(paragraph => paragraph.runs)[0] ?? paragraph?.end;
		return run
			? {
					b: !!run.b,
					i: !!run.i,
					u: !!run.u,
					x: !!run.x,
					s: run.s,
					f: run.f?.split(',')[0].replace(/"/g, ''),
					r: run.r ?? null,
					a: run.a ?? null,
					p: paragraph,
					body,
				}
			: {};
	}

	/** Takes the look of the shape that is selected, or puts the brush away. */
	takeBrush(keep: boolean): void {
		const { view } = this;
		const item = view.selected[0];
		if (this.brush || !item) {
			this.brush = undefined;
		} else {
			const { p: _paragraph, body: _body, a: _link, ...look } = this.now();
			const color = [...this.texts()][0]?.b.paras.flatMap(paragraph => paragraph.runs)[0]?.c;
			this.brush = { s: view.slideId, id: item.id, set: { ...look, ...(color ? { c: color } : {}) }, keep };
		}
		view.roll.classList.toggle('brushing', !!this.brush);
		view.updateBar();
	}
	useBrush(item: Item): void {
		const { view } = this;
		const brush = this.brush!;
		if (!brush.keep) {
			this.brush = undefined;
			view.roll.classList.remove('brushing');
		}
		const words = Object.keys(brush.set).length
			? [...this.texts()].map((text): SlideOp => ({ t: 'words', s: view.slideId, at: text.at, paras: wholeText(text.b, brush.set) }))
			: [];
		const ops: SlideOp[] = [
			...(item.k === 'table' || item.k === 'chart'
				? []
				: [{ t: 'brush', s: brush.s, id: brush.id, to: view.slideId, ids: [item.id] } satisfies SlideOp]),
			...words,
		];
		if (ops.length) {
			void view.run(inOneStep(ops));
		}
	}
}
