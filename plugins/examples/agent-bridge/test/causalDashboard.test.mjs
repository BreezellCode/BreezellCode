// Unit and integration tests for CausalDashboardHub, buildEntanglementSpaceState, and buildDashboardPayload:
// verifies strict Breezell PLUGIN_UI_DEFINITION_LIMITS compliance, live CausalSession streaming to both
// Box › Entanglement (ui.setState) and chat.messages.top / space:entanglement/graph HTML surfaces,
// zero-footprint 0px collapse on non-Entanglement threads, thread switching, conversation selection,
// deletion cleanup, language switching, and clean disposal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function loadModules() {
	const out = mkdtempSync(join(tmpdir(), 'agent-bridge-dash-'));
	await esbuild.build({
		entryPoints: [
			join(root, 'src/core/causalDashboard.ts'),
			join(root, 'src/core/causalRuntime.ts'),
		],
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outdir: out,
		logLevel: 'silent',
		alias: { vscode: join(root, 'test/vscode-stub.cjs') },
	});
	const dashboard = require(join(out, 'causalDashboard.js'));
	const runtime = require(join(out, 'causalRuntime.js'));
	rmSync(out, { recursive: true, force: true });
	return { dashboard, runtime };
}

const emitter = () => {
	const listeners = [];
	const event = l => {
		listeners.push(l);
		return {
			dispose() {
				const idx = listeners.indexOf(l);
				if (idx >= 0) listeners.splice(idx, 1);
			},
		};
	};
	event.fire = v => [...listeners].forEach(l => l(v));
	event.count = () => listeners.length;
	return event;
};

function fakeSurface(surfaceId, context = {}) {
	const posted = [];
	const receive = emitter();
	const closed = emitter();
	return {
		posted,
		receive,
		closed,
		surface: {
			surfaceId,
			context,
			postMessage: async msg => { posted.push(JSON.parse(JSON.stringify(msg))); return true; },
			onDidReceiveMessage: receive,
			onDidClose: closed,
			screenRect: async () => undefined,
		},
	};
}

function fakeVscodeEnv(language = 'zh-CN') {
	const openSurface = emitter();
	const languageChanged = emitter();
	const spaceCalls = [];
	const api = {
		env: { language: 'en' },
		breezell: {
			language,
			onDidChangeLanguage: languageChanged,
			ui: {
				onDidOpenSurface: openSurface,
				setState: async (spaceId, values) => {
					spaceCalls.push({ spaceId, values: JSON.parse(JSON.stringify(values)) });
				},
			},
		},
	};
	globalThis.__vscode = api;
	return { api, openSurface, languageChanged, spaceCalls };
}

test('buildEntanglementSpaceState returns localized idle state when no Entanglement conversation exists', async () => {
	fakeVscodeEnv('en');
	const { dashboard } = await loadModules();
	for (const [lang, pattern] of [['en', /No active Entanglement/], ['zh-cn', /尚无进行中的纠缠对话/], ['zh-tw', /尚無進行中的糾纏對話/]]) {
		const state = dashboard.buildEntanglementSpaceState([], undefined, lang);
		assert.match(state.headline, pattern, lang);
		assert.deepEqual(state.meters, []);
		assert.deepEqual(state.summary, []);
		assert.deepEqual(state.conversations, []);
	}
});

test('buildEntanglementSpaceState enforces all Breezell PLUGIN_UI_DEFINITION_LIMITS under stress input', async () => {
	fakeVscodeEnv('en');
	const { dashboard, runtime } = await loadModules();
	const session = new runtime.CausalSession('conv-' + 'x'.repeat(90));
	session.beginTurn('Fix crash\u0000\u202e ' + 'a'.repeat(500));
	for (let i = 0; i < 65; i++) {
		session.recordToolResult(`r-${i}`, 'read_file', { path: `/src/file-${i}.ts` }, { text: `ok ${'z'.repeat(250)}` });
	}
	session.recordToolResult('e-1', 'edit_file', { uri: '/src/app.ts' }, { text: 'edited' });
	session.recordToolResult('l-1', 'read_lint_errors', { uri: '/src/app.ts' }, { text: 'No lint errors found.' });
	session.ingestTraceCall({
		phase: 'CONVERGE',
		reason: 'Root cause verified ' + 'r'.repeat(400),
		summary: 'Fixed null guard',
		root_cause: 'Missing guard in parseToken@src/app.ts:42 ' + 'k'.repeat(300),
		hypotheses: [
			'H1: ' + 'h'.repeat(300) + ' | Kill: ' + 'q'.repeat(300),
			'H2: Alternate branch | Kill: Log check',
		],
		fix: 'Added null guard ' + 'f'.repeat(300),
		verify: 'Lint clean ' + 'v'.repeat(300),
		proof: 'diagnostics',
		graph: 'parseToken -> crash [++]; cache -x crash',
		open_questions: ['Q1: Should empty tokens default? | Why: Ambiguous spec'],
	});

	const record = {
		conversationId: 'conv-' + 'x'.repeat(90),
		tile: 'antigravity',
		model: 'gemini-3.1-pro-high',
		active: true,
		updatedAt: 1000,
		causal: session,
	};
	const state = dashboard.buildEntanglementSpaceState([record], record.conversationId, 'en');
	const L = dashboard.SPACE_STATE_LIMITS;

	assert.ok(state.headline.length <= L.textChars);
	assert.ok(state.headline.split('\n').length <= L.textLines);
	assert.ok(!/[\u0000\u202e]/.test(state.headline), 'control/bidi chars stripped');

	assert.ok(state.meters.length >= 2 && state.meters.length <= L.meters);
	for (const m of state.meters) {
		assert.ok(m.label.length <= L.labelChars);
		assert.ok(m.percent >= 0 && m.percent <= 100);
		assert.ok(!m.detail || m.detail.length <= L.meterDetailChars);
	}
	assert.equal(state.meters.find(m => /Confidence/i.test(m.label)).percent, 100, 'HIGH confidence -> 100%');
	assert.equal(state.meters.find(m => /Verification/i.test(m.label)).percent, 100, '1/1 verified -> 100%');

	assert.ok(state.summary.length <= L.rows);
	for (const row of state.summary) {
		assert.ok(row.label.length <= L.labelChars);
		assert.ok(row.value.length <= L.valueChars);
	}

	const CODICON = /^[a-z0-9][a-z0-9-]{0,63}$/;
	for (const key of ['hypotheses', 'evidence', 'clarifications', 'corrections', 'conversations', 'history']) {
		assert.ok(Array.isArray(state[key]), key);
		assert.ok(state[key].length <= L.listItems, `${key} capped at ${L.listItems}`);
		for (const item of state[key]) {
			assert.ok(item.id.length > 0 && item.id.length <= L.itemIdChars, `${key}.id`);
			assert.ok(item.title.length > 0 && item.title.length <= L.itemTitleChars, `${key}.title`);
			assert.ok(!item.detail || item.detail.length <= L.itemDetailChars, `${key}.detail`);
			assert.ok(!item.icon || CODICON.test(item.icon), `${key}.icon: ${item.icon}`);
		}
	}
});

test('CausalDashboardHub sends an unchanged state once: no repeated setState / postMessage while nothing visible changed; refresh and a reloaded surface always redraw', async () => {
	const env = fakeVscodeEnv('en');
	const { dashboard, runtime } = await loadModules();
	let now = 100;
	const hub = new dashboard.CausalDashboardHub({ debounceMs: 0, now: () => now });
	const graph = fakeSurface(dashboard.ENTANGLEMENT_GRAPH_SURFACE_ID, {});
	env.openSurface.fire(graph.surface);
	const causal = new runtime.CausalSession('conv-x');
	hub.upsert('conv-x', { tile: 'antigravity', model: 'm', sessionId: 's', causal, active: true });
	causal.beginTurn('Speed up first token');
	const posts = graph.posted.length;
	const sets = env.spaceCalls.length;
	hub.setUsageEntries(new Map());
	hub.setUsageEntries(new Map());
	assert.equal(graph.posted.length, posts, 'identical payload not posted again');
	assert.equal(env.spaceCalls.length, sets, 'identical space state not set again');
	hub.refresh();
	assert.equal(graph.posted.length, posts + 1, 'explicit refresh redraws');
	graph.receive.fire({ type: 'ready' });
	assert.equal(graph.posted.length, posts + 2, 'a reloaded surface is always sent its state');
	hub.dispose();
});

test('CausalDashboardHub streams live CausalSession changes to Box Space, chat.messages.top bar, and space:entanglement/graph', async () => {
	const env = fakeVscodeEnv('zh-CN');
	const { dashboard, runtime } = await loadModules();
	let now = 100;
	const hub = new dashboard.CausalDashboardHub({ debounceMs: 0, now: () => ++now });

	// Open both surfaces: a chat.messages.top bar viewing a normal thread 'conv-normal', and the Box Graph page.
	const bar = fakeSurface(dashboard.ENTANGLEMENT_BAR_SURFACE_ID, { conversationId: 'conv-normal' });
	const graph = fakeSurface(dashboard.ENTANGLEMENT_GRAPH_SURFACE_ID, {});
	const unrelated = fakeSurface('someOtherSurface', {});
	env.openSurface.fire(bar.surface);
	env.openSurface.fire(graph.surface);
	env.openSurface.fire(unrelated.surface);

	assert.equal(unrelated.posted.length, 0, 'unrelated surfaces are ignored');
	assert.equal(bar.posted.at(-1).payload.active, false, 'normal chat keeps bar collapsed at 0px');
	assert.equal(graph.posted.at(-1).payload.active, false, 'empty space before first Entanglement session');

	// Start an Entanglement session on 'conv-entangled'
	const causal = new runtime.CausalSession('conv-entangled');
	hub.upsert('conv-entangled', { tile: 'antigravity', model: 'gemini-3.1-pro-high', sessionId: 'agy-1', causal, active: true });
	causal.beginTurn('Fix OAuth callback timeout');

	// Bar is still on 'conv-normal' -> remains inactive (0px)
	assert.equal(bar.posted.at(-1).payload.active, false, 'bar stays hidden while viewing another conversation');
	// Box Space & Graph page immediately received live state!
	assert.equal(env.spaceCalls.at(-1).spaceId, 'entanglement');
	assert.match(env.spaceCalls.at(-1).values.headline, /Antigravity CLI/);
	assert.equal(graph.posted.at(-1).payload.active, true);
	assert.equal(graph.posted.at(-1).payload.current.phase, 'OBSERVE');

	// User switches chat view to 'conv-entangled' -> bar receives context change and activates immediately!
	bar.receive.fire({ type: 'surface.context', conversationId: 'conv-entangled' });
	assert.equal(bar.posted.at(-1).payload.active, true);
	assert.equal(bar.posted.at(-1).payload.current.target, 'Fix OAuth callback timeout');

	// Live tool observation + causal trace update stream straight into BOTH Space and Bar without polling!
	const spaceCountBefore = env.spaceCalls.length;
	causal.recordToolResult('t1', 'read_file', { path: '/src/oauth.ts' }, { text: 'timeout = 500' });
	causal.recordToolResult('t2', 'edit_file', { uri: '/src/oauth.ts' }, { text: 'updated timeout' });
	causal.recordToolResult('t3', 'read_lint_errors', { uri: '/src/oauth.ts' }, { text: 'No lint errors found.' });
	causal.ingestTraceCall({
		phase: 'CONVERGE',
		reason: 'Increased OAuth callback timeout and lint passed',
		summary: '修复 OAuth 超时',
		root_cause: 'Hardcoded 500ms timeout@src/oauth.ts:18',
		hypotheses: ['H1: Callback timeout too low | Kill: Slow endpoint times out'],
		fix: 'Raised timeout to 15000ms',
		verify: 'read_lint_errors clean',
		proof: 'diagnostics',
		graph: '500ms timeout -> callback abort [++]',
	});
	causal.finalizeTurn();

	assert.ok(env.spaceCalls.length > spaceCountBefore, 'Space updated live on CausalSession events');
	const barView = bar.posted.at(-1).payload.current;
	assert.equal(barView.phase, 'CONVERGE');
	assert.equal(barView.confidence.level, 'HIGH');
	assert.equal(barView.completion.status, 'resolved');
	assert.equal(barView.causalGraphEdges.length, 1);
	assert.equal(barView.causalGraphEdges[0].from, '500ms timeout');
	assert.equal(barView.causalGraphEdges[0].weight, '++');

	// Second Entanglement conversation on Claude Code; user switches between conversations via Space select command
	const causal2 = new runtime.CausalSession('conv-claude');
	hub.upsert('conv-claude', { tile: 'claudeCode', model: 'opus', sessionId: 'cc-2', causal: causal2, active: true });
	causal2.beginTurn('Debug memory leak');
	assert.equal(graph.posted.at(-1).payload.selectedConversationId, 'conv-claude');
	assert.equal(graph.posted.at(-1).payload.conversations.length, 2);

	// Select first conversation via `{ item }` (as Box Space list click passes)
	hub.select({ item: 'conv-entangled' });
	assert.equal(graph.posted.at(-1).payload.selectedConversationId, 'conv-entangled');

	// Select second conversation via Graph frame message
	graph.receive.fire({ type: 'selectConversation', conversationId: 'conv-claude' });
	assert.equal(graph.posted.at(-1).payload.selectedConversationId, 'conv-claude');

	// Switching 'conv-entangled' back to Agent mode collapses its top bar to 0px!
	hub.setActive('conv-entangled', false);
	assert.equal(bar.posted.at(-1).payload.active, false, 'leaving Entanglement hides top bar for that thread');

	// Language change re-pushes localized state
	env.api.breezell.language = 'en';
	env.languageChanged.fire('en');
	assert.equal(graph.posted.at(-1).payload.language, 'en');
	assert.match(env.spaceCalls.at(-1).values.summary[0].label, /Agent/);

	// Deleting a conversation removes it from the dashboard
	hub.removeBySessions('claudeCode', ['cc-2']);
	assert.equal(graph.posted.at(-1).payload.conversations.length, 1);

	// Closing surfaces & disposing hub cleans up every listener
	bar.closed.fire();
	assert.equal(bar.receive.count(), 0);
	hub.dispose();
	assert.equal(env.openSurface.count(), 0);
	assert.equal(env.languageChanged.count(), 0);
	assert.equal(graph.receive.count(), 0);
});

test('dashboard avoids generic continuation target ("继续") and syncs live Entanglement sessions across windows via storageDir', async () => {
	const env = fakeVscodeEnv('zh-CN');
	const { dashboard, runtime } = await loadModules();
	const sharedDir = mkdtempSync(join(tmpdir(), 'agent-bridge-dash-sync-'));
	let clock = 10_000;

	const hubWindowB = new dashboard.CausalDashboardHub({ debounceMs: 0, storageDir: sharedDir, now: () => ++clock });
	const hubWindowA = new dashboard.CausalDashboardHub({ debounceMs: 0, storageDir: sharedDir, now: () => ++clock });
	try {
		// 1. Generic continuation without history must NOT show "继续" as the target.
		const causalGeneric = new runtime.CausalSession('conv-cont');
		hubWindowB.upsert('conv-cont', { tile: 'antigravity', model: 'gemini', sessionId: 'agy-cont', causal: causalGeneric, active: true });
		causalGeneric.beginTurn('继续');
		const genericPayload = dashboard.buildDashboardPayload(
			'bar',
			'conv-cont',
			[{ conversationId: 'conv-cont', tile: 'antigravity', active: true, updatedAt: clock, causal: causalGeneric }],
			'conv-cont',
			'zh-cn',
		);
		assert.equal(genericPayload.current.target, '');
		const genericSpace = dashboard.buildEntanglementSpaceState(
			[{ conversationId: 'conv-cont', tile: 'antigravity', active: true, updatedAt: clock, causal: causalGeneric }],
			'conv-cont',
			'zh-cn',
		);
		assert.equal(genericSpace.summary.find(r => r.label === '调查目标')?.value, '等待确立调查目标…');

		// 2. Window B (e.g. background BreezellCode window) runs an Entanglement turn with a Blender MCP call.
		const causalBg = new runtime.CausalSession('conv-bg');
		hubWindowB.upsert('conv-bg', { tile: 'antigravity', model: 'gemini-3.1-pro', sessionId: 'agy-bg', causal: causalBg, active: true });
		causalBg.beginTurn('继续', [{ role: 'user', text: '排查模型脸部变形与面板缺失' }]);
		causalBg.recordToolResult('call-1', 'blender__blender_execute_blender_code', { code: 'inspect()' }, { text: 'mesh_ok verts=1024' });

		// Window A (Agents view / Box Space) opens entanglementBar for conv-bg -> syncs directly from shared storageDir!
		const barA = fakeSurface(dashboard.ENTANGLEMENT_BAR_SURFACE_ID, { conversationId: 'conv-bg' });
		env.openSurface.fire(barA.surface);
		const lastBarMsg = barA.posted.at(-1).payload;
		assert.equal(lastBarMsg.active, true, 'Window A immediately displays Window B Entanglement session');
		assert.equal(lastBarMsg.current.target, '排查模型脸部变形与面板缺失');
		assert.equal(lastBarMsg.current.evidenceLog.length, 1);
		assert.equal(lastBarMsg.current.evidenceLog[0].sourceTool, 'blender/execute_blender_code');

		// Window A refresh pushes the cross-window conversation into Box Space state as well.
		hubWindowA.refresh();
		assert.ok(env.spaceCalls.at(-1).values.conversations.some(c => c.id === 'conv-bg'));

		// 2b. Cold-start window hub hydrates Box Space immediately in constructor from existing shared storageDir!
		const callsBeforeCold = env.spaceCalls.length;
		const hubCold = new dashboard.CausalDashboardHub({ debounceMs: 0, storageDir: sharedDir, now: () => ++clock });
		try {
			assert.ok(env.spaceCalls.length > callsBeforeCold, 'cold-start hub hydrates Box Space immediately on construction');
			assert.ok(env.spaceCalls.at(-1).values.conversations.some(c => c.id === 'conv-bg'));
		} finally {
			hubCold.dispose();
		}

		// 3. Window B deactivates conv-bg -> Window A collapses its bar to 0px on refresh.
		hubWindowB.setActive('conv-bg', false);
		hubWindowA.refresh();
		assert.equal(barA.posted.at(-1).payload.active, false);

		// 4. Window B deletes conv-bg -> Window A updating another local record does NOT resurrect conv-bg.
		hubWindowB.removeBySessions('antigravity', ['agy-bg']);
		const causalLocalA = new runtime.CausalSession('conv-a');
		hubWindowA.upsert('conv-a', { tile: 'claudeCode', sessionId: 'cc-a', causal: causalLocalA, active: true });
		hubWindowB.refresh();
		assert.ok(!env.spaceCalls.at(-1).values.conversations.some(c => c.id === 'conv-bg'), 'deleted conversation stays deleted across windows');
		assert.ok(env.spaceCalls.at(-1).values.conversations.some(c => c.id === 'conv-a'));
	} finally {
		hubWindowA.dispose();
		hubWindowB.dispose();
		rmSync(sharedDir, { recursive: true, force: true });
	}
});

test('CausalDashboardHub: cross-window toggleEntanglement pins background-project conversations and syncs bar/state across windows', async () => {
	const env = fakeVscodeEnv('zh-CN');
	const { dashboard, runtime } = await loadModules();
	const sharedDir = mkdtempSync(join(tmpdir(), 'agent-bridge-dash-pin-'));
	let clock = 50_000;

	const hubWindow1 = new dashboard.CausalDashboardHub({ debounceMs: 0, storageDir: sharedDir, now: () => ++clock });
	const hubWindow2 = new dashboard.CausalDashboardHub({ debounceMs: 0, storageDir: sharedDir, now: () => ++clock });
	try {
		// Window 1 (Agents view) opens entanglementBar on Window 2's background project conversation (currently inactive).
		const bar1 = fakeSurface(dashboard.ENTANGLEMENT_BAR_SURFACE_ID, { conversationId: 'conv-blender-bg' });
		env.openSurface.fire(bar1.surface);
		assert.equal(bar1.posted.at(-1).payload.active, false, 'bar starts hidden before pinning');

		// User clicks toolbar toggle in Window 1 with { slot: 'chat.input.toolbar', conversationId: 'conv-blender-bg' }.
		const enabled = hubWindow1.toggleEntanglement({ conversationId: 'conv-blender-bg' }, { silent: true });
		assert.equal(enabled, true);
		assert.equal(bar1.posted.at(-1).payload.active, true, 'top bar immediately appears after pinning ON');

		// Window 2 (headless background project) reads the pin synchronously before starting its turn.
		const pinInWin2 = hubWindow2.getEntanglementPin('conv-blender-bg');
		assert.equal(pinInWin2?.enabled, true, 'Window 2 sees pin synchronously from shared storage');

		// Window 2 runs the Entanglement turn and upserts real Antigravity CLI causal state.
		const causalBg = new runtime.CausalSession('conv-blender-bg');
		hubWindow2.upsert('conv-blender-bg', { tile: 'antigravity', model: 'gemini-4', sessionId: 'agy-bg', causal: causalBg, active: true });
		causalBg.beginTurn('修复建模方式纠偏');
		hubWindow1.refresh();
		assert.equal(bar1.posted.at(-1).payload.active, true);
		assert.equal(bar1.posted.at(-1).payload.current.tile, 'antigravity');
		assert.equal(bar1.posted.at(-1).payload.current.target, '修复建模方式纠偏');

		// User clicks toolbar toggle again in Window 1 (without passing arg -> falls back to lastBarConversationId) -> toggles OFF.
		const disabled = hubWindow1.toggleEntanglement(undefined, { silent: true });
		assert.equal(disabled, false);
		assert.equal(bar1.posted.at(-1).payload.active, false, 'top bar collapses immediately on toggle OFF');
		assert.equal(hubWindow2.getEntanglementPin('conv-blender-bg')?.enabled, false, 'Window 2 sees OFF pin');

		// Clear pin removes it from disk without resurrecting on subsequent writes.
		hubWindow2.clearEntanglementPin('conv-blender-bg');
		assert.equal(hubWindow1.getEntanglementPin('conv-blender-bg'), undefined);
	} finally {
		hubWindow1.dispose();
		hubWindow2.dispose();
		rmSync(sharedDir, { recursive: true, force: true });
	}
});

test('CausalDashboardHub syncs live 5h/7d usage quotas into Box › Entanglement quota page and top-bar quotaSummary within UI limits', async () => {
	const env = fakeVscodeEnv('zh-CN');
	const { dashboard, runtime } = await loadModules();
	const hub = new dashboard.CausalDashboardHub({ debounceMs: 0, now: () => Date.parse('2026-12-09T06:36:00Z') });

	const bar = fakeSurface(dashboard.ENTANGLEMENT_BAR_SURFACE_ID, { conversationId: 'conv-q1' });
	env.openSurface.fire(bar.surface);

	const causal = new runtime.CausalSession('conv-q1');
	hub.upsert('conv-q1', { tile: 'antigravity', model: 'gemini-4', sessionId: 'agy-q1', causal, active: true });
	causal.beginTurn('优化渲染管线');
	assert.equal(hub.isEntangledConversation('conv-q1'), true);
	assert.equal(hub.isEntangledConversation('conv-other'), false);

	hub.setUsageEntries(new Map([
		['antigravity', {
			connected: true,
			updatedAt: Date.parse('2026-12-09T06:36:00Z'),
			limits: [
				{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 22, resets: '2026-12-09T07:23:04Z' },
				{ name: 'Weekly Limit', group: 'Gemini Models', percent: 35, resets: '2026-12-13T00:40:44Z' },
				{ name: 'Weekly Limit', group: 'Claude and GPT models', percent: 60, resets: '2026-12-12T09:56:18Z' },
			],
		}],
		['claudeCode', {
			connected: true,
			updatedAt: Date.parse('2026-12-09T06:36:00Z'),
			limits: [
				{ name: 'Current session', percent: 14 },
				{ name: 'Current week (all models)', percent: 48 },
			],
		}],
	]));

	// 1) Top bar surface receives Gemini-CLI-only quotaSummary & structured quotaWidget (never mixing unrelated Claude Code tile)
	const barPayload = bar.posted.at(-1).payload;
	assert.equal(barPayload.active, true);
	assert.equal(barPayload.quotaSummary.text, 'Gemini 5h 22% · 7d 35%');
	assert.ok(barPayload.quotaWidget, 'structured quotaWidget populated for redesigned top-bar capsule & drawer');
	assert.equal(barPayload.quotaWidget.primary.length, 2);
	assert.deepEqual(barPayload.quotaWidget.primary.map(m => [m.tag, m.percent]), [['5h', 22], ['7d', 35]]);
	assert.equal(barPayload.quotaWidget.groups.length, 2);

	// 1b) Switching model picker to a Claude model inside Antigravity CLI switches top-bar primary meter to Claude & GPT pool;
	// switching picker to a non-Gemini-CLI provider (e.g. OpenAI Codex) hides top-bar quota completely!
	hub.setUsageEntries(hub.usageEntries ?? new Map([
		['antigravity', {
			connected: true,
			updatedAt: Date.parse('2026-12-09T06:36:00Z'),
			limits: [
				{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 22, resets: '2026-12-09T07:23:04Z' },
				{ name: 'Weekly Limit', group: 'Gemini Models', percent: 35, resets: '2026-12-13T00:40:44Z' },
				{ name: 'Weekly Limit', group: 'Claude and GPT models', percent: 60, resets: '2026-12-12T09:56:18Z' },
			],
		}],
	]), { knownFromPicker: true, tile: 'antigravity', modelId: 'claude-opus-5-5' });
	assert.equal(bar.posted.at(-1).payload.quotaWidget.shortName, 'Agy·Claude');
	assert.equal(bar.posted.at(-1).payload.quotaWidget.primary[0].percent, 60);

	hub.setUsageEntries(new Map([
		['antigravity', {
			connected: true,
			limits: [{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 22 }],
		}],
	]), { knownFromPicker: true });
	assert.equal(bar.posted.at(-1).payload.quotaWidget, undefined, 'hidden when non-Gemini-CLI provider is selected in picker');
	assert.equal(bar.posted.at(-1).payload.quotaSummary, undefined);

	// 1c) Clicking Refresh inside the top-bar Quota tab triggers `onRefreshUsage` callback
	let refreshed = 0;
	hub.setOnRefreshUsage(() => { refreshed++; });
	bar.receive.fire({ type: 'refreshUsage' });
	assert.equal(refreshed, 1);

	// Restore connected entries for Space Quota & Status page assertion
	hub.setUsageEntries(new Map([
		['antigravity', {
			connected: true,
			updatedAt: Date.parse('2026-12-09T06:36:00Z'),
			limits: [
				{ name: 'Five Hour Limit', group: 'Gemini Models', percent: 22, resets: '2026-12-09T07:23:04Z' },
				{ name: 'Weekly Limit', group: 'Gemini Models', percent: 35, resets: '2026-12-13T00:40:44Z' },
				{ name: 'Weekly Limit', group: 'Claude and GPT models', percent: 60, resets: '2026-12-12T09:56:18Z' },
			],
		}],
		['claudeCode', {
			connected: true,
			updatedAt: Date.parse('2026-12-09T06:36:00Z'),
			limits: [
				{ name: 'Current session', percent: 14 },
				{ name: 'Current week (all models)', percent: 48 },
			],
		}],
	]), { knownFromPicker: true, tile: 'antigravity', modelId: 'gemini-4-carbon' });

	// 2) Box › Entanglement Space receives `quotaHeadline`, `quotaMeters`, and `quotaRows` strictly within SPACE_STATE_LIMITS
	const space = env.spaceCalls.at(-1).values;
	const L = dashboard.SPACE_STATE_LIMITS;
	assert.ok(space.quotaHeadline.length > 0 && space.quotaHeadline.length <= L.textChars);
	assert.equal(space.quotaMeters.length, 5);
	assert.ok(space.quotaMeters.length <= L.meters);
	for (const m of space.quotaMeters) {
		assert.ok(m.label.length <= L.labelChars);
		assert.ok(m.percent >= 0 && m.percent <= 100);
		assert.ok(!m.detail || m.detail.length <= L.meterDetailChars);
	}
	assert.ok(space.quotaRows.length >= 4 && space.quotaRows.length <= L.rows);
	for (const r of space.quotaRows) {
		assert.ok(r.label.length <= L.labelChars);
		assert.ok(r.value.length <= L.valueChars);
	}

	hub.dispose();
});
