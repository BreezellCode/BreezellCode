// A new message's turn that would start Claude Code otherwise than the program its last turn left waiting (handOver.ts):
// another model, another mode, other tools. A running Claude Code's arguments do not change, and a Plan turn must never
// go on where changes are allowed: that program is closed (its subagents asked to stop first, told stopped), and the
// turn starts its own in the session. And a waiting program let go as the conversation's kept one (keepAlive.ts) is
// stamped with its record as a turn's is, in its session, so that a later turn goes on in it only while that record is
// unchanged. Against fake programs that answer as Claude Code 2.1.330+ does for a background subagent.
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-handover-fit-'));
await esbuild.build({ stdin: { contents: "export * as claude from './src/agents/claudeCode/index'; export * from './src/core/keepAlive'; export * from './src/core/handOver';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'fit.cjs'), logLevel: 'silent' });
const { claude, KeptProcesses, HandedOverProcesses } = require(join(out, 'fit.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

const until = async (what, label) => { for (let i = 0; i < 400 && !what(); i++) { await new Promise(resolve => setTimeout(resolve, 2)); } assert.ok(what(), label); };
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
const token = () => { const listeners = []; return { isCancellationRequested: false, onCancellationRequested: l => { listeners.push(l); return { dispose() { const at = listeners.indexOf(l); if (at >= 0) { listeners.splice(at, 1); } } }; }, cancel() { this.isCancellationRequested = true; [...listeners].forEach(l => l()); } }; };
/** What a turn tells: its words (and whose), its calls (their status, and whether one was stopped), what it asks. */
const replyLog = () => { const log = []; return { log, reply: { text: (t, parent) => log.push(['text', t, parent]), reasoning: () => { }, tool: t => log.push(['tool', t.id, t.status, t.view?.stopped === true]), session: () => { }, approve: async request => { log.push(['approve', request.name]); return true; } } }; };

/** Programs as Claude Code's are: each ends once its input closes. */
function launcher() {
	const started = [];
	const start = (args, cwd, env) => {
		const child = fakeChild();
		child.stdin.on('finish', () => setImmediate(() => { if (child.exitCode === null) { child.end(0); } }));
		Object.assign(child, { args, cwd, env });
		started.push(child);
		return child;
	};
	return { started, target: { where: 'native', path: '/bin/claude', configDir: async () => undefined, ask: async () => ({ code: 0, stdout: '', stderr: '' }), start } };
}
const userMessages = child => child.sent.filter(m => m.type === 'user').map(m => typeof m.message.content === 'string' ? m.message.content : m.message.content[0]?.text);
const argOf = (child, name) => { const at = child.args.indexOf(name); return at >= 0 ? child.args[at + 1] : undefined; };

/** Claude Code starting a subagent in the background, as 2.1.330 does: its call returns at once; then the lead says so. */
function startsBackgroundSubagent(child) {
	child.say({ type: 'system', subtype: 'init', session_id: 's-1' });
	child.say({ type: 'assistant', uuid: 'u1', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Look', prompt: 'Look around' } }] } });
	child.say({ type: 'system', subtype: 'task_started', task_id: 'task-1', tool_use_id: 't1', is_backgrounded: true });
	child.say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] }, tool_use_result: { status: 'async_launched', isAsync: true, agentId: 'a1' } });
	child.say({ type: 'assistant', uuid: 'u2', message: { id: 'm2', content: [{ type: 'text', text: 'It looks around in the background.' }] } });
	child.say({ type: 'result', subtype: 'success', session_id: 's-1', result: 'It looks around in the background.' });
}

/** A first turn whose subagent works in the background when a new message comes: it hands over, its program waits. */
async function leftWorking(target, started, controls, turn = {}) {
	const first = claude.runTurn(target, { model: 'haiku', text: 'look around', attachments: [], cwd: '/w', ...turn }, replyLog().reply, token(), p => p, undefined, controls);
	await until(() => started.length && userMessages(started.at(-1)).length === 1, 'the first message given');
	const child = started.at(-1);
	startsBackgroundSubagent(child);
	await tick();
	assert.equal(controls.handOver(), true, 'it hands over');
	assert.deepEqual((await first).working, ['t1']);
	return child;
}

/** The next turn of the conversation, in a program of its own, answering as Claude Code does; resolves with its result. */
async function answered(child, turnRun) {
	child.say({ type: 'system', subtype: 'init', session_id: 's-1' });
	child.say({ type: 'assistant', uuid: 'u9', message: { id: 'm9', content: [{ type: 'text', text: 'Planned.' }] } });
	child.say({ type: 'result', subtype: 'success', session_id: 's-1', result: 'Planned.' });
	return turnRun;
}

test('the next turn on another model, in Plan mode: not gone on in the waiting program (Haiku, changes allowed); its subagent asked to stop, the program closed, the turn in a program of its own in the session, the subagent told stopped', async () => {
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const old = await leftWorking(target, started, { handedOver: { pool: handed, conversation: 'conv' } }, { mode: 'agent' });
	// Meanwhile its subagent goes on, and asks to write a file: nobody answers that there.
	old.say({ type: 'assistant', parent_tool_use_id: 't1', message: { id: 's1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Found a.ts.' }] } });
	old.say({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/w/a.txt', content: 'x' }, tool_use_id: 'sw1' } });
	await tick();

	const second = replyLog();
	const secondTurn = claude.runTurn(target, { model: 'opus', mode: 'plan', text: 'plan it', attachments: [], cwd: '/w', session: 's-1' }, second.reply, token(), p => p, undefined, { handedOver: { pool: handed, conversation: 'conv' } });
	await until(() => started.length === 2 && userMessages(started[1]).length === 1, 'a program of its own given the message');
	const fresh = started[1];
	assert.ok(old.sent.some(m => m.type === 'control_request' && m.request?.subtype === 'stop_task' && m.request.task_id === 'task-1'), 'its subagent asked to stop');
	assert.ok(old.stdinEnded, 'the waiting program closed');
	assert.deepEqual(userMessages(old), ['look around'], 'the new message never given to it');
	assert.ok(!old.sent.some(m => m.type === 'control_response' && m.response?.request_id === 'p1'), 'what it asked is not answered for it');
	assert.ok(!second.log.some(l => l[0] === 'approve'), 'nor asked of the user');
	assert.equal(handed.size, 0);
	assert.equal(argOf(fresh, '--model'), 'opus');
	assert.equal(argOf(fresh, '--permission-mode'), 'plan');
	assert.equal(argOf(fresh, '--resume'), 's-1', 'in the session');
	assert.ok(argOf(fresh, '--disallowedTools').split(',').includes('Bash'), 'Plan mode\'s tools off');
	assert.ok(second.log.some(l => l[0] === 'text' && l[1] === 'Found a.ts.' && l[2] === 't1'), 'what its subagent said meanwhile is told');
	assert.deepEqual(second.log.filter(l => l[0] === 'tool' && l[1] === 't1').at(-1), ['tool', 't1', 'error', true], 'its subagent told stopped');

	const result = await answered(fresh, secondTurn);
	assert.deepEqual([result.error, result.working, result.session], [undefined, undefined, 's-1'], 'it ends as a turn does, nothing left working');
	await until(() => fresh.stdinEnded, 'its own program closed after it (not kept)');
});

test('the next turn in Analyze mode only (same model): not gone on in the waiting program either', async () => {
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const old = await leftWorking(target, started, { handedOver: { pool: handed, conversation: 'conv' } });
	const secondTurn = claude.runTurn(target, { model: 'haiku', mode: 'analyze', text: 'what is there?', attachments: [], cwd: '/w', session: 's-1' }, replyLog().reply, token(), p => p, undefined, { handedOver: { pool: handed, conversation: 'conv' } });
	await until(() => started.length === 2 && userMessages(started[1]).length === 1, 'a program of its own');
	assert.ok(old.stdinEnded);
	assert.deepEqual(argOf(started[1], '--disallowedTools').split(',').filter(tool => ['Edit', 'Write', 'Bash'].includes(tool)).sort(), ['Bash', 'Edit', 'Write'], 'no changes allowed in it');
	await answered(started[1], secondTurn);
});

test('the next turn offered other tools (Breezell\'s tools changed): not gone on in the waiting program, which was given others', async () => {
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const old = await leftWorking(target, started, { handedOver: { pool: handed, conversation: 'conv' } });
	const controls = {
		handedOver: { pool: handed, conversation: 'conv' },
		breezellTools: [{ name: 'lookup', inputSchema: { type: 'object', properties: {} }, mcpServer: 'docs', mcpTool: 'lookup', description: 'Looks a word up.' }],
		callBreezellTool: async () => ({ text: 'found' }),
	};
	const secondTurn = claude.runTurn(target, { model: 'haiku', text: 'look it up', attachments: [], cwd: '/w', session: 's-1' }, replyLog().reply, token(), p => p, undefined, controls);
	await until(() => started.length === 2 && userMessages(started[1]).length === 1, 'a program of its own');
	assert.ok(old.stdinEnded);
	assert.deepEqual(userMessages(old), ['look around']);
	assert.ok(started[1].sent.some(m => m.type === 'control_request' && m.request?.subtype === 'initialize'), 'its tools named to the program started for it');
	await answered(started[1], secondTurn);
});

test('a waiting program let go as the conversation\'s kept one: in its session, stamped with its record as a turn\'s is; a later turn goes on in it while that record is unchanged, and in a program of its own once it changed', async () => {
	for (const changed of [false, true]) {
		let stampNow = 'r1';
		const stamped = [];
		const pool = new KeptProcesses({ idleMs: () => 60_000, stamp: async file => { stamped.push(file); return stampNow; } });
		const handed = new HandedOverProcesses({ idleMs: 20 });
		const { started, target } = launcher();
		const controlsOf = () => ({ keepAlive: { pool, conversation: 'conv', recordOf: session => `/records/${session}.jsonl` }, handedOver: { pool: handed, conversation: 'conv' } });
		const old = await leftWorking(target, started, controlsOf());
		// Its subagent ends and its model is done; no turn came: let go, kept idle for the conversation.
		old.say({ type: 'system', subtype: 'task_notification', task_id: 'task-1', tool_use_id: 't1', status: 'completed', summary: 'done' });
		old.say({ type: 'result', subtype: 'success', session_id: 's-1' });
		await until(() => !handed.has('conv') && stamped.length === 1, `let go, its record stamped (${changed ? 'changed' : 'unchanged'})`);
		assert.deepEqual(stamped, ['/records/s-1.jsonl'], 'the record of its session');
		assert.ok(!old.stdinEnded && pool.has('conv'), 'kept idle');
		if (changed) {
			// Something else went on in that conversation (Claude Code in a terminal): its memory of it is out of date.
			stampNow = 'r2';
		}
		const next = claude.runTurn(target, { model: 'haiku', text: 'next', attachments: [], cwd: '/w', session: 's-1' }, replyLog().reply, token(), p => p, undefined, controlsOf());
		if (changed) {
			await until(() => started.length === 2 && userMessages(started[1]).length === 1, 'a program of its own once the record changed');
			assert.ok(old.stdinEnded, 'the kept one closed');
		} else {
			await until(() => userMessages(old).length === 2, 'gone on in the kept one while the record is unchanged');
			assert.equal(started.length, 1);
		}
		const result = await answered(started.at(-1), next);
		assert.equal(result.error, undefined);
		await pool.closeAll('test over');
	}
});
