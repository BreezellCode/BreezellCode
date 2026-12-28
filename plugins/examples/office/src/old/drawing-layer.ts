/** Things of the drawing layer, as all the older formats have them: where they lie, what they are and how they are filled. */

/** Lengths of the drawing layer in one of the text, which counts in twips. */
export const EMU_PER_TWIP = 635;
/** Where a drawing lies that is not in the line; lengths in EMU, 12,700 to a point. */
export interface Place {
	x: number;
	y: number;
	fromX: string;
	fromY: string;
	alignX?: string;
	alignY?: string;
	wrap: 'none' | 'square' | 'topAndBottom';
	side?: string;
	isBehindText?: boolean;
	margins?: number[];
}
export interface Fade {
	colors: string[];
	/** Clockwise, from left to right when it is 0. */ angle: number;
}
/** A fill from one colour to another in the drawing layer of the old formats: from below to above, turned against the clock, and `focus` says where in it the second colour stands. */
export const fadeOf = (color: string, backColor: string, rotation: number, focus: number): Fade => ({
	colors:
		focus > 75
			? [backColor, color]
			: focus > 25
				? [color, backColor, color]
				: focus < -25 && focus > -75
					? [backColor, color, backColor]
					: [color, backColor],
	angle: 270 - rotation,
});
/** A thing of the drawing layer, whichever format it comes from. `kids`: it is a group, `area` are the lengths by which their `rect` counts. `art`: letters drawn as a picture. */
export interface Drawing {
	shape: string;
	picture?: string;
	cut?: number[];
	alt?: string;
	turn?: number;
	flip?: string;
	fill?: string;
	fade?: Fade;
	lineColor?: string;
	lineWidth?: number;
	padding?: number[];
	isVertical?: boolean;
	verticalAlign?: string;
	text?: string;
	/** As high as its text asks for. */ growsWithText?: boolean;
	/** Drawn freely instead of being a known shape. */ path?: string;
	wordArt?: { text: string; font: string };
	rect?: number[];
	area?: number[];
	children?: Drawing[];
}
/** Where the drawing layer places something, by the numbers it uses for that; `x` and `y` count when there is no word for it. */
export const placementOf = (
	horizontal: number | undefined,
	horizontalFrom: number | undefined,
	vertical: number | undefined,
	verticalFrom: number | undefined,
	x: number,
	y: number,
	defaults: [string, string],
) => ({
	x,
	y,
	fromX: ['margin', 'page', 'column', 'character'][horizontalFrom ?? -1] ?? defaults[0],
	fromY: ['margin', 'page', 'paragraph', 'line'][verticalFrom ?? -1] ?? defaults[1],
	alignX: ['left', 'center', 'right', 'inside', 'outside'][(horizontal ?? 0) - 1],
	alignY: ['top', 'center', 'bottom', 'inside', 'outside'][(vertical ?? 0) - 1],
});
/** A free line: its points, the steps from one to the next as the drawing layer counts them, and the edges by which the points count. */
export function freeLine(points: number[][], steps: number[], [left, top, right, bottom]: number[]): string | undefined {
	const width = right - left;
	const height = bottom - top;
	if (
		!(width > 0 && height > 0) ||
		points.length < 2 ||
		points.length > 4000 ||
		points.some(point => point.length < 2 || point.some(coordinate => !(Math.abs(coordinate) < 1 << 28)))
	) {
		return undefined;
	}
	let next = 0;
	let xml = '';
	let isOpen = false;
	const takePoints = (count: number) => {
		let pointsXml = '';
		for (; count > 0 && next < points.length; count--, next++) {
			pointsXml += `<a:pt x="${Math.round(points[next][0] - left)}" y="${Math.round(points[next][1] - top)}"/>`;
		}
		return pointsXml;
	};
	const moveToNext = () => {
		const pointXml = takePoints(1);
		if (pointXml) {
			xml += `<a:moveTo>${pointXml}</a:moveTo>`;
			isOpen = true;
		}
	};
	for (const step of steps.length ? steps : [0x4000, points.length - 1]) {
		const count = step & 0x1fff;
		const command = (step >> 13) & 7;
		if (command === 2) {
			moveToNext();
		} else if (command === 3) {
			xml += isOpen ? '<a:close/>' : '';
			isOpen = false;
		} else if (command === 5 && ((count >> 8) & 31) < 10) {
			return undefined;
		} else if (command < 2) {
			if (!isOpen) {
				moveToNext();
			}
			for (let segment = 0; segment < count && next + command * 2 < points.length; segment++) {
				xml += command ? `<a:cubicBezTo>${takePoints(3)}</a:cubicBezTo>` : `<a:lnTo>${takePoints(1)}</a:lnTo>`;
			}
		}
	}
	return (
		xml &&
		`<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${Math.round(width)}" h="${Math.round(height)}">${xml}</a:path></a:pathLst></a:custGeom>`
	);
}
/** How text goes around it, by the numbers of the old files. */
export const wrapOf = (wrapCode: number, sideCode: number): Pick<Place, 'wrap' | 'side'> => ({
	wrap: wrapCode === 1 ? 'topAndBottom' : wrapCode === 3 ? 'none' : 'square',
	side: ['bothSides', 'left', 'right', 'largest'][sideCode],
});
