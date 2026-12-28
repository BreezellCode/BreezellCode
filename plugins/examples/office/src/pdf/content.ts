import { PDFArray, PDFDict, PDFObject, PDFRef, PDFStream } from '@cantoo/pdf-lib';
import { Code, Face } from './face';
import { numberOf, numbersIn, pdfName } from './objects';
import { bytesOf } from './stream';

/** What a page's content says, operator by operator, with the place of each in the bytes, so that some of it can be written anew and the rest stays as it is. */
export type Matrix = [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** The first, then the second. */
export const multiply = (first: Matrix, second: Matrix): Matrix => [
	first[0] * second[0] + first[1] * second[2],
	first[0] * second[1] + first[1] * second[3],
	first[2] * second[0] + first[3] * second[2],
	first[2] * second[1] + first[3] * second[3],
	first[4] * second[0] + first[5] * second[2] + second[4],
	first[4] * second[1] + first[5] * second[3] + second[5],
];
export const inverseOf = (matrix: Matrix): Matrix | undefined => {
	const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2];
	return Math.abs(determinant) < 1e-12
		? undefined
		: [
				matrix[3] / determinant,
				-matrix[1] / determinant,
				-matrix[2] / determinant,
				matrix[0] / determinant,
				(matrix[2] * matrix[5] - matrix[3] * matrix[4]) / determinant,
				(matrix[1] * matrix[4] - matrix[0] * matrix[5]) / determinant,
			];
};
export const transformPoint = (matrix: Matrix, x: number, y: number): [number, number] => [
	matrix[0] * x + matrix[2] * y + matrix[4],
	matrix[1] * x + matrix[3] * y + matrix[5],
];
/** Left, bottom, right, top. */
export type Rect = [number, number, number, number];
export const boxOf = (points: number[][]): Rect => [
	Math.min(...points.map(point => point[0])),
	Math.min(...points.map(point => point[1])),
	Math.max(...points.map(point => point[0])),
	Math.max(...points.map(point => point[1])),
];
/** Of two corners, whichever they are. */
export const rectOf = (corners: number[]): Rect =>
	boxOf([
		[corners[0], corners[1]],
		[corners[2], corners[3]],
	]);
export const meets = (a: Rect, b: Rect): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
export const overlapOf = (a: Rect, b: Rect): Rect => [
	Math.max(a[0], b[0]),
	Math.max(a[1], b[1]),
	Math.min(a[2], b[2]),
	Math.min(a[3], b[3]),
];
export const within = (a: Rect, b: Rect): boolean => a[0] >= b[0] - 1 && a[1] >= b[1] - 1 && a[2] <= b[2] + 1 && a[3] <= b[3] + 1;
export const corners = (matrix: Matrix, x0 = 0, y0 = 0, x1 = 1, y1 = 1): number[][] => [
	transformPoint(matrix, x0, y0),
	transformPoint(matrix, x1, y0),
	transformPoint(matrix, x1, y1),
	transformPoint(matrix, x0, y1),
];

export class Name {
	constructor(readonly text: string) {}
}
export type PdfValue = number | Name | Uint8Array | PdfValue[] | Map<string, PdfValue> | boolean | null;
export interface Command {
	op: string;
	args: PdfValue[];
	from: number;
	to: number;
	/** Where the picture that lies in the content itself begins and ends. */ data?: [number, number];
}
const IS_SPACE = new Uint8Array(256);
const ENDS_WORD = new Uint8Array(256);
for (const code of [0, 9, 10, 12, 13, 32]) {
	IS_SPACE[code] = ENDS_WORD[code] = 1;
}
for (const sign of '()<>[]{}/%') {
	ENDS_WORD[sign.charCodeAt(0)] = 1;
}
const hexDigit = (code: number): number =>
	code >= 48 && code <= 57 ? code - 48 : code >= 65 && code <= 70 ? code - 55 : code >= 97 && code <= 102 ? code - 87 : -1;

/** Takes a content apart into its operators, each with what stands before it. */
class Lexer {
	private pos = 0;
	private readonly length: number;
	constructor(private readonly bytes: Uint8Array) {
		this.length = bytes.length;
	}
	readCommands(): Command[] {
		const list: Command[] = [];
		for (let args: PdfValue[] = [], from = -1; ;) {
			this.skipSpace();
			if (this.pos >= this.length) {
				return list;
			}
			if (from < 0) {
				from = this.pos;
			}
			const value = this.readValue();
			if (value !== undefined) {
				args.push(value);
				if (args.length > 200) {
					args = [];
					from = -1;
				}
				continue;
			}
			const operator = this.readWord();
			if (operator === 'true' || operator === 'false' || operator === 'null') {
				args.push(operator === 'null' ? null : operator === 'true');
				continue;
			}
			if (operator === 'BI') {
				const picture = this.readInlinePicture(from);
				if (!picture) {
					return list;
				}
				list.push(picture);
			} else {
				list.push({ op: operator, args, from, to: this.pos });
			}
			args = [];
			from = -1;
		}
	}
	private skipSpace(): void {
		const { bytes, length } = this;
		for (; this.pos < length; this.pos++) {
			if (bytes[this.pos] === 37) {
				while (this.pos < length && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) {
					this.pos++;
				}
			} else if (!IS_SPACE[bytes[this.pos]]) {
				return;
			}
		}
	}
	private skipToWordEnd(): void {
		while (this.pos < this.length && !ENDS_WORD[this.bytes[this.pos]]) {
			this.pos++;
		}
	}
	private readWord(): string {
		const start = this.pos;
		this.skipToWordEnd();
		if (this.pos === start) {
			this.pos++;
		}
		return String.fromCharCode(...this.bytes.subarray(start, Math.min(this.pos, start + 200)));
	}
	/** The value that begins here, or nothing if a word does. */
	private readValue(): PdfValue | undefined {
		const code = this.bytes[this.pos];
		if (code === 47) {
			return this.readName();
		}
		if (code === 40) {
			return this.readString();
		}
		if (code === 60) {
			return this.bytes[this.pos + 1] === 60 ? this.readDict() : this.readHexString();
		}
		if (code === 91) {
			return this.readArray();
		}
		if ((code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46) {
			return this.readNumber();
		}
		return undefined;
	}
	private readName(): Name {
		this.pos++;
		const start = this.pos;
		this.skipToWordEnd();
		return new Name(
			String.fromCharCode(...this.bytes.subarray(start, this.pos)).replace(/#([\da-fA-F]{2})/g, (_all, hex) =>
				String.fromCharCode(parseInt(hex, 16)),
			),
		);
	}
	private readString(): Uint8Array {
		const { bytes, length } = this;
		const letters: number[] = [];
		let depth = 1;
		this.pos++;
		for (; this.pos < length; this.pos++) {
			const letter = bytes[this.pos];
			if (letter === 92) {
				this.readEscape(letters);
				continue;
			}
			if (letter === 40) {
				depth++;
			} else if (letter === 41 && !--depth) {
				this.pos++;
				break;
			}
			letters.push(letter);
		}
		return Uint8Array.from(letters);
	}
	/** What follows a backslash; it ends on the last byte that belongs to it. */
	private readEscape(letters: number[]): void {
		const { bytes } = this;
		const letter = bytes[++this.pos];
		if (letter >= 48 && letter <= 55) {
			let octal = 0;
			let digits = 0;
			for (; digits < 3 && bytes[this.pos] >= 48 && bytes[this.pos] <= 55; digits++) {
				octal = octal * 8 + bytes[this.pos++] - 48;
			}
			this.pos--;
			letters.push(octal & 255);
		} else if (letter === 13) {
			if (bytes[this.pos + 1] === 10) {
				this.pos++;
			}
		} else if (letter !== 10) {
			letters.push(({ 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 } as Record<number, number>)[letter] ?? letter);
		}
	}
	private readHexString(): Uint8Array {
		const { bytes, length } = this;
		const letters: number[] = [];
		let high = -1;
		for (this.pos++; this.pos < length && bytes[this.pos] !== 62; this.pos++) {
			const digit = hexDigit(bytes[this.pos]);
			if (digit < 0) {
				continue;
			}
			if (high < 0) {
				high = digit;
			} else {
				letters.push(high * 16 + digit);
				high = -1;
			}
		}
		this.pos++;
		if (high >= 0) {
			letters.push(high * 16);
		}
		return Uint8Array.from(letters);
	}
	private readDict(): Map<string, PdfValue> {
		this.pos += 2;
		const dict = new Map<string, PdfValue>();
		for (;;) {
			this.skipSpace();
			if (this.pos >= this.length) {
				return dict;
			}
			if (this.bytes[this.pos] === 62) {
				this.pos += 2;
				return dict;
			}
			const key = this.readValue();
			const value = (this.skipSpace(), this.readValue());
			if (key instanceof Name && value !== undefined) {
				dict.set(key.text, value);
			} else if (key === undefined) {
				this.readWord();
			}
		}
	}
	private readArray(): PdfValue[] {
		this.pos++;
		const items: PdfValue[] = [];
		for (;;) {
			this.skipSpace();
			if (this.pos >= this.length) {
				return items;
			}
			if (this.bytes[this.pos] === 93) {
				this.pos++;
				return items;
			}
			const item = this.readValue();
			if (item !== undefined) {
				items.push(item);
			} else {
				this.readWord();
			}
		}
	}
	private readNumber(): number {
		const { bytes, length } = this;
		const start = this.pos;
		this.pos++;
		while (
			this.pos < length &&
			!ENDS_WORD[bytes[this.pos]] &&
			((bytes[this.pos] >= 48 && bytes[this.pos] <= 57) || bytes[this.pos] === 46 || bytes[this.pos] === 45)
		) {
			this.pos++;
		}
		const number = parseFloat(String.fromCharCode(...bytes.subarray(start, this.pos)).replace(/^--+/, '-'));
		return Number.isFinite(number) ? number : 0;
	}
	/** A picture that lies in the content itself, or nothing if the content ends in its description. */
	private readInlinePicture(from: number): Command | undefined {
		const { bytes, length } = this;
		const dict = new Map<string, PdfValue>();
		for (;;) {
			this.skipSpace();
			if (this.pos >= length) {
				return undefined;
			}
			const key = this.readValue();
			if (!(key instanceof Name)) {
				this.readWord();
				break;
			}
			this.skipSpace();
			dict.set(key.text, this.readValue() ?? (this.readWord() as unknown as PdfValue));
		}
		this.pos++;
		const dataStart = this.pos;
		for (; this.pos < length; this.pos++) {
			if (
				bytes[this.pos] === 69 &&
				bytes[this.pos + 1] === 73 &&
				IS_SPACE[bytes[this.pos - 1]] &&
				(this.pos + 2 >= length || IS_SPACE[bytes[this.pos + 2]]) &&
				operatorsGoOn(bytes, this.pos + 2)
			) {
				break;
			}
		}
		const picture: Command = {
			op: 'BI',
			args: [dict],
			from,
			to: Math.min(length, this.pos + 2),
			data: [dataStart, this.pos - 1],
		};
		this.pos += 2;
		return picture;
	}
}
export const commands = (bytes: Uint8Array): Command[] => new Lexer(bytes).readCommands();
/** Whether operators go on here, not the bytes of a picture. */
const operatorsGoOn = (bytes: Uint8Array, start: number): boolean => {
	for (const code of bytes.subarray(start, start + 12)) {
		if (code > 126 || (code < 32 && !IS_SPACE[code])) {
			return false;
		}
	}
	return true;
};

/** One writing of text: its letters with their places along the line, in units of the text. */
export interface Glyph extends Code {
	x: number;
	/** With all spacing after it. */ step: number;
}
export interface Show {
	path: string;
	at: number;
	glyphs: Glyph[];
	/** Where the next text goes on. */ end: number;
	/** From the text to the page. */ m: Matrix;
	face: Face;
	font: string;
	size: number;
	stretch: number;
	rise: number;
	mode: number;
	space: number;
	ink: Ink;
	/** The operator that says these letters in other words, for reading aloud and copying. */ told?: number;
}
export interface Ink {
	/** The operators that set the colours, as they stand. */ raw: string;
	hex: string;
	gs: string[];
}
export interface Pic {
	path: string;
	at: number;
	/** From the unit square to the page. */ m: Matrix;
	name?: string;
	ref?: PDFRef;
	w: number;
	h: number;
	mask: boolean;
	ink: Ink;
}
/** A closed or open line of a drawing. */
export interface Line {
	path: string;
	from: number;
	to: number;
	box: Rect;
	whole: boolean;
}
/** A place where something can be put in: after this operator, with this measure and what still cuts off there. */
export interface Gap {
	at: number;
	ctm: Matrix;
	clip?: Rect;
	deep: number;
	ends?: boolean;
}
/** One content: the page's own, or that of a form that it shows. */
export interface Part {
	path: string;
	bytes: Uint8Array;
	commands: Command[];
	resources: PDFDict;
	/** From this content to the page. */ base: Matrix;
	gaps: Gap[];
	/** How many states are still open at its end. */ open: number;
	form?: PDFStream;
	/** The operator of the outer content that shows it. */ shownBy?: { path: string; at: number };
}
export interface Read {
	parts: Map<string, Part>;
	shows: Show[];
	pics: Pic[];
	lines: Line[];
	/** Why it could not be read to its end. */ stoppedBecause?: string;
}

const sourceOf = (bytes: Uint8Array, command: Command): string =>
	Buffer.from(bytes.buffer, bytes.byteOffset + command.from, command.to - command.from).toString('latin1');
export const dictOf = (dict: PDFDict | undefined, key: string): PDFDict | undefined => {
	const entry = dict?.lookup(pdfName(key));
	return entry instanceof PDFDict ? entry : undefined;
};
const hexByte = (share: number): string =>
	Math.round(Math.min(1, Math.max(0, share)) * 255)
		.toString(16)
		.padStart(2, '0');
const rgb = (r: number, g: number, b: number): string => `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
/** The colour as the page's editor shows it; the file's own operators stay what they are. */
function hexColor(operator: string, values: number[]): string | undefined {
	if (operator === 'g' || (values.length === 1 && operator !== 'cs')) {
		return operator === 'g' ? rgb(values[0], values[0], values[0]) : rgb(1 - values[0], 1 - values[0], 1 - values[0]);
	}
	if (values.length === 3) {
		return rgb(values[0], values[1], values[2]);
	}
	if (values.length === 4) {
		const light = 1 - values[3];
		return rgb((1 - values[0]) * light, (1 - values[1]) * light, (1 - values[2]) * light);
	}
	return operator === 'cs' ? '#000000' : undefined;
}
/** The faces of fonts, kept as long as the document they are from. */
export class Faces {
	private readonly made = new Map<string, Face | undefined>();
	of(resources: PDFDict, name: string): Face | undefined {
		const fonts = dictOf(resources, 'Font');
		const reference = fonts?.get(pdfName(name));
		const key = reference instanceof PDFRef ? reference.tag : '';
		if (key && this.made.has(key)) {
			return this.made.get(key);
		}
		const dict = fonts?.lookup(pdfName(name));
		let face: Face | undefined;
		try {
			face = dict instanceof PDFDict ? new Face(dict) : undefined;
		} catch {
			face = undefined;
		}
		if (key) {
			this.made.set(key, face);
		}
		return face;
	}
}

/** The page's own content in one piece. */
export function contentOf(page: PDFDict): Uint8Array {
	const contents = page.lookup(pdfName('Contents'));
	const streams = contents instanceof PDFArray ? contents.asArray().map((_, index) => contents.lookup(index)) : [contents];
	const parts: Uint8Array[] = [];
	for (const stream of streams) {
		if (stream instanceof PDFStream) {
			parts.push(bytesOf(stream), Uint8Array.of(10));
		}
	}
	return Buffer.concat(parts);
}
/** Something of the page that its tree may say for it. */
export function inherited(page: PDFDict, key: string): PDFObject | undefined {
	let node: PDFDict | undefined = page;
	for (let depth = 0; node && depth < 50; depth++) {
		const value = node.lookup(pdfName(key));
		if (value !== undefined) {
			return value;
		}
		node = dictOf(node, 'Parent');
	}
	return undefined;
}

interface State {
	ctm: Matrix;
	clip?: Rect;
	font: string;
	face?: Face;
	size: number;
	letterSpace: number;
	wordSpace: number;
	stretch: number;
	leading: number;
	rise: number;
	mode: number;
	/** The operator that chose the colour space, as it stands; so are `fill` and `stroke`. */ colorSpace: string;
	fill: string;
	hex: string;
	stroke: string;
	gs: string[];
}
const START: State = {
	ctm: IDENTITY,
	font: '',
	size: 0,
	letterSpace: 0,
	wordSpace: 0,
	stretch: 1,
	leading: 0,
	rise: 0,
	mode: 0,
	colorSpace: '',
	fill: '',
	hex: '#000000',
	stroke: '',
	gs: [],
};
const LIMIT = 400_000;

/** Goes through one content and the forms that it shows, and notes what it draws. */
class PartReader {
	private state: State;
	private readonly stack: State[] = [];
	private textMatrix = IDENTITY;
	private lineMatrix = IDENTITY;
	private inText = false;
	private points: number[][] = [];
	private pathStart = -1;
	private subpaths: { from: number; to: number; points: number[][] }[] = [];
	private clipsNext = false;
	/** For every open mark the operator that says its letters in other words. */
	private readonly toldBy: (number | undefined)[] = [];

	constructor(
		private readonly result: Read,
		private readonly faces: Faces,
		/** How many operators may still be read, in all contents of the page together. */ private readonly budget: { left: number },
		private readonly part: Part,
		start: State,
		private readonly depth: number,
	) {
		result.parts.set(part.path, part);
		this.state = { ...start, ctm: IDENTITY, gs: [...start.gs] };
	}

	read(): void {
		const { commands: cmds } = this.part;
		for (let index = 0; index < cmds.length; index++) {
			if (!this.budget.left--) {
				this.result.stoppedBecause = 'long';
				return;
			}
			const command = cmds[index];
			const numbers = command.args.filter((value): value is number => typeof value === 'number');
			this.readCommand(command, numbers, index);
		}
		if (this.inText) {
			this.addGap(cmds.length - 1);
		}
		this.part.open = this.stack.length;
	}

	/** Every group of operators says whether this is one of its own. */
	private readCommand(command: Command, numbers: number[], index: number): boolean {
		return (
			this.readState(command, numbers, index) ||
			this.readText(command, numbers, index) ||
			this.readColor(command, numbers) ||
			this.readPath(command, numbers, index) ||
			this.readObject(command, index)
		);
	}
	private toPage(): Matrix {
		return multiply(this.state.ctm, this.part.base);
	}
	private addGap(at: number, ends = false): void {
		this.part.gaps.push({ at, ctm: this.state.ctm, clip: this.state.clip, deep: this.stack.length, ends });
	}
	private currentInk(): Ink {
		const { fill, stroke, hex, gs } = this.state;
		return { raw: `${fill} ${stroke}`.trim(), hex, gs };
	}

	/** The state itself and marks. */
	private readState(command: Command, numbers: number[], index: number): boolean {
		const { state } = this;
		switch (command.op) {
			case 'q':
				this.stack.push({ ...state });
				return true;
			case 'Q': {
				const saved = this.stack.pop();
				if (saved) {
					this.state = saved;
				}
				this.addGap(index, true);
				return true;
			}
			case 'cm':
				if (numbers.length >= 6) {
					state.ctm = multiply(numbers.slice(0, 6) as Matrix, state.ctm);
				}
				return true;
			case 'gs':
				state.gs = [...state.gs, sourceOf(this.part.bytes, command)];
				return true;
			case 'BMC':
				this.toldBy.push(undefined);
				return true;
			case 'BDC': {
				const properties = command.args[1];
				const named = properties instanceof Name ? dictOf(dictOf(this.part.resources, 'Properties'), properties.text) : undefined;
				this.toldBy.push(
					(properties instanceof Map && properties.has('ActualText')) || named?.has(pdfName('ActualText')) ? index : undefined,
				);
				return true;
			}
			case 'EMC':
				this.toldBy.pop();
				return true;
		}
		return false;
	}

	private readText(command: Command, numbers: number[], index: number): boolean {
		const { state } = this;
		switch (command.op) {
			case 'BT':
				this.inText = true;
				this.textMatrix = this.lineMatrix = IDENTITY;
				return true;
			case 'ET':
				this.inText = false;
				this.addGap(index);
				return true;
			case 'Tc':
				state.letterSpace = numbers[0] ?? 0;
				return true;
			case 'Tw':
				state.wordSpace = numbers[0] ?? 0;
				return true;
			case 'Tz':
				state.stretch = (numbers[0] ?? 100) / 100;
				return true;
			case 'TL':
				state.leading = numbers[0] ?? 0;
				return true;
			case 'Ts':
				state.rise = numbers[0] ?? 0;
				return true;
			case 'Tr':
				state.mode = numbers[0] ?? 0;
				return true;
			case 'Tf': {
				const fontName = command.args[0];
				if (fontName instanceof Name) {
					state.font = fontName.text;
					state.face = this.faces.of(this.part.resources, fontName.text);
				}
				state.size = numbers[0] ?? 0;
				return true;
			}
			case 'Td':
				this.moveLine(numbers[0] ?? 0, numbers[1] ?? 0);
				return true;
			case 'TD':
				state.leading = -(numbers[1] ?? 0);
				this.moveLine(numbers[0] ?? 0, numbers[1] ?? 0);
				return true;
			case 'Tm':
				if (numbers.length >= 6) {
					this.lineMatrix = this.textMatrix = numbers.slice(0, 6) as Matrix;
				}
				return true;
			case 'T*':
				this.moveLine(0, -state.leading);
				return true;
			case 'Tj':
				this.showText(index, command.args);
				return true;
			case 'TJ':
				this.showText(index, Array.isArray(command.args[0]) ? command.args[0] : []);
				return true;
			case "'":
				this.moveLine(0, -state.leading);
				this.showText(index, command.args);
				return true;
			case '"':
				state.wordSpace = numbers[0] ?? 0;
				state.letterSpace = numbers[1] ?? 0;
				this.moveLine(0, -state.leading);
				this.showText(index, command.args.slice(2));
				return true;
		}
		return false;
	}
	private moveLine(x: number, y: number): void {
		this.lineMatrix = this.textMatrix = multiply([1, 0, 0, 1, x, y], this.lineMatrix);
	}
	private showText(at: number, items: PdfValue[]): void {
		const { state } = this;
		const { face } = state;
		if (!face) {
			return;
		}
		const glyphs: Glyph[] = [];
		let x = 0;
		const scale = (state.stretch * state.size) / 1000;
		for (const item of items) {
			if (typeof item === 'number') {
				x -= item * scale;
			} else if (item instanceof Uint8Array) {
				for (const code of face.read(item)) {
					const width = code.width * scale;
					const step =
						width + (state.letterSpace + (code.byteCount === 1 && code.code === 32 ? state.wordSpace : 0)) * state.stretch;
					glyphs.push({ ...code, x, width: width, step });
					x += step;
				}
			}
		}
		if (face.tall) {
			this.result.stoppedBecause ??= 'vertical';
			return;
		}
		if (glyphs.length) {
			this.result.shows.push({
				path: this.part.path,
				at,
				glyphs,
				end: x,
				m: multiply(this.textMatrix, this.toPage()),
				face,
				font: state.font,
				size: state.size,
				stretch: state.stretch,
				rise: state.rise,
				mode: state.mode,
				space: state.letterSpace,
				ink: this.currentInk(),
				told: this.toldBy.findLast(at => at !== undefined),
			});
		}
		this.textMatrix = multiply([1, 0, 0, 1, x, 0], this.textMatrix);
	}

	private readColor(command: Command, numbers: number[]): boolean {
		const { state } = this;
		const { bytes } = this.part;
		switch (command.op) {
			case 'g':
			case 'rg':
			case 'k':
				state.fill = sourceOf(bytes, command);
				state.hex = hexColor(command.op, numbers) ?? state.hex;
				return true;
			case 'cs':
				state.colorSpace = sourceOf(bytes, command);
				state.fill = state.colorSpace;
				state.hex = '#000000';
				return true;
			case 'sc':
			case 'scn':
				state.fill = `${state.colorSpace} ${sourceOf(bytes, command)}`;
				state.hex = hexColor(command.op, numbers) ?? state.hex;
				return true;
			case 'G':
			case 'RG':
			case 'K':
			case 'CS':
				state.stroke = sourceOf(bytes, command);
				return true;
			case 'SC':
			case 'SCN': {
				const space = state.stroke.split(' ').slice(0, 2).join(' ');
				state.stroke = `${/CS$/.test(space) ? space : ''} ${sourceOf(bytes, command)}`.trim();
				return true;
			}
		}
		return false;
	}

	private readPath(command: Command, numbers: number[], index: number): boolean {
		switch (command.op) {
			case 'm':
				this.beginSubpath(index);
				this.points.push([numbers[0], numbers[1]]);
				return true;
			case 'l':
				this.points.push([numbers[0], numbers[1]]);
				return true;
			case 'c':
				this.points.push([numbers[0], numbers[1]], [numbers[2], numbers[3]], [numbers[4], numbers[5]]);
				return true;
			case 'v':
			case 'y':
				this.points.push([numbers[0], numbers[1]], [numbers[2], numbers[3]]);
				return true;
			case 're':
				this.beginSubpath(index);
				this.points.push([numbers[0], numbers[1]], [numbers[0] + numbers[2], numbers[1] + numbers[3]]);
				return true;
			case 'h':
				return true;
			case 'W':
			case 'W*':
				this.clipsNext = true;
				return true;
			case 'S':
			case 's':
			case 'f':
			case 'F':
			case 'f*':
			case 'B':
			case 'B*':
			case 'b':
			case 'b*':
			case 'n':
				this.paintPath(index, command.op !== 'n');
				return true;
		}
		return false;
	}
	private beginSubpath(from: number): void {
		this.endSubpath();
		this.points = [];
		this.pathStart = from;
		this.subpaths.push({ from, to: from, points: this.points });
	}
	private endSubpath(): void {
		if (this.pathStart >= 0 && this.points.length) {
			this.subpaths[this.subpaths.length - 1].points = this.points;
		}
	}
	private paintPath(index: number, isDrawn: boolean): void {
		this.endSubpath();
		const { state, subpaths } = this;
		const matrix = this.toPage();
		const boxes = subpaths.map(subpath => boxOf(subpath.points.map(point => transformPoint(matrix, point[0], point[1]))));
		if (this.clipsNext && boxes.length) {
			const box: Rect = boxOf(
				boxes.flatMap(box => [
					[box[0], box[1]],
					[box[2], box[3]],
				]),
			);
			state.clip = state.clip ? overlapOf(box, state.clip) : box;
		} else if (isDrawn && !this.clipsNext) {
			subpaths.forEach((subpath, order) =>
				this.result.lines.push({
					path: this.part.path,
					from: subpath.from,
					to: (subpaths[order + 1]?.from ?? index) - 1,
					box: boxes[order],
					whole: true,
				}),
			);
		}
		this.clipsNext = false;
		this.subpaths = [];
		this.points = [];
		this.pathStart = -1;
	}

	/** Pictures and forms. */
	private readObject(command: Command, index: number): boolean {
		if (command.op === 'BI') {
			this.addInlinePicture(command.args[0] as Map<string, PdfValue>, index);
			return true;
		}
		if (command.op !== 'Do') {
			return false;
		}
		const name = command.args[0];
		const objects = name instanceof Name ? dictOf(this.part.resources, 'XObject') : undefined;
		const key = name instanceof Name ? pdfName(name.text) : undefined;
		const object = key && objects?.lookup(key);
		if (!(object instanceof PDFStream) || !key) {
			return true;
		}
		const subtype = String(object.dict.lookup(pdfName('Subtype')));
		if (subtype === '/Image') {
			this.addPicture(object.dict, (name as Name).text, objects!.get(key), index);
		} else if (subtype === '/Form' && this.depth <= 7) {
			this.readForm(object, index);
		}
		return true;
	}
	private addInlinePicture(dict: Map<string, PdfValue>, index: number): void {
		const sizeOf = (short: string, long: string) => {
			const value = dict.get(short) ?? dict.get(long);
			return typeof value === 'number' ? value : 0;
		};
		this.result.pics.push({
			path: this.part.path,
			at: index,
			m: this.toPage(),
			w: sizeOf('W', 'Width'),
			h: sizeOf('H', 'Height'),
			mask: (dict.get('IM') ?? dict.get('ImageMask')) === true,
			ink: this.currentInk(),
		});
	}
	private addPicture(dict: PDFDict, name: string, ref: PDFObject | undefined, index: number): void {
		this.result.pics.push({
			path: this.part.path,
			at: index,
			m: this.toPage(),
			name,
			ref: ref instanceof PDFRef ? ref : undefined,
			w: numberOf(dict.lookup(pdfName('Width')), 0),
			h: numberOf(dict.lookup(pdfName('Height')), 0),
			mask: String(dict.lookup(pdfName('ImageMask'))) === 'true',
			ink: this.currentInk(),
		});
	}
	private readForm(form: PDFStream, index: number): void {
		const { part, state } = this;
		const formMatrix = form.dict.lookup(pdfName('Matrix'));
		const matrix = formMatrix instanceof PDFArray && formMatrix.size() === 6 ? (numbersIn(formMatrix) as Matrix) : IDENTITY;
		const base = multiply(matrix, this.toPage());
		const bytes = bytesOf(form);
		const formBox = form.dict.lookup(pdfName('BBox'));
		const box = formBox instanceof PDFArray ? numbersIn(formBox) : undefined;
		const inner: Part = {
			path: `${part.path}${index}/`,
			bytes,
			commands: commands(bytes),
			resources: dictOf(form.dict, 'Resources') ?? part.resources,
			base,
			gaps: [],
			open: 0,
			form,
			shownBy: { path: part.path, at: index },
		};
		const start = { ...state, clip: box ? boxOf(corners(base, box[0], box[1], box[2], box[3])) : state.clip };
		new PartReader(this.result, this.faces, this.budget, inner, start, this.depth + 1).read();
	}
}

/** Everything that a page draws, with its places. */
export function read(page: PDFDict, faces: Faces): Read {
	const result: Read = { parts: new Map(), shows: [], pics: [], lines: [] };
	const resources = inherited(page, 'Resources');
	const bytes = contentOf(page);
	const part: Part = {
		path: '',
		bytes,
		commands: commands(bytes),
		resources: resources instanceof PDFDict ? resources : (page.context.obj({}) as unknown as PDFDict),
		base: IDENTITY,
		gaps: [],
		open: 0,
	};
	new PartReader(result, faces, { left: LIMIT }, part, START, 0).read();
	return result;
}
