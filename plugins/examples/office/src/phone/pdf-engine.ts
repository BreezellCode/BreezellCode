import { PDFWorker, VerbosityLevel } from 'pdfjs-dist';
import { pdfPlaces } from './pdf-places';

/** As src/view/pdf-engine.ts: the thread is one that the app starts. */

export const startWorker = async (): Promise<PDFWorker> =>
	PDFWorker.create({ port: window.officeApp.worker('pages') as never, verbosity: VerbosityLevel.ERRORS });
export const places = (): object => pdfPlaces();
/** It would need a second copy of the file, for which a phone has no room. */
export const DRAWS_IN_THREAD = false;
