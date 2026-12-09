// A subagent in the background writes its own file (<session>/subagents/agent-<id>.jsonl) while the session's file
// stays as it is: a sync reads that session again once one of its subagents' files changed (their times and sizes,
// nothing read to tell), and keeps those with what it settled between runs. Against fake files and importConversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-sync-subagents-'));
await esbuild.build({ entryPoints: [join(root, 'src/agents/claudeCode/sync.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'sync.cjs'), logLevel: 'silent' });
const { SessionSync, SYNC_KEPT_FORMAT } = require(join(out, 'sync.cjs'));
rmSync(out, { recursive: true, force: true });

const CWD = '/home/u/proj';
const SUB_FILE = '/claude/projects/-home-u-proj/s-1/subagents/agent-abc123.jsonl';
const record = (type, uuid, content, extra = {}) => JSON.stringify({ type, uuid, cwd: CWD, timestamp: '2026-11-21T10:00:00.000Z', message: { role: type, model: 'claude-sonnet-5-5', content }, ...extra });
const sidechain = (type, uuid, content) => JSON.stringify({ type, uuid, cwd: CWD, isSidechain: true, agentId: 'abc123', timestamp: '2026-11-21T10:00:00.000Z', message: { role: type, content } });
/** A session whose subagent went to the background: its call returned at once, the lead went on. */
const MAIN = [
	record('user', 'u1', 'check it'),
	record('assistant', 'a1', [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Check', prompt: 'Look' } }]),
	record('user', 'u2', [{ type: 'tool_result', tool_use_id: 't1', content: 'Async agent launched successfully.' }], { toolUseResult: { status: 'async_launched', isAsync: true, agentId: 'abc123' } }),
	record('assistant', 'a2', [{ type: 'text', text: 'It checks in the background.' }]),
].join('\n');

function setup({ kept } = {}) {
	const target = { where: 'native', path: '/usr/local/bin/claude', configDir: async () => '/claude' };
	const sent = [];
	const reads = [];
	const stats = [];
	const files = [{ id: 's-1', file: 'F1', mtimeMs: 1, size: 10 }];
	const texts = { F1: MAIN, [SUB_FILE]: sidechain('user', 's0', 'Look') };
	const stamps = { [SUB_FILE]: { mtimeMs: 5, size: 20 } };
	const sync = new SessionSync({
		target: () => target,
		importer: () => async conversation => { sent.push(conversation); return 'updated'; },
		folders: () => ['file:///home/u/proj'],
		cwdOf: () => CWD,
		titleOf: () => undefined,
		now: () => 1000,
		changed: () => { },
		list: async () => files,
		read: async file => { reads.push(file); if (texts[file] === undefined) { throw new Error('missing'); } return texts[file]; },
		stat: async file => { stats.push(file); return stamps[file]; },
		...(kept ? { kept } : {}),
	});
	return { sync, sent, reads, stats, texts, stamps };
}
const subagentTexts = conversation => conversation.messages.find(m => m.id === 't1')?.subagent?.messages.map(m => m.text);

test('only a subagent\'s file grew: its session is read again, the subagent\'s new messages go to Breezell', async () => {
	const s = setup();
	await s.sync.run(false);
	assert.deepEqual(s.reads, ['F1', SUB_FILE]);
	assert.deepEqual(subagentTexts(s.sent[0]), ['Look']);
	await s.sync.run(false);
	assert.deepEqual(s.reads, ['F1', SUB_FILE], 'nothing changed: nothing read again');
	assert.ok(s.stats.every(file => file === SUB_FILE), 'only its subagent\'s file looked at (its time and size)');
	// The subagent goes on in the background: its file grows, the session's does not.
	s.texts[SUB_FILE] = [sidechain('user', 's0', 'Look'), sidechain('assistant', 's1', [{ type: 'text', text: 'Looked.' }])].join('\n');
	s.stamps[SUB_FILE] = { mtimeMs: 6, size: 90 };
	await s.sync.run(false);
	assert.deepEqual(s.reads, ['F1', SUB_FILE, 'F1', SUB_FILE], 'read again');
	assert.equal(s.sent.length, 2);
	assert.deepEqual(subagentTexts(s.sent[1]), ['Look', 'Looked.']);
});

test('a subagent\'s file not there yet when its session was read: read again once it is', async () => {
	const s = setup();
	delete s.stamps[SUB_FILE];
	const text = s.texts[SUB_FILE];
	delete s.texts[SUB_FILE];
	await s.sync.run(false);
	assert.equal(subagentTexts(s.sent[0]), undefined);
	await s.sync.run(false);
	assert.equal(s.sent.length, 1, 'still not there: not read again');
	s.texts[SUB_FILE] = text;
	s.stamps[SUB_FILE] = { mtimeMs: 7, size: 20 };
	await s.sync.run(false);
	assert.equal(s.sent.length, 2);
	assert.deepEqual(subagentTexts(s.sent[1]), ['Look']);
});

test('its subagents\' files are kept with what a sync settled: a window opening again reads the session only once one of them changed; what an older version kept is read anew', async () => {
	let stored;
	const kept = { get: () => stored, set: value => { stored = JSON.parse(JSON.stringify(value)); } };
	const first = setup({ kept });
	await first.sync.run(false);
	assert.equal(stored.format, SYNC_KEPT_FORMAT);
	assert.ok(SYNC_KEPT_FORMAT >= 2, 'raised: what is kept has its subagents\' files now');
	assert.deepEqual(stored.files.F1.subagents, [{ id: 'abc123', mtimeMs: 5, size: 20 }]);
	const again = setup({ kept });
	await again.sync.run(false);
	assert.deepEqual(again.reads, [], 'nothing changed: nothing read');
	again.stamps[SUB_FILE] = { mtimeMs: 8, size: 40 };
	await again.sync.run(false);
	assert.deepEqual(again.reads, ['F1', SUB_FILE], 'its subagent\'s file changed: read again');
	// What a version before kept (format 1: no subagents' files): every file read once.
	stored = { format: 1, target: stored.target, files: { F1: { mtimeMs: 1, size: 10, counted: true } } };
	const older = setup({ kept });
	await older.sync.run(false);
	assert.deepEqual(older.reads, ['F1', SUB_FILE]);
});
