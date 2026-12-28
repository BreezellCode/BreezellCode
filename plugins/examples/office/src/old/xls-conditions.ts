import { Area, areaName, parseArea } from '../engine/formula';
import { topOf } from '../engine/marks';
import { Reader, BiffRecord } from './biff';
import { ERROR_TEXTS } from './tokens';
import type { XlsBook } from './xls-book';
import { RECORD, u16At } from './xls-context';
import { addRule, isBold, RuleLook, ruleFillOf, ruleSideOf } from './xls-looks';
import { unpackedNumber } from './xls-values';
import type { SheetOut } from './xlsx-out';

/** Which parts a look that depends on a condition has. */
const LOOK_PART = { format: 0x02000000, font: 0x04000000, alignment: 0x08000000, border: 0x10000000, fill: 0x20000000 };
const FILTER_OPERATORS = [, 'lessThan', 'equal', 'lessThanOrEqual', 'greaterThan', 'notEqual', 'greaterThanOrEqual'];

/** What a sheet makes depend on the values of its cells: what may be put in, looks with conditions, and the filter. */
export class XlsConditions {
	/** The cells that the rules being read are for. */
	private ruleAreas: Area[] = [];
	private isFiltered = false;
	private readonly filterTests: { c: number; test: object }[] = [];
	constructor(
		private readonly book: XlsBook,
		private readonly sheet: SheetOut,
	) {}

	/** Whether the record is about checks, rules or the filter. */
	read(record: BiffRecord): boolean {
		const { data: bytes } = record;
		switch (record.id) {
			case RECORD.check:
				this.addCheck(record);
				return true;
			case RECORD.conditions:
				this.ruleAreas = this.book.context.areasAt(bytes, 12);
				return true;
			case RECORD.condition:
				if (this.ruleAreas.length) {
					this.addRule(bytes, this.ruleAreas);
				}
				return true;
			case RECORD.newerCondition:
				this.book.out.lost.add('rules');
				return true;
			case RECORD.filters:
				this.isFiltered = true;
				return true;
			case RECORD.filter: {
				const test = this.filterTest(record);
				if (test) {
					this.filterTests.push({ c: u16At(bytes, 0), test });
				}
				return true;
			}
			default:
				return false;
		}
	}

	/** What may be put into cells. */
	private addCheck(record: BiffRecord): void {
		const { context, references, out } = this.book;
		const reader = new Reader(record);
		const flags = reader.u32();
		const readText = () => {
			const text = reader.letters(reader.u16());
			return text === '\0' ? '' : text;
		};
		const texts = [readText(), readText(), readText(), readText()];
		const readCode = () => {
			const length = reader.u16();
			reader.skip(2);
			return length ? reader.bytes(length) : undefined;
		};
		const firstCode = readCode();
		const secondCode = readCode();
		const areaCount = reader.u16();
		out.addCheck(
			this.sheet,
			flags,
			texts,
			context.areasAt(Buffer.concat([Buffer.from([areaCount & 255, areaCount >> 8]), reader.bytes(areaCount * 8)]), 0),
			(isSecond, cell) => {
				const code = isSecond ? secondCode : firstCode;
				return code && references.formula(code, cell);
			},
			!!firstCode,
		);
	}

	/** A look that depends on a condition. */
	private addRule(bytes: Buffer, areas: Area[]): void {
		const { references, out } = this.book;
		const firstLength = u16At(bytes, 2);
		const secondLength = u16At(bytes, 4);
		const codeAt = bytes.length - firstLength - secondLength;
		const cell = topOf(areas);
		const formulas = [
			references.formula(bytes.subarray(codeAt, codeAt + firstLength), cell),
			...(secondLength ? [references.formula(bytes.subarray(codeAt + firstLength), cell)] : []),
		];
		if (formulas.some(formula => formula === undefined)) {
			out.lost.add('rules');
			return;
		}
		const look = this.ruleLook(bytes);
		const changes = Object.fromEntries(Object.entries(look).filter(([, value]) => value));
		addRule(this.sheet, areas, bytes[0] === 1 ? bytes[1] : undefined, formulas as string[], changes);
	}
	private ruleLook(bytes: Buffer): RuleLook {
		const parts = bytes.readUInt32LE(6);
		const look: RuleLook = {};
		let offset = 12;
		if (parts & LOOK_PART.format) {
			offset += bytes[10] & 1 ? u16At(bytes, offset) : 2;
		}
		if (parts & LOOK_PART.font) {
			Object.assign(look, this.ruleFont(bytes, offset + 64));
			offset += 118;
		}
		if (parts & LOOK_PART.alignment) {
			offset += 8;
		}
		if (parts & LOOK_PART.border) {
			Object.assign(look, this.ruleBorder(bytes, offset));
			offset += 8;
		}
		if (parts & LOOK_PART.fill) {
			look.fill = this.ruleFill(bytes, offset);
		}
		return look;
	}
	private colorOf(index: number): string | undefined {
		const rgb = this.book.styles.rgbOf(index);
		return rgb && `#${rgb}`;
	}
	private ruleFont(bytes: Buffer, offset: number): RuleLook {
		const look: RuleLook = {};
		const style = bytes.readUInt32LE(offset + 4);
		const weight = u16At(bytes, offset + 8);
		const color = bytes.readUInt32LE(offset + 16);
		const unchanged = bytes.readUInt32LE(offset + 24);
		if (!(unchanged & 2)) {
			look.bold = isBold(weight);
			look.italic = !!(style & 2);
		}
		if (!(unchanged & 128)) {
			look.strike = !!(style & 128);
		}
		if (!bytes.readUInt32LE(offset + 32) && bytes[offset + 12]) {
			look.underline = true;
		}
		if (color < 64) {
			look.color = this.colorOf(color);
		}
		return look;
	}
	private ruleBorder(bytes: Buffer, offset: number): RuleLook {
		const sideBits = bytes.readUInt32LE(offset);
		const topBits = bytes.readUInt32LE(offset + 4);
		const sideOf = (style: number, colorIndex: number) => ruleSideOf(style, this.colorOf(colorIndex));
		return {
			left: sideOf(sideBits & 15, (sideBits >>> 16) & 127),
			right: sideOf((sideBits >> 4) & 15, (sideBits >>> 23) & 127),
			top: sideOf((sideBits >> 8) & 15, topBits & 127),
			bottom: sideOf((sideBits >> 12) & 15, (topBits >> 7) & 127),
		};
	}
	private ruleFill(bytes: Buffer, offset: number): string | undefined {
		const pattern = u16At(bytes, offset) >> 10;
		const fillColors = u16At(bytes, offset + 2);
		return ruleFillOf(pattern, this.colorOf(fillColors & 127), this.colorOf((fillColors >> 7) & 127));
	}

	/** Which rows a column of a filter lets through. */
	private filterTest(record: BiffRecord): object | undefined {
		const { data: bytes } = record;
		const flags = u16At(bytes, 2);
		if (flags & 16) {
			return { parts: [], top: { n: flags >> 7, percent: !!(flags & 64), low: !(flags & 32) } };
		}
		// texts stand behind both conditions
		const texts = new Reader(record, 24);
		const textLengths = [bytes[4] === 6 ? bytes[10] : 0, bytes[14] === 6 ? bytes[20] : 0];
		const parts = [4, 14].flatMap((at, index) => {
			const kind = bytes[at];
			const operator = FILTER_OPERATORS[bytes[at + 1]];
			if (kind === 0x0c) {
				return [{ op: 'equal', v: '' }];
			}
			if (kind === 0x0e) {
				return [{ op: 'notEqual', v: '' }];
			}
			if (!operator || !kind) {
				return [];
			}
			return [{ op: operator, v: this.filterValue(bytes, at, texts, textLengths[index]) }];
		});
		return parts.length ? { parts, and: parts.length > 1 && !(flags & 3) } : undefined;
	}
	private filterValue(bytes: Buffer, at: number, texts: Reader, textLength: number): string {
		const { context } = this.book;
		switch (bytes[at]) {
			case 2:
				return String(unpackedNumber(bytes.readInt32LE(at + 2)));
			case 4:
				return String(bytes.readDoubleLE(at + 2));
			case 6:
				return context.kind === 8 ? texts.letters(textLength) : context.decode(texts.bytes(textLength));
			default:
				return bytes[at + 3] ? (ERROR_TEXTS[bytes[at + 2]] ?? '#N/A') : bytes[at + 2] ? 'TRUE' : 'FALSE';
		}
	}
	/** `sheetNumber`: counted from 1, as names count them. */
	writeFilter(sheetNumber: number): void {
		const { sheet } = this;
		const { references } = this.book;
		const code = this.isFiltered ? references.filterCode(sheetNumber) : undefined;
		const formula = code && references.formula(code, { r: 0, c: 0 });
		const area = code && parseArea((formula ?? '').replace(/^.*!/, '').replace(/\$/g, ''));
		if (area) {
			sheet.filter = areaName(area);
			for (const { c, test } of this.filterTests) {
				sheet.ops.push({ t: 'filter', s: sheet.id, c: area.c1 + c, test: test as never });
			}
		}
	}
}
