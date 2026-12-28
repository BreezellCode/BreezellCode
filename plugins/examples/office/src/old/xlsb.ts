import { Package } from '../core/zip';
import { XlsbBook } from './xlsb-book';
import { XlsbFile } from './xlsb-file';
import { XlsbSheetReader } from './xlsb-sheet';

/** Excel's binary workbooks ([MS-XLSB]) as xlsx: the same package, but the sheets are written as records. Charts and pictures are xml there too and come along as they are. */
export function fromXlsb(bytes: Buffer, lost = new Set<string>()): Buffer {
	const file = new XlsbFile(new Package(bytes));
	const book = new XlsbBook(file);
	book.read();
	for (const { part, out: sheet } of book.references.bound) {
		if (part && sheet) {
			new XlsbSheetReader(book, sheet, part).read();
		}
	}
	const done = file.out.build();
	file.out.lost.forEach(what => lost.add(what));
	return done;
}
export const isXlsb = (pkg: Package): boolean => pkg.names.some(name => /^xl\/workbook\.bin$/i.test(name));
