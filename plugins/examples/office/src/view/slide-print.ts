import type { Scene } from '../slides/deck';
import { can, ask, call, el, reportProblem, keepTypingInField, Item as Entry, pdfOf, print, PrintJob, t, picker } from './kit';
import { drawSlide } from './slide-draw';
import { checkRow, panel, parsePages, row } from './form';
import type { View } from './slides';
import drawing from './slide.css';

type What = 'slides' | 'notes' | '2' | '3' | '4' | '6' | '9';
interface Plan {
	what: What;
	ids: number[];
	letter: boolean;
	edges: boolean;
}
const CELLS: Record<string, [number, number]> = { 2: [1, 2], 3: [1, 3], 4: [2, 2], 6: [2, 3], 9: [3, 3] };
const MARGIN = 36;
const CSS = `${drawing}.slide{line-height:1.2}.at{position:absolute;overflow:hidden}.at>.slide{transform-origin:0 0}.edge{outline:.75pt solid #999}.said{position:absolute;white-space:pre-wrap;overflow-wrap:break-word;font:11pt/1.4 sans-serif}.no{position:absolute;right:36pt;bottom:18pt;font:9pt sans-serif;color:#555}.rule{position:absolute;border-bottom:.5pt solid #aaa}`;

/** Slides on paper and as pictures. */
export class Paper {
	private readonly data = new Map<string, string>();
	private busy = false;
	constructor(private readonly view: View) {}
	items(): Entry[] {
		const off = !this.view.scene;
		return [
			{ text: t('slides.printMore'), icon: 'print', off, act: () => this.open() },
			{
				text: `${t('slides.savePdf')}…`,
				icon: 'page',
				off,
				act: () => void this.send({ what: 'slides', ids: this.shown(), letter: false, edges: false }, true),
			},
			'-',
			{ text: t('slides.savePicture'), icon: 'image', off, act: () => void this.png() },
		];
	}
	private shown(): number[] {
		const { slides } = this.view.overview;
		const visible = slides.filter(slide => !slide.hidden);
		return (visible.length ? visible : slides).map(slide => slide.id);
	}
	open(): void {
		const { view: view } = this;
		const slides = view.overview.slides;
		const plan: Plan = {
			what: 'slides',
			ids: [],
			letter: /^America\//.test(Intl.DateTimeFormat().resolvedOptions().timeZone),
			edges: true,
		};
		let selection = view.side.chosen.size > 1 ? 'chosen' : 'all';
		let withHidden = false;
		const ownRange = el('input', { class: 'field', placeholder: '1-3, 5', 'aria-label': t('slides.printThese'), disabled: true });
		ownRange.addEventListener('keydown', keepTypingInField);
		const paperSelect = picker(
			t('slides.paper'),
			[
				['a4', 'A4'],
				['letter', 'Letter'],
			],
			plan.letter ? 'letter' : 'a4',
			size => {
				plan.letter = size === 'letter';
			},
		);
		paperSelect.disabled = true;
		const start = (pdf: boolean) => {
			const ids =
				selection === 'here'
					? [view.slideId]
					: selection === 'chosen'
						? view.side.ids()
						: selection === 'own'
							? parsePages(ownRange.value, slides.length).map(number => slides[number - 1].id)
							: withHidden
								? slides.map(slide => slide.id)
								: this.shown();
			if (!ids.length) {
				ownRange.focus();
				return;
			}
			close();
			void this.send({ ...plan, ids }, pdf);
		};
		const close = panel(
			view.bar.print,
			view.back,
			t('slides.print'),
			row(
				t('slides.printWhat'),
				picker(
					t('slides.printWhat'),
					[
						['slides', t('slides.side')],
						['notes', t('slides.notesPages')],
						...['2', '3', '4', '6', '9'].map(count => [count, t('slides.handout', count)] as const),
					],
					plan.what,
					what => {
						plan.what = what as What;
						paperSelect.disabled = what === 'slides';
					},
				),
			),
			row(
				t('slides.side'),
				picker(
					t('slides.side'),
					[
						['all', t('slides.printAll')],
						['here', t('slides.printHere')],
						...(view.side.chosen.size > 1 ? ([['chosen', t('slides.printChosen')]] as const) : []),
						['own', t('slides.printThese')],
					],
					selection,
					choice => {
						selection = choice;
						ownRange.disabled = choice !== 'own';
						if (choice === 'own') {
							ownRange.focus();
						}
					},
				),
			),
			el('div', { class: 'row' }, ownRange),
			row(t('slides.paper'), paperSelect),
			slides.some(slide => slide.hidden) &&
				checkRow(t('slides.printHidden'), withHidden, isOn => {
					withHidden = isOn;
				}),
			checkRow(t('slides.printEdges'), plan.edges, isOn => {
				plan.edges = isOn;
			}),
			el(
				'div',
				{ class: 'row end' },
				can.pdf && el('button', { class: 'do quiet', type: 'button', onclick: () => start(true) }, t('slides.savePdf')),
				el('button', { class: 'do', type: 'button', onclick: () => start(false) }, t('slides.print')),
			),
		);
	}
	private async send(plan: Plan, pdf: boolean): Promise<void> {
		const { view: view } = this;
		if (this.busy) {
			return;
		}
		this.busy = true;
		document.body.classList.add('busy');
		try {
			await view.flush();
			const job = await this.job(plan);
			if (pdf) {
				await call('saveBytes', { name: view.name.replace(/\.\w+$/, '') + '.pdf', bytes: await pdfOf(job) });
			} else {
				await print(job);
			}
		} catch (error) {
			reportProblem(error);
		} finally {
			this.busy = false;
			this.data.clear();
			document.body.classList.remove('busy');
		}
	}

	/** An address inside the page becomes the picture itself; one much larger than it is drawn is made smaller. */
	private async inline(url: string, width: number): Promise<string> {
		const known = this.data.get(url);
		if (known) {
			return known;
		}
		const blob = await (await fetch(url)).blob();
		let result: Blob = blob;
		if (blob.size > 400_000 && /png|jpeg|bmp|webp/.test(blob.type)) {
			const bitmap = await createImageBitmap(blob);
			const scale = (Math.max(width, 200) * 3) / bitmap.width;
			if (scale < 0.8) {
				const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
				canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
				const type = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
				const smaller = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.92));
				if (smaller && smaller.size < blob.size) {
					result = smaller;
				}
			}
			bitmap.close();
		}
		const text = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(reader.result as string);
			reader.onerror = () => reject(reader.error);
			reader.readAsDataURL(result);
		});
		this.data.set(url, text);
		return text;
	}
	/** A slide by itself: all of it is in what comes back, and nothing in it is for the hand. */
	private async leaf(id: number): Promise<{ e: HTMLElement; c: Scene }> {
		const { view: view } = this;
		const scene = await ask<Scene>('slide', { id });
		const element = drawSlide(scene, view.overview.w, view.overview.h, view.pictures);
		await view.pictures.ready();
		await Promise.resolve();
		element.querySelectorAll('[data-hint]').forEach(hint => hint.closest('.item')?.remove());
		for (const image of element.querySelectorAll('img')) {
			const width = parseFloat(image.closest<HTMLElement>('.item')?.style.width ?? '') || view.overview.w;
			if (image.src.startsWith('blob:')) {
				image.src = await this.inline(image.src, width);
			}
		}
		for (const image of element.querySelectorAll('image')) {
			const url = image.getAttribute('href');
			if (url?.startsWith('blob:')) {
				image.setAttribute('href', await this.inline(url, Number(image.getAttribute('width')) || view.overview.w));
			}
		}
		for (const editable of element.querySelectorAll('[contenteditable], [spellcheck]')) {
			editable.removeAttribute('contenteditable');
			editable.removeAttribute('spellcheck');
		}
		return { e: element, c: scene };
	}
	private placed(element: HTMLElement, x: number, y: number, w: number, edges: boolean): string {
		const { overview: overview } = this.view;
		const scale = w / (overview.w * 0.75);
		element.style.transform = `scale(${scale})`;
		return `<div class="at ${edges ? 'edge' : ''}" style="left:${x}pt;top:${y}pt;width:${w}pt;height:${(w * overview.h) / overview.w}pt">${element.outerHTML}</div>`;
	}
	async job(plan: Plan): Promise<PrintJob> {
		const { view: view } = this;
		const { overview: overview } = view;
		const pages: PrintJob['pages'] = [];
		const [pageWidth, pageHeight] = plan.letter ? [612, 792] : [595.28, 841.89];
		const addPage = (html: string) => pages.push({ width: pageWidth, height: pageHeight, html });
		const fullWidth = pageWidth - MARGIN * 2;
		const pageNumber = () => `<div class="no">${pages.length + 1}</div>`;
		if (plan.what === 'slides') {
			for (const id of plan.ids) {
				const { e: element } = await this.leaf(id);
				pages.push({ width: overview.w * 0.75, height: overview.h * 0.75, html: element.outerHTML });
			}
		} else if (plan.what === 'notes') {
			for (const id of plan.ids) {
				const { e: element, c: scene } = await this.leaf(id);
				const width = Math.min(fullWidth, (pageHeight * 0.42 * overview.w) / overview.h);
				const height = (width * overview.h) / overview.w;
				const top = MARGIN + height + 18;
				let isFirst = true;
				let rest = scene.notes;
				do {
					const y = isFirst ? top : MARGIN;
					const [part, others] = this.cut(rest, fullWidth, pageHeight - y - MARGIN);
					addPage(
						`${isFirst ? this.placed(element, (pageWidth - width) / 2, MARGIN, width, plan.edges) : ''}<div class="said" style="left:${MARGIN}pt;top:${y}pt;width:${fullWidth}pt">${part.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div>${pageNumber()}`,
					);
					isFirst = false;
					rest = others;
				} while (rest);
			}
		} else {
			const perPage = +plan.what;
			const [cols, rows] = CELLS[plan.what];
			const gap = 18;
			const withLines = perPage === 3;
			const cellWidth = withLines ? fullWidth / 2 : (fullWidth - gap * (cols - 1)) / cols;
			const cellHeight = (pageHeight - MARGIN * 2 - gap * (rows - 1)) / rows;
			const width = Math.min(cellWidth, (cellHeight * overview.w) / overview.h);
			const height = (width * overview.h) / overview.w;
			for (let start = 0; start < plan.ids.length; start += perPage) {
				let html = '';
				for (const [position, id] of plan.ids.slice(start, start + perPage).entries()) {
					const x = MARGIN + (position % cols) * (cellWidth + gap) + (withLines ? 0 : (cellWidth - width) / 2);
					const y = MARGIN + Math.floor(position / cols) * (cellHeight + gap) + (cellHeight - height) / 2;
					html += this.placed((await this.leaf(id)).e, x, y, width, plan.edges);
					if (withLines) {
						for (let line = 1; line <= 7; line++) {
							html += `<div class="rule" style="left:${MARGIN + cellWidth + gap}pt;top:${y + (height * line) / 7}pt;width:${fullWidth - cellWidth - gap}pt"></div>`;
						}
					}
				}
				addPage(html + pageNumber());
			}
		}
		return { title: view.name.replace(/\.\w+$/, ''), css: CSS, pages };
	}
	/** As many of the words as fit on a page, and the others. */
	private cut(words: string, width: number, height: number): [string, string] {
		if (!words) {
			return ['', ''];
		}
		const ruler = document.body.appendChild(el('div', { class: 'measure' }));
		Object.assign(ruler.style, { width: `${width}pt`, font: '11pt/1.4 sans-serif' });
		const maxHeight = height / 0.75;
		const fits = (length: number) => {
			ruler.textContent = words.slice(0, length);
			return ruler.offsetHeight <= maxHeight;
		};
		let low = 1;
		let high = words.length;
		if (fits(high)) {
			ruler.remove();
			return [words, ''];
		}
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if (fits(middle)) {
				low = middle;
			} else {
				high = middle - 1;
			}
		}
		ruler.remove();
		const gap = Math.max(words.lastIndexOf('\n', low), low > 200 ? words.lastIndexOf(' ', low) : 0);
		const length = gap > low * 0.6 ? gap + 1 : low;
		return [words.slice(0, length), words.slice(length)];
	}

	/** The slide that is open as a PNG, at least 1920 dots wide. */
	async png(): Promise<void> {
		const { view: view } = this;
		if (!view.scene) {
			return;
		}
		try {
			await view.flush();
			const { w, h } = view.overview;
			const { e: element } = await this.leaf(view.slideId);
			const scale = Math.max(1, 1920 / w);
			const styleElement = document.createElementNS('http://www.w3.org/1999/xhtml', 'style');
			const holder = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
			styleElement.textContent = `*{box-sizing:border-box}${CSS}`;
			holder.append(styleElement, element);
			this.data.clear();
			const svgText = `<svg xmlns="http://www.w3.org/2000/svg" width="${w * scale}" height="${h * scale}" viewBox="0 0 ${w} ${h}"><foreignObject width="${w}" height="${h}">${new XMLSerializer().serializeToString(holder)}</foreignObject></svg>`;
			const image = new Image();
			image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
			await image.decode();
			const canvas = el('canvas', { width: Math.round(w * scale), height: Math.round(h * scale) });
			canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
			const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
			if (png) {
				await call('saveBytes', {
					name: `${view.name.replace(/\.\w+$/, '')} ${view.indexOf() + 1}.png`,
					bytes: new Uint8Array(await png.arrayBuffer()),
				});
			}
		} catch (error) {
			reportProblem(error);
		}
	}
}
