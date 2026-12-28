/** Where things lie on a slide, for the worker and the page alike. */
export type Box = { x: number; y: number; w: number; h: number; r?: number; fx?: boolean; fy?: boolean };
/** A point on a shape that lay in one box, when it lies in another. */
export function carry([pointX, pointY]: [number, number], from: Box, to: Box): [number, number] {
	const turn = (x: number, y: number, degrees: number): [number, number] => {
		const radians = (degrees * Math.PI) / 180;
		return [x * Math.cos(radians) - y * Math.sin(radians), x * Math.sin(radians) + y * Math.cos(radians)];
	};
	let [offsetX, offsetY] = turn(pointX - from.x - from.w / 2, pointY - from.y - from.h / 2, -(from.r ?? 0));
	if (!!from.fx !== !!to.fx) {
		offsetX = -offsetX;
	}
	if (!!from.fy !== !!to.fy) {
		offsetY = -offsetY;
	}
	const [turnedX, turnedY] = turn(from.w ? (offsetX / from.w) * to.w : 0, from.h ? (offsetY / from.h) * to.h : 0, to.r ?? 0);
	return [to.x + to.w / 2 + turnedX, to.y + to.h / 2 + turnedY];
}
/** Where a connector begins and ends. */
export function endsOf(box: Box): [[number, number], [number, number]] {
	const pointAt = (x: number, y: number): [number, number] => carry([x, y], { x: 0, y: 0, w: 1, h: 1 }, { ...box, fx: false, fy: false });
	return [pointAt(box.fx ? 1 : 0, box.fy ? 1 : 0), pointAt(box.fx ? 0 : 1, box.fy ? 0 : 1)];
}
/** The box around things, turned ones as far as they reach. */
export function boundsOf(list: Box[]): Box {
	let x1 = Infinity;
	let y1 = Infinity;
	let x2 = -Infinity;
	let y2 = -Infinity;
	for (const box of list) {
		const radians = ((box.r ?? 0) * Math.PI) / 180;
		const width = Math.abs(box.w * Math.cos(radians)) + Math.abs(box.h * Math.sin(radians));
		const height = Math.abs(box.w * Math.sin(radians)) + Math.abs(box.h * Math.cos(radians));
		const middleX = box.x + box.w / 2;
		const middleY = box.y + box.h / 2;
		x1 = Math.min(x1, middleX - width / 2);
		y1 = Math.min(y1, middleY - height / 2);
		x2 = Math.max(x2, middleX + width / 2);
		y2 = Math.max(y2, middleY + height / 2);
	}
	return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
/** The points of a shape that a connector can hold on to, counted as the file counts them. */
export function sites(box: Box, preset?: string): [number, number][] {
	const pointAt = (x: number, y: number): [number, number] => carry([x, y], { x: 0, y: 0, w: 1, h: 1, fx: box.fx, fy: box.fy }, box);
	const corner = 0.1464;
	return preset === 'ellipse'
		? [
				pointAt(0.5, 0),
				pointAt(corner, corner),
				pointAt(0, 0.5),
				pointAt(corner, 1 - corner),
				pointAt(0.5, 1),
				pointAt(1 - corner, 1 - corner),
				pointAt(1, 0.5),
				pointAt(1 - corner, corner),
			]
		: preset === 'triangle'
			? [pointAt(0.5, 0), pointAt(0.25, 0.5), pointAt(0, 1), pointAt(0.5, 1), pointAt(1, 1), pointAt(0.75, 0.5)]
			: [pointAt(0.5, 0), pointAt(0, 0.5), pointAt(0.5, 1), pointAt(1, 0.5)];
}
