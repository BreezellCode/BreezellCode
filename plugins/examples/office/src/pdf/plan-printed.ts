import { refuse } from '../core/refuse';
import type { LineEdit } from './change';
import { Matrix, meets, Rect } from './content';
import { bounds, Leaf } from './model';
import { Action, colorOf, Input, Planner, requireNumber, requirePicture, seen } from './planner';

/** What the agent can do with what is printed on the pages: its text and its pictures. */
export const PRINTED_ACTIONS: Record<string, Action> = {
	replace_text: replaceText,
	format_text: formatText,
	place_picture: placePicture,
	replace_picture: replacePicture,
	delete_picture: deletePicture,
	redact,
};

async function replaceText(planner: Planner, edit: Input): Promise<void> {
	if (typeof edit.with !== 'string') {
		refuse('with is missing; an empty text deletes');
	}
	const lines = await planner.printedLines(edit);
	for (const { leaf, line } of lines) {
		const text = line.text.split(String(edit.find)).join(String(edit.with).replace(/\s*\n\s*/g, ' '));
		planner.changeLine(leaf, line, text.trim() ? { text } : { gone: true });
	}
	planner.say(`text replaced on ${planner.pageNumbers(lines.map(found => found.leaf))}`);
}
async function formatText(planner: Planner, edit: Input): Promise<void> {
	const lines = await planner.printedLines(edit);
	for (const { leaf, line } of lines) {
		const { turn } = await planner.viewOf(leaf);
		planner.changeLine(leaf, line, lookOf(edit, turn, leaf.edits?.lines?.[line.id]));
	}
	planner.say(`text formatted on ${planner.pageNumbers(lines.map(found => found.leaf))}`);
}
function lookOf(edit: Input, turn: number, before: LineEdit | undefined): LineEdit {
	const origin = seen([0, 0, 0, 0], turn, 0, 0);
	const moved = seen([0, 0, 0, 0], turn, Number(edit.move_right ?? 0), Number(edit.move_down ?? 0));
	return {
		...(edit.size === undefined ? {} : { size: Math.min(Math.max(requireNumber(edit.size, 'size'), 2), 400) }),
		...(edit.color === undefined ? {} : { color: colorOf(edit.color, '') }),
		...(edit.bold === undefined ? {} : { bold: !!edit.bold }),
		...(edit.italic === undefined ? {} : { italic: !!edit.italic }),
		...(edit.move_right === undefined && edit.move_down === undefined
			? {}
			: { dx: (before?.dx ?? 0) + moved[0] - origin[0], dy: (before?.dy ?? 0) + moved[1] - origin[1] }),
	};
}

async function placePicture(planner: Planner, edit: Input): Promise<void> {
	const { leaf, pic } = await planner.pictureOf(edit);
	const { rect, turn } = await planner.placeOf(leaf, edit);
	const matrices: Record<number, Matrix> = {
		0: [rect[2] - rect[0], 0, 0, rect[3] - rect[1], rect[0], rect[1]],
		90: [0, rect[3] - rect[1], rect[0] - rect[2], 0, rect[2], rect[1]],
		180: [rect[0] - rect[2], 0, 0, rect[1] - rect[3], rect[2], rect[3]],
		270: [0, rect[1] - rect[3], rect[2] - rect[0], 0, rect[0], rect[3]],
	};
	planner.perform({ t: 'figure', page: leaf.id, id: pic.id, put: { m: matrices[turn] }, no: planner.source.id() });
	planner.say(`picture moved on page ${planner.pageNumber(leaf)}`);
}
async function replacePicture(planner: Planner, edit: Input): Promise<void> {
	const { leaf, pic } = await planner.pictureOf(edit);
	const image = requirePicture(edit.bytes as Uint8Array | undefined);
	planner.perform({ t: 'figure', page: leaf.id, id: pic.id, put: { image }, no: planner.source.id() });
	planner.say(`picture replaced on page ${planner.pageNumber(leaf)}`);
}
async function deletePicture(planner: Planner, edit: Input): Promise<void> {
	const { leaf, pic } = await planner.pictureOf(edit);
	planner.perform({ t: 'figure', page: leaf.id, id: pic.id, put: { gone: true }, no: planner.source.id() });
	planner.say(`picture deleted on page ${planner.pageNumber(leaf)}`);
}

async function redact(planner: Planner, edit: Input): Promise<void> {
	const rectsByLeaf = new Map<Leaf, Rect[]>();
	if (edit.find) {
		for (const hit of await planner.findAllOrOne(edit)) {
			rectsByLeaf.set(hit.leaf, [...(rectsByLeaf.get(hit.leaf) ?? []), ...hit.quads.map((quad): Rect => bounds([quad]))]);
		}
	} else {
		const [leaf] = planner.pages(edit.page);
		rectsByLeaf.set(leaf, [(await planner.placeOf(leaf, edit)).rect]);
	}
	for (const [leaf, rects] of rectsByLeaf) {
		const pics = await picturesUnder(planner, leaf, rects);
		planner.perform({ t: 'blot', page: leaf.id, rects, pics, no: planner.source.id() });
	}
	planner.say(
		`${[...rectsByLeaf.values()].flat().length} places redacted on ${planner.pageNumbers([...rectsByLeaf.keys()])}; the text under them is gone from the file once it is saved`,
	);
}
/** The pictures that go with the places; one that lies only partly under them is refused. */
async function picturesUnder(planner: Planner, leaf: Leaf, rects: Rect[]): Promise<Record<string, null>> {
	const pics: Record<string, null> = {};
	for (const pic of (await planner.source.info(leaf)).pics) {
		const covered = coveredBy(pic.m);
		const touching = rects.filter(rect => meets(rect, covered));
		if (!touching.length) {
			continue;
		}
		if (
			touching.some(
				rect => rect[0] <= covered[0] + 1 && rect[1] <= covered[1] + 1 && rect[2] >= covered[2] - 1 && rect[3] >= covered[3] - 1,
			)
		) {
			pics[pic.id] = null;
		} else {
			refuse(
				`on page ${planner.pageNumber(leaf)} a picture lies partly under that place; only the user can blot out a part of a picture, with the redaction tool in the page`,
			);
		}
	}
	return pics;
}
/** What a picture covers. */
function coveredBy(matrix: Matrix): Rect {
	const xValues = [matrix[4], matrix[4] + matrix[0], matrix[4] + matrix[2], matrix[4] + matrix[0] + matrix[2]];
	const yValues = [matrix[5], matrix[5] + matrix[1], matrix[5] + matrix[3], matrix[5] + matrix[1] + matrix[3]];
	return [Math.min(...xValues), Math.min(...yValues), Math.max(...xValues), Math.max(...yValues)];
}
