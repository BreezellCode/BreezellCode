import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFObject, PDFRef, PDFStream } from '@cantoo/pdf-lib';
import {
	inverseOf,
	boxOf,
	commands,
	contentOf,
	corners,
	dictOf,
	Faces,
	Gap,
	Glyph,
	inherited,
	Matrix,
	meets,
	multiply,
	Name,
	transformPoint,
	IDENTITY,
	Part,
	Pic,
	read,
	Read,
	Rect,
	rectOf,
	Show,
	within,
} from './content';
import { Code, hexOf } from './face';
import { embedPicture, pdfName, rgbOf } from './objects';
import { Pen, Pens } from './pens';

/** Changes to what is printed on a page: its lines of text, its pictures, places that are blotted out. The parts that are not touched keep their bytes. */
export interface LineEdit {
	text?: string;
	dx?: number;
	dy?: number;
	size?: number;
	color?: string;
	bold?: boolean;
	italic?: boolean;
	gone?: boolean;
}
export interface PicEdit {
	/** From the unit square to the page. */ m?: Matrix;
	image?: Uint8Array;
	gone?: boolean;
}
export interface Edits {
	readonly lines?: Readonly<Record<string, LineEdit>>;
	readonly pics?: Readonly<Record<string, PicEdit>>;
	/** Blotted out: what was there is taken from the file. */ readonly hide?: readonly Rect[];
}
export interface LineInfo {
	id: string;
	text: string;
	/** Upper left, upper right, lower left, lower right. */ quad: number[];
	size: number;
	color: string;
	bold: boolean;
	italic: boolean;
	family: string;
	name: string;
	/** Its letters cannot be read, only moved or taken away. */ odd?: boolean;
	edited?: boolean;
}
export interface PicInfo {
	id: string;
	m: Matrix;
	w: number;
	h: number;
	/** Which picture of the file it is, and how many bytes it takes. */ ref?: string;
	size: number;
}
export interface Info {
	lines: LineInfo[];
	pics: PicInfo[];
	/** Why there is nothing to change: the page is a picture, or text runs from top to bottom. */ why?: 'scan' | 'vertical' | 'long';
}

const threeDigits = (value: number): string => String(+value.toFixed(3));
const fiveDigits = (value: number): string => String(+value.toFixed(5));
/** A letter of a line; without a show it is a gap that reads as a space. */
interface Cell {
	text: string;
	start: number;
	width: number;
	show?: Show;
	glyph?: Glyph;
}
interface Row {
	id: string;
	path: string;
	cells: Cell[];
	origin: [number, number];
	ux: number;
	uy: number;
	size: number;
	twins: Row[];
}

/** The shows put together to lines as one reads them. */
export function rowsOf(content: Read): Row[] {
	const rows: Row[] = [];
	for (const show of content.shows) {
		if (show.mode === 3 || show.mode === 7 || !show.size) {
			continue;
		}
		const { m: matrix } = show;
		const height = Math.hypot(matrix[2], matrix[3]) * Math.abs(show.size);
		const scaleX = Math.hypot(matrix[0], matrix[1]);
		if (!(height > 0.5) || !scaleX) {
			continue;
		}
		const alongX = matrix[0] / scaleX;
		const alongY = matrix[1] / scaleX;
		let row: Row | undefined;
		for (const glyph of show.glyphs) {
			const [x, y] = transformPoint(matrix, glyph.x, show.rise);
			const width = glyph.width * scaleX;
			const endOf = (cell: Cell) => cell.start + cell.width;
			const positionIn = (candidate: Row): number | undefined => {
				if (
					candidate.path !== show.path ||
					candidate.ux * alongX + candidate.uy * alongY < 0.9998 ||
					Math.min(candidate.size, height) / Math.max(candidate.size, height) < 0.6
				) {
					return undefined;
				}
				const dx = x - candidate.origin[0];
				const dy = y - candidate.origin[1];
				const start = dx * alongX + dy * alongY;
				const away = Math.abs(dy * alongX - dx * alongY);
				const gap = start - endOf(candidate.cells[candidate.cells.length - 1]);
				return away < 0.2 * Math.min(candidate.size, height) && gap > -0.45 * height && gap < 1.05 * height ? start : undefined;
			};
			let start = row && positionIn(row);
			if (start === undefined) {
				row = undefined;
				for (let index = rows.length - 1; index >= 0 && index > rows.length - 60; index--) {
					start = positionIn(rows[index]);
					if (start !== undefined) {
						row = rows[index];
						break;
					}
				}
			}
			if (!row) {
				row = {
					id: `${show.path}${show.at}.${show.glyphs.indexOf(glyph)}`,
					path: show.path,
					cells: [],
					origin: [x, y],
					ux: alongX,
					uy: alongY,
					size: height,
					twins: [],
				};
				rows.push(row);
				start = 0;
			}
			const previous = row.cells[row.cells.length - 1];
			const letter = glyph.text || '\ufffd';
			const gap = previous ? start! - endOf(previous) : 0;
			const wordGap = /[\u2e80-\u9fff\uff00-\uffef]/.test((previous?.text ?? '') + letter) ? 0.4 : 0.17;
			if (previous && gap > wordGap * height && !/\s$/.test(previous.text) && !/^\s/.test(letter)) {
				row.cells.push({ text: ' ', start: endOf(previous), width: gap });
			}
			row.cells.push({ text: letter, start: start!, width, show, glyph });
		}
	}
	return withoutTwins(rows);
}
/** Text that is printed twice to look bold is one line. */
function withoutTwins(rows: Row[]): Row[] {
	const seen = new Map<string, Row[]>();
	const lines: Row[] = [];
	for (const row of rows) {
		const text = row.cells.map(cell => cell.text).join('');
		if (!text.trim()) {
			continue;
		}
		const twin = seen
			.get(text)
			?.find(
				earlier =>
					earlier.path === row.path &&
					Math.hypot(earlier.origin[0] - row.origin[0], earlier.origin[1] - row.origin[1]) < 0.12 * row.size,
			);
		if (twin) {
			twin.twins.push(row);
			continue;
		}
		lines.push(row);
		seen.set(text, [...(seen.get(text) ?? []), row]);
	}
	return lines;
}

/** Letters that are written with one font of one show. `pushedBy`: how far they were pushed along the line; `start`: where new ones begin. */
interface Run {
	show: Show;
	pen?: Pen;
	m: Matrix;
	cells: { c: Code; x: number; w: number }[];
	pushedBy?: number;
	start?: number;
}
interface Laid {
	runs: Run[];
	text: string;
	width: number;
	size: number;
	origin: [number, number];
	/** Letters that no font here has. */ missing: string;
}
/** The line as it is after an edit. What stays of its text keeps its letters and places; new letters look like the ones beside them. */
function lay(row: Row, edit: LineEdit, pens?: Pens): Laid {
	const cells = row.cells;
	const last = cells[cells.length - 1];
	const text = edit.text ?? cells.map(cell => cell.text).join('');
	const restyle = edit.bold !== undefined || edit.italic !== undefined;
	let kept = 0;
	let keptAfter = cells.length;
	let from = 0;
	let to = text.length;
	if (!restyle) {
		while (kept < keptAfter && from < to && text.startsWith(cells[kept].text, from)) {
			from += cells[kept++].text.length;
		}
		while (keptAfter > kept && cells[keptAfter - 1].text.length <= to - from && text.endsWith(cells[keptAfter - 1].text, to)) {
			to -= cells[--keptAfter].text.length;
		}
	}
	const isShown = (cell: Cell) => cell.show;
	const { show: model } = (cells.slice(kept, keptAfter).find(isShown) ??
		cells.slice(0, kept).reverse().find(isShown) ??
		cells.slice(keptAfter).find(isShown))! as {
		show: Show;
	};
	const scaleX = Math.hypot(model.m[0], model.m[1]);
	const runs: Run[] = [];
	const pushed = (matrix: Matrix, distance: number): Matrix => [
		matrix[0],
		matrix[1],
		matrix[2],
		matrix[3],
		matrix[4] + distance * row.ux,
		matrix[5] + distance * row.uy,
	];
	const keepCell = (cell: Cell, distance: number): void => {
		if (!cell.show || !cell.glyph) {
			return;
		}
		const run = runs[runs.length - 1];
		const letter = { c: cell.glyph, x: cell.glyph.x, w: cell.glyph.width };
		if (run?.show === cell.show && run.pushedBy === distance) {
			run.cells.push(letter);
		} else {
			runs.push({ show: cell.show, m: pushed(cell.show.m, distance), cells: [letter], pushedBy: distance });
		}
	};
	cells.slice(0, kept).forEach(cell => keepCell(cell, 0));
	const begin = kept < cells.length ? cells[kept].start : last.start + last.width;
	const modelStart = (model.m[4] - row.origin[0]) * row.ux + (model.m[5] - row.origin[1]) * row.uy;
	const scale = (model.size * model.stretch) / 1000;
	const style = {
		...model.face.style,
		...(edit.bold === undefined ? {} : { bold: edit.bold }),
		...(edit.italic === undefined ? {} : { italic: edit.italic }),
	};
	let end = begin;
	let missing = '';
	for (const letter of text.slice(from, to)) {
		let code = restyle ? undefined : model.face.write(letter);
		let pen: Run['pen'];
		if (!code) {
			const found = pens?.of(letter, style);
			if (found) {
				code = found.code(letter);
				pen = found;
			} else {
				if (pens) {
					missing += letter;
					continue;
				}
				code = { code: 0, byteCount: 1, text: letter, width: /[\u2e80-\uffef]/.test(letter) ? 1000 : 500 };
			}
		}
		const width = code.width * scale;
		const run = runs[runs.length - 1];
		if (run?.start !== undefined && run.pen?.ref === pen?.ref) {
			run.cells.push({ c: code, x: (end - run.start) / scaleX, w: width });
		} else {
			runs.push({ show: model, pen, m: pushed(model.m, end - modelStart), cells: [{ c: code, x: 0, w: width }], start: end });
		}
		end += (width + model.space * model.stretch) * scaleX;
	}
	const shift = keptAfter < cells.length ? end - cells[keptAfter].start : 0;
	const grow = edit.size ? edit.size / row.size : 1;
	const [originX, originY] = row.origin;
	cells.slice(keptAfter).forEach(cell => keepCell(cell, shift));
	const edited: Matrix = [grow, 0, 0, grow, originX * (1 - grow) + (edit.dx ?? 0), originY * (1 - grow) + (edit.dy ?? 0)];
	return {
		runs: runs.map(run => ({ ...run, m: multiply(run.m, edited) })),
		text,
		width: (keptAfter < cells.length ? last.start + last.width + shift : end) * grow,
		size: row.size * grow,
		origin: [originX + (edit.dx ?? 0), originY + (edit.dy ?? 0)],
		missing,
	};
}
/** The first show of a line; a line never begins with a gap. */
const firstShow = (row: Row): Show => row.cells[0].show!;
/** The corners of a line: upper left, upper right, lower left, lower right. */
function quadOf(row: Row, { origin, width, size }: Pick<Laid, 'origin' | 'width' | 'size'>): number[] {
	const { face, m: matrix } = firstShow(row);
	const { ux: alongX, uy: alongY } = row;
	const height = (matrix[3] * alongX - matrix[2] * alongY < 0 ? -1 : 1) * size;
	const pointAt = (x: number, y: number) => [origin[0] + alongX * x - alongY * y, origin[1] + alongY * x + alongX * y];
	return [
		...pointAt(0, face.ascent * height),
		...pointAt(width, face.ascent * height),
		...pointAt(0, face.descent * height),
		...pointAt(width, face.descent * height),
	].map(value => +value.toFixed(2));
}
const boxOfQuad = (quad: number[]): Rect =>
	boxOf([
		[quad[0], quad[1]],
		[quad[2], quad[3]],
		[quad[4], quad[5]],
		[quad[6], quad[7]],
	]);
/** Whether a letter lies under one of the places. */
const isUnder = (show: Show, glyph: Glyph, hidden: readonly Rect[]): boolean => {
	const { face } = show;
	const size = Math.abs(show.size);
	const box = boxOf(
		corners(
			show.m,
			glyph.x,
			show.rise + face.descent * size,
			glyph.x + Math.max(glyph.width, 0.02 * size),
			show.rise + face.ascent * size * 0.8,
		),
	);
	const insetX = (box[2] - box[0]) * 0.12;
	const insetY = (box[3] - box[1]) * 0.12;
	return hidden.some(rect => meets([box[0] + insetX, box[1] + insetY, box[2] - insetX, box[3] - insetY], rect));
};

/** What can be changed on a page, as it is with the edits done so far. */
export function infoOf(page: PDFDict, faces: Faces, edits: Edits = {}): Info {
	const content = read(page, faces);
	const hidden = edits.hide ?? [];
	const info: Info = { lines: [], pics: [] };
	for (const row of rowsOf(content)) {
		const edit = edits.lines?.[row.id];
		if (edit?.gone) {
			continue;
		}
		const laid = lay(row, edit ?? {});
		const show = firstShow(row);
		const { style } = show.face;
		const visible = hidden.length
			? laid.runs
					.map(run =>
						run.cells
							.filter(cell => !isUnder({ ...run.show, m: run.m }, { ...cell.c, x: cell.x, width: cell.w, step: 0 }, hidden))
							.map(cell => cell.c.text)
							.join(''),
					)
					.join('')
			: laid.text;
		if (hidden.length && !visible.trim()) {
			continue;
		}
		const readable = row.cells.filter(cell => cell.text !== '\ufffd').length;
		info.lines.push({
			id: row.id,
			text: hidden.length && visible.length < laid.text.replace(/ /g, '').length ? visible : laid.text,
			quad: quadOf(row, laid),
			size: +laid.size.toFixed(2),
			color: edit?.color ?? show.ink.hex,
			bold: edit?.bold ?? style.bold,
			italic: edit?.italic ?? style.italic,
			family: style.family,
			name: style.name.replace(/^[A-Z]{6}\+/, ''),
			...(readable < row.cells.length / 2 ? { odd: true } : {}),
			...(edit ? { edited: true } : {}),
		});
	}
	for (const pic of content.pics) {
		const id = `${pic.path}${pic.at}`;
		const edit = edits.pics?.[id];
		if (!edit?.gone && Math.abs(pic.m[0] * pic.m[3] - pic.m[1] * pic.m[2]) > 1) {
			const file = pic.ref && page.context.lookup(pic.ref);
			info.pics.push({
				id,
				m: edit?.m ?? pic.m,
				w: pic.w,
				h: pic.h,
				ref: edit?.image ? `${id} new` : pic.ref && String(pic.ref),
				size: edit?.image?.length ?? (file instanceof PDFStream ? file.getContentsSize() : 0),
			});
		}
	}
	if (!info.lines.length) {
		info.why = (content.stoppedBecause as Info['why']) ?? (content.pics.length || content.shows.length ? 'scan' : undefined);
	} else if (content.stoppedBecause === 'long') {
		info.why = 'long';
	}
	return info;
}

/** The new writing of one content. */
class Patch {
	/** Operators that are written otherwise, by their number; an empty text takes one away. */ readonly cuts = new Map<number, string>();
	readonly adds = new Map<number, string[]>();
	private readonly more: Record<'Font' | 'XObject', Map<string, PDFObject>> = { Font: new Map(), XObject: new Map() };
	constructor(readonly part: Part) {}
	/** A name for something that is used here. */
	name(kind: 'Font' | 'XObject', ref: PDFRef): string {
		const name = `Of${kind[0]}${ref.objectNumber}`;
		this.more[kind].set(name, ref);
		return name;
	}
	/** Writes a show without some of its letters. */
	less(show: Show, gone: (g: Glyph) => boolean): void {
		const { commands: cmds } = this.part;
		const command = cmds[show.at];
		this.cuts.set(show.at, without(show, gone, command.op, command.args));
		if (show.told === undefined) {
			return;
		}
		const [tag, properties] = cmds[show.told].args;
		const id = properties instanceof Map ? properties.get('MCID') : undefined;
		this.cuts.set(
			show.told,
			`/${tag instanceof Name ? escaped(tag.text) : 'Span'} ${typeof id === 'number' ? `<</MCID ${id}>> BDC` : 'BMC'}`,
		);
	}
	add(at: number, text: string): void {
		const list = this.adds.get(at);
		if (list) {
			list.push(text);
		} else {
			this.adds.set(at, [text]);
		}
	}
	get busy(): boolean {
		return this.cuts.size + this.adds.size > 0;
	}
	bytes(): Uint8Array {
		const { bytes, commands: cmds } = this.part;
		const parts: Uint8Array[] = [];
		let from = 0;
		const write = (text: string) => parts.push(Buffer.from(`\n${text}\n`, 'latin1'));
		for (const [index, command] of cmds.entries()) {
			const replacement = this.cuts.get(index);
			const additions = this.adds.get(index);
			if (replacement === undefined && !additions) {
				continue;
			}
			parts.push(bytes.subarray(from, replacement === undefined ? command.to : command.from));
			if (replacement) {
				write(replacement);
			}
			additions?.forEach(write);
			from = command.to;
		}
		parts.push(bytes.subarray(from));
		if (this.adds.has(-1)) {
			parts.unshift(Buffer.from('q\n'));
			write('Q '.repeat(this.part.open + 1));
			this.adds.get(-1)!.forEach(write);
		}
		return Buffer.concat(parts);
	}
	resources(context: PDFContext): PDFDict {
		const resources = this.part.resources.clone(context);
		for (const kind of ['Font', 'XObject'] as const) {
			if (!this.more[kind].size) {
				continue;
			}
			const dict = dictOf(this.part.resources, kind)?.clone(context) ?? (context.obj({}) as unknown as PDFDict);
			for (const [name, ref] of this.more[kind]) {
				dict.set(pdfName(name), ref);
			}
			resources.set(pdfName(kind), dict);
		}
		return resources;
	}
}
type Patches = (path: string) => Patch;
/** Pictures and inner contents that a page showed and does not show any more. Their names are still in the lists of what its contents may use. */
export const left = new WeakMap<PDFDocument, Set<string>>();
/** Puts the changed contents in the place of the old ones, the inner ones first. Contents that other pages show too are not touched: this page gets its own. */
function settle(doc: PDFDocument, page: PDFDict, content: Read, patches: Map<string, Patch>, patchOf: Patches): void {
	const { context } = doc;
	const unused = left.get(doc) ?? new Set<string>();
	left.set(doc, unused);
	for (const patch of patches.values()) {
		const objects = dictOf(patch.part.resources, 'XObject');
		for (const index of patch.cuts.keys()) {
			const {
				op: operator,
				args: [name],
			} = patch.part.commands[index];
			const ref = operator === 'Do' && name instanceof Name ? objects?.get(pdfName(name.text)) : undefined;
			if (ref instanceof PDFRef) {
				unused.add(ref.tag);
			}
		}
	}
	for (const path of [...content.parts.keys()].sort((first, second) => second.length - first.length)) {
		const patch = patches.get(path);
		if (!patch?.busy || !path) {
			continue;
		}
		const { form, shownBy: shownBy } = patch.part;
		const dict = form!.dict.clone(context);
		for (const key of ['Length', 'Filter', 'DecodeParms']) {
			dict.delete(pdfName(key));
		}
		dict.set(pdfName('Resources'), patch.resources(context));
		const stream = context.flateStream(patch.bytes());
		for (const [key, value] of dict.entries()) {
			stream.dict.set(key, value);
		}
		const outer = patchOf(shownBy!.path);
		outer.cuts.set(shownBy!.at, `/${outer.name('XObject', context.register(stream))} Do`);
	}
	const pagePatch = patches.get('');
	if (pagePatch?.busy) {
		page.set(pdfName('Contents'), context.register(context.flateStream(pagePatch.bytes())));
		page.set(pdfName('Resources'), pagePatch.resources(context));
	}
}
const cutOff = (box: Rect, clip?: Rect): number =>
	clip ? Math.max(0, clip[0] - box[0], clip[1] - box[1], box[2] - clip[2], box[3] - clip[3]) : 0;
/** Where something goes that was at this place: right there, or further on when it would be cut off there. */
function gapFor(part: Part, at: number, box: Rect, oldBox: Rect): Gap | undefined {
	const later = part.gaps.filter(gap => gap.at >= at);
	const nearest = later[0];
	if (nearest && cutOff(box, nearest.clip) <= Math.max(1, cutOff(oldBox, nearest.clip) + 0.5)) {
		return nearest;
	}
	return later.find(gap => gap.ends && cutOff(box, gap.clip) <= 1);
}

/** The show without some of its letters; what follows stays where it is. */
function without(show: Show, gone: (g: Glyph) => boolean, operator: string, operands: readonly unknown[]): string {
	const scale = (show.size * show.stretch) / 1000;
	if (!scale) {
		return '';
	}
	const items: string[] = [];
	let pos = 0;
	let hex = '';
	const endRun = () => {
		if (hex) {
			items.push(`<${hex}>`);
			hex = '';
		}
	};
	const jumpTo = (target: number) => {
		const distance = (pos - target) / scale;
		if (Math.abs(distance) > 0.05) {
			endRun();
			items.push(threeDigits(distance));
		}
		pos = target;
	};
	for (const glyph of show.glyphs) {
		if (gone(glyph)) {
			continue;
		}
		jumpTo(glyph.x);
		hex += hexOf(glyph);
		pos += glyph.step;
	}
	jumpTo(show.end);
	endRun();
	const first = operator === "'" ? 'T* ' : operator === '"' ? `${Number(operands[0])} Tw ${Number(operands[1])} Tc T* ` : '';
	return `${first}${items.length ? `[${items.join(' ')}] TJ` : ''}`;
}
/** Text written anew, at a place where these measures hold. */
function written(laid: Laid, gap: Gap, base: Matrix, patch: Patch, color?: string): string {
	const inverse = inverseOf(multiply(gap.ctm, base));
	if (!inverse) {
		return '';
	}
	let content = '';
	for (const run of laid.runs) {
		const { show } = run;
		const matrix = multiply(run.m, inverse);
		const scale = (show.size * show.stretch) / 1000;
		const font = run.pen ? patch.name('Font', run.pen.ref) : show.font;
		const items: string[] = [];
		let pos = run.cells[0].x;
		let hex = '';
		const start = multiply(run.pen?.lean ? [1, 0, 0.21, 1, pos, 0] : [1, 0, 0, 1, pos, 0], matrix);
		const heavy = run.pen?.heavy && show.mode === 0 ? (color ?? show.ink.hex) : '';
		for (const cell of run.cells) {
			const distance = (pos - cell.x) / scale;
			if (Math.abs(distance) > 0.5) {
				if (hex) {
					items.push(`<${hex}>`);
					hex = '';
				}
				items.push(threeDigits(distance));
				pos = cell.x;
			}
			hex += hexOf(cell.c);
			pos += cell.w;
		}
		if (hex) {
			items.push(`<${hex}>`);
		}
		const fill = color ? rgbOf(color).join(' ') : '';
		content += `q ${gap.ends ? show.ink.gs.join(' ') : ''} BT ${color ? `${fill} rg ${fill} RG` : show.ink.raw} ${heavy ? `${rgbOf(heavy).join(' ')} RG ${fiveDigits(show.size * 0.028)} w 2` : show.mode} Tr 0 Tc 0 Tw ${threeDigits(show.stretch * 100)} Tz ${threeDigits(show.rise)} Ts /${escaped(font)} ${fiveDigits(show.size)} Tf ${start.map(fiveDigits).join(' ')} Tm [${items.join(' ')}] TJ ET Q\n`;
	}
	return content;
}
const escaped = (name: string): string => name.replace(/[^\w.+,-]/g, sign => `#${sign.charCodeAt(0).toString(16).padStart(2, '0')}`);

const imagesOf = new WeakMap<PDFDocument, Map<Uint8Array, PDFRef>>();
/** A picture as an object of the file; one that stands on many pages is there once. */
async function embedImage(doc: PDFDocument, bytes: Uint8Array): Promise<PDFRef> {
	const images = imagesOf.get(doc) ?? new Map<Uint8Array, PDFRef>();
	imagesOf.set(doc, images);
	let ref = images.get(bytes);
	if (!ref) {
		ref = (await embedPicture(doc, bytes)).ref;
		images.set(bytes, ref);
	}
	return ref;
}
/** Does the edits on a page. Returns the letters that could not be written with any font. */
export async function change(doc: PDFDocument, page: PDFDict, edits: Edits, faces: Faces, pens: Pens): Promise<string> {
	let missing = '';
	if (Object.keys(edits.lines ?? {}).length || Object.keys(edits.pics ?? {}).length) {
		const content = read(page, faces);
		const images = new Map<string, PDFRef>();
		for (const [id, pic] of Object.entries(edits.pics ?? {})) {
			if (pic.image) {
				images.set(id, await embedImage(doc, pic.image));
			}
		}
		withPatches(doc, page, content, patchOf => {
			missing = changeLines(content, edits.lines ?? {}, pens, patchOf);
			for (const pic of content.pics) {
				const id = `${pic.path}${pic.at}`;
				const edit = edits.pics?.[id];
				if (edit) {
					place(patchOf(pic.path), pic, edit, images.get(id));
				}
			}
		});
	}
	if (edits.hide?.length) {
		blotOut(doc, page, edits.hide);
		removeTraces(doc, page, edits.hide);
	}
	return missing;
}
function withPatches(doc: PDFDocument, page: PDFDict, content: Read, work: (patchOf: Patches) => void): void {
	const patches = new Map<string, Patch>();
	const patchOf = (path: string): Patch => {
		let patch = patches.get(path);
		if (!patch) {
			patch = new Patch(content.parts.get(path)!);
			patches.set(path, patch);
		}
		return patch;
	};
	work(patchOf);
	settle(doc, page, content, patches, patchOf);
}
/** Takes the letters of the edited lines out and writes the lines anew. */
function changeLines(content: Read, edits: Readonly<Record<string, LineEdit>>, pens: Pens, patchOf: Patches): string {
	let missing = '';
	const dropped = new Map<Show, Set<Glyph>>();
	const replaced: [Row, Laid, LineEdit][] = [];
	for (const row of rowsOf(content)) {
		const edit = edits[row.id];
		if (!edit) {
			continue;
		}
		for (const cell of [row, ...row.twins].flatMap(twin => twin.cells)) {
			if (cell.show && cell.glyph) {
				const glyphs = dropped.get(cell.show) ?? new Set<Glyph>();
				glyphs.add(cell.glyph);
				dropped.set(cell.show, glyphs);
			}
		}
		if (!edit.gone) {
			const laid = lay(row, edit, pens);
			missing += laid.missing;
			replaced.push([row, laid, edit]);
		}
	}
	for (const [show, glyphs] of dropped) {
		patchOf(show.path).less(show, glyph => glyphs.has(glyph));
	}
	for (const [row, laid, edit] of replaced) {
		const patch = patchOf(row.path);
		const firstCommand = Math.min(...row.cells.flatMap(cell => (cell.show ? [cell.show.at] : [])));
		const gap = gapFor(patch.part, firstCommand, boxOfQuad(quadOf(row, laid)), boxOfQuad(quadOf(row, lay(row, {}))));
		const content = written(laid, gap ?? { at: -1, ctm: IDENTITY, deep: 0, ends: true }, patch.part.base, patch, edit.color);
		patch.add(gap?.at ?? -1, content);
	}
	return missing;
}
/** Takes away what lies under the places, and paints them black. */
function blotOut(doc: PDFDocument, page: PDFDict, hidden: readonly Rect[]): void {
	const content = read(page, new Faces());
	withPatches(doc, page, content, patchOf => {
		for (const show of content.shows) {
			if (show.glyphs.some(glyph => isUnder(show, glyph, hidden))) {
				patchOf(show.path).less(show, glyph => isUnder(show, glyph, hidden));
			}
		}
		for (const line of content.lines) {
			if (hidden.some(rect => within(line.box, rect))) {
				const patch = patchOf(line.path);
				for (let index = line.from; index <= line.to; index++) {
					patch.cuts.set(index, '');
				}
			}
		}
		const areas = hidden.map(
			([left, bottom, right, top]) => `${[left, bottom, right - left, top - bottom].map(threeDigits).join(' ')} re`,
		);
		patchOf('').add(-1, `q 0 g ${areas.join(' ')} f Q`);
	});
}
/** A picture at its new place, with its new look. */
function place(patch: Patch, pic: Pic, edit: PicEdit, image?: PDFRef): void {
	if (edit.gone) {
		patch.cuts.set(pic.at, '');
		return;
	}
	const { commands: cmds, bytes, base } = patch.part;
	const command = cmds[pic.at];
	const drawing = image
		? `/${patch.name('XObject', image)} Do`
		: Buffer.from(bytes.buffer, bytes.byteOffset + command.from, command.to - command.from).toString('latin1');
	const matrix = edit.m ?? pic.m;
	const drawAt = (ctm: Matrix, state = ''): string => {
		const inverse = inverseOf(ctm);
		return inverse ? `q ${state} ${multiply(matrix, inverse).map(fiveDigits).join(' ')} cm ${drawing} Q` : '';
	};
	if (!edit.m) {
		patch.cuts.set(pic.at, drawing);
		return;
	}
	const box = boxOf(corners(matrix));
	const nearest = patch.part.gaps.find(gap => gap.at >= pic.at);
	const clip = nearest?.clip;
	const isCutOff = cutOff(box, clip) > Math.max(1, cutOff(boxOf(corners(pic.m)), clip) + 0.5);
	const gap = isCutOff ? patch.part.gaps.find(other => other.at >= pic.at && other.ends && cutOff(box, other.clip) <= 1) : undefined;
	if (!isCutOff) {
		patch.cuts.set(pic.at, drawAt(pic.m));
		return;
	}
	patch.cuts.set(pic.at, '');
	patch.add(gap?.at ?? -1, drawAt(multiply(gap?.ctm ?? IDENTITY, base), `${pic.ink.gs.join(' ')} ${pic.mask ? pic.ink.raw : ''}`));
}
/** Takes away what else tells of the places that were blotted out: notes and fields there, small pictures of the page, other programs' copies, and spoken texts. */
function removeTraces(doc: PDFDocument, page: PDFDict, hidden: readonly Rect[]): void {
	const { context } = doc;
	const annotations = page.lookup(pdfName('Annots'));
	if (annotations instanceof PDFArray) {
		const kept = annotations.asArray().filter(item => {
			const annotation = item instanceof PDFRef ? context.lookup(item) : item;
			const rect = annotation instanceof PDFDict ? annotation.lookup(pdfName('Rect')) : undefined;
			if (!(rect instanceof PDFArray) || rect.size() < 4) {
				return true;
			}
			const box = rectOf(rect.asArray().map(number => Number(String(number))));
			return !hidden.some(hiddenRect => meets(box, hiddenRect));
		});
		page.set(pdfName('Annots'), context.obj(kept as never));
	}
	for (const key of ['Thumb', 'PieceInfo', 'Metadata']) {
		page.delete(pdfName(key));
	}
	const pageRef = context.getObjectRef(page);
	for (const [, object] of context.enumerateIndirectObjects()) {
		if (object instanceof PDFDict && object.has(pdfName('Pg')) && object.get(pdfName('Pg')) === pageRef) {
			for (const key of ['ActualText', 'Alt', 'E']) {
				object.delete(pdfName(key));
			}
		}
	}
}
/** Something laid over the whole of a page or under it, which can be found and taken away again. */
export const OWN = pdfName('OfficeBand');
export function wrap(
	doc: PDFDocument,
	page: PDFDict,
	over: string,
	behind: string,
	fonts: Record<string, PDFObject>,
	more: { XObject?: Record<string, PDFObject>; ExtGState?: Record<string, PDFObject> } = {},
): void {
	const { context } = doc;
	const contents = page.get(pdfName('Contents'));
	const contentList = page.lookup(pdfName('Contents'));
	const refs: PDFObject[] = contentList instanceof PDFArray ? contentList.asArray() : contents ? [contents] : [];
	const registerStream = (text: string, marksOwn = true): PDFRef => {
		const stream = context.flateStream(text);
		if (marksOwn) {
			stream.dict.set(OWN, context.obj(true));
		}
		return context.register(stream);
	};
	const openStates = openStatesOf(page);
	page.set(
		pdfName('Contents'),
		context.obj([
			...(behind ? [registerStream(`q ${behind} Q\n`)] : []),
			...(over ? [registerStream('q\n'), ...refs, registerStream(`\n${'Q '.repeat(openStates + 1)}\nq ${over} Q\n`)] : refs),
		] as never),
	);
	const inheritedResources = inherited(page, 'Resources');
	const resources = inheritedResources instanceof PDFDict ? inheritedResources.clone(context) : (context.obj({}) as unknown as PDFDict);
	for (const [kind, additions] of Object.entries({ Font: fonts, ...more })) {
		if (!additions || !Object.keys(additions).length) {
			continue;
		}
		const dict = dictOf(resources, kind)?.clone(context) ?? (context.obj({}) as unknown as PDFDict);
		for (const [name, value] of Object.entries(additions)) {
			dict.set(pdfName(name), value);
		}
		resources.set(pdfName(kind), dict);
	}
	page.set(pdfName('Resources'), resources);
}
/** Whether there is something on a page that `wrap` put there. */
export const wrapped = (page: PDFDict): boolean => {
	const contents = page.lookup(pdfName('Contents'));
	return (
		contents instanceof PDFArray &&
		contents.asArray().some((_, index) => {
			const stream = contents.lookup(index);
			return stream instanceof PDFStream && stream.dict.has(OWN);
		})
	);
};
/** Takes away what `wrap` put on a page earlier. True when there was something. */
export function unwrap(page: PDFDict): boolean {
	const contents = page.lookup(pdfName('Contents'));
	if (!(contents instanceof PDFArray)) {
		return false;
	}
	const kept = contents.asArray().filter((_, index) => {
		const stream = contents.lookup(index);
		return !(stream instanceof PDFStream && stream.dict.has(OWN));
	});
	if (kept.length === contents.size()) {
		return false;
	}
	page.set(pdfName('Contents'), page.context.obj(kept as never));
	return true;
}
/** How many states a page leaves open at its end. */
const openStatesOf = (page: PDFDict): number => {
	let count = 0;
	for (const command of commands(contentOf(page))) {
		if (command.op === 'q') {
			count++;
		} else if (command.op === 'Q' && count) {
			count--;
		}
	}
	return count;
};
