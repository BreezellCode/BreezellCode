import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeCfb } from '../src/core/cfb';
import { Problem } from '../src/core/problem';
import { Package } from '../src/core/zip';
import { fromPpt } from '../src/old/ppt';
import { newDeck } from '../src/slides/blank';
import { Deck, Item, plain } from '../src/slides/deck';
import { runOp, SlideOp } from '../src/slides/edit';
import { readGraph } from '../src/slides/graphs';
import { plan, read } from '../src/slides/plan';
import { copySlide } from '../src/slides/clips';
import { sections } from '../src/slides/design';
import { effectsOf } from '../src/slides/stage';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** An empty presentation; what it is after its file was written and read again. */
const fresh = (): Deck => new Deck(newDeck());
const again = (d: Deck): Deck => new Deck(new Package(d.pkg.build()));
const items = (d: Deck, n = 0): Item[] => d.scene(d.slides()[n], n + 1).items.filter(i => !i.fixed && !i.ph);
const box = (i: Item) => [i.x, i.y, i.w, i.h, i.r ?? 0].map(v => Math.round(v * 10) / 10);

test('slides: a group that is turned and taken apart leaves its parts where they were seen', () => {
	const d = fresh();
	const s = d.slides()[0].id;
	const put = (o: SlideOp) => runOp(d, o);
	put({ t: 'shape', s, kind: 'rect', x: 100, y: 100, w: 100, h: 50 });
	put({ t: 'shape', s, kind: 'ellipse', x: 300, y: 100, w: 100, h: 50 });
	const ids = items(d).map(i => i.id);
	put({ t: 'group', s, ids });
	let g = items(d)[0];
	assert.deepEqual([g.k, box(g)], ['group', [100, 100, 300, 50, 0]]);
	put({ t: 'place', s, id: g.id, x: 100, y: 100, w: 300, h: 50, r: 90 });
	g = items(again(d))[0];
	put({ t: 'ungroup', s, id: g.id });
	assert.deepEqual(items(again(d)).map(box), [
		[200, 0, 100, 50, 90],
		[200, 200, 100, 50, 90],
	]);
});

test('slides: the agent builds a slide with a connector, a table, a chart and what moves', () => {
	const d = fresh();
	const p = plan(d, {
		edits: [
			{ action: 'add_slide', layout: 'Blank' },
			{ action: 'add_shape', slide: 2, kind: 'rectangle', name: 'A', left: 60, top: 60, width: 60, height: 60 },
			{ action: 'add_shape', slide: 2, kind: 'oval', name: 'B', left: 300, top: 60, width: 60, height: 60 },
			{ action: 'add_shape', slide: 2, kind: 'arrow', from: 'A', to: 'B' },
			{ action: 'animate', slide: 2, shape: 'B', effect: 'fade' },
			{
				action: 'add_table',
				slide: 2,
				name: 'T',
				data: [
					['a', 'b'],
					['c', 'd'],
				],
			},
			{ action: 'table_rows', slide: 2, shape: 'T', at: 2, count: 2 },
			{ action: 'merge_cells', slide: 2, shape: 'T', cell: '1,1', to_cell: '1,2' },
			{
				action: 'add_chart',
				slide: 2,
				name: 'C',
				kind: 'pie',
				data: [
					['', 'Sold'],
					['x', 1],
					['y', 2],
				],
			},
			{
				action: 'edit_chart',
				slide: 2,
				shape: 'C',
				data: [
					['', 'Sold'],
					['x', 1],
					['y', 2],
					['z', 4],
				],
			},
			{
				action: 'sections',
				sections: [
					{ name: 'One', first: 1 },
					{ name: 'Two', first: 2 },
				],
			},
		],
	});
	assert.equal(d.slides().length, 1, 'planning changes nothing');
	runOp(d, p.op);
	const e = again(d);
	const l = items(e, 1);
	const of = (n: string) => l.find(i => i.n === n)!;
	const line = l.find(i => i.cx)!;
	assert.deepEqual(box(line).map(Math.round), [160, 120, 240, 0, 0]);
	assert.equal(line.l?.tail, 'triangle');
	assert.deepEqual([of('T').rows!.length, of('T').rows![0].c[0]!.cs, of('T').rows![3].c[1]!.b!.paras[0].runs[0].t], [4, 2, 'd']);
	assert.deepEqual(readGraph(e, e.slides()[1], of('C').id).data, [
		[null, 'Sold'],
		['x', 1],
		['y', 2],
		['z', 4],
	]);
	assert.deepEqual(
		effectsOf(e, e.slides()[1]).map(m => [m.i, m.kind, m.start]),
		[[of('B').i, 'fade', 'click']],
	);
	assert.deepEqual(
		sections(e).map(x => [x.name, x.slides.length]),
		[
			['One', 1],
			['Two', 1],
		],
	);
	const said = read(e, {});
	for (const w of ['pie chart', 'z | 4', 'Animations: #', '(merged)']) {
		assert.ok(said.includes(w), w);
	}
});

test('slides: nothing is seen of a fill that is wholly transparent, and `null` is no place', () => {
	const d = fresh();
	const s = d.slides()[0].id;
	for (const fill of ['#ff0000', { g: ['#ff0000', '#00ff00'], a: 90 }, { p: PNG, kind: 'png' }]) {
		runOp(d, { t: 'shape', s, kind: 'rect', x: 40, y: 40, w: 80, h: 60, fill });
	}
	const ids = items(d).map(i => i.id);
	runOp(d, { t: 'look', s, ids, clear: 140 });
	const [solid, gradient, picture] = items(again(d)).map(i => i.f!);
	assert.deepEqual(
		[solid.c, gradient.g!.stops.map(stop => stop[1]), picture.alpha],
		['rgba(255,0,0,0)', ['rgba(255,0,0,0)', 'rgba(0,255,0,0)'], 0],
	);
	runOp(d, { t: 'look', s, ids, clear: 0 });
	assert.deepEqual([items(d)[0].f!.c, items(d)[2].f!.alpha], ['#ff0000', undefined]);

	runOp(d, { t: 'place', s, id: ids[0], x: 40, y: 40, w: 80, h: 60, r: 30 });
	const edit = { action: 'place', slide: 1, shape: items(d)[0].i, left: 75, top: null, width: null, height: null, rotation: null };
	runOp(d, plan(d, { edits: [edit] }).op);
	assert.deepEqual(box(items(d)[0]), [100, 40, 80, 60, 30]);
	runOp(d, plan(d, { edits: [{ action: 'add_text', slide: 1, text: 'free', left: null, width: null, height: null }] }).op);
	assert.ok(items(d).at(-1)!.w > 100 && items(d).at(-1)!.x > 0);
});

test('slides: what goes to another presentation takes its pictures along', () => {
	const a = fresh();
	const b = fresh();
	const s = a.slides()[0];
	runOp(a, { t: 'picture', s: s.id, bytes: PNG, kind: 'png', x: 10, y: 10, w: 50, h: 50, alt: 'dot' });
	runOp(b, { t: 'slides', after: b.slides()[0].id, clips: [copySlide(a, a.slides()[0], 1)] });
	const got = items(again(b), 1)[0];
	assert.deepEqual([got.k, got.alt, box(got)], ['picture', 'dot', [10, 10, 50, 50, 0]]);
	assert.ok(again(b).pkg.read(got.p!).equals(PNG));
});

test('a presentation of PowerPoint 97: text and its looks, places, shapes, a picture, a hidden slide and notes', () => {
	const u16 = (...v: number[]) => {
		const b = Buffer.alloc(v.length * 2);
		v.forEach((x, i) => b.writeUInt16LE(x & 65535, i * 2));
		return b;
	};
	const u32 = (...v: number[]) => {
		const b = Buffer.alloc(v.length * 4);
		v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4));
		return b;
	};
	const rec = (type: number, body: Buffer | Buffer[], inst = 0, ver = Array.isArray(body) ? 15 : 0) => {
		const b = Array.isArray(body) ? Buffer.concat(body) : body;
		return Buffer.concat([u16(ver | (inst << 4), type), u32(b.length), b]);
	};
	const letters = (s: string) => rec(0xfa0, Buffer.from(s, 'utf16le'));
	const opt = (...p: [number, number][]) => rec(0xf00b, Buffer.concat(p.map(([id, v]) => Buffer.concat([u16(id), u32(v)]))), p.length, 3);
	const shape = (id: number, type: number, at: [number, number, number, number], more: Buffer[], flags = 0xa00) =>
		rec(0xf004, [rec(0xf00a, u32(id, flags), type, 2), ...more, rec(0xf010, u16(at[1], at[0], at[2], at[3]))]);
	const place = (type: number, at = 0) => rec(0xf011, [rec(0xbc3, Buffer.concat([u32(at), Buffer.from([type, 0, 0, 0])]))]);
	const say = (type: number, ...x: Buffer[]) => rec(0xf00d, [rec(0xf9f, u32(type)), ...x]);
	const drawing = (...l: Buffer[]) =>
		rec(0x40c, [rec(0xf002, [rec(0xf003, [rec(0xf004, [rec(0xf009, Buffer.alloc(16), 0, 1), rec(0xf00a, u32(1, 5), 0, 2)]), ...l])])]);
	const colors = (...c: number[]) => rec(0x7f0, u32(...c), 1);
	const atom = (master: number, notes: number, flags = 7) => rec(0x3ef, Buffer.concat([u32(0, 0, 0, master, notes), u16(flags, 0)]));
	const level = (size: number) => Buffer.concat([u16(1), u32(0), u32(0x20000), u16(size)]);
	const master = rec(0x3f8, [
		atom(0, 0),
		rec(0xfa3, level(44), 0),
		rec(0xfa3, level(32), 1),
		drawing(shape(2, 1, [100, 100, 5000, 700], [place(1), say(0, letters('T'))])),
		colors(0xffffff, 0, 0x808080, 0x333333, 0x0000ff, 0x00ff00, 0xff0000, 0x800080),
	]);
	const pictures = rec(0xf01e, Buffer.concat([Buffer.alloc(17), PNG]), 0x6e0);
	const slide = rec(0x3ee, [
		atom(0x80000000, 7),
		rec(0x3f9, Buffer.concat([u32(0), u32(0), Buffer.from([0, 6]), u16(4 | 1), Buffer.from([1, 0, 0, 0])])),
		drawing(
			shape(2, 1, [100, 100, 5000, 700], [place(13), rec(0xf00d, [rec(0xf9e, u32(0))])]),
			shape(
				3,
				1,
				[288, 576, 864, 1152],
				[
					opt([385, 0x08000004], [447, 0x100010]),
					say(
						4,
						letters('One\rtwo 圖'),
						rec(
							0xfa1,
							Buffer.concat([
								u32(4),
								u16(0),
								u32(0x800),
								u16(1),
								u32(6),
								u16(0),
								u32(0),
								u32(4),
								u32(0),
								u32(6),
								u32(0x60001),
								u16(1, 28),
								u32(0xfe0000ff),
							]),
						),
					),
				],
			),
			shape(4, 75, [0, 0, 576, 576], [opt([260 | 0x4000, 1])]),
		),
	]);
	const notes = rec(0x3f0, [atom(0, 0), drawing(shape(9, 1, [0, 0, 100, 100], [place(12), say(2, letters('Say hello'))]))]);
	const list = (inst: number, ref: number, id: number, ...x: Buffer[]) => rec(0xff0, [rec(0x3f3, u32(ref, 0, 0, id, 0)), ...x], inst);
	const doc = rec(0x3e8, [
		rec(0x3e9, Buffer.concat([u32(5760, 4320, 0, 0, 0, 0, 0, 0), u16(1, 0), u32(0)])),
		rec(0x3f2, [rec(0x7d5, [rec(0xfb7, Buffer.concat([Buffer.from('Arial'.padEnd(32, '\0'), 'utf16le'), Buffer.alloc(4)]))])]),
		rec(0x40b, [rec(0xf000, [rec(0xf001, [rec(0xf007, Buffer.concat([Buffer.from([6, 6]), Buffer.alloc(34)]), 6, 2)])])]),
		list(1, 2, 0x80000000),
		list(0, 3, 256, rec(0xf9f, u32(0)), letters('A title')),
		list(2, 4, 7),
	]);
	const make = (user = 0xe391c05f) => {
		const parts = [doc, master, slide, notes];
		const at: number[] = [];
		let n = 0;
		for (const p of parts) {
			at.push(n);
			n += p.length;
		}
		const dir = rec(0x1772, u32((4 << 20) | 1, ...at));
		const edit = rec(0xff5, u32(256, 0, 0, n, 1, 5, 0));
		return writeCfb({
			'PowerPoint Document': Buffer.concat([...parts, dir, edit]),
			'Current User': rec(0xff6, u32(20, user, n + dir.length)),
			Pictures: pictures,
		});
	};
	const deck = new Deck(new Package(fromPpt(make())));
	const [s] = deck.slides();
	const items = deck.scene(s, 1).items;
	assert.deepEqual([deck.slides().length, deck.w, deck.h, !!s.hidden], [1, 960, 720, true]);
	assert.deepEqual(
		items.map(i => [i.k, i.ph, i.b ? plain(i.b) : undefined]),
		[
			['shape', 'title', 'A title'],
			['shape', undefined, 'One\ntwo 圖'],
			['picture', undefined, undefined],
		],
	);
	const [, box, pic] = items;
	assert.deepEqual([box.x, box.y, box.w, box.h], [48, 96, 96, 96]);
	assert.equal(deck.pkg.read(pic.p!).equals(PNG), true);
	const xml = deck.pkg.text(s.part);
	assert.match(xml, /<a:pPr algn="ctr"\/><a:r><a:rPr\/><a:t>One</);
	assert.match(xml, /<a:rPr sz="2800" b="1"><a:solidFill><a:srgbClr val="FF0000"\/><\/a:solidFill><\/a:rPr><a:t>two 圖</);
	assert.match(xml, /<a:solidFill><a:schemeClr val="accent1"\/>/);
	assert.match(xml, /<p:fade thruBlk="1"\/>/);
	assert.match(deck.pkg.text(deck.related(s.part, 'notesSlide')!), />Say hello</);
	assert.throws(
		() => fromPpt(make(0xf3d1c4df)),
		(e: unknown) => e instanceof Problem && e.key === 'locked',
	);
	assert.throws(
		() => fromPpt(writeCfb({ Workbook: Buffer.alloc(600) })),
		(e: unknown) => e instanceof Problem && e.key === 'damaged',
	);
});
