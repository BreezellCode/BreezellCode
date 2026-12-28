import type { Area } from '../engine/formula';
import { topOf } from '../engine/marks';
import type { XlsbBook } from './xlsb-book';
import { BinaryRecord, RECORD, RecordReader } from './xlsb-records';
import { addRule } from './xls-looks';
import type { SheetOut } from './xlsx-out';

/** The kinds of rules that come along: a comparison, and a formula that says yes or no. */
const RULE = { comparison: 1, formula: 2 };

/** What a sheet makes depend on the values of its cells: what may be put in, and looks with conditions. */
export class XlsbConditions {
	/** The cells that the rules being read are for. */
	private ruleAreas: Area[] = [];
	constructor(
		private readonly book: XlsbBook,
		private readonly sheet: SheetOut,
	) {}

	/** Whether the record is about checks or rules. */
	read({ id, reader }: BinaryRecord): boolean {
		switch (id) {
			case RECORD.check:
				this.addCheck(reader);
				return true;
			case RECORD.conditions:
				reader.skip(8);
				this.ruleAreas = reader.areas();
				return true;
			case RECORD.condition:
				if (this.ruleAreas.length) {
					this.addRule(reader, this.ruleAreas);
				}
				return true;
			default:
				return false;
		}
	}
	/** What may be put into cells. */
	private addCheck(reader: RecordReader): void {
		const { references, file } = this.book;
		const flags = reader.u32();
		const areas = reader.areas();
		const [stopTitle, stopText, title, text] = [reader.text(), reader.text(), reader.text(), reader.text()];
		const first = reader.formula();
		const second = reader.formula();
		file.out.addCheck(
			this.sheet,
			flags,
			[title, stopTitle, text, stopText],
			areas,
			(isSecond, cell) => {
				const formula = isSecond ? second : first;
				return formula.code.length ? references.formula(formula, cell) : undefined;
			},
			!!first.code.length,
		);
	}
	/** A look that depends on a condition. */
	private addRule(reader: RecordReader, areas: Area[]): void {
		const { references, styles, file } = this.book;
		const kind = reader.u32();
		reader.skip(4);
		const look = styles.ruleLook(reader.u32());
		reader.skip(4);
		const operator = reader.u32();
		reader.skip(10);
		const formulaLengths = [reader.u32(), reader.u32(), reader.u32()];
		// a text that only newer kinds of rules use
		reader.text();
		const cell = topOf(areas);
		const formulas = formulaLengths.filter(length => length).map(() => references.formula(reader.formula(), cell));
		const isKnown = kind === RULE.comparison || kind === RULE.formula;
		if (!isKnown || !look || !formulas.length || formulas.some(formula => formula === undefined)) {
			file.out.lost.add('rules');
			return;
		}
		addRule(this.sheet, areas, kind === RULE.comparison ? operator : undefined, formulas as string[], look);
	}
}
