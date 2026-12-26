// Claude Code's to-do list as its newer tools keep it (TaskCreate, TaskUpdate; 2.1.353 gives them in place of TodoWrite):
// each call tells one item, Breezell's card shows the whole list. Against a fake process; the inputs and the result
// texts are what 2.1.353 said when it was tried offline.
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-tasklist-'));
await esbuild.build({ stdin: { contents: "export { runTurn } from './src/agents/claudeCode/turn'; export { parseSession } from './src/agents/claudeCode/sessions';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'tl.cjs'), logLevel: 'silent' });
const { runTurn, parseSession } = require(join(out, 'tl.cjs'));
rmSync(out, { recursive: true, force: true });

const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const create = (id, subject) => ({ type: 'tool_use', id, name: 'TaskCreate', input: { subject, description: `about ${subject}` } });
const update = (id, taskId, change) => ({ type: 'tool_use', id, name: 'TaskUpdate', input: { taskId, ...change } });
const created = (id, n, subject) => [id, `Task #${n} created successfully: ${subject}`];
const updated = (id, n, what = 'status') => [id, `Updated task #${n} ${what}`];
/** Each call's list as Breezell is told it: "A:pending, B:completed"; none: its row is drawn as any other tool's. */
const listOf = view => view?.kind === 'todos' ? view.items.map(item => `${item.text}:${item.status}`).join(', ') : undefined;

/** One turn of a fake Claude Code: `steps` are its calls (one message) and their results, as it goes. */
async function turn(steps, { session, kept = new Map(), id = 's-1' } = {}) {
	const child = fakeChild(), told = [];
	const target = { where: 'native', path: '/bin/claude', configDir: async () => undefined, ask: async () => ({ code: 0, stdout: '', stderr: '' }), start: () => child };
	const reply = { text() { }, reasoning() { }, session() { }, usage() { }, approve: async () => true, tool: t => told.push([t.id, t.status, listOf(t.view)]) };
	const controls = { taskLists: { of: s => kept.get(s), keep: (s, list) => { kept.set(s, JSON.parse(JSON.stringify(list))); } } };
	const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) };
	const running = runTurn(target, { model: 'claude-sonnet-4-5', text: 'go', attachments: [], cwd: '/w', ...(session ? { session } : {}) }, reply, token, p => p, undefined, controls);
	await tick();
	child.say({ type: 'system', subtype: 'init', session_id: id });
	let n = 0;
	for (const [calls, results, parent] of steps) {
		const from = parent ? { parent_tool_use_id: parent } : {};
		child.say({ type: 'assistant', uuid: `a${++n}`, ...from, message: { id: `m${n}`, content: calls } });
		for (const [toolId, text, isError] of results) {
			child.say({ type: 'user', uuid: `u${++n}`, ...from, message: { content: [{ type: 'tool_result', tool_use_id: toolId, content: text, ...(isError ? { is_error: true } : {}) }] } });
		}
	}
	child.say({ type: 'result', subtype: 'success', session_id: id, result: '' });
	await tick();
	child.end(0);
	await running;
	return { told, kept, list: (callId, status = 'done') => told.find(t => t[0] === callId && t[1] === status)?.[2] };
}

test('each call shows the whole list: items added one by one, then their state', async () => {
	const t = await turn([
		[[create('c1', 'A')], [created('c1', 1, 'A')]],
		[[create('c2', 'B')], [created('c2', 2, 'B')]],
		[[update('u1', '1', { status: 'in_progress' })], [updated('u1', 1)]],
		[[update('u2', '1', { status: 'completed' }), update('u3', '2', { status: 'in_progress' })], [updated('u2', 1), updated('u3', 2)]],
	]);
	assert.equal(t.list('c1', 'running'), 'A:pending', 'from its first moment, as a TodoWrite is');
	assert.equal(t.list('c1'), 'A:pending');
	assert.equal(t.list('c2'), 'A:pending, B:pending');
	assert.equal(t.list('u1'), 'A:in_progress, B:pending');
	assert.equal(t.list('u3'), 'A:completed, B:in_progress');
});

test('several items added in one message: each is there once, in their order, whichever result comes first', async () => {
	const t = await turn([[[create('c1', 'A'), create('c2', 'B'), create('c3', 'C')], [created('c2', 2, 'B'), created('c1', 1, 'A'), created('c3', 3, 'C')]]]);
	assert.equal(t.list('c3', 'running'), 'A:pending, B:pending, C:pending');
	assert.equal(t.told.filter(x => x[1] === 'done').at(-1)[2], 'A:pending, B:pending, C:pending');
});

test('the next turn goes on with the list, also after Breezell was closed; one of another session does not', async () => {
	const first = await turn([[[create('c1', 'A'), create('c2', 'B')], [created('c1', 1, 'A'), created('c2', 2, 'B')]], [[update('u1', '1', { status: 'completed' })], [updated('u1', 1)]]]);
	const next = await turn([[[create('c3', 'C')], [created('c3', 3, 'C')]], [[update('u2', '2', { status: 'completed' })], [updated('u2', 2)]]], { session: 's-1', kept: first.kept });
	assert.equal(next.list('c3'), 'A:completed, B:pending, C:pending');
	assert.equal(next.list('u2'), 'A:completed, B:completed, C:pending');
	const other = await turn([[[create('c1', 'X')], [created('c1', 1, 'X')]]], { kept: first.kept, id: 's-2' });
	assert.equal(other.list('c1'), 'X:pending');
});

test('a list that was all done is not shown again with the next one; one of its items taken up again is', async () => {
	const first = await turn([[[create('c1', 'A')], [created('c1', 1, 'A')]], [[update('u1', '1', { status: 'completed' })], [updated('u1', 1)]]]);
	const next = await turn([[[create('c2', 'B')], [created('c2', 2, 'B')]], [[update('u2', '1', { status: 'in_progress' })], [updated('u2', 1)]]], { session: 's-1', kept: first.kept });
	assert.equal(next.list('c2'), 'B:pending');
	assert.equal(next.list('u2'), 'A:in_progress, B:pending');
});

test('a call that failed changes nothing; a renamed and a deleted item; an item it never told of: its row is as any other tool\'s', async () => {
	const t = await turn([
		[[create('c1', 'A'), create('c2', 'B')], [created('c1', 1, 'A'), created('c2', 2, 'B')]],
		[[update('u1', '1', { status: 'completed' })], [['u1', 'Interrupted: the task was not changed.', true]]],
		[[update('u2', '1', { subject: 'A, renamed' })], [updated('u2', 1, 'subject')]],
		[[update('u3', '9', { status: 'completed' })], [['u3', 'Task not found']]],
		[[update('u4', '2', { status: 'deleted' })], [updated('u4', 2, 'deleted')]],
	]);
	assert.equal(t.list('u1', 'error'), undefined);
	assert.equal(t.list('u2'), 'A, renamed:pending, B:pending');
	assert.equal(t.list('u3'), undefined);
	assert.equal(t.list('u4'), 'A, renamed:pending');
});

test('a subagent\'s own items are not the lead\'s', async () => {
	const t = await turn([[[create('c1', 'A')], [created('c1', 1, 'A')]], [[create('s1', 'S')], [created('s1', 2, 'S')], 'agent-call']]);
	assert.equal(t.list('s1'), undefined);
	assert.equal(t.list('c1'), 'A:pending');
});

test('a session brought in from its file: its calls show the list as the turns did', () => {
	const at = { cwd: '/w', sessionId: 's', timestamp: '2026-12-20T10:00:00.000Z', isSidechain: false };
	const said = (uuid, content) => ({ type: 'assistant', uuid, ...at, message: { role: 'assistant', content } });
	const result = (uuid, [toolId, text]) => ({ type: 'user', uuid, ...at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: text }] } });
	const records = [
		{ type: 'user', uuid: 'u0', ...at, message: { role: 'user', content: 'do it' } },
		said('a1', [create('c1', 'A'), create('c2', 'B')]), result('u1', created('c1', 1, 'A')), result('u2', created('c2', 2, 'B')),
		said('a2', [update('x1', '1', { status: 'completed' })]), result('u3', updated('x1', 1)),
		said('a3', [{ type: 'text', text: 'On to B.' }]),
	];
	const tools = parseSession('s', records.map(r => JSON.stringify(r)).join('\n'), '/w', () => undefined).messages.filter(m => m.role === 'tool');
	assert.deepEqual(tools.map(m => listOf(m.view)), ['A:pending, B:pending', 'A:pending, B:pending', 'A:completed, B:pending']);
});
