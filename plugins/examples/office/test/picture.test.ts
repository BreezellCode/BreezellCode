import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { fold, inverse, keepsPixels, multiply, Op, transformPoint, untouched, orientationOf } from '../src/picture/edits';
import { bmp, gif } from '../src/picture/encode';
import { details, orientation } from '../src/picture/exif';
import { withoutMetadata, withMetadata, turnJpeg } from '../src/picture/files';
import { chunks, exifIn, factsOf, segments } from '../src/picture/look';
import { plan } from '../src/picture/plan';
import { Tiff } from '../src/picture/tiff';

const u16 = (...v: number[]) => v.flatMap(x => [x >> 8, x & 255]);
const u32 = (...v: number[]) => v.flatMap(x => [x >>> 24, (x >> 16) & 255, (x >> 8) & 255, x & 255]);
const text = (s: string) => [...Buffer.from(s, 'latin1')];
const entry = (tag: number, type: number, n: number, v: number[]) => [...u16(tag, type), ...u32(n), ...v, 0, 0, 0, 0].slice(0, 12);
/** What a camera writes: its name, perhaps how it was held, and a small picture of the whole one. */
const block = (way?: number) => {
	const n = way ? 2 : 1;
	const at = 8 + 2 + n * 12 + 4;
	const small = at + 2 + 24 + 4;
	return [
		...text('MM'),
		...u16(42),
		...u32(8),
		...u16(n),
		...entry(0x110, 2, 4, text('Cam\0')),
		...(way ? entry(0x112, 3, 1, u16(way)) : []),
		...u32(at),
		...u16(2),
		...entry(0x201, 4, 1, u32(small)),
		...entry(0x202, 4, 1, u32(6)),
		...u32(0),
		...text('SMALL!'),
	];
};
const part = (kind: number, body: number[]) => [0xff, kind, ...u16(body.length + 2), ...body];
const REST = [
	...part(0xfe, text('a comment')),
	...part(0xc0, [8, ...u16(30, 40), 1, 1, 0x11, 0]),
	...part(0xda, [1, 1, 0, 0, 63, 0]),
	1,
	2,
	3,
	0xff,
	0,
	4,
	0xff,
	0xd9,
];
const START = [0xff, 0xd8, ...part(0xe0, text('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'))];
const jpeg = (exif?: number[]) => Buffer.from([...START, ...(exif ? part(0xe1, [...text('Exif\0\0'), ...exif]) : []), ...REST]);

test('a photo is turned without touching a pixel, and drawn anew it keeps what the camera wrote', () => {
	for (const way of [undefined, 1, 6]) {
		const a = jpeg(block(way));
		const was = Buffer.from(a);
		const f = factsOf(a);
		const s = fold(f.w, f.h, [{ t: 'rotate', by: 1 }]);
		const b = turnJpeg(a, orientationOf(s, f.turned), false);
		assert.deepEqual([f.w, f.h, s.w, s.h], way === 6 ? [30, 40, 40, 30] : [40, 30, 30, 40]);
		assert.deepEqual([...b.slice(-REST.length)], REST);
		assert.equal(a.equals(was), true);
		assert.equal(factsOf(b).turned, way === 6 ? 3 : 6);
		assert.equal(details(exifIn(b, 'jpg')).camera, 'Cam');
		assert.equal(Buffer.from(b).includes('SMALL!'), true);
		if (way) {
			assert.equal(Buffer.from(turnJpeg(b, way, false)).equals(a), true);
		}
	}
	assert.equal(factsOf(turnJpeg(jpeg(), 8, false)).turned, 8);
	const bare = turnJpeg(jpeg(block(6)), 6, true);
	assert.deepEqual([factsOf(bare).turned, Buffer.from(bare).includes('Cam'), Buffer.from(bare).includes('a comment')], [6, false, false]);
	const b = withMetadata(jpeg(), 'jpg', jpeg(block(6)), 'jpg', { w: 40, h: 30, hidden: true });
	const e = exifIn(b, 'jpg');
	assert.deepEqual(
		[orientation(e), details(e).camera, Buffer.from(b).includes('SMALL!'), segments(b).filter(s => s.kind === 0xfe).length],
		[1, 'Cam', false, 2],
	);
});

test('edits of a picture come to the same in every order of doing and taking back', () => {
	const at = (ops: Op[], x: number, y: number) => transformPoint(fold(100, 60, ops).m, x, y).map(v => +v.toFixed(6));
	const turn: Op = { t: 'rotate', by: 1 };
	const frame: Op = { t: 'crop', x: 10, y: 5, w: 50, h: 40 };
	assert.deepEqual(at([turn], 0, 0), [60, 0]);
	assert.deepEqual(at([turn, turn, turn, turn], 7, 8), [7, 8]);
	assert.equal(untouched(fold(100, 60, [turn, { t: 'flip', how: 'h' }, { t: 'flip', how: 'h' }, { t: 'rotate', by: -1 }])), true);
	assert.deepEqual(at([frame, { t: 'resize', w: 100, h: 80 }], 10, 5), [0, 0]);
	assert.deepEqual(at([frame, { t: 'resize', w: 100, h: 80 }], 60, 45), [100, 80]);
	const again = fold(100, 60, [frame, { t: 'crop', x: 0, y: 0, w: 100, h: 60, again: true }]);
	assert.deepEqual([again.w, again.h, keepsPixels(again)], [100, 60, true]);
	assert.equal(keepsPixels(fold(100, 60, [frame])), false);
	const marked = fold(100, 60, [{ t: 'draw', id: 1, mark: { k: 'mosaic', x: 20, y: 10, w: 5, h: 5 } }, turn]);
	const [m] = marked.marks;
	assert.deepEqual(transformPoint(multiply(marked.m, inverse(m.m)), 20, 10), [50, 20]);
	const p = plan(fold(100, 60, []), factsOf(jpeg()), {
		edits: [
			{ action: 'crop', ratio: '1:1' },
			{ action: 'draw', shape: 'arrow', x: 0, y: 0, x2: 9, y2: 9 },
		],
	});
	const s = fold(100, 60, [p.op]);
	assert.deepEqual([s.w, s.h, s.marks.length, p.said], [60, 60, 1, 'cropped to 60 × 60; arrow drawn.']);
	assert.throws(() => plan(s, factsOf(jpeg()), { edits: [{ action: 'crop', x: 0, y: 0, width: 61, height: 9 }] }), /badEdit/);
});

test('what a picture is, is read from its contents', () => {
	const svg = (s: string) => {
		const f = factsOf(Buffer.from(s));
		return [f.type, f.w, f.h];
	};
	assert.deepEqual(svg('<?xml version="1.0"?><!-- <svg width="1"> --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"/>'), [
		'svg',
		800,
		400,
	]);
	assert.deepEqual(svg('<svg width="2in" height="96" xmlns="http://www.w3.org/2000/svg"/>'), ['svg', 192, 96]);
	assert.deepEqual(
		[
			factsOf(new Uint8Array()).unshownReason,
			factsOf(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1')).unshownReason,
			factsOf(Buffer.from('FUJIFILMCCD-RAW 0201', 'latin1')).unshownReason,
			factsOf(Buffer.from('no picture at all')).unshownReason,
		],
		['empty', 'heic', 'raw', 'other'],
	);
	const px = {
		width: 3,
		height: 2,
		data: Uint8ClampedArray.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 9, 9, 9, 0, 255, 255, 255, 255, 0, 0, 0, 255]),
	};
	const g = factsOf(gif(px));
	const b = bmp(px);
	assert.deepEqual([g.type, g.w, g.h, !!g.moves, g.clear], ['gif', 3, 2, false, true]);
	assert.deepEqual(
		[factsOf(b).type, factsOf(b).w, factsOf(b).h, b.length, [...b.slice(54, 63)]],
		['bmp', 3, 2, 54 + 24, [9, 9, 9, 255, 255, 255, 0, 0, 0]],
	);
});

test('a page of a TIFF becomes a PNG with the same points', () => {
	const page = (at: number, next: number, way: number, data: number[]) => [
		...u16(8),
		...entry(0x100, 3, 1, u16(9)),
		...entry(0x101, 3, 1, u16(2)),
		...entry(0x102, 3, 1, u16(1)),
		...entry(0x103, 3, 1, u16(1)),
		...entry(0x106, 3, 1, u16(0)),
		...entry(0x111, 4, 1, u32(at + 2 + 96 + 4)),
		...entry(0x112, 3, 1, u16(way)),
		...entry(0x117, 4, 1, u32(4)),
		...u32(next),
		...data,
	];
	const b = Uint8Array.from([
		...text('MM'),
		...u16(42),
		...u32(8),
		...page(8, 114, 1, [0xff, 0x80, 0, 0]),
		...page(114, 0, 6, [0xaa, 0, 0x55, 0x80]),
	]);
	const t = new Tiff(b);
	assert.deepEqual([t.count, t.size(0), t.size(1)], [2, { w: 9, h: 2 }, { w: 2, h: 9 }]);
	const png = t.png(1);
	const c = chunks(png);
	const data = c.find(x => x.kind === 'IDAT')!;
	const f = factsOf(png);
	assert.deepEqual([f.type, f.w, f.h, f.turned], ['png', 2, 9, 6]);
	assert.deepEqual(
		[...inflateSync(png.subarray(data.from, data.to))].map((v, i) => (i % 3 === 2 ? v & 0x80 : v)),
		[0, 0x55, 0x80, 0, 0xaa, 0],
	);
	assert.equal(factsOf(withoutMetadata(png, 'png')).turned, 1);
});
