import { attribute, childNamed, childrenNamed, localName, Xml } from '../core/xml';
import presets from './presets.json';
import { EMU } from './theme';

/** Guides, the text's rectangle and the outlines of a shape, as the standard's list of shapes gives them and as own shapes do. */
type Form = [adjust: string, guides: string, rect: string, paths: string[][]];
/** An outline in the shape's own pixels. */
export interface Path {
	d: string;
	/** How the fill is changed on this part; 'none' leaves it out. */
	fill?: string;
	/** False: without the line. */
	line?: false;
}
export interface Outline {
	paths: Path[];
	/** Where text goes: left, top, right, bottom. */
	rect: [number, number, number, number];
}

const DEG = 60000;
const rounded = (value: number): string => String(Math.round(value * 100) / 100);
const radians = (angle: number) => ((angle / DEG) * Math.PI) / 180;

function guideReader(form: Form, w: number, h: number, adjusted: Record<string, number>): (s: string) => number {
	const guides: Record<string, number> = {
		w,
		h,
		l: 0,
		t: 0,
		r: w,
		b: h,
		hc: w / 2,
		vc: h / 2,
		ss: Math.min(w, h),
		ls: Math.max(w, h),
		cd2: 10800000,
		cd4: 5400000,
		cd8: 2700000,
		'3cd4': 16200000,
		'3cd8': 8100000,
		'5cd8': 13500000,
		'7cd8': 18900000,
	};
	for (const divisor of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) {
		guides[`wd${divisor}`] = w / divisor;
		guides[`hd${divisor}`] = h / divisor;
		guides[`ssd${divisor}`] = guides.ss / divisor;
	}
	const valueOf = (name: string): number => guides[name] ?? (Number(name) || 0);
	const evaluate = (list: string, isAdjustable: boolean) => {
		for (const formula of list.split('|')) {
			const [name, op, ...rest] = formula.split(' ');
			if (!name) {
				continue;
			}
			if (isAdjustable && adjusted[name] !== undefined) {
				guides[name] = adjusted[name];
				continue;
			}
			const [x, y, z] = rest.map(valueOf);
			guides[name] =
				(
					{
						val: () => x,
						'*/': () => (z ? (x * y) / z : 0),
						'+-': () => x + y - z,
						'+/': () => (z ? (x + y) / z : 0),
						'?:': () => (x > 0 ? y : z),
						abs: () => Math.abs(x),
						at2: () => ((Math.atan2(y, x) * 180) / Math.PI) * DEG,
						cat2: () => x * Math.cos(Math.atan2(z, y)),
						sat2: () => x * Math.sin(Math.atan2(z, y)),
						cos: () => x * Math.cos(radians(y)),
						sin: () => x * Math.sin(radians(y)),
						tan: () => x * Math.tan(radians(y)),
						max: () => Math.max(x, y),
						min: () => Math.min(x, y),
						mod: () => Math.hypot(x, y, z),
						pin: () => (y < x ? x : y > z ? z : y),
						sqrt: () => Math.sqrt(Math.max(0, x)),
					} as Record<string, () => number>
				)[op]?.() ?? 0;
		}
	};
	evaluate(form[0], true);
	evaluate(form[1], false);
	return valueOf;
}
function draw(commands: string, valueOf: (s: string) => number, scaleX: number, scaleY: number): string {
	let x = 0;
	let y = 0;
	const drawn: string[] = [];
	for (const command of commands.split('|')) {
		const [op, ...args] = command.split(' ');
		if (op === 'Z') {
			drawn.push('Z');
			continue;
		}
		const values = args.map(valueOf);
		if (op !== 'A') {
			const points = values.map((value, index) => value * (index % 2 ? scaleY : scaleX));
			if (points.length < 2) {
				continue;
			}
			drawn.push(`${op}${points.map(rounded).join(' ')}`);
			x = points[points.length - 2];
			y = points[points.length - 1];
			continue;
		}
		// an arc goes on from where the pen is; its angles are those one sees, not those of the ellipse
		const radiusX = values[0] * scaleX;
		const radiusY = values[1] * scaleY;
		const startAngle = radians(values[2]);
		const sweep = Math.max(-21600000, Math.min(21600000, values[3]));
		const ellipseAngle = (seen: number) => Math.atan2(radiusX * Math.sin(seen), radiusY * Math.cos(seen));
		const start = ellipseAngle(startAngle);
		const centerX = x - radiusX * Math.cos(start);
		const centerY = y - radiusY * Math.sin(start);
		if (!(radiusX > 0) || !(radiusY > 0) || !sweep) {
			continue;
		}
		const parts = Math.abs(sweep) > 10800000 ? 2 : 1;
		for (let i = 1; i <= parts; i++) {
			const end = ellipseAngle(startAngle + (radians(sweep) * i) / parts);
			x = centerX + radiusX * Math.cos(end);
			y = centerY + radiusY * Math.sin(end);
			drawn.push(
				`A${rounded(radiusX)} ${rounded(radiusY)} 0 ${Math.abs(sweep) / parts > 10800000 ? 1 : 0} ${sweep > 0 ? 1 : 0} ${rounded(x)} ${rounded(y)}`,
			);
		}
	}
	return drawn.join('');
}
function outline(form: Form, w: number, h: number, adjusted: Record<string, number>): Outline {
	const width = Math.max(w, 0.01) * EMU;
	const height = Math.max(h, 0.01) * EMU;
	const valueOf = guideReader(form, width, height, adjusted);
	const rect = form[2] ? form[2].split(' ').map(name => valueOf(name) / EMU) : [0, 0, w, h];
	const isValid = rect.every(Number.isFinite) && rect[2] >= rect[0] && rect[3] >= rect[1];
	return {
		rect: (isValid ? rect : [0, 0, w, h]) as Outline['rect'],
		paths: form[3]
			.map(([pathWidth, pathHeight, fill, line, commands]) => ({
				d: draw(commands, valueOf, +pathWidth > 0 ? w / +pathWidth : 1 / EMU, +pathHeight > 0 ? h / +pathHeight : 1 / EMU),
				...(fill && fill !== 'norm' ? { fill } : {}),
				...(line === '0' || line === 'false' ? { line: false as const } : {}),
			}))
			.filter(path => path.d),
	};
}

const adjusts = (list: Xml | undefined): Record<string, number> =>
	Object.fromEntries(
		childrenNamed(list, 'gd')
			.map(guide => [attribute(guide, 'name') ?? '', Number(/^val\s+(-?\d+)/.exec(attribute(guide, 'fmla') ?? '')?.[1] ?? NaN)])
			.filter(entry => Number.isFinite(entry[1])),
	);
const guideList = (element: Xml | undefined): string =>
	childrenNamed(element, 'gd')
		.map(guide => `${attribute(guide, 'name')} ${(attribute(guide, 'fmla') ?? '').trim().replace(/\s+/g, ' ')}`)
		.join('|');
/** The outline of `prstGeom` or `custGeom`. */
export function geometry(element: Xml | undefined, w: number, h: number): Outline | undefined {
	if (!element) {
		return undefined;
	}
	if (localName(element) === 'prstGeom') {
		const form = (presets as unknown as Record<string, Form>)[attribute(element, 'prst') ?? ''];
		return outline(form ?? (presets as unknown as Record<string, Form>).rect, w, h, adjusts(childNamed(element, 'avLst')));
	}
	const pointsOf = (command: Xml) =>
		childrenNamed(command, 'pt')
			.map(point => `${attribute(point, 'x')} ${attribute(point, 'y')}`)
			.join(' ');
	const rect = childNamed(element, 'rect');
	const paths = childrenNamed(childNamed(element, 'pathLst'), 'path').map(path => [
		attribute(path, 'w') ?? '',
		attribute(path, 'h') ?? '',
		attribute(path, 'fill') ?? '',
		attribute(path, 'stroke') ?? '',
		path.children
			.map(
				command =>
					(
						({
							moveTo: `M ${pointsOf(command)}`,
							lnTo: `L ${pointsOf(command)}`,
							cubicBezTo: `C ${pointsOf(command)}`,
							quadBezTo: `Q ${pointsOf(command)}`,
							close: 'Z',
							arcTo: `A ${attribute(command, 'wR')} ${attribute(command, 'hR')} ${attribute(command, 'stAng')} ${attribute(command, 'swAng')}`,
						}) as Record<string, string>
					)[localName(command)] ?? '',
			)
			.filter(Boolean)
			.join('|'),
	]);
	return outline(
		[
			guideList(childNamed(element, 'avLst')),
			guideList(childNamed(element, 'gdLst')),
			rect ? ['l', 't', 'r', 'b'].map(edge => attribute(rect, edge)).join(' ') : '',
			paths,
		],
		w,
		h,
		{},
	);
}
