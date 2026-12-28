import type { Package } from '../core/zip';
import { BinaryRecord, records } from './xlsb-records';
import { XlsxOut } from './xlsx-out';

/** The package of a binary workbook, and what it becomes. */
export class XlsbFile {
	readonly out = new XlsxOut();
	/** The part with the workbook. */
	readonly main: string;
	constructor(readonly pkg: Package) {
		this.main = pkg.mainPart();
	}
	/** The part that the workbook has for something. */
	part(type: string): string | undefined {
		for (const relation of this.pkg.relations(this.main).values()) {
			if (relation.type === type && !relation.external && this.pkg.has(relation.target)) {
				return relation.target;
			}
		}
		return undefined;
	}
	*records(part: string | undefined): Generator<BinaryRecord> {
		if (part) {
			yield* records(this.pkg.read(part));
		}
	}
}
