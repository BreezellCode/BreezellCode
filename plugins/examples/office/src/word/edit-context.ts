import type { Node, Schema } from 'prosemirror-model';
import { TableMap } from 'prosemirror-tables';
import { Transform } from 'prosemirror-transform';
import { refuse } from '../core/refuse';
import type { Media } from './docx';
import type { Looks } from './looks';
import { bodyEnd, paragraphs } from './schema';
import type { Paper } from './section';
import type { By } from './track';

export type Edit = Record<string, unknown>;
/** Does one edit of the agent. */
export type Action = (context: EditContext, edit: Edit) => void;
interface TableTarget {
	tableStart: number;
	table: Node;
	map: TableMap;
}

export const colorOf = (value: unknown): string | null | undefined =>
	value === undefined
		? undefined
		: value === null || value === 'none' || value === 'auto'
			? null
			: /^#?[0-9a-f]{6}$/i.test(String(value))
				? `#${String(value).replace('#', '').toLowerCase()}`
				: refuse(`${value} is not a colour such as #c00000`);
export const noSuchCell = (map: TableMap): never => refuse(`the table has ${map.height} rows and ${map.width} columns`);

/** What the actions of one call work with. Numbers of paragraphs and tables are those of the document before the call, led to where they are now. */
export class EditContext {
	/** The document with all edits so far. */ readonly result: Transform;
	/** What the edit at hand writes to: that one, or a change of its own that is recorded in it afterwards. */ tr: Transform;
	/** Pictures that the edits bring. */ readonly media: Media = {};
	/** Numbers of lists that the edits have made. */ readonly takenLists: number[] = [];
	private readonly paragraphsBefore: { node: Node; pos: number }[];
	private readonly tablePositions: number[] = [];

	constructor(
		/** The document before the call. */ readonly doc: Node,
		readonly looks: Looks,
		readonly paper: Paper,
		readonly by: By,
	) {
		this.result = this.tr = new Transform(doc);
		this.paragraphsBefore = paragraphs(doc);
		doc.descendants((node, pos) => {
			if (node.type.name === 'table') {
				this.tablePositions.push(pos);
			}
			return !node.isTextblock;
		});
	}

	get schema(): Schema {
		return this.doc.type.schema;
	}
	currentPos(pos: number, assoc = 1): number {
		const mapped = this.result.mapping.map(pos, assoc);
		return this.tr === this.result ? mapped : this.tr.mapping.map(mapped, assoc);
	}
	paragraphAt(value: unknown, name: string): { node: Node; pos: number } {
		const { tr, result, paragraphsBefore } = this;
		const number = Number(value);
		const paragraph = paragraphsBefore[number - 1];
		if (!paragraph) {
			return refuse(`${name} ${value}: the document has paragraphs 1 to ${paragraphsBefore.length}`);
		}
		/* what was put in at its beginning is in it */ const inResult = result.mapping.mapResult(paragraph.pos + 1, -1);
		const current = tr === result ? inResult : tr.mapping.mapResult(inResult.pos, -1);
		if (inResult.deletedAcross || current.deletedAcross) {
			return refuse(`paragraph ${number} is gone by an edit before this one`);
		}
		return { pos: current.pos - 1, node: tr.doc.nodeAt(current.pos - 1)! };
	}
	spanOf(edit: Edit): { from: number; to: number } | undefined {
		const first = edit.from ?? edit.paragraph;
		const last = edit.to ?? first;
		if (first === undefined) {
			return undefined;
		}
		const start = this.paragraphAt(first, 'paragraph');
		const end = this.paragraphAt(last, 'paragraph');
		if (end.pos < start.pos) {
			return refuse('to comes before from');
		}
		return { from: start.pos, to: end.pos + end.node.nodeSize };
	}
	/** The place after a paragraph, outside of nothing it is in: a new paragraph in a cell stays in the cell. */
	placeAfter(edit: Edit): number {
		if (edit.after === undefined && edit.before === undefined) {
			return bodyEnd(this.tr.doc);
		}
		if (edit.after === 0) {
			return 0;
		}
		if (edit.before !== undefined) {
			return this.paragraphAt(edit.before, 'paragraph').pos;
		}
		const paragraph = this.paragraphAt(edit.after, 'paragraph');
		return paragraph.pos + paragraph.node.nodeSize;
	}
	tableOf(edit: Edit): TableTarget {
		const number = Number(edit.table ?? 1);
		const pos = this.tablePositions[number - 1];
		if (pos === undefined) {
			return refuse(`table ${number}: the document has ${this.tablePositions.length} tables`);
		}
		const current = this.currentPos(pos);
		const node = this.tr.doc.nodeAt(current);
		if (node?.type.name !== 'table') {
			return refuse(`table ${number} is gone`);
		}
		if (node.attrs.odd) {
			return refuse('this table has uneven rows; its rows and columns can only be changed in Word');
		}
		return { tableStart: current + 1, table: node, map: TableMap.get(node) };
	}
}
