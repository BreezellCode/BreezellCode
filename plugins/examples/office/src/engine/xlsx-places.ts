import type { Book } from './book';
import { areaName, movedArea, parseArea, Shift } from './formula';
import type { Corner, Thing } from './things';
import { withShapeCorners } from './xlsx-anchors';
import { carried, linkedTag, movedIndex, Moves, movedThing } from './xlsx-moves';
import { attribute, childNamed, parseXml, Patch, tagOf, textOf, walk, withAttrs, Xml } from '../core/xml';
import { escapeText, Package, unescapeXml } from '../core/zip';

// places of cells that parts beside the sheets have in them: they follow what moved

/** Gives a part that belongs to a sheet with its places moved; undefined: what it was about is gone. */
type PartMover = (xml: string, shifts: readonly Shift[], carry: (text: string) => string) => string | undefined;
/** By the kind of the relation: parts with places of the sheet's own cells. */
const OWN_PLACES: ReadonlyMap<string, PartMover> = new Map<string, PartMover>([
	['comments', (xml, shifts, carry) => movedNotes(xml, childNamed(parseXml(xml).children[0], 'commentList'), shifts, carry)],
	['threadedComment', (xml, shifts, carry) => movedNotes(xml, parseXml(xml).children[0], shifts, carry)],
	['pivotTable', (xml, shifts) => movedPivotTable(xml, parseXml(xml).children[0], shifts)],
]);
/** Parts that may link to cells of any sheet: they follow what moved elsewhere too. */
const LINKED: ReadonlyMap<string, PartMover> = new Map<string, PartMover>([
	['vmlDrawing', movedShapes],
	['drawing', (xml, _, carry) => movedLinks(xml, carry)],
	['ctrlProp', (xml, _, carry) => movedLinks(xml, carry)],
]);
/** What moves the places in a part; undefined when it has none that moved. Such parts are not to be read: they may be no xml at all (printer settings, pictures). */
export const moverOf = (type: string, isSheetMoved: boolean): PartMover | undefined =>
	LINKED.get(type) ?? (isSheetMoved ? OWN_PLACES.get(type) : undefined);

function movedNotes(xml: string, list: Xml | undefined, shifts: readonly Shift[], carry: (text: string) => string): string {
	return list
		? xml.slice(0, list.open) + list.children.map(element => carried(element, shifts, carry) ?? '').join('') + xml.slice(list.close)
		: xml;
}
function movedLinks(xml: string, carry: (text: string) => string): string {
	const patch = new Patch(xml);
	for (const element of walk(parseXml(xml))) {
		const tag = linkedTag(element, carry);
		if (tag !== tagOf(element)) {
			patch.replace(element.start, element.open, tag);
		}
	}
	return patch.apply();
}
/** The older drawing of a sheet: the boxes of notes, form controls and embedded objects. */
function movedShapes(xml: string, shifts: readonly Shift[], carry: (text: string) => string): string {
	return xml.replace(/<x:ClientData[\s\S]*?<\/x:ClientData>/g, data => {
		const linked = data.replace(/(<x:Fmla(?:Link|Range|Group|Txbx|Pict)>)([^<]*)/g, (all, tag, text) => {
			const formula = unescapeXml(text);
			const movedFormula = carry(formula);
			return movedFormula === formula ? all : tag + escapeText(movedFormula);
		});
		const numberOf = (name: string) => new RegExp(`<x:${name}>\\s*(\\d+)\\s*</x:${name}>`).exec(data)?.[1];
		const row = numberOf('Row');
		const col = numberOf('Column');
		if (row === undefined || col === undefined) {
			const hold: Thing['hold'] = isHeld(data, 'MoveWithCells') ? 'abs' : isHeld(data, 'SizeWithCells') ? 'one' : undefined;
			return withShapeCorners(linked, (from, to) => movedThing({ from, to, hold }, shifts));
		}
		/* the box of a note goes with the note's cell */
		const newRow = movedIndex(+row, 'r', shifts);
		const newCol = movedIndex(+col, 'c', shifts);
		const offset = (corner: Corner) => ({ ...corner, r: corner.r + newRow - +row, c: corner.c + newCol - +col });
		return withShapeCorners(linked, (from, to) => ({ from: offset(from), to: offset(to) }))
			.replace(/(<x:Row>\s*)\d+/, `$1${newRow}`)
			.replace(/(<x:Column>\s*)\d+/, `$1${newCol}`);
	});
}
/** These two mean the opposite of their names: what has them does not move, or does not change its size, with the cells. */
const isHeld = (data: string, name: 'MoveWithCells' | 'SizeWithCells'): boolean =>
	new RegExp(`<x:${name}\\s*(?:/>|>\\s*(?:t|true|1)?\\s*</)`, 'i').test(data);

function movedPivotTable(xml: string, root: Xml, shifts: readonly Shift[]): string | undefined {
	const location = childNamed(root, 'location');
	const area = parseArea(attribute(location, 'ref') ?? '');
	if (!location || !area) {
		return xml;
	}
	const newArea = movedArea(area, shifts);
	return newArea && xml.slice(0, location.start) + withAttrs(tagOf(location), { ref: areaName(newArea) }) + xml.slice(location.open);
}

/** The charts and the sources of pivot tables in the whole workbook. */
export function moveChartsAndPivots(pkg: Package, book: Book, moves: Moves): void {
	const ownCharts = new Set(
		book.sheets.flatMap(sheet => sheet.meta.things.flatMap(thing => (thing.xml && thing.part ? [thing.part] : []))),
	);
	for (const name of pkg.names) {
		if (ownCharts.has(name)) {
			continue;
		}
		const isChart = /^xl\/charts\/chart[^/]*\.xml$/.test(name) || (/^xl\/chart(?:ex|Ex)\//.test(name) && name.endsWith('.xml'));
		if (!isChart && !/^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/.test(name)) {
			continue;
		}
		const xml = pkg.text(name);
		const newXml = isChart ? movedChart(xml, moves) : movedPivotSource(xml, moves);
		if (xml !== newXml) {
			pkg.set(name, newXml);
		}
	}
}
const movedChart = (xml: string, moves: Moves): string =>
	xml.replace(/<((?:[\w.-]+:)?f)(\s[^>]*)?>([^<]*)<\/\1>/g, (all, tag, attributes, formula) => {
		const oldText = textOf(parseXml(`<f>${formula}</f>`).children[0]);
		const newText = moves.carry(oldText, -1);
		return newText === oldText ? all : `<${tag}${attributes ?? ''}>${escapeText(newText)}</${tag}>`;
	});
const movedPivotSource = (xml: string, moves: Moves): string =>
	xml.replace(/<(?:[\w.-]+:)?worksheetSource\s[^>]*>/, tag => {
		const element = parseXml(tag.endsWith('/>') ? tag : `${tag}</${/^<([^\s>]+)/.exec(tag)![1]}>`).children[0];
		const sheetId = moves.sheetId(attribute(element, 'sheet') ?? '');
		const area = parseArea(attribute(element, 'ref') ?? '');
		if (sheetId === undefined) {
			return tag;
		}
		const newArea =
			area &&
			movedArea(
				area,
				moves.shifts.filter(shift => shift.s === sheetId),
			);
		return withAttrs(tag, {
			sheet: moves.sheetName(sheetId) ?? '#REF',
			...(newArea ? { ref: areaName(newArea) } : {}),
		});
	});
