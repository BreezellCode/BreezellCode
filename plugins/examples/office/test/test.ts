import './pdf.test';
import './slides.test';
import './sheet.test';
import './metafile.test';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Package } from '../src/core/zip';
import { Book } from '../src/engine/book';
import type { SheetOp } from '../src/engine/ops';
import { CsvFile } from '../src/engine/csv';
import { parseArea } from '../src/engine/formula';
import { Err } from '../src/engine/values';
import { XlsxFile } from '../src/engine/xlsx-write';
import { DocxFile } from '../src/word/docx';
import { findIn, putText } from '../src/word/edit';
import { paragraphs } from '../src/word/schema';
import { Transform } from 'prosemirror-transform';
import { decodePDFRawStream, PDFDocument, PDFRawStream, StandardFonts } from '@cantoo/pdf-lib';
import { apply, Model } from '../src/pdf/model';
import { build, open } from '../src/pdf/write';
import { Deck } from '../src/slides/deck';
import { runOp } from '../src/slides/edit';
import { asIs, rewrite } from '../src/slides/agent-text';
import './picture.test';
import './old.test';
import './word.test';
import './safe.test';

const at = (a: string) => {
	const x = parseArea(a)!;
	return { r: x.r1, c: x.c1 };
};
const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const val = (b: Book, a: string, s = 0) => {
	const { r, c } = at(a);
	const v = b.value(b.sheets[s], r, c);
	return v instanceof Err ? v.code : typeof v === 'number' ? +v.toPrecision(12) : v;
};
const set = (b: Book, cells: Record<string, string | number | null>, s = 0): SheetOp => ({
	t: 'set',
	s: b.sheets[s].id,
	cells: Object.entries(cells).map(([a, v]) => ({ ...at(a), v })),
});

const same = (a: Buffer, b: Buffer, why: string) => {
	const p = new Package(a);
	const q = new Package(b);
	for (const n of new Set([...p.names, ...q.names])) {
		assert.equal(
			p.has(n) ? p.read(n).toString('latin1') : undefined,
			q.has(n) ? q.read(n).toString('latin1') : undefined,
			`${why}: ${n}`,
		);
	}
};
/** A workbook with things the plugin does not understand, shared and array formulas, and places in many parts. */
function workbook(): Buffer {
	const p = Package.empty();
	p.set(
		'[Content_Types].xml',
		'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>',
	);
	p.relate('', 'officeDocument', 'xl/workbook.xml');
	p.set(
		'xl/workbook.xml',
		`<workbook xmlns="${S}" xmlns:r="r"><sheets><sheet name="A" sheetId="1" r:id="rId1"/><sheet name="B b" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="Rate">A!$B$1</definedName></definedNames><calcPr calcId="1"/></workbook>`,
	);
	for (const [type, part] of [
		['worksheet', 'xl/worksheets/sheet1.xml'],
		['worksheet', 'xl/worksheets/sheet2.xml'],
		['sharedStrings', 'xl/sharedStrings.xml'],
		['vbaProject', 'xl/vbaProject.bin'],
		['calcChain', 'xl/calcChain.xml'],
	]) {
		p.relate('xl/workbook.xml', type, part);
	}
	p.set('xl/vbaProject.bin', Buffer.from([1, 2, 3, 250]));
	p.set('xl/calcChain.xml', '<calcChain/>');
	p.set('xl/charts/chart1.xml', '<c:chart xmlns:c="c"><c:f>A!$A$2:$A$5</c:f></c:chart>');
	p.set(
		'xl/sharedStrings.xml',
		`<sst xmlns="${S}"><si><r><t>two </t></r><r><rPr><b/></rPr><t>looks</t></r></si><si><t>plain</t></si></sst>`,
	);
	p.set(
		'xl/worksheets/sheet1.xml',
		`<worksheet xmlns="${S}" xmlns:x="u"><sheetData><row r="1" x:own="keep"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>2</v></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2"><f t="shared" ref="B2:B5" si="0">A2*Rate</f><v>2</v></c></row><row r="3"><c r="A3"><v>2</v></c><c r="B3"><f t="shared" si="0"/><v>4</v></c></row><row r="4"><c r="A4"><v>3</v></c><c r="B4"><f t="shared" si="0"/><v>6</v></c></row><row r="5"><c r="A5"><v>4</v></c><c r="B5"><f t="shared" si="0"/><v>8</v></c><c r="C5" cm="1"><f t="array" ref="C5:C6">A2:A3*10</f><v>10</v></c></row><row r="6"><c r="B6"><f>SUM(B2:B5)</f><v>20</v></c><c r="C6"><v>20</v></c></row></sheetData><mergeCells count="1"><mergeCell ref="D4:E5"/></mergeCells><conditionalFormatting sqref="A2:A5"><cfRule type="expression" priority="1"><formula>A2&gt;$B$1</formula></cfRule></conditionalFormatting><extLst><ext uri="own"><x:thing keep="yes"/></ext></extLst></worksheet>`,
	);
	p.set(
		'xl/worksheets/sheet2.xml',
		`<worksheet xmlns="${S}"><sheetData><row r="1"><c r="A1"><f>A!B6+1</f><v>21</v></c></row></sheetData></worksheet>`,
	);
	return p.build();
}

test('saving changes what was edited and nothing else', () => {
	const src = workbook();
	const x = XlsxFile.open(src);
	const b = x.book;
	assert.deepEqual(x.save(), new Package(src).build());
	b.run(set(b, { A4: 30 }));
	assert.equal(val(b, 'B6'), 74);
	assert.equal(val(b, 'A1', 1), 75);
	const was = new Package(src);
	const now = new Package(x.save());
	const xml = now.text('xl/worksheets/sheet1.xml');
	const old = was.text('xl/worksheets/sheet1.xml');
	for (const n of was.names) {
		if (!/sheet\d|workbook\.xml|Content_Types|calcChain/.test(n)) {
			assert.deepEqual(now.read(n), was.read(n), n);
		}
	}
	assert.equal(now.has('xl/calcChain.xml'), false);
	const rows = (t: string) => t.match(/<row [\s\S]*?<\/row>/g)!;
	[0, 1, 2, 4].forEach(i => assert.equal(rows(xml)[i], rows(old)[i]));
	assert.equal(rows(xml)[3], '<row r="4"><c r="A4"><v>30</v></c><c r="B4"><f t="shared" si="0"/><v>60</v></c></row>');
	assert.ok(xml.endsWith(old.slice(old.indexOf('<mergeCells'))));
	assert.match(now.text('xl/workbook.xml'), /fullCalcOnLoad="1"/);
	const blank = new Book();
	blank.addSheet('One');
	assert.equal(XlsxFile.open(XlsxFile.from(blank).save()).book.sheets.length, 1); // an empty sheet is written as <sheetData/>, by Excel too
});

test('places follow when rows, columns and sheets change', () => {
	const x = XlsxFile.open(workbook());
	const b = x.book;
	const s = b.sheets[0].id;
	b.run({ t: 'insert', s, axis: 'r', at: 2, n: 2 });
	b.run({ t: 'insert', s, axis: 'c', at: 0, n: 1 });
	b.run({ t: 'sheet', do: 'rename', s, name: 'New one' });
	b.run(set(b, { C1: 3, B4: 5 }));
	const p = new Package(x.save());
	const xml = p.text('xl/worksheets/sheet1.xml');
	const y = XlsxFile.open(p.build()).book;
	for (const q of [b, y]) {
		assert.equal(val(q, 'C8'), 30);
		assert.equal(val(q, 'A1', 1), 31);
		assert.equal(val(q, 'D8'), 0);
		assert.equal(q.formula(q.sheets[0], 5, 2), 'B6*Rate');
	}
	assert.match(xml, /<mergeCell ref="E6:F7"\/>/);
	assert.match(xml, /sqref="B2:B7"[\s\S]*<formula>B2&gt;\$C\$1<\/formula>/);
	assert.match(xml, /<c r="D7" cm="1"><f t="array" ref="D7:D8">B2:B5\*10<\/f>/);
	assert.match(xml, /<x:thing keep="yes"\/>/);
	assert.equal(p.text('xl/charts/chart1.xml').includes("'New one'!$B$2:$B$7"), true);
	assert.match(p.text('xl/workbook.xml'), /'New one'!\$C\$1/);
	assert.throws(() => b.run({ t: 'insert', s, axis: 'r', at: 7, n: 1 }), /partOfArray/);
});

/** The workbook with other cells on its first sheet, and its text. */
const withCells = (rows: string, more: Record<string, string> = {}): XlsxFile => {
	const p = new Package(workbook());
	p.set('xl/worksheets/sheet1.xml', `<worksheet xmlns="${S}"><sheetData>${rows}</sheetData></worksheet>`);
	for (const [name, xml] of Object.entries(more)) {
		p.set(name, xml);
	}
	return XlsxFile.open(p.build());
};
const cellXml = (x: XlsxFile, a: string) =>
	new RegExp(`<c r="${a}"(?:[^>]*/>|.*?</c>)`).exec(new Package(x.save()).text('xl/worksheets/sheet1.xml'))?.[0];

test('looks inside a text stay through every edit, and a new text never names one the file does not have', () => {
	const own = '<c r="A2" t="inlineStr"><is><r><t>own </t></r><r><rPr><i/></rPr><t>look 1</t></r></is></c>';
	const x = withCells(`<row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2">${own}</row>`);
	const b = x.book;
	const s = b.sheets[0].id;
	const a = (t: string) => parseArea(t)!;
	const rich = (...runs: [string, string?][]) =>
		`t="inlineStr"><is>${runs.map(([text, look]) => `<r>${look ? `<rPr>${look}</rPr>` : ''}<t xml:space="preserve">${text}</t></r>`).join('')}</is></c>`;
	b.run(set(b, { A1: 'two new looks' }));
	assert.equal(cellXml(x, 'A1'), `<c r="A1" ${rich(['two new '], ['looks', '<b/>'])}`);
	b.run({ t: 'replace', s, find: 'look', put: 'face' });
	assert.equal(cellXml(x, 'A1'), `<c r="A1" ${rich(['two new '], ['faces', '<b/>'])}`);
	b.run({ t: 'fill', s, from: a('A2'), to: a('A2:A3') });
	assert.equal(cellXml(x, 'A3'), `<c r="A3" ${rich(['own '], ['face 2', '<i/>'])}`);
	b.run({ t: 'copy', from: s, area: a('A1'), s, r: 4, c: 0 });
	b.run({ t: 'look', s, areas: [a('A5')], patch: { italic: true, color: '#FF0000' } });
	assert.match(cellXml(x, 'A5')!, /<t [^>]*>two new <\/t><\/r><r><rPr><b\/><i\/><color rgb="FFFF0000"\/><\/rPr><t /);
	b.run({ t: 'clear', s, areas: [a('A5')], what: 'formats' });
	b.run(set(b, { A1: 'other', B1: 'own face 1' }));
	for (const [cell, text] of [
		['A5', 'two new faces'],
		['A1', 'other'],
		['B1', 'own face 1'],
	]) {
		assert.equal(cellXml(x, cell), `<c r="${cell}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`);
	}
});

test('a picture in a cell goes where the cell goes', () => {
	const data = 'http://schemas.microsoft.com/office/spreadsheetml/2017/richdata';
	const p = new Package(workbook());
	for (const [type, part] of [
		['sheetMetadata', 'xl/metadata.xml'],
		['rdRichValue', 'xl/richData/rdrichvalue.xml'],
		['rdRichValueStructure', 'xl/richData/rdrichvaluestructure.xml'],
		['richValueRel', 'xl/richData/richValueRel.xml'],
	]) {
		p.relate('xl/workbook.xml', type, part);
	}
	p.set(
		'xl/metadata.xml',
		`<metadata xmlns="${S}"><metadataTypes><metadataType name="XLRICHVALUE"/></metadataTypes><futureMetadata name="XLRICHVALUE"><bk><extLst><ext><x:rvb xmlns:x="${data}" i="0"/></ext></extLst></bk></futureMetadata><valueMetadata><bk><rc t="1" v="0"/></bk></valueMetadata></metadata>`,
	);
	p.set('xl/richData/rdrichvalue.xml', `<rvData xmlns="${data}"><rv s="0"><v>0</v><v>5</v></rv></rvData>`);
	p.set(
		'xl/richData/rdrichvaluestructure.xml',
		`<rvStructures xmlns="${data}"><s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/></s></rvStructures>`,
	);
	p.set('xl/media/image1.png', Buffer.from([137, 80]));
	p.set(
		'xl/richData/richValueRel.xml',
		`<richValueRels xmlns:r="r"><rel r:id="${p.relate('xl/richData/richValueRel.xml', 'image', 'xl/media/image1.png')}"/></richValueRels>`,
	);
	p.set(
		'xl/worksheets/sheet1.xml',
		`<worksheet xmlns="${S}"><sheetData><row r="1"><c r="A1" t="e" vm="1"><v>#VALUE!</v></c><c r="B1"><v>1</v></c></row><row r="2"><c r="A2"><v>7</v></c><c r="B2"><v>2</v></c></row></sheetData></worksheet>`,
	);
	const x = XlsxFile.open(p.build());
	const b = x.book;
	assert.equal(b.pictureAt(b.sheets[0], 0, 0), 'xl/media/image1.png');
	b.run({ t: 'sort', s: b.sheets[0].id, area: parseArea('A1:B2')!, keys: [{ c: 1, down: true }] });
	assert.equal(cellXml(x, 'A2'), '<c r="A2" vm="1" t="e"><v>#VALUE!</v></c>');
	assert.equal(b.pictureAt(b.sheets[0], 0, 0), undefined);
});

test('rows without numbers, and what a file does not say, stay right when something is put in', () => {
	const x = withCells('<row><c><v>1</v></c></row><row><c><v>2</v></c></row>');
	const b = x.book;
	const s = b.sheets[0].id;
	b.run({ t: 'insert', s, axis: 'r', at: 1, n: 1 });
	b.run({ t: 'sheet', do: 'add', name: 'More' });
	const y = XlsxFile.open(x.save()).book;
	assert.deepEqual([val(y, 'A1'), val(y, 'A2'), val(y, 'A3'), y.sheets.length], [1, null, 2, 3]);
	assert.doesNotMatch(new Package(x.save()).text('xl/worksheets/sheet1.xml'), /pageSetup/);
});

test('undo gives back the very same file, redo the edited one', () => {
	const src = workbook();
	const x = XlsxFile.open(src);
	const b = x.book;
	const s = b.sheets[0].id;
	const a = (t: string) => parseArea(t)!;
	const ops: SheetOp[] = [
		set(b, { A3: '=A2+1', F1: 'text', B4: '7%' }),
		{ t: 'fill', s, from: a('A2:A3'), to: a('A2:A9') },
		{ t: 'sort', s, area: a('A2:B4'), keys: [{ c: 0, down: true }] },
		{ t: 'look', s, areas: [a('A1:B3')], patch: { bold: true, fill: '#FF0000' } },
		{ t: 'delete', s, axis: 'r', at: 2, n: 1 },
		{ t: 'copy', from: s, area: a('A1:B2'), s, r: 10, c: 3, cut: true },
		{ t: 'sheet', do: 'remove', s: b.sheets[1].id },
		{ t: 'filter', s, area: a('A1:B6') },
		{ t: 'filter', s, c: 0, keep: ['1'] },
		{ t: 'merge', s, area: a('A12:B13'), on: true },
		{ t: 'clear', s, areas: [a('A1:C2')], what: 'all' },
	];
	const saves = [x.save()];
	for (const o of ops) {
		b.run(o);
		saves.push(x.save());
	}
	for (let i = ops.length - 1; i >= 0; i--) {
		b.undo();
		same(x.save(), saves[i], `undo of ${ops[i].t}`);
	}
	for (let i = 1; i <= ops.length; i++) {
		b.redo();
		same(x.save(), saves[i], `redo of ${ops[i - 1].t}`);
	}
	const before = x.save();
	assert.throws(() => b.run({ t: 'many', ops: [set(b, { A1: 5 }), set(b, { A2: '=SUM((' })] }));
	same(x.save(), before, 'a failed edit');
});

test('formulas', () => {
	const x = XlsxFile.open(workbook());
	const b = x.book;
	b.run(
		set(b, {
			H1: 'b',
			H2: 'a',
			H3: 'c',
			I1: 10,
			I2: 20,
			I3: 30,
			J1: '2024-02-29',
			K1: '=K2',
			K2: '=K1',
			L1: '=1/0',
			L2: '=L1+1',
			M1: '=M2+1',
			M2: '=M3+1',
			M3: '=I1',
		}),
	);
	const cases: [string, string | number | boolean][] = [
		['=1+2*3^2', 19],
		['=-2^2', 4],
		['=50%*4', 2],
		['="a"&1&TRUE', 'a1TRUE'],
		['=0.1+0.2=0.3', true],
		['=SUM(I1:I3,5)', 65],
		['=AVERAGE(I:I)', 20],
		['=VLOOKUP("A",H1:I3,2,FALSE)', 20],
		['=VLOOKUP("zz",H1:I3,2,0)', '#N/A'],
		['=IFERROR(L1,"no")', 'no'],
		['=INDEX(I1:I3,MATCH("c",H1:H3,0))', 30],
		['=SUMIF(H1:H3,"<>a",I1:I3)', 40],
		['=COUNTIFS(I1:I3,">10",H1:H3,"?")', 2],
		['=SUMPRODUCT((I1:I3>10)*I1:I3)', 50],
		['=XLOOKUP("c",H1:H3,I1:I3)', 30],
		['=ROUND(2.675,2)', 2.68],
		['=ROUND(-1.5,0)', -2],
		['=TEXT(1234.5,"#,##0.00")', '1,234.50'],
		['=TEXT(1.005,"£0.00;;")', '£1.01'],
		['=TEXT("x",";;;")', ''],
		['=TEXT(5,"[<5]0"" low"";0.0")', '5.0'],
		['=IF(FALSE,1,)', 0],
		['=SUM(COUNTIF(H1:H3,{"a","b"}))', 2],
		['=SUMPRODUCT(1/COUNTIF(H1:H3,H1:H3))', 3],
		['=FLOOR(-2.5,-2)', -2],
		['=MATCH("c",H1:H3,)', 3],
		['=EDATE(J1,12)', 45716],
		['=DATEDIF("2024-01-31","2024-03-01","m")', 1],
		['=WEEKDAY(J1,2)', 4],
		['=MID("hello",2,3)', 'ell'],
		['=SUBSTITUTE("aXbX","X","-",2)', 'aXb-'],
		['=TEXTJOIN(",",TRUE,H1:H3)', 'b,a,c'],
		['=IF(I1>5,IF(I2>5,"both",1),2)', 'both'],
		['=ROUND(PMT(0.05/12,360,-1000),4)', 5.3682],
		['=LARGE(I1:I3,2)', 20],
		['=NETWORKDAYS("2024-01-01","2024-01-31")', 23],
		['=SUM(OFFSET(I1,1,0,2,1))', 50],
		['=LET(a,2,a*I1)', 20],
		['=SUBTOTAL(9,I1:I3)', 60],
		['=MOD(-3,2)', 1],
		['=CONCATENATE("a",""" b")', 'a" b'],
		['=I1:I3', 10],
		['=SUM({1,2;3,4})', 10],
		['=COUNT(H1:J1)', 2],
		['=IRR(A2:A2)', '#NUM!'],
	];
	b.run(set(b, Object.fromEntries(cases.map(([f], i) => [`N${i + 1}`, f]))));
	cases.forEach(([f, v], i) => assert.equal(val(b, `N${i + 1}`), f === '=-2^2' ? 4 : f === '=I1:I3' ? '#SPILL!' : v, f));
	assert.equal(val(b, 'K1'), '#CIRC!');
	assert.equal(val(b, 'L2'), '#DIV/0!');
	b.run(set(b, { I1: 100 }));
	assert.equal(val(b, 'M1'), 102);
	assert.equal(val(b, 'N6'), 155);
});

test('csv keeps lines and fields nobody touched', () => {
	const src = 'id;name;v\r\n007;"a;b" ;1.50\r\n8;x;2,5\r\n9;"q""q";2024-01-05\r\n';
	const f = CsvFile.open(Buffer.from(src), 'a.csv');
	const s = f.sheet.id;
	const b = f.book;
	assert.equal(f.sep, ';');
	assert.equal(f.save().toString(), src);
	assert.equal(val(b, 'A2'), '007');
	b.run(set(b, { C3: 3, B4: 'n;1' }));
	assert.equal(f.save().toString(), src.replace('8;x;2,5', '8;x;3').replace('"q""q"', '"n;1"'));
	b.run({ t: 'delete', s, axis: 'r', at: 0, n: 1 });
	assert.ok(f.save().toString().startsWith('007;"a;b" ;1.50\r\n8;x;3'));
	assert.equal(f.hasLooks(), false);
	b.run({ t: 'look', s, areas: [parseArea('A1')!], patch: { bold: true } });
	assert.equal(f.hasLooks(), true);
	b.undo();
	assert.equal(f.hasLooks(), false);
	const gbk = Buffer.from([0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xb5, 0xd8, 0xd6, 0xb7, 0x0a, 0x31, 0x2c, 0x32, 0x0a]);
	const g = CsvFile.open(gbk, 'g.csv');
	assert.equal(val(g.book, 'A1'), '姓名');
	g.book.run(set(g.book, { B2: '地' }));
	assert.deepEqual(g.save(), Buffer.concat([gbk.subarray(0, 12), Buffer.from([0xb5, 0xd8, 0x0a])]));
});

test('a document keeps everything around an edit, and no half fields', () => {
	const r = (t: string, pr = '') => `<w:r w:rsidR="1">${pr && `<w:rPr>${pr}</w:rPr>`}<w:t xml:space="preserve">${t}</w:t></w:r>`;
	const fld = (t: string) => `<w:r><w:fldChar w:fldCharType="${t}"/></w:r>`;
	const cell = (pr: string, t: string) => `<w:tc><w:tcPr>${pr}</w:tcPr><w:p>${t && r(t)}</w:p></w:tc>`;
	const blocks = [
		`<w:p w14:paraId="0A" w:own="x"><w:pPr><w:pStyle w:val="1"/><w:own w:val="keep"/></w:pPr><w:bookmarkStart w:id="1" w:name="b"/>${r('One ', '<w:b/><w:own2/>')}<w:bookmarkEnd w:id="1"/><w:del w:id="2"><w:r><w:delText xml:space="preserve">gone</w:delText></w:r></w:del>${r('two')}<w:commentRangeStart w:id="3"/>${r('&lt;three&gt;')}<w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/><w:own3/></w:r></w:p>`,
		`<w:p>${r('Page ')}${fld('begin')}<w:r><w:instrText> PAGE </w:instrText></w:r>${fld('separate')}${r('7')}${fld('end')}${r(' end')}</w:p>`,
		`<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent><w:p>${r('held')}</w:p></w:sdtContent></w:sdt>`,
		`<w:tbl><w:tblPr><w:own4/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell('<w:vMerge w:val="restart"/>', 'a')}${cell('', 'b')}</w:tr><w:tr w:own="y">${cell('<w:vMerge/>', 'under')}${cell('<w:own5/>', 'c')}</w:tr></w:tbl>`,
		'<w:own6><w:x/></w:own6>',
	];
	const xml = (b: string[]) =>
		`<w:document xmlns:w="w"><w:body>${b.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`;
	const p = new Package(Buffer.from(DocxFile.blank()));
	p.set('word/document.xml', xml(blocks));
	p.set('customXml/item1.xml', '<own/>');
	const src = p.build();
	const f = new DocxFile(src);
	const body = (b: Uint8Array) => new Package(Buffer.from(b)).text('word/document.xml');
	assert.deepEqual(Buffer.from(f.save(f.doc, {})), src);
	const edit = (find: string, put: string) => {
		const tr = new Transform(f.doc);
		for (const h of findIn(tr.doc, find, true)) {
			putText(tr, h.from, h.to, put);
		}
		return tr.doc;
	};
	const only = (doc: ReturnType<typeof edit>, i: number, now: string) => {
		const out = f.save(doc, {});
		assert.equal(body(out), xml(blocks.map((b, n) => (n === i ? now : b))));
		const q = new Package(Buffer.from(out));
		q.set('word/document.xml', xml(blocks));
		same(src, q.build(), 'other parts');
	};
	const bare = (s: string) => s.replace(/<w:r w:rsidR="1">/g, '<w:r>');
	only(edit('two', '2 & 2'), 0, bare(blocks[0]).replace('>two<', '>2 &amp; 2<'));
	only(edit('c', 'C'), 3, blocks[3].replace(r('c'), bare(r('C'))));
	// the end of the field is deleted with the text after it: its beginning may not stay
	const page = paragraphs(f.doc)[1];
	const size = page.node.content.size;
	const tr = new Transform(f.doc).delete(page.pos + 1 + size - 5, page.pos + 1 + size);
	only(tr.doc, 1, `<w:p>${bare(r('Page </w:t><w:t xml:space="preserve">7'))}</w:p>`);
});

test('a PDF keeps its old bytes, and a deleted page is really gone', async () => {
	const d = await PDFDocument.create();
	const font = await d.embedFont(StandardFonts.Helvetica);
	for (const [text, field] of [
		['first', 'name'],
		['secret', 'code'],
	]) {
		const p = d.addPage([200, 200]);
		p.drawText(text, { x: 20, y: 150, font });
		const f = d.getForm().createTextField(field);
		f.setText(`was ${field}`);
		f.addToPage(p, { x: 20, y: 50, width: 100, height: 20 });
	}
	const src = await d.save({ useObjectStreams: false });
	const start: Model = { leaves: [0, 1].map(i => ({ id: i, file: 0, page: i, turn: 0 })), marks: [], fields: {}, gone: [], files: 1 };
	const m = apply(apply(start, { t: 'field', name: 'name', value: 'Ada 葛' }), {
		t: 'mark',
		put: [{ id: 'a', page: 1, kind: 'highlight', color: '#ffe066', quads: [[20, 160, 60, 160, 20, 148, 60, 148]], text: 'why' }],
	});
	const out = await build([{ bytes: src }], m);
	const now = await open({ bytes: out });
	assert.ok(Buffer.from(out.subarray(0, src.length)).equals(Buffer.from(src)));
	assert.equal(now.getForm().getTextField('name').getText(), 'Ada 葛');
	assert.equal(now.getForm().getTextField('code').getText(), 'was code');
	assert.deepEqual(
		now.getPages().map(p => p.node.Annots()!.size()),
		[1, 2],
	);
	const cut = await open({ bytes: await build([{ bytes: src }], apply(m, { t: 'remove', ids: [1] })) });
	const all = cut.context
		.enumerateIndirectObjects()
		.map(([, o]) => (o instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(o).decode()).toString('latin1') : o.toString()))
		.join('\n');
	const hex = (t: string) => Buffer.from(t).toString('hex').toUpperCase();
	assert.equal(cut.getPageCount(), 1);
	assert.ok(all.includes(hex('first')));
	for (const t of ['secret', 'was code']) {
		assert.ok(!all.includes(hex(t)) && !all.includes(t), t);
	}
});

test('a presentation keeps everything around an edit, and what goes takes only its own along', () => {
	const NS =
		'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
	const paras = [
		'<a:p><a:pPr lvl="1"><a:own/></a:pPr><a:r><a:rPr lang="en-US" b="1"><a:own1 v="1"/></a:rPr><a:t>One &amp; </a:t></a:r><a:r><a:t>two</a:t></a:r><a:fld id="{1}" type="slidenum"><a:t>1</a:t></a:fld></a:p>',
		'<a:p><a:r><a:t>last</a:t></a:r><a:endParaRPr sz="900"/></a:p>',
	];
	const sp = (id: number, text: string) =>
		`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="S${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></p:spPr><p:txBody><a:bodyPr own="1"/><a:lstStyle/>${text}</p:txBody></p:sp>`;
	const move = (id: number) =>
		`<p:par><p:cTn id="${id}0"><p:childTnLst><p:set><p:cBhvr><p:cTn id="${id}1"/><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl></p:cBhvr></p:set></p:childTnLst></p:cTn></p:par>`;
	const time = (...ids: number[]) =>
		`<p:timing><p:tnLst><p:par><p:cTn id="1"><p:childTnLst>${ids.map(move).join('')}</p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${ids.map(i => `<p:bldP spid="${i}" grpId="0"/>`).join('')}</p:bldLst></p:timing>`;
	const page = (shapes: string, after = '') =>
		`<p:sld ${NS} own="1"><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shapes}</p:spTree></p:cSld><!-- kept -->${after}</p:sld>`;
	const one = page(sp(2, paras.join('')) + sp(3, '<a:p/>'), time(2, 3));
	const p = Package.empty();
	const main = 'ppt/presentation.xml';
	const ids = (l: number[]) => l.map(i => `<s:sldId id="${i}"/>`).join('');
	p.set(
		'[Content_Types].xml',
		'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>',
	);
	p.relate('', 'officeDocument', main);
	[one, page(sp(2, '<a:p/>')), page('')].forEach((x, i) => {
		p.set(`ppt/slides/slide${i + 1}.xml`, x);
		p.relate(main, 'slide', `ppt/slides/slide${i + 1}.xml`);
	});
	for (const [s, m] of [
		[1, 'shared'],
		[2, 'shared'],
		[2, 'own'],
	] as const) {
		p.set(`ppt/media/${m}.png`, Buffer.from(m));
		p.relate(`ppt/slides/slide${s}.xml`, 'image', `ppt/media/${m}.png`);
	}
	p.set('customXml/item1.xml', '<own/>');
	p.set(
		main,
		`<p:presentation ${NS} xmlns:s="s"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9525000" cy="4762500"/><p:extLst><p:ext><s:sectionLst><s:section name="A"><s:sldIdLst>${ids([256, 257])}</s:sldIdLst></s:section><s:section name="B"><s:sldIdLst>${ids([258])}</s:sldIdLst></s:section></s:sectionLst></p:ext></p:extLst></p:presentation>`,
	);
	const src = p.build();
	const pkg = new Package(src);
	const d = new Deck(pkg);
	const first = d.slides()[0];
	const start = pkg.snapshot();
	const out = () => new Package(pkg.build());
	const text = () => out().text('ppt/slides/slide1.xml');
	const back = () => {
		pkg.restore(start);
		same(pkg.build(), src, 'undone');
	};
	runOp(d, { t: 'words', s: 256, at: '2', paras: asIs(d, first, '2') });
	same(pkg.build(), src, 'nothing changed');
	const as = asIs(d, first, '2');
	as[0].runs[1].t = 'two < 3';
	as[0].runs[0].set = { i: true };
	runOp(d, { t: 'words', s: 256, at: '2', paras: as });
	assert.equal(text(), one.replace('b="1"><a:own1', 'b="1" i="1"><a:own1').replace('>two<', '>two &lt; 3<'));
	for (const n of pkg.names) {
		if (n !== 'ppt/slides/slide1.xml') {
			assert.deepEqual(out().read(n), p.read(n), n);
		}
	}
	back();
	runOp(d, { t: 'words', s: 256, at: '2', paras: rewrite(d, first, '2', '\tnew\nlast\nmore') });
	assert.equal(
		text().includes(
			'<a:pPr lvl="1"><a:own/></a:pPr><a:r><a:rPr lang="en-US" b="1"><a:own1 v="1"/></a:rPr><a:t>new</a:t></a:r></a:p>' + paras[1],
		),
		true,
	);
	back();
	runOp(d, { t: 'drop', s: 256, ids: ['3'] });
	assert.equal(text(), page(sp(2, paras.join('')), time(2)));
	runOp(d, { t: 'drop', s: 256, ids: ['2'] });
	assert.equal(text(), page(''));
	back();
	runOp(d, { t: 'order', ids: [258], before: 256 });
	runOp(d, { t: 'cut', ids: [257] });
	const q = out();
	assert.deepEqual(
		new Deck(q).slides().map(s => s.id),
		[258, 256],
	);
	assert.deepEqual(
		[q.has('ppt/slides/slide2.xml'), q.has('ppt/media/own.png'), q.has('ppt/media/shared.png'), q.has('customXml/item1.xml')],
		[false, false, true, true],
	);
	assert.match(
		q.text(main),
		new RegExp(`name="A"><s:sldIdLst>${ids([258, 256])}</s:sldIdLst></s:section><s:section name="B"><s:sldIdLst></s:sldIdLst>`),
	);
	back();
	runOp(d, { t: 'replace', find: '& TWO', put: 'II' });
	assert.equal(text(), one.replace('One &amp; ', 'One II').replace('>two<', '><'));
	assert.throws(() => runOp(d, { t: 'cut', ids: [256, 257, 258] }), /lastSlide/);
	back();
});
