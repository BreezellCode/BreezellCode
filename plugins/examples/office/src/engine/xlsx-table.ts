import type { Book } from './book';
import { areaName, parseArea } from './formula';
import { escapeControls, freePart, isTrue, prefixOf, RELATIONS_NS, SHEET_NS, SHEET_TYPE, unescapeControls, XML_HEAD } from './ooxml';
import { place } from './place';
import type { Filter, Sheet, Table } from './sheet';
import { filterXml, readFilter } from './sift';
import { forFile } from './spelling';
import type { TableStyle } from './table-look';
import { PLAIN_STYLE } from './tables';
import { carried } from './xlsx-moves';
import {
	attribute,
	childNamed,
	childrenNamed,
	localName,
	numberAttribute,
	parseXml,
	rawOf,
	tagOf,
	textOf,
	withAttrs,
	Xml,
} from '../core/xml';
import { escapeAttr, escapeText, Package } from '../core/zip';

const ORDER = 'autoFilter sortState tableColumns tableStyleInfo extLst'.split(' ');
/** What the numbers of SUBTOTAL are called in a table's last row. */
const TOTAL_FUNCTIONS: Record<string, string> = {
	101: 'average',
	102: 'countNums',
	103: 'count',
	104: 'max',
	105: 'min',
	107: 'stdDev',
	109: 'sum',
	110: 'var',
};

// --- reading ---
/** A table of the file with its own filter; undefined when it says no cells. */
export function readTable(xml: string, part: string, sheetId: number): { table: Table; filter?: Filter } | undefined {
	const root = parseXml(xml).children[0];
	const area = parseArea(attribute(root, 'ref') ?? '');
	const columns = childrenNamed(childNamed(root, 'tableColumns'), 'tableColumn');
	return (
		area && {
			table: {
				name: attribute(root, 'displayName') ?? attribute(root, 'name') ?? '',
				part,
				s: sheetId,
				area,
				head: attribute(root, 'headerRowCount') !== '0',
				foot: +(attribute(root, 'totalsRowCount') ?? 0) > 0,
				cols: columns.map(column => unescapeControls(attribute(column, 'name') ?? '')),
				ids: columns.map(column => numberAttribute(column, 'id') ?? 0),
				style: readStyle(root),
			},
			filter: readFilter(childNamed(root, 'autoFilter'), part),
		}
	);
}
const readStyle = (root: Xml): TableStyle => {
	const element = childNamed(root, 'tableStyleInfo');
	return {
		name: attribute(element, 'name') ?? '',
		rows: isTrue(element, 'showRowStripes'),
		cols: isTrue(element, 'showColumnStripes'),
		first: isTrue(element, 'showFirstColumn'),
		last: isTrue(element, 'showLastColumn'),
	};
};

// --- writing ---
const styleXml = (prefix: string, style: TableStyle): string =>
	`<${prefix}tableStyleInfo${style.name ? ` name="${escapeAttr(style.name)}"` : ''} showFirstColumn="${+style.first}" showLastColumn="${+style.last}" showRowStripes="${+style.rows}" showColumnStripes="${+style.cols}"/>`;
/** What the last row of a table says in one column, as its part has it. */
function totalOf(book: Book, sheet: Sheet, table: Table, i: number): Record<string, string | undefined> & { formula?: string } {
	const none = { totalsRowFunction: undefined, totalsRowLabel: undefined };
	if (!table.foot) {
		return none;
	}
	const r = table.area.r2;
	const c = table.area.c1 + i;
	const formula = book.formula(sheet, r, c);
	if (formula === undefined) {
		const value = book.value(sheet, r, c);
		return { ...none, totalsRowLabel: value === null ? undefined : escapeControls(book.shown(sheet, r, c)) };
	}
	const match = /^SUBTOTAL\((\d+),[^[]*\[([^[\]]+)\]\)$/i.exec(formula);
	const totalFunction =
		match && match[2].replace(/'(.)/g, '$1').toLowerCase() === table.cols[i].toLowerCase() ? TOTAL_FUNCTIONS[match[1]] : undefined;
	return totalFunction
		? { ...none, totalsRowFunction: totalFunction }
		: { ...none, totalsRowFunction: 'custom', formula: forFile(formula) };
}
/** A heading as the part of a table has it. */
const headingText = (heading: string) => escapeControls(heading).replace(/\n/g, '_x000a_');
/** The rows a table's filter is over: without the one of its totals. */
const filterArea = (table: Table) => ({ ...table.area, r2: table.area.r2 - (table.foot ? 1 : 0) });

// --- tables made here ---
/** Tables made here get parts of their own; gives the list of all of the sheet's, when there are new ones. */
export function addTableParts(pkg: Package, book: Book, sheet: Sheet, sheetPart: string): string | undefined {
	const newTables = book.tables.filter(table => table.s === sheet.id && table.part.startsWith('new:'));
	if (!newTables.length) {
		return undefined;
	}
	let lastId = 0;
	for (const name of pkg.names) {
		if (/^xl\/tables\/[^/]+\.xml$/.test(name)) {
			lastId = Math.max(lastId, numberAttribute(parseXml(pkg.text(name)).children[0], 'id') ?? 0);
		}
	}
	const existing = [...pkg.relations(sheetPart)]
		.filter(([, r]) => r.type === 'table' && book.tables.some(table => table.part === pkg.find(r.target)))
		.map(([id]) => id);
	const relationIds = [
		...existing,
		...newTables.map(table => {
			const part = freePart(pkg, 'xl/tables/table', '.xml');
			pkg.set(part, newTableXml(book, sheet, table, ++lastId));
			pkg.contentType(part, `${SHEET_TYPE}table+xml`);
			return pkg.relate(sheetPart, 'table', part);
		}),
	];
	return `<tableParts xmlns="${SHEET_NS}" xmlns:r="${RELATIONS_NS}" count="${relationIds.length}">${relationIds.map(id => `<tablePart r:id="${id}"/>`).join('')}</tableParts>`;
}
function newTableXml(book: Book, sheet: Sheet, table: Table, id: number): string {
	const filter = sheet.meta.filter?.table === table.part ? sheet.meta.filter : undefined;
	const autoFilter = filter ? filterXml(book, sheet, '', { ...filter, area: filterArea(table) }) : '';
	const columns = table.cols.map((heading, i) => {
		const { formula, ...attributes } = totalOf(book, sheet, table, i);
		const tag = withAttrs(`<tableColumn id="${i + 1}"/>`, { name: headingText(heading), ...attributes });
		return formula ? `${tag.replace(/\s*\/>$/, '>')}<totalsRowFormula>${escapeText(formula)}</totalsRowFormula></tableColumn>` : tag;
	});
	return `${XML_HEAD}<table xmlns="${SHEET_NS}" id="${id}" name="${escapeAttr(table.name)}" displayName="${escapeAttr(table.name)}" ref="${areaName(table.area)}"${table.foot ? ' totalsRowCount="1"' : ' totalsRowShown="0"'}>${autoFilter}<tableColumns count="${table.cols.length}">${columns.join('')}</tableColumns>${styleXml('', table.style ?? PLAIN_STYLE)}</table>`;
}

// --- tables of the file ---
/** Writes what changed in a table the file has. */
export class TableWriter {
	private readonly root: Xml;
	private readonly prefix: string;
	constructor(
		private readonly book: Book,
		private readonly sheet: Sheet,
		private readonly xml: string,
		private readonly table: Table,
		private readonly old: Table,
		/** Its formulas with what moved in the workbook. */ private readonly carry: (text: string) => string,
	) {
		this.root = parseXml(xml).children[0];
		this.prefix = prefixOf(this.root);
	}
	write(filter: Filter | undefined, oldFilter: Filter | undefined): string {
		const { table, old, root } = this;
		const elements = new Map([['tableColumns', this.columnsXml()]]);
		if (table.style !== old.style && table.style) {
			elements.set('tableStyleInfo', styleXml(this.prefix, table.style));
		}
		const autoFilter = childNamed(root, 'autoFilter');
		if (filter) {
			elements.set(
				'autoFilter',
				filter === oldFilter && autoFilter
					? rawOf(autoFilter)
					: filterXml(this.book, this.sheet, this.prefix, { ...filter, area: filterArea(table) }),
			);
		} else if (autoFilter) {
			elements.set('autoFilter', this.keptFilterXml(autoFilter, !!oldFilter));
		}
		const sortState = childNamed(root, 'sortState');
		if (sortState) {
			elements.set('sortState', carried(sortState, this.sheet.meta.shifts, this.carry) ?? '');
		}
		const newXml = place(this.xml, root, elements, ORDER);
		const tag = tagOf(parseXml(newXml).children[0]);
		return newXml.replace(
			tag,
			withAttrs(tag, {
				ref: areaName(table.area),
				...(table.foot !== old.foot
					? { totalsRowCount: table.foot ? 1 : undefined, totalsRowShown: table.foot ? undefined : 0 }
					: {}),
				...(table.name !== old.name ? { name: table.name, displayName: table.name } : {}),
			}),
		);
	}
	/** The filter of the file, whose conditions people cannot see here; `isTakenOff`: they took away one they could see. */
	private keptFilterXml(autoFilter: Xml, isTakenOff: boolean): string {
		const { table, old } = this;
		const ref = areaName(filterArea(table));
		if (isTakenOff) {
			return `<${this.prefix}autoFilter ref="${ref}"/>`;
		}
		const tag = withAttrs(tagOf(autoFilter), { ref });
		if (autoFilter.open === autoFilter.end) {
			return tag;
		}
		const conditions = autoFilter.children.flatMap(element => {
			const col = table.ids.indexOf(old.ids[numberAttribute(element, 'colId') ?? 0]);
			return col < 0 ? [] : [rawOf(element).replace(/\scolId\s*=\s*["'][^"']*["']/, ` colId="${col}"`)];
		});
		return `${tag}${conditions.join('')}</${autoFilter.name}>`;
	}
	private columnsXml(): string {
		const { table, old } = this;
		const list = childNamed(this.root, 'tableColumns')!;
		const elements = childrenNamed(list, 'tableColumn');
		const renamed = old.ids.flatMap((id, i) => {
			const index = table.ids.indexOf(id);
			return index >= 0 && table.cols[index] !== old.cols[i] ? [[old.cols[i], table.cols[index]] as const] : [];
		});
		const withNewNames = (formula: string) =>
			renamed.reduce((text, [oldName, newName]) => text.split(`[${oldName}]`).join(`[${newName}]`), formula);
		let lastId = Math.max(0, ...old.ids);
		const columns = table.cols.map((_, i) => {
			const element = table.ids[i] ? elements[old.ids.indexOf(table.ids[i])] : undefined;
			return element ? this.columnXml(i, element, withNewNames) : this.newColumnXml(i, ++lastId);
		});
		return `${withAttrs(tagOf(list), { count: table.cols.length })}${columns.join('')}</${list.name}>`;
	}
	/** What a column's last row says, as attributes and an element. */
	private totalXml(i: number): { attributes: Record<string, string | undefined>; formulaXml: string } {
		const { prefix } = this;
		const { formula, ...attributes } = totalOf(this.book, this.sheet, this.table, i);
		return {
			attributes,
			formulaXml: formula ? `<${prefix}totalsRowFormula>${escapeText(formula)}</${prefix}totalsRowFormula>` : '',
		};
	}
	private newColumnXml(i: number, id: number): string {
		const { prefix } = this;
		const { attributes, formulaXml } = this.totalXml(i);
		const name = escapeAttr(headingText(this.table.cols[i]));
		const tag = withAttrs(`<${prefix}tableColumn id="${id}" name="${name}"/>`, attributes);
		return formulaXml ? `${tag.replace(/\s*\/>$/, '>')}${formulaXml}</${prefix}tableColumn>` : tag;
	}
	private columnXml(i: number, element: Xml, withNewNames: (formula: string) => string): string {
		const { table, old } = this;
		const { attributes, formulaXml } = this.totalXml(i);
		const heading = table.cols[i];
		const isSameTotal =
			table.foot === old.foot &&
			attribute(element, 'totalsRowFunction') === attributes.totalsRowFunction &&
			attribute(element, 'totalsRowLabel') === attributes.totalsRowLabel;
		const tag = withAttrs(tagOf(element), {
			...(old.cols[old.ids.indexOf(table.ids[i])] === heading ? {} : { name: headingText(heading) }),
			...(isSameTotal ? {} : attributes),
		});
		const children = element.children.filter(child => localName(child) !== 'totalsRowFormula' || isSameTotal);
		if (!children.length && (isSameTotal || !formulaXml)) {
			return tag.replace(/\s*\/?>$/, '/>');
		}
		const childrenXml = children.map(child =>
			/Formula$/.test(localName(child))
				? `${tagOf(child)}${escapeText(withNewNames(this.carry(textOf(child))))}</${child.name}>`
				: rawOf(child),
		);
		return `${tag.replace(/\s*\/>$/, '>')}${childrenXml.join('')}${isSameTotal ? '' : formulaXml}</${element.name}>`;
	}
}
