import type { Book } from './book';
import { Area, cellArea, covers, meets, Token } from './formula';
import type { Named, Sheet, Table } from './sheet';

/** A column's name as it is compared: in a formula some of its signs stand behind an apostrophe. */
const columnKey = (text: string): string => text.replace(/'(.)/g, '$1').toLowerCase();
/** A table's heading cells are its column names: when one is changed, the table and the formulas that name it follow. */
export function followHeadings(book: Book): void {
	for (const table of [...book.tables]) {
		const top = { r1: table.area.r1, c1: table.area.c1, r2: table.area.r1, c2: table.area.c2 };
		if (!table.head || !book.calculation.dirty.some(change => change.sheet.id === table.s && meets(change.area, top))) {
			continue;
		}
		const sheet = book.sheet(table.s);
		const cols = [...table.cols];
		const renamed: [string, string][] = [];
		for (let i = 0; i < cols.length; i++) {
			const c = table.area.c1 + i;
			const value = book.value(sheet, top.r1, c);
			const text = book.shown(sheet, top.r1, c);
			if (typeof value === 'string' && value === cols[i]) {
				continue;
			}
			const name = freshName(
				cols.filter((_, k) => k !== i),
				text || `Column${i + 1}`,
			);
			if (name !== value) {
				book.putCell(sheet, top.r1, c, name);
			}
			renamed.push([cols[i], name]);
			cols[i] = name;
		}
		if (!renamed.length) {
			continue;
		}
		book.putTables(book.tables.map(x => (x === table ? { ...table, cols } : x)));
		renameColumns(book, sheet, table, renamed);
	}
}
/** Formulas that name columns of the table name them anew; a table's own formulas may leave its name out. */
function renameColumns(book: Book, home: Sheet, table: Table, renamed: readonly [string, string][]): void {
	book.rewriteFormulas((token, sheet, r, c) => {
		if (token.t !== 'table') {
			return token;
		}
		const name = token.v.slice(0, token.v.indexOf('['));
		if (name ? name.toLowerCase() !== table.name.toLowerCase() : sheet !== home || !covers(table.area, cellArea(r, c))) {
			return token;
		}
		const text = token.v.replace(/\[(@?)((?:'.|[^[\]'])+)\]/g, (all, at, col) => {
			const rename = renamed.find(([before]) => before.toLowerCase() === columnKey(col));
			return rename ? `[${at}${rename[1].replace(/['#[\]@]/g, "'$&")}]` : all;
		});
		return text === token.v ? token : { ...token, v: text };
	});
}
/** The name, or the name with a number when it is taken. */
export function freshName(taken: readonly string[], name: string): string {
	let candidate = name;
	let n = 2;
	while (taken.some(t => t.toLowerCase() === candidate.toLowerCase())) {
		candidate = `${name}${n++}`;
	}
	return candidate;
}
/** Other names for cells and formulas; `renamed`: one of them has a new name, in formulas too. */
export function setNames(book: Book, list: readonly Named[], renamed?: [string, string]): void {
	const before = book.names;
	const changedNames = new Set<string>();
	for (const named of list) {
		if (!before.includes(named)) {
			changedNames.add(named.name.toLowerCase());
		}
	}
	for (const named of before) {
		if (!list.includes(named)) {
			changedNames.add(named.name.toLowerCase());
		}
	}
	book.putNames(list);
	book.calculation.forget();
	const isRenamed = (token: Token) => !!renamed && token.t === 'name' && token.v.toLowerCase() === renamed[0].toLowerCase();
	for (const sheet of book.sheets) {
		book.eachFormula(sheet, (r, c, template) => {
			if (template.tokens.some(isRenamed)) {
				const newTokens = template.tokens.map(token => (isRenamed(token) ? ({ ...token, v: renamed![1] } as Token) : token));
				book.replaceFormula(sheet, r, c, book.templates.intern(newTokens));
			} else if (template.tokens.some(token => token.t === 'name' && changedNames.has(token.v.toLowerCase()))) {
				book.calculation.queue(sheet, r, c);
			}
		});
	}
}
export function setTables(book: Book, list: readonly Table[]): void {
	book.putTables(list);
	book.calculation.forget();
	for (const sheet of book.sheets) {
		book.eachFormula(sheet, (r, c, template) => {
			if (template.tokens.some(token => token.t === 'table')) {
				book.calculation.queue(sheet, r, c);
			}
		});
	}
}
/** A table has another name; formulas follow. */
export function renameTable(book: Book, from: string, to: string): void {
	const prefix = `${from.toLowerCase()}[`;
	book.rewriteFormulas(token =>
		token.t === 'table' && token.v.toLowerCase().startsWith(prefix) ? { ...token, v: to + token.v.slice(from.length) } : token,
	);
}
/** A table goes, its cells stay: formulas name the cells instead. */
export function dropTableName(book: Book, table: Table): void {
	book.rewriteFormulas((token, sheet, r, c) => {
		if (token.t !== 'table') {
			return token;
		}
		const target = tableArea(book, token.v, sheet.id, r, c);
		if (!target || !covers(table.area, target.a) || target.s !== table.s) {
			return token;
		}
		const isThisRow = target.a.r1 === r && target.a.r2 === r;
		return {
			t: 'ref',
			v: '',
			ref: {
				k: 'ref',
				sheet: target.s === sheet.id ? undefined : target.s,
				one: target.a.r1 === target.a.r2 && target.a.c1 === target.a.c2,
				r1: isThisRow ? 0 : target.a.r1,
				r2: isThisRow ? 0 : target.a.r2,
				c1: target.a.c1,
				c2: target.a.c2,
				R1: !isThisRow,
				R2: !isThisRow,
				C1: true,
				C2: true,
			},
		};
	});
}
/** The cells `Table[Column]` and its like stand for. `loose`: the whole column for `[@Column]`. */
export function tableArea(
	book: Book,
	text: string,
	sheetId: number,
	r: number,
	c: number,
	loose = false,
): { s: number; a: Area } | undefined {
	const bracket = text.indexOf('[');
	const name = text.slice(0, bracket).toLowerCase();
	const table = name
		? book.tables.find(x => x.name.toLowerCase() === name)
		: book.tables.find(x => (loose ? x.cols.length > 0 : x.s === sheetId && covers(x.area, cellArea(r, c))));
	if (!table) {
		return undefined;
	}
	let inner = text.slice(bracket + 1, -1).trim();
	let isThisRow = false;
	const specials = new Set<string>();
	const cols: string[] = [];
	if (inner.startsWith('@')) {
		isThisRow = true;
		inner = inner.slice(1);
	}
	const pieces = inner.startsWith('[') ? [...inner.matchAll(/\[((?:'.|[^\]'])*)\]/g)].map(match => match[1]) : inner ? [inner] : [];
	for (const piece of pieces) {
		if (/^#/.test(piece)) {
			specials.add(piece.toLowerCase());
		} else {
			cols.push(columnKey(piece.startsWith('@') ? ((isThisRow = true), piece.slice(1)) : piece));
		}
	}
	if (specials.has('#this row')) {
		isThisRow = true;
	}
	if (inner.startsWith('[')) {
		for (const piece of inner.replace(/\[(?:'.|[^\]'])*\]/g, '').split(/[,:]/)) {
			if (piece.trim()) {
				cols.push(columnKey(piece.trim()));
			}
		}
	}
	const indexes = cols.map(x => table.cols.findIndex(k => k.toLowerCase() === x));
	if (indexes.some(x => x < 0)) {
		return undefined;
	}
	const area = table.area;
	const firstRow = area.r1 + (table.head ? 1 : 0);
	const lastRow = area.r2 - (table.foot ? 1 : 0);
	const isAll = specials.has('#all');
	const c1 = indexes.length ? area.c1 + Math.min(...indexes) : area.c1;
	const c2 = indexes.length ? area.c1 + Math.max(...indexes) : area.c2;
	if (isThisRow && !loose) {
		return sheetId === table.s && r >= firstRow && r <= lastRow ? { s: table.s, a: { r1: r, c1, r2: r, c2 } } : undefined;
	}
	return {
		s: table.s,
		a: {
			r1: isAll || specials.has('#headers') ? area.r1 : specials.has('#totals') && !specials.has('#data') ? area.r2 : firstRow,
			c1,
			r2: isAll || specials.has('#totals') ? area.r2 : specials.has('#headers') && !specials.has('#data') ? area.r1 : lastRow,
			c2,
		},
	};
}
