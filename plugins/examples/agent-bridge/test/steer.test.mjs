// What Breezell tells a running turn of Claude Code's (Agent.steer): words of the user's, as a message of theirs, and how
// long its model may think while live control of the screen plays. Told while a call of Breezell's tools is open, before
// its result is given: Claude Code 2.1.353 gives its model the message with that result, in the same turn, and takes a new
// level at the request after the next one (both seen against a stand-in for the API).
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-steer-'));
await esbuild.build({ stdin: { contents: "export * as claude from './src/agents/claudeCode/index'; export * from './src/core/keepAlive'; export * from './src/core/turn';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], outfile: join(out, 'steer.cjs'), logLevel: 'error' });
const { claude, KeptProcesses, steerOf } = require(join(out, 'steer.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

const until = async (what, label) => { for (let i = 0; i < 400 && !what(); i++) { await new Promise(resolve => setTimeout(resolve, 2)); } assert.ok(what(), label); };
const token = () => ({ isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) });
const reply = { text() { }, reasoning() { }, tool() { }, session() { }, approve: async () => true };
const changes = child => child.sent.filter(m => m.request?.subtype === 'apply_flag_settings').map(m => m.request.settings);

/** A turn of Claude Code's with a call of Breezell's desktop tool open, which `during` answers. */
async function turnWithCall({ effort, says, keepAlive } = {}, during) {
	const child = fakeChild();
	child.stdin.on('finish', () => setImmediate(() => { if (child.exitCode === null) { child.end(0); } }));
	child.onSent = message => {
		if (message.request?.subtype === 'get_settings') {
			child.say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { applied: { effort: says ?? null } } } });
		}
	};
	const target = { where: 'native', path: '/bin/claude', configDir: async () => undefined, ask: async () => ({ code: 0, stdout: '', stderr: '' }), start: (args, cwd) => Object.assign(child, { args, cwd }) };
	const controls = { breezellTools: [{ name: 'desktop', description: 'The desktop.', inputSchema: { type: 'object', properties: {} }, loadAtStart: true }], callBreezellTool: async () => { await during(controls, child); return { text: 'It went well.' }; }, ...(keepAlive ? { keepAlive } : {}) };
	const running = claude.runTurn(target, { model: 'haiku', text: 'Draw a bird', attachments: [], cwd: '/w', mode: 'agent', ...(effort ? { effort } : {}) }, reply, token(), p => p, undefined, controls);
	await until(() => child.sent.some(m => m.type === 'user'), 'the message given');
	child.say({ type: 'system', subtype: 'init', session_id: 's-1' });
	child.say({ type: 'control_request', request_id: 'call-1', request: { subtype: 'mcp_message', server_name: 'breezell', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'desktop', arguments: {}, _meta: { 'claudecode/toolUseId': 'tu-1' } } } } });
	await until(() => child.sent.some(m => m.type === 'control_response' && m.response.request_id === 'call-1'), 'the call answered');
	return { child, controls, end: async () => { child.say({ type: 'result', subtype: 'success', session_id: 's-1', result: 'Done.' }); return running; } };
}

test('words of the user\'s reach Claude Code as a message of theirs, before the open call is answered', async () => {
	const { child, controls, end } = await turnWithCall({}, controls => { assert.equal(controls.steer({ message: 'Make it blue.' }), true); });
	const at = what => child.sent.findIndex(what);
	const said = at(m => m.type === 'user' && m.message.content === 'Make it blue.');
	assert.ok(said > 0 && said < at(m => m.type === 'control_response' && m.response.request_id === 'call-1'), 'its answer is written after it');
	assert.equal(child.sent[said].parent_tool_use_id, null);
	assert.deepEqual(changes(child), []);
	const result = await end();
	assert.equal(result.error, undefined);
	assert.equal(controls.steer({ message: 'Too late' }), false, 'the turn is over');
	assert.ok(!child.sent.some(m => m.message?.content === 'Too late'));
});

test('while answers are awaited its model thinks the least, and then as much as the turn started with', async () => {
	const picked = await turnWithCall({ effort: 'xhigh', says: 'low' }, controls => { controls.steer({ quickThinking: true }); controls.steer({ quickThinking: true }); });
	assert.deepEqual(changes(picked.child), [{ effortLevel: 'low' }], 'told once');
	assert.ok(!picked.child.sent.some(m => m.request?.subtype === 'get_settings'), 'the level is known');
	picked.controls.steer({ quickThinking: false });
	assert.deepEqual(changes(picked.child).at(-1), { effortLevel: 'xhigh' });
	await picked.end();

	// None was picked: what Claude Code's own settings say, asked before it is lowered (null would be the model's default).
	const own = await turnWithCall({ says: 'high' }, controls => { controls.steer({ quickThinking: true }); });
	const asked = own.child.sent.findIndex(m => m.request?.subtype === 'get_settings');
	assert.ok(asked >= 0 && asked < own.child.sent.findIndex(m => m.request?.subtype === 'apply_flag_settings'));
	await until(() => own.controls.steer({ quickThinking: false }) && changes(own.child).length === 2, 'put back');
	assert.deepEqual(changes(own.child), [{ effortLevel: 'low' }, { effortLevel: 'high' }]);
	await own.end();
});

test('a program kept for the next turn goes back to its level when the turn ends first', async () => {
	const pool = new KeptProcesses({ idleMs: () => 60_000 });
	const { child, end } = await turnWithCall({ effort: 'high', keepAlive: { pool, conversation: 'conv' } }, controls => { controls.steer({ quickThinking: true }); });
	await end();
	assert.ok(!child.stdinEnded, 'it is kept');
	await until(() => changes(child).length === 2, 'told before it rests');
	assert.deepEqual(changes(child), [{ effortLevel: 'low' }, { effortLevel: 'high' }]);
	pool.dispose();
});

test('only what is known is taken from what Breezell sends', () => {
	assert.deepEqual(steerOf({ message: 'x', quickThinking: false, other: 1 }), { message: 'x', quickThinking: false });
	assert.deepEqual(steerOf({ message: ' ', quickThinking: 'yes' }), {});
	assert.deepEqual(steerOf(undefined), {});
});
