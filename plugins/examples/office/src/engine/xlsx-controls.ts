import type { Meta } from './sheet';
import type { Thing } from './things';
import { placedAt, withCorners, withShapeCorners } from './xlsx-anchors';
import { isSamePlace } from './xlsx-drawing';
import { movedThing } from './xlsx-moves';
import { isNoteShape, SHAPES } from './xlsx-notes';
import { editBesideCells } from './xlsx-sheet';
import { attribute, localName, parseXml, Patch, rawOf, walk, Xml } from '../core/xml';
import type { Package } from '../core/zip';

// Form controls, embedded objects and linked pictures are in the drawing, in the sheet and in its older drawing.
// People move and remove them in the first; the others follow here.

/** Where the shapes with these numbers lie now; undefined for those that are gone. */
type ShapeChanges = ReadonlyMap<string, Thing | undefined>;

const partsOf = (pkg: Package, sheetPart: string, type: string): string[] =>
	[...pkg.relations(sheetPart).values()].flatMap(r => (r.type === type && !r.external ? (pkg.find(r.target) ?? []) : []));
/** The numbers under which the other parts know what is in an element of the drawing. */
function shapeNumbers(elements: readonly Xml[]): string[] {
	const numbers = elements.flatMap(element =>
		/^(?:compatExt|cameraTool)$/.test(localName(element)) ? (/\d+$/.exec(attribute(element, 'spid') ?? '') ?? []) : [],
	);
	return numbers.length ? numbers : elements.flatMap(element => (localName(element) === 'cNvPr' ? (attribute(element, 'id') ?? []) : []));
}
/** What people did to the things of a sheet's file. To be asked before the drawing is written. */
export function changedShapes(pkg: Package, sheetPart: string, meta: Meta, before: Meta): ShapeChanges {
	const changes = new Map<string, Thing | undefined>();
	const [drawing] = meta.things === before.things ? [] : partsOf(pkg, sheetPart, 'drawing');
	if (!drawing) {
		return changes;
	}
	const { children: kids } = parseXml(pkg.text(drawing)).children[0];
	const things = new Map(meta.things.map(thing => [thing.elementIndex, thing]));
	for (const old of before.things) {
		const thing = things.get(old.elementIndex);
		const elements = [...walk(kids[old.elementIndex!])];
		/* what is in a group has places of its own, which are not known here */
		const isGroup = elements.some(element => localName(element) === 'grpSp');
		if (thing && (isGroup || isSamePlace(thing, movedThing(old, meta.shifts)))) {
			continue;
		}
		for (const number of shapeNumbers(elements)) {
			changes.set(number, thing);
		}
	}
	return changes;
}
/** Moves and removes the shapes in the sheet's own part and in its older drawing. */
export function writeShapeChanges(pkg: Package, sheetPart: string, changes: ShapeChanges): void {
	const xml = pkg.text(sheetPart);
	const newXml = editBesideCells(xml, root => {
		const { edited, removed } = withoutGone(root, changes);
		dropRelations(pkg, sheetPart, removed, edited);
		return edited;
	});
	if (newXml !== xml) {
		pkg.set(sheetPart, newXml);
	}
	for (const part of partsOf(pkg, sheetPart, 'vmlDrawing')) {
		const oldShapes = pkg.text(part);
		let removed = '';
		const shapes = oldShapes.replace(SHAPES, shape => {
			const number =
				/^[^>]*\so:spid\s*=\s*["']_x0000_s(\d+)/.exec(shape)?.[1] ?? /^[^>]*\sid\s*=\s*["']_x0000_s(\d+)/.exec(shape)?.[1];
			if (number === undefined || !changes.has(number) || isNoteShape(shape)) {
				return shape;
			}
			const thing = changes.get(number);
			if (!thing) {
				removed += shape;
				return '';
			}
			return withShapeCorners(shape, placedAt(thing));
		});
		if (shapes !== oldShapes) {
			pkg.set(part, shapes);
			dropRelations(pkg, part, removed, shapes);
		}
	}
}
/** The lists of controls and embedded objects with the changes; an element that had nothing but what is gone goes too. */
function withoutGone(root: Xml, changes: ShapeChanges): { edited: string; removed: string } {
	const patch = new Patch(root.source);
	let removed = '';
	const numberOf = (element: Xml) => (/^(?:control|oleObject)$/.test(localName(element)) ? attribute(element, 'shapeId') : undefined);
	const isGone = (element: Xml): boolean => {
		const number = numberOf(element);
		return number !== undefined && changes.has(number) && !changes.get(number);
	};
	const hasGone = (element: Xml): boolean => isGone(element) || element.children.some(hasGone);
	const isLeft = (element: Xml): boolean => !isGone(element) && (numberOf(element) !== undefined || element.children.some(isLeft));
	const edit = (element: Xml): void => {
		if (hasGone(element) && !isLeft(element)) {
			removed += rawOf(element);
			patch.replace(element.start, element.end, '');
			return;
		}
		const thing = changes.get(numberOf(element) ?? '');
		if (!thing) {
			element.children.forEach(edit);
			return;
		}
		for (const anchor of [...walk(element)].filter(x => localName(x) === 'anchor')) {
			patch.replace(anchor.start, anchor.end, withCorners(anchor, placedAt(thing)));
		}
	};
	root.children.filter(element => /^(?:controls|oleObjects|AlternateContent)$/.test(localName(element))).forEach(edit);
	return { edited: patch.apply(), removed };
}
/** Relations that only what was removed had go with it; the parts they led to go when the file is put together. */
function dropRelations(pkg: Package, part: string, removed: string, left: string): void {
	const isNamed = (xml: string, id: string) => xml.includes(`"${id}"`) || xml.includes(`'${id}'`);
	if (removed) {
		pkg.unrelate(part, r => isNamed(removed, r.id) && !isNamed(left, r.id));
	}
}
