// Antigravity CLI's tile against a fake `vscode` and a fake agy: nothing runs while its switch is off; on, it asks
// agy and says what it found on the tile's page, puts agy's models in the picker (each Gemini model once, its effort
// levels in the menu), and answers a turn with agy, Breezell's tools served on the loopback for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeChild } from './fake-child.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function load() {
	const out = mkdtempSync(join(tmpdir(), 'agent-bridge-agyext-'));
	await esbuild.build({ entryPoints: [join(root, 'src/extension.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'extension.cjs'), logLevel: 'silent', alias: { vscode: join(root, 'test/vscode-stub.cjs') } });
	const ext = require(join(out, 'extension.cjs'));
	rmSync(out, { recursive: true, force: true });
	return ext;
}

const emitter = () => {
	const listeners = [];
	const event = l => { listeners.push(l); return { dispose() { listeners.splice(listeners.indexOf(l), 1); } }; };
	event.fire = v => [...listeners].forEach(l => l(v));
	return event;
};
const uriOf = (scheme, authority, path) => ({ scheme, authority, path, fsPath: path, with: c => uriOf(c.scheme ?? scheme, c.authority ?? authority, c.path ?? path), toString: () => `${scheme}://${authority}${path}` });
const Uri = {
	parse: text => { const m = /^([a-zA-Z][\w+.-]*):\/\/([^/?#]*)([^?#]*)/.exec(text); return uriOf(m[1], decodeURIComponent(m[2]), decodeURIComponent(m[3] || '/')); },
	file: fsPath => uriOf('file', '', fsPath),
};

function fakeVscode(enabled) {
	const config = { 'antigravity.enabled': enabled };
	const configChanged = emitter();
	const commands = new Map();
	const reported = [];
	const agentLog = { agents: new Map(), models: [] };
	const api = {
		Uri,
		env: { language: 'en' },
		breezell: {
			language: 'zh-TW',
			onDidChangeLanguage: emitter(),
			chat: { onDidStartTurn: emitter() },
			ui: { setSignInStatus: async (tile, status) => { reported.push([tile, status === undefined ? undefined : JSON.parse(JSON.stringify(status))]); } },
			agents: {
				register: (tile, agent) => { agentLog.agents.set(tile, agent); return { dispose() { agentLog.agents.delete(tile); } }; },
				setModels: async (tile, models) => { agentLog.models.push([tile, models]); },
				importConversation: async () => 'created',
				onDidDeleteConversations: emitter(),
			},
		},
		commands: { registerCommand: (id, run) => { commands.set(id, run); return { dispose() { commands.delete(id); } }; } },
		workspace: {
			getConfiguration: section => ({ get: (key, fallback) => (section === 'agentBridge' && key in config ? config[key] : fallback) }),
			onDidChangeConfiguration: configChanged,
			onDidChangeWorkspaceFolders: emitter(),
			workspaceFolders: undefined,
		},
		window: { onDidChangeWindowState: emitter(), showInformationMessage: async () => { }, showWarningMessage: async () => { } },
	};
	const turnOn = () => { config['antigravity.enabled'] = true; configChanged.fire({ affectsConfiguration: name => name === 'agentBridge.antigravity.enabled' }); };
	return { api, commands, reported, agentLog, turnOn, config };
}

const MODELS = 'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\nclaude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)\n';
// What agy 1.5.17's `/usage` prints (its own command: no model request).
const USAGE = 'Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-02T09:56:31Z\nGemini Models\tFive Hour Limit Remaining\t96%\t2026-11-25T14:56:31Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t2026-12-02T11:26:44Z\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t2026-11-25T16:26:44Z\n';
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function start(enabled, { home = '/home/u', memento, version = '1.5.17' } = {}) {
	const vs = fakeVscode(enabled);
	globalThis.__vscode = vs.api;
	const ext = await load();
	const calls = [];
	const run = async (file, args) => {
		calls.push([file, args.join(' ')]);
		if (file !== `${home}/.local/bin/agy`) {
			return { code: 127, stdout: '', stderr: '' };
		}
		return args[0] === '--version' ? { code: 0, stdout: `${version}\n`, stderr: '' } : args[0] === '-p' ? { code: 0, stdout: USAGE, stderr: '' } : { code: 0, stdout: MODELS, stderr: 'Fetching available models...\n' };
	};
	const started = [];
	const storage = mkdtempSync(join(tmpdir(), 'agent-bridge-agystore-'));
	const context = { subscriptions: [] };
	ext.activate(context, { run, env: { PATH: '/bin' }, platform: 'linux', home, isFile: f => f === `${home}/.local/bin/agy`, storageDir: storage, ...(memento ? { memento } : {}), start: (file, args, options) => { const child = fakeChild(); started.push({ file, args, cwd: options.cwd, child }); return child; } });
	await settle();
	return { vs, calls, started, storage, context };
}

test('switched off: nothing of agy runs and nothing is said on its tile', async () => {
	const { vs, calls, context, storage } = await start(false);
	assert.deepEqual(calls, []);
	assert.deepEqual(vs.reported.filter(([tile]) => tile === 'antigravity'), []);
	assert.ok(vs.commands.has('agentBridge.antigravity.recheck'));
	context.subscriptions.forEach(s => s.dispose());
	assert.equal(vs.commands.size, 0);
	rmSync(storage, { recursive: true, force: true });
});

test('switched on: what agy says, on its page; its models in the picker; a turn answered by agy with Breezell\'s tools on the loopback', async () => {
	const { vs, calls, started, storage, context } = await start(false);
	vs.turnOn();
	const shownOf = () => vs.reported.filter(([tile]) => tile === 'antigravity').map(r => r[1]);
	for (let i = 0; i < 200 && !shownOf().at(-1)?.usage; i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	assert.deepEqual(calls.map(c => c[1]), ['--version', 'models', '-p /usage'], 'its limits through its own /usage, after the check');
	const shown = shownOf();
	assert.deepEqual(shown[0], { connected: false, busy: true });
	const account = [{ label: '登入方式', value: 'Google 帳號' }, { label: 'Antigravity CLI 版本', value: '1.5.17' }, { label: '程式位置', value: '/home/u/.local/bin/agy' }, { label: '模型', value: '可用 3 個' }, { label: '常駐程序', value: '關閉' }];
	assert.deepEqual(shown.at(-2), { connected: true, account }, 'connected at once, its limits a moment later');
	const { usage, ...rest } = shown.at(-1);
	assert.deepEqual(rest, { connected: true, account });
	assert.deepEqual(usage.map(u => [u.label, u.percent]), [['5 小時限額（Gemini 模型）', 4], ['每週限額（Gemini 模型）', 3], ['5 小時限額（Claude 與 GPT 模型）', 0], ['每週限額（Claude 與 GPT 模型）', 0]], 'how much is used; five hours before the week');
	assert.ok(usage.every(u => /^重設時間：/.test(u.detail)), 'when each resets, in this computer\'s time');
	assert.deepEqual(vs.agentLog.models.at(-1), ['antigravity', [
		{ id: 'gemini-4-hydrogen', title: 'Gemini 4 Hydrogen', family: 'gemini', efforts: ['low', 'high'], compacts: true },
		{ id: 'claude-sonnet-4-6', title: 'Claude Sonnet 4.6 (Thinking)', family: 'claude', compacts: true },
	]]);

	// a turn: agy in the conversation's folder, at the level picked, Breezell's tools served for it on 127.0.0.1
	const agent = vs.agentLog.agents.get('antigravity');
	assert.ok(agent, 'registered for its tile');
	const ran = [];
	const reply = {
		text: () => { }, reasoning: () => { }, thinking: () => { }, tool: () => { }, session: () => { }, usage: () => { },
		approve: async () => true,
		breezellTools: async () => [{ name: 'run_terminal_cmd', inputSchema: { type: 'object', properties: {}, required: [] }, shell: 'linux | bash' }],
		callBreezellTool: async (name, input, id) => { ran.push([name, input, id]); return { text: 'exit 0' }; },
	};
	const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) };
	const turn = agent.runTurn({ conversationId: 'conv-1', model: 'gemini-4-hydrogen', effort: 'low', text: 'Run the tests', attachments: [], folders: ['file:///proj'] }, reply, token);
	for (let i = 0; i < 200 && !started.some(s => s.file === '/home/u/.local/bin/agy'); i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	const agy = started.find(s => s.file === '/home/u/.local/bin/agy');
	assert.equal(agy.cwd, '/proj');
	assert.deepEqual(agy.args.slice(agy.args.indexOf('--model'), agy.args.indexOf('--model') + 2), ['--model', 'gemini-4-hydrogen-low']);
	const toolsFolder = agy.args[agy.args.indexOf('--add-dir') + 1];
	assert.ok(toolsFolder.startsWith(join(storage, 'antigravity', 'conversations')), 'a folder of the plugin\'s own, nothing in agy\'s settings');
	const server = JSON.parse(readFileSync(join(toolsFolder, '.agents', 'mcp_config.json'), 'utf8')).mcpServers.breezell;
	assert.match(server.serverUrl, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{24}$/);

	// as agy calls it: over HTTP, with the turn's token
	const post = body => fetch(server.serverUrl, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify(body) }).then(r => r.json());
	assert.deepEqual((await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map(t => t.name), ['run_terminal_cmd']);
	const called = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run_terminal_cmd', arguments: { command: 'npm test' }, _meta: { 'antigravity.google/conversation_id': 'c9', progressToken: 'x:3' } } });
	assert.equal(called.result.content[0].text, 'exit 0');
	assert.deepEqual(ran, [['run_terminal_cmd', { command: 'npm test' }, 'c9:3']]);

	agy.child.say({ event: 'init', conversation_id: 'c9', init: {} });
	agy.child.say({ event: 'result', result: { conversation_id: 'c9', status: 'SUCCESS' } });
	agy.child.end(0);
	assert.deepEqual(await turn, { session: 'c9' });
	await assert.rejects(fetch(server.serverUrl, { method: 'POST', headers: server.headers, body: '{}' }), 'the turn over: its server is gone');
	context.subscriptions.forEach(s => s.dispose());
	rmSync(storage, { recursive: true, force: true });
});

test('a conversation deleted in Breezell: deleted in agy with its subagents\' only while "Delete in Antigravity CLI too" is on; what the plugin kept of it goes either way', async () => {
	const home = mkdtempSync(join(tmpdir(), 'agent-bridge-agyhome-'));
	const agyHome = join(home, '.gemini', 'antigravity-cli');
	const LEAD = 'c57725ba-6ee2-4643-80a1-1e64838730ef';
	const SUB = '2099a005-07fe-4e09-8dc2-dd5f6d144b97';
	for (const [id, first] of [[LEAD, { step_index: 0, type: 'USER_INPUT', content: `Started ${SUB}` }], [SUB, { step_index: 0, type: 'SYSTEM_MESSAGE', content: `Report to ${LEAD}` }]]) {
		mkdirSync(join(agyHome, 'brain', id, '.system_generated', 'logs'), { recursive: true });
		writeFileSync(join(agyHome, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'), `${JSON.stringify(first)}\n`);
		mkdirSync(join(agyHome, 'conversations'), { recursive: true });
		writeFileSync(join(agyHome, 'conversations', `${id}.db`), 'x');
	}
	const kept = new Map([[`antigravity.ownMcpTold.${LEAD}`, true]]);
	const memento = { get: key => kept.get(key), update: async (key, value) => { if (value === undefined) kept.delete(key); else kept.set(key, value); } };
	const { vs, storage, context } = await start(true, { home, memento });
	for (let i = 0; i < 200 && !vs.agentLog.agents.get('antigravity'); i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	const deleted = vs.api.breezell.agents.onDidDeleteConversations;
	const afterDelete = async e => { deleted.fire(e); for (let i = 0; i < 20; i++) await settle(); await new Promise(resolve => setTimeout(resolve, 30)); };
	// Off (the default): agy keeps them; the plugin's note of the session goes.
	await afterDelete({ tileId: 'antigravity', conversations: [{ session: LEAD }] });
	assert.ok(existsSync(join(agyHome, 'conversations', `${LEAD}.db`)) && existsSync(join(agyHome, 'brain', SUB)));
	assert.equal(kept.size, 0);
	// Another tile's conversations: none of agy's.
	vs.config['antigravity.deleteConversations'] = true;
	await afterDelete({ tileId: 'claudeCode', conversations: [{ session: LEAD }] });
	assert.ok(existsSync(join(agyHome, 'conversations', `${LEAD}.db`)));
	// On: it and its subagent's.
	await afterDelete({ tileId: 'antigravity', conversations: [{ session: LEAD }] });
	for (const id of [LEAD, SUB]) {
		assert.ok(!existsSync(join(agyHome, 'conversations', `${id}.db`)) && !existsSync(join(agyHome, 'brain', id)), `${id} gone`);
	}
	context.subscriptions.forEach(s => s.dispose());
	rmSync(storage, { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
});

test('a request of Breezell\'s own: none of Breezell\'s tools, no program kept, nothing of it left in agy or with the plugin, whatever is set; a conversation\'s stay', async () => {
	const home = mkdtempSync(join(tmpdir(), 'agent-bridge-agyonce-'));
	const agyHome = join(home, '.gemini', 'antigravity-cli');
	const ids = { once: 'c57725ba-6ee2-4643-80a1-1e64838730ef', old: '2099a005-07fe-4e09-8dc2-dd5f6d144b97', failed: '3099a005-07fe-4e09-8dc2-dd5f6d144b97', talk: '4099a005-07fe-4e09-8dc2-dd5f6d144b97' };
	for (const id of Object.values(ids)) {
		mkdirSync(join(agyHome, 'conversations'), { recursive: true });
		writeFileSync(join(agyHome, 'conversations', `${id}.db`), 'x');
	}
	const kept = new Map();
	const memento = { get: key => kept.get(key), update: async (key, value) => { if (value === undefined) kept.delete(key); else kept.set(key, value); } };
	const { vs, calls, started, storage, context } = await start(true, { home, memento, version: '1.5.19' });
	vs.config['keepAlive.minutes'] = 30;
	for (let i = 0; i < 200 && !(vs.agentLog.agents.get('antigravity') && vs.agentLog.models.some(([tile]) => tile === 'antigravity')); i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	const agent = vs.agentLog.agents.get('antigravity');
	let asked = 0;
	const reply = Object.freeze({ text: () => { }, reasoning: () => { }, thinking: () => { }, tool: () => { }, session: () => { }, usage: () => { }, approve: async () => true, breezellTools: async () => { asked++; return []; }, callBreezellTool: async () => ({ text: '' }) });
	const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) };
	const agyArgs = [];
	const agentFileOf = args => { const file = join(args[args.indexOf('--add-dir') + 1], '.agents', 'agents', 'breezell-answer.md'); return existsSync(file) ? readFileSync(file, 'utf8') : undefined; };
	const folders = () => existsSync(join(storage, 'antigravity', 'conversations')) ? readdirSync(join(storage, 'antigravity', 'conversations')).length : 0;
	const run = async (id, more, status = 'SUCCESS') => {
		const before = started.length;
		const turn = agent.runTurn({ model: 'gemini-4-hydrogen', text: 'Name it', attachments: [], folders: [], mode: 'chat', ...more }, reply, token);
		for (let i = 0; i < 200 && !started.slice(before).some(s => s.file.endsWith('/agy') && s.child.sent.length); i++) {
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		const agy = started.slice(before).find(s => s.file.endsWith('/agy'));
		const note = seen => ({ args: seen.args, message: seen.child.sent.find(m => m.event === 'user').message.content, agentFile: agentFileOf(seen.args) });
		agyArgs.push(note(agy));
		agy.child.say({ event: 'init', conversation_id: id, init: {} });
		agy.child.say({ event: 'result', result: { conversation_id: id, status, ...(status === 'SUCCESS' ? {} : { error: 'quota' }) } });
		agy.child.end(0);
		await turn.catch(() => undefined);
		return existsSync(join(agyHome, 'conversations', `${id}.db`));
	};
	assert.equal(await run(ids.once, { conversationId: 'answer:1', once: { textOnly: true } }), false);
	const light = agyArgs.at(-1);
	assert.equal(light.args[light.args.indexOf('--agent') + 1], 'breezell-answer');
	assert.match(light.agentFile, /^---\nname: breezell-answer\n[\s\S]*tools: \[\]\nexcludeDefaultComponents: true\n/, 'an agent of its own, in the folder agy is given');
	assert.ok(!light.message.includes('<breezell-session>'), 'told nothing of tools it has not');
	assert.equal(await run(ids.old, { conversationId: 'answer:2' }), false, 'a Breezell that does not say so: by its name');
	assert.ok(!agyArgs.at(-1).args.includes('--agent'), 'any other: agy\'s own agent');
	assert.equal(await run(ids.failed, { conversationId: 'answer:3', once: {} }, 'ERROR'), false, 'one that failed');
	const forgotten = () => calls.filter(([, args]) => args.startsWith('conversations ')).map(([, args]) => args);
	assert.deepEqual(forgotten(), [ids.once, ids.old, ids.failed].map(id => `conversations clean --yes ${id}`), 'agy forgets its title and words too');
	assert.deepEqual([asked, folders(), [...kept.keys()].filter(key => key.startsWith('antigravity.ownMcpTold.'))], [0, 0, []]);
	// An agy without such agents ends at once: asked as any other, and from then on.
	const agys = () => started.filter(s => s.file.endsWith('/agy') && s.args.includes('--add-dir'));
	const before = agys().length;
	const older = agent.runTurn({ model: 'gemini-4-hydrogen', text: 'Name it', attachments: [], folders: [], mode: 'chat', conversationId: 'answer:4', once: { textOnly: true } }, reply, token);
	for (let i = 0; i < 200 && !agys()[before]?.child.sent.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
	agys()[before].child.say({ event: 'result', result: { status: 'ERROR', error: 'unknown agent "breezell-answer" (no custom agents are available)' } });
	agys()[before].child.end(1);
	for (let i = 0; i < 200 && !agys()[before + 1]?.child.sent.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
	assert.deepEqual(agys().slice(before).map(s => s.args.includes('--agent')), [true, false]);
	agys()[before + 1].child.say({ event: 'init', conversation_id: ids.once, init: {} });
	agys()[before + 1].child.say({ event: 'result', result: { conversation_id: ids.once, status: 'SUCCESS' } });
	agys()[before + 1].child.end(0);
	assert.equal((await older).error, undefined);
	await run(ids.once, { conversationId: 'answer:5', once: { textOnly: true } });
	assert.deepEqual(agys().slice(before).map(s => s.args.includes('--agent')), [true, false, false]);
	const before2 = forgotten().length;
	assert.equal(await run(ids.talk, { conversationId: 'conv-1' }), true);
	assert.equal(forgotten().length, before2, 'a conversation of the user\'s is not forgotten');
	assert.deepEqual([asked, folders(), [...kept.keys()].filter(key => key.startsWith('antigravity.ownMcpTold.')).length], [1, 1, 1]);
	context.subscriptions.forEach(s => s.dispose());
	rmSync(storage, { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
});

test('an agy without `conversations clean` is not sent the words: they would be a message to its model', async () => {
	const home = mkdtempSync(join(tmpdir(), 'agent-bridge-agyold-'));
	const { vs, calls, started, storage, context } = await start(true, { home, version: '1.5.18' });
	for (let i = 0; i < 200 && !(vs.agentLog.agents.get('antigravity') && vs.agentLog.models.some(([tile]) => tile === 'antigravity')); i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	const reply = Object.freeze({ text: () => { }, reasoning: () => { }, thinking: () => { }, tool: () => { }, session: () => { }, usage: () => { }, approve: async () => true, breezellTools: async () => [], callBreezellTool: async () => ({ text: '' }) });
	const turn = vs.agentLog.agents.get('antigravity').runTurn({ model: 'gemini-4-hydrogen', text: 'Name it', attachments: [], folders: [], mode: 'chat', conversationId: 'answer:1', once: { textOnly: true } }, reply, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) });
	const agy = () => started.find(s => s.file.endsWith('/agy') && s.args.includes('--add-dir'));
	for (let i = 0; i < 200 && !agy()?.child.sent.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
	agy().child.say({ event: 'init', conversation_id: 'c57725ba-6ee2-4643-80a1-1e64838730ef', init: {} });
	agy().child.say({ event: 'result', result: { conversation_id: 'c57725ba-6ee2-4643-80a1-1e64838730ef', status: 'SUCCESS' } });
	agy().child.end(0);
	await turn;
	assert.deepEqual(calls.filter(([, args]) => args.startsWith('conversations')), []);
	context.subscriptions.forEach(s => s.dispose());
	rmSync(storage, { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
});

test('Breezell\'s plugin mode: told to a new session with its message, not again while it stays, again when it changes or ends; kept with the plugin per session', async () => {
	const kept = new Map();
	const memento = { get: key => kept.get(key), update: async (key, value) => { if (value === undefined) kept.delete(key); else kept.set(key, value); } };
	const { vs, started, storage, context } = await start(true, { memento });
	for (let i = 0; i < 200 && !(vs.agentLog.agents.get('antigravity') && vs.agentLog.models.some(([tile]) => tile === 'antigravity')); i++) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	const agent = vs.agentLog.agents.get('antigravity');
	const reply = { text: () => { }, reasoning: () => { }, thinking: () => { }, tool: () => { }, session: () => { }, usage: () => { }, approve: async () => true };
	const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) };
	const TEACH = { id: 'teach', plugin: 'Goal', title: 'Teach', instructions: 'Explain each step before you take it.' };
	/** One turn of the conversation: what agy was sent, as it ends well in conversation c9. */
	const turnWith = async more => {
		const before = started.length;
		const turn = agent.runTurn({ conversationId: 'conv-1', model: 'gemini-4-hydrogen', text: 'Next step', attachments: [], folders: ['file:///proj'], mode: 'agent', ...more }, reply, token);
		for (let i = 0; i < 200 && !started.slice(before).some(s => s.file === '/home/u/.local/bin/agy' && s.child.sent.length); i++) {
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		const agy = started.slice(before).find(s => s.file === '/home/u/.local/bin/agy');
		const sent = agy.child.sent.find(m => m.event === 'user').message.content;
		agy.child.say({ event: 'init', conversation_id: 'c9', init: {} });
		agy.child.say({ event: 'result', result: { conversation_id: 'c9', status: 'SUCCESS' } });
		agy.child.end(0);
		assert.deepEqual(await turn, { session: 'c9' });
		return sent;
	};
	const first = await turnWith({ pluginMode: TEACH });
	assert.match(first, /<breezell-mode>\nThe user is in "Teach", a mode from the Breezell plugin Goal, for this conversation\. Follow its instructions[\s\S]*Explain each step before you take it\.\n<\/breezell-mode>/, 'a new session: told with its first message');
	assert.equal(typeof kept.get('antigravity.pluginModeTold.c9'), 'string', 'what the session was told, kept with the plugin');
	assert.ok(!(await turnWith({ session: 'c9', pluginMode: TEACH })).includes('<breezell-mode>'), 'the same mode: not told again');
	const changed = await turnWith({ session: 'c9', pluginMode: { ...TEACH, instructions: 'Explain only the hard steps.' } });
	assert.match(changed, /It replaces the Breezell mode you were given earlier[\s\S]*Explain only the hard steps\./, 'changed: told once');
	assert.ok(!(await turnWith({ session: 'c9', pluginMode: { ...TEACH, instructions: 'Explain only the hard steps.' } })).includes('<breezell-mode>'));
	assert.match(await turnWith({ session: 'c9' }), /The user left the mode a Breezell plugin added/, 'ended: told once');
	assert.equal(kept.has('antigravity.pluginModeTold.c9'), false);
	assert.ok(!(await turnWith({ session: 'c9' })).includes('<breezell-mode>'), 'and nothing after that');
	// a Breezell before plugin modes, or one that sends something else: nothing of it
	assert.ok(!(await turnWith({ session: 'c9', pluginMode: { id: 'x' } })).includes('<breezell-mode>'));
	// a conversation deleted in Breezell: what its session was told goes with it
	await turnWith({ session: 'c9', pluginMode: TEACH });
	assert.equal(kept.has('antigravity.pluginModeTold.c9'), true);
	vs.api.breezell.agents.onDidDeleteConversations.fire({ tileId: 'antigravity', conversations: [{ session: 'c9' }] });
	await settle();
	assert.equal(kept.has('antigravity.pluginModeTold.c9'), false);
	context.subscriptions.forEach(s => s.dispose());
	rmSync(storage, { recursive: true, force: true });
});

test('manual compress advertised only when agy supports /compact (1.3.5 and newer)', async () => {
	for (const [version, expected] of [['1.3.4', undefined], ['1.3.5', true]]) {
		const { vs, storage, context } = await start(true, { version });
		for (let i = 0; i < 200 && !vs.agentLog.models.some(([tile]) => tile === 'antigravity'); i++) {
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		const models = vs.agentLog.models.filter(([tile]) => tile === 'antigravity').at(-1)[1];
		assert.deepEqual(models.map(m => m.compacts), [expected, expected], `agy ${version}`);
		context.subscriptions.forEach(s => s.dispose());
		rmSync(storage, { recursive: true, force: true });
	}
});

/** An isolated installation with a live user proxy setting and an untrusted project setting. */
async function withProxy(t, { auto = true, list, shared, env = {} } = {}) {
	const vs = fakeVscode(false);
	const reads = [], calls = [], started = [];
	const settings = { 'http.proxy': 'http://127.0.0.1:6100' };
	vs.config['antigravity.autoProxy'] = auto;
	const config = vs.api.workspace.getConfiguration;
	vs.api.workspace.getConfiguration = section => ({
		...config(section), inspect: key => {
			reads.push(key);
			return { globalValue: settings[key], workspaceValue: 'http://project.invalid:9999' };
		},
	});
	globalThis.__vscode = vs.api;
	const ext = await load();
	const storage = mkdtempSync(join(tmpdir(), 'agy-auto-check-'));
	const file = join(storage, 'agy');
	writeFileSync(file, '');
	let now = 1_000_000;
	const run = async (program, args, opts) => {
		const cmd = args.join(' ');
		calls.push({ program, cmd, env: opts?.env, signal: opts?.signal });
		if (program !== file) return { code: 127, stdout: '', stderr: '' };
		if (cmd === 'models' && list) return list(opts?.env, opts?.signal);
		return { code: 0, stdout: cmd === '--version' ? '1.5.31' : cmd === '-p /usage' ? USAGE : MODELS, stderr: '' };
	};
	const bridge = new ext.AntigravityBridge({
		platform: 'linux', home: storage, env: { PATH: storage, ...env }, isFile: path => path === file, run, storageDir: storage,
		shared, now: () => now, start: (program, args, opts) => {
			const child = fakeChild();
			started.push({ program, args, env: opts.env, child });
			return child;
		},
	});
	t.after(() => { bridge.dispose(); rmSync(storage, { recursive: true, force: true }); });
	vs.config['antigravity.enabled'] = true;
	const change = (key, value) => {
		vs.config[key] = value;
		vs.api.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: name => name === 'agentBridge.' + key });
	};
	const show = () => vs.reported.filter(([tile]) => tile === 'antigravity').at(-1)?.[1];
	const agent = () => vs.agentLog.agents.get('antigravity');
	const invoke = (extra = {}) => agent().runTurn({
		conversationId: 'conv', model: 'gemini-4-hydrogen', text: 'test', attachments: [], folders: [],
		processEnv: { linux: { HF_NO_BROWSER: '1', NO_PROXY: 'intranet.test' } }, ...extra,
	}, { text() {}, thinking() {}, tool() {}, reasoning() {}, usage() {}, session() {}, approve: async () => true },
	{ isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });
	return { vs, bridge, reads, calls, started, file, change, show, agent, invoke, settings, advance: ms => now += ms };
}

const goodModels = { code: 0, stdout: MODELS, stderr: '' };
const offline = { code: 1, stdout: '', stderr: 'dial tcp: network is unreachable' };
const waitFor = async condition => {
	for (let i = 0; i < 400; i++) {
		if (condition()) return;
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	assert.fail('Expected bridge state was not reached');
};

test('automatic off or an original success starts no discovery, and the switch has no effect while the tile is off', async t => {
	const p = await withProxy(t, { auto: false, list: () => offline });
	await p.bridge.check(true);
	assert.deepEqual(p.reads, []);
	assert.deepEqual(p.calls.map(c => c.cmd), ['--version', 'models']);
	assert.equal(p.show().connected, false);
	p.change('antigravity.enabled', false);
	p.change('antigravity.autoProxy', true);
	assert.equal(p.calls.length, 2);
	const q = await withProxy(t);
	await q.bridge.check(true);
	assert.deepEqual(q.reads, []);
	assert.deepEqual(q.calls.map(c => c.cmd), ['--version', 'models', '-p /usage']);
	assert.ok(q.calls.every(c => !c.env));
	assert.equal(q.show().account.find(r => r.label === 'Gemini 連線').value, '原本的連線');
});

test('the selected proxy covers usage, regular and one-shot replies, ignores workspace settings, and stays out of shared checks', async t => {
	const sharedCalls = [];
	const cache = {
		check() { sharedCalls.push('read'); }, putCheck() { sharedCalls.push('write'); },
		limits() {}, putLimits(key, lines) { sharedCalls.push(JSON.stringify({ key, lines })); },
	};
	const url = 'socks5://localhost:6200';
	const p = await withProxy(t, { list: env => env?.HTTPS_PROXY === url ? goodModels : offline, shared: () => cache });
	p.settings['terminal.integrated.env.linux'] = { all_proxy: 'socks5h://localhost:6200' };
	await p.bridge.check(false);
	assert.equal(p.show().connected, true);
	assert.equal(p.show().account.find(r => r.label === 'Gemini 連線').value, '編輯器代理');
	assert.equal(p.show().usage.length, 4);
	assert.deepEqual(p.calls.filter(c => c.cmd === 'models').map(c => c.env?.HTTPS_PROXY), [undefined, 'http://127.0.0.1:6100', url]);
	assert.equal(p.calls.find(c => c.cmd === '-p /usage').env.HTTPS_PROXY, url);
	assert.ok(sharedCalls.length === 1 && sharedCalls[0].startsWith('{'));
	assert.doesNotMatch(JSON.stringify([sharedCalls, p.vs.reported, p.vs.agentLog.models]), /6200|6100|http:|socks5:|project\.invalid/);
	for (const [i, extra] of [{}, { once: { textOnly: true }, conversationId: 'answer:x' }].entries()) {
		const turn = p.invoke(extra);
		await waitFor(() => p.started[i]?.child.sent.length);
		const { child, env, args } = p.started[i];
		assert.equal(env.HTTPS_PROXY, url);
		assert.equal(env.HF_NO_BROWSER, '1');
		assert.match(env.NO_PROXY, /localhost,127\.0\.0\.1,::1,intranet\.test/);
		assert.doesNotMatch(args.join(' '), /6200|6100/);
		child.say({ event: 'init', conversation_id: 's' + i, init: {} });
		child.say({ event: 'result', result: { conversation_id: 's' + i, status: 'SUCCESS' } });
		child.end(0);
		await turn;
	}
	assert.equal(p.started.length, 2);
	assert.equal(p.calls.filter(c => c.cmd === '-p /usage').length, 1);
});

test('quiet checks reuse a fresh fallback, expire it, recover the original and preserve the five-minute usage cache', async t => {
	let recovered = false;
	const p = await withProxy(t, { list: env => recovered || env ? goodModels : offline });
	await p.bridge.check(true);
	const commands = name => p.calls.filter(c => c.cmd === name).length;
	assert.equal(commands('models'), 2);
	p.advance(31_000);
	await p.bridge.check(false);
	assert.equal(commands('models'), 2);
	recovered = true;
	p.advance(155_000);
	await p.bridge.check(false);
	assert.equal(commands('models'), 3);
	assert.equal(commands('-p /usage'), 1);
	assert.equal(p.show().account.find(r => r.label === 'Gemini 連線').value, '原本的連線');
	await p.bridge.check(true);
	assert.equal(commands('-p /usage'), 2);
});

test('coming back to Breezell while Google is not reached: the models and the reply under way stay; signed out, they go', async t => {
	for (const auto of [false, true]) {
		let said = goodModels;
		const p = await withProxy(t, { auto, list: () => said });
		await p.bridge.check(true);
		const turn = p.invoke();
		await waitFor(() => p.started[0]?.child.sent.length);
		for (const failure of [offline, { code: null, stdout: '', stderr: '' }, { code: 1, stdout: '', stderr: 'error 429: too many requests' }]) {
			said = failure;
			p.advance(31_000);
			await p.bridge.check(false);
			assert.ok(p.agent(), `still offered after: ${failure.stderr || 'no answer in time'}`);
			assert.equal(p.show().connected, true);
		}
		const { child } = p.started[0];
		child.say({ event: 'result', result: { conversation_id: 's', status: 'SUCCESS' } });
		child.end(0);
		assert.equal((await turn).error, undefined);
		said = { code: 1, stdout: '', stderr: 'You are not signed in. Please sign in.' };
		await p.bridge.check(false);
		assert.equal(p.agent(), undefined);
		assert.equal(p.show().connected, false);
	}
});

test('Breezell opened before the network is up: asked again by itself, the page still finding out meanwhile', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let said = offline;
	const p = await withProxy(t, { auto: false, list: () => said });
	const checks = () => p.calls.filter(c => c.cmd === 'models').length;
	await p.bridge.check(true);
	assert.deepEqual([p.agent(), p.show().busy, checks()], [undefined, true, 1]);
	said = goodModels;
	t.mock.timers.tick(4_000);
	await p.bridge.check(false);
	assert.ok(p.agent());
	assert.deepEqual([p.show().connected, p.show().busy], [true, undefined]);
	const q = await withProxy(t, { auto: false, list: () => offline });
	await q.bridge.check(true);
	for (const wait of [4_000, 15_000, 600_000]) {
		t.mock.timers.tick(wait);
		await q.bridge.check(false);
	}
	assert.equal(q.show().busy, undefined, 'not for ever');
	const r = await withProxy(t, { auto: false, list: () => ({ code: 1, stdout: '', stderr: 'Please sign in' }) });
	await r.bridge.check(true);
	assert.equal(r.show().busy, undefined, 'signed out: nothing to wait for');
});

test('a failed check tries each candidate only once and reports network failure without a sign-in prompt', async t => {
	let broken = false;
	const p = await withProxy(t, { list: () => broken ? offline : goodModels });
	await p.bridge.check(true);
	broken = true;
	await p.bridge.check(true);
	assert.equal(p.calls.filter(c => c.cmd === 'models').length, 3);
	assert.equal(p.agent(), undefined);
	assert.equal(p.show().connected, false);
	assert.match(p.show().detail, /1 個代理/);
	assert.doesNotMatch(p.show().detail, /登入|6100/);
});

test('switching off invalidates a late success, starts clean and drops the network row and previous proxy', async t => {
	let finish, aborted, direct = false;
	const p = await withProxy(t, { list: (env, signal) => {
		if (!env) return direct ? goodModels : offline;
		aborted = signal;
		return new Promise(resolve => { finish = resolve; });
	} });
	const checking = p.bridge.check(true);
	await waitFor(() => !!finish);
	direct = true;
	p.change('antigravity.autoProxy', false);
	assert.ok(aborted.aborted);
	finish(goodModels);
	await checking;
	assert.equal(p.show().connected, true);
	assert.doesNotMatch(JSON.stringify(p.vs.reported), /Gemini 連線|6100/);
	assert.equal(p.calls.filter(c => c.cmd === '-p /usage').length, 1);
	assert.equal(p.calls.at(-1).env, undefined);
	const turn = p.invoke();
	await waitFor(() => p.started[0]?.child.sent.length);
	const { child, env } = p.started[0];
	assert.deepEqual(env, { HF_NO_BROWSER: '1', NO_PROXY: 'intranet.test' });
	child.say({ event: 'result', result: { status: 'SUCCESS' } });
	child.end(0);
	await turn;
});

test('a failed turn triggers a new listing for the next turn, never a resend of the message', async t => {
	let live = true;
	const p = await withProxy(t, { list: env => live || env ? goodModels : offline });
	await p.bridge.check(true);
	live = false;
	const turn = p.invoke({ once: { textOnly: true }, conversationId: 'answer:network' });
	await waitFor(() => p.started[0]?.child.sent.length);
	const { child } = p.started[0];
	child.say({ event: 'result', result: { status: 'ERROR', error: 'connection reset by peer' } });
	child.end(1);
	assert.match((await turn).error, /connection reset/);
	await waitFor(() => p.show().account?.some(a => a.value === '編輯器代理'));
	assert.equal(p.started.length, 1);
	assert.equal(p.calls.filter(c => c.cmd === 'models').length, 3);
});

test('a workspace proxy cannot route account traffic and a manual recheck bypasses a fresh proxy', async t => {
	const p = await withProxy(t, { list: env => env ? goodModels : offline });
	delete p.settings['http.proxy'];
	await p.bridge.check(true);
	assert.equal(p.show().connected, false);
	assert.match(p.show().detail, /找不到/);
	assert.equal(p.calls.filter(c => c.cmd === 'models').length, 1);
	p.settings['http.proxy'] = 'localhost:11000';
	await p.bridge.check(true);
	p.settings['http.proxy'] = 'localhost:22000';
	await p.bridge.check(true);
	assert.deepEqual(p.calls.filter(c => c.cmd === 'models').map(c => c.env?.HTTPS_PROXY),
		[undefined, undefined, 'http://localhost:11000', undefined, 'http://localhost:22000']);
});

test('turning the tile off cancels the active check and suppresses queued checks and late model publication', async t => {
	let resolveList, active;
	const p = await withProxy(t, { list: (env, signal) => {
		active = signal;
		return new Promise(resolve => { resolveList = resolve; });
	} });
	const check = p.bridge.check(true);
	await waitFor(() => active);
	const queued = p.bridge.check(true);
	p.change('antigravity.enabled', false);
	assert.ok(active.aborted);
	resolveList(goodModels);
	await Promise.all([check, queued]);
	assert.equal(p.show(), undefined);
	assert.equal(p.agent(), undefined);
	assert.deepEqual(p.calls.map(c => c.cmd), ['--version', 'models']);
	assert.equal(p.vs.agentLog.models.length, 0);
});

test('Breezell runtime defaults on for supported Gemini only and honors the switch', async () => {
	for (const [version, enabled, value] of [['1.5.30', true, undefined], ['1.5.31', true, 1], ['1.5.32', false, undefined]]) {
		const { vs, storage, context } = await start(false, { version });
		try {
			if (!enabled) vs.config['antigravity.editorTools'] = false;
			vs.turnOn();
			for (let i = 0; i < 200 && !vs.agentLog.models.some(([tile]) => tile === 'antigravity'); i++) {
				await new Promise(resolve => setTimeout(resolve, 5));
			}
			const models = vs.agentLog.models.filter(([tile]) => tile === 'antigravity').at(-1)[1];
			assert.deepEqual(models.map(m => m.breezellRuntime), [value, undefined]);
		} finally {
			context.subscriptions.forEach(s => s.dispose());
			rmSync(storage, { recursive: true, force: true });
		}
	}
});

test('a title requested while Entanglement starts gets only the answer, including older answer ids', async t => {
	const p = await withProxy(t);
	await p.bridge.check(true);
	const agent = p.agent();
	p.bridge.runOn = async (_target, _turn, reply) => {
		reply.text('修正快取');
		return {};
	};
	p.vs.api.breezell.chat.onDidStartTurn.fire({ mode: 'entanglement' });
	for (const request of [
		{ conversationId: 'answer:title', once: { textOnly: true } },
		{ conversationId: 'background', once: {} },
		{ conversationId: 'answer:legacy' },
	]) {
		const chunks = [];
		await agent.runTurn({
			model: 'gemini-4-hydrogen', text: 'Name the conversation', attachments: [], folders: [], mode: 'chat', ...request,
		}, { text: text => chunks.push(text) }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });
		assert.deepEqual(chunks, ['修正快取']);
	}
});

test('Entanglement only warns on the legacy path, even after managed Gemini used the same conversation', async t => {
	const p = await withProxy(t);
	await p.bridge.check(true);
	p.bridge.runOn = async () => ({ session: 'stub' });
	const notes = [];
	const send = async extra => {
		p.vs.api.breezell.chat.onDidStartTurn.fire({ mode: 'entanglement' });
		await p.agent().runTurn({
			conversationId: 'conv', model: 'gemini-4-hydrogen', text: 'hi', attachments: [], folders: [], mode: 'agent', ...extra,
		}, { text: text => notes.push(text) }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });
	};
	await send({ breezellRuntime: { version: 1, systemPrompt: 'fixture' } });
	assert.deepEqual(notes, []);
	await send({});
	await send({});
	assert.equal(notes.length, 1);
	assert.match(notes[0], /糾纏/);
});

test('Managed Gemini rechecks the executable, model and capability without repeating account checks', async t => {
	const p = await withProxy(t);
	await p.bridge.check(true);
	const target = p.bridge.target;
	const turn = { model: 'gemini-4-hydrogen', effort: 'low', breezellRuntime: { version: 1, systemPrompt: 'fixture' } };
	const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
	const available = (changes, destination = target) => p.bridge.runtimeAvailable(destination, { ...turn, ...changes }, token);
	const checked = p.calls.length;
	assert.ok(await available());
	assert.equal(p.calls.length, checked);
	assert.equal(await available({ model: 'gemini-missing' }), false);
	assert.equal(await available({ model: 'claude-sonnet-4-6' }), false);
	assert.equal(await available({ breezellRuntime: { version: 2 } }), false);
	assert.equal(await available({ once: { textOnly: true } }), false);
	assert.equal(await available({}, { ...target }), false);
	const current = p.bridge.lastCheck;
	p.bridge.lastCheck = { ...current, models: current.models.filter(m => !m.id.endsWith('-low')) };
	assert.equal(await available(), false);
	p.bridge.lastCheck = current;
	p.vs.config['antigravity.editorTools'] = false;
	assert.equal(await available(), false);
	p.vs.config['antigravity.editorTools'] = true;
	writeFileSync(p.file, 'changed installation');
	assert.equal(await available(), false);
	assert.match((await p.invoke(turn)).error, /Refresh the model list/);
	assert.deepEqual(p.started, []);
	assert.equal(p.calls.filter(c => c.cmd === 'models').length, 1);
});

test('When an install has no readable stamp Gemini verifies its version and honors cancellation', async t => {
	const p = await withProxy(t);
	await p.bridge.check(true);
	const target = p.bridge.target;
	p.bridge.located = { ...p.bridge.located, stamp: undefined };
	const turn = { model: 'gemini-4-hydrogen', breezellRuntime: { version: 1 } };
	const tryVersion = (v, cancel = false) => {
		let stop;
		const token = { isCancellationRequested: false, onCancellationRequested(fn) { stop = fn; return { dispose() {} }; } };
		target.ask = async (args, { signal }) => {
			assert.deepEqual(args, ['--version']);
			if (cancel) { token.isCancellationRequested = true; stop(); assert.ok(signal.aborted); }
			return { stdout: v, stderr: '', code: 0 };
		};
		return p.bridge.runtimeAvailable(target, turn, token);
	};
	assert.equal(await tryVersion('1.5.31'), true);
	assert.equal(await tryVersion('1.5.30'), false);
	assert.equal(await tryVersion('unavailable'), false);
	assert.equal(await tryVersion('1.5.31', true), false);
});
