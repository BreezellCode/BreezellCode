import type { SlideOp } from '../slides/edit';
import type { Clip, SlideClip } from '../slides/objects';
import { ask, call, el, reportProblem, t } from './kit';
import type { View } from './slides';

const OWN_FORMAT = 'application/x-breezell-slides';
interface Taken {
	shapes?: Clip;
	slides?: SlideClip[];
	words: string;
	/** From which slide, and how often it was put there again. */ from?: string;
}
/** Bytes go through the clipboard as text. */
const pack = (content: unknown): string =>
	JSON.stringify(content, (_key, value: unknown) => {
		if (!(value instanceof Uint8Array)) {
			return value;
		}
		let binary = '';
		for (let offset = 0; offset < value.length; offset += 32768) {
			binary += String.fromCharCode(...value.subarray(offset, offset + 32768));
		}
		return { $b: btoa(binary) };
	});
const unpack = (text: string): unknown =>
	JSON.parse(text, (_key, value: unknown) => {
		const base64 = value && typeof value === 'object' ? (value as { $b?: unknown }).$b : undefined;
		if (typeof base64 !== 'string') {
			return value;
		}
		const binary = atob(base64);
		const bytes = new Uint8Array(binary.length);
		for (let index = 0; index < binary.length; index++) {
			bytes[index] = binary.charCodeAt(index);
		}
		return bytes;
	});
const loadImage = async (blob: Blob): Promise<HTMLImageElement> => {
	const url = URL.createObjectURL(blob);
	const image = new Image();
	image.src = url;
	try {
		await image.decode();
	} finally {
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	return image;
};

/** Copying and pasting: shapes and whole slides, also into another presentation, and pictures, tables and words from elsewhere. */
export class Clips {
	private ready?: { data: string; words: string };
	private last = '';
	private times = 0;
	/** What was taken last, for a phone: there nothing but words can be read from the clipboard without its own menu. */
	private taken?: Taken;
	constructor(private readonly view: View) {
		document.addEventListener('beforecopy', event => {
			if (this.mine()) {
				event.preventDefault();
			}
		});
		document.addEventListener('beforecut', event => {
			if (this.mine()) {
				event.preventDefault();
			}
		});
		document.addEventListener('beforepaste', event => {
			if (this.mine() && !view.readOnly) {
				event.preventDefault();
			}
		});
		document.addEventListener('copy', event => this.copied(event));
		document.addEventListener('cut', event => {
			if (this.mine()) {
				event.preventDefault();
				if (!view.readOnly) {
					void this.take(true);
				}
			}
		});
		document.addEventListener('paste', event => this.pasted(event));
	}
	/** Whether the page itself is what the clipboard is used on, and no field of it. */
	private mine(): boolean {
		const active = document.activeElement;
		return (
			!this.view.edit &&
			!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) &&
			!active?.closest?.('.menu, .panel')
		);
	}
	private get slides(): boolean {
		return document.activeElement === this.view.side.thumbs || !this.view.selected.length;
	}
	private copied(event: ClipboardEvent): void {
		const { ready, view: view } = this;
		if (ready) {
			this.ready = undefined;
			event.preventDefault();
			event.clipboardData?.setData(OWN_FORMAT, ready.data);
			event.clipboardData?.setData('text/plain', ready.words);
			return;
		}
		if (view.edit) {
			const text = getSelection()?.toString();
			if (text && view.roll.contains(document.activeElement)) {
				event.preventDefault();
				event.clipboardData?.setData('text/plain', text.replace(/\u200b/g, ''));
			}
			return;
		}
		if (this.mine()) {
			event.preventDefault();
			void this.take(false);
		}
	}
	/** Takes what is selected into the clipboard; `slides`: the slides chosen in the list. */
	async take(cut: boolean, slides = this.slides): Promise<void> {
		const { view: view } = this;
		try {
			await view.flush();
			const ids = view.side.ids();
			const taken = slides
				? await ask<Taken>('copySlides', { ids })
				: await ask<Taken>('copy', { s: view.slideId, ids: view.selected.map(item => item.id) });
			const stamp = `${Date.now()}`;
			this.last = slides ? '' : `${view.slideId} ${stamp}`;
			this.times = 0;
			this.ready = { data: pack({ ...taken, from: this.last }), words: taken.words };
			if (view.phone) {
				this.taken = { ...taken, from: this.last };
			}
			document.execCommand('copy');
			this.ready = undefined;
			if (cut && !view.readOnly) {
				if (slides) {
					view.side.cut();
				} else {
					view.deleteSelected();
				}
			}
		} catch (error) {
			reportProblem(error);
		}
	}
	/** Another one of something on the slide, without the clipboard. */
	async again(ids: string[], dx: number, dy: number): Promise<void> {
		const { view: view } = this;
		try {
			await view.line;
			const taken = await ask<Taken>('copy', { s: view.slideId, ids });
			if (taken.shapes) {
				await view.runAndSelect({ t: 'paste', s: view.slideId, clip: taken.shapes, dx, dy });
			}
		} catch (error) {
			reportProblem(error);
		}
	}
	private pasted(event: ClipboardEvent): void {
		const { view: view } = this;
		const data = event.clipboardData;
		if (!data || view.readOnly) {
			return;
		}
		if (view.edit) {
			if (!view.roll.contains(event.target as Node)) {
				return;
			}
			event.preventDefault();
			const text = data.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n$/, '');
			if (!text && data.files.length) {
				void this.files([...data.files]);
				return;
			}
			if (view.area || (/\t/.test(text) && view.edit.at.includes('/'))) {
				this.fill(text);
				return;
			}
			text.split('\n').forEach((line, index) => {
				if (index) {
					document.execCommand('insertParagraph');
				}
				if (line) {
					document.execCommand('insertText', false, line);
				}
			});
			return;
		}
		if (!this.mine()) {
			return;
		}
		event.preventDefault();
		const ownData = data.getData(OWN_FORMAT);
		if (ownData) {
			void this.put(unpack(ownData) as Taken);
			return;
		}
		const files = [...data.files];
		if (files.length) {
			void this.files(files);
			return;
		}
		this.putWords(data.getData('text/plain'), data.getData('text/html'));
	}
	/** Pastes without the event that keys and the system's own menu send. */
	async pasteHere(): Promise<void> {
		const words = await call<string>('paste').catch(() => '');
		if (this.taken && (!words || words === this.taken.words)) {
			await this.put(this.taken);
		} else {
			this.putWords(words);
		}
	}
	/** Words from elsewhere become a text box, or a table. */
	private putWords(text: string, html = ''): void {
		const { view } = this;
		const words = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
		const grid = this.grid(html) ?? (words.includes('\t') ? words.split('\n').map(line => line.split('\t')) : undefined);
		if (grid) {
			void this.table(grid);
			return;
		}
		const url = /^https?:\/\/\S+$/.test(words) ? words : undefined;
		if (!words) {
			return;
		}
		const lineCount = words.split('\n').length;
		const width = Math.min(view.overview.w * 0.7, Math.max(160, Math.max(...words.split('\n').map(line => line.length)) * 14));
		void view
			.runAndSelect({
				t: 'box',
				s: view.slideId,
				x: (view.overview.w - width) / 2,
				y: Math.max(20, (view.overview.h - lineCount * 29) / 2),
				w: width,
				h: lineCount * 29 + 10,
				text: words,
				size: 18,
			})
			.then(item => {
				if (item && url) {
					void view.run({
						t: 'words',
						s: view.slideId,
						at: item.id,
						paras: item.b!.paras.map((paragraph, index) => ({
							p: index,
							runs: paragraph.runs.map(run => ({ k: run.k, t: run.t, set: { a: url } })),
						})),
					});
				}
			});
	}
	private async put(taken: Taken): Promise<void> {
		const { view: view } = this;
		try {
			if (taken.slides?.length) {
				await view.side.make({
					t: 'slides',
					...(view.overview.slides.length ? { after: view.side.lead || view.slideId } : {}),
					clips: taken.slides,
				});
				return;
			}
			if (!taken.shapes) {
				return;
			}
			const isSamePlace = !!taken.from && taken.from === this.last && taken.from.startsWith(`${view.slideId} `);
			const shift = isSamePlace ? ++this.times * 16 : 0;
			await view.runAndSelect({ t: 'paste', s: view.slideId, clip: taken.shapes, dx: shift, dy: shift });
		} catch (error) {
			reportProblem(error);
		}
	}
	private grid(html: string): string[][] | undefined {
		if (!/<table/i.test(html)) {
			return undefined;
		}
		const table = new DOMParser().parseFromString(html, 'text/html').querySelector('table');
		const rows = [...(table?.rows ?? [])].map(row => [...row.cells].map(cell => (cell.textContent ?? '').replace(/\s+/g, ' ').trim()));
		return rows.length && rows.some(row => row.length) ? rows : undefined;
	}
	private async table(grid: string[][]): Promise<void> {
		const { view: view } = this;
		const rowCount = Math.min(grid.length, 75);
		const colCount = Math.min(Math.max(...grid.map(row => row.length)), 40);
		await view.add(
			view.overview.w * 0.7,
			rowCount * 37,
			box => ({
				t: 'table',
				s: view.slideId,
				rows: rowCount,
				cols: colCount,
				...box,
				h: rowCount * 37,
				text: grid.slice(0, rowCount).map(row => row.slice(0, colCount)),
			}),
			true,
		);
	}
	/** Cells from elsewhere go into the cells from the one with the caret on. */
	private fill(text: string): void {
		const { view: view } = this;
		const target = view.cells();
		const grid = text.split('\n').map(line => line.split('\t'));
		if (!target) {
			return;
		}
		const ops: SlideOp[] = [];
		grid.forEach((row, rowIndex) =>
			row.forEach((words, colIndex) => {
				const cell = target.it.rows?.[target.a[0] + rowIndex]?.c[target.a[1] + colIndex];
				if (cell) {
					const runKey = cell.b.paras[0]?.runs[0]?.k;
					ops.push({
						t: 'words',
						s: view.slideId,
						at: `${target.it.id}/${target.a[0] + rowIndex},${target.a[1] + colIndex}`,
						paras: [{ p: 0, runs: [{ ...(runKey ? { k: runKey } : {}), t: words }] }],
					});
				}
			}),
		);
		if (ops.length) {
			void view.leave().then(() => view.run({ t: 'many', ops }));
		}
	}
	/** Files that were dropped or pasted: pictures go on the slide. */
	async files(files: File[]): Promise<void> {
		if (this.view.readOnly) {
			return;
		}
		for (const file of files) {
			if (file.type.startsWith('image/')) {
				await this.view.picture(new Uint8Array(await file.arrayBuffer()), file.name === 'image.png' ? '' : file.name);
			}
		}
	}
	/** A picture as every program for slides can show it, with its size. Others kinds are drawn anew as PNG. */
	async usable(bytes: Uint8Array, name = ''): Promise<{ bytes: Uint8Array; kind: string; w: number; h: number } | undefined> {
		const head = bytes;
		const kind =
			head[0] === 0x89 && head[1] === 0x50
				? 'png'
				: head[0] === 0xff && head[1] === 0xd8
					? 'jpeg'
					: head[0] === 0x47 && head[1] === 0x49
						? 'gif'
						: head[0] === 0x42 && head[1] === 0x4d
							? 'bmp'
							: undefined;
		const svg = !kind && (/\.svg$/i.test(name) || /<svg[\s>]/.test(new TextDecoder().decode(head.subarray(0, 2000))));
		let image: HTMLImageElement;
		try {
			image = await loadImage(new Blob([bytes as BlobPart], svg ? { type: 'image/svg+xml' } : {}));
		} catch {
			reportProblem(new Error(t('slides.badPicture')));
			return undefined;
		}
		const width = image.naturalWidth || 400;
		const height = image.naturalHeight || 300;
		if (kind) {
			return { bytes, kind, w: width, h: height };
		}
		const scale = svg ? Math.max(1, 1600 / Math.max(width, height)) : 1;
		const canvas = el('canvas', { width: Math.round(width * scale), height: Math.round(height * scale) });
		canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
		const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
		return png ? { bytes: new Uint8Array(await png.arrayBuffer()), kind: 'png', w: width, h: height } : undefined;
	}
}
