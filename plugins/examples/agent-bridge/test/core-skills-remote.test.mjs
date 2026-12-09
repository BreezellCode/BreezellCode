// Smart cross-agent skill links (junctions/symlinks + realpath read permissions), SSH/container remote workspace
// bridging through Breezell's remote tools, and Entanglement causal-verification mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeChild } from './fake-child.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const out = mkdtempSync(join(tmpdir(), 'agent-bridge-skills-remote-'));
await esbuild.build({
	stdin: {
		contents: [
			"export * as ext from './src/extension';",
			"export * as tools from './src/core/tools';",
			"export * as claude from './src/agents/claudeCode/index';",
		].join('\n'),
		resolveDir: root,
		loader: 'ts',
	},
	bundle: true,
	platform: 'node',
	format: 'cjs',
	outfile: join(out, 'bundle.cjs'),
	logLevel: 'silent',
	alias: { vscode: join(root, 'test/vscode-stub.cjs') },
});
const bundleFile = join(out, 'bundle.cjs');
const { ext, tools, claude } = require(bundleFile);
test.after(() => rmSync(out, { recursive: true, force: true }));

test('smart skill links: cross-agent junctions/symlinks, frontmatter deduplication, symlink realpath read rules, and safe unlink', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-skilltree-'));
	try {
		const home = join(dir, 'home');
		const storage = join(dir, 'storage');
		const workspace = join(dir, 'workspace');
		const externalVault = join(dir, 'vault-skill');
		mkdirSync(join(workspace, '.breezell', 'skills', 'breezell-only'), { recursive: true });
		writeFileSync(join(workspace, '.breezell', 'skills', 'breezell-only', 'SKILL.md'), '---\nname: breezell-only\ndescription: Project skill\n---\n# Breezell Skill\n');

		// Native agy skill with underscore folder name and hyphen frontmatter name, plus a symlinked native skill outside cwd.
		mkdirSync(join(home, '.gemini', 'antigravity-cli', 'skills', 'dup_guide'), { recursive: true });
		writeFileSync(join(home, '.gemini', 'antigravity-cli', 'skills', 'dup_guide', 'SKILL.md'), '---\nname: dup-guide\n---\n');
		mkdirSync(externalVault, { recursive: true });
		writeFileSync(join(externalVault, 'SKILL.md'), '---\nname: vault-skill\n---\n');
		symlinkSync(externalVault, join(home, '.gemini', 'antigravity-cli', 'skills', 'vault-link'), process.platform === 'win32' ? 'junction' : 'dir');

		// Global Breezell master catalog (~/.breezell/skills) holds disabled/uninstalled pool items and must NOT be dumped globally.
		mkdirSync(join(home, '.breezell', 'skills', 'disabled-catalog-skill'), { recursive: true });
		writeFileSync(join(home, '.breezell', 'skills', 'disabled-catalog-skill', 'SKILL.md'), '---\nname: disabled-catalog-skill\n---\n');

		// Claude global skills: one duplicate of dup-guide (must be skipped for agy), one unique claude-helper (must be linked).
		mkdirSync(join(home, '.claude', 'skills', 'dup-guide'), { recursive: true });
		writeFileSync(join(home, '.claude', 'skills', 'dup-guide', 'SKILL.md'), '---\nname: dup-guide\n---\n');
		mkdirSync(join(home, '.claude', 'skills', 'claude-helper'), { recursive: true });
		writeFileSync(join(home, '.claude', 'skills', 'claude-helper', 'SKILL.md'), '---\nname: claude-helper\n---\n');

		ext.clearSkillBridgeCache();
		const forAgy = await ext.prepareSkillBridge({
			agent: 'antigravity',
			sharedSkills: true,
			storageRoot: storage,
			home,
			configDir: join(home, '.gemini', 'antigravity-cli'),
			localRoots: [workspace],
			platform: process.platform,
			agentPathOf: p => p,
		});
		assert.equal(forAgy.skillEntries.length, 2, 'breezell-only and claude-helper bridged; dup-guide deduplicated; global .breezell catalog excluded');
		assert.ok(!forAgy.skillEntries.some(p => p.includes('disabled-catalog-skill')));
		assert.ok(forAgy.skillEntries.some(p => p.endsWith('breezell-only') && lstatSync(p).isSymbolicLink()));
		assert.ok(forAgy.skillEntries.some(p => p.endsWith('claude-helper') && lstatSync(p).isSymbolicLink()));
		const norm = p => p.replace(/\\/g, '/').toLowerCase();
		assert.ok(forAgy.readableDirs.some(r => norm(r) === `${norm(externalVault)}/`), 'symlinked native skill realpath is authorized');

		const forClaude = await ext.prepareSkillBridge({
			agent: 'claudeCode',
			sharedSkills: true,
			storageRoot: storage,
			home,
			configDir: join(home, '.claude'),
			localRoots: [workspace],
			platform: process.platform,
			agentPathOf: p => p,
		});
		assert.equal(forClaude.addDirs.length, 1);
		assert.ok(existsSync(join(forClaude.addDirs[0], '.claude', 'skills', 'breezell-only', 'SKILL.md')));
		assert.ok(claude.folderReadRulesOf(forClaude.readableDirs).some(rule => rule.startsWith('Read(//')));

		// Turning sharedSkills off removes managed junctions without touching real target SKILL.md files.
		ext.clearSkillBridgeCache();
		const disabled = await ext.prepareSkillBridge({
			agent: 'antigravity',
			sharedSkills: false,
			storageRoot: storage,
			home,
			configDir: join(home, '.gemini', 'antigravity-cli'),
			localRoots: [workspace],
			platform: process.platform,
			agentPathOf: p => p,
		});
		assert.deepEqual(disabled.skillEntries, []);
		assert.ok(existsSync(join(workspace, '.breezell', 'skills', 'breezell-only', 'SKILL.md')), 'target SKILL.md untouched');
		assert.ok(disabled.readableDirs.some(r => norm(r) === `${norm(externalVault)}/`), 'native symlink realpath still authorized');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('SSH tunnel detection: ssh -N is treated as a background server, while ssh -n one-shot commands keep block_until_ms', () => {
	assert.deepEqual(tools.terminalInputOf({ command: 'ssh -N -L 5432:localhost:5432 prod', purpose: 'execute', block_until_ms: 30_000 }), { command: 'ssh -N -L 5432:localhost:5432 prod', purpose: 'execute' });
	assert.deepEqual(tools.terminalInputOf({ command: 'ssh -fN -L 8080:127.0.0.1:80 box', purpose: 'execute', block_until_ms: 30_000 }), { command: 'ssh -fN -L 8080:127.0.0.1:80 box', purpose: 'execute' });
	assert.deepEqual(tools.terminalInputOf({ command: 'ssh -n prod "uname -a"', purpose: 'execute', block_until_ms: 30_000 }), { command: 'ssh -n prod "uname -a"', purpose: 'execute', block_until_ms: 30_000 });
});

test('remote SSH workspace bridging and Entanglement causal mode across Claude Code and Antigravity CLI', async () => {
	const emitter = () => {
		const listeners = [];
		const event = l => { listeners.push(l); return { dispose() { listeners.splice(listeners.indexOf(l), 1); } }; };
		event.fire = v => [...listeners].forEach(l => l(v));
		return event;
	};
	const uriOf = (scheme, authority, path) => ({
		scheme, authority, path, fsPath: path,
		with: c => uriOf(c.scheme ?? scheme, c.authority ?? authority, c.path ?? path),
		toString: () => `${scheme}://${encodeURIComponent(authority)}${path}`,
	});
	const turnStarted = emitter();
	const agentLog = new Map();
	const config = { 'claudeCode.enabled': true, 'antigravity.enabled': true, sharedSkills: true };
	globalThis.__vscode = {
		Uri: {
			parse: text => {
				const m = /^([a-zA-Z][\w+.-]*):\/\/([^/?#]*)([^?#]*)/.exec(text);
				return uriOf(m[1], decodeURIComponent(m[2]), decodeURIComponent(m[3] || '/'));
			},
			file: fsPath => uriOf('file', '', fsPath),
		},
		env: { language: 'en' },
		breezell: {
			language: 'en',
			onDidChangeLanguage: emitter(),
			chat: { onDidStartTurn: turnStarted },
			ui: { setSignInStatus: async () => { } },
			agents: {
				register: (tile, agent) => { agentLog.set(tile, agent); return { dispose() { agentLog.delete(tile); } }; },
				setModels: async () => { },
				importConversation: async () => 'created',
				onDidDeleteConversations: emitter(),
			},
		},
		commands: { registerCommand: () => ({ dispose() { } }) },
		workspace: {
			getConfiguration: () => ({ get: (key, fallback) => (key in config ? config[key] : fallback) }),
			onDidChangeConfiguration: emitter(),
			onDidChangeWorkspaceFolders: emitter(),
			workspaceFolders: undefined,
		},
		window: { onDidChangeWindowState: emitter(), showInformationMessage: async () => { }, showWarningMessage: async () => { } },
	};

	delete require.cache[bundleFile];
	const { ext: liveExt } = require(bundleFile);

	const storage = mkdtempSync(join(tmpdir(), 'agent-bridge-remote-'));
	const started = [];
	const kept = new Map();
	const memento = { get: k => kept.get(k), update: async (k, v) => { if (v === undefined) kept.delete(k); else kept.set(k, v); } };
	const context = { subscriptions: [] };
	let now = 10_000;
	try {
		liveExt.activate(context, {
			home: '/nonexistent-home',
			storageDir: storage,
			platform: 'linux',
			env: { PATH: '/bin' },
			now: () => now,
			memento,
			isFile: f => f === '/bin/claude' || f === '/bin/agy',
			run: async (file, args) => {
				if (file === '/bin/claude') {
					if (args[0] === '--version') return { code: 0, stdout: '2.1.332 (Claude Code)\n', stderr: '' };
					if (args[0] === 'auth') return { code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'u@e.com' }), stderr: '' };
					return { code: 0, stdout: '', stderr: '' };
				}
				return args[0] === '--version' ? { code: 0, stdout: '1.5.25\n', stderr: '' } : { code: 0, stdout: 'gemini-4-carbon-high\tGemini 4 Carbon (High)\n', stderr: '' };
			},
			start: (file, args, options) => {
				const child = fakeChild();
				if (file === '/bin/claude' && args.includes('--no-session-persistence') && !args.includes('-p /usage')) {
					child.offers([{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' }]);
				}
				started.push({ file, args, cwd: options.cwd, child });
				return child;
			},
		});
		for (let i = 0; i < 200 && (!agentLog.get('claudeCode') || !agentLog.get('antigravity')); i++) {
			await new Promise(r => setTimeout(r, 5));
		}

		const remoteFolder = 'vscode-remote://ssh-remote%2Bprod-box/srv/app';
		const schema = { type: 'object', properties: {}, required: [] };
		const remoteTools = ['run_terminal_cmd', 'await', 'edit_file', 'write_to_file', 'run_script', 'find_symbol'].map(name => ({ name, inputSchema: schema }));
		const noCancel = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) };

		// Without Breezell's remote tools, SSH remote still throws folderUnreachable.
		await assert.rejects(
			agentLog.get('claudeCode').runTurn({ conversationId: 'r0', model: 'opus', text: 'hi', attachments: [], folders: [remoteFolder] }, { text() { }, reasoning() { }, tool() { }, session() { }, approve: async () => true }, noCancel),
			/cannot work in this conversation's folder/,
		);

		// With Breezell's remote tools + Entanglement picked: Claude Code runs in a local scratch dir, disables local Read/Glob/Grep, maps remote URIs, attaches the Entanglement system prompt & `update_causal_trace`, and renders native Eoa trace cards.
		turnStarted.fire({ mode: 'entanglement' });
		const claudeTexts = [];
		const claudeTools = [];
		const claudeReply = {
			text: t => claudeTexts.push(t),
			reasoning() { },
			tool: t => claudeTools.push(t),
			session() { },
			approve: async () => true,
			breezellTools: async () => remoteTools,
			callBreezellTool: async () => ({ text: 'ok' }),
		};
		const beforeClaude = started.length;
		const claudeTurn = agentLog.get('claudeCode').runTurn({ conversationId: 'r1', model: 'opus', text: 'Fix remote bug', attachments: [], folders: [remoteFolder], mode: 'agent' }, claudeReply, noCancel);
		for (let i = 0; i < 200 && !started.slice(beforeClaude).some(s => s.file === '/bin/claude' && s.child.sent.some(m => m.type === 'user')); i++) {
			await new Promise(r => setTimeout(r, 5));
		}
		const claudeProc = started.slice(beforeClaude).find(s => s.file === '/bin/claude');
		assert.ok(claudeProc.cwd.startsWith(join(storage, 'claude-code', 'remote')));
		const disallowed = claudeProc.args[claudeProc.args.indexOf('--disallowedTools') + 1];
		assert.match(disallowed, /\bRead\b.*\bGlob\b.*\bGrep\b/);
		const allowed = claudeProc.args[claudeProc.args.indexOf('--allowedTools') + 1];
		assert.match(allowed, /\bmcp__breezell__update_causal_trace\b/);
		const sysPromptIdx = claudeProc.args.indexOf('--append-system-prompt-file');
		assert.ok(sysPromptIdx >= 0, 'Entanglement system prompt appended');
		assert.match(readFileSync(claudeProc.args[sysPromptIdx + 1], 'utf8'), /Entanglement \(Causal Verification\) Mode[\s\S]*mcp__breezell__update_causal_trace/);
		const claudePrompt = claudeProc.child.sent.find(m => m.type === 'user').message.content;
		assert.match(claudePrompt, /<breezell-remote>[\s\S]*prod-box[\s\S]*\/srv\/app/);
		assert.ok(!claudePrompt.includes('<breezell-mode>'), 'Entanglement no longer injects fake text-block pluginMode');
		claudeProc.child.say({ type: 'assistant', message: { id: 'm1', content: [
			{ type: 'tool_use', id: 'ct1', name: 'mcp__breezell__update_causal_trace', input: { phase: 'CONVERGE', reason: 'Fixed remote config.', summary: '修复远程配置', root_cause: 'typo@/srv/app/src/index.ts:1' } },
			{ type: 'tool_use', id: 'e1', name: 'mcp__breezell__edit_file', input: { uri: '/srv/app/src/index.ts', old_string: 'a', new_string: 'b' } },
		] } });
		claudeProc.child.say({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } } });
		claudeProc.child.say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '```causal\nPhase: CONVERGE\n```\nFixed.' } } });
		claudeProc.child.say({ type: 'stream_event', event: { type: 'message_stop' } });
		claudeProc.child.say({ type: 'result', subtype: 'success', session_id: 's-remote' });
		claudeProc.child.end(0);
		assert.deepEqual(await claudeTurn, { session: 's-remote' });
		assert.deepEqual(claudeTexts.slice(1), ['Fixed.'], 'leaked ```causal block stripped from visible reply');
		assert.equal(claudeTools[0].name, 'update_causal_trace');
		assert.equal(claudeTools[0].view, undefined, 'native Eoa causal chip has no view');
		assert.equal(claudeTools[0].input?.rootCause, 'typo@/srv/app/src/index.ts:1');
		assert.equal(claudeTools[1].view?.uri, 'vscode-remote://ssh-remote%2Bprod-box/srv/app/src/index.ts');

		// Antigravity CLI on remote SSH workspace: promotes run_script and find_symbol to eager so remote files can be read immediately.
		const beforeAgy = started.length;
		const agyTurn = agentLog.get('antigravity').runTurn({ conversationId: 'r2', model: 'gemini-4-carbon', text: 'Inspect remote', attachments: [], folders: [remoteFolder], mode: 'agent' }, { ...claudeReply, text() { } }, noCancel);
		for (let i = 0; i < 200 && !started.slice(beforeAgy).some(s => s.file === '/bin/agy' && s.child.sent.length); i++) {
			await new Promise(r => setTimeout(r, 5));
		}
		const agyProc = started.slice(beforeAgy).find(s => s.file === '/bin/agy');
		const toolsDir = agyProc.args[agyProc.args.indexOf('--add-dir') + 1];
		const mcpCfg = JSON.parse(readFileSync(join(toolsDir, '.agents', 'mcp_config.json'), 'utf8'));
		assert.equal(mcpCfg.mcpServers.breezell.tools.run_script?.eager, true);
		assert.equal(mcpCfg.mcpServers.breezell.tools.find_symbol?.eager, true);
		assert.match(agyProc.child.sent[0].message.content, /remote host "prod-box" at \/srv\/app/);
		agyProc.child.say({ event: 'init', conversation_id: 'c-remote', init: {} });
		agyProc.child.say({ event: 'result', result: { conversation_id: 'c-remote', status: 'SUCCESS' } });
		agyProc.child.end(0);
		assert.deepEqual(await agyTurn, { session: 'c-remote' });
	} finally {
		context.subscriptions.forEach(s => s.dispose());
		rmSync(storage, { recursive: true, force: true });
	}
});
