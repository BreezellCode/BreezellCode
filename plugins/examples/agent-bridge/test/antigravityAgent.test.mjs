// A turn of Antigravity CLI against a fake process: what goes in (its arguments, the rules of the run, the MCP
// server it is given, the message), what comes out of its stream (words as they are written, its tool calls and
// their results, what each model request used, the end), and Breezell's tools as it calls them (asked about on
// their row, run, refused). No real agy runs here; the event shapes are agy 1.5.17's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { execSync, spawn } from 'node:child_process';
import { fakeChild } from './fake-child.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-agyturn-'));
await esbuild.build({ entryPoints: [join(root, 'src/agents/antigravity/index.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'agyturn.cjs'), logLevel: 'silent' });
const agy = require(join(out, 'agyturn.cjs'));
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
	const log = { text: [], tools: [], sessions: [], usage: [], compactions: [], approvals: [], order: [] };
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
function setup({ turn = {}, approve, tools = TOOLS, stallMs, toolPathOf, told, transcripts, thoughtWaitMs, followMs, modelIdOf, liveSteps, liveMs, compactWaitMs, keepAlive, model = 'gemini-4-hydrogen-high', ownMcpTold, result, hook, texts, callTool } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agyconv-'));
	const folders = { tools: { local: join(dir, 'tools'), agent: join(dir, 'tools') }, attachments: { local: join(dir, 'attachments'), agent: join(dir, 'attachments') } };
	const child = fakeChild();
	/** The programs it starts, in order: the first is `child`; a later one is made when it starts, or before by the test. */
	const children = [child];
	const childAt = i => children[i] ??= fakeChild();
	const started = [];
	const target = { where: 'native', path: '/home/u/.local/bin/agy', configDir: async () => undefined, ask: async () => ({ code: 0, stdout: '', stderr: '' }), start: (args, cwd, env) => { started.push({ args, cwd, env }); return childAt(started.length - 1); } };
	const ran = [];
	const served = { answer: undefined, disposed: false };
	const run = {
		folders,
		model,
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
		...(compactWaitMs !== undefined ? { compactWaitMs } : {}),
		...(ownMcpTold ? { ownMcpTold } : {}),
	};
	const controls = {
		breezellTools: tools,
		callBreezellTool: async (name, input, id) => { ran.push([name, input, id]); return callTool ? callTool(name, input, id) : result?.(name) ?? (name === 'ask_question' ? { text: 'The user answered: Tabs', answers: [{ question_id: 'q1', selected: ['Tabs'] }] } : name === 'memories_recall' ? { text: '2 memories', resultType: 'search', count: 2 } : { text: `${name} done` }); },
		...(stallMs ? { stallMs } : {}),
		...(keepAlive ? { keepAlive } : {}),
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
	assert.ok(settings.permissions.allow.includes('read_file(*)'), 'reading files allowed without prompting');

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

test('Breezell\'s variables for the program (Turn.env): agy started with them, so its hooks and its own MCP servers have them; none: as before', async () => {
	for (const env of [{ HF_NO_BROWSER: '1', HYPERFRAMES_SKIP_SKILLS: null }, undefined]) {
		const s = setup({ turn: env ? { env } : {} });
		await startedOf(s);
		assert.deepEqual(s.started[0].env, env);
		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
		s.child.end(0);
		await s.done;
		rmSync(s.dir, { recursive: true, force: true });
	}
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

test('stopped half way, then a supplement: it goes on in its conversation, and its message has what the user said and Breezell\'s notice of the cut', async () => {
	const notice = '[System Notice] The user pressed Stop on your previous reply before it finished.\n\nYour to-do list still had these open when it was cut short:\n- [pending] Add the field to the form';
	const stopped = setup();
	await startedOf(stopped);
	stopped.child.kill = () => { };
	stopped.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(stopped.child, { step_index: 1, state: 'ACTIVE', step_type: 'PLANNER_RESPONSE', text_delta: 'Now the form' });
	await settle();
	stopped.cancel.cancel();
	stopped.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'INTERRUPTED' } });
	stopped.child.end(130);
	const { session, error } = await stopped.done;
	assert.deepEqual([session, error], ['c1', undefined], 'its conversation is known, and the Stop is no error');
	const next = setup({ turn: { session, text: 'it must also be read-only', notices: [notice] } });
	await startedOf(next);
	const { args } = next.started[0];
	assert.deepEqual(args.slice(args.indexOf('--conversation'), args.indexOf('--conversation') + 2), ['--conversation', 'c1']);
	const { content } = next.child.sent[0].message;
	assert.ok(content.startsWith('it must also be read-only'), content);
	assert.ok(content.includes(`<breezell-notices>\nFrom Breezell, not from the user:\n\n${notice}`), content);
	next.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	next.child.end(0);
	await next.done;
	for (const each of [stopped, next]) { rmSync(each.dir, { recursive: true, force: true }); }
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
	const saved = join(s.folders.attachments.local, '1-screen_shot.png');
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
	assert.equal(s.config().mcpServers.breezell.tools.run_script.eager, true);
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

test('classic Gemini delegates via Breezell only, with no extra approval or duplicate tool event', async () => {
	const names = ['spawn_subagent', 'read_subagent', 'message_subagent', 'close_subagent'];
	const tools = names.map(name => ({ name, description: name, inputSchema: schema, loadAtStart: true }));
	for (const hook of [false, true]) {
		const s = setup({ hook, tools, turn: { autoApprove: { mcp: true }, ...(hook ? { session: 'c1' } : {}) } });
		await startedOf(s);
		try {
			const groups = JSON.parse(readFileSync(join(s.folders.tools.local, '.agents', 'hooks.json'), 'utf8'));
			assert.equal(!!groups['breezell-mcp-approval'], hook);
			const [rule] = groups['breezell-subagents'].PreToolUse;
			assert.equal(rule.matcher, '^invoke_subagent$');
			assert.equal(JSON.parse(execSync(rule.hooks[0].command, { encoding: 'utf8' })).decision, 'deny');
			assert.match(s.child.sent[0].message.content, /mcp_breezell_spawn_subagent/);
			s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
			for (const [i, name] of names.entries()) {
				assert.ok(s.config().mcpServers.breezell.tools[name].eager);
				const args = { name: 'review', task: 'review the copy' };
				const call = { step_index: i, step_type: 'tool', tool_name: 'mcp_breezell_' + name, tool_info: { parameters: args } };
				step(s.child, { ...call, state: 'ACTIVE' });
				const response = await s.served.answer({ jsonrpc: '2.0', id: i, method: 'tools/call', params: {
					name, arguments: args, _meta: { 'antigravity.google/conversation_id': 'c1', progressToken: 'token:' + i },
				} });
				assert.equal(response.result.content[0].text, name + ' done');
				step(s.child, { ...call, state: 'DONE' });
			}
			assert.deepEqual(s.ran.map(([name, , id]) => [name, id]), names.map((name, i) => [name, 'c1:' + i]));
		} finally {
			s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'ok' } });
			s.child.end(0);
			await s.done;
			rmSync(s.dir, { recursive: true, force: true });
		}
		assert.deepEqual(s.log.approvals, []);
		assert.deepEqual(s.log.tools, []);
	}
});

test('classic Gemini: a foreign step cannot delegate and old MCP requests without a step id keep a stable per-turn id', async () => {
	const handles = [];
	for (let turn = 0; turn < 2; turn++) {
		const s = setup({ tools: [{ name: 'spawn_subagent', description: 'Delegate', inputSchema: schema }] });
		await startedOf(s);
		try {
			s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
			const send = (id, meta) => s.served.answer({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'spawn_subagent', arguments: { task: 'review' }, _meta: meta } });
			assert.ok((await send(1, { 'antigravity.google/conversation_id': 'foreign', progressToken: 'a:2' })).error);
			for (const id of [2, 2, 3]) await send(id);
			assert.equal(s.ran.length, 3);
			const [first, retry, other] = s.ran.map(row => row[2]);
			assert.ok(first);
			assert.equal(first, retry);
			assert.notEqual(first, other);
			handles.push(first);
		} finally {
			s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
			s.child.end(0);
			await s.done;
			rmSync(s.dir, { recursive: true, force: true });
		}
	}
	assert.notEqual(handles[0], handles[1]);
});

test('a Gemini member cannot delegate, other agy models keep their own agent', async () => {
	for (const model of ['gemini-fixture', 'other-model']) {
		const s = setup({ tools: [], hook: true, turn: { model, teammate: true } });
		await startedOf(s);
		const groups = JSON.parse(readFileSync(join(s.folders.tools.local, '.agents', 'hooks.json'), 'utf8'));
		s.child.say({ event: 'result', result: { status: 'SUCCESS' } });
		s.child.end(0);
		await s.done;
		rmSync(s.dir, { recursive: true, force: true });
		assert.equal(!!groups['breezell-subagents'], model === 'gemini-fixture');
		assert.doesNotMatch(s.child.sent[0].message.content, /mcp_breezell_spawn_subagent/);
	}
});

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
		const hooks = JSON.parse(readFileSync(join(s.folders.tools.local, '.agents', 'hooks.json'), 'utf8'));
		assert.deepEqual(Object.keys(hooks), ['breezell-subagents'], 'no MCP approval hook: only the static subagent guard');
		assert.ok(!existsSync(join(s.folders.tools.local, '.agents', 'breezell-hook.json')));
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
		// Breezell keeps a row's first end: it never ends as done first.
		const rows = s.log.tools.filter(t => t.id === 'c1:2');
		assert.deepEqual(rows.map(t => t.status), ['running', 'error'], `${pick} ${silent}: its row ends once, as failed`);
		assert.equal(rows.at(-1).output, silent ? agy.AGY_NOT_RUN : refusal.message);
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

test('a read agy refused with nothing said (a file under .vscode, as agy 1.5.27 does): its row ends once, as not run, and the stop names the file; one that ran is done', async () => {
	const s = setup({ texts: GRANT_TEXTS });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
	step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response' });
	const read = (index, Path, end) => {
		step(s.child, { step_index: index, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path } } });
		step(s.child, { step_index: index, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path }, ...end } });
	};
	// As agy streamed them: the one it refused ends DONE with no output and no error; its result alone says so.
	read(2, '/proj/src/a.cpp', { output: '40 lines, 1200 bytes' });
	read(3, '/proj/.vscode/run.ps1', {});
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: '', denied_actions: [{ action: 'read_file', display_name: 'ReadFile' }] } });
	await settle();
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.tools.filter(t => t.id === 'c1:2').map(t => t.status), ['running', 'done']);
	const refused = s.log.tools.filter(t => t.id === 'c1:3');
	assert.deepEqual(refused.map(t => [t.status, t.output]), [['running', undefined], ['error', agy.AGY_NOT_RUN]], 'never done first');
	assert.deepEqual(s.log.text, ['\n\nStopped: `read_file(/proj/.vscode/run.ps1)` needs approval.\n']);
	rmSync(s.dir, { recursive: true, force: true });
});

test('a call that ran and returned nothing (an empty file) is done: once its model is asked again, or at its result when nothing was refused', async () => {
	for (const goesOn of [true, false]) {
		const s = setup({ texts: GRANT_TEXTS });
		await startedOf(s);
		s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
		step(s.child, { step_index: 0, state: 'DONE', step_type: 'user_input' });
		step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response' });
		step(s.child, { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/empty.txt' } } });
		step(s.child, { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/proj/empty.txt' } } });
		await settle();
		assert.deepEqual(s.log.tools.filter(t => t.id === 'c1:2').map(t => t.status), ['running'], 'not known yet');
		if (goesOn) {
			step(s.child, { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'It is empty.' });
			await settle();
			assert.deepEqual(s.log.tools.filter(t => t.id === 'c1:2').map(t => t.status), ['running', 'done'], 'its model was asked again: it ran');
		}
		s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: goesOn ? 'It is empty.' : '' } });
		await settle();
		s.child.end(0);
		assert.deepEqual(await s.done, { session: 'c1' });
		assert.deepEqual(s.log.tools.filter(t => t.id === 'c1:2').map(t => t.status), ['running', 'done'], `${goesOn}: done once`);
		assert.deepEqual(s.log.text, goesOn ? ['It is empty.'] : [], 'no stop told');
		rmSync(s.dir, { recursive: true, force: true });
	}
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
	assert.deepEqual(agy.agyRefusalOf('permission check failed for mcp "probe/ping": user denied permission for mcp(probe/ping)\nDo not attempt it.'), { kind: 'mcp', target: 'probe/ping' });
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

test('trustedWorkspaces in --settings: trusts tools folder, workspace cwd, and addDirs (cleaned and deduplicated, including Windows roots)', async () => {
	// Direct agySettings helper: strips trailing slashes except roots and deduplicates.
	const folders = { tools: { local: '/t/', agent: '/t/' }, attachments: { local: '/a', agent: '/a' } };
	const direct = agy.agySettings(folders, [], { trusted: ['/proj/', '/proj', '/', 'C:\\', 'C:\\repo\\', '/extra/'] });
	assert.deepEqual(direct.trustedWorkspaces, ['/t', '/proj', '/', 'C:\\', 'C:\\repo', '/extra']);

	// Wired into runAgyTurn: includes tools folder, cwd, and addDirs.
	const s = setup({ turn: { cwd: '/proj/', addDirs: ['/other/', '/proj'] } });
	await startedOf(s);
	const settings = JSON.parse(s.started[0].args[s.started[0].args.indexOf('--settings') + 1]);
	assert.deepEqual(settings.trustedWorkspaces, [s.folders.tools.agent, '/proj', '/other']);
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	rmSync(s.dir, { recursive: true, force: true });
});

test('context breakdown and window from liveSteps.readContext(): splits Breezell vs external MCP tools, flags rulesInConversation, and caches window across turns', async () => {
	const meta = {
		maxContextTokens: 512_000,
		totalTokens: 20_000,
		groups: [
			{ name: 'System Prompt', type: 1, tokens: 3_000 },
			{
				name: 'Tools', type: 2, tokens: 8_000, children: [
					{ name: 'read_file', tokens: 1_000 },
					{ name: 'mcp_breezell_edit_file', tokens: 2_000 },
					{ name: 'mcp_breezell_mcp_github_search', tokens: 1_500 },
					{ name: 'mcp_linear_list', tokens: 500 },
				],
			},
			{ name: 'Rules', type: 3, tokens: 600 },
			{ name: 'MCP Tools', type: 4, tokens: 400 },
			{ name: 'Skills', type: 5, tokens: 1_200 },
			{ name: 'Subagents', type: 6, tokens: 300 },
			{ name: 'Chat Messages', type: 7, tokens: 6_500 },
		],
	};
	let currentMeta = meta;
	const reader = { read: async () => new Map(), readContext: async () => currentMeta, dispose: () => { } };
	const s = setup({ model: 'gemini-4-ctx-breakdown', liveSteps: { c1: reader } });
	await startedOf(s);
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	// First response: actual tokens (15_000) < breakdown total (20_000) -> proportional scale 0.75.
	step(s.child, { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Hi', usage: { input_tokens: 15_000, output_tokens: 100, cache_read_tokens: 0 } });
	await settle();
	// Second response: readContext returns undefined -> falls back to cached window (512_000) without parts.
	currentMeta = undefined;
	step(s.child, { step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: '!', usage: { input_tokens: 2_000, output_tokens: 50, cache_read_tokens: 14_000 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	s.child.end(0);
	await s.done;
	assert.deepEqual(s.log.usage, [
		{
			context: {
				tokens: 15_000,
				window: 512_000,
				parts: { systemPrompt: 2_250, tools: 4_500, rules: 450, skills: 900, mcp: 1_800, subagents: 225 },
				rulesInConversation: true,
			},
			models: [{ model: 'gemini-4-ctx-breakdown', inputTokens: 15_000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }],
		},
		{
			context: { tokens: 16_000, window: 512_000 },
			models: [{ model: 'gemini-4-ctx-breakdown', inputTokens: 2_000, outputTokens: 50, cacheReadTokens: 14_000, cacheWriteTokens: 0 }],
		},
	]);
	rmSync(s.dir, { recursive: true, force: true });
});

test('manual compaction (turn.compact): omits --disable-slash-commands, waits for init and Mendel readiness log before sending /compact, emits postTokens usage and compaction done, and cleans up log', async () => {
	// Missing session: fails immediately without spawning agy.
	const missing = setup({ turn: { compact: true, text: '' } });
	assert.deepEqual(await missing.done, { error: 'No Antigravity CLI conversation to compress yet.' });
	assert.equal(missing.started.length, 0);
	rmSync(missing.dir, { recursive: true, force: true });

	// Successful manual compaction with Mendel log readiness + kept-process retirement.
	const meta = {
		maxContextTokens: 512_000,
		totalTokens: 20_000,
		groups: [
			{ name: 'System Prompt', type: 1, tokens: 3_000 },
			{ name: 'Tools', type: 2, tokens: 6_000 },
			{ name: 'Chat Messages', type: 7, tokens: 11_000 },
		],
	};
	const retired = [];
	const adopted = [];
	const keepAlive = {
		conversation: 'conv-1',
		pool: {
			enabled: true,
			offersScreen: () => { },
			mayKeep: () => true,
			take: async (conv, key) => { retired.push([conv, key]); return { kept: undefined, busy: false }; },
			adopt: (conv, cand) => { adopted.push([conv, cand]); return true; },
			release: async () => { },
			retire: async () => { },
		},
	};
	const reader = { read: async () => new Map(), readContext: async () => meta, dispose: () => { } };
	const s = setup({
		model: 'gemini-4-compact-ok',
		turn: { compact: true, session: 'c1', text: '' },
		liveSteps: { c1: reader },
		compactWaitMs: 1_500,
		keepAlive,
		hook: true,
	});
	// Wait until agy process starts.
	for (let i = 0; i < 200 && !s.started.length; i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	assert.equal(s.started.length, 1);
	const { args } = s.started[0];
	assert.ok(!args.includes('--disable-slash-commands'), 'slash commands enabled for /compact');
	assert.deepEqual(args.slice(args.indexOf('--conversation'), args.indexOf('--conversation') + 2), ['--conversation', 'c1']);
	const logPath = args[args.indexOf('--log-file') + 1];
	assert.ok(logPath && logPath.startsWith(s.folders.tools.local), '--log-file passed in tools folder');
	assert.equal(s.served.answer, undefined, 'manual compact does not start MCP server');
	assert.equal(retired.length, 1, 'keepAlive pool checked so any kept --disable-slash-commands process is retired');
	assert.equal(adopted.length, 0, 'compact process is never adopted into keepAlive');
	assert.deepEqual(s.log.compactions, [{ phase: 'started', trigger: 'manual' }]);
	assert.equal(s.child.sent.length, 0, 'waits for init before writing /compact');

	// Emit init; /compact still waits until Mendel flags & slash command reload appear in logPath.
	s.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	await new Promise(resolve => setTimeout(resolve, 40));
	assert.equal(s.child.sent.length, 0, 'waits for Mendel readiness in log file');
	writeFileSync(logPath, 'INFO Fetching UseAICodeMendel flags\nINFO Slash commands unchanged after reload\n', 'utf8');
	for (let i = 0; i < 200 && !s.child.sent.length; i++) {
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	assert.deepEqual(s.child.sent, [{ event: 'user', message: { content: '/compact' } }]);

	// Suppressed text/reasoning during turn.compact; checkpoint DONE emits postTokens usage (without parts) + compaction done.
	step(s.child, { step_index: 5, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'ignored' });
	step(s.child, { step_index: 6, state: 'ACTIVE', step_type: 'checkpoint' });
	// preTokens = 18_000 + 2_000 = 20_000; overhead = 3_000 + 6_000 = 9_000; summaryTokens = 1_400 - 400 = 1_000 -> postTokens = 10_000.
	step(s.child, { step_index: 6, state: 'DONE', step_type: 'checkpoint', usage: { input_tokens: 2_000, output_tokens: 1_400, thinking_tokens: 400, cache_read_tokens: 18_000 } });
	s.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: '' } });
	s.child.end(0);
	assert.deepEqual(await s.done, { session: 'c1' });
	assert.deepEqual(s.log.text, [], 'text suppressed during manual compaction');
	assert.deepEqual(s.log.compactions, [
		{ phase: 'started', trigger: 'manual' },
		{ phase: 'done', trigger: 'manual', preTokens: 20_000, postTokens: 10_000 },
	]);
	assert.deepEqual(s.log.usage, [{
		context: { tokens: 10_000, window: 512_000 },
		models: [{ model: 'gemini-4-compact-ok', inputTokens: 2_000, outputTokens: 1_400, cacheReadTokens: 18_000, cacheWriteTokens: 0 }],
	}], 'manual compact usage omits parts so Breezell keeps previous breakdown until next turn');
	await settle();
	assert.equal(existsSync(logPath), false, 'compact log cleaned up after turn');
	rmSync(s.dir, { recursive: true, force: true });
});

test('manual compaction failure and auto-compaction during a normal turn', async () => {
	// Manual compact where agy finishes without running a checkpoint -> compaction failed + error.
	const noCheckpoint = setup({ turn: { compact: true, session: 'c1', text: '' }, compactWaitMs: 0 });
	for (let i = 0; i < 200 && !noCheckpoint.started.length; i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	noCheckpoint.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	await startedOf(noCheckpoint);
	noCheckpoint.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: 'literal text' } });
	noCheckpoint.child.end(0);
	const res1 = await noCheckpoint.done;
	assert.equal(res1.session, 'c1');
	assert.match(res1.error, /did not compact/i);
	assert.deepEqual(noCheckpoint.log.compactions, [
		{ phase: 'started', trigger: 'manual' },
		{ phase: 'failed', trigger: 'manual' },
	]);
	rmSync(noCheckpoint.dir, { recursive: true, force: true });

	// Auto-compaction during a normal turn: checkpoint ACTIVE -> DONE, then ACTIVE -> ERROR.
	const meta = {
		maxContextTokens: 512_000,
		totalTokens: 15_000,
		groups: [{ name: 'System Prompt', type: 1, tokens: 3_000 }, { name: 'Tools', type: 2, tokens: 5_000 }, { name: 'Chat Messages', type: 7, tokens: 7_000 }],
	};
	const reader = { read: async () => new Map(), readContext: async () => meta, dispose: () => { } };
	const auto = setup({ model: 'gemini-4-auto-compact', liveSteps: { c1: reader } });
	await startedOf(auto);
	auto.child.say({ event: 'init', conversation_id: 'c1', init: {} });
	step(auto.child, { step_index: 1, state: 'ACTIVE', step_type: 'checkpoint' });
	step(auto.child, { step_index: 1, state: 'DONE', step_type: 'checkpoint', usage: { input_tokens: 15_000, output_tokens: 1_200, thinking_tokens: 200, cache_read_tokens: 0 } });
	step(auto.child, { step_index: 2, state: 'ACTIVE', step_type: 'checkpoint' });
	step(auto.child, { step_index: 2, state: 'ERROR', step_type: 'checkpoint' });
	auto.child.say({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS' } });
	auto.child.end(0);
	assert.deepEqual(await auto.done, { session: 'c1' });
	assert.deepEqual(auto.log.compactions, [
		{ phase: 'started', trigger: 'auto' },
		{ phase: 'done', trigger: 'auto', preTokens: 15_000, postTokens: 9_000 },
		{ phase: 'started', trigger: 'auto' },
		{ phase: 'failed', trigger: 'auto' },
	]);
	assert.equal(auto.log.usage[0].context.tokens, 9_000);
	assert.equal(auto.log.usage[0].context.rulesInConversation, true);
	assert.deepEqual(auto.log.usage[0].context.parts, { systemPrompt: 3_000, tools: 5_000, rules: 0, skills: 0, mcp: 0, subagents: 0 });
	rmSync(auto.dir, { recursive: true, force: true });
});
