import type { SheetOut } from './xlsx-out';

/** What lies on the cells of an old file ([MS-ODRAW]): a tree of records, of which only the places and the pictures matter here. */
export interface Placed {
	/** From and to: column, how far into it (of 1024), row, how far into that (of 256). */ cells: number[];
	/** The number of its picture. */ picture?: number;
}
function* drawingRecords(bytes: Buffer): Generator<{ type: number; inst: number; b: Buffer }> {
	for (let at = 0; at + 8 <= bytes.length;) {
		const head = bytes.readUInt16LE(at);
		const type = bytes.readUInt16LE(at + 2);
		const length = bytes.readUInt32LE(at + 4);
		if (type < 0xf000) {
			return;
		}
		at += 8;
		if ((head & 15) === 15) {
			continue;
		}
		yield { type, inst: head >> 4, b: bytes.subarray(at, at + length) };
		at += length;
	}
}

/** The shapes of one record. */
export function placedShapes(bytes: Buffer): Placed[] {
	const placed: Placed[] = [];
	let picture: number | undefined;
	for (const record of drawingRecords(bytes)) {
		if (record.type === 0xf00a) {
			picture = undefined;
		} else if (record.type === 0xf00b) {
			for (let i = 0; i < record.inst && i * 6 + 6 <= record.b.length; i++) {
				if ((record.b.readUInt16LE(i * 6) & 0x3fff) === 0x104) {
					picture = record.b.readUInt32LE(i * 6 + 2);
				}
			}
		} else if (record.type === 0xf010 && record.b.length >= 18) {
			placed.push({ cells: Array.from({ length: 8 }, (_, i) => record.b.readUInt16LE(2 + i * 2)), picture: picture });
		}
	}
	return placed;
}
/** Where that is on the sheet, in points of the screen. */
export function anchorOf(placed: Placed, sheet: SheetOut): { from: Corner; to: Corner } {
	const widthOf = (col: number) => {
		const props = sheet.cols.find(candidate => col + 1 >= Number(candidate.min) && col + 1 <= Number(candidate.max));
		return props?.hidden ? 0 : Number(props?.width ?? sheet.defaults.defaultColWidth ?? 8 + 5 / 7) * 7;
	};
	const heightOf = (row: number) => {
		const props = sheet.rows.get(row);
		return props?.hidden ? 0 : (Number(props?.ht ?? sheet.defaults.defaultRowHeight) * 4) / 3;
	};
	const cornerAt = (col: number, across: number, row: number, down: number) => ({
		c: col,
		r: row,
		x: Math.round(widthOf(col) * Math.min(1, across / 1024)),
		y: Math.round(heightOf(row) * Math.min(1, down / 256)),
	});
	const [a, b, c, d, e, f, g, h] = placed.cells;
	return { from: cornerAt(a, b, c, d), to: cornerAt(e, f, g, h) };
}
interface Corner {
	r: number;
	c: number;
	x: number;
	y: number;
}

/** The pictures of a file, in their order; undefined for kinds that cannot be shown. */
export function storedPictures(bytes: Buffer): ({ data: string; ext: string } | undefined)[] {
	const out: ({ data: string; ext: string } | undefined)[] = [];
	for (const record of drawingRecords(bytes)) {
		if (record.type !== 0xf007) {
			continue;
		}
		const picture = record.b.subarray(36 + record.b[33]);
		const type = picture.length > 8 ? picture.readUInt16LE(2) : 0;
		const body = picture.subarray(8);
		let ext: string | undefined;
		let data = body;
		if (type === 0xf01e || type === 0xf01d || type === 0xf02a) {
			ext = type === 0xf01e ? 'png' : 'jpeg';
			const start = [17, 33].find(offset =>
				type === 0xf01e ? body.readUInt32BE(offset) === 0x89504e47 : body.readUInt16BE(offset) === 0xffd8,
			);
			if (start === undefined) {
				ext = undefined;
			} else {
				data = body.subarray(start);
			}
		} else if (type === 0xf01f && body.length > 60) {
			const bitmap = body.subarray(body.readUInt32LE(17) === 40 ? 17 : 33);
			const bitsPerPixel = bitmap.readUInt16LE(14);
			const colorCount = bitmap.readUInt32LE(32) || (bitsPerPixel <= 8 ? 1 << bitsPerPixel : 0);
			const header = Buffer.alloc(14);
			header.write('BM', 0, 'latin1');
			header.writeUInt32LE(14 + bitmap.length, 2);
			header.writeUInt32LE(14 + 40 + colorCount * 4 + (bitmap.readUInt32LE(16) === 3 ? 12 : 0), 10);
			ext = 'bmp';
			data = Buffer.concat([header, bitmap]);
		}
		out.push(ext ? { ext, data: data.toString('base64') } : undefined);
	}
	return out;
}
