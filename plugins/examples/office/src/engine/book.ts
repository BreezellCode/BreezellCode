import { Problem } from '../core/problem';
import { Calculation, Wait } from './calculation';
import { doEdit } from './edits';
import { show } from './format';
import { Area, areaOf, cellArea, cellName, covers, MAX_COLS, MAX_ROWS, Names, Template, Templates, Token } from './formula';
import {
	Block,
	blockKey,
	slotOf,
	KIND,
	MEMBER,
	RECALCULATED,
	SET,
	SLOTS,
	STALE,
	T_BOOL,
	T_EMPTY,
	T_ERR,
	T_NUM,
	T_STR,
	WAITS,
	richValueOf,
} from './grid';
import { growTables } from './tables';
import { followHeadings } from './names';
import type { SheetOp } from './ops';
import { Meta, Named, newMeta, Place, Sheet, shownAt, Spread, Table } from './sheet';
import { forPeople } from './spelling';
import { spills } from './spill';
import { changedCells, noteBefore, Step, swapStep } from './steps';
import { Styles } from './styles';
import { editedText, readTyped, Typed, typedFormula } from './typing';
import { ERRORS, isMany, Many, One, VALUE } from './values';
import { retypedRuns, Runs } from './rich';

export class Book implements Names {
	sheets: Sheet[] = [];
	strings: string[] = [];
	private pool?: Map<string, number>;
	/** How many of them the file has in its own list; cells may name those by their number. */ textsInFile = 0;
	/** The texts with looks of their own inside; never taken for typed text. */ readonly rich = new Map<number, Runs>();
	/** The parts of the pictures that fill cells: by the name a formula of WPS gives (`DISPIMG`), or by the number of Excel (`#1`). */
	cellPictures: ReadonlyMap<string, string> = new Map();
	names: readonly Named[] = [];
	tables: readonly Table[] = [];
	styles = new Styles();
	y1904 = false;
	/** The number the last new sheet got. */ ids = 0;
	/** The language of what is being typed. */ lang?: string;
	readonly templates = new Templates(this);
	readonly calculation = new Calculation(this);
	now = 0;
	/** The edit that is being done. */ step?: Step;
	private readonly done: Step[] = [];
	private readonly undone: Step[] = [];
	/** The file holds only values, no formulas (csv). */ flat = false;
	/** The file allows formulas that go round in a circle; their values are kept. */ circles = false;
	/** Its sheets may not be added, named or moved. */ fixed = false;
	/** Who wrote in conversations, by their number in the file. */ readonly people = new Map<string, string>();

	// --- reading ---
	sheetId(name: string): number | undefined {
		const lowerName = name.toLowerCase();
		return this.sheets.find(sheet => sheet.name.toLowerCase() === lowerName)?.id;
	}
	sheetName(id: number): string | undefined {
		return this.sheets.find(sheet => sheet.id === id)?.name;
	}
	/** The number the next new sheet gets. */
	get nextId(): number {
		return this.ids + 1;
	}
	sheet(id: number): Sheet {
		const sheet = this.sheets.find(x => x.id === id);
		if (!sheet) {
			throw new Problem('noSheet');
		}
		return sheet;
	}
	addSheet(name: string, meta: Meta = newMeta()): Sheet {
		const sheet = new Sheet(++this.ids, name, meta);
		this.sheets.push(sheet);
		return sheet;
	}
	block(sheet: Sheet, r: number, c: number): [Block, number] | undefined {
		const keptRow = sheet.meta.rows.keptAt(r);
		const keptCol = sheet.meta.cols.keptAt(c);
		const block = sheet.blocks.get(blockKey(keptRow, keptCol));
		return block && [block, slotOf(keptRow, keptCol)];
	}
	decode(block: Block, i: number): One {
		switch (block.kinds[i] & KIND) {
			case T_NUM:
				return block.values[i];
			case T_STR:
				return this.strings[block.values[i]];
			case T_BOOL:
				return block.values[i] === 1;
			case T_ERR:
				return ERRORS[block.values[i]] ?? VALUE;
			default:
				return null;
		}
	}
	value(sheet: Sheet, r: number, c: number): One {
		const found = this.block(sheet, r, c);
		return found ? this.decode(found[0], found[1]) : null;
	}
	/** The template of a formula by its number in a block: below 0 for one that may fill more cells. */
	templateOf(formulaId: number): Template {
		return this.templates.get(formulaId < 0 ? -formulaId : formulaId);
	}
	formula(sheet: Sheet, r: number, c: number): string | undefined {
		const found = this.block(sheet, r, c);
		const formulaId = found?.[0].formulas?.[found[1]];
		return !formulaId || formulaId === MEMBER ? undefined : this.templateOf(formulaId).text(r, c);
	}
	/** The array a cell belongs to, as it shows. */
	arrayAt(sheet: Sheet, r: number, c: number): (Area & { table?: boolean; spill?: boolean }) | undefined {
		const found = this.block(sheet, r, c);
		const formulaId = found?.[0].formulas?.[found[1]] ?? 0;
		if (formulaId >= 0) {
			return undefined;
		}
		const { rows, cols } = sheet.meta;
		const keptRow = rows.keptAt(r);
		const keptCol = cols.keptAt(c);
		if (formulaId !== MEMBER) {
			const spread = sheet.arrays.get(keptRow * MAX_COLS + keptCol);
			return spread && this.spreadArea(sheet, spread);
		}
		for (const spread of sheet.arrays.values()) {
			if (
				spread.spill
					? spread.spill.h * spread.spill.w > 1 && this.isLive(sheet, spread)
					: keptRow >= spread.r1 && keptRow <= spread.r2 && keptCol >= spread.c1 && keptCol <= spread.c2
			) {
				const area = this.spreadArea(sheet, spread);
				if (r >= area.r1 && r <= area.r2 && c >= area.c1 && c <= area.c2) {
					return area;
				}
			}
		}
		return undefined;
	}
	spreadArea(sheet: Sheet, spread: Spread): Area & { table?: boolean; spill?: boolean } {
		const { rows, cols } = sheet.meta;
		const r = rows.shownAt(spread.r1);
		const c = cols.shownAt(spread.c1);
		return spread.spill
			? { r1: r, c1: c, r2: r + spread.spill.h - 1, c2: c + spread.spill.w - 1, spill: true }
			: { r1: r, c1: c, r2: rows.shownAt(spread.r2), c2: cols.shownAt(spread.c2), table: spread.table };
	}
	/** Whether the first cell of an array still has its formula. */
	isLive(sheet: Sheet, spread: Area): boolean {
		const formulaId = sheet.blocks.get(blockKey(spread.r1, spread.c1))?.formulas?.[slotOf(spread.r1, spread.c1)] ?? 0;
		return formulaId < 0 && formulaId !== MEMBER;
	}
	/** The cells that hold what one formula filled them with. */
	spilled(sheet: Sheet, r: number, c: number): Many | undefined {
		this.need(sheet, r, c);
		const a = this.arrayAt(sheet, r, c);
		return a?.spill && a.r1 === r && a.c1 === c ? this.cells(sheet, a) : undefined;
	}
	/** Whether the engine leaves this formula's value as the file has it. */
	keeps(sheet: Sheet, r: number, c: number): boolean {
		const found = this.block(sheet, r, c);
		const formulaId = found?.[0].formulas?.[found[1]] ?? 0;
		return formulaId === MEMBER || (formulaId !== 0 && !this.calculation.canRead(this.templateOf(formulaId)));
	}
	styleAt(sheet: Sheet, r: number, c: number): number {
		const found = this.block(sheet, r, c);
		const ownStyle = found?.[0].styles[found[1]];
		return ownStyle || (found && found[0].kinds[found[1]] & KIND)
			? (ownStyle ?? 0)
			: (sheet.meta.rowProps.get(sheet.meta.rows.keptAt(r))?.style ?? sheet.meta.colProps.get(sheet.meta.cols.keptAt(c))?.style ?? 0);
	}
	/** The number format of a cell; undefined when it has none of its own. */
	formatAt(sheet: Sheet, r: number, c: number): string | undefined {
		return this.styles.looks[this.styleAt(sheet, r, c)]?.fmt;
	}
	/** What the cell editor starts with. */
	input(sheet: Sheet, r: number, c: number): string {
		const formula = this.formula(sheet, r, c);
		if (formula !== undefined) {
			return `=${forPeople(formula)}`;
		}
		const value = this.value(sheet, r, c);
		const format = this.formatAt(sheet, r, c) ?? 'General';
		if (typeof value !== 'string') {
			return editedText(value, format, this.y1904);
		}
		return !this.flat && format !== '@' && (/^[=']/.test(value) || this.read(value).v !== value) ? `'${value}` : value;
	}
	/** What is typed now means, in the language it is typed in. */
	read(text: string): Typed {
		return readTyped(text, this.y1904, this.lang);
	}

	// --- writing (only while a step is open, or while a file is read) ---
	/** What was made of cells for many formulas that look into the same ones; gone as soon as anything changes. */
	private readonly made = new Map<string, { uses: number; x?: unknown }>();
	keep<T>(values: Many, what: string, make: () => T, after = 3): T | undefined {
		if (!values.at) {
			return undefined;
		}
		const key = `${what} ${values.at.s} ${values.at.r1} ${values.at.c1} ${values.rows} ${values.cols}`;
		let entry = this.made.get(key);
		if (!entry) {
			this.made.set(key, (entry = { uses: 0 }));
		}
		if (entry.x === undefined) {
			if (entry.uses++ < after) {
				return undefined;
			}
			entry.x = make();
		}
		return entry.x as T;
	}
	forgetMade(): void {
		this.made.clear();
	}
	/** The block of a kept place that is to be changed; what it holds now is noted for undo. */
	writable(sheet: Sheet, keptRow: number, keptCol: number): Block {
		if (this.made.size) {
			this.made.clear();
		}
		const key = blockKey(keptRow, keptCol);
		let block = sheet.blocks.get(key);
		if (this.step) {
			noteBefore(this.step.blocks, sheet, key, () => block?.copy());
		}
		if (!block) {
			sheet.blocks.set(key, (block = new Block()));
		}
		(block.touchedRows ??= new Uint8Array(64))[keptRow & 63] = 1;
		return block;
	}
	/** The block of a cell that is to be changed, and the cell's slot in it. */
	writableCell(sheet: Sheet, r: number, c: number): [Block, number] {
		const keptRow = sheet.meta.rows.keptAt(r);
		const keptCol = sheet.meta.cols.keptAt(c);
		return [this.writable(sheet, keptRow, keptCol), slotOf(keptRow, keptCol)];
	}
	meta(sheet: Sheet, part: Partial<Meta>): void {
		if (this.step && !this.step.metas.has(sheet)) {
			this.step.metas.set(sheet, sheet.meta);
		}
		sheet.meta = { ...sheet.meta, ...part };
		this.made.clear();
	}
	putNames(names: readonly Named[]): void {
		if (this.step) {
			this.step.names ??= this.names;
		}
		this.names = names;
	}
	putTables(tables: readonly Table[]): void {
		if (this.step) {
			this.step.tables ??= this.tables;
		}
		this.tables = tables;
	}
	/** Puts a text into the list even when it is there already; `runs`: the looks inside. */
	addText(text: string, runs?: Runs): number {
		if (runs) {
			this.rich.set(this.strings.length, runs);
		}
		return this.strings.push(text) - 1;
	}
	/** The number of a new text that keeps the looks an older one has inside; undefined when none are left. */
	retypedText(old: number | undefined, text: One): number | undefined {
		const oldRuns = old === undefined ? undefined : this.rich.get(old);
		const runs = oldRuns && typeof text === 'string' ? retypedRuns(oldRuns, this.strings[old!], text) : undefined;
		return runs && this.addText(text as string, runs);
	}
	/** The looks inside a cell's text, when it has any. */
	runsAt(sheet: Sheet, r: number, c: number): Runs | undefined {
		const found = this.rich.size ? this.block(sheet, r, c) : undefined;
		return found && (found[0].kinds[found[1]] & KIND) === T_STR && !found[0].formulas?.[found[1]]
			? this.rich.get(found[0].values[found[1]])
			: undefined;
	}
	/** Gives a cell's text other looks inside, or none; the text stays. */
	putRuns(sheet: Sheet, r: number, c: number, runs: Runs | undefined): void {
		const [block, i] = this.writableCell(sheet, r, c);
		const text = this.strings[block.values[i]];
		block.values[i] = runs ? this.addText(text, runs) : this.intern(text);
		block.kinds[i] |= SET;
	}
	/** The picture that fills a cell in place of its value: its part of the file. */
	pictureAt(sheet: Sheet, r: number, c: number): string | undefined {
		const found = this.cellPictures.size ? this.block(sheet, r, c) : undefined;
		if (!found) {
			return undefined;
		}
		const [block, i] = found;
		const number = richValueOf(block, i);
		if (number !== undefined) {
			return this.cellPictures.get(`#${number}`);
		}
		const text = (block.kinds[i] & KIND) === T_STR ? this.strings[block.values[i]] : '';
		const name = /^=(?:_xlfn\.)?DISPIMG\("([^"]+)"/i.exec(text)?.[1];
		return name === undefined ? undefined : this.cellPictures.get(name);
	}
	intern(text: string): number {
		if (!this.pool) {
			this.pool = new Map();
			for (let k = this.strings.length - 1; k >= 0; k--) {
				if (!this.rich.has(k)) {
					this.pool.set(this.strings[k], k);
				}
			}
		}
		let index = this.pool.get(text);
		if (index === undefined) {
			index = this.strings.length;
			this.strings.push(text);
			this.pool.set(text, index);
		}
		return index;
	}
	encode(block: Block, i: number, value: One, flags: number): void {
		if (value === null) {
			block.kinds[i] = T_EMPTY | flags;
			block.values[i] = 0;
		} else if (typeof value === 'number') {
			block.kinds[i] = T_NUM | flags;
			block.values[i] = value;
		} else if (typeof value === 'string') {
			block.kinds[i] = T_STR | flags;
			block.values[i] = this.intern(value);
		} else if (typeof value === 'boolean') {
			block.kinds[i] = T_BOOL | flags;
			block.values[i] = value ? 1 : 0;
		} else {
			block.kinds[i] = T_ERR | flags;
			block.values[i] = Math.max(0, ERRORS.indexOf(value));
		}
	}
	growUsed(sheet: Sheet, r: number, c: number): void {
		if (r >= sheet.meta.usedR || c >= sheet.meta.usedC) {
			this.meta(sheet, { usedR: Math.max(sheet.meta.usedR, r + 1), usedC: Math.max(sheet.meta.usedC, c + 1) });
		}
	}
	/** Refuses a change of a cell that is locked, off the sheet or a part of an array, unless all of the array is in `whole`. */
	checkWritable(sheet: Sheet, r: number, c: number, whole?: Area): void {
		if (sheet.meta.guard && !this.styles.looks[this.styleAt(sheet, r, c)]?.open) {
			throw new Problem('sheetLocked', sheet.name);
		}
		if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) {
			throw new Problem('offSheet');
		}
		const array = this.arrayAt(sheet, r, c);
		if (array && !array.spill && (array.r1 !== array.r2 || array.c1 !== array.c2) && !(whole && covers(whole, array))) {
			throw new Problem('partOfArray', cellName(r, c));
		}
	}
	setSpread(sheet: Sheet, key: number, spread: Spread | undefined): void {
		if (this.step) {
			noteBefore((this.step.spreads ??= new Map()), sheet, key, () => sheet.arrays.get(key));
		}
		if (!spread) {
			sheet.arrays.delete(key);
			return;
		}
		sheet.arrays.set(key, spread);
		const keptRow = Math.floor(key / MAX_COLS);
		const keptCol = key % MAX_COLS;
		this.writable(sheet, keptRow, keptCol).kinds[slotOf(keptRow, keptCol)] |= RECALCULATED;
	}
	/** Notes a formula that may fill more cells, before it is worked out. */
	startSpill(sheet: Sheet, keptRow: number, keptCol: number): void {
		this.setSpread(sheet, keptRow * MAX_COLS + keptCol, {
			r1: keptRow,
			c1: keptCol,
			r2: keptRow,
			c2: keptCol,
			spill: { h: 1, w: 1 },
		});
	}
	/** Empties the cells a formula has filled besides its own. */
	emptySpill(sheet: Sheet, keptRow: number, keptCol: number, size?: Spread['spill']): void {
		const key = keptRow * MAX_COLS + keptCol;
		const spread = sheet.arrays.get(key);
		if (!spread?.spill) {
			return;
		}
		const area = this.spreadArea(sheet, spread);
		if (area.r1 >= 0 && area.c1 >= 0 && (area.r1 !== area.r2 || area.c1 !== area.c2)) {
			for (let r = area.r1; r <= area.r2; r++) {
				for (let c = area.c1; c <= area.c2; c++) {
					if (r === area.r1 && c === area.c1) {
						continue;
					}
					const member = this.block(sheet, r, c);
					if (member?.[0].formulas?.[member[1]] === MEMBER) {
						const [block, i] = this.writableCell(sheet, r, c);
						block.formulas![i] = 0;
						block.kinds[i] = SET;
						block.values[i] = 0;
					}
				}
			}
			this.calculation.changed(sheet, area, key);
		}
		this.setSpread(sheet, key, size && { ...spread, spill: size });
	}
	/** Empties what the formula of a slot has filled besides its own cell, when it is one that fills cells. */
	private clearSpillOf(sheet: Sheet, block: Block, i: number, r: number, c: number): void {
		const formulaId = block.formulas?.[i] ?? 0;
		if (formulaId < 0 && formulaId !== MEMBER) {
			this.emptySpill(sheet, sheet.meta.rows.keptAt(r), sheet.meta.cols.keptAt(c));
		}
	}
	putCell(sheet: Sheet, r: number, c: number, value: One, template?: Template, style?: number, textIndex?: number, spill = false): void {
		const [block, i] = this.writableCell(sheet, r, c);
		this.clearSpillOf(sheet, block, i, r, c);
		if (style !== undefined) {
			block.styles[i] = style;
		} else if (!block.styles[i] && !(block.kinds[i] & KIND)) {
			block.styles[i] = this.styleAt(sheet, r, c);
		}
		this.encode(block, i, value, SET);
		if (textIndex !== undefined && !template) {
			block.values[i] = textIndex;
		}
		if (template) {
			block.formulasToFill()[i] = spill ? -template.id : template.id;
			if (spill) {
				this.startSpill(sheet, sheet.meta.rows.keptAt(r), sheet.meta.cols.keptAt(c));
			}
			block.kinds[i] |= RECALCULATED;
			this.calculation.noteUse(sheet, template, r, c);
		} else if (block.formulas) {
			block.formulas[i] = 0;
		}
		this.growUsed(sheet, r, c);
	}
	/** Empties a cell and keeps its look. */
	clearCell(sheet: Sheet, r: number, c: number): void {
		const [block, i] = this.writableCell(sheet, r, c);
		this.clearSpillOf(sheet, block, i, r, c);
		block.kinds[i] = SET;
		block.values[i] = 0;
		if (block.formulas) {
			block.formulas[i] = 0;
		}
	}
	/** Puts in what was typed or given; a number stays a number, text is read as Excel reads typing. `looks`: those inside the new text, where they are known; otherwise what stays of the old text keeps its own. */
	enter(sheet: Sheet, r: number, c: number, value: string | number | boolean | null, all?: Area, looks?: Runs): void {
		this.checkWritable(sheet, r, c, all);
		const style = this.styleAt(sheet, r, c);
		const format = this.styles.looks[style]?.fmt ?? 'General';
		const area = cellArea(r, c);
		if (typeof value === 'string' && value.length > 1 && value[0] === '=' && format !== '@') {
			const template = typedFormula(this.templates, value.slice(1).trim(), r, c);
			if (!template) {
				throw new Problem('badFormula', value.length > 80 ? `${value.slice(0, 80)}…` : value);
			}
			this.putCell(sheet, r, c, null, template, undefined, undefined, spills(this, template.tree!, sheet.id));
			this.calculation.changed(sheet, area);
			this.calculation.queue(sheet, r, c);
			return;
		}
		if (typeof value === 'string' && value.length > 32767) {
			throw new Problem('cellTooLong');
		}
		const parsed: Typed =
			typeof value !== 'string' ? { v: value } : format === '@' ? { v: value === '' ? null : value } : this.read(value);
		const oldRuns = typeof parsed.v === 'string' ? (looks ?? this.runsAt(sheet, r, c)) : undefined;
		const runs = oldRuns && (looks ?? retypedRuns(oldRuns, this.value(sheet, r, c) as string, parsed.v as string));
		this.putCell(
			sheet,
			r,
			c,
			parsed.v,
			undefined,
			parsed.fmt && format === 'General' ? this.styles.with(style, { fmt: parsed.fmt }) : undefined,
			runs && this.addText(parsed.v as string, runs),
		);
		this.calculation.changed(sheet, area);
	}

	/** After reading: works out the formulas that need it, or all when the file asks for it. */
	start(all: boolean): void {
		this.calculation.start(all);
	}

	// --- steps ---
	/** Does an edit as one step of undo. When it fails, nothing of it stays. */
	run(op: SheetOp, label = ''): void {
		if (this.step) {
			throw new Error('a step is open');
		}
		const step: Step = (this.step = { ids: this.ids, label, blocks: new Map(), metas: new Map() });
		this.calculation.clear();
		try {
			this.do(op);
			if (op.t === 'set' || op.t === 'paste' || op.t === 'copy') {
				growTables(this, this.calculation.dirty);
			}
			followHeadings(this);
			this.calculation.recalc();
		} catch (error) {
			this.step = undefined;
			swapStep(this, step);
			throw error;
		}
		this.step = undefined;
		this.done.push(step);
		this.undone.length = 0;
	}
	/** The cells whose content or look the last step changed, as they show now; undefined when there are more than `max`. */
	lastChanged(max: number): Map<Sheet, [number, number][]> | undefined {
		return changedCells(this.done[this.done.length - 1], max);
	}
	undo(): string | undefined {
		const step = this.done.pop();
		if (step) {
			swapStep(this, step);
			this.undone.push(step);
		}
		return step?.label;
	}
	redo(): string | undefined {
		const step = this.undone.pop();
		if (step) {
			swapStep(this, step);
			this.done.push(step);
		}
		return step?.label;
	}
	do(op: SheetOp): void {
		doEdit(this, op);
	}

	/** Cells of the area that are kept (hold something or have a look), row after row. */
	eachKept(sheet: Sheet, area: Area, visit: (r: number, c: number, b: Block, i: number) => void): void {
		const lastRow = Math.min(area.r2, sheet.meta.usedR - 1);
		const lastCol = Math.min(area.c2, sheet.meta.usedC - 1);
		const { rows, cols } = sheet.meta;
		for (let r = area.r1; r <= lastRow; r++) {
			const keptRow = rows.keptAt(r);
			for (let c = area.c1; c <= lastCol; c++) {
				const keptCol = cols.keptAt(c);
				const block = sheet.blocks.get(blockKey(keptRow, keptCol));
				if (!block) {
					if (cols.isPlain) {
						c |= 7;
					}
					continue;
				}
				const i = slotOf(keptRow, keptCol);
				if (block.kinds[i] & KIND || block.styles[i] || block.formulas?.[i]) {
					visit(r, c, block, i);
				}
			}
		}
	}
	/** Gives a cell another formula and keeps its value until it is worked out. */
	replaceFormula(sheet: Sheet, r: number, c: number, template: Template): void {
		const [block, i] = this.writableCell(sheet, r, c);
		block.formulas![i] = block.formulas![i] < 0 ? -template.id : template.id;
		block.kinds[i] |= SET;
		this.calculation.noteUse(sheet, template, r, c);
		this.calculation.queue(sheet, r, c);
	}
	eachFormula(sheet: Sheet, visit: (r: number, c: number, template: Template, b: Block, i: number) => void): void {
		for (const [key, block] of [...sheet.blocks]) {
			if (!block.formulas) {
				continue;
			}
			for (let i = 0; i < SLOTS; i++) {
				if (block.formulas[i] && block.formulas[i] !== MEMBER) {
					const [r, c] = shownAt(sheet, key, i);
					if (r >= 0 && c >= 0) {
						visit(r, c, this.templateOf(block.formulas[i]), block, i);
					}
				}
			}
		}
	}
	/** Writes the formulas anew in which `change` gives another token for one of theirs. */
	rewriteFormulas(change: (token: Token, sheet: Sheet, r: number, c: number) => Token): void {
		for (const sheet of this.sheets) {
			this.eachFormula(sheet, (r, c, template) => {
				let isChanged = false;
				const newTokens = template.tokens.map(token => {
					const newToken = change(token, sheet, r, c);
					isChanged ||= newToken !== token;
					return newToken;
				});
				if (isChanged) {
					this.replaceFormula(sheet, r, c, this.templates.intern(newTokens));
				}
			});
		}
	} /** The cells a text names, also by the names of cells and tables; undefined when some of it is elsewhere or cannot be told. */
	places(text: string): { s: Sheet; a: Area }[] | undefined {
		const template = this.templates.of(text, 0, 0);
		if (template.tokens.some(token => token.t === 'fn')) {
			return undefined;
		}
		const places = this.calculation.sources(this.sheets[0], template).flatMap(ref => {
			const area = areaOf(ref, 0, 0);
			const sheet = this.sheets.find(x => x.id === (ref.sheet ?? -1));
			return area && sheet && !ref.gone ? [{ s: sheet, a: area }] : [];
		});
		return places.length ? places : undefined;
	}
	/** A typed formula of a rule or name as it is kept. `allowWord`: it may be a word people know elsewhere. */
	kept(text: string, r: number, c: number, allowWord = false): string {
		const template = typedFormula(this.templates, text, r, c);
		if (!template && !allowWord) {
			throw new Problem('badFormula', text);
		}
		return template ? template.text(r, c) : text;
	}
	/** The cells a rule's formula names, when it is just a place. */
	reach(sheet: Sheet, text: string, r: number, c: number, from: { r: number; c: number }): Place | undefined {
		const template = this.templates.of(text, from.r, from.c);
		const tree = template.tree;
		if (tree?.k === 'ref') {
			const area = areaOf(tree, r, c);
			return area && { sheet: tree.sheet === undefined ? sheet : this.sheet(tree.sheet), area: area };
		}
		if (tree?.k === 'table' || tree?.k === 'name') {
			const ref = this.calculation.sources(sheet, template)[0];
			const area = ref && areaOf(ref, r, c);
			return area && this.named(tree.k === 'name' ? tree.v : '', sheet.id)?.text.includes('(') !== true
				? { sheet: ref.sheet === undefined ? sheet : this.sheet(ref.sheet), area: area }
				: undefined;
		}
		return undefined;
	}
	/** The values a rule's formula gives, when they are more than one. */
	asked(sheet: Sheet, text: string, r: number, c: number, from: { r: number; c: number }): Many | undefined {
		const template = this.templates.of(text, from.r, from.c);
		try {
			const value = this.calculation.canRead(template) ? this.calculation.evaluate(sheet, r, c, template, true) : undefined;
			return isMany(value) ? value : undefined;
		} catch {
			return undefined;
		}
	}
	/** What `probe` finds while a cell holds `value`. */
	tried<T>(sheet: Sheet, r: number, c: number, value: One, probe: () => T): T {
		const keptRow = sheet.meta.rows.keptAt(r);
		const keptCol = sheet.meta.cols.keptAt(c);
		const key = blockKey(keptRow, keptCol);
		const i = slotOf(keptRow, keptCol);
		const existing = sheet.blocks.get(key);
		const block = existing ?? new Block();
		const oldKind = block.kinds[i];
		const oldValue = block.values[i];
		if (!existing) {
			sheet.blocks.set(key, block);
		}
		this.encode(block, i, value, 0);
		const meta = sheet.meta;
		if (r >= meta.usedR || c >= meta.usedC) {
			sheet.meta = { ...meta, usedR: Math.max(meta.usedR, r + 1), usedC: Math.max(meta.usedC, c + 1) };
		}
		try {
			return probe();
		} finally {
			block.kinds[i] = oldKind;
			block.values[i] = oldValue;
			sheet.meta = meta;
			if (!existing) {
				sheet.blocks.delete(key);
			}
		}
	}
	/** The text a filter goes by. */
	shown(sheet: Sheet, r: number, c: number): string {
		const value = this.value(sheet, r, c);
		return value === null ? '' : show(value, this.formatAt(sheet, r, c) ?? 'General', this.y1904).text;
	}

	named(name: string, scope?: number): Named | undefined {
		const lowerName = name.toLowerCase();
		return (
			this.names.find(named => named.scope === scope && scope !== undefined && named.name.toLowerCase() === lowerName) ??
			this.names.find(named => named.scope === undefined && named.name.toLowerCase() === lowerName) ??
			(scope === undefined ? this.names.find(named => named.name.toLowerCase() === lowerName) : undefined)
		);
	}
	/** Reads a cell for a formula. */
	need(sheet: Sheet, r: number, c: number): One {
		const found = this.block(sheet, r, c);
		if (!found) {
			return null;
		}
		if (found[0].kinds[found[1]] & WAITS) {
			const wait = new Wait();
			wait.cells.push({ s: sheet, r, c });
			throw wait;
		}
		return this.decode(found[0], found[1]);
	}
	cells(sheet: Sheet, area: Area): Many {
		const book = this;
		const { rows, cols } = sheet.meta;
		return {
			rows: area.r2 - area.r1 + 1,
			cols: area.c2 - area.c1 + 1,
			at: { s: sheet.id, r1: area.r1, c1: area.c1 },
			get: (r, c) => book.need(sheet, area.r1 + r, area.c1 + c),
			each(visit) {
				const r2 = Math.min(area.r2, sheet.meta.usedR - 1);
				const c2 = Math.min(area.c2, sheet.meta.usedC - 1);
				let late: Wait | undefined;
				const cached: (Block | undefined)[] = [];
				let blockRow = -1;
				for (let r = area.r1; r <= r2; r++) {
					const keptRow = rows.keptAt(r);
					if (keptRow >> 6 !== blockRow) {
						blockRow = keptRow >> 6;
						cached.length = 0;
					}
					for (let c = area.c1; c <= c2; c++) {
						const keptCol = cols.keptAt(c);
						const blockCol = keptCol >> 3;
						const block =
							blockCol in cached ? cached[blockCol] : (cached[blockCol] = sheet.blocks.get(blockKey(keptRow, keptCol)));
						if (!block) {
							continue;
						}
						const i = slotOf(keptRow, keptCol);
						const kind = block.kinds[i];
						if (kind & WAITS) {
							(late ??= new Wait()).cells.push({ s: sheet, r, c });
							continue;
						}
						if (late || !(kind & KIND)) {
							continue;
						}
						if (visit(book.decode(block, i), r - area.r1, c - area.c1)) {
							return;
						}
					}
				}
				if (late) {
					throw late;
				}
			},
		};
	}
	/** How many rows and columns many values have; of whole rows and columns of a sheet, those in use. */
	usedSize(values: Many): { rows: number; cols: number } {
		if (!values.at) {
			return { rows: values.rows, cols: values.cols };
		}
		const { usedR, usedC } = this.sheet(values.at.s).meta;
		return { rows: Math.min(values.rows, usedR - values.at.r1), cols: Math.min(values.cols, usedC - values.at.c1) };
	}
	/** Works out the value of a formula that is in no cell (a rule's, a question's). */
	ask(sheet: Sheet, text: string, r: number, c: number, from?: { r: number; c: number }): One | undefined {
		const template = this.templates.of(text, from?.r ?? r, from?.c ?? c);
		try {
			const value = this.calculation.canRead(template) ? this.calculation.evaluate(sheet, r, c, template) : undefined;
			return isMany(value) ? value.get(0, 0) : value;
		} catch {
			return undefined;
		}
	}

	/** What the page draws of a cell. */
	paint(sheet: Sheet, r: number, c: number): { text: string; style: number; kind: number; color?: string; stale?: boolean } {
		const value = this.value(sheet, r, c);
		const style = this.styleAt(sheet, r, c);
		if (value === null) {
			return { text: '', style, kind: 0 };
		}
		const shown = show(value, this.styles.looks[style]?.fmt ?? 'General', this.y1904);
		return {
			text: shown.text,
			style,
			kind: typeof value === 'number' ? 1 : typeof value === 'string' ? 2 : typeof value === 'boolean' ? 3 : 4,
			color: shown.color,
			...((this.block(sheet, r, c)?.[0].kinds[slotOf(sheet.meta.rows.keptAt(r), sheet.meta.cols.keptAt(c))] ?? 0) & STALE
				? { stale: true }
				: {}),
		};
	}
	get canUndo(): number {
		return this.done.length;
	}
}
