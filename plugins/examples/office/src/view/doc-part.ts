import type { Node } from 'prosemirror-model';
import { Plugin, PluginKey, Selection, TextSelection, Transaction } from 'prosemirror-state';
import { StepMap } from 'prosemirror-transform';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import { differ } from '../word/edit';
import { fieldsIn, newField, verb } from '../word/fields';
import { partsOf, storeOf } from '../word/schema';
import { partFor, sectionsOf, setSections, setup, withRef } from '../word/section';
import type { Page } from './document';
import { el, menu, t, tool } from './kit';
import { setTabs, TABS_KEY } from './pages-tabs';

const WORKED_OUT = new PluginKey<DecorationSet>('signs');
const nameOf = (): string => `office${Math.random().toString(36).slice(2, 10)}`;
/** The document's part with this kind and id. */
export const partOf = (doc: Node, key: string) => partsOf(doc).find(part => `${part.kind}:${part.id}` === key);

/**
 * A header, footer or note while it is written: an editor of its own over its place on the page. Its steps are steps of
 * the document, moved to where the part is in it; what changes there otherwise (undo, the agent) comes back as a difference.
 */
export class Writing {
	readonly view: EditorView;
	private readonly box: HTMLElement;
	private readonly kind: string;
	private readonly strip?: HTMLElement;
	constructor(
		private readonly page: Page,
		public pageIndex: number,
		readonly key: string,
		at?: { left: number; top: number },
	) {
		const { pages } = page;
		this.kind = key.split(':')[0];
		pages!.hiddenPart = `${pageIndex}:${this.isMargin ? this.kind : key}`;
		pages!.draw();
		this.box = el('div', { class: `writing ${this.kind}` });
		this.box.addEventListener(
			'keydown',
			event => {
				if (event.key === 'Escape' && !event.isComposing) {
					event.preventDefault();
					event.stopPropagation();
					page.stopWriting();
				}
			},
			true,
		);
		page.paper.append(this.box);
		const doc = partOf(page.main.state.doc, key)!.node;
		this.view = new EditorView(
			{ mount: this.box.appendChild(el('div')) },
			page.editor(page.stateOf(doc, this.workedOutPlugin()), tr => this.dispatch(tr)),
		);
		if (this.isMargin) {
			this.strip = this.makeStrip();
			/* the part may be wider than a phone's screen: there the strip stays where it is seen */
			(page.phone ? page.desk : this.box).append(this.strip);
		}
		this.view.dom.style.minHeight = '1em';
		this.place();
		const found = at && this.view.posAtCoords(at);
		this.view.dispatch(
			this.view.state.tr.setSelection(
				found ? Selection.near(this.view.state.doc.resolve(found.pos)) : Selection.atEnd(this.view.state.doc),
			),
		);
		this.view.focus();
		this.setTabs();
	}
	private get isMargin(): boolean {
		return this.kind === 'header' || this.kind === 'footer';
	}
	/** What is worked out for this page: its number and the note's. */
	private workedOutPlugin(): Plugin<DecorationSet> {
		const decorate = (doc: Node) => {
			const decorations: Decoration[] = [];
			const valueOf = this.page.pages!.fieldValues(this.pageIndex);
			doc.descendants((para, pos) => {
				if (para.type.name !== 'para') {
					return !para.isAtom;
				}
				for (const field of fieldsIn(para)) {
					const value = valueOf(field.code);
					const from = pos + 1 + field.a;
					const to = pos + 1 + field.b;
					if (value !== undefined && para.textBetween(field.a, field.b) !== value) {
						if (to > from) {
							decorations.push(Decoration.inline(from, to, { class: 'worked' }));
						}
						decorations.push(
							Decoration.widget(from, () => el('span', {}, value), {
								key: value,
								side: 1,
								marks: para.nodeAt(field.a)?.marks,
							}),
						);
					}
				}
				para.forEach((child, offset) => {
					if (child.attrs.kind === 'ref') {
						decorations.push(
							Decoration.node(pos + 1 + offset, pos + 2 + offset, {
								'data-no': this.page.notes.get(this.key) ?? '',
							}),
						);
					}
				});
				return false;
			});
			return DecorationSet.create(doc, decorations);
		};
		return new Plugin<DecorationSet>({
			key: WORKED_OUT,
			state: {
				init: (_, state) => decorate(state.doc),
				apply: (tr, decorations) => (tr.docChanged || tr.getMeta(WORKED_OUT) ? decorate(tr.doc) : decorations),
			},
			props: { decorations: state => WORKED_OUT.getState(state) },
		});
	}
	private dispatch(tr: Transaction): void {
		tr = this.page.tracking.recorded(this.view.state, tr);
		const { state, transactions } = this.view.state.applyTransaction(tr);
		const { main } = this.page;
		this.view.updateState(state);
		if (!tr.getMeta('outer') && transactions.some(applied => applied.docChanged)) {
			const part = partOf(main.state.doc, this.key);
			const outerTr = main.state.tr;
			if (part) {
				const toOuter = StepMap.offset(part.pos + 1);
				for (const applied of transactions) {
					for (const step of applied.steps) {
						outerTr.step(step.map(toOuter)!);
					}
				}
				main.dispatch(outerTr.setMeta('inner', true));
			}
		}
		if (tr.docChanged) {
			this.setTabs();
		}
		this.page.showTools();
	}
	/** After the document was changed from elsewhere. */
	follow(): void {
		const current = partOf(this.page.main.state.doc, this.key)?.node;
		const { state } = this.view;
		if (!current) {
			this.page.stopWriting();
			return;
		}
		const difference = differ(state.doc, current);
		if (difference) {
			this.view.dispatch(
				state.tr.replace(difference.from, difference.a, current.slice(difference.from, difference.b)).setMeta('outer', true),
			);
		}
	}
	/** Goes where the page has the part now. */
	place(): void {
		const { pages, paper, zoom } = this.page;
		const place = pages?.sheets.drawn(this.pageIndex, this.key);
		if (!pages || (this.isMargin && this.pageIndex >= pages.laid.pages.length)) {
			this.page.stopWriting();
			return;
		}
		if (!place) {
			return;
		}
		if (place.n !== this.pageIndex) {
			this.pageIndex = place.n;
			pages.hiddenPart = `${place.n}:${this.key}`;
			pages.draw();
			this.view.dispatch(this.view.state.tr.setMeta(WORKED_OUT, true));
			this.place();
			return;
		}
		const target = place.e.getBoundingClientRect();
		const sheet = paper.getBoundingClientRect();
		Object.assign(this.box.style, {
			left: `${(target.left - sheet.left) / zoom}px`,
			top: `${(target.top - sheet.top) / zoom}px`,
			width: `${target.width / zoom}px`,
		});
		if (this.isMargin) {
			/* the strip stands on the free side if it fits there */ const { header, footer } =
				pages.sections[pages.laid.pages[this.pageIndex].section].paper;
			this.box.classList.toggle('inward', (this.kind === 'header' ? header : footer) < 25);
			pages.sheets.edge(this.view.dom, this.pageIndex, this.kind);
		}
	}
	private setTabs(): void {
		const tabbedParas: number[] = [];
		this.view.state.doc.descendants((node, pos) => {
			if (node.type.name !== 'para') {
				return !node.isAtom;
			}
			if (node.textContent.includes('\t')) {
				tabbedParas.push(pos);
			}
			return false;
		});
		if (tabbedParas.length || TABS_KEY.getState(this.view.state)!.find().length) {
			setTabs(this.view, tabbedParas, this.page);
		}
	}
	destroy(): void {
		const { pages } = this.page;
		this.view.destroy();
		this.box.remove();
		this.strip?.remove();
		if (pages) {
			pages.hiddenPart = '';
			pages.draw();
		}
	}

	/** What it is, and what can be set for it. */
	private makeStrip(): HTMLElement {
		const { page, kind } = this;
		const marginKind = kind as 'header' | 'footer';
		const laidPage = page.pages!.laid.pages[this.pageIndex];
		const variant = page.pages!.parts.which(laidPage.section, laidPage.first, laidPage.no);
		const name = t(`document.${kind}`) + (variant === 'default' ? '' : ` (${t(`document.${variant}Page`)})`);
		const optionsButton = tool('more', t('document.headerOptions'), () => {
			const { doc } = page.main.state;
			const sections = sectionsOf(doc);
			const index = laidPage.section;
			const section = sections[index].at;
			const hasEvenPages = page.pages!.parts.even;
			const isOwn = !!section[marginKind === 'header' ? 'heads' : 'feet'][variant];
			const reopenAfter = (change: (tr: Transaction) => void) => () => page.writeMargin(this.pageIndex, marginKind, change);
			menu(
				[
					{ text: t('document.pageNumber'), act: () => this.insertPageNumber('PAGE') },
					{
						text: t('document.pageNumberOf'),
						act: () => this.insertPageNumber('PAGE', 'NUMPAGES'),
					},
					'-',
					{
						text: t('document.differentFirst'),
						on: section.first,
						act: reopenAfter(tr =>
							setSections(
								tr,
								other => other === index,
								found => setup(found, { first: !section.first }),
							),
						),
					},
					{
						text: t('document.differentEven'),
						on: hasEvenPages,
						act: reopenAfter(tr => {
							const storePos = tr.doc.content.size - storeOf(tr.doc).nodeSize;
							tr.setNodeAttribute(storePos, 'set', {
								...(storeOf(tr.doc).attrs.set as object),
								even: !hasEvenPages,
							});
						}),
					},
					...(index
						? [
								{
									text: t('document.asBefore'),
									on: !isOwn,
									act: reopenAfter(tr => {
										if (isOwn) {
											setSections(
												tr,
												other => other === index,
												found => withRef(found, marginKind, variant, ''),
											);
										} else {
											partFor(tr, index, marginKind, variant, nameOf(), true);
										}
									}),
								},
							]
						: []),
				],
				optionsButton,
				() => this.view.focus(),
			);
		});
		return el(
			'div',
			{ class: 'strip' },
			el('span', {}, name),
			optionsButton,
			tool('close', `${t('ui.close')} (Esc)`, () => page.stopWriting()),
		);
	}
	/** The number of the page at the caret, or that and how many there are. */
	insertPageNumber(...codes: ('PAGE' | 'NUMPAGES')[]): void {
		const { state } = this.view;
		const marks = state.storedMarks ?? state.selection.$from.marks();
		const valueOf = this.page.pages!.fieldValues(this.pageIndex);
		const nodes = codes.flatMap((code, index) => [
			...(index ? [state.schema.text(' / ', marks)] : []),
			...newField(state.schema, code, valueOf(code) ?? '1', marks),
		]);
		const tr = state.tr.replaceWith(state.selection.from, state.selection.to, nodes);
		this.view.dispatch(
			tr.setSelection(TextSelection.create(tr.doc, state.selection.from + nodes.reduce((length, node) => length + node.nodeSize, 0))),
		);
		this.view.focus();
	}
}
export { nameOf, verb };
