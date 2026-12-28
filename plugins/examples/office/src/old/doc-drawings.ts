import { inflateSync } from 'node:zlib';
import { dibToPng } from '../core/legacy';
import { i16, i32, slice, u16, u32, u8 } from './doc-bytes';
import type { Story, WriteStory } from './doc';
import { DocFile } from './doc-file';
import { cropOf, forEachRecord, listOf, readGroup, readShape, Shape, textOf } from './doc-shapes';
import { Flow } from './docx-flow';
import type { DocxOut } from './docx-out';
import { Drawing, EMU_PER_TWIP, fadeOf, freeLine, placementOf, wrapOf } from './drawing-layer';
import { placeableWmf } from './pictures';
import { shapeName } from './word-names';

interface LinePicture {
	name?: string;
	width: number;
	height: number;
	crop?: number[];
	shape?: Shape;
}

/** The pictures and shapes of an old Word file: those in the lines of the text and those on the page. */
export class Drawings {
	private readonly shapes = new Map<number, Shape>();
	/** Where on the page a shape is, by the place in the text that holds it. */
	private readonly anchors = new Map<number, Buffer>();
	/** The text in a shape: from where to where. */
	private readonly boxes = new Map<number, [number, number]>();
	/** Where the pictures lie that shapes name by number. */
	private readonly store: { bytes: Buffer; at: number }[] = [];
	private readonly storedPictures = new Map<number, string | undefined>();
	private readonly linePictures = new Map<number, LinePicture>();

	constructor(
		private readonly file: DocFile,
		private readonly out: DocxOut,
		private readonly writeStory: WriteStory,
	) {}
	read(): void {
		const bytes = this.file.table(50);
		this.readStore(bytes);
		this.readShapes(bytes);
		this.readPlaces();
	}
	private readStore(bytes: Buffer): void {
		forEachRecord(bytes, 0, bytes.length, (type, _, start, end) => {
			if (type !== 0xf000) {
				return;
			}
			forEachRecord(bytes, start, end, (type, _, start, end) => {
				if (type === 0xf001) {
					forEachRecord(bytes, start, end, (type, _, start) => {
						this.store.push(type === 0xf007 ? { bytes: this.file.main, at: u32(bytes, start + 28) } : { bytes, at: start - 8 });
					});
				}
			});
		});
	}
	private readShapes(bytes: Buffer): void {
		for (let offset = bytes.length >= 8 && u16(bytes, 2) === 0xf000 ? 8 + u32(bytes, 4) : bytes.length; offset + 9 <= bytes.length;) {
			const end = offset + 9 + u32(bytes, offset + 5);
			if (u16(bytes, offset + 3) === 0xf002) {
				forEachRecord(bytes, offset + 9, end, (type, _, start, end) => {
					if (type === 0xf003) {
						for (const shape of readGroup(bytes, start, end)?.kids ?? []) {
							this.shapes.set(shape.id, shape);
						}
					}
				});
			}
			offset = end;
		}
	}
	/** Where shapes and the texts in them are, in the document and in its headers. */
	private readPlaces(): void {
		for (const [placeTable, part, texts, boxPart] of [
			[40, 0, 56, 6],
			[41, 2, 58, 7],
		] as const) {
			const places = this.file.places(placeTable, 26);
			const partStart = this.file.start(part);
			const boxTexts = this.file.places(texts, 22);
			const boxStart = this.file.start(boxPart);
			for (let index = 0; index < places.count; index++) {
				this.anchors.set(partStart + places.placeOf(index), places.item(index));
			}
			let lastEnd = 0;
			for (let index = 0; index < boxTexts.count; index++) {
				const from = boxTexts.placeOf(index);
				const to = Math.min(this.file.length(boxPart), boxTexts.placeOf(index + 1));
				if (from >= lastEnd && to > from) {
					this.boxes.set(u32(boxTexts.item(index), 14), [boxStart + from, boxStart + to]);
					lastEnd = to;
				}
			}
		}
	}
	/** The picture in a record of the drawing layer, put into the file. */
	private storedPicture(bytes: Buffer, start: number): string | undefined {
		const instance = u16(bytes, start) >> 4;
		const type = u16(bytes, start + 2);
		const record = slice(bytes, start + 8, u32(bytes, start + 4));
		const headSize = instance & 1 ? 32 : 16;
		if (type === 0xf007) {
			return this.storedPicture(record, 36 + u8(record, 33));
		}
		if (type < 0xf01a || type > 0xf02a) {
			return undefined;
		}
		if (type > 0xf01c) {
			const raw = record.subarray(headSize + 1);
			const picture = type === 0xf01f ? dibToPng(raw) : raw;
			return picture && this.out.addPicture(picture);
		}
		const isPacked = u8(record, headSize + 32) === 0;
		const raw = slice(record, headSize + 34, u32(record, headSize + 28));
		let picture: Buffer;
		try {
			picture = isPacked
				? inflateSync(raw, { maxOutputLength: Math.max(1, Math.min(this.out.room, u32(record, headSize) + 1024)) })
				: raw;
		} catch {
			return undefined;
		}
		this.out.room -= picture.length;
		return this.out.addPicture(
			type === 0xf01b ? placeableWmf(picture, i32(record, headSize + 20) / 12700, i32(record, headSize + 24) / 12700) : picture,
		);
	}
	/** A picture that lies in the line like a letter. */
	inLine(story: Story, start: number): string {
		let picture = this.linePictures.get(start);
		if (!picture) {
			picture = this.readLinePicture(start);
			this.linePictures.set(start, picture);
		}
		if (picture.name) {
			return this.out.imageXml(story.flow.part, picture.name, picture.width, picture.height, {
				cut: picture.crop,
				alt: picture.shape && textOf(picture.shape, 0x381),
			});
		}
		return picture.shape
			? this.out.drawnXml(story.flow.part, this.shaped(story, picture.shape), 0, 0, picture.width, picture.height)
			: '';
	}
	private readLinePicture(start: number): LinePicture {
		const bytes = slice(this.file.data, start, u32(this.file.data, start));
		const headerSize = u16(bytes, 4);
		const kind = i16(bytes, 6);
		const wantedSize = [i16(bytes, 28), i16(bytes, 30)];
		let crop = [36, 38, 40, 42].map(offset => i16(bytes, offset));
		let name: string | undefined;
		let shape: Shape | undefined;
		if (kind === 100 || kind === 102) {
			forEachRecord(bytes, headerSize + (kind === 102 ? 1 + u8(bytes, headerSize) : 0), bytes.length, (type, _, start, end) => {
				if (type === 0xf004) {
					shape ??= readShape(bytes, start, end);
				} else {
					name ??= this.storedPicture(bytes, start - 8);
				}
			});
		} else if (kind < 90 && bytes.length > headerSize) {
			name = this.out.addPicture(placeableWmf(bytes.subarray(headerSize), wantedSize[0] / 20, wantedSize[1] / 20));
		} else if (kind === 99) {
			const png = dibToPng(bytes.subarray(headerSize));
			name = png && this.out.addPicture(png);
		}
		const settings = (shape as Shape | undefined)?.settings;
		const ownCrop = cropOf(settings);
		const cutBy = crop.some(cropped => cropped)
			? crop.map((amount, index) => (wantedSize[index & 1] > 0 ? amount / wantedSize[index & 1] : 0))
			: ownCrop;
		crop = cutBy.map(share => Math.round(share * 1e5));
		const shownSize = (axis: number) =>
			((wantedSize[axis] * Math.max(0.01, 1 - cutBy[axis] - cutBy[axis + 2]) * (u16(bytes, 32 + axis * 2) || 1000)) / 1000) *
			EMU_PER_TWIP;
		return { name, width: shownSize(0), height: shownSize(1), crop, shape };
	}
	/** What is drawn on the page and held by a place in the text. */
	anchored(story: Story, position: number): string {
		const anchor = this.anchors.get(position);
		const id = anchor && u32(anchor, 0);
		const shape = id === undefined ? undefined : this.shapes.get(id);
		if (!anchor || !shape || story.boxed) {
			return '';
		}
		this.shapes.delete(id!);
		const [x, y, right, bottom] = [4, 8, 12, 16].map(offset => i32(anchor, offset) * EMU_PER_TWIP);
		const flags = u16(anchor, 20);
		const settings = shape.settings;
		const wrap = (flags >> 5) & 15;
		const setting = (id: number) => settings.get(id);
		return this.out.drawnXml(story.flow.part, this.shaped(story, shape), x, y, right - x, bottom - y, {
			...placementOf(shape.kids ? 0 : setting(0x38f), setting(0x390), shape.kids ? 0 : setting(0x391), setting(0x392), x, y, [
				['margin', 'page', 'column'][(flags >> 1) & 3] ?? 'column',
				['margin', 'page', 'paragraph'][(flags >> 3) & 3] ?? 'paragraph',
			]),
			...wrapOf(wrap, (flags >> 9) & 15),
			margins: [0x384, 0x385, 0x386, 0x387].map((id, index) => settings.get(id) ?? [114300, 0, 114300, 0][index]),
			isBehindText: wrap === 3 && !!(flags & 0x4000),
		});
	}
	private shaped(story: Story, shape: Shape): Drawing {
		const settings = shape.settings;
		const drawn: Drawing = {
			shape: shapeName(shape.type),
			rect: shape.anchor,
			area: shape.area,
			alt: textOf(shape, 0x381),
			turn: Math.trunc(((settings.get(4) ?? 0) | 0) / 65536),
			flip: shape.flip,
		};
		const pictureNumber = settings.get(0x104);
		if (shape.kids) {
			drawn.children = shape.kids.map(child => this.shaped(story, child));
			return drawn;
		}
		if (pictureNumber) {
			const stored = this.store[pictureNumber - 1];
			if (!this.storedPictures.has(pictureNumber) && stored) {
				this.storedPictures.set(pictureNumber, this.storedPicture(stored.bytes, stored.at));
			}
			drawn.picture = this.storedPictures.get(pictureNumber);
			drawn.cut = cropOf(settings).map(share => Math.round(share * 1e5));
			if (drawn.picture) {
				return drawn;
			}
		}
		paint(drawn, settings);
		drawn.lineWidth = settings.get(0x1cb);
		drawn.padding = [0x81, 0x82, 0x83, 0x84].map((id, index) => settings.get(id) ?? [91440, 45720, 91440, 45720][index]);
		drawn.isVertical = [1, 3, 5].includes(settings.get(0x88) ?? 0);
		drawn.verticalAlign = ['t', 'ctr', 'b', 't', 'ctr', 'b'][settings.get(0x87) ?? 0];
		if ((shape.type || 4095) === 4095) {
			drawn.path = freeLine(
				listOf(shape.data.get(0x145)),
				listOf(shape.data.get(0x146)).map(entry => entry[0]),
				[
					[0x140, 0],
					[0x141, 0],
					[0x142, 21600],
					[0x143, 21600],
				].map(([id, defaultValue]) => (settings.get(id) ?? defaultValue) | 0),
			);
		}
		const artText = textOf(shape, 0xc0);
		const boxRange = this.boxes.get(shape.id);
		if (artText) {
			drawn.wordArt = { text: artText, font: textOf(shape, 0xc5) };
		} else if (boxRange) {
			this.boxes.delete(shape.id);
			const flow = new Flow(this.out, story.flow.part);
			this.writeStory({ flow, base: -1, boxed: true }, boxRange[0], boxRange[1]);
			drawn.text = flow.finish();
		}
		return drawn;
	}
}
/** The filling and the line of a shape. */
function paint(drawn: Drawing, settings: ReadonlyMap<number, number>): void {
	const isSet = (id: number, bit: number) => {
		const value = settings.get(id);
		return value === undefined || !((value >>> 16) & bit) || !!(value & bit);
	};
	const colorOf = (id: number, defaultColor: string) => {
		const value = settings.get(id);
		return value === undefined
			? defaultColor
			: value >>> 24
				? (value & 255) === 5
					? 'FFFFFF'
					: defaultColor
				: [value, value >> 8, value >> 16]
						.map(part => (part & 255).toString(16).padStart(2, '0'))
						.join('')
						.toUpperCase();
	};
	if (isSet(0x1bf, 16) && settings.get(0x182) !== 0) {
		drawn.fill = colorOf(0x181, 'FFFFFF');
		const kind = settings.get(0x180) ?? 0;
		if (kind > 3 && kind < 9) {
			drawn.fade = fadeOf(drawn.fill, colorOf(0x183, 'FFFFFF'), (settings.get(0x18b) ?? 0) / 65536, settings.get(0x18c) ?? 0);
		}
	}
	if (isSet(0x1ff, 8)) {
		drawn.lineColor = colorOf(0x1c0, '000000');
	}
}
