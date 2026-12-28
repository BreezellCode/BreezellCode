import * as reading from '../pdf/library';
import { pdfPlaces } from './pdf-places';

/** pdf.js for reading text is part of the worker here. */
export const library = (): typeof reading => reading;
export const places = (): object => pdfPlaces();
