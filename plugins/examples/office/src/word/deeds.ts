import type { Node } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { CellSelection, mergeCells, splitCell } from 'prosemirror-tables';
import { Problem } from '../core/problem';
import { refuse } from '../core/refuse';
import { PAPERS } from '../engine/papers';
import { pictureKindOf, pictureSizeOf } from '../slides/parts';
import { addComment, commentsOf, dropComment, resolveComment, writeComment } from './comments';
import { findIn, changeParagraph, textIn } from './edit';
import { Action, colorOf, Edit, EditContext, noSuchCell } from './edit-context';
import { newField, resolved, verb } from './fields';
import {
	addBookmark,
	addCaption,
	addContents,
	addNote,
	bookmarks,
	captionWords,
	contentsOf,
	dropBookmark,
	equation,
	placeName,
	recountCaptions,
	refreshContents,
} from './insert';
import { Line, Looks } from './looks';
import { inlineOf } from './markdown';
import { untyped } from './math';
import { boxText, boxWith, described, extentOf, newBox, newPicture, Place, placed, placeOf, sized } from './picture';
import { bodyEnd, partsOf, storeOf } from './schema';
import { endSection, partFor, sectionsOf, setSections, Setup, setup, Which } from './section';
import { divide, fillCells, rowHas, setBorders, setPlace, setRows, setWidths, sortRows, styledTable, Where } from './table';
import { Change, changesOf, settleChanges } from './track';

const PX_PER_POINT = 4 / 3;
const numberIn = (edit: Edit, key: string): number | undefined =>
	edit[key] === undefined || edit[key] === null
		? undefined
		: Number.isFinite(Number(edit[key]))
			? Number(edit[key])
			: refuse(`${key} is a number`);
const oneOf = <T extends string>(value: unknown, choices: readonly T[], name: string): T =>
	choices.includes(value as T) ? (value as T) : refuse(`${name} is one of ${choices.join(', ')}`);
/** Pictures, text boxes and charts of the text, in its order: their numbers here are the ones that `lines` shows. */
export const drawings = (doc: Node): { node: Node; pos: number }[] => {
	const found: { node: Node; pos: number }[] = [];
	doc.descendants((node, pos) => {
		if (node.type.name === 'pic' || /^(shape|chart)$/.test(node.attrs.kind as string)) {
			found.push({ node, pos });
		}
		return node.type.name !== 'store' && !node.isAtom;
	});
	return found;
};
/** The first place of a text, or else the whole paragraphs. */
function rangeOf(context: EditContext, edit: Edit): { from: number; to: number } {
	const span = context.spanOf(edit);
	if (edit.find !== undefined) {
		return (
			findIn(context.tr.doc, String(edit.find), edit.match_case !== false, 1, span)[0] ??
			(() => {
				throw new Problem('notFound', String(edit.find));
			})()
		);
	}
	if (!span) {
		return refuse('say which paragraph, or a text to find');
	}
	return { from: span.from + 1, to: span.to - 1 };
}
/** Where something new goes that stands between paragraphs. */
const between = (context: EditContext, edit: Edit): number => {
	if (edit.after === undefined && edit.before === undefined) {
		return refuse('say after or before which paragraph');
	}
	return context.placeAfter(edit);
};
/** Text with the numbers of pages in it. */
const withPages = (context: EditContext, text: string): Node[] =>
	text
		.split(/(\{pages?\})/)
		.filter(Boolean)
		.flatMap(piece =>
			piece === '{page}'
				? newField(context.schema, 'PAGE', '1')
				: piece === '{pages}'
					? newField(context.schema, 'NUMPAGES', '1')
					: inlineOf(piece, context.schema),
		);
const commentId = (context: EditContext, value: unknown): string => {
	const id = commentsOf(context.tr.doc)
		.flatMap(comment => [comment, ...comment.answers])
		.find(comment => comment.id === String(value))?.id;
	return id ?? refuse(`there is no comment ${String(value)}; office_read lists them`);
};
const textWidthAt = (context: EditContext, pos: number): number => {
	const sections = sectionsOf(context.tr.doc);
	const paper = (sections.find(section => section.end > pos) ?? sections[sections.length - 1]).at.paper;
	return paper.w - paper.left - paper.right;
};
/** The cells that an edit of a table names: one, a row, a column, a block, or all. */
function cellRect(table: ReturnType<EditContext['tableOf']>, edit: Edit): { left: number; right: number; top: number; bottom: number } {
	const row = numberIn(edit, 'row');
	const col = numberIn(edit, 'column');
	const lastRow = numberIn(edit, 'to_row') ?? row;
	const lastCol = numberIn(edit, 'to_column') ?? col;
	const { width, height } = table.map;
	const rect = {
		top: row === undefined ? 0 : row - 1,
		bottom: lastRow ?? height,
		left: col === undefined ? 0 : col - 1,
		right: lastCol ?? width,
	};
	return rect.top >= 0 &&
		rect.left >= 0 &&
		rect.bottom <= height &&
		rect.right <= width &&
		rect.top < rect.bottom &&
		rect.left < rect.right
		? rect
		: noSuchCell(table.map);
}
function drawingOf(context: EditContext, edit: Edit): { node: Node; pos: number } {
	const all = drawings(context.doc);
	const number = numberIn(edit, 'picture') ?? 1;
	const before =
		all[number - 1] ?? refuse(all.length ? `picture ${number}: the document has ${all.length}` : 'the document has no pictures');
	const pos = context.currentPos(before.pos);
	const node = context.tr.doc.nodeAt(pos);
	return node && node.type === before.node.type ? { node, pos } : refuse(`picture ${number} is gone`);
}
const WRAPS = ['line', 'square', 'top', 'front', 'behind'] as const;
const SIDES = ['left', 'center', 'right'] as const;
/** The size and the place that an edit gives a picture or a box. */
function reshape(xml: string, edit: Edit, width: number, height: number): { xml: string; w: number; h: number } {
	const widthPoints = numberIn(edit, 'width');
	const heightPoints = numberIn(edit, 'height');
	if ((widthPoints !== undefined && !(widthPoints > 0)) || (heightPoints !== undefined && !(heightPoints > 0))) {
		refuse('width and height are more than 0');
	}
	const newWidth = widthPoints ? widthPoints * PX_PER_POINT : heightPoints ? (width * heightPoints * PX_PER_POINT) / height : width;
	const newHeight = heightPoints ? heightPoints * PX_PER_POINT : widthPoints ? (height * widthPoints * PX_PER_POINT) / width : height;
	let result = newWidth !== width || newHeight !== height ? sized(xml, newWidth, newHeight) : xml;
	const place: Partial<Place> = {};
	if (edit.wrap !== undefined) {
		place.wrap = oneOf(edit.wrap, WRAPS, 'wrap');
		if (placeOf(xml).wrap === 'line' && place.wrap !== 'line') {
			Object.assign(place, {
				alignX: place.wrap === 'square' ? 'right' : 'center',
				fromX: 'margin',
				y: 0,
				fromY: 'paragraph',
				gap: [0, 12, 0, 12],
			});
		}
	}
	if (edit.align !== undefined) {
		if ((place.wrap ?? placeOf(xml).wrap) === 'line') {
			refuse('a picture in the line is aligned with its paragraph: use format, or another wrap');
		}
		place.alignX = oneOf(edit.align, SIDES, 'align');
		place.fromX = 'margin';
	}
	if (Object.keys(place).length) {
		result = placed(result, place);
	}
	return {
		xml: edit.alt === undefined ? result : described(result, String(edit.alt)),
		w: Math.round(newWidth),
		h: Math.round(newHeight),
	};
}
/** Something new of its own paragraph. */
const insertAlone = (context: EditContext, edit: Edit, node: Node): void => {
	context.tr.insert(
		between(context, edit),
		context.schema.nodes.para.create(
			{ ppr: edit.align === undefined ? '' : changeParagraph('', { align: oneOf(edit.align, SIDES, 'align') }, context.looks) },
			node,
		),
	);
};

function sectionFilter(context: EditContext, edit: Edit): (n: number) => boolean {
	const number = numberIn(edit, 'section');
	const count = sectionsOf(context.tr.doc).length;
	if (number !== undefined && !(number >= 1 && number <= count)) {
		refuse(`the document has ${count} sections`);
	}
	return index => number === undefined || index === number - 1;
}
function pageSetup(context: EditContext, edit: Edit): void {
	const changes: Setup = {};
	const paper =
		edit.paper === undefined
			? undefined
			: (Object.values(PAPERS).find(paper => paper[0].toLowerCase() === String(edit.paper).toLowerCase()) ??
				refuse(
					`paper is one of ${Object.values(PAPERS)
						.map(paper => paper[0])
						.join(', ')}`,
				));
	const margins =
		edit.margins === undefined
			? undefined
			: Array.isArray(edit.margins)
				? edit.margins.map(Number)
				: (Array(4).fill(Number(edit.margins)) as number[]);
	if (margins) {
		if (margins.length !== 4 || margins.some(margin => !(margin >= 0 && margin < 1000))) {
			refuse('margins are 4 numbers in points: top, right, bottom, left');
		}
		Object.assign(changes, { top: margins[0], right: margins[1], bottom: margins[2], left: margins[3] });
	}
	if (edit.columns !== undefined) {
		changes.cols = Math.round(numberIn(edit, 'columns')!);
		if (!(changes.cols >= 1 && changes.cols <= 12)) {
			refuse('columns is 1 to 12');
		}
	}
	if (edit.first_different !== undefined) {
		changes.first = edit.first_different === true;
	}
	if (edit.first_number !== undefined) {
		changes.start = numberIn(edit, 'first_number') ?? null;
	}
	const isMeant = sectionFilter(context, edit);
	sectionsOf(context.tr.doc).forEach((section, index) => {
		if (!isMeant(index)) {
			return;
		}
		const oldPaper = section.at.paper;
		const isLandscape = edit.landscape === undefined ? oldPaper.w > oldPaper.h : edit.landscape === true;
		const [shortSide, longSide] = paper ? [paper[1], paper[2]] : [Math.min(oldPaper.w, oldPaper.h), Math.max(oldPaper.w, oldPaper.h)];
		const size =
			paper || edit.landscape !== undefined ? (isLandscape ? { w: longSide, h: shortSide } : { w: shortSide, h: longSide }) : {};
		setSections(
			context.tr,
			other => other === index,
			xml => setup(xml, { ...changes, ...size }),
		);
	});
}
/** What stands at the top or the bottom of every page. */
function setMargin(context: EditContext, edit: Edit, kind: 'header' | 'footer'): void {
	const { tr } = context;
	const which = oneOf(edit.pages ?? 'default', ['default', 'first', 'even'] as const, 'pages') as Which;
	const isMeant = sectionFilter(context, edit);
	const text = String(edit.text ?? '');
	sectionsOf(tr.doc).forEach((_, index) => {
		if (
			!isMeant(index) ||
			(edit.section === undefined && index && !sectionsOf(tr.doc)[index].at[kind === 'header' ? 'heads' : 'feet'][which])
		) {
			return;
		}
		const id = partFor(tr, index, kind, which, `office${Math.random().toString(36).slice(2, 10)}`, edit.section !== undefined);
		const part = partsOf(tr.doc).find(candidate => candidate.kind === kind && candidate.id === id)!;
		const oldParagraph = part.node.firstChild;
		const ppr = oldParagraph?.type.name === 'para' ? (oldParagraph.attrs.ppr as string) : '';
		const { para } = tr.doc.type.schema.nodes;
		tr.replaceWith(
			part.pos + 1,
			part.pos + part.node.nodeSize - 1,
			text
				.split('\n')
				.map(line =>
					para.create(
						{
							ppr:
								edit.align === undefined
									? ppr
									: changeParagraph(ppr, { align: oneOf(edit.align, SIDES, 'align') }, context.looks),
						},
						withPages(context, line),
					),
				),
		);
		if (which === 'first') {
			setSections(
				tr,
				other => other === index,
				xml => setup(xml, { first: true }),
			);
		} else if (which === 'even') {
			const store = storeOf(tr.doc);
			tr.setNodeAttribute(bodyEnd(tr.doc), 'set', { ...(store.attrs.set as object), even: true });
		}
	});
}
function formatTable(context: EditContext, edit: Edit): void {
	const { tr, looks } = context;
	const target = context.tableOf(edit);
	const pos = target.tableStart - 1;
	const cells = cellRect(target, edit);
	if (edit.style !== undefined) {
		const style =
			Object.values(looks.styles).find(
				style => style.type === 'table' && style.name.toLowerCase() === String(edit.style).toLowerCase(),
			) ??
			refuse(
				`no table style named ${String(edit.style)}; there are: ${Object.values(looks.styles)
					.filter(style => style.type === 'table')
					.map(style => style.name)
					.join(', ')}`,
			);
		tr.setNodeAttribute(pos, 'tblpr', styledTable(target.table.attrs.tblpr as string, style.id));
	}
	if (edit.borders !== undefined) {
		const line: Line = { style: 'single', width: numberIn(edit, 'border_width') ?? 0.5, color: colorOf(edit.color) ?? undefined };
		setBorders(
			tr,
			pos,
			cells,
			oneOf(edit.borders, ['all', 'none', 'outside', 'inside', 'top', 'bottom', 'left', 'right'] as const, 'borders') as Where,
			line,
		);
	}
	if (edit.fill !== undefined) {
		fillCells(tr, pos, cells, colorOf(edit.fill) ?? null);
	}
	if (edit.align !== undefined) {
		setPlace(tr, pos, oneOf(edit.align, SIDES, 'align'));
	}
	if (Array.isArray(edit.widths)) {
		const widths = edit.widths.map(Number);
		if (widths.length !== target.map.width || widths.some(width => !(width > 0))) {
			refuse(`widths are ${target.map.width} numbers in points`);
		}
		setWidths(
			tr,
			pos,
			widths.map(width => width * PX_PER_POINT),
		);
	}
	if (edit.header_row !== undefined) {
		setRows(tr, pos, 0, 1, 'tblHeader', edit.header_row === true);
	}
}
/** Cells joined into one, or one that was joined taken apart. */
function joinCells(context: EditContext, edit: Edit, takesApart: boolean): void {
	const { tr } = context;
	const target = context.tableOf(edit);
	const cells = cellRect(target, edit);
	const cellAt = (row: number, col: number) => target.tableStart + target.map.map[row * target.map.width + col];
	const state = EditorState.create({
		doc: tr.doc,
		selection: CellSelection.create(tr.doc, cellAt(cells.top, cells.left), cellAt(cells.bottom - 1, cells.right - 1)),
	});
	const done = (takesApart ? splitCell : mergeCells)(state, result => {
		for (const step of result.steps) {
			tr.step(step);
		}
	});
	if (!done) {
		refuse(takesApart ? 'this cell is one cell' : 'these cells cannot be joined: name a block of at least two, whole cells only');
	}
}
function acceptOrReject(context: EditContext, edit: Edit, accepts: boolean): void {
	if (edit.change === undefined && edit.from === undefined && edit.paragraph === undefined) {
		settleChanges(context.tr, accepts);
		return;
	}
	const changes = changesOf(context.doc);
	const span = context.spanOf(edit);
	const number = numberIn(edit, 'change');
	let meant: Change[];
	if (number !== undefined) {
		const wanted = changes[number - 1] ?? refuse(`change ${number}: there are ${changes.length}`);
		const start = context.currentPos(wanted.from, 1);
		meant = changesOf(context.tr.doc)
			.filter(change => change.kind === wanted.kind && change.by === wanted.by && change.from <= start && change.to >= start)
			.slice(0, 1);
	} else {
		meant = changesOf(context.tr.doc).filter(change => change.from < span!.to && change.to > span!.from);
	}
	for (const change of meant.reverse()) {
		settleChanges(context.tr, accepts, change);
	}
}

/** Actions that are about the document and not a piece of its text, so they are never a recorded change. */
export const UNRECORDED =
	/^(page_setup|header|footer|contents|refresh|bookmark|comment|edit_comment|resolve_comment|delete_comment|accept|reject|track_changes|sort_table|format\w*)$/;
export const DOCUMENT_ACTIONS: Record<string, Action> = {
	page_setup: pageSetup,
	header: (context, edit) => setMargin(context, edit, 'header'),
	footer: (context, edit) => setMargin(context, edit, 'footer'),
	format_table: formatTable,
	merge_cells: (context, edit) => joinCells(context, edit, false),
	track_changes: (context, edit) => {
		const store = storeOf(context.tr.doc);
		context.tr.setNodeAttribute(bodyEnd(context.tr.doc), 'set', { ...(store.attrs.set as object), track: edit.on !== false });
	},
	accept: (context, edit) => acceptOrReject(context, edit, true),
	reject: (context, edit) => acceptOrReject(context, edit, false),
	break: (context, edit) => {
		const { tr } = context;
		const kind = oneOf(edit.kind ?? 'page', ['page', 'column', 'section', 'section_here'] as const, 'kind');
		const paragraph = context.paragraphAt(edit.before ?? refuse('say before which paragraph'), 'before');
		if (kind === 'page' || kind === 'column') {
			tr.insert(paragraph.pos + 1, tr.doc.type.schema.nodes.bit.create({ xml: `<w:br w:type="${kind}"/>`, kind }));
			return;
		}
		const $pos = tr.doc.resolve(paragraph.pos);
		const before = $pos.nodeBefore;
		if ($pos.depth || !before) {
			refuse('a section begins before a paragraph of the text itself, not first in it and not in a table');
		}
		let pos = paragraph.pos - before!.nodeSize;
		if (before!.type.name !== 'para' || (before!.attrs.ppr as string).includes('<w:sectPr')) {
			pos = paragraph.pos;
			tr.insert(pos, tr.doc.type.schema.nodes.para.create());
		}
		endSection(tr, pos, kind === 'section' ? 'nextPage' : 'continuous');
	},
	split_cell: (context, edit) => {
		const target = context.tableOf(edit);
		const cells = cellRect(target, {
			...edit,
			row: edit.row ?? refuse('row is missing'),
			column: edit.column ?? refuse('column is missing'),
		});
		const cols = numberIn(edit, 'columns') ?? 1;
		const rows = numberIn(edit, 'rows') ?? 1;
		if (cols === 1 && rows === 1) {
			joinCells(context, edit, true);
		} else if (cols >= 1 && rows >= 1 && cols * rows <= 200) {
			divide(context.tr, target.tableStart - 1, cells, Math.round(cols), Math.round(rows));
		} else {
			refuse('columns and rows say into how many cells');
		}
	},
	sort_table: (context, edit) => {
		const target = context.tableOf(edit);
		const col = numberIn(edit, 'column') ?? 1;
		if (!(col >= 1 && col <= target.map.width)) {
			refuse(`the table has ${target.map.width} columns`);
		}
		if (!rowHas(target.table, 0, 'tblHeader') && edit.header_row === true) {
			setRows(context.tr, target.tableStart - 1, 0, 1, 'tblHeader', true);
		}
		if (!sortRows(context.tr, target.tableStart - 1, col - 1, edit.descending === true, 'en')) {
			refuse('rows that are joined with others cannot be sorted');
		}
	},
	add_picture: (context, edit) => {
		const { schema } = context;
		const bytes = edit.bytes instanceof Uint8Array ? edit.bytes : refuse('file is missing: the path of a png, jpg or gif');
		const type = pictureKindOf(bytes);
		const size = pictureSizeOf(bytes);
		if (!size || (type !== 'png' && type !== 'jpeg' && type !== 'gif')) {
			return refuse('only png, jpg and gif pictures can go into a document');
		}
		const key = `m${Math.floor(Math.random() * 1e12).toString(36)}`;
		const scale = Math.min(1, (textWidthAt(context, between(context, edit)) * PX_PER_POINT) / size.w);
		const alt = String(edit.alt ?? '');
		const { align, ...rest } = edit;
		const width = Math.max(1, Math.round(size.w * scale));
		const height = Math.max(1, Math.round(size.h * scale));
		const picture = reshape(
			newPicture(key, width, height, alt),
			edit.wrap === undefined || edit.wrap === 'line' ? rest : edit,
			width,
			height,
		);
		context.media[key] = { bytes, type };
		insertAlone(
			context,
			{ ...edit, align: edit.wrap === undefined || edit.wrap === 'line' ? align : undefined },
			schema.nodes.pic.create({ media: key, w: picture.w, h: picture.h, alt, xml: picture.xml }),
		);
	},
	format_picture: (context, edit) => {
		const { node, pos } = drawingOf(context, edit);
		const isPicture = node.type.name === 'pic';
		const xml = node.attrs.xml as string;
		const size = isPicture ? { w: node.attrs.w as number, h: node.attrs.h as number } : extentOf(xml);
		const picture = reshape(xml, edit, size.w, size.h);
		if (edit.text !== undefined && boxText(xml) === undefined) {
			refuse('this has no text of its own that can be changed');
		}
		const next = edit.text === undefined ? picture.xml : boxWith(picture.xml, String(edit.text));
		context.tr.setNodeAttribute(pos, 'xml', next);
		if (isPicture) {
			context.tr.setNodeAttribute(pos, 'w', picture.w);
			context.tr.setNodeAttribute(pos, 'h', picture.h);
			if (edit.alt !== undefined) {
				context.tr.setNodeAttribute(pos, 'alt', String(edit.alt));
			}
		} else if (edit.text !== undefined) {
			context.tr.setNodeAttribute(pos, 'text', String(edit.text));
		}
	},
	text_box: (context, edit) => {
		const paragraph = context.paragraphAt(edit.paragraph ?? refuse('paragraph is missing'), 'paragraph');
		const width = (numberIn(edit, 'width') ?? 165) * PX_PER_POINT;
		const height = (numberIn(edit, 'height') ?? 68) * PX_PER_POINT;
		const text = String(edit.text ?? '');
		const { alt, wrap, align } = edit;
		const box = reshape(boxWith(newBox(width, height, '<w:p/>'), text), { alt, wrap, align }, width, height);
		context.tr.insert(paragraph.pos + 1, context.schema.nodes.bit.create({ kind: 'shape', xml: box.xml, text }));
	},
	equation: (context, edit) => {
		const node = equation(context.schema, String(edit.text ?? refuse('text is missing')));
		if (edit.find !== undefined) {
			const place = rangeOf(context, edit);
			context.tr.replaceWith(place.from, place.to, node);
		} else {
			insertAlone(context, { align: 'center', ...edit }, node);
		}
	},
	footnote: (context, edit) => {
		addNote(context.tr, rangeOf(context, edit).to, 'footnote', context.looks, String(edit.text ?? ''));
	},
	endnote: (context, edit) => {
		addNote(context.tr, rangeOf(context, edit).to, 'endnote', context.looks, String(edit.text ?? ''));
	},
	caption: (context, edit) => {
		const labels = captionWords(context.tr.doc);
		const isTable = edit.table !== undefined;
		const isAbove = edit.above === undefined ? isTable : edit.above === true;
		const label = String(
			edit.label ??
				labels.find(word => (isTable ? /^(tab|표|表)/i : /^(fig|圖|图|図|그림)/i).test(word)) ??
				(isTable ? 'Table' : 'Figure'),
		);
		let from: number;
		let to: number;
		if (isTable) {
			const target = context.tableOf(edit);
			from = target.tableStart - 1;
			to = from + target.table.nodeSize;
		} else {
			const span = context.spanOf(edit) ?? refuse('say which paragraph, or which table');
			({ from, to } = span);
		}
		addCaption(context.tr, isAbove ? from : to, context.looks, label, String(edit.text ?? ''), isAbove);
		recountCaptions(context.tr);
	},
	contents: (context, edit) => {
		const pos = between(context, edit);
		const levels = Math.max(1, Math.min(9, numberIn(edit, 'levels') ?? 3));
		const title = String(edit.title ?? '');
		if (
			!addContents(
				context.tr,
				pos,
				context.looks,
				edit.label === undefined
					? `TOC \\o "1-${levels}" \\h \\z \\u`
					: `TOC \\h \\z \\c "${String(edit.label).replace(/["\\]/g, '')}"`,
				title,
				textWidthAt(context, pos),
			)
		) {
			refuse(edit.label === undefined ? 'there are no headings to list' : 'there are no captions with this label');
		}
	},
	refresh: context => {
		recountCaptions(context.tr);
		const count = contentsOf(context.tr.doc).length;
		for (let index = count - 1; index >= 0; index--) {
			refreshContents(context.tr, context.looks, index, textWidthAt(context, contentsOf(context.tr.doc)[index].from));
		}
		if (!context.tr.steps.length && !count) {
			refuse('there is no table of contents and no caption');
		}
	},
	bookmark: (context, edit) => {
		const name = placeName(String(edit.name ?? '')) || refuse('name is missing');
		const place = rangeOf(context, edit);
		const old = bookmarks(context.tr.doc).find(bookmark => bookmark.name === name);
		addBookmark(context.tr, place.from, place.to, name);
		if (old) {
			dropBookmark(
				context.tr,
				bookmarks(context.tr.doc)
					.filter(bookmark => bookmark.name === name)
					.find(bookmark => bookmark.id === old.id)!,
			);
		}
	},
	comment: (context, edit) => {
		const text = String(edit.text ?? '') || refuse('text is missing');
		const said = { by: context.by.name, initials: context.by.name.slice(0, 1), at: context.by.at };
		if (edit.comment !== undefined) {
			const comment =
				commentsOf(context.tr.doc).find(candidate =>
					[candidate, ...candidate.answers].some(answer => answer.id === String(edit.comment)),
				) ?? refuse(`there is no comment ${String(edit.comment)}`);
			addComment(context.tr, 0, 0, { ...said, up: comment.id }, text);
		} else {
			const place = rangeOf(context, edit);
			addComment(context.tr, place.from, place.to, said, text);
		}
	},
	edit_comment: (context, edit) =>
		writeComment(context.tr, commentId(context, edit.comment), String(edit.text ?? '') || refuse('text is missing')),
	resolve_comment: (context, edit) => resolveComment(context.tr, commentId(context, edit.comment), edit.on !== false),
	delete_comment: (context, edit) => dropComment(context.tr, commentId(context, edit.comment)),
};

/** What the paragraph numbers do not show: pages, what stands in their margins, comments and recorded changes. */
export function documentSummary(doc: Node, looks: Looks, track: boolean): string {
	const lines: string[] = [];
	const shorten = (text: string, limit = 160) => {
		const flat = text.replace(/\s+/g, ' ').trim();
		return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
	};
	const paragraphs: number[] = [];
	doc.descendants((node, pos) => {
		if (node.type.name === 'para') {
			paragraphs.push(pos);
			return false;
		}
		return node.type.name !== 'store' && !node.isAtom;
	});
	const paragraphNumber = (pos: number) => {
		let low = 0;
		let high = paragraphs.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (paragraphs[middle] <= pos) {
				low = middle + 1;
			} else {
				high = middle;
			}
		}
		return low;
	};
	const sections = sectionsOf(doc);
	const parts = partsOf(doc);
	const marginText = (id: string | undefined, kind: string) => {
		const part = parts.find(candidate => candidate.kind === kind && candidate.id === id);
		return (
			part &&
			shorten(textIn(resolved(part.node, code => (({ PAGE: '{page}', NUMPAGES: '{pages}' }) as Record<string, string>)[verb(code)])))
		);
	};
	sections.slice(0, 20).forEach((section, index) => {
		const { paper } = section.at;
		const paperName =
			Object.values(PAPERS).find(
				known => Math.abs(known[1] - Math.min(paper.w, paper.h)) < 2 && Math.abs(known[2] - Math.max(paper.w, paper.h)) < 2,
			)?.[0] ?? `${Math.round(paper.w)} x ${Math.round(paper.h)} points`;
		const margins = (['heads', 'feet'] as const)
			.flatMap(side =>
				Object.entries(section.at[side]).map(([which, id]) => {
					const text = marginText(id, side === 'heads' ? 'header' : 'footer');
					return text ? `${side === 'heads' ? 'header' : 'footer'}${which === 'default' ? '' : ` (${which})`}: ${text}` : '';
				}),
			)
			.filter(Boolean);
		lines.push(
			`${sections.length > 1 ? `Section ${index + 1}, to paragraph ${paragraphNumber(section.end - 1)}` : 'Page'}: ${paperName}${paper.w > paper.h ? ' landscape' : ''}, margins ${[paper.top, paper.right, paper.bottom, paper.left].map(Math.round).join(' ')}${section.at.cols.length > 1 ? `, ${section.at.cols.length} columns` : ''}${margins.length ? `; ${margins.join('; ')}` : ''}`,
		);
	});
	const comments = commentsOf(doc);
	if (comments.length) {
		lines.push(
			`Comments (number, paragraph, who, on which text):`,
			...comments
				.slice(0, 100)
				.flatMap(comment => [
					`${comment.id}\t¶${paragraphNumber(comment.from)}\t${comment.by ?? '?'}${comment.done ? ', resolved' : ''}\t"${shorten(doc.textBetween(comment.from, comment.to, ' '), 60)}": ${shorten(comment.text, 400)}`,
					...comment.answers.map(answer => `  ${answer.id}\tanswer\t${answer.by ?? '?'}: ${shorten(answer.text, 400)}`),
				]),
		);
		if (comments.length > 100) {
			lines.push(`(${comments.length - 100} more)`);
		}
	}
	const notes = notesOf(doc);
	const changes = changesOf(doc, node => (node.type.name === 'br' ? undefined : describe(node, notes)));
	if (track) {
		lines.push('Changes are being recorded, the edits made here too.');
	}
	if (changes.length) {
		lines.push(
			'Recorded changes that are not accepted or rejected yet (number, paragraph, who):',
			...changes
				.slice(0, 100)
				.map(
					(change, index) =>
						`${index + 1}\t¶${paragraphNumber(change.from)}\t${change.by || '?'} ${{ ins: 'inserted', del: 'deleted', look: 'formatted' }[change.kind]}: ${shorten(change.text.replace(/\n/g, ' ¶ '), 120)}`,
				),
		);
		if (changes.length > 100) {
			lines.push(`(${changes.length - 100} more)`);
		}
	}
	const tables = contentsOf(doc);
	if (tables.length) {
		lines.push(
			`Tables of contents: ${tables.map(table => `paragraphs ${paragraphNumber(table.from)}-${paragraphNumber(table.to - 1)}`).join(', ')}`,
		);
	}
	const places = bookmarks(doc);
	if (places.length) {
		lines.push(
			`Bookmarks: ${places
				.slice(0, 60)
				.map(bookmark => `${bookmark.name} (¶${paragraphNumber(bookmark.from)})`)
				.join(', ')}`,
		);
	}
	return lines.join('\n');
}
/** Something that is no text, said in brackets; `number` is that of a picture. */
function describe(node: Node, notes: Map<string, string>, number = ''): string | undefined {
	const kind = node.attrs.kind as string | undefined;
	if (node.type.name === 'pic') {
		return `[picture${number}${node.attrs.alt ? `: ${String(node.attrs.alt).slice(0, 80)}` : ''}]`;
	}
	switch (kind) {
		case 'shape':
		case 'chart':
			return `[picture${number}, a ${kind === 'chart' ? 'chart' : 'box'}${
				node.attrs.text
					? `: ${String(node.attrs.text)
							.replace(/\s*\n\s*/g, ' / ')
							.slice(0, 300)}`
					: ''
			}]`;
		case 'footnote':
		case 'endnote':
			return `[${kind}: ${(notes.get(`${kind}:${node.attrs.title as string}`) ?? '').slice(0, 300)}]`;
		case 'math':
			return `[equation: ${untyped(node.attrs.xml as string)}]`;
		case 'page':
		case 'column':
			return `[${kind} break]`;
		default:
			return undefined;
	}
}
/** The text of a paragraph for the agent. `count` goes on from paragraph to paragraph. */
export function paragraphText(paragraph: Node, count: { pic: number }, notes: Map<string, string>): string {
	let text = '';
	paragraph.forEach(child => {
		const isDrawing = child.type.name === 'pic' || /^(shape|chart)$/.test(child.attrs.kind as string);
		if (isDrawing) {
			count.pic++;
		}
		if (child.marks.some(mark => mark.attrs.kind === 'del')) {
			return;
		}
		text += child.isText
			? child.text!
			: child.type.name === 'br'
				? ' / '
				: (describe(child, notes, isDrawing ? ` ${count.pic}` : '') ?? child.type.spec.leafText?.(child) ?? '');
	});
	return text;
}
export const notesOf = (doc: Node): Map<string, string> =>
	new Map(
		partsOf(doc)
			.filter(part => /note$/.test(part.kind))
			.map(part => [
				`${part.kind}:${part.id}`,
				textIn(part.node)
					.trim()
					.replace(/\s*\n\s*/g, ' / '),
			]),
	);
