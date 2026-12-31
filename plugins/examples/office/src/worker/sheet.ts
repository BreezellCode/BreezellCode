import { chartSvg } from '../charts/draw';
import { textWidth } from '../charts/measure';
import { Problem } from '../core/problem';
import { Package } from '../core/zip';
import { Book } from '../engine/book';
import type { SheetOp } from '../engine/ops';
import type { Meta, Prop, Sheet, Table } from '../engine/sheet';
import type { Axis } from '../engine/grid';
import { CsvFile } from '../engine/csv';
import { Area, areaName, cellName, MAX_COLS, MAX_ROWS, parseArea } from '../engine/formula';
import { forPeople } from '../engine/spelling';
import { formulaFunctions } from '../engine/functions';
import { Dress, Rules } from '../engine/rules';
import { chartFacts, chartOf, Thing, typeOf } from '../engine/things';
import { showablePicture } from '../core/metafile';
import { general, One } from '../engine/values';
import { pixelsOf } from '../engine/ooxml';
import { XlsxFile } from '../engine/xlsx-write';
import { asXlsx } from '../old/open';
import { choices, refuses, validAt } from '../engine/marks';
import { digests } from '../engine/digest';
import { rowFilter } from '../engine/sift';
import { PLAIN_PAGE, printAreas, printTitles } from '../engine/page';
import { tableLook } from '../engine/table-look';
import type { Look } from '../engine/styles';
import { lettersOf, ShownRuns } from '../engine/letters';
import { Runs, shownRuns } from '../engine/rich';
import { Doc, Outcome, sameKind, serve } from './serve';
import { Track } from '../engine/track';
import { sheetFacts } from './sheet-agent';
import { plan } from './sheet-plan';
import { Place, placeOf } from './sheet-places';
import { PrintAsk, printout } from './sheet-print';
import { escapeHtml } from './sheet-print-cells';

/** Bits of a painted cell's `k` above its kind. */
export const MARK = 8;
export const NOTE = 16;
export const LINK = 32;
export const OLD = 64;
export const FORMULA = 128;
/** Bits of a cell's `k`: it has a list to choose from, it says something about itself. */
export const LIST = 256;
export interface Tile {
	r: number;
	c: number;
	i: number[];
	t: string[];
	s: number[];
	k: number[];
	x: Record<
		number,
		{ color?: string; runs?: ShownRuns; /** The part of the picture that fills the cell. */ picture?: string } & Partial<Dress>
	>;
}
const TILE_ROWS = 64;
const TILE_COLS = 16;

/** What the page's questions carry; each has only what it needs. */
interface Query {
	s: number;
	r: number;
	c: number;
	area: Area;
	areas: Area[];
	tiles: [number, number][];
	n: number;
	text: string;
	back?: boolean;
	match?: boolean;
	whole?: boolean;
	all?: boolean;
	id: number;
	part?: string;
	w: number;
	h: number;
	ink: string;
	font: string;
	paper: string;
	max: number;
}

class SheetDoc implements Doc {
	private readonly csv?: CsvFile;
	private readonly file?: XlsxFile;
	private readonly book: Book;
	private readonly rules: Rules;
	private readonly marks = new Map<Sheet, Set<number>>();
	private by = 'ai';
	private places: Place[] = [];
	private back: Place[] = [];
	private readonly auto = new Map<Sheet, Map<number, number>>();
	private readonly fit = new Map<Sheet, Meta>();
	/** What a file in an older or another format could not bring along. */
	private readonly left = new Set<string>();
	private readonly source: Buffer;
	constructor(
		bytes: Buffer,
		private readonly name: string,
	) {
		this.source = bytes;
		if (/\.(csv|tsv|tab)$/i.test(name)) {
			this.csv = CsvFile.open(bytes, name);
			this.book = this.csv.book;
		} else {
			this.source = asXlsx(bytes, this.left);
			this.file = XlsxFile.open(this.source);
			this.book = this.file.book;
		}
		this.rules = new Rules(this.book);
	}
	overview(): unknown {
		const { book } = this;
		return {
			sheets: book.sheets.map(sheet => ({
				id: sheet.id,
				name: sheet.name,
				state: sheet.state,
				tab: sheet.meta.tab,
				other: sheet.other,
				usedR: sheet.meta.usedR,
				usedC: sheet.meta.usedC,
			})),
			flat: book.flat,
			functions: book.flat ? [] : Object.keys(formulaFunctions).sort(),
			encoding: this.csv?.encoding,
			left: [...this.left],
			marks: [...this.marks.values()].some(marked => marked.size) && this.by,
		};
	}

	// --- edits ---
	run(given: unknown, byAgent: boolean): Outcome {
		const op = given as SheetOp;
		const sheetsBefore = new Set(this.book.sheets);
		this.book.run(op);
		const added = this.book.sheets.find(sheet => !sheetsBefore.has(sheet));
		this.after();
		const place = added ? { s: added.id, area: { r1: 0, c1: 0, r2: 0, c2: 0 } } : placeOf(this.book, op);
		this.places.push(place);
		this.back = [];
		if (byAgent) {
			this.by = 'ai';
			this.marks.clear();
			for (const [sheet, list] of this.book.lastChanged(20000) ?? []) {
				this.marks.set(
					sheet,
					new Set(list.map(([row, col]) => sheet.meta.rows.keptAt(row) * MAX_COLS + sheet.meta.cols.keptAt(col))),
				);
			}
		}
		return { at: place, said: byAgent ? this.told() : undefined };
	}
	undo(): Outcome {
		this.book.undo();
		this.marks.clear();
		this.after();
		const place = this.places.pop();
		if (place) {
			this.back.push(place);
		}
		return { at: place };
	}
	redo(): Outcome {
		if (!this.back.length) {
			return { none: true };
		}
		this.book.redo();
		this.after();
		const place = this.back.pop();
		if (place) {
			this.places.push(place);
		}
		return { at: place };
	}
	since(old: Doc): void {
		this.by = 'disk';
		const before = (old as SheetDoc).book;
		let markCount = 0;
		for (const sheet of this.book.sheets) {
			const old = before.sheets.find(other => other.name === sheet.name);
			if (!old || old.other || sheet.other) {
				continue;
			}
			const marked = new Set<number>();
			const rowCount = Math.max(sheet.meta.usedR, old.meta.usedR);
			const colCount = Math.max(sheet.meta.usedC, old.meta.usedC);
			if (rowCount * colCount > 3e6) {
				continue;
			}
			for (let row = 0; row < rowCount && markCount < 20000; row++) {
				for (let col = 0; col < colCount; col++) {
					const value = this.book.value(sheet, row, col);
					const oldValue = before.value(old, row, col);
					if (value !== oldValue || (this.book.formula(sheet, row, col) ?? '') !== (before.formula(old, row, col) ?? '')) {
						marked.add(row * MAX_COLS + col);
						markCount++;
					}
				}
			}
			if (marked.size) {
				this.marks.set(sheet, marked);
			}
		}
		if (markCount >= 20000) {
			this.marks.clear();
		}
	}
	private after(): void {
		this.rules.reset();
		this.fit.clear();
	}
	private told(): string {
		const counts = [...this.marks].map(([sheet, marked]) => `${sheet.name}: ${marked.size}`).join(', ');
		const errors = [...this.marks].flatMap(([sheet, marked]) =>
			[...marked].flatMap(key => {
				const row = sheet.meta.rows.shownAt(Math.floor(key / MAX_COLS));
				const col = sheet.meta.cols.shownAt(key % MAX_COLS);
				const painted = this.book.paint(sheet, row, col);
				return painted.kind === 4 ? [`${sheet.name}!${cellName(row, col)} ${painted.text}`] : [];
			}),
		);
		return `${counts ? `Changed cells: ${counts}` : 'Done; no cell has another value'}.${errors.length ? ` Cells that show an error now: ${errors.slice(0, 20).join(', ')}${errors.length > 20 ? ` and ${errors.length - 20} more` : ''}.` : ''}`;
	}

	save(name: string, options?: unknown): Uint8Array {
		const asCsv = /\.(csv|tsv|tab)$/i.test(name);
		if (this.csv) {
			if (asCsv) {
				if (options === 'utf8') {
					this.csv.encoding = 'utf-8-bom';
				}
				return this.csv.save();
			}
			return XlsxFile.from(this.book).save();
		}
		if (asCsv) {
			return Buffer.from(
				'\ufeff' +
					this.delimited(
						this.book.sheet((options as { s?: number })?.s ?? this.book.sheets[0].id),
						/csv$/i.test(name) ? ',' : '\t',
					),
				'utf8',
			);
		}
		return this.file!.save(
			!sameKind(name, this.name) &&
				/\.xlsx$/i.test(name) &&
				new Package(this.source).text('[Content_Types].xml').includes('macroEnabled'),
		);
	}
	private delimited(sheet: Sheet, separator: string): string {
		const lines: string[] = [];
		for (let row = 0; row < sheet.meta.usedR; row++) {
			const line: string[] = [];
			for (let col = 0; col < sheet.meta.usedC; col++) {
				const text = this.book.shown(sheet, row, col);
				line.push(text.includes(separator) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
			}
			while (line.length > 1 && !line[line.length - 1]) {
				line.pop();
			}
			lines.push(line.join(separator));
		}
		return lines.join('\r\n') + '\r\n';
	}

	// --- what the page asks ---
	private readonly drawn = new Map<string, { n: number; svg: string }>();
	private thing(sheetId: number, id: number): Thing {
		const found = this.book.sheet(sheetId).meta.things.find(candidate => candidate.id === id);
		if (!found) {
			throw new Problem('noThing');
		}
		return found;
	}
	private picture(thing: Pick<Thing, 'data' | 'part'>): Buffer | undefined {
		if (thing.data) {
			return Buffer.from(thing.data, 'base64');
		}
		const pkg = new Package(this.source);
		return thing.part && pkg.has(thing.part) && pkg.sizeOf(thing.part) < 40e6 ? pkg.read(thing.part) : undefined;
	}
	private printed(query: PrintAsk): unknown {
		const { book } = this;
		const sizes = new Map<Sheet, { rows: Track; cols: Track }>();
		const tables = new Map<Sheet, Table[]>();
		return printout(
			book,
			{
				bytes: thing => this.picture(thing),
				sizes: sheet => {
					let tracks = sizes.get(sheet);
					if (!tracks) {
						const view = this.view(sheet) as {
							baseW: number;
							baseH: number;
							cols: number[];
							rowAt: Int32Array;
							rowPx: Float32Array;
						};
						const colSizes = view.cols;
						const sortedCols = colSizes
							.filter((_size, index) => index % 2 === 0)
							.map((col, index) => [col, colSizes[index * 2 + 1]])
							.sort((first, second) => first[0] - second[0]);
						sizes.set(
							sheet,
							(tracks = {
								rows: new Track(view.baseH, view.rowAt, view.rowPx),
								cols: new Track(
									view.baseW,
									sortedCols.map(entry => entry[0]),
									sortedCols.map(entry => entry[1]),
								),
							}),
						);
					}
					return tracks;
				},
				dress: (sheet, row, col, style) => {
					let styledTables = tables.get(sheet);
					if (!styledTables) {
						tables.set(sheet, (styledTables = this.styled(sheet)));
					}
					return this.dress(sheet, row, col, style, styledTables);
				},
			},
			query,
		);
	}
	private styled(sheet: Sheet): Table[] {
		return this.book.tables.filter(table => table.s === sheet.id && table.style?.name);
	}
	/** What tables and rules add to a cell's look. */
	private dress(sheet: Sheet, row: number, col: number, style: number, tables: readonly Table[]): Dress | undefined {
		const { looks, theme, tables: ownStyles } = this.book.styles;
		const table = tables.length
			? tables.find(
					candidate =>
						row >= candidate.area.r1 && row <= candidate.area.r2 && col >= candidate.area.c1 && col <= candidate.area.c2,
				)
			: undefined;
		return under(
			table && tableLook(table, row, col, theme, ownStyles),
			looks[style],
			looks[0],
			sheet.meta.rules.length ? this.rules.dress(sheet, row, col) : undefined,
		);
	}
	ask(question: string, args: unknown): unknown {
		const query = args as Query;
		const { book } = this;
		switch (question) {
			case 'clearMarks': {
				this.marks.clear();
				return undefined;
			}
			case 'picture': {
				const inCell = query.part !== undefined && [...book.cellPictures.values()].includes(query.part);
				const thing = inCell ? { part: query.part } : this.thing(query.s, query.id);
				const bytes = this.picture(thing);
				if (!bytes) {
					return undefined;
				}
				const picture = showablePicture(bytes);
				return { bytes: picture, type: typeOf(picture, thing) };
			}
			case 'chart': {
				const thing = this.thing(query.s, query.id);
				const svg = chartSvg(chartOf(book, thing), query.w, query.h, { ink: query.ink, font: query.font, paper: query.paper });
				const key = `${query.s}|${query.id}`;
				const drawnBefore = this.drawn.get(key);
				const version = drawnBefore?.svg === svg ? drawnBefore.n : (drawnBefore?.n ?? 0) + 1;
				this.drawn.set(key, { n: version, svg });
				return { n: version, svg: version === query.n ? undefined : svg };
			}
			case 'print':
				return this.printed(args as PrintAsk);
			case 'chartFacts':
				return chartFacts(book, book.sheet(query.s), this.thing(query.s, query.id));
			case 'names':
				return book.names
					.filter(name => !name.hidden && !name.name.startsWith('_xlnm.'))
					.flatMap(name => {
						const match = /^(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/.exec(name.text);
						const area = match && parseArea(match[3]);
						const id = match && book.sheetId((match[1] ?? match[2]).replace(/''/g, "'"));
						return area && id !== null && id !== undefined ? [{ name: name.name, s: id, area }] : [];
					});
			case 'allNames':
				return {
					names: book.names
						.filter(name => !name.hidden && !/^_xlnm\./i.test(name.name))
						.map(name => ({ name: name.name, scope: name.scope, text: forPeople(name.text) })),
					tables: book.tables.map(table => ({ name: table.name, s: table.s, area: table.area })),
				};
			case 'losesLooks':
				return !!this.csv?.hasLooks();
			case 'nextSheet':
				return book.nextId;
			case 'plan':
				return plan(book, args as Record<string, unknown>);
		}
		return this.askSheet(book.sheet(query.s), question, query);
	}
	private askSheet(sheet: Sheet, question: string, query: Query): unknown {
		const { book } = this;
		switch (question) {
			case 'view':
				return this.view(sheet);
			case 'tiles':
				return {
					tiles: query.tiles.map(([row, col]) => this.tile(sheet, row, col)),
					looks: book.styles.looks.slice(query.n),
					from: query.n,
				};
			case 'input':
				return this.cellInput(sheet, query.r, query.c);
			case 'stats':
				return this.stats(sheet, query.areas);
			case 'clip':
				return this.clip(sheet, query.area);
			case 'region':
				return this.block(sheet, this.region(sheet, query.r, query.c));
			case 'block':
				return this.block(sheet, query.area);
			case 'longest':
				return this.longest(sheet, query.c);
			case 'excerpt':
				return this.excerpt(sheet, query.area, query.max);
			case 'find':
				return this.find(sheet, query);
			case 'uniques':
				return this.uniques(sheet, query.c);
			case 'edge':
				return this.edge(sheet, query.r, query.c, query.text);
			case 'choices': {
				const check = validAt(sheet, query.r, query.c);
				return check ? choices(book, sheet, check, query.r, query.c) : [];
			}
			case 'refuses': {
				const check = refuses(book, sheet, query.r, query.c, query.text);
				return check && { style: check.stop!.style, title: check.stop!.title, text: check.stop!.text };
			}
			case 'rules':
				return this.rulesOf(sheet);
			case 'valid': {
				const check = validAt(sheet, query.r, query.c);
				return check && { ...check, a: check.a && forPeople(check.a), b: check.b && forPeople(check.b) };
			}
			case 'page':
				return { ...(sheet.meta.page ?? PLAIN_PAGE), area: printAreas(book, sheet), titles: printTitles(book, sheet) };
			case 'digests':
				return digests(book, sheet);
			case 'heads':
				return Array.from(
					{ length: Math.min(200, query.area.c2 - query.area.c1 + 1) },
					(_col, index) =>
						book.shown(sheet, query.area.r1, query.area.c1 + index) || cellName(0, query.area.c1 + index).slice(0, -1),
				);
			default:
				throw new Error(`unknown question ${question}`);
		}
	}
	/** All that the formula bar and the marks of a cell show. */
	private cellInput(sheet: Sheet, row: number, col: number): unknown {
		const { book } = this;
		const array = book.arrayAt(sheet, row, col);
		const anchor = array?.spill ? { r: array.r1, c: array.c1 } : { r: row, c: col };
		return {
			text: book.input(sheet, anchor.r, anchor.c),
			kept: book.keeps(sheet, row, col),
			array,
			note: sheet.meta.notes.get(`${row},${col}`)?.text,
			talk: !!sheet.meta.notes.get(`${row},${col}`)?.talk,
			valid: this.validOf(sheet, row, col),
			digest: digests(book, sheet).find(
				digest => row >= digest.area.r1 && row <= digest.area.r2 && col >= digest.area.c1 && col <= digest.area.c2,
			)?.id,
			link: sheet.meta.links.find(link => row >= link.area.r1 && row <= link.area.r2 && col >= link.area.c1 && col <= link.area.c2)
				?.to,
		};
	}
	private rulesOf(sheet: Sheet): unknown {
		return sheet.meta.rules.map((rule, index) => ({
			at: index,
			areas: rule.areas,
			type: rule.type,
			op: rule.op,
			text: rule.text,
			formulas: rule.formulas.map(forPeople),
			look: rule.look,
			scale: rule.scale,
			bar: rule.bar,
			solid: rule.solid,
			icons: rule.icons,
			stop: rule.stop,
		}));
	}
	private validOf(sheet: Sheet, row: number, col: number): unknown {
		const check = validAt(sheet, row, col);
		return check && { list: check.type === 'list' && !check.bare, stop: !!check.stop, tip: check.tip };
	}
	private view(sheet: Sheet): unknown {
		const meta = sheet.meta;
		const autoHeights = this.heights(sheet);
		const cols: number[] = [];
		for (const [key, prop] of meta.colProps) {
			const col = meta.cols.shownAt(key);
			if (col >= 0 && (prop.size !== undefined || prop.hidden)) {
				cols.push(col, prop.hidden ? 0 : prop.size!);
			}
		}
		const rowHeights: [number, number][] = [];
		for (const [key, prop] of meta.rowProps) {
			if (prop.size !== undefined || prop.hidden) {
				const row = meta.rows.shownAt(key);
				if (row >= 0) {
					rowHeights.push([row, prop.hidden ? 0 : prop.size!]);
				}
			}
		}
		for (const [key, height] of autoHeights) {
			const prop = meta.rowProps.get(key);
			const row = meta.rows.shownAt(key);
			if (row >= 0 && prop?.size === undefined && !prop?.hidden) {
				rowHeights.push([row, height]);
			}
		}
		rowHeights.sort((first, second) => first[0] - second[0]);
		return {
			id: sheet.id,
			usedR: meta.usedR,
			usedC: meta.usedC,
			baseW: pixelsOf.col(sheet.baseW),
			baseH: Math.round(pixelsOf.row(sheet.baseH)),
			cols,
			rowAt: Int32Array.from(rowHeights, entry => entry[0]),
			rowPx: Float32Array.from(rowHeights, entry => entry[1]),
			merges: meta.merges,
			freeze: meta.freeze,
			filter: meta.filter && {
				area: meta.filter.area,
				on: [...meta.filter.by.keys(), ...(meta.filter.tests?.keys() ?? []), ...(meta.filter.kept?.keys() ?? [])],
			},
			things: meta.things.map(thing => ({ ...thing, xml: !!thing.xml, data: !!thing.data })),
			tables: this.book.tables
				.filter(table => table.s === sheet.id)
				.map(table => ({ name: table.name, area: table.area, head: table.head, foot: table.foot, style: table.style })),
			tab: meta.tab,
			bare: meta.hidesLines,
			guard: meta.guard && { allow: meta.guard.allow, pass: meta.guard.pass },
			groups: this.groups(sheet),
			above: meta.above,
			breaks: meta.page && { rows: meta.page.rows, cols: meta.page.cols },
		};
	}
	/** Which rows and columns are in groups, as [first, last, depth, whether it is shut] of each group. */
	private groups(sheet: Sheet): { r: number[][]; c: number[][] } | undefined {
		const meta = sheet.meta;
		const groupsOf = (props: ReadonlyMap<number, Prop>, axis: Axis) => {
			const grouped: [number, Prop][] = [];
			for (const [key, prop] of props) {
				if (prop.level || prop.folded) {
					const index = axis.shownAt(key);
					if (index >= 0) {
						grouped.push([index, prop]);
					}
				}
			}
			grouped.sort((first, second) => first[0] - second[0]);
			const groups: number[][] = [];
			const openGroups: number[][] = [];
			const folded = new Set(grouped.filter(([, prop]) => prop.folded).map(([index]) => index));
			let last = -2;
			const closeTo = (depth: number) => {
				while (openGroups.length > depth) {
					const group = openGroups.pop()!;
					group[1] = last;
					group[3] = +folded.has(meta.above ? group[0] - 1 : last + 1);
				}
			};
			for (const [index, prop] of grouped) {
				const level = prop.level ?? 0;
				if (index !== last + 1) {
					closeTo(0);
				}
				closeTo(level);
				while (openGroups.length < level) {
					const group = [index, index, openGroups.length + 1, 0];
					groups.push(group);
					openGroups.push(group);
				}
				last = index;
			}
			closeTo(0);
			return groups;
		};
		const rows = groupsOf(meta.rowProps, meta.rows);
		const cols = groupsOf(meta.colProps, meta.cols);
		return rows.length || cols.length ? { r: rows, c: cols } : undefined;
	}
	/** Rows without a height of their own take what their wrapped or large text needs, as Excel gives them. */
	private heights(sheet: Sheet): Map<number, number> {
		const looks = this.book.styles.looks;
		const baseHeight = pixelsOf.row(sheet.baseH);
		const known = this.auto.get(sheet);
		if (known && this.fit.get(sheet) === sheet.meta) {
			return known;
		}
		this.fit.set(sheet, sheet.meta);
		const needsMeasuring = looks.map(look => !!look.wrap || !!look.turn || look.size * 1.36 > baseHeight + 1);
		const heights = new Map<number, number>();
		this.auto.set(sheet, heights);
		if (!needsMeasuring.includes(true)) {
			return heights;
		}
		const meta = sheet.meta;
		const mergedCells = new Set(meta.merges.map(merge => `${merge.r1},${merge.c1}`));
		for (const [key, block] of sheet.blocks) {
			for (let index = 0; index < 512; index++) {
				const look = looks[block.styles[index]];
				if (!needsMeasuring[block.styles[index]] || !(block.kinds[index] & 7)) {
					continue;
				}
				const rowKey = Math.floor(key / 2048) * 64 + (index >> 3);
				const colKey = (key % 2048) * 8 + (index & 7);
				if (meta.rowProps.get(rowKey)?.size !== undefined) {
					continue;
				}
				const lineHeight = ((look.size * 4) / 3) * 1.25;
				let lineCount = 1;
				if (look.turn) {
					const row = meta.rows.shownAt(rowKey);
					const col = meta.cols.shownAt(colKey);
					if (row < 0 || col < 0 || mergedCells.has(`${row},${col}`)) {
						continue;
					}
					const text = this.book.shown(sheet, row, col);
					const angle = ((look.turn > 90 ? look.turn - 90 : look.turn) * Math.PI) / 180;
					const height = Math.min(
						545,
						Math.ceil(
							look.turn === 255
								? [...text].length * lineHeight
								: textWidth(text, (look.size * 4) / 3, look.bold) * Math.sin(angle) + lineHeight * Math.cos(angle),
						) + 6,
					);
					if (height > baseHeight && height > (heights.get(rowKey) ?? 0)) {
						heights.set(rowKey, height);
					}
					continue;
				}
				if (look.wrap) {
					const row = meta.rows.shownAt(rowKey);
					const col = meta.cols.shownAt(colKey);
					if (row < 0 || col < 0 || mergedCells.has(`${row},${col}`)) {
						continue;
					}
					const width = Math.max(20, (meta.colProps.get(colKey)?.size ?? pixelsOf.col(sheet.baseW)) - 6);
					const letterSize = (look.size * 4) / 3;
					lineCount = 0;
					for (const paragraph of this.book.shown(sheet, row, col).split('\n')) {
						let used = 0;
						for (const letter of paragraph) {
							used += letter.charCodeAt(0) > 0x2e7f ? letterSize : letterSize * 0.52;
						}
						lineCount += Math.max(1, Math.ceil(used / width));
					}
				}
				const height = Math.min(545, Math.ceil(lineCount * lineHeight + 3));
				if (height > baseHeight && height > (heights.get(rowKey) ?? 0)) {
					heights.set(rowKey, height);
				}
			}
		}
		return heights;
	}
	private tile(sheet: Sheet, tileRow: number, tileCol: number): Tile {
		const tile: Tile = { r: tileRow, c: tileCol, i: [], t: [], s: [], k: [], x: {} };
		const meta = sheet.meta;
		const marks = this.marks.get(sheet);
		const links = meta.links;
		const tables = this.styled(sheet).filter(
			table =>
				table.area.r1 < (tileRow + 1) * TILE_ROWS &&
				table.area.r2 >= tileRow * TILE_ROWS &&
				table.area.c1 < (tileCol + 1) * TILE_COLS &&
				table.area.c2 >= tileCol * TILE_COLS,
		);
		for (let rowInTile = 0; rowInTile < TILE_ROWS; rowInTile++) {
			const row = tileRow * TILE_ROWS + rowInTile;
			if (row >= MAX_ROWS) {
				break;
			}
			for (let colInTile = 0; colInTile < TILE_COLS; colInTile++) {
				const col = tileCol * TILE_COLS + colInTile;
				const painted = this.book.paint(sheet, row, col);
				const index = rowInTile * TILE_COLS + colInTile;
				const dress = this.dress(sheet, row, col, painted.style, tables);
				let kind = painted.kind;
				if (meta.valid.length && this.lists(sheet, row, col)) {
					kind |= LIST;
				}
				if (marks?.has(meta.rows.keptAt(row) * MAX_COLS + meta.cols.keptAt(col))) {
					kind |= MARK;
				}
				if (meta.notes.size && meta.notes.has(`${row},${col}`)) {
					kind |= NOTE;
				}
				if (
					links.length &&
					links.some(link => row >= link.area.r1 && row <= link.area.r2 && col >= link.area.c1 && col <= link.area.c2)
				) {
					kind |= LINK;
				}
				if (painted.stale) {
					kind |= OLD;
				}
				if (!kind && !painted.style && !dress) {
					continue;
				}
				tile.i.push(index);
				tile.t.push(painted.text.length > 2000 ? painted.text.slice(0, 2000) : painted.text);
				tile.s.push(painted.style);
				tile.k.push(kind);
				const runs = painted.kind === 2 ? this.book.runsAt(sheet, row, col) : undefined;
				const picture = this.book.pictureAt(sheet, row, col);
				if (painted.color || dress || runs || picture) {
					tile.x[index] = {
						color: painted.color,
						...dress,
						...(runs ? { runs: shownRuns(this.book.styles, runs) } : {}),
						...(picture ? { picture, bare: true } : {}),
					};
				}
			}
		}
		return tile;
	}
	private lists(sheet: Sheet, row: number, col: number): boolean {
		const check = validAt(sheet, row, col);
		return check?.type === 'list' && !check.bare;
	}
	private stats(sheet: Sheet, areas: Area[]): unknown {
		let count = 0;
		let sum = 0;
		let numberCount = 0;
		let min = Infinity;
		let max = -Infinity;
		for (const area of areas) {
			this.book.eachKept(sheet, area, (row, col) => {
				if (sheet.meta.rowProps.get(sheet.meta.rows.keptAt(row))?.hidden) {
					return;
				}
				const value = this.book.value(sheet, row, col);
				if (value === null) {
					return;
				}
				count++;
				if (typeof value === 'number') {
					numberCount++;
					sum += value;
					min = Math.min(min, value);
					max = Math.max(max, value);
				}
			});
		}
		return {
			n: count,
			nums: numberCount,
			sum: +sum.toPrecision(15),
			avg: numberCount ? +(sum / numberCount).toPrecision(12) : 0,
			min: numberCount ? min : 0,
			max: numberCount ? max : 0,
		};
	}
	/** The cells as text and as a table other programs read with their looks and full numbers. */
	private clip(sheet: Sheet, area: Area): unknown {
		const { book } = this;
		const lastRow = Math.min(area.r2, Math.max(area.r1, sheet.meta.usedR - 1));
		const lastCol = Math.min(area.c2, Math.max(area.c1, sheet.meta.usedC - 1));
		if ((lastRow - area.r1 + 1) * (lastCol - area.c1 + 1) > 500000) {
			throw new Problem('tooMany');
		}
		const fontCss = (look: Look) =>
			`font-family:${look.font.replace(/[^\w\s-\u4e00-\u9fff]/g, '')};font-size:${look.size}pt${look.bold ? ';font-weight:bold' : ''}${look.italic ? ';font-style:italic' : ''}${look.underline ? ';text-decoration:underline' : ''}${look.color ? `;color:${look.color}` : ''}`;
		const lettersHtml = (text: string, runs: Runs, look: Look) =>
			lettersOf(text, shownRuns(book.styles, runs), look)
				.map(piece => {
					const html = `<span style="${escapeHtml(fontCss(piece.look))}">${escapeHtml(piece.text)}</span>`;
					return piece.look.raised === 'superscript' ? `<sup>${html}</sup>` : piece.look.raised ? `<sub>${html}</sub>` : html;
				})
				.join('');
		const textLines: string[] = [];
		const htmlRows: string[] = [];
		const styles = new Map<number, string>();
		for (let row = area.r1; row <= lastRow; row++) {
			if (sheet.meta.rowProps.get(sheet.meta.rows.keptAt(row))?.hidden) {
				continue;
			}
			const line: string[] = [];
			const htmlCells: string[] = [];
			for (let col = area.c1; col <= lastCol; col++) {
				const painted = book.paint(sheet, row, col);
				const value = book.value(sheet, row, col);
				const look = book.styles.looks[painted.style];
				line.push(/[\t\n"]/.test(painted.text) ? `"${painted.text.replace(/"/g, '""')}"` : painted.text);
				let style = styles.get(painted.style);
				if (style === undefined) {
					style = `${fontCss(look)}${look.fill ? `;background:${look.fill}` : ''}${look.h ? `;text-align:${look.h}` : ''}${look.wrap ? ';white-space:normal' : ''}${look.top ? ';border-top:.5pt solid' : ''}${look.bottom ? ';border-bottom:.5pt solid' : ''}${look.left ? ';border-left:.5pt solid' : ''}${look.right ? ';border-right:.5pt solid' : ''}${look.fmt !== 'General' ? `;mso-number-format:'${look.fmt.replace(/["';]/g, sign => `\\${sign}`)}'` : ''}`;
					styles.set(painted.style, style);
				}
				const runs = painted.kind === 2 ? book.runsAt(sheet, row, col) : undefined;
				htmlCells.push(
					`<td style="${escapeHtml(style)}"${typeof value === 'number' ? ` x:num="${value}"` : typeof value === 'string' ? ' x:str' : ''}>${(runs ? lettersHtml(painted.text, runs, look) : escapeHtml(painted.text)).replace(/\n/g, '<br>')}</td>`,
				);
			}
			textLines.push(line.join('\t'));
			htmlRows.push(`<tr>${htmlCells.join('')}</tr>`);
		}
		return {
			text: textLines.join('\r\n'),
			html: `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><table>${htmlRows.join('')}</table></body></html>`,
		};
	}
	private filled(sheet: Sheet, row: number, col: number): boolean {
		return row >= 0 && col >= 0 && row < sheet.meta.usedR && col < sheet.meta.usedC && this.book.value(sheet, row, col) !== null;
	}
	/** The filled block around a cell. */
	private region(sheet: Sheet, row: number, col: number): Area {
		const area = { r1: row, c1: col, r2: row, c2: col };
		for (let hasGrown = true; hasGrown;) {
			hasGrown = false;
			const rowFilled = (row: number) => {
				for (let col = area.c1 - 1; col <= area.c2 + 1; col++) {
					if (this.filled(sheet, row, col)) {
						return true;
					}
				}
				return false;
			};
			const colFilled = (col: number) => {
				for (let row = area.r1 - 1; row <= area.r2 + 1; row++) {
					if (this.filled(sheet, row, col)) {
						return true;
					}
				}
				return false;
			};
			while (area.r1 > 0 && rowFilled(area.r1 - 1)) {
				area.r1--;
				hasGrown = true;
			}
			while (area.r2 < sheet.meta.usedR - 1 && rowFilled(area.r2 + 1)) {
				area.r2++;
				hasGrown = true;
			}
			while (area.c1 > 0 && colFilled(area.c1 - 1)) {
				area.c1--;
				hasGrown = true;
			}
			while (area.c2 < sheet.meta.usedC - 1 && colFilled(area.c2 + 1)) {
				area.c2++;
				hasGrown = true;
			}
		}
		return area;
	}
	/** A block and whether its first row reads as headings: text above something else. */
	private block(sheet: Sheet, area: Area): { area: Area; head: boolean } {
		const trimmed = {
			...area,
			r2: Math.min(area.r2, Math.max(area.r1, sheet.meta.usedR - 1)),
			c2: Math.min(area.c2, Math.max(area.c1, sheet.meta.usedC - 1)),
		};
		let isText = trimmed.r2 > trimmed.r1;
		let differs = false;
		for (let col = trimmed.c1; col <= trimmed.c2 && isText; col++) {
			const heading = this.book.value(sheet, trimmed.r1, col);
			isText = heading === null || typeof heading === 'string';
			const below = this.book.value(sheet, trimmed.r1 + 1, col);
			differs ||=
				typeof below === 'number' ||
				(!!this.book.styles.looks[this.book.styleAt(sheet, trimmed.r1, col)].bold &&
					!this.book.styles.looks[this.book.styleAt(sheet, trimmed.r1 + 1, col)].bold);
		}
		return { area: trimmed, head: isText && (differs || sheet.meta.freeze.r === trimmed.r1 + 1) };
	}
	private longest(sheet: Sheet, col: number): [string, number][] {
		const best: [string, number][] = [];
		let least = 0;
		for (let row = 0; row < Math.min(sheet.meta.usedR, 200000); row++) {
			const text = this.book.shown(sheet, row, col);
			if (!text || (best.length > 30 && text.length <= least)) {
				continue;
			}
			best.push([
				text
					.split('\n')
					.reduce((longest, line) => (line.length > longest.length ? line : longest), '')
					.slice(0, 400),
				this.book.styleAt(sheet, row, col),
			]);
			if (best.length > 60) {
				best.sort((first, second) => second[0].length - first[0].length);
				best.length = 30;
				least = best[29][0].length;
			}
		}
		return best;
	}
	/** Cells for the chat, whose reference names them already: the first line stays only when it says that rows are left out. */
	private excerpt(sheet: Sheet, area: Area, max: number): string {
		const table = this.table(sheet, area, false, Math.max(1, Math.floor(max / 6)));
		const firstLineEnd = table.indexOf('\n');
		const text = table.slice(0, firstLineEnd).endsWith(')') ? table : table.slice(firstLineEnd + 1);
		if (text.length <= max) {
			return text;
		}
		const kept = text.slice(0, max - 60);
		return `${kept.slice(0, kept.lastIndexOf('\n'))}\n(the rest left out, read it with office_read)`;
	}
	/** Where Ctrl and an arrow key lead. */
	private edge(sheet: Sheet, row: number, col: number, direction: string): { r: number; c: number } {
		const rowStep = direction === 'down' ? 1 : direction === 'up' ? -1 : 0;
		const colStep = direction === 'right' ? 1 : direction === 'left' ? -1 : 0;
		const maxRow = MAX_ROWS - 1;
		const maxCol = MAX_COLS - 1;
		const isFilled = (row: number, col: number) => this.filled(sheet, row, col);
		let nextRow = row;
		let nextCol = col;
		const canStep = () =>
			nextRow + rowStep >= 0 && nextRow + rowStep <= maxRow && nextCol + colStep >= 0 && nextCol + colStep <= maxCol;
		if ((!rowStep && !colStep) || !canStep()) {
			return { r: row, c: col };
		}
		if (isFilled(nextRow, nextCol) && isFilled(nextRow + rowStep, nextCol + colStep)) {
			while (canStep() && isFilled(nextRow + rowStep, nextCol + colStep)) {
				nextRow += rowStep;
				nextCol += colStep;
			}
			return { r: nextRow, c: nextCol };
		}
		nextRow += rowStep;
		nextCol += colStep;
		while (canStep() && !isFilled(nextRow, nextCol)) {
			if ((rowStep > 0 && nextRow >= sheet.meta.usedR) || (colStep > 0 && nextCol >= sheet.meta.usedC)) {
				return { r: rowStep > 0 ? maxRow : nextRow, c: colStep > 0 ? maxCol : nextCol };
			}
			nextRow += rowStep;
			nextCol += colStep;
		}
		return { r: nextRow, c: nextCol };
	}
	private find(
		sheet: Sheet,
		query: { r: number; c: number; text: string; back?: boolean; match?: boolean; whole?: boolean; all?: boolean },
	): unknown {
		const wanted = query.match ? query.text : query.text.toLowerCase();
		const sheets = query.all ? this.book.sheets.filter(candidate => !candidate.other && candidate.state === 'visible') : [sheet];
		let hitCount = 0;
		let next: [number, number, number] | undefined;
		let first: [number, number, number] | undefined;
		let last: [number, number, number] | undefined;
		const startSheet = sheets.indexOf(sheet);
		const orderOf = (hit: [number, number, number]) => (hit[0] - startSheet) * 1e11 + hit[1] * MAX_COLS + hit[2];
		const startOrder = query.r * MAX_COLS + query.c;
		sheets.forEach((searched, sheetIndex) => {
			this.book.eachKept(searched, { r1: 0, c1: 0, r2: searched.meta.usedR - 1, c2: searched.meta.usedC - 1 }, (row, col) => {
				const value = this.book.value(searched, row, col);
				if (value === null) {
					return;
				}
				const matches = (text: string) => {
					const compared = query.match ? text : text.toLowerCase();
					return query.whole ? compared === wanted : compared.includes(wanted);
				};
				if (!matches(this.book.shown(searched, row, col)) && !(typeof value === 'number' && matches(general(value)))) {
					return;
				}
				hitCount++;
				const hit: [number, number, number] = [sheetIndex, row, col];
				const order = orderOf(hit);
				first ??= hit;
				if (query.back ? order < startOrder : order > startOrder && !next) {
					next = hit;
				}
				last = hit;
			});
		});
		const hit = next ?? (query.back ? last : first);
		return { n: hitCount, hit: hit && { s: sheets[hit[0]].id, r: hit[1], c: hit[2] } };
	}
	private uniques(sheet: Sheet, col: number): unknown {
		const filter = sheet.meta.filter;
		if (!filter) {
			throw new Problem('noFilter');
		}
		const counted = new Map<string, { v: One; n: number }>();
		const passes = rowFilter(this.book, sheet, filter, col - filter.area.c1);
		for (let row = filter.area.r1 + 1; row <= Math.min(filter.area.r2, sheet.meta.usedR - 1); row++) {
			if (!passes(row)) {
				continue;
			}
			const text = this.book.shown(sheet, row, col);
			const entry = counted.get(text);
			if (entry) {
				entry.n++;
			} else {
				counted.set(text, { v: this.book.value(sheet, row, col), n: 1 });
			}
			if (counted.size > 20000) {
				break;
			}
		}
		const sorted = [...counted].sort((first, second) =>
			first[1].v === null
				? 1
				: second[1].v === null
					? -1
					: typeof first[1].v === 'number' && typeof second[1].v === 'number'
						? first[1].v - second[1].v
						: typeof first[1].v === typeof second[1].v
							? first[0].localeCompare(second[0])
							: typeof first[1].v === 'number'
								? -1
								: 1,
		);
		return {
			list: sorted.map(([text, entry]) => [text, entry.n]),
			keep: filter.by.get(col - filter.area.c1),
			test: filter.tests?.get(col - filter.area.c1),
			kept: filter.kept?.has(col - filter.area.c1),
		};
	}

	// --- what the agent reads ---
	read(args: unknown): string {
		const query = args as { sheet?: string; range?: string; what?: 'overview' | 'values' | 'formulas'; find?: string; max?: number };
		const { book } = this;
		if (!query.range && !query.find && query.what !== 'values' && query.what !== 'formulas') {
			return this.outline();
		}
		const sheet = query.sheet
			? book.sheets.find(candidate => candidate.name.toLowerCase() === query.sheet!.toLowerCase())
			: (book.sheets.find(candidate => candidate.state === 'visible') ?? book.sheets[0]);
		if (!sheet) {
			throw new Problem('noSheet', query.sheet);
		}
		if (query.find) {
			const hits: string[] = [];
			const wanted = query.find.toLowerCase();
			let hitCount = 0;
			book.eachKept(sheet, { r1: 0, c1: 0, r2: sheet.meta.usedR - 1, c2: sheet.meta.usedC - 1 }, (row, col) => {
				const text = book.shown(sheet, row, col);
				if (text.toLowerCase().includes(wanted) && ++hitCount <= 200) {
					hits.push(`${cellName(row, col)}: ${text}`);
				}
			});
			return `${hitCount} cells of ${sheet.name} contain "${query.find}"${hitCount > 200 ? ' (the first 200)' : ''}:\n${hits.join('\n')}`;
		}
		const area = query.range ? parseArea(query.range) : { r1: 0, c1: 0, r2: sheet.meta.usedR - 1, c2: sheet.meta.usedC - 1 };
		if (!area) {
			throw new Problem('badRange', query.range);
		}
		return this.table(sheet, area, query.what === 'formulas', Math.min(Math.max(query.max ?? 4000, 1), 40000));
	}
	table(sheet: Sheet, area: Area, formulas: boolean, max: number): string {
		const lastCol = Math.min(area.c2, Math.max(area.c1, sheet.meta.usedC - 1));
		const lastRow = Math.min(area.r2, Math.max(area.r1, sheet.meta.usedR - 1));
		const colCount = lastCol - area.c1 + 1;
		const lastShown = Math.min(lastRow, area.r1 + Math.max(1, Math.floor(max / colCount)) - 1);
		const lines = [
			`${sheet.name}!${areaName({ ...area, r2: lastShown, c2: lastCol })}${lastShown < lastRow ? ` (rows ${lastShown + 2} to ${lastRow + 1} left out, ask for them by range)` : ''}`,
		];
		lines.push(['', ...Array.from({ length: colCount }, (_col, index) => cellName(0, area.c1 + index).slice(0, -1))].join('\t'));
		for (let row = area.r1; row <= lastShown; row++) {
			const line = [`${row + 1}${sheet.meta.rowProps.get(sheet.meta.rows.keptAt(row))?.hidden ? ' (hidden)' : ''}`];
			let hasText = false;
			for (let col = area.c1; col <= lastCol; col++) {
				const formula = formulas ? this.book.formula(sheet, row, col) : undefined;
				const text =
					formula !== undefined
						? `=${forPeople(formula)} -> ${this.book.shown(sheet, row, col)}`
						: this.book.shown(sheet, row, col);
				hasText ||= !!text;
				line.push(text.replace(/[\t\n\r]+/g, ' ').slice(0, 1000));
			}
			if (hasText) {
				while (line.length > 1 && !line[line.length - 1]) {
					line.pop();
				}
				lines.push(line.join('\t'));
			}
		}
		for (const [key, note] of sheet.meta.notes) {
			const [row, col] = key.split(',').map(Number);
			if (row >= area.r1 && row <= lastShown && col >= area.c1 && col <= lastCol) {
				lines.push(`Note at ${cellName(row, col)}: ${note.text}`);
			}
		}
		return lines.join('\n');
	}
	private outline(): string {
		const { book } = this;
		const lines: string[] = [];
		for (const sheet of book.sheets) {
			const meta = sheet.meta;
			lines.push(
				`Sheet "${sheet.name}"${sheet.state !== 'visible' ? ` (${sheet.state})` : ''}${sheet.other ? ' (a chart sheet, not shown by the plugin)' : `: ${meta.usedR} rows, ${meta.usedC} columns${meta.usedR ? `, used ${areaName({ r1: 0, c1: 0, r2: meta.usedR - 1, c2: meta.usedC - 1 })}` : ''}`}`,
			);
			if (sheet.other || (!meta.usedR && !meta.things.length)) {
				continue;
			}
			if (meta.freeze.r || meta.freeze.c) {
				lines.push(`  frozen: ${meta.freeze.r} rows, ${meta.freeze.c} columns`);
			}
			if (meta.filter) {
				lines.push(`  filter on ${areaName(meta.filter.area)}`);
			}
			if (meta.merges.length) {
				lines.push(
					`  merged: ${meta.merges.slice(0, 20).map(areaName).join(', ')}${meta.merges.length > 20 ? ` and ${meta.merges.length - 20} more` : ''}`,
				);
			}
			lines.push(...sheetFacts(book, sheet));
			lines.push(
				this.table(sheet, { r1: 0, c1: 0, r2: Math.min(7, meta.usedR - 1), c2: Math.min(25, meta.usedC - 1) }, false, 400)
					.split('\n')
					.slice(1)
					.map(line => `  ${line}`)
					.join('\n'),
			);
		}
		for (const table of book.tables) {
			lines.push(`Table "${table.name}" ${book.sheetName(table.s)}!${areaName(table.area)}: ${table.cols.join(', ')}`);
		}
		const names = book.names.filter(name => !name.hidden && !name.name.startsWith('_xlnm.'));
		if (names.length) {
			lines.push(
				`Names: ${names
					.slice(0, 50)
					.map(name => `${name.name} = ${name.text}`)
					.join('; ')}`,
			);
		}
		return lines.join('\n');
	}
}
/** A cell's look with what its table gives where it has nothing of its own; rules go over both. */
function under(added: Partial<Look> | undefined, own: Look | undefined, plain: Look, dress: Dress | undefined): Dress | undefined {
	if (!added) {
		return dress;
	}
	const missing: Record<string, unknown> = {};
	for (const [name, value] of Object.entries(added)) {
		const ownValue = own?.[name as keyof Look];
		if (ownValue === undefined || ownValue === plain[name as keyof Look]) {
			missing[name] = value;
		}
	}
	return { ...dress, look: { ...missing, ...dress?.look } };
}
serve(
	(bytes, name) => new SheetDoc(bytes, name),
	name => {
		if (!/\.xls[xm]$/i.test(name)) {
			return new Uint8Array();
		}
		const book = new Book();
		book.addSheet('Sheet1');
		return XlsxFile.from(book).save();
	},
);
