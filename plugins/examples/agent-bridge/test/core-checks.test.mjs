// What windows share of their checks, written by many at once: windows writing together (in this process, and in
// processes of their own as Breezell's windows are) each keep their entry; a lock left by a window that went away is
// taken; one held all the time a write waits does not stop the write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-core-checks-'));
await esbuild.build({ entryPoints: [join(root, 'src/core/checks.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'checks.cjs'), logLevel: 'silent' });
const { CheckCache } = require(join(out, 'checks.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

/** The entries of each window found in `file`, as a window of its own (pid 1) reads them. */
const found = (file, names) => names.map(name => new CheckCache(file, 1).check(name, 60_000)?.check?.name);

test('windows writing at once each keep their entry: none is lost to another\'s write', async () => {
	const names = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'];
	for (let round = 0; round < 10; round++) {
		const file = join(out, `together-${round}.json`);
		const caches = names.map((_, i) => new CheckCache(file, 1000 + i));
		caches.forEach((cache, i) => cache.putCheck(names[i], { check: { name: names[i] } }));
		await Promise.all(caches.map(cache => cache.flushed()));
		assert.deepEqual(found(file, names), names, `round ${round}`);
		assert.equal(existsSync(`${file}.lock`), false, 'the lock goes with the write');
	}
});

test('windows in processes of their own writing at the same moment each keep their entry', async () => {
	const script = join(out, 'writer.cjs');
	writeFileSync(script, [
		`const { CheckCache } = require(${JSON.stringify(join(out, 'checks.cjs'))});`,
		'const [file, name, at] = process.argv.slice(2);',
		'setTimeout(() => {',
		'\tconst cache = new CheckCache(file, process.pid);',
		'\tcache.putCheck(name, { check: { name } });',
		'\tcache.flushed().then(() => process.exit(0));',
		'}, Math.max(0, Number(at) - Date.now()));',
	].join('\n'));
	const names = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'];
	for (let round = 0; round < 3; round++) {
		const file = join(out, `processes-${round}.json`);
		// Each starts its write at the same moment, once all of them are running.
		const at = Date.now() + 1500;
		const codes = await Promise.all(names.map(name => new Promise((resolve, reject) => {
			const child = spawn(process.execPath, [script, file, name, String(at)], { stdio: 'ignore' });
			child.on('error', reject);
			child.on('close', resolve);
		})));
		assert.deepEqual(codes, names.map(() => 0));
		assert.deepEqual(found(file, names), names, `round ${round}`);
		assert.equal(existsSync(`${file}.lock`), false);
	}
});

test('a lock a window left behind is taken; one held all the time a write waits does not stop the write, and is left to its window', async () => {
	const stale = join(out, 'stale.json');
	writeFileSync(`${stale}.lock`, '');
	const long = new Date(Date.now() - 60_000);
	utimesSync(`${stale}.lock`, long, long);
	const cache = new CheckCache(stale, 7);
	cache.putCheck('w', { check: { name: 'w' } });
	await cache.flushed();
	assert.deepEqual(found(stale, ['w']), ['w']);
	assert.equal(existsSync(`${stale}.lock`), false, 'taken, and gone with the write');

	const held = join(out, 'held.json');
	writeFileSync(`${held}.lock`, '');
	const other = new CheckCache(held, 8);
	other.putCheck('w', { check: { name: 'w' } });
	await other.flushed();
	assert.deepEqual(found(held, ['w']), ['w'], 'written all the same');
	assert.equal(existsSync(`${held}.lock`), true, 'another window\'s lock is not removed');
});
