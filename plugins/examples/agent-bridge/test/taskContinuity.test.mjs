// Comprehensive unit and end-to-end integration tests for Smart Mid-Task Interjection & Task Stack Continuity:
// - 5-way semantic classification (aside_check, amend_constraint, resume_only, abort_or_pivot, mid_flight_steer) in Chinese & English
// - ConversationTaskTracker state transitions, interrupted in-flight step capture, overlapping-turn turnSeq race safety,
//   update_steps / TodoWrite pending-steps awareness, ask_question guard suppression, and <= 1 bounded Stop recovery
// - CausalSession primary target protection against interjection pollution + OBSERVE active-episode preservation
// - End-to-end Antigravity CLI (Stop hook auto-resume in standard Agent mode) & Claude Code (in-stream result stdin auto-resume)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeChild } from './fake-child.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const out = mkdtempSync(join(tmpdir(), 'agent-bridge-continuity-'));
await esbuild.build({
	entryPoints: [
		join(root, 'src/core/taskContinuity.ts'),
		join(root, 'src/core/causalRuntime.ts'),
		join(root, 'src/agents/antigravity/index.ts'),
		join(root, 'src/agents/claudeCode/index.ts'),
	],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	outdir: out,
	logLevel: 'silent',
	alias: { vscode: join(root, 'test/vscode-stub.cjs') },
});
const continuity = require(join(out, 'core/taskContinuity.js'));
const causalMod = require(join(out, 'core/causalRuntime.js'));
const agy = require(join(out, 'agents/antigravity/index.js'));
const claude = require(join(out, 'agents/claudeCode/index.js'));
rmSync(out, { recursive: true, force: true });

const tick = () => new Promise(r => setImmediate(r));
const cancelToken = () => {
	const listeners = [];
	return {
		isCancellationRequested: false,
		onCancellationRequested: l => {
			listeners.push(l);
			return { dispose() { } };
		},
		cancel() {
			this.isCancellationRequested = true;
			for (const l of [...listeners]) l();
		},
	};
};

test('classifyMidTaskMessage distinguishes aside_check, amend_constraint, resume_only, abort_or_pivot, and mid_flight_steer in ZH & EN', () => {
	const active = { hasInterruptedPrimary: true, hasUnfinishedCausalEpisode: false };
	const idle = { hasInterruptedPrimary: false, hasUnfinishedCausalEpisode: false };

	// When no interrupted/active task exists, everything returns 'none'.
	assert.equal(continuity.classifyMidTaskMessage('检查一下语法', idle), 'none');
	assert.equal(continuity.classifyMidTaskMessage('顺便加上暗色主题', idle), 'none');

	// 1. Aside checks & progress queries (ZH + EN)
	for (const msg of [
		'检查一下语法',
		'先看下有没有类型报错',
		'跑一下 tsc 和 lint',
		'现在写到哪了？',
		'有没有语法问题吗',
		'check the syntax',
		'quickly run typecheck and lint',
		'any syntax errors?',
		"what's the progress?",
	]) {
		assert.equal(continuity.classifyMidTaskMessage(msg, active), 'aside_check', msg);
	}
	// Broad build directives that happen to mention testing at the end must NOT be misclassified as aside_check.
	assert.notEqual(
		continuity.classifyMidTaskMessage('帮我写一个完整的电商后台管理系统并跑一下单元测试和类型检查', active),
		'aside_check',
	);

	// 2. Incremental constraints / local refinements (ZH + EN)
	for (const msg of [
		'顺便支持暗色模式切换',
		'另外把导航栏改成吸顶毛玻璃样式',
		'记得加上响应式移动端适配',
		'把按钮圆角改成 8px',
		'also add dark mode support',
		'make sure the hero section is responsive',
		'by the way use CSS variables for colors',
	]) {
		assert.equal(continuity.classifyMidTaskMessage(msg, active), 'amend_constraint', msg);
	}

	// 3. Pure resume cues
	for (const msg of ['继续', '接着写', 'continue', 'go on']) {
		assert.equal(continuity.classifyMidTaskMessage(msg, active), 'resume_only', msg);
	}

	// 4. Explicit abort / hard pivot
	for (const msg of [
		'停，别写门户页面了，改做登录接口',
		'算了，不用做了',
		'取消当前任务',
		'不要继续刚才的了，换成写单元测试',
		'stop that, switch tasks to the auth API',
		'never mind, drop the current task',
		'cancel current task',
	]) {
		assert.equal(continuity.classifyMidTaskMessage(msg, active), 'abort_or_pivot', msg);
	}

	// 5. Ambiguous mid-flight message on an interrupted turn -> mid_flight_steer (never silently drops primary context)
	assert.equal(continuity.classifyMidTaskMessage('英雄区文案用“智联未来，一键启航”', active), 'mid_flight_steer');
});

test('ConversationTaskTracker: overlapping-turn turnSeq race safety, interrupted step capture, persistence, and bounded Stop guard', () => {
	let clock = 1_000;
	const tracker = new continuity.ConversationTaskTracker(undefined, { now: () => (clock += 100) });

	// Turn 1 starts primary task: "帮我写一个门户页面"
	const ctx1 = tracker.beginTurn('帮我写一个门户页面');
	const seq1 = tracker.currentTurnSeq;
	assert.equal(ctx1.kind, 'none');
	assert.equal(tracker.currentPrimaryTask?.goal, '帮我写一个门户页面');
	assert.equal(tracker.currentPrimaryTask?.status, 'running');

	// Turn 1 completes one file and starts writing a second file when the user interrupts with a new message!
	tracker.recordToolStart('t1', 'write_to_file', { uri: 'file:///w/src/PortalHero.tsx' });
	tracker.recordToolResult('t1', 'write_to_file', { uri: 'file:///w/src/PortalHero.tsx' }, { text: 'created' });
	tracker.recordToolStart('t2', 'write_to_file', { uri: 'file:///w/src/PortalFeatures.tsx' });
	tracker.noteHandOver('message');

	// Simulate real-world async race: Turn 2 (`beginTurn("检查一下语法")`) fires BEFORE Turn 1's process close `finally` calls `endTurn(..., seq1)`!
	const ctx2 = tracker.beginTurn('检查一下语法');
	const seq2 = tracker.currentTurnSeq;
	assert.notEqual(seq2, seq1);
	assert.equal(ctx2.kind, 'aside_check');
	assert.equal(ctx2.preservePrimaryTarget, true);
	assert.equal(ctx2.armStopGuard, true);
	assert.match(ctx2.promptBlock, /<breezell-task-continuity>/);
	assert.match(ctx2.promptBlock, /帮我写一个门户页面/);
	assert.match(ctx2.promptBlock, /PortalHero\.tsx/);
	assert.match(ctx2.promptBlock, /PortalFeatures\.tsx/, 'captures the exact in-flight tool step that was cut off');
	assert.match(ctx2.promptBlock, /interim report/);
	assert.match(ctx2.promptBlock, /DO NOT STOP after the interim report/);

	// Now Turn 1's late `finally` runs `endTurn({ cancelled: true }, seq1)` -> must be ignored without clobbering Turn 2!
	tracker.recordToolStart('t3', 'read_lint_errors', { uri: 'file:///w/src/PortalHero.tsx' });
	tracker.endTurn({ cancelled: true }, seq1);
	assert.equal(tracker.currentPrimaryTask?.status, 'running', 'stale Turn 1 endTurn did not clobber Turn 2');

	// Turn 2 finishes `read_lint_errors` ONLY and tries to stop prematurely -> Stop guard fires once!
	tracker.recordToolResult('t3', 'read_lint_errors', { uri: 'file:///w/src/PortalHero.tsx' }, { text: 'No lint errors' });
	const guard1 = tracker.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(guard1.decision, 'continue');
	assert.match(guard1.reason, /检查一下语法/);
	assert.match(guard1.reason, /帮我写一个门户页面/);
	assert.match(guard1.reason, /PortalHero\.tsx/);

	// Bounded strictly to <= 1 recovery per turn even if model still stops without editing!
	const guard2 = tracker.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.deepEqual(guard2, {});

	// Non-NO_TOOL_CALL termination reasons never fire Stop guard
	assert.deepEqual(tracker.evaluateStopGuard({ terminationReason: 'MAX_TOKENS' }), {});

	// Turn 2 now resumes writing files and ends cleanly -> primary task transitions to 'completed'
	tracker.recordToolResult('t4', 'write_to_file', { uri: 'file:///w/src/PortalFeatures.tsx' }, { text: 'created' });
	tracker.endTurn({ cancelled: false }, seq2);
	assert.equal(tracker.currentPrimaryTask?.status, 'completed');

	// Memento persistence round-trip
	const saved = tracker.exportState();
	const restored = new continuity.ConversationTaskTracker(saved);
	assert.equal(restored.currentPrimaryTask?.goal, '帮我写一个门户页面');
	assert.equal(restored.currentPrimaryTask?.modifiedFiles.length, 2);

	// Since task is now completed (and has no pending steps), a subsequent "检查一下语法" is NOT treated as a mid-task interjection!
	const ctxAfterDone = restored.beginTurn('检查一下语法');
	assert.equal(ctxAfterDone.kind, 'none');
	assert.equal(ctxAfterDone.armStopGuard, false);
});

test('ConversationTaskTracker: update_steps & TodoWrite pending-steps continuity, ask_question guard suppression, and abort_or_pivot replacement', () => {
	const tracker = new continuity.ConversationTaskTracker();

	// 1. Multi-step plan pauses with pending steps even without CancellationToken firing
	tracker.beginTurn('搭建企业门户首页');
	tracker.recordToolResult('p1', 'TodoWrite', {
		todos: [
			{ content: '编写顶栏导航', status: 'completed' },
			{ content: '编写核心卖点卡片区', status: 'in_progress' },
			{ content: '编写页脚与联系表单', status: 'pending' },
		],
	}, { text: 'ok' });
	tracker.endTurn({ cancelled: false });
	assert.equal(tracker.currentPrimaryTask?.pendingSteps?.length, 2);

	// User inserts "检查一下语法" while 2 planned steps remain pending -> continuity engages and lists remaining steps!
	const checkCtx = tracker.beginTurn('检查一下语法');
	assert.equal(checkCtx.kind, 'aside_check');
	assert.equal(checkCtx.armStopGuard, true);
	assert.match(checkCtx.promptBlock, /Remaining planned steps \(2\): 编写核心卖点卡片区 \(in progress\) ; 编写页脚与联系表单/);

	// If the model marks all steps completed via update_steps/TodoWrite during the turn, Stop guard does NOT nudge!
	tracker.recordToolResult('p2', 'update_steps', {
		Steps: JSON.stringify([
			{ title: '编写顶栏导航', status: 'done' },
			{ title: '编写核心卖点卡片区', status: 'done' },
			{ title: '编写页脚与联系表单', status: 'completed' },
		]),
	}, { text: 'ok' });
	assert.deepEqual(tracker.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' }), {});
	tracker.endTurn({ cancelled: false });

	// 2. Blocking ask_question suppresses Stop guard so the model can wait for user answers
	tracker.beginTurn('重构权限模块');
	tracker.endTurn({ cancelled: true });
	const askCtx = tracker.beginTurn('顺便加上 RBAC 角色缓存');
	assert.equal(askCtx.kind, 'amend_constraint');
	assert.equal(askCtx.armStopGuard, true);
	tracker.recordToolResult('q1', 'mcp_breezell_ask_question', { questions: [{ id: 'Q1', question: 'TTL?' }] }, { text: 'answered' });
	assert.deepEqual(tracker.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' }), {}, 'ask_question suppresses premature-stop nudge');

	// 3. Explicit abort_or_pivot pops old task and adopts substantive new goal
	const pivotCtx = tracker.beginTurn('停，别做权限模块了，改做导出 PDF 报表功能');
	assert.equal(pivotCtx.kind, 'abort_or_pivot');
	assert.equal(pivotCtx.promptBlock, '');
	assert.equal(tracker.currentPrimaryTask?.goal, '改做导出 PDF 报表功能');
});

test('CausalSession preserves primary investigation target across aside_check / amend_constraint and does not wipe active episode on subsequent OBSERVE', () => {
	const session = new causalMod.CausalSession('conv-portal');

	// Turn 1: primary task in Entanglement mode
	session.beginTurn('帮我写一个门户页面');
	session.recordToolResult('e1', 'write_to_file', { uri: '/w/src/Portal.tsx' }, { text: 'created' });
	session.ingestTraceCall({
		phase: 'INTERVENE',
		target: '帮我写一个门户页面',
		symptom: '构建响应式企业门户首页（Hero + 特性区 + 页脚）',
		proof: 'diagnostics',
		root_cause: 'Portal scaffolding@src/Portal.tsx:1',
		reason: '已完成 Hero 首屏组件，准备继续编写特性区与页脚',
		summary: '完成首屏组件',
	});
	session.finalizeTurn();
	assert.equal(session.snapshot?.target, '帮我写一个门户页面');
	const epIdTurn1 = session.currentRuntime.activeEpisode?.id;
	assert.ok(epIdTurn1);

	// Turn 2: user interrupts mid-task with "检查一下语法" (`preservePrimaryTarget: true`)
	session.beginTurn('检查一下语法', undefined, {
		kind: 'aside_check',
		primaryGoal: '帮我写一个门户页面',
		text: '检查一下语法',
		preservePrimaryTarget: true,
	});

	// Prompt state block keeps primary target and surfaces Active task stack!
	const stateBlock = session.formatStateForPrompt();
	assert.match(stateBlock, /Target: 帮我写一个门户页面/);
	assert.match(stateBlock, /Active task stack: primary="帮我写一个门户页面" \| interjection\(aside_check\)="检查一下语法"/);

	// Model runs lint check and emits an OBSERVE trace WITHOUT re-sending `root_cause` or `target`:
	// active episode, target, rootCause, and prior evidence MUST be preserved (never reset to "检查一下语法")!
	session.recordToolResult('l1', 'read_lint_errors', { uri: '/w/src/Portal.tsx' }, { text: 'No lint errors found.' });
	session.ingestTraceCall({
		phase: 'OBSERVE',
		reason: 'Portal.tsx 语法与类型检查零错误，继续完成剩余特性区与页脚组件',
		summary: '语法零错误',
	});
	assert.equal(session.currentRuntime.activeEpisode?.id, epIdTurn1, 'active episode was NOT wiped by turn-2 OBSERVE');
	assert.equal(session.snapshot?.target, '帮我写一个门户页面', 'target remained unpolluted by interjection');
	assert.equal(session.snapshot?.rootCause, 'Portal scaffolding@src/Portal.tsx:1');
	assert.deepEqual(session.snapshot?.completion.modifiedArtifacts, ['/w/src/Portal.tsx'], 'Turn 1 modified artifact retained');
	assert.equal(session.snapshot?.evidenceLog.length, 1, 'Turn 2 lint check evidence recorded on same episode');
});

test('Antigravity CLI end-to-end: Stop hook auto-resumes unfinished primary task in standard Agent mode when model tries to stop right after "检查一下语法"', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agy-cont-'));
	const tracker = new continuity.ConversationTaskTracker();
	const mcpTools = [
		{ name: 'write_to_file', description: 'Write file', inputSchema: { type: 'object', properties: { uri: { type: 'string' }, content: { type: 'string' } } } },
		{ name: 'read_lint_errors', description: 'Read lints', inputSchema: { type: 'object', properties: { uri: { type: 'string' } } } },
	];

	let serverRpc;
	const agyRun = {
		folders: {
			tools: { local: join(dir, 'tools'), agent: join(dir, 'tools') },
			attachments: { local: join(dir, 'att'), agent: join(dir, 'att') },
		},
		serve: async answer => {
			serverRpc = answer;
			return {
				entry: { serverUrl: 'http://127.0.0.1:45123/mcp', headers: { Authorization: 'Bearer k' } },
				endpoint: { host: '127.0.0.1', port: 45123, path: '/mcp', key: 'k' },
				dispose() { },
			};
		},
		hook: { command: () => 'node hook.js' },
	};
	const waitReady = async child => {
		for (let i = 0; i < 80 && !child.sent.length; i++) {
			await new Promise(r => setTimeout(r, 5));
		}
	};

	try {
		// Turn 1: "帮我写一个门户页面" starts in standard Agent mode (NOT Entanglement), writes Hero.tsx, then gets cancelled mid-flight!
		tracker.beginTurn('帮我写一个门户页面');
		const seq1 = tracker.currentTurnSeq;
		const child1 = fakeChild();
		const tok1 = cancelToken();
		const turn1 = agy.runAgyTurn(
			{ where: 'native', path: '/bin/agy', start: () => child1 },
			{ model: 'gemini-4-neon-high', text: '帮我写一个门户页面', attachments: [], cwd: '/w' },
			{ text() { }, reasoning() { }, tool() { }, session() { }, approve: async () => true },
			tok1,
			p => p,
			agyRun,
			{ uriOf: p => `file://${p}`, textOf: () => undefined },
			{
				taskContinuity: tracker,
				breezellTools: mcpTools,
				callBreezellTool: async () => ({ text: 'File created' }),
			},
		);
		await waitReady(child1);
		child1.say({ event: 'init', conversation_id: 'agy-portal-1' });
		await serverRpc({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'write_to_file', arguments: { uri: '/w/Hero.tsx', content: '<Hero/>' }, _meta: { 'antigravity/callId': 'agy-portal-1:1' } },
		});
		child1.say({
			event: 'step_update',
			step_update: {
				conversation_id: 'agy-portal-1',
				step_index: 2,
				step_type: 'tool',
				state: 'RUNNING',
				tool_name: 'read_file',
				tool_info: { name: 'read_file', parameters: { Path: '/w/Footer.tsx' } },
			},
		});
		await tick(); await tick();
		// User interjects mid-turn -> token cancels Turn 1!
		tracker.noteHandOver('message');
		tok1.cancel();
		child1.end(1);
		await turn1;
		tracker.endTurn({ cancelled: true }, seq1);
		assert.equal(tracker.currentPrimaryTask?.status, 'interrupted');

		// Turn 2: User interjects "检查一下语法" (still standard Agent mode, entanglement: undefined!)
		const ctx2 = tracker.beginTurn('检查一下语法');
		const seq2 = tracker.currentTurnSeq;
		assert.equal(ctx2.kind, 'aside_check');
		const child2 = fakeChild();
		const replyTexts = [];
		const turn2 = agy.runAgyTurn(
			{ where: 'native', path: '/bin/agy', start: () => child2 },
			{ model: 'gemini-4-neon-high', session: 'agy-portal-1', text: '检查一下语法', attachments: [], cwd: '/w' },
			{ text: t => replyTexts.push(t), reasoning() { }, tool() { }, session() { }, approve: async () => true },
			cancelToken(),
			p => p,
			agyRun,
			{ uriOf: p => `file://${p}`, textOf: () => undefined },
			{
				taskContinuity: tracker,
				breezellTools: mcpTools,
				callBreezellTool: async () => ({ text: '0 errors' }),
			},
		);
		await waitReady(child2);

		// 1) Prompt sent to agy via stream-json stdin includes <breezell-task-continuity> with suspended task & Hero.tsx/Footer.tsx
		const promptSent = child2.sent[0].message.content;
		assert.match(promptSent, /<breezell-task-continuity>/);
		assert.match(promptSent, /帮我写一个门户页面/);
		assert.match(promptSent, /Hero\.tsx/);

		// 2) hooks.json written in standard Agent mode ALSO includes Stop hook!
		const hooksJson = JSON.parse(readFileSync(join(dir, 'tools', '.agents', 'hooks.json'), 'utf8'));
		assert.equal(hooksJson['breezell-entanglement-stop']?.Stop?.length, 1);

		// 3) Model runs read_lint_errors ONLY and attempts to stop (`Stop` hook fires)
		child2.say({ event: 'init', conversation_id: 'agy-portal-1' });
		await serverRpc({
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'read_lint_errors', arguments: { uri: '/w/Hero.tsx' }, _meta: { 'antigravity/callId': 'agy-portal-1:3' } },
		});
		const stopResp1 = await serverRpc({
			jsonrpc: '2.0',
			id: 10,
			method: 'breezell/agyHook',
			params: { hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' },
		});
		assert.equal(stopResp1.result.decision, 'continue');
		assert.match(stopResp1.result.reason, /Task Continuity/);
		assert.match(stopResp1.result.reason, /帮我写一个门户页面/);

		// 4) Nudged by Stop hook, agy immediately resumes writing Footer.tsx in the SAME turn and then stops cleanly!
		await serverRpc({
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: { name: 'write_to_file', arguments: { uri: '/w/Footer.tsx', content: '<Footer/>' }, _meta: { 'antigravity/callId': 'agy-portal-1:4' } },
		});
		const stopResp2 = await serverRpc({
			jsonrpc: '2.0',
			id: 11,
			method: 'breezell/agyHook',
			params: { hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' },
		});
		assert.deepEqual(stopResp2.result, {}, 'Stop hook lets agy finish once primary task execution resumed');

		child2.say({ event: 'result', result: { conversation_id: 'agy-portal-1', status: 'SUCCESS', response: '已继续完成页脚组件。' } });
		child2.end(0);
		const res2 = await turn2;
		tracker.endTurn({ cancelled: false, hasError: Boolean(res2.error) }, seq2);
		assert.equal(res2.error, undefined);
		assert.equal(tracker.currentPrimaryTask?.status, 'completed');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('Claude Code end-to-end: in-stream result boundary auto-resumes unfinished primary task via open stream-json stdin after "检查一下语法"', async () => {
	const tracker = new continuity.ConversationTaskTracker();

	// Turn 1: interrupted mid-flight after modifying /w/Portal.tsx
	tracker.beginTurn('帮我写一个门户页面');
	tracker.recordToolResult('c1', 'mcp__breezell__edit_file', { uri: 'file:///w/Portal.tsx' }, { text: 'edited' });
	tracker.endTurn({ cancelled: true });
	assert.equal(tracker.currentPrimaryTask?.status, 'interrupted');

	// Turn 2: user interjects "检查一下语法"
	tracker.beginTurn('检查一下语法');
	const seq2 = tracker.currentTurnSeq;
	const child = fakeChild();
	const texts = [];
	const running = claude.runTurn(
		{ where: 'native', path: '/bin/claude', start: (args, cwd) => { child.args = args; child.cwd = cwd; return child; } },
		{ model: 'opus', session: 'cc-portal-1', text: '检查一下语法', attachments: [], cwd: '/w' },
		{ text: t => texts.push(t), reasoning() { }, tool() { }, session() { }, usage() { }, approve: async () => true },
		cancelToken(),
		p => p,
		{ uriOf: p => `file://${p}`, textOf: () => undefined },
		{ taskContinuity: tracker },
	);
	await tick();

	// 1) First stdin user message includes <breezell-task-continuity>
	const userSent1 = child.sent.filter(m => m.type === 'user');
	assert.equal(userSent1.length, 1);
	assert.match(userSent1[0].message.content, /<breezell-task-continuity>/);
	assert.match(userSent1[0].message.content, /帮我写一个门户页面/);

	// 2) Claude runs read_lint_errors ONLY, writes interim report, and emits premature `result`!
	child.say({ type: 'system', subtype: 'init', session_id: 'cc-portal-1' });
	child.say({
		type: 'assistant',
		uuid: 'a1',
		message: {
			id: 'm1',
			content: [
				{ type: 'tool_use', id: 'lint1', name: 'Read', input: { file_path: '/w/Portal.tsx' } },
			],
		},
	});
	child.say({
		type: 'user',
		message: {
			content: [{ type: 'tool_result', tool_use_id: 'lint1', content: 'clean TSX' }],
		},
	});
	child.say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '语法检查无误。' } } });
	child.say({ type: 'result', subtype: 'success', session_id: 'cc-portal-1', is_error: false });
	await tick(); await tick();

	// 3) Claude Code turn did NOT end yet — stdin stayed open and sent the Task Continuity continuation prompt!
	const userSent2 = child.sent.filter(m => m.type === 'user');
	assert.notEqual(child.stdinEnded, true, 'stdin kept open for seamless in-turn continuation');
	assert.equal(userSent2.length, 2, 'sent Task Continuity follow-up message');
	assert.match(userSent2[1].message.content, /Task Continuity/);
	assert.match(userSent2[1].message.content, /帮我写一个门户页面/);

	// 4) Claude resumes editing Portal.tsx and emits final `result` -> turn now completes and closes stdin!
	child.say({
		type: 'assistant',
		uuid: 'a2',
		message: {
			id: 'm2',
			content: [
				{ type: 'tool_use', id: 'edit2', name: 'Edit', input: { file_path: '/w/Portal.tsx', old_string: 'a', new_string: 'b' } },
			],
		},
	});
	child.say({
		type: 'user',
		message: {
			content: [{ type: 'tool_result', tool_use_id: 'edit2', content: 'updated' }],
		},
	});
	child.say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '门户页面已全部完成。' } } });
	child.say({ type: 'result', subtype: 'success', session_id: 'cc-portal-1', is_error: false });
	await tick();
	child.end(0);

	const res = await running;
	tracker.endTurn({ cancelled: false, hasError: Boolean(res.error) }, seq2);
	assert.equal(res.error, undefined);
	assert.match(texts.join(''), /语法检查无误。[\s\S]*门户页面已全部完成。/);
	assert.equal(tracker.currentPrimaryTask?.status, 'completed');
});

test('Interruption resilience: crashed-window running->interrupted hydration, agy `: EOF` apiError classification, error_message -> reply.retrying, and approve error isolation', async () => {
	// 1) Persisted `status: 'running'` from a closed/reloaded window hydrates as `'interrupted'` so "继续" or "检查一下语法" recovers cleanly.
	const midFlightTracker = new continuity.ConversationTaskTracker();
	midFlightTracker.beginTurn('帮我写一个门户页面');
	midFlightTracker.recordToolResult('w1', 'write_to_file', { uri: 'file:///w/Hero.tsx' }, { text: 'ok' });
	const checkpoint = midFlightTracker.exportState();
	assert.equal(checkpoint.primaryTask.status, 'running');

	const newWindowTracker = new continuity.ConversationTaskTracker(checkpoint);
	assert.equal(newWindowTracker.currentPrimaryTask?.status, 'interrupted');
	const resumedCtx = newWindowTracker.beginTurn('检查一下语法');
	assert.equal(resumedCtx.kind, 'aside_check');
	assert.equal(resumedCtx.armStopGuard, true);

	// 2) Go HTTP/2 & SOCKS `: EOF` / `request failed` / `502` / `504` classify as retryable `apiError` so Breezell auto-continues!
	assert.equal(
		agy.agyApiErrorOf('API error (attempt 3): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF'),
		'unknown',
	);
	assert.equal(agy.agyApiErrorOf('502 Bad Gateway'), 'server_error');
	assert.equal(agy.agyApiErrorOf('read tcp 127.0.0.1:1080->142.250.1.1:443: wsarecv: connection reset by peer'), 'unknown');

	// 3) agy `step_type: 'error_message'` forwards live retry countdown to `reply.retrying`, and thrown `reply.approve` errors
	//    are reported truthfully instead of falsely claiming `The user did not allow this in Breezell.`
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-agy-resilience-'));
	const retries = [];
	const toolResults = [];
	let serverRpc;
	const agyRun = {
		folders: {
			tools: { local: join(dir, 'tools'), agent: join(dir, 'tools') },
			attachments: { local: join(dir, 'att'), agent: join(dir, 'att') },
		},
		serve: async answer => {
			serverRpc = answer;
			return { entry: { serverUrl: 'http://127.0.0.1:1/mcp' }, endpoint: { host: '127.0.0.1', port: 1, path: '/mcp', key: 'k' }, dispose() { } };
		},
	};
	try {
		const child = fakeChild();
		const running = agy.runAgyTurn(
			{ where: 'native', path: '/bin/agy', start: () => child },
			{ model: 'gemini-4-neon-high', text: 'test resilience', attachments: [], cwd: '/w' },
			{
				text() { },
				reasoning() { },
				tool: ev => { if (ev.status !== 'running') toolResults.push(ev); },
				session() { },
				retrying: r => retries.push(r),
				approve: async () => { throw new Error('Canceled'); },
			},
			cancelToken(),
			p => p,
			agyRun,
			{ uriOf: p => `file://${p}`, textOf: () => undefined },
			{
				breezellTools: [{ name: 'edit_file', description: 'Edit', inputSchema: { type: 'object', properties: { uri: { type: 'string' } } } }],
				callBreezellTool: async () => ({ text: 'ok' }),
			},
		);
		for (let i = 0; i < 80 && !child.sent.length; i++) {
			await new Promise(r => setTimeout(r, 5));
		}
		child.say({ event: 'init', conversation_id: 'agy-res-1' });
		child.say({
			event: 'step_update',
			step_update: {
				conversation_id: 'agy-res-1',
				step_index: 2,
				step_type: 'error_message',
				state: 'DONE',
				error: 'API error (attempt 1): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF',
			},
		});
		await new Promise(r => setTimeout(r, 15));
		assert.deepEqual(retries, [{ attempt: 1, maxAttempts: 3, delayMs: 1000, error: 'unknown' }]);

		// Trigger MCP `edit_file` while `reply.approve` throws `Error('Canceled')` -> must NOT say "The user did not allow this in Breezell."!
		const mcpRes = await serverRpc({
			jsonrpc: '2.0',
			id: 99,
			method: 'tools/call',
			params: { name: 'edit_file', arguments: { uri: '/w/a.ts', old_string: 'a', new_string: 'b' } },
		});
		const errText = mcpRes.result.content[0].text;
		assert.equal(mcpRes.result.isError, true);
		assert.match(errText, /Approval could not be completed in Breezell \(Canceled\)/);
		assert.doesNotMatch(errText, /The user did not allow this in Breezell/);

		child.say({ event: 'result', result: { conversation_id: 'agy-res-1', status: 'SUCCESS' } });
		child.end(0);
		await running;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
