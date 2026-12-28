import { Cfb, isCfb } from '../core/cfb';
import { Package } from '../core/zip';
import { fromOds, isOds } from './ods';
import { fromPage, isPage } from './page';
import { fromXls, isXls } from './xls';
import { fromXlsb, isXlsb } from './xlsb';

/** A workbook in any format this knows as xlsx, told by what is in it and not by its name; what it does not know stays as it is. `left`: what does not come along (macros, charts, pictures, drawings, pivots, formulas, rules, checks, notes, details). */
export function asXlsx(bytes: Buffer, left: Set<string>): Buffer {
	if (isCfb(bytes)) {
		const container = new Cfb(bytes);
		return isXls(container) ? fromXls(bytes, left) : bytes;
	}
	if (bytes.length > 4 && bytes.readUInt32LE(0) === 0x04034b50) {
		const pkg = new Package(bytes);
		return isOds(pkg) ? fromOds(bytes, left) : isXlsb(pkg) ? fromXlsb(bytes, left) : bytes;
	}
	return isPage(bytes) ? fromPage(bytes) : bytes;
}
