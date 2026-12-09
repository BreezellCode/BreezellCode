// The longest line read, held to for every line: one that ends in the chunk it began in, one ended by a later chunk,
// and one too long before its end, each passed over up to its end, with no more than the longest kept of it meanwhile.
// Then the same for what an agent writes a JSON object a line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-core-lines-'));
await esbuild.build({ entryPoints: [join(root, 'src/core/lines.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'lines.cjs'), logLevel: 'silent' });
const lines = require(join(out, 'lines.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

/** A splitter at most 10 bytes a line, and the lines it handed on. */
function splitter() {
	const split = new lines.LineSplitter(10);
	const got = [];
	const push = text => split.push(Buffer.from(text, 'utf8'), line => got.push(line.toString('utf8')));
	/** What it holds of a line under way, at most the longest. */
	const held = () => split.pieces.reduce((n, piece) => n + piece.length, 0);
	return { got, push, held };
}

test('a whole line longer than the longest is passed over, in one chunk or ended by a later one; one as long as the longest is read', () => {
	const one = splitter();
	one.push('12345678901\nok\n');
	assert.deepEqual(one.got, ['ok'], 'eleven bytes and their newline in one chunk: passed over');
	const split = splitter();
	split.push('1234567890');
	assert.equal(split.held(), 10, 'ten bytes so far: held, as long as the longest');
	split.push('1');
	assert.equal(split.held(), 0, 'eleven: nothing more is held of it');
	split.push('\nok\n');
	assert.deepEqual(split.got, ['ok'], 'ten, one and its newline in three chunks: passed over');
	const ended = splitter();
	ended.push('1234567890');
	ended.push('1\nok\n');
	assert.deepEqual(ended.got, ['ok'], 'ten, then one with its newline: passed over');
	const exact = splitter();
	exact.push('1234567890\n12345');
	exact.push('67890\n');
	assert.deepEqual(exact.got, ['1234567890', '1234567890'], 'ten bytes, in one chunk or two: read');
});

test('a line far too long costs no more than the longest while it is passed over, and the lines after it are read', () => {
	const split = splitter();
	for (let i = 0; i < 100; i++) {
		split.push('x'.repeat(7));
		assert.ok(split.held() <= 10, `held ${split.held()} bytes`);
	}
	split.push('xx\nnext\n');
	assert.deepEqual(split.got, ['next']);
});

/** Writes `chunks` to a stream read by onJsonLines (at most `max` characters a line); what it handed on. */
async function read(chunks, max) {
	const stream = new PassThrough();
	const got = [];
	lines.onJsonLines(stream, message => got.push(message), max);
	for (const chunk of chunks) {
		stream.write(chunk);
		await new Promise(resolve => setImmediate(resolve));
	}
	stream.end();
	await new Promise(resolve => stream.on('end', resolve).resume());
	return got;
}

test('a JSON line longer than the longest is passed over up to its end, however it is cut; the next is read', async () => {
	const long = JSON.stringify({ big: 'x'.repeat(40) });
	const text = `${long}\n{"a":1}\n`;
	assert.deepEqual(await read([text], 20), [{ a: 1 }], 'in one chunk');
	assert.deepEqual(await read([long.slice(0, 15), long.slice(15), '\n{"a":1}\n'], 20), [{ a: 1 }], 'ended by a later chunk');
	assert.deepEqual(await read([...text].map(c => c), 20), [{ a: 1 }], 'a character at a time');
	assert.deepEqual(await read([text]), [{ big: 'x'.repeat(40) }, { a: 1 }], 'with no longest given, both are read');
});
