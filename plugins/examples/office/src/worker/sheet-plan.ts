import { Problem } from '../core/problem';
import type { Book } from '../engine/book';
import type { SheetOp } from '../engine/ops';
import type { Sheet } from '../engine/sheet';
import { Area, colIndex, MAX_COLS, MAX_ROWS, parseArea } from '../engine/formula';
import type { LookPatch } from '../engine/styles';
import { pixelsOf } from '../engine/ooxml';
import { agentOp, EditInput, Resolver, filterTest, textOf } from './sheet-agent';

const wholeNumber = (value: unknown, fallback: number): number => {
	const number = Math.floor(Number(value ?? fallback));
	if (!Number.isFinite(number) || number < 0) {
		throw new Problem('badEdit');
	}
	return number;
};
const areaOf = (value: unknown): Area => {
	const reference = textOf(value);
	const parsed = parseArea(reference.includes('!') ? reference.slice(reference.lastIndexOf('!') + 1) : reference);
	if (!parsed) {
		throw new Problem('badRange', reference);
	}
	return parsed;
};
const colorOf = (value: unknown): string | null => {
	const match = /^#?([0-9a-f]{6})$/i.exec(textOf(value));
	if (value === null) {
		return null;
	}
	if (!match) {
		throw new Problem('badEdit', `color ${textOf(value)}`);
	}
	return `#${match[1].toUpperCase()}`;
};

/** The sheets as the edits so far will leave them: one that is added or renamed on the way is found by its new name. */
class PlannedSheets {
	private readonly added = new Map<string, number>();
	private nextId: number;

	constructor(
		private readonly book: Book,
		/** The sheet of every edit that names none. */ private readonly defaultName: unknown,
	) {
		this.nextId = book.nextId;
	}
	isNamed(edit: EditInput): boolean {
		return !!(edit.sheet || this.defaultName);
	}
	find(edit: EditInput): Pick<Sheet, 'id'> {
		const name = textOf(edit.sheet ?? this.defaultName);
		const addedId = this.added.get(name.toLowerCase());
		if (name && addedId !== undefined) {
			return { id: addedId };
		}
		const found = name
			? this.book.sheets.find(sheet => sheet.name.toLowerCase() === name.toLowerCase())
			: this.book.sheets.find(sheet => sheet.state === 'visible' && !sheet.other);
		if (!found) {
			throw new Problem('noSheet', name);
		}
		return found;
	}
	/** Edits of the list of sheets itself; undefined: it is another edit. */
	op(action: string, edit: EditInput): SheetOp | undefined {
		switch (action) {
			case 'add_sheet':
				this.added.set(textOf(edit.name).toLowerCase(), this.nextId++);
				return { t: 'sheet', do: 'add', name: textOf(edit.name) || undefined };
			case 'delete_sheet':
				return { t: 'sheet', do: 'remove', s: this.find(edit).id };
			case 'rename_sheet': {
				const id = this.find(edit).id;
				this.added.set(textOf(edit.name).toLowerCase(), id);
				return { t: 'sheet', do: 'rename', s: id, name: textOf(edit.name) };
			}
			case 'copy_sheet':
				this.nextId++;
				return { t: 'sheet', do: 'copy', s: this.find(edit).id };
		}
		return undefined;
	}
}

function setOp(edit: EditInput, sheetId: number): SheetOp {
	const target = areaOf(edit.range ?? edit.cell);
	const given = edit.values ?? edit.value;
	const rows = Array.isArray(given) ? ((given.every(Array.isArray) ? given : [given]) as unknown[][]) : undefined;
	const cellValue = (value: unknown) =>
		typeof value === 'number' || typeof value === 'boolean' || value === null
			? value
			: typeof value === 'string'
				? value
				: value === undefined
					? null
					: JSON.stringify(value);
	if (rows) {
		return { t: 'paste', s: sheetId, r: target.r1, c: target.c1, rows: rows.map(row => row.map(cellValue)) };
	}
	const rowCount = target.r2 - target.r1 + 1;
	const colCount = target.c2 - target.c1 + 1;
	if (rowCount * colCount > 200000) {
		throw new Problem('tooMany');
	}
	const single = cellValue(given);
	if (typeof single === 'string' && single.startsWith('=') && (target.r1 !== target.r2 || target.c1 !== target.c2)) {
		return {
			t: 'many',
			ops: [
				{ t: 'set', s: sheetId, cells: [{ r: target.r1, c: target.c1, v: single }] },
				{
					t: 'copy',
					from: sheetId,
					area: { r1: target.r1, c1: target.c1, r2: target.r1, c2: target.c1 },
					s: sheetId,
					r: target.r1,
					c: target.c1,
					times: { r: rowCount, c: colCount },
				},
			],
		};
	}
	return {
		t: 'paste',
		s: sheetId,
		r: target.r1,
		c: target.c1,
		rows: Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => single)),
	};
}
function formatOp(edit: EditInput, sheetId: number): SheetOp {
	const patch: Record<string, unknown> = {};
	for (const name of ['bold', 'italic', 'underline', 'strike', 'wrap']) {
		if (edit[name] !== undefined) {
			patch[name] = edit[name] ? true : null;
		}
	}
	if (edit.color !== undefined) {
		patch.color = colorOf(edit.color);
	}
	if (edit.background !== undefined) {
		patch.fill = colorOf(edit.background);
	}
	if (edit.size !== undefined) {
		patch.size = Math.min(409, Math.max(1, Number(edit.size) || 11));
	}
	if (edit.font !== undefined) {
		patch.font = textOf(edit.font).slice(0, 31) || null;
	}
	if (edit.align !== undefined) {
		patch.h = /^(left|center|right|justify)$/.test(textOf(edit.align)) ? edit.align : null;
	}
	if (edit.valign !== undefined) {
		patch.v = /^(top|center)$/.test(textOf(edit.valign)) ? edit.valign : null;
	}
	if (edit.number_format !== undefined) {
		patch.fmt = textOf(edit.number_format) || null;
	}
	if (edit.indent !== undefined) {
		patch.indent = Math.min(250, wholeNumber(edit.indent, 0)) || null;
	}
	if (edit.rotation !== undefined) {
		const degrees = Math.max(-90, Math.min(90, Math.round(Number(edit.rotation) || 0)));
		patch.turn = degrees < 0 ? 90 - degrees : degrees || null;
	}
	const borders = textOf(edit.border);
	const borderLine =
		edit.border_style !== undefined || edit.border_color !== undefined
			? { style: textOf(edit.border_style) || 'thin', color: colorOf(edit.border_color ?? '#000000') ?? '#000000' }
			: undefined;
	return {
		t: 'look',
		s: sheetId,
		areas: [areaOf(edit.range)],
		patch: patch as LookPatch,
		...(borders
			? {
					edges: (['all', 'outer', 'inner', 'none', 'bottom', 'top', 'left', 'right'].includes(borders)
						? borders
						: 'all') as 'all',
					...(borderLine ? { line: borderLine } : {}),
				}
			: {}),
	};
}
function sortOp(edit: EditInput, sheetId: number): SheetOp {
	const sorted = areaOf(edit.range);
	const keys = (Array.isArray(edit.by) ? edit.by : [edit.by ?? {}]) as EditInput[];
	return {
		t: 'sort',
		s: sheetId,
		area: sorted,
		head: edit.header !== false,
		keys: keys.map(key => ({
			c: key.column ? colIndex(textOf(key.column).toUpperCase()) : sorted.c1,
			down: !!key.descending,
		})),
	};
}
function sizeOp(edit: EditInput, sheetId: number): SheetOp {
	const sized = areaOf(edit.range);
	const isWholeRows = sized.c1 === 0 && sized.c2 === MAX_COLS - 1;
	const isWholeCols = sized.r1 === 0 && sized.r2 === MAX_ROWS - 1;
	const width = edit.width === undefined ? undefined : pixelsOf.col(Number(edit.width) || 8.43);
	const height = edit.height === undefined ? undefined : pixelsOf.row(Number(edit.height) || 15);
	const hidden = edit.hidden === undefined ? undefined : !!edit.hidden;
	return (isWholeRows && !isWholeCols) || height !== undefined
		? { t: 'size', s: sheetId, axis: 'r', from: sized.r1, to: sized.r2, px: height, hidden }
		: { t: 'size', s: sheetId, axis: 'c', from: sized.c1, to: sized.c2, px: width, hidden };
}

/** Edits of the cells, rows and columns of a sheet; undefined: it is another edit. */
function cellsOp(action: string, edit: EditInput, sheetId: number, sheets: PlannedSheets): SheetOp | undefined {
	switch (action) {
		case 'set':
			return setOp(edit, sheetId);
		case 'fill':
			return { t: 'fill', s: sheetId, from: areaOf(edit.from), to: areaOf(edit.to ?? edit.range), copy: !!edit.copy };
		case 'copy': {
			const target = areaOf(edit.to);
			const targetSheet = edit.to_sheet ? sheets.find({ sheet: edit.to_sheet }).id : sheetId;
			return {
				t: 'copy',
				from: sheetId,
				area: areaOf(edit.from ?? edit.range),
				s: targetSheet,
				r: target.r1,
				c: target.c1,
				cut: !!edit.move,
			};
		}
		case 'clear':
			return {
				t: 'clear',
				s: sheetId,
				areas: [areaOf(edit.range)],
				what: edit.what === 'formats' || edit.what === 'all' ? edit.what : 'values',
			};
		case 'format':
			return formatOp(edit, sheetId);
		case 'insert_rows':
		case 'delete_rows':
			return {
				t: action === 'insert_rows' ? 'insert' : 'delete',
				s: sheetId,
				axis: 'r',
				at: wholeNumber(edit.at, 1) - 1,
				n: Math.max(1, wholeNumber(edit.count, 1)),
			};
		case 'insert_columns':
		case 'delete_columns':
			return {
				t: action === 'insert_columns' ? 'insert' : 'delete',
				s: sheetId,
				axis: 'c',
				at: /^\d+$/.test(textOf(edit.at)) ? wholeNumber(edit.at, 1) - 1 : colIndex(textOf(edit.at).toUpperCase()),
				n: Math.max(1, wholeNumber(edit.count, 1)),
			};
		case 'sort':
			return sortOp(edit, sheetId);
		case 'filter':
			return edit.column
				? {
						t: 'filter',
						s: sheetId,
						c: colIndex(textOf(edit.column).toUpperCase()),
						keep: Array.isArray(edit.values) ? edit.values.map(textOf) : null,
						test: filterTest(edit),
					}
				: { t: 'filter', s: sheetId, area: edit.range ? areaOf(edit.range) : undefined };
		case 'size':
			return sizeOp(edit, sheetId);
		case 'freeze':
			return { t: 'freeze', s: sheetId, r: wholeNumber(edit.rows, 0), c: wholeNumber(edit.columns, 0) };
		case 'merge':
		case 'unmerge':
			return { t: 'merge', s: sheetId, area: areaOf(edit.range), on: action === 'merge' };
		case 'replace':
			return {
				t: 'replace',
				s: sheets.isNamed(edit) ? sheetId : undefined,
				area: edit.range ? areaOf(edit.range) : undefined,
				find: textOf(edit.find),
				put: textOf(edit.with),
				match: !!edit.match_case,
				whole: !!edit.whole_cell,
			};
	}
	return undefined;
}

/** The agent's edits (`office_edit`), in A1 notation, as one step for the book. */
export function plan(book: Book, input: EditInput): SheetOp {
	const edits = Array.isArray(input.edits) ? (input.edits as EditInput[]) : [];
	if (!edits.length) {
		throw new Problem('badEdit', 'edits is empty');
	}
	const sheets = new PlannedSheets(book, input.sheet);
	const resolve: Resolver = { sheet: edit => sheets.find(edit), area: areaOf, color: colorOf };
	const ops = edits.map((edit): SheetOp => {
		const action = textOf(edit.action);
		const sheetOp = sheets.op(action, edit);
		if (sheetOp) {
			return sheetOp;
		}
		const made = cellsOp(action, edit, sheets.find(edit).id, sheets) ?? agentOp(book, action, edit, resolve);
		if (made) {
			return made;
		}
		throw new Problem('badEdit', `action ${action}`);
	});
	return ops.length === 1 ? ops[0] : { t: 'many', ops };
}
