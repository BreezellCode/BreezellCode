// The managed Gemini path uses the product relay, hooks and stream state machine.
// These tests need neither a Google account nor a network connection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeChild } from './fake-child.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'bridge-verify-'));
const entry = join(out, 'runtime.cjs');
await require('esbuild').build({
	stdin: { resolveDir: root, loader: 'ts', contents: [
		'./src/agents/antigravity/runtime', './src/agents/antigravity/windowsAcl', './src/agents/antigravity/runtimeCatalog',
		'./src/agents/antigravity/turn', './src/core/tools', './src/core/keepAlive',
	].map(m => "export * from '" + m + "';").join('\n') },
	bundle: true, platform: 'node', format: 'cjs', outfile: entry,
});
const { RuntimeGate, windowsAclForUser, RUNTIME_PROBE, RUNTIME_FAILURE, RUNTIME_ENDED, runtimeAgentName, runtimeCatalog, runAgyTurn, KeptProcesses,
	AGY_INLINE_PICTURE_BYTES, PICTURES_SAVED_NOTE, PICTURES_UNSEEN_NOTE } = require(entry);
test.after(() => rmSync(out, { recursive: true, force: true }));
const launcher = { executable: process.execPath, shell: process.platform === 'win32' ? 'cmd' : 'sh', wsl: false };
const endpoint = () => ({ url: 'http://127.0.0.1:55122/mcp/a123', token: randomUUID() });
const usage = (input_tokens = 0, output_tokens = 0) => ({ input_tokens, output_tokens });
const result = (id, counts = usage()) => ({ conversation_id: id, status: 'SUCCESS', usage: counts, response: '' });
const workspace = () => mkdtempSync(join(out, 'fixture space-'));
const tools = [{ name: 'read', description: 'Read a file.', inputSchema: { type: 'object', properties: { uri: { type: 'string' } }, required: ['uri'] } }];
const prompt = 'Only the offered tools in this test.';
function fixture(dir = workspace(), resume, address = endpoint()) {
	const id = resume || randomUUID();
	const gate = new RuntimeGate(dir, launcher, address, ['read'], prompt, resume);
	const agent = runtimeAgentName(dir);
	const config = join(dir, '.agents', 'agents');
	const run = guard => JSON.parse(execFileSync(process.execPath, [join(dir, 'breezell-runtime.cjs'), guard], { encoding: 'utf8' }));
	return { dir, id, gate, agent, config, run, address };
}

function start(f) {
	f.gate.start(f.id, f.agent);
	assert.equal(f.gate.allows('initialize'), true);
	assert.equal(f.gate.allows('tools/list'), true);
	assert.deepEqual(f.run('primary'), {});
	assert.deepEqual(f.run('reserve'), { terminationBehavior: 'terminate' });
	assert.deepEqual(f.run('reserve'), {});
}

test('Gemini uses a fixed, secret-free agent definition and two independent denials', () => {
	const f = fixture();
	const md = readFileSync(join(f.config, f.agent + '.md'), 'utf8');
	assert.ok(md.includes('tools: ["read_file"]\n') && md.endsWith(prompt + '\n'));
	assert.ok(md.includes('inheritMcp: false') && md.includes('inheritCustomizations: false') && md.includes('excludeDefaultComponents: true'));
	assert.ok(!md.includes(f.address.token) && !md.includes(f.address.url));
	if (process.platform !== 'win32') assert.equal(lstatSync(join(f.dir, 'connection.json')).mode & 0o077, 0);
	for (const guard of ['primary', 'reserve']) {
		const hooks = JSON.parse(readFileSync(join(f.config, guard + '.json'), 'utf8'))['breezell-' + guard];
		const denied = hooks.PreToolUse[0];
		for (const name of ['list_resources', 'read_resource', 'manage_task', 'call_mcp_tool']) {
			assert.match(name, new RegExp(denied.matcher));
			assert.doesNotMatch('mcp_breezell_' + name, new RegExp(denied.matcher));
		}
		const cmd = denied.hooks[0].command;
		const actual = launcher.shell === 'cmd' ? execFileSync('cmd.exe', ['/d', '/c', cmd], { windowsVerbatimArguments: true }) : execFileSync('/bin/sh', ['-c', cmd]);
		assert.equal(JSON.parse(actual.toString()).decision, 'deny');
		assert.ok(!hooks.PreInvocation[0].command.includes(f.address.token));
	}
	start(f);
	assert.equal(f.gate.confirm(result(f.id)), f.id);
	f.gate.record(result(f.id, usage(90, 12)));
	f.gate.dispose();
	assert.equal(existsSync(join(f.dir, 'connection.json')), false);
	assert.equal(existsSync(join(f.config, f.agent + '.md')), false);
	assert.equal(f.gate.allows('tools/call'), false);
	const next = fixture(f.dir, f.id);
	assert.equal(readFileSync(join(next.config, next.agent + '.md'), 'utf8'), md);
	start(next);
	assert.equal(next.gate.confirm(result(f.id, usage(90, 12))), f.id);
	next.gate.dispose();
});

test('Gemini opens a picture agy saved beside the conversation with read_file, and no other file', () => {
	const f = fixture(), other = randomUUID();
	// The command itself, through the shell agy runs it with.
	const cmd = JSON.parse(readFileSync(join(f.config, 'primary.json'), 'utf8'))['breezell-primary'].PreToolUse[1].hooks[0].command;
	const ask = (Path, conversationId = f.id, name = 'read_file') => {
		const input = JSON.stringify({ conversationId, stepIdx: 4, toolCall: { name, args: { Path } } });
		return JSON.parse(launcher.shell === 'cmd' ? execFileSync('cmd.exe', ['/d', '/c', cmd], { encoding: 'utf8', input, windowsVerbatimArguments: true, windowsHide: true }) : execFileSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', input })).decision;
	};
	const saved = (id = f.id, file = 'media_0.jpg') => `/home/me/.gemini/antigravity-cli/brain/${id}/.system_generated/steps/12/${file}`;
	for (const path of [saved(), 'file://' + saved(), saved(f.id, 'media_3.PNG'), 'file:///home/a%20b' + saved(), 'C:' + saved().replaceAll('/', '\\'), 'file:///C:' + saved(f.id, 'media_1.webp')]) {
		assert.equal(ask(path), 'auto_approve', path);
	}
	for (const path of ['/etc/passwd', '/proj/own.png', saved(other), saved(f.id, 'output.txt'), saved(f.id, 'media_0.jpg.txt'), saved() + '/../../../secret.png', '/home/../x' + saved(), '', undefined, 7]) {
		assert.equal(ask(path), 'deny', String(path));
	}
	assert.equal(ask(saved(), '.*'), 'deny');
	assert.equal(ask(saved(), undefined, 'write_file'), 'deny');
	for (const guard of ['primary', 'reserve']) {
		const hooks = JSON.parse(readFileSync(join(f.config, guard + '.json'), 'utf8'))['breezell-' + guard];
		assert.deepEqual(hooks.PreToolUse.map(h => new RegExp(h.matcher).test('read_file')), [false, true]);
		assert.ok(hooks.PreToolUse[1].hooks[0].command.includes('breezell-look.cjs'));
	}
	assert.equal(f.gate.pictures, true);
	f.gate.dispose();
});

test('A Gemini conversation begun before pictures could be opened goes on as it began', () => {
	const f = fixture();
	start(f);
	f.gate.confirm(result(f.id));
	f.gate.record(result(f.id, usage(4, 2)));
	f.gate.dispose();
	// What 1.2.16 recorded for the same prompt and tools: the files without the picture hook.
	const md = join(f.config, f.agent + '.md'), record = join(f.dir, 'usage.json');
	const files = [[join(f.dir, 'breezell-runtime.cjs'), readFileSync(join(f.dir, 'breezell-runtime.cjs'), 'utf8')]];
	for (const guard of ['primary', 'reserve']) {
		const hooks = JSON.parse(readFileSync(join(f.config, guard + '.json'), 'utf8'));
		hooks['breezell-' + guard].PreToolUse.length = 1;
		files.push([join(f.config, guard + '.json'), JSON.stringify(hooks)]);
	}
	const again = fixture(f.dir, f.id);
	const now = readFileSync(md, 'utf8');
	again.gate.dispose();
	files.push([md, now.replace('tools: ["read_file"]', 'tools: []').replace(/ read_file has one use here:[^\n]*/, '')]);
	const before = createHash('sha256').update(JSON.stringify(files)).digest('hex');
	writeFileSync(record, JSON.stringify({ ...JSON.parse(readFileSync(record, 'utf8')), config: before }));
	const old = fixture(f.dir, f.id);
	assert.equal(old.gate.pictures, false);
	assert.equal(readFileSync(md, 'utf8'), files.at(-1)[1]);
	start(old);
	assert.equal(old.gate.confirm(result(f.id, usage(4, 2))), f.id);
	old.gate.record(result(f.id, usage(9, 3)));
	old.gate.dispose();
	const third = fixture(f.dir, f.id);
	assert.equal(third.gate.pictures, false, 'and it stays so on every later turn');
	third.gate.dispose();
});

for (const [name, change] of Object.entries({
	'missing primary': f => rmSync(join(f.dir, 'primary.ready')),
	'missing reserve': f => rmSync(join(f.dir, 'reserve.ready')),
	'stale challenge': f => writeFileSync(join(f.dir, 'primary.ready'), 'stale'),
	'changed agent': f => writeFileSync(join(f.config, f.agent + '.md'), 'changed'),
	'changed backup': f => writeFileSync(join(f.config, 'reserve.json'), '{}'),
	'tool call during startup': f => assert.equal(f.gate.allows('tools/call'), false),
	'tool step during startup': f => f.gate.observe({ step_type: 'tool_call', conversation_id: f.id }),
	'wrong conversation': (_, r) => { r.conversation_id = randomUUID(); },
	'model output': (_, r) => { r.response = 'unexpected'; },
	'model charge': (_, r) => { r.usage = usage(1, 1); },
	'missing usage': (_, r) => { delete r.usage; },
	'negative usage': (_, r) => { r.usage = usage(-1); },
	'non-success': (_, r) => { r.status = 'ERROR'; },
})) {
	test('Gemini does not release a message after ' + name, () => {
		const f = fixture();
		start(f);
		const r = result(f.id);
		change(f, r);
		assert.throws(() => f.gate.confirm(r));
		assert.equal(f.gate.ready, false);
		f.gate.dispose();
	});
}

test('Gemini requires MCP discovery, the exact agent and an unmodified resume baseline', () => {
	const f = fixture();
	assert.throws(() => f.gate.start(f.id, 'wrong'));
	f.gate.start(f.id, f.agent);
	f.run('primary'); f.run('reserve');
	f.gate.allows('tools/list'); // Before initialize does not count.
	assert.throws(() => f.gate.confirm(result(f.id)));
	f.gate.dispose();
	assert.throws(() => fixture(f.dir, f.id));
	const ok = fixture(f.dir);
	start(ok);
	ok.gate.confirm(result(ok.id));
	ok.gate.record(result(ok.id, usage(21, 6)));
	ok.gate.dispose();
	assert.throws(() => fixture(f.dir, randomUUID()));
	assert.throws(() => new RuntimeGate(f.dir, launcher, endpoint(), ['read'], prompt + ' changed', ok.id));
	const next = fixture(f.dir, ok.id);
	start(next);
	assert.throws(() => next.gate.confirm(result(ok.id, usage(22, 6))));
	next.gate.dispose();
});

test('Only a single active process can own a conversation directory', () => {
	const f = fixture();
	assert.throws(() => fixture(f.dir));
	f.gate.verifyFiles();
	start(f);
	f.gate.confirm(result(f.id));
	f.gate.dispose();
	assert.throws(() => new RuntimeGate(workspace(), launcher, { url: 'https://example.org', token: 'example' }, ['read'], prompt));
	assert.throws(() => new RuntimeGate(workspace(), launcher, endpoint(), ['read', 'read'], prompt));
	assert.throws(() => new RuntimeGate(workspace(), launcher, endpoint(), ['../../file'], prompt));
});

test('An interrupted owner can be recovered once, including a second window arriving during recovery', t => {
	const dir = workspace();
	// A real owner goes away without running dispose().
	const dead = Number(execFileSync(process.execPath, ['-e', [
		'const { RuntimeGate } = require(process.argv[1]);',
		'new RuntimeGate(process.argv[2], JSON.parse(process.argv[3]), JSON.parse(process.argv[4]), ["read"], "fixture");',
		'console.log(process.pid);',
	].join('\n'), entry, dir, JSON.stringify(launcher), JSON.stringify(endpoint())], { encoding: 'utf8' }));
	const kill = process.kill.bind(process);
	let winner, entered = false;
	// Pause the first window immediately after learning the old PID, then
	// let another window finish reclaiming that exact generation.
	const intercept = t.mock.method(process, 'kill', (pid, signal) => {
		if (!entered && pid === dead && signal === 0) {
			entered = true;
			winner = fixture(dir);
		}
		return kill(pid, signal);
	});
	try {
		assert.throws(() => fixture(dir), { message: RUNTIME_FAILURE });
		assert.ok(winner);
		winner.gate.verifyFiles();
		start(winner);
		assert.equal(winner.gate.confirm(result(winner.id)), winner.id);
	} finally {
		intercept.mock.restore();
		winner?.gate.dispose();
	}
	assert.ok(!existsSync(join(dir, 'connection.json')));
	assert.ok(!existsSync(join(dir, '.active')));
	fixture(dir).gate.dispose();
});

test('A live, invalid or unverifiable binding stays untouched', () => {
	for (const pid of [process.pid, -1, 0, 2 ** 32, '123', null]) {
		const dir = workspace(), file = join(dir, 'connection.json');
		const old = JSON.stringify({ pid });
		writeFileSync(file, old, { mode: 0o600 });
		assert.throws(() => fixture(dir), { message: RUNTIME_FAILURE });
		assert.equal(readFileSync(file, 'utf8'), old);
		assert.ok(!existsSync(join(dir, '.active')));
	}
});

test('Windows ACLs verify the SID field, not a SID in the account name', () => {
	const sid = 'S-1-5-21-1-2-3-500';
	const acl = windowsAclForUser('"pc\\S-1-5-18","' + sid + '"\r\n', assert.fail);
	assert.equal(acl.sid, sid);
	assert.ok(acl.accepts('\uFEFFroot\r\nD:P(A;OICI;FA;;;' + sid + ')\r\n', 'root', false));
	assert.ok(acl.accepts('root\nD:PAI(A;OICI;FA;;;' + sid + ')', 'root', false));
	assert.ok(acl.accepts('.agents\nD:AI(A;OICIID;FA;;;' + sid + ')', '.agents', true));
	assert.ok(!acl.accepts('root\nD:P(A;OICI;FA;;;S-1-5-18)', 'root', false));
	for (const csv of ['"S-1-5-18","LA"', '"pc\\user","S-1-5-"', '"a","S-1-5-18"\n"b","S-1-5-19"', '"a","S-1-5-18","x"']) {
		assert.equal(windowsAclForUser(csv, assert.fail), undefined);
	}
});

test('An SDDL alias must resolve to the entire current SID, once per verified identity', () => {
	const calls = [];
	const resolve = alias => {
		calls.push(alias);
		return { LA: 'S-1-5-21-1-2-3-500', SY: 'S-1-5-18' }[alias];
	};
	const acl = windowsAclForUser('"admin","S-1-5-21-1-2-3-500"', resolve);
	const root = 'root\r\nD:PAI(A;OICI;FA;;;LA)\r\n';
	assert.ok(acl.accepts(root, 'root', false));
	assert.ok(acl.accepts('.agents\nD:AI(A;OICIID;FA;;;LA)', '.agents', true));
	assert.ok(acl.accepts('agents\nD:P(A;OICI;FA;;;LA)', 'agents', true));
	assert.deepEqual(calls, ['LA']);
	assert.ok(!acl.accepts(root.replace('LA', 'SY'), 'root', false));
	assert.ok(!acl.accepts(root.replace('LA', 'ZZ'), 'root', false));
	assert.ok(!windowsAclForUser('"other","S-1-5-21-4-5-6-500"', resolve).accepts(root, 'root', false));
	assert.ok(windowsAclForUser('"system","S-1-5-18"', resolve).accepts(root.replace('LA', 'SY'), 'root', false));
});

test('Failed SID lookups do not authorize or cache an abbreviation', () => {
	let attempts = 0;
	const acl = windowsAclForUser('"system","S-1-5-18"', () => {
		if (++attempts === 1) throw new Error('lookup timeout');
		return attempts === 2 ? 'S-1-5-18\nS-1-5-19' : 'S-1-5-18';
	});
	const verify = () => acl.accepts('root\nD:P(A;OICI;FA;;;SY)', 'root', false);
	assert.throws(verify, /lookup timeout/);
	assert.equal(verify(), false);
	assert.equal(verify(), true);
	assert.equal(verify(), true);
	assert.equal(attempts, 3);
});

test('Reject malformed reports, extra ACEs and unsafe inheritance before resolving any alias', () => {
	const acl = windowsAclForUser('"system","S-1-5-18"', assert.fail);
	const grant = '(A;OICI;FA;;;SY)';
	for (const invalid of [
		'other\nD:P' + grant, 'root\nD:P' + grant + '\nother', 'root\nD:P' + grant + '\n\n',
		'root\nD:P' + grant + grant, 'root\nD:P' + grant + '(A;OICI;FR;;;BA)',
		'root\nD:P(D;OICI;FA;;;SY)', 'root\nD:P(A;OI;FA;;;SY)', 'root\nD:P(A;OICI;FR;;;SY)',
		'root\nD:' + grant, 'root\nD:AI' + grant, 'root\nD:P(A;OICIID;FA;;;SY)',
		'root\nD:P(A;OICI;FA;;;SY;whoami)', 'root\nD:P(A;OICI;FA;;;SY\0)',
	]) assert.equal(acl.accepts(invalid, 'root', true), false, invalid);
	assert.equal(acl.accepts('root\nD:AI(A;OICIID;FA;;;SY)', 'root', false), false);
});

test('An extra explicit Windows ACL grant prevents publication of the transport', { skip: process.platform !== 'win32' }, () => {
	const dir = workspace();
	// This empty fixture intentionally has a second explicit principal.
	execFileSync('icacls.exe', [dir, '/grant', '*S-1-5-18:(OI)(CI)R'], { windowsHide: true });
	assert.throws(() => fixture(dir), { message: RUNTIME_FAILURE });
	assert.deepEqual(readdirSync(dir), []);
});

test('Existing agent folders cannot grant another Windows principal access to prompts', { skip: process.platform !== 'win32' }, () => {
	for (const subdir of ['.agents', join('.agents', 'agents')]) {
		const dir = workspace(), folder = join(dir, subdir);
		mkdirSync(folder, { recursive: true });
		execFileSync('icacls.exe', [folder, '/grant', '*S-1-5-18:(OI)(CI)R'], { windowsHide: true });
		assert.throws(() => fixture(dir), { message: RUNTIME_FAILURE });
		assert.deepEqual(readdirSync(dir), ['.agents']);
		assert.deepEqual(readdirSync(folder), []);
	}
});

test('A Windows junction cannot redirect the relay, its owner or agent files', { skip: process.platform !== 'win32' }, () => {
	for (const link of ['.active', '.agents', join('.agents', 'agents')]) {
		const dir = workspace(), other = workspace();
		if (link.includes('agents') && link !== '.agents') mkdirSync(join(dir, '.agents'));
		symlinkSync(other, join(dir, link), 'junction');
		assert.throws(() => fixture(dir), { message: RUNTIME_FAILURE });
		assert.ok(!existsSync(join(dir, 'connection.json')));
		assert.deepEqual(readdirSync(other), []);
	}
});

test('The owner and binding cannot be redirected through a link', { skip: process.platform === 'win32' }, () => {
	const dir = workspace(), other = workspace();
	const target = join(other, 'fixture');
	writeFileSync(target, 'intact', { mode: 0o600 });
	for (const [file, dest] of [['.active', other], ['connection.json', target]]) {
		symlinkSync(dest, join(dir, file));
		assert.throws(() => fixture(dir), { message: RUNTIME_FAILURE });
		assert.equal(readFileSync(target, 'utf8'), 'intact');
		assert.ok(lstatSync(join(dir, file)).isSymbolicLink());
		rmSync(join(dir, file));
	}
});

test('A link cannot redirect the prompt or transport', { skip: process.platform === 'win32' }, () => {
	const dir = workspace(), other = workspace();
	symlinkSync(other, join(dir, '.agents'));
	assert.throws(() => fixture(dir));
	assert.ok(!existsSync(join(dir, 'connection.json')));
	assert.ok(!existsSync(join(other, 'agents')));
	assert.throws(() => fixture(join(dir, '.agents')));
});

test('Short Gemini definitions keep schema constraints and serve only the current full documentation', async () => {
	const long = 'Example instructions. ' + 'More information. '.repeat(640);
	const original = [{ name: 'browser', description: long, inputSchema: { type: 'object', properties: {
		command: { type: 'string', description: long, enum: ['read', 'tabs'] },
		items: { type: 'array', items: { type: 'string', description: long } },
	}, required: ['command'] } }];
	const { declarations, help } = runtimeCatalog(original);
	assert.deepEqual(declarations[0].inputSchema, { type: 'object', properties: { command: { type: 'string', enum: ['read', 'tabs'] }, items: { type: 'array', items: { type: 'string' } } }, required: ['command'] });
	assert.equal(declarations[0].description, 'Example instructions.');
	assert.equal(original[0].inputSchema.properties.command.description, long);
	assert.ok((await help.run({ name: 'browser' })).text.includes(long));
	assert.equal((await help.run({ name: 'run_terminal_cmd' })).isError, true);
});

function stream() {
	const dir = workspace();
	const local = join(dir, 'configuration');
	const id = randomUUID();
	const children = [], calls = [], cards = [], sessions = [], stops = new Set();
	const token = {
		isCancellationRequested: false,
		onCancellationRequested(fn) { stops.add(fn); return { dispose() { stops.delete(fn); } }; },
		cancel() { this.isCancellationRequested = true; for (const fn of stops) fn(); },
	};
	const folder = { local, agent: local };
	const pool = new KeptProcesses({ idleMs: () => 60_000 });
	let answer, found = { text: 'found' };
	const run = { model: 'gemini-test', runtime: launcher, folders: { tools: folder, attachments: folder }, serve: async handle => {
		answer = handle;
		return { endpoint: endpoint(), dispose() {} };
	} };
	const target = { where: 'native', start(args) {
		const child = fakeChild();
		child.stdin.once('finish', () => { if (child.exitCode === null) child.end(); });
		children.push(Object.assign(child, { args }));
		return child;
	} };
	const reply = { text() {}, reasoning() {}, session: s => sessions.push(s), tool: t => cards.push(t), approve: () => { throw Error('duplicate approval'); } };
	const controls = { breezellTools: tools, callBreezellTool: async (...args) => { calls.push(args); return found; } };
	const send = (extra = {}, keep = false) => runAgyTurn(target, { model: 'gemini-test', text: 'private request', mode: 'agent', attachments: [], cwd: dir,
		breezellRuntime: { version: 1, systemPrompt: prompt, context: 'active file' }, ...extra }, reply, token, s => s, run, undefined,
		{ ...controls, ...(keep && { keepAlive: { conversation: 'one', pool } }) });
	const rpc = (method, params) => answer({ method, params, id: 7 });
	const call = (conversation = id, step = 'call:7', name = 'read') => rpc('tools/call', {
		name, arguments: { uri: 'test.txt' }, _meta: { 'antigravity.google/conversation_id': conversation, progressToken: step },
	});
	const init = async (child, exercise = true) => {
		child.say({ event: 'init', init: { agent: runtimeAgentName(local) }, conversation_id: id });
		await until(() => child.sent.length);
		assert.equal(child.sent[0].message.content, RUNTIME_PROBE);
		await rpc('initialize');
		const list = await rpc('tools/list');
		assert.deepEqual(list.result.tools.map(t => t.name), ['read', 'tool_help']);
		if (exercise) {
			for (const key of ['primary', 'reserve']) {
				execFileSync(process.execPath, [join(local, 'breezell-runtime.cjs'), key]);
			}
		}
	};
	return { id, local, children, calls, cards, sessions, token, send, rpc, call, init, pool, answerWith: next => { found = next; } };
}

async function until(predicate) {
	for (let n = 0; n < 120 && !predicate(); n++) await new Promise(resolve => setImmediate(resolve));
	assert.ok(predicate());
}

for (const fault of ['early call', 'missing hooks', 'cancel', 'no result', 'wrong agent', 'unexpected output']) {
	test('Agy stream fails closed before sending the user message on ' + fault, async () => {
		const f = stream(), running = f.send();
		await until(() => f.children.length);
		const child = f.children[0];
		if (fault === 'wrong agent') child.say({ event: 'init', init: { agent: 'default' }, conversation_id: f.id });
		else {
			await f.init(child, fault !== 'missing hooks');
			if (fault === 'early call') await f.call();
			if (fault === 'cancel') f.token.cancel();
			if (fault === 'no result') child.end();
			else child.say({ event: 'result', result: { ...result(f.id), response: fault === 'unexpected output' ? 'no' : '' } });
		}
		const r = await running;
		assert.equal(r.error, fault === 'cancel' ? undefined : RUNTIME_FAILURE);
		assert.equal(f.calls.length + f.sessions.length, 0);
		assert.ok(!JSON.stringify(child.sent).includes('private request'));
		assert.ok(!existsSync(join(f.local, 'connection.json')));
	});
}

test('Managed Gemini sends only attachment references and never writes media files', async () => {
	const f = stream();
	const uri = 'attachment://breezell/' + randomUUID();
	const data = Buffer.from('private fixture').toString('base64');
	const running = f.send({ attachments: [
		{ name: 'preview.png', kind: 'image', text: 'Use read with uri="' + uri + '"' },
		{ name: 'other.pdf', kind: 'document', data: { mimeType: 'application/pdf', base64: data } },
	] });
	await until(() => f.children.length);
	const child = f.children[0];
	await f.init(child);
	child.say({ event: 'result', result: result(f.id) });
	await until(() => child.sent.length > 1);
	const content = child.sent[1].message.content;
	assert.ok(content.includes(uri));
	assert.ok(!content.includes(data) && !content.includes(f.local));
	assert.match(content, /other.pdf .*not passed on/);
	assert.ok(!readdirSync(f.local).some(name => name.endsWith('.pdf') || name.endsWith('.png')));
	child.say({ event: 'result', result: result(f.id, usage(2, 1)) });
	assert.equal((await running).error, undefined);
});

test('Gemini is told to open a picture that agy only saves, and nothing about a small one', async () => {
	for (const [bytes, told] of [[AGY_INLINE_PICTURE_BYTES, undefined], [AGY_INLINE_PICTURE_BYTES + 1, PICTURES_SAVED_NOTE]]) {
		const f = stream();
		f.answerWith({ text: 'the picture', images: [{ mediaType: 'image/png', data: Buffer.alloc(bytes, 7).toString('base64') }] });
		const running = f.send();
		await until(() => f.children.length);
		const child = f.children[0];
		await f.init(child);
		child.say({ event: 'result', result: result(f.id) });
		await until(() => child.sent.length > 1);
		const { content } = (await f.call()).result;
		assert.equal(content[0].text, ['the picture', told].filter(Boolean).join('\n\n'), bytes + ' bytes');
		assert.deepEqual([content.length, content[1].type, content[1].mimeType], [2, 'image', 'image/png']);
		// Its look at that file is part of the result's own card.
		for (const state of ['ACTIVE', 'DONE']) {
			child.say({ event: 'step_update', step_update: { conversation_id: f.id, step_index: 8, state, step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/x/media_0.png' }, output: 'Showing binary file' } } });
		}
		child.say({ event: 'result', result: result(f.id, usage(2, 1)) });
		assert.equal((await running).error, undefined);
		assert.deepEqual(f.cards.filter(card => card.name === 'read_file'), []);
	}
	assert.notEqual(PICTURES_SAVED_NOTE, PICTURES_UNSEEN_NOTE);
});

test('A verified Gemini stream routes one native call, reuses the process, and refuses calls between turns', async () => {
	const f = stream();
	const first = f.send({}, true);
	await until(() => f.children.length);
	const child = f.children[0];
	await f.init(child);
	child.say({ event: 'result', result: result(f.id) });
	await until(() => child.sent.length > 1);
	assert.match(child.sent[1].message.content, /private request/);
	assert.match(child.sent[1].message.content, /active file/);
	assert.ok(!JSON.stringify(child.args).includes(prompt));
	await f.call('wrong');
	await f.call(f.id, '');
	await f.rpc('tools/call', { name: 'read', arguments: {}, _meta: { 'antigravity.google/conversation_id': f.id } });
	await f.call(f.id + ':3');
	await f.call(f.id, 'call:07');
	await f.call(f.id, 'call:9007199254740992');
	await f.call(f.id, 'call:3', 'not_offered');
	assert.deepEqual(f.calls, []);
	assert.equal((await f.call()).result.content[0].text, 'found');
	assert.deepEqual(f.calls, [['read', { uri: 'test.txt' }, f.id + ':7']]);
	child.say({ event: 'result', result: result(f.id, usage(10, 2)) });
	assert.equal((await first).error, undefined);
	const second = f.send({ session: f.id, text: 'continue' }, true);
	await until(() => child.sent.length === 3);
	assert.equal(f.children.length, 1);
	assert.match(child.sent[2].message.content, /continue/);
	assert.equal((await f.call()).error.code, -32000, 'a delayed call cannot execute on the next turn');
	child.say({ event: 'result', result: result(f.id, usage(14, 3)) });
	assert.equal((await second).error, undefined);
	assert.deepEqual(f.cards, []);
	await f.call();
	await f.pool.closeAll('finished', true);
	assert.equal(f.calls.length, 1);
	assert.ok(!existsSync(join(f.local, 'connection.json')));
});

test('Gemini stopped half way: no error, and the next message starts a session told the conversation, the notice of the cut and nothing twice', async () => {
	const f = stream(), running = f.send();
	await until(() => f.children.length);
	const child = f.children[0];
	await f.init(child);
	child.say({ event: 'result', result: result(f.id) });
	await until(() => child.sent.length > 1);
	assert.equal((await f.call()).result.content[0].text, 'found');
	f.token.cancel();
	child.say({ event: 'result', result: { ...result(f.id, usage(4, 1)), status: 'INTERRUPTED' } });
	child.end(130);
	const stopped = await running;
	assert.deepEqual([stopped.session, stopped.error], [f.id, undefined]);
	assert.ok(!existsSync(join(f.local, 'connection.json')), 'its connection is closed with it');
	const next = stream();
	const second = next.send({ text: 'it must also be read-only', notices: ['[System Notice] cut short, still open: the form'], history: [{ role: 'user', text: 'private request' }, { role: 'assistant', text: 'Now the form' }] });
	await until(() => next.children.length);
	await next.init(next.children[0]);
	next.children[0].say({ event: 'result', result: result(next.id) });
	await until(() => next.children[0].sent.length > 1);
	const { content } = next.children[0].sent[1].message;
	for (const said of ['private request', 'Now the form', 'it must also be read-only', 'cut short, still open: the form']) assert.equal(content.split(said).length, 2, `${said} once: ${content}`);
	assert.ok(content.indexOf('Now the form') < content.indexOf('it must also be read-only'));
	next.children[0].say({ event: 'result', result: result(next.id, usage(10, 2)) });
	assert.equal((await second).error, undefined);
});

for (const fault of ['lost output', 'wrong session', 'usage write failure']) {
	test('Gemini reports ' + fault + ' without repeating a delivered request', async () => {
		const f = stream(), running = f.send();
		await until(() => f.children.length);
		const child = f.children[0];
		await f.init(child);
		child.say({ event: 'result', result: result(f.id) });
		await until(() => child.sent.length > 1);
		if (fault === 'usage write failure') mkdirSync(join(f.local, 'usage.json'));
		if (fault === 'lost output') child.end(0);
		else child.say({ event: 'result', result: result(fault === 'wrong session' ? randomUUID() : f.id, usage(4, 1)) });
		assert.equal((await running).error, RUNTIME_ENDED);
		assert.equal(child.sent.length, 2);
		assert.equal(f.children.length, 1);
		assert.ok(!existsSync(join(f.local, 'connection.json')));
	});
}
