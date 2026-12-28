import { GlobalWorkerOptions, PDFWorker, VerbosityLevel } from 'pdfjs-dist';

/** Where pdf.js runs, and where it finds what it reads besides the PDF. */

const base = document.body.dataset.pdf ?? '';
/** pdf.js reads and draws in threads of its own, so the page stays free. A webview may start a thread only from a blob. */
export async function startWorker(): Promise<PDFWorker> {
	const blobUrl = async (name: string) =>
		URL.createObjectURL(new Blob([await (await fetch(`${base}/${name}.mjs`)).arrayBuffer()], { type: 'text/javascript' }));
	[GlobalWorkerOptions.workerSrc, GlobalWorkerOptions.rendererSrc] = await Promise.all([blobUrl('worker'), blobUrl('renderer')]);
	return PDFWorker.create({ verbosity: VerbosityLevel.ERRORS });
}
export const places = (): object => ({
	cMapUrl: `${base}/cmaps/`,
	standardFontDataUrl: `${base}/standard_fonts/`,
	wasmUrl: `${base}/wasm/`,
	iccUrl: `${base}/iccs/`,
	useWorkerFetch: false,
});
/** Whether it can draw in a thread, too. */
export const DRAWS_IN_THREAD = true;
