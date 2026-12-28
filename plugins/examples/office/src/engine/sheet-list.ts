import type { Book } from './book';
import type { Template, Token } from './formula';
import { KIND, MEMBER, RECALCULATED, SET, SLOTS } from './grid';
import { freshName } from './names';
import type { SheetOp } from './ops';
import { newMeta, Sheet, shownAt } from './sheet';
import { renameChartPlaces } from './things';
import { Problem } from '../core/problem';
import { unescapeXml } from '../core/zip';

type SheetListOp = Extract<SheetOp, { t: 'sheet' }>;

/** Adds, removes, renames, moves, copies, shows or hides a sheet. */
export function editSheets(book: Book, op: SheetListOp): void {
	if (book.fixed) {
		throw new Problem('bookLocked');
	}
	const step = book.step!;
	step.list ??= book.sheets;
	const list = [...book.sheets];
	if (op.do === 'add') {
		const name = checkedName(book, op.name || newSheetName(book));
		list.splice(op.at ?? list.length, 0, new Sheet(++book.ids, name, newMeta()));
		book.sheets = list;
		return;
	}
	const sheet = book.sheet(op.s!);
	const index = list.indexOf(sheet);

	switch (op.do) {
		case 'rename':
			renameSheet(book, sheet, checkedName(book, op.name ?? '', sheet));
			return;
		case 'move':
			list.splice(index, 1);
			list.splice(Math.max(0, Math.min(list.length, op.at ?? 0)), 0, sheet);
			book.sheets = list;
			return;
		case 'hide':
		case 'show':
			if (op.do === 'hide' && list.filter(other => other.state === 'visible').length < 2) {
				throw new Problem('lastSheet');
			}
			(step.states ??= new Map()).set(sheet, step.states.get(sheet) ?? sheet.state);
			sheet.state = op.do === 'hide' ? 'hidden' : 'visible';
			return;
		case 'copy':
			list.splice(index + 1, 0, copyOf(book, sheet));
			book.sheets = list;
			book.calculation.forget();
			return;
		case 'remove':
			if (!list.some(other => other.state === 'visible' && other !== sheet)) {
				throw new Problem('lastSheet');
			}
			list.splice(index, 1);
			book.sheets = list;
			forgetSheet(book, sheet);
	}
}
function newSheetName(book: Book): string {
	let number = book.sheets.length + 1;
	while (book.sheetId(`Sheet${number}`) !== undefined) {
		number++;
	}
	return `Sheet${number}`;
}
/** A sheet's name as it is typed, when Excel allows it and no sheet but `self` has it. */
function checkedName(book: Book, name: string, self?: Sheet): string {
	const trimmed = name.trim();
	if (
		!trimmed ||
		trimmed.length > 31 ||
		/[\\/?*[\]:]/.test(trimmed) ||
		/^'|'$/.test(trimmed) ||
		book.sheets.some(sheet => sheet !== self && sheet.name.toLowerCase() === trimmed.toLowerCase())
	) {
		throw new Problem('sheetName', name);
	}
	return trimmed;
}
/** Another name for a sheet; the formulas of names and charts, which are kept as text, are written anew. */
function renameSheet(book: Book, sheet: Sheet, newName: string): void {
	const oldName = sheet.name.toLowerCase();
	const spansFrom = (template: Template) =>
		template.tokens.some((token, i) => token.t === 'name' && token.v.toLowerCase() === oldName && template.tokens[i + 1]?.v === ':');
	if (book.templates.list.some(spansFrom)) {
		throw new Problem('sheetSpan', sheet.name);
	}
	const nameTemplates = book.names.map(named => book.templates.of(named.text, 0, 0));
	const chartFormulas = book.sheets.flatMap(other =>
		other.meta.things.flatMap(thing =>
			thing.xml ? [...thing.xml.matchAll(/<(?:[\w.-]+:)?f(?:\s[^>]*)?>([^<]*)</g)].map(match => unescapeXml(match[1])) : [],
		),
	);
	const chartTemplates = new Map(chartFormulas.map(formula => [formula, book.templates.of(formula, 0, 0)]));
	const step = book.step!;
	if (!step.titles?.has(sheet)) {
		(step.titles ??= new Map()).set(sheet, sheet.name);
	}
	sheet.name = newName;
	book.putNames(
		book.names.map((named, i) => {
			const text = nameTemplates[i].text(0, 0);
			return text === named.text ? named : { ...named, text };
		}),
	);
	renameChartPlaces(book, formula => chartTemplates.get(formula)?.text(0, 0) ?? formula);
}
/** A sheet like another one, without what only the first can have: its tables, its filter, its data tables. */
function copyOf(book: Book, sheet: Sheet): Sheet {
	const names = book.sheets.map(other => other.name);
	const { meta } = sheet;
	const copy = new Sheet(++book.ids, freshName(names, `${sheet.name.slice(0, 26)} (2)`), {
		...meta,
		shifts: [],
		things: meta.things.flatMap(thing => (thing.kind === 'picture' || thing.xml ? [{ ...thing, elementIndex: undefined }] : [])),
		rules: meta.rules.flatMap(rule =>
			rule.isInExtensionOnly ? [] : [{ ...rule, raw: undefined, extensionId: undefined, solid: undefined }],
		),
		notes: new Map([...meta.notes].map(([key, note]) => [key, { text: note.text }])),
		changedLists: new Set(['rules', 'valid', 'links']),
		filter: undefined,
	});
	copy.baseH = sheet.baseH;
	copy.baseW = sheet.baseW;
	const isInArray = (key: number, i: number) => {
		const [r, c] = shownAt(sheet, key, i);
		const array = r >= 0 && c >= 0 ? book.arrayAt(sheet, r, c) : undefined;
		return !!array && !array.table;
	};
	for (const [key, block] of sheet.blocks) {
		const blockCopy = block.copy();
		for (let i = 0; i < SLOTS; i++) {
			blockCopy.kinds[i] = (blockCopy.kinds[i] & KIND) | SET;
			if (blockCopy.formulas?.[i] === MEMBER && !isInArray(key, i)) {
				blockCopy.formulas[i] = 0;
			} else if (blockCopy.formulas?.[i]) {
				blockCopy.kinds[i] |= RECALCULATED;
			}
		}
		copy.blocks.set(key, blockCopy);
	}
	for (const [key, spread] of sheet.arrays) {
		if (!spread.table) {
			copy.arrays.set(key, spread);
		}
	}
	return copy;
}
/** After a sheet was taken out of the list: places in it are gone, and so are its names and tables. */
function forgetSheet(book: Book, sheet: Sheet): void {
	const withoutSheet = (token: Token): Token =>
		token.t === 'ref' && token.ref.sheet === sheet.id ? { ...token, ref: { ...token.ref, gone: true, sheet: undefined } } : token;
	renameChartPlaces(book, formula => {
		const template = book.templates.of(formula, 0, 0);
		return template.refs.some(ref => ref.sheet === sheet.id)
			? book.templates.intern(template.tokens.map(withoutSheet)).text(0, 0)
			: formula;
	});
	book.rewriteFormulas(withoutSheet);
	book.putNames(book.names.filter(named => named.scope !== sheet.id));
	book.putTables(book.tables.filter(table => table.s !== sheet.id));
	book.calculation.forget();
}
