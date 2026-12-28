import { Cfb } from '../core/cfb';
import { Problem } from '../core/problem';
import { opened, BiffRecord, records, streamOf } from './biff';
import { XlsBook } from './xls-book';
import { RECORD } from './xls-context';
import { XlsSheetReader } from './xls-sheet';
import { XlsxOut } from './xlsx-out';

/** The first record of versions before Excel 95. */
const OLDER_BEGINNINGS = [0x9, 0x209, 0x409];
/** What a sheet is, by its number in the list. */
const SHEET_TYPE = { cells: 0, macros: 1, chart: 2, module: 6 };

/** Excel's old files, of 97 to 2003 and of 95 ([MS-XLS]), as xlsx. `lost`: what does not come along. */
export function fromXls(bytes: Buffer, lost = new Set<string>()): Buffer {
	try {
		return convert(new Cfb(bytes), lost);
	} catch (error) {
		throw error instanceof Problem ? error : new Problem('damaged');
	}
}
function convert(container: Cfb, lost: Set<string>): Buffer {
	const streamName = streamOf(container);
	if (!streamName) {
		throw new Problem('damaged');
	}
	const stream = opened(container.read(streamName));
	const out = new XlsxOut();
	if (container.names.some(name => /^_VBA_PROJECT_CUR\//i.test(name))) {
		out.lost.add('macros');
	}
	const book = new XlsBook(stream, kindOf(stream), out);
	book.read();
	showSheets(book);
	book.references.writeNames();
	book.references.bound.forEach((entry, index) => {
		if (entry.out) {
			new XlsSheetReader(book, entry.out, index + 1).read(entry.at);
		}
	});
	const done = out.build();
	out.lost.forEach(what => lost.add(what));
	return done;
}
/** Whether the container holds such a file. */
export const isXls = (container: Cfb): boolean => !!streamOf(container);

function kindOf(stream: Buffer): 5 | 8 {
	const first = records(stream).next().value as BiffRecord | undefined;
	if (!first || first.id !== RECORD.begin) {
		throw new Problem(first && OLDER_BEGINNINGS.includes(first.id) ? 'oldOrLocked' : 'damaged');
	}
	return first.data.readUInt16LE(0) >= 0x600 ? 8 : 5;
}
/** Hides what was hidden, but never all of it, and lets the active sheet be one that is seen. */
function showSheets({ out, references }: XlsBook): void {
	for (const { type, hidden, out: sheet } of references.bound) {
		if (sheet) {
			sheet.state = [, 'hidden', 'veryHidden'][hidden];
		} else if (type === SHEET_TYPE.macros || type === SHEET_TYPE.module) {
			out.lost.add('macros');
		}
	}
	if (!out.sheets.length) {
		throw new Problem('damaged');
	}
	if (out.sheets.every(sheet => sheet.state)) {
		out.sheets[0].state = undefined;
	}
	if (out.sheets[out.active]?.state) {
		out.active = out.sheets.findIndex(sheet => !sheet.state);
	}
}
