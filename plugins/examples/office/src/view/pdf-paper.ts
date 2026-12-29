import { AnnotationMode, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { Leaf, isTouched } from '../pdf/model';
import { formButton, checkRow, buttonLine, numberInput, panel, parsePages, row } from './form';
import { ask, call, el, reportProblem, keepTypingInField, print, PrintJob, t, picker } from './kit';
import type { View } from './pdf';
import { bytesOf, openOnce, closeLater } from './pdf-files';
import { MOST_PIXELS } from './pdf-sheet';

/** Points of the sheets to choose from. */
const PAPER_SIZES: Record<string, [number, number]> = {
	a4: [595.28, 841.89],
	letter: [612, 792],
	a3: [841.89, 1190.55],
	legal: [612, 1008],
};
/** Letters that all pages of a print may take together. */
const LETTERS_LIMIT = 160e6;
interface Plan {
	ids: number[];
	paper: string;
	fit: 'fit' | 'shrink' | 'real';
	notes: boolean;
}

/** Pages on paper, as pictures and as files of their own. */
export class Paper {
	private busy = false;
	private readonly printFiles = new Map<number, Promise<PDFDocumentProxy>>();
	constructor(private readonly view: View) {}
	private get name(): string {
		return this.view.start.name.replace(/\.pdf$/i, '');
	}
	/** One thing after the other, with the mouse saying that it takes a while. */
	private async work(job: () => Promise<void>): Promise<void> {
		if (this.busy) {
			return;
		}
		this.busy = true;
		document.body.classList.add('busy');
		try {
			await this.view.flush();
			await job();
		} catch (error) {
			reportProblem(error);
		} finally {
			this.printFiles.forEach(closeLater);
			this.printFiles.clear();
			this.busy = false;
			document.body.classList.remove('busy');
		}
	}
	/** Which pages, as a row of fields; what it gives is asked for when they are needed. */
	private pages(): { rows: HTMLElement[]; ids: () => number[] } {
		const { view: view } = this;
		const { leaves } = view.model;
		const chosen = view.side.ids();
		let which = chosen.length > 1 ? 'some' : 'all';
		const ownPages = el('input', { class: 'field', placeholder: '1-3, 5', 'aria-label': t('pdf.theseOnly'), disabled: true });
		ownPages.addEventListener('keydown', keepTypingInField);
		ownPages.style.width = '100%';
		return {
			rows: [
				row(
					t('pdf.tab.pages'),
					picker(
						t('pdf.tab.pages'),
						[
							['all', t('pdf.allPages')],
							['here', t('pdf.thisPage')],
							...(chosen.length > 1 ? ([['some', t('pdf.someChosen', chosen.length)]] as const) : []),
							['own', t('pdf.theseOnly')],
						],
						which,
						value => {
							which = value;
							ownPages.disabled = value !== 'own';
							if (value === 'own') {
								ownPages.focus();
							}
						},
					),
				),
				el('div', { class: 'row' }, ownPages),
			],
			ids: () => {
				const ids =
					which === 'here'
						? [leaves[view.front()].id]
						: which === 'some'
							? chosen
							: which === 'own'
								? parsePages(ownPages.value, leaves.length).map(number => leaves[number - 1].id)
								: leaves.map(leaf => leaf.id);
				if (!ids.length) {
					ownPages.focus();
				}
				return ids;
			},
		};
	}
	open(): void {
		const { view: view } = this;
		if (!view.can('print')) {
			reportProblem(new Error(t('problem.notAllowed')));
			return;
		}
		const { rows, ids } = this.pages();
		const plan: Omit<Plan, 'ids'> = { paper: 'own', fit: 'fit', notes: true };
		const scaleSelect = picker(
			t('pdf.scale'),
			[
				['fit', t('pdf.scaleFit')],
				['shrink', t('pdf.scaleShrink')],
				['real', t('pdf.scaleReal')],
			],
			plan.fit,
			value => {
				plan.fit = value as Plan['fit'];
			},
		);
		scaleSelect.disabled = true;
		const close = panel(
			view.tools.get('print')!,
			() => view.roll.focus({ preventScroll: true }),
			t('pdf.print'),
			...rows,
			row(
				t('pdf.paper'),
				picker(
					t('pdf.paper'),
					[
						['own', t('pdf.paperOwn')],
						['a4', 'A4'],
						['letter', 'Letter'],
						['a3', 'A3'],
						['legal', 'Legal'],
					],
					plan.paper,
					value => {
						plan.paper = value;
						scaleSelect.disabled = value === 'own';
					},
				),
			),
			row(t('pdf.scale'), scaleSelect),
			checkRow(t('pdf.withNotes'), plan.notes, isOn => {
				plan.notes = isOn;
			}),
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('pdf.print'), () => {
					const chosen = ids();
					if (chosen.length) {
						close();
						void this.work(async () => {
							const job = await this.job({ ...plan, ids: chosen });
							if (job) {
								await print(job);
							}
						});
					}
				}),
			),
		);
	}
	/** A page with everything on it, or without the notes; a small file of its own only when it needs one. */
	private async pageForPaper(leaf: Leaf, withNotes: boolean): Promise<{ page: PDFPageProxy; turn: number; done: () => void }> {
		const { model, sizes } = this.view;
		if (withNotes && !isTouched(model, leaf) && !model.marks.some(mark => mark.page === leaf.id) && !Object.keys(model.fields).length) {
			let pdf = this.printFiles.get(leaf.file);
			if (!pdf) {
				pdf = this.view.files.fresh(leaf.file, sizes[leaf.file], true);
				this.printFiles.set(leaf.file, pdf);
			}
			const page = await (await pdf).getPage(leaf.page + 1);
			return {
				page,
				turn: (page.rotate + leaf.turn) % 360,
				done: () => {
					page.cleanup();
				},
			};
		}
		const pdf = openOnce(await ask<Uint8Array>('page', { id: leaf.id, all: withNotes ? true : 'plain' }));
		const page = await (await pdf).getPage(1);
		return { page, turn: page.rotate, done: () => closeLater(pdf) };
	}
	private async drawPage(
		leaf: Leaf,
		scale: number,
		withNotes: boolean,
		intent: 'print' | 'display' = 'print',
	): Promise<{ canvas: HTMLCanvasElement; w: number; h: number }> {
		const { page, turn, done } = await this.pageForPaper(leaf, withNotes);
		try {
			const fullSize = page.getViewport({ scale: 1, rotation: turn });
			const viewport = page.getViewport({
				scale: Math.min(scale, Math.sqrt(MOST_PIXELS / (fullSize.width * fullSize.height))),
				rotation: turn,
			});
			const canvas = el('canvas', {
				width: Math.max(1, Math.round(viewport.width)),
				height: Math.max(1, Math.round(viewport.height)),
			});
			/* made here first, not opaque: letters would else get the coloured edges that are for screens */
			canvas.getContext('2d', {
				willReadFrequently: true,
			});
			/* a highlight of another program may say that it is not for paper; who asks for the notes wants to see it there too */
			if (
				withNotes &&
				((await page.getAnnotations({ intent: 'display' })) as { subtype: string; annotationFlags: number }[]).some(
					note => !(note.annotationFlags & 4) && !/^(Link|Widget|Popup)$/.test(note.subtype),
				)
			) {
				intent = 'display';
			}
			await page.render({ canvas, viewport, intent, annotationMode: AnnotationMode.ENABLE }).promise;
			return { canvas, w: fullSize.width, h: fullSize.height };
		} finally {
			done();
		}
	}
	/** Pages for the printer. They are drawn finely as long as all of them together stay within the room; a long file full of pictures gets coarser, so that it does not fill the memory. */
	async job(plan: Plan): Promise<PrintJob | undefined> {
		const { view: view } = this;
		const pages: PrintJob['pages'] = [];
		const since = Date.now();
		let dpi = 200;
		let lettersLeft = LETTERS_LIMIT;
		let density = 0;
		let isRunning = true;
		try {
			for (const [index, id] of plan.ids.entries()) {
				if (!isRunning) {
					return undefined;
				}
				if (Date.now() - since > 1500 && index % 5 === 0) {
					view.notes.show('print', t('pdf.shrinkRead', index + 1, plan.ids.length), [
						[
							t('ui.cancel'),
							() => {
								isRunning = false;
							},
						],
					]);
				}
				const leaf = view.model.leaves.find(candidate => candidate.id === id);
				if (!leaf) {
					continue;
				}
				const { canvas, w: width, h: height } = await this.drawPage(leaf, dpi / 72, plan.notes);
				const grey = await greyPng(canvas);
				const bytes = grey ?? (await bytesOf(canvas, 'image/jpeg', 0.88));
				canvas.width = 0;
				const url = `data:image/${grey ? 'png' : 'jpeg'};base64,${base64(bytes)}`;
				const paperSize = PAPER_SIZES[plan.paper];
				const [paperWidth, paperHeight] = paperSize ? (width > height ? [paperSize[1], paperSize[0]] : paperSize) : [width, height];
				const scale =
					!paperSize || plan.fit === 'real'
						? 1
						: plan.fit === 'shrink'
							? Math.min(1, paperWidth / width, paperHeight / height)
							: Math.min(paperWidth / width, paperHeight / height);
				pages.push({
					width: paperWidth,
					height: paperHeight,
					html: `<img alt="" src="${url}" style="position:absolute;left:${(paperWidth - width * scale) / 2}pt;top:${(paperHeight - height * scale) / 2}pt;width:${width * scale}pt;height:${height * scale}pt">`,
				});
				lettersLeft -= url.length;
				density += (url.length / dpi ** 2 - density) / (index + 1);
				const pagesLeft = plan.ids.length - index - 1;
				dpi =
					pagesLeft && density
						? Math.round(Math.max(96, Math.min(200, Math.sqrt(Math.max(0, lettersLeft) / pagesLeft / density))))
						: dpi;
				await new Promise(resolve => setTimeout(resolve));
			}
		} finally {
			view.notes.hide('print');
		}
		return { title: this.name, css: '', pages };
	}

	// --- files ---
	private async bytes(ids: number[]): Promise<Uint8Array> {
		return ask<Uint8Array>('extract', { ids });
	}
	private label(ids: number[]): string {
		const { view: view } = this;
		const first = view.indexOf(ids[0]) + 1;
		const last = view.indexOf(ids[ids.length - 1]) + 1;
		return first === last ? `${first}` : `${first}-${last}`;
	}
	/** Several files go into a folder that is asked for once. */
	private async store(files: { name: string; bytes: Uint8Array }[]): Promise<void> {
		if (files.length === 1) {
			await call('saveBytes', files[0]);
		} else if (files.length) {
			await call('saveFiles', files);
		}
	}
	extract(ids: number[]): void {
		void this.work(async () => {
			if (await this.view.allowed()) {
				await this.store([{ name: `${this.name} ${this.label(ids)}.pdf`, bytes: await this.bytes(ids) }]);
			}
		});
	}
	pictures(ids: number[]): void {
		let dpi = 192;
		const { view: view } = this;
		const close = panel(
			view.tools.get('pages')!,
			() => view.roll.focus({ preventScroll: true }),
			t('pdf.savePictures'),
			row(
				t('pdf.sharpness'),
				picker(
					t('pdf.sharpness'),
					[
						['96', '96 dpi'],
						['144', '144 dpi'],
						['192', '192 dpi'],
						['300', '300 dpi'],
					],
					String(dpi),
					value => {
						dpi = +value;
					},
				),
			),
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('ui.ok'), () => {
					close();
					void this.work(async () => {
						const files: { name: string; bytes: Uint8Array }[] = [];
						for (const id of ids) {
							const leaf = view.model.leaves.find(candidate => candidate.id === id);
							if (leaf) {
								const { canvas } = await this.drawPage(leaf, dpi / 72, true, 'display');
								files.push({ name: `${this.name} ${view.indexOf(id) + 1}.png`, bytes: await bytesOf(canvas) });
								canvas.width = 0;
							}
						}
						await this.store(files);
					});
				}),
			),
		);
	}
	/** The file in several: every so many pages, or by the places one types. */
	split(): void {
		const { view: view } = this;
		const { leaves } = view.model;
		let how = 'every';
		let pagesEach = Math.min(10, Math.ceil(leaves.length / 2));
		const ownRanges = el('input', { class: 'field', placeholder: '1-4; 5-9; 10-', 'aria-label': t('pdf.splitOwn'), disabled: true });
		ownRanges.addEventListener('keydown', keepTypingInField);
		ownRanges.style.width = '100%';
		const countField = numberInput(
			t('pdf.splitEvery'),
			pagesEach,
			value => {
				pagesEach = Math.round(value);
			},
			{ min: 1, max: leaves.length - 1 },
		);
		const close = panel(
			view.tools.get('pages')!,
			() => view.roll.focus({ preventScroll: true }),
			t('pdf.split'),
			row(
				t('pdf.splitHow'),
				picker(
					t('pdf.splitHow'),
					[
						['every', t('pdf.splitEvery')],
						['contents', t('pdf.splitContents')],
						['own', t('pdf.splitOwn')],
					],
					how,
					value => {
						how = value;
						countField.disabled = value !== 'every';
						ownRanges.disabled = value !== 'own';
						if (value === 'own') {
							ownRanges.focus();
						}
					},
				),
			),
			row(t('pdf.splitEvery'), countField),
			el('div', { class: 'row' }, ownRanges),
			buttonLine(
				formButton(t('ui.cancel'), () => close(), true),
				formButton(t('ui.ok'), () => {
					void this.work(async () => {
						const ids = leaves.map(leaf => leaf.id);
						const parts: { ids: number[]; name?: string }[] = [];
						if (how === 'every') {
							for (let i = 0; i < ids.length; i += pagesEach) {
								parts.push({ ids: ids.slice(i, i + pagesEach) });
							}
						} else if (how === 'own') {
							for (const piece of ownRanges.value.split(/[;；]/)) {
								const chosen = parsePages(piece, ids.length).map(number => ids[number - 1]);
								if (chosen.length) {
									parts.push({ ids: chosen });
								}
							}
						} else {
							const outline = (await (await view.pdf(0)).getOutline()) as { title: string; dest: unknown }[] | null;
							const titles = new Map<number, string>([[0, '']]);
							for (const entry of outline ?? []) {
								const target = await view.target(0, entry.dest).catch(() => undefined);
								if (target && !titles.get(target.i)) {
									titles.set(
										target.i,
										entry.title
											.replace(/[\\/:*?"<>|\0-\x1f]+/g, ' ')
											.trim()
											.slice(0, 80),
									);
								}
							}
							const starts = [...titles].sort((a, b) => a[0] - b[0]);
							starts.forEach(([from, name], index) => parts.push({ ids: ids.slice(from, starts[index + 1]?.[0]), name }));
						}
						if (parts.length < 2) {
							throw new Error(t(how === 'contents' ? 'pdf.noContents' : 'pdf.splitNone'));
						}
						close();
						if (!(await view.allowed())) {
							return;
						}
						const files: { name: string; bytes: Uint8Array }[] = [];
						for (const [index, part] of parts.entries()) {
							files.push({
								name: `${this.name} ${part.name ? `${String(index + 1).padStart(2, '0')} ${part.name}` : this.label(part.ids)}.pdf`,
								bytes: await this.bytes(part.ids),
							});
						}
						await this.store(files);
					});
				}),
			),
		);
	}
	async attachment(id: string, name: string): Promise<void> {
		try {
			const content = (await (await this.view.pdf(0)).getAttachmentContent(id)) as unknown as
				{ content?: Uint8Array } | Uint8Array | null;
			const bytes = content instanceof Uint8Array ? content : content?.content;
			if (bytes) {
				await call('saveBytes', { name, bytes: new Uint8Array(bytes) });
			}
		} catch (error) {
			reportProblem(error);
		}
	}

	// --- pictures of a page ---
	/** One picture as it is in the file, no larger than this many dots. */
	async pictureCanvas(leaf: number, id: string, maxPixels = MOST_PIXELS): Promise<HTMLCanvasElement> {
		const picture = await ask<{ page?: Uint8Array; w: number; h: number; image?: Uint8Array }>('picture', { id: leaf, pic: id });
		if (picture.image) {
			const bitmap = await createImageBitmap(new Blob([picture.image as BlobPart]));
			const scale = Math.min(1, Math.sqrt(maxPixels / (bitmap.width * bitmap.height)));
			const canvas = el('canvas', {
				width: Math.max(1, Math.round(bitmap.width * scale)),
				height: Math.max(1, Math.round(bitmap.height * scale)),
			});
			canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			bitmap.close();
			return canvas;
		}
		const pdf = openOnce(picture.page!);
		try {
			const page = await (await pdf).getPage(1);
			const viewport = page.getViewport({ scale: Math.min(1, Math.sqrt(maxPixels / (picture.w * picture.h))) });
			const canvas = el('canvas', {
				width: Math.max(1, Math.round(viewport.width)),
				height: Math.max(1, Math.round(viewport.height)),
			});
			await page.render({ canvas, viewport, background: 'rgba(0,0,0,0)' }).promise;
			return canvas;
		} finally {
			closeLater(pdf);
		}
	}
	async savePicture(leaf: number, id: string): Promise<void> {
		const canvas = await this.pictureCanvas(leaf, id);
		const bytes = await bytesOf(canvas);
		canvas.width = 0;
		await call('saveBytes', { name: `${this.name} ${this.view.indexOf(leaf) + 1}.png`, bytes });
	}
}
const base64 = (bytes: Uint8Array): string => {
	let text = '';
	for (let i = 0; i < bytes.length; i += 32768) {
		text += String.fromCharCode(...bytes.subarray(i, i + 32768));
	}
	return btoa(text);
};
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let index = 0; index < 256; index++) {
		let value = index;
		for (let bit = 0; bit < 8; bit++) {
			value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		}
		table[index] = value;
	}
	return table;
})();
/** A page of black text as a grey picture, a third of the size and nothing lost; undefined when there is colour on it. */
async function greyPng(canvas: HTMLCanvasElement): Promise<Uint8Array | undefined> {
	const { width, height } = canvas;
	const data = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
	for (let i = 0; i < data.length; i += 4) {
		if (data[i] !== data[i + 1] || data[i] !== data[i + 2]) {
			return undefined;
		}
	}
	const rows = new Uint8Array((width + 1) * height);
	for (let y = 0, source = 0, target = 0; y < height; y++) {
		target++;
		for (let x = 0; x < width; x++, source += 4) {
			rows[target++] = data[source];
		}
	}
	const packed = new Uint8Array(
		await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer(),
	);
	const head = new Uint8Array(13);
	const headView = new DataView(head.buffer);
	headView.setUint32(0, width);
	headView.setUint32(4, height);
	head[8] = 8;
	const pngChunk = (name: string, body: Uint8Array) => {
		const chunk = new Uint8Array(body.length + 12);
		const chunkView = new DataView(chunk.buffer);
		chunkView.setUint32(0, body.length);
		for (let i = 0; i < 4; i++) {
			chunk[4 + i] = name.charCodeAt(i);
		}
		chunk.set(body, 8);
		let crc = 0xffffffff;
		for (let i = 4; i < body.length + 8; i++) {
			crc = CRC_TABLE[(crc ^ chunk[i]) & 255] ^ (crc >>> 8);
		}
		chunkView.setUint32(body.length + 8, ~crc >>> 0);
		return chunk;
	};
	return new Uint8Array(
		await new Blob([
			Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
			pngChunk('IHDR', head),
			pngChunk('IDAT', packed),
			pngChunk('IEND', new Uint8Array()),
		]).arrayBuffer(),
	);
}
