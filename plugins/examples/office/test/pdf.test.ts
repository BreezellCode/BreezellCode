import { decodePDFRawStream, PDFDocument, PDFRawStream, StandardFonts } from '@cantoo/pdf-lib';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { infoOf } from '../src/pdf/change';
import { Faces } from '../src/pdf/content';
import { ALL, rights, seal, unlock } from '../src/pdf/lock';
import { apply, Model, PdfOp } from '../src/pdf/model';
import { arrange } from '../src/pdf/order';
import { build, open, Source } from '../src/pdf/write';

const start = (pages: number): Model => ({
	leaves: Array.from({ length: pages }, (_, i) => ({ id: i, file: 0, page: i, turn: 0 })),
	marks: [],
	fields: {},
	gone: [],
	files: 1,
});
/** Everything that is in a file, unpacked. */
const inside = async (s: Source): Promise<string> =>
	(await open(s)).context
		.enumerateIndirectObjects()
		.map(([, o]) =>
			o instanceof PDFRawStream ? `${o.dict}${Buffer.from(decodePDFRawStream(o).decode()).toString('latin1')}` : o.toString(),
		)
		.join('\n');
const hex = (t: string) => Buffer.from(t).toString('hex').toUpperCase();
/** A small picture of one colour. */
const png = (w: number, h: number, [r, g, b]: number[]): Buffer => {
	const crc = (d: Buffer) => {
		let c = 0xffffffff;
		for (const x of d) {
			c ^= x;
			for (let k = 0; k < 8; k++) {
				c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
			}
		}
		return ~c >>> 0;
	};
	const part = (n: string, d: Buffer) => {
		const x = Buffer.concat([Buffer.from(n), d]);
		const l = Buffer.alloc(4);
		const c = Buffer.alloc(4);
		l.writeUInt32BE(d.length);
		c.writeUInt32BE(crc(x));
		return Buffer.concat([l, x, c]);
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(w);
	head.writeUInt32BE(h, 4);
	head[8] = 8;
	head[9] = 2;
	const row = Buffer.from([0, ...Array.from({ length: w }, () => [r, g, b]).flat()]);
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		part('IHDR', head),
		part('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))),
		part('IEND', Buffer.alloc(0)),
	]);
};
async function sample(): Promise<Uint8Array> {
	const d = await PDFDocument.create();
	const font = await d.embedFont(StandardFonts.Helvetica);
	const im = await d.embedPng(png(9, 5, [1, 2, 3]));
	const other = await d.embedPng(png(4, 4, [9, 9, 9]));
	for (const t of ['one', 'two']) {
		const p = d.addPage([300, 200]);
		p.drawText(`Page ${t} stays`, { x: 20, y: 150, font, size: 12 });
		p.drawText(`Hidden ${t} words`, { x: 20, y: 100, font, size: 12 });
		p.drawImage(im, { x: 200, y: 20, width: 60, height: 40 });
		if (t === 'one') {
			p.drawImage(other, { x: 20, y: 20, width: 40, height: 40 });
		}
	}
	return d.save({ useObjectStreams: false });
}

test('a PDF is protected, opened with either password, saved with its protection, and freed', async () => {
	const src = await sample();
	const s = seal('öffnen', 'boss', { change: false, copy: false });
	const locked = await build([{ bytes: src }], apply(start(2), { t: 'seal', seal: s }));
	await assert.rejects(unlock(locked, 'wrong'), { key: 'pdfPassword' });
	assert.ok(!Buffer.from(locked).toString('latin1').includes(hex('Hidden one words')));
	const guest = await unlock(locked, 'öffnen');
	const boss = await unlock(locked, 'boss');
	assert.deepEqual([rights(guest).print, rights(guest).change, rights(guest).copy, rights(boss)], [true, false, false, ALL]);
	assert.ok((await inside({ bytes: locked, seal: guest })).includes(hex('Hidden one words')));
	const again = await build([{ bytes: locked, seal: boss }], apply(start(2), { t: 'turn', ids: [0], by: 90 }));
	assert.ok(Buffer.from(again.subarray(0, locked.length)).equals(Buffer.from(locked)));
	assert.equal((await open({ bytes: again, seal: await unlock(again, 'öffnen') })).getPages()[0].getRotation().angle, 90);
	const free = await build([{ bytes: locked, seal: boss }], apply(start(2), { t: 'seal', seal: null }));
	assert.equal(await unlock(free, ''), undefined);
	assert.ok((await inside({ bytes: free })).includes(hex('Hidden two words')));
});

test('printed text is changed in its place, and what is blotted out is not in the file any more', async () => {
	const src = await sample();
	const page = (await open({ bytes: src })).getPages()[0].node;
	const info = infoOf(page, new Faces());
	const line = info.lines.find(l => l.text.startsWith('Page'))!;
	const run = (...ops: PdfOp[]) => build([{ bytes: src }], ops.reduce(apply, start(2)));
	const textOf = async (b: Uint8Array, n = 0) => infoOf((await open({ bytes: b })).getPages()[n].node, new Faces());
	assert.deepEqual(
		[info.lines.map(l => l.text), info.pics.map(p => [p.w, p.h])],
		[
			['Page one stays', 'Hidden one words'],
			[
				[9, 5],
				[4, 4],
			],
		],
	);
	const now = (await textOf(await run({ t: 'printed', page: 0, id: line.id, put: { text: 'Page 1 now' }, no: 'a' }))).lines.find(
		l => l.text === 'Page 1 now',
	)!;
	assert.deepEqual([now.quad.slice(0, 2).map(Math.round), now.size], [line.quad.slice(0, 2).map(Math.round), 12]);
	// the first picture is on both pages, so only the page's own use of it goes; the second one is nowhere else
	const blot = await run(
		{ t: 'blot', page: 0, rects: [[10, 95, 150, 115]], no: 'b' },
		...info.pics.map((p): PdfOp => ({ t: 'figure', page: 0, id: p.id, put: { gone: true }, no: 'b' })),
	);
	const all = await inside({ bytes: blot });
	assert.deepEqual(
		[(await textOf(blot)).lines.map(l => l.text), (await textOf(blot)).pics.length, (await textOf(blot, 1)).pics.length],
		[['Page one stays'], 0, 1],
	);
	assert.deepEqual(
		[all.includes(hex('Hidden one')), all.includes(hex('Hidden two')), /\/Width 9\b/.test(all), /\/Width 4\b/.test(all)],
		[false, true, true, false],
	);
});

test('text is copied in the order it is read in', () => {
	const at = (str: string, x: number, y: number) => ({ str, x, y, w: str.length * 5, h: 10 });
	assert.equal(arrange([at('A', 0, 0), at('1', 80, 0), at('B', 0, 14), at('2', 80, 14)]), 'A 1\nB 2');
	// a file that jumps between two columns
	assert.equal(
		arrange([
			at('left one', 0, 0),
			at('left two', 0, 14),
			at('right one', 200, 0),
			at('left three', 0, 28),
			at('right two', 200, 14),
			at('left four', 0, 42),
			at('left zero', 0, -14),
			at('right zero', 200, -14),
			at('left first', 0, -28),
		])
			.split('\n')
			.filter(Boolean)
			.join(),
		'left first,left zero,left one,left two,left three,left four,right zero,right one,right two',
	);
});
