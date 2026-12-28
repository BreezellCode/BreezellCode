import { Area, areaName } from '../engine/formula';
import { Reader, BiffRecord } from './biff';
import { ERROR_TEXTS } from './tokens';
import type { XlsBook } from './xls-book';
import { RECORD, u16At } from './xls-context';
import { isWithin } from './xls-values';
import type { SheetOut, Value } from './xlsx-out';

interface FormulaCell {
	r: number;
	c: number;
	look: number;
	/** What it came to last. */ value: Value | undefined;
	/** The value has to be worked out anew. */ isStale: boolean;
	code: Buffer;
	more: Buffer;
}
/** A formula that several cells have. `array`: the cells it fills as one. */
interface SharedFormula {
	code: Buffer;
	more: Buffer;
	on: Area;
	array?: Area;
}

/** The cells of a sheet with formulas. They are written last, as many of them share one that comes after them. */
export class XlsFormulas {
	private readonly cells: FormulaCell[] = [];
	private readonly shared = new Map<string, SharedFormula>();
	constructor(
		private readonly book: XlsBook,
		private readonly sheet: SheetOut,
	) {}

	/** Whether the record is about formulas. */
	read(record: BiffRecord): boolean {
		switch (record.id) {
			case RECORD.formula:
			case RECORD.formula3:
			case RECORD.formula4:
				this.readCell(record.data);
				return true;
			case RECORD.formulaText:
				this.readText(record);
				return true;
			case RECORD.sharedFormula:
			case RECORD.arrayFormula:
				this.readShared(record.data, record.id === RECORD.arrayFormula);
				return true;
			default:
				return false;
		}
	}
	private readCell(bytes: Buffer): void {
		const codeLength = u16At(bytes, 20);
		this.cells.push({
			r: u16At(bytes, 0),
			c: u16At(bytes, 2),
			look: u16At(bytes, 4),
			isStale: !!(u16At(bytes, 14) & 1),
			value: this.valueIn(bytes),
			code: bytes.subarray(22, 22 + codeLength),
			more: bytes.subarray(22 + codeLength),
		});
	}
	private valueIn(bytes: Buffer): Value | undefined {
		if (u16At(bytes, 12) !== 0xffff) {
			return bytes.readDoubleLE(6);
		}
		switch (bytes[6]) {
			case 1:
				return !!bytes[8];
			case 2:
				return { err: ERROR_TEXTS[bytes[8]] ?? '#N/A' };
			default:
				return this.book.wasCalculated ? '' : undefined;
		}
	}
	/** The text that the last formula came to. */
	private readText(record: BiffRecord): void {
		const { data: bytes } = record;
		const cell = this.cells[this.cells.length - 1];
		const length = u16At(bytes, 0);
		if (cell) {
			cell.value =
				this.book.context.kind === 5
					? this.book.context.decode(bytes.subarray(2, 2 + length))
					: length
						? new Reader(record, 2).letters(length)
						: '';
		}
	}
	private readShared(bytes: Buffer, isArray: boolean): void {
		const lengthAt = isArray ? 12 : 8;
		const codeLength = u16At(bytes, lengthAt);
		const area = { r1: u16At(bytes, 0), r2: u16At(bytes, 2), c1: bytes[4], c2: bytes[5] };
		this.shared.set(`${area.r1},${area.c1}`, {
			code: bytes.subarray(lengthAt + 2, lengthAt + 2 + codeLength),
			more: bytes.subarray(lengthAt + 2 + codeLength),
			on: area,
			array: isArray ? area : undefined,
		});
	}

	write(): void {
		for (const cell of this.cells) {
			// a single token in front of a place: the formula stands with the cell at that place
			const isShared = cell.code[0] === 1 && cell.code.length >= 5;
			if (isShared) {
				this.writeShared(cell, this.sharedFor(cell));
			} else {
				this.writeCell(cell, this.book.references.formula(cell.code, cell, cell.more));
			}
		}
	}
	private sharedFor(cell: FormulaCell): SharedFormula | undefined {
		return (
			this.shared.get(`${u16At(cell.code, 1)},${u16At(cell.code, 3)}`) ??
			[...this.shared.values()].find(candidate => isWithin(candidate.on, cell))
		);
	}
	private writeShared(cell: FormulaCell, shared: SharedFormula | undefined): void {
		if (shared?.array && (cell.r !== shared.array.r1 || cell.c !== shared.array.c1)) {
			// the first cell of an array has the formula for all of them
			this.sheet.put(cell.r, cell.c, this.book.styles.look(cell.look), cell.value);
			return;
		}
		const formula = shared && this.book.references.formula(shared.code, cell, shared.more);
		this.writeCell(cell, formula, shared?.array);
	}
	private writeCell(cell: FormulaCell, formula: string | undefined, array?: Area): void {
		if (formula === undefined) {
			this.book.out.lost.add('formulas');
			this.sheet.put(cell.r, cell.c, this.book.styles.look(cell.look), cell.value);
			return;
		}
		const value = cell.isStale ? undefined : cell.value;
		this.sheet.put(cell.r, cell.c, this.book.styles.look(cell.look), value, formula, array && areaName(array));
	}
}
