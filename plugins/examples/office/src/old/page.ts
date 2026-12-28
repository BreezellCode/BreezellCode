import { CsvFile, decode, detect } from '../engine/csv';
import { XlsxFile } from '../engine/xlsx-write';
import { readExcelXml } from './excel-xml';
import { readHtmlTables } from './html-tables';
import { XlsxOut } from './xlsx-out';

/** What calls itself .xls and is none: web systems give out tables as a page (html), as Excel's xml of 2003, or as plain text with tabs. */
export const startOf = (bytes: Buffer): string => {
	const start = bytes.subarray(0, 4096);
	return bytes[0] === 0xff && bytes[1] === 0xfe ? start.subarray(2).toString('utf16le') : start.toString('latin1');
};
const isExcelXml = (start: string): boolean =>
	/<(?:\w+:)?Workbook[\s>]/.test(start) && start.includes('urn:schemas-microsoft-com:office:spreadsheet');
export const isHtml = (start: string): boolean => !isExcelXml(start) && /<(?:html|table|!doctype html|meta|head|style)\b/i.test(start);
export const isPage = (bytes: Buffer): boolean => {
	const start = startOf(bytes);
	return isExcelXml(start) || isHtml(start) || (bytes.length > 0 && !/[\0-\x08\x0e-\x1f]/.test(start));
};
export function fromPage(bytes: Buffer): Buffer {
	const start = startOf(bytes);
	const isWebPage = isHtml(start);
	if (!isWebPage && !isExcelXml(start)) {
		return XlsxFile.from(CsvFile.open(bytes, 'Sheet1.csv').book).save();
	}
	const declaredCharset = /(?:encoding|charset)\s*=\s*["']?([\w-]+)/i.exec(start)?.[1];
	const text = decodePage(bytes, declaredCharset);
	const workbook = new XlsxOut();
	(isWebPage ? readHtmlTables : readExcelXml)(text, workbook);
	if (!workbook.sheets.length) {
		workbook.addSheet('Sheet1');
	}
	return workbook.build();
}
/** By what its bytes are, and by what the page says only when they do not tell. */
export function decodePage(bytes: Buffer, declaredCharset: string | undefined): string {
	const encoding = detect(bytes);
	if (!encoding.startsWith('utf') && declaredCharset && !/^utf-?8$/i.test(declaredCharset)) {
		try {
			return new TextDecoder(declaredCharset).decode(bytes);
		} catch {
			/* not known */
		}
	}
	return decode(bytes, encoding);
}
