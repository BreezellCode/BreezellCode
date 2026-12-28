import { join } from 'node:path';

/** pdf.js for reading text lies in a file of its own beside the worker: it is loaded only when somebody asks for text. */
export const library = (): typeof import('./library') => require(join(__dirname, 'pdf-text.js')) as typeof import('./library');
/** Where pdf.js finds what it reads besides the PDF. */
export const places = (data: string): object => ({
	cMapUrl: `${data}/cmaps/`,
	standardFontDataUrl: `${data}/standard_fonts/`,
	wasmUrl: `${data}/wasm/`,
	iccUrl: `${data}/iccs/`,
});
