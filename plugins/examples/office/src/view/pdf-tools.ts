import type { Info, PicInfo } from '../pdf/change';
import type { Matrix, Rect } from '../pdf/content';
import { Band, bounds, PdfOp } from '../pdf/model';
import { formButton, checkRow, buttonLine, whenEnter, numberInput, panel, row, wideField } from './form';
import { ask, call, el, Failed, reportProblem, keepTypingInField, Item, t, tell, tool, picker } from './kit';
import type { View } from './pdf';
import { bytesOf, COLORS, measureText, sizeOfPicture, asPdfPicture } from './pdf-files';
import { dragged, placeAt, clamp, newId, Sheet, svgElement } from './pdf-sheet';

const STAMPS = ['approved', 'draft', 'final', 'secret', 'received', 'copy', 'void'] as const;
const STAMP_COLORS: Record<string, string> = { approved: COLORS[7], final: COLORS[7], received: COLORS[8], copy: COLORS[8] };
const today = (): string => {
	const now = new Date();
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const passwordField = (label: string): HTMLInputElement => {
	const field = el('input', { class: 'field wide', type: 'password', autocomplete: 'new-password', 'aria-label': label });
	field.addEventListener('keydown', keepTypingInField);
	return field;
};
/** How much shows through, and its number to stand beside it. */
const transparencySlider = (value: number, change: (value: number) => void): [HTMLInputElement, HTMLElement] => {
	const label = el('span', { class: 'num' }, `${value}%`);
	const slider = el('input', {
		type: 'range',
		min: '0',
		max: '95',
		value: String(value),
		'aria-label': t('pdf.clear'),
		oninput: () => {
			const transparency = +slider.value;
			change(transparency);
			label.textContent = `${transparency}%`;
		},
	});
	slider.addEventListener('keydown', keepTypingInField);
	return [slider, label];
};
/** Takes a picture as the watermark, in place of words. */
const waterPicture = (take: (picture: Uint8Array, fileName: string) => void): HTMLElement =>
	formButton(
		t('pdf.waterPicture'),
		() =>
			void (async () => {
				const file = await call<{ name: string; bytes: Uint8Array } | undefined>('pickPicture');
				if (file) {
					take(await asPdfPicture(file.bytes), file.name);
				}
			})().catch(reportProblem),
		true,
	);
/** The place where one signs with the mouse or a pen, and the lines that are on it so far. */
const signPad = (color: () => string) => {
	const lines: number[][] = [];
	const pad = svgElement('svg', { class: 'signpad', viewBox: '0 0 360 140' });
	const draw = () =>
		pad.replaceChildren(
			svgElement('line', { x1: 20, y1: 112, x2: 340, y2: 112, stroke: '#8887' }),
			...lines.map(line =>
				svgElement('path', {
					d: smooth(line),
					fill: 'none',
					stroke: color(),
					'stroke-width': 2.6,
					'stroke-linecap': 'round',
					'stroke-linejoin': 'round',
				}),
			),
		);
	pad.addEventListener('pointerdown', down => {
		if (down.button) {
			return;
		}
		down.preventDefault();
		pad.setPointerCapture(down.pointerId);
		const line: number[] = [];
		const padRect = pad.getBoundingClientRect();
		const scale = 360 / padRect.width;
		const addPoints = (event: PointerEvent) => {
			for (const pointer of event.getCoalescedEvents?.().length ? event.getCoalescedEvents() : [event]) {
				const x = (pointer.clientX - padRect.left) * scale;
				const y = (pointer.clientY - padRect.top) * scale;
				if (line.length < 2 || Math.hypot(x - line[line.length - 2], y - line[line.length - 1]) > 1.2) {
					line.push(+x.toFixed(1), +y.toFixed(1));
				}
			}
			draw();
		};
		lines.push(line);
		addPoints(down);
		const finish = () => {
			pad.removeEventListener('pointermove', addPoints as EventListener);
		};
		pad.addEventListener('pointermove', addPoints as EventListener);
		pad.addEventListener('pointerup', finish, { once: true });
		pad.addEventListener('pointercancel', finish, { once: true });
	});
	return { pad, lines, draw };
};
/** What of a picture lies under a place of the page, in the picture's own dots from its upper left: its corners. */
const cornersInPicture = (matrix: Matrix, width: number, height: number, rect: Rect): [number, number][] => {
	const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2];
	return [
		[rect[0], rect[1]],
		[rect[2], rect[1]],
		[rect[2], rect[3]],
		[rect[0], rect[3]],
	].map(([x, y]) => {
		const fromX = x - matrix[4];
		const fromY = y - matrix[5];
		return [
			((fromX * matrix[3] - fromY * matrix[2]) / determinant) * width,
			(1 - (fromY * matrix[0] - fromX * matrix[1]) / determinant) * height,
		];
	});
};
const boundsOfMatrix = (matrix: Matrix): Rect =>
	bounds([
		[
			matrix[4],
			matrix[5],
			matrix[4] + matrix[0],
			matrix[5] + matrix[1],
			matrix[4] + matrix[2],
			matrix[5] + matrix[3],
			matrix[4] + matrix[0] + matrix[2],
			matrix[5] + matrix[1] + matrix[3],
		],
	]);
const overlap = (a: Rect, b: Rect): boolean => a[0] < b[2] - 0.05 && b[0] < a[2] - 0.05 && a[1] < b[3] - 0.05 && b[1] < a[3] - 0.05;
/** The smaller of a photo and a drawing of the same picture. */
const smallestFile = async (canvas: HTMLCanvasElement, quality: number, hasAlpha: boolean): Promise<Uint8Array> => {
	const drawing = canvas.width * canvas.height < 4e6 || hasAlpha ? await bytesOf(canvas) : undefined;
	if (hasAlpha) {
		return drawing!;
	}
	const photo = await bytesOf(canvas, 'image/jpeg', quality);
	return drawing && drawing.length < photo.length * 1.2 ? drawing : photo;
};
const isSeeThrough = (canvas: HTMLCanvasElement): boolean => {
	const scale = Math.min(1, 200 / Math.max(canvas.width, canvas.height));
	const small = el('canvas', {
		width: Math.max(1, Math.round(canvas.width * scale)),
		height: Math.max(1, Math.round(canvas.height * scale)),
	});
	const ctx = small.getContext('2d', { willReadFrequently: true })!;
	ctx.drawImage(canvas, 0, 0, small.width, small.height);
	const data = ctx.getImageData(0, 0, small.width, small.height).data;
	for (let i = 3; i < data.length; i += 4) {
		if (data[i] < 250) {
			return true;
		}
	}
	return false;
};

/** What is done with a panel: stamps and signatures, blotting out, cropping, headers and watermarks, smaller pictures, passwords, pages from other files. */
export class Tools {
	constructor(private readonly view: View) {}
	private readonly back = (): void => this.view.roll.focus({ preventScroll: true });
	private at(name = 'tools'): HTMLElement {
		return this.view.tools.get(name) ?? this.view.roll;
	}
	items(): Item[] {
		const { view: view } = this;
		const isOff = !view.can('change');
		return [
			{ text: t('pdf.blot'), icon: 'blot', off: isOff, on: view.marks.mode === 'blot', act: () => this.blotOn() },
			{ text: t('pdf.crop'), icon: 'crop', off: isOff, on: view.marks.mode === 'crop', act: () => this.cropOn() },
			{
				text: t('pdf.uncrop'),
				off: isOff || !view.model.leaves.some(leaf => leaf.crop || leaf.off),
				act: () =>
					void view.run({
						t: 'trim',
						ids: view.model.leaves.filter(leaf => leaf.crop || leaf.off).map(leaf => leaf.id),
						no: newId(),
					}),
			},
			'-',
			{ text: t('pdf.header'), icon: 'header', off: isOff, act: () => void this.header() },
			{ text: t('pdf.water'), icon: 'water', off: isOff, act: () => void this.water() },
			'-',
			{ text: t('pdf.shrink'), icon: 'shrink', off: isOff, act: () => this.shrink() },
			'-',
			...(!view.rights.owner
				? [{ text: t('pdf.ownerWord'), icon: 'lock', act: () => this.owner() }]
				: [
						{
							text: t(view.sealed ? 'pdf.lockChange' : 'pdf.lock'),
							icon: 'lock',
							off: view.start.readonly,
							act: () => this.lock(),
						},
					]),
		];
	}

	// --- stamps and signatures ---
	signItems(): Item[] {
		const stampText = (stamp: string) => t(`pdf.stamp.${stamp}`);
		return [
			{ text: t('pdf.signature'), icon: 'sign', act: () => this.signature() },
			{ text: t('pdf.picture'), icon: 'picture', act: () => void this.picture().catch(reportProblem) },
			'-',
			...STAMPS.map((stamp): Item => ({
				text: stampText(stamp),
				...(stamp === 'approved' ? { icon: 'stamp' } : {}),
				act: () => this.stamp(stampText(stamp), STAMP_COLORS[stamp]),
			})),
			{ text: t('pdf.stampOwn'), act: () => this.stampOwn() },
		];
	}
	private stamp(words: string, color = COLORS[6]): void {
		const rows = words.split('\n');
		const width = clamp(Math.max(...rows.map(row => measureText(row, 22).w)) + 26, 90, 340);
		this.view.marks.setMode('stamp', { kind: 'stamp', text: words, color, w: width, h: 24 + rows.length * 26 });
	}
	private stampOwn(): void {
		const field = el('textarea', { class: 'tall', 'aria-label': t('pdf.stampText'), placeholder: t('pdf.stampText') });
		let withDate = true;
		field.style.height = '56px';
		field.addEventListener('keydown', event => {
			if (event.key !== 'Escape') {
				keepTypingInField(event);
			}
		});
		const close = panel(
			this.at('sign'),
			this.back,
			t('pdf.stampOwn'),
			field,
			checkRow(t('pdf.stampDate'), withDate, isOn => {
				withDate = isOn;
			}),
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('ui.ok'), () => {
					const words = field.value.trim();
					if (!words) {
						field.focus();
						return;
					}
					close();
					this.stamp(withDate ? `${words}\n${today()}` : words);
				}),
			),
		);
		field.focus();
	}
	private async picture(): Promise<void> {
		const file = await call<{ bytes: Uint8Array } | undefined>('pickPicture');
		if (file) {
			await this.arm(await asPdfPicture(file.bytes), 260);
		}
	}
	private async arm(look: Uint8Array, most: number): Promise<void> {
		const { w: width, h: height } = await sizeOfPicture(look);
		const scale = Math.min(0.75, most / Math.max(width, height));
		this.view.marks.setMode('image', { kind: 'image', look, w: width * scale, h: height * scale });
	}
	/** One signs with the mouse or a pen, or takes a picture of a signature; the page around the ink becomes clear. */
	private signature(): void {
		const { view: view } = this;
		const { memory } = view;
		const signatures = memory?.signatures ?? [];
		let color = '#1f1f1f';
		let isKept = !!memory;
		const { pad, lines, draw } = signPad(() => color);
		const sign = async (look: Uint8Array, isNew: boolean) => {
			close();
			if (isNew && isKept && memory) {
				const kept = [await dataUrl(look), ...signatures].slice(0, 4);
				memory.signatures = kept;
				tell('remember', { signatures: kept });
			}
			await this.arm(look, 180);
		};
		const forget = (address: string) => {
			const kept = signatures.filter(other => other !== address);
			memory!.signatures = kept;
			tell('remember', { signatures: kept });
			close();
			this.signature();
		};
		const close = panel(
			this.at('sign'),
			this.back,
			t('pdf.signature'),
			!!signatures.length &&
				el(
					'div',
					{ class: 'signs' },
					...signatures.map(address =>
						el(
							'div',
							{},
							el(
								'button',
								{
									class: 'signold',
									type: 'button',
									title: t('pdf.signUse'),
									'aria-label': t('pdf.signUse'),
									onclick: () =>
										void fetch(address)
											.then(async response => sign(new Uint8Array(await response.arrayBuffer()), false))
											.catch(reportProblem),
								},
								el('img', { src: address, alt: '' }),
							),
							tool('close', t('pdf.signForget'), () => forget(address)),
						),
					),
				),
			el('p', { class: 'quiet-text' }, t(view.hands ? 'pdf.finger.sign' : 'pdf.signHere')),
			pad,
			el(
				'div',
				{ class: 'row' },
				el(
					'div',
					{ class: 'dots' },
					...['#1f1f1f', '#1446a0', '#b3261e'].map(choice => {
						const dot = el('button', {
							type: 'button',
							class: choice === color ? 'on' : '',
							title: choice,
							'aria-label': choice,
							onclick: () => {
								color = choice;
								dot.parentElement!.querySelectorAll('button').forEach(button =>
									button.classList.toggle('on', button === dot),
								);
								draw();
							},
						});
						dot.style.background = choice;
						return dot;
					}),
				),
				formButton(
					t('pdf.signClear'),
					() => {
						lines.length = 0;
						draw();
					},
					true,
				),
				formButton(
					t('pdf.signPicture'),
					() =>
						void (async () => {
							const file = await call<{ bytes: Uint8Array } | undefined>('pickPicture');
							if (file) {
								await sign(await inkOnly(file.bytes), true);
							}
						})().catch(reportProblem),
					true,
				),
			),
			!!memory &&
				checkRow(t(view.hands ? 'pdf.finger.keep' : 'pdf.signKeep'), isKept, isOn => {
					isKept = isOn;
				}),
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('pdf.signPlace'), () => {
					if (lines.length) {
						void drawSignature(lines, color)
							.then(bytes => sign(bytes, true))
							.catch(reportProblem);
					}
				}),
			),
		);
		draw();
	}

	// --- blotting out and cropping: a frame is pulled over the page ---
	private told = false;
	private blotOn(): void {
		const { view: view } = this;
		if (!getSelection()?.isCollapsed && view.marks.selectedQuads().size) {
			void this.blotText();
			return;
		}
		view.marks.setMode('blot');
	}
	private cropOn(): void {
		const { view } = this;
		view.marks.setMode('crop');
		const sheet = view.sheets.get(view.model.leaves[view.front()].id);
		if (view.hands && view.marks.mode && sheet?.view) {
			/* a finger pulls the edges of a frame that is there better than it draws one */
			const { width, height } = sheet.view;
			this.adjust(sheet, el('div', { class: 'pull crop' }), 'crop', [width * 0.06, height * 0.06, width * 0.94, height * 0.94]);
		}
	}
	/** On a phone a frame is pulled right first; then what it is for is done. */
	private adjust(sheet: Sheet, frame: HTMLElement, mode: 'blot' | 'crop', edges: number[]): void {
		const { hands, marks } = this.view;
		hands!.adjust(sheet, frame, mode, edges, ([left, top, right, bottom]) => {
			const rect = sheet.rectOnPage(left, top, right, bottom);
			if (mode === 'crop') {
				this.crop(sheet, rect, frame, new MouseEvent('click'));
				return;
			}
			marks.setMode(undefined);
			void this.blot(sheet, [rect])
				.catch(reportProblem)
				.finally(() => hands!.unframe());
		});
	}
	frame(sheet: Sheet, down: PointerEvent, mode: 'blot' | 'crop'): void {
		const { view: view } = this;
		const from = sheet.point(down, view.scale);
		const frame = el('div', { class: `pull ${mode}` });
		const boxTo = (event: PointerEvent): number[] => {
			const to = sheet.point(event, view.scale);
			const pageWidth = sheet.view!.width;
			const pageHeight = sheet.view!.height;
			const left = clamp(Math.min(from.vx, to.vx), 0, pageWidth);
			const top = clamp(Math.min(from.vy, to.vy), 0, pageHeight);
			return [left, top, clamp(Math.max(from.vx, to.vx), 0, pageWidth) - left, clamp(Math.max(from.vy, to.vy), 0, pageHeight) - top];
		};
		sheet.over.append(frame);
		placeAt(frame, [from.vx, from.vy, 0, 0]);
		dragged(
			down,
			event => placeAt(frame, boxTo(event)),
			(event, hasMoved) => {
				const [left, top, width, height] = boxTo(event);
				if (!hasMoved || width < 3 || height < 3) {
					frame.remove();
					return;
				}
				if (view.hands) {
					this.adjust(sheet, frame, mode, [left, top, left + width, top + height]);
					return;
				}
				const rect = sheet.rectOnPage(left, top, left + width, top + height);
				if (mode === 'blot') {
					void this.blot(sheet, [rect])
						.catch(reportProblem)
						.finally(() => frame.remove());
				} else {
					this.crop(sheet, rect, frame, event);
				}
			},
			{ dropped: () => frame.remove() },
		);
	}
	async blotText(): Promise<void> {
		const selected = [...this.view.marks.selectedQuads()];
		getSelection()?.removeAllRanges();
		try {
			for (const [sheet, quads] of selected) {
				await this.blot(
					sheet,
					quads.map((quad): Rect => bounds([quad])),
				);
			}
		} catch (error) {
			reportProblem(error);
		}
	}
	/** Takes away what lies under these places. The part of a picture that lies there is painted over in the picture itself. */
	private async blot(sheet: Sheet, rects: Rect[]): Promise<void> {
		const { view: view } = this;
		await view.line;
		const { pics: allPics } = await ask<Info>('parts', { id: sheet.leaf.id });
		const pics: Record<string, Uint8Array | null> = {};
		for (const pic of allPics) {
			const picRect = boundsOfMatrix(pic.m);
			const covering = rects.filter(rect => overlap(picRect, rect));
			if (!covering.length) {
				continue;
			}
			if (covering.some(rect => rect[0] <= picRect[0] && rect[1] <= picRect[1] && rect[2] >= picRect[2] && rect[3] >= picRect[3])) {
				pics[pic.id] = null;
				continue;
			}
			const canvas = await view.paper.pictureCanvas(sheet.leaf.id, pic.id);
			const ctx = canvas.getContext('2d')!;
			const hasAlpha = isSeeThrough(canvas);
			ctx.fillStyle = '#000';
			for (const rect of covering) {
				ctx.beginPath();
				cornersInPicture(pic.m, canvas.width, canvas.height, rect).forEach(([x, y], index) =>
					index ? ctx.lineTo(x, y) : ctx.moveTo(x, y),
				);
				ctx.fill();
			}
			pics[pic.id] = await smallestFile(canvas, 0.9, hasAlpha);
			canvas.width = 0;
		}
		const isDone = await view.run({ t: 'blot', page: sheet.leaf.id, rects, pics, no: newId() });
		if (isDone && !this.told) {
			this.told = true;
			view.notes.show('blot', t('pdf.blotted'), []);
		}
	}
	private crop(sheet: Sheet, rect: Rect, frame: HTMLElement, event: MouseEvent): void {
		const { view: view } = this;
		const { leaves } = view.model;
		const ids = view.side.ids();
		let which = 'here';
		const close = panel(
			{ x: event.clientX + 8, y: event.clientY + 8 },
			() => {
				if (!view.hands) {
					frame.remove();
				}
				this.back();
			},
			t('pdf.crop'),
			el('p', { class: 'quiet-text' }, t('pdf.cropWhy')),
			row(
				t('pdf.tab.pages'),
				picker(
					t('pdf.tab.pages'),
					[
						['here', t('pdf.thisPage')],
						['all', t('pdf.allPages')],
						...(ids.length > 1 ? ([['some', t('pdf.someChosen', ids.length)]] as const) : []),
					],
					which,
					value => {
						which = value;
					},
				),
			),
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('pdf.crop'), () => {
					close();
					view.hands?.unframe();
					view.marks.setMode(undefined);
					void (async () => {
						if (which === 'here') {
							await view.run({ t: 'trim', ids: [sheet.leaf.id], box: rect, no: newId() });
							return;
						}
						/* the same margins on the others, whatever their size */
						const { view: pageRect } = await (await view.pdf(sheet.leaf.file)).getPage(sheet.leaf.page + 1);
						await view.run({
							t: 'trim',
							ids: which === 'all' ? leaves.map(leaf => leaf.id) : ids,
							off: [rect[0] - pageRect[0], rect[1] - pageRect[1], pageRect[2] - rect[2], pageRect[3] - rect[3]],
							no: newId(),
						});
					})().catch(reportProblem);
				}),
			),
		);
	}

	// --- headers, footers, watermarks ---
	private band(kinds: Band['kind'][], fresh: Band[], dropOld: boolean): void {
		void this.view.run({
			t: 'band',
			put: [...(this.view.model.bands ?? []).filter(band => !kinds.includes(band.kind)), ...fresh],
			...(dropOld ? { bare: dropOld } : {}),
		});
	}
	/** What an earlier time put there is in the file for good; it can only go as a whole. */
	private old(apply: (on: boolean) => void): HTMLElement | false {
		return this.view.banded && !this.view.model.bare && checkRow(t('pdf.bare'), true, apply);
	}
	private ink(value: string, apply: (c: string) => void): HTMLElement {
		const dot = el('button', { class: 'inkdot', type: 'button', title: t('pdf.textColor'), 'aria-label': t('pdf.textColor') });
		dot.style.background = value;
		const picker = el('input', {
			type: 'color',
			value,
			'aria-label': t('pdf.textColor'),
			onchange: () => {
				dot.style.background = picker.value;
				apply(picker.value);
			},
		});
		picker.hidden = true;
		dot.addEventListener('click', () => picker.click());
		return el('span', {}, dot, picker);
	}
	private async header(): Promise<void> {
		if (!(await this.view.allowed())) {
			return;
		}
		let dropOld = this.view.banded;
		const bandOf = (kind: Band['kind']) => this.view.model.bands?.find(band => band.kind === kind);
		const topBand = bandOf('top');
		const bottomBand = bandOf('bottom');
		const anyBand = bottomBand ?? topBand;
		const spots = ['left', 'middle', 'right'] as const;
		const spotField = (band: Band | undefined, spot: (typeof spots)[number], fallback = '') => {
			const field = wideField(t(`pdf.spot.${spot}`), band?.[spot] ?? fallback);
			field.placeholder = t(`pdf.spot.${spot}`);
			field.addEventListener('focus', () => {
				lastField = field;
			});
			return field;
		};
		const topFields = spots.map(spot => spotField(topBand, spot));
		const bottomFields = spots.map(spot => spotField(bottomBand, spot, spot === 'middle' && !anyBand ? '{page} / {pages}' : ''));
		let lastField = bottomFields[1];
		let size = anyBand?.size ?? 9;
		let color = anyBand?.color ?? '#1f1f1f';
		let first = anyBand?.first ?? 1;
		let pages = anyBand?.pages ?? '';
		const which = wideField(t('pdf.someOnly'), pages);
		which.placeholder = '2-';
		which.classList.remove('wide');
		which.addEventListener('change', () => {
			pages = which.value.trim();
		});
		const insertButton = (code: string) =>
			formButton(
				code,
				() => {
					lastField.setRangeText(code, lastField.selectionStart ?? 0, lastField.selectionEnd ?? 0, 'end');
					lastField.focus();
				},
				true,
			);
		const labels: Record<string, string> = { '{page}': t('pdf.bandPage'), '{pages}': t('pdf.bandPages'), '{date}': t('pdf.bandDate') };
		const chips = Object.entries(labels).map(([code, name]) => {
			const chip = insertButton(code);
			chip.textContent = name;
			chip.title = code;
			chip.addEventListener('mousedown', event => event.preventDefault());
			return chip;
		});
		const close = panel(
			this.at(),
			this.back,
			t('pdf.header'),
			el('small', {}, t('pdf.headerTop')),
			el('div', { class: 'three' }, ...topFields),
			el('small', {}, t('pdf.headerLow')),
			el('div', { class: 'three' }, ...bottomFields),
			el('div', { class: 'row chips' }, el('span', {}, t('pdf.bandPut')), ...chips),
			row(
				t('pdf.size'),
				numberInput(
					t('pdf.size'),
					size,
					value => {
						size = value;
					},
					{ min: 4, max: 72 },
				),
				this.ink(color, choice => {
					color = choice;
				}),
			),
			row(
				t('pdf.firstNumber'),
				numberInput(
					t('pdf.firstNumber'),
					first,
					value => {
						first = Math.round(value);
					},
					{ min: 0, max: 99999 },
				),
			),
			row(t('pdf.someOnly'), which),
			this.old(isOn => {
				dropOld = isOn;
			}),
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('ui.ok'), () => {
					pages = which.value.trim();
					const bandsFrom = (kind: Band['kind'], fields: HTMLInputElement[]): Band[] => {
						const [left, middle, right] = fields.map(field => field.value.trim() || undefined);
						return left || middle || right
							? [{ id: newId(), kind, left, middle, right, size, color, first, date: today(), ...(pages ? { pages } : {}) }]
							: [];
					};
					close();
					this.band(['top', 'bottom'], [...bandsFrom('top', topFields), ...bandsFrom('bottom', bottomFields)], dropOld);
				}),
			),
		);
		lastField.focus();
	}
	private async water(): Promise<void> {
		if (!(await this.view.allowed())) {
			return;
		}
		let dropOld = this.view.banded;
		const oldBand = this.view.model.bands?.find(band => band.kind === 'water') as (Band & { picture?: boolean }) | undefined;
		const words = wideField(t('pdf.waterText'), oldBand?.middle ?? t('pdf.stamp.draft'));
		const which = wideField(t('pdf.someOnly'), oldBand?.pages ?? '');
		which.placeholder = '2-';
		which.classList.remove('wide');
		let image: Uint8Array | undefined;
		let size = oldBand?.size ?? 0;
		let color = oldBand?.color ?? '#868e96';
		let angle = oldBand?.angle ?? 45;
		let transparency = Math.round(100 - (oldBand?.clear ?? 0.25) * 100);
		let isBehind = oldBand?.behind ?? false;
		const name = el('span', { class: 'quiet-text' });
		const [slider, transparencyLabel] = transparencySlider(transparency, value => {
			transparency = value;
		});
		const close = panel(
			this.at(),
			this.back,
			t('pdf.water'),
			words,
			el(
				'div',
				{ class: 'row' },
				waterPicture((picture, fileName) => {
					image = picture;
					name.textContent = fileName;
					words.disabled = true;
					angle = 0;
					angleField.value = '0';
				}),
				name,
			),
			row(
				t('pdf.size'),
				numberInput(
					t('pdf.size'),
					size,
					value => {
						size = value;
					},
					{ min: 0, max: 400 },
				),
				this.ink(color, choice => {
					color = choice;
				}),
			),
			el('p', { class: 'quiet-text' }, t('pdf.waterSize')),
		);
		const angleField = numberInput(
			t('pdf.angle'),
			angle,
			value => {
				angle = value;
			},
			{ min: -180, max: 180 },
		);
		const content = words.closest('.panel')!;
		content.append(
			row(t('pdf.angle'), angleField, '°'),
			row(t('pdf.clear'), slider, transparencyLabel),
			checkRow(t('pdf.behind'), isBehind, isOn => {
				isBehind = isOn;
			}),
			row(t('pdf.someOnly'), which),
			this.old(isOn => {
				dropOld = isOn;
			}) || '',
			buttonLine(
				...(oldBand || (this.view.banded && !this.view.model.bare)
					? [
							formButton(
								t('pdf.remove'),
								() => {
									close();
									this.band(['water'], [], dropOld);
								},
								true,
							),
						]
					: []),
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('ui.ok'), () => {
					const middle = words.value.trim();
					if (!middle && !image) {
						words.focus();
						return;
					}
					close();
					this.band(
						['water'],
						[
							{
								id: newId(),
								kind: 'water',
								middle: image ? '' : middle,
								image,
								size,
								color,
								angle,
								clear: 1 - transparency / 100,
								behind: isBehind,
								...(which.value.trim() ? { pages: which.value.trim() } : {}),
							},
						],
						dropOld,
					);
				}),
			),
		);
		words.focus();
		words.select();
	}

	// --- smaller pictures ---
	/** Pictures with more dots than one sees are drawn anew with fewer; a picture that would not get smaller stays as it is. */
	private shrink(): void {
		const { view: view } = this;
		let dpi = 150;
		const state = el('p', { class: 'quiet-text' }, t('pdf.shrinkWhy'));
		const okButton = formButton(t('ui.ok'), () => {
			okButton.disabled = true;
			void shrinkAll().catch(reportProblem);
		});
		let isOpen = true;
		const close = panel(
			this.at(),
			() => {
				isOpen = false;
				this.back();
			},
			t('pdf.shrink'),
			row(
				t('pdf.shrinkFor'),
				picker(
					t('pdf.shrinkFor'),
					[
						['220', t('pdf.shrinkPrint')],
						['150', t('pdf.shrinkScreen')],
						['96', t('pdf.shrinkMail')],
					],
					'150',
					value => {
						dpi = +value;
					},
				),
			),
			state,
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				okButton,
			),
		);
		const shrinkAll = async () => {
			await view.flush();
			if (!(await view.allowed())) {
				close();
				return;
			}
			const { leaves } = view.model;
			const uses = new Map<string, { page: number; p: PicInfo; most: number; all: { page: number; id: string }[] }>();
			for (const [index, leaf] of leaves.entries()) {
				if (!isOpen) {
					return;
				}
				for (const pic of (await ask<Info>('parts', { id: leaf.id })).pics) {
					const key = pic.ref ?? `${leaf.id} ${pic.id}`;
					const scale = Math.max(
						((Math.hypot(pic.m[0], pic.m[1]) / 72) * dpi) / pic.w,
						((Math.hypot(pic.m[2], pic.m[3]) / 72) * dpi) / pic.h,
					);
					const use = uses.get(key) ?? { page: leaf.id, p: pic, most: 0, all: [] };
					use.most = Math.max(use.most, scale);
					use.all.push({ page: leaf.id, id: pic.id });
					uses.set(key, use);
				}
				if (index % 10 === 9) {
					state.textContent = t('pdf.shrinkRead', index + 1, leaves.length);
				}
			}
			const pics: Extract<PdfOp, { t: 'slim' }>['pics'] = [];
			const worthwhile = [...uses.values()].filter(use => use.p.size > 8192);
			let saved = 0;
			for (const [index, use] of worthwhile.entries()) {
				if (!isOpen) {
					return;
				}
				state.textContent = t('pdf.shrinkDraw', index + 1, worthwhile.length);
				const { p: pic } = use;
				const scale = Math.min(1, use.most * 1.05);
				const full = await view.paper.pictureCanvas(use.page, pic.id);
				const canvas =
					scale < 0.9
						? el('canvas', {
								width: Math.max(1, Math.round(full.width * scale)),
								height: Math.max(1, Math.round(full.height * scale)),
							})
						: full;
				if (canvas !== full) {
					const ctx = canvas.getContext('2d')!;
					ctx.imageSmoothingQuality = 'high';
					ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
					full.width = 0;
				}
				const image = await smallestFile(canvas, dpi > 200 ? 0.85 : dpi > 100 ? 0.78 : 0.68, isSeeThrough(canvas));
				canvas.width = 0;
				if (image.length < pic.size * 0.9) {
					saved += pic.size - image.length;
					pics.push(...use.all.map(place => ({ ...place, image })));
				}
			}
			close();
			await view.run({ t: 'slim', pics, no: newId() });
			view.notes.show('shrink', pics.length ? t('pdf.shrunk', sizeText(saved)) : t('pdf.shrinkNone'), []);
		};
	}

	// --- passwords ---
	/** The password of the owner lifts the limits. */
	owner(): void {
		const { view: view } = this;
		const field = passwordField(t('pdf.ownerWord'));
		const message = el('p', { role: 'alert', class: 'wrong' });
		const unlock = () =>
			void (async () => {
				try {
					view.rights = await ask('unlock', { password: field.value });
					void call('unlock', field.value).catch(() => {});
					close();
					view.files.password = field.value;
					view.limits();
					view.rebar();
					view.shown();
					for (const sheet of view.sheets.values()) {
						if (sheet.view) {
							view.dress(sheet, true);
						}
					}
				} catch (error) {
					if ((error as Failed).key !== 'pdfPassword') {
						reportProblem(error);
						return;
					}
					message.textContent = t('problem.pdfPassword');
					field.select();
				}
			})();
		const close = panel(
			view.roll.clientWidth ? { x: innerWidth / 2 - 150, y: 90 } : this.at(),
			this.back,
			t('pdf.ownerWord'),
			field,
			message,
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('ui.ok'), unlock),
			),
		);
		whenEnter(field, unlock);
		field.focus();
	}
	private lock(): void {
		const { view: view } = this;
		const openField = passwordField(t('pdf.lockOpen'));
		const ownerField = passwordField(t('pdf.lockOwner'));
		const allowed: Record<string, boolean> = { print: true, change: false, copy: true, note: true, fill: true, arrange: false };
		const message = el('p', { role: 'alert', class: 'wrong' });
		const rights = el(
			'div',
			{},
			el('small', {}, t('pdf.lockMay')),
			...(['print', 'change', 'copy', 'note', 'fill', 'arrange'] as const).map(right =>
				checkRow(t(`pdf.may.${right}`), allowed[right], isOn => {
					allowed[right] = isOn;
				}),
			),
		);
		rights.hidden = true;
		ownerField.addEventListener('input', () => {
			rights.hidden = !ownerField.value;
		});
		const seal = async (openPassword: string, ownerPassword: string) => {
			close();
			await view.run(await ask<PdfOp>('seal', { open: openPassword, owner: ownerPassword, may: ownerPassword ? allowed : {} }));
			view.sealed = !!(openPassword || ownerPassword);
			view.notes.show('lock', t(view.sealed ? 'pdf.locked' : 'pdf.unlocked'), []);
		};
		const submit = () => {
			if (!openField.value && !ownerField.value) {
				message.textContent = t('pdf.lockNone');
				openField.focus();
				return;
			}
			void seal(openField.value, ownerField.value).catch(reportProblem);
		};
		const close = panel(
			this.at(),
			this.back,
			t(view.sealed ? 'pdf.lockChange' : 'pdf.lock'),
			row(t('pdf.lockOpen'), openField),
			row(t('pdf.lockOwner'), ownerField),
			el('p', { class: 'quiet-text' }, t('pdf.lockWhy')),
			rights,
			message,
			buttonLine(
				...(view.sealed ? [formButton(t('pdf.unlock'), () => void seal('', '').catch(reportProblem), true)] : []),
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('ui.ok'), submit),
			),
		);
		whenEnter(openField, submit);
		whenEnter(ownerField, submit);
		openField.focus();
	}

	// --- pages from other files ---
	insert(before?: number): void {
		void (async () => {
			for (const file of await call<{ name: string; bytes: Uint8Array }[]>('pickFile', {
				PDF: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'],
			})) {
				const bytes = /\.pdf$/i.test(file.name) ? await this.opened(file) : await asPdfPicture(file.bytes);
				if (bytes) {
					await this.view.run({ t: 'insert', bytes, count: 0, before });
				}
			}
		})().catch(reportProblem);
	}
	/** A PDF without its protection; its password is asked for when it has one. */
	private async opened(file: { name: string; bytes: Uint8Array }): Promise<Uint8Array | undefined> {
		for (let password = '', isWrong = false; ;) {
			try {
				return await ask<Uint8Array>('plain', { bytes: file.bytes, password });
			} catch (error) {
				if ((error as Failed).key !== 'pdfPassword') {
					throw error;
				}
			}
			const typed = await new Promise<string | undefined>(resolve => {
				const field = passwordField(t('pdf.password'));
				const submit = () => {
					const value = field.value;
					answer = value;
					close();
				};
				let answer: string | undefined;
				const close = panel(
					{ x: innerWidth / 2 - 150, y: 90 },
					() => resolve(answer),
					file.name,
					el('p', { role: 'alert' }, t(isWrong ? 'problem.pdfPassword' : 'pdf.password')),
					field,
					buttonLine(
						formButton(t('ui.cancel'), () => close(), true),
						formButton(t('ui.ok'), submit),
					),
				);
				whenEnter(field, submit);
				field.focus();
			});
			if (typed === undefined) {
				return undefined;
			}
			password = typed;
			isWrong = true;
		}
	}
}

const smooth = (line: number[]): string => {
	if (line.length < 4) {
		return `M${line[0]} ${line[1]}h.01`;
	}
	let path = `M${line[0]} ${line[1]}`;
	for (let i = 2; i < line.length - 2; i += 2) {
		path += `Q${line[i]} ${line[i + 1]} ${(line[i] + line[i + 2]) / 2} ${(line[i + 1] + line[i + 3]) / 2}`;
	}
	return `${path}L${line[line.length - 2]} ${line[line.length - 1]}`;
};
const sizeText = (bytes: number): string => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);
const dataUrl = (bytes: Uint8Array): Promise<string> =>
	new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(new Blob([bytes as BlobPart], { type: 'image/png' }));
	});
/** What was signed as a picture, cut to the ink. */
function drawSignature(lines: number[][], color: string): Promise<Uint8Array> {
	const [left, top, right, bottom] = bounds(lines);
	const scale = 4;
	const canvas = el('canvas', { width: Math.ceil((right - left + 8) * scale), height: Math.ceil((bottom - top + 8) * scale) });
	const ctx = canvas.getContext('2d')!;
	ctx.scale(scale, scale);
	ctx.translate(4 - left, 4 - top);
	Object.assign(ctx, { strokeStyle: color, lineWidth: 2.6, lineCap: 'round', lineJoin: 'round' });
	for (const line of lines) {
		ctx.stroke(new Path2D(smooth(line)));
	}
	return bytesOf(canvas);
}
/** Only the ink of a photographed or scanned signature: what is as bright as the paper becomes clear, and the picture is cut to what is left. */
async function inkOnly(bytes: Uint8Array): Promise<Uint8Array> {
	const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
	const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
	const canvas = el('canvas', {
		width: Math.max(1, Math.round(bitmap.width * scale)),
		height: Math.max(1, Math.round(bitmap.height * scale)),
	});
	const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
	ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	bitmap.close();
	const { width, height } = canvas;
	const image = ctx.getImageData(0, 0, width, height);
	const { data } = image;
	const lights: number[] = [];
	let hasAlpha = false;
	for (let i = 0; i < data.length; i += 4) {
		hasAlpha ||= data[i + 3] < 250;
		if (i % 64 === 0) {
			lights.push(data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11);
		}
	}
	if (!hasAlpha) {
		const paper = lights.sort((a, b) => a - b)[Math.floor(lights.length * 0.8)];
		const ink = Math.max(20, paper - 90);
		for (let i = 0; i < data.length; i += 4) {
			data[i + 3] = Math.round(
				255 * clamp((paper - 18 - (data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11)) / Math.max(1, paper - 18 - ink), 0, 1),
			);
		}
		ctx.putImageData(image, 0, 0);
	}
	let left = width;
	let top = height;
	let right = 0;
	let bottom = 0;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (data[(y * width + x) * 4 + 3] > 40) {
				left = Math.min(left, x);
				right = Math.max(right, x);
				top = Math.min(top, y);
				bottom = Math.max(bottom, y);
			}
		}
	}
	if (right <= left || bottom <= top) {
		return bytesOf(canvas);
	}
	const cut = el('canvas', { width: right - left + 9, height: bottom - top + 9 });
	cut.getContext('2d')!.drawImage(canvas, 4 - left, 4 - top);
	return bytesOf(cut);
}
