// A new message while Claude Code's subagents work in the background (owner 2026-11-30: a message sent then stopped
// them, "[STOPPED BY USER]", though nobody pressed Stop). Breezell asks the turn to hand over (Agent.handOver): the turn
// ends without closing Claude Code's input, its program waits with its subagents at work (core/handOver.ts), and the
// next turn goes on in it, telling what it said meanwhile (their steps, their ends) before its own message. Against
// fake programs that answer as Claude Code 2.1.330+ does for a background subagent (task_started is_backgrounded, the
// call's async_launched result, task_notification at its end).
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-handover-'));
await esbuild.build({ stdin: { contents: "export * as claude from './src/agents/claudeCode/index'; export * from './src/core/keepAlive'; export * from './src/core/handOver';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'ho.cjs'), logLevel: 'silent' });
const { claude, KeptProcesses, HandedOverProcesses } = require(join(out, 'ho.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

const until = async (what, label) => { for (let i = 0; i < 400 && !what(); i++) { await new Promise(resolve => setTimeout(resolve, 2)); } assert.ok(what(), label); };
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
const token = () => { const listeners = []; return { isCancellationRequested: false, onCancellationRequested: l => { listeners.push(l); return { dispose() { const at = listeners.indexOf(l); if (at >= 0) { listeners.splice(at, 1); } } }; }, cancel() { this.isCancellationRequested = true; [...listeners].forEach(l => l()); } }; };
const replyLog = () => { const log = []; return { log, reply: { text: (t, parent) => log.push(['text', t, parent]), reasoning: () => { }, tool: t => log.push(['tool', t.id, t.status, t.view?.report]), session: () => { }, approve: async () => true } }; };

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
const interrupts = child => child.sent.filter(m => m.type === 'control_request' && m.request?.subtype === 'interrupt');

/** Claude Code starting a subagent in the background, as 2.1.330 does: its call returns at once; then the lead says so. */
function startsBackgroundSubagent(child, { resultToo = true } = {}) {
	child.say({ type: 'system', subtype: 'init', session_id: 's-1' });
	child.say({ type: 'assistant', uuid: 'u1', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Look', prompt: 'Look around' } }] } });
	child.say({ type: 'system', subtype: 'task_started', task_id: 'task-1', tool_use_id: 't1', is_backgrounded: true });
	child.say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] }, tool_use_result: { status: 'async_launched', isAsync: true, agentId: 'a1' } });
	child.say({ type: 'assistant', uuid: 'u2', message: { id: 'm2', content: [{ type: 'text', text: 'It looks around in the background.' }] } });
	if (resultToo) {
		child.say({ type: 'result', subtype: 'success', session_id: 's-1', result: 'It looks around in the background.' });
	}
}

test('a new message while a subagent works in the background: the turn ends with it working, Claude Code goes on in the same program, and the next turn tells the subagent\'s end', async () => {
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const controlsOf = () => ({ handedOver: { pool: handed, conversation: 'conv' } });
	const first = replyLog();
	const firstControls = controlsOf();
	const firstToken = token();
	const firstTurn = claude.runTurn(target, { model: 'haiku', text: 'look around', attachments: [], cwd: '/w' }, first.reply, firstToken, p => p, undefined, firstControls);
	await until(() => started.length === 1 && userMessages(started[0]).length === 1, 'the first message given');
	const child = started[0];
	startsBackgroundSubagent(child);
	await tick();
	assert.ok(!child.stdinEnded, 'the turn waits for its subagent (as before)');

	// The user sends a message: Breezell asks the turn to hand over, not to stop.
	assert.equal(typeof firstControls.handOver, 'function', 'the turn can hand over');
	assert.equal(firstControls.handOver(), true);
	const ended = await firstTurn;
	assert.deepEqual(ended.working, ['t1'], 'it ends naming the subagent that goes on');
	assert.equal(ended.error, undefined);
	assert.equal(ended.session, 's-1');
	// Breezell cancels a turn's token only on Stop; one cancelled after the turn ended stops nothing.
	firstToken.cancel();
	await tick();
	assert.ok(!child.stdinEnded && !child.killed, 'Claude Code goes on: its input open, not killed');
	assert.equal(interrupts(child).length, 0, 'its answer was over: nothing to interrupt');
	assert.equal(handed.size, 1, 'its program waits for the next turn');

	// Meanwhile its subagent goes on (no turn listens): kept for the next turn.
	child.say({ type: 'assistant', parent_tool_use_id: 't1', message: { id: 's1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Found a.ts.' }] } });

	// The new message's turn goes on in that program: no new one, what was said meanwhile first, then its message.
	const second = replyLog();
	const secondTurn = claude.runTurn(target, { model: 'haiku', text: 'meanwhile, what else?', attachments: [], cwd: '/w', session: 's-1' }, second.reply, token(), p => p, undefined, controlsOf());
	await until(() => userMessages(child).length === 2, 'the new message given to the same program');
	assert.equal(started.length, 1, 'no program started for it');
	assert.equal(handed.size, 0);
	assert.deepEqual(userMessages(child), ['look around', 'meanwhile, what else?']);
	assert.ok(!child.sent.some(m => m.request?.subtype === 'initialize' && child.sent.indexOf(m) > 0), 'not started again');
	assert.deepEqual(second.log.filter(l => l[0] === 'text'), [['text', 'Found a.ts.', 't1']], 'the subagent\'s words said meanwhile, under its call');

	// Claude Code answers the new message, then the subagent ends and it goes on with its report.
	child.say({ type: 'system', subtype: 'init', session_id: 's-1' });
	child.say({ type: 'assistant', uuid: 'u3', message: { id: 'm3', content: [{ type: 'text', text: 'Nothing else yet.' }] } });
	child.say({ type: 'result', subtype: 'success', session_id: 's-1', result: 'Nothing else yet.' });
	await tick();
	assert.ok(!child.stdinEnded, 'its subagent still works: the turn waits for it');
	child.say({ type: 'system', subtype: 'task_notification', task_id: 'task-1', tool_use_id: 't1', status: 'completed', summary: 'a.ts is there.' });
	child.say({ type: 'assistant', uuid: 'u4', message: { id: 'm4', content: [{ type: 'text', text: 'It found a.ts.' }] } });
	child.say({ type: 'result', subtype: 'success', session_id: 's-1', result: 'It found a.ts.' });
	await until(() => child.stdinEnded, 'the turn ends once nothing works: its input closes, as before');
	const result = await secondTurn;
	assert.equal(result.error, undefined);
	assert.equal(result.working, undefined);
	assert.deepEqual(second.log.filter(l => l[0] === 'tool' && l[1] === 't1').at(-1), ['tool', 't1', 'done', 'a.ts is there.'], 'the subagent ends with its report, in the next turn');
	assert.ok(!first.log.some(l => l[0] === 'tool' && l[1] === 't1' && l[2] !== 'running'), 'the first turn never said it ended');
});

test('a new message while its model still answers (a subagent in the background): that answer is interrupted, not the program; the turn ends at its result, no error', async () => {
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const controls = { handedOver: { pool: handed, conversation: 'conv' } };
	const turn = claude.runTurn(target, { model: 'haiku', text: 'go', attachments: [], cwd: '/w' }, replyLog().reply, token(), p => p, undefined, controls);
	await until(() => started.length === 1 && userMessages(started[0]).length === 1, 'the message given');
	const child = started[0];
	startsBackgroundSubagent(child, { resultToo: false });
	child.say({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm3', model: 'claude-haiku-5-5' } } });
	await tick();
	assert.equal(controls.handOver(), true);
	await tick();
	assert.equal(interrupts(child).length, 1, 'its answer is interrupted');
	assert.ok(!child.stdinEnded, 'its input stays open');
	// Claude Code ends the interrupted answer as it does (error_during_execution).
	child.say({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's-1' });
	const ended = await turn;
	assert.deepEqual([ended.error, ended.working], [undefined, ['t1']]);
	assert.ok(!child.stdinEnded && !child.killed);
	await handed.closeAll('test over');
	assert.ok(child.stdinEnded, 'closed with the rest');
});

test('nothing at work in the background: no hand over (Breezell stops the turn as before); Stop still ends the program and its subagents', async () => {
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const controls = { handedOver: { pool: handed, conversation: 'conv' } };
	const stop = token();
	const turn = claude.runTurn(target, { model: 'haiku', text: 'go', attachments: [], cwd: '/w' }, replyLog().reply, stop, p => p, undefined, controls);
	await until(() => started.length === 1 && userMessages(started[0]).length === 1, 'the message given');
	const child = started[0];
	child.say({ type: 'system', subtype: 'init', session_id: 's-1' });
	child.say({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1', model: 'claude-haiku-5-5' } } });
	await tick();
	assert.equal(controls.handOver(), false, 'nothing to keep at work');
	startsBackgroundSubagent(child);
	await tick();
	stop.cancel();
	await until(() => child.stdinEnded, 'Stop closes its input (its subagents end with it)');
	await turn;
	assert.equal(interrupts(child).length, 1);
	assert.equal(controls.handOver(), false, 'not once the turn is over');
	assert.equal(handed.size, 0);
});

test('a waiting program: let go once its work is over and no turn came; kept while its subagent works; forgotten when it ends; another session\'s turn does not take it', async () => {
	const handed = new HandedOverProcesses({ idleMs: 30 });
	const { started, target } = launcher();
	const leave = async (conversation, session) => {
		const controls = { handedOver: { pool: handed, conversation } };
		const turn = claude.runTurn(target, { model: 'haiku', text: 'go', attachments: [], cwd: '/w' }, replyLog().reply, token(), p => p, undefined, controls);
		await until(() => started.length && userMessages(started.at(-1)).length === 1, 'given');
		const child = started.at(-1);
		startsBackgroundSubagent(child);
		child.say({ type: 'system', subtype: 'init', session_id: session });
		await tick();
		assert.equal(controls.handOver(), true);
		await turn;
		return child;
	};
	// Its subagent works: kept past the idle time.
	const working = await leave('a', 's-1');
	await new Promise(resolve => setTimeout(resolve, 80));
	assert.ok(handed.has('a') && !working.stdinEnded, 'kept while its subagent works');
	// Its subagent ends, its model goes on and is done: let go after the idle time, closed.
	working.say({ type: 'system', subtype: 'task_notification', task_id: 'task-1', tool_use_id: 't1', status: 'completed', summary: 'done' });
	working.say({ type: 'assistant', message: { id: 'm9', content: [{ type: 'text', text: 'Done.' }] } });
	working.say({ type: 'result', subtype: 'success', session_id: 's-1' });
	await until(() => working.stdinEnded, 'let go once its work was over');
	assert.ok(!handed.has('a'));
	// One that ends by itself is forgotten.
	const ends = await leave('b', 's-2');
	ends.end(1);
	await until(() => !handed.has('b'), 'forgotten once it ended');
	// A turn of another session (the conversation rewound): it is not gone on with, but closed.
	const other = await leave('c', 's-3');
	assert.equal(handed.take('c', 's-other'), undefined);
	await until(() => other.stdinEnded, 'closed');
});

test('kept between turns (keep-alive on): the turn that goes on in the waiting program keeps it after it, as the conversation\'s program', async () => {
	const pool = new KeptProcesses({ idleMs: () => 60_000 });
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const controlsOf = () => ({ keepAlive: { pool, conversation: 'conv' }, handedOver: { pool: handed, conversation: 'conv' } });
	const firstControls = controlsOf();
	const firstTurn = claude.runTurn(target, { model: 'haiku', text: 'go', attachments: [], cwd: '/w' }, replyLog().reply, token(), p => p, undefined, firstControls);
	await until(() => started.length === 1 && userMessages(started[0]).length === 1, 'given');
	const child = started[0];
	startsBackgroundSubagent(child);
	await tick();
	assert.equal(firstControls.handOver(), true);
	await firstTurn;
	child.say({ type: 'system', subtype: 'task_notification', task_id: 'task-1', tool_use_id: 't1', status: 'completed', summary: 'done' });
	const second = replyLog();
	const secondTurn = claude.runTurn(target, { model: 'haiku', text: 'next', attachments: [], cwd: '/w', session: 's-1' }, second.reply, token(), p => p, undefined, controlsOf());
	await until(() => userMessages(child).length === 2, 'given to the same program');
	child.say({ type: 'system', subtype: 'init', session_id: 's-1' });
	child.say({ type: 'assistant', uuid: 'u5', message: { id: 'm5', content: [{ type: 'text', text: 'Next.' }] } });
	child.say({ type: 'result', subtype: 'success', session_id: 's-1' });
	await secondTurn;
	assert.equal(started.length, 1);
	assert.ok(!child.stdinEnded, 'kept, idle, for the conversation');
	assert.equal(pool.has('conv'), true);
	assert.deepEqual(second.log.filter(l => l[0] === 'tool' && l[1] === 't1').at(-1), ['tool', 't1', 'done', 'done']);
	await pool.closeAll('test over');
});
test('the user\'s Stop that keeps subagents (keepSubagentsOnStop): the lead\'s answer is interrupted, the turn goes on for its background subagent (its approvals, its end), what its model says by itself is interrupted and not shown, and the turn ends once the subagent has', async () => {
	const { readFileSync } = await import('node:fs');
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const controls = { handedOver: { pool: handed, conversation: 'conv' } };
	const first = replyLog();
	const approvals = [];
	first.reply.approve = async request => { approvals.push(request.toolId ?? request.id ?? request.name); return true; };
	let ended = false;
	const turnRun = claude.runTurn(target, { model: 'haiku', text: 'look around', attachments: [], cwd: '/w', keepSubagentsOnStop: true }, first.reply, token(), p => p, undefined, controls).then(r => { ended = true; return r; });
	await until(() => started.length === 1 && userMessages(started[0]).length === 1, 'the first message given');
	const child = started[0];
	// told in its system prompt to start subagents in the background
	const fileAt = child.args.indexOf('--append-system-prompt-file');
	assert.ok(fileAt >= 0, 'a system prompt file');
	assert.match(readFileSync(child.args[fileAt + 1], 'utf8'), /run_in_background: true/);
	startsBackgroundSubagent(child, { resultToo: false });
	await tick();
	// Stop while its model still answers: that answer is interrupted, the program kept, the turn going on
	assert.equal(controls.handOver('stop'), true);
	await until(() => interrupts(child).length === 1, 'its answer interrupted');
	child.say({ type: 'result', subtype: 'error_during_execution', session_id: 's-1' });
	await tick();
	assert.equal(ended, false, 'the turn goes on for its subagent');
	assert.equal(handed.size, 0, 'nothing handed to a later turn');
	// the subagent asks an approval: the turn still answers it
	child.say({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/w/a.txt', content: 'x' }, tool_use_id: 'sw1' } });
	child.say({ type: 'assistant', parent_tool_use_id: 't1', message: { id: 's1', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Found a.ts.' }] } });
	await until(() => child.sent.some(m => m.type === 'control_response' && m.response?.request_id === 'p1'), 'the approval answered');
	assert.ok(first.log.some(l => l[0] === 'text' && l[1] === 'Found a.ts.' && l[2] === 't1'), 'the subagent\'s words still shown');
	// its subagent ends; Claude Code answers by itself: interrupted at once, once, not shown
	child.say({ type: 'system', subtype: 'task_notification', task_id: 'task-1', tool_use_id: 't1', status: 'completed', summary: 'a.ts is there.' });
	child.say({ type: 'stream_event', event: { type: 'message_start' } });
	child.say({ type: 'assistant', uuid: 'u9', message: { id: 'm9', content: [{ type: 'text', text: 'It found a.ts, so next I will...' }] } });
	await tick();
	assert.equal(interrupts(child).length, 2, 'the answer it started by itself is interrupted, once');
	assert.ok(!first.log.some(l => l[0] === 'text' && String(l[1]).includes('next I will')), 'what its model said by itself is not shown');
	assert.deepEqual(first.log.filter(l => l[0] === 'tool' && l[1] === 't1').at(-1), ['tool', 't1', 'done', 'a.ts is there.'], 'the subagent ends with its report, in this turn');
	child.say({ type: 'result', subtype: 'error_during_execution', session_id: 's-1' });
	const result = await turnRun;
	assert.deepEqual([result.error, result.working, result.session], [undefined, undefined, 's-1'], 'ended with no error, nothing left working');
	// a second Stop while lingering is no new interrupt
	assert.equal(interrupts(child).length, 2);
});
test('lingering after Stop, a new message comes: the turn hands over to it as for a new message', async () => {
	const handed = new HandedOverProcesses({ idleMs: 60_000 });
	const { started, target } = launcher();
	const controls = { handedOver: { pool: handed, conversation: 'conv' } };
	const turnRun = claude.runTurn(target, { model: 'haiku', text: 'look around', attachments: [], cwd: '/w', keepSubagentsOnStop: true }, replyLog().reply, token(), p => p, undefined, controls);
	await until(() => started.length === 1 && userMessages(started[0]).length === 1, 'the first message given');
	const child = started[0];
	startsBackgroundSubagent(child);
	await tick();
	assert.equal(controls.handOver('stop'), true);
	assert.equal(interrupts(child).length, 0, 'its answer was over: nothing to interrupt');
	assert.equal(controls.handOver('message'), true, 'a new message hands it over');
	const result = await turnRun;
	assert.deepEqual(result.working, ['t1']);
	assert.equal(handed.size, 1, 'its program waits for the new message\'s turn');
	child.end(0);
});
test('a Stop that keeps subagents is off: no system note of it; a teammate never gets one', async () => {
	const { started, target } = launcher();
	const run = turn => { void claude.runTurn(target, { model: 'haiku', text: 'hi', attachments: [], cwd: '/w', ...turn }, replyLog().reply, token(), p => p, undefined, {}); };
	run({});
	run({ keepSubagentsOnStop: true, teammate: true });
	await until(() => started.length === 2, 'both started');
	for (const child of started) {
		assert.ok(!child.args.includes('--append-system-prompt-file'), 'no system prompt file');
		child.end(0);
	}
});
