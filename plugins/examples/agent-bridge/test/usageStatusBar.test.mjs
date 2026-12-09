// Unit and integration tests for UsageStatusBar (bottom status bar 5h / 7d usage indicator):
// verifies compact 5h/7d text, primary-group warning severity (ignoring maxed secondary groups),
// localized Markdown hover tooltips with reset times + countdowns, click-to-refresh command
// (limits-only, no redundant --version/models calls), post-turn throttled silent refresh,
// language switching, hide-when-off behavior, and clean disposal.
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

async function loadUsageBar() {
	const out = mkdtempSync(join(tmpdir(), 'agent-bridge-ubar-'));
	await esbuild.build({
		entryPoints: [join(root, 'src/core/usageStatusBar.ts')],
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outfile: join(out, 'usageStatusBar.cjs'),
		logLevel: 'silent',
		alias: { vscode: join(root, 'test/vscode-stub.cjs') },
	});
	const mod = require(join(out, 'usageStatusBar.cjs'));
	rmSync(out, { recursive: true, force: true });
	return mod;
}

async function loadExtension() {
	const out = mkdtempSync(join(tmpdir(), 'agent-bridge-ubarext-'));
	await esbuild.build({
		entryPoints: [join(root, 'src/extension.ts')],
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outfile: join(out, 'extension.cjs'),
		logLevel: 'silent',
		alias: { vscode: join(root, 'test/vscode-stub.cjs') },
	});
	const ext = require(join(out, 'extension.cjs'));
	rmSync(out, { recursive: true, force: true });
	return ext;
}

const emitter = () => {
	const listeners = [];
	const event = l => {
		listeners.push(l);
		return { dispose() { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); } };
	};
	event.fire = v => [...listeners].forEach(l => l(v));
	event.count = () => listeners.length;
	return event;
};

function fakeStatusBarEnv(language = 'zh-CN') {
	const languageChanged = emitter();
	const created = [];
	class FakeMarkdownString {
		constructor(value) { this.value = value; this.supportThemeIcons = false; }
	}
	class FakeThemeColor {
		constructor(id) { this.id = id; }
	}
	const api = {
		env: { language: 'en' },
		StatusBarAlignment: { Left: 1, Right: 2 },
		MarkdownString: FakeMarkdownString,
		ThemeColor: FakeThemeColor,
		breezell: { language, onDidChangeLanguage: languageChanged },
		window: {
			createStatusBarItem: (id, alignment, priority) => {
				const item = {
					id, alignment, priority,
					name: '', text: '', tooltip: undefined, command: undefined, backgroundColor: undefined,
					visible: false, disposed: false,
					show() { this.visible = true; },
					hide() { this.visible = false; },
					dispose() { this.disposed = true; this.visible = false; },
				};
				created.push(item);
				return item;
			},
		},
	};
	globalThis.__vscode = api;
	return { api, languageChanged, created, FakeMarkdownString, FakeThemeColor };
}

test('buildUsageStatusView formats compact 5h/7d text, keeps primary-group severity, and localizes rich hover tooltips', async () => {
	fakeStatusBarEnv('zh-CN');
	const mod = await loadUsageBar();
	const now = new Date('2026-12-09T06:36:00Z');

	// Empty -> hidden
	assert.equal(mod.buildUsageStatusView(new Map(), 'zh-cn', now).visible, false);

	// Antigravity: Gemini 5h 24% / 7d 31%, while secondary Claude & GPT group is 100% -> severity must stay 'normal'!
	const entries = new Map([
		['antigravity', {
			connected: true,
			updatedAt: now.getTime(),
			limits: [
				{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 24, resets: '2026-12-09T07:23:04Z' },
				{ name: 'Weekly Limit', group: 'Gemini Models', percent: 31, resets: '2026-12-13T00:40:44Z' },
				{ name: 'Weekly Limit', group: 'Claude and GPT models', percent: 100, resets: '2026-12-12T09:56:18Z' },
			],
		}],
	]);
	const zhCn = mod.buildUsageStatusView(entries, 'zh-cn', now);
	assert.equal(zhCn.visible, true);
	assert.equal(zhCn.text, '$(rocket) Gemini 5h 24% · 7d 31%');
	assert.equal(zhCn.severity, 'normal', 'maxed secondary Claude/GPT group does not falsely turn Gemini bar red');
	assert.match(zhCn.tooltipMarkdown, /Gemini 模型/);
	assert.match(zhCn.tooltipMarkdown, /Claude 与 GPT 模型/);
	assert.match(zhCn.tooltipMarkdown, /已用 24%.*剩余 76%/);
	assert.match(zhCn.tooltipMarkdown, /47分钟后/);
	assert.match(zhCn.tooltipMarkdown, /点击立即刷新 5h \/ 7d 用量/);

	// Traditional Chinese & English tooltips
	const zhTw = mod.buildUsageStatusView(entries, 'zh-tw', now);
	assert.match(zhTw.tooltipMarkdown, /剩餘 76%/);
	assert.match(zhTw.tooltipMarkdown, /點擊立即重新整理/);
	const en = mod.buildUsageStatusView(entries, 'en', now);
	assert.match(en.tooltipMarkdown, /24% used.*76% left/);
	assert.match(en.tooltipMarkdown, /in 47m/);

	// Adding Claude Code shows both tiles side-by-side; warning & error thresholds trigger on primary bars
	entries.set('claudeCode', {
		connected: true,
		updatedAt: now.getTime(),
		limits: [
			{ name: 'Current session', percent: 84 },
			{ name: 'Current week (all models)', percent: 57 },
		],
	});
	const both = mod.buildUsageStatusView(entries, 'zh-cn', now);
	assert.equal(both.text, '$(rocket) Gemini 5h 24% · 7d 31%  |  $(sparkle) Claude 5h 84% · 7d 57%');
	assert.equal(both.severity, 'warning');

	entries.set('claudeCode', {
		connected: true,
		busy: true,
		limits: [{ name: 'Current session', percent: 96 }],
	});
	const crit = mod.buildUsageStatusView(entries, 'zh-cn', now);
	assert.match(crit.text, /\$\(sync~spin\) Claude 5h 96%/);
	assert.equal(crit.severity, 'error');
});

test('UsageStatusBar updates StatusBarItem, MarkdownString tooltip, ThemeColor, language changes, and disposes cleanly', async () => {
	const env = fakeStatusBarEnv('zh-CN');
	const mod = await loadUsageBar();
	const bar = new mod.UsageStatusBar({ now: () => Date.parse('2026-12-09T06:36:00Z') });
	assert.equal(env.created.length, 1);
	const item = env.created[0];
	assert.equal(item.command, mod.USAGE_REFRESH_COMMAND);
	assert.equal(item.visible, false);

	bar.update('antigravity', {
		connected: true,
		updatedAt: Date.parse('2026-12-09T06:36:00Z'),
		limits: [
			{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 82 },
			{ name: 'Weekly Limit', group: 'Gemini Models', percent: 30 },
		],
	});
	assert.equal(item.visible, true);
	assert.equal(item.text, '$(rocket) Gemini 5h 82% · 7d 30%');
	assert.ok(item.tooltip instanceof env.FakeMarkdownString);
	assert.equal(item.backgroundColor?.id, 'statusBarItem.warningBackground');

	// Spinner toggles without losing numbers
	bar.setBusy('antigravity', true);
	assert.equal(item.text, '$(sync~spin) Gemini 5h 82% · 7d 30%');
	bar.setBusy('antigravity', false);
	assert.equal(item.text, '$(rocket) Gemini 5h 82% · 7d 30%');

	// Language switch updates tooltip dynamically
	env.api.breezell.language = 'en';
	env.languageChanged.fire('en');
	assert.match(item.tooltip.value, /Click to refresh usage limits now/);

	// Clear hides status bar item
	bar.clear('antigravity');
	assert.equal(item.visible, false);

	// Dispose removes language listener and disposes StatusBarItem
	bar.dispose();
	assert.equal(item.disposed, true);
	assert.equal(env.languageChanged.count(), 0);
});

test('UsageStatusBar drives Agent Panel inline surface (chat.input.above), display modes, minimize/togglePanel, and anti-flicker updates', async () => {
	const openSurface = emitter();
	const configChanged = emitter();
	const languageChanged = emitter();
	const toasts = [];
	const config = { 'usageBar.display': 'always' };
	const env = fakeStatusBarEnv('zh-CN');
	env.api.breezell.ui = { onDidOpenSurface: openSurface };
	env.api.workspace = {
		getConfiguration: section => ({ get: (key, fallback) => (section === 'agentBridge' && key in config ? config[key] : fallback) }),
		onDidChangeConfiguration: configChanged,
	};
	env.api.breezell.onDidChangeLanguage = languageChanged;
	env.api.window.showInformationMessage = async msg => { toasts.push(msg); };

	const mod = await loadUsageBar();
	let refreshCalls = 0;
	const entangledSet = new Set(['conv-ent']);
	const bar = new mod.UsageStatusBar({
		now: () => Date.parse('2026-12-09T06:36:00Z'),
		isEntangledConversation: id => Boolean(id && entangledSet.has(id)),
		onRefreshRequest: () => { refreshCalls++; },
	});

	// Attach Agent Panel `usageBar` surface (`chat.input.above`)
	const posted = [];
	const receive = emitter();
	const closed = emitter();
	openSurface.fire({
		surfaceId: mod.USAGE_BAR_SURFACE_ID,
		context: { conversationId: 'conv-normal' },
		postMessage: async msg => { posted.push(JSON.parse(JSON.stringify(msg))); return true; },
		onDidReceiveMessage: receive,
		onDidClose: closed,
	});
	assert.equal(posted.at(-1).payload.active, false, 'collapsed at 0px before any tile connects');

	// Populate Gemini + Claude limits -> Agent Panel surface immediately activates with structured 5h/7d cards!
	bar.update('antigravity', {
		connected: true,
		updatedAt: Date.parse('2026-12-09T06:36:00Z'),
		limits: [
			{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 18, resets: '2026-12-09T07:23:04Z' },
			{ name: 'Weekly Limit', group: 'Gemini Models', percent: 33, resets: '2026-12-13T00:40:44Z' },
		],
	});
	assert.equal(posted.at(-1).payload.active, true);
	assert.equal(posted.at(-1).payload.tiles.length, 1);
	assert.equal(posted.at(-1).payload.tiles[0].primary[0].tag, '5h');
	assert.equal(posted.at(-1).payload.tiles[0].primary[0].percent, 18);
	assert.equal(posted.at(-1).payload.tiles[0].primary[1].tag, '7d');
	assert.equal(posted.at(-1).payload.tiles[0].primary[1].percent, 33);

	// Anti-flicker: an intermediate `update({ connected: true })` without `limits` (e.g. session sync or keep-alive count change)
	// MUST preserve existing 5h/7d limits rather than blanking out the Agent Panel strip or IDE status bar!
	bar.update('antigravity', { connected: true });
	assert.equal(posted.at(-1).payload.active, true, 'connected update without limits does not flicker to 0px');
	assert.equal(posted.at(-1).payload.tiles[0].primary[0].percent, 18);
	assert.equal(env.created[0].visible, true);

	// Minimize from inline strip collapses surface to 0px; toolbar button / `/usage` (`togglePanel`) restores & expands it and refreshes!
	receive.fire({ type: 'minimize' });
	assert.equal(posted.at(-1).payload.active, false, 'minimized strip collapses to 0px');
	await bar.togglePanel({ conversationId: 'conv-normal' });
	assert.equal(posted.at(-1).payload.active, true, 'togglePanel restores minimized strip');
	assert.equal(posted.at(-1).payload.forceExpanded, true, 'togglePanel opens breakdown drawer');
	assert.equal(refreshCalls, 1, 'togglePanel triggers immediate limits refresh');

	// Display mode: `entanglementOnly` hides inline strip on normal chats and shows it on Entanglement chats!
	config['usageBar.display'] = 'entanglementOnly';
	configChanged.fire({ affectsConfiguration: name => name === 'agentBridge.usageBar.display' });
	assert.equal(posted.at(-1).payload.active, false, 'hidden on non-Entanglement conversation');
	receive.fire({ type: 'surface.context', conversationId: 'conv-ent' });
	assert.equal(posted.at(-1).payload.active, true, 'shown immediately when switching to Entanglement conversation');

	// Display mode: `statusBarOnly` (default) hides permanent strip above input, keeps IDE StatusBarItem, and `togglePanel` opens/closes drawer on demand!
	config['usageBar.display'] = 'statusBarOnly';
	configChanged.fire({ affectsConfiguration: name => name === 'agentBridge.usageBar.display' });
	assert.equal(posted.at(-1).payload.active, false, 'statusBarOnly keeps input box uncluttered by default');
	assert.equal(env.created[0].visible, true, 'IDE bottom status bar stays visible when Gemini CLI is selected');
	await bar.togglePanel({ conversationId: 'conv-ent' });
	assert.equal(posted.at(-1).payload.active, true, 'togglePanel (/usage or toolbar button) opens drawer on demand');
	assert.equal(posted.at(-1).payload.forceExpanded, true);
	await bar.togglePanel({ conversationId: 'conv-ent' });
	assert.equal(posted.at(-1).payload.active, false, 'second togglePanel tucks on-demand drawer back to 0px');

	// In `always` mode, active Entanglement conversations still avoid double-stacking above-input box under the Entanglement Top Bar!
	config['usageBar.display'] = 'always';
	configChanged.fire({ affectsConfiguration: name => name === 'agentBridge.usageBar.display' });
	assert.equal(posted.at(-1).payload.active, false, 'suppressed on conv-ent where Entanglement Top Bar already shows quota');
	receive.fire({ type: 'surface.context', conversationId: 'conv-normal' });
	assert.equal(posted.at(-1).payload.active, true, 'shown on non-Entanglement Gemini CLI chat when pinned to always');

	// Disconnecting (`connected: false`) clears stale limits immediately
	bar.update('antigravity', { connected: false });
	assert.equal(env.created[0].visible, false);

	closed.fire();
	bar.dispose();
});

test('extension wires StatusBar click-to-refresh (limits only) and post-turn throttled silent refresh', async () => {
	const config = { 'antigravity.enabled': false };
	const configChanged = emitter();
	const languageChanged = emitter();
	const broadcastReceived = emitter();
	const commands = new Map();
	const created = [];
	const agents = new Map();
	class FakeMarkdownString { constructor(v) { this.value = v; } }
	class FakeThemeColor { constructor(id) { this.id = id; } }
	const Uri = {
		parse: text => ({ scheme: 'file', authority: '', path: text.replace(/^file:\/\//, ''), fsPath: text.replace(/^file:\/\//, ''), toString: () => text }),
		file: p => ({ scheme: 'file', authority: '', path: p, fsPath: p, toString: () => `file://${p}` }),
	};
	globalThis.__vscode = {
		Uri,
		env: { language: 'en' },
		StatusBarAlignment: { Left: 1, Right: 2 },
		MarkdownString: FakeMarkdownString,
		ThemeColor: FakeThemeColor,
		breezell: {
			language: 'zh-CN',
			onDidChangeLanguage: languageChanged,
			chat: { onDidStartTurn: emitter() },
			ui: { setSignInStatus: async () => { }, onDidOpenSurface: emitter(), setState: async () => { } },
			windows: { broadcast: async () => true, onDidReceiveBroadcast: broadcastReceived },
			agents: {
				register: (tile, agent) => { agents.set(tile, agent); return { dispose() { agents.delete(tile); } }; },
				setModels: async () => { },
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
		window: {
			onDidChangeWindowState: emitter(),
			showInformationMessage: async () => { },
			showWarningMessage: async () => { },
			createStatusBarItem: (id, alignment, priority) => {
				const item = { id, alignment, priority, text: '', tooltip: undefined, command: undefined, visible: false, disposed: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() { this.disposed = true; this.visible = false; } };
				created.push(item);
				return item;
			},
		},
	};

	const ext = await loadExtension();
	const calls = [];
	let usageLeft = 76;
	let nowMs = Date.parse('2026-12-09T06:00:00Z');
	const started = [];
	const storage = mkdtempSync(join(tmpdir(), 'agent-bridge-ubarint-'));
	const context = { subscriptions: [] };
	const settle = () => new Promise(resolve => setTimeout(resolve, 10));

	try {
		ext.activate(context, {
			run: async (_file, args) => {
				calls.push(args.join(' '));
				if (args[0] === '--version') return { code: 0, stdout: '1.5.27\n', stderr: '' };
				if (args[0] === 'models') return { code: 0, stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\n', stderr: '' };
				if (args[0] === '-p' && args[1] === '/usage') {
					return { code: 0, stdout: `Gemini Models\tFive Hour Limit Remaining\t${usageLeft}%\t2026-12-09T11:00:00Z\nGemini Models\tWeekly Limit Remaining\t69%\t2026-12-13T00:00:00Z\n`, stderr: '' };
				}
				return { code: 0, stdout: '', stderr: '' };
			},
			start: (args, cwd) => { const child = fakeChild(); started.push({ args, cwd, child }); return child; },
			env: { PATH: '/bin' },
			platform: 'linux',
			home: '/home/u',
			isFile: f => f === '/home/u/.local/bin/agy',
			now: () => nowMs,
			storageDir: storage,
		});
		await settle();
		const item = created[0];
		assert.equal(item.visible, false, 'hidden while switch is off');

		// Clicking refresh while switch is off runs NOTHING.
		await commands.get(ext.USAGE_REFRESH_COMMAND)();
		assert.deepEqual(calls, []);

		// Turn on Antigravity -> populates 5h 24% · 7d 31%.
		config['antigravity.enabled'] = true;
		configChanged.fire({ affectsConfiguration: name => name === 'agentBridge.antigravity.enabled' });
		await settle();
		assert.equal(item.visible, true);
		assert.equal(item.text, '$(rocket) Gemini 5h 24% · 7d 31%');

		// Click status bar refresh -> runs ONLY `-p /usage`, NOT `--version` or `models`!
		calls.length = 0;
		usageLeft = 65;
		nowMs += 10_000;
		await commands.get(ext.USAGE_REFRESH_COMMAND)();
		assert.deepEqual(calls, ['-p /usage']);
		assert.equal(item.text, '$(rocket) Gemini 5h 35% · 7d 31%');

		// Complete a real turn >= 60s later -> triggers silent background `-p /usage` refresh automatically.
		calls.length = 0;
		usageLeft = 60;
		nowMs += ext.POST_TURN_LIMITS_REFRESH_MS + 5_000;
		const reply = { text() { }, reasoning() { }, tool() { }, session() { }, usage() { }, approve: async () => true };
		const turnPromise = agents.get('antigravity').runTurn(
			{ conversationId: 'conv-1', model: 'gemini-4-neon-high', text: 'hi', attachments: [], folders: ['file:///w/p'] },
			reply,
			{ isCancellationRequested: false, onCancellationRequested: () => ({ dispose() { } }) },
		);
		for (let i = 0; i < 100 && !started.length; i++) await settle();
		started[0].child.say({ event: 'result', result: { conversation_id: 'agy-1', status: 'SUCCESS' } });
		started[0].child.end(0);
		await turnPromise;
		await settle();
		assert.deepEqual(calls, ['-p /usage']);
		assert.equal(item.text, '$(rocket) Gemini 5h 40% · 7d 31%');

		// Cross-window broadcast (`agentBridge.limitsUpdated`) updates this window's quota display immediately without spawning CLI!
		calls.length = 0;
		broadcastReceived.fire({
			fromWindow: 2,
			message: {
				type: 'agentBridge.limitsUpdated',
				tile: 'claudeCode',
				limits: [
					{ name: 'Current session', percent: 15 },
					{ name: 'Current week (all models)', percent: 44 },
				],
				updatedAt: nowMs + 1_000,
			},
		});
		// Claude tile is off here so ignored; broadcasting for connected antigravity updates immediately with 0 CLI calls!
		assert.equal(item.text, '$(rocket) Gemini 5h 40% · 7d 31%');
		broadcastReceived.fire({
			fromWindow: 2,
			message: {
				type: 'agentBridge.limitsUpdated',
				tile: 'antigravity',
				limits: [
					{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 52 },
					{ name: 'Weekly Limit', group: 'Gemini Models', percent: 34 },
				],
				updatedAt: nowMs + 2_000,
			},
		});
		assert.deepEqual(calls, [], 'zero CLI processes spawned on cross-window quota broadcast');
		assert.equal(item.text, '$(rocket) Gemini 5h 52% · 7d 34%');
		assert.equal(typeof commands.get(ext.USAGE_TOGGLE_PANEL_COMMAND), 'function', '/usage & toolbar toggle command registered');
	} finally {
		for (const d of context.subscriptions) d.dispose();
		rmSync(storage, { recursive: true, force: true });
	}
});

test('UsageStatusBar refreshes relative reset countdowns in-memory while active and stops ticking on clear/dispose', async () => {
	const { created } = fakeStatusBarEnv('zh-CN');
	const ubar = await loadUsageBar();
	let nowMs = Date.parse('2026-12-09T10:13:00Z');
	let changeCount = 0;
	const bar = new ubar.UsageStatusBar({
		now: () => nowMs,
		countdownTickMs: 25,
		onDidChange: () => { changeCount++; },
	});
	try {
		bar.update('antigravity', {
			connected: true,
			limits: [{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 12, resets: '2026-12-09T11:00:00Z' }],
			updatedAt: nowMs,
		});
		assert.match(String(created[0].tooltip?.value ?? created[0].tooltip), /47分钟后/);

		// Advance clock by 5 minutes without calling update() -> 25ms in-memory tick refreshes countdown to 42分钟后!
		nowMs += 5 * 60_000;
		await new Promise(resolve => setTimeout(resolve, 65));
		assert.match(String(created[0].tooltip?.value ?? created[0].tooltip), /42分钟后/);

		// Clearing connected tile stops the countdown timer immediately.
		bar.clear('antigravity');
		const countAfterClear = changeCount;
		await new Promise(resolve => setTimeout(resolve, 65));
		assert.equal(changeCount, countAfterClear, 'countdown timer stopped once no connected resets remain');
	} finally {
		bar.dispose();
	}
});

test('UsageStatusBar displays quotas ONLY when an Antigravity CLI (Gemini CLI) model is selected in Breezell model picker', async () => {
	const env = fakeStatusBarEnv('zh-CN');
	const openSurface = emitter();
	const toasts = [];
	env.api.window.showInformationMessage = async msg => { toasts.push(msg); };
	// Simulates real Breezell `_modelOptions` (which lists built-in/custom providers, leaving all `current: false` when a pluginAgent model is selected),
	// as well as explicit `breezell.agent-bridge/antigravity/...` entries.
	let mode = 'codex';
	env.api.breezell.ui = { onDidOpenSurface: openSurface };
	env.api.breezell.models = {
		list: async () => [
			{ provider: 'breezell', model: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', current: mode === 'breezell' },
			{ provider: 'openAICodex', model: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', current: mode === 'codex' },
			...(mode === 'explicitClaude'
				? [{ provider: 'pluginAgent', model: 'breezell.agent-bridge/claudeCode/opus', name: 'Claude Opus', current: true }]
				: []),
			...(mode === 'explicitAgyClaude'
				? [{ provider: 'pluginAgent', model: 'breezell.agent-bridge/antigravity/claude-opus-5-5', name: 'Claude Opus 5.5', current: true }]
				: []),
		],
	};

	const mod = await loadUsageBar();
	assert.deepEqual(mod.parseAgentBridgeModelChoice({ provider: 'pluginAgent', model: 'breezell.agent-bridge/antigravity/gemini-4-carbon' }), { tile: 'antigravity', modelId: 'gemini-4-carbon' });
	assert.equal(mod.parseAgentBridgeModelChoice({ provider: 'openAICodex', model: 'gpt-5.2-codex' }), undefined);
	assert.equal(mod.parseAgentBridgeModelChoice({ provider: 'breezell', model: 'gemini-2.5-pro' }), undefined, 'built-in Breezell Gemini is not Antigravity CLI');

	const bar = new mod.UsageStatusBar({ countdownTickMs: 0, modelPollMs: 0 });
	try {
		const posted = [];
		openSurface.fire({
			surfaceId: mod.USAGE_BAR_SURFACE_ID,
			context: { conversationId: 'conv-1' },
			postMessage: async msg => { posted.push(msg); return true; },
			onDidReceiveMessage: emitter(),
			onDidClose: emitter(),
		});
		bar.update('antigravity', {
			connected: true,
			limits: [
				{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 25, resets: '2026-12-09T11:00:00Z' },
				{ name: 'Weekly Limit', group: 'Gemini Models', percent: 40, resets: '2026-12-13T00:00:00Z' },
				{ name: 'Five Hour Limit', group: 'Claude and GPT models', percent: 10, resets: '2026-12-09T11:00:00Z' },
				{ name: 'Weekly Limit', group: 'Claude and GPT models', percent: 55, resets: '2026-12-13T00:00:00Z' },
			],
		});
		await bar.syncSelectedModel();

		// 1. Non-Gemini-CLI model selected (OpenAI Codex) -> passive status bar & surface hidden!
		assert.equal(env.created[0].visible, false, 'hidden when OpenAI Codex is selected');
		assert.equal(posted.at(-1).payload.active, false);

		// 2. Real Breezell pluginAgent selection (`_modelOptions` has NO `current: true` because Antigravity CLI `Gemini 4 Carbon` is selected!)
		mode = 'realBreezellPluginAgent';
		await bar.syncSelectedModel();
		assert.equal(env.created[0].visible, true, 'recognized as Antigravity CLI when _modelOptions has no built-in current:true');
		assert.equal(env.created[0].text, '$(rocket) Gemini 5h 25% · 7d 40%');
		assert.equal(posted.at(-1).payload.active, false, 'default statusBarOnly keeps above-input surface hidden until pulse button is clicked');

		// 3. Clicking the toolbar pulse button (`togglePanel`) opens the FULL detailed multi-group breakdown card (`forceExpanded: true`) with ZERO toast!
		await bar.togglePanel({ conversationId: 'conv-1' });
		assert.equal(posted.at(-1).payload.active, true, 'pulse button opens detailed card above input');
		assert.equal(posted.at(-1).payload.forceExpanded, true, 'detailed multi-group breakdown is expanded immediately');
		assert.equal(posted.at(-1).payload.tiles[0].groups.length, 2, 'both Gemini and Claude/GPT detail groups included');
		assert.deepEqual(toasts, [], 'never pops up a skimpy 1-line bottom-left toast when chat surface is open');

		// Clicking pulse button again closes the detailed card cleanly back to 0px.
		await bar.togglePanel({ conversationId: 'conv-1' });
		assert.equal(posted.at(-1).payload.active, false);

		// 4. Claude Code tile model selected -> passive status bar hidden!
		mode = 'explicitClaude';
		await bar.syncSelectedModel();
		assert.equal(env.created[0].visible, false, 'hidden when Claude Code is selected');

		// 5. Antigravity CLI › Claude Opus 5.5 selected -> status bar switches to Agy·Claude 5h 10% · 7d 55%!
		mode = 'explicitAgyClaude';
		await bar.syncSelectedModel();
		assert.equal(env.created[0].visible, true);
		assert.equal(env.created[0].text, '$(rocket) Agy·Claude 5h 10% · 7d 55%');
	} finally {
		bar.dispose();
	}
});
