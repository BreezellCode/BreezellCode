import { ask, colors, el, reportProblem, openFloating, hasMainKey, t, tool } from './kit';
import { bounds, Mark, MarkKind, arrowHead, writable } from '../pdf/model';
import { snapLine } from './geometry';
import type { View } from './pdf';
import { Card, colorDot, widthPicker } from './pdf-card';
import { COLORS, textPicture, measureText } from './pdf-files';
import { Letters } from './pdf-letters';
import {
	toReadingDirection,
	dragged,
	onDrop,
	placeAt,
	KINDS_WITH_WIDTH,
	MARKUP_KINDS,
	Mode,
	MOVABLE_KINDS,
	clamp,
	newId,
	Note,
	PIXELS_PER_POINT,
	px,
	resizedRect,
	SHAPE_KINDS,
	Sheet,
	svgElement,
} from './pdf-sheet';

/** What is put on the page with the next click: a stamp, a signature, a picture. */
export interface Pending {
	kind: 'stamp' | 'image';
	w: number;
	h: number;
	text?: string;
	look?: Uint8Array;
	color?: string;
}
const BOX_KINDS = ['rect', 'ellipse', 'stamp', 'image'];

/** Marks: put on the page, moved, looked at, taken away. */
export class Marks {
	mode: Mode;
	picked = '';
	readonly colorOfKind: Record<string, string>;
	penWidth: number;
	private pending?: Pending;
	private readonly pictureUrls = new Map<string, { of?: Uint8Array; url: Promise<string> }>();
	constructor(readonly view: View) {
		this.colorOfKind = {
			highlight: COLORS[0],
			underline: COLORS[7],
			strike: COLORS[6],
			note: COLORS[0],
			text: COLORS[9],
			ink: COLORS[6],
			rect: COLORS[6],
			ellipse: COLORS[6],
			line: COLORS[6],
			arrow: COLORS[6],
			...view.kept.colors,
		};
		this.penWidth = view.kept.width ?? 2;
	}
	setMode(mode: Mode, pending?: Pending): void {
		this.view.commit();
		/* with something selected it is marked, once */
		if (mode && mode !== this.mode && MARKUP_KINDS.includes(mode) && this.selectedQuads().size) {
			this.markText(mode as MarkKind);
			return;
		}
		this.mode = this.mode === mode && !pending ? undefined : mode;
		this.pending = this.mode ? pending : undefined;
		this.view.desk.dataset.mode = this.mode ?? '';
		this.view.tools.forEach((button, name) =>
			button.classList.toggle(
				'on',
				name === 'side'
					? !this.view.side.box.hidden
					: name === this.mode ||
							(name === 'shapes' && SHAPE_KINDS.includes(this.mode ?? '')) ||
							(name === 'sign' && !!this.pending),
			),
		);
		this.tint();
		this.view.editor.turn(this.mode === 'edit');
		this.view.hands?.refresh();
	}
	private inkOf(): string {
		return this.mode && this.colorOfKind[this.mode] ? this.mode : 'highlight';
	}
	tint(): void {
		const colorButton = this.view.tools.get('color');
		if (colorButton) {
			(colorButton.querySelector('.ink') as HTMLElement).style.background = this.colorOfKind[this.inkOf()];
		}
	}
	/** The picture of a mark, as an address for the page. */
	private pictureUrl(mark: Mark): Promise<string> {
		let known = this.pictureUrls.get(mark.id);
		if (!known || (mark.look && known.of && known.of !== mark.look)) {
			void known?.url.then(url => URL.revokeObjectURL(url));
			known = {
				of: mark.look,
				url: (async () =>
					URL.createObjectURL(new Blob([(mark.look ?? (await ask<Uint8Array>('look', { key: mark.id }))) as BlobPart])))(),
			};
			this.pictureUrls.set(mark.id, known);
		}
		return known.url;
	}

	/** Draws the marks of a page: `underLayer` lies under the text and darkens the page, `overLayer` lies over it. */
	drawMarks(sheet: Sheet, underLayer: SVGElement, overLayer: SVGElement): void {
		const { view: view } = this;
		const canNote = view.can('note');
		/* a finger goes on only with what it came down on, so on a phone the handles stay */
		sheet.over.querySelectorAll(view.hands ? '.words' : '.words, .grip').forEach(element => element.remove());
		const oldHandles = new Set(sheet.over.querySelectorAll<HTMLElement>('.grip, .hold'));
		for (const mark of view.model.marks) {
			if (mark.page !== sheet.leaf.id) {
				continue;
			}
			const quadPolygon = (quad: number[], fill: string) =>
				svgElement('polygon', {
					points: `${quad[0]},${quad[1]} ${quad[2]},${quad[3]} ${quad[6]},${quad[7]} ${quad[4]},${quad[5]}`,
					fill,
				});
			const width = mark.width ?? 2;
			const strokeLook = {
				fill: 'none',
				stroke: mark.color,
				'stroke-width': width,
				'stroke-linecap': 'round',
				'stroke-linejoin': 'round',
			};
			const frame = this.picked === mark.id ? 'picked' : view.fresh.marks.includes(mark.id) ? 'look' : '';
			if (mark.kind === 'highlight') {
				mark.quads!.forEach(quad => underLayer.append(quadPolygon(quad, mark.color)));
			} else if (mark.quads) {
				const height = mark.kind === 'strike' ? 0.45 : 0.08;
				for (const quad of mark.quads) {
					const between = (from: number, to: number) => quad[from] + (quad[to] - quad[from]) * height;
					overLayer.append(
						svgElement('line', {
							x1: between(4, 0),
							y1: between(5, 1),
							x2: between(6, 2),
							y2: between(7, 3),
							stroke: mark.color,
							'stroke-width': Math.max(0.6, Math.hypot(quad[0] - quad[4], quad[1] - quad[5]) * 0.06),
						}),
					);
				}
			}
			for (const line of mark.lines ?? []) {
				overLayer.append(
					svgElement('polyline', { ...strokeLook, points: line.length === 2 ? `${line.join()} ${line.join()}` : line.join() }),
				);
				if (mark.kind === 'arrow') {
					overLayer.append(svgElement('polyline', { ...strokeLook, points: arrowHead(line, width).join() }));
				}
			}
			if (mark.kind === 'rect' || mark.kind === 'ellipse') {
				const [left, bottom, right, top] = mark.rect!;
				const innerWidth = Math.max(0, right - left - width);
				const innerHeight = Math.max(0, top - bottom - width);
				overLayer.append(
					mark.kind === 'rect'
						? svgElement('rect', {
								...strokeLook,
								'stroke-linejoin': 'miter',
								x: left + width / 2,
								y: bottom + width / 2,
								width: innerWidth,
								height: innerHeight,
								fill: mark.fill ?? 'none',
							})
						: svgElement('ellipse', {
								...strokeLook,
								cx: (left + right) / 2,
								cy: (bottom + top) / 2,
								rx: innerWidth / 2,
								ry: innerHeight / 2,
								fill: mark.fill ?? 'none',
							}),
				);
			}
			if (mark.kind === 'note') {
				const [left, bottom] = mark.rect!;
				overLayer.append(
					svgElement('path', {
						d: `M${left + 1} ${bottom + 5}h16v12h-16zM${left + 5} ${bottom + 5}v-4l4 4`,
						fill: mark.color,
						stroke: '#595959',
						'stroke-width': 0.8,
					}),
					svgElement('path', {
						d: `M${left + 4} ${bottom + 13}h10M${left + 4} ${bottom + 9.5}h7`,
						stroke: '#404040',
						'stroke-width': 0.8,
					}),
				);
			}
			if (mark.kind === 'text' || mark.kind === 'stamp' || mark.kind === 'image') {
				const element =
					mark.kind === 'image'
						? el('img', { class: 'words pic', alt: mark.text ?? '', draggable: false })
						: this.words(sheet, mark);
				if (element instanceof HTMLImageElement) {
					view.turned(sheet, element, mark.rect!, mark.turn ?? 0);
					void this.pictureUrl(mark).then(url => {
						element.src = url;
					});
				}
				element.classList.toggle('fresh', frame === 'look');
				element.classList.toggle('picked', frame === 'picked');
				sheet.over.append(element);
			} else if (frame) {
				const [left, bottom, right, top] = mark.rect ?? bounds(mark.quads ?? mark.lines!);
				overLayer.append(
					svgElement('rect', { x: left - 2, y: bottom - 2, width: right - left + 4, height: top - bottom + 4, class: frame }),
				);
			}
			if (frame === 'picked' && canNote) {
				if (BOX_KINDS.includes(mark.kind) || mark.kind === 'line' || mark.kind === 'arrow') {
					this.grips(sheet, mark, oldHandles);
				}
				if (view.hands && MOVABLE_KINDS.includes(mark.kind)) {
					this.hold(sheet, mark, oldHandles);
				}
			}
		}
		oldHandles.forEach(handle => handle.remove());
	}
	/** A handle that is there already is used again. */
	private handle(sheet: Sheet, name: string, old: Set<HTMLElement>, { id }: Mark, press: (mark: Mark, down: PointerEvent) => void): HTMLElement {
		for (const known of old) {
			if (known.dataset.name === name) {
				old.delete(known);
				known.dataset.mark = id;
				return known;
			}
		}
		const handle = el('div', { class: name.split(' ')[0] });
		handle.dataset.name = name;
		handle.dataset.mark = id;
		handle.addEventListener('pointerdown', down => {
			if (down.button || !down.isPrimary) {
				return;
			}
			down.preventDefault();
			down.stopPropagation();
			const mark = this.view.model.marks.find(one => one.id === handle.dataset.mark);
			if (mark) {
				/* the press may have closed its card, which lets go of it */
				this.pick(mark.id);
				press(mark, down);
			}
		});
		sheet.over.append(handle);
		return handle;
	}
	private pickedMark(): Mark | undefined {
		return this.view.model.marks.find(mark => mark.id === this.picked);
	}
	/** On a phone the chosen mark is taken by itself; the page scrolls beside it. */
	private hold(sheet: Sheet, mark: Mark, old: Set<HTMLElement>): void {
		const handle = this.handle(sheet, 'hold', old, mark, (held, down) => this.drag(sheet, held, down));
		placeAt(handle, sheet.rectInView(mark.rect ?? bounds(mark.lines!)));
	}
	/** A text or a stamp as it will look in the file. */
	private words(sheet: Sheet, mark: Mark): HTMLElement {
		const element = el('div', { class: `words ${mark.kind}` }, mark.text ?? '');
		this.view.turned(sheet, element, mark.rect!, mark.turn ?? 0);
		element.style.color = mark.color;
		if (mark.kind === 'stamp') {
			const [left, bottom, right, top] = mark.rect!;
			const [width, height] = (mark.turn ?? 0) % 180 ? [top - bottom, right - left] : [right - left, top - bottom];
			const borderWidth = Math.max(1, height * 0.05);
			const rows = (mark.text ?? '').split('\n');
			const fontSize = Math.min(
				(height - 4 * borderWidth) / rows.length / 1.25,
				(width - 6 * borderWidth) / Math.max(0.5, ((measureText(mark.text ?? '', 100, 'Arial, sans-serif').w - 6) * 1.06) / 100),
			);
			Object.assign(element.style, {
				fontSize: px(fontSize * PIXELS_PER_POINT),
				borderWidth: px(borderWidth * PIXELS_PER_POINT),
				borderRadius: px(height * 0.12 * PIXELS_PER_POINT),
			});
		} else {
			element.style.fontSize = px((mark.size ?? 12) * PIXELS_PER_POINT);
		}
		return element;
	}
	/** What a shape is pulled by: its corners, or the ends of a line. */
	private grips(sheet: Sheet, mark: Mark, old: Set<HTMLElement>): void {
		gripSpots(mark).forEach((spot, index) => {
			const grip = this.handle(sheet, `grip ${index}`, old, mark, (pulled, down) => this.pull(sheet, pulled, index, down));
			const [x, y] = sheet.toView(...spot);
			grip.style.left = px(x);
			grip.style.top = px(y);
		});
	}
	private pull(sheet: Sheet, mark: Mark, index: number, down: PointerEvent): void {
		const ends = mark.lines?.[0];
		const spots = gripSpots(mark);
		const spot = spots[index];
		const start = sheet.point(down, this.view.scale);
		/* a finger comes down beside the middle of a grip, and the corner must not jump to it */
		const [besideX, besideY] = this.view.hands ? [start.x - spot[0], start.y - spot[1]] : [0, 0];
		const change = (event: PointerEvent): Mark => {
			const pointer = sheet.point(event, this.view.scale);
			const point = { x: pointer.x - besideX, y: pointer.y - besideY };
			if (ends) {
				const line = [...ends];
				const [fixedX, fixedY] = [ends[2 - 2 * index], ends[3 - 2 * index]];
				[line[2 * index], line[2 * index + 1]] = event.shiftKey ? snapLine(fixedX, fixedY, point.x, point.y) : [point.x, point.y];
				return { ...mark, lines: [line] };
			}
			const [fixedX, fixedY] = spots[(index + 2) % 4];
			const width = Math.abs(spot[0] - fixedX);
			const height = Math.abs(spot[1] - fixedY);
			let dx = point.x - fixedX;
			let dy = point.y - fixedY;
			if (mark.kind === 'image' || event.shiftKey) {
				const scale = Math.max(Math.abs(dx) / width, Math.abs(dy) / height, 6 / Math.min(width, height));
				dx = Math.sign(spot[0] - fixedX) * width * scale;
				dy = Math.sign(spot[1] - fixedY) * height * scale;
			}
			dx = Math.sign(dx || 1) * Math.max(6, Math.abs(dx));
			dy = Math.sign(dy || 1) * Math.max(6, Math.abs(dy));
			return {
				...mark,
				rect: [
					Math.min(fixedX, fixedX + dx),
					Math.min(fixedY, fixedY + dy),
					Math.max(fixedX, fixedX + dx),
					Math.max(fixedY, fixedY + dy),
				],
			};
		};
		this.preview(sheet, mark, down, change, () => {});
	}
	/** Shows a mark as it is pulled about, and keeps it where it is let go. */
	private preview(
		sheet: Sheet,
		mark: Mark,
		down: PointerEvent,
		change: (x: PointerEvent) => Mark,
		still: (x: PointerEvent) => void,
		held?: () => void,
	): void {
		const { view: view } = this;
		const marksBefore = view.model.marks;
		dragged(
			down,
			event => {
				const changed = change(event);
				view.model = { ...view.model, marks: view.model.marks.map(other => (other.id === mark.id ? changed : other)) };
				view.dress(sheet, false);
			},
			(event, hasMoved) => {
				if (!hasMoved) {
					still(event);
					return;
				}
				view.model = { ...view.model, marks: marksBefore };
				void view.run({ t: 'mark', put: [change(event)] });
			},
			{
				dropped: () => {
					view.model = { ...view.model, marks: marksBefore };
					view.dress(sheet, false);
				},
				held,
			},
		);
	}

	/** The corners of the lines that are selected, page by page. */
	selectedQuads(): Map<Sheet, number[][]> {
		const selection = getSelection();
		return selection?.rangeCount && !selection.isCollapsed ? this.quadsOf(selection.getRangeAt(0)) : new Map();
	}
	private quadsOf(range: Range): Map<Sheet, number[][]> {
		const quadsOfSheet = new Map<Sheet, number[][]>();
		for (const sheet of this.view.sheets.values()) {
			if (!sheet.textDivs || !range.intersectsNode(sheet.box)) {
				continue;
			}
			const pageRect = sheet.box.getBoundingClientRect();
			const scale = this.view.scale;
			const rows: number[][] = [];
			const rowTurns: number[] = [];
			for (const div of sheet.textDivs) {
				const textNode = div.firstChild;
				if (!textNode || textNode.nodeType !== 3 || !range.intersectsNode(textNode) || !textNode.textContent!.trim()) {
					continue;
				}
				const part = document.createRange();
				part.selectNodeContents(textNode);
				if (range.startContainer === textNode) {
					part.setStart(textNode, range.startOffset);
				}
				if (range.endContainer === textNode) {
					part.setEnd(textNode, range.endOffset);
				}
				if (part.collapsed) {
					continue;
				}
				const partRect = part.getBoundingClientRect();
				if (partRect.width < 0.5 || partRect.height < 0.5) {
					continue;
				}
				const turn =
					(((sheet.view!.rotation + Math.round((parseFloat(div.style.getPropertyValue('--rotate')) || 0) / 90) * 90) % 360) +
						360) %
					360;
				const start = toReadingDirection(turn, (partRect.left - pageRect.left) / scale, (partRect.top - pageRect.top) / scale);
				const end = toReadingDirection(turn, (partRect.right - pageRect.left) / scale, (partRect.bottom - pageRect.top) / scale);
				rows.push([Math.min(start[0], end[0]), Math.min(start[1], end[1]), Math.max(start[0], end[0]), Math.max(start[1], end[1])]);
				rowTurns.push(turn);
			}
			const lines: number[][] = [];
			const lineTurns: number[] = [];
			for (const [index, row] of rows.entries()) {
				const lastLine = lines[lines.length - 1];
				const rowHeight = row[3] - row[1];
				if (
					lastLine &&
					lineTurns[lineTurns.length - 1] === rowTurns[index] &&
					Math.abs(lastLine[1] - row[1]) < rowHeight * 0.4 &&
					Math.abs(lastLine[3] - row[3]) < rowHeight * 0.4 &&
					row[0] - lastLine[2] < rowHeight * 1.5 &&
					row[0] >= lastLine[0]
				) {
					lastLine[1] = Math.min(lastLine[1], row[1]);
					lastLine[2] = Math.max(lastLine[2], row[2]);
					lastLine[3] = Math.max(lastLine[3], row[3]);
				} else {
					lines.push(row);
					lineTurns.push(rowTurns[index]);
				}
			}
			if (lines.length) {
				quadsOfSheet.set(
					sheet,
					lines.map(([left, top, right, bottom], index) => {
						const toPage = (x: number, y: number) =>
							sheet.view!.convertToPdfPoint(...toReadingDirection((360 - lineTurns[index]) % 360, x, y)) as number[];
						return [...toPage(left, top), ...toPage(right, top), ...toPage(left, bottom), ...toPage(right, bottom)];
					}),
				);
			}
		}
		return quadsOfSheet;
	}
	private textMark(kind: MarkKind, sheet: Sheet, quads: number[][]): Mark {
		return { id: newId(), page: sheet.leaf.id, kind, color: this.colorOfKind[kind], quads };
	}
	markText(kind: MarkKind): void {
		const marks = [...this.selectedQuads()].map(([sheet, quads]) => this.textMark(kind, sheet, quads));
		if (!marks.length) {
			return;
		}
		getSelection()?.removeAllRanges();
		void this.view.run({ t: 'mark', put: marks });
	}
	/** Highlights what is selected and asks for a comment on it. */
	noteText(): void {
		const [selected] = this.selectedQuads();
		if (selected) {
			getSelection()?.removeAllRanges();
			this.card(selected[0], { mark: this.textMark('highlight', ...selected) }, new MouseEvent('click'), true);
		}
	}
	/** A finger that goes over the text marks it from the first letter that it touched to the last. */
	private sweep(sheet: Sheet, down: PointerEvent, kind: MarkKind): void {
		const { view: view } = this;
		const letters = new Letters(sheet);
		const from = letters.at(down.clientX, down.clientY);
		if (!from) {
			return;
		}
		const marksBefore = view.model.marks;
		const markTo = (event: PointerEvent): Mark | undefined => {
			const quads = this.quadsOf(letters.between(from, letters.at(event.clientX, event.clientY)!)).get(sheet);
			return quads && this.textMark(kind, sheet, quads);
		};
		const show = (mark?: Mark) => {
			view.model = { ...view.model, marks: mark ? [...marksBefore, mark] : marksBefore };
			view.dress(sheet, false);
		};
		dragged(
			down,
			event => show(markTo(event)),
			(event, hasMoved) => {
				const mark = hasMoved ? markTo(event) : undefined;
				view.model = { ...view.model, marks: marksBefore };
				if (mark) {
					void view.run({ t: 'mark', put: [mark] });
				}
			},
			{ dropped: () => show() },
		);
	}
	/** `reach`: how far beside it still counts, in points of the page. */
	private hit(sheet: Sheet, event: MouseEvent, reach = 0): { mark?: Mark; note?: Note } | undefined {
		if (!sheet.view) {
			return undefined;
		}
		const { x, y } = sheet.point(event, this.view.scale);
		const isInside = (rect: number[], margin = 1 + reach) =>
			x >= Math.min(rect[0], rect[2]) - margin &&
			x <= Math.max(rect[0], rect[2]) + margin &&
			y >= Math.min(rect[1], rect[3]) - margin &&
			y <= Math.max(rect[1], rect[3]) + margin;
		const isNearLine = (line: number[], distance: number) => {
			for (let i = 0; i < line.length; i += 2) {
				const [x1, y1, x2, y2] = [line[i], line[i + 1], line[i + 2] ?? line[i], line[i + 3] ?? line[i + 1]];
				const lengthSquared = (x2 - x1) ** 2 + (y2 - y1) ** 2;
				const fraction = lengthSquared ? clamp(((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / lengthSquared, 0, 1) : 0;
				if (Math.hypot(x - x1 - fraction * (x2 - x1), y - y1 - fraction * (y2 - y1)) < distance) {
					return true;
				}
			}
			return false;
		};
		// the text inside an empty frame can still be selected
		const isOnFrame = (mark: Mark) => {
			const rect = mark.rect!;
			const near = (mark.width ?? 2) + 3 + reach;
			return (
				isInside(rect, 3 + reach) &&
				(!!mark.fill ||
					this.picked === mark.id ||
					rect[2] - rect[0] < 3 * near ||
					rect[3] - rect[1] < 3 * near ||
					(mark.kind === 'rect'
						? !isInside(rect, -near)
						: Math.abs(
								Math.hypot(
									(2 * x - rect[0] - rect[2]) / (rect[2] - rect[0]),
									(2 * y - rect[1] - rect[3]) / (rect[3] - rect[1]),
								) - 1,
							) <
							(2 * near) / Math.min(rect[2] - rect[0], rect[3] - rect[1])))
			);
		};
		const { marks } = this.view.model;
		for (let i = marks.length - 1; i >= 0; i--) {
			const mark = marks[i];
			if (
				mark.page === sheet.leaf.id &&
				(mark.quads
					? mark.quads.some(quad => isInside(bounds([quad])))
					: mark.lines
						? mark.lines.some(line => isNearLine(line, Math.max(4, mark.width ?? 2) + reach))
						: mark.kind === 'rect' || mark.kind === 'ellipse'
							? isOnFrame(mark)
							: isInside(mark.rect!))
			) {
				return { mark };
			}
		}
		for (let i = sheet.notes.length - 1; i >= 0; i--) {
			const note = sheet.notes[i];
			if (['Widget', 'Link', 'Popup'].includes(note.subtype)) {
				continue;
			}
			const quadPoints = note.quadPoints;
			if (
				quadPoints?.length
					? Array.from({ length: quadPoints.length / 8 }, (_, index) =>
							bounds([Array.from(quadPoints).slice(index * 8, index * 8 + 8)]),
						).some(rect => isInside(rect))
					: isInside(note.rect)
			) {
				return { note };
			}
		}
		return undefined;
	}
	/** What the mouse does on a page. */
	listenOn(sheet: Sheet): void {
		const catcher = sheet.box.querySelector('.catch') as HTMLElement;
		const isFree = (event: Event) => !this.mode && !(event.target as HTMLElement).closest('.fill, a, textarea, .grip');
		const { view: view } = this;
		sheet.box.addEventListener('pointerdown', event => {
			if (event.button || !isFree(event)) {
				return;
			}
			const hit = this.hit(sheet, event);
			if (hit?.mark && MOVABLE_KINDS.includes(hit.mark.kind) && view.can('note')) {
				event.preventDefault();
				view.commit();
				if (view.hands) {
					/* a finger that goes on at once scrolls the page */
					const { mark } = hit;
					this.drag(sheet, mark, event, () => this.pick(mark.id));
				} else {
					this.drag(sheet, hit.mark, event);
				}
			}
		});
		sheet.box.addEventListener('mousedown', event => {
			if (event.button || !isFree(event)) {
				return;
			}
			const hit = this.hit(sheet, event);
			if (hit?.mark && MOVABLE_KINDS.includes(hit.mark.kind) && view.can('note')) {
				event.preventDefault();
				return;
			}
			const layer = sheet.box.querySelector('.textLayer');
			layer?.classList.add('picking');
			addEventListener('mouseup', () => layer?.classList.remove('picking'), { once: true });
		});
		sheet.box.addEventListener('click', event => {
			if (!isFree(event) || !getSelection()?.isCollapsed) {
				return;
			}
			const isMovable = (mark?: Mark) => !!mark && MOVABLE_KINDS.includes(mark.kind) && view.can('note');
			let hit = this.hit(sheet, event);
			if (hit?.mark && isMovable(hit.mark)) {
				if (view.hands && !this.wasDragged) {
					this.tapped(sheet, hit.mark, event);
				}
				return;
			}
			if (view.hands && !hit) {
				if (view.hands.fieldNear(sheet, event)) {
					return;
				}
				hit = this.hit(sheet, event, view.hands.reach);
				if (hit?.mark && isMovable(hit.mark)) {
					this.tapped(sheet, hit.mark, event);
					return;
				}
			}
			if (hit) {
				this.card(sheet, hit, event);
			} else if (this.picked) {
				this.pick('');
			}
		});
		sheet.box.addEventListener('mousemove', event => {
			if (!event.buttons && !this.mode) {
				const hit = this.hit(sheet, event);
				view.desk.classList.toggle('hand', !!hit);
				sheet.box.title = hit ? (hit.mark?.text ?? hit.note?.contentsObj?.str ?? '').slice(0, 300) : '';
			}
		});
		sheet.box.addEventListener('dblclick', event => {
			const hit = this.mode ? undefined : this.hit(sheet, event);
			if (hit?.mark?.kind === 'text' && view.can('note')) {
				this.typeAgain(sheet, hit.mark);
			}
		});
		catcher.addEventListener('pointerdown', down => {
			/* a second finger is there to move the page */
			if (down.button || !down.isPrimary || !sheet.view) {
				return;
			}
			/* once the mode is over this press would take hold of what was just put there */
			down.stopPropagation();
			const { mode } = this;
			if (mode === 'ink') {
				this.sketch(sheet, catcher, down);
				return;
			}
			if (view.hands && this.isPutByTap()) {
				/* one looks for the place with a finger first: `click` */
				return;
			}
			down.preventDefault();
			if (view.hands && mode && MARKUP_KINDS.includes(mode)) {
				this.sweep(sheet, down, mode as MarkKind);
			} else if (mode === 'blot' || mode === 'crop') {
				view.toolbox.frame(sheet, down, mode);
			} else if (mode && SHAPE_KINDS.includes(mode)) {
				this.figure(sheet, down, mode as MarkKind);
			} else {
				this.put(sheet, down);
			}
		});
		if (view.hands) {
			catcher.addEventListener('click', event => {
				event.stopPropagation();
				if (sheet.view && this.isPutByTap()) {
					this.put(sheet, event);
				}
			});
		}
	}
	private isPutByTap(): boolean {
		return this.mode === 'note' || this.mode === 'text' || !!this.pending;
	}
	/** Puts down what goes to a place that is pointed at. */
	private put(sheet: Sheet, down: MouseEvent): void {
		const { mode, view } = this;
		const point = sheet.point(down, view.scale);
		if (mode === 'note') {
			const mark: Mark = {
				id: newId(),
				page: sheet.leaf.id,
				kind: 'note',
				color: this.colorOfKind.note,
				rect: [point.x - 2, point.y - 16, point.x + 16, point.y + 2],
				text: '',
			};
			this.setMode(undefined);
			this.card(sheet, { mark }, down, true);
		} else if (mode === 'text') {
			this.setMode(undefined);
			const [x, y] = [point.vx, point.vy - 8 * PIXELS_PER_POINT];
			if (view.hands) {
				/* the keyboard of a phone comes up only for the tap itself */
				this.typeText(sheet, undefined, x, y);
			} else {
				setTimeout(() => this.typeText(sheet, undefined, x, y));
			}
		} else if (this.pending) {
			this.putDown(sheet, point.vx, point.vy, this.pending);
		}
	}
	/** Puts a stamp, signature or picture down with its middle where was clicked. */
	private putDown(sheet: Sheet, x: number, y: number, pending: Pending): void {
		const halfWidth = (pending.w * PIXELS_PER_POINT) / 2;
		const halfHeight = (pending.h * PIXELS_PER_POINT) / 2;
		const mark: Mark = {
			id: newId(),
			page: sheet.leaf.id,
			kind: pending.kind,
			color: pending.color ?? COLORS[6],
			rect: sheet.rectOnPage(x - halfWidth, y - halfHeight, x + halfWidth, y + halfHeight),
			turn: sheet.view!.rotation,
			text: pending.text,
			look: pending.look,
		};
		this.setMode(undefined);
		this.picked = mark.id;
		void this.view.run({ t: 'mark', put: [mark] });
	}
	/** A shape drawn by a drag; a click makes one of a usual size. */
	private figure(sheet: Sheet, down: PointerEvent, kind: MarkKind): void {
		const from = sheet.point(down, this.view.scale);
		const id = newId();
		const isLine = kind === 'line' || kind === 'arrow';
		const markTo = (event: PointerEvent | undefined): Mark => {
			let to = event ? sheet.point(event, this.view.scale) : { x: from.x + 100, y: from.y + (isLine ? 0 : -60) };
			if (event?.shiftKey) {
				const [endX, endY] = isLine ? snapLine(from.x, from.y, to.x, to.y) : squareCorner(from.x, from.y, to.x, to.y);
				to = { x: endX, y: endY };
			}
			return {
				id,
				page: sheet.leaf.id,
				kind,
				color: this.colorOfKind[kind],
				width: this.penWidth,
				...(isLine
					? { lines: [[from.x, from.y, to.x, to.y]] }
					: { rect: [Math.min(from.x, to.x), Math.min(from.y, to.y), Math.max(from.x, to.x), Math.max(from.y, to.y)] }),
			};
		};
		const { view: view } = this;
		const marksBefore = view.model.marks;
		dragged(
			down,
			event => {
				view.model = { ...view.model, marks: [...marksBefore, markTo(event)] };
				view.dress(sheet, false);
			},
			(event, hasMoved) => {
				view.model = { ...view.model, marks: marksBefore };
				this.setMode(undefined);
				this.picked = id;
				void view.run({ t: 'mark', put: [markTo(hasMoved ? event : undefined)] });
			},
			{
				dropped: () => {
					view.model = { ...view.model, marks: marksBefore };
					view.dress(sheet, false);
				},
			},
		);
	}
	pick(id: string): void {
		if (this.picked === id) {
			return;
		}
		this.picked = id;
		for (const sheet of this.view.sheets.values()) {
			if (sheet.view) {
				this.view.dress(sheet, false);
			}
		}
		this.view.hands?.refresh();
	}
	private pickOff(): void {
		document.querySelector('.panel')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		this.pick('');
	}
	/** The finger that is on a mark, or was last, moved it or stayed on it: that is no tap. */
	private wasDragged = false;
	/** On a phone a tap chooses a mark, and what can be done with it stands below; a second one opens it. A note is there to be read. */
	private tapped(sheet: Sheet, mark: Mark, event: MouseEvent): void {
		if (mark.kind === 'note') {
			this.card(sheet, { mark }, event);
		} else if (this.picked !== mark.id) {
			this.pick(mark.id);
		} else if (mark.kind === 'text') {
			this.typeAgain(sheet, mark);
		} else {
			this.card(sheet, { mark }, event);
		}
	}
	private typeAgain(sheet: Sheet, mark: Mark): void {
		this.pickOff();
		this.typeText(sheet, mark);
	}
	/** What can be done with the chosen mark, on a phone. */
	pickedTools(): HTMLElement[] {
		const picked = this.pickedMark();
		const sheet = picked && this.view.sheets.get(picked.page);
		if (!picked || !sheet || !this.view.can('note')) {
			return [];
		}
		/* it may have been moved since */
		const withMark = (act: (mark: Mark) => void) => () => act(this.pickedMark() ?? picked);
		return [
			el('span', { class: 'hint' }, t(`pdf.${picked.kind}`)),
			...(picked.kind === 'text' ? [tool('text', t('pdf.editText'), withMark(mark => this.typeAgain(sheet, mark)))] : []),
			...(picked.kind === 'image'
				? []
				: [tool('tools', t('pdf.finger.look'), withMark(mark => this.card(sheet, { mark }, new MouseEvent('click'))))]),
			tool('trash', t('pdf.remove'), () => void this.view.run({ t: 'mark', drop: [picked.id] })),
			tool('check', t('ui.ok'), () => this.pick('')),
		];
	}
	/** `held`: it is dragged by a finger that stayed on it first. */
	private drag(sheet: Sheet, mark: Mark, down: PointerEvent, held?: () => void): void {
		const from = sheet.point(down, this.view.scale);
		this.wasDragged = false;
		this.preview(
			sheet,
			mark,
			down,
			event => {
				const point = sheet.point(event, this.view.scale);
				const dx = point.x - from.x;
				const dy = point.y - from.y;
				this.wasDragged = true;
				return mark.lines
					? { ...mark, lines: mark.lines.map(line => line.map((value, index) => value + (index % 2 ? dy : dx))) }
					: { ...mark, rect: [mark.rect![0] + dx, mark.rect![1] + dy, mark.rect![2] + dx, mark.rect![3] + dy] };
			},
			event => {
				/* a finger's `click` is still to come, and would meet the card that it opened */
				if (!this.view.hands) {
					this.card(sheet, { mark }, event);
				}
			},
			held &&
				(() => {
					this.wasDragged = true;
					held();
				}),
		);
	}
	/** A text as a picture as well, when no font of this computer can write all its letters. */
	async look(text: string, width: number, height: number, size: number, color: string): Promise<{ look?: Uint8Array }> {
		return writable(text) || (await ask<boolean>('holds', { text }))
			? {}
			: { look: await textPicture(text, width, height, size, { color, many: true }) };
	}
	sketch(sheet: Sheet, catcher: HTMLElement, down: PointerEvent): void {
		catcher.setPointerCapture(down.pointerId);
		const line: number[] = [];
		const group = svgElement('g', { transform: `matrix(${sheet.view!.transform.join()})` });
		const polyline = svgElement('polyline', {
			fill: 'none',
			stroke: this.colorOfKind.ink,
			'stroke-width': this.penWidth,
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
		});
		const addPoints = (event: PointerEvent) => {
			for (const between of event.getCoalescedEvents?.() ?? []) {
				addPoint(between);
			}
			addPoint(event);
			polyline.setAttribute('points', line.join());
		};
		const addPoint = (event: PointerEvent) => {
			const point = sheet.point(event, this.view.scale);
			const count = line.length;
			if (count < 2 || Math.hypot(line[count - 2] - point.x, line[count - 1] - point.y) > 0.6) {
				line.push(+point.x.toFixed(2), +point.y.toFixed(2));
			}
		};
		group.append(polyline);
		sheet.above.append(group);
		addPoints(down);
		const stop = () => {
			catcher.removeEventListener('pointermove', addPoints);
			catcher.removeEventListener('pointerup', finish);
			catcher.removeEventListener('pointercancel', finish);
		};
		const finish = () => {
			stop();
			onDrop(undefined);
			void this.view.run({
				t: 'mark',
				put: [{ id: newId(), page: sheet.leaf.id, kind: 'ink', color: this.colorOfKind.ink, width: this.penWidth, lines: [line] }],
			});
		};
		catcher.addEventListener('pointermove', addPoints);
		catcher.addEventListener('pointerup', finish);
		catcher.addEventListener('pointercancel', finish);
		onDrop(() => {
			stop();
			group.remove();
		});
	}
	/** Typing on the page itself. */
	typing?: () => void;
	commit(): void {
		this.typing?.();
	}
	typeText(sheet: Sheet, mark?: Mark, x = 0, y = 0): void {
		this.commit();
		const size = mark?.size ?? 12;
		const color = mark?.color ?? this.colorOfKind.text;
		const input = el('textarea', { class: 'typing', value: mark?.text ?? '', 'aria-label': t('pdf.text') });
		input.spellcheck = false;
		const words = mark ? this.words(sheet, mark) : undefined;
		if (words) {
			input.style.cssText = words.style.cssText;
		} else {
			input.style.left = `calc(${x}px * var(--s))`;
			input.style.top = `calc(${y}px * var(--s))`;
		}
		input.style.color = color;
		input.style.fontSize = `calc(${size * PIXELS_PER_POINT}px * var(--s))`;
		const fitToText = () => {
			const measured = measureText(input.value || ' ', size);
			input.style.width = `calc(${((measured.w + 8) * PIXELS_PER_POINT).toFixed(1)}px * var(--s))`;
			input.style.height = `calc(${(measured.h * PIXELS_PER_POINT).toFixed(1)}px * var(--s))`;
		};
		fitToText();
		if (mark) {
			sheet.over.querySelectorAll('.words').forEach(element => {
				if (element.textContent === mark.text) {
					element.remove();
				}
			});
		}
		const viewport = sheet.view!;
		const finish = () => {
			if (this.typing !== finish) {
				return;
			}
			this.typing = undefined;
			const text = input.value.replace(/\s+$/, '');
			input.remove();
			this.view.hands?.refresh();
			if (text === (mark?.text ?? '')) {
				this.view.dress(sheet, false);
				return;
			}
			if (!text) {
				void this.view.run({ t: 'mark', drop: [mark!.id] });
				return;
			}
			const textSize = measureText(text, size);
			let rect: Mark['rect'];
			let turn = viewport.rotation;
			if (mark) {
				turn = mark.turn ?? 0;
				rect = resizedRect(mark, textSize);
			} else {
				const corner = viewport.convertToPdfPoint(x, y) as number[];
				const opposite = viewport.convertToPdfPoint(
					x + textSize.w * PIXELS_PER_POINT,
					y + textSize.h * PIXELS_PER_POINT,
				) as number[];
				rect = [
					Math.min(corner[0], opposite[0]),
					Math.min(corner[1], opposite[1]),
					Math.max(corner[0], opposite[0]),
					Math.max(corner[1], opposite[1]),
				];
			}
			void (async () =>
				this.view.run({
					t: 'mark',
					put: [
						{
							id: mark?.id ?? newId(),
							page: sheet.leaf.id,
							kind: 'text',
							color,
							size,
							text,
							turn,
							rect,
							...(await this.look(text, textSize.w, textSize.h, size, color)),
						},
					],
				}))().catch(reportProblem);
		};
		this.typing = finish;
		input.addEventListener('input', fitToText);
		input.addEventListener('blur', finish);
		input.addEventListener('keydown', event => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				input.value = mark?.text ?? '';
				finish();
				this.view.roll.focus({ preventScroll: true });
			} else if (!hasMainKey(event)) {
				event.stopPropagation();
			}
		});
		sheet.over.append(input);
		input.focus();
		this.view.hands?.refresh();
		input.setSelectionRange(input.value.length, input.value.length);
	}
	/** Opens the card of a mark. One that is in the file already becomes one of the program's own, if it can be read. */
	private card(sheet: Sheet, target: { mark?: Mark; note?: Note }, event: MouseEvent, isNew = false): void {
		void (async () => {
			const mayNote = this.view.can('note');
			let mark = target.mark;
			let key = '';
			if (target.note) {
				key = `${sheet.leaf.file}:${target.note.id}`;
				if (mayNote) {
					const ownMark = await ask<Omit<Mark, 'id' | 'page'> | undefined>('own', {
						file: sheet.leaf.file,
						key: target.note.id,
					}).catch(() => undefined);
					if (ownMark) {
						mark = { ...ownMark, id: newId(), page: sheet.leaf.id };
					}
				}
			}
			new Card(this, { sheet, mark, note: target.note, key, mayNote, isNew }, event);
		})().catch(reportProblem);
	}
	/** The colour of the marks to come, and how wide the pen is. */
	palette(anchor: HTMLElement): void {
		const kind = this.inkOf();
		const apply = (color: string) => {
			this.colorOfKind[kind] = color;
			this.tint();
			this.view.keep();
			if (MARKUP_KINDS.includes(kind) && !getSelection()?.isCollapsed) {
				this.markText(kind as MarkKind);
			}
		};
		let close = () => {};
		const palette = el(
			'div',
			{ class: 'panel' },
			el(
				'div',
				{ class: 'dots' },
				...COLORS.map(color =>
					colorDot(color, color === this.colorOfKind[kind], () => {
						close();
						apply(color);
					}),
				),
			),
			el(
				'div',
				{ class: 'row' },
				el(
					'button',
					{
						class: 'do quiet',
						onclick: () => {
							close();
							colors(anchor, t('pdf.usual'), color => apply(color ?? COLORS[0]));
						},
					},
					t('ui.otherColor'),
				),
				KINDS_WITH_WIDTH.includes(kind) &&
					widthPicker(this.penWidth, width => {
						this.penWidth = width;
						close();
						this.view.keep();
					}),
			),
		);
		close = openFloating(palette, anchor);
	}
}
/** Where a mark is pulled, on the page: its corners, or the ends of a line. */
const gripSpots = ({ lines, rect }: Mark): [number, number][] =>
	lines
		? [
				[lines[0][0], lines[0][1]],
				[lines[0][2], lines[0][3]],
			]
		: [
				[rect![0], rect![1]],
				[rect![2], rect![1]],
				[rect![2], rect![3]],
				[rect![0], rect![3]],
			];
/** The end of a line from here, turned to the nearest eighth of a circle; and the corner of a square. */
const squareCorner = (originX: number, originY: number, x: number, y: number): [number, number] => {
	const side = Math.max(Math.abs(x - originX), Math.abs(y - originY));
	return [originX + side * Math.sign(x - originX || 1), originY + side * Math.sign(y - originY || 1)];
};
