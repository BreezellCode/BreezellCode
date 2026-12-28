import type { Edits, LineEdit, PicEdit } from './change';
import type { Rect } from './content';
import type { Seal } from './lock';

/** A page of the document as it is now: which file it came from, how it was turned since, what of it is left to see, and what was changed in its own text and pictures. */
export interface Leaf {
	id: number;
	file: number;
	page: number;
	turn: number;
	/** What of the page is seen, in its own points; or how much goes at each edge. */ crop?: Rect;
	off?: Rect;
	edits?: Edits;
	/** Another one for each change to what is printed. */ rev?: string;
}
export type MarkKind =
	'highlight' | 'underline' | 'strike' | 'note' | 'text' | 'ink' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'stamp' | 'image';
/** Something put on a page here. Places are in the page's own points, from its lower left. */
export interface Mark {
	id: string;
	page: number;
	kind: MarkKind;
	color: string;
	/** Upper left, upper right, lower left, lower right, for each line of text. */ quads?: number[][];
	rect?: [number, number, number, number];
	text?: string;
	size?: number;
	lines?: number[][];
	width?: number;
	/** How the page was turned when a text was put on it, so it stands upright. */ turn?: number;
	/** The inside of a shape. */ fill?: string;
	/** The picture; or a text as a picture, when no font here can write it. */ look?: Uint8Array;
}
/** What is printed on every page, or on some: a header or footer with page numbers, or a watermark. {page}, {pages} and {date} stand for what they say. */
export interface Band {
	id: string;
	kind: 'top' | 'bottom' | 'water';
	left?: string;
	middle?: string;
	right?: string;
	size: number;
	color: string;
	/** The number of the first page. */ first?: number;
	/** In points, from the edge. */ margin?: number;
	/** Pages as one types them, such as `2-`; all when left out. */ pages?: string;
	odd?: 'odd' | 'even';
	/** For a watermark. */ angle?: number;
	clear?: number;
	behind?: boolean;
	image?: Uint8Array;
	scale?: number;
	date?: string;
}
export type Value = string | string[];
export interface Field {
	value: Value;
	look?: Uint8Array;
}
export interface Model {
	leaves: readonly Leaf[];
	marks: readonly Mark[];
	fields: Readonly<Record<string, Field>>;
	/** Notes and markings of the file that were taken away: `file:object`. */ gone: readonly string[];
	files: number;
	readonly bands?: readonly Band[];
	/** Headers, footers and watermarks from an earlier time are taken away. */ bare?: boolean;
	/** A new password; null takes the old one away. */ seal?: Seal | null;
	/** Written anew as a whole, so that what is not used any more is gone. */ slim?: boolean;
}
export type PdfOp =
	| { t: 'mark'; put?: Mark[]; drop?: string[] }
	| { t: 'field'; name: string; value: Value; look?: Uint8Array }
	| { t: 'gone'; key: string }
	| { t: 'move'; ids: number[]; /** Undefined puts them at the end. */ before?: number }
	| { t: 'turn'; ids: number[]; by: number }
	| { t: 'remove'; ids: number[] }
	| { t: 'insert'; bytes: Uint8Array; count: number; before?: number }
	| { t: 'many'; ops: PdfOp[] }
	| {
			t: 'printed';
			page: number;
			id: string;
			/** Goes on top of what was changed before; nothing brings the line back as it was. */ put?: LineEdit;
			no: string;
	  }
	| { t: 'figure'; page: number; id: string; put?: PicEdit; no: string }
	| {
			t: 'blot';
			page: number;
			rects: Rect[];
			/** The pictures under them with those places painted over; null when nothing of one is left. */ pics?: Record<
				string,
				Uint8Array | null
			>;
			no: string;
	  }
	| {
			t: 'trim';
			ids: number[];
			box?: Rect;
			/** How much goes at the left, bottom, right and top, as the file has the page. */ off?: Rect;
			no: string;
	  }
	| { t: 'band'; put: Band[]; bare?: boolean }
	| { t: 'seal'; seal: Seal | null }
	| { t: 'slim'; pics: { page: number; id: string; image: Uint8Array }[]; no: string };

const withEntry = <T>(entries: Readonly<Record<string, T>> | undefined, id: string, value: T | undefined): Record<string, T> => {
	const copy = { ...entries };
	if (value) {
		copy[id] = value;
	} else {
		delete copy[id];
	}
	return copy;
};
/** Changes what is printed on a page. */
const withEdits = (model: Model, id: number, revision: string, change: (edits: Edits | undefined) => Edits): Model => ({
	...model,
	leaves: model.leaves.map(leaf => (leaf.id === id ? { ...leaf, edits: change(leaf.edits), rev: revision } : leaf)),
});
/** The document after an operation; the one before stays as it is. */
export function apply(model: Model, op: PdfOp): Model {
	switch (op.t) {
		case 'printed':
			return withEdits(model, op.page, op.no, edits => ({
				...edits,
				lines: withEntry(edits?.lines, op.id, op.put && { ...edits?.lines?.[op.id], ...op.put }),
			}));
		case 'figure':
			return withEdits(model, op.page, op.no, edits => ({
				...edits,
				pics: withEntry(edits?.pics, op.id, op.put && { ...edits?.pics?.[op.id], ...op.put }),
			}));
		case 'band':
			return { ...model, bands: op.put, bare: model.bare || op.bare };
		case 'seal':
			return { ...model, seal: op.seal };
		case 'blot':
			return withEdits(model, op.page, op.no, edits => {
				const pics = { ...edits?.pics };
				for (const [id, image] of Object.entries(op.pics ?? {})) {
					pics[id] = image ? { ...pics[id], image } : { gone: true };
				}
				return { ...edits, pics, hide: [...(edits?.hide ?? []), ...op.rects] };
			});
		case 'trim':
			return {
				...model,
				leaves: model.leaves.map(leaf => (op.ids.includes(leaf.id) ? { ...leaf, crop: op.box, off: op.off, rev: op.no } : leaf)),
			};
		case 'slim':
			return op.pics.reduce<Model>(
				(next, picture) =>
					apply(next, { t: 'figure', page: picture.page, id: picture.id, put: { image: picture.image }, no: op.no }),
				{
					...model,
					slim: true,
				},
			);
		case 'many':
			return op.ops.reduce(apply, model);
		case 'mark':
			return { ...model, marks: changedMarks(model.marks, op.put ?? [], op.drop ?? []) };
		case 'field':
			return { ...model, fields: { ...model.fields, [op.name]: { value: op.value, look: op.look } } };
		case 'gone':
			return { ...model, gone: [...model.gone, op.key] };
		case 'turn':
			return {
				...model,
				leaves: model.leaves.map(leaf => (op.ids.includes(leaf.id) ? { ...leaf, turn: (leaf.turn + op.by + 360) % 360 } : leaf)),
			};
		case 'remove': {
			const leaves = model.leaves.filter(leaf => !op.ids.includes(leaf.id));
			return leaves.length ? { ...model, leaves, marks: model.marks.filter(mark => !op.ids.includes(mark.page)) } : model;
		}
		case 'move': {
			const moved = model.leaves.filter(leaf => op.ids.includes(leaf.id));
			const rest = model.leaves.filter(leaf => !op.ids.includes(leaf.id));
			const index = op.before === undefined ? rest.length : rest.findIndex(leaf => leaf.id === op.before);
			return index < 0 ? model : { ...model, leaves: [...rest.slice(0, index), ...moved, ...rest.slice(index)] };
		}
		case 'insert':
			return withFile(model, op.count, op.before);
	}
}
/** A mark that is there already changes in its place, a new one comes last. */
function changedMarks(marks: readonly Mark[], put: readonly Mark[], drop: readonly string[]): Mark[] {
	const replacements = new Map(put.map(mark => [mark.id, mark]));
	const changed = marks
		.filter(mark => !drop.includes(mark.id))
		.map(mark => {
			const replacement = replacements.get(mark.id);
			replacements.delete(mark.id);
			return replacement ?? mark;
		});
	return [...changed, ...replacements.values()];
}
/** The pages of one more file, before the page with this id or at the end. */
function withFile(model: Model, count: number, before?: number): Model {
	const { leaves, files } = model;
	const highestId = leaves.reduce((highest, leaf) => Math.max(highest, leaf.id), 0);
	const inserted = Array.from({ length: count }, (_, page): Leaf => ({ id: highestId + 1 + page, file: files, page, turn: 0 }));
	const found = before === undefined ? -1 : leaves.findIndex(leaf => leaf.id === before);
	const index = found < 0 ? leaves.length : found;
	return { ...model, files: files + 1, leaves: [...leaves.slice(0, index), ...inserted, ...leaves.slice(index)] };
}
/** Whether a page is shown and saved otherwise than its file has it. */
export const isTouched = (model: Model, leaf: Leaf): boolean =>
	!!(leaf.rev || model.bands?.length || model.bare || (model.gone.length && model.gone.some(key => key.startsWith(`${leaf.file}:`))));
export const plainText = (text: string): boolean =>
	/^[\n\r\t\x20-\x7e\u00a1-\u00ff\u20ac\u2018-\u201e\u2022\u2013\u2014\u2026]*$/.test(text);
/** An angle between 0 and 360 degrees. */
export const positiveTurn = (angle: number): number => ((angle % 360) + 360) % 360;
export function bounds(quads: number[][]): [number, number, number, number] {
	const xValues = quads.flatMap(points => points.filter((_, index) => index % 2 === 0));
	const yValues = quads.flatMap(points => points.filter((_, index) => index % 2 === 1));
	return [Math.min(...xValues), Math.min(...yValues), Math.max(...xValues), Math.max(...yValues)];
}
const CJK = /[\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/;
/** Whether the PDF can hold these letters as text, without a font of its own: Latin ones and the signs every reader has a font for. */
export const writable = (text: string): boolean => [...text].every(letter => plainText(letter) || CJK.test(letter));
/** The text in stretches of Latin letters and of others. */
export function stretches(text: string): { plain: boolean; s: string }[] {
	const runs: { plain: boolean; s: string }[] = [];
	for (const letter of text) {
		const plain = plainText(letter);
		const last = runs[runs.length - 1];
		if (last?.plain === plain) {
			last.s += letter;
		} else {
			runs.push({ plain, s: letter });
		}
	}
	return runs;
}
/** The head of an arrow, as its three corners. */
export function arrowHead([fromX, fromY, x, y]: number[], width: number): number[] {
	const angle = Math.atan2(y - fromY, x - fromX);
	const length = 5 + width * 3;
	return [
		x - length * Math.cos(angle - 0.42),
		y - length * Math.sin(angle - 0.42),
		x,
		y,
		x - length * Math.cos(angle + 0.42),
		y - length * Math.sin(angle + 0.42),
	];
}
