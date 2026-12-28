import { Problem } from '../core/problem';
import type { Book } from './book';
import { flip, give, take } from './carry';
import { Digest, doDigest } from './digest';
import { Area, MAX_COLS, meets, parseArea } from './formula';
import { doGuard } from './guard';
import { setNames } from './names';
import { pieces } from './pieces';
import type { Prop, Sheet } from './sheet';
import type { TableStyle } from './table-look';
import { addTable, changeTable } from './tables';
import { Err } from './values';

export type MoreOp =
	| { t: 'note'; s: number; r: number; c: number; text: string | null }
	| { t: 'link'; s: number; area: Area; to: string | null; tip?: string; text?: string }
	| { t: 'name'; do: 'set'; name: string; scope?: number; text: string; /** The name it had. */ was?: string }
	| { t: 'name'; do: 'remove'; name: string; scope?: number }
	| { t: 'table'; do: 'add'; s: number; area: Area; head: boolean; style?: Partial<TableStyle>; words: { column: string; table: string } }
	| { t: 'table'; do: 'set'; name: string; style?: Partial<TableStyle>; as?: string; foot?: boolean; total?: string; area?: Area }
	| { t: 'table'; do: 'remove'; name: string }
	| { t: 'group'; s: number; axis: 'r' | 'c'; from: number; to: number; by: 1 | -1 }
	| { t: 'fold'; s: number; axis: 'r' | 'c'; at: number; open: boolean }
	| { t: 'level'; s: number; axis: 'r' | 'c'; level: number }
	| { t: 'tab'; s: number; color: string | null }
	| { t: 'lines'; s: number; on: boolean }
	| { t: 'guard'; s: number; on: boolean; pass?: string; allow?: readonly string[] }
	| { t: 'dedupe'; s: number; area: Area; cols: readonly number[]; head: boolean }
	| {
			t: 'split';
			s: number;
			area: Area;
			by: string;
			/** Several in a row are one. */ join?: boolean;
			quote?: boolean;
			widths?: readonly number[];
	  }
	| { t: 'flip'; from: number; area: Area; s: number; r: number; c: number; what?: 'values' | 'formats' | 'formulas' }
	| { t: 'digest'; s: number; r: number; c: number; set: Digest }
	| { t: 'digest'; s: number; id: number };
export const isMore = (op: { t: string }): op is MoreOp =>
	['note', 'link', 'name', 'table', 'group', 'fold', 'level', 'tab', 'lines', 'guard', 'dedupe', 'split', 'flip', 'digest'].includes(
		op.t,
	);

export function doMore(book: Book, op: MoreOp): void {
	if (op.t === 'name') {
		changeName(book, op);
		return;
	}
	if (op.t === 'table' && op.do !== 'add') {
		changeTable(book, op);
		return;
	}
	const sheet = book.sheet(op.s);
	switch (op.t) {
		case 'note':
			changeNote(book, sheet, op);
			return;
		case 'link':
			changeLink(book, sheet, op);
			return;
		case 'tab':
			book.meta(sheet, { tab: op.color ?? undefined });
			return;
		case 'lines':
			book.meta(sheet, { hidesLines: op.on ? undefined : true });
			return;
		case 'group':
		case 'fold':
		case 'level':
			outline(book, sheet, op);
			return;
		case 'guard':
			doGuard(book, sheet, op);
			return;
		case 'dedupe':
			dedupe(book, sheet, op);
			return;
		case 'split':
			split(book, sheet, op);
			return;
		case 'table':
			addTable(book, sheet, op);
			return;
		case 'digest':
			doDigest(book, sheet, op);
			return;
		case 'flip':
			flip(book, op);
	}
}

function changeNote(book: Book, sheet: Sheet, op: Extract<MoreOp, { t: 'note' }>): void {
	const notes = new Map(sheet.meta.notes);
	const key = `${op.r},${op.c}`;
	if (op.text === null || !op.text.trim()) {
		notes.delete(key);
	} else {
		notes.set(key, { text: op.text });
	}
	book.meta(sheet, { notes });
}
function changeLink(book: Book, sheet: Sheet, op: Extract<MoreOp, { t: 'link' }>): void {
	const rest = sheet.meta.links.filter(link => !meets(link.area, op.area));
	const own = new Set(sheet.meta.changedLists).add('links');
	if (op.to === null) {
		book.meta(sheet, { changedLists: own, links: rest });
		return;
	}
	const { r1, c1 } = op.area;
	if ((op.text !== undefined && op.text !== '' && book.shown(sheet, r1, c1) !== op.text) || book.value(sheet, r1, c1) === null) {
		book.enter(sheet, r1, c1, op.text || op.to);
	}
	book.meta(sheet, {
		changedLists: own,
		links: [...rest, { area: op.area, to: withScheme(op.to.trim()), ...(op.tip ? { tip: op.tip } : {}) }],
	});
	book.do({ t: 'look', s: sheet.id, areas: [op.area], patch: { color: '#0563C1', underline: true } });
}
/** An address people typed without what it begins with. */
const withScheme = (address: string): string =>
	/^(#|[a-z][a-z\d+.-]*:)/i.test(address)
		? address
		: /^[^\s@]+@[^\s@]+\.\w+$/.test(address)
			? `mailto:${address}`
			: /^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(address)
				? `https://${address}`
				: address;

function changeName(book: Book, op: Extract<MoreOp, { t: 'name' }>): void {
	const lowerName = op.name.trim().toLowerCase();
	const isNamed = (n: { name: string; scope?: number }, wanted: string) =>
		n.scope === op.scope && n.name.toLowerCase() === wanted.toLowerCase();
	if (op.do === 'remove') {
		setNames(
			book,
			book.names.filter(named => !isNamed(named, lowerName)),
		);
		return;
	}
	const newName = op.name.trim();
	if (
		!/^[\p{L}_\\][\p{L}\p{M}\p{N}_.\\?]{0,254}$/u.test(newName) ||
		/^(r|c)$/i.test(newName) ||
		(/^[a-z]{1,3}\d+$/i.test(newName) && !!parseArea(newName)) ||
		/^r\d*c\d*$/i.test(newName) ||
		book.tables.some(table => table.name.toLowerCase() === lowerName) ||
		book.names.some(named => isNamed(named, lowerName) && lowerName !== op.was?.toLowerCase())
	) {
		throw new Problem('badName', op.name);
	}
	const text = book.kept(op.text.trim().replace(/^=/, ''), 0, 0, true);
	setNames(
		book,
		[...book.names.filter(named => !isNamed(named, op.was ?? newName)), { name: newName, text, scope: op.scope }],
		op.was && op.was !== newName ? [op.was, newName] : undefined,
	);
}

// --- groups of rows and columns ---
function outline(book: Book, sheet: Sheet, op: Extract<MoreOp, { t: 'group' | 'fold' | 'level' }>): void {
	const isRows = op.axis === 'r';
	const key = isRows ? 'rowProps' : 'colProps';
	const axis = isRows ? sheet.meta.rows : sheet.meta.cols;
	const props = new Map(sheet.meta[key]);
	const max = isRows ? sheet.meta.usedR : MAX_COLS;
	const levelAt = (i: number) => props.get(axis.keptAt(i))?.level ?? 0;
	const change = (i: number, changes: Partial<Prop>) => {
		const keptIndex = axis.keptAt(i);
		props.set(keptIndex, { ...props.get(keptIndex), ...changes });
	};
	if (op.t === 'group') {
		for (let i = op.from; i <= Math.min(op.to, op.from + 100000); i++) {
			const level = Math.max(0, Math.min(7, levelAt(i) + op.by));
			change(i, { level: level || undefined, ...(!level && props.get(axis.keptAt(i))?.hidden ? { hidden: undefined } : {}) });
		}
		if (op.by < 0 && !levelAt(op.to + 1)) {
			change(op.to + 1, { folded: undefined });
		}
	} else if (op.t === 'level') {
		const last = Math.max(0, ...[...props.keys()].map(k => axis.shownAt(k)));
		for (let i = 0; i <= last + 1; i++) {
			const level = levelAt(i);
			const highest = Math.max(level, levelAt(i - 1));
			if (level) {
				change(i, { hidden: level >= op.level || undefined });
			}
			if (i && levelAt(i - 1) > level) {
				change(i, { folded: (highest >= op.level && levelAt(i - 1) >= op.level) || undefined });
			}
		}
	} else {
		const groupIsBefore = !sheet.meta.above;
		const step = groupIsBefore ? -1 : 1;
		const ownLevel = levelAt(op.at);
		const groupLevel = levelAt(op.at + step);
		if (groupLevel <= ownLevel) {
			return;
		}
		let i = op.at + step;
		for (; i >= 0 && i < max + 1 && levelAt(i) > ownLevel; i += step) {
			const level = levelAt(i);
			let hide = !op.open;
			if (op.open && level > ownLevel + 1) {
				let j = i;
				while (levelAt(j) >= level) {
					j -= step;
				}
				hide = !!props.get(axis.keptAt(j))?.folded;
			}
			change(i, { hidden: hide || undefined });
		}
		change(op.at, { folded: op.open ? undefined : true });
	}
	book.meta(sheet, { [key]: props });
}

// --- cells ---
function dedupe(book: Book, sheet: Sheet, op: Extract<MoreOp, { t: 'dedupe' }>): void {
	const area = { ...op.area, r1: op.area.r1 + (op.head ? 1 : 0), r2: Math.min(op.area.r2, sheet.meta.usedR - 1) };
	const seen = new Set<string>();
	const keptRows: number[] = [];
	for (let r = area.r1; r <= area.r2; r++) {
		const key = op.cols
			.map(c => {
				const value = book.value(sheet, r, c);
				return typeof value === 'string'
					? `s${value.toLowerCase()}`
					: value instanceof Err
						? `e${value.code}`
						: `${typeof value}${value}`;
			})
			.join('\u0001');
		if (!seen.has(key)) {
			seen.add(key);
			keptRows.push(r);
		}
	}
	if (keptRows.length === area.r2 - area.r1 + 1) {
		return;
	}
	const width = area.c2 - area.c1 + 1;
	let nextRow = area.r1;
	for (const r of keptRows) {
		if (r !== nextRow) {
			for (let j = 0; j < width; j++) {
				const cell = take(book, sheet, r, area.c1 + j);
				give(book, sheet, nextRow, area.c1 + j, cell);
			}
		}
		nextRow++;
	}
	for (; nextRow <= area.r2; nextRow++) {
		for (let j = 0; j < width; j++) {
			if (book.value(sheet, nextRow, area.c1 + j) !== null) {
				book.enter(sheet, nextRow, area.c1 + j, null);
			}
		}
	}
	book.calculation.changed(sheet, area);
}
function split(book: Book, sheet: Sheet, op: Extract<MoreOp, { t: 'split' }>): void {
	const c = op.area.c1;
	for (let r = op.area.r1; r <= Math.min(op.area.r2, sheet.meta.usedR - 1); r++) {
		const text = book.shown(sheet, r, c);
		if (!text) {
			continue;
		}
		const parts = pieces(text, op);
		if (parts.length > 1) {
			parts.forEach((x, i) => book.enter(sheet, r, c + i, x.trim()));
		}
	}
}
