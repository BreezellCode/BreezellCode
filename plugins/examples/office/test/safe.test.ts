import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Uri } from 'vscode';
import { Cfb } from '../src/core/cfb';
import { unescapeXml } from '../src/core/escape';
import { encryptPackage, decryptPackage } from '../src/core/lock';
import { putFile } from '../src/core/put';
import { resolvePart } from '../src/core/zip';
import { Book } from '../src/engine/book';
import { wild } from '../src/engine/values';
import { isThere } from '../src/host/around';
import { OfficeDocument } from '../src/host/document';
import { AgentTools } from '../src/host/tools';

/** What a file may not do to the user, and what saving may not do to a file. */

const bytes = (s: string) => new TextEncoder().encode(s);
async function inFolder(use: (dir: string) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), 'office-'));
	try {
		await use(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

test('a save that fails leaves the file and nothing beside it', () =>
	inFolder(async dir => {
		const file = join(dir, 'a.xlsx');
		const twin = join(dir, 'b.xlsx');
		await writeFile(file, 'old and complete');
		const broken = { length: 3 } as unknown as Uint8Array; // the disk gives up in the middle
		await assert.rejects(putFile(file, broken), { key: 'notWritten' });
		await link(file, twin); // now it can only be written in its place
		await assert.rejects(putFile(file, broken), { key: 'notWritten' });
		assert.equal(await readFile(file, 'utf8'), 'old and complete');
		assert.deepEqual((await readdir(dir)).sort(), ['a.xlsx', 'b.xlsx']);
		await putFile(file, bytes('new'));
		assert.equal(await readFile(twin, 'utf8'), 'new');
	}));

test('a save keeps links and rights, and makes a file that is not there', () =>
	inFolder(async dir => {
		const file = join(dir, 'real.xlsx');
		const name = join(dir, 'link.xlsx');
		await writeFile(file, 'old');
		await chmod(file, 0o640);
		await symlink(file, name);
		await putFile(name, bytes('new'));
		assert.equal(await readlink(name), file);
		assert.equal(await readFile(file, 'utf8'), 'new');
		assert.equal((await stat(file)).mode & 0o777, 0o640);
		await putFile(join(dir, 'fresh.xlsx'), bytes('x'));
		assert.equal(await readFile(join(dir, 'fresh.xlsx'), 'utf8'), 'x');
	}));

test('what somebody else wrote during a save is not lost without a question', () =>
	inFolder(async dir => {
		const file = join(dir, 'a.xlsx');
		await writeFile(file, 'mine');
		const doc = await OfficeDocument.load(Uri.file(file) as never, 'sheet', dir);
		doc.call = async () => {
			await writeFile(file, 'theirs, and longer');
			return bytes('ours') as never;
		};
		await assert.rejects(doc.save(doc.uri), { key: 'changed' });
		assert.equal(await readFile(file, 'utf8'), 'theirs, and longer');
		await doc.save(doc.uri, undefined, true);
		assert.equal(await readFile(file, 'utf8'), 'ours');
		doc.dispose();
	}));

test('a folder that cannot be asked is not "no such file"', () =>
	inFolder(async dir => {
		await writeFile(join(dir, 'a'), '');
		assert.equal(await isThere(Uri.file(join(dir, 'a')) as never), true);
		assert.equal(await isThere(Uri.file(join(dir, 'b')) as never), false);
		await assert.rejects(isThere(Uri.file(join(dir, 'a', 'below a file')) as never));
	}));

test('a changed bit in a file with a password is noticed', () => {
	const file = Buffer.from('the file '.repeat(900));
	const locked = encryptPackage(file, 'pass');
	assert.deepEqual(decryptPackage(new Cfb(locked), 'pass'), file);
	assert.throws(() => decryptPackage(new Cfb(locked), 'other'), { key: 'wrongPassword' });
	const pack = new Cfb(locked).read('EncryptedPackage');
	const at = locked.indexOf(pack.subarray(4000, 4016));
	assert.ok(at > 0);
	locked[at] ^= 1;
	assert.throws(() => decryptPackage(new Cfb(locked), 'pass'), { key: 'damaged' });
});

test('wildcards mean the same as before, and many of them take no time', () => {
	const cases: [string, string, boolean][] = [
		['a*c', 'abbc', true],
		['a*c', 'abcd', false],
		['*b*d*', 'abcde', true],
		['*d*b*', 'abcde', false],
		['a**?', 'a', false],
		['a**?', 'ab', true],
		['*ab*ab', 'xabab', true],
		['*ab*ab', 'xab', false],
		['~*1*2', '*1 2', true],
		['*a?c*', 'xAbC', true],
		['*1*', '11', true],
		['', '', true],
	];
	for (const [pattern, text, fits] of cases) {
		assert.equal(wild(pattern).test(text), fits, `${pattern} ${text}`);
	}
	const from = performance.now();
	assert.equal(wild('*a*a*a*a*a*a*a*b').test('a'.repeat(5000)), false);
	assert.ok(performance.now() - from < 1000);
});

test('a pattern that never ends gives an error, once and for all', () => {
	const book = new Book();
	const from = performance.now();
	const s = book.addSheet('S');
	book.run({
		t: 'set',
		s: s.id,
		cells: [
			{ r: 0, c: 0, v: `${'a'.repeat(60)}!` },
			{ r: 1, c: 0, v: '=REGEXTEST(A1,"^(a+)+$")' },
			{ r: 2, c: 0, v: '=REGEXREPLACE(A1,"^(a+)+$","")' },
			{ r: 3, c: 0, v: '=REGEXTEST("ab12","^[a-z]+[0-9]+$")' },
		],
	});
	assert.equal(String((book.value(s, 1, 0) as { code: string }).code), '#VALUE!');
	assert.equal(String((book.value(s, 2, 0) as { code: string }).code), '#VALUE!');
	assert.equal(book.value(s, 3, 0), true);
	assert.ok(performance.now() - from < 3000);
});

test('names in a file are never those of the program', () => {
	assert.equal(unescapeXml('&constructor; &amp; &toString;'), '&constructor; & &toString;');
	assert.equal(resolvePart('xl/workbook.xml', '%ff.xml'), 'xl/%ff.xml');
});

test("every path of the agent's is asked for before a file is touched", () =>
	inFolder(async dir => {
		const asked: string[] = [];
		const files = {
			file: async (path: string, access: string) => {
				asked.push(`${access} ${path}`);
				if (path.startsWith('/')) {
					throw new Error('access denied');
				}
				return Uri.file(join(dir, path));
			},
		};
		const doc = {
			dirty: false,
			call: async () => {
				assert.fail('used');
			},
		};
		const open = Uri.file(join(dir, 'a.pdf')).toString();
		const tools = new AgentTools({ docs: new Map([[open, doc]]), context: { extensionPath: dir } } as never) as unknown as Record<
			'read' | 'edit' | 'create',
			(input: object, files: object) => Promise<string>
		>;
		await assert.rejects(tools.read({ path: '/etc/a.xlsx' }, files), /access denied/);
		await assert.rejects(tools.create({ path: '/etc/a.xlsx' }, files), /access denied/);
		await assert.rejects(
			tools.edit({ path: 'a.pdf', edits: [{ action: 'insert_pages', file: '/home/me/secret.pdf' }] }, files),
			/access denied/,
		);
		await assert.rejects(
			tools.edit({ path: 'a.pdf', edits: [{ action: 'save_pages', pages: '1', to: '/etc/b.pdf' }] }, files),
			/access denied/,
		);
		assert.deepEqual(asked, [
			'read /etc/a.xlsx',
			'write /etc/a.xlsx',
			'write a.pdf',
			'read /home/me/secret.pdf',
			'write a.pdf',
			'write /etc/b.pdf',
		]);
	}));
