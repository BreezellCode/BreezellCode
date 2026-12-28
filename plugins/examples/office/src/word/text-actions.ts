import { Fragment, Mark, Node, ResolvedPos } from 'prosemirror-model';
import type { Transaction } from 'prosemirror-state';
import { addColumn, addRow, removeColumn, removeRow, TableMap } from 'prosemirror-tables';
import { Problem } from '../core/problem';
import { refuse } from '../core/refuse';
import { findIn, LetterChange, ParagraphChange, changeParagraph, putText, setLetters, setList, setParas } from './edit';
import { Action, colorOf, Edit, EditContext, noSuchCell } from './edit-context';
import { fromMarkdown, inlineOf } from './markdown';
import { bodyEnd, storeOf } from './schema';

/** What the agent can do with the text itself: its words, paragraphs, looks and tables. */
export const TEXT_ACTIONS: Record<string, Action> = {
	replace_text: replaceText,
	set_text: setText,
	insert,
	replace,
	delete: deleteParagraphs,
	format,
	insert_row: (context, edit) => insertLine(context, edit, false),
	delete_row: (context, edit) => deleteLine(context, edit, false),
	insert_column: (context, edit) => insertLine(context, edit, true),
	delete_column: (context, edit) => deleteLine(context, edit, true),
	delete_table: deleteTable,
};

function replaceText(context: EditContext, edit: Edit): void {
	const hits = findHits(context, edit, String(edit.find ?? ''), context.spanOf(edit));
	for (const hit of (edit.all === false ? hits.slice(0, 1) : hits).reverse()) {
		putText(context.tr, hit.from, hit.to, String(edit.with ?? ''));
	}
}
function findHits(context: EditContext, edit: Edit, find: string, range?: { from: number; to: number }) {
	const hits = findIn(context.tr.doc, find, edit.match_case !== false, 20000, range);
	if (!hits.length) {
		throw new Problem('notFound', find);
	}
	return hits;
}

/** Another text for a paragraph; it looks as the old one began, and notes and pictures stay behind it. */
function setText(context: EditContext, edit: Edit): void {
	const { node, pos } = context.paragraphAt(edit.paragraph, 'paragraph');
	const text = inlineOf(String(edit.text ?? ''), context.schema);
	if (!node.content.size) {
		context.tr.insert(pos + 1, text);
		return;
	}
	let oldText: Node | undefined;
	const kept: Node[] = [];
	node.forEach(child => {
		if (child.isText) {
			oldText ??= child;
		}
		if (child.type.name === 'point' || child.type.name === 'pic' || /^(comment|footnote|endnote)$/.test(child.attrs.kind as string)) {
			kept.push(child);
		}
	});
	const marks = oldText?.marks.filter(mark => mark.type.name === 'run') ?? [];
	context.tr.replaceWith(
		pos + 1,
		pos + node.nodeSize - 1,
		Fragment.fromArray([...text.map(child => child.mark(withDefaults(child.marks, marks))), ...kept]),
	);
}
const withDefaults = (marks: readonly Mark[], defaults: readonly Mark[]): readonly Mark[] =>
	defaults.reduce((set, mark) => (marks.some(other => other.type === mark.type) ? set : mark.addToSet(set)), marks);

const nodesFrom = ({ tr, schema, looks, paper, takenLists }: EditContext, markdown: unknown): Node[] =>
	fromMarkdown(String(markdown ?? ''), schema, looks, paper, tr.doc, takenLists);
function insert(context: EditContext, edit: Edit): void {
	const { tr, doc } = context;
	const nodes = nodesFrom(context, edit.markdown ?? edit.text);
	if (!nodes.length) {
		refuse('insert has no markdown');
	}
	if (isBlank(doc) && isBlank(tr.doc)) {
		tr.replaceWith(0, bodyEnd(tr.doc), nodes);
	} else {
		tr.insert(context.placeAfter(edit), nodes);
	}
}
const isBlank = (doc: Node): boolean => doc.childCount === 2 && doc.firstChild!.type.name === 'para' && !doc.firstChild!.content.size;
function replace(context: EditContext, edit: Edit): void {
	const { tr } = context;
	const { from, to } = context.spanOf(edit) ?? refuse('from is missing');
	const nodes = nodesFrom(context, edit.markdown);
	const { parent, first, end } = siblingsBetween(tr.doc.resolve(from), tr.doc.resolve(to));
	const isAll = parent.childCount - (parent === tr.doc ? 1 : 0) <= end - first;
	tr.replaceWith(from, to, nodes.length || !isAll ? nodes : [context.schema.nodes.para.create()]);
}
function deleteParagraphs(context: EditContext, edit: Edit): void {
	const { tr } = context;
	const { from, to } = context.spanOf(edit) ?? refuse('from is missing');
	const $to = tr.doc.resolve(to);
	const { parent, first, end } = siblingsBetween(tr.doc.resolve(from), $to);
	if (first === 0 && (end === parent.childCount || $to.nodeAfter === storeOf(tr.doc))) {
		tr.replaceWith(from, to, context.schema.nodes.para.create());
	} else {
		tr.delete(from, to);
	}
}
function siblingsBetween($from: ResolvedPos, $to: ResolvedPos): { parent: Node; first: number; end: number } {
	if ($from.parent !== $to.parent) {
		refuse('the paragraphs are not all in one place: a table cell begins or ends between them');
	}
	return { parent: $from.parent, first: $from.index(), end: $to.index() };
}

function format(context: EditContext, edit: Edit): void {
	const range = context.spanOf(edit) ?? { from: 0, to: bodyEnd(context.tr.doc) };
	formatLetters(context, edit, range);
	formatParagraphs(context, edit, range);
	if (edit.list !== undefined) {
		requireSpan(context, edit);
		setList(
			context.tr,
			range.from + 1,
			range.to - 1,
			context.looks,
			edit.list === 'none' || !edit.list ? null : edit.list === 'number' ? 'number' : 'bullet',
			edit.level === undefined ? undefined : Number(edit.level) - 1,
		);
	}
}
const requireSpan = (context: EditContext, edit: Edit): void => {
	if (!context.spanOf(edit)) {
		refuse('say which paragraphs');
	}
};
function formatLetters(context: EditContext, edit: Edit, range: { from: number; to: number }): void {
	const { tr, looks } = context;
	const letters: LetterChange = {
		bold: edit.bold as boolean | undefined,
		italic: edit.italic as boolean | undefined,
		under: edit.underline as boolean | undefined,
		strike: edit.strike as boolean | undefined,
		color: colorOf(edit.color),
		back: colorOf(edit.highlight),
		size: edit.size === undefined ? undefined : edit.size === null ? null : Number(edit.size) || refuse('size is not a number'),
		font: edit.font === undefined ? undefined : (edit.font as string | null),
		clear: edit.clear === true || undefined,
	};
	if (edit.find !== undefined) {
		for (const hit of findHits(context, edit, String(edit.find), range)) {
			setLetters(tr, hit.from, hit.to, looks, letters);
		}
	} else if (Object.values(letters).some(value => value !== undefined)) {
		if (edit.from === undefined && edit.paragraph === undefined) {
			refuse('say which paragraphs, or a text to find');
		}
		setLetters(tr, range.from, range.to, looks, letters);
	}
}
function formatParagraphs(context: EditContext, edit: Edit, range: { from: number; to: number }): void {
	const { looks } = context;
	const layout: ParagraphChange = {
		align: edit.align as string | undefined,
		before: edit.space_before as number | undefined,
		after: edit.space_after as number | undefined,
		line: edit.line_spacing as number | undefined,
		left: edit.indent as number | undefined,
		first: edit.first_line as number | undefined,
	};
	if (edit.style !== undefined) {
		layout.style =
			looks.named(String(edit.style))?.id ??
			refuse(
				`no paragraph style named ${edit.style}; there are: ${Object.values(looks.styles)
					.filter(style => style.type === 'paragraph')
					.map(style => style.name)
					.slice(0, 60)
					.join(', ')}`,
			);
	}
	if (layout.align && !/^(left|center|right|justify)$/.test(layout.align)) {
		refuse('align is left, center, right or justify');
	}
	if (Object.values(layout).some(value => value !== undefined)) {
		requireSpan(context, edit);
		setParas(context.tr, range.from, range.to, ppr => changeParagraph(ppr, layout, looks));
	}
}

/** A new row or column before the one with this index, or at the end, with a text for each cell. */
function insertLine(context: EditContext, edit: Edit, isCol: boolean): void {
	const target = context.tableOf(edit);
	const count = lineCount(target.map, isCol);
	const given = Number(isCol ? edit.column : edit.row);
	const index = Number.isFinite(given) ? given : count;
	if (!(index >= 0 && index <= count)) {
		noSuchCell(target.map);
	}
	(isCol ? addColumn : addRow)(context.tr as Transaction, { ...target, ...NO_CELLS }, index);
	const values = Array.isArray(edit.values) ? edit.values.map(String) : [];
	const { tableStart, map } = context.tableOf(edit);
	const cells = Array.from(
		{ length: lineCount(map, !isCol) },
		(_, other) => tableStart + map.map[isCol ? other * map.width + index : index * map.width + other],
	);
	for (let cell = Math.min(values.length, cells.length) - 1; cell >= 0; cell--) {
		if (values[cell]) {
			context.tr.insert(cells[cell] + 2, inlineOf(values[cell], context.schema));
		}
	}
}
function deleteLine(context: EditContext, edit: Edit, isCol: boolean): void {
	const target = context.tableOf(edit);
	const count = lineCount(target.map, isCol);
	const index = Number(isCol ? edit.column : edit.row) - 1;
	if (!(index >= 0 && index <= count - 1)) {
		noSuchCell(target.map);
	}
	if (count === 1) {
		refuse('this is the last one; delete the table instead');
	}
	(isCol ? removeColumn : removeRow)(context.tr as Transaction, { ...target, ...NO_CELLS }, index);
}
const NO_CELLS = { left: 0, right: 0, top: 0, bottom: 0 };
const lineCount = (map: TableMap, isCol: boolean): number => (isCol ? map.width : map.height);
function deleteTable(context: EditContext, edit: Edit): void {
	const { tr } = context;
	const target = context.tableOf(edit);
	tr.delete(target.tableStart - 1, target.tableStart - 1 + target.table.nodeSize);
	if (tr.doc.childCount < 2) {
		tr.insert(0, context.schema.nodes.para.create());
	}
}
