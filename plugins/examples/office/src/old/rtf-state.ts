import type { Flow } from './docx-flow';
import type { NoteKind, Level } from './docx-out';
import type { XmlAttributes, Props } from './docx-props';
import type { Cell } from './docx-table';

/** A font; the document takes over its family, its character set and whether its letters are equally wide. */
export interface Font {
	name: string;
	family?: string;
	charset?: number;
	fixed?: boolean;
	codePage?: number;
	isSymbols?: boolean;
	isAsian?: boolean;
}
/** How letters look: fonts by their number in the file's table, all else as Word has it. `script`: for which letters the next font counts (0 any, 1 Latin, 2 other Western, 3 East Asian). */
export interface LetterState {
	props: Props;
	font?: number;
	latin?: number;
	high?: number;
	asia?: number;
	complex?: number;
	script: number;
	isRightToLeft: boolean;
	style: number;
	shade: XmlAttributes;
	revision: { ins?: boolean; del?: boolean; who: number; when: number; gone: number; at: number };
}
/** How a paragraph lies: lengths by their words in the file. */
export interface ParagraphState {
	lengths: Record<string, number>;
	props: Props;
	style: number;
	list: number;
	level: number;
	depth: number;
	inTable: boolean;
	frame: XmlAttributes;
	tab: XmlAttributes;
	shade: XmlAttributes;
	oldList?: { key: string; level: Level };
}
export interface Picture {
	hex: string[];
	bytes?: Buffer;
	numbers: Record<string, number>;
	kind: string;
	texts: Record<string, string>;
}
export interface Shape {
	numbers: Record<string, number>;
	settings: Record<string, string>;
	picture?: string;
	text?: Flow;
	children?: Shape[];
}
export interface GroupState {
	letters: LetterState;
	paragraph: ParagraphState;
	flow: Flow;
	/** How many signs stand behind a Unicode one for older programs. */ fallbackLength: number;
	/** Nothing in here counts. */ isIgnored?: boolean;
	/** Text goes here instead of into the document. */ onText?: (text: string) => void;
	picture?: Picture;
	shape?: Shape;
	level?: Level;
	/** What an old list puts before and behind its number. */ sides?: { before: string; after: string };
	note?: NoteKind;
	inTextBox?: boolean;
	/** What the group is a list of: the groups in it are its members. */ listOf?: 'styles' | 'fonts' | 'nested';
	onEnd?: (up: GroupState) => void;
}
export type StyleType = 'paragraph' | 'character' | 'table';
export interface StyleEntry {
	number: number;
	type: StyleType;
	id: string;
	name: string;
	based?: number;
	next?: number;
	link?: number;
	isHidden?: boolean;
	isQuick?: boolean;
	words: [string, number | undefined][];
	letters: LetterState;
	paragraph: ParagraphState;
	paragraphProps: Props;
	runProps: Props;
	tableProps?: Props;
}
export interface RowState {
	left: number;
	gap: number;
	cells: Cell[];
	nextCell: Cell;
	tableProps: Props;
	rowProps: Props;
	shade: XmlAttributes;
	lookBits: number;
}
export interface SectionState {
	numbers: Record<string, number>;
	props: Props;
	columns: number[][];
	headRefs: Record<string, string>;
	borders: Props;
}
export interface ListOverride {
	list: number;
	number: number;
	levels: { level: number; start?: number; as?: Level }[];
}

export const newLetters = (size?: number): LetterState => ({
	props: size ? { sz: { val: size } } : {},
	script: 0,
	isRightToLeft: false,
	style: 0,
	shade: {},
	revision: { who: 0, when: 0, gone: 0, at: 0 },
});
export const newParagraph = (): ParagraphState => ({
	lengths: {},
	props: {},
	style: 0,
	list: 0,
	level: 0,
	depth: 0,
	inTable: false,
	frame: {},
	tab: {},
	shade: {},
});
export const newRow = (): RowState => ({
	left: 0,
	gap: 0,
	cells: [],
	nextCell: { right: 0, props: {} },
	tableProps: {},
	rowProps: {},
	shade: {},
	lookBits: 0,
});
export const newSection = (): SectionState => ({ numbers: {}, props: {}, columns: [], headRefs: {}, borders: {} });
/** Both once more, so that a group can change them for itself. */
export const copied = (letters: LetterState, paragraph: ParagraphState): Pick<GroupState, 'letters' | 'paragraph'> => ({
	letters: { ...letters, props: { ...letters.props }, shade: { ...letters.shade }, revision: { ...letters.revision } },
	paragraph: {
		...paragraph,
		lengths: { ...paragraph.lengths },
		props: { ...paragraph.props },
		frame: { ...paragraph.frame },
		shade: { ...paragraph.shade },
	},
});
