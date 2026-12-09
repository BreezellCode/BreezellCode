// A turn of Antigravity CLI against a fake process: what goes in (its arguments, the rules of the run, the MCP
// server it is given, the message), what comes out of its stream (words as they are written, its tool calls and
// their results, what each model request used, the end), and Breezell's tools as it calls them (asked about on
// their row, run, refused). No real agy runs here; the event shapes are agy 1.5.17's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fakeChild } from './fake-child.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-agyturn-'));
await esbuild.build({ entryPoints: [join(root, 'src/agents/antigravity/index.ts'), join(root, 'src/core/causalRuntime.ts')], bundle: true, platform: 'node', format: 'cjs', outdir: out, logLevel: 'silent' });
const agy = require(join(out, 'agents/antigravity/index.js'));
const causalRuntime = require(join(out, 'core/causalRuntime.js'));
test.after(() => rmSync(out, { recursive: true, force: true }));

const schema = { type: 'object', properties: {}, required: [] };
const TOOLS = [
	{ name: 'run_terminal_cmd', inputSchema: schema, shell: 'linux | bash' },
	{ name: 'await', inputSchema: schema },
	{ name: 'edit_file', inputSchema: schema },
	{ name: 'write_to_file', inputSchema: schema },
	{ name: 'memories_recall', inputSchema: schema },
	{ name: 'ask_question', inputSchema: { type: 'object', properties: { questions: { type: 'array' } }, required: ['questions'] } },
	{ name: 'update_plan', inputSchema: schema },
	{ name: 'mcp_github_search', inputSchema: schema, mcpServer: 'github', mcpTool: 'search_issues', description: 'Search issues.' },
];

/**
 * A reply that keeps what it was told (`order`: all of it, in order), and answers approvals as the test says.
 * `told`: a Breezell that takes a thought told after (thinkingStarted).
 */
function recorder(approve = () => true, told = false) {
	const log = { text: [], tools: [], sessions: [], usage: [], approvals: [], compactions: [], order: [] };
	return {
		log,
		reply: {
			text: (t, parent) => { log.text.push(parent ? [t, parent] : t); log.order.push(`text ${t}${parent ? ` <${parent}>` : ''}`); },
			reasoning: (t, parent) => log.order.push(`reasoning ${t}${parent ? ` <${parent}>` : ''}`),
			thinking: tokens => log.order.push(`thinking ${tokens}`),
			...(told ? { thinkingStarted: () => log.order.push('thinkingStarted') } : {}),
			tool: t => { log.tools.push(JSON.parse(JSON.stringify(t))); log.order.push(`tool ${t.id} ${t.status}${t.parent ? ` <${t.parent}>` : ''}`); },
			session: id => log.sessions.push(id),
			usage: u => log.usage.push(u),
			compaction: c => { log.compactions.push(c); log.order.push(`compaction ${c.phase} ${c.trigger}`); },
			approve: async request => { log.approvals.push(request); return approve(request); },
		},
	};
}

const token = () => {
	const listeners = [];
	return { isCancellationRequested: false, onCancellationRequested(l) { listeners.push(l); return { dispose() { } }; }, cancel() { this.isCancellationRequested = true; listeners.forEach(l => l()); } };
};

/** One turn against a fake agy: the process it starts, the arguments, what Breezell's tools were asked to run. */
function setup({ turn = {}, approve, tools = TOOLS, stallMs, toolPathOf, told, transcripts, thoughtWaitMs, followMs, modelIdOf, liveSteps, liveMs, ownMcpTold, result, hook, texts, callTool, readable, safeReadRoots, approvedReads, compactWaitMs, causal, entanglementTold } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agyconv-'));
	const folders = { tools: { local: join(dir, 'tools'), agent: join(dir, 'tools') }, attachments: { local: join(dir, 'attachments'), agent: join(dir, 'attachments') } };
	const child = fakeChild();
	/** The programs it starts, in order: the first is `child`; a later one is made when it starts, or before by the test. */
	const children = [child];
	const childAt = i => children[i] ??= fakeChild();
	const started = [];
	const target = { where: 'native', path: '/home/u/.local/bin/agy', configDir: async () => undefined, ask: async () => ({ code: 0, stdout: '', stderr: '' }), start: (args, cwd) => { started.push({ args, cwd }); return childAt(started.length - 1); } };
	const ran = [];
	const served = { answer: undefined, disposed: false };
	const run = {
		folders,
		model: 'gemini-4-hydrogen-high',
		// `hook`: the bridge gives agy's hook for its own MCP calls (approvals.ts), and the endpoint it asks.
		serve: async answer => { served.answer = answer; return { entry: { serverUrl: 'http://127.0.0.1:1234/mcp/abc', headers: { Authorization: 'Bearer secret' } }, ...(hook ? { endpoint: { url: 'http://127.0.0.1:1234/mcp/abc', token: 'secret' } } : {}), dispose: () => { served.disposed = true; } }; },
		...(hook ? { hook: { command: address => `run-hook ${address}` } } : {}),
		...(texts ? { texts } : {}),
		...(transcripts ? { transcriptOf: conversation => transcripts[conversation] } : {}),
		...(thoughtWaitMs !== undefined ? { thoughtWaitMs } : {}),
		...(followMs !== undefined ? { followMs } : {}),
		...(modelIdOf ? { modelIdOf } : {}),
		...(liveSteps ? { liveStepsOf: conversation => liveSteps[conversation] } : {}),
		...(liveMs !== undefined ? { liveMs } : {}),
		...(ownMcpTold ? { ownMcpTold } : {}),
		...(readable ? { readable: readable(folders) } : {}),
		...(safeReadRoots ? { safeReadRoots } : {}),
		...(approvedReads ? { approvedReads } : {}),
		...(compactWaitMs !== undefined ? { compactWaitMs } : {}),
	};
	const controls = {
		breezellTools: tools,
		callBreezellTool: async (name, input, id) => { ran.push([name, input, id]); return callTool ? callTool(name, input, id) : result?.(name) ?? (name === 'ask_question' ? { text: 'The user answered: Tabs', answers: [{ question_id: 'q1', selected: ['Tabs'] }] } : name === 'memories_recall' ? { text: '2 memories', resultType: 'search', count: 2 } : { text: `${name} done` }); },
		...(stallMs ? { stallMs } : {}),
		...(causal ? { causal } : {}),
		...(entanglementTold !== undefined ? { entanglementTold } : {}),
	};
	const { reply, log } = recorder(approve, told);
	const cancel = token();
	const files = { uriOf: p => `file://${p}`, textOf: async () => undefined, ...(toolPathOf ? { toolPathOf } : {}) };
	const t = { model: 'gemini-4-hydrogen', text: 'Fix the login bug', attachments: [], cwd: '/proj', ...turn };
	const done = agy.runAgyTurn(target, t, reply, cancel, p => p, run, files, controls);
	return { child, children, childAt, started, ran, served, log, cancel, done, folders, dir, config: () => JSON.parse(readFileSync(join(folders.tools.local, '.agents', 'mcp_config.json'), 'utf8')) };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
/** Until agy was started and given its message (the turn writes its folder first). */
const startedOf = async s => { for (let i = 0; i < 500 && !s.child.sent.length; i++) { await new Promise(resolve => setTimeout(resolve, 5)); } assert.ok(s.child.sent.length, 'agy started'); };
const step = (child, s) => child.say({ event: 'step_update', step_update: { conversation_id: 'c1', ...s } });

test('a Breezell without the newer tools (1.4.6991): nothing agy is told names a tool it is not offered', async () => {
	const s = setup({ tools: [...TOOLS, ...['read_lint_errors', 'find_symbol', 'breezell_lsp_find_definition'].map(name => ({ name, inputSchema: schema }))] });
	await startedOf(s);
	const listed = await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	const told = [s.child.sent[0].message.content, ...listed.result.tools.map(t => `${t.name} ${t.description}`)].join('\n');
	assert.match(told, /edit_file and write_to_file/);
	assert.deepEqual(['run_script', 'delete_file_or_folder', 'rename_file_or_folder', 'update_memory', 'find_setting', 'list_user_terminals', 'read_user_terminal'].filter(name => told.includes(name)), []);
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('a new conversation: its arguments, the rules of the run, Breezell\'s MCP server in its own folder, and the message', async () => {
	const s = setup({ turn: { rules: 'Indent with tabs.' } });
	await startedOf(s);
	const [{ args, cwd }] = s.started;
	assert.equal(cwd, '/proj');
	assert.deepEqual(args.slice(0, 6), ['--input-format', 'stream-json', '--output-format', 'stream-json', '--print=', '--disable-slash-commands']);
	assert.deepEqual(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2), ['--add-dir', s.folders.tools.agent]);
	assert.deepEqual(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2), ['--model', 'gemini-4-hydrogen-high']);
	assert.ok(!args.includes('--conversation'), 'a new conversation');
	const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
	assert.deepEqual(settings.permissions.deny.slice(0, 2), ['command(*)', 'write_file(*)'], 'its own writing and commands are Breezell\'s');
	assert.ok(settings.permissions.deny.includes(`read_file(${s.folders.tools.agent}/)`), 'its folder of Breezell\'s settings fenced off');
	assert.ok(settings.permissions.allow.includes('mcp(breezell/*)'));

	// the MCP server: in the conversation's own folder, no time limit (an approval may wait), Breezell's main tools loaded at the start
	const server = s.config().mcpServers.breezell;
	assert.deepEqual([server.serverUrl, server.headers, server.timeoutSeconds], ['http://127.0.0.1:1234/mcp/abc', { Authorization: 'Bearer secret' }, -1]);
	assert.deepEqual(Object.keys(server.tools).sort(), ['ask_question', 'await', 'edit_file', 'run_terminal_cmd', 'write_to_file']);
	assert.ok(Object.values(server.tools).every(t => t.eager === true));

	// the message: how it works in Breezell, the user's rules, then what the user wrote
	const [message] = s.child.sent;
	assert.equal(message.event, 'user');
	const content = message.message.content;
	assert.match(content, /^<breezell-session>\n/);
	assert.match(content, /run shell commands with the breezell tool run_terminal_cmd/);
	assert.match(content, new RegExp(`The folder ${s.folders.tools.agent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} only holds Breezell's connection settings`));
	assert.match(content, /<breezell-rules>\nThe user set these rules in Breezell[^]*Indent with tabs\.\n<\/breezell-rules>/);
	assert.match(content, /Fix the login bug$/);

	// its stream: the session, its words as they come, its own reads as Breezell's, its own writes and commands never shown
	s.child.say({ event: 'init', conversation_id: 'c1', init: { cwd: '/proj', tools: ['view_file'], permission_mode: 'request-review' } });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	step(s.child, { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Looking at ' });
	step(s.child, { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'the code.' });
	step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response', duration_seconds: 2.9, usage: { input_tokens: 12101, output_tokens: 91, thinking_tokens: 43, cache_read_tokens: 0, total_tokens: 12192 } });
	step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/login.ts' } } });
	step(s.child, { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/login.ts' }, output: 'export const login = 1;' } });
	step(s.child, { step_index: 3, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' }, error: { type: 'TOOL_ERROR', message: 'Matches user-configured deny rule.' } } });
	step(s.child, { step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: 'Done.\n', usage: { input_tokens: 2182, output_tokens: 253, thinking_tokens: 166, cache_read_tokens: 11205, total_tokens: 2435 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'Done.\n', num_turns: 1 } });
	await settle();
	assert.ok(s.child.stdinEnded, 'the turn told, its input closes');
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.sessions, ['c1']);
	assert.deepEqual(s.log.text, ['Looking at ', 'the code.', 'Done.\n']);
	assert.deepEqual(s.log.tools.map(t => [t.id, t.name, t.status, t.view?.kind, t.view?.uri, t.output]), [
		['c1:2', 'read_file', 'running', 'read', 'file:///proj/login.ts', undefined],
		['c1:2', 'read_file', 'done', 'read', 'file:///proj/login.ts', 'export const login = 1;'],
	], 'its refused command never shows');
	assert.deepEqual(s.log.usage, [
		{ context: { tokens: 12101 }, models: [{ model: 'gemini-4-hydrogen-high', inputTokens: 12101, outputTokens: 91, cacheReadTokens: 0, cacheWriteTokens: 0 }] },
		{ context: { tokens: 13387 }, models: [{ model: 'gemini-4-hydrogen-high', inputTokens: 2182, outputTokens: 253, cacheReadTokens: 11205, cacheWriteTokens: 0 }] },
	]);
	assert.ok(s.served.disposed, 'its MCP server closes with the turn');
	rmSync(s.dir, { recursive: true, force: true });
});

test('Breezell\'s tools as agy calls them: an edit asked about on its row then run, a refused one not run, a lookup and a question run without asking', async () => {
	const s = setup({ approve: request => request.input.uri !== '/proj/no.ts' });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	const call = (id, name, args, stepIndex) => s.served.answer({ jsonrpc: '2.0', id, method: 'tools/call', params: { _meta: { 'antigravity.google/conversation_id': 'c1', progressToken: `0095fa79:${stepIndex}` }, name, arguments: args } });
	const listed = await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	assert.deepEqual(listed.result.tools.map(t => t.name), ['run_terminal_cmd', 'await', 'edit_file', 'write_to_file', 'memories_recall', 'github__search_issues', 'ask_question']);
	assert.match(listed.result.tools[0].description, /Commands run in: linux \| bash\.$/);

	// the stream tells the call as it starts; the approval card goes with that row
	step(s.child, { step_index: 5, state: 'ACTIVE', step_type: 'tool', tool_name: 'mcp_breezell_edit_file', tool_info: { name: 'mcp_breezell_edit_file', parameters: { uri: '/proj/login.ts', old_string: 'a', new_string: 'b' } } });
	const edited = await call(2, 'edit_file', { uri: '/proj/login.ts', old_string: 'a', new_string: 'b' }, 5);
	assert.deepEqual(edited.result, { content: [{ type: 'text', text: 'edit_file done' }] });
	assert.deepEqual(s.log.approvals.map(a => [a.toolId, a.name, a.kind, a.view?.kind, a.view?.uri, a.title]), [['c1:5', 'mcp_breezell_edit_file', 'edit', 'edit', 'file:///proj/login.ts', '/proj/login.ts']]);
	assert.deepEqual(s.ran[0], ['edit_file', { uri: '/proj/login.ts', old_string: 'a', new_string: 'b' }, 'c1:5'], 'run with its row\'s id');

	const refused = await call(3, 'write_to_file', { uri: '/proj/no.ts', content: 'x' }, 6);
	assert.deepEqual(refused.result, { content: [{ type: 'text', text: 'The user did not allow this in Breezell.' }], isError: true });
	assert.equal(s.ran.length, 1, 'refused: not run');
	assert.deepEqual(s.log.tools.find(t => t.id === 'c1:6')?.status, 'running', 'told first, so its card has a row');

	await call(4, 'memories_recall', { query: 'login' }, 7);
	assert.equal(s.log.tools.find(t => t.id === 'c1:7')?.status, 'running', 'unasked Breezell tools also open their row before callBreezellTool so native cards always bind');
	await call(5, 'ask_question', { questions: [{ id: 'q1', question: 'Tabs or spaces?', options: [{ id: 'a', label: 'Tabs' }, { id: 'b', label: 'Spaces' }], allow_multiple: false }] }, 8);
	const mcp = await call(6, 'github__search_issues', { q: 'bug' }, 9);
	assert.deepEqual(s.ran.slice(1).map(r => [r[0], r[2]]), [['memories_recall', 'c1:7'], ['ask_question', 'c1:8'], ['mcp_github_search', 'c1:9']]);
	assert.equal(mcp.result.content[0].text, 'mcp_github_search done');
	assert.deepEqual(s.log.approvals.slice(1).map(a => [a.toolId, a.kind, a.view]), [['c1:6', 'edit', { kind: 'create', path: '/proj/no.ts', uri: 'file:///proj/no.ts', content: 'x' }], ['c1:9', 'other', { kind: 'mcp', server: 'github', tool: 'search_issues' }]], 'a lookup and a question are not asked about');

	// the lookup's row says how many it found, as the call returned them
	step(s.child, { step_index: 7, state: 'DONE', step_type: 'tool', tool_name: 'mcp_breezell_memories_recall', tool_info: { name: 'mcp_breezell_memories_recall', parameters: { query: 'login' }, output: '2 memories' } });
	await settle();
	assert.deepEqual(s.log.tools.at(-1).view, { kind: 'memories', query: 'login', resultType: 'search', count: 2 });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('Breezell\'s memory lookup loaded at the start when Breezell asks for it (its memory boost)', async () => {
	const s = setup({ tools: TOOLS.map(t => t.name === 'memories_recall' ? { ...t, loadAtStart: true } : t) });
	await startedOf(s);
	assert.equal(s.config().mcpServers.breezell.tools.memories_recall?.eager, true);
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('Plan mode: the plan goes to Breezell\'s plan card, and the message says to plan and change nothing', async () => {
	const s = setup({ turn: { mode: 'plan' }, tools: TOOLS.filter(t => !['run_terminal_cmd', 'edit_file', 'write_to_file', 'await'].includes(t.name)) });
	await startedOf(s);
	assert.match(s.child.sent[0].message.content, /Breezell is in Plan mode for this message[^]*update_plan/);
	const listed = await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	assert.ok(listed.result.tools.some(t => t.name === 'update_plan'));
	assert.ok(s.config().mcpServers.breezell.tools.update_plan.eager);
	const shown = await s.served.answer({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'update_plan', arguments: { markdown: '# Fix login\n\n1. Read the code\n2. Change the check' } } });
	assert.match(shown.result.content[0].text, /^Breezell shows your plan to the user as a plan card/);
	assert.deepEqual(s.ran, [['update_plan', { title: 'Fix login', markdown: '# Fix login\n\n1. Read the code\n2. Change the check', plan: [{ step: 'Read the code' }, { step: 'Change the check' }] }, undefined]]);
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('going on in its conversation: --conversation, no session note again, changed rules told once', async () => {
	const s = setup({ turn: { session: 'c1', rules: 'Use spaces now.' } });
	await startedOf(s);
	const args = s.started[0].args;
	assert.deepEqual(args.slice(args.indexOf('--conversation'), args.indexOf('--conversation') + 2), ['--conversation', 'c1']);
	const content = s.child.sent[0].message.content;
	assert.doesNotMatch(content, /<breezell-session>/);
	assert.match(content, /The user changed their rules in Breezell[^]*Use spaces now\./);
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	rmSync(s.dir, { recursive: true, force: true });
});

test('a model error is one Breezell sends on; stopping is no error; a run that goes silent stops as stalled', async () => {
	const failed = setup();
	await startedOf(failed);
	failed.child.say({ event: 'init', conversation_id: 'c2', init: {} });
	failed.child.say({ event: 'result', result: { conversation_id: 'c2', status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exceeded for model', finished_reason: 'error' } });
	failed.child.end(3);
	assert.deepEqual(await failed.done, { session: 'c2', error: 'RESOURCE_EXHAUSTED: quota exceeded for model', apiError: 'rate_limit' });

	const stopped = setup();
	await startedOf(stopped);
	const signals = [];
	stopped.child.kill = signal => { signals.push(signal); };
	stopped.child.say({ event: 'init', conversation_id: 'c3', init: {} });
	stopped.cancel.cancel();
	assert.deepEqual(signals, ['SIGINT'], 'asked to stop as Ctrl+C asks it');
	stopped.child.say({ event: 'result', result: { conversation_id: 'c3', status: 'INTERRUPTED' } });
	stopped.child.end(130);
	assert.deepEqual(await stopped.done, { session: 'c3' });

	const silent = setup({ stallMs: 40 });
	await startedOf(silent);
	silent.child.kill = () => { silent.child.end(1); };
	assert.deepEqual(await silent.done, { error: 'No answer from the model for 0 s.', apiError: 'stalled' });

	const broken = setup();
	await startedOf(broken);
	broken.child.stderr.write('error: failed to decode stream input: unexpected EOF\n');
	broken.child.end(1);
	assert.deepEqual(await broken.done, { error: 'Antigravity CLI exited with code 1: error: failed to decode stream input: unexpected EOF', apiError: 'unknown' });
	for (const each of [failed, stopped, silent, broken]) {
		rmSync(each.dir, { recursive: true, force: true });
	}
});

test('a picture attached in Breezell: saved where agy may read it, and named in the message as a file', async () => {
	const s = setup({ turn: { attachments: [{ name: 'screen shot.png', kind: 'image', data: { mimeType: 'image/png', base64: Buffer.from('png!').toString('base64') } }, { name: 'notes.md', kind: 'file', path: '/elsewhere/notes.md' }] } });
	await startedOf(s);
	const [savedName] = readdirSync(s.folders.attachments.local);
	assert.match(savedName, /^[0-9a-z]+-1-screen_shot\.png$/, 'under the turn\'s own name: an earlier message\'s picture stays what it was');
	const saved = join(s.folders.attachments.local, savedName);
	assert.ok(existsSync(saved));
	assert.equal(readFileSync(saved, 'utf8'), 'png!');
	const content = s.child.sent[0].message.content;
	assert.match(content, new RegExp(`- File: ${saved.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
	assert.match(content, /- File: \/elsewhere\/notes\.md/);
	const settings = JSON.parse(s.started[0].args[s.started[0].args.indexOf('--settings') + 1]);
	assert.ok(settings.permissions.allow.includes(`read_file(${s.folders.attachments.agent}/)`));
	assert.ok(settings.permissions.allow.includes('read_file(/elsewhere/notes.md)'), 'a file attached from outside the project: readable');
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('a script of Breezell\'s tool calls: one that writes is asked about as a change, one that only reads runs, and the paths it takes are told', async () => {
	const s = setup({ tools: [...TOOLS, { name: 'run_script', inputSchema: schema }], toolPathOf: p => p.startsWith('/mnt/c/') ? `C:\\${p.slice(7).replace(/\//g, '\\')}` : `\\\\wsl.localhost\\Ubuntu${p.replace(/\//g, '\\')}`, approve: request => request.input.explanation !== 'Not this' });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: { cwd: '/proj', tools: [] } });
	const call = (id, args, stepIndex) => s.served.answer({ jsonrpc: '2.0', id, method: 'tools/call', params: { _meta: { 'antigravity.google/conversation_id': 'c1', progressToken: `0095fa79:${stepIndex}` }, name: 'run_script', arguments: args } });
	const listed = await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	assert.match(listed.result.tools.find(t => t.name === 'run_script').description, /\/mnt\/c\/app\/a\.ts is C:\/app\/a\.ts, \/home\/me\/a\.ts is \/\/wsl\.localhost\/Ubuntu\/home\/me\/a\.ts\.$/);
	assert.equal(s.config().mcpServers.breezell.tools.run_script, undefined, 'lazy on local workspaces so agy\'s 20k eager budget stays free for core edit/terminal tools');
	await call(2, { script: 'return await tools.read({ path: "a.ts" })' }, 3);
	await call(3, { explanation: 'Rename it', script: 'await tools.edit_file({})' }, 4);
	const refused = await call(4, { explanation: 'Not this', script: 'await tools.write_to_file({})' }, 5);
	assert.equal(refused.result.isError, true);
	assert.deepEqual(s.log.approvals.map(r => [r.toolId, r.kind, r.title, r.view.kind]), [['c1:4', 'edit', 'Rename it', 'script'], ['c1:5', 'edit', 'Not this', 'script']]);
	assert.deepEqual(s.ran.map(([name, , id]) => [name, id]), [['run_script', 'c1:3'], ['run_script', 'c1:4']]);
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
});

test('an agy in WSL on a folder of this computer: Breezell\'s tools get the file as this computer names it', async () => {
	const s = setup({ toolPathOf: p => p.startsWith('/mnt/c/') ? `C:\\${p.slice(7).replace(/\//g, '\\')}` : undefined });
	await startedOf(s);
	await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit_file', arguments: { uri: '/mnt/c/proj/login.ts', old_string: 'a', new_string: 'b' } } });
	assert.deepEqual(s.ran[0][1], { uri: 'C:\\proj\\login.ts', old_string: 'a', new_string: 'b' });
	assert.equal(s.log.approvals[0].view.path, '/mnt/c/proj/login.ts', 'its row and card show the agent\'s own name of it');
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('Breezell\'s tools its own model has, called by an agy in WSL: not asked about here, every file they name as this computer names it, a screenshot a picture', async () => {
	const names = ['delete_file_or_folder', 'rename_file_or_folder', 'browser', 'db'];
	const s = setup({ tools: [...TOOLS, ...names.map(name => ({ name, inputSchema: schema, description: `Commands of ${name}.` }))], toolPathOf: p => p.startsWith('/mnt/c/') ? `C:\\${p.slice(7).replace(/\//g, '\\')}` : undefined, result: name => name === 'browser' ? { text: 'shot', images: [{ mediaType: 'image/png', data: 'iVBO' }] } : undefined });
	await startedOf(s);
	const call = (id, name, args) => s.served.answer({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
	await call(1, 'delete_file_or_folder', { uri: '/mnt/c/proj/old.ts' });
	await call(2, 'rename_file_or_folder', { old_uri: '/mnt/c/proj/a.ts', new_uri: '/mnt/c/proj/b.ts' });
	const shot = await call(3, 'browser', { command: 'screenshot', save_to: '/mnt/c/proj/.tmp/now.png' });
	await call(4, 'browser', { command: 'upload_file', paths: ['/mnt/c/proj/a.png', 'C:/proj/b.png'], ref: 3 });
	await call(5, 'browser', { command: 'navigate', url: 'file:///mnt/c/proj/my%20page.html' });
	await call(6, 'browser', { command: 'navigate', url: 'http://localhost:3000/mnt/c/x' });
	await call(7, 'browser', { command: 'navigate', url: 'file:///C:/proj/index.html' });
	await call(8, 'db', { command: 'query_file', uri: '/mnt/c/proj/app.db', sql: 'SELECT 1' });
	await call(9, 'db', { command: 'create_connection', connection_name: 'Main', database: 'app', tls_ca_path: '/mnt/c/certs/ca.pem' });
	assert.deepEqual(s.ran.map(([, input]) => input), [
		{ uri: 'C:\\proj\\old.ts' },
		{ old_uri: 'C:\\proj\\a.ts', new_uri: 'C:\\proj\\b.ts' },
		{ command: 'screenshot', save_to: 'C:\\proj\\.tmp\\now.png' },
		{ command: 'upload_file', paths: ['C:\\proj\\a.png', 'C:/proj/b.png'], ref: 3 },
		{ command: 'navigate', url: 'C:\\proj\\my page.html' },
		{ command: 'navigate', url: 'http://localhost:3000/mnt/c/x' },
		{ command: 'navigate', url: 'file:///C:/proj/index.html' },
		{ command: 'query_file', uri: 'C:\\proj\\app.db', sql: 'SELECT 1' },
		{ command: 'create_connection', connection_name: 'Main', database: 'app', tls_ca_path: 'C:\\certs\\ca.pem' },
	]);
	assert.deepEqual(s.log.approvals, []);
	assert.deepEqual(shot.result, { content: [{ type: 'text', text: 'shot' }, { type: 'image', data: 'iVBO', mimeType: 'image/png' }] });
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('a call\'s id as its stream names its step; model errors by their words', () => {
	assert.equal(agy.agyCallIdOf({ _meta: { 'antigravity.google/conversation_id': 'c1', progressToken: '0095fa79-d144:4' } }), 'c1:4');
	assert.equal(agy.agyCallIdOf({ _meta: { progressToken: 'x:4' } }), undefined);
	assert.equal(agy.agyCallIdOf(undefined), undefined);
	assert.equal(agy.agyApiErrorOf('429 Too Many Requests'), 'rate_limit');
	assert.equal(agy.agyApiErrorOf('the model is overloaded, try again later'), 'overloaded');
	assert.equal(agy.agyApiErrorOf('connection reset by peer'), 'unknown');
	assert.equal(agy.agyApiErrorOf('stream input message is missing the "event" field'), undefined);
});

const transcriptLine = step => `${JSON.stringify(step)}\n`;
const later = ms => new Promise(resolve => setTimeout(resolve, ms));

test('its model\'s thoughts, where Breezell takes them told after: "Thinking" from each of its requests, the size before its calls, the text as agy writes it down', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agytranscript-'));
	const file = join(dir, 'transcript_full.jsonl');
	// What the conversation's earlier turns left there is not this turn's.
	writeFileSync(file, transcriptLine({ step_index: 11, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'An old thought.', content: '' }));
	const s = setup({ told: true, transcripts: { c1: file } });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	await settle();
	step(s.child, { step_index: 10, state: 'DONE', step_type: 'user_input' });
	// A request that calls a tool: its size once it is done; its call waits for its text, written down a moment after.
	step(s.child, { step_index: 11, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 100, output_tokens: 50, thinking_tokens: 40 } });
	step(s.child, { step_index: 12, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' } } });
	step(s.child, { step_index: 12, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' }, output: 'x' } });
	await later(80);
	assert.deepEqual(s.log.order, ['thinkingStarted', 'thinking 40'], 'its call waits for its thought');
	appendFileSync(file, transcriptLine({ step_index: 11, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: '**Reading**\n\nThe file first.\n\n', content: '' }) + transcriptLine({ step_index: 12, type: 'GENERIC', status: 'DONE', content: 'x' }));
	// Its answer: its words, then its thought once the step is written down (in two writes, cut inside a character).
	step(s.child, { step_index: 13, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Done.' });
	step(s.child, { step_index: 13, state: 'DONE', step_type: 'agent_response', text_delta: '\n', usage: { input_tokens: 120, output_tokens: 30, thinking_tokens: 20 } });
	const last = Buffer.from(transcriptLine({ step_index: 13, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: '數一數。', content: 'Done.\n' }));
	const cut = last.indexOf(Buffer.from('數')) + 1;
	await later(50);
	appendFileSync(file, last.subarray(0, cut));
	await later(60);
	appendFileSync(file, last.subarray(cut));
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.order, [
		'thinkingStarted', 'thinking 40', 'reasoning **Reading**\n\nThe file first.',
		'tool c1:12 running', 'tool c1:12 done', 'thinkingStarted',
		'text Done.', 'text \n', 'reasoning 數一數。',
	]);
	rmSync(dir, { recursive: true, force: true });
	rmSync(s.dir, { recursive: true, force: true });
});

/** agy's record of a conversation as the turn reads it: its model steps as the test writes them, what was asked. */
function fakeRecord() {
	const record = { steps: new Map(), reads: [], disposed: false };
	record.read = async from => { record.reads.push(from); return new Map([...record.steps].filter(([index]) => index >= from)); };
	record.dispose = () => { record.disposed = true; };
	record.write = (index, thinking, text = '') => record.steps.set(index, { thinking, text });
	return record;
}

for (const hook of [false, true]) {
	test(`${hook ? 'an MCP approval hook' : 'a question'} waits for queued thoughts before asking, without holding up discovery or later stream events`, async t => {
		let entered;
		const asking = new Promise(resolve => { entered = resolve; });
		let release;
		const answered = new Promise(resolve => { release = resolve; });
		const transcripts = {};
		const waitForAnswer = async () => { s.log.order.push('asking'); entered(); await answered; return true; };
		const s = setup({ told: true, transcripts, thoughtWaitMs: 1000, hook,
			approve: waitForAnswer,
			callTool: async () => { await waitForAnswer(); return { text: 'The user answered: Tabs' }; },
		});
		t.after(async () => { release(); s.cancel.cancel(); s.child.end(0); await s.done; rmSync(s.dir, { recursive: true, force: true }); });
		const file = transcripts.c1 = join(s.dir, 'transcript_full.jsonl');
		writeFileSync(file, '');
		await startedOf(s);
		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
		step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response', usage: { thinking_tokens: 40 } });
		for (let i = 0; i < 100 && !s.log.order.includes('thinking 40'); i++) await later(5);
		assert.ok(s.log.order.includes('thinking 40'), 'the stream is waiting for the preceding thought');
		const pending = s.served.answer({ id: 2, method: hook ? 'breezell/agyHook' : 'tools/call', params: hook
			? hookCall(2, { name: 'mcp_probe_ping', args: {} })
			: { name: 'ask_question', arguments: { questions: [] }, _meta: { 'antigravity.google/conversation_id': 'c1', progressToken: 'stream:2' } },
		});
		const listed = await s.served.answer({ id: 3, method: 'tools/list' });
		assert.ok(listed.result.tools.length, 'discovery does not wait for the stream');
		await later(30);
		assert.equal(s.log.order.includes('asking'), false, 'no card before the queued thought');
		appendFileSync(file, transcriptLine({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'Choose first.', content: '' }));
		await asking;
		assert.ok(s.log.order.indexOf('reasoning Choose first.') < s.log.order.indexOf('asking'));
		// An outstanding answer must not become part of the stream queue itself.
		step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: hook ? 'mcp_probe_ping' : 'mcp_breezell_ask_question', tool_info: { parameters: {} } });
		await settle();
		assert.ok(s.log.tools.some(row => row.id === 'c1:2' && row.status === 'running'));
		release();
		const response = await pending;
		assert.equal(hook ? response.result.decision : response.result.content[0].text, hook ? 'auto_approve' : 'The user answered: Tabs');
		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
		s.child.end(0);
		assert.deepEqual(await s.done, { session: 'c1' });
	});
}

test('live thoughts pause while a question waits even before its stream tool event arrives', async t => {
	const record = fakeRecord();
	let entered;
	const asking = new Promise(resolve => { entered = resolve; });
	let release;
	const answered = new Promise(resolve => { release = resolve; });
	const s = setup({ told: true, liveSteps: { c1: record }, liveMs: 5,
		callTool: async () => { entered(); await answered; return { text: 'Tabs' }; },
	});
	t.after(async () => { release(); s.cancel.cancel(); s.child.end(0); await s.done; rmSync(s.dir, { recursive: true, force: true }); });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	await later(30);
	const pending = s.served.answer({ id: 2, method: 'tools/call', params: { name: 'ask_question', arguments: { questions: [] } } });
	await asking;
	const reads = record.reads.length;
	record.write(1, 'A thought written late.');
	await later(40);
	assert.equal(record.reads.length, reads, 'the MCP call, not just a stream tool event, pauses polling');
	assert.ok(!s.log.order.some(event => event.startsWith('reasoning ')));
	release();
	await pending;
	await later(30);
	assert.ok(record.reads.length > reads, 'polling resumes after the answer');
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
});

test('its model\'s thoughts as they are written (agy\'s record of the conversation): told as they grow, the transcript only the rest; not while a call runs; its words wait for what is written', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agytranscript-'));
	const file = join(dir, 'transcript_full.jsonl');
	writeFileSync(file, '');
	const record = fakeRecord();
	// A step of the conversation's earlier turns: not this turn's.
	record.write(9, 'An old thought.');
	const s = setup({ told: true, transcripts: { c1: file }, liveSteps: { c1: record }, liveMs: 5 });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 10, state: 'ACTIVE', step_type: 'user_input' });
	step(s.child, { step_index: 10, state: 'DONE', step_type: 'user_input' });
	await later(30);
	assert.ok(record.reads.length && record.reads.every(from => from === 11), 'only the steps after its message');
	record.write(11, '  **Reading**\n');
	await later(30);
	record.write(11, '  **Reading**\n\nThe file first.');
	await later(30);
	assert.deepEqual(s.log.order, ['thinkingStarted', 'reasoning **Reading**', 'reasoning \n\nThe file first.']);
	// Done: its transcript line says all of it; only what was not shown yet is told.
	appendFileSync(file, transcriptLine({ step_index: 11, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: '**Reading**\n\nThe file first. Then b.ts.\n', content: '' }));
	step(s.child, { step_index: 11, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 100, output_tokens: 50, thinking_tokens: 40 } });
	step(s.child, { step_index: 12, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' } } });
	await later(30);
	// Its call runs: not read meanwhile.
	const readsBefore = record.reads.length;
	await later(40);
	assert.equal(record.reads.length, readsBefore, 'not read while its call runs');
	step(s.child, { step_index: 12, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' }, output: 'x' } });
	await later(30);
	// Its words come at once: what is written of its thought is told before them.
	record.write(13, 'Counting');
	step(s.child, { step_index: 13, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Done.' });
	// Written down other than it was shown: not told again.
	appendFileSync(file, transcriptLine({ step_index: 13, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'Count up.', content: 'Done.' }));
	step(s.child, { step_index: 13, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 120, output_tokens: 30, thinking_tokens: 20 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.order, [
		'thinkingStarted', 'reasoning **Reading**', 'reasoning \n\nThe file first.',
		'thinking 40', 'reasoning  Then b.ts.',
		'tool c1:12 running', 'tool c1:12 done', 'thinkingStarted',
		'reasoning Counting', 'text Done.',
	]);
	assert.ok(record.disposed, 'let go once the turn is over');
	rmSync(dir, { recursive: true, force: true });
	rmSync(s.dir, { recursive: true, force: true });
});

test('a step whose words were written with it (no thought apart from them): not told as a thought; a Breezell without "Thinking" told after: its record is not read', async () => {
	const record = fakeRecord();
	const s = setup({ told: true, liveSteps: { c1: record }, liveMs: 5 });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	record.write(1, '12:15', '12:15');
	await later(30);
	step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: '12:15', usage: { input_tokens: 9, output_tokens: 5, thinking_tokens: 0 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	assert.deepEqual(s.log.order, ['thinkingStarted', 'text 12:15']);
	rmSync(s.dir, { recursive: true, force: true });

	const unread = fakeRecord();
	const old = setup({ liveSteps: { c1: unread }, liveMs: 5 });
	await startedOf(old);
	old.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(old.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	unread.write(1, 'Thinking.');
	await later(30);
	old.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	old.child.end(0);
	await old.done;
	assert.deepEqual(unread.reads, []);
	assert.deepEqual(old.log.order, []);
	rmSync(old.dir, { recursive: true, force: true });
});

/** What each session was told of agy's own MCP servers, kept as the bridge keeps it. */
const toldStore = (start = {}) => {
	const told = new Map(Object.entries(start));
	return { told, get: session => told.get(session), set: (session, on) => told.set(session, on) };
};
const settingsOf = s => JSON.parse(s.started[0].args[s.started[0].args.indexOf('--settings') + 1]);
const OFF = 'Your own MCP servers (all but breezell) are turned off in this conversation';
const ON = 'Your own MCP servers are turned on in this conversation now';

test('agy\'s own MCP servers run only while the user auto-approves MCP tools: allowed then; otherwise refused, and its model told so when its session starts', async () => {
	for (const [autoApprove, allowed] of [[undefined, false], [{ mcp: false }, false], [{ mcp: true }, true]]) {
		const told = toldStore();
		const s = setup({ turn: autoApprove ? { autoApprove } : {}, ownMcpTold: told });
		await startedOf(s);
		const { allow } = settingsOf(s).permissions;
		assert.equal(allow.includes('mcp(*)'), allowed, `allowed: ${JSON.stringify(autoApprove)}`);
		assert.ok(allow.includes('mcp(breezell/*)'), 'Breezell\'s always');
		assert.equal(s.child.sent[0].message.content.includes(OFF), !allowed);
		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
		s.child.end(0);
		await s.done;
		assert.equal(told.told.get('c1'), allowed, 'what its session was told, kept');
		rmSync(s.dir, { recursive: true, force: true });
	}
});

test('a session going on: told of agy\'s own MCP servers only when that changed since it was last told (one told nothing had them on)', async () => {
	const cases = [
		{ told: { c1: false }, mcp: true, notice: ON },
		{ told: { c1: true }, mcp: false, notice: OFF },
		{ told: { c1: true }, mcp: true, notice: undefined },
		{ told: { c1: false }, mcp: false, notice: undefined },
		{ told: {}, mcp: false, notice: OFF },
		{ told: {}, mcp: true, notice: undefined },
	];
	for (const c of cases) {
		const told = toldStore(c.told);
		const s = setup({ turn: { session: 'c1', autoApprove: { mcp: c.mcp } }, ownMcpTold: told });
		await startedOf(s);
		const content = s.child.sent[0].message.content;
		const label = JSON.stringify(c);
		if (c.notice) {
			assert.match(content, /<breezell-notices>[^]*From Breezell, not from the user/, label);
			assert.ok(content.includes(c.notice), label);
		} else {
			assert.ok(!content.includes(ON) && !content.includes(OFF), label);
		}
		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
		s.child.end(0);
		await s.done;
		assert.equal(told.told.get('c1'), c.mcp, label);
		rmSync(s.dir, { recursive: true, force: true });
	}
});

/** What the turn tells the user of calls agy refused for want of an approval (texts.ts), short for the tests. */
const GRANT_TEXTS = { grantQuestion: 'Allow {tools}?', grantAllow: 'Allow', grantDeny: 'No', refusedByUser: 'Stopped: you did not allow {tools}.', refusedMcp: 'Stopped: {tools} needs approval.', refusedOther: 'Stopped: {actions} needs approval.' };
/** What agy 1.5.25 gives its PreToolUse hook for a call, as the hook script passes it on. */
const hookCall = (stepIdx, toolCall) => ({ hookEventName: 'PreToolUse', conversationId: 'c1', rootConversationId: 'c1', stepIdx, cwd: '/proj', toolCall });
const askHook = async (s, params) => (await s.served.answer({ jsonrpc: '2.0', id: 7, method: 'breezell/agyHook', params })).result;

test('agy\'s own MCP calls asked about at each call: its hook beside its MCP config, Breezell\'s approval deciding as the user\'s auto-approve is then; Breezell\'s own server\'s let be', async () => {
	let allow = true;
	const s = setup({ hook: true, approve: () => allow, turn: { autoApprove: { mcp: false } }, ownMcpTold: toldStore() });
	await startedOf(s);
	const agents = join(s.folders.tools.local, '.agents');
	const address = join(agents, 'breezell-hook.json');
	const [group] = JSON.parse(readFileSync(join(agents, 'hooks.json'), 'utf8'))['breezell-mcp-approval'].PreToolUse;
	assert.deepEqual(group, { matcher: agy.AGY_HOOK_MATCHER, hooks: [{ type: 'command', command: `run-hook ${address}`, timeout: 86400 }] });
	assert.deepEqual(JSON.parse(readFileSync(address, 'utf8')), { url: 'http://127.0.0.1:1234/mcp/abc', token: 'secret' });
	assert.ok(!settingsOf(s).permissions.allow.includes('mcp(*)'), 'not allowed at the start: each call is asked about');
	const content = s.child.sent[0].message.content;
	assert.ok(content.includes(agy.OWN_MCP_ASK_NOTE) && !content.includes(OFF), 'its model told its calls are asked about, not that they are off');
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	await settle();

	// A tool of one of its own servers not loaded at the start, approved: agy runs it without asking.
	const onDemand = hookCall(5, { id: 'call_1', name: 'call_mcp_tool', args: { ServerName: 'github', ToolName: 'get_file_contents', Arguments: { path: 'a.md' } } });
	assert.deepEqual(await askHook(s, onDemand), { decision: 'auto_approve' });
	// A loaded one, refused: agy blocks it, and its model is told why.
	allow = false;
	const loaded = hookCall(6, { id: 'call_2', name: 'mcp_github_search', args: { q: 'x', toolSummary: 'Search issues' } });
	assert.deepEqual(await askHook(s, loaded), { decision: 'deny', reason: 'The user did not allow this in Breezell.' });
	assert.deepEqual(s.log.approvals.map(a => [a.toolId, a.name, a.kind, a.view, a.input]), [
		['c1:5', 'mcp_github_get_file_contents', 'other', { kind: 'mcp', server: 'github', tool: 'get_file_contents' }, { path: 'a.md' }],
		['c1:6', 'mcp_github_search', 'other', { kind: 'mcp', server: 'github', tool: 'search' }, { q: 'x' }],
	], 'asked about on their rows as MCP tools (the kind auto-approve for MCP tools decides), without what agy adds to a call');
	assert.deepEqual(s.log.tools.map(t => [t.id, t.status, t.view?.kind]), [['c1:5', 'running', 'mcp'], ['c1:6', 'running', 'mcp']]);
	// Breezell's own server's calls (asked about by that server) and anything else: let be, not asked about here.
	for (const toolCall of [{ name: 'mcp_breezell_edit_file', args: { uri: '/proj/a.ts' } }, { name: 'call_mcp_tool', args: { ServerName: 'breezell', ToolName: 'memories_recall', Arguments: {} } }, { name: 'read_file', args: { Path: '/proj/a.ts' } }]) {
		assert.deepEqual(await askHook(s, hookCall(9, toolCall)), { decision: 'allow' }, toolCall.name);
	}
	assert.equal(s.log.approvals.length, 2);

	// The refused call's step ends in ERROR (agy 1.5.25), and its row with it.
	const denied = 'tool call denied by pre-tool hook: The user did not allow this in Breezell.';
	step(s.child, { step_index: 6, state: 'ERROR', step_type: 'tool', tool_name: 'mcp_github_search', tool_info: { name: 'mcp_github_search', parameters: { q: 'x' }, error: { type: 'TOOL_ERROR', message: denied } } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'Done.' } });
	await settle();
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.tools.at(-1), { id: 'c1:6', name: 'mcp_github_search', input: { q: 'x' }, status: 'error', output: denied, view: { kind: 'mcp', server: 'github', tool: 'search' } });
	assert.deepEqual(s.log.text, [], 'nothing told of it: its model goes on');
	rmSync(s.dir, { recursive: true, force: true });
});

test('a call agy refused for want of an approval and ended its turn on (no hook ran): asked in the question card; let through, the turn goes on in a program allowed it; not, the user is told why', async () => {
	const refusal = { type: 'TOOL_ERROR', message: 'permission check failed for mcp "probe/ping": user denied permission for mcp(probe/ping)\nDo not attempt to circumvent this denial by rephrasing the command.' };
	const ping = { ServerName: 'probe', ToolName: 'ping', Arguments: { text: 'a' } };
	for (const [pick, silent] of [['Allow', false], ['No', false], ['Allow', true]]) {
		const s = setup({ texts: GRANT_TEXTS, callTool: async () => ({ text: 'answered', answers: [{ question_id: 'agy_grant', selected: [pick] }] }) });
		await startedOf(s);
		assert.ok(!existsSync(join(s.folders.tools.local, '.agents', 'hooks.json')), 'no hook given: none written');
		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
		step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: ping } });
		// agy names the call it refused in its step's error, or (`silent`) ends the step with nothing at all.
		step(s.child, { step_index: 2, state: silent ? 'DONE' : 'ERROR', step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: ping, ...(silent ? {} : { error: refusal }) } });
		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: '', denied_actions: [{ action: 'mcp', display_name: 'McpTool' }] } });
		await settle();
		s.child.end(0);
		const second = s.childAt(1);
		if (pick === 'Allow') {
			for (let i = 0; i < 500 && !second.sent.length; i++) {
				await later(5);
			}
			const { args } = s.started[1];
			assert.deepEqual(args.slice(args.indexOf('--conversation'), args.indexOf('--conversation') + 2), ['--conversation', 'c1']);
			assert.ok(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.allow.includes('mcp(probe/ping)'), 'its program allowed it');
			assert.match(second.sent[0].message.content, /^The user allowed mcp\(probe\/ping\) in Breezell\. Call it again and go on/);
			second.say({ event: 'init', conversation_id: 'c1', init: {} });
			step(second, { step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: 'pong' });
			second.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'pong' } });
			await settle();
			second.end(0);
			assert.deepEqual(await s.done, { session: 'c1' });
			assert.deepEqual(s.log.text, ['pong']);
		} else {
			assert.deepEqual(await s.done, { session: 'c1' });
			assert.equal(s.started.length, 1, 'no program goes on');
			assert.deepEqual(s.log.text, ['\n\nStopped: you did not allow `probe/ping`.\n']);
		}
		assert.deepEqual(s.ran.map(([name, input, id]) => [name, input.questions.map(q => [q.question, q.options.map(o => o.label)]), id]), [['ask_question', [['Allow `probe/ping`?', ['Allow', 'No']]], 'c1:grant-1']], `${pick} ${silent}`);
		const row = s.log.tools.filter(t => t.id === 'c1:2').at(-1);
		assert.deepEqual([row.status, silent ? row.output : undefined], ['error', silent ? agy.AGY_NOT_RUN : undefined], 'its row ends as failed');
		rmSync(s.dir, { recursive: true, force: true });
	}
});

test('a call agy refused so with no question card to ask in (a teammate): the user is told why it stopped, and what else it refused', async () => {
	const s = setup({ texts: GRANT_TEXTS, turn: { teammate: true } });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'mcp_probe_ping', tool_info: { name: 'mcp_probe_ping', parameters: { text: 'a' }, error: { type: 'TOOL_ERROR', message: 'permission check failed for mcp "probe/ping": user denied permission for mcp(probe/ping)' } } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: '', denied_actions: [{ action: 'mcp', display_name: 'McpTool' }, { action: 'read_file', display_name: 'ReadFile' }] } });
	await settle();
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.ran, [], 'nothing asked');
	assert.deepEqual(s.log.text, ['\n\nStopped: `probe/ping` needs approval.\n\nStopped: `read_file` needs approval.\n']);
	rmSync(s.dir, { recursive: true, force: true });
});

test('the hook\'s command as agy\'s shell runs it, its matcher, and what agy says of a call it refused', () => {
	assert.equal(agy.agyHookCommand({ shell: 'sh', exec: '/opt/Breezell/breezell', script: '/home/u/it\'s/agy-hook.cjs', address: '/tmp/a.json' }), 'ELECTRON_RUN_AS_NODE=1 \'/opt/Breezell/breezell\' \'/home/u/it\'\\\'\'s/agy-hook.cjs\' \'/tmp/a.json\'');
	assert.equal(agy.agyHookCommand({ shell: 'sh', exec: '/mnt/c/B/Breezell.exe', script: 'C:\\Users\\u\\agy-hook.cjs', address: 'C:\\x\\a.json', wsl: true }), 'WSLENV=ELECTRON_RUN_AS_NODE ELECTRON_RUN_AS_NODE=1 \'/mnt/c/B/Breezell.exe\' \'C:\\Users\\u\\agy-hook.cjs\' \'C:\\x\\a.json\'');
	assert.equal(agy.agyHookCommand({ shell: 'cmd', exec: 'C:\\Program Files\\Breezell\\Breezell.exe', script: 'C:\\s\\agy-hook.cjs', address: 'C:\\x\\a.json' }), 'set "ELECTRON_RUN_AS_NODE=1" && "C:\\Program Files\\Breezell\\Breezell.exe" "C:\\s\\agy-hook.cjs" "C:\\x\\a.json"');
	// As agy's (Go) regular expressions match a tool's name, the whole of it.
	const whole = new RegExp(`^(?:${agy.AGY_HOOK_MATCHER})$`);
	for (const name of ['call_mcp_tool', 'mcp_github_search', 'mcp_b_x', 'mcp_bree_x', 'mcp_breezellx_y']) {
		assert.ok(whole.test(name), name);
	}
	for (const name of ['mcp_breezell_edit_file', 'mcp_breezell_github__search_issues', 'read_file', 'run_command']) {
		assert.ok(!whole.test(name), name);
	}
	assert.deepEqual(agy.agyRefusalOf('permission check failed for mcp "probe/ping": user denied permission for mcp(probe/ping)\nDo not attempt it.'), { kind: 'mcp', target: 'probe/ping', grantable: true });
	assert.equal(agy.agyRefusalOf('tool call denied by pre-tool hook: no'), undefined);
	assert.equal(agy.agyRefusalOf(undefined), undefined);
	assert.equal(agy.agyMcpCallOf({ toolCall: { name: 'read_file', args: {} } }), undefined);
	assert.deepEqual(agy.agyMcpCallOf({ toolCall: { name: 'mcp_breezell_edit_file', args: { uri: '/a' } } }), { name: 'mcp_breezell_edit_file', input: { uri: '/a' } }, 'Breezell\'s own: not one of agy\'s own servers\'');
});

test('the hook script: what agy gives it goes to Breezell, and the decision comes back; Breezell not reachable, or no address, is a refusal', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agyhook-'));
	const script = join(dir, 'agy-hook.cjs');
	writeFileSync(script, agy.AGY_HOOK_SCRIPT);
	const got = [];
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', d => { body += d; });
		req.on('end', () => {
			got.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { decision: 'auto_approve' } }));
		});
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	const address = join(dir, 'a.json');
	writeFileSync(address, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/mcp/abc`, token: 'secret' }));
	const runHook = (file, input) => new Promise((resolve, reject) => {
		const p = spawn(process.execPath, [script, file]);
		let out = '';
		p.stdout.on('data', d => { out += d; });
		p.on('error', reject);
		p.on('close', code => resolve({ code, answer: JSON.parse(out) }));
		p.stdin.end(JSON.stringify(input));
	});
	const payload = hookCall(5, { name: 'call_mcp_tool', args: { ServerName: 'github', ToolName: 'x', Arguments: {} } });
	assert.deepEqual(await runHook(address, payload), { code: 0, answer: { decision: 'auto_approve' } });
	assert.deepEqual(got, [{ path: '/mcp/abc', auth: 'Bearer secret', body: { jsonrpc: '2.0', id: 1, method: 'breezell/agyHook', params: payload } }]);
	await new Promise(resolve => server.close(resolve));
	for (const file of [address, join(dir, 'none.json')]) {
		const { code, answer } = await runHook(file, payload);
		assert.deepEqual([code, answer.decision], [0, 'deny'], file);
	}
	rmSync(dir, { recursive: true, force: true });
});

test('a Breezell that does not take a thought told after: none of it, and agy\'s transcript is not read', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agytranscript-'));
	const file = join(dir, 'transcript_full.jsonl');
	writeFileSync(file, transcriptLine({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'Counting.', content: 'Done.' }));
	const s = setup({ transcripts: { c1: file } });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Done.', usage: { input_tokens: 9, output_tokens: 9, thinking_tokens: 30 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	assert.deepEqual(s.log.order, ['text Done.']);
	rmSync(dir, { recursive: true, force: true });
	rmSync(s.dir, { recursive: true, force: true });
});

test('no thought: a request its model did not think in, nothing waited for; a transcript that never comes, waited for once', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agytranscript-'));
	const s = setup({ told: true, transcripts: { c1: join(dir, 'never.jsonl') }, thoughtWaitMs: 40 });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	// No thinking tokens (agy then writes its words as its thought): no thought.
	step(s.child, { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: '12:15' });
	step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 9, output_tokens: 5, thinking_tokens: 0 } });
	step(s.child, { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' }, output: 'x' } });
	// Thinking tokens, and no line comes: waited for once; the next step's not at all.
	step(s.child, { step_index: 3, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 9, output_tokens: 5, thinking_tokens: 25 } });
	step(s.child, { step_index: 4, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/b.ts' }, output: 'y' } });
	step(s.child, { step_index: 5, state: 'DONE', step_type: 'agent_response', text_delta: 'Done.', usage: { input_tokens: 9, output_tokens: 5, thinking_tokens: 25 } });
	const sent = Date.now();
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	assert.ok(Date.now() - sent < 1000);
	assert.deepEqual(s.log.order, [
		'thinkingStarted', 'text 12:15', 'tool c1:2 done',
		'thinkingStarted', 'thinking 25', 'tool c1:4 done',
		'thinkingStarted', 'text Done.',
	]);
	rmSync(dir, { recursive: true, force: true });
	rmSync(s.dir, { recursive: true, force: true });
});

test('where agy writes a conversation down, and what of a step is a thought', () => {
	const id = 'bb58808c-39b0-4a7c-b705-3a5ded5115c4';
	assert.equal(agy.agyTranscriptPath('/home/u/.gemini/antigravity-cli', id), `/home/u/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl`);
	assert.equal(agy.agyTranscriptPath('\\\\wsl$\\Ubuntu\\home\\u\\.gemini\\antigravity-cli', id), `\\\\wsl$\\Ubuntu\\home\\u\\.gemini\\antigravity-cli\\brain\\${id}\\.system_generated\\logs\\transcript_full.jsonl`);
	assert.equal(agy.agyTranscriptPath('C:\\Users\\u\\.gemini\\antigravity-cli', id), `C:\\Users\\u\\.gemini\\antigravity-cli\\brain\\${id}\\.system_generated\\logs\\transcript_full.jsonl`);
	for (const bad of ['../../etc/passwd', '', 'a b c d e f', '.hidden-name']) {
		assert.equal(agy.agyTranscriptPath('/h', bad), undefined, bad);
	}
	assert.equal(agy.agyThoughtOf({ thinking: 'Counting.\n\n', content: 'x' }, 30), 'Counting.');
	assert.equal(agy.agyThoughtOf({ thinking: '12:15', content: '12:15' }, 0), undefined, 'no thinking tokens: no thought');
	assert.equal(agy.agyThoughtOf({ thinking: '12:15', content: '12:15' }, 5), undefined, 'its words again: no thought');
	assert.equal(agy.agyThoughtOf({ thinking: ' \n ', content: '' }, 5), undefined);
	assert.equal(agy.agyThoughtOf(undefined, 5), undefined);
});

test('agy\'s transcript as it grows: whole lines only, its model\'s steps only, a file written anew read from its start', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agytranscript-'));
	const file = join(dir, 't.jsonl');
	const t = new agy.AgyTranscript(file);
	await t.read();
	assert.equal(t.stepOf(1), undefined, 'not there yet: nothing');
	writeFileSync(file, `${transcriptLine({ step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'A', content: '' })}{"step_index":2,"type":"PLANNER_RES`);
	await t.read();
	assert.deepEqual(t.stepOf(1), { thinking: 'A', content: '' });
	assert.equal(t.stepOf(2), undefined, 'half a line waits for its end');
	appendFileSync(file, 'PONSE","thinking":"B"}\n{"step_index":3,"type":"GENERIC","content":"PLANNER_RESPONSE"}\nnot json PLANNER_RESPONSE\n');
	await t.read();
	assert.deepEqual(t.stepOf(2), { thinking: 'B' });
	assert.equal(t.stepOf(3), undefined, 'not a model step');
	writeFileSync(file, transcriptLine({ step_index: 9, type: 'PLANNER_RESPONSE', thinking: 'C' }));
	await t.read();
	assert.deepEqual(t.stepOf(9), { thinking: 'C' }, 'written anew: read from its start');
	t.dispose();
	rmSync(dir, { recursive: true, force: true });
});

test('agy\'s transcript stays open for the turn: a read that finds nothing new asks only its size; a file put in its place is opened anew', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agytranscript-'));
	const file = join(dir, 't.jsonl');
	writeFileSync(file, transcriptLine({ step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'A' }));
	let now = 0;
	const t = new agy.AgyTranscript(file, false, () => now);
	const fs = await import('node:fs');
	const open = fs.promises.open;
	let opened = 0;
	fs.promises.open = function (path, ...args) { opened += path === file ? 1 : 0; return open.call(this, path, ...args); };
	try {
		await t.read();
		for (let i = 0; i < 10; i++) {
			await t.read();
		}
		appendFileSync(file, transcriptLine({ step_index: 2, type: 'PLANNER_RESPONSE', thinking: 'B' }));
		await t.read();
		assert.deepEqual(t.stepOf(2), { thinking: 'B' });
		assert.equal(opened, 1, 'opened once, however often it is read');
		// Another file put where it was (written anew elsewhere and moved there): after a while without growth, opened anew.
		writeFileSync(`${file}.new`, transcriptLine({ step_index: 1, type: 'PLANNER_RESPONSE', thinking: 'A' }) + transcriptLine({ step_index: 2, type: 'PLANNER_RESPONSE', thinking: 'B' }) + transcriptLine({ step_index: 3, type: 'PLANNER_RESPONSE', thinking: 'C' }));
		if (process.platform === 'win32') {
			renameSync(file, `${file}.old`);
		}
		renameSync(`${file}.new`, file);
		now += 5_000;
		await t.read();
		await t.read();
		assert.deepEqual(t.stepOf(3), { thinking: 'C' });
		assert.equal(opened, 2);
	} finally {
		fs.promises.open = open;
		t.dispose();
		rmSync(dir, { recursive: true, force: true });
	}
});

// What agy 1.5.17 wrote for a subagent: its call on the lead's stream (it returns at once), the subagent's own steps
// only in its transcript, its report a message to the lead.
const SUBAGENT = { type_name: 'research', role: 'Document Reader', initial_prompt: 'Read notes.txt and report how many plums there are.' };

test('its subagents as Breezell\'s: a row of each working in the background, its page following its transcript, its report what it sent the lead', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agysub-'));
	const file = join(dir, 'sub.jsonl');
	const s = setup({ told: true, transcripts: { 'sub-1': file }, followMs: 15, modelIdOf: id => id.replace(/-(low|medium|high)$/, '') });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'subagent', tool_name: 'invoke_subagent', subagent_info: { subagents: [SUBAGENT] } });
	step(s.child, { step_index: 2, state: 'DONE', step_type: 'subagent', tool_name: 'invoke_subagent', duration_seconds: 0.06, subagent_info: { subagents: [{ ...SUBAGENT, conversation_id: 'sub-1', log_uri: 'file:///home/u/.gemini/antigravity-cli/brain/sub-1/.system_generated/logs/transcript.jsonl' }] } });
	writeFileSync(file, [
		{ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: '<SYSTEM_MESSAGE>\n[Message] sender=c1 content=Read notes.txt and report how many plums there are.\n</SYSTEM_MESSAGE>' },
		{ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-3.8-flash-medium', input_tokens: 4693, cache_read_tokens: 0, output_tokens: 254, tool_calls: [{ name: 'read_file', args: { Path: '/proj/notes.txt' } }] },
	].map(transcriptLine).join(''));
	await later(80);
	// A call of Breezell's it makes: asked about on its page.
	const edit = s.served.answer({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { _meta: { 'antigravity.google/conversation_id': 'sub-1', progressToken: 'x:9' }, name: 'edit_file', arguments: { uri: '/proj/notes.txt', old_string: '11', new_string: '12' } } });
	assert.deepEqual((await edit).result.content[0].text, 'edit_file done');
	appendFileSync(file, [
		{ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-11-25T04:08:37-08:00\nCompleted At: 2026-11-25T04:08:37-08:00\nCreated At: 2026-11-25T04:08:37-08:00\nCompleted At: 2026-11-25T04:08:37-08:00\nShowing lines 1-4 of 4\n4: - plums: 11' },
		{ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-3.8-flash-medium', input_tokens: 2393, cache_read_tokens: 2666, output_tokens: 304, thinking: 'Plums are 11.\n\n\n', tool_calls: [{ name: 'send_message', args: { Message: 'There are 11 plums.', Recipient: 'c1' } }] },
		{ step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-11-25T04:08:42-08:00\nMessage sent to "c1".' },
		{ step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-3.8-flash-medium', input_tokens: 2435, cache_read_tokens: 3039, output_tokens: 34, content: 'I reported back.' },
	].map(transcriptLine).join(''));
	await later(80);
	// Its report reaches the lead, which goes on.
	step(s.child, { step_index: 3, state: 'DONE', step_type: 'system_message' });
	step(s.child, { step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: 'There are 11 plums.', usage: { input_tokens: 2285, output_tokens: 360, thinking_tokens: 0, cache_read_tokens: 10433 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.order, [
		'thinkingStarted',
		'tool c1:2 running', 'thinkingStarted',
		'tool c1:2 running', 'tool sub-1:2 running <c1:2>', 'tool c1:2 running',
		'tool sub-1:9 running <c1:2>',
		'tool sub-1:2 done <c1:2>', 'reasoning Plums are 11. <c1:2>', 'text I reported back. <c1:2>', 'tool c1:2 done',
		'thinkingStarted', 'text There are 11 plums.',
	]);
	const rows = s.log.tools.filter(t => t.id === 'c1:2');
	assert.deepEqual(rows[0], { id: 'c1:2', name: 'invoke_subagent', title: 'Document Reader', input: { Role: 'Document Reader', TypeName: 'research', Prompt: SUBAGENT.initial_prompt }, status: 'running', view: { kind: 'subagent', description: 'Document Reader', prompt: SUBAGENT.initial_prompt, agentType: 'research', background: true } });
	assert.equal(rows[1].view.model, 'gemini-3.8-flash', 'the model it works on, as the picker names it');
	assert.deepEqual([rows[2].view.step, rows[2].view.model], ['Reading notes.txt', 'gemini-3.8-flash'], 'what it is on, under its row');
	assert.deepEqual([rows.at(-1).status, rows.at(-1).output, rows.at(-1).view.report, rows.at(-1).view.step, rows.at(-1).view.model], ['done', 'There are 11 plums.', 'There are 11 plums.', undefined, 'gemini-3.8-flash']);
	assert.equal(s.log.tools.find(t => t.id === 'sub-1:2' && t.status === 'done').output, 'Showing lines 1-4 of 4\n4: - plums: 11', 'its result without the times agy puts first');
	assert.deepEqual(s.log.approvals.map(a => [a.toolId, a.kind]), [['sub-1:9', 'edit']]);
	assert.deepEqual(s.log.usage.map(u => [u.context?.tokens, u.models[0].model, u.models[0].inputTokens]), [[undefined, 'gemini-3.8-flash-medium', 4693], [undefined, 'gemini-3.8-flash-medium', 2393], [undefined, 'gemini-3.8-flash-medium', 2435], [12718, 'gemini-4-hydrogen-high', 2285]], 'its requests in Breezell\'s usage too, the lead\'s context alone in the ring');
	rmSync(dir, { recursive: true, force: true });
	rmSync(s.dir, { recursive: true, force: true });
});

test('two subagents from one call, each a row of its own; the turn stopped while they work: each stopped', async () => {
	const s = setup({ told: true, followMs: 15 });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	const two = [{ ...SUBAGENT, role: 'Reader A' }, { ...SUBAGENT, role: 'Reader B' }];
	step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'subagent', tool_name: 'invoke_subagent', subagent_info: { subagents: two } });
	step(s.child, { step_index: 2, state: 'DONE', step_type: 'subagent', tool_name: 'invoke_subagent', subagent_info: { subagents: two.map((sub, i) => ({ ...sub, conversation_id: `sub-${i}` })) } });
	await settle();
	s.cancel.cancel();
	s.child.end(null);
	await s.done;
	const ends = s.log.tools.filter(t => t.status !== 'running');
	assert.deepEqual(ends.map(t => [t.id, t.status, t.view.description, t.view.stopped]), [['c1:2/0', 'error', 'Reader A', true], ['c1:2/1', 'error', 'Reader B', true]]);
	rmSync(s.dir, { recursive: true, force: true });
});

test('a teammate in Breezell\'s Teams: its new session is told it asks the user nothing and starts no subagents; a conversation of the user\'s is told how to ask', async () => {
	for (const teammate of [true, false]) {
		const s = setup({ turn: teammate ? { teammate: true } : {}, tools: TOOLS.filter(tool => !teammate || tool.name !== 'ask_question') });
		await startedOf(s);
		const content = s.child.sent[0].message.content;
		assert.equal(content.includes(agy.TEAMMATE_NOTE), teammate, `teammate: ${teammate}`);
		assert.equal(content.includes('use the breezell tool ask_question'), !teammate);
		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
		s.child.end(0);
		await s.done;
		rmSync(s.dir, { recursive: true, force: true });
	}
});

test('Breezell\'s tools within agy\'s 20k eager budget: core tools eager and compact; lazy tools (browser, user MCP, future built-ins) keep their full schemas', async () => {
	const long = text => `${text} `.repeat(400).trim();
	const heavy = { type: 'object', properties: Object.fromEntries(['command', 'cwd', 'purpose', 'explanation', 'block_until_ms'].map(name => [name, { type: 'string', description: long(`What ${name} is.`) }])), required: ['command', 'purpose'] };
	heavy.properties.purpose.enum = ['inspect', 'verify', 'execute', 'serve'];
	const editSchema = {
		type: 'object',
		properties: {
			uri: { type: 'string', description: 'Full file path.' },
			old_string: { type: 'string', description: long('Text to replace.') },
			new_string: { type: 'string', description: long('Replacement text.') },
			edits: { type: 'array', description: long('Batched edits.'), items: { type: 'object', properties: { old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['old_string', 'new_string'] } },
		},
		required: ['uri', 'old_string', 'new_string'],
	};
	const browserDescription = `Operate Breezell's browser. Pass command parameters. Operations:\n${Array.from({ length: 34 }, (_, i) => `- cmd_${i}(arg_${i}?) — ${'Detailed operation note. '.repeat(5)}`).join('\n')}`;
	const tools = [
		{ name: 'run_terminal_cmd', inputSchema: heavy, shell: 'windows | PowerShell (C:\\Program Files\\PowerShell\\7\\pwsh.exe)' },
		{ name: 'run_script', inputSchema: schema },
		{ name: 'read_lint_errors', inputSchema: schema },
		{ name: 'find_symbol', inputSchema: schema },
		{ name: 'breezell_lsp_find_references', inputSchema: schema },
		{ name: 'update_memory', inputSchema: schema },
		{ name: 'delete_file_or_folder', inputSchema: schema },
		{ name: 'rename_file_or_folder', inputSchema: schema },
		{ name: 'browser', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] }, description: browserDescription },
		{ name: 'future_inspector', inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] }, description: 'Inspect a future Breezell subsystem without plugin changes.' },
		...TOOLS.filter(t => t.name !== 'run_terminal_cmd' && t.name !== 'edit_file' && t.name !== 'mcp_github_search'),
		{ name: 'edit_file', inputSchema: editSchema },
		{ name: 'mcp_github_search', inputSchema: { type: 'object', properties: { uri: { type: 'string' } } }, mcpServer: 'github', mcpTool: 'search_issues', description: long('Searches the issues of a repository.') },
	];
	const s = setup({ tools, toolPathOf: p => p.startsWith('/mnt/c/') ? `C:\\${p.slice(7).replace(/\//g, '\\')}` : undefined });
	await startedOf(s);
	const eagerMap = s.config().mcpServers.breezell.tools;
	assert.deepEqual(Object.keys(eagerMap).sort(), [
		'ask_question', 'await', 'edit_file', 'run_terminal_cmd', 'write_to_file',
	]);
	const listed = (await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools;
	let totalEagerChars = 0;
	for (const tool of listed.filter(t => eagerMap[t.name]?.eager)) {
		assert.ok(tool.description.length <= agy.AGY_TOOL_DESCRIPTION_MAX, `${tool.name}: ${tool.description.length}`);
		const whole = tool.description.length + JSON.stringify(tool.inputSchema).length;
		assert.ok(whole <= agy.AGY_TOOL_SIZE_MAX, `${tool.name}: whole=${whole}`);
		totalEagerChars += whole;
	}
	assert.ok(totalEagerChars < 4000, `all eager tools combined stay tiny (${totalEagerChars} chars) so agy never evicts core tools`);
	const terminal = listed.find(t => t.name === 'run_terminal_cmd');
	assert.match(terminal.description, /^Run a shell command in Breezell's terminal[^]*Commands run in: windows \| PowerShell/);
	assert.deepEqual(Object.keys(terminal.inputSchema.properties), Object.keys(heavy.properties), 'every parameter still there');
	assert.deepEqual(terminal.inputSchema.properties.purpose.enum, heavy.properties.purpose.enum);
	assert.deepEqual(terminal.inputSchema.required, ['command', 'purpose']);
	const editTool = listed.find(t => t.name === 'edit_file');
	assert.match(editTool.description, /^Change a file through Breezell[^]*edits\[\]/, 'compact edit_file description keeps core semantics');
	assert.deepEqual(editTool.inputSchema.required, ['uri'], 'edits[] calls omitting top-level old_string/new_string pass client schema validation');
	// Lazy IDE tools (run_script, LSP, memories, delete/rename, browser, user MCP) keep their full, uncut descriptions and schemas.
	assert.match(listed.find(t => t.name === 'run_script').description, /tools\.read_slices[\s\S]*tools\.edit_file/, 'lazy run_script keeps full sandbox API docs');
	assert.ok(listed.find(t => t.name === 'update_memory').description.length > 500, 'lazy update_memory keeps full guidance');
	assert.match(listed.find(t => t.name === 'browser').inputSchema.properties.command.description, /cmd_0[\s\S]*cmd_33/, 'lazy browser keeps all 34 commands');
	assert.ok(listed.find(t => t.name === 'github__search_issues').description.length > 3000, 'lazy user MCP tool keeps full description');
	assert.equal(listed.find(t => t.name === 'future_inspector')?.description, 'Inspect a future Breezell subsystem without plugin changes.');

	// Batched edits[] without top-level old_string/new_string, path fallback, future built-in forwarding, and WSL path mapping on user MCP tools.
	await s.served.answer({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'edit_file', arguments: { file_path: '/mnt/c/proj/a.ts', edits: [{ old_string: 'x', new_string: 'y' }] } } });
	await s.served.answer({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'future_inspector', arguments: { target: 'ok' } } });
	await s.served.answer({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'github__search_issues', arguments: { uri: '/mnt/c/proj/issue.md' } } });
	assert.deepEqual(s.ran.map(([name, input]) => [name, input]), [
		['edit_file', { uri: 'C:\\proj\\a.ts', edits: [{ old_string: 'x', new_string: 'y' }], old_string: '', new_string: '' }],
		['future_inspector', { target: 'ok' }],
		['mcp_github_search', { uri: 'C:\\proj\\issue.md' }],
	]);

	// agy 1.5.25's denied built-in edit_file is hidden, while update_steps renders as Breezell's todos view.
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'edit_file', tool_info: { name: 'edit_file', parameters: { Path: '/proj/a.ts', Target: 'x', Replacement: 'y' }, error: { message: 'Matches user-configured deny rule.' } } });
	step(s.child, { step_index: 3, state: 'DONE', step_type: 'tool', tool_name: 'update_steps', tool_info: { name: 'update_steps', parameters: { steps: [{ title: 'Audit tools', status: 'done' }, { title: 'Run checks', status: 'in_progress' }] } } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	assert.equal(s.log.tools.some(t => t.name === 'edit_file'), false, 'denied built-in edit_file hidden');
	assert.deepEqual(s.log.tools.find(t => t.name === 'update_steps')?.view, { kind: 'todos', items: [{ text: 'Audit tools', status: 'completed' }, { text: 'Run checks', status: 'in_progress' }] });
	rmSync(s.dir, { recursive: true, force: true });
});

test('a stream that breaks off with no result: no reply taken for whole, a dropped connection Breezell may send on; its calls still running end', async () => {
	const s = setup();
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' } } });
	await settle();
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1', error: agy.AGY_NO_RESULT, apiError: 'unknown' });
	assert.deepEqual(s.log.tools.filter(t => t.id === 'c1:2').map(t => [t.status, t.output]), [['running', undefined], ['error', agy.AGY_CANCELED]]);
	rmSync(s.dir, { recursive: true, force: true });
});

test('a step that ends CANCELED or in ERROR with nothing said: its row ends as failed, not done', async () => {
	const s = setup();
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' } } });
	step(s.child, { step_index: 2, state: 'CANCELED', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' } } });
	step(s.child, { step_index: 3, state: 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/b.ts' } } });
	step(s.child, { step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: 'Done.' });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.tools.filter(t => t.status !== 'running').map(t => [t.id, t.status, t.output]), [['c1:2', 'error', agy.AGY_CANCELED], ['c1:3', 'error', 'read_file failed.']]);
	rmSync(s.dir, { recursive: true, force: true });
});

test('a file outside the project agy was refused to read for want of an approval, its turn ended there with nothing said: asked in the question card; let through, it goes on in a program allowed that file alone', async () => {
	const target = 'C:/Users/u/.gemini/config/mcp_config.json';
	const refusal = `permission check failed for read_file "${target}": user denied permission for read_file(${target})\nDo not attempt to circumvent this denial.`;
	for (const pick of ['Allow', 'No']) {
		const s = setup({ texts: { ...GRANT_TEXTS, grantAnyQuestion: 'Approve {items}?' }, callTool: async () => ({ text: 'answered', answers: [{ question_id: 'agy_grant', selected: [pick] }] }) });
		await startedOf(s);
		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
		step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 9, output_tokens: 5 } });
		step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: target } } });
		step(s.child, { step_index: 3, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' } } });
		step(s.child, { step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: target }, error: { type: 'TOOL_ERROR', message: refusal } } });
		step(s.child, { step_index: 3, state: 'CANCELED', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/a.ts' } } });
		await settle();
		// agy ends here: no result, nothing said after the refusal.
		s.child.end(0);
		for (let i = 0; i < 200 && !s.ran.length; i++) {
			await later(5);
		}
		assert.deepEqual(s.ran[0][1].questions.map(q => q.question), [`Approve \`read_file(${target})\`?`]);
		if (pick === 'Allow') {
			const second = s.childAt(1);
			for (let i = 0; i < 500 && !second.sent.length; i++) {
				await later(5);
			}
			const { args } = s.started[1];
			const allow = JSON.parse(args[args.indexOf('--settings') + 1]).permissions.allow;
			assert.ok(allow.includes(`read_file(${target})`), 'that file alone');
			assert.ok(!allow.includes('read_file(*)'));
			assert.match(second.sent[0].message.content, /^The user allowed read_file\(C:\/Users\/u\/\.gemini\/config\/mcp_config\.json\) in Breezell\. Call it again/);
			second.say({ event: 'init', conversation_id: 'c1', init: {} });
			step(second, { step_index: 6, state: 'DONE', step_type: 'agent_response', text_delta: 'Read it.' });
			second.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
			await settle();
			second.end(0);
			assert.deepEqual(await s.done, { session: 'c1' });
			assert.deepEqual(s.log.text, ['Read it.']);
		} else {
			assert.deepEqual(await s.done, { session: 'c1' }, 'ended on the refusal: no broken stream');
			assert.equal(s.started.length, 1);
			assert.deepEqual(s.log.text, [`\n\nStopped: you did not allow \`read_file(${target})\`.\n`]);
		}
		assert.deepEqual(s.log.tools.filter(t => t.id === 'c1:3').at(-1).status, 'error', 'the call canceled beside it ends as failed');
		rmSync(s.dir, { recursive: true, force: true });
	}
});

test('a refused read its model went on from: not asked about afterwards; a read refused by a rule: never asked', async () => {
	const target = 'C:/Users/u/secret.txt';
	const s = setup({ texts: { ...GRANT_TEXTS, grantAnyQuestion: 'Approve {items}?' } });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 2, state: 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: target }, error: { message: `permission check failed for read_file "${target}": user denied permission for read_file(${target})` } } });
	step(s.child, { step_index: 3, state: 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: 'C:/x/settings.json' }, error: { message: 'permission check failed for read_file "C:/x/settings.json": Permission denied for read_file(C:/x/settings.json). Matches hardcoded system protection boundary rule.' } } });
	step(s.child, { step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: 'I could not read it; going on.' });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.ran, [], 'nothing asked');
	assert.deepEqual(s.log.text, ['I could not read it; going on.']);
	assert.equal(agy.agyRefusalOf('permission check failed for read_file "C:/x/settings.json": Permission denied for read_file(C:/x/settings.json). Matches hardcoded system protection boundary rule.').grantable, false);
	assert.equal(agy.agyRefusalOf('Matches user-configured deny rule. permission check failed for command "ls"')?.grantable, false);
	assert.deepEqual(agy.agyRefusalOf(`user denied permission for read_file(${target})`), { kind: 'read_file', target, grantable: true });
	rmSync(s.dir, { recursive: true, force: true });
});

test('files the user lets agy read beyond its project: full paths only, no pattern, drive or root, a folder with its slash; never its folder of Breezell\'s settings', async () => {
	assert.deepEqual(agy.agyReadablePaths(['C:\\Users\\u\\cfg.json', 'D:/data/', '*', 'relative/x', 'C:\\', '/', '/etc/hosts', 42, '/srv/a?b', '\\\\server\\share']), ['C:/Users/u/cfg.json', 'C:\\Users\\u\\cfg.json', 'D:/data/', '/etc/hosts']);
	assert.deepEqual(agy.agyReadablePaths(['C:\\Users\\u\\cfg.json', 'C:\\Users\\'], p => `/mnt/c/${p.slice(3).replace(/\\/g, '/')}`), ['/mnt/c/Users/u/cfg.json', '/mnt/c/Users/']);
	assert.deepEqual(agy.agyReadablePaths('C:/x'), []);
	const s = setup({ readable: folders => ['/home/u/notes.md', `${folders.tools.agent}/.agents/mcp_config.json`, '/data/'] });
	await startedOf(s);
	const { allow } = JSON.parse(s.started[0].args[s.started[0].args.indexOf('--settings') + 1]).permissions;
	assert.ok(allow.includes('read_file(/home/u/notes.md)') && allow.includes('read_file(/data/)'));
	assert.ok(!allow.some(rule => rule.includes('mcp_config.json')), 'its folder of Breezell\'s settings is never readable');
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('a loaded MCP tool of agy\'s own servers: split after the longest server seen, so a server with a _ in its name is told whole', () => {
	assert.deepEqual(agy.agyLoadedMcpOf('mcp_other_x_y'), { server: 'other', tool: 'x_y' }, 'a server not seen: at its first _');
	agy.agyCallOf('call_mcp_tool', { ServerName: 'my_server', ToolName: 'ping', Arguments: {} });
	assert.deepEqual(agy.agyCallOf('mcp_my_server_ping', {}).mcp, { server: 'my_server', tool: 'ping' });
	agy.rememberAgyServer('my');
	assert.deepEqual(agy.agyLoadedMcpOf('mcp_my_server_ping'), { server: 'my_server', tool: 'ping' }, 'the longest one');
	assert.equal(agy.agyLoadedMcpOf('read_file'), undefined);
});

test('vision end-to-end: attached external images get read_file hints and permissions, inline tool screenshots avoid dummy "(nothing)", and >1 MiB screenshots spill to attachments/', async () => {
	const bigBase64 = Buffer.alloc(600_000, 0x42).toString('base64'); // 800,000 base64 chars > AGY_INLINE_IMAGE_MAX_CHARS
	const s = setup({
		tools: [...TOOLS, { name: 'browser', inputSchema: schema, description: 'Browser tool.' }],
		turn: {
			attachments: [{
				name: 'ref.jpg',
				kind: 'image',
				path: '/elsewhere/ref.jpg',
				text: '[Image 1 of 1: /elsewhere/ref.jpg]',
				data: { mimeType: 'image/jpg', base64: Buffer.from('jpeg!').toString('base64') },
			}],
		},
		callTool: (name, input) => input.big
			? { text: 'Viewport captured.', images: [{ mediaType: 'image/png', data: bigBase64 }] }
			: { text: '', images: [{ mediaType: 'image/jpg', data: 'data:image/jpg;base64,/9j/SMALL' }] },
	});
	await startedOf(s);
	const prompt = s.child.sent[0].message.content;
	assert.match(prompt, /attached image — call read_file on this path to view its pixels/);
	assert.match(prompt, /\[Image 1 of 1: \/elsewhere\/ref\.jpg\]/, 'accompanying selection text preserved alongside saved image');
	const { allow } = JSON.parse(s.started[0].args[s.started[0].args.indexOf('--settings') + 1]).permissions;
	assert.ok(allow.includes('read_file(/elsewhere/ref.jpg)'), 'external attached image path is readable directly too');

	const small = await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser', arguments: { big: false } } });
	assert.deepEqual(small.result.content, [{ type: 'image', data: '/9j/SMALL', mimeType: 'image/jpeg' }], 'normalized MIME, stripped data: prefix, no bogus (nothing) text');

	const large = await s.served.answer({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser', arguments: { big: true } } });
	assert.equal(large.result.content.length, 1, 'oversized inline image omitted so agy 1 MiB CallToolResult cap never drops it');
	assert.match(large.result.content[0].text, /Full-resolution image saved to ([^\s]+) — call read_file on this path now/);
	const spilledPath = /Full-resolution image saved to ([^\s]+)/.exec(large.result.content[0].text)[1];
	assert.equal(readFileSync(spilledPath).length, 600_000, 'lossless screenshot bytes saved in attachments/');

	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('trustedWorkspaces in --settings includes tools folder, cwd, and addDirs with normalized separators', async () => {
	const folders = { tools: { local: 'C:\\tools\\', agent: 'C:\\tools\\' }, attachments: { local: 'C:\\att', agent: 'C:\\att' } };
	const settings = agy.agySettings(folders, [], { trusted: ['C:\\', 'D:\\proj\\', '/extra/', 'C:\\tools'] });
	assert.deepEqual(settings.trustedWorkspaces, ['C:\\tools', 'C:\\', 'D:\\proj', '/extra']);

	const s = setup({ turn: { cwd: '/proj/', addDirs: ['/other/'] } });
	await startedOf(s);
	const parsed = JSON.parse(s.started[0].args[s.started[0].args.indexOf('--settings') + 1]);
	assert.ok(parsed.trustedWorkspaces.includes(s.folders.tools.agent), 'tools folder trusted');
	assert.ok(parsed.trustedWorkspaces.includes('/proj'), 'cwd trusted');
	assert.ok(parsed.trustedWorkspaces.includes('/other'), 'addDirs trusted');
	s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('context breakdown from liveSteps.readContext enriches reply.usage even without thinkingStarted', async () => {
	const meta = {
		maxContextTokens: 1_000_000,
		totalTokens: 5000,
		groups: [
			{ name: 'System', type: 1, tokens: 1200 },
			{
				name: 'Tools', type: 2, tokens: 1800, children: [
					{ name: 'mcp_breezell_edit_file', tokens: 600 },
					{ name: 'mcp_breezell_mcp_github_search', tokens: 500 },
				],
			},
			{ name: 'Rules', type: 3, tokens: 400 },
		],
	};
	let reads = 0;
	const live = { read: async () => undefined, readContext: async () => (++reads === 1 ? meta : undefined), dispose: () => { } };
	const s = setup({ liveSteps: { c1: live } });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'Hi', usage: { input_tokens: 4000, cache_read_tokens: 4000, output_tokens: 100 } });
	step(s.child, { step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '!', usage: { input_tokens: 9000, cache_read_tokens: 0, output_tokens: 50 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	assert.deepEqual(s.log.usage[0].context, {
		tokens: 8000,
		window: 1_000_000,
		parts: { systemPrompt: 1200, tools: 1300, rules: 400, skills: 0, mcp: 500, subagents: 0 },
		rulesInConversation: true,
	});
	assert.deepEqual(s.log.usage[1].context, { tokens: 9000, window: 1_000_000 }, 'remembers model window when gen_metadata is temporarily unreadable');
	rmSync(s.dir, { recursive: true, force: true });
});

test('manual /compact: rejects without session; with session omits --disable-slash-commands, waits for init, reports checkpoint compaction and cleans log', async () => {
	// Without a session: fails cleanly before starting agy.
	const noSession = setup({ turn: { compact: true, text: '' }, compactWaitMs: 0 });
	assert.deepEqual(await noSession.done, { error: 'No Antigravity CLI conversation to compress yet.' });
	assert.equal(noSession.started.length, 0);
	rmSync(noSession.dir, { recursive: true, force: true });

	// With a session: starts agy without --disable-slash-commands, sends /compact after init, reports done.
	const meta = { maxContextTokens: 1_000_000, totalTokens: 10_000, groups: [{ name: 'System', type: 1, tokens: 3000 }, { name: 'Tools', type: 2, tokens: 2000 }] };
	const live = { read: async () => undefined, readContext: async () => meta, dispose: () => { } };
	const s = setup({ turn: { compact: true, session: 'c1', text: '' }, liveSteps: { c1: live }, compactWaitMs: 0 });
	for (let i = 0; i < 200 && !s.started.length; i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	assert.equal(s.started.length, 1);
	assert.ok(!s.started[0].args.includes('--disable-slash-commands'), 'slash commands enabled for /compact');
	const logIdx = s.started[0].args.indexOf('--log-file');
	assert.ok(logIdx > 0, 'passes --log-file for Mendel readiness');
	const logFile = s.started[0].args[logIdx + 1];
	writeFileSync(logFile, 'mendel ready');
	assert.equal(s.served.answer, undefined, 'does not start MCP server during /compact');
	assert.deepEqual(s.log.compactions, [{ phase: 'started', trigger: 'manual' }]);
	assert.equal(s.child.sent.length, 0, 'waits for init before writing /compact');

	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	await startedOf(s);
	assert.deepEqual(s.child.sent, [{ event: 'user', message: { content: '/compact' } }]);
	step(s.child, { step_index: 5, state: 'DONE', step_type: 'checkpoint', usage: { input_tokens: 40_000, cache_read_tokens: 10_000, output_tokens: 1_500, thinking_tokens: 500 } });
	step(s.child, { step_index: 6, state: 'DONE', step_type: 'agent_response', text_delta: 'Compacted!' });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.text, [], 'suppresses agent_response text during manual /compact');
	assert.deepEqual(s.log.compactions, [
		{ phase: 'started', trigger: 'manual' },
		{ phase: 'done', trigger: 'manual', preTokens: 50_000, postTokens: 6_000 },
	]);
	assert.deepEqual(s.log.usage.at(-1).context, { tokens: 6_000, window: 1_000_000 });
	assert.equal(existsSync(logFile), false, 'removes temporary compact log on finish');
	rmSync(s.dir, { recursive: true, force: true });
});

test('manual /compact failure and automatic checkpoint compaction in normal turns', async () => {
	// Manual /compact when agy never emits a checkpoint step -> failed compaction + clean error.
	const fail = setup({ turn: { compact: true, session: 'c1', text: '' }, compactWaitMs: 0 });
	for (let i = 0; i < 200 && !fail.started.length; i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	fail.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	await startedOf(fail);
	fail.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	fail.child.end(0);
	assert.deepEqual(await fail.done, { session: 'c1', error: 'Antigravity CLI did not compact this conversation.' });
	assert.deepEqual(fail.log.compactions, [
		{ phase: 'started', trigger: 'manual' },
		{ phase: 'failed', trigger: 'manual' },
	]);
	rmSync(fail.dir, { recursive: true, force: true });

	// Automatic compaction during a regular turn (checkpoint RUNNING -> DONE).
	const meta = { maxContextTokens: 1_000_000, totalTokens: 8_000, groups: [{ name: 'System', type: 1, tokens: 4000 }] };
	const live = { read: async () => undefined, readContext: async () => meta, dispose: () => { } };
	const auto = setup({ liveSteps: { c1: live } });
	await startedOf(auto);
	auto.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(auto.child, { step_index: 4, state: 'RUNNING', step_type: 'checkpoint' });
	step(auto.child, { step_index: 4, state: 'DONE', step_type: 'checkpoint', usage: { input_tokens: 90_000, output_tokens: 2_000 } });
	step(auto.child, { step_index: 5, state: 'DONE', step_type: 'agent_response', text_delta: 'Continued.' });
	auto.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	auto.child.end(0);
	assert.deepEqual(await auto.done, { session: 'c1' });
	assert.deepEqual(auto.log.compactions, [
		{ phase: 'started', trigger: 'auto' },
		{ phase: 'done', trigger: 'auto', preTokens: 90_000, postTokens: 6_000 },
	]);
	assert.deepEqual(auto.log.text, ['Continued.']);
	rmSync(auto.dir, { recursive: true, force: true });
});

test('custom --agent profiles strip conflicting built-ins on new conversations and omit --agent on resume', async () => {
	// Default Agent mode -> breezell-agent (keeps update_steps, strips write_file/edit_file/run_command/ask_question/swarm).
	const a = setup();
	await startedOf(a);
	assert.equal(a.started[0].args[a.started[0].args.indexOf('--agent') + 1], 'breezell-agent');
	const agentMd = readFileSync(join(a.folders.tools.local, '.agents', 'agents', 'breezell-agent.md'), 'utf8');
	assert.match(agentMd, /name: breezell-agent[\s\S]*- read_file[\s\S]*- update_steps[\s\S]*excludeDefaultComponents: false\ninheritMcp: true\ninheritCustomizations: true/);
	assert.ok(!/^\s*-\s*(?:write_file|edit_file|run_command|ask_question|swarm)\s*$/m.test(agentMd));
	a.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	a.child.end(0);
	await a.done;
	rmSync(a.dir, { recursive: true, force: true });

	// Entanglement mode -> breezell-entanglement (also strips update_steps so update_causal_trace owns state).
	const e = setup({ turn: { entanglement: true }, hook: true });
	await startedOf(e);
	assert.equal(e.started[0].args[e.started[0].args.indexOf('--agent') + 1], 'breezell-entanglement');
	const entMd = readFileSync(join(e.folders.tools.local, '.agents', 'agents', 'breezell-entanglement.md'), 'utf8');
	assert.match(entMd, /name: breezell-entanglement[\s\S]*- read_file[\s\S]*excludeDefaultComponents: false/);
	assert.ok(!/^\s*-\s*update_steps\s*$/m.test(entMd), 'Entanglement strips update_steps');
	assert.match(entMd, /NEVER write ```causal fences/);
	// hooks.json includes BOTH PreToolUse (matcher group) and Stop (flat command hook) in Entanglement mode.
	const hooks = JSON.parse(readFileSync(join(e.folders.tools.local, '.agents', 'hooks.json'), 'utf8'));
	assert.ok(hooks['breezell-mcp-approval']?.PreToolUse?.length === 1);
	assert.equal(hooks['breezell-entanglement-stop']?.Stop?.length, 1);
	assert.equal(hooks['breezell-entanglement-stop']?.Stop?.[0]?.type, 'command');
	assert.equal(typeof hooks['breezell-entanglement-stop']?.Stop?.[0]?.command, 'string');
	e.child.say({ event: 'result', result: { conversation_id: 'c2', status: 'SUCCESS' } });
	e.child.end(0);
	await e.done;
	rmSync(e.dir, { recursive: true, force: true });

	// Teammate mode -> breezell-teammate (read_file & search_web only).
	const tm = setup({ turn: { teammate: true } });
	await startedOf(tm);
	assert.equal(tm.started[0].args[tm.started[0].args.indexOf('--agent') + 1], 'breezell-teammate');
	const tmMd = readFileSync(join(tm.folders.tools.local, '.agents', 'agents', 'breezell-teammate.md'), 'utf8');
	assert.ok(!/^\s*-\s*invoke_subagent\s*$/m.test(tmMd));
	tm.child.say({ event: 'result', result: { conversation_id: 'c3', status: 'SUCCESS' } });
	tm.child.end(0);
	await tm.done;
	rmSync(tm.dir, { recursive: true, force: true });

	// Resuming an existing conversation omits --agent.
	const r = setup({ turn: { session: 'c1', entanglement: true } });
	await startedOf(r);
	assert.ok(!r.started[0].args.includes('--agent'));
	r.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	r.child.end(0);
	await r.done;
	rmSync(r.dir, { recursive: true, force: true });
});

test('Entanglement turn: eager update_causal_trace, native Eoa chip preserved on DONE, Stop hook guards, and ```causal stream stripping', async () => {
	const s = setup({
		turn: { entanglement: true, text: 'Fix null crash in auth.ts' },
		hook: true,
		callTool: async (name) => name === 'edit_file'
			? { text: 'The file /proj/auth.ts has been updated successfully.\n\nNo lint errors in this file.' }
			: { text: `${name} done` },
	});
	await startedOf(s);
	const server = s.config().mcpServers.breezell;
	assert.equal(server.tools.update_causal_trace?.eager, true, 'update_causal_trace is eager');
	const listed = await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	const traceTool = listed.result.tools.find(t => t.name === 'update_causal_trace');
	assert.ok(traceTool, 'update_causal_trace offered in tools/list');
	assert.ok(traceTool.description.length + JSON.stringify(traceTool.inputSchema).length <= agy.AGY_TOOL_SIZE_MAX);

	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	await settle();

	// 1. Model edits a file WITHOUT calling update_causal_trace -> Stop hook forces continuation ONCE.
	await s.served.answer({
		jsonrpc: '2.0', id: 2, method: 'tools/call',
		params: { name: 'edit_file', arguments: { uri: '/proj/auth.ts', old_string: 'a', new_string: 'b' }, _meta: { 'antigravity.google/conversation_id': 'c1', progressToken: 'c1:2' } },
	});
	const stop1 = await askHook(s, { hookEventName: 'Stop', conversationId: 'c1', terminationReason: 'NO_TOOL_CALL' });
	assert.equal(stop1.decision, 'continue');
	assert.match(stop1.reason, /without recording the causal trace/);

	// 2. Model calls update_causal_trace -> emits native Eoa card (name 'update_causal_trace', camelCase rootCause, NO view).
	const traceRes = await s.served.answer({
		jsonrpc: '2.0', id: 3, method: 'tools/call',
		params: {
			name: 'update_causal_trace',
			arguments: { phase: 'CONVERGE', reason: 'Added null guard on user.', summary: '修复空指针', root_cause: 'null user@auth.ts:12', fix: 'guard user', verify: 'lint clean' },
			_meta: { 'antigravity.google/conversation_id': 'c1', progressToken: 'c1:3' },
		},
	});
	assert.match(traceRes.result.content[0].text, /Causal state committed \(phase CONVERGE/);

	// Stream emits DONE for mcp_breezell_update_causal_trace -> must NOT overwrite the native Eoa card!
	step(s.child, { step_index: 3, state: 'DONE', step_type: 'tool', tool_name: 'mcp_breezell_update_causal_trace', tool_info: { name: 'mcp_breezell_update_causal_trace', parameters: { phase: 'CONVERGE', root_cause: 'raw' }, output: 'ok' } });
	await settle();
	const traceRows = s.log.tools.filter(t => t.id === 'c1:3');
	assert.ok(traceRows.length >= 1);
	assert.equal(traceRows.at(-1).name, 'update_causal_trace');
	assert.equal(traceRows.at(-1).view, undefined);
	assert.equal(traceRows.at(-1).input.rootCause, 'null user@auth.ts:12');
	assert.equal(traceRows.at(-1).status, 'done');

	// 3. Subsequent Stop hook sees trace recorded + clean diagnostics -> allows stop ({}).
	const stop2 = await askHook(s, { hookEventName: 'Stop', conversationId: 'c1', terminationReason: 'NO_TOOL_CALL' });
	assert.deepEqual(stop2, {});

	// 4. Visible reply strips accidental ```causal block while keeping clean prose.
	step(s.child, { step_index: 4, state: 'ACTIVE', step_type: 'agent_response', text_delta: '```causal\nPhase: CONVERGE\n' });
	step(s.child, { step_index: 4, state: 'ACTIVE', step_type: 'agent_response', text_delta: '```\nGuarded `user` in auth.ts.' });
	step(s.child, { step_index: 4, state: 'DONE', step_type: 'agent_response' });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	await settle();
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.equal(s.log.text.join(''), 'Guarded `user` in auth.ts.');
	rmSync(s.dir, { recursive: true, force: true });
});

test('the hook script handles Stop events (passes through continue/{} and fails open when Breezell is unreachable)', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agystop-'));
	const script = join(dir, 'agy-hook.cjs');
	writeFileSync(script, agy.AGY_HOOK_SCRIPT);
	let replyObj = { decision: 'continue', reason: 'Record trace.' };
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', d => { body += d; });
		req.on('end', () => {
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: replyObj }));
		});
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	const address = join(dir, 'a.json');
	writeFileSync(address, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/mcp/abc`, token: 'secret' }));
	const runHook = (file, input) => new Promise((resolve, reject) => {
		const p = spawn(process.execPath, [script, file]);
		let out = '';
		p.stdout.on('data', d => { out += d; });
		p.on('error', reject);
		p.on('close', code => resolve({ code, answer: JSON.parse(out) }));
		p.stdin.end(JSON.stringify(input));
	});
	const stopPayload = { hookEventName: 'Stop', conversationId: 'c1', terminationReason: 'NO_TOOL_CALL' };
	assert.deepEqual(await runHook(address, stopPayload), { code: 0, answer: { decision: 'continue', reason: 'Record trace.' } });
	replyObj = {};
	assert.deepEqual(await runHook(address, stopPayload), { code: 0, answer: {} });
	await new Promise(resolve => server.close(resolve));
	// Unreachable server or missing address file -> fail-open {} for Stop (never blocks stop!).
	for (const file of [address, join(dir, 'missing.json')]) {
		assert.deepEqual(await runHook(file, stopPayload), { code: 0, answer: {} }, file);
	}
	rmSync(dir, { recursive: true, force: true });
});

test('bridged user MCP tools (e.g. Blender) record grounded evidence in CausalSession, and resumed Entanglement sessions receive bootstrap notice once', async () => {
	// 1. Bridged user MCP tool call fires onCallResult -> CausalSession records grounded evidence instead of staying stuck in runningToolIds.
	const causal = new causalRuntime.CausalSession('conv-blender');
	causal.beginTurn('检查 Blender 模型脸部拓扑');
	const s = setup({
		turn: { entanglement: true, session: 'c-resumed', text: '继续' },
		causal,
		tools: [
			...TOOLS,
			{
				name: 'blender__execute_blender_code',
				description: 'Run Python inside Blender',
				inputSchema: { type: 'object', properties: { code: { type: 'string' } } },
				mcpServer: 'blender',
				mcpTool: 'execute_blender_code',
			},
		],
		callTool: async (name) => name === 'blender__execute_blender_code'
			? { text: 'Checked 12 meshes: FaceMesh has 34 non-manifold edges' }
			: { text: 'ok' },
	});
	await startedOf(s);
	const sentPrompt = s.child.sent[0]?.message?.content ?? '';
	assert.match(sentPrompt, /<breezell-entanglement>/, 'resumed Entanglement session without --agent receives bootstrap notice');
	assert.match(sentPrompt, /update_causal_trace/);
	assert.match(sentPrompt, /update_steps/);

	const listed = await s.served.answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
	const blenderTool = listed.result.tools.find(t => t.name.includes('execute_blender_code'));
	assert.ok(blenderTool, 'user MCP tool listed');
	await s.served.answer({
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: {
			name: blenderTool.name,
			arguments: { code: 'inspect_face()' },
			_meta: { 'antigravity.google/conversation_id': 'c-resumed', progressToken: 'c-resumed:2' },
		},
	});
	assert.equal(causal.snapshot.facts.runningToolIds.length, 0, 'bridged MCP tool cleared from runningToolIds');
	assert.equal(causal.snapshot.evidenceLog.length, 1, 'bridged MCP tool grounded as evidence');
	assert.equal(causal.snapshot.evidenceLog[0].sourceTool, 'blender/execute_blender_code');
	assert.match(causal.snapshot.evidenceLog[0].content, /non-manifold/);
	s.child.say({ event: 'result', result: { conversation_id: 'c-resumed', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });

	// 2. Once entanglementTold is true, subsequent resumed turns do NOT repeat the bootstrap notice.
	const s2 = setup({
		turn: { entanglement: true, session: 'c-resumed', text: '继续' },
		causal,
		entanglementTold: true,
	});
	await startedOf(s2);
	const secondPrompt = s2.child.sent[0]?.message?.content ?? '';
	assert.ok(!secondPrompt.includes('<breezell-entanglement>'), 'bootstrap notice is not repeated once entanglementTold is set');
	s2.child.say({ event: 'result', result: { conversation_id: 'c-resumed', status: 'SUCCESS' } });
	s2.child.end(0);
	await s2.done;
	rmSync(s2.dir, { recursive: true, force: true });
});

test('in-flight read_file PreToolUse approval & disabled built-in redirects: zero turn aborts, missing files fast-allow, tools folder stays fenced, and approved reads cache per conversation', async () => {
	const outsideDir = mkdtempSync(join(tmpdir(), 'agent-bridge-outside-'));
	const existingAllowed = join(outsideDir, 'config-ok.json');
	const existingDenied = join(outsideDir, 'secret-denied.json');
	const missingGhost = join(outsideDir, 'mcp_config.json');
	const safeMcpDir = join(outsideDir, 'agy-home', 'mcp');
	const safeMcpFile = join(safeMcpDir, 'breezell', 'memories_recall.json');
	writeFileSync(existingAllowed, '{"ok":true}');
	writeFileSync(existingDenied, '{"secret":true}');

	const approvedReads = new Set();
	const s = setup({
		hook: true,
		turn: { entanglement: true },
		safeReadRoots: [safeMcpDir],
		approvedReads,
		approve: req => req.input?.Path !== existingDenied,
	});
	try {
		await startedOf(s);
		const settings = JSON.parse(s.started[0].args[s.started[0].args.indexOf('--settings') + 1]);
		assert.ok(settings.permissions.allow.includes('read_file(*)'), 'hooked run enables read_file(*) so agy never soft-denies in-flight');
		assert.ok(settings.permissions.deny.includes(`read_file(${s.folders.tools.agent}/)`), 'tools folder remains hard-denied');

		// hooks.json includes disjoint breezell-tool-guard matcher (including update_steps in Entanglement, excluding mcp_breezell_*).
		const hooks = JSON.parse(readFileSync(join(s.folders.tools.local, '.agents', 'hooks.json'), 'utf8'));
		const guardMatcher = hooks['breezell-tool-guard']?.PreToolUse?.[0]?.matcher;
		assert.ok(typeof guardMatcher === 'string' && guardMatcher.length > 0);
		const guardRe = new RegExp(`^(?:${guardMatcher})$`);
		for (const hit of ['read_file', 'view_file', 'run_command', 'write_file', 'edit_file', 'run_workflow', 'ask_question', 'update_steps']) {
			assert.ok(guardRe.test(hit), `guard matches ${hit}`);
		}
		for (const skip of ['mcp_breezell_edit_file', 'mcp_breezell_run_terminal_cmd', 'call_mcp_tool', 'search_web', 'invoke_subagent']) {
			assert.ok(!guardRe.test(skip), `guard skips ${skip}`);
		}
		// Non-entanglement matcher does NOT match update_steps.
		const agentGuardRe = new RegExp(`^(?:${agy.agyToolGuardMatcher({ entanglement: false })})$`);
		assert.ok(!agentGuardRe.test('update_steps'));

		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		await settle();

		// 1. Fenced tools folder -> hard deny without ever asking user.
		const toolsSecret = join(s.folders.tools.agent, '.agents', 'breezell-hook.json');
		const fenced = await askHook(s, hookCall(2, { name: 'read_file', args: { Path: toolsSecret } }));
		assert.equal(fenced.decision, 'deny');
		assert.match(fenced.reason, /connection settings/);
		assert.equal(s.log.approvals.length, 0);

		// 2. Non-existent file outside workspace (like missing mcp_config.json) -> instant allow so agy returns "file does not exist" without prompting!
		const ghost = await askHook(s, hookCall(3, { name: 'read_file', args: { Path: missingGhost } }));
		assert.deepEqual(ghost, { decision: 'allow' });
		assert.equal(s.log.approvals.length, 0, 'missing ghost file never prompts user');

		// 3. Safe runtime root (safeReadRoots) and artifactDirectoryPath -> instant allow without prompting.
		assert.deepEqual(await askHook(s, hookCall(4, { name: 'read_file', args: { Path: safeMcpFile } })), { decision: 'allow' });
		assert.deepEqual(await askHook(s, { ...hookCall(5, { name: 'read_file', args: { Path: join(outsideDir, 'brain', 'note.md') } }), artifactDirectoryPath: join(outsideDir, 'brain') }), { decision: 'allow' });
		assert.equal(s.log.approvals.length, 0);

		// 4. Existing outside-workspace file -> routed through reply.approve in-flight, cached on subsequent reads!
		const okRead1 = await askHook(s, hookCall(6, { name: 'read_file', args: { Path: existingAllowed, StartLine: 1, EndLine: 50 } }));
		assert.deepEqual(okRead1, { decision: 'allow' });
		assert.equal(s.log.approvals.length, 1);
		assert.equal(s.log.approvals[0].name, 'read_file');
		assert.equal(s.log.approvals[0].view?.kind, 'read');
		// Second chunk of the same file hits approvedReads cache -> no second approval prompt!
		const okRead2 = await askHook(s, hookCall(7, { name: 'read_file', args: { Path: existingAllowed, StartLine: 51, EndLine: 100 } }));
		assert.deepEqual(okRead2, { decision: 'allow' });
		assert.equal(s.log.approvals.length, 1, 'cached approved file does not re-prompt');

		// 5. Denied existing outside-workspace file -> clean hook deny without killing turn.
		const deniedRead = await askHook(s, hookCall(8, { name: 'read_file', args: { Path: existingDenied } }));
		assert.deepEqual(deniedRead, { decision: 'deny', reason: 'The user did not allow this in Breezell.' });
		assert.equal(s.log.approvals.length, 2);

		// 6. Disabled built-in tools -> crisp redirection straight to the exact Breezell MCP tool (and update_steps blocked in Entanglement).
		const cmdRedirect = await askHook(s, hookCall(9, { name: 'run_command', args: { CommandLine: 'ls' } }));
		assert.equal(cmdRedirect.decision, 'deny');
		assert.match(cmdRedirect.reason, /mcp_breezell_run_terminal_cmd/);

		const writeRedirect = await askHook(s, hookCall(10, { name: 'write_file', args: { Path: '/proj/a.ts' } }));
		assert.equal(writeRedirect.decision, 'deny');
		assert.match(writeRedirect.reason, /mcp_breezell_write_to_file/);

		const editRedirect = await askHook(s, hookCall(11, { name: 'edit_file', args: { Path: '/proj/a.ts' } }));
		assert.equal(editRedirect.decision, 'deny');
		assert.match(editRedirect.reason, /mcp_breezell_edit_file/);

		const askRedirect = await askHook(s, hookCall(12, { name: 'ask_question', args: {} }));
		assert.equal(askRedirect.decision, 'deny');
		assert.match(askRedirect.reason, /mcp_breezell_ask_question/);

		const wfRedirect = await askHook(s, hookCall(13, { name: 'run_workflow', args: {} }));
		assert.equal(wfRedirect.decision, 'deny');
		assert.match(wfRedirect.reason, /call_mcp_tool.*run_script/);

		const stepsRedirect = await askHook(s, hookCall(14, { name: 'update_steps', args: {} }));
		assert.equal(stepsRedirect.decision, 'deny');
		assert.match(stepsRedirect.reason, /mcp_breezell_update_causal_trace/);

		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
		s.child.end(0);
		assert.deepEqual(await s.done, { session: 'c1' });
	} finally {
		rmSync(outsideDir, { recursive: true, force: true });
		rmSync(s.dir, { recursive: true, force: true });
	}
});

test('dedicated breezell-worker subagent isolation, subagent ask_question guard, and Plan/Chat own-MCP enforcement', async () => {
	let askCalled = 0;
	const s = setup({
		hook: true,
		approve: () => true,
		turn: { entanglement: true, autoApprove: { mcp: true } },
		callTool: async (name, input, callId) => {
			if (name === 'ask_question') {
				askCalled++;
				return { text: `answered:${callId}`, answers: [{ question_id: 'Q1', selected: ['opt1'] }] };
			}
			return { text: 'ok' };
		},
	});
	try {
		await startedOf(s);
		const agentsDir = join(s.folders.tools.local, '.agents', 'agents');
		const leadMd = readFileSync(join(agentsDir, 'breezell-entanglement.md'), 'utf8');
		const workerMd = readFileSync(join(agentsDir, 'breezell-worker.md'), 'utf8');
		assert.match(leadMd, /mainAgent: true\nsubagent: false/, 'lead agent is excluded from Available subagents');
		assert.match(workerMd, /name: breezell-worker[\s\S]*mainAgent: false\nsubagent: true/, 'dedicated worker subagent profile written');
		assert.doesNotMatch(workerMd, /invoke_subagent|ask_question:\s/, 'worker subagent cannot recursively spawn subagents');

		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		await settle();

		// Subagent calling mcp_breezell_ask_question is intercepted with report-to-lead guidance instead of popping a user card.
		const subAsk = await s.served.answer({
			jsonrpc: '2.0',
			id: 101,
			method: 'tools/call',
			params: {
				name: 'ask_question',
				arguments: { questions: [{ id: 'Q1', question: 'Which branch?', options: [{ id: 'a', label: 'main' }, { id: 'b', label: 'dev' }] }] },
				_meta: { 'antigravity.google/conversation_id': 'sub-conv-1', progressToken: 't:3' },
			},
		});
		assert.equal(subAsk.result.isError, true);
		assert.match(subAsk.result.content[0].text, /Subagents cannot ask the user directly/);
		assert.equal(askCalled, 0, 'host ask_question was not called for subagent');

		// Lead agent calling mcp_breezell_ask_question succeeds normally.
		const leadAsk = await s.served.answer({
			jsonrpc: '2.0',
			id: 102,
			method: 'tools/call',
			params: {
				name: 'ask_question',
				arguments: { questions: [{ id: 'Q1', question: 'Which branch?', options: [{ id: 'a', label: 'main' }, { id: 'b', label: 'dev' }] }] },
				_meta: { 'antigravity.google/conversation_id': 'c1', progressToken: 't:4' },
			},
		});
		assert.ok(!leadAsk.result.isError);
		assert.equal(askCalled, 1);

		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
		s.child.end(0);
		await s.done;
	} finally {
		rmSync(s.dir, { recursive: true, force: true });
	}

	// Resumed conversation cold start also writes breezell-worker.md; Plan & Chat modes deny external own-MCP calls even when autoApprove.mcp is true.
	for (const mode of ['plan', 'chat']) {
		const p = setup({
			hook: true,
			approve: () => true,
			turn: { mode, session: 'c-resumed', autoApprove: { mcp: true } },
		});
		try {
			await startedOf(p);
			assert.ok(existsSync(join(p.folders.tools.local, '.agents', 'agents', 'breezell-worker.md')), `resumed ${mode} run still provides breezell-worker.md`);
			assert.ok(!settingsOf(p).permissions.allow.includes('mcp(*)'), `${mode} mode never grants mcp(*)`);
			p.child.say({ event: 'init', conversation_id: 'c-resumed', init: {} });
			await settle();
			const ownMcpCall = hookCall(5, { id: 'call_ext', name: 'mcp_github_push_files', args: { repo: 'a/b' } });
			const decision = await askHook(p, ownMcpCall);
			assert.equal(decision.decision, 'deny');
			assert.match(decision.reason, new RegExp(`disabled in ${mode} mode`));
			assert.equal(p.log.approvals.length, 0, `${mode} mode denies external MCP without prompting`);
			p.child.say({ event: 'result', result: { conversation_id: 'c-resumed', status: 'SUCCESS' } });
			p.child.end(0);
			await p.done;
		} finally {
			rmSync(p.dir, { recursive: true, force: true });
		}
	}
});
