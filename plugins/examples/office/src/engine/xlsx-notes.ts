import { cellName, parseArea } from './formula';
import { escapeControls, freePart, itemText, prefixOf, SHEET_NS, SHEET_TYPE, XML_HEAD } from './ooxml';
import type { Note, Sheet } from './sheet';
import { attribute, childNamed, childrenNamed, localName, parseXml, rawOf, tagOf, textOf, withAttrs, Xml } from '../core/xml';
import { escapeText, Package } from '../core/zip';

type Notes = ReadonlyMap<string, Note>;
const NEW_SHAPES = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="1"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype></xml>`;

/** The key of the note an element is about. */
const keyOf = (element: Xml): string | undefined => {
	const area = parseArea(attribute(element, 'ref') ?? '');
	return area && `${area.r1},${area.c1}`;
};
const placeOf = (key: string): number[] => key.split(',').map(Number);

// --- reading ---
/** The notes of a part, by cell. */
export function readNotes(xml: string): Map<string, Note> {
	const notes = new Map<string, Note>();
	for (const element of childrenNamed(childNamed(parseXml(xml).children[0], 'commentList'), 'comment')) {
		const key = keyOf(element);
		if (key !== undefined) {
			notes.set(key, { text: itemText(childNamed(element, 'text')!) });
		}
	}
	return notes;
}
/** What people wrote in newer Office as a conversation, as notes by cell. */
export function readTalks(xml: string, people: ReadonlyMap<string, string>): Map<string, Note> {
	const talks = new Map<string, { by: string; text: string }[]>();
	for (const element of childrenNamed(parseXml(xml).children[0], 'threadedComment')) {
		const key = keyOf(element);
		if (key !== undefined) {
			const talk = talks.get(key) ?? [];
			talk.push({ by: people.get(attribute(element, 'personId') ?? '') ?? '', text: textOf(childNamed(element, 'text')) });
			talks.set(key, talk);
		}
	}
	return new Map(
		[...talks].map(([key, talk]) => [key, { text: talk.map(x => (x.by ? `${x.by}: ${x.text}` : x.text)).join('\n'), talk }]),
	);
}

// --- writing ---

/** Brings the notes of a sheet's part in line with those people see; gives the id of a drawing it made for them. */
export function writeNotes(pkg: Package, sheetPart: string, sheet: Sheet): string | undefined {
	const { notes } = sheet.meta;
	const relations = pkg.relations(sheetPart);
	const partOf = (type: string) => {
		const relation = [...relations.values()].find(r => r.type === type && !r.external && pkg.has(r.target));
		return relation && pkg.find(relation.target)!;
	};
	const existing = partOf('comments');
	const conversation = partOf('threadedComment');
	const { xml, added, removed } = newComments(existing && pkg.text(existing), notes);
	const part = existing ?? freePart(pkg, 'xl/comments', '.xml');
	pkg.set(part, xml);
	if (!existing) {
		pkg.relate(sheetPart, 'comments', part);
		pkg.contentType(part, `${SHEET_TYPE}comments+xml`);
	}
	if (conversation && removed.length) {
		pkg.set(conversation, withoutTalks(pkg.text(conversation), removed));
	}
	const drawing = partOf('vmlDrawing');
	const drawingPart = drawing ?? freePart(pkg, 'xl/drawings/vmlDrawing', '.vml');
	pkg.set(drawingPart, newShapes(drawing ? pkg.text(drawingPart) : NEW_SHAPES, notes, added, removed));
	if (drawing) {
		return undefined;
	}
	pkg.contentType(drawingPart, 'application/vnd.openxmlformats-officedocument.vmlDrawing');
	return pkg.relate(sheetPart, 'vmlDrawing', drawingPart);
}
/** The part of the notes as they are now, and which were not in it before or are gone. */
function newComments(oldXml: string | undefined, notes: Notes): { xml: string; added: string[]; removed: string[] } {
	const xml = oldXml ?? `${XML_HEAD}<comments xmlns="${SHEET_NS}"><authors><author></author></authors><commentList/></comments>`;
	const root = parseXml(xml).children[0];
	const list = childNamed(root, 'commentList')!;
	const prefix = prefixOf(root);
	const written = new Set<string>();
	const removed: string[] = [];
	const textXml = (text: string) =>
		`<${prefix}text><${prefix}r><${prefix}rPr><${prefix}sz val="9"/><${prefix}color indexed="81"/><${prefix}rFont val="Tahoma"/></${prefix}rPr><${prefix}t xml:space="preserve">${escapeText(escapeControls(text))}</${prefix}t></${prefix}r></${prefix}text>`;
	const elements = list.children.map(element => {
		const key = keyOf(element) ?? '';
		const note = notes.get(key);
		if (!note) {
			removed.push(key);
			return '';
		}
		written.add(key);
		if (note.talk || note.text === noteText(element)) {
			return rawOf(element);
		}
		const others = element.children.filter(child => localName(child) !== 'text');
		return `${withAttrs(tagOf(element), {})}${textXml(note.text)}${others.map(rawOf).join('')}</${element.name}>`;
	});
	const added = [...notes.keys()].filter(key => !written.has(key));
	for (const key of added) {
		const [r, c] = placeOf(key);
		elements.push(`<${prefix}comment ref="${cellName(r, c)}" authorId="0">${textXml(notes.get(key)!.text)}</${prefix}comment>`);
	}
	const newList = `${tagOf(list).replace(/\s*\/>$/, '>')}${elements.join('')}</${list.name}>`;
	return { xml: xml.slice(0, list.start) + newList + xml.slice(list.end), added, removed };
}
function noteText(element: Xml): string {
	const text = childNamed(element, 'text');
	return text ? itemText(text) : '';
}
function withoutTalks(xml: string, removed: readonly string[]): string {
	const root = parseXml(xml).children[0];
	const left = root.children.filter(element => {
		const key = keyOf(element);
		return key !== undefined && !removed.includes(key);
	});
	return xml.slice(0, root.open) + left.map(rawOf).join('') + xml.slice(root.close);
}

// --- the shapes notes are shown in ---
/** The shapes of an older drawing. */ export const SHAPES = /<v:shape\s[\s\S]*?<\/v:shape>/g;
export const isNoteShape = (shape: string): boolean => /ObjectType="Note"/.test(shape);
function newShapes(xml: string, notes: Notes, added: readonly string[], removed: readonly string[]): string {
	const left = removed.length
		? xml.replace(SHAPES, shape => {
				const numberOf = (name: string) => new RegExp(`<x:${name}>\\s*(\\d+)`).exec(shape)?.[1];
				return isNoteShape(shape) && removed.includes(`${numberOf('Row')},${numberOf('Column')}`) ? '' : shape;
			})
		: xml;
	const lastId = Math.max(1024, ...[...left.matchAll(/id="_x0000_s(\d+)"/g)].map(match => +match[1]));
	const shapes = added.map((key, i) => shapeXml(lastId + 1 + i, key, notes.get(key)!.text));
	return left.replace(/<\/xml>\s*$/, () => `${shapes.join('')}</xml>`);
}
function shapeXml(id: number, key: string, text: string): string {
	const [r, c] = placeOf(key);
	const lines = text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / 24)), 0);
	const height = Math.max(4, Math.min(20, Math.ceil(lines * 0.8) + 1));
	const top = Math.max(0, r - 1);
	return `<v:shape id="_x0000_s${id}" type="#_x0000_t202" style="position:absolute;margin-left:80pt;margin-top:2pt;width:108pt;height:${height * 15}pt;z-index:1;visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${c + 1}, 15, ${top}, 10, ${c + 3}, 15, ${top + height}, 4</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`;
}
