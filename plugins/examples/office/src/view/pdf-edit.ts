import type { Info, LineEdit, LineInfo, PicInfo } from '../pdf/change';
import type { Matrix } from '../pdf/content';
import { numberInput } from './form';
import { ask, call, colors, el, reportProblem, keepTypingInField, t, tool } from './kit';
import type { View } from './pdf';
import { measureText, sizeOfPicture, asPdfPicture } from './pdf-files';
import { dragged, placeAt, newId, PIXELS_PER_POINT, px, Sheet } from './pdf-sheet';
import { onPhone } from './touch';

const FAMILY: Record<string, string> = {
	sans: 'Arial, Helvetica, sans-serif',
	serif: '"Times New Roman", Times, serif',
	mono: '"Courier New", Courier, monospace',
};
type Point = [number, number];
/** A picture's place, scaled from a point that stays. */
const scaled = (matrix: Matrix, scaleX: number, scaleY: number, originX: number, originY: number): Matrix => [
	matrix[0] * scaleX,
	matrix[1] * scaleY,
	matrix[2] * scaleX,
	matrix[3] * scaleY,
	originX + (matrix[4] - originX) * scaleX,
	originY + (matrix[5] - originY) * scaleY,
];
const cornersOf = (matrix: Matrix): Point[] => [
	[matrix[4] + matrix[2], matrix[5] + matrix[3]],
	[matrix[4] + matrix[0] + matrix[2], matrix[5] + matrix[1] + matrix[3]],
	[matrix[4] + matrix[0], matrix[5] + matrix[1]],
	[matrix[4], matrix[5]],
];

/** Changing what is printed on the pages: a line of text is typed anew where it stands, a picture is moved, pulled larger, replaced or taken away. */
export class Editor {
	private isOn = false;
	private picked = '';
	private typing?: (keep: boolean) => boolean;
	/** What was typed when it could not be done; it is offered again. */
	private again?: { id: string; text: string; look: LineEdit };
	private next = 0;
	constructor(private readonly view: View) {}
	turn(isOn: boolean): void {
		if (this.isOn === isOn) {
			return;
		}
		this.isOn = isOn;
		this.pick('');
		for (const sheet of this.view.sheets.values()) {
			sheet.parts.replaceChildren();
			delete sheet.parts.dataset.tag;
			if (isOn) {
				this.show(sheet);
			}
		}
		if (isOn) {
			void this.view.allowed();
		}
	}
	commit(): void {
		this.typing?.(true);
	}
	/** Leaves what is typed or chosen, on the way back; `false`: nothing is. */
	leave(): boolean {
		const isBusy = !!this.typing || !!this.picked;
		this.commit();
		this.pick('');
		return isBusy;
	}
	private info(sheet: Sheet): Promise<Info> {
		return ask<Info>('parts', { id: sheet.leaf.id });
	}
	/** Puts a frame around everything on a page that can be changed. */
	show(sheet: Sheet): void {
		const { tag } = sheet;
		if (!this.isOn || !sheet.view || sheet.parts.dataset.tag === tag) {
			return;
		}
		sheet.parts.dataset.tag = tag;
		void this.info(sheet)
			.then(info => {
				if (sheet.isGone || !this.isOn || sheet.tag !== tag) {
					return;
				}
				/* a line that is being typed stays */
				const stillTyped = this.typing ? [...sheet.parts.querySelectorAll('.retyping, .partbar')] : [];
				sheet.parts.replaceChildren(
					...info.pics.map(pic => this.picture(sheet, pic)),
					...info.lines.map(line => this.line(sheet, info, line)),
					...(info.why || (!info.lines.length && !info.pics.length)
						? [el('div', { class: 'why', role: 'note' }, t(`pdf.why.${info.why ?? 'none'}`))]
						: []),
					...stillTyped,
				);
				const { again } = this;
				const line = again && info.lines.find(candidate => `${sheet.leaf.id} ${candidate.id}` === again.id);
				if (line) {
					this.again = undefined;
					this.retype(sheet, info, line, again);
				}
			})
			.catch(reportProblem);
	}
	/** Lays a box on four corners: upper left, upper right, lower right, lower left. */
	private frame(sheet: Sheet, element: HTMLElement, cornerPoints: Point[]): void {
		const spots = cornerPoints.map(([x, y]) => sheet.toView(x, y));
		const xs = spots.map(spot => spot[0]);
		const ys = spots.map(spot => spot[1]);
		let [upperLeft, upperRight, , lowerLeft] = spots;
		if (Math.min(Math.abs(upperLeft[0] - upperRight[0]), Math.abs(upperLeft[1] - upperRight[1])) < 0.5) {
			const left = Math.min(...xs);
			const top = Math.min(...ys);
			const isUpright =
				(Math.abs(upperLeft[1] - upperRight[1]) < 0.5 && upperRight[0] > upperLeft[0]) || !element.matches('.line, .retyping');
			if (isUpright) {
				placeAt(element, [left, top, Math.max(...xs) - left, Math.max(...ys) - top]);
				element.style.transform = '';
				return;
			}
		}
		if (
			(upperRight[0] - upperLeft[0]) * (lowerLeft[1] - upperLeft[1]) -
				(upperRight[1] - upperLeft[1]) * (lowerLeft[0] - upperLeft[0]) <
			0
		) {
			[upperLeft, upperRight, lowerLeft] = [upperRight, upperLeft, spots[2]];
		}
		placeAt(element, [
			upperLeft[0],
			upperLeft[1],
			Math.hypot(upperRight[0] - upperLeft[0], upperRight[1] - upperLeft[1]),
			Math.hypot(lowerLeft[0] - upperLeft[0], lowerLeft[1] - upperLeft[1]),
		]);
		element.style.transform = `rotate(${(Math.atan2(upperRight[1] - upperLeft[1], upperRight[0] - upperLeft[0]) * 180) / Math.PI}deg)`;
	}
	private readonly corners = (quad: number[]): Point[] => [
		[quad[0], quad[1]],
		[quad[2], quad[3]],
		[quad[6], quad[7]],
		[quad[4], quad[5]],
	];

	// --- lines of text ---
	private line(sheet: Sheet, info: Info, line: LineInfo): HTMLElement {
		const element = el('div', { class: `line ${line.odd ? 'odd' : ''}`, title: line.odd ? t('pdf.oddText') : '' });
		const { view: view } = this;
		this.frame(sheet, element, this.corners(line.quad));
		const typeHere = (event: MouseEvent) => {
			if (!line.odd) {
				this.retype(sheet, info, line, undefined, event);
			} else {
				this.bar(sheet, element, [
					/* what a mouse reads when it rests there */
					onPhone() && el('span', { class: 'hint' }, t('pdf.oddText')),
					this.trash(() => this.changeLine(sheet, line, { gone: true })),
				]);
			}
		};
		if (onPhone()) {
			/* sooner than its click a tap is not over, and that would end the typing */
			element.addEventListener('click', typeHere);
		}
		element.addEventListener('pointerdown', down => {
			if (down.button) {
				return;
			}
			down.preventDefault();
			this.commit();
			this.pick('');
			const from = sheet.point(down, view.scale);
			const offsetTo = (event: PointerEvent): Point => {
				const point = sheet.point(event, view.scale);
				return event.shiftKey
					? Math.abs(point.vx - from.vx) > Math.abs(point.vy - from.vy) !== !!(sheet.view!.rotation % 180)
						? [point.x - from.x, 0]
						: [0, point.y - from.y]
					: [point.x - from.x, point.y - from.y];
			};
			let ghost: HTMLElement | undefined;
			dragged(
				down,
				event => {
					ghost ??= this.ghost(sheet, element);
					const [dx, dy] = offsetTo(event);
					this.frame(sheet, element, this.corners(line.quad.map((value, index) => value + (index % 2 ? dy : dx))));
				},
				(event, hasMoved) => {
					element.classList.remove('held');
					if (!hasMoved) {
						if (!onPhone()) {
							typeHere(down);
						}
						return;
					}
					ghost?.classList.add('settling');
					const before = this.editOf(sheet, line);
					const [dx, dy] = offsetTo(event);
					void this.changeLine(sheet, line, { dx: (before.dx ?? 0) + dx, dy: (before.dy ?? 0) + dy });
				},
				{
					dropped: () => {
						element.classList.remove('held');
						ghost?.remove();
						this.frame(sheet, element, this.corners(line.quad));
					},
					held: onPhone() ? () => element.classList.add('held') : undefined,
				},
			);
		});
		return element;
	}
	private editOf(sheet: Sheet, line: LineInfo): LineEdit {
		return this.view.model.leaves[this.view.indexOf(sheet.leaf.id)]?.edits?.lines?.[line.id] ?? {};
	}
	private changeLine(sheet: Sheet, line: LineInfo, change: LineEdit): Promise<boolean> {
		return this.view.run({ t: 'printed', page: sheet.leaf.id, id: line.id, put: change, no: newId() });
	}
	/** What lies under a box, taken along while it is moved. */
	private ghost(sheet: Sheet, element: HTMLElement): HTMLCanvasElement | undefined {
		if (!sheet.canvas || element.style.transform) {
			return undefined;
		}
		const scale = sheet.drawn;
		const [x, y, w, h] = [element.offsetLeft, element.offsetTop, element.offsetWidth, element.offsetHeight].map(
			length => (length / this.view.scale) * scale,
		);
		const canvas = el('canvas', { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
		canvas.getContext('2d')!.drawImage(sheet.canvas, x, y, w, h, 0, 0, canvas.width, canvas.height);
		element.append(canvas);
		return canvas;
	}
	/** The colour of the paper beside a line, so that what is typed stands on the same. */
	private paper(sheet: Sheet, element: HTMLElement): string {
		try {
			const canvas = el('canvas', { width: 1, height: 1 });
			const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
			const scale = sheet.drawn / this.view.scale;
			ctx.drawImage(
				sheet.canvas!,
				Math.max(0, element.offsetLeft * scale - 2),
				Math.max(0, (element.offsetTop + element.offsetHeight / 2) * scale),
				1,
				1,
				0,
				0,
				1,
				1,
			);
			const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data;
			return `rgb(${red} ${green} ${blue})`;
		} catch {
			return '#fff';
		}
	}
	/** Gives the field the look of the line, and the room that its text needs. */
	private lookOf(input: HTMLInputElement, line: LineInfo, look: LineEdit, lineWidth: number, family: string): () => void {
		const quad = line.quad;
		const fontStyle = () => `${(look.italic ?? line.italic) ? 'italic ' : ''}${(look.bold ?? line.bold) ? 'bold ' : ''}`;
		const fontWidth = measureText(line.text, line.size * PIXELS_PER_POINT, family).w - 6;
		const letterGap = (lineWidth - fontWidth) / Math.max(1, [...line.text].length);
		return () => {
			const size = (look.size ?? line.size) * PIXELS_PER_POINT;
			input.style.font = `${fontStyle()}${size}px ${family}`;
			input.style.fontSize = px(size);
			input.style.height = input.style.lineHeight = px((Math.hypot(quad[4] - quad[0], quad[5] - quad[1]) * size) / line.size);
			input.style.letterSpacing = Math.abs(letterGap) < line.size * 0.2 ? px(letterGap) : '';
			input.style.color = look.color ?? line.color;
			input.style.width = px(
				Math.max(
					lineWidth,
					(measureText(input.value, size, family).w - 6) * ((look.bold ?? line.bold) ? 1.08 : 1) +
						letterGap * [...input.value].length,
				) + 14,
			);
		};
	}
	private lineTools(
		input: HTMLInputElement,
		line: LineInfo,
		look: LineEdit,
		applyLook: () => void,
		remove: () => void,
	): { tools: HTMLElement[]; markButtons: () => void } {
		const toggle = (style: 'bold' | 'italic') => {
			look[style] = !(look[style] ?? line[style]);
			applyLook();
			markButtons();
			input.focus();
		};
		const bold = tool('bold', t('ui.bold'), () => toggle('bold'));
		const italic = tool('italic', t('ui.italic'), () => toggle('italic'));
		const markButtons = () => {
			bold.classList.toggle('on', look.bold ?? line.bold);
			italic.classList.toggle('on', look.italic ?? line.italic);
		};
		const sizeField = numberInput(
			t('pdf.size'),
			Math.round(line.size * 10) / 10,
			value => {
				look.size = value;
				applyLook();
				input.focus();
			},
			{ min: 2, max: 400, step: 0.5 },
		);
		const inkButton = tool('ink', t('pdf.textColor'), () =>
			colors(
				inkButton,
				t('pdf.black'),
				color => {
					look.color = color ?? '#000000';
					applyLook();
				},
				() => input.focus(),
			),
		);
		return { tools: [sizeField, inkButton, bold, italic, this.trash(remove)], markButtons };
	}
	private lineKey(event: KeyboardEvent, sheet: Sheet, info: Info, line: LineInfo, finish: (keep: boolean) => boolean): void {
		if (event.isComposing) {
			return;
		}
		const direction =
			event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
		if (event.key === 'Escape') {
			event.stopPropagation();
			finish(false);
			this.view.roll.focus({ preventScroll: true });
		} else if (event.key === 'Enter') {
			event.preventDefault();
			event.stopPropagation();
			finish(true);
			this.view.roll.focus({ preventScroll: true });
		} else if (direction) {
			event.preventDefault();
			event.stopPropagation();
			const nextLine = info.lines[info.lines.indexOf(line) + direction];
			if (!nextLine || nextLine.odd) {
				return;
			}
			const { tag } = sheet;
			if (finish(true)) {
				this.follow(sheet, nextLine.id, tag);
			} else {
				this.retype(sheet, info, nextLine);
			}
		} else {
			keepTypingInField(event);
		}
	}
	/** A line typed anew in its place. Enter keeps it, Escape leaves it as it was, the arrows and Tab go to the next one. */
	private retype(sheet: Sheet, info: Info, line: LineInfo, kept?: { text: string; look: LineEdit }, down?: MouseEvent): void {
		const look: LineEdit = { ...kept?.look };
		const input = el('input', {
			class: 'retype',
			value: kept?.text ?? line.text,
			spellcheck: false,
			autocomplete: 'off',
			enterKeyHint: 'done',
			'aria-label': t('pdf.editText'),
		});
		const box = el('div', { class: 'retyping' }, input);
		const quad = line.quad;
		const lineWidth = Math.hypot(quad[2] - quad[0], quad[3] - quad[1]) * PIXELS_PER_POINT;
		const family = FAMILY[line.family] ?? FAMILY.sans;
		this.frame(sheet, box, this.corners(quad));
		sheet.parts.append(box);
		input.style.background = this.paper(sheet, box);
		const applyLook = this.lookOf(input, line, look, lineWidth, family);
		const { tools, markButtons } = this.lineTools(input, line, look, applyLook, () => {
			input.value = '';
			finish(true);
		});
		if (onPhone()) {
			tools.push(tool('check', t('ui.ok'), () => finish(true), { class: 'done' }));
		}
		const toolbar = this.bar(sheet, box, tools);
		/* a finger may move the page while it types; a tap beside the line ends it */
		const ends = onPhone() ? 'click' : 'pointerdown';
		const endOutside = (event: Event) => {
			const target = event.target as HTMLElement;
			if (!box.contains(target) && !toolbar.contains(target) && !target.closest?.('.panel')) {
				finish(true);
			}
		};
		const finish = (keep: boolean): boolean => {
			if (this.typing !== finish) {
				return false;
			}
			this.typing = undefined;
			removeEventListener(ends, endOutside, true);
			toolbar.remove();
			const { value: text } = input;
			const change: LineEdit = { ...(text === line.text ? {} : text.trim() ? { text } : { gone: true }), ...look };
			if (!keep || !Object.keys(change).length) {
				box.remove();
				return false;
			}
			input.readOnly = true;
			void this.changeLine(sheet, line, change).then(isDone => {
				if (!isDone) {
					this.again = { id: `${sheet.leaf.id} ${line.id}`, text, look };
					delete sheet.parts.dataset.tag;
					this.show(sheet);
				}
			});
			return true;
		};
		this.typing = finish;
		addEventListener(ends, endOutside, true);
		input.addEventListener('input', applyLook);
		input.addEventListener('keydown', event => this.lineKey(event, sheet, info, line, finish));
		applyLook();
		markButtons();
		input.focus();
		if (down) {
			this.caret(sheet, input, box, down, line.text.length, lineWidth);
		}
	}
	/** Goes on with another line once the page has been drawn with the change. */
	private follow(sheet: Sheet, id: string, oldTag: string): void {
		clearInterval(this.next);
		let tries = 0;
		this.next = window.setInterval(() => {
			if (++tries > 60 || sheet.isGone || this.typing) {
				clearInterval(this.next);
				return;
			}
			if (sheet.tag === oldTag || sheet.parts.dataset.tag !== sheet.tag || sheet.parts.querySelector('.retyping')) {
				return;
			}
			clearInterval(this.next);
			void this.info(sheet).then(info => {
				const line = info.lines.find(candidate => candidate.id === id);
				if (line && !this.typing) {
					this.retype(sheet, info, line);
				}
			});
		}, 50);
	}
	private caret(sheet: Sheet, input: HTMLInputElement, box: HTMLElement, down: MouseEvent, length: number, lineWidth: number): void {
		const point = sheet.point(down, this.view.scale);
		const left = parseFloat(box.style.left.replace('calc(', ''));
		const fraction = box.style.transform ? 1 : Math.min(1, Math.max(0, (point.vx - left) / lineWidth));
		const position = Math.round(fraction * length);
		input.setSelectionRange(position, position);
	}

	// --- pictures ---
	private pick(key: string): void {
		if (this.picked === key) {
			return;
		}
		this.picked = key;
		for (const sheet of this.view.sheets.values()) {
			sheet.parts
				.querySelectorAll('.pic')
				.forEach(element => element.classList.toggle('on', (element as HTMLElement).dataset.key === key));
			sheet.parts.querySelectorAll('.grip, .partbar').forEach(element => element.remove());
		}
		this.view.desk.querySelector(':scope > .partbar')?.remove();
	}
	private picture(sheet: Sheet, pic: PicInfo): HTMLElement {
		const key = `${sheet.leaf.id} ${pic.id}`;
		const element = el('div', { class: 'pic' });
		const { view: view } = this;
		element.dataset.key = key;
		this.frame(sheet, element, cornersOf(pic.m));
		const startDrag = (down: PointerEvent, matrixAt: (x: PointerEvent) => Matrix) => {
			down.preventDefault();
			down.stopPropagation();
			this.commit();
			let ghost: HTMLElement | undefined;
			dragged(
				down,
				event => {
					ghost ??= this.ghost(sheet, element);
					this.view.desk.querySelectorAll<HTMLElement>('.parts .grip, .partbar').forEach(grip => {
						if (onPhone()) {
							/* unseen: a finger goes on only with what it came down on */
							grip.style.visibility = 'hidden';
						} else {
							grip.remove();
						}
					});
					this.frame(sheet, element, cornersOf(matrixAt(event)));
				},
				(event, hasMoved) => {
					if (!hasMoved) {
						this.pick('');
						this.pick(key);
						addHandles();
						return;
					}
					ghost?.classList.add('settling');
					void this.place(sheet, pic, { m: matrixAt(event) });
				},
				{
					dropped: () => {
						ghost?.remove();
						this.frame(sheet, element, cornersOf(pic.m));
						this.view.desk.querySelectorAll<HTMLElement>('.parts .grip, .partbar').forEach(grip => {
							grip.style.visibility = '';
						});
					},
					/* one that is chosen is taken at once */
					held: onPhone() && this.picked !== key ? () => this.pick(key) : undefined,
				},
			);
		};
		element.addEventListener('pointerdown', down => {
			if (down.button) {
				return;
			}
			const from = sheet.point(down, view.scale);
			startDrag(down, event => {
				const point = sheet.point(event, view.scale);
				const isSideways = event.shiftKey && Math.abs(point.x - from.x) > Math.abs(point.y - from.y);
				return [
					pic.m[0],
					pic.m[1],
					pic.m[2],
					pic.m[3],
					pic.m[4] + (event.shiftKey && !isSideways ? 0 : point.x - from.x),
					pic.m[5] + (isSideways ? 0 : point.y - from.y),
				];
			});
		});
		const addHandles = () => {
			const picCorners = cornersOf(pic.m);
			const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
			const isStraight = !element.style.transform;
			const spots: Point[] = [
				...picCorners,
				...(isStraight ? picCorners.map((corner, index) => middle(corner, picCorners[(index + 1) % 4])) : []),
			];
			spots.forEach((spot, index) => {
				const opposite = index < 4 ? spots[(index + 2) % 4] : spots[4 + ((index - 2) % 4)];
				const [x, y] = sheet.toView(...spot);
				const grip = el('div', { class: 'grip' });
				grip.style.left = px(x);
				grip.style.top = px(y);
				grip.addEventListener('pointerdown', down => {
					if (!down.button) {
						startDrag(down, event => {
							const point = sheet.point(event, view.scale);
							const distance = Math.hypot(spot[0] - opposite[0], spot[1] - opposite[1]);
							if (index < 4 && (!event.shiftKey || !isStraight)) {
								const scale = Math.max(
									8 / distance,
									((point.x - opposite[0]) * (spot[0] - opposite[0]) +
										(point.y - opposite[1]) * (spot[1] - opposite[1])) /
										distance ** 2,
								);
								return scaled(pic.m, scale, scale, ...opposite);
							}
							const stretch = (now: number, start: number, fixed: number) =>
								Math.abs(start - fixed) < 0.01 ? 1 : Math.max(8 / Math.abs(start - fixed), (now - fixed) / (start - fixed));
							return scaled(
								pic.m,
								stretch(point.x, spot[0], opposite[0]),
								stretch(point.y, spot[1], opposite[1]),
								...opposite,
							);
						});
					}
				});
				sheet.parts.append(grip);
			});
			this.bar(sheet, element, [
				tool('picture', t('pdf.replacePicture'), () => void this.replace(sheet, pic).catch(reportProblem)),
				tool('window', t('pdf.savePicture'), () => void this.view.paper.savePicture(sheet.leaf.id, pic.id).catch(reportProblem)),
				this.trash(() => void this.place(sheet, pic, { gone: true })),
				onPhone() && tool('check', t('ui.ok'), () => this.pick(''), { class: 'done' }),
			]);
		};
		if (this.picked === key) {
			element.classList.add('on');
			queueMicrotask(addHandles);
		}
		return element;
	}
	private place(sheet: Sheet, pic: PicInfo, change: object): Promise<boolean> {
		return this.view.run({ t: 'figure', page: sheet.leaf.id, id: pic.id, put: change, no: newId() });
	}
	/** Another picture in the place of this one, as large as fits in there. */
	private async replace(sheet: Sheet, pic: PicInfo): Promise<void> {
		const file = await call<{ bytes: Uint8Array } | undefined>('pickPicture');
		if (!file) {
			return;
		}
		const image = await asPdfPicture(file.bytes);
		const { w: width, h: height } = await sizeOfPicture(image);
		const { m: matrix } = pic;
		const placeWidth = Math.hypot(matrix[0], matrix[1]);
		const placeHeight = Math.hypot(matrix[2], matrix[3]);
		const scale = Math.min(placeWidth / width, placeHeight / height);
		const partX = (width * scale) / placeWidth;
		const partY = (height * scale) / placeHeight;
		await this.place(sheet, pic, {
			image,
			m: [
				matrix[0] * partX,
				matrix[1] * partX,
				matrix[2] * partY,
				matrix[3] * partY,
				matrix[4] + (matrix[0] * (1 - partX) + matrix[2] * (1 - partY)) / 2,
				matrix[5] + (matrix[1] * (1 - partX) + matrix[3] * (1 - partY)) / 2,
			],
		});
	}

	private trash(action: () => void): HTMLElement {
		return tool('trash', t('pdf.remove'), action);
	}
	/** The small bar over what is being changed. */
	private bar(sheet: Sheet, element: HTMLElement, tools: (HTMLElement | false)[]): HTMLElement {
		this.view.desk.querySelectorAll('.partbar').forEach(bar => bar.remove());
		const bar = el('div', { class: 'partbar', role: 'toolbar' }, ...tools);
		if (onPhone()) {
			/* at the lower edge, over what is said about the mode */
			this.view.desk.append(bar);
			return bar;
		}
		const elementRect = element.getBoundingClientRect();
		const pageRect = sheet.box.getBoundingClientRect();
		const deskRect = this.view.desk.getBoundingClientRect();
		sheet.parts.append(bar);
		const isAbove = elementRect.top - bar.offsetHeight - 8 > deskRect.top;
		bar.style.left = `${Math.max(deskRect.left - pageRect.left + 4, Math.min(elementRect.left - pageRect.left, deskRect.right - pageRect.left - bar.offsetWidth - 20))}px`;
		bar.style.top = `${(isAbove ? elementRect.top - bar.offsetHeight - 8 : elementRect.bottom + 8) - pageRect.top}px`;
		return bar;
	}
	press(event: KeyboardEvent, key: string): boolean {
		if (!this.isOn || !this.picked) {
			return false;
		}
		if (key === 'escape') {
			this.pick('');
			return true;
		}
		const [leaf, id] = this.picked.split(' ');
		const sheet = this.view.sheets.get(+leaf);
		const step = event.shiftKey ? 10 : 1;
		const offset = (
			{ arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] } as Record<string, Point>
		)[key];
		const isDelete = key === 'delete' || key === 'backspace';
		if (!sheet || (!offset && !isDelete)) {
			return false;
		}
		void this.info(sheet)
			.then(info => {
				const pic = info.pics.find(candidate => candidate.id === id);
				if (!pic) {
					return;
				}
				if (isDelete) {
					this.picked = '';
					void this.place(sheet, pic, { gone: true });
					return;
				}
				const origin = sheet.view!.convertToPdfPoint(0, 0) as number[];
				const moved = sheet.view!.convertToPdfPoint(offset[0] * PIXELS_PER_POINT, offset[1] * PIXELS_PER_POINT) as number[];
				void this.place(sheet, pic, {
					m: [pic.m[0], pic.m[1], pic.m[2], pic.m[3], pic.m[4] + moved[0] - origin[0], pic.m[5] + moved[1] - origin[1]],
				});
			})
			.catch(reportProblem);
		return true;
	}
}
