import { isInTable } from 'prosemirror-tables';
import { listKind, changeParagraph, indentStep } from '../word/edit';
import { sectionsOf, setSections, setup, Setup } from '../word/section';
import { changesOf } from '../word/track';
import { wordsIn } from './brush';
import type { Page } from './document';
import { tableItems, tablePicker } from './doc-cells';
import { caseItems, lettersPanel, numberPanel, pagePanel, paragraphPanel, signPanel, turned } from './doc-panels';
import { isUnderlined } from './doc-format';
import { insertItems } from './doc-insert';
import { editLink } from './doc-link';
import { selectedThing, pickPicture, pictureItems } from './doc-picture';
import { countPanel } from './doc-side';
import { askTool, colors, el, icon, icons, Item, keyText, menu, divider, t, tool } from './kit';

const FONTS = [
	'Calibri',
	'Arial',
	'Times New Roman',
	'Cambria',
	'Georgia',
	'Verdana',
	'Courier New',
	'微軟正黑體',
	'新細明體',
	'標楷體',
	'微软雅黑',
	'宋体',
];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
const ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;
icons({
	letters: 'M2 12 5.500 3.500 9 12M3.200 9h4.600M12 5v5M10.500 6.500 12 5l1.500 1.500M10.500 8.500 12 10l1.500-1.500',
	para: 'M7 2.500h6M9 2.500v11M12 2.500v11M9 8H7a2.750 2.750 0 0 1 0-5.500',
});

/** The bar above the document. What is used all the time has a button; the rest is in menus, so it stays short in a narrow window. */
export class Bar {
	readonly dom: HTMLElement;
	private readonly buttons: Record<string, HTMLElement> = {};
	constructor(private readonly page: Page) {
		const addTool = (key: string, iconName: string, title: string, onPress: () => void, options = {}) =>
			(this.buttons[key] = tool(iconName, title, onPress, options));
		const focusText = () => page.view.focus();
		const runHistory = (which: 'undo' | 'redo') => () => page.sync.run(which);
		const addMenu = (key: string, title: string, makeItems: () => Item[], options: object) =>
			addTool(key, key, title, () => menu(makeItems(), this.buttons[key], focusText), { menu: true, ...options });
		const addTextMenu = (key: string, makeItems: () => Item[]) =>
			addTool(key, '', t(`document.${key}`), () => menu(makeItems(), this.buttons[key], focusText), {
				menu: true,
				text: t(`document.${key}`),
			});
		const addPicker = (key: string, title: string, options: [string, string][], onPick: (value: string) => void) => {
			const select = el(
				'select',
				{
					class: `pick ${key}`,
					title,
					'aria-label': title,
					onchange: () => {
						onPick(select.value);
						focusText();
					},
				},
				...options.map(([value, label]) => el('option', { value }, label)),
			);
			return (this.buttons[key] = select);
		};
		const rankOf = (name: string) =>
			/^normal$/i.test(name)
				? 0
				: /^heading \d$/i.test(name)
					? +name.slice(8)
					: /^title$/i.test(name)
						? 10
						: /^subtitle$/i.test(name)
							? 11
							: 20;
		const styles = Object.values(page.looks.styles)
			.filter(style => style.type === 'paragraph' && (style.id === page.looks.sheet.normal || style.quick || rankOf(style.name) < 4))
			.sort((first, second) => rankOf(first.name) - rankOf(second.name) || first.name.localeCompare(second.name));
		const forWriting: HTMLElement[] = page.isReadonly
			? [el('span', { class: 'quiet-text' }, t('ui.readonly'))]
			: [
					addTool('undo', 'undo', `${t('ui.undo')} (${keyText('Ctrl+Z')})`, runHistory('undo')),
					addTool('redo', 'redo', `${t('ui.redo')} (${keyText('Ctrl+Y')})`, runHistory('redo')),
					divider(),
					addPicker(
						'style',
						t('document.style'),
						styles.map(style => [style.id, this.styleName(style.name)]),
						id => page.format.setStyle(id),
					),
					addPicker(
						'font',
						t('document.font'),
						FONTS.map(font => [font, font]),
						font => page.format.changeLetters({ font }),
					),
					addPicker(
						'size',
						t('ui.fontSize'),
						SIZES.map(size => [String(size), String(size)]),
						size => page.format.changeLetters({ size: +size }),
					),
					addTool('bold', 'bold', `${t('ui.bold')} (${keyText('Ctrl+B')})`, () =>
						page.format.changeLetters({ bold: !page.format.lookHere().bold }),
					),
					addTool('italic', 'italic', `${t('ui.italic')} (${keyText('Ctrl+I')})`, () =>
						page.format.changeLetters({ italic: !page.format.lookHere().italic }),
					),
					addTool('under', 'underline', `${t('ui.underline')} (${keyText('Ctrl+U')})`, () =>
						page.format.changeLetters({ under: !isUnderlined(page.format.lookHere()) }),
					),
					addMenu('letters', t('document.letters'), () => this.letters(), {}),
					addTool('ink', 'ink', t('ui.textColor'), () =>
						colors(this.buttons.ink, t('ui.automatic'), color => page.format.changeLetters({ color }), focusText),
					),
					addTool('fill', 'marker', t('document.highlight'), () =>
						colors(this.buttons.fill, t('ui.noFill'), color => page.format.changeLetters({ back: color }), focusText),
					),
					this.brushButton(),
					divider(),
					addMenu(
						'left',
						t('document.align'),
						() =>
							ALIGNMENTS.map(align => ({
								text: t(`ui.align.${align}`),
								icon: align,
								on: this.alignment() === align,
								act: () => page.format.changeParas(ppr => changeParagraph(ppr, { align }, page.looks)),
							})),
						{},
					),
					addTool('bullet', 'list', t('document.bullets'), () => page.format.toggleList('bullet')),
					addTool('number', 'numbers', t('document.numbers'), () => page.format.toggleList('number')),
					addMenu('para', t('document.paragraph'), () => this.paragraph(), {}),
					divider(),
					addMenu('table', t('document.table'), () => tableItems(page), {}),
					addMenu('picture', t('document.picture'), () => pictureItems(page), {}),
					addTextMenu('insert', () => this.insert()),
					addTextMenu('layout', () => this.layout()),
					addTextMenu('review', () => this.review()),
				];
		this.dom = el(
			'div',
			{ class: 'bar', role: 'toolbar' },
			...forWriting,
			tool('find', `${t('ui.find')} (${keyText('Ctrl+F')})`, () => page.finder.open(false)),
			el('span', { class: 'gap' }),
			askTool(),
			tool('window', t('ui.ownWindow'), () => page.sync.run('office.openInWindow')),
		);
		page.phone?.dressBar(this.dom, forWriting);
	}
	/** One press for the next selection, two for all until Escape. */
	private brushButton(): HTMLElement {
		const button = tool('brush', `${t('document.brush')} (${keyText('Ctrl+Shift+C')})`, event => {
			if (this.page.format.picked && event.detail < 2) {
				this.page.format.letGo();
			} else {
				this.page.format.pickUp(event.detail > 1);
			}
		});
		return (this.buttons.brush = button);
	}
	/** One of its buttons, for a panel to stand by. */
	buttonNamed(name: string): HTMLElement {
		return this.buttons[name];
	}
	private alignment(): string {
		const { page } = this;
		const ppr = page.format.pprHere();
		return ppr === undefined ? '' : (page.looks.para(ppr).align ?? 'left');
	}
	private styleName(name: string): string {
		const heading = /^heading (\d)$/i.exec(name);
		return heading
			? t('document.heading', heading[1])
			: /^normal$/i.test(name)
				? t('document.normal')
				: /^title$/i.test(name)
					? t('document.title')
					: /^quote$/i.test(name)
						? t('document.quote')
						: name;
	}
	/** Shows what is true at the caret. */
	show(): void {
		const { page, buttons: buttons } = this;
		if (page.isReadonly) {
			return;
		}
		const look = page.format.lookHere();
		const ppr = page.format.pprHere();
		const setPressed = (key: string, isOn: boolean) => {
			buttons[key].classList.toggle('on', isOn);
			buttons[key].setAttribute('aria-pressed', String(isOn));
		};
		setPressed('bold', !!look.bold);
		setPressed('italic', !!look.italic);
		setPressed('under', isUnderlined(look));
		const side = this.alignment() || 'left';
		if (buttons.left.dataset.side !== side) {
			buttons.left.dataset.side = side;
			buttons.left.firstElementChild!.replaceWith(icon(side));
		}
		const kind = ppr === undefined ? undefined : listKind(page.looks, ppr);
		setPressed('bullet', kind === 'bullet');
		setPressed('number', kind === 'number');
		buttons.table.hidden = !isInTable(page.view.state);
		buttons.picture.hidden = !selectedThing(page);
		setPressed('brush', !!page.format.picked);
		const choose = (key: string, value: string, name = value) => {
			const select = buttons[key] as HTMLSelectElement;
			if (![...select.options].some(option => option.value === value)) {
				select.prepend(el('option', { value }, name));
			}
			if (select.value !== value) {
				select.value = value;
			}
		};
		const styleId = (ppr === undefined ? undefined : page.looks.para(ppr).style) ?? page.looks.sheet.normal ?? '';
		choose('style', styleId, this.styleName(page.looks.styles[styleId]?.name ?? styleId));
		choose('font', look.font ?? look.asia ?? 'Times New Roman');
		choose('size', String(look.size ?? 11));
	}

	private letters(): Item[] {
		const { page } = this;
		const look = page.format.lookHere();
		return [
			{ text: t('ui.strike'), icon: 'strike', on: !!look.strike, act: () => page.format.changeLetters({ strike: !look.strike }) },
			{
				text: t('document.super'),
				on: look.raise === 'super',
				act: () => page.format.changeLetters({ raise: look.raise === 'super' ? null : 'super' }),
			},
			{
				text: t('document.sub'),
				on: look.raise === 'sub',
				act: () => page.format.changeLetters({ raise: look.raise === 'sub' ? null : 'sub' }),
			},
			'-',
			{ text: t('document.case'), act: () => menu(caseItems(page), this.buttons.letters, () => page.view.focus()) },
			{ text: t('document.lettersMore'), act: () => lettersPanel(page, this.buttons.letters) },
			'-',
			{ text: t('document.clearLooks'), icon: 'clear', act: () => page.format.clear() },
		];
	}
	private paragraph(): Item[] {
		const { page } = this;
		const ppr = page.format.pprHere();
		const look = ppr === undefined ? undefined : page.looks.para(ppr);
		const changeTo = (change: Parameters<typeof changeParagraph>[1]) => () =>
			page.format.changeParas(para => changeParagraph(para, change, page.looks));
		return [
			{ text: t('document.outdent'), icon: 'outdent', act: () => page.format.changeParas(para => indentStep(para, page.looks, -1)) },
			{ text: t('document.indent'), icon: 'indent', act: () => page.format.changeParas(para => indentStep(para, page.looks, 1)) },
			'-',
			...[1, 1.15, 1.5, 2].map((lines): Item => ({
				text: t('document.lines', lines),
				on: Math.abs((look?.line ?? 1) - lines) < 0.03 && !look?.exact,
				act: changeTo({ line: lines }),
			})),
			'-',
			{ text: t(look?.before ? 'document.noSpaceBefore' : 'document.spaceBefore'), act: changeTo({ before: look?.before ? 0 : 12 }) },
			{ text: t(look?.after ? 'document.noSpaceAfter' : 'document.spaceAfter'), act: changeTo({ after: look?.after ? 0 : 8 }) },
			'-',
			{ text: t('document.paragraphMore'), act: () => paragraphPanel(page, this.buttons.para) },
		];
	}
	private insert(): Item[] {
		const { page } = this;
		const button = this.buttons.insert;
		const pageHere = () => (page.pages ? page.pages.pageAt(page.main.state.selection.head) : 0);
		return [
			{ text: t('document.picture'), icon: 'picture', act: () => void pickPicture(page) },
			{ text: t('document.tableMore'), icon: 'table', act: () => tablePicker(page, button) },
			{ text: t('document.link'), icon: 'link', key: keyText('Ctrl+K'), act: () => editLink(page) },
			'-',
			{ text: t('document.header'), act: () => page.writeMargin(pageHere(), 'header') },
			{ text: t('document.footer'), act: () => page.writeMargin(pageHere(), 'footer') },
			{ text: t('document.pageNumberMore'), act: () => numberPanel(page, button) },
			...insertItems(page, button),
			'-',
			{ text: t('document.pageBreak'), key: keyText('Ctrl+Enter'), act: () => page.format.insertBreak('page') },
			{ text: t('document.signs'), act: () => signPanel(page, button) },
		];
	}
	private layout(): Item[] {
		const { page } = this;
		const button = this.buttons.layout;
		const index = page.sectionHere();
		const section = sectionsOf(page.main.state.doc)[index].at;
		const isSideways = section.paper.w > section.paper.h;
		const changeTo = (change: Setup) => () =>
			page.editDocument(tr =>
				setSections(
					tr,
					other => other === index,
					found => setup(found, change),
				),
			);
		return [
			{ text: t('document.upright'), on: !isSideways, act: changeTo(isSideways ? turned(section.paper) : {}) },
			{ text: t('document.sideways'), on: isSideways, act: changeTo(isSideways ? {} : turned(section.paper)) },
			'-',
			...[1, 2, 3].map((count): Item => ({
				text: t(count === 1 ? 'document.oneColumn' : 'document.columns', count),
				on: section.cols.length === count,
				act: changeTo({ cols: count }),
			})),
			'-',
			{ text: t('document.pageBreak'), key: keyText('Ctrl+Enter'), act: () => page.format.insertBreak('page') },
			{ text: t('document.columnBreak'), act: () => page.format.insertBreak('column') },
			{ text: t('document.sectionPage'), act: () => page.format.breakSection('nextPage') },
			{ text: t('document.sectionHere'), act: () => page.format.breakSection('continuous') },
			'-',
			{ text: t('document.pageSetup'), icon: 'page', act: () => pagePanel(page, button) },
		];
	}
	private review(): Item[] {
		const { page } = this;
		const button = this.buttons.review;
		const hasChanges = changesOf(page.main.state.doc).length > 0;
		const isInner = !!page.writing;
		return [
			{ text: t('document.newComment'), icon: 'comment', off: isInner, act: () => page.comment() },
			{
				text: t('document.reviewPane'),
				icon: 'side',
				on: page.openTab === 'review',
				act: () => page.toggleSide(page.openTab === 'review' ? undefined : 'review'),
			},
			'-',
			{ text: t('document.trackChanges'), on: page.tracking.isOn, act: () => page.tracking.setOn(!page.tracking.isOn) },
			{ text: t('document.finalView'), on: page.final, act: () => page.setFinal(!page.final) },
			...(hasChanges
				? ([
						{ text: t('document.nextChange'), icon: 'down', off: isInner, act: () => page.tracking.goToChange(1) },
						{ text: t('document.previousChange'), icon: 'up', off: isInner, act: () => page.tracking.goToChange(-1) },
						{ text: t('document.accept'), icon: 'check', off: isInner, act: () => page.tracking.decide(true) },
						{ text: t('document.reject'), icon: 'close', off: isInner, act: () => page.tracking.decide(false) },
					] as Item[])
				: []),
			'-',
			{
				text: t('document.outline'),
				icon: 'list',
				on: page.openTab === 'outline',
				act: () => page.toggleSide(page.openTab === 'outline' ? undefined : 'outline'),
			},
			{ text: t('document.wordCount'), act: () => countPanel(page, button, wordsIn) },
		];
	}
}
