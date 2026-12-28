import type { Page } from './document';
import css from './document.css';
import { inline, kindOf } from './inline';
import { call, pdfOf, print, PrintJob } from './kit';
import type { Pages } from './pages';
import { copyPages } from './pages-copy';

/** A leaf keeps its size, or the printer would cut and move what reaches over its edge. */
const PRINT_CSS = `*{box-sizing:border-box}body{font:13px/1.4 sans-serif}${css}.paper{--paper:#fff;--ink:#000;--faint:#c8c8c8;isolation:isolate}.leaf{position:absolute;inset:0;overflow:hidden;contain:size layout}.sheet{box-shadow:none}.over-sheet .header,.over-sheet .footer{opacity:1}.paper .pic{background:none}`;
const nextFrame = (): Promise<void> => new Promise(done => requestAnimationFrame(() => done()));

/**
 * The pages as something to print: the same as on the screen. A few at a time are copied, so the window goes on living,
 * and every picture is in it once, however many pages show it. `fill` draws what a copy has only a frame for.
 */
async function toPaper(
	view: Pages,
	title: string,
	fill: (box: HTMLElement) => Promise<void>,
	bytes: (part: string, key: string) => Promise<Uint8Array | undefined>,
): Promise<PrintJob> {
	while (!view.isReady) {
		await nextFrame();
	}
	const { laid } = view;
	const sheets: PrintJob['pages'] = [];
	const pictures = new Map<string, { no: number; wide: number }>();
	for (let first = 0; first < view.pageCount; first += 40) {
		if (view.laid !== laid) {
			return toPaper(view, title, fill, bytes);
		}
		for (const [index, copy] of copyPages(view, first, Math.min(first + 39, view.pageCount - 1)).entries()) {
			await fill(copy);
			for (const holder of copy.querySelectorAll<HTMLElement>('.pic')) {
				const img = holder.querySelector('img');
				const { part = '', key = '' } = holder.dataset;
				const id = `${part}|${key}`;
				if (!img) {
					holder.replaceChildren();
					continue;
				}
				let picture = pictures.get(id);
				if (!picture) {
					pictures.set(id, (picture = { no: pictures.size, wide: 0 }));
				}
				picture.wide = Math.max(picture.wide, (parseFloat(holder.style.width) * (parseFloat(img.style.width) || 100)) / 100);
				img.removeAttribute('src');
				img.className = `i${picture.no}`;
			}
			const { w: width, h: height } = view.sheetOf(first + index);
			sheets.push({
				width: width * 0.75,
				height: height * 0.75,
				html: copy.outerHTML.replace(/ (?:contenteditable|draggable)="\w+"/g, ''),
			});
		}
		await nextFrame();
	}
	let pictureCss = PRINT_CSS;
	for (const [id, { no, wide: width }] of pictures) {
		const [part, key] = id.split('|');
		const content = await bytes(part, key);
		const type = content && (/\.svg$/i.test(part) ? 'image/svg+xml' : kindOf(content));
		if (content && type) {
			try {
				pictureCss += `.i${no}{content:url(${await inline(new Blob([new Uint8Array(content)], { type }), width)})}`;
			} catch {
				/* a damaged picture stays white, as on the screen */
			}
		}
	}
	return { title, css: pictureCss, pages: sheets };
}

/** Prints the pages, or saves them as a PDF. A view without pages, or in other colours, is white paper meanwhile. */
export async function printPages(page: Page, asPdf: boolean): Promise<void> {
	if (document.body.inert) {
		return;
	}
	const { isFlowing: flow, isDark: dark, paper, viewport } = page;
	const topBefore = viewport.top();
	const needsPaper = flow || dark;
	const showAs = (isFlowing: boolean, isDark: boolean) => {
		page.showAs(isFlowing, isDark);
		viewport.size();
	};
	document.body.inert = true;
	document.body.classList.add('busy');
	try {
		await page.sync.flush();
		if (needsPaper) {
			paper.style.visibility = 'hidden';
			showAs(false, false);
		}
		const title = page.name.replace(/\.\w+$/, '');
		const job = await toPaper(
			page.pages!,
			title,
			box => page.graphs.fillFrames(box),
			(part, key) => page.bytes(part, key),
		);
		if (asPdf) {
			await call('saveBytes', {
				name: `${title}.pdf`,
				bytes: await pdfOf(job),
			});
		} else {
			await print(job);
		}
	} finally {
		if (needsPaper) {
			showAs(flow, dark);
			viewport.scrollTo(topBefore);
			paper.style.visibility = '';
		}
		document.body.inert = false;
		document.body.classList.remove('busy');
		page.view.focus();
	}
}
