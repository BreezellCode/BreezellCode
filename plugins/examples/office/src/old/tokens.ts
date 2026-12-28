import { colName } from '../engine/formula';
import { forFile, forPeople } from '../engine/spelling';

/** Formulas of the old formats are kept as numbers for a small machine that adds up a stack ([MS-XLS] 2.5.198, [MS-XLSB] 2.5.97). Here they become text again. */

/** The functions by their number; a number in between stands for so many that are not used in sheets. Behind the colon: how many arguments, where that is always the same. */
const FUNCTION_LIST =
	'COUNT IF ISNA:1 ISERROR:1 SUM AVERAGE MIN MAX ROW COLUMN NA:0 NPV STDEV DOLLAR FIXED SIN:1 COS:1 TAN:1 ATAN:1 PI:0 SQRT:1 EXP:1 LN:1 LOG10:1 ABS:1 INT:1 SIGN:1 ROUND:2 LOOKUP INDEX REPT:2 MID:3 LEN:1 VALUE:1 TRUE:0 FALSE:0 AND OR NOT:1 MOD:2 DCOUNT:3 DSUM:3 DAVERAGE:3 DMIN:3 DMAX:3 DSTDEV:3 VAR DVAR:3 TEXT:2 LINEST TREND LOGEST GROWTH 3 PV FV NPER PMT RATE MIRR:3 IRR RAND:0 MATCH DATE:3 TIME:3 DAY:1 MONTH:1 YEAR:1 WEEKDAY HOUR:1 MINUTE:1 SECOND:1 NOW:0 AREAS:1 ROWS:1 COLUMNS:1 OFFSET 3 SEARCH TRANSPOSE:1 2 TYPE:1 10 ATAN2:2 ASIN:1 ACOS:1 CHOOSE HLOOKUP VLOOKUP 2 ISREF:1 3 LOG 1 CHAR:1 LOWER:1 UPPER:1 PROPER:1 LEFT RIGHT EXACT:2 TRIM:1 REPLACE:4 SUBSTITUTE CODE:1 2 FIND CELL ISERR:1 ISTEXT:1 ISNUMBER:1 ISBLANK:1 T:1 N:1 8 DATEVALUE:1 TIMEVALUE:1 SLN:3 SYD:4 DDB 3 INDIRECT 13 CLEAN:1 MDETERM:1 MINVERSE:1 MMULT:2 1 IPMT PPMT COUNTA 13 PRODUCT FACT:1 4 DPRODUCT:3 ISNONTEXT:1 2 STDEVP VARP DSTDEVP:3 DVARP:3 TRUNC ISLOGICAL:1 DCOUNTA:3 4 USDOLLAR FINDB SEARCHB REPLACEB:4 LEFTB RIGHTB MIDB:3 LENB:1 ROUNDUP:2 ROUNDDOWN:2 ASC:1 DBCS:1 RANK 2 ADDRESS DAYS360 TODAY:0 VDB 4 MEDIAN SUMPRODUCT SINH:1 COSH:1 TANH:1 ASINH:1 ACOSH:1 ATANH:1 DGET:3 8 INFO:1 2 DB 4 FREQUENCY:2 8 ERROR.TYPE:1 7 AVEDEV BETADIST GAMMALN:1 BETAINV BINOMDIST:4 CHIDIST:2 CHIINV:2 COMBIN:2 CONFIDENCE:3 CRITBINOM:3 EVEN:1 EXPONDIST:3 FDIST:3 FINV:3 FISHER:1 FISHERINV:1 FLOOR:2 GAMMADIST:4 GAMMAINV:3 CEILING:2 HYPGEOMDIST:4 LOGNORMDIST:3 LOGINV:3 NEGBINOMDIST:3 NORMDIST:4 NORMSDIST:1 NORMINV:3 NORMSINV:1 STANDARDIZE:3 ODD:1 PERMUT:2 POISSON:3 TDIST:3 WEIBULL:4 SUMXMY2:2 SUMX2MY2:2 SUMX2PY2:2 CHITEST:2 CORREL:2 COVAR:2 FORECAST:3 FTEST:2 INTERCEPT:2 PEARSON:2 RSQ:2 STEYX:2 SLOPE:2 TTEST:4 PROB DEVSQ GEOMEAN HARMEAN SUMSQ KURT SKEW ZTEST LARGE:2 SMALL:2 QUARTILE:2 PERCENTILE:2 PERCENTRANK MODE TRIMMEAN:2 TINV:2 3 CONCATENATE POWER:2 4 RADIANS:1 DEGREES:1 SUBTOTAL SUMIF COUNTIF:2 COUNTBLANK:1 2 ISPMT:4 DATEDIF:3 2 ROMAN 3 GETPIVOTDATA HYPERLINK PHONETIC:1 AVERAGEA MAXA MINA STDEVPA VARPA STDEVA VARA BAHTTEXT:1 10 RTD CUBEVALUE CUBEMEMBER CUBEMEMBERPROPERTY:3 CUBERANKEDMEMBER HEX2BIN HEX2DEC:1 HEX2OCT DEC2BIN DEC2HEX DEC2OCT OCT2BIN OCT2HEX OCT2DEC:1 BIN2DEC:1 BIN2OCT BIN2HEX IMSUB:2 IMDIV:2 IMPOWER:2 IMABS:1 IMSQRT:1 IMLN:1 IMLOG2:1 IMLOG10:1 IMSIN:1 IMCOS:1 IMEXP:1 IMARGUMENT:1 IMCONJUGATE:1 IMAGINARY:1 IMREAL:1 COMPLEX IMSUM IMPRODUCT SERIESSUM:4 FACTDOUBLE:1 SQRTPI:1 QUOTIENT:2 DELTA GESTEP ISEVEN:1 ISODD:1 MROUND:2 ERF ERFC:1 BESSELJ:2 BESSELK:2 BESSELY:2 BESSELI:2 XIRR XNPV:3 PRICEMAT YIELDMAT INTRATE RECEIVED DISC PRICEDISC YIELDDISC TBILLEQ:3 TBILLPRICE:3 TBILLYIELD:3 PRICE YIELD DOLLARDE:2 DOLLARFR:2 NOMINAL:2 EFFECT:2 CUMPRINC:6 CUMIPMT:6 EDATE:2 EOMONTH:2 YEARFRAC COUPDAYBS COUPDAYS COUPDAYSNC COUPNCD COUPNUM COUPPCD DURATION MDURATION ODDLPRICE ODDLYIELD ODDFPRICE ODDFYIELD RANDBETWEEN:2 WEEKNUM AMORDEGRC AMORLINC CONVERT:3 ACCRINT ACCRINTM WORKDAY NETWORKDAYS GCD MULTINOMIAL LCM FVSCHEDULE:2 CUBEKPIMEMBER CUBESET CUBESETCOUNT:1 IFERROR:2 COUNTIFS SUMIFS AVERAGEIF AVERAGEIFS';
const FUNCTIONS: ({ name: string; args?: number } | undefined)[] = [];
for (const entry of FUNCTION_LIST.split(' ')) {
	if (/^\d+$/.test(entry)) {
		FUNCTIONS.length += +entry;
	} else {
		const [name, count] = entry.split(':');
		FUNCTIONS.push({ name, args: count === undefined ? undefined : +count });
	}
}
export const ERROR_TEXTS: Record<number, string> = {
	0: '#NULL!',
	7: '#DIV/0!',
	15: '#VALUE!',
	23: '#REF!',
	29: '#NAME?',
	36: '#NUM!',
	42: '#N/A',
	43: '#GETTING_DATA',
};
const OPERATORS = ['+', '-', '*', '/', '^', '&', '<', '<=', '=', '>=', '>', '<>', ' ', ',', ':'];

/** What numbers in a formula stand for, and how this file writes places: 5 = Excel 95, 8 = Excel 97 to 2003, 12 = xlsb. */
export interface Names {
	readonly kind: 5 | 8 | 12;
	/** The sheet in front of a place, with its `!`; undefined for one that is gone. */ sheet(
		i: number,
		first?: number,
		last?: number,
	): string | undefined;
	name(i: number): string | undefined;
	/** A name of another file, or a function of an add-in. */ outer(sheets: number, i: number): string | undefined;
	/** `Table[Column]` for a table's number and columns. */ table?(id: number, flags: number, c1: number, c2: number): string | undefined;
	/** Texts of one byte a letter. */ text(b: Buffer): string;
}

export const numberText = (value: number): string => String(value).replace('e', 'E');
export const quoted = (text: string): string => `"${text.replace(/"/g, '""')}"`;
/** `'My sheet'!`, with quotes only where they are needed. */
export const sheetPrefix = (sheet: string): string =>
	`${/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(sheet) && !/^[a-z]{1,3}\d+$/i.test(sheet) && !/^r\d*(?:c\d*)?$|^c\d*$/i.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`}!`;

/** The text of a formula in the cell `cell`, without `=`; undefined when there is something in it that is not known. `extra`: what lies behind it, lists of values in braces. */
export function formulaText(code: Buffer, extra: Buffer, cell: { r: number; c: number }, names: Names): string | undefined {
	try {
		return new FormulaReader(code, extra, cell, names).read();
	} catch (error) {
		if (error instanceof RangeError || error instanceof Unknown) {
			return undefined;
		}
		throw error;
	}
}
class Unknown extends Error {}
const unknown = (): never => {
	throw new Unknown();
};

/** What the tokens stand for; the operators with two sides lie between `firstOperator` and `lastOperator`. */
const TOKEN = {
	firstOperator: 0x03,
	lastOperator: 0x11,
	plus: 0x12,
	minus: 0x13,
	percent: 0x14,
	parentheses: 0x15,
	leftOut: 0x16,
	text: 0x17,
	table: 0x18,
	attribute: 0x19,
	error: 0x1c,
	boolean: 0x1d,
	integer: 0x1e,
	number: 0x1f,
	array: 0x20,
	call: 0x21,
	callWithCount: 0x22,
	name: 0x23,
	cell: 0x24,
	area: 0x25,
	memoryArea: 0x26,
	memoryError: 0x27,
	memoryNone: 0x28,
	memoryCall: 0x29,
	lostCell: 0x2a,
	lostArea: 0x2b,
	relativeCell: 0x2c,
	relativeArea: 0x2d,
	memoryRelativeArea: 0x2e,
	memoryRelativeNone: 0x2f,
	outerName: 0x39,
	sheetCell: 0x3a,
	sheetArea: 0x3b,
	lostSheetCell: 0x3c,
	lostSheetArea: 0x3d,
};
/** What the versions do in their own ways; sizes in bytes. */
const LAYOUTS = {
	5: { rows: 16384, columns: 256, cellSize: 3, behindName: 12, arraySize: 7 },
	8: { rows: 65536, columns: 256, cellSize: 4, behindName: 2, arraySize: 7 },
	12: { rows: 1048576, columns: 16384, cellSize: 6, behindName: 0, arraySize: 14 },
};
/** A cell as a formula writes it; `isRowFixed`: with a `$`, it stays when the formula is copied. */
interface Place {
	row: number;
	col: number;
	isRowFixed: boolean;
	isColFixed: boolean;
}
const colText = (place: Place) => `${place.isColFixed ? '$' : ''}${colName(place.col)}`;
const rowText = (place: Place) => `${place.isRowFixed ? '$' : ''}${place.row + 1}`;
const placeText = (place: Place) => colText(place) + rowText(place);

class ByteReader {
	at = 0;
	constructor(readonly bytes: Buffer) {}
	get isDone(): boolean {
		return this.at >= this.bytes.length;
	}
	u8(): number {
		return this.bytes.readUInt8(this.at++);
	}
	u16(): number {
		this.at += 2;
		return this.bytes.readUInt16LE(this.at - 2);
	}
	i16(): number {
		this.at += 2;
		return this.bytes.readInt16LE(this.at - 2);
	}
	u32(): number {
		this.at += 4;
		return this.bytes.readUInt32LE(this.at - 4);
	}
	f64(): number {
		this.at += 8;
		return this.bytes.readDoubleLE(this.at - 8);
	}
	take(length: number): Buffer {
		this.at += length;
		return this.bytes.subarray(this.at - length, this.at);
	}
}

/** Goes through the tokens of one formula and puts the texts of its parts together on a stack. */
class FormulaReader {
	private readonly code: ByteReader;
	private readonly extra: ByteReader;
	private readonly kind: Names['kind'];
	private readonly layout: (typeof LAYOUTS)[Names['kind']];
	private readonly stack: string[] = [];
	constructor(
		code: Buffer,
		extra: Buffer,
		private readonly cell: { r: number; c: number },
		private readonly names: Names,
	) {
		this.code = new ByteReader(code);
		this.extra = new ByteReader(extra);
		this.kind = names.kind;
		this.layout = LAYOUTS[names.kind];
	}
	read(): string {
		const { code, stack } = this;
		while (!code.isDone) {
			const byte = code.u8();
			// the higher bits only say whether a value or a place is wanted here
			const token = byte < 0x20 ? byte : (byte & 0x1f) | 0x20;
			if (token >= TOKEN.firstOperator && token <= TOKEN.lastOperator) {
				const right = this.pop();
				const left = this.pop();
				stack.push(left + OPERATORS[token - TOKEN.firstOperator] + right);
			} else {
				this.readToken(token);
			}
		}
		return stack.length === 1 ? forFile(forPeople(stack[0])) : unknown();
	}
	private pop(): string {
		return this.stack.pop() ?? unknown();
	}
	private call(name: string, count: number): void {
		if (count > this.stack.length) {
			unknown();
		}
		const args = count ? this.stack.splice(-count) : [];
		this.stack.push(`${name}(${args.join(',')})`);
	}
	private readToken(token: number): void {
		const { code, extra, stack, names, layout } = this;
		switch (token) {
			case TOKEN.plus:
				stack.push(`+${this.pop()}`);
				break;
			case TOKEN.minus:
				stack.push(`-${this.pop()}`);
				break;
			case TOKEN.percent:
				stack.push(`${this.pop()}%`);
				break;
			case TOKEN.parentheses:
				stack.push(`(${this.pop()})`);
				break;
			case TOKEN.leftOut:
				stack.push('');
				break;
			case TOKEN.text:
				stack.push(this.readText(code, this.kind === 12 ? code.u16() : code.u8()));
				break;
			case TOKEN.table:
				stack.push(this.readTable());
				break;
			case TOKEN.attribute:
				this.readAttribute();
				break;
			case TOKEN.error:
				stack.push(ERROR_TEXTS[code.u8()] ?? unknown());
				break;
			case TOKEN.boolean:
				stack.push(code.u8() ? 'TRUE' : 'FALSE');
				break;
			case TOKEN.integer:
				stack.push(String(code.u16()));
				break;
			case TOKEN.number:
				stack.push(numberText(code.f64()));
				break;
			case TOKEN.array:
				code.at += layout.arraySize;
				stack.push(this.readArray(extra));
				break;
			case TOKEN.call: {
				const fn = FUNCTIONS[code.u16()];
				if (!fn || fn.args === undefined) {
					return unknown();
				}
				this.call(fn.name, fn.args);
				break;
			}
			case TOKEN.callWithCount:
				this.readCallWithCount();
				break;
			case TOKEN.name:
				stack.push(names.name(this.readNameIndex()) ?? unknown());
				break;
			case TOKEN.cell:
				stack.push(this.readCell(false));
				break;
			case TOKEN.area:
				stack.push(this.readArea(false));
				break;
			case TOKEN.relativeCell:
				stack.push(this.readCell(true));
				break;
			case TOKEN.relativeArea:
				stack.push(this.readArea(true));
				break;
			case TOKEN.memoryArea:
			case TOKEN.memoryError:
			case TOKEN.memoryNone:
				code.at += 6;
				break;
			case TOKEN.memoryCall:
			case TOKEN.memoryRelativeArea:
			case TOKEN.memoryRelativeNone:
				code.at += 2;
				break;
			case TOKEN.lostCell:
				code.at += layout.cellSize;
				stack.push('#REF!');
				break;
			case TOKEN.lostArea:
				code.at += layout.cellSize * 2;
				stack.push('#REF!');
				break;
			case TOKEN.outerName: {
				const sheets = this.kind === 5 ? code.i16() : code.u16();
				code.at += this.kind === 5 ? 8 : 0;
				stack.push(names.outer(sheets, this.readNameIndex()) ?? unknown());
				break;
			}
			case TOKEN.sheetCell:
				stack.push(this.onSheet(() => this.readCell(false)));
				break;
			case TOKEN.sheetArea:
				stack.push(this.onSheet(() => this.readArea(false)));
				break;
			case TOKEN.lostSheetCell:
				this.readSheet();
				code.at += layout.cellSize;
				stack.push('#REF!');
				break;
			case TOKEN.lostSheetArea:
				this.readSheet();
				code.at += layout.cellSize * 2;
				stack.push('#REF!');
				break;
			default:
				unknown();
		}
	}

	// --- places ---
	/** Rows first, then columns with two bits for what goes along when the formula is copied; `isRelative`: counted from the cell. */
	private readPlaces(count: number, isRelative: boolean): Place[] {
		const { code, kind, cell, layout } = this;
		const rows = Array.from({ length: count }, () => (kind === 12 ? code.u32() : code.u16()));
		const cols = Array.from({ length: count }, () => (kind === 5 ? code.u8() : code.u16()));
		return rows.map((row, index) => {
			const flags = kind === 5 ? row : cols[index];
			const isColFixed = !(flags & 0x4000);
			const isRowFixed = !(flags & 0x8000);
			let col = kind === 5 ? cols[index] : flags & 0x3fff;
			if (kind === 5) {
				row &= 0x3fff;
			}
			if (isRelative) {
				if (!isRowFixed) {
					row = (cell.r + row) % layout.rows;
				}
				if (!isColFixed) {
					col = (cell.c + col) % layout.columns;
				}
			}
			return { row, col: kind === 12 ? col : col & 255, isRowFixed, isColFixed };
		});
	}
	private readCell(isRelative: boolean): string {
		return placeText(this.readPlaces(1, isRelative)[0]);
	}
	/** An area, with whole columns and rows as `A:B` and `1:2`. */
	private readArea(isRelative: boolean): string {
		const [first, last] = this.readPlaces(2, isRelative);
		return first.row === 0 && last.row === this.layout.rows - 1
			? `${colText(first)}:${colText(last)}`
			: first.col === 0 && last.col === this.layout.columns - 1
				? `${rowText(first)}:${rowText(last)}`
				: `${placeText(first)}:${placeText(last)}`;
	}
	private readSheet(): string | undefined {
		const { code, names } = this;
		if (this.kind !== 5) {
			return names.sheet(code.u16());
		}
		const sheetIndex = code.i16();
		code.at += 8;
		return names.sheet(sheetIndex, code.u16(), code.u16());
	}
	private onSheet(readPlace: () => string): string {
		const sheet = this.readSheet();
		const place = readPlace();
		return sheet === undefined ? '#REF!' : sheet + place;
	}
	private readNameIndex(): number {
		const index = this.kind === 12 ? this.code.u32() : this.code.u16();
		this.code.at += this.layout.behindName;
		return index;
	}

	// --- the rest ---
	private readText(source: ByteReader, count: number): string {
		const isWide = this.kind === 12 || (this.kind === 8 && source.u8() & 1);
		const letters = source.take(isWide ? count * 2 : count);
		return quoted(this.kind === 5 ? this.names.text(letters) : letters.toString(isWide ? 'utf16le' : 'latin1'));
	}
	private readTable(): string {
		const { code } = this;
		if (this.kind !== 12 || code.u8() !== 0x19) {
			unknown();
		}
		code.at += 2;
		const flags = code.u16();
		const id = code.u32();
		return this.names.table?.(id, flags, code.u16(), code.u16()) ?? unknown();
	}
	/** Hints for whoever calculates, and a SUM of one argument in short. */
	private readAttribute(): void {
		const flags = this.code.u8();
		const count = this.code.u16();
		if (flags & 4) {
			this.code.at += (count + 1) * 2;
		} else if (flags & 16) {
			this.call('SUM', 1);
		}
	}
	private readCallWithCount(): void {
		const count = this.code.u8() & 0x7f;
		const functionId = this.code.u16() & 0x7fff;
		if (functionId === 255) {
			// a function that has no number: its name lies under its arguments
			const args = count > 1 ? this.stack.splice(1 - count) : [];
			this.stack.push(`${this.pop().replace(/^.*!/, '')}(${args.join(',')})`);
		} else {
			this.call((FUNCTIONS[functionId] ?? unknown()).name, count);
		}
	}
	private readArray(extra: ByteReader): string {
		const { kind } = this;
		const first = kind === 12 ? extra.u32() : extra.u8();
		const second = kind === 12 ? extra.u32() : extra.u16();
		const [height, width] = kind === 12 ? [first, second] : kind === 8 ? [second + 1, first + 1] : [second, first || 256];
		if (height * width > 1e5) {
			unknown();
		}
		const readRow = () => Array.from({ length: width }, () => this.readArrayItem(extra)).join(',');
		return `{${Array.from({ length: height }, readRow).join(';')}}`;
	}
	private readArrayItem(extra: ByteReader): string {
		const isXlsb = this.kind === 12;
		const type = extra.u8();
		if (type === (isXlsb ? 0 : 1)) {
			return numberText(extra.f64());
		}
		if (type === (isXlsb ? 1 : 2)) {
			return this.readText(extra, this.kind === 5 ? extra.u8() : extra.u16());
		}
		const value = extra.u8();
		extra.at += isXlsb && type === 2 ? 0 : isXlsb ? 3 : 7;
		if (type === (isXlsb ? 2 : 4)) {
			return value ? 'TRUE' : 'FALSE';
		}
		if (type === (isXlsb ? 4 : 16)) {
			return ERROR_TEXTS[value] ?? '#N/A';
		}
		return type === 0 ? '""' : unknown();
	}
}
