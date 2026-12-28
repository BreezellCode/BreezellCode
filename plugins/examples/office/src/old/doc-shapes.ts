import { i16, i32, NO_BYTES, slice, u16, u32 } from './doc-bytes';

/** The records of the drawing layer ([MS-ODRAW]). */
export interface Shape {
	id: number;
	type: number;
	flip: string;
	/** Its properties by number: a value, or how long the data is. */ settings: Map<number, number>;
	data: Map<number, Buffer>;
	anchor?: number[];
	area?: number[];
	kids?: Shape[];
}
/** Goes through the records of the drawing layer that lie side by side. */
export function forEachRecord(
	bytes: Buffer,
	from: number,
	to: number,
	onRecord: (type: number, instance: number, start: number, end: number) => void,
): void {
	for (let offset = from; offset + 8 <= Math.min(to, bytes.length);) {
		const end = Math.min(to, bytes.length, offset + 8 + bytes.readUInt32LE(offset + 4));
		onRecord(bytes.readUInt16LE(offset + 2), bytes.readUInt16LE(offset) >> 4, offset + 8, end);
		offset = end;
	}
}
/** One shape: its kind, its settings and where it is. */
export function readShape(bytes: Buffer, from: number, to: number): Shape {
	const shape: Shape = { id: 0, type: 0, flip: '', settings: new Map(), data: new Map() };
	const rectAt = (offset: number) => [0, 4, 8, 12].map(field => i32(bytes, offset + field));
	forEachRecord(bytes, from, to, (type, instance, start, end) => {
		switch (type) {
			case 0xf00a: {
				const flags = u32(bytes, start + 4);
				shape.id = u32(bytes, start);
				shape.type = instance;
				shape.flip = `${flags & 64 ? 'h' : ''}${flags & 128 ? 'v' : ''}`;
				break;
			}
			case 0xf009:
				shape.area = rectAt(start);
				break;
			case 0xf00f:
				shape.anchor = rectAt(start);
				break;
			case 0xf00b:
			case 0xf121:
			case 0xf122: {
				let dataStart = start + instance * 6;
				for (let index = 0; index < instance && start + index * 6 + 6 <= end; index++) {
					const id = u16(bytes, start + index * 6);
					const value = u32(bytes, start + index * 6 + 2);
					shape.settings.set(id & 0x3fff, value);
					if (id & 0x8000) {
						shape.data.set(id & 0x3fff, slice(bytes, dataStart, Math.min(value, end - dataStart)));
						dataStart += value;
					}
				}
				break;
			}
		}
	});
	return shape;
}
/** A shape with those that it holds together. */
export function readGroup(bytes: Buffer, from: number, to: number, depth = 0): Shape | undefined {
	let leader: Shape | undefined;
	const kids: Shape[] = [];
	forEachRecord(bytes, from, to, (type, _, start, end) => {
		if (type === 0xf004) {
			const shape = readShape(bytes, start, end);
			if (leader) {
				kids.push(shape);
			} else {
				leader = shape;
			}
		} else if (type === 0xf003 && depth < 20) {
			const inner = readGroup(bytes, start, end, depth + 1);
			if (inner) {
				kids.push(inner);
			}
		}
	});
	if (leader) {
		(leader as Shape).kids = kids;
	}
	return leader;
}
/** A name or a text that a shape holds. */
export const textOf = (shape: Shape, id: number): string => (shape.data.get(id) ?? NO_BYTES).toString('utf16le').split('\0')[0];
/** The members of a list that a shape holds: points, or single numbers. */
export const listOf = (bytes: Buffer | undefined): number[][] => {
	const count = bytes ? Math.min(5000, u16(bytes, 0)) : 0;
	const size = bytes ? u16(bytes, 4) : 0;
	const entries: number[][] = [];
	for (let index = 0; bytes && index < count; index++) {
		entries.push(
			size === 2
				? [u16(bytes, 6 + index * 2)]
				: size === 8
					? [i32(bytes, 6 + index * 8), i32(bytes, 10 + index * 8)]
					: [i16(bytes, 6 + index * 4), i16(bytes, 8 + index * 4)],
		);
	}
	return entries;
};
/** What of a picture is cut off: left, top, right, bottom, as shares of its size. */
export const cropOf = (settings: Map<number, number> | undefined): number[] =>
	[0x102, 0x100, 0x103, 0x101].map(id => {
		const share = ((settings?.get(id) ?? 0) | 0) / 65536;
		return Math.abs(share) < 0.99 ? share : 0;
	});
