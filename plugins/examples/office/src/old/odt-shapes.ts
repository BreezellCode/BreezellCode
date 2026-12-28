import { isShape, shapeName } from './word-names';

const SHAPE_NAMES: Record<string, string> = {
	rectangle: 'rect',
	'round-rectangle': 'roundRect',
	ellipse: 'ellipse',
	'isosceles-triangle': 'triangle',
	'right-triangle': 'rtTriangle',
	cross: 'plus',
	ring: 'donut',
	paper: 'foldedCorner',
	smiley: 'smileyFace',
	lightning: 'lightningBolt',
	forbidden: 'noSmoking',
	'rectangular-callout': 'wedgeRectCallout',
	'round-rectangular-callout': 'wedgeRoundRectCallout',
	'round-callout': 'wedgeEllipseCallout',
	'pentagon-right': 'homePlate',
	'chevron-right': 'chevron',
	'block-arc': 'blockArc',
};
/** The name that Word has for a shape. */
export const shapeOf = (type: string | undefined): string => {
	if (!type) {
		return 'rect';
	}
	const codeMatch = /^mso-spt(\d+)$/.exec(type);
	if (codeMatch) {
		return shapeName(+codeMatch[1]);
	}
	const name =
		SHAPE_NAMES[type] ??
		type
			.replace(/^ooxml-/, '')
			.replace(/^flowchart-/, 'flow-chart-')
			.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
	return isShape(name) ? name : 'rect';
};
/** An svg path's points, and the steps between them as the drawing layer counts them. */
export function pathOf(path: string): [number[][], number[]] {
	const points: number[][] = [];
	const steps: number[] = [];
	let x = 0;
	let y = 0;
	let startX = 0;
	let startY = 0;
	for (const segment of path.slice(0, 200000).matchAll(/([a-z])([^a-z]*)/gi)) {
		const command = segment[1].toLowerCase();
		const isRelative = command === segment[1];
		const values = (segment[2].match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
		const lineTo = (toX: number, toY: number) => {
			x = toX;
			y = toY;
			points.push([toX, toY]);
		};
		const originX = () => (isRelative ? x : 0);
		const originY = () => (isRelative ? y : 0);
		if (points.length > 4000) {
			break;
		}
		if (command === 'z') {
			steps.push(0x6001);
			x = startX;
			y = startY;
		} else if (command === 'h' || command === 'v') {
			for (const value of values) {
				lineTo(command === 'h' ? originX() + value : x, command === 'v' ? originY() + value : y);
				steps.push(1);
			}
		} else if (command === 'm' || command === 'l' || command === 't') {
			for (let index = 0; index + 1 < values.length; index += 2) {
				lineTo(originX() + values[index], originY() + values[index + 1]);
				steps.push(command === 'm' && !index ? 0x4000 : 1);
				if (command === 'm' && !index) {
					startX = x;
					startY = y;
				}
			}
		} else if (command === 'c') {
			for (let index = 0; index + 5 < values.length; index += 6) {
				const fromX = originX();
				const fromY = originY();
				points.push([fromX + values[index], fromY + values[index + 1]], [fromX + values[index + 2], fromY + values[index + 3]]);
				lineTo(fromX + values[index + 4], fromY + values[index + 5]);
				steps.push(0x2001);
			}
		} else {
			const argCount = { s: 4, q: 4, a: 7 }[command];
			for (let index = 0; argCount && index + argCount <= values.length; index += argCount) {
				lineTo(originX() + values[index + argCount - 2], originY() + values[index + argCount - 1]);
				steps.push(1);
			}
		}
	}
	return [points, steps];
}
