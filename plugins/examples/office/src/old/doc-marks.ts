import { escapeAttr } from '../core/escape';
import type { WriteStory } from './doc';
import { lastAtOrBelow, slice, u16, u32 } from './doc-bytes';
import { DocFile } from './doc-file';
import type { DocxOut } from './docx-out';

interface Mark {
	position: number;
	/** Which comes first of those at one place. */ rank: number;
	xml: string;
	/** It is a sign in the text itself. */ isRun: boolean;
}
/** Where the texts in one part of the file begin and end: the document, or its notes, headers or boxes one after the other. */
interface PartTexts {
	part: number;
	starts: number[];
	ends: number[];
	/** How many signs at the end of each text are not written. */ unwritten: number;
}

/** What stands between the letters: ends of bookmarks and comments, signs of notes. */
export class Marks {
	private readonly gathered: Mark[] = [];
	/** In the order of the text. */
	private marks: Mark[] = [];
	private positions: number[] = [];
	/** What the sign of a note or a comment in the text becomes, by its place. */
	readonly references = new Map<number, string>();

	constructor(
		private readonly file: DocFile,
		private readonly out: DocxOut,
		private readonly writeStory: WriteStory,
	) {}
	read(): void {
		const footnotes = this.textsOf(1, this.placesIn(3));
		const endnotes = this.textsOf(5, this.placesIn(47));
		const comments = this.textsOf(4, this.placesIn(5));
		this.readBookmarks([
			this.textsOf(0, [0, this.file.length(0)]),
			footnotes,
			this.textsOf(2, this.placesIn(11), 1),
			comments,
			endnotes,
			this.textsOf(6, this.boxPlaces(56)),
			this.textsOf(7, this.boxPlaces(58)),
		]);
		// the notes are written while they are read, and their bookmarks with them
		this.order();
		this.readNotes('footnote', 2, footnotes);
		this.readNotes('endnote', 46, endnotes);
		this.readComments(comments);
		this.order();
	}
	private order(): void {
		this.marks = [...this.gathered].sort((first, second) => first.position - second.position || first.rank - second.rank);
		this.positions = this.marks.map(mark => mark.position);
	}
	/** The number of the first mark at or after a place. */
	firstFrom(position: number): number {
		let next = lastAtOrBelow(this.positions, position);
		while (next > 0 && this.positions[next - 1] === position) {
			next--;
		}
		if (next < 0 || this.positions[next] < position) {
			next++;
		}
		return next;
	}
	get(index: number): Mark | undefined {
		return this.marks[index];
	}
	private add(position: number, rank: number, xml: string, isRun = false): void {
		this.gathered.push({ position, rank, xml, isRun });
	}
	/** A table that has nothing but places in the text. */
	private placesIn(index: number): number[] {
		const bytes = this.file.table(index);
		return Array.from({ length: bytes.length >> 2 }, (_, entry) => u32(bytes, entry * 4));
	}
	/** Where the texts of boxes begin, and where the last one ends. */
	private boxPlaces(index: number): number[] {
		const boxTexts = this.file.places(index, 22);
		return Array.from({ length: boxTexts.count + 1 }, (_, entry) => boxTexts.placeOf(entry));
	}
	private partOf(position: number): number {
		let part = 0;
		while (part < 8 && position >= this.file.start(part + 1)) {
			part++;
		}
		return part;
	}
	private textsOf(part: number, places: readonly number[], unwritten = 0): PartTexts {
		const partStart = this.file.start(part);
		const partEnd = partStart + this.file.length(part);
		const starts = places.map(place => partStart + place);
		return { part, starts, ends: starts.map((_, index) => Math.min(partEnd, starts[index + 1] ?? 0)), unwritten };
	}
	/** Where a bookmark ends that begins at `from`; undefined when that is in another text. One over a whole text ends where the next text begins, so it is ended before the last sign of its own. */
	private bookmarkEnd(from: number, end: number, parts: readonly PartTexts[]): number | undefined {
		const part = this.partOf(from);
		const texts = parts.find(other => other.part === part);
		const textEnd = texts?.ends[lastAtOrBelow(texts.starts, from)];
		if (!texts || textEnd === undefined || end > textEnd) {
			return undefined;
		}
		const lastSign = textEnd - texts.unwritten - 1;
		return from <= lastSign ? Math.min(end, lastSign) : undefined;
	}
	private readBookmarks(parts: readonly PartTexts[]): void {
		const usedNames = new Set<string>();
		const bookmarkStarts = this.file.places(22, 4);
		const bookmarkEnds = this.placesIn(23);
		this.file.names(21).forEach((name, index) => {
			const from = bookmarkStarts.placeOf(index);
			const givenEnd = bookmarkEnds[u16(bookmarkStarts.item(index), 0)];
			if (
				index >= bookmarkStarts.count ||
				givenEnd === undefined ||
				givenEnd < from ||
				!name ||
				usedNames.has(name) ||
				name === '_PictureBullets'
			) {
				return;
			}
			const end = this.bookmarkEnd(from, givenEnd, parts);
			if (end === undefined) {
				return;
			}
			usedNames.add(name);
			const id = this.out.nextId();
			this.add(from, 1, `<w:bookmarkStart w:id="${id}" w:name="${escapeAttr(name.slice(0, 40))}"/>`);
			this.add(end, end === from ? 2 : 0, `<w:bookmarkEnd w:id="${id}"/>`);
		});
	}
	/** Each note is read once, and only from its own part of the text, so none can hold itself. */
	private readNotes(kind: 'footnote' | 'endnote', referenceTable: number, texts: PartTexts): void {
		const mainLength = this.file.length(0);
		const references = this.file.places(referenceTable, 2);
		const partStart = this.file.start(texts.part);
		let lastEnd = 0;
		for (let index = 0; index < references.count; index++) {
			const position = references.placeOf(index);
			const from = texts.starts[index];
			const to = texts.ends[index];
			if (position >= mainLength || from === undefined || from < lastEnd || to <= from || this.references.has(position)) {
				continue;
			}
			lastEnd = to;
			const hasOwnMark = u16(references.item(index), 0) === 0;
			const flow = this.out.newNote(kind);
			this.writeStory({ flow, base: partStart, boxed: false, own: hasOwnMark ? undefined : `<w:${kind}Ref/>` }, from, to);
			this.references.set(position, this.out.addNote(kind, flow, '', hasOwnMark));
			if (hasOwnMark) {
				this.add(position, 3, this.references.get(position)!, true);
			}
		}
	}
	private readComments(texts: PartTexts): void {
		const mainLength = this.file.length(0);
		const references = this.file.places(4, 30);
		const partStart = this.file.start(texts.part);
		const authorNames = this.commentAuthors();
		const ranges = this.commentRanges();
		const rangeStarts = this.file.places(42, 4);
		const rangeEnds = this.placesIn(43);
		let lastEnd = 0;
		for (let index = 0; index < references.count; index++) {
			const position = references.placeOf(index);
			const reference = references.item(index);
			const from = texts.starts[index];
			const to = texts.ends[index];
			if (position >= mainLength || from === undefined || from < lastEnd || to <= from || this.references.has(position)) {
				continue;
			}
			lastEnd = to;
			const id = this.out.keepNoteId();
			const flow = this.out.newNote('comment');
			this.writeStory({ flow, base: partStart, boxed: false, own: '<w:annotationRef/>' }, from, to);
			this.references.set(
				position,
				this.out.addNote(
					'comment',
					flow,
					` w:author="${escapeAttr(authorNames[u16(reference, 20)] ?? '')}" w:initials="${escapeAttr(slice(reference, 2, Math.min(9, u16(reference, 0)) * 2).toString('utf16le'))}"`,
					false,
					id,
				),
			);
			const range = ranges.get(u32(reference, 26));
			const begin = range === undefined ? undefined : rangeStarts.placeOf(range);
			const end = range === undefined ? undefined : rangeEnds[u16(rangeStarts.item(range), 0)];
			if (range !== undefined && range < rangeStarts.count && begin! < mainLength && end! >= begin! && end! <= position) {
				this.add(begin!, 1, `<w:commentRangeStart w:id="${id}"/>`);
				this.add(end!, 2, `<w:commentRangeEnd w:id="${id}"/>`);
			}
		}
	}
	private commentAuthors(): string[] {
		const authorNames: string[] = [];
		const authorTable = this.file.table(36);
		for (let offset = 0; offset + 2 <= authorTable.length;) {
			const length = u16(authorTable, offset) * 2;
			authorNames.push(slice(authorTable, offset + 2, length).toString('utf16le'));
			offset += 2 + length;
		}
		return authorNames;
	}
	/** The ranges of text that comments are about, by the numbers that the comments name them by. */
	private commentRanges(): Map<number, number> {
		const rangeTable = this.file.table(37);
		const ranges = new Map<number, number>();
		for (let offset = 6, entry = 0; offset < rangeTable.length && entry < u16(rangeTable, 2); entry++) {
			const length = u16(rangeTable, offset) * 2;
			const extra = u16(rangeTable, 4);
			ranges.set(u32(rangeTable, offset + 2 + length + 2), entry);
			offset += 2 + length + extra;
		}
		return ranges;
	}
}
