import UTIF from 'utif2';
import { Problem } from '../core/problem';
import { TYPE_SIZES } from './exif';
import { bilevelPng, encodePng, turnedPng } from './png';

/* TIFF, which browsers do not show: a page of it is decoded here and given to the page as a PNG. */

type Ifd = Record<string, number[] | undefined> & { width: number; height: number; data?: Uint8Array };
const MOST = 200e6;
(globalThis as { window?: object }).window ??= {}; // it looks there for a converter of CMYK, and takes a simple one without it
/** LZW of a TIFF. The one that comes with the package runs in a circle when the data are damaged. */
UTIF.decode._decodeLZW = (bytes, from, length, output, target) => {
	const before = new Uint16Array(4097);
	const lastByte = new Uint8Array(4097);
	const lengths = new Uint16Array(4097).fill(1, 0, 256);
	const end = Math.min(from + length, bytes.length) * 8;
	let bitAt = from * 8;
	let bits = 9;
	let next = 258;
	let previous = -1;
	while (bitAt + bits <= end && target < output.length) {
		const byteAt = bitAt >> 3;
		const code =
			(((bytes[byteAt] << 16) | (bytes[byteAt + 1] << 8) | bytes[byteAt + 2]) >> (24 - (bitAt & 7) - bits)) & ((1 << bits) - 1);
		bitAt += bits;
		if (code === 257 || code > next) {
			return;
		}
		if (code === 256) {
			bits = 9;
			next = 258;
			previous = -1;
			continue;
		}
		if (previous < 0) {
			if (code > 255) {
				return;
			}
			output[target++] = previous = code;
			continue;
		}
		const isKnown = code < next;
		const length = lengths[isKnown ? code : previous];
		let entry = isKnown ? code : previous;
		for (let i = target + length - 1; i > target; i--) {
			output[i] = lastByte[entry];
			entry = before[entry];
		}
		output[target] = entry;
		target += length;
		if (!isKnown) {
			output[target++] = entry;
		}
		if (next < 4096) {
			before[next] = previous;
			lastByte[next] = entry;
			lengths[next] = lengths[previous] + 1;
			if (++next === (1 << bits) - 1 && bits < 12) {
				bits++;
			}
		}
		previous = code;
	}
};
/** The pages of a TIFF; small pictures of pages and parts without pixels are left out. */
export class Tiff {
	private readonly pages: Ifd[];
	private readonly buffer: ArrayBuffer;
	constructor(bytes: Uint8Array) {
		let found: Ifd[];
		try {
			this.buffer = sound(new Uint8Array(bytes)).buffer;
			found = UTIF.decode(this.buffer, { parseMN: false }) as Ifd[];
		} catch (error) {
			throw new Problem('damaged', String(error));
		}
		const sized = found.filter(page => page.t256?.[0] && page.t257?.[0]);
		const whole = sized.filter(page => !((page.t254?.[0] ?? 0) & 1));
		this.pages = whole.length ? whole : sized;
		if (!this.pages.length) {
			throw new Problem('damaged');
		}
	}
	get count(): number {
		return this.pages.length;
	}
	/** Upright, as it is shown. */
	size(pageIndex: number): { w: number; h: number } {
		const page = this.page(pageIndex);
		const width = page.t256![0];
		const height = page.t257![0];
		return (page.t274?.[0] ?? 1) > 4 ? { w: height, h: width } : { w: width, h: height };
	}
	private page(pageIndex: number): Ifd {
		const page = this.pages[pageIndex];
		if (!page) {
			throw new Problem('notFound', `page ${pageIndex + 1}`);
		}
		return page;
	}
	png(pageIndex: number): Uint8Array {
		const page = this.page(pageIndex);
		const width = page.t256![0];
		const height = page.t257![0];
		const way = page.t274?.[0] ?? 1;
		if (width * height > MOST) {
			throw new Problem('tooLarge', `${width} × ${height}`);
		}
		try {
			let rgba = this.planes(page, width, height);
			if (!rgba) {
				UTIF.decodeImage(this.buffer, page as never, this.pages as never);
				if (!page.data) {
					throw new Error('no pixels');
				}
				if (page.width !== width || page.height !== height) {
					throw new Error('a size that does not fit');
				}
				const samples = page.t277?.[0] ?? 1;
				const bits = page.t258?.[0] ?? 1;
				const colorKind = page.t262?.[0] ?? 0;
				if (bits === 1 && samples === 1 && colorKind < 2) {
					const file = bilevelPng(page.data, width, height, colorKind === 0);
					page.data = undefined;
					return way > 1 ? turnedPng(file, way) : file;
				}
				rgba = UTIF.toRGBA8(page as never);
				page.data = undefined;
			}
			const file = encodePng(rgba, width, height);
			return way > 1 ? turnedPng(file, way) : file;
		} catch (error) {
			throw error instanceof Problem ? error : new Problem('damaged', String(error));
		}
	}
	/** Colours that lie one after the other, each as a grey picture of its own. */
	private planes(page: Ifd, width: number, height: number): Uint8Array | undefined {
		const samples = page.t277?.[0] ?? 1;
		if (page.t284?.[0] !== 2 || samples < 2) {
			return undefined;
		}
		const offsets = page.t273 ?? page.t324;
		const lengths = page.t279 ?? page.t325;
		if (!offsets || !lengths || samples < 3 || page.t258?.[0] !== 8 || page.t262?.[0] !== 2) {
			throw new Error('planes of another kind');
		}
		const rgba = new Uint8Array(width * height * 4).fill(255);
		const stripsPerPlane = offsets.length / samples;
		for (let plane = 0; plane < Math.min(4, samples); plane++) {
			const planePage = {
				...page,
				t277: [1],
				t258: [8],
				t262: [1],
				t284: [1],
				[page.t273 ? 't273' : 't324']: offsets.slice(plane * stripsPerPlane, (plane + 1) * stripsPerPlane),
				[page.t279 ? 't279' : 't325']: lengths.slice(plane * stripsPerPlane, (plane + 1) * stripsPerPlane),
				data: undefined,
			} as unknown as Ifd;
			UTIF.decodeImage(this.buffer, planePage as never, this.pages as never);
			for (let i = 0; i < width * height; i++) {
				rgba[i * 4 + plane] = planePage.data![i];
			}
		}
		return rgba;
	}
}

/** The same file with nothing in its lists of fields that would never end: pages in a circle, values far beyond the file. What only cameras need is left out. */
function sound(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
	const view = new DataView(bytes.buffer);
	const little = bytes[0] === 0x49;
	const uint16 = (at: number) => view.getUint16(at, little);
	const uint32 = (at: number) => view.getUint32(at, little);
	const seenLists = new Set<number>();
	for (let link = 4, list = uint32(link); list; list = uint32(link)) {
		const fieldCount = list + 2 <= bytes.length ? uint16(list) : 0;
		const listEnd = list + 2 + fieldCount * 12;
		if (!fieldCount || seenLists.has(list) || listEnd + 4 > bytes.length || seenLists.size > 5000) {
			view.setUint32(link, 0, little);
			break;
		}
		seenLists.add(list);
		for (let fieldAt = list + 2; fieldAt < listEnd; fieldAt += 12) {
			const valueBytes = (TYPE_SIZES[uint16(fieldAt + 2)] ?? 0) * uint32(fieldAt + 4);
			if (
				(valueBytes > 4 && uint32(fieldAt + 8) + valueBytes > bytes.length) ||
				[330, 34665, 34853, 50740, 61440].includes(uint16(fieldAt))
			) {
				view.setUint32(fieldAt + 4, 0, little);
			}
		}
		link = listEnd;
	}
	if (!seenLists.size) {
		throw new Error('no pages');
	}
	return bytes;
}
