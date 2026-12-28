/*
 * An iPhone knows `user-select` only by Apple's own name for it: it gets both.
 *
 * The pages mix colours in their stylesheets (`color-mix`), which engines before Chromium 111 do not
 * know; they drop the whole colour then. For such a one the mixing is done here, with the colours as
 * they are now, before the stylesheet goes into the page.
 */

type Color = readonly [number, number, number, number];
const MIX = 'color-mix(in srgb,';

let pen: CanvasRenderingContext2D | undefined;
/** Any way of writing a colour as its numbers. */
function read(text: string): Color {
	pen ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!;
	pen.clearRect(0, 0, 1, 1);
	pen.fillStyle = '#0000';
	pen.fillStyle = text;
	pen.fillRect(0, 0, 1, 1);
	const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
	return [r, g, b, a / 255];
}
/** The parts between the commas that are not inside brackets. */
function split(text: string): string[] {
	const parts = [''];
	let depth = 0;
	for (const letter of text) {
		depth += letter === '(' ? 1 : letter === ')' ? -1 : 0;
		if (letter === ',' && !depth) {
			parts.push('');
		} else {
			parts[parts.length - 1] += letter;
		}
	}
	return parts.map(part => part.trim());
}
const endOf = (text: string, open: number): number => {
	for (let at = open, depth = 0; at < text.length; at++) {
		depth += text[at] === '(' ? 1 : text[at] === ')' ? -1 : 0;
		if (!depth) {
			return at;
		}
	}
	return text.length;
};

function mix(inside: string, own: ReadonlyMap<string, string>): string {
	const root = getComputedStyle(document.documentElement);
	const resolve = (value: string): string => {
		const variable = /^var\(\s*(--[\w-]+)\s*(?:,([^]*))?\)$/.exec(value);
		if (!variable) {
			return value.startsWith(MIX) ? mix(value.slice(MIX.length, -1), own) : value;
		}
		const set = root.getPropertyValue(variable[1]).trim() || own.get(variable[1]);
		return resolve(set ?? variable[2]?.trim() ?? 'transparent');
	};
	const [first, second = 'transparent'] = split(inside);
	const share = /^([^]*?)\s+([\d.]+)%$/.exec(first);
	const part = share ? +share[2] / 100 : 0.5;
	const [r1, g1, b1, a1] = read(resolve(share ? share[1] : first));
	const [r2, g2, b2, a2] = read(resolve(second));
	const alpha = a1 * part + a2 * (1 - part);
	const channel = (one: number, other: number) => Math.round(alpha ? (one * a1 * part + other * a2 * (1 - part)) / alpha : 0);
	return `rgba(${channel(r1, r2)},${channel(g1, g2)},${channel(b1, b2)},${+alpha.toFixed(3)})`;
}

/** Nothing where the engine knows it all. */
const named = (css: string): string => css.replace(/([\s;{])user-select:/g, '$1-webkit-user-select:');
function mixed(css: string): string {
	/* a page's own names for colours, as its stylesheet sets them */
	const own = new Map([...css.matchAll(/(--[\w-]+):\s*([^;}]+)/g)].map(([, name, value]) => [name, value.trim()] as const));
	let done = '';
	let rest = css;
	for (let at = rest.indexOf(MIX); at >= 0; at = rest.indexOf(MIX)) {
		const end = endOf(rest, at + MIX.indexOf('('));
		done += rest.slice(0, at) + mix(rest.slice(at + MIX.length, end), own);
		rest = rest.slice(end + 1);
	}
	return done + rest;
}
/** What a stylesheet needs before this engine can read it; nothing when it knows everything. */
export function oldCss(): ((css: string) => string) | undefined {
	const changes = [
		...(CSS.supports('user-select', 'none') ? [] : [named]),
		...(CSS.supports('color', 'color-mix(in srgb, red, red)') ? [] : [mixed]),
	];
	return changes.length ? css => changes.reduce((text, change) => change(text), css) : undefined;
}
