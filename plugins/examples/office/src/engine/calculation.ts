import type { Book } from './book';
import { Run } from './evaluate';
import { Area, areaOf, cellArea, MAX_COLS, MAX_ROWS, meets, Node, Ref, Template, Unread } from './formula';
import { formulaFunctions, VOLATILE } from './functions';
import { Block, blockKey, BUSY, slotOf, KIND, MEMBER, RECALCULATED, SET, SLOTS, STALE, WAITS } from './grid';
import { tableArea } from './names';
import type { Place, Sheet, SheetCell } from './sheet';
import { CIRC, errorOf, isMany, Many, NAME, One, serial, Stop, Val } from './values';

/** Thrown while a formula is worked out: cells it needs wait to be worked out first. */
export class Wait extends Error {
	cells: SheetCell[] = [];
}
/** Cells with other values than before. */
export interface Change extends Place {
	/** The kept place of the formula that filled these cells itself. */ by?: number;
}
/** That the formulas of a template in a sheet take values from a place. */
interface Dependency {
	s: Sheet;
	t: Template;
	ref: Ref;
}
const serialNow = (): number => {
	const now = new Date();
	return (
		serial(now.getFullYear(), now.getMonth() + 1, now.getDate()) +
		(now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400
	);
};
const isRestless = (template: Template): boolean => template.tokens.some(token => token.t === 'fn' && VOLATILE.has(token.v.toUpperCase()));
/** The block of a cell that has a formula, and the cell's slot in it. */
const blockAndSlot = (cell: SheetCell): readonly [Block, number] => {
	const keptRow = cell.s.meta.rows.keptAt(cell.r);
	const keptCol = cell.s.meta.cols.keptAt(cell.c);
	return [cell.s.blocks.get(blockKey(keptRow, keptCol))!, slotOf(keptRow, keptCol)];
};
const isBusy = (cell: SheetCell): boolean => {
	const [block, i] = blockAndSlot(cell);
	return !!(block.kinds[i] & BUSY);
};

/** Which formulas take from which cells, and the working out of those that something has changed for. */
export class Calculation {
	/** Cells changed since formulas were worked out last. */ dirty: Change[] = [];
	/** Formulas marked to be worked out. */ private waiting: SheetCell[] = [];
	/** By sheet: the formulas that take from it; made anew when something of `boxes` is. */ private index?: Map<number, Dependency[]>;
	/** By sheet and template: an area all its formulas are in. */ private readonly boxes = new Map<Sheet, Map<number, Area>>();
	constructor(private readonly book: Book) {}

	changed(sheet: Sheet, area: Area, by?: number): void {
		this.dirty.push({ sheet: sheet, area: area, by });
	}
	/** Begins a step with nothing changed and nothing waiting. */
	clear(): void {
		this.dirty = [];
		this.waiting = [];
	}
	/** Formulas are elsewhere than before, or names and tables mean other cells. */
	forget(): void {
		this.boxes.clear();
		this.index = undefined;
	}

	// --- which formula takes from where ---
	/** Whether the engine knows everything that is in a formula. */
	canRead(template: Template): boolean {
		const hasLambda = template.tokens.some(token => token.t === 'fn' && /(?:LET|LAMBDA)$/i.test(token.v));
		const isKnown = (node: Node | undefined): boolean => {
			if (!node) {
				return true;
			}
			switch (node.k) {
				case 'fn':
					return (
						(!!formulaFunctions[node.name] || hasLambda || this.book.named(node.name) !== undefined) && node.args.every(isKnown)
					);
				case 'call':
					return isKnown(node.f) && node.args.every(isKnown);
				case 'span':
				case 'op':
					return isKnown(node.l) && isKnown(node.r);
				case 'neg':
				case 'pct':
				case 'one':
					return isKnown(node.x);
				case 'name':
					return (
						hasLambda ||
						this.book.named(node.v) !== undefined ||
						!!formulaFunctions[node.v.toUpperCase().replace('_XLETA.', '')]
					);
				case 'table':
					return (hasLambda && node.v[0] === '[') || !!tableArea(this.book, node.v, 0, 0, 0, true);
				case 'arr':
					return node.rows.every(r => r.every(isKnown));
				default:
					return true;
			}
		};
		return !!template.tree && isKnown(template.tree);
	}
	/** Notes that a cell has a formula of the template. */
	noteUse(sheet: Sheet, template: Template, r: number, c: number): void {
		const boxes = this.boxes.get(sheet);
		if (!boxes) {
			return;
		}
		const box = boxes.get(template.id);
		if (box) {
			box.r1 = Math.min(box.r1, r);
			box.c1 = Math.min(box.c1, c);
			box.r2 = Math.max(box.r2, r);
			box.c2 = Math.max(box.c2, c);
		} else {
			boxes.set(template.id, cellArea(r, c));
			this.index = undefined;
		}
	}
	/** Places a template takes values from: its own, those of the names and the tables in it. */
	sources(sheet: Sheet, template: Template): Ref[] {
		const refs = [...template.refs];
		for (const token of template.tokens) {
			if (
				token.t === 'name' ||
				(token.t === 'fn' && !formulaFunctions[token.v.toUpperCase()] && this.book.named(token.v, sheet.id))
			) {
				const named = this.book.named(token.v, sheet.id);
				if (named) {
					for (const ref of this.book.templates.of(named.text, 0, 0).refs) {
						const area = areaOf(ref, 0, 0);
						if (area) {
							const homeId = ref.sheet ?? named.scope ?? sheet.id;
							refs.push({ ...ref, sheet: homeId, ...area, R1: true, C1: true, R2: true, C2: true });
						}
					}
				}
			} else if (token.t === 'table') {
				const place = tableArea(this.book, token.v, sheet.id, 0, 0, true);
				if (place) {
					refs.push({ k: 'ref', sheet: place.s, one: false, ...place.a, R1: true, C1: true, R2: true, C2: true });
				}
			}
		}
		return refs;
	}
	private dependencies(): Map<number, Dependency[]> {
		for (const sheet of this.book.sheets) {
			if (!this.boxes.has(sheet)) {
				this.boxes.set(sheet, new Map());
				this.index = undefined;
				this.book.eachFormula(sheet, (r, c, template) => this.noteUse(sheet, template, r, c));
			}
		}
		if (this.index) {
			return this.index;
		}
		const index = (this.index = new Map<number, Dependency[]>());
		for (const [sheet, boxes] of this.boxes) {
			if (!this.book.sheets.includes(sheet)) {
				continue;
			}
			for (const id of boxes.keys()) {
				const template = this.book.templates.get(id);
				for (const ref of this.sources(sheet, template)) {
					const sheetId = ref.sheet ?? sheet.id;
					let list = index.get(sheetId);
					if (!list) {
						index.set(sheetId, (list = []));
					}
					list.push({ s: sheet, t: template, ref });
				}
			}
		}
		return index;
	}

	// --- what has to be worked out ---
	/** Marks a formula to be worked out; gives the cells that change with it, or nothing when it waits already. */
	queue(sheet: Sheet, r: number, c: number): Area | undefined {
		const keptRow = sheet.meta.rows.keptAt(r);
		const keptCol = sheet.meta.cols.keptAt(c);
		const block = sheet.blocks.get(blockKey(keptRow, keptCol));
		const i = slotOf(keptRow, keptCol);
		const formulaId = block?.formulas?.[i];
		if (!block || !formulaId || formulaId === MEMBER || block.kinds[i] & WAITS) {
			return undefined;
		}
		this.waiting.push({ s: sheet, r, c });
		const spread = formulaId < 0 ? sheet.arrays.get(keptRow * MAX_COLS + keptCol) : undefined;
		if (!spread || (spread.spill?.h === 1 && spread.spill.w === 1)) {
			this.book.writable(sheet, keptRow, keptCol).kinds[i] |= WAITS;
			return cellArea(r, c);
		}
		if (spread.spill) {
			const area = this.book.spreadArea(sheet, spread);
			for (let row = area.r1; row <= area.r2; row++) {
				for (let col = area.c1; col <= area.c2; col++) {
					const [member, slot] = this.book.writableCell(sheet, row, col);
					if ((row === r && col === c) || member.formulas?.[slot] === MEMBER) {
						member.kinds[slot] |= WAITS;
					}
				}
			}
			return area;
		}
		for (let memberRow = spread.r1; memberRow <= spread.r2; memberRow++) {
			for (let memberCol = spread.c1; memberCol <= spread.c2; memberCol++) {
				this.book.writable(sheet, memberRow, memberCol).kinds[slotOf(memberRow, memberCol)] |= WAITS;
			}
		}
		return { r1: r, c1: c, r2: r + spread.r2 - spread.r1, c2: c + spread.c2 - spread.c1 };
	}
	/** After reading: works out formulas without a value and those that change by themselves, or all when the file asks for it. */
	start(all: boolean): void {
		for (const sheet of this.book.sheets) {
			this.book.eachFormula(sheet, (r, c, template, block, i) => {
				if (all || !(block.kinds[i] & KIND) || isRestless(template)) {
					this.queue(sheet, r, c);
				}
			});
		}
		if (!this.waiting.length) {
			return;
		}
		this.recalc(false);
		for (const sheet of this.book.sheets) {
			for (const block of sheet.blocks.values()) {
				if (block.formulas) {
					for (let i = 0; i < SLOTS; i++) {
						block.kinds[i] &= ~STALE;
					}
				}
			}
		}
	}
	/** Works out every formula that takes something from the changed cells, and those that take from these. */
	recalc(restless = true, round = 0): void {
		this.queueSpills();
		const dependencies = this.dependencies();
		const changes = this.dirty;
		this.dirty = [];
		if (restless) {
			this.queueRestless(changes);
		}
		for (const { s: sheet, r, c } of this.waiting) {
			changes.push({ sheet: sheet, area: this.book.arrayAt(sheet, r, c) ?? cellArea(r, c) });
		}
		for (let position = 0; position < changes.length; position++) {
			const { sheet: sheet, area: area } = changes[position];
			for (const dependency of dependencies.get(sheet.id) ?? []) {
				this.queueDependents(dependency, area, changes);
			}
		}
		const waiting = this.waiting;
		this.waiting = [];
		this.book.now = serialNow();
		for (const cell of waiting) {
			this.settle(cell);
		}
		this.book.forgetMade();
		if (this.dirty.length && round < 20) {
			this.recalc(false, round + 1);
		}
	}
	/** Formulas that fill cells, when something else has changed where they do or want to. */
	private queueSpills(): void {
		for (const sheet of this.book.sheets) {
			for (const [key, spread] of sheet.arrays) {
				if (!spread.spill || (!spread.spill.want && spread.spill.h * spread.spill.w === 1) || !this.book.isLive(sheet, spread)) {
					continue;
				}
				const area = this.book.spreadArea(sheet, spread);
				const wanted = {
					...area,
					r2: area.r1 + (spread.spill.want?.h ?? spread.spill.h) - 1,
					c2: area.c1 + (spread.spill.want?.w ?? spread.spill.w) - 1,
				};
				if (this.dirty.some(change => change.sheet === sheet && change.by !== key && meets(change.area, wanted))) {
					this.queue(sheet, area.r1, area.c1);
				}
			}
		}
	}
	/** Formulas whose value changes by itself, as that of `NOW()`. */
	private queueRestless(changes: Change[]): void {
		for (const [sheet, boxes] of this.boxes) {
			if (!this.book.sheets.includes(sheet)) {
				continue;
			}
			for (const [id, box] of boxes) {
				const template = this.book.templates.get(id);
				if (isRestless(template)) {
					this.eachUse(sheet, template, box, box, (r, c) => this.queueInto(changes, sheet, r, c));
				}
			}
		}
	}
	private queueInto(changes: Change[], sheet: Sheet, r: number, c: number): void {
		const area = this.queue(sheet, r, c);
		if (area) {
			changes.push({ sheet: sheet, area: area });
		}
	}
	/** The formulas of a dependency that take something from the area. */
	private queueDependents(dependency: Dependency, area: Area, changes: Change[]): void {
		const { s: sheet, t: template, ref } = dependency;
		const box = this.boxes.get(sheet)!.get(template.id)!;
		const zone = { r1: 0, c1: 0, r2: MAX_ROWS, c2: MAX_COLS };
		if (ref.R1 && ref.R2) {
			if (Math.min(ref.r1, ref.r2) > area.r2 || Math.max(ref.r1, ref.r2) < area.r1) {
				return;
			}
		} else if (!ref.R1 && !ref.R2) {
			zone.r1 = area.r1 - Math.max(ref.r1, ref.r2);
			zone.r2 = area.r2 - Math.min(ref.r1, ref.r2);
		}
		if (ref.C1 && ref.C2) {
			if (Math.min(ref.c1, ref.c2) > area.c2 || Math.max(ref.c1, ref.c2) < area.c1) {
				return;
			}
		} else if (!ref.C1 && !ref.C2) {
			zone.c1 = area.c1 - Math.max(ref.c1, ref.c2);
			zone.c2 = area.c2 - Math.min(ref.c1, ref.c2);
		}
		const isMixed = ref.R1 !== ref.R2 || ref.C1 !== ref.C2;
		this.eachUse(sheet, template, box, zone, (r, c) => {
			if (isMixed) {
				const place = areaOf(ref, r, c);
				if (!place || !meets(place, area)) {
					return;
				}
			}
			this.queueInto(changes, sheet, r, c);
		});
	}
	/** The cells of the box that have a formula of the template and are in the zone. */
	private eachUse(sheet: Sheet, template: Template, box: Area, zone: Area, visit: (r: number, c: number) => void): void {
		const r1 = Math.max(box.r1, zone.r1);
		const r2 = Math.min(box.r2, zone.r2);
		const c1 = Math.max(box.c1, zone.c1);
		const c2 = Math.min(box.c2, zone.c2);
		const { rows, cols } = sheet.meta;
		for (let c = c1; c <= c2; c++) {
			const keptCol = cols.keptAt(c);
			for (let r = r1; r <= r2; r++) {
				const keptRow = rows.keptAt(r);
				const block = sheet.blocks.get(blockKey(keptRow, keptCol));
				if (!block?.formulas) {
					if (rows.isPlain) {
						r |= 63;
					}
					continue;
				}
				const id = block.formulas[slotOf(keptRow, keptCol)];
				if (id === template.id || id === -template.id) {
					visit(r, c);
				}
			}
		}
	}

	// --- working out ---
	/** Works out a formula, and before it those it waits for. */
	private settle(first: SheetCell): void {
		const stack = [first];
		while (stack.length) {
			const cell = stack[stack.length - 1];
			const [block, i] = blockAndSlot(cell);
			const formulaId = block.formulas![i];
			if (!(block.kinds[i] & WAITS)) {
				stack.pop();
				continue;
			}
			if (formulaId === MEMBER) {
				this.settleMember(cell, stack);
				continue;
			}
			let value: Val | undefined;
			try {
				value = this.evaluate(cell.s, cell.r, cell.c, this.book.templateOf(formulaId), formulaId < 0);
			} catch (error) {
				if (!(error instanceof Wait)) {
					throw error;
				}
				block.kinds[i] |= BUSY;
				const next = error.cells.filter(other => !isBusy(other));
				if (next.length === error.cells.length) {
					for (const other of next.reverse()) {
						stack.push(other);
					}
					continue;
				}
				value = this.book.circles ? undefined : CIRC;
			}
			stack.pop();
			this.storeOutcome(cell, formulaId, value);
		}
	}
	/** A cell that another one's formula fills: that one is worked out first. */
	private settleMember(cell: SheetCell, stack: SheetCell[]): void {
		const [block, i] = blockAndSlot(cell);
		const array = this.book.arrayAt(cell.s, cell.r, cell.c);
		if (!array) {
			block.kinds[i] &= ~WAITS;
			stack.pop();
			return;
		}
		const first = { s: cell.s, r: array.r1, c: array.c1 };
		const [firstBlock, firstSlot] = blockAndSlot(first);
		if (firstBlock.kinds[firstSlot] & WAITS && !(firstBlock.kinds[firstSlot] & BUSY)) {
			stack.push(first);
		} else {
			stack.pop();
			this.store(cell, CIRC);
		}
	}
	/** Puts in what was worked out for a cell; undefined: the engine cannot tell, and the cell keeps what it has. */
	private store(cell: SheetCell, value: One | undefined): void {
		const [block, i] = blockAndSlot(cell);
		const flags = block.kinds[i] & (KIND | SET | RECALCULATED);
		if (value === undefined) {
			if (flags & KIND) {
				block.kinds[i] = flags | STALE;
			} else {
				this.book.encode(block, i, NAME, (flags & SET) | RECALCULATED | STALE);
			}
		} else if (this.book.decode(block, i) === value) {
			block.kinds[i] = flags;
		} else {
			this.book.encode(block, i, value, (flags & SET) | RECALCULATED);
		}
	}
	/** The outcome of a cell's formula goes into the cell, or into all those of its array. */
	private storeOutcome(cell: SheetCell, formulaId: number, value: Val | undefined): void {
		const { s: sheet } = cell;
		if (formulaId < 0 && sheet.arrays.get(sheet.meta.rows.keptAt(cell.r) * MAX_COLS + sheet.meta.cols.keptAt(cell.c))?.spill) {
			this.fillSpill(sheet, cell.r, cell.c, value);
			return;
		}
		const array = formulaId < 0 ? this.book.arrayAt(sheet, cell.r, cell.c) : undefined;
		if (!array) {
			this.store(cell, isMany(value) ? value.get(0, 0) : value);
			return;
		}
		for (let r = array.r1; r <= array.r2; r++) {
			for (let c = array.c1; c <= array.c2; c++) {
				let part: One | undefined;
				if (isMany(value)) {
					const row = value.rows === 1 ? 0 : r - array.r1;
					const col = value.cols === 1 ? 0 : c - array.c1;
					part = row < value.rows && col < value.cols ? (value.get(row, col) ?? 0) : errorOf('#N/A');
				} else {
					part = value;
				}
				this.store({ s: sheet, r, c }, part);
			}
		}
	}
	/** Fills the cells from a formula's own one on with its outcome, when nothing is in the way. */
	private fillSpill(sheet: Sheet, r: number, c: number, value: Val | undefined): void {
		const keptRow = sheet.meta.rows.keptAt(r);
		const keptCol = sheet.meta.cols.keptAt(c);
		const key = keptRow * MAX_COLS + keptCol;
		const spread = sheet.arrays.get(key)!;
		const oldSize = spread.spill!;
		if (value === undefined) {
			const area = this.book.spreadArea(sheet, spread);
			for (let row = area.r1; row <= area.r2; row++) {
				for (let col = area.c1; col <= area.c2; col++) {
					this.store({ s: sheet, r: row, c: col }, undefined);
				}
			}
			return;
		}
		const outcome = isMany(value) && !value.fun ? value : undefined;
		const used = outcome && this.book.usedSize(outcome);
		const height = used ? Math.max(1, used.rows) : 1;
		const width = used ? Math.max(1, used.cols) : 1;
		const target = { r1: r, c1: c, r2: r + height - 1, c2: c + width - 1 };
		const isFree = this.isFree(sheet, target, this.book.spreadArea(sheet, spread));
		const newSize = isFree ? { h: height, w: width } : { h: 1, w: 1, want: { h: height, w: width } };
		if (oldSize.h > newSize.h || oldSize.w > newSize.w) {
			this.book.emptySpill(sheet, keptRow, keptCol, newSize);
		} else if (oldSize.h !== newSize.h || oldSize.w !== newSize.w || oldSize.want || !isFree) {
			this.book.setSpread(sheet, key, { ...spread, spill: newSize });
		}
		if (newSize.h > oldSize.h || newSize.w > oldSize.w) {
			this.changed(sheet, target, key);
		}
		if (!isFree) {
			this.store({ s: sheet, r, c }, errorOf('#SPILL!'));
			return;
		}
		if (height * width > 1) {
			this.book.growUsed(sheet, target.r2, target.c2);
		}
		for (let rowOffset = 0; rowOffset < height; rowOffset++) {
			for (let colOffset = 0; colOffset < width; colOffset++) {
				if (rowOffset || colOffset) {
					this.makeMember(sheet, r + rowOffset, c + colOffset);
				}
				const part = outcome ? valueOrError(outcome, rowOffset, colOffset) : (value as One);
				this.store({ s: sheet, r: r + rowOffset, c: c + colOffset }, part ?? 0);
			}
		}
	}
	/** Whether a formula may fill the target: nothing is there but what it has filled itself (`current`). */
	private isFree(sheet: Sheet, target: Area, current: Area): boolean {
		const height = target.r2 - target.r1 + 1;
		const width = target.c2 - target.c1 + 1;
		if (target.r2 >= MAX_ROWS || target.c2 >= MAX_COLS || height * width > 2e6) {
			return false;
		}
		if (height * width === 1) {
			return true;
		}
		if (sheet.meta.merges.some(area => meets(area, target))) {
			return false;
		}
		for (let r = target.r1; r <= target.r2; r++) {
			for (let c = target.c1; c <= target.c2; c++) {
				const found = this.book.block(sheet, r, c);
				if (!found || (r === target.r1 && c === target.c1)) {
					continue;
				}
				const [block, i] = found;
				const isMine = r <= current.r2 && c <= current.c2;
				if (block.formulas?.[i] ? block.formulas[i] !== MEMBER || !isMine : (block.kinds[i] & KIND) !== 0) {
					return false;
				}
			}
		}
		return true;
	}
	/** Makes a cell one that another one's formula fills. */
	private makeMember(sheet: Sheet, r: number, c: number): void {
		const [block, i] = this.book.writableCell(sheet, r, c);
		const formulas = block.formulasToFill();
		if (formulas[i] !== MEMBER) {
			formulas[i] = MEMBER;
			block.kinds[i] = SET;
			block.values[i] = 0;
		}
	}
	/** A formula's value; undefined when the engine cannot tell and the cell keeps what it has. */
	evaluate(sheet: Sheet, r: number, c: number, template: Template, array = false): Val | undefined {
		try {
			if (!template.tree) {
				return undefined;
			}
			const run = new Run(this.book, sheet, r, c);
			const value = array ? run.whole(() => run.evaluate(template.tree!)) : run.one(template.tree);
			if (isMany(value)) {
				if (value.at) {
					value.each(() => {});
				}
				return value;
			}
			return value === null ? 0 : typeof value === 'number' && !Number.isFinite(value) ? errorOf('#NUM!') : value;
		} catch (error) {
			if (error instanceof Stop) {
				return error.err;
			}
			if (error instanceof Unread) {
				return undefined;
			}
			if (error instanceof RangeError) {
				return errorOf('#NUM!');
			}
			throw error;
		}
	}
}
function valueOrError(values: Many, r: number, c: number): One {
	try {
		return values.get(r, c);
	} catch (error) {
		if (!(error instanceof Stop)) {
			throw error;
		}
		return error.err;
	}
}
