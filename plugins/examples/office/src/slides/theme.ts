import { attribute, childNamed, childrenNamed, localName, numberAttribute, Xml } from '../core/xml';

export const EMU = 9525;
export const px = (emu: number | undefined): number => Math.round(((emu ?? 0) / EMU) * 100) / 100;
export const isTrue = (element: Xml | undefined, name: string): boolean => /^(1|true)$/.test(attribute(element, name) ?? '');
type RGBA = [number, number, number, number];
/** The colours, fonts and ready-made fills and lines of a presentation. */
export interface Theme {
	colors: Record<string, RGBA>;
	fonts: Record<string, string>;
	fills: Xml[];
	backs: Xml[];
	lines: Xml[];
}
/** Everything a colour or a fill needs to be known by: the theme, the slide's own naming of its colours, the colour of the shape's style, and pictures. */
export interface Hues {
	theme: Theme;
	map: Record<string, string>;
	own?: RGBA;
	part?: (id: string) => string | undefined;
}
export interface Paint {
	c?: string;
	/** A run of colours: its angle in degrees, or from the middle outwards. */
	g?: {
		a: number;
		round?: boolean;
		stops: [number, string][];
	};
	/** A picture. */
	p?: string;
	tile?: boolean;
	alpha?: number;
}
export interface Stroke {
	c: string;
	w: number;
	dash?: string;
	head?: string;
	tail?: string;
	cap?: string;
}

const NAMED: Record<string, string> = {
	black: '000000',
	white: 'ffffff',
	red: 'ff0000',
	green: '008000',
	blue: '0000ff',
	yellow: 'ffff00',
	gray: '808080',
	grey: '808080',
	ltGray: 'd3d3d3',
	dkGray: 'a9a9a9',
	orange: 'ffa500',
	purple: '800080',
	cyan: '00ffff',
	magenta: 'ff00ff',
	navy: '000080',
	teal: '008080',
	maroon: '800000',
	olive: '808000',
	lime: '00ff00',
	silver: 'c0c0c0',
};
const hex = (text: string | undefined): RGBA | undefined =>
	text && /^[0-9a-f]{6}$/i.test(text)
		? ([0, 2, 4].map(index => parseInt(text.slice(index, index + 2), 16)).concat(1) as RGBA)
		: undefined;
const toLinear = (value: number) => {
	value /= 255;
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (value: number) => 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
function hslOf([r, g, b]: RGBA): [number, number, number] {
	r /= 255;
	g /= 255;
	b /= 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const range = max - min;
	const l = (max + min) / 2;
	if (!range) {
		return [0, 0, l];
	}
	return [
		(max === r ? (g - b) / range + (g < b ? 6 : 0) : max === g ? (b - r) / range + 2 : (r - g) / range + 4) / 6,
		range / (1 - Math.abs(2 * l - 1)),
		l,
	];
}
function rgbOf(h: number, s: number, l: number): [number, number, number] {
	h = ((h % 1) + 1) % 1;
	s = clamp(s, 0, 1);
	l = clamp(l, 0, 1);
	const amplitude = s * Math.min(l, 1 - l);
	const channel = (offset: number) => {
		const position = (offset + h * 12) % 12;
		return 255 * (l - amplitude * Math.max(-1, Math.min(position - 3, 9 - position, 1)));
	};
	return [channel(0), channel(8), channel(4)];
}
const COLOR_ELEMENTS = new Set(['srgbClr', 'schemeClr', 'sysClr', 'prstClr', 'hslClr', 'scrgbClr']);

/** The colour an element holds, or is. */
export function rgbaOf(element: Xml | undefined, hues: Hues): RGBA | undefined {
	const holder =
		element &&
		(COLOR_ELEMENTS.has(localName(element)) ? element : element.children.find(child => COLOR_ELEMENTS.has(localName(child))));
	if (!holder) {
		return undefined;
	}
	const value = attribute(holder, 'val') ?? '';
	const shareOf = (name: string) => (numberAttribute(holder, name) ?? 0) / 100000;
	let base: RGBA | undefined;
	switch (localName(holder)) {
		case 'srgbClr':
			base = hex(value);
			break;
		case 'sysClr':
			base = hex(attribute(holder, 'lastClr')) ?? (value === 'window' ? [255, 255, 255, 1] : [0, 0, 0, 1]);
			break;
		case 'prstClr':
			base = hex(NAMED[value]) ?? [128, 128, 128, 1];
			break;
		case 'hslClr':
			base = [...rgbOf((numberAttribute(holder, 'hue') ?? 0) / 21600000, shareOf('sat'), shareOf('lum')), 1];
			break;
		case 'scrgbClr':
			base = [fromLinear(shareOf('r')), fromLinear(shareOf('g')), fromLinear(shareOf('b')), 1];
			break;
		default:
			base = value === 'phClr' ? hues.own : hues.theme.colors[hues.map[value] ?? value];
	}
	if (!base) {
		return undefined;
	}
	let [r, g, b, a] = base;
	const changeChannels = (change: (channel: number) => number) => {
		[r, g, b] = [change(r), change(g), change(b)];
	};
	const changeHsl = (change: (color: [number, number, number]) => [number, number, number]) => {
		[r, g, b] = rgbOf(...change(hslOf([r, g, b, a])));
	};
	for (const change of holder.children) {
		const amount = (numberAttribute(change, 'val') ?? 0) / 100000;
		switch (localName(change)) {
			case 'alpha':
				a = amount;
				break;
			case 'alphaMod':
				a *= amount;
				break;
			case 'alphaOff':
				a += amount;
				break;
			case 'lumMod':
				changeHsl(([h, s, l]) => [h, s, l * amount]);
				break;
			case 'lumOff':
				changeHsl(([h, s, l]) => [h, s, l + amount]);
				break;
			case 'lum':
				changeHsl(([h, s]) => [h, s, amount]);
				break;
			case 'satMod':
				changeHsl(([h, s, l]) => [h, s * amount, l]);
				break;
			case 'satOff':
				changeHsl(([h, s, l]) => [h, s + amount, l]);
				break;
			case 'sat':
				changeHsl(([h, , l]) => [h, amount, l]);
				break;
			case 'hueMod':
				changeHsl(([h, s, l]) => [h * amount, s, l]);
				break;
			case 'hueOff':
				changeHsl(([h, s, l]) => [h + (numberAttribute(change, 'val') ?? 0) / 21600000, s, l]);
				break;
			case 'shade':
				changeChannels(channel => fromLinear(toLinear(channel) * amount));
				break;
			case 'tint':
				changeChannels(channel => fromLinear(toLinear(channel) * amount + 1 - amount));
				break;
			case 'inv':
				changeChannels(channel => 255 - channel);
				break;
			case 'comp':
				changeHsl(([h, s, l]) => [h + 0.5, s, l]);
				break;
			case 'gray': {
				const gray = 0.299 * r + 0.587 * g + 0.114 * b;
				changeChannels(() => gray);
				break;
			}
		}
	}
	return [
		clamp(Math.round(r), 0, 255),
		clamp(Math.round(g), 0, 255),
		clamp(Math.round(b), 0, 255),
		clamp(Math.round(a * 1000) / 1000, 0, 1),
	];
}
export const css = ([r, g, b, a]: RGBA): string =>
	a >= 1 ? `#${[r, g, b].map(channel => channel.toString(16).padStart(2, '0')).join('')}` : `rgba(${r},${g},${b},${a})`;
export const cssColor = (element: Xml | undefined, hues: Hues): string | undefined => {
	const rgba = rgbaOf(element, hues);
	return rgba && css(rgba);
};

export const FILLS = new Set(['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']);
/** Null: nothing is painted; undefined: it does not say. */
export function paint(element: Xml | undefined, hues: Hues, group?: Paint | null): Paint | null | undefined {
	switch (element && localName(element)) {
		case 'noFill':
			return null;
		case 'grpFill':
			return group ?? null;
		case 'solidFill': {
			const found = cssColor(element, hues);
			return found ? { c: found } : null;
		}
		case 'gradFill': {
			const stops = childrenNamed(childNamed(element, 'gsLst'), 'gs')
				.map((stop): [number, string] => [(numberAttribute(stop, 'pos') ?? 0) / 1000, cssColor(stop, hues) ?? '#000000'])
				.sort((one, other) => one[0] - other[0]);
			if (!stops.length) {
				return null;
			}
			return {
				g: {
					a: (numberAttribute(childNamed(element, 'lin'), 'ang') ?? 5400000) / 60000,
					...(childNamed(element, 'path') ? { round: true } : {}),
					stops,
				},
			};
		}
		case 'blipFill': {
			const blip = childNamed(element, 'blip');
			const id = attribute(blip, 'embed');
			const picture = id ? hues.part?.(id) : undefined;
			const alpha = numberAttribute(childNamed(blip, 'alphaModFix'), 'amt');
			return picture
				? {
						p: picture,
						...(childNamed(element, 'tile') ? { tile: true } : {}),
						...(alpha !== undefined ? { alpha: alpha / 100000 } : {}),
					}
				: null;
		}
		// a pattern is shown as the colour it gives from afar
		case 'pattFill': {
			const foreground = rgbaOf(childNamed(element, 'fgClr'), hues) ?? [0, 0, 0, 1];
			const background = rgbaOf(childNamed(element, 'bgClr'), hues) ?? [255, 255, 255, 1];
			const share = Math.min(1, +(/^pct(\d+)/.exec(attribute(element, 'prst') ?? '')?.[1] ?? 40) / 100);
			return {
				c: css(
					[0, 1, 2, 3].map(index =>
						index < 3
							? Math.round(foreground[index] * share + background[index] * (1 - share))
							: Math.max(foreground[3], background[3]),
					) as RGBA,
				),
			};
		}
		default:
			return undefined;
	}
}
export const fillIn = (element: Xml | undefined): Xml | undefined => element?.children.find(child => FILLS.has(localName(child)));
const DASHES: Record<string, string> = {
	dash: '4 3',
	dashDot: '4 3 1 3',
	dot: '1 3',
	lgDash: '8 3',
	lgDashDot: '8 3 1 3',
	lgDashDotDot: '8 3 1 3 1 3',
	sysDash: '3 1',
	sysDashDot: '3 1 1 1',
	sysDashDotDot: '3 1 1 1 1 1',
	sysDot: '1 1',
};
/** A line from its descriptions, the more particular ones last. */
export function stroke(list: (Xml | undefined)[], hues: Hues): Stroke | undefined {
	let ink: string | undefined;
	let width = EMU;
	let dash: string | undefined;
	let head: string | undefined;
	let tail: string | undefined;
	let cap: string | undefined;
	for (const description of list) {
		if (!description) {
			continue;
		}
		width = numberAttribute(description, 'w') ?? width;
		cap = attribute(description, 'cap') ?? cap;
		const fill = paint(fillIn(description), hues);
		if (fill !== undefined) {
			ink = fill?.c ?? fill?.g?.stops[0][1];
		}
		const preset = attribute(childNamed(description, 'prstDash'), 'val');
		if (preset) {
			dash = DASHES[preset];
		}
		const arrowAt = (name: string, before?: string) => {
			const type = attribute(childNamed(description, name), 'type');
			return type === undefined ? before : type === 'none' ? undefined : type;
		};
		head = arrowAt('headEnd', head);
		tail = arrowAt('tailEnd', tail);
	}
	if (!ink) {
		return undefined;
	}
	const pixels = Math.max(px(width), 0.5);
	return {
		c: ink,
		w: pixels,
		...(dash
			? {
					dash: dash
						.split(' ')
						.map(length => Math.round(+length * pixels * 100) / 100)
						.join(' '),
				}
			: {}),
		...(head ? { head } : {}),
		...(tail ? { tail } : {}),
		...(cap === 'rnd' ? { cap: 'round' } : {}),
	};
}

export function readTheme(root: Xml | undefined): Theme {
	const theme: Theme = { colors: {}, fonts: {}, fills: [], backs: [], lines: [] };
	const elements = childNamed(root?.children.find(child => localName(child) === 'theme') ?? root, 'themeElements');
	for (const slot of childNamed(elements, 'clrScheme')?.children ?? []) {
		const rgba = rgbaOf(slot, { theme: theme, map: {} });
		if (rgba) {
			theme.colors[localName(slot)] = rgba;
		}
	}
	const scheme = childNamed(elements, 'fontScheme');
	for (const [use, prefix] of [
		['majorFont', 'mj'],
		['minorFont', 'mn'],
	] as const) {
		const font = childNamed(scheme, use);
		for (const [script, suffix] of [
			['latin', 'lt'],
			['ea', 'ea'],
			['cs', 'cs'],
		] as const) {
			theme.fonts[`+${prefix}-${suffix}`] = attribute(childNamed(font, script), 'typeface') ?? '';
		}
	}
	const formats = childNamed(elements, 'fmtScheme');
	theme.fills = (childNamed(formats, 'fillStyleLst')?.children as Xml[]) ?? [];
	theme.backs = (childNamed(formats, 'bgFillStyleLst')?.children as Xml[]) ?? [];
	theme.lines = (childNamed(formats, 'lnStyleLst')?.children as Xml[]) ?? [];
	return theme;
}
