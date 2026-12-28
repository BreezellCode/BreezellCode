import type { Corner, Thing } from './things';
import { childNamed, Patch, rawOf, textOf, Xml } from '../core/xml';

// where something lies on the cells, as the parts of a file say it

const EMU_PER_PIXEL = 9525;
export const toEmu = (pixels: number): number => Math.round(pixels * EMU_PER_PIXEL);
export const fromEmu = (emu: number): number => emu / EMU_PER_PIXEL;
type CornerChange = (from: Corner, to: Corner) => { from: Corner; to: Corner };

export const cornerOf = (element: Xml): Corner => ({
	r: +textOf(childNamed(element, 'row')) || 0,
	c: +textOf(childNamed(element, 'col')) || 0,
	x: fromEmu(+textOf(childNamed(element, 'colOff')) || 0),
	y: fromEmu(+textOf(childNamed(element, 'rowOff')) || 0),
});
/** Puts what has two corners where a thing lies. A thing that has a size instead of a second corner takes the old one along. */
export const placedAt =
	(thing: Thing): CornerChange =>
	(from, to) => ({
		from: thing.from,
		to: thing.to ?? { ...to, r: to.r + thing.from.r - from.r, c: to.c + thing.from.c - from.c },
	});
/** An anchor with other corners; nothing changes in its text but the numbers that are others now. */
export function withCorners(anchor: Xml, change: CornerChange): string {
	const patch = new Patch(rawOf(anchor));
	const put = (element: Xml, old: Corner, now: Corner) => {
		for (const [name, oldNumber, number] of [
			['row', old.r, now.r],
			['rowOff', toEmu(old.y), toEmu(now.y)],
			['col', old.c, now.c],
			['colOff', toEmu(old.x), toEmu(now.x)],
		] as const) {
			const written = childNamed(element, name);
			if (written && oldNumber !== number) {
				patch.replace(written.open - anchor.start, written.close - anchor.start, String(number));
			}
		}
	};
	const [from, to] = [childNamed(anchor, 'from'), childNamed(anchor, 'to')];
	if (from && to) {
		const [oldFrom, oldTo] = [cornerOf(from), cornerOf(to)];
		const corners = change(oldFrom, oldTo);
		put(from, oldFrom, corners.from);
		put(to, oldTo, corners.to);
	}
	return patch.apply();
}
/** The same for a shape of an older drawing. Its anchor is eight numbers: column, how far into it, row, how far into that, and so for the other corner. */
export const withShapeCorners = (shape: string, change: CornerChange): string =>
	shape.replace(/(<x:Anchor>)([^<]*)/, (all, tag, anchor) => {
		const written: string[] = anchor.split(',');
		if (written.length !== 8) {
			return all;
		}
		const [c1, x1, r1, y1, c2, x2, r2, y2] = written.map(Number);
		const { from, to } = change({ r: r1, c: c1, x: x1, y: y1 }, { r: r2, c: c2, x: x2, y: y2 });
		const numbers = [from.c, from.x, from.r, from.y, to.c, to.x, to.r, to.y].map(Math.round);
		return tag + written.map((text, i) => text.replace(/-?\d+/, String(numbers[i]))).join(',');
	});
