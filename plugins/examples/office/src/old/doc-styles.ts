import { Change, forEachChange, i32, NO_BYTES, slice, u16, u32, u8 } from './doc-bytes';
import { DocFile } from './doc-file';
import { changeLetters, Font } from './doc-letters';
import { changeParagraph } from './doc-paragraphs';
import { readRow } from './doc-rows';
import type { DocxOut, Level, WordStyle } from './docx-out';
import { propsXml, Props } from './docx-props';
import { Row } from './docx-table';
import { LATER_STYLE_NAMES, numberFormat, STYLE_NAMES, styleName } from './word-names';

const FAMILIES = ['auto', 'roman', 'swiss', 'modern', 'script', 'decorative'];
const TABLE_PARTS = [
	'firstRow',
	'lastRow',
	'firstCol',
	'lastCol',
	'band1Vert',
	'band2Vert',
	'band1Horz',
	'band2Horz',
	'neCell',
	'nwCell',
	'seCell',
	'swCell',
];

interface Style {
	id: string;
	/** 1 for paragraphs, 2 for letters, 3 for tables, 0 for none. */ type: number;
	based: number;
	paragraphProps: Props;
	runProps: Props;
}
interface Definition {
	bytes: Buffer;
	name: string;
}
/** What a table style says for its first row, its bands and so on: what differs there. */
interface PartChanges {
	row: Change[];
	paragraphProps: Props;
	runProps: Props;
}

/** The fonts, styles and lists of an old Word file, which it names by their numbers. */
export class Styles {
	readonly fonts: Font[] = [];
	readonly list: Style[] = [];
	/** The numberings of the new document by their numbers in the old one. */
	readonly numberings = new Map<number, number>();

	constructor(
		private readonly file: DocFile,
		private readonly out: DocxOut,
	) {}
	read(): void {
		this.readFonts();
		const definitions = this.readNames();
		this.readLists();
		this.readStyles(definitions);
	}
	readonly tableStyle = (index: number): string | undefined => (this.list[index]?.type === 3 ? this.list[index].id : undefined);
	/** What the style and those it is based on say about a switch. */
	isOn(style: number, property: string): boolean {
		let current = this.list[style];
		for (let depth = 0; current && depth < 20; depth++) {
			const value = current.paragraphProps[property] ?? current.runProps[property];
			if (value !== undefined) {
				return typeof value === 'string' || value.val !== 0;
			}
			current = this.list[current.based];
		}
		return false;
	}
	private readFonts(): void {
		const bytes = this.file.table(15);
		const count = u16(bytes, 0);
		let offset = 4;
		for (let index = 0; index < count && offset < bytes.length; index++) {
			const length = bytes[offset];
			const entry = slice(bytes, offset + 1, length);
			const name = slice(entry, 39, length).toString('utf16le').split('\0')[0];
			this.fonts.push({ name: name.slice(0, 64), pictures: entry[3] === 2 });
			if (name) {
				this.out.fonts.set(name.slice(0, 64), {
					family: FAMILIES[(entry[0] >> 4) & 7],
					charset: entry[3],
					fixed: entry[0] & 3 ? (entry[0] & 3) === 1 : undefined,
				});
			}
			offset += length + 1;
		}
	}

	// styles
	private readNames(): Definition[] {
		const bytes = this.file.table(1);
		const count = Math.min(4095, u16(bytes, 2));
		const baseSize = u16(bytes, 4);
		const definitions: Definition[] = [];
		let offset = 2 + u16(bytes, 0);
		for (let index = 0; index < count && offset + 2 <= bytes.length; index++) {
			const size = u16(bytes, offset);
			const definition = slice(bytes, offset + 2, size);
			const builtInId = u16(definition, 0) & 0xfff;
			let name = '';
			if (definition.length > baseSize + 2) {
				name = slice(definition, baseSize + 2, u16(definition, baseSize) * 2).toString('utf16le');
			}
			name = STYLE_NAMES[builtInId] ?? LATER_STYLE_NAMES[builtInId] ?? styleName(name.split(',')[0]);
			definitions.push({ bytes: definition, name });
			this.list.push({
				id: definition.length ? this.out.styleId(name || `Style${index}`) : '',
				type: definition.length ? u16(definition, 2) & 15 : 0,
				based: u16(definition, 2) >> 4,
				paragraphProps: {},
				runProps: {},
			});
			offset += 2 + size + (size & 1);
		}
		return definitions;
	}
	private readStyles(definitions: Definition[]): void {
		const bytes = this.file.table(1);
		const baseSize = u16(bytes, 4);
		const defaultFont = (index: number) => this.fonts[u16(bytes, 14 + index * 2)]?.name;
		const ascii = defaultFont(0) ?? 'Times New Roman';
		this.out.defaults = {
			p: { widowControl: { val: 0 } },
			r: {
				rFonts: { ascii, eastAsia: defaultFont(1) ?? ascii, hAnsi: defaultFont(2) ?? ascii, cs: ascii },
				sz: { val: 20 },
				szCs: { val: 20 },
			},
		};
		definitions.forEach((definition, index) => this.readStyle(definition, index, baseSize));
	}
	private readStyle({ bytes: definition, name }: Definition, index: number, baseSize: number): void {
		const style = this.list[index];
		const kind = { 1: 'paragraph', 2: 'character', 3: 'table' }[style.type] as WordStyle['type'] | undefined;
		if (!kind) {
			return;
		}
		let offset = baseSize + 4 + u16(definition, baseSize) * 2;
		const nextChanges = (): Buffer => {
			offset += offset & 1;
			const length = u16(definition, offset);
			const changes = slice(definition, offset + 2, length);
			offset += 2 + length;
			return changes;
		};
		const tableChanges = kind === 'table' ? nextChanges() : NO_BYTES;
		const paragraphChanges = kind === 'character' ? NO_BYTES : nextChanges();
		const letterChanges = nextChanges();
		const parts = new Map<number, PartChanges>();
		const partOf = (operand: Buffer) => {
			const bit = u16(operand, 0);
			let found = parts.get(bit);
			if (!found) {
				found = { row: [], paragraphProps: {}, runProps: {} };
				parts.set(bit, found);
			}
			return found;
		};
		const wholeTable: Change[] = [];
		forEachChange(tableChanges, (code, operand) => {
			if (code === 0xd66a) {
				const target = partOf(operand);
				forEachChange(operand.subarray(2), (code, operand) => target.row.push([code, operand]));
			} else {
				wholeTable.push([code, operand]);
			}
		});
		forEachChange(paragraphChanges.subarray(2), (code, operand) => {
			if (code === 0xc666) {
				const target = partOf(operand);
				forEachChange(operand.subarray(2), (code, operand) =>
					changeParagraph(code, operand, target.paragraphProps, this.numberings),
				);
			} else {
				changeParagraph(code, operand, style.paragraphProps, this.numberings);
			}
		});
		forEachChange(letterChanges, (code, operand) => {
			if (code === 0xca85) {
				const target = partOf(operand);
				forEachChange(operand.subarray(2), (code, operand) => changeLetters(code, operand, target.runProps, this.fonts));
			} else {
				changeLetters(code, operand, style.runProps, this.fonts);
			}
		});
		const styleIdOf = (other: number) => (other !== index && this.list[other]?.type === style.type ? this.list[other].id : undefined);
		const hasFlags = baseSize >= 18;
		const flags = u16(definition, 8);
		const link = hasFlags ? u16(definition, 10) & 0xfff : 0;
		const linked = link && this.list[link];
		this.out.addStyle({
			id: style.id,
			name: name || style.id,
			type: kind,
			isDefault: index === (kind === 'paragraph' ? 0 : kind === 'character' ? 10 : 11),
			basedOn: styleIdOf(style.based),
			next: kind === 'paragraph' ? styleIdOf(u16(definition, 4) >> 4) : undefined,
			link: linked && linked.type + style.type === 3 ? linked.id : undefined,
			isHidden: !!(flags & 0x102),
			isQuick: hasFlags && flags & 0x1000 ? true : undefined,
			paragraphProps: style.paragraphProps,
			runProps: style.runProps,
			tableProps: kind === 'table' ? readRow(wholeTable, this.tableStyle).tableProps : undefined,
			tablePartsXml: [...parts].map(([bit, changes]) => this.tablePartXml(bit, changes)).join(''),
		});
	}
	private tablePartXml(bit: number, changes: PartChanges): string {
		const partName = TABLE_PARTS[Math.log2(bit)];
		const rowLook = readRow(changes.row, this.tableStyle);
		const paragraphXml = propsXml(changes.paragraphProps, 'p');
		const runXml = propsXml(changes.runProps, 'r');
		const cellXml = propsXml(cellPropsOf(rowLook), 'c');
		return partName
			? `<w:tblStylePr w:type="${partName}">${paragraphXml ? `<w:pPr>${paragraphXml}</w:pPr>` : ''}${runXml ? `<w:rPr>${runXml}</w:rPr>` : ''}${cellXml ? `<w:tcPr>${cellXml}</w:tcPr>` : ''}</w:tblStylePr>`
			: '';
	}

	// lists
	private readLevel(bytes: Buffer, offset: number): { level: Level; next: number } {
		const flags = u8(bytes, offset + 5);
		const letterSize = u8(bytes, offset + 24);
		const paragraphSize = u8(bytes, offset + 25);
		const paragraphProps: Props = {};
		const runProps: Props = {};
		const start = offset + 28;
		const textLength = u16(bytes, start + paragraphSize + letterSize);
		forEachChange(slice(bytes, start, paragraphSize), (code, operand) => {
			if (code !== 0x460b && code !== 0x260a) {
				changeParagraph(code, operand, paragraphProps, this.numberings);
			}
		});
		forEachChange(slice(bytes, start + paragraphSize, letterSize), (code, operand) =>
			changeLetters(code, operand, runProps, this.fonts),
		);
		const text = slice(bytes, start + paragraphSize + letterSize + 2, textLength * 2)
			.toString('utf16le')
			.replace(/[\0-\u0008]/g, char => `%${char.charCodeAt(0) + 1}`);
		return {
			level: {
				start: i32(bytes, offset),
				format: numberFormat(u8(bytes, offset + 4)),
				text,
				alignment: ['left', 'center', 'right'][flags & 3] ?? 'left',
				followedBy: ['tab', 'space', 'nothing'][u8(bytes, offset + 15)],
				isLegal: !!(flags & 4),
				restart: flags & 8 ? u8(bytes, offset + 26) : undefined,
				paragraphProps: paragraphProps,
				runProps: runProps,
			},
			next: start + paragraphSize + letterSize + 2 + textLength * 2,
		};
	}
	private readLists(): void {
		const listTable = u32(this.file.main, 154 + 73 * 8);
		const size = u32(this.file.main, 158 + 73 * 8);
		const count = size ? Math.min(u16(this.file.tables, listTable), Math.floor(size / 28)) : 0;
		const definitions = new Map<number, { levels: Level[]; out?: number }>();
		let offset = listTable + 2 + count * 28; // the levels lie behind the list of lists, which does not count them
		for (let index = 0; index < count && offset < this.file.tables.length; index++) {
			const header = listTable + 2 + index * 28;
			const levels: Level[] = [];
			const levelCount = u8(this.file.tables, header + 26) & 1 ? 1 : 9;
			for (let levelIndex = 0; levelIndex < levelCount && offset < this.file.tables.length; levelIndex++) {
				const read = this.readLevel(this.file.tables, offset);
				const style = u16(this.file.tables, header + 8 + levelIndex * 2);
				levels.push(read.level);
				offset = read.next;
				if (this.list[style]?.type === 1) {
					read.level.style = this.list[style].id;
				}
			}
			definitions.set(i32(this.file.tables, header), { levels });
		}
		const overrideTable = this.file.table(74);
		const overrideCount = Math.min(u32(overrideTable, 0), Math.floor(overrideTable.length / 16));
		offset = 4 + overrideCount * 16;
		for (let index = 0; index < overrideCount; index++) {
			const header = 4 + index * 16;
			const list = definitions.get(i32(overrideTable, header));
			const overrides: { level: number; start?: number; as?: Level }[] = [];
			let remaining = u8(overrideTable, header + 12);
			offset += 4;
			for (; remaining > 0 && offset + 8 <= overrideTable.length; remaining--) {
				const start = i32(overrideTable, offset);
				const flags = u32(overrideTable, offset + 4);
				const level = flags & 15;
				offset += 8;
				let newLevel: Level | undefined;
				if (flags & 32) {
					const read = this.readLevel(overrideTable, offset);
					newLevel = read.level;
					offset = read.next;
				}
				if (level < 9 && flags & 48) {
					overrides.push({ level, start: flags & 16 ? (newLevel?.start ?? start) : undefined, as: newLevel });
				}
			}
			if (list?.levels.length) {
				this.numberings.set(index + 1, this.out.addNumbering((list.out ??= this.out.addList(list.levels)), overrides));
			}
		}
	}
}
/** The look of cells that a table style gives a part of the table. */
const cellPropsOf = (row: Row): Props => {
	const result: Props = {};
	for (const key in row.tableProps) {
		if (key.startsWith('tblBorders/')) {
			result[`tc${key.slice(3)}`] = row.tableProps[key];
		}
	}
	if (row.tableProps.shd) {
		result.shd = row.tableProps.shd;
	}
	return result;
};
