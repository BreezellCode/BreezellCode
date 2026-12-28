import { Problem } from '../core/problem';
import type { XlsbFile } from './xlsb-file';
import { BinaryRecord, RECORD } from './xlsb-records';
import { XlsbReferences } from './xlsb-references';
import { XlsbStyles } from './xlsb-styles';

/** A binary workbook without its sheets: what they all use. */
export class XlsbBook {
	readonly styles: XlsbStyles;
	readonly references: XlsbReferences;
	/** The new numbers of the texts that cells name by number. */
	readonly sharedTexts: number[] = [];
	constructor(readonly file: XlsbFile) {
		this.styles = new XlsbStyles(file);
		this.references = new XlsbReferences(file);
	}
	read(): void {
		const { file, references } = this;
		const { out, pkg } = file;
		if (file.part('vbaProject')) {
			out.lost.add('macros');
		}
		for (const record of file.records(file.main)) {
			out.safe(() => this.readRecord(record));
		}
		if (!out.sheets.length) {
			throw new Problem('damaged');
		}
		this.styles.read();
		for (const { id, reader } of file.records(file.part('sharedStrings'))) {
			if (id === RECORD.sharedText) {
				this.sharedTexts.push(this.richText(reader.rich()));
			}
		}
		// the number counts all sheets, those that do not come along too
		const activeSheet = references.bound[out.active]?.out;
		out.active = activeSheet ? activeSheet.index : 0;
		for (const { part, out: sheet } of references.bound) {
			if (!part || !sheet) {
				continue;
			}
			for (const relation of pkg.relations(part).values()) {
				if (relation.type === 'table' && pkg.has(relation.target)) {
					references.tables.add(relation.target, sheet);
				}
			}
		}
		references.writeNames();
	}
	private readRecord(record: BinaryRecord): void {
		if (this.references.read(record)) {
			return;
		}
		const { out } = this.file;
		const { id, reader } = record;
		switch (id) {
			case RECORD.workbookOptions:
				out.date1904 = !!(reader.u32() & 1);
				break;
			case RECORD.window:
				reader.skip(24);
				out.active = reader.u32();
				break;
			case RECORD.workbookProtection:
				out.isStructureLocked = !!(reader.u8() & 1) || (reader.bytes.length > 4 && !!(reader.bytes[4] & 1));
				break;
		}
	}
	/** Puts a text into the list of the new file. */
	richText({ text, runs }: { text: string; runs: { at: number; font: number }[] }): number {
		return this.file.out.richTextIndex(text, runs, index => this.styles.font(index));
	}
}
