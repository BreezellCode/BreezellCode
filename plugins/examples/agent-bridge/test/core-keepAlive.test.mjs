// A kept program being closed keeps its conversation closing until it is gone: a turn of it meanwhile waits for that
// instead of starting a second program beside it (its idle time up, work said between turns), and never waits
// forever: a program that will not go is waited for a bounded time, then the turn runs in a program of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeChild } from './fake-child.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-core-keepalive-'));
await esbuild.build({ stdin: { contents: "export * from './src/core/keepAlive'; export * from './src/core/process';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'ka.cjs'), logLevel: 'silent' });
const ka = require(join(out, 'ka.cjs'));
rmSync(out, { recursive: true, force: true });

const flush = async () => { for (let i = 0; i < 8; i++) { await new Promise(resolve => setImmediate(resolve)); } };

/** A conversation's program kept idle in `pool`: slow to go, it ends only when the test ends it (child.end). */
async function keptIdle(pool, conversation) {
	const child = fakeChild();
	const agent = new ka.AgentChild(child);
	const kept = { agent, key: 'k', session: undefined, isWork: message => message.type === 'work' };
	assert.equal(pool.adopt(conversation, kept), true);
	kept.session = 's1';
	await pool.release(conversation, kept);
	return { child, agent };
}

/** take() under way: what it resolved with, once it has. */
function taking(pool, conversation) {
	const state = { taken: undefined };
	state.done = pool.take(conversation, 'k', 's1').then(taken => { state.taken = taken; });
	return state;
}

test('its idle time up and being closed: a turn of its conversation waits until it is gone, then starts its own', async t => {
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
	const pool = new ka.KeptProcesses({ idleMs: () => 60_000 });
	const { child, agent } = await keptIdle(pool, 'c1');
	t.mock.timers.tick(60_000);
	await flush();
	assert.equal(child.stdinEnded, true, 'asked to close');
	assert.equal(pool.has('c1'), false);
	const turn = taking(pool, 'c1');
	await flush();
	assert.equal(turn.taken, undefined, 'while the old program still runs, the turn waits');
	child.end(0);
	await turn.done;
	assert.equal(agent.exited, true);
	assert.deepEqual(turn.taken, { busy: false }, 'gone: the turn starts its own');
	await pool.closeAll('test');
});

test('work said between turns closes it: a turn meanwhile waits for it too', async () => {
	const pool = new ka.KeptProcesses({ idleMs: () => 60_000 });
	const { child, agent } = await keptIdle(pool, 'c2');
	child.say({ type: 'work' });
	await flush();
	assert.equal(pool.has('c2'), false);
	const turn = taking(pool, 'c2');
	await flush();
	assert.equal(turn.taken, undefined);
	child.end(0);
	await turn.done;
	assert.equal(agent.exited, true);
	assert.deepEqual(turn.taken, { busy: false });
	await pool.closeAll('test');
});

test('a program that will not go is waited for a bounded time, ended meanwhile; then the turn runs in its own (told busy), and later turns wait no more', async t => {
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
	const pool = new ka.KeptProcesses({ idleMs: () => 60_000 });
	const { child } = await keptIdle(pool, 'c3');
	t.mock.timers.tick(60_000);
	await flush();
	const turn = taking(pool, 'c3');
	await flush();
	t.mock.timers.tick(3_000);
	await flush();
	assert.equal(child.killed, true, 'ended once its grace is over');
	assert.equal(turn.taken, undefined, 'still running: still waited for');
	t.mock.timers.tick(5_000);
	await flush();
	assert.deepEqual(turn.taken, { busy: true }, 'waited long enough: a program of its own, not kept');
	child.end(137);
	await flush();
	assert.deepEqual(await pool.take('c3', 'k', 's1'), { busy: false }, 'gone: nothing kept, nothing closing');
});
