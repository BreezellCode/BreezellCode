import type { Node } from 'prosemirror-model';
import type { Looks, ParaLook } from '../word/looks';
import { placeOf } from '../word/picture';

/** What a paragraph or table says about breaks, whatever its size is. */
export interface Traits {
	/** The look of a paragraph; a table has none. */ look?: ParaLook;
	/** The end of a section. */ endsSection: boolean;
	/** What begins after it. */ breakAfter?: 'page' | 'column';
	/** A page or column begins inside of it. */ hasBreak: boolean;
	footnotes?: string[];
	endnotes?: string[];
	/** Something stands beside its text. */ hasFloats: boolean;
	/** All its lines are equally high. */ hasEvenLines: boolean;
	/** Paragraphs in it with tabs to set, from its beginning. */ tabs: number[];
	/** Rows at the top that every page shows again. */ headRows: number;
}
/** A box around blocks, and which child of the one around it that is. */
interface Wrapper {
	up?: Wrapper;
	index: number;
}
/** A paragraph or table of the text, wherever it stands in boxes. */
export interface Leaf {
	node: Node;
	pos: number;
	parent: Node;
	box: Wrapper;
	/** Which child of its box it is. */ index: number;
	/** The number of its section. */ section: number;
	traits: Traits;
}

/** Reads the document as one row of blocks. What a block says is read once. */
export class BlockReader {
	private traits = new WeakMap<Node, Traits>();
	constructor(private readonly host: { looks: Looks }) {}
	/** The styles are other ones. */
	forget(): void {
		this.traits = new WeakMap();
	}
	leavesOf(doc: Node): Leaf[] {
		const leaves: Leaf[] = [];
		let section = 0;
		const visit = (parent: Node, start: number, wrapper: Wrapper) => {
			let pos = start;
			for (let index = 0; index < parent.childCount; index++) {
				const node = parent.child(index);
				const nodeStart = pos;
				pos += node.nodeSize;
				const kind = node.type.name;
				if (kind === 'store') {
					break;
				}
				if (kind === 'wrap') {
					visit(node, nodeStart + 1, { up: wrapper, index: index });
					continue;
				}
				const traits = this.traitsOf(node);
				leaves.push({
					node,
					pos: nodeStart,
					parent,
					box: wrapper,
					index: index,
					section: section,
					traits: traits,
				});
				if (traits.endsSection) {
					section++;
				}
			}
		};
		visit(doc, 0, { index: 0 });
		return leaves;
	}
	private traitsOf(node: Node): Traits {
		let traits = this.traits.get(node);
		if (!traits) {
			traits = {
				endsSection: false,
				hasBreak: false,
				hasFloats: false,
				hasEvenLines: true,
				tabs: [],
				headRows: 0,
			};
			if (node.type.name === 'para') {
				readPara(node, traits, this.host.looks);
			} else if (node.type.name === 'table') {
				readTable(node, traits, this.host.looks);
			}
			this.traits.set(node, traits);
		}
		return traits;
	}
}
const beginsNext = (node: Node | undefined): boolean => node?.attrs.kind === 'page' || node?.attrs.kind === 'column';
function readPara(para: Node, traits: Traits, looks: Looks): void {
	traits.look = looks.para(para.attrs.ppr as string);
	traits.endsSection = (para.attrs.ppr as string).includes('<w:sectPr');
	noteTabs(para, 0, traits, looks);
	let lastChild: Node | undefined;
	para.forEach(child => {
		const kind = child.attrs.kind as string;
		if (child.type.name === 'point') {
			return;
		}
		if (beginsNext(lastChild)) {
			traits.hasBreak = true;
		}
		lastChild = child;
		if (child.type.name === 'pic' || kind === 'shape' || kind === 'chart') {
			if (placeOf(child.attrs.xml as string).wrap === 'line') {
				traits.hasEvenLines = false;
			} else {
				traits.hasFloats = true;
			}
		} else if (child.type.name === 'bit') {
			if (kind === 'math' || kind === 'ruby') {
				traits.hasEvenLines = false;
			}
			noteReference(child, traits);
		}
		const runMark = child.marks.find(mark => mark.type.name === 'run');
		if (runMark) {
			const look = looks.run(runMark.attrs.rpr as string);
			if (look.size || look.font || look.asia || look.raise || look.rise) {
				traits.hasEvenLines = false;
			}
		}
	});
	if (beginsNext(lastChild)) {
		traits.breakAfter = lastChild!.attrs.kind as 'page' | 'column';
	}
}
function readTable(table: Node, traits: Traits, looks: Looks): void {
	let isTop = true;
	table.forEach(row => {
		if (isTop && /<w:tblHeader(?!\s+w:val="(?:0|false|off)")/.test(row.attrs.trpr as string)) {
			traits.headRows++;
		} else {
			isTop = false;
		}
	});
	if (traits.headRows === table.childCount) {
		traits.headRows = 0;
	}
	table.descendants((child, pos) => {
		if (child.type.name === 'para') {
			noteTabs(child, pos + 1, traits, looks);
		} else if (child.type.name === 'bit') {
			noteReference(child, traits);
		}
		return true;
	});
}
/** Only tabs that go to a place of their own are set; the others are as wide as the browser makes them. */
function noteTabs(para: Node, place: number, traits: Traits, looks: Looks): void {
	const look = looks.para(para.attrs.ppr as string);
	if (para.textContent.includes('\t') && (look.tabs?.length || look.left || look.first)) {
		traits.tabs.push(place);
	}
}
function noteReference(reference: Node, traits: Traits): void {
	if (reference.attrs.kind === 'footnote') {
		(traits.footnotes ??= []).push(reference.attrs.title as string);
	} else if (reference.attrs.kind === 'endnote') {
		(traits.endnotes ??= []).push(reference.attrs.title as string);
	}
}
