import type { Node } from 'prosemirror-model';
import { NodeSelection } from 'prosemirror-state';
import type { EditorView, NodeView } from 'prosemirror-view';
import type { Media } from '../word/docx';
import { boxText, boxWith, Crop, cropOf, cropped, described, extentOf, newPicture, Place, placed, placeOf, sized } from '../word/picture';
import { PT, shift } from './brush';
import type { Page } from './document';
import { choiceRow, PIXELS_PER_CM } from './doc-panels';
import { formButton, checkRow, buttonLine, numberInput, panel, row, wideField } from './form';
import { kindOf } from './inline';
import { call, el, reportProblem, keepTypingInField, Item, hasMainKey, t } from './kit';
import { carry, Dragging, liftByFinger } from './doc-touch';
import type { Point } from './touch';

interface Sized {
	w: number;
	h: number;
	xml: string;
}
/** Dragging a corner changes the size, an edge what is cut off, and the thing itself its place if it does not stand in a line. `show` draws it meanwhile. */
function drag(
	down: PointerEvent,
	dom: HTMLElement,
	page: Page,
	sized: Sized,
	show: (next: Sized) => void,
	commit: (next: Sized) => void,
): void {
	down.preventDefault();
	down.stopPropagation();
	const grip = down.target as HTMLElement;
	grip.setPointerCapture(down.pointerId);
	const { move, done } = dragging(grip.dataset?.side, { x: down.clientX, y: down.clientY }, dom, page, sized, show, commit);
	const onMove = (event: PointerEvent) => move({ x: event.clientX, y: event.clientY });
	const finish = () => {
		grip.removeEventListener('pointermove', onMove);
		grip.removeEventListener('pointerup', finish);
		grip.removeEventListener('pointercancel', finish);
		done();
	};
	grip.addEventListener('pointermove', onMove);
	grip.addEventListener('pointerup', finish);
	grip.addEventListener('pointercancel', finish);
}
/** What dragging does, for a mouse and a finger alike. */
function dragging(
	side: string | undefined,
	from: Point,
	dom: HTMLElement,
	page: Page,
	{ w: width, h: height, xml }: Sized,
	show: (next: Sized) => void,
	commit: (next: Sized) => void,
): Dragging {
	const box = dom.getBoundingClientRect();
	/* on a phone it may be drawn smaller than it is, to fit beside or below the text */
	const scale = page.phone && page.isFlowing && side ? box.width / width : page.zoom;
	/* made smaller, it is as large as it is seen; else a finger could go a long way before anything happens */
	const seen = { w: box.width / page.zoom, h: box.height / page.zoom };
	const label = page.phone && side === 'size' ? el('span', { class: 'size-label' }) : undefined;
	const crop = cropOf(xml) ?? { l: 0, t: 0, r: 0, b: 0 };
	const fullWidth = width / (1 - crop.l - crop.r);
	const fullHeight = height / (1 - crop.t - crop.b);
	let next: Sized | undefined;
	const move = (at: Point) => {
		const x = (at.x - from.x) / scale;
		const y = (at.y - from.y) / scale;
		if (Math.abs(x) + Math.abs(y) < 2 && !next) {
			return;
		}
		if (side === 'size') {
			const isSqueezed = scale !== page.zoom;
			const lengthOf = (whole: number, drawn: number, by: number) =>
				isSqueezed && by < 0 ? drawn + (by * scale) / page.zoom : whole + by;
			const newWidth = Math.max(12, Math.round(lengthOf(width, seen.w, x)));
			const newHeight = Math.max(
				1,
				Math.round(dom.classList.contains('shape') ? lengthOf(height, seen.h, y) : (height * newWidth) / width),
			);
			next = { w: newWidth, h: newHeight, xml: sized(xml, newWidth, newHeight) };
			if (label) {
				const sheet = page.paper.getBoundingClientRect();
				label.textContent = [newWidth, newHeight].map(length => (length / PIXELS_PER_CM).toFixed(1)).join(' × ') + ' cm';
				label.style.left = `${(box.left - sheet.left) / page.zoom}px`;
				label.style.top = `${(box.top - sheet.top) / page.zoom}px`;
				page.paper.append(label);
			}
		} else if (side) {
			const edge = side as keyof Crop;
			const isHorizontal = side === 'l' || side === 'r';
			const fullLength = isHorizontal ? fullWidth : fullHeight;
			const opposite = crop[({ l: 'r', r: 'l', t: 'b', b: 't' } as const)[edge]];
			const change = ((isHorizontal ? x : y) * (side === 'l' || side === 't' ? 1 : -1)) / fullLength;
			const newCrop = { ...crop, [edge]: Math.max(0, Math.min(1 - opposite - 12 / fullLength, crop[edge] + change)) };
			const newWidth = Math.round(fullWidth * (1 - newCrop.l - newCrop.r));
			const newHeight = Math.round(fullHeight * (1 - newCrop.t - newCrop.b));
			next = { w: newWidth, h: newHeight, xml: sized(cropped(xml, newCrop), newWidth, newHeight) };
		} else {
			shift(dom, x, y);
			const para = dom.closest('p')!;
			const paraRect = para.getBoundingClientRect();
			next = {
				w: width,
				h: height,
				xml: placed(xml, {
					fromX: 'column',
					fromY: 'paragraph',
					alignX: undefined,
					alignY: undefined,
					x: (box.left - paraRect.left) / scale - parseFloat(getComputedStyle(para).paddingLeft) + x,
					y: (box.top - paraRect.top) / scale + y,
				}),
			};
			return;
		}
		show(next);
	};
	return {
		move,
		done: () => {
			shift(dom, 0, 0);
			label?.remove();
			if (next) {
				commit(next);
			}
		},
	};
}
const setAttrs = (view: EditorView, pos: number | undefined, node: Node, changes: object): void => {
	if (pos !== undefined) {
		const tr = view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...changes }, node.marks);
		view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
	}
};
const isSizable = (xml: string): boolean => /<wp:(inline|anchor)\b/.test(xml);
const isGroup = (xml: string): boolean => /<wpg:|<wpc:/.test(xml);

/** A chart, drawn when it comes near the screen, or a shape. */
export class Box implements NodeView {
	readonly dom: HTMLElement;
	private isSelected = false;
	constructor(
		node: Node,
		view: EditorView,
		positionOf: () => number | undefined,
		private readonly page: Page,
	) {
		const dom = (this.dom = page.brush.bit(node) as HTMLElement);
		const xml = node.attrs.xml as string;
		const isChart = node.attrs.kind === 'chart';
		if (isChart) {
			page.viewport.watch(dom, isNear => {
				if (isNear) {
					page.viewport.unwatch(dom);
					void page.graphs.fillFrames(dom.parentElement!);
				}
			});
		}
		if (page.isReadonly) {
			return;
		}
		if (isSizable(xml) && !isGroup(xml)) {
			dom.append(el('span', { class: 'grip size', 'data-side': 'size' }));
		}
		const sized = { ...extentOf(xml), xml };
		const show = (next: Sized) => page.brush.stand(dom, next.xml, next.w, next.h);
		const commit = (next: Sized) => setAttrs(view, positionOf(), node, { xml: next.xml });
		dom.addEventListener('pointerdown', event => {
			if (
				!event.button &&
				this.isSelected &&
				page.isEditing &&
				isSizable(xml) &&
				((event.target as HTMLElement).dataset?.side || (placeOf(xml).wrap !== 'line' && event.pointerType !== 'touch'))
			) {
				drag(event, dom, page, sized, show, commit);
			}
		});
		if (page.phone) {
			liftByFinger(
				dom,
				() => this.isSelected && page.isEditing,
				from =>
					placeOf(xml).wrap === 'line' || page.isFlowing || !isSizable(xml)
						? carry(page, view, dom, positionOf)
						: dragging(undefined, from, dom, page, sized, show, commit),
			);
		}
		if (!isChart) {
			dom.addEventListener('dblclick', () => boxPanel(page));
		}
	}
	selectNode(): void {
		this.isSelected = true;
		this.dom.classList.add('on');
	}
	deselectNode(): void {
		this.isSelected = false;
		this.dom.classList.remove('on');
	}
	stopEvent(event: Event): boolean {
		return !!(event.target as HTMLElement).dataset?.side;
	}
	ignoreMutation(): boolean {
		return true;
	}
	destroy(): void {
		this.page.viewport.unwatch(this.dom);
	}
}

/** A picture in the text. Its bytes are only here while it is near the screen. */
export class Picture implements NodeView {
	readonly dom: HTMLElement;
	private readonly img = el('img', { draggable: false });
	private url = '';
	private isNear = false;
	constructor(
		private node: Node,
		private readonly view: EditorView,
		private readonly positionOf: () => number | undefined,
		private readonly page: Page,
	) {
		const gripAt = (side: string) => el('span', { class: `grip ${side}`, 'data-side': side });
		this.dom = el(
			'span',
			{ class: 'pic', 'data-part': node.attrs.part, 'data-key': node.attrs.media },
			this.img,
			...(page.isReadonly ? [] : ['size', 'l', 't', 'r', 'b'].map(gripAt)),
		);
		this.fit();
		page.viewport.watch(this.dom, isNear => {
			this.isNear = isNear;
			if (isNear) {
				void this.load();
			} else {
				this.unload();
			}
		});
		if (!page.isReadonly) {
			this.dom.addEventListener('pointerdown', event => this.press(event));
			this.dom.addEventListener('dragstart', event => {
				if (page.phone || placeOf(this.attrs.xml).wrap !== 'line') {
					event.preventDefault();
				}
			});
			if (page.phone) {
				liftByFinger(
					this.dom,
					() => this.dom.classList.contains('on') && page.isEditing,
					from => {
						this.setCropping(false);
						return placeOf(this.attrs.xml).wrap === 'line' || page.isFlowing
							? carry(page, view, this.dom, positionOf)
							: dragging(undefined, from, this.dom, page, this.attrs, this.show, this.commit);
					},
				);
			}
		}
	}
	private readonly show = (next: Sized): void => this.page.brush.fit(this.dom, next.xml, next.w, next.h);
	private readonly commit = (next: Sized): void => setAttrs(this.view, this.positionOf(), this.node, next);
	private get attrs(): { w: number; h: number; alt: string; xml: string; part: string; media: string } {
		return this.node.attrs as { w: number; h: number; alt: string; xml: string; part: string; media: string };
	}
	private press(event: PointerEvent): void {
		const side = (event.target as HTMLElement).dataset?.side;
		if (
			event.button ||
			!this.page.isEditing ||
			(!side && (event.pointerType === 'touch' || placeOf(this.attrs.xml).wrap === 'line' || !this.dom.classList.contains('on')))
		) {
			return;
		}
		if (!side) {
			this.setCropping(false);
		}
		drag(event, this.dom, this.page, this.attrs, this.show, this.commit);
	}
	/** Grips at the edges, to cut something off. */
	setCropping(isOn: boolean): void {
		this.dom.classList.toggle('cutting', isOn);
	}
	/** The size of the picture itself, in pixels. */
	get ownSize(): { w: number; h: number } {
		return { w: this.img.naturalWidth, h: this.img.naturalHeight };
	}
	private fit(): void {
		const { w: width, h: height, alt, xml } = this.attrs;
		this.page.brush.fit(this.dom, xml, width, height);
		this.img.alt = alt;
		this.dom.title = alt;
	}
	private async load(): Promise<void> {
		if (this.url) {
			return;
		}
		try {
			const bytes = await this.page.bytes(this.attrs.part, this.attrs.media);
			if (!this.isNear || this.url) {
				return;
			}
			if (!bytes) {
				this.showWhyNot();
				return;
			}
			this.url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: kindOf(bytes) }));
			this.img.onerror = () => this.showWhyNot();
			this.img.src = this.url;
		} catch {
			this.showWhyNot();
		}
	}
	private showWhyNot(): void {
		this.img.remove();
		if (!this.dom.querySelector('.why')) {
			this.dom.append(el('span', { class: 'why' }, t('document.pictureKind')));
		}
	}
	private unload(): void {
		if (this.url) {
			this.img.onerror = null;
			this.img.removeAttribute('src');
			URL.revokeObjectURL(this.url);
			this.url = '';
		}
	}
	update(node: Node): boolean {
		if (node.type !== this.node.type || node.attrs.part !== this.node.attrs.part || node.attrs.media !== this.node.attrs.media) {
			return false;
		}
		this.node = node;
		this.fit();
		return true;
	}
	selectNode(): void {
		this.dom.classList.add('on');
	}
	deselectNode(): void {
		this.dom.classList.remove('on');
		this.setCropping(false);
	}
	stopEvent(event: Event): boolean {
		return !!(event.target as HTMLElement).dataset?.side || (event.type === 'dragstart' && placeOf(this.attrs.xml).wrap !== 'line');
	}
	ignoreMutation(): boolean {
		return true;
	}
	destroy(): void {
		this.page.viewport.unwatch(this.dom);
		this.unload();
	}
}

/** The picture, shape or chart that is selected. */
/** Asks for a picture file and puts it in at the caret. */
export async function pickPicture(page: Page): Promise<void> {
	try {
		const picked = await call<{ name: string; bytes: Uint8Array } | undefined>('pickPicture');
		if (picked) {
			await addPicture(page, new Blob([new Uint8Array(picked.bytes)]), picked.name);
		}
	} catch (error) {
		reportProblem(error);
	}
}
/** Puts a picture in at the caret, not wider than the text. One of a kind that Word does not know becomes a PNG. */
export async function addPicture(page: Page, blob: Blob, name = ''): Promise<void> {
	let bytes = new Uint8Array(await blob.arrayBuffer());
	let type = /^image\/(png|jpeg|gif)$/.exec(kindOf(bytes))?.[1] as Media[string]['type'] | undefined;
	let bitmap: ImageBitmap;
	try {
		bitmap = await createImageBitmap(blob);
	} catch {
		throw new Error(t('document.badPicture', name));
	}
	if (!type) {
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
		bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
		type = 'png';
	}
	const paper = page.paperHere();
	const roomWidth = (paper.w - paper.left - paper.right) * PT;
	const scale = Math.min(1, roomWidth / bitmap.width);
	const key = `m${page.newId().toString(36)}`;
	page.sync.media[key] = { bytes, type };
	const width = Math.max(1, Math.round(bitmap.width * scale));
	const height = Math.max(1, Math.round(bitmap.height * scale));
	bitmap.close();
	const alt = name.replace(/\.\w+$/, '');
	page.edit(tr => {
		tr.replaceSelectionWith(
			page.schema.nodes.pic.create({ media: key, w: width, h: height, alt, xml: newPicture(key, width, height, alt) }),
			false,
		).scrollIntoView();
	});
}

export const selectedThing = (page: Page): { n: Node; pos: number } | undefined => {
	const selection = page.view.state.selection;
	return selection instanceof NodeSelection &&
		(selection.node.type.name === 'pic' || /^(shape|chart)$/.test((selection.node.attrs.kind as string) ?? ''))
		? { n: selection.node, pos: selection.from }
		: undefined;
};
/** The view of the chosen picture, which knows its real size and can be cut. */
const pictureViewOf = (page: Page, pos: number): Picture | undefined => {
	const dom = page.view.nodeDOM(pos) as (HTMLElement & { pmViewDesc?: { spec?: unknown } }) | null;
	const nodeView = dom?.pmViewDesc?.spec;
	return nodeView instanceof Picture ? nodeView : undefined;
};
export function pictureItems(page: Page): Item[] {
	const selected = selectedThing(page);
	if (!selected) {
		return [];
	}
	const xml = selected.n.attrs.xml as string;
	const wrapNow = placeOf(xml).wrap;
	const isFixed = !isSizable(xml);
	const isPicture = selected.n.type.name === 'pic';
	const placeAs = (place: Partial<Place>) => () => change(page, current => ({ xml: placed(current.xml, place) }));
	return [
		...(['line', 'square', 'top', 'behind', 'front'] as const).map((wrap): Item => ({
			text: t(`document.wrap.${wrap}`),
			on: wrapNow === wrap,
			off: isFixed,
			act: placeAs({
				wrap,
				...(wrapNow === 'line'
					? { alignX: wrap === 'square' ? 'right' : 'center', fromX: 'margin', y: 0, fromY: 'paragraph', gap: [0, 12, 0, 12] }
					: {}),
			}),
		})),
		'-',
		...(isPicture
			? [{ text: t('document.crop'), icon: 'crop', act: () => pictureViewOf(page, selected.pos)?.setCropping(true) }]
			: selected.n.attrs.kind === 'shape'
				? [{ text: t('document.boxText'), off: boxText(xml) === undefined, act: () => boxPanel(page) }]
				: []),
		{ text: t('document.pictureSize'), icon: 'size', off: isFixed || isGroup(xml), act: () => picturePanel(page) },
	];
}
type PictureAttrs = Sized & { alt: string };
const attrsOf = (node: Node): PictureAttrs =>
	node.type.name === 'pic'
		? (node.attrs as PictureAttrs)
		: {
				...extentOf(node.attrs.xml as string),
				xml: node.attrs.xml as string,
				alt: /<wp:docPr\b[^>]*\sdescr="([^"]*)"/.exec(node.attrs.xml as string)?.[1] ?? '',
			};
function change(page: Page, changesFor: (now: PictureAttrs) => Partial<PictureAttrs>): void {
	const selected = selectedThing(page);
	if (selected) {
		page.edit(tr => {
			tr.setNodeMarkup(selected.pos, undefined, { ...selected.n.attrs, ...changesFor(attrsOf(selected.n)) }, selected.n.marks);
			tr.setSelection(NodeSelection.create(tr.doc, selected.pos));
		});
	}
}
function picturePanel(page: Page): void {
	const selected = selectedThing(page)!;
	const pictureView = pictureViewOf(page, selected.pos);
	const rect = (page.view.nodeDOM(selected.pos) as HTMLElement).getBoundingClientRect();
	const attrs = attrsOf(selected.n);
	let keepsRatio = true;
	const resize = (width: number, height: number) => {
		change(page, current => ({ w: width, h: height, xml: sized(current.xml, width, height) }));
		widthField.value = (width / PIXELS_PER_CM).toFixed(2);
		heightField.value = (height / PIXELS_PER_CM).toFixed(2);
	};
	const currentAttrs = () => attrsOf(selectedThing(page)!.n);
	const resizeSide = (side: 'w' | 'h') => (centimeters: number) => {
		const current = currentAttrs();
		const length = Math.max(4, Math.round(centimeters * PIXELS_PER_CM));
		const other = Math.max(1, Math.round((side === 'w' ? current.h : current.w) * (keepsRatio ? length / current[side] : 1)));
		resize(side === 'w' ? length : other, side === 'w' ? other : length);
	};
	const placement = placeOf(attrs.xml);
	const widthField = numberInput(t('document.wide'), +(attrs.w / PIXELS_PER_CM).toFixed(2), resizeSide('w'), {
		min: 0.1,
		max: 60,
		step: 0.1,
	});
	const heightField = numberInput(t('document.high'), +(attrs.h / PIXELS_PER_CM).toFixed(2), resizeSide('h'), {
		min: 0.1,
		max: 60,
		step: 0.1,
	});
	const altField = wideField(t('document.altText'), attrs.alt);
	altField.addEventListener('change', () =>
		change(page, current => ({ alt: altField.value, xml: described(current.xml, altField.value) })),
	);
	const close = panel(
		{ x: rect.right + 12, y: rect.top },
		() => page.view.focus(),
		t('document.pictureSize'),
		row(t('document.wide'), widthField),
		row(t('document.high'), heightField),
		checkRow(t('document.keepRatio'), keepsRatio, isOn => {
			keepsRatio = isOn;
		}),
		placement.wrap !== 'line' &&
			choiceRow(
				t('document.side'),
				[
					...(placement.alignX ? [] : [['', t('document.margins.own')] as const]),
					...(['left', 'center', 'right'] as const).map(align => [align, t(`ui.align.${align}`)] as const),
				],
				placement.alignX ?? '',
				align => {
					if (align) {
						change(page, current => ({ xml: placed(current.xml, { alignX: align, fromX: 'margin' }) }));
					}
				},
			),
		row(t('document.altText')),
		altField,
		buttonLine(
			pictureView &&
				formButton(
					t('document.ownSize'),
					() => {
						const original = pictureView?.ownSize;
						const crop = cropOf(currentAttrs().xml);
						if (original?.w) {
							const ratio = Math.min(
								1,
								((page.paperHere().w - page.paperHere().left - page.paperHere().right) * 4) / 3 / original.w,
							);
							resize(
								Math.round(original.w * ratio * (1 - (crop?.l ?? 0) - (crop?.r ?? 0))),
								Math.round(original.h * ratio * (1 - (crop?.t ?? 0) - (crop?.b ?? 0))),
							);
						}
					},
					true,
				),
			formButton(t('ui.close'), () => close()),
		),
	);
}
/** Writes the text of a shape: a line for each paragraph. */
export function boxPanel(page: Page): void {
	const selected = selectedThing(page);
	const textBefore = selected && boxText(selected.n.attrs.xml as string);
	if (textBefore === undefined) {
		return;
	}
	const field = el('textarea', { class: 'field wide', rows: 5, value: textBefore, 'aria-label': t('document.boxText') });
	const rect = (page.view.nodeDOM(selected!.pos) as HTMLElement).getBoundingClientRect();
	const save = () => {
		close();
		if (field.value !== textBefore) {
			change(page, current => ({ xml: boxWith(current.xml, field.value), text: field.value }) as Partial<PictureAttrs>);
		}
	};
	field.addEventListener('keydown', event => {
		keepTypingInField(event);
		if (event.key === 'Enter' && hasMainKey(event)) {
			event.preventDefault();
			save();
		}
	});
	const close = panel(
		{ x: rect.right + 12, y: rect.top },
		() => page.view.focus(),
		t('document.boxText'),
		field,
		buttonLine(
			formButton(t('ui.cancel'), () => close(), true),
			formButton(t('ui.ok'), save),
		),
	);
	field.focus();
}
