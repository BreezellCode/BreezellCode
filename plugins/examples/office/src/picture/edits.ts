import { Problem } from '../core/problem';

/*
 * The edits of a picture are a list that is done on the picture as the file has it: nothing is encoded again
 * between two steps. `fold` says what they come to; the page draws that at the size it shows, and once more in
 * full when it is saved.
 */

/** x' = a x + c y + e, y' = b x + d y + f, as the canvas has it. */
export type Matrix = readonly [number, number, number, number, number, number];
export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** First `q`, then `p`. */
export const multiply = (p: Matrix, q: Matrix): Matrix => [
	p[0] * q[0] + p[2] * q[1],
	p[1] * q[0] + p[3] * q[1],
	p[0] * q[2] + p[2] * q[3],
	p[1] * q[2] + p[3] * q[3],
	p[0] * q[4] + p[2] * q[5] + p[4],
	p[1] * q[4] + p[3] * q[5] + p[5],
];
export const inverse = ([a, b, c, d, e, f]: Matrix): Matrix => {
	const determinant = a * d - b * c;
	return [
		d / determinant,
		-b / determinant,
		-c / determinant,
		a / determinant,
		(c * f - d * e) / determinant,
		(b * e - a * f) / determinant,
	];
};
export const transformPoint = (matrix: Matrix, x: number, y: number): [number, number] => [
	matrix[0] * x + matrix[2] * y + matrix[4],
	matrix[1] * x + matrix[3] * y + matrix[5],
];
/** How much larger things become. */
export const scaleOf = (matrix: Matrix): number => Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
/** Turned clockwise about a point. */
export const rotation = (degrees: number, x: number, y: number): Matrix => {
	const radians = (degrees * Math.PI) / 180;
	const cos = Math.cos(radians);
	const sin = Math.sin(radians);
	return [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y];
};

export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}
/** All from -100 to 100, sharpness from 0. */
export interface Light {
	brightness: number;
	contrast: number;
	saturation: number;
	warmth: number;
	sharpness: number;
	grey: boolean;
	sepia: boolean;
	invert: boolean;
}
export const PLAIN: Light = {
	brightness: 0,
	contrast: 0,
	saturation: 0,
	warmth: 0,
	sharpness: 0,
	grey: false,
	sepia: false,
	invert: false,
};
/** Something drawn over the picture, in its pixels as they were counted when it was drawn first. */
export type Mark =
	| { k: 'pen' | 'marker'; /** x, y, x, y … */ pts: number[]; color: string; width: number }
	| { k: 'line' | 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
	| ({ k: 'box' | 'ellipse'; color: string; width: number; filled?: boolean } & Box)
	| { k: 'text'; x: number; y: number; text: string; size: number; color: string }
	| ({ k: 'mosaic' | 'blur' } & Box);
/** A mark that covers something for good. */
export const isCover = (mark: Mark): mark is { k: 'mosaic' | 'blur' } & Box => mark.k === 'mosaic' || mark.k === 'blur';
export type Op = (
	| { t: 'rotate'; /** Quarter turns, clockwise. */ by: number }
	| { t: 'flip'; how: 'h' | 'v' }
	/** Turned by `turn` degrees about its middle first; `again`: in place of the crop before. */
	| ({ t: 'crop'; turn?: number; again?: boolean } & Box)
	| { t: 'resize'; w: number; h: number }
	| { t: 'light'; light: Light }
	/** A new one, or the one with this number as it is now. */
	| { t: 'draw'; id: number; mark: Mark }
	| { t: 'erase'; id: number }
	| { t: 'bare' }
	| { t: 'reset' }
	| { t: 'many'; ops: Op[] }
) & { /** Of a file with several pages. */ page?: number };

export interface Placed {
	id: number;
	mark: Mark;
	/** From the file's pixels to the picture as it was then. */
	m: Matrix;
}
export interface State {
	/** The size that the file has. */
	own: readonly [number, number];
	w: number;
	h: number;
	/** From the file's pixels to the picture. */
	m: Matrix;
	light: Light;
	marks: readonly Placed[];
	/** Without what the camera wrote into it. */
	bare: boolean;
	/** Only turned and mirrored: every pixel is as it was. */
	plain: boolean;
	/** As it was before the last crop, which can be changed as long as nothing turned the picture since. */
	before?: {
		w: number;
		h: number;
		m: Matrix;
		plain: boolean;
		crop: Box & { turn: number };
	};
}
export const MOST_SIDE = 32_767;
export const MOST_PIXELS = 16_384 * 16_384;
const refuse = (why: string): never => {
	throw new Problem('badEdit', why);
};
const finite = (...values: unknown[]) => values.every(value => typeof value === 'number' && Number.isFinite(value));

export const start = (w: number, h: number): State => ({
	own: [w, h],
	w,
	h,
	m: IDENTITY,
	light: PLAIN,
	marks: [],
	bare: false,
	plain: true,
});
export function step(state: State, op: Op): State {
	switch (op.t) {
		case 'rotate': {
			let turned = state;
			for (let turnsLeft = ((Math.round(op.by) % 4) + 4) % 4; turnsLeft > 0; turnsLeft--) {
				turned = { ...turned, w: turned.h, h: turned.w, m: multiply([0, 1, -1, 0, turned.h, 0], turned.m), before: undefined };
			}
			return turned;
		}
		case 'flip':
			return {
				...state,
				m: multiply(op.how === 'h' ? [-1, 0, 0, 1, state.w, 0] : [1, 0, 0, -1, 0, state.h], state.m),
				before: undefined,
			};
		case 'crop': {
			const base = op.again && state.before ? { ...state, ...state.before } : state;
			const turn = op.turn ?? 0;
			if (!finite(op.x, op.y, op.w, op.h, turn)) {
				refuse('crop');
			}
			const x = Math.round(op.x);
			const y = Math.round(op.y);
			const w = Math.max(1, Math.round(op.w));
			const h = Math.max(1, Math.round(op.h));
			if (!turn && !x && !y && w === base.w && h === base.h) {
				return { ...base, before: undefined };
			}
			return {
				...base,
				w,
				h,
				m: multiply([1, 0, 0, 1, -x, -y], turn ? multiply(rotation(turn, base.w / 2, base.h / 2), base.m) : base.m),
				plain: false,
				before: { w: base.w, h: base.h, m: base.m, plain: base.plain, crop: { x, y, w, h, turn } },
			};
		}
		case 'resize': {
			const w = Math.round(op.w);
			const h = Math.round(op.h);
			if (!finite(w, h) || w < 1 || h < 1 || w > MOST_SIDE || h > MOST_SIDE || w * h > MOST_PIXELS) {
				refuse('this size is not possible');
			}
			return w === state.w && h === state.h
				? state
				: { ...state, w, h, m: multiply([w / state.w, 0, 0, h / state.h, 0, 0], state.m), plain: false, before: undefined };
		}
		case 'light':
			return { ...state, light: { ...PLAIN, ...op.light } };
		case 'draw': {
			const markIndex = state.marks.findIndex(placed => placed.id === op.id);
			return {
				...state,
				marks:
					markIndex < 0
						? [...state.marks, { id: op.id, mark: op.mark, m: state.m }]
						: state.marks.map((placed, index) => (index === markIndex ? { ...placed, mark: op.mark } : placed)),
			};
		}
		case 'erase':
			return { ...state, marks: state.marks.filter(placed => placed.id !== op.id) };
		case 'bare':
			return { ...state, bare: true };
		case 'reset':
			return start(...state.own);
		case 'many':
			return op.ops.reduce(step, state);
		default:
			return refuse(String((op as { t: unknown }).t));
	}
}
export function fold(w: number, h: number, ops: readonly Op[]): State {
	return ops.reduce(step, start(w, h));
}
const same = (a: Matrix, b: Matrix) => a.every((value, index) => Math.abs(value - b[index]) < 1e-6);
export const isPlain = (light: Light): boolean => (Object.keys(PLAIN) as (keyof Light)[]).every(key => light[key] === PLAIN[key]);
/** The pixels are those of the file, in their places or turned. */
export const keepsPixels = (state: State): boolean => state.plain && isPlain(state.light) && !state.marks.length;
export const untouched = (state: State): boolean => keepsPixels(state) && same(state.m, IDENTITY) && !state.bare;

// Turned and mirrored in the way of EXIF: the eight ways to look at a picture, 1 is upright
const WAYS: readonly (readonly [number, number, number, number])[] = [
	[1, 0, 0, 1],
	[-1, 0, 0, 1],
	[-1, 0, 0, -1],
	[1, 0, 0, -1],
	[0, 1, 1, 0],
	[0, 1, -1, 0],
	[0, -1, -1, 0],
	[0, -1, 1, 0],
];
/** The orientation of a picture that had `was` and was turned as in `s` since. */
export function orientationOf(state: State, was: number): number {
	const [a, b, c, d] = multiply(state.m, [...WAYS[was - 1], 0, 0] as unknown as Matrix);
	const wayIndex = WAYS.findIndex(way => [a, b, c, d].every((value, index) => Math.round(value) === way[index]));
	return wayIndex + 1;
}

/** What the light does to a pixel: a curve that keeps black and white in their places, then one matrix (values from 0 to 1). */
export function colorTransform(light: Light): { gamma: number; matrix: number[] } {
	type Rows = number[];
	const then = (after: Rows, before: Rows): Rows => {
		const rows: Rows = [];
		for (let row = 0; row < 3; row++) {
			for (let col = 0; col < 4; col++) {
				rows.push(
					after[row * 4] * before[col] +
						after[row * 4 + 1] * before[4 + col] +
						after[row * 4 + 2] * before[8 + col] +
						(col === 3 ? after[row * 4 + 3] : 0),
				);
			}
		}
		return rows;
	};
	const R = 0.2126;
	const G = 0.7152;
	const B = 0.0722;
	const saturate = (amount: number): Rows => [
		R + (1 - R) * amount,
		G - G * amount,
		B - B * amount,
		0,
		R - R * amount,
		G + (1 - G) * amount,
		B - B * amount,
		0,
		R - R * amount,
		G - G * amount,
		B + (1 - B) * amount,
		0,
	];
	let matrix: Rows = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
	if (light.warmth) {
		const warmth = light.warmth / 100;
		matrix = then([1 + warmth * 0.18, 0, 0, 0, 0, 1 + warmth * 0.03, 0, 0, 0, 0, 1 - warmth * 0.24, 0], matrix);
	}
	if (light.saturation) {
		matrix = then(saturate(1 + light.saturation / 100), matrix);
	}
	if (light.contrast) {
		const contrast = light.contrast > 0 ? 1 + (light.contrast / 100) * 1.2 : 1 + (light.contrast / 100) * 0.8;
		const offset = (1 - contrast) / 2;
		matrix = then([contrast, 0, 0, offset, 0, contrast, 0, offset, 0, 0, contrast, offset], matrix);
	}
	if (light.grey) {
		matrix = then(saturate(0), matrix);
	}
	if (light.sepia) {
		matrix = then([0.393, 0.769, 0.189, 0, 0.349, 0.686, 0.168, 0, 0.272, 0.534, 0.131, 0], matrix);
	}
	if (light.invert) {
		matrix = then([-1, 0, 0, 1, 0, -1, 0, 1, 0, 0, -1, 1], matrix);
	}
	return { gamma: 2 ** ((-light.brightness / 100) * 1.2), matrix };
}

/** The largest box with this ratio in a picture that is turned by some degrees, about its middle: no empty corners. */
export function largestCropBox(w: number, h: number, turn: number, ratio: number): { w: number; h: number } {
	const radians = (Math.abs(turn) * Math.PI) / 180;
	const cos = Math.cos(radians);
	const sin = Math.sin(radians);
	const innerHeight = Math.min(w / (ratio * cos + sin), h / (ratio * sin + cos));
	return { w: innerHeight * ratio, h: innerHeight };
}
/** Whether a box lies on the turned picture. */
export function covers(w: number, h: number, turn: number, box: Box, slack = 0.5): boolean {
	if (!turn) {
		return box.x >= -slack && box.y >= -slack && box.x + box.w <= w + slack && box.y + box.h <= h + slack;
	}
	const toPicture = rotation(-turn, w / 2, h / 2);
	return [
		[box.x, box.y],
		[box.x + box.w, box.y],
		[box.x, box.y + box.h],
		[box.x + box.w, box.y + box.h],
	].every(([x, y]) => {
		const [innerX, innerY] = transformPoint(toPicture, x, y);
		return innerX >= -slack && innerY >= -slack && innerX <= w + slack && innerY <= h + slack;
	});
}
