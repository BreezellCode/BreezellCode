/*
 * What a camera wrote into a picture (EXIF): read, and put into the file that is saved. A block of it is a small
 * TIFF file of its own; every place in it counts from its first byte, so what is in it stays where it is and
 * only grows at the end.
 */

/** What is worth showing of it. */
export interface Details {
	date?: string;
	camera?: string;
	lens?: string;
	/** Seconds. */
	time?: number;
	f?: number;
	iso?: number;
	/** Millimetres. */
	focal?: number;
	lat?: number;
	lon?: number;
	by?: string;
	title?: string;
	program?: string;
}
type Field = { at: number; type: number; count: number; /** Where its values are. */ from: number };
/** Bytes that a value takes, by the number of its type. */
export const TYPE_SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const ORIENTATION = 0x112;
const EXIF_FIELDS = 0x8769;
const GPS_FIELDS = 0x8825;

class Block {
	private readonly view: DataView;
	private readonly little: boolean;
	constructor(readonly bytes: Uint8Array) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.little = bytes[0] === 0x49;
		if (bytes.length < 8 || this.u16(2) !== 42) {
			throw new Error('not EXIF');
		}
	}
	u16(at: number): number {
		return this.view.getUint16(at, this.little);
	}
	u32(at: number): number {
		return this.view.getUint32(at, this.little);
	}
	put16(at: number, value: number): void {
		this.view.setUint16(at, value, this.little);
	}
	put32(at: number, value: number): void {
		this.view.setUint32(at, value, this.little);
	}
	get first(): number {
		return this.u32(4);
	}
	fields(at: number): Map<number, Field> {
		const fields = new Map<number, Field>();
		if (!at || at + 2 > this.bytes.length) {
			return fields;
		}
		const fieldCount = this.u16(at);
		for (let i = 0; i < fieldCount; i++) {
			const fieldAt = at + 2 + i * 12;
			if (fieldAt + 12 > this.bytes.length) {
				break;
			}
			const type = this.u16(fieldAt + 2);
			const count = this.u32(fieldAt + 4);
			const size = (TYPE_SIZES[type] ?? 0) * count;
			const from = size > 4 ? this.u32(fieldAt + 8) : fieldAt + 8;
			if (size && from + size <= this.bytes.length) {
				fields.set(this.u16(fieldAt), { at: fieldAt, type, count: count, from });
			}
		}
		return fields;
	}
	number(field: Field | undefined, index = 0): number | undefined {
		if (!field || index >= field.count) {
			return undefined;
		}
		const valueAt = field.from + index * TYPE_SIZES[field.type];
		switch (field.type) {
			case 1:
			case 7:
				return this.bytes[valueAt];
			case 3:
				return this.u16(valueAt);
			case 4:
				return this.u32(valueAt);
			case 9:
				return this.view.getInt32(valueAt, this.little);
			case 5:
			case 10: {
				const [numerator, denominator] =
					field.type === 5
						? [this.u32(valueAt), this.u32(valueAt + 4)]
						: [this.view.getInt32(valueAt, this.little), this.view.getInt32(valueAt + 4, this.little)];
				return denominator ? numerator / denominator : undefined;
			}
		}
		return undefined;
	}
	text(field: Field | undefined): string | undefined {
		if (!field || (field.type !== 2 && field.type !== 7)) {
			return undefined;
		}
		const text = new TextDecoder()
			.decode(this.bytes.subarray(field.from, field.from + field.count))
			.split('\0')[0]
			.trim();
		return text || undefined;
	}
}
const block = (bytes: Uint8Array | undefined): Block | undefined => {
	try {
		return bytes && new Block(bytes);
	} catch {
		return undefined;
	}
};

/** How the picture has to be turned to stand upright: 1 to 8, 1 for as it is. */
export function orientation(bytes: Uint8Array | undefined): number {
	const exif = block(bytes);
	const way = exif?.number(exif.fields(exif.first).get(ORIENTATION)) ?? 1;
	return way >= 1 && way <= 8 ? way : 1;
}

export function details(bytes: Uint8Array | undefined): Details {
	const exif = block(bytes);
	if (!exif) {
		return {};
	}
	const pictureFields = exif.fields(exif.first);
	const cameraFields = exif.fields(exif.number(pictureFields.get(EXIF_FIELDS)) ?? 0);
	const placeFields = exif.fields(exif.number(pictureFields.get(GPS_FIELDS)) ?? 0);
	const text = (fields: Map<number, Field>, tag: number) => exif.text(fields.get(tag));
	const cameraNumber = (tag: number) => exif.number(cameraFields.get(tag)) || undefined;
	const make = text(pictureFields, 0x10f);
	const model = text(pictureFields, 0x110);
	const coordinate = (tag: number, negativeSide: string) => {
		const field = placeFields.get(tag);
		const [degrees, minutes, seconds] = [0, 1, 2].map(index => exif.number(field, index));
		return degrees === undefined
			? undefined
			: (degrees + (minutes ?? 0) / 60 + (seconds ?? 0) / 3600) *
					(exif.text(placeFields.get(tag - 1))?.toUpperCase() === negativeSide ? -1 : 1);
	};
	const lat = coordinate(2, 'S');
	const lon = coordinate(4, 'W');
	return withoutMissing({
		date: (text(cameraFields, 0x9003) ?? text(pictureFields, 0x132))?.replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3').replace(' ', 'T'),
		camera: model && make && !model.toLowerCase().startsWith(make.split(' ')[0].toLowerCase()) ? `${make} ${model}` : (model ?? make),
		lens: text(cameraFields, 0xa434),
		time: cameraNumber(0x829a),
		f: cameraNumber(0x829d),
		iso: cameraNumber(0x8827),
		focal: cameraNumber(0x920a),
		...(lat !== undefined && lon !== undefined && (lat || lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : {}),
		by: text(pictureFields, 0x13b),
		title: text(pictureFields, 0x10e),
		program: text(pictureFields, 0x131),
	});
}
const withoutMissing = <T extends object>(object: T): T =>
	Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as T;

/** A block that says nothing but how to turn. */
export const onlyOrientation = (way: number): Uint8Array =>
	Uint8Array.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, way, 0, 0, 0, 0, 0, 0]);
/** The same block with another orientation; a damaged one is not worth keeping. */
export function exifTurned(bytes: Uint8Array | undefined, way: number): Uint8Array {
	try {
		return withOrientation(bytes, way);
	} catch {
		return onlyOrientation(way);
	}
}
function withOrientation(bytes: Uint8Array | undefined, way: number): Uint8Array {
	// a copy: `slice` of a Buffer is none
	const exif = block(bytes && new Uint8Array(bytes));
	if (!exif) {
		return onlyOrientation(way);
	}
	const field = exif.fields(exif.first).get(ORIENTATION);
	if (field?.type === 3) {
		exif.put16(field.from, way);
		return exif.bytes;
	}
	// there is none yet: the list of fields is written once more behind everything else, with it
	const oldList = exif.first;
	const fieldCount = exif.u16(oldList);
	const newList = exif.bytes.length + (exif.bytes.length % 2);
	const grown = new Uint8Array(newList + 2 + (fieldCount + 1) * 12 + 4);
	grown.set(exif.bytes);
	const grownBlock = new Block(grown);
	let target = newList + 2;
	let isWritten = false;
	const writeOrientation = () => {
		grownBlock.put16(target, ORIENTATION);
		grownBlock.put16(target + 2, 3);
		grownBlock.put32(target + 4, 1);
		grownBlock.put16(target + 8, way);
		target += 12;
		isWritten = true;
	};
	for (let i = 0; i < fieldCount; i++) {
		const source = oldList + 2 + i * 12;
		const tag = exif.u16(source);
		if (!isWritten && tag > ORIENTATION) {
			writeOrientation();
		}
		if (tag !== ORIENTATION) {
			grown.set(exif.bytes.subarray(source, source + 12), target);
			target += 12;
		}
	}
	if (!isWritten) {
		writeOrientation();
	}
	grownBlock.put16(newList, (target - newList - 2) / 12);
	grownBlock.put32(target, exif.u32(oldList + 2 + fieldCount * 12));
	grownBlock.put32(4, newList);
	return grown;
}
/** The block for a picture that was drawn anew: upright, with its new size, and without the small picture in it, which shows what was there before. `isHidden`: also without what only the maker of the camera can read, where another one may be. */
export function exifForRedrawn(bytes: Uint8Array, width: number, height: number, isHidden: boolean): Uint8Array | undefined {
	const exif = block(exifTurned(bytes, 1));
	if (!exif) {
		return undefined;
	}
	const blank = (from: number, length: number) => {
		exif.bytes.fill(0, from, from + length);
	};
	const pictureFields = exif.fields(exif.first);
	const nextLinkAt = exif.first + 2 + exif.u16(exif.first) * 12;
	const thumbnailFields = exif.fields(exif.u32(nextLinkAt));
	const thumbnailAt = exif.number(thumbnailFields.get(0x201));
	const thumbnailLength = exif.number(thumbnailFields.get(0x202));
	if (thumbnailAt && thumbnailLength) {
		blank(thumbnailAt, thumbnailLength);
	}
	for (const strips of [thumbnailFields.get(0x111)]) {
		const stripLengths = thumbnailFields.get(0x117);
		for (let i = 0; strips && i < strips.count; i++) {
			blank(exif.number(strips, i) ?? 0, exif.number(stripLengths, i) ?? 0);
		}
	}
	exif.put32(nextLinkAt, 0);
	const cameraFields = exif.fields(exif.number(pictureFields.get(EXIF_FIELDS)) ?? 0);
	const putSize = (field: Field | undefined, value: number) => {
		if (field?.type === 3 && value < 65536) {
			exif.put16(field.from, value);
		} else if (field?.type === 4) {
			exif.put32(field.from, value);
		}
	};
	putSize(cameraFields.get(0xa002), width);
	putSize(cameraFields.get(0xa003), height);
	putSize(pictureFields.get(0x100), width);
	putSize(pictureFields.get(0x101), height);
	if (isHidden) {
		const makerNote = cameraFields.get(0x927c);
		if (makerNote) {
			blank(makerNote.from, makerNote.count);
		}
	}
	return thumbnailAt && thumbnailLength && thumbnailAt + thumbnailLength >= exif.bytes.length - 1 && exif.first < thumbnailAt
		? exif.bytes.slice(0, thumbnailAt)
		: exif.bytes;
}
