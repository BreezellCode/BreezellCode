import { DOMOutputSpec, Mark, Node, Schema } from 'prosemirror-model';

/** How the page draws; the worker has the same document without it. */
export interface Draw {
	para(n: Node): DOMOutputSpec;
	run(rpr: string): string;
	hold(m: Mark): DOMOutputSpec;
	bit(n: Node): DOMOutputSpec;
	pic(n: Node): DOMOutputSpec;
	table(n: Node): DOMOutputSpec;
	row(n: Node): DOMOutputSpec;
	cell(n: Node): DOMOutputSpec;
}
/**
 * A Word document as the editor holds it. `src` says which piece of the file a node came from: as long
 * as the node is what it was, that piece is written back as it is. What the plugin does not know stays
 * in the nodes as its own XML: properties (`ppr`, `rpr`, ...), things in a line (`bit`), ranges around
 * text (`hold`: links, content controls, tracked insertions and deletions), places without a size (`point`:
 * bookmarks, comment ranges, the ends of fields) and whole blocks (`other`).
 *
 * The last child is always the `store`: what a document has besides its text, so that every change of it is
 * a step like any other. It holds the headers, footers, notes and comments (`part`), the paper of the last
 * section, and the styles, lists and settings that were made or changed here.
 */
export function makeSchema(draw?: Draw) {
	return new Schema({
		nodes: {
			doc: { content: 'block+ store' },
			store: {
				content: 'part*',
				atom: true,
				selectable: false,
				isolating: true,
				attrs: { sect: { default: '' }, styles: { default: {} }, lists: { default: {} }, set: { default: {} } },
				toDOM: () => ['div', { hidden: 'hidden' }],
			},
			part: {
				content: 'block+',
				isolating: true,
				attrs: { src: { default: -1 }, kind: { default: '' }, id: { default: '' }, info: { default: {} } },
				toDOM: () => ['div', { class: 'part' }, 0],
			},
			para: {
				group: 'block',
				content: 'inline*',
				attrs: { src: { default: -1 }, ppr: { default: '' } },
				toDOM: draw && (node => draw.para(node)),
			},
			wrap: {
				group: 'block',
				content: 'block+',
				attrs: { src: { default: -1 }, open: { default: '' }, close: { default: '' } },
				toDOM: () => ['div', { class: 'wrap' }, 0],
			},
			other: {
				group: 'block',
				atom: true,
				attrs: { src: { default: -1 }, xml: { default: '' }, text: { default: '' } },
				toDOM: node => ['div', { class: 'other' }, node.attrs.text as string],
			},
			table: {
				group: 'block',
				content: 'row+',
				tableRole: 'table',
				isolating: true,
				attrs: {
					src: { default: -1 },
					tblpr: { default: '' },
					grid: { default: '' },
					tail: { default: '' },
					odd: { default: false },
				},
				toDOM: draw && (node => draw.table(node)),
			},
			row: {
				content: 'cell*',
				tableRole: 'row',
				attrs: { src: { default: -1 }, trpr: { default: '' }, pre: { default: '' }, post: { default: '' }, end: { default: '' } },
				toDOM: draw && (node => draw.row(node)),
			},
			cell: {
				content: 'block+',
				tableRole: 'cell',
				isolating: true,
				attrs: {
					src: { default: -1 },
					tcpr: { default: '' },
					colspan: { default: 1 },
					rowspan: { default: 1 },
					colwidth: { default: null },
					below: { default: [] },
					pre: { default: '' },
					post: { default: '' },
				},
				toDOM: draw && (node => draw.cell(node)),
			},
			text: { group: 'inline' },
			br: {
				group: 'inline',
				inline: true,
				selectable: false,
				attrs: { xml: { default: '<w:br/>' } },
				toDOM: () => ['br'],
				leafText: () => '\n',
			},
			pic: {
				group: 'inline',
				inline: true,
				atom: true,
				draggable: true,
				attrs: {
					xml: { default: '' },
					part: { default: '' },
					media: { default: '' },
					w: { default: 100 },
					h: { default: 100 },
					alt: { default: '' },
				},
				toDOM: draw && (node => draw.pic(node)),
			},
			bit: {
				group: 'inline',
				inline: true,
				atom: true,
				attrs: {
					xml: { default: '' },
					whole: { default: false },
					kind: { default: '' },
					text: { default: '' },
					title: { default: '' },
				},
				toDOM: draw && (node => draw.bit(node)),
				leafText: node => node.attrs.text as string,
			},
			point: {
				group: 'inline',
				inline: true,
				atom: true,
				selectable: false,
				attrs: { xml: { default: '' }, whole: { default: true } },
				toDOM: node => {
					const xml = node.attrs.xml as string;
					const checked = xml.includes('<w:checkBox')
						? (/<w:checked(?:\s+w:val="(\w+)")?\s*\/?>/.exec(xml) ?? /<w:default\s+w:val="(\w+)"/.exec(xml) ?? ['', '0'])
						: undefined;
					return [
						'span',
						{
							class: 'point',
							...(checked ? { 'data-check': /^(0|false|off)$/.test(checked[1] ?? '1') ? '\u2610' : '\u2612' } : {}),
						},
					];
				},
			},
		},
		marks: {
			hold: {
				attrs: { id: { default: 0 }, open: { default: '' }, close: { default: '' }, kind: { default: '' }, href: { default: '' } },
				excludes: '',
				inclusive: false,
				toDOM: draw && (mark => draw.hold(mark)),
			},
			run: { attrs: { rpr: { default: '' } }, toDOM: draw && (mark => ['span', { style: draw.run(mark.attrs.rpr as string) }, 0]) },
		},
	});
}
/** What a part is of: `id` is the relation of a header or footer (one made here has a name of its own until it is saved), the number of a note or comment. */
export type PartKind = 'header' | 'footer' | 'footnote' | 'endnote' | 'comment';
/** Who wrote a comment and when; `up` is the comment it answers. */
export interface Said {
	by?: string;
	initials?: string;
	at?: string;
	up?: string;
	done?: boolean;
}
export const storeOf = (doc: Node): Node => doc.lastChild!;
/** Where the text ends and the store begins. */
export const bodyEnd = (doc: Node): number => doc.content.size - (doc.lastChild?.type.name === 'store' ? doc.lastChild.nodeSize : 0);
/** The parts of the store, each with its place. */
export function partsOf(doc: Node): { node: Node; pos: number; kind: PartKind; id: string }[] {
	const parts: { node: Node; pos: number; kind: PartKind; id: string }[] = [];
	const start = bodyEnd(doc) + 1;
	if (doc.lastChild?.type.name === 'store') {
		doc.lastChild.forEach((node, offset) =>
			parts.push({ node, pos: start + offset, kind: node.attrs.kind as PartKind, id: node.attrs.id as string }),
		);
	}
	return parts;
}
/** Every paragraph with its place, in reading order; the agent counts them from 1. */
export function paragraphs(doc: Node): { node: Node; pos: number }[] {
	const found: { node: Node; pos: number }[] = [];
	doc.descendants((node, pos) => {
		if (node.type.name === 'para') {
			found.push({ node, pos });
			return false;
		}
		return !node.isAtom;
	});
	return found;
}
