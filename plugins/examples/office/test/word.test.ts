import { Problem } from '../src/core/problem';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Node } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { Package } from '../src/core/zip';
import { DocxFile } from '../src/word/docx';
import { findIn, makeTable, paint, putText, recase, textIn } from '../src/word/edit';
import { divide, setBorders, sortRows } from '../src/word/table';
import {
	addBookmark,
	addCaption,
	addContents,
	addNote,
	bookmarks,
	contentsOf,
	dropBookmark,
	equation,
	pageNumbers,
	pagesOf,
	refreshContents,
} from '../src/word/insert';
import { boxText, boxWith, newBox } from '../src/word/picture';
import { resolved, valueOf } from '../src/word/fields';
import { typedMath, untyped } from '../src/word/math';
import { mathml } from '../src/word/math';
import { Block, Laid, Measures, paginate } from '../src/word/paginate';
import { breakSection, sectionOf, sectionsOf, setSections, setup } from '../src/word/section';
import { Looks } from '../src/word/looks';
import { sheetWith } from '../src/word/styles';
import { changesOf, record, settleChanges } from '../src/word/track';
import { newField } from '../src/word/fields';
import { documentSummary } from '../src/word/deeds';
import { lines as told, plan } from '../src/word/plan';
import { addComment, commentsOf, dropComment, resolveComment, writeComment } from '../src/word/comments';
import { bodyEnd, partsOf } from '../src/word/schema';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const sect = (more = '') => sectionOf(`<w:sectPr>${more}<w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`);
/** Pages with room for ten lines of ten. */
const lay = (blocks: Partial<Block>[], more: Partial<Measures> = {}, sections = [sect()]) =>
	paginate(
		blocks.map(b => ({ section: 0, high: 10, before: 0, after: 0, ...b })),
		sections,
		{ edges: () => ({ top: 0, bottom: 100 }), note: () => 20, rule: 0, cut: () => undefined, ...more },
	);
const lines = (n: number): Partial<Block> => ({ high: n * 10, lines: () => Array.from({ length: n }, (_, i) => ({ end: i * 10 + 10 })) });
const starts = (l: Laid) => l.slices.map(s => [s.page, s.block, s.at]);

test('pages break where Word breaks them', () => {
	assert.deepEqual(starts(lay([lines(8), lines(5)])), [
		[0, 0, 0],
		[1, 1, 2],
	]); // two lines fit
	assert.deepEqual(starts(lay([lines(9), lines(5)])), [
		[0, 0, 0],
		[1, 1, 0],
	]); // one line alone at the foot goes with the rest
	assert.deepEqual(starts(lay([lines(7), lines(4)])), [
		[0, 0, 0],
		[1, 1, 2],
	]); // nor does one stay alone at the top of the next
	assert.deepEqual(starts(lay([lines(8), { stay: true }, { high: 30 }])), [
		[0, 0, 0],
		[1, 1, 0],
	]); // a heading goes with its text
	assert.deepEqual(starts(lay([{}, { newPage: true }, { then: 'page' }, {}])), [
		[0, 0, 0],
		[1, 1, 0],
		[2, 3, 0],
	]);
	const table = lay([{ high: 150, rows: Array.from({ length: 15 }, () => ({ high: 10 })), heads: 1 }]);
	assert.deepEqual(starts(table), [
		[0, 0, 0],
		[1, 0, 10],
	]);
	assert.deepEqual([table.slices[1].heads, table.slices[1].headHigh], [1, 10]);
	const noted = lay([lines(7), { notes: ['1'] }, {}]);
	assert.deepEqual(starts(noted), [
		[0, 0, 0],
		[1, 2, 0],
	]);
	assert.deepEqual(noted.pages[0].notes, ['1']); // the note takes its room at the foot
	assert.deepEqual(
		starts(lay([lines(20)], {}, [sect('<w:cols w:num="2" w:space="720"/>')])).map((x, i) => [...x, i]),
		[
			[0, 0, 0, 0],
			[0, 0, 10, 1],
		],
	); // the second column before the second page
});

test('fields and equations are worked out to be looked at', () => {
	const here = { page: '3', pages: '9', now: new Date(2027, 2, 5, 14, 7), lang: 'en-US' };
	assert.deepEqual(
		[' PAGE ', 'NUMPAGES  \\* MERGEFORMAT', 'DATE \\@ "yyyy/M/d"', 'TIME \\@ "HH:mm"', 'REF x'].map(c => valueOf(c, here)),
		['3', '9', '2027/3/5', '14:07', undefined],
	);
	const m = mathml('<m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>');
	assert.match(m, /<mfrac>[\s\S]*<mi>a<\/mi>[\s\S]*<mn>2<\/mn>[\s\S]*<\/mfrac>/);
});

test('a document with headers and sections keeps what was not edited', () => {
	const p = new Package(Buffer.from(DocxFile.blank()));
	const head = p.relate('word/document.xml', 'header', 'word/header1.xml');
	p.contentType('word/header1.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml');
	p.set(
		'word/header1.xml',
		`<w:hdr ${W}><w:p><w:pPr><w:pStyle w:val="Gone"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:hdr>`,
	);
	const first = `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="${head}"/><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:pPr><w:r><w:t>wide page</w:t></w:r></w:p>`;
	p.set(
		'word/document.xml',
		`<w:document ${W} ${R}><w:body>${first}<w:p><w:r><w:t xml:space="preserve">one word</w:t></w:r></w:p><w:sectPr><w:cols w:num="2"/></w:sectPr></w:body></w:document>`,
	);
	const src = p.build();
	const f = new DocxFile(src);
	const tr = new Transform(f.doc);
	const [hit] = findIn(f.doc, 'word', true, 5);
	putText(tr, hit.from, hit.to, 'thing');
	const was = new Package(src);
	const now = new Package(Buffer.from(f.save(tr.doc, {})));
	assert.deepEqual([...now.names].sort(), [...was.names].sort());
	for (const n of was.names) {
		assert.equal(now.text(n), n === 'word/document.xml' ? was.text(n).replace('one word', 'one thing') : was.text(n), n);
	}
	let shown = '';
	f.doc.descendants(n => {
		if (n.type.name === 'part' && n.attrs.kind === 'header') {
			shown = resolved(n, c => valueOf(c, { page: '7', now: new Date(), lang: 'en' })).textContent;
		}
		return true;
	});
	assert.equal(shown, 'Page 7');
});

/** A new document with these paragraphs, an edit of it, and what is there after it was saved and read again. */
function edited(texts: string[], edit: (tr: Transform, looks: Looks) => void): { file: DocxFile; pack: Package; xml: string } {
	const f = new DocxFile(Buffer.from(DocxFile.blank()));
	const tr = new Transform(f.doc);
	const { para } = tr.doc.type.schema.nodes;
	tr.replaceWith(
		0,
		bodyEnd(tr.doc),
		texts.map(x => para.create(null, x ? [tr.doc.type.schema.text(x)] : [])),
	);
	edit(tr, new Looks(sheetWith(f.sheet, tr.doc)));
	const bytes = Buffer.from(f.save(tr.doc, {}));
	const pack = new Package(bytes);
	return { file: new DocxFile(bytes), pack, xml: pack.text('word/document.xml') };
}
test('sections, paper and page numbers', () => {
	const { file, xml, pack } = edited(['one two', 'three'], (tr, looks) => {
		assert.ok(breakSection(tr, 4, 'nextPage'));
		setSections(
			tr,
			i => i === 1,
			x => setup(x, { w: 792, h: 612, cols: 2, left: 36, start: 5, format: 'lowerRoman' }),
		);
		pageNumbers(tr, looks, 0, 'bottom.right', true, 'decimal', 'office1');
		pageNumbers(tr, looks, 0, 'bottom.center', true, 'decimal', 'office2');
	});
	const [a, b] = sectionsOf(file.doc);
	assert.deepEqual(
		[a.at.cols.length, b.at.cols.length, b.at.paper.w, b.at.paper.left, b.at.start, b.at.format, b.at.type],
		[1, 2, 792, 36, 5, 'lowerRoman', 'nextPage'],
	);
	assert.ok(a.at.paper.w < a.at.paper.h);
	assert.match(xml, /<w:pgSz[^>]*w:orient="landscape"/);
	const foot = partsOf(file.doc).filter(p => p.kind === 'footer');
	assert.equal(foot.length, 1);
	assert.equal(foot[0].id, a.at.feet.default);
	const name = pack.names.find(n => /footer/.test(n))!;
	assert.equal(pack.text(name).match(/ PAGE /g)?.length, 1);
	assert.match(pack.text(name), /w:jc w:val="center"/);
});
test('cells are divided, sorted and get lines; letters change their case and take the look of others', () => {
	const { file, xml } = edited(['hello world. next ONE', 'x'], (tr, looks) => {
		const { schema } = tr.doc.type;
		const page = sectionsOf(tr.doc)[0].at.paper;
		recase(tr, 1, 22, 'sentence', 'en');
		assert.equal(tr.doc.firstChild!.textContent, 'Hello world. Next one');
		paint(tr, 1, 6, '<w:b/><w:lang w:val="en"/>', '<w:jc w:val="center"/>');
		const at = tr.doc.firstChild!.nodeSize;
		tr.insert(
			at,
			makeTable(schema, looks, page, 3, 2, (r, c) => [schema.text(c ? String([10, 9, 100][r]) : 'cba'[r])]),
		);
		assert.ok(sortRows(tr, at, 1, false, 'en'));
		assert.deepEqual(tr.doc.nodeAt(at)!.textContent, 'b9c10a100');
		setBorders(tr, at, { left: 0, right: 1, top: 0, bottom: 1 }, 'outside', { style: 'double', width: 1.5, color: '#ff0000' });
		divide(tr, at, { left: 0, right: 1, top: 1, bottom: 2 }, 3, 2);
		tr.doc.check();
	});
	assert.match(xml, /<w:jc w:val="center"\/><\/w:pPr><w:r><w:rPr><w:b\/><\/w:rPr><w:t[^>]*>Hello</);
	assert.match(xml, /<w:top w:val="double" w:sz="12" w:space="0" w:color="FF0000"\/>/);
	let rows: string[] = [];
	file.doc.descendants(n => {
		if (n.type.name === 'table') {
			rows = n.content.content.map(r =>
				r.content.content.map(c => `${c.textContent}:${c.attrs.colspan}x${c.attrs.rowspan}`).join(' '),
			);
		}
		return true;
	});
	assert.deepEqual(rows, ['b:3x1 9:1x1', 'c:1x1 :1x1 :1x1 10:1x2', ':1x1 :1x1 :1x1', 'a:3x1 100:1x1']);
});
test('notes, contents, captions, places, text boxes and equations', () => {
	const heads = (tr: Transform) => {
		tr.setNodeAttribute(0, 'ppr', '<w:pStyle w:val="Heading1"/>');
		tr.setNodeAttribute(tr.doc.firstChild!.nodeSize, 'ppr', '<w:pStyle w:val="Heading2"/>');
	};
	const code = 'TOC \\o "1-3" \\h \\z \\u';
	const { file, pack, xml } = edited(['One', 'Two', 'text'], (tr, looks) => {
		heads(tr);
		const { schema } = tr.doc.type;
		const at = tr.doc.child(0).nodeSize + tr.doc.child(1).nodeSize;
		addBookmark(tr, at + 1, at + 5, 'here');
		addNote(tr, at + 2, 'footnote', looks, 'a note\nin two');
		addNote(tr, at + 2, 'endnote', looks);
		addCaption(tr, at, looks, 'Figure', 'later', false);
		addCaption(tr, 0, looks, 'Figure', 'first', true);
		assert.ok(addContents(tr, 0, looks, code, 'Contents', 400));
		assert.ok(contentsOf(tr.doc)[0].stale);
		assert.ok(pagesOf(tr, 0, pos => (tr.doc.resolve(pos).parent.textContent === 'One' ? '3' : '12')));
		assert.ok(!contentsOf(tr.doc)[0].stale);
		const box = boxWith(newBox(200, 80, '<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>'), 'a\nb');
		assert.equal(boxText(box), 'a\nb');
		tr.insert(tr.doc.content.size - tr.doc.lastChild!.nodeSize - 1, [
			equation(schema, '(a+b)/2'),
			schema.nodes.bit.create({ kind: 'shape', xml: box }),
		]);
		tr.doc.check();
	});
	assert.equal(textIn(file.doc), 'Contents\nOne\t3\nTwo\t12\n\nFigure 1 first\nOne\nTwo\nFigure 2 later\ntexta+b2a\nb');
	assert.match(
		pack.text('word/footnotes.xml'),
		/<w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="FootnoteText"\/><\/w:pPr><w:r><w:rPr><w:vertAlign w:val="superscript"\/><\/w:rPr><w:footnoteRef\/>/,
	);
	assert.match(xml, /<m:f><m:num><m:r>/);
	assert.doesNotMatch(xml, /docPr id="0"/);
	assert.match(xml, /<w:hyperlink w:anchor="_Toc\d+"/);
	const tr = new Transform(file.doc);
	const had = bookmarks(tr.doc)[0];
	assert.equal(had.name, 'here');
	dropBookmark(tr, had);
	assert.equal(bookmarks(tr.doc).length, 0);
	tr.setNodeAttribute(
		tr.doc.content.size - tr.doc.lastChild!.nodeSize - tr.doc.child(tr.doc.childCount - 2).nodeSize,
		'ppr',
		'<w:pStyle w:val="Heading1"/>',
	);
	assert.ok(refreshContents(tr, new Looks(file.sheet), 0, 400));
	assert.match(textIn(tr.doc), /^Contents\nOne\t3\nTwo\t12\ntexta\+b2\t\n/);
});
test('recorded changes: accepted they are the edit, rejected they never were', () => {
	let seed = 7;
	const any = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const by = { name: 'A & B', at: '2026-01-02T03:04:05Z' };
	const texts = ['one two', 'three', '', 'four five six', 'seven'];
	const bare = edited(texts, () => {}).file.doc;
	const { schema } = bare.type;
	const { table, row, cell, para } = schema.nodes;
	const one = (t: string) => cell.create(null, para.create(null, schema.text(t)));
	const withTable = edited(texts, tr => {
		tr.insert(
			tr.doc.child(0).nodeSize,
			table.create(null, [row.create(null, [one('a b'), one('c')]), row.create(null, [one('d'), one('e')])]),
		);
	}).file.doc;
	const say = (d: Node) => textIn(d);
	const edit = (tr: Transform) => {
		for (let n = 0, many = 1 + any(3); n < many; n++) {
			const end = bodyEnd(tr.doc);
			const spot = () => {
				for (;;) {
					const p = any(end);
					if (tr.doc.resolve(p).parent.isTextblock) {
						return p;
					}
				}
			};
			const a = spot();
			const b = spot();
			const [x, y] = a < b ? [a, b] : [b, a];
			const how = any(5);
			if (how === 0) {
				tr.insert(x, schema.text('N' + n));
			} else if (how === 1) {
				tr.delete(x, y);
			} else if (how === 2) {
				tr.split(x);
			} else if (how === 3) {
				const at = tr.doc.resolve(x).before();
				if (tr.doc.resolve(at).nodeBefore?.type.name === 'para') {
					tr.join(at);
				}
			} else {
				tr.replaceWith(x, Math.min(y, tr.doc.resolve(x).end()), schema.text('R'));
			}
		}
	};
	const all = (d: Node, yes: boolean) => {
		const tr = new Transform(d);
		settleChanges(tr, yes);
		tr.doc.check();
		assert.equal(changesOf(tr.doc).length, 0);
		return say(tr.doc);
	};
	for (let round = 0; round < 400; round++) {
		/* the last paragraph of a table's cell is never joined with what is after it, so a line more can be left there */ const start =
			round % 2 ? withTable : bare;
		const but = (t: string) => (round % 2 ? t.replace(/\n/g, '') : t);
		let now = start;
		for (let turn = 0; turn < 6; turn++) {
			const tr = new Transform(now);
			const out = new Transform(now);
			edit(tr);
			const at = record(tr, out, { ...by, name: 'ABA'[turn % 3] });
			out.doc.check();
			for (const p of [0, 3, bodyEnd(tr.doc)]) {
				out.doc.resolve(at.map(p, -1));
			}
			if (!turn) {
				assert.equal(but(all(out.doc, true)), but(say(tr.doc)), `accepted ${round}`);
			}
			assert.equal(all(out.doc, false), say(start), `rejected ${round} ${turn}`);
			now = out.doc;
		}
		const each = new Transform(now);
		for (let c = changesOf(now)[0], n = 0; c && n < 99; c = changesOf(each.doc)[0], n++) {
			settleChanges(each, true, c);
		}
		assert.equal(but(say(each.doc)), but(all(now, true)), `one by one ${round}`);
	}
	const { file: made, xml } = edited(['one two', 'three'], tr => {
		const own = new Transform(tr.doc);
		own.delete(2, 11);
		own.insert(2, schema.text('X'));
		record(own, tr, by);
	});
	assert.match(
		xml,
		/<w:ins w:id="\d+" w:author="A &amp; B" w:date="2026-01-02T03:04:05Z"><w:r><w:t xml:space="preserve">X<\/w:t><\/w:r><\/w:ins><w:del [^>]*><w:r><w:delText/,
	);
	assert.match(xml, /<w:pPr><w:rPr><w:del w:id/);
	const field = edited(['one'], tr => {
		const own = new Transform(tr.doc).insert(2, newField(tr.doc.type.schema, 'PAGE', '7'));
		const cut = new Transform(own.doc).delete(2, own.doc.resolve(2).end() - 2);
		tr.insert(2, newField(tr.doc.type.schema, 'PAGE', '7'));
		record(cut, tr, by);
	}).xml;
	assert.match(field, /<w:delInstrText[^>]*>[^<]*PAGE[^<]*<\/w:delInstrText>/);
	assert.doesNotMatch(field, /<w:instrText/);
	assert.deepEqual(
		changesOf(made.doc).map(c => [c.kind, c.by, c.text]),
		[
			['ins', 'A & B', 'X'],
			['del', 'A & B', 'ne two\nt'],
		],
	);
});
test('comments are written, answered, settled and taken away', () => {
	const { file, pack } = edited(['one two', 'three'], tr => {
		const by = { by: 'Me', initials: 'M', at: '2026-01-02T03:04:05Z' };
		const a = addComment(tr, 2, 12, by, 'first\nline');
		addComment(tr, 0, 0, { ...by, up: a }, 'answer');
		addComment(tr, 1, 3, by, 'other');
		resolveComment(tr, a, true);
		writeComment(tr, a, 'new');
	});
	const list = commentsOf(file.doc);
	assert.deepEqual(
		list.map(c => [c.text, !!c.done, c.answers.map(a => a.text)]),
		[
			['other', false, []],
			['new', true, ['answer']],
		],
	);
	assert.ok(pack.has('word/commentsExtended.xml'));
	const tr = new Transform(file.doc);
	dropComment(tr, list[1].id);
	assert.deepEqual(
		commentsOf(tr.doc).map(c => c.text),
		['other'],
	);
	assert.equal(partsOf(tr.doc).length, 1);
	assert.equal(textIn(tr.doc), 'one two\nthree');
});
test('what the agent can do to a document, and what it reads of it', () => {
	const PNG = Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAYAAAB8ZH1oAAAAEklEQVR42mNk+M9QzwAEjDAGACCDAv8cI7IoAAAAAElFTkSuQmCC',
		'base64',
	);
	const by = { name: 'Breezell', at: '2026-01-02T03:04:05Z' };
	const does = (file: DocxFile, track: boolean, ...edits: object[]) => {
		const looks = new Looks(sheetWith(file.sheet, file.doc));
		const { tr, media } = plan(file.doc, looks, file.paper, { edits }, by, track);
		const next = new DocxFile(Buffer.from(file.save(tr.doc, media)));
		return {
			next,
			look: new Looks(next.sheet),
			all: told(next.doc, new Looks(next.sheet), 1, 99, 99999),
			more: documentSummary(next.doc, new Looks(next.sheet), next.facts.track),
		};
	};
	const a = does(new DocxFile(Buffer.from(DocxFile.blank())), false, {
		action: 'insert',
		markdown: '# One\n\nalpha beta gamma\n\n| n | v |\n|---|---|\n| b | 2 |\n| a | 10 |\n\n# Two\n\nlast [there](#spot)',
	});
	const b = does(
		a.next,
		false,
		{ action: 'page_setup', paper: 'A5', landscape: true, margins: [40, 50, 60, 70], columns: 2 },
		{ action: 'header', text: 'Top **bold**', align: 'right' },
		{ action: 'footer', text: 'Page {page} of {pages}' },
		{ action: 'footer', pages: 'first', text: 'First' },
		{ action: 'footnote', find: 'beta', text: 'a note' },
		{ action: 'endnote', paragraph: 10, text: 'an end' },
		{ action: 'comment', find: 'gamma', text: 'why?' },
		{ action: 'bookmark', name: 'spot', paragraph: 1 },
		{ action: 'sort_table', table: 1, column: 1, header_row: true },
		{ action: 'format_table', table: 1, row: 2, fill: '#ffeecc', borders: 'outside', color: '#ff0000', widths: [100, 50] },
		{ action: 'caption', table: 1, text: 'numbers' },
		{ action: 'add_picture', after: 2, bytes: new Uint8Array(PNG), width: 100, alt: 'dots', wrap: 'square', align: 'left' },
		{ action: 'text_box', paragraph: 9, text: 'in a box' },
		{ action: 'equation', after: 10, text: 'a/b' },
		{ action: 'contents', before: 1, title: 'Contents' },
		{ action: 'break', before: 9, kind: 'section' },
		{ action: 'break', before: 10 },
	);
	assert.match(
		b.more,
		/^Section 1, to paragraph \d+: A5 landscape, margins 40 50 60 70, 2 columns; header: Top bold; footer: Page \{page\} of \{pages\}; footer \(first\): First\nSection 2, to paragraph \d+: A5 landscape/,
	);
	assert.match(b.more, /Comments[^\n]*\n0\t¶\d+\tBreezell\t"gamma": why\?/);
	assert.match(b.more, /Tables of contents: paragraphs 2-4/);
	assert.match(b.more, /Bookmarks: spot \(¶5\)/);
	for (const x of [
		/alpha beta\[footnote: a note\] gamma/,
		/\[picture 1: dots\]/,
		/\[Caption\]\tTable 1 numbers/i,
		/\(table 1 r2 c1\)\ta\n/,
		/\[picture 2, a box: in a box\]Two/,
		/\[page break\]last there\[endnote: an end\]/,
		/\[equation: a\/b]/,
	]) {
		assert.match(b.all, x);
	}
	const c = does(
		b.next,
		false,
		{ action: 'comment', comment: 0, text: 'because' },
		{ action: 'resolve_comment', comment: 0 },
		{ action: 'format_picture', picture: 1, height: 200, wrap: 'line' },
		{ action: 'format_picture', picture: 2, text: 'other' },
		{ action: 'merge_cells', table: 1, row: 3, to_row: 3 },
		{ action: 'track_changes' },
		{ action: 'replace_text', find: 'alpha', with: 'omega' },
		{ action: 'delete', paragraph: Number(/(\d+)\t\[equation/.exec(b.all)![1]) },
	);
	assert.match(c.more, /resolved\t"gamma": why\?\n  1\tanswer\tBreezell: because/);
	assert.match(c.more, /1\t¶\d+\tBreezell inserted: omega\n2\t¶\d+\tBreezell deleted: alpha\n3\t/);
	assert.match(c.all, /omega beta/);
	assert.match(c.all, /a box: other\]/);
	assert.match(c.all, /r3 c1\)[^\n]*\n[^\n]*r3 c1\)/);
	const d = does(
		c.next,
		true,
		{ action: 'reject', change: 2 },
		{ action: 'accept', change: 1 },
		{ action: 'split_cell', table: 1, row: 3, column: 1 },
		{ action: 'delete_comment', comment: 0 },
		{ action: 'refresh' },
		{ action: 'track_changes', on: false },
		{ action: 'set_text', paragraph: 5, text: 'Uno' },
	);
	assert.match(d.all, /omegaalpha beta/);
	assert.match(d.all, /r3 c2\)/);
	assert.match(d.all, /\tUno\n/);
	assert.doesNotMatch(d.more, /Comments|being recorded/);
	for (const [e, why] of [
		[{ action: 'comment', text: 'x' }, /which paragraph/],
		[{ action: 'accept', change: 99 }, /change 99/],
		[{ action: 'format_table', table: 1, row: 9 }, /rows and/],
		[{ action: 'page_setup', paper: 'Z9' }, /paper is one of/],
		[{ action: 'break', before: 1, kind: 'section' }, /not first in it/],
		[{ action: 'add_picture', after: 1 }, /file is missing/],
	] as const) {
		assert.throws(
			() => does(d.next, false, e),
			(x: Problem) => why.test(String(x.message) + JSON.stringify(x)),
		);
	}
});

test('a root of any degree is read back as it was written', () => {
	for (const [typed, written] of [
		['sqrt(x)', 'sqrt(x)'],
		['root(x)', 'sqrt(x)'],
		['cbrt(x+1)', 'root3(x+1)'],
		['root3(x+1)', 'root3(x+1)'],
		['root(n+1)(x)', 'root(n+1)(x)'],
	]) {
		assert.equal(untyped(typedMath(typed)), written);
	}
});
