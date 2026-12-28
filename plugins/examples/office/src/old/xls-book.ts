import { decoder, Reader, BiffRecord, records } from './biff';
import { RECORD, u16At, XlsContext } from './xls-context';
import { storedPictures } from './xls-drawing';
import { XlsReferences } from './xls-references';
import { XlsStyles } from './xls-styles';
import type { XlsxOut } from './xlsx-out';

/** An old workbook without its sheets: what they all use, which is told at the start of the file. */
export class XlsBook {
	readonly context: XlsContext;
	readonly styles: XlsStyles;
	readonly references: XlsReferences;
	/** The new numbers of the texts that cells name by number. */
	readonly sharedTexts: number[] = [];
	pictures: ReturnType<typeof storedPictures> = [];
	/** Excel itself worked out the formulas last; other programs leave empty texts for results they do not know. */
	wasCalculated = false;
	constructor(
		readonly bytes: Buffer,
		kind: 5 | 8,
		readonly out: XlsxOut,
	) {
		this.context = new XlsContext(kind, out);
		this.styles = new XlsStyles(this.context);
		this.references = new XlsReferences(this.context);
	}
	read(): void {
		const pictureParts: Buffer[] = [];
		let depth = 0;
		for (const record of records(this.bytes)) {
			if (record.id === RECORD.begin) {
				depth++;
			} else if (record.id === RECORD.end) {
				if (!--depth) {
					break;
				}
			} else if (record.id === RECORD.pictures) {
				pictureParts.push(record.data, ...(record.more ?? []));
			} else {
				this.out.safe(() => this.readRecord(record));
			}
		}
		this.pictures = storedPictures(Buffer.concat(pictureParts));
		this.styles.finish();
	}
	private readRecord(record: BiffRecord): void {
		if (this.styles.read(record) || this.references.read(record)) {
			return;
		}
		const { data: bytes } = record;
		switch (record.id) {
			case RECORD.codePage:
				this.context.decode = decoder(u16At(bytes, 0));
				return;
			case RECORD.date1904:
				this.out.date1904 = u16At(bytes, 0) === 1;
				return;
			case RECORD.protection:
				this.out.isStructureLocked = u16At(bytes, 0) === 1;
				return;
			case RECORD.window:
				this.out.active = u16At(bytes, 10);
				return;
			case RECORD.calculated:
				this.wasCalculated = true;
				return;
			case RECORD.sharedTexts: {
				const reader = new Reader(record, 8);
				const count = bytes.readUInt32LE(4);
				for (let i = 0; i < count && !reader.done; i++) {
					const { s: text, runs } = reader.rich(reader.u16());
					this.sharedTexts.push(this.richText(text, runs));
				}
				return;
			}
		}
	}
	/** Puts a text into the list of the new file; `runs`: from which letter on which font holds. */
	richText(text: string, runs: { at: number; font: number }[]): number {
		return this.out.richTextIndex(text, runs, index => this.styles.font(index));
	}
}
