import type { PDFFont } from '@cantoo/pdf-lib';
import { refuse } from '../core/refuse';
import { boxOf } from './content';
import { bounds, Leaf, Mark, MarkKind, positiveTurn, Value } from './model';
import type { FieldInfo } from './text';
import { Action, COLORS, colorOf, diagonalOf, Input, Planner, requirePicture, seen, shown } from './planner';

/** What the agent can lay over the pages, and the fields of a form. */
export const MARK_ACTIONS: Record<string, Action> = {
	highlight: markText,
	underline: markText,
	strike: markText,
	note: addNote,
	text: addText,
	shape: addShape,
	stamp: addStamp,
	add_picture: addPicture,
	remove: removeMark,
	fill: fillField,
};

async function markText(planner: Planner, edit: Input): Promise<void> {
	if (!edit.find) {
		refuse('find is missing');
	}
	const hits = await planner.findAllOrOne(edit);
	const kind = edit.action as MarkKind;
	const color = colorOf(edit.color, kind === 'highlight' ? COLORS.yellow : kind === 'strike' ? COLORS.red : '#2f9e44');
	planner.putMarks(
		hits.map((hit): Mark => ({
			id: planner.source.id(),
			page: hit.leaf.id,
			kind,
			color,
			quads: hit.quads,
			...(edit.comment ? { text: String(edit.comment) } : {}),
		})),
	);
	planner.say(`${edit.action} on ${planner.pageNumbers(hits.map(hit => hit.leaf))}`);
}

async function addNote(planner: Planner, edit: Input): Promise<void> {
	const { leaf, x, y } = await notePlace(planner, edit);
	if (!edit.text) {
		refuse('text is missing');
	}
	planner.putMarks([
		{
			id: planner.source.id(),
			page: leaf.id,
			kind: 'note',
			color: colorOf(edit.color, COLORS.yellow),
			rect: [x, y, x + 18, y + 18],
			text: String(edit.text),
		},
	]);
	planner.say(`note on page ${planner.pageNumber(leaf)}`);
}
async function notePlace(planner: Planner, edit: Input): Promise<{ leaf: Leaf; x: number; y: number }> {
	if (edit.find) {
		const hit = await planner.findOne(edit);
		const box = bounds(hit.quads);
		return { leaf: hit.leaf, x: box[2] + 2, y: box[3] - 4 };
	}
	const [leaf] = planner.pages(edit.page);
	const { view, turn } = await planner.viewOf(leaf);
	const [x, y] = seen(view, turn, Number(edit.x ?? 24), Number(edit.y ?? 24) + 18);
	return { leaf, x, y };
}

async function addText(planner: Planner, edit: Input): Promise<void> {
	const text = String(edit.text ?? '').replace(/\r\n?/g, '\n');
	const size = Math.min(Math.max(Number(edit.size ?? 11), 4), 200);
	if (!text) {
		refuse('text is missing');
	}
	if (!planner.source.can(text)) {
		refuse('there is no font for some of these letters; only the user can put them on the page');
	}
	const width = widthOf(text, size, await planner.source.font());
	const height = text.split('\n').length * size * 1.2 + 4;
	const { leaf, view, turn, x, y } = await textPlace(planner, edit, size, height);
	planner.putMarks([
		{
			id: planner.source.id(),
			page: leaf.id,
			kind: 'text',
			color: colorOf(edit.color, '#1f1f1f'),
			rect: boxOf([seen(view, turn, x, y), seen(view, turn, x + width, y + height)]),
			text,
			size,
			turn: positiveTurn(turn),
		},
	]);
	planner.say(`text on page ${planner.pageNumber(leaf)}`);
}
function widthOf(text: string, size: number, font: PDFFont): number {
	const lineWidths = text
		.split('\n')
		.map(line =>
			[...line].reduce((sum, letter) => sum + (letter >= ' ' && letter <= '~' ? font.widthOfTextAtSize(letter, size) : size), 0),
		);
	return Math.max(...lineWidths) + 6;
}
/** The upper left corner of a new text, on the page as it is seen: right after a text on it, or as given. */
async function textPlace(
	planner: Planner,
	edit: Input,
	size: number,
	height: number,
): Promise<{ leaf: Leaf; view: number[]; turn: number; x: number; y: number }> {
	if (edit.find) {
		const { leaf, page, quads } = await planner.findOne(edit);
		const { view } = page;
		const turn = page.turn + leaf.turn;
		const lastQuad = quads[quads.length - 1];
		const end = shown(view, turn, lastQuad[6], lastQuad[7]);
		return { leaf, view, turn, x: end[0] + 4, y: end[1] - height + size * 0.12 };
	}
	const [leaf] = planner.pages(edit.page);
	const { view, turn } = await planner.viewOf(leaf);
	if (edit.x === undefined || edit.y === undefined) {
		refuse('give x and y, or find');
	}
	return { leaf, view, turn, x: Number(edit.x), y: Number(edit.y) };
}

async function addShape(planner: Planner, edit: Input): Promise<void> {
	const [leaf] = planner.pages(edit.page);
	const kind =
		({ rectangle: 'rect', ellipse: 'ellipse', line: 'line', arrow: 'arrow' } as Record<string, MarkKind>)[String(edit.kind)] ??
		refuse('kind is rectangle, ellipse, line or arrow');
	const { view, turn } = await planner.viewOf(leaf);
	const mark: Mark = {
		id: planner.source.id(),
		page: leaf.id,
		kind,
		color: colorOf(edit.color, COLORS.red),
		width: Number(edit.line_width ?? 2),
		...(edit.fill === undefined ? {} : { fill: colorOf(edit.fill, '') }),
		...(edit.comment ? { text: String(edit.comment) } : {}),
	};
	const [start, end] = diagonalOf(view, turn, edit);
	if (kind === 'line' || kind === 'arrow') {
		mark.lines = [[...start, ...end]];
	} else {
		mark.rect = boxOf([start, end]);
	}
	planner.putMarks([mark]);
	planner.say(`${String(edit.kind)} on page ${planner.pageNumber(leaf)}`);
}
async function addStamp(planner: Planner, edit: Input): Promise<void> {
	const [leaf] = planner.pages(edit.page);
	const text = String(edit.text ?? '') || refuse('text is missing');
	const width = Number(edit.width ?? 160);
	const { rect, turn } = await planner.placeOf(leaf, { ...edit, width, height: edit.height ?? width * 0.32 });
	planner.putMarks([{ id: planner.source.id(), page: leaf.id, kind: 'stamp', color: colorOf(edit.color, COLORS.red), rect, turn, text }]);
	planner.say(`stamp on page ${planner.pageNumber(leaf)}`);
}
async function addPicture(planner: Planner, edit: Input): Promise<void> {
	const [leaf] = planner.pages(edit.page);
	const look = requirePicture(edit.bytes as Uint8Array | undefined);
	const { rect, turn } = await planner.placeOf(leaf, edit);
	planner.putMarks([{ id: planner.source.id(), page: leaf.id, kind: 'image', color: '#1f1f1f', rect, turn, look }]);
	planner.say(`picture on page ${planner.pageNumber(leaf)}`);
}
function removeMark(planner: Planner, edit: Input): void {
	const id = String(edit.id ?? '');
	if (planner.model.marks.some(mark => mark.id === id)) {
		planner.perform({ t: 'mark', drop: [id] });
	} else if (/^\d+:\d+R\d*$/.test(id)) {
		planner.perform({ t: 'gone', key: id });
	} else {
		refuse(`there is no note with the id ${id}`);
	}
	planner.say('note removed');
}

async function fillField(planner: Planner, edit: Input): Promise<void> {
	const { source } = planner;
	const fields = await source.fields();
	const field = fields.find(candidate => candidate.name === edit.field) ?? refuse(noSuchField(edit, fields));
	if (field.readonly) {
		refuse(`the field ${field.name} is read-only`);
	}
	const value = valueFor(field, edit.value);
	if (field.type === 'text' && field.max && String(value).length > field.max) {
		refuse(`${field.name} holds at most ${field.max} letters`);
	}
	if (![value].flat().every(text => source.can(text))) {
		refuse(`some of these letters can only be typed into ${field.name} by the user`);
	}
	planner.perform({ t: 'field', name: field.name, value });
	planner.say(`${field.name} filled in`);
}
function noSuchField(edit: Input, fields: FieldInfo[]): string {
	const names = fields
		.slice(0, 40)
		.map(field => field.name)
		.join(', ');
	return `there is no field ${String(edit.field)}; the fields are ${names || 'none, this PDF has no form'}`;
}
/** What is written into the field; for a field with choices the one that is meant. */
function valueFor(field: FieldInfo, given: unknown): Value {
	const { options } = field;
	const value = (
		Array.isArray(given)
			? given.map(String)
			: typeof given === 'boolean'
				? given
					? (options?.find(option => option !== 'Off') ?? 'Yes')
					: 'Off'
				: String(given ?? '')
	) as Value;
	if (!options || field.type === 'text') {
		return value;
	}
	const optionFor = (choice: string) =>
		options
			.find(option => option === choice || option.startsWith(`${choice} (`) || option.endsWith(`(${choice})`))
			?.replace(/ \(.*\)$/s, '') ?? refuse(`${choice} is not one of the choices of ${field.name}: ${options.join(', ')}`);
	return Array.isArray(value) ? value.map(optionFor) : optionFor(value || 'Off');
}
