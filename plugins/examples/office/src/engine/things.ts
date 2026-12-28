import { Chart, nameOf, Values, Words } from '../charts/model';
import { ChartChange, editChart, From, newChart, refsMoved, Way, wayOf } from '../charts/edit';
import { readChart } from '../charts/read';
import { Problem } from '../core/problem';
import { childNamed, localName, parseXml } from '../core/xml';
import type { Book } from './book';
import { absoluteArea, Area, areaName, cellArea, sheetPrefix } from './formula';

import type { Sheet } from './sheet';
import { isDateFormat } from './styles';
import { Err, One } from './values';

export interface Point {
	readonly r: number;
	readonly c: number;
}
/** A corner of something that lies on the cells: the cell it is in and how far into it, in pixels. */
export interface Corner extends Point {
	readonly x: number;
	readonly y: number;
}
/** A picture or a chart on the cells. Never changed in place. */
export interface Thing {
	readonly id: number;
	readonly kind: 'picture' | 'chart' | 'other';
	/** The picture's part, or the chart's. */ readonly part?: string;
	readonly title?: string;
	readonly from: Corner;
	readonly to?: Corner;
	readonly size?: { readonly w: number; readonly h: number };
	/** `one`: keeps its size when cells do not; `abs`: stays where it is. */ readonly hold?: 'one' | 'abs';
	/** Which element of the file's drawing it is. */ readonly elementIndex?: number;
	/** The chart as the file would have it now. */ readonly xml?: string;
	/** A picture that is not in the file yet, base64. */ readonly data?: string;
	readonly ext?: string;
}
/** Where something on the cells lies after rows or columns moved; `moved`: what becomes of one place. */
export function shiftedThing<P extends Point, T extends { readonly from: P; readonly to?: P; readonly hold?: Thing['hold'] }>(
	thing: T,
	moved: (place: P) => P,
): T {
	if (thing.hold === 'abs') {
		return thing;
	}
	const from = moved(thing.from);
	if (!thing.to) {
		return { ...thing, from };
	}
	const rowOffset = from.r - thing.from.r;
	const colOffset = from.c - thing.from.c;
	return {
		...thing,
		from,
		to: thing.hold ? { ...thing.to, r: thing.to.r + rowOffset, c: thing.to.c + colOffset } : moved(thing.to),
	};
}
export type ThingOp =
	| { t: 'thing'; do: 'picture'; s: number; data: string; ext: string; name?: string; from: Corner; to: Corner }
	| { t: 'thing'; do: 'move'; s: number; id: number; from: Corner; to?: Corner; size?: { w: number; h: number } }
	| { t: 'thing'; do: 'remove' | 'front' | 'back'; s: number; id: number }
	| { t: 'thing'; do: 'copy'; from: number; id: number; s: number; at: Corner; to?: Corner }
	/** Makes a chart (without `id`: from the cells in `area`, at `from`) or changes one. */
	| { t: 'chart'; s: number; id?: number; area?: Area; of?: number; rows?: boolean; from?: Corner; to?: Corner; set: ChartChange };
export const MIME: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	bmp: 'image/bmp',
	webp: 'image/webp',
	svg: 'image/svg+xml',
	tif: 'image/tiff',
	tiff: 'image/tiff',
};
/** What kind of picture the page gets. An svg says so itself; a WMF or EMF has become one by then. */
export const typeOf = (bytes: Uint8Array, source: { ext?: string; part?: string }): string | undefined =>
	bytes[0] === 60 ? MIME.svg : MIME[(source.ext ?? /\.(\w+)$/.exec(source.part ?? '')?.[1] ?? '').toLowerCase()];

// --- charts from cells ---
const NAMES = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
/** The colours of the file by their names. */
export const themeOf = (book: Book): Record<string, string> => Object.fromEntries(book.styles.theme.map((c, i) => [NAMES[i], c]));
const flat = (value: One): number | string | null =>
	value === null || value instanceof Err ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value;
/** What the cells of a place hold now, as a chart wants them; undefined when the place is not in this workbook. */
export function valuesAt(book: Book, formula: string, visibleOnly: boolean): Values | undefined {
	const places = book.places(formula);
	if (!places?.length) {
		return undefined;
	}
	const list: (number | string | null)[] = [];
	const levels: (string | null)[][] = [];
	let format: string | undefined;
	for (const { s: sheet, a: area } of places) {
		const lastRow = Math.min(area.r2, Math.max(area.r1, sheet.meta.usedR - 1));
		const lastCol = Math.min(area.c2, Math.max(area.c1, sheet.meta.usedC - 1));
		const down = lastCol - area.c1 <= lastRow - area.r1;
		const rows = visibleOnly ? sheet.meta.rowProps : undefined;
		const cols = visibleOnly ? sheet.meta.colProps : undefined;
		const read = (r: number, c: number) => {
			const value = flat(book.value(sheet, r, c));
			if (typeof value === 'number') {
				format ??= book.formatAt(sheet, r, c);
			}
			return value;
		};
		if (down) {
			for (let r = area.r1; r <= lastRow; r++) {
				if (rows?.size && rows.get(sheet.meta.rows.keptAt(r))?.hidden) {
					continue;
				}
				list.push(read(r, lastCol));
				for (let c = lastCol - 1; c >= area.c1; c--) {
					(levels[lastCol - 1 - c] ??= []).push(book.shown(sheet, r, c) || null);
				}
			}
		} else {
			for (let c = area.c1; c <= lastCol; c++) {
				if (cols?.size && cols.get(sheet.meta.cols.keptAt(c))?.hidden) {
					continue;
				}
				list.push(read(lastRow, c));
				for (let r = lastRow - 1; r >= area.r1; r--) {
					(levels[lastRow - 1 - r] ??= []).push(book.shown(sheet, r, c) || null);
				}
			}
		}
	}
	return { f: formula, format: format ?? 'General', list, ...(levels.length ? { levels } : {}) };
}
const kept = new WeakMap<Thing, Chart>();
/** A chart with the values its cells hold now. */
export function chartOf(book: Book, thing: Thing): Chart {
	let chart = kept.get(thing);
	if (!chart) {
		kept.set(thing, (chart = readChart(thing.xml!, themeOf(book))));
	}
	const withCells = (values: Values | undefined) => (values?.f ? (valuesAt(book, values.f, chart!.visible) ?? values) : values);
	const withText = <T extends Words | undefined>(words: T): T => {
		const current = words?.f ? valuesAt(book, words.f, false) : undefined;
		return words && current ? { ...words, text: textAt(book, words.f!) } : words;
	};
	return {
		...chart,
		y1904: chart.y1904 ?? book.y1904,
		title: withText(chart.title),
		axes: chart.axes.map(a => ({ ...a, title: withText(a.title) })),
		groups: chart.groups.map(group => ({
			...group,
			series: group.series.map(series => ({
				...series,
				name: series.name.f ? { f: series.name.f, text: textAt(book, series.name.f) || series.name.text } : series.name,
				cats: withCells(series.cats),
				vals: withCells(series.vals),
				sizes: withCells(series.sizes),
				errors: series.errors.map(e => ({ ...e, plus: withCells(e.plus), minus: withCells(e.minus) })),
			})),
		})),
	};
}
const textAt = (book: Book, formula: string): string =>
	(book.places(formula) ?? [])
		.flatMap(({ s: sheet, a: area }) => {
			const texts: string[] = [];
			for (let r = area.r1; r <= Math.min(area.r2, area.r1 + 9); r++) {
				for (let c = area.c1; c <= Math.min(area.c2, area.c1 + 9); c++) {
					texts.push(book.shown(sheet, r, c));
				}
			}
			return texts;
		})
		.filter(Boolean)
		.join(' ');

/** The series a chart of these cells has: which way they run, where the headings are, and what the categories are. */
export function seriesFrom(book: Book, sheet: Sheet, area: Area, way: Way, byRows?: boolean): From[] {
	const used = {
		r1: area.r1,
		c1: area.c1,
		r2: Math.min(area.r2, Math.max(area.r1, sheet.meta.usedR - 1)),
		c2: Math.min(area.c2, Math.max(area.c1, sheet.meta.usedC - 1)),
	};
	const valueAt = (r: number, c: number) => book.value(sheet, r, c);
	const isNumber = (r: number, c: number) => typeof valueAt(r, c) === 'number';
	const isDate = (r: number, c: number) => isNumber(r, c) && isDateFormat(book.formatAt(sheet, r, c) ?? '');
	if ((used.r2 - used.r1 + 1) * (used.c2 - used.c1 + 1) > 5e6) {
		throw new Problem('tooMany');
	}
	const anyOf = (from: number, to: number, test: (i: number) => boolean) => {
		for (let i = from; i <= Math.min(to, from + 50); i++) {
			if (test(i)) {
				return true;
			}
		}
		return false;
	};
	const isXy = way.kind === 'scatter' || way.kind === 'bubble';
	// headings: words or years over numbers, or a corner left empty
	const hasYears =
		typeof valueAt(used.r1, used.c1) === 'string' &&
		used.c2 > used.c1 &&
		used.r2 > used.r1 &&
		!anyOf(used.c1 + 1, used.c2, c => {
			const value = valueAt(used.r1, c);
			return typeof value !== 'number' || value % 1 !== 0 || value < 1900 || value > 2100;
		});
	const cornerEmpty = valueAt(used.r1, used.c1) === null && used.r2 > used.r1 && used.c2 > used.c1;
	const headRow =
		used.r2 > used.r1 &&
		(cornerEmpty ||
			hasYears ||
			(!anyOf(used.c1 + 1, used.c2, c => isNumber(used.r1, c) && !isDate(used.r1, c)) &&
				(used.c2 > used.c1 || !isNumber(used.r1, used.c1)) &&
				anyOf(used.c1, used.c2, c => typeof valueAt(used.r1, c) === 'string' || isDate(used.r1, c))));
	const firstRow = used.r1 + (headRow ? 1 : 0);
	const headCol =
		used.c2 > used.c1 &&
		(cornerEmpty ||
			(!isXy && !anyOf(firstRow, used.r2, r => isNumber(r, used.c1) && !isDate(r, used.c1))) ||
			isDate(firstRow, used.c1) ||
			/* months, years and numbers of lines name what stands beside them */ (!isXy &&
				used.r2 - firstRow > 1 &&
				!anyOf(
					firstRow,
					used.r2,
					r => !isNumber(r, used.c1) || (r > firstRow && valueAt(r, used.c1) !== (valueAt(r - 1, used.c1) as number) + 1),
				)));
	const rows = byRows ?? (!isXy && used.c2 - used.c1 > used.r2 - used.r1);
	const prefix = sheetPrefix(sheet.name);
	const series: From[] = [];
	const lineRef = (i: number, from: number, to: number) =>
		prefix + absoluteArea(rows ? { r1: i, c1: from, r2: i, c2: to } : { r1: from, c1: i, r2: to, c2: i });
	const cellRef = (r: number, c: number) => prefix + absoluteArea(cellArea(r, c));
	const firstLine = rows ? used.r1 + (headRow ? 1 : 0) : used.c1 + (headCol ? 1 : 0);
	const lastLine = rows ? used.r2 : used.c2;
	const from = rows ? used.c1 + (headCol ? 1 : 0) : used.r1 + (headRow ? 1 : 0);
	const to = rows ? used.c2 : used.r2;
	const hasNames = rows ? headCol : headRow;
	const hasCats = rows ? headRow : headCol;
	const nameOfLine = (i: number) => (hasNames ? { name: rows ? cellRef(i, used.c1) : cellRef(used.r1, i) } : {});
	if (isXy) {
		const xLine = !hasCats && lastLine > firstLine ? firstLine : undefined;
		const cats = xLine === undefined ? (hasCats ? lineRef(rows ? used.r1 : used.c1, from, to) : undefined) : lineRef(xLine, from, to);
		const start = xLine === undefined ? firstLine : firstLine + 1;
		if (way.kind === 'bubble') {
			for (let i = start; i <= lastLine; i += 2) {
				series.push({
					...nameOfLine(i),
					...(cats ? { cats } : {}),
					vals: lineRef(i, from, to),
					...(i < lastLine ? { sizes: lineRef(i + 1, from, to) } : {}),
				});
			}
		} else {
			for (let i = start; i <= lastLine && series.length < 255; i++) {
				series.push({ ...nameOfLine(i), ...(cats ? { cats } : {}), vals: lineRef(i, from, to) });
			}
		}
		return series;
	}
	const cats = hasCats ? lineRef(rows ? used.r1 : used.c1, from, to) : undefined;
	const hasNumbers = (i: number) => anyOf(from, to, k => (rows ? isNumber(i, k) : isNumber(k, i)));
	const anyNumbers = anyOf(firstLine, lastLine, hasNumbers);
	// more columns of words beside the first are no series
	for (let i = firstLine; i <= lastLine && series.length < (way.kind === 'pie' ? 1 : 255); i++) {
		if (anyNumbers && !hasNumbers(i)) {
			continue;
		}
		series.push({ ...nameOfLine(i), ...(cats ? { cats } : {}), vals: lineRef(i, from, to) });
	}
	return series;
}

/** What the page shows of a chart to change it. */
export interface ChartFacts {
	way: Way;
	title?: string;
	legend?: string;
	labels?: 'val' | 'pct' | 'cat';
	xTitle?: string;
	yTitle?: string;
	grid: boolean;
	min?: number;
	max?: number;
	area?: string;
	axes: boolean;
	series: { name: string; color?: string; way: Way; second: boolean }[];
	parts: { name: string; color?: string }[];
}
export function chartFacts(book: Book, sheet: Sheet, thing: Thing): ChartFacts {
	const chart = chartOf(book, thing);
	const space = parseXml(thing.xml!).children.find(element => localName(element) === 'chartSpace')!;
	const groups = (childNamed(childNamed(space, 'chart'), 'plotArea')?.children ?? []).filter(element =>
		/Chart$/.test(localName(element)),
	);
	const ways = groups.map(wayOf);
	const first = chart.groups[0];
	const entries = chart.groups
		.flatMap((group, i) =>
			group.series.map(series => ({ q: series, g: group, way: ways[i], second: i > 0 && group.axes.join() !== first.axes.join() })),
		)
		.sort((a, b) => a.q.order - b.q.order);
	const paletteColor = (n: number) => chart.palette[n % chart.palette.length];
	const isLined = (kind: string) => kind === 'line' || kind === 'scatter';
	const isXy = first?.kind === 'scatter' || first?.kind === 'bubble';
	const axes = chart.axes.filter(a => first?.axes.includes(a.id));
	const xAxis = isXy ? (axes.find(a => /[bt]/.test(a.side)) ?? axes[0]) : axes.find(a => a.kind !== 'val');
	const yAxis = axes.find(a => a !== xAxis && a.kind === 'val');
	const labels = entries[0]?.q.labels ?? first?.labels;
	const places = entries.flatMap(({ q }) => [q.vals?.f, q.cats?.f, q.name.f, q.sizes?.f]).flatMap(f => (f ? (book.places(f) ?? []) : []));
	const bounds =
		places.length && places.every(p => p.s === places[0].s)
			? places
					.map(p => p.a)
					.reduce((a, b) => ({
						r1: Math.min(a.r1, b.r1),
						c1: Math.min(a.c1, b.c1),
						r2: Math.max(a.r2, b.r2),
						c2: Math.max(a.c2, b.c2),
					}))
			: undefined;
	return {
		way: ways[0] ?? { kind: 'bar' },
		title: chart.title?.text,
		legend: chart.legend?.side,
		labels: labels?.showsValue ? 'val' : labels?.showsCategory ? 'cat' : labels?.showsPercent ? 'pct' : undefined,
		xTitle: xAxis?.title?.text,
		yTitle: yAxis?.title?.text,
		grid: !!yAxis?.grid,
		min: yAxis?.min,
		max: yAxis?.max,
		axes: !!yAxis && first.kind !== 'radar',
		area: bounds && `${places[0].s === sheet ? '' : sheetPrefix(places[0].s.name)}${areaName(bounds)}`,
		series: entries.map(({ q: series, way, second }) => ({
			name: nameOf(series),
			color: (isLined(way.kind) ? (series.line?.c ?? series.marker?.fill?.c) : series.fill?.c) ?? paletteColor(series.index),
			way,
			second,
		})),
		parts:
			first?.kind === 'pie' || first?.kind === 'doughnut'
				? (first.series[0]?.vals?.list ?? []).slice(0, 30).map((_, i) => ({
						name: String(first.series[0].cats?.list[i] ?? i + 1),
						color: first.series[0].points.get(i)?.fill?.c ?? paletteColor(i),
					}))
				: [],
	};
}

// --- edits ---
export function doThing(book: Book, op: ThingOp): void {
	const sheet = book.sheet(op.s);
	const list = sheet.meta.things;
	const setThings = (things: readonly Thing[]) => book.meta(sheet, { things });
	const nextId = () => list.reduce((n, thing) => Math.max(n, thing.id), 0) + 1;
	const find = (id: number | undefined) => {
		const thing = list.find(x => x.id === id);
		if (!thing) {
			throw new Problem('noThing');
		}
		return thing;
	};
	if (op.t === 'chart') {
		const series = op.area
			? seriesFrom(book, book.sheet(op.of ?? op.s), op.area, op.set.way ?? { kind: 'bar' }, op.rows)
			: op.id === undefined
				? op.set.from
				: undefined;
		if (series && !series.length) {
			throw new Problem('noChartData');
		}
		if (op.id === undefined) {
			if (!series) {
				throw new Problem('noChartData');
			}
			const way = op.set.way ?? { kind: 'bar' as const };
			const single = series.length === 1;
			const isRound = way.kind === 'pie' || way.kind === 'doughnut';
			const corner = op.from ?? { r: 1, c: 1, x: 0, y: 0 };
			const title =
				op.set.title !== undefined ? op.set.title : single && series[0].name ? textAt(book, series[0].name) || null : null;
			setThings([
				...list,
				{
					id: nextId(),
					kind: 'chart',
					from: corner,
					to: op.to ?? { r: corner.r + 15, c: corner.c + 7, x: 0, y: 0 },
					xml: newChart({ legend: single && !isRound ? null : 'b', ...op.set, title, way, from: series }),
				},
			]);
			return;
		}
		const thing = find(op.id);
		if (!thing.xml) {
			throw new Problem('noThing');
		}
		setThings(
			list.map(x => (x === thing ? { ...thing, xml: editChart(thing.xml!, { ...op.set, ...(series ? { from: series } : {}) }) } : x)),
		);
		return;
	}
	if (op.do === 'picture') {
		if (!MIME[op.ext]) {
			throw new Problem('noPicture');
		}
		setThings([
			...list,
			{ id: nextId(), kind: 'picture', data: op.data, ext: op.ext, title: op.name, from: op.from, to: op.to, hold: 'one' },
		]);
		return;
	}
	if (op.do === 'copy') {
		const thing = book.sheet(op.from).meta.things.find(x => x.id === op.id);
		if (!thing || thing.kind === 'other' || (thing.kind === 'chart' && !thing.xml)) {
			throw new Problem('noThing');
		}
		setThings([
			...list,
			{ ...thing, id: nextId(), elementIndex: undefined, from: op.at, to: op.to ?? thing.to, size: op.to ? undefined : thing.size },
		]);
		return;
	}
	const thing = find(op.id);
	if (op.do === 'move') {
		setThings(
			list.map(x =>
				x === thing
					? {
							...thing,
							from: op.from,
							to: thing.to || !thing.size ? (op.to ?? thing.to) : undefined,
							size: op.size ?? thing.size,
						}
					: x,
			),
		);
		return;
	}
	const rest = list.filter(x => x !== thing);
	setThings(op.do === 'remove' ? rest : op.do === 'front' ? [...rest, thing] : [thing, ...rest]);
}

/** The places charts take their values from, named anew. */
export function renameChartPlaces(book: Book, to: (f: string) => string): void {
	for (const sheet of book.sheets) {
		const things = sheet.meta.things.map(thing => {
			const xml = thing.xml && refsMoved(thing.xml, to);
			return xml === thing.xml ? thing : { ...thing, xml };
		});
		if (things.some((thing, i) => thing !== sheet.meta.things[i])) {
			book.meta(sheet, { things });
		}
	}
}
