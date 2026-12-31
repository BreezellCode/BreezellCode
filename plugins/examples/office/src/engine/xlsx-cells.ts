import type { Book } from './book';
import { Area, cellArea, MAX_COLS, parseArea } from './formula';
import { Block, blockKey, richValue, slotOf, MEMBER, T_BOOL, T_ERR, T_NUM, T_STR } from './grid';
import { itemText, pixelsOf, unescapeControls } from './ooxml';
import { runsOf } from './rich';
import type { Prop, Sheet } from './sheet';
import { detached, ERRORS, errorOf, serial } from './values';
import type { RawCell, RowsReader } from './xlsx-rows';
import { attribute, parseXml } from '../core/xml';
import { unescapeXml } from '../core/zip';

const isOn = (value: string | undefined): boolean => /^(1|true)$/.test(value ?? '');

/** Puts the rows and cells of a sheet's text into its blocks. */
export class CellsReader implements RowsReader {
	usedR = 0;
	usedC = 0;
	readonly rowProps = new Map<number, Prop>();
	/** Rows that are alike have one object. */ private readonly propsByKey = new Map<string, Prop>();
	private r = 0;
	/** The blocks of the row's band that were used last, by their column. */ private bandBlocks: Block[] = [];
	private band = -1;
	/** Formulas several cells share, by their number in the file. */ private readonly shared = new Map<string, number>();
	/** Cells that came before the formula they share. */ private readonly waiting: [r: number, c: number, sharedId: string][] = [];
	private cellsInArrays = 0;
	private readonly lookCount: number;
	constructor(
		private readonly book: Book,
		private readonly sheet: Sheet,
		private readonly xml: string,
		private readonly prefix: string,
		/** The numbers that mark formulas which may fill other cells. */ private readonly spillMarks: ReadonlySet<string>,
	) {
		this.lookCount = book.styles.looks.length;
	}

	// --- rows ---
	row(r: number, start: number, open: number): void {
		this.r = r;
		if (r >= this.usedR) {
			this.usedR = r + 1;
		}
		if (open - start < 14) {
			return;
		}
		const tag = this.xml.slice(start, open);
		if (!/\s(?:ht|hidden|customFormat|outlineLevel|collapsed)\s*=/.test(tag)) {
			return;
		}
		const valueOf = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)`).exec(tag)?.[1];
		const height = valueOf('ht');
		const hidden = isOn(valueOf('hidden'));
		const style = isOn(valueOf('customFormat')) ? +(valueOf('s') ?? 0) : 0;
		const size = height && +height !== this.sheet.baseH ? pixelsOf.row(+height) : undefined;
		const level = +(valueOf('outlineLevel') ?? 0);
		const folded = isOn(valueOf('collapsed'));
		if (size === undefined && !hidden && !style && !level && !folded) {
			return;
		}
		const key = `${size}|${hidden}|${style}|${level}|${folded}`;
		let prop = this.propsByKey.get(key);
		if (!prop) {
			prop = {
				...(size !== undefined ? { size } : {}),
				...(hidden ? { hidden } : {}),
				...(style ? { style } : {}),
				...(level ? { level } : {}),
				...(folded ? { folded } : {}),
			};
			this.propsByKey.set(key, prop);
		}
		this.rowProps.set(r, prop);
	}

	// --- cells ---
	cell(rawCell: RawCell): void {
		const { r } = this;
		const { c } = rawCell;
		const block = this.blockOfCell(c);
		const i = slotOf(r, c);
		if (c >= this.usedC) {
			this.usedC = c + 1;
		}
		block.styles[i] = rawCell.style < this.lookCount ? rawCell.style : 0;
		if (rawCell.valueOpen >= 0) {
			this.readValue(block, i, rawCell.type, this.xml.slice(rawCell.valueOpen, rawCell.valueClose));
		} else if (rawCell.textOpen >= 0) {
			const item = parseXml(`<is>${this.xml.slice(rawCell.textOpen, rawCell.textClose)}</is>`).children[0];
			const text = detached(itemText(item));
			const runs = runsOf(item);
			block.kinds[i] = T_STR;
			block.values[i] = runs ? this.book.addText(text, runs) : this.book.intern(text);
		}
		if (rawCell.type === 'e' && rawCell.formulaStart < 0) {
			/* what an older program shows as an error is a picture, or something of a kind of its own */
			const number = this.attributeOf(rawCell, 'vm');
			if (number) {
				block.values[i] = richValue(+number);
			}
		}
		if (rawCell.formulaStart >= 0) {
			const formulaId = this.readFormula(rawCell);
			if (formulaId) {
				block.formulasToFill()[i] = formulaId;
			}
		}
	}
	private blockOfCell(c: number): Block {
		const { r } = this;
		if (r >> 6 !== this.band) {
			this.band = r >> 6;
			this.bandBlocks = [];
		}
		return (this.bandBlocks[c >> 3] ??= this.blockAt(r, c));
	}
	private blockAt(r: number, c: number): Block {
		const { blocks } = this.sheet;
		const key = blockKey(r, c);
		let block = blocks.get(key);
		if (!block) {
			blocks.set(key, (block = new Block()));
		}
		return block;
	}
	private readValue(block: Block, i: number, type: string, text: string): void {
		const { book } = this;
		switch (type) {
			case 's':
				block.kinds[i] = T_STR;
				block.values[i] = +text < book.strings.length ? +text : book.intern('');
				break;
			case 'str':
				block.kinds[i] = T_STR;
				block.values[i] = book.intern(detached(unescapeControls(unescapeXml(text))));
				break;
			case 'b':
				block.kinds[i] = T_BOOL;
				block.values[i] = +text ? 1 : 0;
				break;
			case 'e':
				block.kinds[i] = T_ERR;
				block.values[i] = ERRORS.indexOf(errorOf(text));
				break;
			case 'd':
				block.kinds[i] = T_NUM;
				block.values[i] = dateNumber(text, book.y1904);
				break;
			default: {
				const number = Number(text);
				if (text && Number.isFinite(number)) {
					block.kinds[i] = T_NUM;
					block.values[i] = number;
				}
			}
		}
	}

	// --- formulas ---
	/** The number of the cell's formula; 0 when there is none, or none yet. */
	private readFormula(rawCell: RawCell): number {
		const { xml, r } = this;
		const { c, formulaStart, formulaOpen, formulaClose } = rawCell;
		const text = formulaOpen === formulaClose ? '' : unescapeXml(xml.slice(formulaOpen, formulaClose));
		const templateId = () => this.book.templates.of(text, r, c).id;
		const hasAttributes = formulaOpen - formulaStart > 5 + this.prefix.length;
		const element = hasAttributes ? parseXml(xml.slice(formulaStart, rawCell.formulaEnd)).children[0] : undefined;
		const type = attribute(element, 't');
		if (type === 'array' || type === 'dataTable') {
			const area = parseArea(attribute(element, 'ref') ?? '') ?? cellArea(r, c);
			if (!this.makeArray(area, type, rawCell)) {
				return 0;
			}
			return type === 'array' && text ? -templateId() : MEMBER;
		}
		if (type === 'shared') {
			return this.sharedFormula(attribute(element, 'si') ?? '', c, text ? templateId() : undefined);
		}
		return text ? templateId() : 0;
	}
	/** Notes an array formula or a data table and marks its cells; false when it is larger than the plugin takes. */
	private makeArray(area: Area, type: 'array' | 'dataTable', rawCell: RawCell): boolean {
		const { sheet, r } = this;
		const { c } = rawCell;
		const h = area.r2 - area.r1 + 1;
		const w = area.c2 - area.c1 + 1;
		if (h * w > 2e6) {
			return false;
		}
		this.cellsInArrays += h * w;
		if (this.cellsInArrays > 8e6) {
			return false;
		}
		const canSpill = type === 'array' && this.spillMarks.size > 0 && this.spillMarks.has(this.attributeOf(rawCell, 'cm') ?? '');
		sheet.arrays.set(r * MAX_COLS + c, canSpill ? { ...cellArea(r, c), spill: { h, w } } : { ...area, table: type === 'dataTable' });
		for (let row = area.r1; row <= area.r2; row++) {
			for (let col = area.c1; col <= area.c2; col++) {
				this.blockAt(row, col).formulasToFill()[slotOf(row, col)] = MEMBER;
			}
		}
		this.usedR = Math.max(this.usedR, area.r2 + 1);
		this.usedC = Math.max(this.usedC, area.c2 + 1);
		return true;
	}
	/** `cm` marks a formula that fills cells, `vm` a value of another kind. */
	private attributeOf(rawCell: RawCell, name: 'cm' | 'vm'): string | undefined {
		return new RegExp(`\\s${name}\\s*=\\s*["'](\\d+)`).exec(this.xml.slice(rawCell.start, rawCell.open))?.[1];
	}
	/** The formula cells share; `own`: this is the cell that has its text. */
	private sharedFormula(sharedId: string, c: number, own: number | undefined): number {
		if (own !== undefined) {
			this.shared.set(sharedId, own);
			return own;
		}
		const formulaId = this.shared.get(sharedId) ?? 0;
		if (!formulaId) {
			this.waiting.push([this.r, c, sharedId]);
		}
		return formulaId;
	}
	/** Gives cells that came before the formula they share that formula; to be called after the last row. */
	finish(): void {
		for (const [r, c, sharedId] of this.waiting) {
			const formulaId = this.shared.get(sharedId);
			const block = this.sheet.blocks.get(blockKey(r, c));
			if (formulaId && block) {
				block.formulasToFill()[slotOf(r, c)] = formulaId;
			}
		}
	}
}
/** A date the file has as text (`2024-05-01T12:00:00`), as a number of days. */
function dateNumber(text: string, y1904: boolean): number {
	const match = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d(?:\.\d+)?))?)?/.exec(text);
	return match
		? serial(+match[1], +match[2], +match[3]) +
				(+(match[4] ?? 0) * 3600 + +(match[5] ?? 0) * 60 + +(match[6] ?? 0)) / 86400 -
				(y1904 ? 1462 : 0)
		: 0;
}
