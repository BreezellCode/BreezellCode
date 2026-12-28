import type { Table } from './sheet';
import type { Edge, Look } from './styles';
import { tinted } from './tint';

export interface TableStyle {
	readonly name: string;
	readonly rows: boolean;
	readonly cols: boolean;
	readonly first: boolean;
	readonly last: boolean;
}
type Bit = Partial<Look>;
interface Set {
	all?: Bit;
	head?: Bit;
	foot?: Bit;
	band?: Bit;
	/** Every second row where the style colours both. */ band2?: Bit;
	edge?: Bit;
	/** Bold first and last columns take this. */ side?: Bit;
}

const known = new Map<string, Set>();
/** The styles every Office has, made from the colours of the file's theme (`TableStyleMedium2`). */
function built(name: string, theme: readonly string[]): Set | undefined {
	const match = /^TableStyle(Light|Medium|Dark)(\d+)$/.exec(name);
	if (!match) {
		return undefined;
	}
	const key = name + theme.join();
	const existing = known.get(key);
	if (existing) {
		return existing;
	}
	const index = +match[2] - 1;
	const accent = index % 7;
	const [white, black] = [theme[0], theme[1]];
	const base = accent ? theme[3 + accent] : black;
	const shade = (t: number) => `#${accent ? tinted(base, t) : tinted(white, -(1 - Math.abs(t)) * (t > 0.7 ? 0.75 : 1))}`;
	const solid = `#${base}`;
	const paper = `#${white}`;
	const ink = `#${black}`;
	const line = (color: string, style = 'thin'): Edge => ({ style, color });
	const allSides = (e: Edge): Bit => ({ left: e, right: e, top: e, bottom: e });
	const topAndBottom = (e: Edge): Bit => ({ top: e, bottom: e });
	let set: Set;
	if (match[1] === 'Light') {
		const dark = accent ? `#${tinted(base, -0.25)}` : ink;
		set =
			index < 7
				? {
						all: { color: dark },
						head: { bold: true, bottom: line(solid), top: line(solid) },
						foot: { bold: true, top: line(solid), bottom: line(solid) },
						band: { fill: shade(0.8) },
						edge: topAndBottom(line(solid)),
					}
				: index < 14
					? {
							all: { color: ink },
							head: { bold: true, fill: solid, color: paper },
							foot: { bold: true, top: line(solid, 'double') },
							band: topAndBottom(line(solid)),
							band2: topAndBottom(line(solid)),
							edge: allSides(line(solid)),
						}
					: {
							all: { color: ink, ...allSides(line(solid)) },
							head: { bold: true, bottom: line(solid, 'medium') },
							foot: { bold: true, top: line(solid, 'double') },
							band: { fill: shade(0.8) },
						};
	} else if (match[1] === 'Medium') {
		set =
			index < 7
				? {
						all: { color: ink },
						head: { bold: true, fill: solid, color: paper },
						foot: { bold: true, top: line(solid, 'double') },
						band: { fill: shade(0.8), ...topAndBottom(line(shade(0.4))) },
						band2: topAndBottom(line(shade(0.4))),
						edge: allSides(line(shade(0.4))),
					}
				: index < 14
					? {
							all: { color: ink, fill: shade(0.8), ...allSides(line(paper)) },
							head: { bold: true, fill: solid, color: paper, bottom: line(paper, 'thick') },
							foot: { bold: true, fill: solid, color: paper, top: line(paper, 'thick') },
							band: { fill: shade(0.6) },
							side: { bold: true, fill: solid, color: paper },
						}
					: index < 21
						? {
								all: { color: ink },
								head: { bold: true, fill: solid, color: paper },
								foot: { bold: true, top: line(ink, 'double') },
								band: { fill: `#${tinted(white, -0.15)}` },
								edge: topAndBottom(line(ink, 'medium')),
								side: { bold: true, fill: solid, color: paper },
							}
						: {
								all: { color: ink, fill: shade(0.8), ...allSides(line(shade(0.4))) },
								head: { bold: true },
								foot: { bold: true, top: line(solid, 'medium') },
								band: { fill: shade(0.6) },
							};
	} else {
		set =
			index < 7
				? {
						all: { color: paper, fill: accent ? solid : `#${tinted(black, 0.45)}` },
						head: { bold: true, fill: ink, bottom: line(paper, 'medium') },
						foot: {
							bold: true,
							fill: accent ? `#${tinted(base, -0.5)}` : `#${tinted(black, 0.15)}`,
							top: line(paper, 'medium'),
						},
						band: { fill: accent ? `#${tinted(base, -0.25)}` : `#${tinted(black, 0.25)}` },
						side: { bold: true, fill: accent ? `#${tinted(base, -0.25)}` : `#${tinted(black, 0.25)}` },
					}
				: (pair => {
						const body = pair ? theme[2 + pair * 2] : black;
						const head = pair ? theme[3 + pair * 2] : black;
						const tone = (t: number) => `#${pair ? tinted(body, t) : tinted(white, t > 0.7 ? -0.15 : -0.35)}`;
						return {
							all: { color: ink, fill: tone(0.8) },
							head: { fill: `#${head}`, color: paper },
							foot: { bold: true, top: line(ink, 'double') },
							band: { fill: tone(0.6) },
						};
					})(index - 7);
	}
	known.set(key, set);
	return set;
}
/** The names to choose from. */
export const STYLES = [
	...Array.from({ length: 21 }, (_, i) => `TableStyleLight${i + 1}`),
	...Array.from({ length: 28 }, (_, i) => `TableStyleMedium${i + 1}`),
	...Array.from({ length: 11 }, (_, i) => `TableStyleDark${i + 1}`),
];

/** What its table gives a cell; what the cell has itself goes over it. `own`: styles the file brings. */
export function tableLook(
	table: Table,
	r: number,
	c: number,
	theme: readonly string[],
	ownStyles: ReadonlyMap<string, Set>,
): Bit | undefined {
	const style = table.style;
	const set = style?.name ? (ownStyles.get(style.name) ?? built(style.name, theme)) : undefined;
	if (!style || !set) {
		return undefined;
	}
	const { r1, r2, c1, c2 } = table.area;
	const head = table.head && r === r1;
	const foot = table.foot && r === r2;
	const i = r - r1 - (table.head ? 1 : 0);
	const first = c === c1 && style.first;
	const last = c === c2 && style.last;
	const look: Record<string, unknown> = { ...set.all };
	const add = (bit: Bit | undefined) => {
		if (bit) {
			Object.assign(look, bit);
		}
	};
	if (set.edge) {
		const edge = set.edge as Record<string, unknown>;
		if (r === r1 && edge.top) {
			look.top = edge.top;
		}
		if (r === r2 && edge.bottom) {
			look.bottom = edge.bottom;
		}
		if (c === c1 && edge.left) {
			look.left = edge.left;
		}
		if (c === c2 && edge.right) {
			look.right = edge.right;
		}
	}
	if (!head && !foot) {
		if (style.cols && (c - c1) % 2 === 0) {
			add(set.band);
		}
		if (style.rows) {
			add(i % 2 === 0 ? set.band : set.band2);
		}
		if (first || last) {
			add(set.side ?? { bold: true });
		}
	} else {
		add(head ? set.head : set.foot);
	}
	return look;
}
export type { Set as TableSet };
