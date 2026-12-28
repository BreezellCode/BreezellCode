import { escapeAttr } from '../core/escape';
import { Problem } from '../core/problem';
import { Flow, Revision } from './docx-flow';
import { DocxOut, Level } from './docx-out';
import { differenceFrom, propsXml, Props } from './docx-props';
import { EMU_PER_TWIP } from './drawing-layer';
import { Fonts, fontsOf } from './rtf-fonts';
import { GROUP_WORDS, IGNORED_GROUPS } from './rtf-groups';
import { Lists } from './rtf-lists';
import { lengthProps } from './rtf-props';
import { Scanner, ScannerTarget } from './rtf-scanner';
import { sectionXml } from './rtf-sections';
import { boxOf, croppedShares, drawnShape, pictureBytes, placeOf, wantedSize } from './rtf-shapes';
import {
	copied,
	Font,
	GroupState,
	LetterState,
	ListOverride,
	newLetters,
	newParagraph,
	newRow,
	newSection,
	Picture,
	RowState,
	Shape,
	StyleEntry,
} from './rtf-state';
import { Styles } from './rtf-styles';
import { WORDS } from './rtf-words';
import { dateOf, styleName } from './word-names';

/** Rich text as Word, WordPad, Outlook and others write it (RTF 1.9.1 and before), as docx. */
export function fromRtf(bytes: Buffer): Buffer {
	const start = bytes.subarray(0, 1024).indexOf('{\\rtf');
	if (start < 0 || /[^\s\u0000\u00ef\u00bb\u00bf]/.test(bytes.toString('latin1', 0, start))) {
		throw new Problem('damaged');
	}
	try {
		return new Rtf(bytes).convert(start);
	} catch (error) {
		throw error instanceof Problem ? error : new Problem('damaged');
	}
}

/** The text of the file while it is read. The words of the format change what is public here. */
export class Rtf implements ScannerTarget {
	readonly out = new DocxOut();
	/** What counts in the group that is open; the groups around it are in the stack. */
	state: GroupState;
	private readonly stack: GroupState[] = [];
	/** Groups inside one that does not count. */
	private ignoredDepth = 0;
	private readonly scanner: Scanner;
	filePage = 1252;
	readonly docNumbers: Record<string, number> = {};
	/** LibreOffice wrote it: a style, and a paragraph that has one, leave out what they inherit. Word says everything every time. */
	private readonly isBrief: boolean;

	// the tables at the beginning, and what is open of them
	readonly fonts: Fonts;
	openFont?: Font;
	readonly colors: string[] = [];
	openColor?: number[];
	readonly authors: string[] = [];
	readonly lists = new Lists(this.out);
	openList?: { id: number; levels: Level[] };
	openOverride?: ListOverride;
	openLevel?: { level: number; start?: number; as?: Level };
	readonly styles: Styles;
	openStyle?: StyleEntry;

	// the text
	section = newSection();
	/** The rows that are described now, by how deep their tables lie. */
	private readonly rows: RowState[] = [];
	openBorder?: { to: Props; keys: string[] };
	/** The last paragraph has just ended and nothing came since. */
	hasJustEnded = false;
	private readonly looks = new Map<string, { rpr: string; rev?: Revision; font?: Font }>();
	/** How much text there is in each font and size, when no style says what is usual. */
	private readonly usedLooks?: Map<string, number>;
	private readonly openBookmarks = new Map<string, number>();
	private readonly usedBookmarks = new Set<string>();
	private readonly openComments = new Map<string, number>();
	commentParts: Record<string, string> = {};
	/** How the sign of a note looked that was written just now; the note's text comes next. */
	noteSignXml?: string;

	constructor(
		private readonly fileBytes: Buffer,
		startLook?: Props,
	) {
		this.scanner = new Scanner(fileBytes, this);
		this.fonts = new Fonts(startLook);
		this.styles = new Styles(this.out, this.fonts, this.lists, this.docNumbers);
		this.usedLooks = startLook ? undefined : new Map();
		this.isBrief = fileBytes.subarray(0, 1 << 20).includes('{\\*\\generator LibreOffice');
		this.state = { letters: newLetters(24), paragraph: newParagraph(), flow: new Flow(this.out, this.out.body), fallbackLength: 1 };
	}
	convert(start: number): Buffer {
		this.openGroup();
		this.state.onEnd = () => this.endFlow();
		this.scanner.read(start + 1);
		this.scanner.flush();
		while (this.stack.length) {
			this.closeGroup();
		}
		const [mostUsed] = [...(this.usedLooks ?? [])].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['', 0]);
		if (mostUsed) {
			// once more, now that it is known
			return new Rtf(this.fileBytes, JSON.parse(mostUsed)).convert(start);
		}
		const flow = this.state.flow;
		const settings = this.out.settings;
		this.out.defaults = { p: { widowControl: this.styles.plainParagraph.widowControl }, r: this.fonts.startProps() };
		if (this.docNumbers.deftab !== undefined) {
			settings.defaultTabStop = `<w:defaultTabStop w:val="${Math.max(0, this.docNumbers.deftab)}"/>`;
		}
		for (const [word, setting] of [
			['margmirror', 'mirrorMargins'],
			['revisions', 'trackRevisions'],
			['hyphauto', 'autoHyphenation'],
		]) {
			if (this.docNumbers[word]) {
				settings[setting] = `<w:${setting}/>`;
			}
		}
		const lastSection = sectionXml(this.section, this.docNumbers);
		return this.out.build(
			flow.finish() + [...this.openBookmarks.values()].map(id => `<w:bookmarkEnd w:id="${id}"/>`).join('') + lastSection,
		);
	}

	// groups and words
	get isIgnoring(): boolean {
		return !!(this.ignoredDepth || this.state.isIgnored);
	}
	codePageNow(): number {
		return (this.openFont ?? this.fonts.forLetters(this.state.letters))?.codePage ?? this.filePage;
	}
	openGroup(): void {
		const state = this.state;
		if (this.ignoredDepth || state.isIgnored || this.stack.length > 300) {
			this.ignoredDepth++;
			return;
		}
		this.stack.push(state);
		this.state = {
			...state,
			...copied(state.letters, state.paragraph),
			listOf: state.listOf === 'styles' ? undefined : state.listOf,
			onEnd: undefined,
		};
		if (state.listOf === 'styles') {
			this.openStyleEntry();
		}
	}
	closeGroup(): boolean {
		if (this.ignoredDepth) {
			this.ignoredDepth--;
			return true;
		}
		const outer = this.stack.pop();
		if (!outer) {
			return false;
		}
		this.state.onEnd?.(outer);
		this.openBorder = undefined;
		this.state = outer;
		return this.stack.length > 0;
	}
	word(name: string, value: number | undefined, isFirst: boolean, isStarred: boolean): void {
		if (isFirst && Object.hasOwn(GROUP_WORDS, name)) {
			GROUP_WORDS[name](this, this.state, value);
			return;
		}
		if (
			(isFirst && (IGNORED_GROUPS.has(name) || /^m\w+Pr$/.test(name))) ||
			(isStarred && !(this.openStyle && /^(cs|ts|ds)$/.test(name)))
		) {
			this.state.isIgnored = true;
			return;
		}
		if (Object.hasOwn(WORDS, name)) {
			if (this.isBrief) {
				this.openStyle?.words.push([name, value]);
			}
			WORDS[name](this, this.state, value);
		}
	}
	/** The text of this group is kept, and `onEnd` gets it when the group ends. */
	takeText(onEnd: (text: string, outer: GroupState) => void): void {
		let text = '';
		this.state.onText = part => {
			text += part;
		};
		this.state.onEnd = outer => onEnd(text, outer);
	}
	writeText(text: string): void {
		const state = this.state;
		if (state.onText) {
			state.onText(text);
			return;
		}
		if (state.isIgnored || state.picture || (state.shape && !state.inTextBox)) {
			return;
		}
		this.hasJustEnded = false;
		const { rpr, rev, font } = this.runLook();
		if (this.usedLooks && !this.styles.all.size) {
			const key = JSON.stringify(this.fonts.usualProps(state.letters));
			this.usedLooks.set(key, (this.usedLooks.get(key) ?? 0) + text.length);
		}
		if (font?.isSymbols) {
			text.split(/([!-\u00ff\uf020-\uf0ff]+)/).forEach((part, index) =>
				index & 1 ? state.flow.symbols(part, font.name, rpr, rev) : state.flow.text(part, rpr, rev),
			);
		} else {
			state.flow.text(text, rpr, rev);
		}
	}

	// tables at the beginning
	/** Each group in the list of styles is one; its text is its name. */
	private openStyleEntry(): void {
		const entry: StyleEntry = {
			number: 0,
			type: 'paragraph',
			id: '',
			name: '',
			words: [],
			letters: newLetters(),
			paragraph: newParagraph(),
			paragraphProps: {},
			runProps: {},
		};
		this.openStyle = entry;
		this.state.letters = newLetters(24);
		this.state.paragraph = entry.paragraph;
		this.rows.length = 0;
		this.takeText(text => {
			entry.name = styleName(text.split(';')[0].split(',')[0].trim());
			entry.letters = this.state.letters;
			if (entry.type === 'table') {
				entry.tableProps = this.tableProps(this.row());
			}
			const key = `${entry.type} ${entry.number}`;
			if (!this.styles.all.has(key) && entry.number >= 0) {
				this.styles.all.set(key, entry);
			}
			this.openStyle = undefined;
		});
	}
	nameStyles(): void {
		this.styles.giveNames();
		if (this.isBrief) {
			const finished = new Set<StyleEntry>();
			for (const style of this.styles.all.values()) {
				this.inheritWords(style, finished);
			}
		}
	}
	/** What the style it is based on has, and then its own words once more. */
	private inheritWords(style: StyleEntry, finished: Set<StyleEntry>): void {
		if (finished.has(style) || style.type !== 'paragraph') {
			return;
		}
		finished.add(style);
		const baseStyle = this.styles.get(style.type, style.based);
		const { state: outerState } = this;
		if (!baseStyle) {
			return;
		}
		this.inheritWords(baseStyle, finished);
		this.openStyle = style;
		this.state = { ...outerState, ...copied(baseStyle.letters, baseStyle.paragraph) };
		for (const [word, value] of style.words) {
			WORDS[word](this, this.state, value);
		}
		style.letters = this.state.letters;
		style.paragraph = { ...this.state.paragraph, style: 0 };
		this.openStyle = undefined;
		this.state = outerState;
	}
	/** The paragraph begins to have a style. */
	applyStyle(number: number): void {
		const style = this.isBrief && !this.state.level ? this.styles.get('paragraph', number) : undefined;
		if (style) {
			Object.assign(this.state, copied(style.letters, style.paragraph));
		}
	}
	finishLevel(level: Level): Level {
		const { letters, paragraph } = this.state;
		const runProps = this.fonts.letterProps(letters, false);
		if (Object.keys(paragraph.lengths).length) {
			level.paragraphProps.ind = lengthProps(paragraph.lengths).ind;
		}
		for (const key in paragraph.props) {
			if (key.startsWith('tabs/')) {
				level.paragraphProps[key] = paragraph.props[key];
			}
		}
		level.runProps = runProps;
		if (paragraph.style) {
			level.style = this.styles.get('paragraph', paragraph.style)?.id;
		}
		if (this.fonts.all.get(letters.font ?? letters.latin ?? -1)?.isSymbols) {
			level.text = level.text.replace(/[!-\u00ff]/g, sign => String.fromCharCode(0xf000 + sign.charCodeAt(0)));
		}
		return level;
	}

	// how letters and paragraphs look
	runLook(): { rpr: string; rev?: Revision; font?: Font } {
		if (!this.styles.isWritten) {
			this.styles.write();
		}
		const letters = this.state.letters;
		const style = this.state.paragraph.style;
		const key = `${style} ${JSON.stringify(letters)}`;
		const known = this.looks.get(key);
		if (known) {
			return known;
		}
		const ownStyle = this.styles.get('character', letters.style);
		const namedStyle = ownStyle?.name === 'Default Paragraph Font' ? undefined : ownStyle;
		const baseProps = this.styles.get('paragraph', style)?.runProps ?? this.fonts.startProps();
		const runProps = differenceFrom(
			this.fonts.letterProps(letters, true),
			namedStyle
				? { ...baseProps, ...namedStyle.runProps, rFonts: fontsOf(baseProps.rFonts, namedStyle.runProps.rFonts) }
				: baseProps,
		);
		if (namedStyle) {
			runProps.rStyle = { val: namedStyle.id };
		}
		const found = { rpr: propsXml(runProps, 'r'), rev: this.revisionOf(letters), font: this.fonts.forLetters(letters) };
		if (this.looks.size > 20000) {
			this.looks.clear();
		}
		this.looks.set(key, found);
		return found;
	}
	private revisionOf(letters: LetterState): Revision | undefined {
		const { revision } = letters;
		return revision.del
			? { kind: 'del', author: this.authors[revision.gone] ?? '', date: dateOf(revision.at) }
			: revision.ins
				? { kind: 'ins', author: this.authors[revision.who] ?? '', date: dateOf(revision.when) }
				: undefined;
	}
	private paragraphXml(): string {
		const paragraph = this.state.paragraph;
		const style = this.styles.get('paragraph', paragraph.style);
		const ownProps = this.styles.beyondStyle(
			this.styles.paragraphProps(paragraph),
			style?.paragraphProps ?? this.styles.plainParagraph,
			paragraph,
		);
		if (paragraph.oldList && !this.lists.numberings.has(paragraph.list)) {
			ownProps['numPr/ilvl'] = { val: 0 };
			ownProps['numPr/numId'] = { val: this.lists.oldList(paragraph.oldList) };
		} else {
			this.lists.endOldList();
		}
		if (style?.number) {
			ownProps.pStyle = { val: style.id };
		}
		return propsXml(ownProps, 'p');
	}

	// paragraphs, rows and sections
	private get depth(): number {
		const paragraph = this.state.paragraph;
		return Math.min(10, paragraph.inTable ? Math.max(1, paragraph.depth) : paragraph.depth);
	}
	/** Ends the paragraph; `cellDepth`: and the cell with it, that lies so deep. */
	endParagraph(cellDepth = 0, sectionXml = ''): void {
		const { flow } = this.state;
		const { rpr, rev } = this.runLook();
		const depth = cellDepth || this.depth;
		flow.endParagraph(this.paragraphXml(), depth, rpr, rev, sectionXml);
		if (cellDepth) {
			flow.endCell(cellDepth);
		}
		this.hasJustEnded = true;
	}
	/** The last paragraph, when its end sign is missing. */
	private endFlow(): void {
		const { flow } = this.state;
		if (flow.isEmpty && !flow.needsParagraph) {
			return;
		}
		if (flow.isEmpty) {
			this.state.paragraph = newParagraph();
		}
		this.endParagraph();
	}
	/** The level of a table in a table. */
	get nestedDepth(): number {
		return Math.max(2, this.depth);
	}
	private get rowDepth(): number {
		return this.state.listOf === 'nested' ? this.nestedDepth : 1;
	}
	/** The row that is described now, on the level of the text. */
	row(): RowState {
		return (this.rows[this.rowDepth] ??= newRow());
	}
	startRow(): void {
		this.rows[this.rowDepth] = newRow();
	}
	private tableProps(row: RowState): Props {
		const tableProps = { ...row.tableProps };
		if (!this.openStyle) {
			for (const side of ['left', 'right']) {
				tableProps[`tblCellMar/${side}`] ??= { w: row.gap, type: 'dxa' };
			}
		}
		if (row.lookBits) {
			tableProps.tblLook = { val: row.lookBits.toString(16).toUpperCase().padStart(4, '0') };
		}
		return tableProps;
	}
	endRow(): void {
		const row = this.row();
		this.state.flow.endRow(this.rowDepth, { left: row.left, props: row.rowProps, tableProps: this.tableProps(row), cells: row.cells });
		this.hasJustEnded = true;
	}
	/** Ends the section. Its sign ends a paragraph too, unless one has just ended. */
	endSection(): void {
		const endedXml = sectionXml(this.section, this.docNumbers);
		if (this.hasJustEnded && this.state.flow.isEmpty) {
			this.state.flow.section(endedXml);
		} else {
			this.endParagraph(0, endedXml);
		}
		this.section.headRefs = {};
		this.hasJustEnded = true;
	}

	// texts of their own
	/** The text of this group goes into a flow of its own; `onEnd` gets it when the group ends. */
	writeApart(flow: Flow, onEnd: (flow: Flow, outer: GroupState) => void): void {
		const state = this.state;
		const wasFresh = this.hasJustEnded;
		state.flow = flow;
		state.paragraph = newParagraph();
		state.letters = newLetters(24);
		this.hasJustEnded = false;
		state.onEnd = outer => {
			this.endFlow();
			this.hasJustEnded = wasFresh;
			onEnd(state.flow, outer);
		};
	}
	writeHead(kind: 'header' | 'footer', type: string): void {
		if (this.state.flow !== this.stack[0]?.flow) {
			this.state.isIgnored = true;
			return;
		}
		this.writeApart(this.out.newHead(kind), flow => {
			if (type !== 'even' || this.docNumbers.facingp) {
				this.section.headRefs[`${kind} ${type}`] = this.out.addHead(kind, type, flow);
			}
		});
	}
	writeNote(): void {
		const state = this.state;
		const signLook = this.noteSignXml;
		this.noteSignXml = undefined;
		if (state.note || state.inTextBox || state.shape) {
			state.isIgnored = true;
			return;
		}
		const ownLook = this.runLook().rpr;
		this.writeApart(this.out.newNote('footnote'), (flow, outer) => {
			outer.flow.run(this.out.addNote(state.note!, flow, '', signLook === undefined), signLook ?? ownLook);
			this.hasJustEnded = false;
		});
		state.note = 'footnote';
	}
	writeComment(): void {
		const state = this.state;
		const comment = this.commentParts;
		this.commentParts = {};
		if (state.note || state.inTextBox) {
			state.isIgnored = true;
			return;
		}
		this.writeApart(this.out.newNote('comment'), (flow, outer) => {
			const date = dateOf(+(comment.date ?? 0));
			outer.flow.run(
				this.out.addNote(
					'comment',
					flow,
					` w:author="${escapeAttr(comment.author ?? '')}"${date ? ` w:date="${date}"` : ''} w:initials="${escapeAttr((comment.short ?? '').slice(0, 9))}"`,
					false,
					this.openComments.get(comment.ref ?? ''),
				),
			);
			this.openComments.delete(comment.ref ?? '');
			this.commentParts = {};
			this.hasJustEnded = false;
		});
		state.note = 'comment';
		this.commentParts = comment;
	}
	markComment(reference: string, isEnd: boolean): void {
		const key = reference.trim();
		let id = this.openComments.get(key);
		if (!isEnd && id === undefined) {
			id = this.out.keepNoteId();
			this.openComments.set(key, id);
		}
		if (id !== undefined) {
			this.state.flow.mark(`<w:commentRange${isEnd ? 'End' : 'Start'} w:id="${id}"/>`);
		}
	}
	markBookmark(name: string, isEnd: boolean): void {
		const key = name.trim().slice(0, 40);
		const id = this.openBookmarks.get(key);
		if (isEnd) {
			if (id !== undefined) {
				this.openBookmarks.delete(key);
				this.state.flow.mark(`<w:bookmarkEnd w:id="${id}"/>`);
			}
		} else if (key && !this.usedBookmarks.has(key)) {
			this.usedBookmarks.add(key);
			const newId = this.out.nextId();
			this.openBookmarks.set(key, newId);
			this.state.flow.mark(`<w:bookmarkStart w:id="${newId}" w:name="${escapeAttr(key)}"/>`);
		}
	}
	writeField(code: string, shown: string): void {
		const { flow } = this.state;
		const { rpr, rev } = this.runLook();
		this.hasJustEnded = false;
		flow.field('begin', rpr, rev);
		flow.text(` ${code} `, rpr, rev);
		flow.field('separate', rpr, rev);
		flow.text(shown, rpr, rev);
		flow.field('end', rpr, rev);
	}

	// pictures and shapes
	readPicture(): void {
		const state = this.state;
		const picture: Picture = { hex: [], numbers: {}, kind: '', texts: {} };
		const { flow, shape } = state;
		const { rpr, rev } = this.runLook();
		state.picture = picture;
		state.onText = undefined;
		state.onEnd = outer => {
			const [width, height] = wantedSize(picture);
			const name = this.out.addPicture(pictureBytes(picture, width, height));
			if (!name) {
				return;
			}
			if (shape && !state.inTextBox) {
				shape.picture = name;
				return;
			}
			if (outer.onText) {
				return;
			}
			const { numbers } = picture;
			const crop = croppedShares(picture, width, height);
			const shownSize = (length: number, axis: string, cropBefore: number, cropAfter: number) =>
				((length * Math.max(0.01, 1 - cropBefore - cropAfter) * (numbers[`picscale${axis}`] || 100)) / 100) * EMU_PER_TWIP;
			flow.run(
				this.out.imageXml(flow.part, name, shownSize(width, 'x', crop[0], crop[2]), shownSize(height, 'y', crop[1], crop[3]), {
					cut: crop.map(share => Math.round(share * 1e5)),
					alt: picture.texts.wzDescription,
				}),
				rpr,
				rev,
			);
			this.hasJustEnded = false;
		};
	}
	readShape(isGroup: boolean): void {
		const state = this.state;
		const outerShape = state.shape;
		const shape: Shape = { numbers: {}, settings: {}, children: isGroup ? [] : undefined };
		const { flow, inTextBox: isInTextBox } = state;
		if (!isInTextBox && outerShape && !outerShape.children) {
			state.isIgnored = true;
			return;
		}
		const { rpr, rev } = this.runLook();
		state.shape = shape;
		state.inTextBox = false;
		state.onEnd = () => {
			const { x, y, width, height } = boxOf(shape);
			if (isInTextBox) {
				// a text box can hold pictures in its lines, nothing else
				if (shape.picture) {
					flow.run(this.out.drawnXml(flow.part, drawnShape(shape), 0, 0, width, height), rpr, rev);
				}
			} else if (outerShape) {
				outerShape.children!.push(shape);
			} else {
				const place = placeOf(shape, this.isBrief);
				flow.run(this.out.drawnXml(flow.part, drawnShape(shape), x, y, width, height, place), rpr, rev);
				this.hasJustEnded = false;
			}
		};
	}
}
