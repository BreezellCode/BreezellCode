import assert from 'node:assert/strict';
import test from 'node:test';
import { writeCfb } from '../src/core/cfb';
import { Problem } from '../src/core/problem';
import { Package } from '../src/core/zip';
import { fromDoc } from '../src/old/doc';
import { fromOds } from '../src/old/ods';
import { STYLE_NAMES } from '../src/old/word-names';
import { fromOdt } from '../src/old/odt';
import { fromRtf } from '../src/old/rtf';
import { fromWeb, isWeb } from '../src/old/web';
import { DocxFile } from '../src/word/docx';

/** 10 dots wide and 5 high, without a density. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAYAAAB8ZH1oAAAAEklEQVR42mNk+M9QzwAEjDAGACCDAv8cI7IoAAAAAElFTkSuQmCC';
/** The blocks of the finished document; that the editor can read it is part of every test. */
const body = (b: Buffer, part = 'document'): string => {
	new DocxFile(b);
	const s = new Package(b).text(`word/${part}.xml`);
	return part === 'document' ? s.slice(s.indexOf('<w:body>') + 8, s.lastIndexOf('<w:sectPr>')) : s;
};
const refused = (run: () => unknown, key: string) => assert.throws(run, (e: unknown) => e instanceof Problem && e.key === key);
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
/** A document as Word 97 lays it out, with `one` in two bytes a letter and `two` in one: `chars` and `paras` say up to which letter their formatting goes, `footnotes` how many of the last letters are text of footnotes. */
function oldDoc(
	one: string,
	two: string,
	chars: [number, Buffer][],
	paras: [number, number, Buffer][],
	styles: Buffer[],
	head: { id?: number; flags?: number; footnotes?: number; tables?: [number, Buffer][] } = {},
): Buffer {
	const n = one.length;
	const all = n + two.length;
	const place = (cp: number) => 0x600 + (cp <= n ? cp * 2 : n * 2 + cp - n);
	const page = (rows: [number, Buffer][], wide: number) => {
		const b = Buffer.alloc(512);
		let to = 510;
		b[511] = rows.length;
		b.writeUInt32LE(0x600, 0);
		rows.forEach(([end, what], i) => {
			b.writeUInt32LE(place(end), i * 4 + 4);
			if (what.length) {
				to = (to - what.length) & ~1;
				what.copy(b, to);
				b[(rows.length + 1) * 4 + i * wide] = to / 2;
			}
		});
		return b;
	};
	const w = Buffer.alloc(0x600);
	const parts: Buffer[] = [];
	let at = 0;
	const put = (i: number, b: Buffer) => {
		w.writeUInt32LE(at, 154 + i * 8);
		w.writeUInt32LE(b.length, 158 + i * 8);
		parts.push(b);
		at += b.length;
	};
	w.writeUInt16LE(head.id ?? 0xa5ec, 0);
	w.writeUInt16LE(193, 2);
	w.writeUInt16LE(head.flags ?? 0, 10);
	w.writeUInt16LE(14, 32);
	w.writeUInt16LE(22, 62);
	w.writeUInt32LE(all - (head.footnotes ?? 0), 76);
	w.writeUInt32LE(head.footnotes ?? 0, 80);
	w.writeUInt16LE(93, 152);
	put(1, Buffer.concat([u16(18, styles.length, 10, 1, 91, 15, 0, 0, 0, 0), ...styles.flatMap(s => [u16(s.length), s])]));
	put(
		33,
		Buffer.concat([
			Buffer.from([2]),
			u32(28),
			u32(0, n, all),
			u16(0),
			u32(0x600),
			u16(0),
			u16(0),
			u32((place(n) * 2) | 0x40000000),
			u16(0),
		]),
	);
	put(12, u32(0x600, place(all), 6));
	put(13, u32(0x600, place(all), 7));
	head.tables?.forEach(([i, b]) => put(i, b));
	const text = Buffer.alloc(0x600);
	text.write(one, 0, 'utf16le');
	text.write(two, n * 2, 'latin1');
	return writeCfb({
		WordDocument: Buffer.concat([
			w,
			text,
			page(
				chars.map(([end, x]) => [end, x.length ? Buffer.concat([Buffer.from([x.length]), x]) : x]),
				1,
			),
			page(
				paras.map(([end, style, x]) => {
					const b = Buffer.concat([u16(style), x]);
					return [end, Buffer.concat([Buffer.from(b.length & 1 ? [(b.length + 1) / 2] : [0, b.length / 2]), b])];
				}),
				13,
			),
		]),
		'0Table': Buffer.concat(parts),
	});
}
/** A paragraph style: which of Word's own it is, what it is based on, and its two lists of changes. */
const sheet = (own: number, based: number, name: string, p: number[], r: number[]) =>
	Buffer.concat([
		u16(own, 1 | (based << 4), 2, 0, 0, name.length),
		Buffer.from(`${name}\0`, 'utf16le'),
		u16(p.length + 2, 0),
		Buffer.from(p),
		Buffer.alloc(p.length & 1),
		u16(r.length),
		Buffer.from(r),
	]);

test('old Word documents: pieces of text, styles, looks and tables', () => {
	assert.deepEqual(
		[0, 1, 65, 105, 107, 153, 154].map(i => STYLE_NAMES[i]),
		['Normal', 'heading 1', 'Default Paragraph Font', 'Normal Table', 'No List', 'Balloon Text', 'Table Grid'],
	);
	const cell = Buffer.from([0x16, 0x24, 1]);
	const row = Buffer.concat([
		cell,
		Buffer.from([0x17, 0x24, 1, 0x08, 0xd6]),
		u16(48),
		Buffer.from([2]),
		u16(0, 2000, 5000),
		Buffer.alloc(40),
	]);
	const none = Buffer.alloc(0);
	const styles = [sheet(0, 0xfff, 'Normal', [], []), sheet(1, 0, 'heading 1', [0x03, 0x24, 1], [0x35, 0x08, 1])];
	const make = (head = {}) =>
		oldDoc(
			'標題 One\r',
			'caf\xe9\tbold\x0bend\ra\x07b\x07\x07last\r',
			[
				[12, none],
				[16, Buffer.from([0x35, 0x08, 1])],
				[30, none],
			],
			[
				[7, 1, none],
				[21, 0, Buffer.from([0x03, 0x24, 2])],
				[23, 0, cell],
				[25, 0, cell],
				[26, 0, row],
				[31, 0, none],
			],
			styles,
			head,
		);
	const x = fromDoc(make());
	const s = body(x);
	assert.ok(
		s.startsWith(
			'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>標題 One</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>café</w:t><w:tab/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:br/><w:t>end</w:t></w:r></w:p><w:tbl>',
		),
		s,
	);
	assert.match(
		s,
		/<w:gridCol w:w="2000"\/><w:gridCol w:w="3000"\/><\/w:tblGrid><w:tr>.*<w:t>a<\/w:t>.*<\/w:tc><w:tc>.*<w:t>b<\/w:t>.*<\/w:tr><\/w:tbl><w:p><w:r><w:t>last<\/w:t><\/w:r><\/w:p>$/,
	);
	assert.match(
		body(x, 'styles'),
		/w:styleId="Heading1"><w:name w:val="heading 1"\/><w:basedOn w:val="Normal"\/>.*?<w:pPr><w:jc w:val="center"\/><\/w:pPr><w:rPr><w:b\/><\/w:rPr>/,
	);
	refused(() => fromDoc(make({ flags: 0x100 })), 'locked');
	refused(() => fromDoc(make({ id: 0xa5dc })), 'oldWord');
	refused(() => fromDoc(make().subarray(0, 700)), 'damaged');
	const circle = make();
	circle.writeUInt32LE(0xffffffff, 72);
	circle.writeUInt32LE(1, 68);
	refused(() => fromDoc(circle), 'damaged');
});
test('old documents: the pitch of a font after its other words, and bookmarks in a footnote', () => {
	const fonts = body(
		fromRtf(
			Buffer.from(
				'{\\rtf1{\\fonttbl{\\f0\\fmodern\\fcharset0\\fprq1 Courier New;}{\\f1\\froman\\fprq2\\fcharset0 Georgia;}}\\f1 a\\par}',
			),
		),
		'fontTable',
	);
	assert.deepEqual(
		[...fonts.matchAll(/w:name="(Courier New|Georgia)".*?<w:pitch w:val="(\w+)"/g)].map(m => `${m[1]} ${m[2]}`),
		['Courier New fixed', 'Georgia variable'],
	);
	const none = Buffer.alloc(0);
	const marks: [string, number, number][] = [
		['all', 0, 8],
		['across', 1, 12],
		['main', 5, 7],
		['whole', 8, 17],
		['word', 10, 13],
	];
	const ends = marks.map(m => m[2]).sort((a, b) => a - b);
	const x = fromDoc(
		oldDoc(
			'See\x02 it\r',
			'\x02 why so\r\r',
			[[18, none]],
			[8, 17, 18].map(end => [end, 0, none]),
			[sheet(0, 0xfff, 'Normal', [], [])],
			{
				footnotes: 10,
				tables: [
					[2, Buffer.concat([u32(3, 8), u16(1)])],
					[3, u32(0, 9, 10)],
					[
						21,
						Buffer.concat([
							u16(0xffff, marks.length, 0),
							...marks.map(([name]) => Buffer.concat([u16(name.length), Buffer.from(name, 'utf16le')])),
						]),
					],
					[22, Buffer.concat([u32(...marks.map(m => m[1]), 19), ...marks.map(m => u16(ends.indexOf(m[2]), 0))])],
					[23, u32(...ends, 19)],
				],
			},
		),
	);
	/** The letters, with the names of the bookmarks around what they hold. */
	const marked = (xml: string) => {
		const names = new Map([...xml.matchAll(/<w:bookmarkStart w:id="(\d+)" w:name="(\w+)"/g)].map(m => [m[1], m[2]]));
		return xml
			.replace(/<w:bookmarkStart [^>]*w:name="(\w+)"\/>/g, '[$1:')
			.replace(/<w:bookmarkEnd w:id="(\d+)"\/>/g, (_, id) => `:${names.get(id)}]`)
			.replace(/<w:footnoteRef(erence)?[ /][^>]*>/g, '*')
			.replace(/<[^>]+>/g, '');
	};
	assert.equal(marked(body(x)), '[all:See* [main:it:all]:main]');
	assert.equal(marked(/<w:footnote w:id="1".*?<\/w:footnote>/s.exec(body(x, 'footnotes'))![0]), '[whole:* [word:why:word] so:whole]');
});
test('rich text: code pages, letters past them, tables, lists, links and notes', () => {
	const rtf = (s: string) =>
		fromRtf(
			Buffer.from(
				`{\\rtf1\\ansi\\ansicpg950\\deff0{\\fonttbl{\\f0\\fcharset136 PMingLiU;}{\\f1\\fcharset128 MS Mincho;}{\\f2\\fcharset0 Arial;}}{\\colortbl;\\red255\\green0\\blue0;}${s}}`,
				'latin1',
			),
		);
	const text = (s: string) => [...body(rtf(s)).matchAll(/<w:t(?: [^>]*)?>([^<]*)/g)].map(m => m[1]).join('');
	assert.equal(
		text("\\'a4\\'a4\\'a4\\'e5 \\'b3\\\\ \\f1\\'93\\'fa\\f0 {\\uc2\\u20013\\'a4\\'a4\\u8364 xx}\\u-10179?\\u-8704?\\~\\emdash"),
		'中文 許 日中€\ud83d\ude00\u00a0—',
	);
	assert.equal(
		body(rtf('\\pard\\qc\\sb120 a{\\b\\cf1\\fs28 b}\\par\\pard c\\tab d\\par')),
		'<w:p><w:pPr><w:spacing w:before="120" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:r><w:t>a</w:t></w:r><w:r><w:rPr><w:b/><w:color w:val="FF0000"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr><w:t>b</w:t></w:r></w:p><w:p><w:r><w:t>c</w:t><w:tab/><w:t>d</w:t></w:r></w:p>',
	);
	const table = body(
		rtf(
			'\\trowd\\trleft0\\clmgf\\cellx1000\\clmrg\\cellx2000\\cellx4000\\pard\\intbl a\\cell\\cell b\\cell\\row\\trowd\\cellx1000\\cellx2000\\cellx4000 1\\cell 2\\cell 3\\cell\\row\\pard c\\par',
		),
	);
	assert.match(
		table,
		/<w:tcW w:w="2000" w:type="dxa"\/><w:gridSpan w:val="2"\/>.*<w:t>a<.*<w:tcW w:w="2000" w:type="dxa"\/><\/w:tcPr>.*<w:t>b<.*<w:tr><w:tc><w:tcPr><w:tcW w:w="1000".*<\/w:tbl><w:p>.*<w:t>c</,
	);
	const x = rtf(
		"{\\*\\listtable{\\list{\\listlevel\\levelnfc0\\levelstartat3{\\leveltext\\'02\\'00.;}{\\levelnumbers\\'01;}\\li720\\fi-360}\\listid7}}{\\*\\listoverridetable{\\listoverride\\listid7\\ls1}}\\pard\\ls1\\ilvl0 one\\chftn{\\footnote\\chftn  why}\\par{\\field{\\*\\fldinst HYPERLINK \"http://a.b/\"}{\\fldrslt here}}\\par",
	);
	assert.match(
		body(x),
		/<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="1"\/><\/w:numPr>.*<w:footnoteReference w:id="1"\/>.*<w:hyperlink r:id="rId\d+" w:history="1"><w:r><w:t>here<\/w:t><\/w:r><\/w:hyperlink>/,
	);
	assert.match(body(x, 'numbering'), /<w:start w:val="3"\/><w:numFmt w:val="decimal"\/><w:lvlText w:val="%1\."\/>/);
	assert.match(body(x, 'footnotes'), /<w:footnoteRef\/>.*why/);
	assert.equal(text(`up${'{'.repeat(1e5)}deep${'}'.repeat(1e5)} down`), 'up down');
	refused(() => fromRtf(Buffer.from('plain text')), 'damaged');
	refused(() => rtf('{\\header x}\\sect '.repeat(11000)), 'tooLarge');
});
test('OpenDocument text: styles, lists, tables, pages and notes; a locked and a damaged file', () => {
	const NS =
		['office', 'style', 'text', 'table', 'draw', 'xlink'].map(n => `xmlns:${n}="${n}"`).join(' ') + ' xmlns:fo="fo" xmlns:svg="svg"';
	const odt = (text: string) =>
		Buffer.from(
			`<?xml version="1.0"?><office:document ${NS}><office:styles><style:style style:name="Standard" style:family="paragraph"/><style:style style:name="Heading_20_1" style:display-name="Heading 1" style:family="paragraph" style:parent-style-name="Standard" style:default-outline-level="1"><style:text-properties fo:font-weight="bold"/></style:style></office:styles><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Heading_20_1"><style:paragraph-properties fo:text-align="center" fo:margin-left="1in"/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:color="#ff0000" fo:font-size="14pt"/></style:style><text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="a" style:num-suffix=")"><style:list-level-properties text:space-before="0.25in" text:min-label-width="0.25in"/></text:list-level-style-number></text:list-style><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="10in" fo:page-height="5in" fo:margin="1in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"><style:header><text:p>top <text:page-number>1</text:page-number></text:p></style:header></style:master-page></office:master-styles><office:body><office:text>${text}</office:text></office:body></office:document>`,
		);
	const x = fromOdt(
		odt(
			'<text:tracked-changes><text:changed-region><text:p>gone</text:p></text:changed-region></text:tracked-changes><text:p text:style-name="P1">  a \n b<text:s text:c="2"/><text:span text:style-name="T1">中</text:span></text:p><text:list text:style-name="L1"><text:list-item><text:p>one</text:p></text:list-item></text:list><text:list text:style-name="L1"><text:list-item><text:p>again<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>why</text:p></text:note-body></text:note></text:p></text:list-item></text:list><table:table><table:table-column table:number-columns-repeated="2"/><table:table-row><table:table-cell table:number-rows-spanned="2"><text:p>tall</text:p></table:table-cell><table:table-cell/></table:table-row><table:table-row><table:covered-table-cell/><table:table-cell><text:p>low</text:p></table:table-cell></table:table-row></table:table>',
		),
	);
	const s = body(x);
	assert.ok(
		s.startsWith(
			'<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:ind w:left="1440"/><w:jc w:val="center"/></w:pPr><w:r><w:t>a b</w:t><w:t xml:space="preserve">  </w:t></w:r><w:r><w:rPr><w:color w:val="FF0000"/><w:sz w:val="28"/></w:rPr><w:t>中</w:t></w:r></w:p>',
		),
		s,
	);
	assert.ok(!s.includes('gone'));
	assert.deepEqual(
		[...s.matchAll(/<w:numId w:val="(\d+)"/g)].map(m => m[1]),
		['1', '2'],
	);
	assert.match(
		body(x, 'numbering'),
		/<w:numFmt w:val="lowerLetter"\/><w:lvlText w:val="%1\)"\/><w:lvlJc w:val="left"\/><w:pPr><w:ind w:left="720" w:hanging="360"\/>.*<w:num w:numId="2"[^>]*><w:abstractNumId w:val="\d+"\/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"\/>/s,
	);
	assert.match(s, /<w:vMerge w:val="restart"\/>.*tall.*<w:vMerge\/>.*low/);
	assert.match(body(x, 'footnotes'), /why/);
	const p = new Package(x);
	assert.match(p.text('word/header1.xml'), /top .*PAGE/);
	assert.match(p.text('word/document.xml'), /<w:pgSz w:w="14400" w:h="7200" w:orient="landscape"\/><w:pgMar w:top="1440"/);
	const picture = (size: string) =>
		body(
			fromOdt(
				odt(
					`<text:p><draw:frame ${size}><draw:image><office:binary-data>${PNG}</office:binary-data></draw:image></draw:frame></text:p>`,
				),
			),
		);
	assert.match(picture(''), /<wp:extent cx="95250" cy="47625"\/>/);
	assert.match(picture('svg:width="2in"'), /<wp:extent cx="1828800" cy="914400"\/>/);
	const zip = Package.empty();
	zip.set('content.xml', odt('<text:p>plain</text:p>'));
	zip.set('styles.xml', '<broken');
	assert.match(body(fromOdt(zip.build())), /<w:t>plain</);
	zip.set('META-INF/manifest.xml', '<m:manifest><m:file-entry><m:encryption-data/></m:file-entry></m:manifest>');
	refused(() => fromOdt(zip.build()), 'locked');
	refused(() => fromOdt(odt('<text:p>')), 'damaged');
});
test('web pages that call themselves documents: text, lists, tables and pictures, alone and with their files', () => {
	const page = (src: string) =>
		Buffer.from(`<!DOCTYPE html><html><head><title>T &amp; U</title><style><!-- @page S1 {size:841.9pt 595.3pt; margin:72pt 36pt} p.MsoNormal {margin:0cm; font-size:10.5pt; font-family:"Calibri"} .r {color:#C00000} --></style></head><body><h1 align=center>標題</h1><p class=MsoNormal>a <b>b</b>
 <span class=r>c</span>&nbsp;&copy;<a href="https://example.com/?a=1&amp;b=2">go</a><br></p><ol start=3><li><p class=MsoNormal>x</p><li>y<ul><li>z</ul></ol><table border=1 width=200><tr><th rowspan=2>h<td colspan=2 bgcolor=#fff2cc>i<tr><td>j<td>k</table><img src="${src}" width=20 height=10><img src="https://example.com/far.png"><p style="display:none">no</p><script>no()</script>end`);
	const html = page(`data:image/png;base64,${PNG}`);
	const x = fromWeb(html);
	const s = body(x);
	const p = new Package(x);
	const said = (t: string) => t.replace(/<\/w:p>/g, '|').replace(/<[^>]+>/g, '');
	assert.ok(isWeb(html) && !isWeb(Buffer.from('plain')) && !isWeb(Buffer.from('{\\rtf1 }')));
	assert.equal(said(s), '標題|a b c\u00a0\u00a9go|x|y|z|h|i|j|k|[far.png]end|');
	assert.match(
		s,
		/^<w:p><w:pPr><w:pStyle w:val="Heading1"\/><w:spacing [^>]*\/><w:jc w:val="center"\/><\/w:pPr><w:r><w:t>標題<\/w:t><\/w:r><\/w:p>/,
	);
	assert.match(
		s,
		/<w:r><w:rPr><w:b\/><\/w:rPr><w:t>b<\/w:t><\/w:r><w:r><w:t xml:space="preserve"> <\/w:t><\/w:r><w:r><w:rPr><w:color w:val="C00000"\/><\/w:rPr><w:t>c<\/w:t>/,
	);
	assert.match(p.text('word/_rels/document.xml.rels'), /Target="https:\/\/example\.com\/\?a=1&amp;b=2" TargetMode="External"/);
	assert.deepEqual(
		[...s.matchAll(/<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d)"/g)].map(m => m[1] + m[2]),
		['01', '01', '12'],
	);
	assert.match(body(x, 'numbering'), /<w:startOverride w:val="3"\/>/);
	assert.match(s, /<w:vMerge w:val="restart"\/>.*<w:gridSpan w:val="2"\/>.*w:fill="FFF2CC".*<w:vMerge\/>/);
	assert.match(s, /<wp:extent cx="190500" cy="95250"\/>/);
	assert.match(p.text('word/document.xml'), /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/><w:pgMar w:top="1440" w:right="720"/);
	const mail = Buffer.from(
		`MIME-Version: 1.0\r\nContent-Type: multipart/related;\r\n boundary="=_x"\r\n\r\nnothing\r\n--=_x\r\nContent-Location: file:///C:/a.htm\r\nContent-Transfer-Encoding: quoted-printable\r\nContent-Type: text/html; charset="utf-8"\r\n\r\n${page(
			'a.files/i.png',
		)
			.toString('latin1')
			.replace(/[=\x80-\xff]/g, c => `=${c.charCodeAt(0).toString(16).toUpperCase()}`)
			.replace(
				/<table/,
				'=\r\n<table',
			)}\r\n--=_x\r\nContent-Location: file:///C:/a.files/i.png\r\nContent-Transfer-Encoding: base64\r\nContent-Type: image/png\r\n\r\n${PNG}\r\n--=_x--\r\n`,
	);
	assert.ok(isWeb(mail));
	assert.equal(body(fromWeb(mail)), s);
});
test('an OpenDocument sheet that ends too early is refused, and never read again from its start', () => {
	const row = '<table:table-row><table:table-cell office:value-type="float" office:value="7"/></table:table-row>';
	const ods = (inside: string) => {
		const zip = Package.empty();
		zip.set(
			'content.xml',
			`<office:document-content><office:body><office:spreadsheet><table:table table:name="A">${inside}</table:table></office:spreadsheet></office:body></office:document-content>`,
		);
		return zip.build();
	};
	assert.match(new Package(fromOds(ods(row))).text('xl/worksheets/sheet1.xml'), /<c r="A1"><v>7<\/v><\/c>/);
	for (const inside of [
		`<office:forms>${row}`,
		'<table:table-row><table:table-cell/>',
		`${row}<calcext:conditional-formats>`,
		`${row}<table:shapes>`,
		`${row}</table:table><table:table table:name="B"`,
	]) {
		refused(() => fromOds(ods(inside)), 'damaged');
	}
});
