// pdf.js for the worker, in a file of its own that is loaded only when somebody asks for text.
import { loud } from './quiet';
import * as worker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
(globalThis as Record<string, unknown>).pdfjsWorker = worker;
loud();
export { getDocument };
