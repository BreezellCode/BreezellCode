import { inflateSync } from 'node:zlib';
import type { Cfb } from '../core/cfb';
import { Problem } from '../core/problem';
import { bytesOf, firstOf, FLAG, groupOf, childrenOf, DrawingRecord, records, shapeOf, DrawnShape } from './escher';
import { DRAWING_RECORD, RECORD } from './ppt-records';
import { Font, Level, ParagraphLook, readBlocks, readExtras, readFonts, readLevels, TEXT } from './ppt-text';

/** What stands below the slides. */
export interface Footers {
	/** Which parts are shown, by bits. */ flags: number;
	date: string;
	text: string;
}
/** The two shapes that a line joins, and the points of them where it ends. */
export type Connection = [startShape: number, endShape: number, startPoint: number, endPoint: number];
/** A slide, or a master, as the file has it. */
export interface PptSheet {
	record: DrawingRecord;
	children: DrawingRecord[];
	/** The number of its layout. */ layout: number;
	master: number;
	notes: number;
	/** What it takes over from the master, by bits. */ follows: number;
	shapes: DrawnShape[];
	background?: DrawnShape;
	colors: string[];
	footers?: Footers;
	/** By the line. */ connections: Map<number, Connection>;
}
/** What of its master a slide shows, as bits of `follows`. */
export const FOLLOWS = { shapes: 1, colors: 2, background: 4 };
/** A slide in the list of slides, where its texts may lie as well. */
export interface ListedSlide {
	/** The number of the part it stands in. */ part: number;
	id: number;
	texts: DrawingRecord[];
}
export interface Hyperlink {
	url?: string;
	place?: string;
}
const COLORS_IN_SCHEME = 8;
const LOCKED_MARK = 0xf3d1c4df;
/** Tags with this name hold what PowerPoint 2000 added. */
const EXTRAS_TAG = '___PPT9';
const MAX_EDITS = 1000;

/** The file of an old presentation: the parts it consists of, and what all slides use. */
export class PptFile {
	private readonly stream: Buffer;
	private readonly pictures?: Buffer;
	/** Where the parts stand, by their numbers. */
	private readonly offsets = new Map<number, number>();
	readonly document: DrawingRecord[];
	readonly fonts: Font[];
	/** How texts look that are neither titles nor bodies. */
	readonly otherLevels: Level[];
	/** The list of pictures; their bytes may lie elsewhere. */
	private readonly pictureStore: DrawingRecord[];
	/** Things of other programs that are kept in the file. */
	private readonly embedded = new Map<number, DrawingRecord[]>();
	private readonly links = new Map<number, Hyperlink>();
	readonly slides: ListedSlide[];
	/** The parts of masters and of notes, by their ids. */
	readonly masters: Map<number, number>;
	private readonly notes: Map<number, number>;
	/** The footers that slides have if they say nothing. */
	readonly footers: Footers | undefined;
	/** What PowerPoint 2000 added to the texts in the list of slides. */
	readonly extras: DrawingRecord[];
	constructor(file: Cfb) {
		if (!file.has('PowerPoint Document') || !file.has('Current User')) {
			const isOlder = file.has('PP40') || file.has('PP97_DUALSTORAGE/PowerPoint Document') || file.has('PowerPoint Document');
			throw new Problem(isOlder ? 'oldOrLocked' : 'damaged');
		}
		this.stream = file.read('PowerPoint Document');
		const user = file.read('Current User');
		if (user.length < 20) {
			throw new Problem('damaged');
		}
		if (user.readUInt32LE(12) === LOCKED_MARK) {
			throw new Problem('locked');
		}
		if (file.has('Pictures')) {
			this.pictures = file.read('Pictures');
		}
		this.document = childrenOf(this.part(this.readEdits(user.readUInt32LE(16))));
		if (!this.document.length) {
			throw new Problem('damaged');
		}
		const environment = firstOf(this.document, RECORD.environment);
		this.fonts = readFonts(environment);
		const other = firstOf(childrenOf(environment), RECORD.masterTextStyle, TEXT.other);
		this.otherLevels = other ? readLevels(other) : [];
		const drawings = childrenOf(firstOf(this.document, RECORD.drawingGroup));
		this.pictureStore = childrenOf(
			firstOf(childrenOf(firstOf(drawings, DRAWING_RECORD.documentContainer)), DRAWING_RECORD.pictureStore),
		);
		this.readExternalObjects();
		this.slides = this.listed(0);
		this.masters = new Map(this.listed(1).map(master => [master.id, master.part]));
		this.notes = new Map(this.listed(2).map(note => [note.id, note.part]));
		this.footers = footersIn(firstOf(this.document, RECORD.headersFooters, 3));
		this.extras = extrasIn(childrenOf(firstOf(this.document, RECORD.documentInfo)));
	}
	/** Every saving adds an edit that names the parts which it wrote; the newest comes first. Gives the document's number. */
	private readEdits(lastEdit: number): number {
		const { stream } = this;
		let documentPart = 0;
		for (let at = lastEdit, edits = 0; at && at + 28 <= stream.length && edits < MAX_EDITS; edits++) {
			if (stream.readUInt16LE(at + 2) !== RECORD.userEdit) {
				break;
			}
			const edit = at + 8;
			const directory = stream.readUInt32LE(edit + 12);
			documentPart ||= stream.readUInt32LE(edit + 16);
			if (stream.readUInt32LE(at + 4) >= 32 && stream.readUInt32LE(edit + 28)) {
				throw new Problem('locked');
			}
			if (directory + 8 <= stream.length && stream.readUInt16LE(directory + 2) === RECORD.partDirectory) {
				this.readDirectory(directory + 8, Math.min(stream.length, directory + 8 + stream.readUInt32LE(directory + 4)));
			}
			const earlier = stream.readUInt32LE(edit + 8);
			if (earlier >= at) {
				break;
			}
			at = earlier;
		}
		return documentPart;
	}
	/** Rows of offsets for parts whose numbers follow each other. */
	private readDirectory(start: number, end: number): void {
		const { stream, offsets } = this;
		for (let at = start; at + 4 <= end;) {
			const head = stream.readUInt32LE(at);
			const firstPart = head & 0xfffff;
			const count = head >>> 20;
			at += 4;
			for (let i = 0; i < count && at + 4 <= end; i++, at += 4) {
				if (!offsets.has(firstPart + i)) {
					offsets.set(firstPart + i, stream.readUInt32LE(at));
				}
			}
		}
	}
	private readExternalObjects(): void {
		for (const container of childrenOf(firstOf(this.document, RECORD.externalObjects))) {
			const children = childrenOf(container);
			const atom = children.find(record => record.type === RECORD.objectAtom || record.type === RECORD.hyperlinkAtom);
			if (container.type === RECORD.hyperlink && atom) {
				this.links.set(container.buffer.readUInt32LE(atom.start), { url: stringIn(children, 1), place: stringIn(children, 3) });
			} else if (atom && atom.end - atom.start >= 24) {
				const id = container.buffer.readUInt32LE(atom.start + 8);
				if (container.type === RECORD.embeddedObject) {
					this.embedded.set(id, children);
				} else {
					this.embedded.delete(id);
				}
			}
		}
	}
	/** The slides (0), masters (1) or notes (2) that the document lists. */
	private listed(what: number): ListedSlide[] {
		const slides: ListedSlide[] = [];
		for (const record of childrenOf(firstOf(this.document, RECORD.slideList, what))) {
			if (record.type === RECORD.slidePlace && record.end - record.start >= 16) {
				slides.push({
					part: record.buffer.readUInt32LE(record.start),
					id: record.buffer.readUInt32LE(record.start + 12),
					texts: [],
				});
			} else {
				slides.at(-1)?.texts.push(record);
			}
		}
		return slides;
	}

	part(number: number): DrawingRecord | undefined {
		const offset = this.offsets.get(number);
		return offset === undefined || offset + 8 > this.stream.length ? undefined : firstRecord(this.stream, offset);
	}
	link(id: number): Hyperlink | undefined {
		return this.links.get(id);
	}
	/** What is said of an object of another program. */
	embeddedObject(id: number): DrawingRecord[] | undefined {
		return this.embedded.get(id);
	}
	/** The bytes of an object of another program, a container of its own. */
	objectBytes(partNumber: number): Buffer | undefined {
		const record = this.part(partNumber);
		if (record?.type !== RECORD.objectStorage) {
			return undefined;
		}
		const content = bytesOf(record);
		try {
			return record.instance === 1 ? inflateSync(content.subarray(4)) : content;
		} catch {
			return undefined;
		}
	}
	/** `index`: its place in the list of pictures, from 1. */
	picture(index: number): DrawingRecord | undefined {
		const entry = this.pictureStore[index - 1];
		if (entry?.type !== DRAWING_RECORD.storedPicture || entry.end - entry.start < 36) {
			return undefined;
		}
		const offset = entry.buffer.readUInt32LE(entry.start + 28);
		const ownOffset = entry.start + 36 + entry.buffer[entry.start + 33];
		if (ownOffset + 8 < entry.end) {
			return firstRecord(entry.buffer, ownOffset, entry.end);
		}
		return this.pictures && offset + 8 <= this.pictures.length ? firstRecord(this.pictures, offset) : undefined;
	}

	// --- slides ---
	sheet(record: DrawingRecord): PptSheet {
		const children = childrenOf(record);
		const atom = firstOf(children, RECORD.slideAtom);
		const drawing = childrenOf(firstOf(childrenOf(firstOf(children, RECORD.drawing)), DRAWING_RECORD.container));
		const topGroup = firstOf(drawing, DRAWING_RECORD.shapeGroup);
		const group = topGroup && groupOf(topGroup);
		const background = firstOf(drawing, DRAWING_RECORD.shape);
		const scheme = firstOf(children, RECORD.colorScheme, 1);
		const connections = connectionsIn(childrenOf(firstOf(drawing, DRAWING_RECORD.rules)));
		const numberAt = (i: number) => (atom && atom.end - atom.start >= i + 4 ? atom.buffer.readUInt32LE(atom.start + i) : 0);
		return {
			record,
			children,
			layout: numberAt(0),
			master: numberAt(12),
			notes: numberAt(16),
			follows:
				atom && atom.end - atom.start >= 22
					? atom.buffer.readUInt16LE(atom.start + 20)
					: FOLLOWS.shapes | FOLLOWS.colors | FOLLOWS.background,
			shapes: (group?.kids ?? []).filter(shape => !(shape.flags & FLAG.deleted)),
			background: background && shapeOf(background),
			connections,
			footers: footersIn(firstOf(children, RECORD.headersFooters)),
			colors: scheme ? colorsIn(scheme) : [],
		};
	}
	/** What the speaker's notes of a slide say. */
	notesOf(sheet: PptSheet): string {
		const partNumber = sheet.notes ? this.notes.get(sheet.notes) : undefined;
		const record = partNumber === undefined ? undefined : this.part(partNumber);
		if (!record) {
			return '';
		}
		const body = this.sheet(record).shapes.find(shape => {
			const place = firstOf(shape.client, RECORD.placeholder);
			return place && [6, 12].includes(place.buffer[place.start + 4]);
		});
		const block = body?.text && readBlocks(childrenOf(body.text))[0];
		return block ? block.text.replace(/\r$/, '').replace(/\v/g, '\n').replace(/\r/g, '\n').trimEnd() : '';
	}
}

const firstRecord = (buffer: Buffer, at: number, end?: number): DrawingRecord | undefined =>
	records(buffer, at, end).next().value as DrawingRecord | undefined;
/** The text of the string among some records that has this number. */
export function stringIn(list: DrawingRecord[], instance: number): string | undefined {
	const record = firstOf(list, RECORD.string, instance);
	return record && record.buffer.toString('utf16le', record.start, record.end).replace(/\0+$/, '');
}
function footersIn(record: DrawingRecord | undefined): Footers | undefined {
	if (!record) {
		return undefined;
	}
	const children = childrenOf(record);
	const atom = firstOf(children, RECORD.headersFootersAtom);
	return (
		atom && { flags: atom.buffer.readUInt16LE(atom.start + 2), date: stringIn(children, 0) ?? '', text: stringIn(children, 2) ?? '' }
	);
}
function connectionsIn(rules: DrawingRecord[]): Map<number, Connection> {
	const connections = new Map<number, Connection>();
	for (const rule of rules) {
		if (rule.type === DRAWING_RECORD.connectorRule && rule.end - rule.start >= 24) {
			const valueAt = (i: number) => rule.buffer.readUInt32LE(rule.start + i * 4);
			connections.set(valueAt(3), [valueAt(1), valueAt(2), valueAt(4), valueAt(5)]);
		}
	}
	return connections;
}
const colorsIn = (scheme: DrawingRecord): string[] =>
	Array.from({ length: COLORS_IN_SCHEME }, (_, i) => {
		const at = scheme.start + i * 4;
		return at + 3 <= scheme.end ? scheme.buffer.toString('hex', at, at + 3).toUpperCase() : '000000';
	});
/** What PowerPoint 2000 put beside the text. */
function extrasIn(list: DrawingRecord[]): DrawingRecord[] {
	for (const tag of childrenOf(firstOf(list, RECORD.tags))) {
		if (tag.type === RECORD.binaryTag) {
			const children = childrenOf(tag);
			const name = firstOf(children, RECORD.string);
			if (name && name.buffer.toString('utf16le', name.start, name.end).startsWith(EXTRAS_TAG)) {
				return childrenOf(firstOf(children, RECORD.binaryTagData));
			}
		}
	}
	return [];
}
/** Numbering and picture bullets that lie with the shape itself. */
export const extrasOf = (shape: DrawnShape): ParagraphLook[] => readExtras(firstOf(extrasIn(shape.client), RECORD.textExtras9));
