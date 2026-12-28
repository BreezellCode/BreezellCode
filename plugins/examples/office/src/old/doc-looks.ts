import { Change, forEachChange, i32, NO_BYTES, slice, u16, u32 } from './doc-bytes';
import { DocFile } from './doc-file';
import { changeLetters } from './doc-letters';
import { changeParagraph } from './doc-paragraphs';
import { Styles } from './doc-styles';
import type { Revision } from './docx-flow';
import { XmlAttributes, propsXml, Props } from './docx-props';
import { dateOf } from './word-names';

/** A run's formatting: its properties, and what it says about the special signs in it. */
export interface LetterLook {
	props: Props;
	xml: string;
	/** Where in the data stream the picture or the form field is that a sign stands for. */ dataOffset?: number;
	isForm: boolean;
	symbol?: { font: string; code: number };
	/** Its font, when that has little pictures for letters. */ pictureFont?: string;
	rev?: Revision;
}
/** A paragraph's formatting. `row` holds the changes to its table when it is the end of a row. */
export interface ParagraphLook {
	style: number;
	props: Props;
	xml: string;
	/** In how many tables it is. */ depth: number;
	endsCell: boolean;
	endsRow: boolean;
	row: Change[];
}
/** Who changed something, by number, and when. */
type Mark = [author: number, moment: number];

/** The formatting of letters and paragraphs. The same changes come again and again: each list of them is read once. */
export class Looks {
	private readonly letterLooks = new Map<string, LetterLook>();
	private readonly paragraphLooks = new Map<string, ParagraphLook>();
	private readonly authors: string[];

	constructor(
		private readonly file: DocFile,
		private readonly styles: Styles,
	) {
		this.authors = file.names(51);
	}
	/** The letters' formatting at a place, and up to where it goes. */
	lettersAt(position: number, style: number): { look: LetterLook; end: number } {
		const piece = this.file.pieceAt(position);
		if (!piece) {
			return { look: this.letters(NO_BYTES, style, NO_BYTES), end: position + 1 };
		}
		const { changes, end } = this.file.letterChanges(piece, position);
		return { look: this.letters(changes, style, piece.changes), end };
	}
	private letters(changes: Buffer, style: number, pieceChanges: Buffer): LetterLook {
		const key = `${style} ${changes.toString('latin1')} ${pieceChanges.length ? pieceChanges.toString('latin1') : ''}`;
		const known = this.letterLooks.get(key);
		if (known) {
			return known;
		}
		const look: LetterLook = { props: {}, xml: '', isForm: false };
		let rev: Mark | undefined;
		let deletion: Mark | undefined;
		let isInserted = false;
		let isDeleted = false;
		const apply = (code: number, operand: Buffer) => {
			switch (code) {
				case 0x0800:
					isDeleted = !!operand[0];
					break;
				case 0x0801:
					isInserted = !!operand[0];
					break;
				case 0x4804:
					rev = [u16(operand, 0), rev?.[1] ?? 0];
					break;
				case 0x6805:
					rev = [rev?.[0] ?? 0, u32(operand, 0)];
					break;
				case 0x4863:
					deletion = [u16(operand, 0), deletion?.[1] ?? 0];
					break;
				case 0x6864:
					deletion = [deletion?.[0] ?? 0, u32(operand, 0)];
					break;
				case 0x6a03:
					look.dataOffset = u32(operand, 0);
					break;
				case 0x0806:
					look.isForm = !!operand[0];
					break;
				case 0x6a09:
					look.symbol = { font: this.styles.fonts[u16(operand, 0)]?.name ?? 'Symbol', code: u16(operand, 2) };
					break;
				case 0x4a30: {
					const style = this.styles.list[u16(operand, 0)];
					if (style?.type === 2 && u16(operand, 0) !== 10) {
						look.props.rStyle = { val: style.id };
					}
					break;
				}
				case 0x2a33:
					look.props = look.props.rStyle ? { rStyle: look.props.rStyle } : {};
					break;
				default:
					changeLetters(code, operand, look.props, this.styles.fonts, name => this.styles.isOn(style, name));
			}
		};
		forEachChange(changes, apply);
		forEachChange(pieceChanges, apply);
		look.xml = propsXml(look.props, 'r');
		const font = (look.props.rFonts as XmlAttributes | undefined)?.ascii;
		if (font && this.styles.fonts.some(entry => entry.pictures && entry.name === font)) {
			look.pictureFont = String(font);
		}
		if (isDeleted) {
			look.rev = this.revision(deletion ?? rev, 'del');
		} else if (isInserted) {
			look.rev = this.revision(rev, 'ins');
		}
		if (this.letterLooks.size > 50000) {
			this.letterLooks.clear();
		}
		this.letterLooks.set(key, look);
		return look;
	}
	private revision(mark: Mark | undefined, kind: Revision['kind']): Revision {
		return { kind, author: this.authors[mark?.[0] ?? -1] ?? '', date: dateOf(mark?.[1] ?? 0) };
	}
	/** The formatting of the paragraph that a place is in. */
	paragraphAt(position: number): ParagraphLook {
		const piece = this.file.pieceAt(position);
		return piece ? this.paragraph(this.file.paragraphChanges(piece, position), piece.changes) : this.paragraph(NO_BYTES, NO_BYTES);
	}
	private paragraph(changes: Buffer, pieceChanges: Buffer): ParagraphLook {
		const key = `${changes.toString('latin1')} ${pieceChanges.length ? pieceChanges.toString('latin1') : ''}`;
		const known = this.paragraphLooks.get(key);
		if (known) {
			return known;
		}
		const look: ParagraphLook = { style: u16(changes, 0), props: {}, xml: '', depth: 0, endsCell: false, endsRow: false, row: [] };
		let inTable = false;
		let givenDepth = -1;
		let nesting = 0;
		const apply = (code: number, operand: Buffer) => {
			switch (code) {
				case 0x4600:
					look.style = u16(operand, 0);
					break;
				case 0x2416:
					inTable = !!operand[0];
					break;
				case 0x2417:
				case 0x244c:
					look.endsRow = look.endsRow || !!operand[0];
					break;
				case 0x244b:
					look.endsCell = !!operand[0];
					break;
				case 0x6649:
					givenDepth = i32(operand, 0);
					break;
				case 0x664a:
					givenDepth = Math.max(0, givenDepth) + i32(operand, 0);
					break;
				case 0x6645:
				case 0x6646:
				case 0x646b: {
					const start = u32(operand, 0);
					if (nesting++ < 3) {
						forEachChange(slice(this.file.data, start + 2, u16(this.file.data, start)), apply);
					}
					nesting--;
					break;
				} // too long for its page: it lies in the data stream
				default:
					if (code >> 10 === 5 || ((code >> 10) & 7) === 5) {
						look.row.push([code, operand]);
					} else {
						changeParagraph(code, operand, look.props, this.styles.numberings);
					}
			}
		};
		forEachChange(changes.subarray(2), apply);
		forEachChange(pieceChanges, apply);
		if (!this.styles.list[look.style] || this.styles.list[look.style].type !== 1) {
			look.style = 0;
		}
		look.depth = Math.max(0, Math.min(20, givenDepth < 0 ? (inTable ? 1 : 0) : givenDepth));
		if (inTable && !look.depth) {
			look.depth = 1;
		}
		const style = this.styles.list[look.style];
		if (style && look.style) {
			look.props.pStyle = { val: style.id };
		}
		look.xml = propsXml(look.props, 'p');
		if (this.paragraphLooks.size > 50000) {
			this.paragraphLooks.clear();
		}
		this.paragraphLooks.set(key, look);
		return look;
	}
}
