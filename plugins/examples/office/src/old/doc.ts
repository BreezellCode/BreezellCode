import { Cfb, isCfb } from '../core/cfb';
import { Problem } from '../core/problem';
import { slice, u16, u32, u8 } from './doc-bytes';
import { Drawings } from './doc-drawings';
import { DocFile, readInfo } from './doc-file';
import { LetterLook, Looks } from './doc-looks';
import { Marks } from './doc-marks';
import { readRow } from './doc-rows';
import { Sections } from './doc-sections';
import { Styles } from './doc-styles';
import { Flow, formField } from './docx-flow';
import { DocxOut } from './docx-out';

/** Word files from 97 to 2003 ([MS-DOC], drawings after [MS-ODRAW]) as docx. Every place outside the data reads as nothing, so a damaged file gives what is still there. */
export function fromDoc(bytes: Buffer): Buffer {
	if (!isCfb(bytes) || bytes.readUInt32LE(72) > bytes.length / 4e6 + 4) {
		throw new Problem('damaged');
	}
	/* the second: lists of sectors that go in circles */ try {
		return new Doc(new Cfb(bytes)).convert();
	} catch (error) {
		throw error instanceof Problem ? error : new Problem('damaged');
	}
}

/** A part of the text with notes, boxes or pictures of its own. */
export interface Story {
	flow: Flow;
	/** Where the part begins that places are counted from. */ base: number;
	/** It is the text in a shape, which holds no other shapes. */ boxed: boolean;
	/** What the sign of the note is that this is the text of. */ own?: string;
}
export type WriteStory = (story: Story, from: number, to: number) => void;

class Doc {
	private readonly out = new DocxOut();
	private readonly file: DocFile;
	private readonly styles: Styles;
	private readonly looks: Looks;
	private readonly drawings: Drawings;
	private readonly marks: Marks;

	constructor(private readonly cfb: Cfb) {
		const { out } = this;
		this.file = new DocFile(cfb);
		this.styles = new Styles(this.file, out);
		this.looks = new Looks(this.file, this.styles);
		this.drawings = new Drawings(this.file, out, this.writeStory);
		this.marks = new Marks(this.file, out, this.writeStory);
	}
	convert(): Buffer {
		const { file, out } = this;
		file.readText();
		file.readFormatting();
		this.styles.read();
		this.drawings.read();
		this.marks.read();
		this.readSettings();
		readInfo(this.cfb, out.info);
		const mainLength = file.length(0);
		const hasFacingPages = !!(u8(file.table(31), 0) & 1);
		const { ends, last } = new Sections(file, out, this.writeStory, hasFacingPages).read(mainLength);
		const flow = new Flow(out, out.body);
		this.writeStory({ flow, base: 0, boxed: false }, 0, mainLength, ends);
		return out.build(flow.finish() + last);
	}
	private readSettings(): void {
		const docProps = this.file.table(31);
		const settings = this.out.settings;
		if (u8(docProps, 5) & 0x80) {
			settings.trackRevisions = '<w:trackRevisions/>';
		}
		if (u8(docProps, 5) & 0x10) {
			settings.autoHyphenation = '<w:autoHyphenation/>';
		}
		if (u8(docProps, 6) & 0x20) {
			settings.mirrorMargins = '<w:mirrorMargins/>';
		}
		settings.defaultTabStop = `<w:defaultTabStop w:val="${u16(docProps, 10) || 720}"/>`;
	}

	// the text itself
	/** Writes a part of the text: paragraphs, with the signs that end cells and rows. `ends`: the sections by the place of their last sign. */
	private readonly writeStory = (story: Story, from: number, to: number, ends?: ReadonlyMap<number, string>): void => {
		const text = this.file.text;
		const paragraphEnd = /[\r\u0007\f\u000e]/g;
		let pendingBreak = '';
		to = Math.min(to, text.length);
		for (let position = from; position < to;) {
			let end = to;
			paragraphEnd.lastIndex = position;
			for (let match = paragraphEnd.exec(text); match && match.index < to; match = paragraphEnd.exec(text)) {
				if (/[\r\u0007]/.test(text[match.index]) || ends?.has(match.index) || this.file.endsParagraph(match.index)) {
					end = match.index;
					break;
				}
			}
			const look = this.looks.paragraphAt(Math.min(end, to - 1));
			if (look.endsRow && look.depth) {
				story.flow.endRow(look.depth, readRow(look.row, this.styles.tableStyle));
				position = end + 1;
				continue;
			}
			if (pendingBreak) {
				story.flow.run(pendingBreak);
			}
			pendingBreak =
				end < to && !ends?.has(end)
					? ({ '\f': '<w:br w:type="page"/>', '\u000e': '<w:br w:type="column"/>' }[text[end]] ?? '')
					: '';
			this.writeRuns(story, position, end, look.style);
			const mark = end < to ? this.looks.lettersAt(end, look.style).look : undefined;
			story.flow.endParagraph(look.xml, look.depth, mark?.xml, mark?.rev, ends?.get(end));
			if (look.depth && end < to && (text[end] === '\u0007' || look.endsCell)) {
				story.flow.endCell(look.depth);
			}
			position = end + 1;
		}
	};
	private writeRuns(story: Story, from: number, to: number, style: number): void {
		const { marks } = this;
		let next = marks.firstFrom(from);
		for (let position = from; ;) {
			const { look, end } = this.looks.lettersAt(Math.min(position, this.file.text.length - 1), style);
			for (; marks.get(next)?.position === position; next++) {
				const mark = marks.get(next)!;
				if (mark.isRun) {
					story.flow.run(mark.xml, look.xml, look.rev);
				} else {
					story.flow.mark(mark.xml);
				}
			}
			if (position >= to) {
				return;
			}
			const stop = Math.min(to, end, marks.get(next)?.position ?? to);
			this.writeLetters(story, position, stop, look);
			position = stop;
		}
	}
	/** Letters of one look, with the signs among them that stand for something else. */
	private writeLetters(story: Story, from: number, to: number, look: LetterLook): void {
		const flow = story.flow;
		const text = this.file.text;
		const { xml, rev } = look;
		if (look.symbol) {
			flow.symbols(String.fromCharCode(look.symbol.code).repeat(to - from), look.symbol.font, xml, rev);
			return;
		}
		let written = from;
		const writeUntil = (end: number) => {
			if (end <= written) {
				return;
			}
			const part = text.slice(written, end);
			if (look.pictureFont) {
				part.split(/([!-\u00ff\uf020-\uf0ff]+)/).forEach((piece, index) =>
					index & 1 ? flow.symbols(piece, look.pictureFont!, xml, rev) : flow.text(piece, xml, rev),
				);
			} else {
				flow.text(part, xml, rev);
			}
		};
		for (let position = from; position < to; position++) {
			const code = text.charCodeAt(position);
			if (code > 31 || code === 9 || code === 30 || code === 31) {
				continue;
			}
			writeUntil(position);
			written = position + 1;
			this.writeSign(story, position, code, look);
		}
		writeUntil(to);
	}
	/** A sign that stands for something else than a letter. */
	private writeSign(story: Story, position: number, code: number, look: LetterLook): void {
		const flow = story.flow;
		const { xml, rev } = look;
		switch (code) {
			case 11:
				flow.text('\n', xml, rev);
				break;
			case 12:
				flow.run('<w:br w:type="page"/>', xml, rev);
				break;
			case 14:
				flow.run('<w:br w:type="column"/>', xml, rev);
				break;
			case 19:
				flow.field('begin', xml, rev);
				break;
			case 20:
				flow.field('separate', xml, rev);
				break;
			case 21:
				flow.field('end', xml, rev);
				break;
			case 1:
				if (look.dataOffset === undefined) {
					break;
				}
				if (look.isForm) {
					flow.form(this.form(look.dataOffset));
				} else {
					const pictureXml = this.drawings.inLine(story, look.dataOffset);
					if (pictureXml) {
						flow.run(pictureXml, xml, rev);
					}
				}
				break;
			case 2:
			case 5: {
				const noteXml = story.own ?? (story.base === 0 ? this.marks.references.get(position) : undefined);
				if (noteXml) {
					flow.run(noteXml, xml, rev);
				}
				break;
			}
			case 8: {
				const drawingXml = this.drawings.anchored(story, position);
				if (drawingXml) {
					flow.run(drawingXml, xml, rev);
				}
				break;
			}
		}
	}
	private form(start: number): string {
		const { data } = this.file;
		return readForm(slice(data, start, u32(data, start)));
	}
}
/** A field of a form, from its piece of the data stream. */
function readForm(bytes: Buffer): string {
	const headerSize = u16(bytes, 4);
	const flags = u16(bytes, headerSize + 4);
	const kind = flags & 3;
	const chosen = (flags >> 2) & 31;
	let offset = headerSize + 10;
	const nextText = (): string => {
		const length = u16(bytes, offset) * 2;
		const text = slice(bytes, offset + 2, length).toString('utf16le');
		offset += 4 + length;
		return text;
	};
	const name = nextText();
	let value = '';
	let defaultValue = 0;
	if (kind === 0) {
		value = nextText();
	} else {
		defaultValue = u16(bytes, offset);
		offset += 2;
	}
	nextText();
	const help = nextText();
	nextText();
	nextText();
	nextText();
	const items: string[] = [];
	if (kind === 2 && u16(bytes, offset) === 0xffff) {
		const count = Math.min(25, u16(bytes, offset + 2));
		offset += 6;
		for (let index = 0; index < count; index++) {
			const length = u16(bytes, offset) * 2;
			items.push(slice(bytes, offset + 2, length).toString('utf16le'));
			offset += 2 + length;
		}
	}
	return formField({
		kind: kind === 1 ? 'check' : kind === 2 ? 'list' : 'text',
		name,
		help,
		value,
		on: (chosen === 25 ? defaultValue : chosen) === 1,
		items,
		pick: chosen === 25 ? defaultValue : chosen,
	});
}
