import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { chartSvg, readChart } from '../src/charts';
import { editChart, newChart, withValues } from '../src/charts/edit';
import { parseXml, walk } from '../src/core/xml';
import { Package } from '../src/core/zip';
import { Book } from '../src/engine/book';
import type { SheetOp } from '../src/engine/ops';
import type { Sheet } from '../src/engine/sheet';
import { show } from '../src/engine/format';
import { parseArea } from '../src/engine/formula';
import { digests } from '../src/engine/digest';
import { forFile, forPeople } from '../src/engine/spelling';
import { printAreas, printTitles } from '../src/engine/page';
import { Rules } from '../src/engine/rules';
import { chartOf, seriesFrom } from '../src/engine/things';
import { Track } from '../src/engine/track';
import { dateLike } from '../src/engine/values';
import { XlsxFile } from '../src/engine/xlsx-write';
import { asXlsx } from '../src/old/open';
import { sheetFacts } from '../src/worker/sheet-agent';
import { plan } from '../src/worker/sheet-plan';
import { printout } from '../src/worker/sheet-print';

const at = (t: string) => {
	const a = parseArea(t)!;
	return { r: a.r1, c: a.c1 };
};
const area = (t: string) => parseArea(t)!;
/** A new file with one sheet of these rows. */
function made(rows: (string | number | null)[][]): { file: XlsxFile; book: Book; s: Sheet; run(op: SheetOp): void } {
	const b = new Book();
	const s = b.addSheet('Data');
	b.run({ t: 'paste', s: s.id, r: 0, c: 0, rows: rows.map(r => r.map(v => (typeof v === 'string' && /^=/.test(v) ? v : v))) });
	return { file: XlsxFile.from(b), book: b, s, run: op => b.run(op) };
}
/** Every part of a saved file is readable, and every relation leads somewhere. */
function sound(bytes: Buffer): Package {
	const p = new Package(bytes);
	for (const n of p.names) {
		if (/\.(xml|rels|vml)$/.test(n)) {
			assert.ok(parseXml(p.text(n)).children.length, n);
		}
		if (!/\.rels$/.test(n)) {
			for (const r of p.relations(n).values()) {
				assert.ok(r.external || p.has(r.target), `${n} -> ${r.target}`);
			}
		}
	}
	return p;
}
const SALES = [
	['Area', '2024', '2025'],
	['North', 12, 10],
	['South', 18, 14],
	['East', 7, 9],
];

test('a chart follows its cells, is written as a part and comes back', () => {
	const { file, book, s, run } = made(SALES);
	run({
		t: 'chart',
		s: s.id,
		area: area('A1:C4'),
		from: { ...at('E2'), x: 3, y: 4 },
		to: { ...at('L18'), x: 0, y: 0 },
		set: { way: { kind: 'bar' }, title: 'Sales & more' },
	});
	let c = chartOf(book, s.meta.things[0]);
	assert.deepEqual(
		c.groups[0].series.map(x => [x.name.text, x.vals!.list, x.cats!.list]),
		[
			['2024', [12, 18, 7], ['North', 'South', 'East']],
			['2025', [10, 14, 9], ['North', 'South', 'East']],
		],
	);
	run({ t: 'set', s: s.id, cells: [{ ...at('B3'), v: 99 }] });
	assert.equal(chartOf(book, s.meta.things[0]).groups[0].series[0].vals!.list[1], 99);
	run({ t: 'insert', s: s.id, axis: 'r', at: 2, n: 2 });
	assert.equal(s.meta.things[0].from.r, 1);
	c = chartOf(book, s.meta.things[0]);
	assert.deepEqual(c.groups[0].series[0].vals!.list, [12, null, null, 99, 7]);
	run({ t: 'sheet', do: 'rename', s: s.id, name: 'New one' });
	assert.match(s.meta.things[0].xml!, /'New one'!\$B\$2:\$B\$6/);
	const saved = file.save();
	const pkg = sound(saved);
	const again = XlsxFile.open(saved);
	const th = again.book.sheets[0].meta.things[0];
	assert.match(
		pkg.text('xl/charts/chart1.xml'),
		/<c:numCache><c:formatCode>General<\/c:formatCode><c:ptCount val="5"\/><c:pt idx="0"><c:v>12</,
	);
	assert.deepEqual([th.kind, th.from, chartOf(again.book, th).title?.text], ['chart', { r: 1, c: 4, x: 3, y: 4 }, 'Sales & more']);
	// one change of an opened file leaves the rest of its drawing alone
	again.book.run({
		t: 'thing',
		do: 'picture',
		s: 1,
		data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'),
		ext: 'png',
		from: { r: 0, c: 0, x: 0, y: 0 },
		to: { r: 3, c: 1, x: 0, y: 0 },
	});
	const two = sound(again.save());
	assert.ok(two.has('xl/media/image1.png'));
	const third = XlsxFile.open(again.save());
	assert.deepEqual(
		third.book.sheets[0].meta.things.map(t => t.kind),
		['chart', 'picture'],
	);
	third.book.run({ t: 'thing', do: 'remove', s: 1, id: 1 });
	const last = sound(third.save());
	assert.ok(!last.has('xl/charts/chart1.xml'));
	assert.ok(last.has('xl/media/image1.png'));
	assert.equal(third.book.undo(), '');
	assert.equal(third.book.sheets[0].meta.things.length, 2);
});
test('a first column that counts names the categories of a new chart', () => {
	const { book, s } = made([
		['Month', 'A'],
		[1, 20],
		[2, 10],
		[3, 40],
	]);
	const way = { kind: 'bar', dir: 'col' } as Parameters<typeof seriesFrom>[3];
	assert.deepEqual(
		seriesFrom(book, s, area('A1:B4'), way).map(x => [x.cats, x.vals]),
		[["'Data'!$A$2:$A$4", "'Data'!$B$2:$B$4"]],
	);
	book.run({ t: 'set', s: s.id, cells: [{ ...at('A3'), v: 7 }] });
	assert.equal(seriesFrom(book, s, area('A1:B4'), way).length, 2);
});
test('a chart keeps its series when it is drawn in another way', () => {
	const f = (c: string) => `Data!$${c}$2:$${c}$4`;
	const x = newChart({
		way: { kind: 'bar' },
		from: [
			{ text: 'a', cats: f('A'), vals: f('B') },
			{ text: 'b', cats: f('A'), vals: f('C') },
		],
		legend: 'b',
	});
	for (const way of [
		{ kind: 'line', marks: true },
		{ kind: 'pie' },
		{ kind: 'scatter', lines: true },
		{ kind: 'bar', flat: true, stack: 'percent' },
		{ kind: 'radar' },
		{ kind: 'area', stack: 'stacked' },
		{ kind: 'bubble' },
		{ kind: 'doughnut' },
		{ kind: 'bar' },
	] as const) {
		const y = editChart(x, { way });
		const c = readChart(y, {});
		assert.deepEqual(
			c.groups.flatMap(g => g.series.map(s => [g.kind, s.cats?.f, s.vals?.f])),
			[
				[way.kind, f('A'), f('B')],
				[way.kind, f('A'), f('C')],
			],
		);
		assert.ok(chartSvg(c, 300, 200, { ink: '#000', font: 'x' }).startsWith('<svg'));
	}
	const both = readChart(
		editChart(x, { mix: [{ n: 1, way: { kind: 'line' }, second: true }], colors: [{ n: 1, color: '#123456' }] }),
		{},
	);
	assert.deepEqual(
		both.groups.map(g => g.kind),
		['bar', 'line'],
	);
	assert.notDeepEqual(both.groups[0].axes, both.groups[1].axes);
	assert.equal(both.axes.length, 4);
	assert.equal(both.groups[1].series[0].line!.c, '#123456');
	assert.equal([...walk(parseXml(editChart(x, { title: null, legend: null })))].filter(e => /title|legend/.test(e.name)).length, 0);
});
test('a label of a pie stands in its slice when it has room there, and beside it when not', () => {
	const x = newChart({ way: { kind: 'pie' }, from: [{ cats: 'S!$A$1:$A$5', vals: 'S!$B$1:$B$5' }], labels: 'pct' });
	const filled = withValues(x, f => ({ format: 'General', list: f.includes('$A') ? ['a', 'b', 'c', 'd', 'e'] : [50, 25, 15, 7, 3] }));
	const svg = chartSvg(readChart(filled, {}), 340, 260, { ink: '#000', font: 'x' });
	const [, cx, cy] = /<path d="M[^"]*L([\d.]+) ([\d.]+)Z"/.exec(svg)!.map(Number);
	const radius = Number(/A([\d.]+) /.exec(svg)![1]);
	const labels = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>(\d+%)</g)];
	assert.deepEqual(
		labels.map(([, left, top, text]) => [text, Math.hypot(+left - cx, +top - cy) < radius]),
		[
			['50%', true],
			['25%', true],
			['15%', true],
			['7%', true],
			['3%', false],
		],
	);
});

const ROWS: (string | number)[][] = [
	['Area', 'Item', 'Qty', 'Price'],
	...Array.from({ length: 12 }, (_, i) => [['North', 'South', 'East'][i % 3], ['Pen', 'Ink'][i % 2], i * 3 - 5, 1.5 * i + 1]),
];
/** A sheet with one of everything that people set on it. */
function full() {
	const m = made(ROWS);
	const { book, s, run } = m;
	const id = s.id;
	run({ t: 'sheet', do: 'add', name: 'Other one' });
	const o = book.sheets[1];
	run({
		t: 'rule',
		s: id,
		do: 'add',
		rule: {
			areas: [area('C2:C13')],
			type: 'dataBar',
			scale: [
				{ type: 'min', val: '' },
				{ type: 'max', val: '' },
			],
			bar: '#638EC6',
			solid: true,
		},
	});
	run({
		t: 'rule',
		s: id,
		do: 'add',
		rule: {
			areas: [area('D2:D13')],
			type: 'iconSet',
			scale: [0, 33, 67].map(v => ({ type: 'percent', val: String(v) })),
			icons: { set: '3Arrows', back: true },
		},
	});
	run({
		t: 'rule',
		s: id,
		do: 'add',
		rule: { areas: [area('D2:D13')], type: 'cellIs', op: 'greaterThan', formulas: ['=10'], look: { bold: true, fill: '#FFC7CE' } },
	});
	run({
		t: 'rule',
		s: id,
		do: 'add',
		rule: { areas: [area('A2:D13')], type: 'expression', formulas: ['=$C2>20'], look: { italic: true } },
	});
	run({
		t: 'valid',
		s: id,
		areas: [area('B2:B20')],
		set: { type: 'list', a: 'Pen, Ink, Paper', stop: { style: 'stop', text: 'Take one' }, tip: { title: 'Item' } },
	});
	run({ t: 'note', s: id, r: 2, c: 2, text: 'A note\nof two lines & <more>' });
	run({ t: 'link', s: id, area: area('A16'), to: 'example.com/a?b=1&c=2', text: 'A page' });
	run({ t: 'link', s: id, area: area('A17'), to: "#'Other one'!B2", text: 'There' });
	run({ t: 'table', do: 'add', s: id, area: area('A1:D13'), head: true, words: { column: 'Column', table: 'Table' } });
	run({ t: 'table', do: 'set', name: 'Table1', foot: true, total: 'Total', as: 'Sales' });
	run({ t: 'name', do: 'set', name: 'Rate', text: '=Data!$D$2' });
	run({
		t: 'set',
		s: o.id,
		cells: [
			{ r: 0, c: 0, v: '=Rate*2' },
			{ r: 1, c: 0, v: '=sum(sales[Qty])' },
		],
	});
	run({ t: 'group', s: id, axis: 'r', from: 2, to: 5, by: 1 });
	run({ t: 'fold', s: id, axis: 'r', at: 6, open: false });
	run({ t: 'tab', s: id, color: '#FF8800' });
	run({
		t: 'page',
		s: id,
		set: { wide: true, fit: { w: 1, h: 0 }, footer: '&CPage &P', rows: [8] },
		area: [area('A1:D17')],
		titles: { rows: [0, 0] },
	});
	run({ t: 'guard', s: o.id, on: true, pass: 'abc', allow: ['sort'] });
	return { ...m, o };
}
test('what people set on a sheet is written, comes back and moves with its rows', () => {
	const { file, book, s } = full();
	const bytes = file.save();
	sound(bytes);
	const again = XlsxFile.open(bytes);
	const b = again.book;
	const [d, o] = b.sheets;
	const m = d.meta;
	assert.deepEqual(
		m.rules.map(r => r.type),
		['expression', 'cellIs', 'iconSet', 'dataBar'],
	);
	assert.equal(m.rules[2].icons?.back, true);
	assert.equal(m.rules[3].solid, true);
	assert.equal(m.rules[1].look?.fill, '#FFC7CE');
	assert.deepEqual(
		m.valid.map(v => [v.type, v.a, v.stop?.text, v.tip?.title]),
		[['list', '"Pen,Ink,Paper"', 'Take one', 'Item']],
	);
	assert.equal(m.notes.get('2,2')?.text, 'A note\nof two lines & <more>');
	assert.deepEqual(
		m.links.map(l => l.to),
		['https://example.com/a?b=1&c=2', "#'Other one'!B2"],
	);
	assert.deepEqual(
		b.tables.map(t => [t.name, t.area, t.foot]),
		[['Sales', area('A1:D14'), true]],
	);
	assert.equal(b.input(o, 1, 0), '=SUM(sales[Qty])');
	assert.equal(b.value(o, 1, 0), 138);
	assert.equal(b.value(o, 0, 0), 2);
	assert.equal(m.rowProps.get(3)?.hidden, true);
	assert.equal(m.tab, '#FF8800');
	assert.deepEqual([m.page?.wide, m.page?.fit, m.page?.rows, m.page?.footer], [true, { w: 1, h: 0 }, [8], '&CPage &P']);
	assert.deepEqual([printAreas(b, d), printTitles(b, d)], [[area('A1:D17')], { rows: [0, 0] }]);
	assert.throws(() => b.run({ t: 'set', s: o.id, cells: [{ r: 0, c: 0, v: 1 }] }), /sheetLocked/);
	assert.throws(() => b.run({ t: 'guard', s: o.id, on: false, pass: 'abd' }), /wrongPassword/);
	b.run({ t: 'guard', s: o.id, on: false, pass: 'abc' });
	b.undo();
	assert.deepEqual(again.save(), bytes);
	b.run({ t: 'insert', s: d.id, axis: 'r', at: 1, n: 2 });
	assert.deepEqual([d.meta.rules[0].areas, d.meta.rules[0].formulas], [[area('A4:D15')], ['$C4>20']]);
	assert.deepEqual(d.meta.valid[0].areas, [area('B4:B22')]);
	assert.ok(d.meta.notes.has('4,2'));
	assert.deepEqual(d.meta.page?.rows, [10]);
	const moved = XlsxFile.open(again.save()).book;
	sound(again.save());
	assert.deepEqual(
		moved.sheets[0].meta.rules.map(r => r.areas),
		d.meta.rules.map(r => r.areas),
	);
	assert.deepEqual(printAreas(moved, moved.sheets[0]), [area('A1:D19')]);
	assert.deepEqual(moved.tables[0].area, area('A1:D16'));
	while (book.canUndo) {
		book.undo();
	}
	assert.deepEqual(
		[book.sheets.length, s.meta.usedR, s.meta.rules.length, s.meta.notes.size, book.tables.length, book.names.length],
		[1, 0, 0, 0, 0, 0],
	);
});
test('parts of a sheet that are no xml stay as they are when its rows move', () => {
	const { file, s, run } = made([['a'], ['b']]);
	run({ t: 'note', s: s.id, r: 1, c: 0, text: 'here' });
	const pkg = new Package(file.save());
	const settings = Buffer.from([0, 1, 60, 0, 65, 0, 255, 60, 33]);
	pkg.set('xl/printerSettings/printerSettings1.bin', settings);
	pkg.relate(pkg.find('xl/worksheets/sheet1.xml')!, 'printerSettings', 'xl/printerSettings/printerSettings1.bin');
	const again = XlsxFile.open(pkg.build());
	again.book.run({ t: 'insert', s: again.book.sheets[0].id, axis: 'r', at: 0, n: 1 });
	const bytes = again.save();
	assert.deepEqual(new Package(bytes).read('xl/printerSettings/printerSettings1.bin'), settings);
	assert.deepEqual([...XlsxFile.open(bytes).book.sheets[0].meta.notes.keys()], ['2,0']);
});
test('a form control goes with its rows, and the cells it is linked to with theirs', () => {
	const { file, run } = made([['a'], ['b'], [1]]);
	run({ t: 'sheet', do: 'add', name: 'Other one' });
	const pkg = new Package(file.save());
	const sheet = pkg.find('xl/worksheets/sheet1.xml')!;
	const shape = '<xml xmlns:x="urn:schemas-microsoft-com:office:excel"><x:ClientData ObjectType="Drop">\n <x:SizeWithCells/>\n';
	const vml = (anchor: string, range: string) =>
		`${shape} <x:Anchor>\n  ${anchor}</x:Anchor>\n <x:FmlaRange>${range}</x:FmlaRange>\n</x:ClientData></xml>`;
	const control = (link: string, range: string) =>
		`<formControlPr xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" objectType="Drop" fmlaLink="${link}" fmlaRange="${range}" val="0"/>`;
	const anchor = (from: number, to: number) =>
		`<anchor moveWithCells="1"><from><col>1</col><colOff>9</colOff><row>${from}</row><rowOff>0</rowOff></from><to><col>2</col><colOff>0</colOff><row>${to}</row><rowOff>0</rowOff></to></anchor>`;
	pkg.set('xl/drawings/vmlDrawing1.vml', vml('1, 9, 1, 0, 2, 0, 3, 0', '$A$1:$A$2'));
	pkg.set('xl/ctrlProps/ctrlProp1.xml', control("'Other one'!$B$1", '$A$1:$A$2'));
	pkg.relate(sheet, 'vmlDrawing', 'xl/drawings/vmlDrawing1.vml');
	pkg.relate(sheet, 'ctrlProp', 'xl/ctrlProps/ctrlProp1.xml');
	const controls = `<controls><control shapeId="1025"><controlPr defaultSize="0">${anchor(1, 3)}</controlPr></control></controls>`;
	pkg.set(
		sheet,
		pkg.text(sheet).replace('</worksheet>', () => `${controls}</worksheet>`),
	);
	const again = XlsxFile.open(pkg.build());
	const [first, other] = again.book.sheets;
	again.book.run({ t: 'insert', s: first.id, axis: 'r', at: 1, n: 2 });
	again.book.run({ t: 'delete', s: other.id, axis: 'c', at: 0, n: 1 });
	const saved = new Package(again.save());
	assert.equal(saved.text('xl/ctrlProps/ctrlProp1.xml'), control("'Other one'!$A$1", '$A$1:$A$4'));
	assert.equal(saved.text('xl/drawings/vmlDrawing1.vml'), vml('1, 9, 3, 0, 2, 0, 5, 0', '$A$1:$A$4'));
	assert.ok(saved.text(sheet).includes(controls.replace(anchor(1, 3), anchor(3, 5))));
});
test('a form control that is moved or removed is so in every part that has it, and comes back when it is undone', () => {
	const { file, run, s } = made([['a']]);
	run({ t: 'note', s: s.id, r: 0, c: 0, text: 'stays' });
	const pkg = new Package(file.save());
	const [sheet, vml] = ['xl/worksheets/sheet1.xml', 'xl/drawings/vmlDrawing1.vml'].map(name => pkg.find(name)!);
	const [drawing, properties] = ['xl/drawings/drawing1.xml', 'xl/ctrlProps/ctrlProp1.xml'];
	const corners = (r: number, c: number) =>
		['from', 'to']
			.map((name, i) => `<${name}><col>${c + i}</col><colOff>9525</colOff><row>${r + i}</row><rowOff>0</rowOff></${name}>`)
			.join('');
	const shape = (r: number, c: number) =>
		`<v:shape id="_x0000_s2001"><x:ClientData ObjectType="Checkbox"><x:Anchor>${c}, 1, ${r}, 0, ${c + 1}, 1, ${r + 1}, 0</x:Anchor></x:ClientData></v:shape>`;
	pkg.set(properties, '<formControlPr objectType="CheckBox"/>');
	pkg.set(drawing, `<wsDr><twoCellAnchor>${corners(2, 1)}<sp><nvSpPr><cNvPr id="2001" name="Box"/></nvSpPr></sp></twoCellAnchor></wsDr>`);
	pkg.set(
		vml,
		pkg.text(vml).replace('</xml>', () => `${shape(2, 1)}</xml>`),
	);
	const ids = [pkg.relate(sheet, 'drawing', drawing), pkg.relate(sheet, 'ctrlProp', properties)];
	const controls = `<controls><control shapeId="2001" r:id="${ids[1]}"><controlPr><anchor>${corners(2, 1)}</anchor></controlPr></control></controls>`;
	const text = pkg.text(sheet).replace('<legacyDrawing', () => `<drawing r:id="${ids[0]}"/><legacyDrawing`);
	pkg.set(
		sheet,
		text.replace('</worksheet>', () => `${controls}</worksheet>`),
	);
	const bytes = pkg.build();
	const again = XlsxFile.open(bytes);
	const thing = { t: 'thing', s: again.book.sheets[0].id, id: again.book.sheets[0].meta.things[0].id } as const;
	again.book.run({ ...thing, do: 'move', from: { r: 7, c: 4, x: 1, y: 0 }, to: { r: 8, c: 5, x: 1, y: 0 } });
	const moved = new Package(again.save());
	assert.ok(moved.text(drawing).includes(corners(7, 4)) && moved.text(sheet).includes(corners(7, 4)));
	assert.equal(moved.text(vml), pkg.text(vml).replace(shape(2, 1), shape(7, 4)));
	again.book.run({ ...thing, do: 'remove' });
	const removed = sound(again.save());
	assert.deepEqual([removed.has(drawing), removed.has(properties), /<control/.test(removed.text(sheet))], [false, false, false]);
	assert.equal(removed.text(vml), pkg.text(vml).replace(shape(2, 1), ''));
	again.book.undo();
	again.book.undo();
	assert.deepEqual(again.save(), bytes);
});
test('a note nobody changed keeps its looks, and one with text like _x000D_ says it as it was typed', () => {
	const { file, s, run } = made([['a'], ['b'], ['c']]);
	run({ t: 'note', s: s.id, r: 0, c: 0, text: 'first' });
	run({ t: 'note', s: s.id, r: 1, c: 0, text: 'type _x0041_' });
	const pkg = new Package(file.save());
	const part = pkg.find('xl/comments1.xml')!;
	assert.match(pkg.text(part), />type _x005F_x0041_</);
	const looks = '<text><r><rPr><b/></rPr><t>one_x000D_</t></r><r><t xml:space="preserve"> two</t></r></text>';
	pkg.set(part, pkg.text(part).replace(/<text>(?:(?!<\/text>).)*>first<.*?<\/text>/, looks));
	const again = XlsxFile.open(pkg.build());
	const notes = again.book.sheets[0].meta.notes;
	assert.deepEqual([notes.get('0,0')?.text, notes.get('1,0')?.text], ['one\r two', 'type _x0041_']);
	again.book.run({ t: 'note', s: again.book.sheets[0].id, r: 2, c: 0, text: 'new' });
	assert.ok(new Package(again.save()).text(part).includes(looks));
});
test('a table made wider and given a row of totals in one step has its new columns', () => {
	const { file, book, s, run } = made([
		['Item', 'Qty', 'Price'],
		['Pen', 1, 2],
		['Ink', 3, 4],
	]);
	run({ t: 'table', do: 'add', s: s.id, area: area('A1:B3'), head: true, words: { column: 'Column', table: 'Table' } });
	run({ t: 'table', do: 'set', name: 'Table1', area: area('A1:C3'), foot: true });
	assert.deepEqual([book.tables[0].area, book.tables[0].cols], [area('A1:C4'), ['Item', 'Qty', 'Price']]);
	assert.deepEqual([book.input(s, 3, 2), book.value(s, 3, 2)], ['=SUBTOTAL(109,Table1[Price])', 6]);
	assert.deepEqual(XlsxFile.open(file.save()).book.tables[0].cols, ['Item', 'Qty', 'Price']);
	book.undo();
	assert.deepEqual([book.tables[0].area, book.tables[0].cols], [area('A1:B3'), ['Item', 'Qty']]);
});
test('a summary holds formulas that add up, and takes in new rows when it is refreshed', () => {
	const { book, s, run } = made(ROWS);
	run({ t: 'sheet', do: 'add', name: 'Sum' });
	const o = book.sheets[1];
	run({
		t: 'digest',
		s: o.id,
		r: 0,
		c: 0,
		set: {
			from: s.id,
			area: area('A1:D13'),
			rows: [0],
			cols: [1],
			vals: [{ c: 2, f: 'sum' }],
			words: { total: 'Total', by: { sum: 'Sum of {0}' } },
		},
	});
	const line = (r: number) => [0, 1, 2, 3].map(c => book.value(o, r, c));
	assert.deepEqual(
		[line(0), line(4)],
		[
			['Area', 'Ink', 'Pen', 'Total'],
			['Total', 78, 60, 138],
		],
	);
	run({
		t: 'set',
		s: s.id,
		cells: [
			{ r: 13, c: 0, v: 'West' },
			{ r: 13, c: 1, v: 'Pen' },
			{ r: 13, c: 2, v: 100 },
		],
	});
	assert.equal(book.value(o, 4, 3), 138);
	run({ t: 'digest', s: o.id, id: digests(book, o)[0].id });
	assert.deepEqual(
		[line(4), line(5)],
		[
			['West', 0, 100, 100],
			['Total', 78, 160, 238],
		],
	);
});
test("dates are read in the order of the person's language", () => {
	const day = (t: string, l: string) => {
		const d = dateLike(t, l);
		return d && [new Date(Math.round((d.v - 25569) * 864e5)).toISOString().slice(0, 10), d.format];
	};
	assert.deepEqual(day('3/4/2026', 'en'), ['2026-03-04', 'm/d/yyyy']);
	assert.deepEqual(day('3/4/2026', 'es'), ['2026-04-03', 'd/m/yyyy']);
	assert.deepEqual(day('3.4.2026', 'ru'), ['2026-04-03', 'dd.mm.yyyy']);
	assert.deepEqual(day('2026/3/4', 'zh-TW')?.[0], '2026-03-04');
	assert.equal(show(46115, 'dd.mm.yyyy').text, '03.04.2026');
});
test('pages are cut at rows and columns, repeat their titles and keep to the pages asked for', () => {
	const { book, s, run } = made([
		['Head', ...Array.from({ length: 19 }, (_, i) => `C${i}`)],
		...Array.from({ length: 120 }, (_, r) => Array.from({ length: 20 }, (_, c) => r * 100 + c)),
	]);
	const rules = new Rules(book);
	const track = () => ({ rows: new Track(20, [], []), cols: new Track(64, [], []) });
	const pages = () =>
		printout(
			book,
			{ sizes: track, dress: (x, r, c) => rules.dress(x, r, c), bytes: () => undefined },
			{ sheets: [s.id], digit: {}, slim: 1, lang: 'en', file: 'a.xlsx' },
		).pages;
	const has = (html: string, t: string) => html.includes(`>${t}</p>`);
	const all = pages();
	assert.equal(all.length, 6);
	assert.equal(all.flatMap(p => [...p.html.matchAll(/<p /g)]).length, 121 * 20);
	run({ t: 'page', s: s.id, titles: { rows: [0, 0] }, set: { fit: { w: 1, h: 0 }, footer: '&C&P/&N' } });
	const fit = pages();
	assert.ok(fit.every((p, i) => has(p.html, 'Head') && has(p.html, 'C18') && p.html.includes(`>${i + 1}</span>`)));
	run({ t: 'page', s: s.id, set: { fit: null, rows: [10] }, area: [area('A1:B20')] });
	const cut = pages();
	assert.equal(cut.length, 2);
	assert.ok(
		has(cut[0].html, '800') &&
			!has(cut[0].html, '900') &&
			has(cut[1].html, '900') &&
			has(cut[1].html, 'Head') &&
			!has(cut[1].html, '1900'),
	);
});
test('a filter can go by a condition, and the agent sets and reads what people can', () => {
	const { file, book, s, run } = made(ROWS);
	const seen = (b = book) =>
		Array.from({ length: 12 }, (_, i) => i + 1).filter(
			r => !b.sheet(s.id).meta.rowProps.get(b.sheet(s.id).meta.rows.keptAt(r))?.hidden,
		);
	const agent = (...edits: object[]) => run(plan(book, { edits }));
	agent({ action: 'filter', range: 'A1:D13' }, { action: 'filter', column: 'C', rule: 'between', value: 4, value2: 10 });
	assert.deepEqual(seen(), [4, 5, 6]);
	agent({ action: 'filter', column: 'C', rule: 'top', value: 2 });
	assert.deepEqual(seen(), [11, 12]);
	agent({ action: 'filter', column: 'C' }, { action: 'filter', column: 'A', rule: 'begins_with', value: 'n' });
	assert.deepEqual(seen(), [1, 4, 7, 10]);
	const back = XlsxFile.open(file.save()).book;
	assert.deepEqual(back.sheets[0].meta.filter?.tests?.get(0), { parts: [{ op: 'equal', v: 'n*' }] });
	assert.deepEqual(seen(back), [1, 4, 7, 10]);
	agent(
		{ action: 'filter' },
		{ action: 'chart', range: 'A1:C5', type: 'line', title: 'Lines' },
		{ action: 'rule', range: 'A2:A13', rule: 'equal', value: 'North', bold: true },
		{ action: 'validation', range: 'E2:E9', allow: 'date', rule: 'greater_than', value: '2026-01-31' },
		{ action: 'validation', range: 'F2:F9', allow: 'list', values: ['Yes', 'No'] },
		{ action: 'page', landscape: true, repeat_rows: '1:1' },
	);
	assert.deepEqual(
		sheetFacts(book, s).map(x => x.trim()),
		[
			'objects: chart 1 line "Lines" at E1:K15, data A1:C5, series Qty',
			'conditional formats: A2:A13 equal "North"',
			'input checks: E2:E9 date greater_than 2026-01-31; F2:F9 list Yes, No',
			'page: landscape, repeats rows 1:1',
		],
	);
});
test('a formula fills the cells it needs, stops at what is in its way, and is written so that Excel does the same', () => {
	const { file, book, s, run } = made([[3], [1], [2], [0], [0]]);
	const put = (c: string, v: string | number | null) => run({ t: 'set', s: s.id, cells: [{ ...at(c), v }] });
	const seen = (t: string, b = book) => {
		const a = area(t);
		return Array.from({ length: a.r2 - a.r1 + 1 }, (_, i) => {
			const v = b.value(b.sheets[0], a.r1 + i, a.c1);
			return typeof v === 'object' && v ? v.code : v;
		});
	};
	put('C1', '=SORT(FILTER(A1:A5,A1:A5>0))');
	put('E1', '=SUM(C1#)');
	assert.deepEqual([seen('C1:C5'), seen('E1:E1')], [[1, 2, 3, null, null], [6]]);
	put('A5', 1);
	assert.deepEqual([seen('C1:C5'), seen('E1:E1')], [[1, 1, 2, 3, null], [7]]);
	put('C3', 'x');
	assert.deepEqual(seen('C1:C4'), ['#SPILL!', null, 'x', null]);
	book.undo();
	assert.deepEqual([seen('C1:C5'), seen('E1:E1')], [[1, 1, 2, 3, null], [7]]);
	const bytes = file.save();
	const pkg = sound(bytes);
	const x = pkg.text('xl/worksheets/sheet1.xml');
	assert.match(
		x,
		/<c r="C1" cm="1"[^>]*><f t="array" ref="C1:C4">_xlfn\._xlws\.SORT\(_xlfn\._xlws\.FILTER\(A1:A5,A1:A5&gt;0\)\)<\/f><v>1<\/v><\/c>/,
	);
	assert.match(x, /<f t="array" ref="E1">SUM\(_xlfn\.ANCHORARRAY\(C1\)\)<\/f>/);
	assert.match(pkg.text('xl/metadata.xml'), /XLDAPR/);
	const back = XlsxFile.open(bytes);
	assert.ok(back.save().equals(bytes));
	back.book.run({ t: 'set', s: back.book.sheets[0].id, cells: [{ ...at('A4'), v: 9 }] });
	assert.deepEqual([seen('C1:C5', back.book), seen('E1:E1', back.book)], [[1, 1, 2, 3, 9], [16]]);
	assert.match(sound(back.save()).text('xl/worksheets/sheet1.xml'), /ref="C1:C5"/);
	run({ t: 'insert', s: s.id, axis: 'r', at: 1, n: 1 });
	assert.deepEqual(seen('C1:C6'), [1, 1, 2, 3, null, null]);
	assert.equal(book.input(s, 0, 2), '=SORT(FILTER(A1:A6,A1:A6>0))');
});

test('formulas are spelled for the file as Excel spells them, and for people as they type them', () => {
	for (const [typed, file] of [
		['LET(x,A1:A3,SUM(x)+1)', '_xlfn.LET(_xlpm.x,A1:A3,SUM(_xlpm.x)+1)'],
		['MAP(A1:A3,LAMBDA(v,v*2))', '_xlfn.MAP(A1:A3,_xlfn.LAMBDA(_xlpm.v,_xlpm.v*2))'],
		['BYROW(A1:B2,SUM)', '_xlfn.BYROW(A1:B2,_xleta.SUM)'],
		['SUM(B2#)', 'SUM(_xlfn.ANCHORARRAY(B2))'],
		['@A1:A9*2', '_xlfn.SINGLE(A1:A9)*2'],
		['T[@Qty]*2', 'T[[#This Row],[Qty]]*2'],
		['"SORT(A1#)"&A1', '"SORT(A1#)"&A1'],
	]) {
		assert.equal(forFile(typed, true), file);
		assert.equal(forPeople(file), typed);
	}
});

/** Numbers far too large, too small or no date: an answer at once, and the one Excel gives. */
test('no formula runs without end', () => {
	const { book, s } = made([[1]]);
	const began = Date.now();
	for (const [formula, outcome] of [
		['FACT(170)', 7.25741562e306],
		['FACT(171)', '#NUM!'],
		['FACT(1E300)', '#NUM!'],
		['FACTDOUBLE(1E300)', '#NUM!'],
		['COMBIN(1E15,1E15)', 1],
		['COMBIN(1029,514)', 1.42982069e308],
		['PERMUT(1E300,1E300)', '#NUM!'],
		['GAMMA(1E300)', '#NUM!'],
		['GCD(-1,4)', '#NUM!'],
		['MOD(1E300,7)', '#NUM!'],
		['SIN(1E300)', '#NUM!'],
		['IFERROR(PRODUCT(1E300,1E300),0)', 0],
		['DATE(-1,1,1)', '#NUM!'],
		['DATE(10000,1,1)', '#NUM!'],
		['DATE(9999,12,31)', 2958465],
		['DATE(9999,12,32)', '#NUM!'],
		['EDATE(31,-2)', '#NUM!'],
		['EDATE(DATE(9999,12,31),1)', '#NUM!'],
		['EOMONTH(1,1E300)', '#NUM!'],
		['DAYS(2958466,1)', '#NUM!'],
		['TIME(32768,0,0)', '#NUM!'],
		['NETWORKDAYS(1,1E300)', '#NUM!'],
		['WORKDAY(45000,1000000)', 1445000],
		['WORKDAY(45000,1E300)', '#NUM!'],
		['WORKDAY(45000,7,{45002,45005,45006})', 45014],
		['COUPNUM(2,1E300,2)', '#NUM!'],
		['ACCRINT(1,2,2958465,0.05,1000,4)', 405000],
		['PRICE(2,1E300,2,2,2,2)', '#NUM!'],
		['CUMIPMT(0.1,1E300,1,1,1E300,0)', '#NUM!'],
		['VDB(1E300,1,1E300,1,1E300)', '#NUM!'],
		['DB(1E6,1E5,1E15,1E15)', 0],
		['BINOM.INV(1000000,0.0004,0.9)', 426],
		['BINOM.INV(100000,0.37,0.2)', 36871],
		['HYPGEOM.DIST(500,1000,2000,4000,TRUE)', 0.514563368],
		['NEGBINOM.DIST(1000,1000,0.5,FALSE)', 0.00891950557],
		['REPT("ab",16384)', '#VALUE!'],
		['REPT("",1E300)', ''],
		['FIXED(1,128)', '#VALUE!'],
		['ADDRESS(1,16385)', '#VALUE!'],
		['ADDRESS(1048576,16384)', '$XFD$1048576'],
		['COLUMNS(WRAPROWS({1,2,3},1E300))', 3],
		['SEQUENCE(1048577)', '#NUM!'],
	] as const) {
		const value = book.ask(s, formula, 20, 20);
		const shown = typeof value === 'number' ? +value.toPrecision(9) : value && typeof value === 'object' ? value.code : value;
		assert.equal(shown, outcome, formula);
	}
	assert.ok(Date.now() - began < 2000);
});

/** Outcomes of LibreOffice or of Excel's own help. */
test('functions give what Excel gives', () => {
	const { book, s } = made([
		[3, 2.5],
		[7, 1.25],
		[7, 4],
		[12, 3.5],
		[5, 9.75],
	]);
	const ask = (f: string) => {
		const v = book.ask(s, f, 20, 20);
		return typeof v === 'number' ? +v.toPrecision(9) : typeof v === 'object' && v ? v.code : v;
	};
	for (const [f, v] of [
		['PRICE(DATE(2008,2,15),DATE(2017,11,15),0.0575,0.065,100,2,0)', 94.6343616],
		['YIELD(DATE(2008,2,15),DATE(2016,11,15),0.0575,95.04287,100,2,0)', 0.0650000069],
		['DURATION(DATE(2018,7,1),DATE(2048,1,1),0.08,0.09,2,1)', 10.9191453],
		['VDB(2400,300,10,0,0.875,1.5)', 315],
		['CUMIPMT(0.09/12,360,125000,13,24,0)', -11135.2321],
		['YEARFRAC(DATE(2012,1,1),DATE(2012,7,30),1)', 0.576502732],
		['NORM.S.INV(0.908789)', 1.33333467],
		['T.INV.2T(0.546449,60)', 0.606533076],
		['F.INV(0.01,6,4)', 0.109309914],
		['BINOM.DIST(6,10,0.5,TRUE)', 0.828125],
		['HEX2DEC("FFFFFFFF5B")', -165],
		['IMSQRT("1+i")', '1.09868411346781+0.455089860562227i'],
		['CONVERT(68,"F","C")', 20],
		['NETWORKDAYS.INTL(DATE(2006,1,1),DATE(2006,2,1),7,{38719,38722})', 22],
		['WEEKNUM(DATE(2012,3,9),2)', 11],
		['DATE(99,1,1)', 36161],
		['DATE(-1900,1,1)', '#NUM!'],
		['RANK.AVG(7,A1:A5)', 2.5],
		['AGGREGATE(15,6,A1:A5/(B1:B5>3),1)', 5],
		['XLOOKUP(6,A1:A5,B1:B5,"none",1)', 1.25],
		['XLOOKUP(9,A1:A5,B1:B5,"none")', 'none'],
		['TEXTAFTER("a-b-c","-",-1)', 'c'],
		['TEXTJOIN(",",TRUE,UNIQUE(A1:A5))', '3,7,12,5'],
		['SUM(TAKE(SORTBY(A1:B5,B1:B5),2,1))', 10],
		['REDUCE(1,A1:A3,LAMBDA(a,v,a*v))', 147],
		['LET(f,LAMBDA(n,n+1),f(f(3)))', 5],
		['INDEX(LINEST(A1:A5,B1:B5),1,2)', 7.56319161],
	] as const) {
		assert.equal(ask(f), v, f);
	}
});

/** Made by xlwt: two sheets, looks, a date, a merge, a frozen row, a text longer than a record, formulas from sheet to sheet. */
const OLD =
	'eNrtWktoFEEQfT0z+81md7NJDBthGQLGX5T4OXjRNRKNF0MUQRFBE3cViUlk8aCCf3MMCJ4UEQQ9eIl68YMhRPDgQVD0IAhCoujFk6DgQTNW1czG3TFCgjEY7Fqquqf6dU11d83QXbPPn1WNXrtTPwYfrYOJcSeCYIlOEVcVL5KgdsfharEkFRxNc4oiYVq1YAAPK5+GeA15vcdg4Lb1iCTwlng3DqO9rzdvzyJtEB86FfuwVlkUewauEMeRFr9SIveJrBZ5S7BDIteLZkDkWsKOql14lm1fssaL451Gg7TFSSrckz6vRbMCtXjCcXzqgnKxAbQUDnYe+gcaFKIYMv7QVMaK4TpordvyvfkCXydwgwzjGNGynp5ludwoaigOruOLYwOfiw/8iK31s6tXIP3Xcn3op76DlDasAdGHf4OP0OL69RcNCzgNZ6/i6O9HDL0pbrHQ2nmksx8VWFPL1yY22F2D9PARzKqTh4Vf9uOOa+gblsZNgYERldtXHKe3R0++cCCfS8bBLwzNmjVr1qxZs2bNmjVr1vz/cZSOiW62KVmWbaqUHEyMZA4JqVfJQTNJZ9pvNz+92NLVkd0jmtOkcXMZCgv4DAsHZ7hH7AT1F8ok3NKIS+Hi+YC6RCwsFXlW7jJf6vUiaxDgsrGj1qtsOieY89LaSHZWCb3MLiypL6J6/8et9zP977KLqT7YNna8ZvBV9hoa6NydEz8VzqFJNanLl5geZIul8jJYb0Smf8lmhY2kOxB4p22VwHdO00zkYE8aUZmLFD6aLl758IxQgvjgOA4jDB8iiM0yzpTMEWdv3aaVWCDTPKJG0uRHxkCglVMHdQpHK9JGCBmFdDiKDLkeNtFgKphs35zEA5MMVePqY0N8tHyIgBGGJR4oaQ/IepWPOSD5Ph7dsFwxmmeP8UEffpgiISj4n5iQzFO5zdBEDvE9opIdC4pn64wUhiXHtr4k892CqBd3jJnJSIYvkouRa0y0z9XIVWVxtlqq/jjLYBcndtVInQW7b78dbuUR15loXt7c0oxwMarVL1HNtg7wdwpar7vwr1cUmjRp0qRJkyZNmiYn5e01Tfn+B9lr81425J2eIt5uqoI4Jntc/moOJLz/fXwnHtd/o5iztA199DsCGxvRS2UBx6YVP/MQUEVbaop9iv8XYtpBdy+gG13iR/e045fOIqp0PFPuaM/cIzTd+49Px8+/fP8fhJXjhA==';
test('files in older and other formats open as xlsx, and say what stays behind', () => {
	const val = (b: Book, a: string, s = 0) => b.value(b.sheets[s], at(a).r, at(a).c);
	const came = (b: Buffer | string) => {
		const left = new Set<string>();
		const f = XlsxFile.open(asXlsx(Buffer.from(b as string), left));
		return {
			b: f.book,
			left: [...left],
			look: (a: string) => f.book.styles.looks[f.book.styleAt(f.book.sheets[0], at(a).r, at(a).c)],
		};
	};
	const x = came(inflateSync(Buffer.from(OLD, 'base64')));
	const xf = (a: string, s = 0) => x.b.formula(x.b.sheets[s], at(a).r, at(a).c);
	assert.deepEqual(
		[val(x.b, 'A1'), val(x.b, 'B3'), xf('B3'), val(x.b, 'B4'), val(x.b, 'B5'), xf('A1', 1), val(x.b, 'A1', 1)],
		['名稱', -9, 'SUM(B1:B2)*2+IF(A1="x",1,0)', 45351, true, 'Data!B3&" of "&TEXT($A$2,"0.0")', '-9 of 0.3'],
	);
	assert.equal(val(x.b, 'A8'), 'one '.repeat(900));
	assert.equal(x.b.shown(x.b.sheets[0], 3, 1), '2024-02-29');
	const head = x.look('A1');
	assert.deepEqual([head.bold, head.color, head.fill, head.bottom?.style], [true, '#FF0000', '#FFFF00', 'thick']);
	assert.deepEqual([x.b.sheets[0].meta.merges.length, x.b.sheets[0].meta.freeze.r, x.left.length], [1, 1, 0]);
	const p = Package.empty();
	p.set('mimetype', 'application/vnd.oasis.opendocument.spreadsheet');
	p.set(
		'content.xml',
		`<office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x" xmlns:style="s" xmlns:number="n" xmlns:fo="f"><office:automatic-styles><number:date-style style:name="N1"><number:year number:style="long"/><number:text>/</number:text><number:month/><number:text>/</number:text><number:day/></number:date-style><style:style style:name="d" style:family="table-cell" style:data-style-name="N1"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="A b"><table:table-column table:number-columns-repeated="3"/><table:table-row><table:table-cell office:value-type="string"><text:p>a <text:span>b</text:span><text:s text:c="2"/>c</text:p><text:p>second</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="3" table:number-columns-repeated="2"><text:p>3</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="2"><table:table-cell table:style-name="d" office:value-type="date" office:date-value="2024-02-29"><text:p>x</text:p></table:table-cell><table:table-cell table:formula="of:=SUM([.B1:.C1];[$'A b'.B1])*2" office:value-type="float" office:value="18"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`,
	);
	const o = came(p.build());
	assert.deepEqual(
		[
			val(o.b, 'A1'),
			val(o.b, 'C1'),
			val(o.b, 'A3'),
			o.b.shown(o.b.sheets[0], 1, 0),
			val(o.b, 'B3'),
			o.b.formula(o.b.sheets[0], 2, 1),
			o.look('A2').bold,
		],
		['a b  c\nsecond', 3, 45351, '2024/2/29', 18, "SUM(B1:C1,'A b'!$B$1)*2".replace('$B$1', 'B1'), true],
	);
	const w = came(
		'<html><table><tr><th colspan=2>A &amp; B<td style="mso-number-format:\'\\@\'">007</tr><tr><td>007<td>1,234.50<td>12%</table>',
	);
	assert.deepEqual(
		[val(w.b, 'A1'), val(w.b, 'C1'), val(w.b, 'A2'), val(w.b, 'B2'), val(w.b, 'C2')],
		['A & B', '007', '007', 1234.5, 0.12],
	);
	const m = came(
		'<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table><Row ss:Index="2"><Cell><Data ss:Type="Number">4</Data></Cell><Cell ss:Index="3" ss:Formula="=RC[-2]*R2C1"><Data ss:Type="Number">16</Data></Cell></Row></Table></Worksheet></Workbook>',
	);
	assert.deepEqual([m.b.formula(m.b.sheets[0], 1, 2), val(m.b, 'C2')], ['A2*$A$2', 16]);
	assert.throws(() => came('PK\x03\x04 broken'));
});
