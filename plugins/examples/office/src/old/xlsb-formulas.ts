import { Area, areaName } from '../engine/formula';
import type { XlsbBook } from './xlsb-book';
import { FormulaCode, RECORD, RecordReader } from './xlsb-records';
import { isWithin } from './xls-values';
import type { SheetOut, Value } from './xlsx-out';

interface FormulaCell extends FormulaCode {
	r: number;
	c: number;
	look: number;
	/** What it came to last. */ value: Value | undefined;
}
/** A formula that several cells have. */
interface SharedFormula extends FormulaCode {
	on: Area;
	/** It fills its cells as one. */ isArray: boolean;
}
/** The only token of a cell whose formula stands elsewhere; the row of that place follows it. */
const SHARED = 1;

/** The cells of a sheet with formulas. They are written last, as many of them share one that comes after them. */
export class XlsbFormulas {
	private readonly cells: FormulaCell[] = [];
	private readonly shared: SharedFormula[] = [];
	constructor(
		private readonly book: XlsbBook,
		private readonly sheet: SheetOut,
	) {}
	add(cell: FormulaCell): void {
		this.cells.push(cell);
	}
	/** `id`: whether the formula is an array or one that is only written once. */
	addShared(id: number, reader: RecordReader): void {
		const isArray = id === RECORD.arrayFormula;
		const on = reader.area();
		if (isArray) {
			reader.skip(1);
		}
		this.shared.push({ on, isArray, ...reader.formula() });
	}

	write(): void {
		for (const cell of this.cells) {
			if (cell.code[0] === SHARED && cell.code.length >= 5) {
				this.writeShared(cell, this.sharedFor(cell));
			} else {
				this.writeCell(cell, this.book.references.formula(cell, cell));
			}
		}
	}
	private sharedFor(cell: FormulaCell): SharedFormula | undefined {
		const row = cell.code.readUInt32LE(1);
		const col = cell.more.length >= 4 ? cell.more.readUInt32LE(0) : cell.c;
		return this.shared.find(({ on }) => on.r1 === row && on.c1 === col) ?? this.shared.find(candidate => isWithin(candidate.on, cell));
	}
	private writeShared(cell: FormulaCell, shared: SharedFormula | undefined): void {
		if (shared?.isArray && (cell.r !== shared.on.r1 || cell.c !== shared.on.c1)) {
			// the first cell of an array has the formula for all of them
			this.sheet.put(cell.r, cell.c, cell.look, cell.value);
			return;
		}
		this.writeCell(cell, shared && this.book.references.formula(shared, cell), shared?.isArray ? shared.on : undefined);
	}
	private writeCell(cell: FormulaCell, formula: string | undefined, array?: Area): void {
		if (formula === undefined) {
			this.book.file.out.lost.add('formulas');
		}
		const area = array && formula !== undefined ? areaName(array) : undefined;
		this.sheet.put(cell.r, cell.c, cell.look, cell.value, formula, area);
	}
}
