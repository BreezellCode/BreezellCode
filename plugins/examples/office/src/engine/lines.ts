import type { Book } from './book';
import { Area, cellArea, cellName, MAX_COLS, MAX_ROWS, movedArea, Shift, shiftArea, shiftSpan, Template, tokens } from './formula';
import type { Rule, Valid } from './marks';
import { freshName } from './names';
import type { Page } from './page';
import type { Filter, Meta, Prop, Sheet, Table } from './sheet';
import { Point, renameChartPlaces, shiftedThing } from './things';
import { Problem } from '../core/problem';

type Formula = readonly [r: number, c: number, template: Template];

/** Puts `count` rows or columns in at a place, or takes them out when it is below 0. */
export function shiftLines(book: Book, sheet: Sheet, axis: 'r' | 'c', at: number, count: number): void {
	new LineShift(book, sheet, { s: sheet.id, axis, at, n: count }).run();
}
/** Rows or columns put in or taken out, and all that moves with them: cells, formulas, tables, names, charts, rules. */
class LineShift {
	private readonly isRows: boolean;
	private readonly at: number;
	private readonly count: number;
	/** The sheet as it was. */ private readonly meta: Meta;
	private readonly used: number;
	private readonly max: number;
	constructor(
		private readonly book: Book,
		private readonly sheet: Sheet,
		private readonly shift: Shift,
	) {
		this.isRows = shift.axis === 'r';
		this.at = shift.at;
		this.count = shift.n;
		this.meta = sheet.meta;
		this.used = this.isRows ? this.meta.usedR : this.meta.usedC;
		this.max = this.isRows ? MAX_ROWS : MAX_COLS;
	}
	run(): void {
		const { book, sheet, at, count } = this;
		if (!count || at < 0 || at >= this.max || (count > 0 && this.used + count > this.max)) {
			throw new Problem('offSheet');
		}
		this.openArrays();
		const formulas = new Map(book.sheets.map(other => [other, this.formulasOf(other)]));
		book.meta(sheet, this.shiftedMeta());
		book.calculation.forget();
		this.moveFormulas(formulas);
		if (count > 0 && at > 0) {
			this.spreadLook();
		}
		this.moveNames();
		renameChartPlaces(book, text => this.shiftedText(text, -1));
		book.putTables(book.tables.flatMap(table => (table.s === sheet.id ? this.shiftedTable(table) : [table])));
		if (!this.isRows && count > 0) {
			this.fillHeadings();
		}
		if (count < 0) {
			book.calculation.changed(sheet, this.isRows ? cellArea(at, 0) : cellArea(0, at));
		}
	}

	// --- arrays ---
	private span(area: Area): [number, number] {
		return this.isRows ? [area.r1, area.r2] : [area.c1, area.c2];
	}
	/** Whether lines go in or out between the first and the last line of an area. */
	private cuts(area: Area): boolean {
		const [first, last] = this.span(area);
		return this.count > 0 ? this.at > first && this.at <= last : this.at <= last && this.at - this.count > first;
	}
	/** Formulas that fill cells here let go of them until they are worked out anew; other arrays may not be cut. */
	private openArrays(): void {
		const { book, sheet, meta, at, count } = this;
		const cut = [...sheet.arrays.values()].filter(spread => {
			if (!spread.spill || !book.isLive(sheet, spread)) {
				return false;
			}
			const area = book.spreadArea(sheet, spread);
			const [first, last] = this.span(area);
			return area.r1 >= 0 && area.c1 >= 0 && last > first && this.cuts(area);
		});
		for (const spread of cut) {
			book.emptySpill(sheet, spread.r1, spread.c1, { h: 1, w: 1 });
		}
		const wholeArrays = [...sheet.arrays]
			.filter(([, spread]) => !spread.spill)
			.flatMap(
				([key]) => book.arrayAt(sheet, meta.rows.shownAt(Math.floor(key / MAX_COLS)), meta.cols.shownAt(key % MAX_COLS)) ?? [],
			);
		const fixedAreas = sheet.fixed.flatMap(area => movedArea(area, meta.shifts) ?? []);
		for (const area of [...wholeArrays, ...fixedAreas]) {
			const [first, last] = this.span(area);
			const isRemoved = at <= first && at - count > last;
			if (this.cuts(area) && !isRemoved) {
				throw new Problem(wholeArrays.includes(area) ? 'partOfArray' : 'pivotCut', cellName(area.r1, area.c1));
			}
		}
	}

	// --- what belongs to the sheet ---
	private shiftedMeta(): Partial<Meta> {
		const { meta, shift, at, count, used } = this;
		const removed = count < 0 ? Math.max(0, Math.min(used, at - count) - at) : 0;
		const newUsed = count > 0 ? (at < used ? used + count : used) : used - removed;
		const oldAxis = this.isRows ? meta.rows : meta.cols;
		const axis = count > 0 ? oldAxis.insert(at, count, used) : oldAxis.remove(at, -count, used);
		const propsKey = this.isRows ? 'rowProps' : 'colProps';
		const like = count > 0 && at > 0 ? meta[propsKey].get(oldAxis.keptAt(at - 1)) : undefined;
		return {
			...(this.isRows ? { rows: axis, usedR: newUsed } : { cols: axis, usedC: newUsed }),
			...(like ? { [propsKey]: this.propsLike(like, meta[propsKey], i => axis.keptAt(i)) } : {}),
			merges: this.shiftedAreas(meta.merges).filter(area => area.r1 !== area.r2 || area.c1 !== area.c2),
			shifts: [...meta.shifts, shift],
			filter: meta.filter && this.shiftedFilter(meta.filter),
			things: meta.things.map(thing => shiftedThing(thing, corner => this.shiftedPoint(corner))),
			rules: meta.rules.map(rule => this.shiftedRule(rule)),
			valid: meta.valid.map(valid => this.shiftedValid(valid)),
			page: meta.page && this.shiftedPage(meta.page),
			notes: new Map(
				[...meta.notes].flatMap(([key, note]) => {
					const [r, c] = key.split(',').map(Number);
					const area = shiftArea(cellArea(r, c), shift);
					return area ? [[`${area.r1},${area.c1}`, note] as const] : [];
				}),
			),
			links: meta.links.flatMap(link => {
				const area = shiftArea(link.area, shift);
				return area ? [{ ...link, area }] : [];
			}),
		};
	}
	/** New lines are as high or wide as the one before them, and shown. */
	private propsLike(like: Prop, props: ReadonlyMap<number, Prop>, keptAt: (i: number) => number): Map<number, Prop> {
		const newProps = new Map(props);
		for (let i = 0; i < this.count; i++) {
			newProps.set(keptAt(this.at + i), { ...like, hidden: undefined, folded: undefined });
		}
		return newProps;
	}
	private shiftedAreas(areas: readonly Area[]): Area[] {
		return areas.flatMap(area => shiftArea(area, this.shift) ?? []);
	}
	private shiftedIndex(i: number): number {
		return shiftSpan(i, i, this.at, this.count, this.max)?.[0] ?? this.at;
	}
	/** The page itself where none of its breaks moves: a new one would be written over what the file says. */
	private shiftedPage(page: Page): Page {
		const key = this.isRows ? 'rows' : 'cols';
		return page[key].length ? { ...page, [key]: page[key].map(i => this.shiftedIndex(i)) } : page;
	}
	private shiftedPoint<T extends Point>(point: T): T {
		return this.isRows ? { ...point, r: this.shiftedIndex(point.r) } : { ...point, c: this.shiftedIndex(point.c) };
	}
	private shiftedFilter(filter: Filter): Filter | undefined {
		const area = shiftArea(filter.area, this.shift);
		if (!area) {
			return undefined;
		}
		if (this.isRows) {
			return { ...filter, area };
		}
		const shiftColumns = <T>(byColumn: ReadonlyMap<number, T> | undefined): Map<number, T> =>
			new Map(
				[...(byColumn ?? [])].flatMap(([offset, value]) => {
					const col = filter.area.c1 + offset;
					const span = shiftSpan(col, col, this.at, this.count, this.max);
					return span ? [[span[0] - area.c1, value] as const] : [];
				}),
			);
		return { ...filter, area, by: shiftColumns(filter.by), tests: shiftColumns(filter.tests), kept: shiftColumns(filter.kept) };
	}

	/** The first cell of the areas a rule is for: its formulas are written for that one. */
	private firstCell(areas: readonly Area[], before: Point): Point {
		return areas.length ? { r: Math.min(...areas.map(area => area.r1)), c: Math.min(...areas.map(area => area.c1)) } : before;
	}
	private shiftedRule(rule: Rule): Rule {
		const areas = this.shiftedAreas(rule.areas);
		const from = this.firstCell(areas, rule.from);
		const { scale } = rule;
		return {
			...rule,
			areas,
			from,
			formulas: rule.formulas.map(formula => this.carried(formula, rule.from, from)),
			...(scale
				? {
						scale: scale.map(point =>
							point.type === 'formula' ? { ...point, val: this.carried(point.val, rule.from, from) } : point,
						),
					}
				: {}),
		};
	}
	private shiftedValid(valid: Valid): Valid {
		const areas = this.shiftedAreas(valid.areas);
		const from = this.firstCell(areas, valid.from);
		const carry = (text: string | undefined) => (text === undefined ? text : this.carried(text, valid.from, from));
		return { ...valid, areas, from, a: carry(valid.a), b: carry(valid.b) };
	}
	/** A formula of a rule, written for `from`, after the lines moved and it is written for `to`. */
	private carried(text: string, from: Point, to: Point): string {
		const template = this.book.templates.of(text, from.r, from.c);
		return this.movedTemplate(template, this.sheet.id, from, to).text(to.r, to.c);
	}

	// --- formulas ---
	private formulasOf(sheet: Sheet): Formula[] {
		const formulas: Formula[] = [];
		this.book.eachFormula(sheet, (r, c, template) => {
			formulas.push([r, c, template]);
		});
		return formulas;
	}
	private movedTemplate(template: Template, homeId: number, from: Point, to: Point): Template {
		return this.book.templates.moved(template, homeId, from.r, from.c, to.r, to.c, (id, area) =>
			id === this.sheet.id ? shiftArea(area, this.shift) : area,
		);
	}
	private moveFormulas(formulas: ReadonlyMap<Sheet, readonly Formula[]>): void {
		const { book, sheet } = this;
		for (const [other, list] of formulas) {
			for (const [r, c, template] of list) {
				const place = other === sheet ? shiftArea(cellArea(r, c), this.shift) : { r1: r, c1: c };
				if (!place) {
					continue;
				}
				const newTemplate = this.movedTemplate(template, other.id, { r, c }, { r: place.r1, c: place.c1 });
				if (newTemplate !== template) {
					book.replaceFormula(other, place.r1, place.c1, newTemplate);
				} else if (other === sheet && template.tokens.some(token => token.t === 'fn' && /^(ROW|COLUMN|CELL)$/i.test(token.v))) {
					book.calculation.queue(other, place.r1, place.c1);
				}
			}
		}
	}
	/** A formula without a cell of its own; `homeId`: the sheet of the places in it that name none. */
	private shiftedText(text: string, homeId: number): string {
		const start = { r: 0, c: 0 };
		return this.movedTemplate(this.book.templates.of(text, 0, 0), homeId, start, start).text(0, 0);
	}
	private moveNames(): void {
		const { book, sheet } = this;
		book.putNames(
			book.names.map(named => {
				const homeId = named.scope ?? -1;
				const isHere = tokens(named.text, 0, 0, book).some(token => token.t === 'ref' && (token.ref.sheet ?? homeId) === sheet.id);
				const text = isHere ? this.shiftedText(named.text, homeId) : named.text;
				return text === named.text ? named : { ...named, text };
			}),
		);
	}

	// --- cells and tables ---
	/** A row or column put next to formatted cells takes their look. */
	private spreadLook(): void {
		const { book, sheet, meta, at, count } = this;
		const limit = this.isRows ? meta.usedC : Math.min(meta.usedR, 200000);
		for (let across = 0; across < limit; across++) {
			const found = this.isRows ? book.block(sheet, at - 1, across) : book.block(sheet, across, at - 1);
			const style = found?.[0].styles[found[1]];
			if (style) {
				for (let line = at; line < at + Math.min(count, 1000); line++) {
					const [block, i] = this.isRows ? book.writableCell(sheet, line, across) : book.writableCell(sheet, across, line);
					block.styles[i] = style;
				}
			}
		}
	}
	private shiftedTable(table: Table): Table[] {
		const area = shiftArea(table.area, this.shift);
		if (!area) {
			return [];
		}
		if (this.isRows) {
			return [{ ...table, area }];
		}
		const { at, count } = this;
		const cols = [...table.cols];
		const ids = [...table.ids];
		const index = at - table.area.c1;
		if (count > 0 && index > 0 && index < cols.length) {
			cols.splice(index, 0, ...Array.from({ length: count }, (_, i) => freshName(cols, `Column${index + i + 1}`)));
			ids.splice(index, 0, ...Array.from({ length: count }, () => 0));
		} else if (count < 0) {
			const from = Math.max(0, index);
			const to = Math.min(cols.length, index - count);
			if (to > from) {
				cols.splice(from, to - from);
				ids.splice(from, to - from);
			}
		}
		return [{ ...table, area, cols, ids }];
	}
	/** New columns of a table get their names as headings. */
	private fillHeadings(): void {
		const { book, sheet } = this;
		for (const table of book.tables) {
			if (table.s === sheet.id && table.head) {
				table.cols.forEach((name, i) => {
					if (book.value(sheet, table.area.r1, table.area.c1 + i) === null) {
						book.putCell(sheet, table.area.r1, table.area.c1 + i, name);
					}
				});
			}
		}
	}
}
