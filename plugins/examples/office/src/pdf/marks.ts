import { PDFDict, PDFDocument, PDFHexString, PDFPage, PDFString } from '@cantoo/pdf-lib';
import type { Rect } from './content';
import { bounds, Mark, positiveTurn, arrowHead } from './model';
import { embedPicture, operands, pdfName, refsOf, rgbOf, twoDigits } from './objects';
import { Pens, Script } from './pens';

const SUBTYPE: Record<Mark['kind'], string> = {
	highlight: 'Highlight',
	underline: 'Underline',
	strike: 'StrikeOut',
	note: 'Text',
	text: 'FreeText',
	ink: 'Ink',
	rect: 'Square',
	ellipse: 'Circle',
	line: 'Line',
	arrow: 'Line',
	stamp: 'Stamp',
	image: 'Stamp',
};
/** How a mark looks, and what its annotation says of its kind. */
interface Drawing {
	body: string;
	rect: Rect;
	entries: Record<string, unknown>;
	resources?: Record<string, unknown>;
	/** For a drawing that stands upright on a turned page: its own box, and the way from there to the page. */ box?: number[];
	matrix?: number[];
}
const pdfDate = (date: Date): string => `D:${date.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;

/** Puts a note or marking on its page. */
export async function addMark(doc: PDFDocument, mark: Mark, page: PDFPage, pens: Pens): Promise<void> {
	const ref = doc.context.register(await annotationOf(doc, mark, page, pens));
	page.node.set(pdfName('Annots'), doc.context.obj([...refsOf(page.node, 'Annots'), ref]));
}
async function annotationOf(doc: PDFDocument, mark: Mark, page: PDFPage, pens: Pens): Promise<PDFDict> {
	const { context } = doc;
	const { body, rect, entries, resources, box, matrix } = await draw(doc, mark, pens);
	const appearance = context.register(
		context.flateStream(body, {
			Type: 'XObject',
			Subtype: 'Form',
			BBox: box ?? rect,
			...(matrix ? { Matrix: matrix } : {}),
			Resources: resources ?? {},
		} as never),
	);
	const now = pdfDate(new Date());
	return context.obj({
		Type: 'Annot',
		Subtype: SUBTYPE[mark.kind],
		Rect: rect.map(value => +value.toFixed(2)),
		C: rgbOf(mark.color),
		F: 4,
		NM: PDFString.of(`office-${mark.id}`),
		M: PDFString.of(now),
		CreationDate: PDFString.of(now),
		P: page.ref,
		...(mark.text !== undefined ? { Contents: PDFHexString.fromText(mark.text) } : {}),
		AP: { N: appearance },
		...entries,
	} as never) as unknown as PDFDict;
}
async function draw(doc: PDFDocument, mark: Mark, pens: Pens): Promise<Drawing> {
	const rect = mark.rect ?? bounds(mark.quads ?? mark.lines ?? [[0, 0]]);
	const rgb = rgbOf(mark.color).join(' ');
	switch (mark.kind) {
		case 'highlight':
		case 'underline':
		case 'strike':
			return drawTextMarking(mark, rect, rgb);
		case 'note':
			return drawNote(rect, rgb);
		case 'ink':
			return drawInk(mark, rect, rgb);
		case 'rect':
		case 'ellipse':
			return drawOutline(mark, rect, rgb);
		case 'line':
		case 'arrow':
			return drawLine(mark, rect, rgb);
		case 'text':
		case 'stamp':
		case 'image':
			return drawUpright(doc, mark, rect, rgb, pens);
	}
}

function drawTextMarking(mark: Mark, rect: Rect, rgb: string): Drawing {
	const quads = mark.quads ?? [];
	const entries = { QuadPoints: quads.flat().map(value => +value.toFixed(2)) };
	if (mark.kind === 'highlight') {
		const areas = quads.map(
			quad =>
				`${operands(quad[0], quad[1])} m ${operands(quad[2], quad[3])} l ${operands(quad[6], quad[7])} l ${operands(quad[4], quad[5])} l h f`,
		);
		return {
			body: `/G0 gs ${rgb} rg ${areas.join(' ')}`,
			rect,
			entries,
			resources: { ExtGState: { G0: { Type: 'ExtGState', BM: 'Multiply', ca: 1 } } },
		};
	}
	const share = mark.kind === 'strike' ? 0.45 : 0.08;
	const lines = quads.map(quad => {
		const height = Math.hypot(quad[0] - quad[4], quad[1] - quad[5]);
		const between = (from: number, to: number) => from + (to - from) * share;
		const start = operands(between(quad[4], quad[0]), between(quad[5], quad[1]));
		const end = operands(between(quad[6], quad[2]), between(quad[7], quad[3]));
		return `${twoDigits(Math.max(0.6, height * 0.06))} w ${start} m ${end} l S`;
	});
	return { body: `${rgb} RG ${lines.join(' ')}`, rect, entries };
}
/** A small sheet with a corner and two lines on it. */
function drawNote(rect: Rect, rgb: string): Drawing {
	const [left, bottom] = rect;
	const point = (x: number, y: number) => operands(left + x, bottom + y);
	return {
		body: `${rgb} rg 0.35 0.35 0.35 RG 0.8 w ${point(1, 5)} 16 12 re B ${point(5, 5)} m ${point(5, 1)} l ${point(9, 5)} l B 0.25 0.25 0.25 RG ${point(4, 13)} m ${point(14, 13)} l S ${point(4, 9.5)} m ${point(11, 9.5)} l S`,
		rect,
		entries: { Name: 'Comment', Open: false },
	};
}
function drawInk(mark: Mark, rect: Rect, rgb: string): Drawing {
	const lineWidth = mark.width ?? 2;
	const lines = mark.lines!;
	const paths = lines.map(line => {
		let path = `${operands(line[0], line[1])} m`;
		for (let index = 2; index < line.length; index += 2) {
			path += ` ${operands(line[index], line[index + 1])} l`;
		}
		return `${path}${line.length === 2 ? ` ${operands(line[0], line[1])} l` : ''} S`;
	});
	return {
		body: `${rgb} RG ${twoDigits(lineWidth)} w 1 J 1 j ${paths.join(' ')}`,
		rect: widened(rect, lineWidth),
		entries: { InkList: lines.map(line => line.map(value => +value.toFixed(2))), BS: { W: lineWidth } },
	};
}
const widened = ([left, bottom, right, top]: Rect, by: number): Rect => [left - by, bottom - by, right + by, top + by];

function drawOutline(mark: Mark, rect: Rect, rgb: string): Drawing {
	const lineWidth = mark.width ?? 2;
	const [left, bottom, right, top] = [rect[0] + lineWidth / 2, rect[1] + lineWidth / 2, rect[2] - lineWidth / 2, rect[3] - lineWidth / 2];
	const path = mark.kind === 'rect' ? `${operands(left, bottom, right - left, top - bottom)} re` : ellipse(left, bottom, right, top);
	const fill = mark.fill && rgbOf(mark.fill);
	return {
		body: `${fill ? `${fill.join(' ')} rg ` : ''}${rgb} RG ${twoDigits(lineWidth)} w ${path} ${fill ? 'B' : 'S'}`,
		rect,
		entries: { BS: { W: lineWidth }, ...(fill ? { IC: fill } : {}) },
	};
}
function ellipse(left: number, bottom: number, right: number, top: number): string {
	const centerX = (left + right) / 2;
	const centerY = (bottom + top) / 2;
	/* four curves that come closest to it */ const curve = 0.5523;
	return [
		`${operands(right, centerY)} m`,
		`${operands(right, centerY + (top - centerY) * curve, centerX + (right - centerX) * curve, top, centerX, top)} c`,
		`${operands(centerX - (right - centerX) * curve, top, left, centerY + (top - centerY) * curve, left, centerY)} c`,
		`${operands(left, centerY - (top - centerY) * curve, centerX - (right - centerX) * curve, bottom, centerX, bottom)} c`,
		`${operands(centerX + (right - centerX) * curve, bottom, right, centerY - (top - centerY) * curve, right, centerY)} c h`,
	].join(' ');
}
function drawLine(mark: Mark, rect: Rect, rgb: string): Drawing {
	const lineWidth = mark.width ?? 2;
	const line = mark.lines![0];
	const head = mark.kind === 'arrow' ? arrowHead(line, lineWidth) : undefined;
	const path = `${operands(line[0], line[1])} m ${operands(line[2], line[3])} l S`;
	const headPath = head ? ` ${operands(head[0], head[1])} m ${operands(head[2], head[3])} l ${operands(head[4], head[5])} l S` : '';
	return {
		body: `${rgb} RG ${twoDigits(lineWidth)} w 1 J 1 j ${path}${headPath}`,
		rect: widened(rect, lineWidth + (head ? 5 + lineWidth * 3 : 0)),
		entries: {
			L: line.map(value => +value.toFixed(2)),
			BS: { W: lineWidth },
			...(head ? { LE: ['None', 'OpenArrow'] } : {}),
		},
	};
}

const UPRIGHT: Record<number, number[]> = {
	0: [1, 0, 0, 1, 0, 0],
	90: [0, 1, -1, 0, 0, 0],
	180: [-1, 0, 0, -1, 0, 0],
	270: [0, -1, 1, 0, 0, 0],
};
/** What stands upright however the page is turned: a text, a stamp, a picture. */
async function drawUpright(doc: PDFDocument, mark: Mark, rect: Rect, rgb: string, pens: Pens): Promise<Drawing> {
	const size = mark.size ?? 12;
	const turn = positiveTurn(mark.turn ?? 0);
	const width = turn % 180 ? rect[3] - rect[1] : rect[2] - rect[0];
	const height = turn % 180 ? rect[2] - rect[0] : rect[3] - rect[1];
	const place = {
		rect,
		entries: {
			...(mark.kind === 'text' ? { DA: PDFString.of(`${rgb} rg /Helv ${size} Tf`), BS: { W: 0 } } : {}),
			...(turn ? { Rotate: turn } : {}),
		},
		box: [0, 0, width, height],
		matrix: UPRIGHT[turn],
	};
	const script = new Script(pens, { name: '', family: 'sans', bold: mark.kind === 'stamp', italic: false });
	const text = mark.text ?? '';
	if (mark.look && (mark.kind === 'image' || !script.holds(text))) {
		const image = await embedPicture(doc, mark.look);
		return { ...place, body: fullPicture(width, height), resources: { XObject: { Im0: image.ref } } };
	}
	const body = mark.kind === 'stamp' ? stampBody(text, width, height, rgb, script) : textBody(text, height, size, rgb, script);
	return { ...place, body, resources: { Font: script.fonts } };
}
/** The picture `Im0` over the whole box. */
export const fullPicture = (width: number, height: number): string => `q ${twoDigits(width)} 0 0 ${twoDigits(height)} 0 0 cm /Im0 Do Q`;
const textBody = (text: string, height: number, size: number, rgb: string, script: Script): string =>
	`BT ${rgb} rg ${twoDigits(size * 1.2)} TL 2 ${twoDigits(height - size * 0.95 - 2)} Td ${text
		.split('\n')
		.map(line => `${script.line(line, size)} T*`)
		.join(' ')} ET`;
/** A frame with round corners, and the text as large as it fits in the middle. */
function stampBody(text: string, width: number, height: number, rgb: string, script: Script): string {
	const border = Math.max(1, height * 0.05);
	const rows = text.split('\n');
	const size = Math.min(
		(height - 4 * border) / rows.length / 1.25,
		(width - 6 * border) / Math.max(0.5, ...rows.map(row => script.width(row, 1))),
	);
	const radius = height * 0.12;
	const [left, bottom, right, top] = [border / 2, border / 2, width - border / 2, height - border / 2];
	const frame = [
		`${operands(left + radius, bottom)} m`,
		`${operands(right - radius, bottom)} l ${operands(right, bottom, right, bottom + radius)} v`,
		`${operands(right, top - radius)} l ${operands(right, top, right - radius, top)} v`,
		`${operands(left + radius, top)} l ${operands(left, top, left, top - radius)} v`,
		`${operands(left, bottom + radius)} l ${operands(left, bottom, left + radius, bottom)} v h S`,
	].join(' ');
	const lines = rows.map((row, index) => {
		const x = (width - script.width(row, size)) / 2;
		const y = height / 2 + ((rows.length - 1) / 2 - index) * size * 1.25 - size * 0.35;
		return `1 0 0 1 ${operands(x, y)} Tm ${script.line(row, size)}`;
	});
	return `${rgb} RG ${rgb} rg ${twoDigits(border)} w ${frame} BT ${lines.join('')} ET`;
}
