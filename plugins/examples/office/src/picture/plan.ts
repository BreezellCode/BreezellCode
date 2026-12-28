import { Problem } from '../core/problem';
import type { Details } from './exif';
import { Box, largestCropBox, Light, Mark, Op, PLAIN, State, step } from './edits';
import type { Facts } from './look';

type Input = Record<string, unknown>;
const refuse = (why: string): never => {
	throw new Problem('badEdit', why);
};
const COLORS: Record<string, string> = {
	red: '#e5342a',
	orange: '#f08c00',
	yellow: '#ffd400',
	green: '#2f9e44',
	blue: '#1c7ed6',
	purple: '#9c36b5',
	black: '#000000',
	white: '#ffffff',
};
/** How thick a line and how large a letter is that suits the size of a picture; 1 to 4. */
export const lineWidth = (width: number, height: number, level: number): number =>
	Math.max(1, Math.max(width, height) * [0, 0.0018, 0.0036, 0.008, 0.016][level]);
export const letterSize = (width: number, height: number, level: number): number =>
	Math.max(6, Math.max(width, height) * [0, 0.018, 0.03, 0.05, 0.085][level]);

const number = (edit: Input, key: string, fallback?: number): number => {
	const value = edit[key] === undefined ? fallback : Number(edit[key]);
	return value !== undefined && Number.isFinite(value) ? value : refuse(`${key} is a number`);
};
const colorOf = (edit: Input): string => {
	const name = String(edit.color ?? 'red').toLowerCase();
	return COLORS[name] ?? (/^#[0-9a-f]{6}$/.test(name) ? name : refuse('color is a name or #rrggbb'));
};
const boxOf = (edit: Input): Box => {
	const box = { x: number(edit, 'x'), y: number(edit, 'y'), w: number(edit, 'width'), h: number(edit, 'height') };
	return box.w > 0 && box.h > 0 ? box : refuse('width and height are above 0');
};
/** Does the agent's edits one after the other: each sees the picture as the ones before it leave it. */
class Planner {
	readonly ops: Op[] = [];
	readonly said: string[] = [];
	/** The last number that something drawn has. */
	private id: number;
	constructor(private current: State) {
		this.id = Math.max(0, ...current.marks.map(placed => placed.id));
	}
	private add(op: Op): void {
		this.current = step(this.current, op);
		this.ops.push(op);
	}
	do(edit: Input): void {
		switch (edit.action) {
			case 'rotate':
				return this.rotate(edit);
			case 'flip':
				this.add({ t: 'flip', how: edit.direction === 'vertical' ? 'v' : 'h' });
				this.said.push('mirrored');
				return;
			case 'crop':
				return this.crop(edit);
			case 'resize':
				return this.resize(edit);
			case 'adjust':
				return this.adjust(edit);
			case 'draw':
				return this.draw(edit);
			case 'reset':
				this.add({ t: 'reset' });
				this.said.push('all edits taken back');
				return;
			default:
				refuse(`there is no action "${String(edit.action)}"`);
		}
	}
	private rotate(edit: Input): void {
		const degrees = number(edit, 'degrees');
		const quarters = Math.round(degrees / 90);
		if (quarters % 4) {
			this.add({ t: 'rotate', by: quarters });
		}
		const rest = degrees - quarters * 90;
		if (Math.abs(rest) > 0.01) {
			const { w, h } = largestCropBox(this.current.w, this.current.h, rest, this.current.w / this.current.h);
			this.add({
				t: 'crop',
				turn: rest,
				x: (this.current.w - w) / 2,
				y: (this.current.h - h) / 2,
				w: Math.floor(w),
				h: Math.floor(h),
			});
		}
		this.said.push(`turned by ${degrees} degrees`);
	}
	private crop(edit: Input): void {
		let crop: Box;
		if (edit.ratio !== undefined) {
			const match =
				/^\s*(\d+(?:\.\d+)?)\s*[:/x]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(edit.ratio)) ?? refuse('ratio is written as 16:9');
			const { w, h } = largestCropBox(this.current.w, this.current.h, 0, +match[1] / +match[2]);
			crop = { x: (this.current.w - w) / 2, y: (this.current.h - h) / 2, w, h };
		} else {
			crop = boxOf(edit);
			if (crop.x < 0 || crop.y < 0 || crop.x + crop.w > this.current.w + 0.5 || crop.y + crop.h > this.current.h + 0.5) {
				refuse(`the crop has to lie within the picture, which is ${this.current.w} × ${this.current.h} now`);
			}
		}
		this.add({ t: 'crop', ...crop });
		this.said.push(`cropped to ${this.current.w} × ${this.current.h}`);
	}
	private resize(edit: Input): void {
		const factor = edit.percent === undefined ? undefined : number(edit, 'percent') / 100;
		const width = factor ? this.current.w * factor : edit.width === undefined ? undefined : number(edit, 'width');
		const height = factor ? this.current.h * factor : edit.height === undefined ? undefined : number(edit, 'height');
		if (!width && !height) {
			refuse('give width, height or percent');
		}
		this.add({
			t: 'resize',
			w: Math.max(1, width ?? (height! * this.current.w) / this.current.h),
			h: Math.max(1, height ?? (width! * this.current.h) / this.current.w),
		});
		this.said.push(`resized to ${this.current.w} × ${this.current.h}`);
	}
	private adjust(edit: Input): void {
		const light: Light = { ...this.current.light };
		for (const key of ['brightness', 'contrast', 'saturation', 'warmth', 'sharpness'] as const) {
			if (edit[key] !== undefined) {
				light[key] = Math.max(key === 'sharpness' ? 0 : -100, Math.min(100, number(edit, key)));
			}
		}
		for (const [key, name] of [
			['grayscale', 'grey'],
			['sepia', 'sepia'],
			['invert', 'invert'],
		] as const) {
			if (typeof edit[key] === 'boolean') {
				light[name] = edit[key];
			}
		}
		this.add({ t: 'light', light });
		this.said.push('light and colour adjusted');
	}
	private draw(edit: Input): void {
		const color = colorOf(edit);
		const width = edit.stroke === undefined ? lineWidth(this.current.w, this.current.h, 2) : number(edit, 'stroke');
		const shape = String(edit.shape);
		const mark = this.markOf(edit, shape, color, width);
		this.add({ t: 'draw', id: ++this.id, mark });
		this.said.push(`${shape} drawn`);
	}
	private markOf(edit: Input, shape: string, color: string, width: number): Mark {
		if (shape === 'line' || shape === 'arrow') {
			return {
				k: shape,
				x1: number(edit, 'x'),
				y1: number(edit, 'y'),
				x2: number(edit, 'x2'),
				y2: number(edit, 'y2'),
				color,
				width,
			};
		}
		if (shape === 'box' || shape === 'ellipse') {
			return { k: shape, ...boxOf(edit), color, width, ...(edit.filled ? { filled: true } : {}) };
		}
		if (shape === 'mosaic' || shape === 'blur') {
			return { k: shape, ...boxOf(edit) };
		}
		if (shape === 'text') {
			return {
				k: 'text',
				x: number(edit, 'x'),
				y: number(edit, 'y'),
				text: typeof edit.text === 'string' && edit.text ? edit.text : refuse('text is missing'),
				size: edit.size === undefined ? letterSize(this.current.w, this.current.h, 2) : number(edit, 'size'),
				color,
			};
		}
		return refuse('shape is line, arrow, box, ellipse, text, mosaic or blur');
	}
}
/** The agent's edits as one operation. Places are pixels of the picture as the edits before in the same call leave it. */
export function plan(state: State, facts: Facts, input: Input): { op: Op; said: string } {
	if (facts.unshownReason) {
		refuse('this file holds no picture that can be edited');
	}
	const list = input.edits as Input[];
	if (!Array.isArray(list) || !list.length) {
		refuse('edits is missing');
	}
	const planner = new Planner(state);
	for (const edit of list) {
		planner.do(edit);
	}
	const { ops, said } = planner;
	return { op: ops.length === 1 ? ops[0] : { t: 'many', ops }, said: `${said.join('; ')}.` };
}

interface Held {
	readonly facts: Facts;
	readonly details: Details;
	readonly size: number;
	readonly count: number;
	state(page?: number): State;
}
/** What the agent is told; it sees the picture itself with the tool for files. */
export function read(doc: Held, input: Input): string {
	const { facts, details } = doc;
	const fileSize = doc.size > 1e6 ? `${(doc.size / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(doc.size / 1000))} kB`;
	if (facts.unshownReason) {
		return `This file holds no picture that can be shown here (${{ empty: 'it is empty', heic: 'it is HEIC', raw: 'it is the raw file of a camera', other: 'unknown contents' }[facts.unshownReason]}), ${fileSize}.`;
	}
	const state = doc.state(Number(input.page ?? 0));
	const light = state.light;
	const lines = [
		`Picture, ${facts.type!.toUpperCase()}, ${state.own[0]} × ${state.own[1]} pixels, ${fileSize}${facts.moves ? ', animated' : ''}${doc.count > 1 ? `, ${doc.count} pages` : ''}.`,
	];
	if (details.date) {
		lines.push(`Taken: ${details.date.replace('T', ' ')}`);
	}
	if (details.camera || details.lens) {
		lines.push(`Camera: ${[details.camera, details.lens].filter(Boolean).join(', ')}`);
	}
	if (details.time || details.f || details.iso || details.focal) {
		lines.push(
			`Exposure: ${[details.time && exposureText(details.time), details.f && `f/${+details.f.toFixed(1)}`, details.iso && `ISO ${details.iso}`, details.focal && `${+details.focal.toFixed(1)} mm`].filter(Boolean).join(', ')}`,
		);
	}
	if (details.lat !== undefined) {
		lines.push(`Place: ${details.lat.toFixed(5)}, ${details.lon!.toFixed(5)}`);
	}
	if (details.title) {
		lines.push(`Title: ${details.title}`);
	}
	if (details.by) {
		lines.push(`By: ${details.by}`);
	}
	const changedLight = (Object.keys(PLAIN) as (keyof Light)[])
		.filter(key => light[key] !== PLAIN[key])
		.map(key => (light[key] === true ? key : `${key} ${light[key]}`));
	const changed = [
		state.w !== state.own[0] || state.h !== state.own[1] ? `now ${state.w} × ${state.h}` : '',
		changedLight.join(', '),
		state.marks.length
			? `drawn on it: ${state.marks.map(placed => (placed.mark.k === 'text' ? `text "${placed.mark.text.slice(0, 80)}"` : placed.mark.k)).join(', ')}`
			: '',
	].filter(Boolean);
	if (changed.length) {
		lines.push(`Edited here: ${changed.join('; ')}.`);
	}
	const marked = input as Partial<Box>;
	if (marked.w && marked.h) {
		lines.push(
			`The user marked a part of it: x ${marked.x}, y ${marked.y}, width ${marked.w}, height ${marked.h}, in pixels from the top left corner.`,
		);
	}
	return lines.join('\n');
}
export const exposureText = (seconds: number): string => (seconds >= 0.4 ? `${+seconds.toFixed(1)} s` : `1/${Math.round(1 / seconds)} s`);
