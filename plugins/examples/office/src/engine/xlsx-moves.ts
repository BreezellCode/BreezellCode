import type { Book } from './book';
import { areaName, cellName, MAX_COLS, MAX_ROWS, movedArea, Names, parseArea, Shift, shiftSpan, shiftText } from './formula';
import { isTrue } from './ooxml';
import type { Meta, Named, Sheet, Table } from './sheet';
import { shiftedThing, Thing } from './things';
import { withCorners } from './xlsx-anchors';
import { attribute, innerOf, localName, rawOf, tagOf, textOf, withAttrs, Xml } from '../core/xml';
import { escapeText } from '../core/zip';

/** The workbook as its file has it. */
export interface Origin {
	sheets: { s: Sheet; name: string; meta: Meta; state: string }[];
	names: readonly Named[];
	tables: readonly Table[];
	strings: number;
}

/** What moved in the whole workbook, for the places other parts have in them. */
export class Moves implements Names {
	readonly shifts: readonly Shift[];
	readonly hasMoves: boolean;
	private readonly oldSheets: Map<string, Sheet>;
	private readonly newNames: Map<number, string>;
	private readonly renamedSheets: Set<number>;
	constructor(book: Book, origin: Origin) {
		this.newNames = new Map(book.sheets.map(sheet => [sheet.id, sheet.name]));
		this.oldSheets = new Map(origin.sheets.map(o => [o.name.toLowerCase(), o.s]));
		this.renamedSheets = new Set(origin.sheets.filter(o => this.newNames.get(o.s.id) !== o.name).map(o => o.s.id));
		this.shifts = book.sheets.flatMap(sheet => sheet.meta.shifts);
		this.hasMoves = this.shifts.length > 0 || this.renamedSheets.size > 0;
	}
	sheetId(name: string): number | undefined {
		return this.oldSheets.get(name.toLowerCase())?.id;
	}
	sheetName(id: number): string | undefined {
		return this.newNames.get(id);
	}
	isRenamed(id: number): boolean {
		return this.renamedSheets.has(id);
	}
	get anyRenamed(): boolean {
		return this.renamedSheets.size > 0;
	}
	carry(text: string, homeSheet: number): string {
		return this.hasMoves ? shiftText(text, homeSheet, this.shifts, this) : text;
	}
}
export const movedIndex = (index: number, axis: 'r' | 'c', shifts: readonly Shift[]): number =>
	shifts.reduce(
		(moved, shift) =>
			shift.axis === axis ? (shiftSpan(moved, moved, shift.at, shift.n, axis === 'r' ? MAX_ROWS : MAX_COLS)?.[0] ?? shift.at) : moved,
		index,
	);

/** Attributes with a formula or a place in them, by their element: form controls, and shapes and pictures that show cells. */
const LINKS: ReadonlyMap<string, readonly string[]> = new Map([
	['controlPr', ['linkedCell', 'listFillRange']],
	['formControlPr', ['fmlaLink', 'fmlaRange', 'fmlaGroup', 'fmlaTxbx']],
	['sp', ['textlink']],
	['cameraTool', ['cellRange']],
]);
/** The start tag of an element, with what its attributes link to moved. */
export function linkedTag(el: Xml, formula: (text: string) => string): string {
	let tag = tagOf(el);
	for (const name of LINKS.get(localName(el)) ?? []) {
		const text = attribute(el, name) ?? '';
		const movedText = formula(text);
		if (movedText !== text) {
			tag = withAttrs(tag, { [name]: movedText });
		}
	}
	return tag;
}
/** Something that lies on the cells, at its place after the shifts. */
export const movedThing = <T extends Pick<Thing, 'from' | 'to' | 'hold'>>(thing: T, shifts: readonly Shift[]): T =>
	shiftedThing(thing, corner => ({ ...corner, r: movedIndex(corner.r, 'r', shifts), c: movedIndex(corner.c, 'c', shifts) }));
/** Where a form control or an embedded object lies. */
function movedAnchor(anchor: Xml, shifts: readonly Shift[]): string {
	const hold: Thing['hold'] = !isTrue(anchor, 'moveWithCells') ? 'abs' : isTrue(anchor, 'sizeWithCells') ? undefined : 'one';
	return withCorners(anchor, (from, to) => movedThing({ from, to, hold }, shifts));
}

/** An element with its places and formulas moved; undefined when no place of it is left. */
export function carried(el: Xml, shifts: readonly Shift[], formula: (t: string) => string): string | undefined {
	const name = localName(el);
	if (name === 'anchor') {
		return movedAnchor(el, shifts);
	}
	let tag = linkedTag(el, formula);
	for (const attributeName of ['ref', 'sqref', ...(name === 'cellWatch' || name === 'inputCells' ? ['r'] : [])]) {
		const places = attribute(el, attributeName);
		if (places === undefined || !new RegExp(`\\s${attributeName}\\s*=`).test(tag)) {
			continue;
		}
		const list = places.split(/\s+/);
		const areas = list.map(parseArea);
		if (!list[0] || areas.some(area => !area)) {
			continue;
		}
		const newAreas = areas.flatMap(area => movedArea(area!, shifts) ?? []);
		if (!newAreas.length) {
			if (name !== 'selection') {
				return undefined;
			}
			tag = withAttrs(tag, { sqref: 'A1', activeCell: 'A1' });
		} else {
			const refs = newAreas.map(areaName).join(' ');
			if (refs !== areas.map(area => areaName(area!)).join(' ')) {
				tag = withAttrs(tag, {
					[attributeName]: refs,
					...(name === 'selection' ? { activeCell: cellName(newAreas[0].r1, newAreas[0].c1), activeCellId: undefined } : {}),
				});
			}
		}
	}
	if (name === 'cfvo' && attribute(el, 'type') === 'formula') {
		tag = withAttrs(tag, { val: formula(attribute(el, 'val') ?? '') });
	}
	if (!el.children.length) {
		const inner = innerOf(el);
		if (el.open === el.end) {
			return tag;
		}
		if (name === 'sqref') {
			const areas = textOf(el).split(/\s+/).map(parseArea);
			if (areas.every(Boolean)) {
				const newAreas = areas.flatMap(area => movedArea(area!, shifts) ?? []);
				return newAreas.length ? `${tag}${newAreas.map(areaName).join(' ')}</${el.name}>` : undefined;
			}
		}
		if (/^(?:formula\d?|f)$/.test(name)) {
			const formulaText = textOf(el);
			const movedText = formula(formulaText);
			return movedText === formulaText ? tag + rawOf(el).slice(el.open - el.start) : `${tag}${escapeText(movedText)}</${el.name}>`;
		}
		return `${tag}${inner}</${el.name}>`;
	}
	let body = '';
	let position = el.open;
	let lost = 0;
	let mustGo = false;
	for (const child of el.children) {
		const childXml = carried(child, shifts, formula);
		body += el.source.slice(position, child.start) + (childXml ?? '');
		if (childXml === undefined) {
			lost++;
			mustGo ||= localName(child) === 'sqref';
		}
		position = child.end;
	}
	body += el.source.slice(position, el.close);
	if (mustGo || (lost && lost === el.children.length)) {
		return undefined;
	}
	if (lost && attribute(el, 'count') !== undefined) {
		tag = withAttrs(tag, { count: el.children.length - lost });
	}
	return `${tag}${body}</${el.name}>`;
}
