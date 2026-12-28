/*
 * One script for both threads that PDFs have on a phone, as pdf.js is most of either: that which draws
 * pages is pdf.js alone (it begins by itself; the app calls the thread `pages`), the other is the
 * plugin's own, as on a computer.
 */
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';

if (self.name !== 'pages') {
	void import('../worker/pdf');
}
