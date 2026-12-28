import { colorTransform, Light } from '../picture/edits';

/*
 * Light and colour without the filters of a canvas, which Safari does not have: worked out point by
 * point, with the same numbers that the filters are made from.
 */

/** Asked each time: it is a matter of the engine, and cheap. */
export const hasFilters = (): boolean => 'filter' in CanvasRenderingContext2D.prototype;

const SIDES = 3;
/** The weights of the points beside one, from itself on; together with their mirror images they come to 1. */
function weightsOf(blur: number): Float32Array {
	const weights = Float32Array.from({ length: Math.ceil(blur * SIDES) + 1 }, (_, away) => Math.exp((-away * away) / (2 * blur * blur)));
	const all = weights.reduce((sum, weight, away) => sum + weight * (away ? 2 : 1), 0);
	return weights.map(weight => weight / all);
}
/** Mixes each point with those beside it, along the lines (`along` is 4) or down the columns; what cannot be seen does not count. */
function blurred(from: Uint8ClampedArray, to: Uint8ClampedArray, length: number, along: number, weights: Float32Array): void {
	const reach = weights.length - 1;
	const lines = from.length / 4 / length;
	const across = along === 4 ? length * 4 : 4;
	for (let line = 0; line < lines; line++) {
		const start = line * across;
		for (let i = 0; i < length; i++) {
			let red = 0;
			let green = 0;
			let blue = 0;
			let all = 0;
			for (let j = Math.max(0, i - reach), end = Math.min(length - 1, i + reach); j <= end; j++) {
				const at = start + j * along;
				const weight = weights[Math.abs(j - i)] * from[at + 3];
				red += from[at] * weight;
				green += from[at + 1] * weight;
				blue += from[at + 2] * weight;
				all += weight;
			}
			const at = start + i * along;
			to[at + 3] = from[at + 3];
			if (all) {
				to[at] = red / all;
				to[at + 1] = green / all;
				to[at + 2] = blue / all;
			}
		}
	}
}
/** Changes these points; `blur` is how far sharpening looks around, 0 for none. */
function light(image: ImageData, light: Light, blur: number): void {
	const { data, width, height } = image;
	const { gamma, matrix } = colorTransform(light);
	const curve = Float32Array.from({ length: 256 }, (_, value) => (value / 255) ** gamma * 255);
	const [rr, rg, rb, r0, gr, gg, gb, g0, br, bg, bb, b0] = matrix;
	for (let i = 0; i < data.length; i += 4) {
		const red = curve[data[i]];
		const green = curve[data[i + 1]];
		const blue = curve[data[i + 2]];
		data[i] = rr * red + rg * green + rb * blue + r0 * 255;
		data[i + 1] = gr * red + gg * green + gb * blue + g0 * 255;
		data[i + 2] = br * red + bg * green + bb * blue + b0 * 255;
	}
	if (blur) {
		const strength = (light.sharpness / 100) * 1.6;
		const weights = weightsOf(blur);
		const [one, both] = [new Uint8ClampedArray(data.length), new Uint8ClampedArray(data.length)];
		blurred(data, one, width, 4, weights);
		blurred(one, both, height, width * 4, weights);
		for (let i = 0; i < data.length; i++) {
			if (i % 4 !== 3) {
				data[i] = data[i] * (1 + strength) - both[i] * strength;
			}
		}
	}
}

let desk: HTMLCanvasElement | undefined;
/** What `draw` draws, in this light: made beside the canvas first, only as much of it as `area` says. */
export function drawLit(
	ctx: CanvasRenderingContext2D,
	area: { x: number; y: number; w: number; h: number },
	how: Light,
	blur: number,
	draw: (on: CanvasRenderingContext2D, x: number, y: number) => void,
): void {
	const beyond = Math.ceil(blur * SIDES);
	const x = Math.floor(area.x) - beyond;
	const y = Math.floor(area.y) - beyond;
	const width = Math.ceil(area.x + area.w) + beyond - x;
	const height = Math.ceil(area.y + area.h) + beyond - y;
	if (area.w <= 0 || area.h <= 0) {
		return;
	}
	desk ??= document.createElement('canvas');
	if (desk.width !== width || desk.height !== height) {
		desk.width = width;
		desk.height = height;
	}
	const on = desk.getContext('2d', { willReadFrequently: true, colorSpace: ctx.getContextAttributes?.().colorSpace })!;
	on.setTransform(1, 0, 0, 1, 0, 0);
	on.clearRect(0, 0, width, height);
	draw(on, x, y);
	const image = on.getImageData(0, 0, width, height);
	light(image, how, blur);
	on.putImageData(image, 0, 0);
	ctx.save();
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.drawImage(desk, x, y);
	ctx.restore();
}
/** Its room is given back; the next light takes new. */
export function letGoOfLight(): void {
	if (desk) {
		desk.width = desk.height = 0;
	}
}
