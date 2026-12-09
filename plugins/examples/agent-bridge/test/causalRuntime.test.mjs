// Unit tests for Breezell Entanglement CausalRuntime v2 engine (src/core/causalRuntime.ts):
// schema budget, forgiving validation, native Eoa card mapping, event-sourced reducer, confidence & grounding rules,
// quote verification, clarification ledger, streaming ```causal filter, Stop-hook recovery caps, and persistence.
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-causal-'));
await esbuild.build({
	entryPoints: [join(root, 'src/core/causalRuntime.ts')],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	outfile: join(out, 'causalRuntime.cjs'),
	logLevel: 'silent',
});
const cr = require(join(out, 'causalRuntime.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

test('update_causal_trace schema stays within AGY_TOOL_SIZE_MAX (1000 chars) with all 20 fields intact', () => {
	const total = cr.CAUSAL_TRACE_DESCRIPTION.length + JSON.stringify(cr.CAUSAL_TRACE_SCHEMA).length;
	assert.ok(total <= 1000, `expected <= 1000 chars, got ${total}`);
	const fields = Object.keys(cr.CAUSAL_TRACE_SCHEMA.properties);
	for (const expected of [
		'phase', 'reason', 'summary', 'root_cause', 'recheck', 'confidence', 'hypotheses',
		'intervention', 'predict', 'verdict', 'fix', 'verify', 'proof', 'target',
		'symptom', 'done_when', 'graph', 'open_questions', 'user_result', 'user_quote',
	]) {
		assert.ok(fields.includes(expected), `missing field ${expected}`);
	}
	assert.deepEqual(cr.CAUSAL_TRACE_SCHEMA.required, ['phase', 'reason', 'summary']);
});

test('validateCausalTraceInput normalizes snake_case/camelCase, JSON/newline arrays, and maps Eoa params', () => {
	const v = cr.validateCausalTraceInput({
		phase: 'intervene',
		reason: 'Checked auth middleware ```code``` path.',
		summary: '定位根因',
		root_cause: 'null token@auth.ts:42',
		recheck: 'Other routes still validate.',
		hypotheses: '["H1: expired cache | Kill: fresh miss", "H2: bad header | Kill: header present"]',
		open_questions: 'Q1: Keep legacy fallback? | Why: changes branch\nQ2: Strict mode?',
		proof: 'TEST',
		user_result: 'still-broken',
		user_quote: 'still crashes on click',
		done_when: 'login succeeds',
	});
	assert.equal(v.phase, 'INTERVENE');
	assert.equal(v.reason, 'Checked auth middleware ``code`` path.');
	assert.equal(v.rootCause, 'null token@auth.ts:42');
	assert.deepEqual(v.hypotheses, ['H1: expired cache | Kill: fresh miss', 'H2: bad header | Kill: header present']);
	assert.deepEqual(v.openQuestions, ['Q1: Keep legacy fallback? | Why: changes branch', 'Q2: Strict mode?']);
	assert.equal(v.proof, 'test');
	assert.equal(v.userResult, 'still_broken');
	assert.equal(v.doneWhen, 'login succeeds');

	const eoa = cr.toEoaToolInput(v);
	assert.equal(eoa.phase, 'INTERVENE');
	assert.equal(eoa.rootCause, 'null token@auth.ts:42');
	assert.equal('root_cause' in eoa, false, 'Eoa uses camelCase rootCause');
	assert.equal(eoa.summary, '定位根因');
	assert.deepEqual(eoa.hypotheses, v.hypotheses);

	assert.throws(() => cr.validateCausalTraceInput({ phase: 'INVALID' }), /OBSERVE \| INTERVENE \| CONVERGE \| BACKTRACK/);
});

test('parseCausalGraphEdges parses chains, weights, ruled-out edges, and deduplicates', () => {
	const edges = cr.parseCausalGraphEdges('Token -> Cache -> Crash [++]; Header -x Crash; token -> cache');
	assert.deepEqual(edges, [
		{ from: 'Token', to: 'Cache' },
		{ from: 'Cache', to: 'Crash', weight: '++' },
		{ from: 'Header', to: 'Crash', ruledOut: true },
	]);
});

test('Ztc confidence recomputation & Jtc grounding: HIGH requires concrete rootCause and >=2 grounded observations', () => {
	const session = new cr.CausalSession('conv-z');
	session.beginTurn('Fix crash in auth.ts');

	// Model claims HIGH with zero real tool observations -> engine downgrades to MEDIUM.
	const first = session.ingestTraceCall({
		phase: 'OBSERVE',
		reason: 'Suspect null dereference.',
		summary: '怀疑空指针',
		root_cause: 'null deref@auth.ts:12',
		confidence: 'HIGH',
		hypotheses: ['H1: null user | Kill: user always set'],
		intervention: 'read_file(auth.ts)',
		predict: 'line 12 reads user.id without guard',
	});
	assert.equal(first.snapshot.confidence.level, 'MEDIUM');
	assert.match(first.feedback, /OPEN PREDICTION/);

	// Record 2 real grounded tool observations -> confidence promotes to HIGH automatically.
	session.recordToolStart('t1', 'read_file', { Path: '/proj/auth.ts' });
	session.recordToolResult('t1', 'read_file', { Path: '/proj/auth.ts' }, { text: 'return user.id;' });
	assert.equal(session.snapshot.evidenceLog.some(e => e.origin === 'engine' && e.tier === '++'), true);

	session.recordToolStart('t2', 'breezell_lsp_find_references', { file_path: '/proj/auth.ts', symbol_name: 'getUser' });
	session.recordToolResult('t2', 'breezell_lsp_find_references', { file_path: '/proj/auth.ts' }, { text: 'caller.ts:9' });
	assert.equal(session.snapshot.confidence.level, 'HIGH');

	// Confirming H1 backed by recent tool_succeeded promotes hypothesis status to confirmed.
	const second = session.ingestTraceCall({
		phase: 'INTERVENE',
		reason: 'Confirmed user can be undefined from caller.ts:9.',
		summary: '确认根因',
		hypotheses: ['H1: null user -> confirmed'],
		verdict: 'matched — line 12 has no null guard',
	});
	assert.equal(second.snapshot.hypotheses[0].status, 'confirmed');
	assert.equal(second.snapshot.pendingPrediction, undefined);
});

test('edit_applied, diagnostics, test proof contract, and Stop guard caps prevent infinite loops', () => {
	const session = new cr.CausalSession('conv-edit');
	session.beginTurn('Fix token refresh race condition');

	// Edit a file without calling update_causal_trace first -> Stop guard fires no-trace recovery ONCE.
	session.recordToolStart('e1', 'edit_file', { uri: '/proj/src/auth.ts' });
	session.recordToolResult('e1', 'edit_file', { uri: '/proj/src/auth.ts' }, { text: 'The file src/auth.ts has been updated successfully.\n\nNo lint errors in this file.' });
	assert.equal(session.snapshot.completion.status, 'verified');
	assert.equal(session.snapshot.completion.verifiedCheck, 'diagnostics');

	const stop1 = session.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(stop1.decision, 'continue');
	assert.match(stop1.reason, /without recording the causal trace/);

	// Second stop without trace still caps at 1 recovery (no infinite loop!).
	const stop2 = session.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(stop2.decision, undefined);
	assert.equal(session.snapshot.completion.status, 'resolved', 'diagnostics-verified edit auto-resolves');

	// New turn with proof: test -> diagnostics alone is NOT sufficient; Stop guard asks for focused test ONCE.
	session.beginTurn('Add retry lock and prove with unit test');
	session.ingestTraceCall({
		phase: 'OBSERVE',
		target: 'retry lock',
		reason: 'Need stateful lock test.',
		summary: '分析重试锁',
		proof: 'test',
	});
	session.recordToolStart('e2', 'edit_file', { uri: '/proj/src/lock.ts' });
	session.recordToolResult('e2', 'edit_file', { uri: '/proj/src/lock.ts' }, { text: 'Updated.\n\nNo lint errors in this file.' });
	assert.equal(session.snapshot.completion.verificationSufficient, false, 'diagnostics does not satisfy proof=test');

	const guard1 = session.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(guard1.decision, 'continue');
	assert.match(guard1.reason, /Proof is set to "test"/);

	// Running failing test transitions to BACKTRACK; passing test resolves on next stop.
	session.recordToolStart('cmd1', 'run_terminal_cmd', { command: 'npm test' });
	session.recordToolResult('cmd1', 'run_terminal_cmd', { command: 'npm test' }, { text: 'FAIL lock.test\n(exit code 1)' });
	assert.equal(session.snapshot.phase, 'BACKTRACK');
	assert.equal(session.snapshot.completion.status, 'failed');

	session.recordToolStart('cmd2', 'run_terminal_cmd', { command: 'npm test' });
	session.recordToolResult('cmd2', 'run_terminal_cmd', { command: 'npm test' }, { text: 'PASS lock.test\n(exit code 0)' });
	assert.equal(session.snapshot.completion.status, 'verified');
	assert.equal(session.snapshot.completion.verifiedCheck, 'test');
	assert.equal(session.snapshot.completion.verificationSufficient, true);

	const guardDone = session.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(guardDone.decision, undefined);
	assert.equal(session.snapshot.completion.status, 'resolved');

	// Non-NO_TOOL_CALL termination reason (e.g. error/abort) never triggers continuation.
	session.beginTurn('Another edit');
	session.recordToolStart('e3', 'edit_file', { uri: '/proj/a.ts' });
	session.recordToolResult('e3', 'edit_file', { uri: '/proj/a.ts' }, { text: 'Updated.' });
	assert.deepEqual(session.evaluateStopGuard({ terminationReason: 'MAX_STEPS' }), {});
});

test('user proof + verbatim user_quote verification (pxs) and clarification ledger (Tfs/Bfs/Pfs)', () => {
	const session = new cr.CausalSession('conv-user');
	session.beginTurn('The hover animation feels janky');
	session.ingestTraceCall({
		phase: 'OBSERVE',
		reason: 'Need user visual confirmation and scope check.',
		summary: '确认动效范围',
		proof: 'user',
		open_questions: ['Q1: Should mobile disable hover? | Why: avoids touch flicker'],
	});
	// Record ask_question answer -> moves Q1 to answered in ledger.
	session.recordToolResult('ask1', 'ask_question', {
		questions: [{ id: 'Q1', question: 'Should mobile disable hover?', options: [{ id: 'yes', label: 'Yes, disable on touch' }, { id: 'no', label: 'Keep everywhere' }] }],
	}, { text: 'answered', answers: [{ question_id: 'Q1', selected: ['yes'] }] });

	const statePrompt = session.formatStateForPrompt();
	assert.match(statePrompt, /<current_causal_state>/);
	assert.match(statePrompt, /Q1: Should mobile disable hover\? -> Yes, disable on touch/);
	assert.match(statePrompt, /only the user can confirm this outcome/);

	session.recordToolStart('e1', 'edit_file', { uri: '/proj/ui.css' });
	session.recordToolResult('e1', 'edit_file', { uri: '/proj/ui.css' }, { text: 'No lint errors in this file.' });

	// Turn 2: fabricated user_quote is rejected; verbatim user_quote resolves episode.
	session.beginTurn('Tested on mobile and desktop — looks super smooth now!');
	const fake = session.ingestTraceCall({
		phase: 'CONVERGE',
		reason: 'Trying fake quote.',
		summary: '验证结果',
		user_result: 'works',
		user_quote: 'completely invented sentence',
	});
	assert.match(fake.feedback, /user_result ignored/);
	assert.notEqual(session.snapshot.completion.status, 'resolved');

	const real = session.ingestTraceCall({
		phase: 'CONVERGE',
		reason: 'User confirmed animation is smooth.',
		summary: '用户确认通过',
		user_result: 'works',
		user_quote: 'looks super smooth now',
	});
	assert.match(real.feedback, /episode is resolved/);
	assert.equal(session.snapshot.completion.status, 'resolved');
	assert.equal(session.snapshot.completion.verifiedBy, 'user');

	// Persistence round-trip preserves runtime and clarification ledger.
	const persisted = session.exportState();
	const restored = new cr.CausalSession('conv-user', persisted);
	assert.equal(restored.snapshot.completion.status, 'resolved');
	assert.equal(restored.clarificationLedger.questions[0].answer, 'Yes, disable on touch');
});

test('CausalTextStreamFilter strips leaked ```causal fences and <entanglement_intent> across chunk boundaries', () => {
	const filter = new cr.CausalTextStreamFilter();
	const chunks = [
		'Fixed ', 'the bug.\n', '``', '`causal\nPhase: CONVERGE\nRoot cause: x\n`', '``\n',
		'<entangle', 'ment_intent>hidden</entanglement_intent>',
		'All tests pass.',
	];
	let outText = '';
	for (const c of chunks) {
		outText += filter.push(c);
	}
	outText += filter.flush();
	assert.equal(filter.dropped, true);
	assert.equal(outText, 'Fixed the bug.\nAll tests pass.');

	// Ordinary markdown code block (```ts) passes through untouched with zero corruption.
	const normal = new cr.CausalTextStreamFilter();
	const code = 'Use `foo()`:\n```ts\nconst x = 1;\n```\nDone.';
	assert.equal(normal.push(code) + normal.flush(), code);
	assert.equal(normal.dropped, false);
});

test('entanglementModeSwitchNotice (Kkn) emits exact transition notices and stays empty on unchanged modes', () => {
	const toEnt = cr.entanglementModeSwitchNotice('agent', 'entanglement');
	assert.match(toEnt, /from Agent to Entanglement/);
	assert.match(toEnt, /Never write causal field labels or ```causal fences/);

	const toAgent = cr.entanglementModeSwitchNotice('entanglement', 'agent');
	assert.match(toAgent, /from Entanglement to Agent/);
	assert.match(toAgent, /Do not call update_causal_trace/);

	const fromPlan = cr.entanglementModeSwitchNotice('plan', 'entanglement');
	assert.match(fromPlan, /no longer in Plan mode/);

	assert.equal(cr.entanglementModeSwitchNotice('agent', 'agent'), '');
	assert.equal(cr.entanglementModeSwitchNotice('agent', 'plan'), '');
});

test('stagnation tracking & all-rejected backtrack trigger Stop guard once', () => {
	const session = new cr.CausalSession('conv-stuck');
	session.beginTurn('Investigate flaky timeout');
	for (let i = 0; i < 4; i++) {
		session.ingestTraceCall({
			phase: 'OBSERVE',
			reason: 'Same observation.',
			summary: '仍在排查',
			root_cause: 'UNKNOWN',
			hypotheses: ['H1: race | Kill: sequential fails'],
		});
	}
	assert.ok(session.snapshot.stuckTurns >= 3);
	const guard = session.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(guard.decision, 'continue');
	assert.match(guard.reason, /State unchanged for \d+ causal updates/);
	// Strictly capped at 1 guard continuation per turn.
	assert.deepEqual(session.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' }), {});
});

test('generic continuation messages ("继续", "continue", "ok") never hijack target and instead mine history', () => {
	assert.equal(cr.isGenericContinuationText('继续'), true);
	assert.equal(cr.isGenericContinuationText('Continue please'), true);
	assert.equal(cr.isGenericContinuationText('好的，全面推进'), true);
	assert.equal(cr.isGenericContinuationText('安装了'), true);
	assert.equal(cr.isGenericContinuationText('修复角色模型脸部拓扑塌陷并重新渲染对比'), false);

	assert.equal(cr.deriveInvestigationTarget('继续'), undefined);
	assert.equal(
		cr.deriveInvestigationTarget('继续', [
			{ role: 'user', text: '修复 Blender 角色模型脸部拓扑塌陷' },
			{ role: 'assistant', text: '开始检查脸部网格' },
			{ role: 'user', text: '继续' },
		]),
		'修复 Blender 角色模型脸部拓扑塌陷',
	);

	// Without meaningful history, beginTurn('继续') leaves targetHint undefined and ingestTraceCall falls back to 'Technical investigation' instead of '继续'.
	const s1 = new cr.CausalSession('conv-generic');
	s1.beginTurn('继续');
	assert.equal(s1.targetHint, undefined);
	s1.ingestTraceCall({ phase: 'OBSERVE', reason: 'Checking scene meshes.', summary: '检查网格' });
	assert.notEqual(s1.snapshot.target, '继续');
	assert.equal(s1.snapshot.target, 'Technical investigation');

	// With meaningful history, beginTurn('继续', history) recovers the real target.
	const s2 = new cr.CausalSession('conv-history');
	s2.beginTurn('继续', [{ role: 'user', text: '排查 Entanglement 顶部面板为什么不显示' }]);
	assert.equal(s2.targetHint, '排查 Entanglement 顶部面板为什么不显示');
	s2.ingestTraceCall({ phase: 'OBSERVE', reason: 'Inspecting hub.', summary: '检查面板' });
	assert.equal(s2.snapshot.target, '排查 Entanglement 顶部面板为什么不显示');
});

test('canonicalToolName formats bridged user MCP slugs, extractToolArtifacts reads PascalCase Path, and Stop guard nudges after >= 3 tools with 0 traces', () => {
	assert.equal(cr.canonicalToolName('mcp_breezell_blender__blender_execute_blender_code'), 'blender/execute_blender_code');
	assert.equal(cr.canonicalToolName('photoshop__photoshop_get_layers'), 'photoshop/get_layers');
	assert.deepEqual(cr.extractToolArtifacts('read_file', { Path: 'D:\\renders\\front.png' }), ['D:\\renders\\front.png']);

	const s = new cr.CausalSession('conv-mcp');
	s.beginTurn('检查 Blender 模型脸部网格与材质');
	s.recordToolStart('t1', 'blender__blender_execute_blender_code', { code: 'print(len(bpy.data.objects))' });
	s.recordToolResult('t1', 'blender__blender_execute_blender_code', { code: 'print(len(bpy.data.objects))' }, { text: '{"objects": 12, "verts": 48200}' });
	assert.equal(s.snapshot.facts.runningToolIds.length, 0);
	assert.equal(s.snapshot.evidenceLog.length, 1);
	assert.equal(s.snapshot.evidenceLog[0].sourceTool, 'blender/execute_blender_code');
	assert.match(s.snapshot.evidenceLog[0].content, /blender\/execute_blender_code/);
	assert.match(s.snapshot.evidenceLog[0].content, /48200/);

	// Only 1 tool call without edits -> Stop guard stays silent.
	assert.deepEqual(s.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' }), {});

	// 3+ tool calls in an Entanglement turn with 0 update_causal_trace calls -> nudges ONCE to record trace.
	s.recordToolResult('t2', 'read_file', { Path: 'D:\\renders\\front.png' }, { text: 'image ok' });
	s.recordToolResult('t3', 'blender__blender_get_scene_info', {}, { text: 'scene ok' });
	const nudge = s.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(nudge.decision, 'continue');
	assert.match(nudge.reason, /update_causal_trace/);
	assert.deepEqual(s.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' }), {}, 'strictly capped at 1x per turn');

	// Bootstrap notice explicitly guides resumed sessions to use update_causal_trace and drop update_steps/causal fences.
	const bootstrap = cr.entanglementSessionBootstrapNotice();
	assert.match(bootstrap, /<breezell-entanglement>/);
	assert.match(bootstrap, /update_causal_trace/);
	assert.match(bootstrap, /update_steps/);
	assert.match(bootstrap, /```causal/);
});

test('temporary_script terminal evidence uses explanation and hypothesis_tested evidence uses readable backing summary instead of raw toolId UUID', () => {
	const s = new cr.CausalSession('conv-readable');
	s.beginTurn('核对已安装插件哈希与日志');
	s.ingestTraceCall({
		phase: 'OBSERVE',
		reason: 'Checking live install.',
		summary: '检查安装',
		hypotheses: ['H1: Installed dist matches repo | Kill: hash mismatch'],
	});
	s.recordToolResult(
		'fde52a37-e58e-4307-98fd-f105f17b1bd4:1854',
		'run_terminal_cmd',
		{ command: 'node "{script}"', explanation: '核对已安装插件哈希与日志' },
		{ text: 'match=true\n(exit code 0)' },
	);
	s.ingestTraceCall({
		phase: 'INTERVENE',
		reason: 'Hash matched.',
		summary: '哈希一致',
		hypotheses: ['H1: Installed dist matches repo (confirmed)'],
	});
	const ev = s.snapshot.evidenceLog;
	const termEv = ev.find(e => e.content.includes('核对已安装插件哈希与日志') && e.content.includes('succeeded'));
	assert.ok(termEv, 'temporary_script command uses explanation instead of literal node "{script}"');
	assert.ok(!ev.some(e => e.content.includes('node "{script}"')), 'no literal {script} placeholder in evidence');
	const hypEv = ev.find(e => e.content.startsWith('H1 confirmed'));
	assert.ok(hypEv, 'hypothesis confirmation recorded as evidence');
	assert.ok(!hypEv.content.includes('fde52a37-e58e-4307-98fd-f105f17b1bd4'), 'no raw callId UUID leaked into evidence');
	assert.equal(hypEv.sourceTool, 'run_terminal_cmd');
});

test('passing test verification survives setting proof: test afterwards and subsequent build/lint checks', () => {
	const s = new cr.CausalSession('conv-proof-preserve');
	s.beginTurn('Fix bug and build package');
	s.recordToolResult('e1', 'edit_file', { uri: '/proj/src/a.ts' }, { text: 'Edited.\n\nNo lint errors in this file.' });
	// Tests pass while proof is still default 'diagnostics'.
	s.recordToolResult('t1', 'run_terminal_cmd', { command: 'npm test' }, { text: 'all 10 tests passed\n(exit code 0)' });
	assert.equal(s.snapshot.completion.verifiedCheck, 'test');
	assert.equal(s.snapshot.completion.verificationSufficient, true);

	// Model commits CONVERGE with proof: 'test' AFTER tests already passed -> must preserve verifiedCheck: 'test'.
	s.ingestTraceCall({
		phase: 'CONVERGE',
		reason: 'Fixed and verified with npm test.',
		summary: '修复并测试通过',
		root_cause: 'bug@src/a.ts:10',
		proof: 'test',
		fix: 'updated logic',
		verify: 'npm test passed',
	});
	assert.equal(s.snapshot.completion.requirement, 'test');
	assert.equal(s.snapshot.completion.verifiedCheck, 'test');
	assert.equal(s.snapshot.completion.verificationSufficient, true);

	// Subsequent npm run build (diagnostics check) must NOT downgrade verifiedCheck from 'test' to 'diagnostics'.
	s.recordToolResult('b1', 'run_terminal_cmd', { command: 'npm run build' }, { text: 'Done in 25ms\n(exit code 0)' });
	assert.equal(s.snapshot.completion.verifiedCheck, 'test');
	assert.equal(s.snapshot.completion.verificationSufficient, true);
	assert.deepEqual(s.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' }), {});
	assert.equal(s.snapshot.completion.status, 'resolved');
});

test('short delegation prompts ("你来运行", "run it") do not become dashboard targets, and failed update_causal_trace suppresses false Stop-hook edit warnings', () => {
	assert.equal(cr.isGenericContinuationText('你来运行'), true);
	assert.equal(cr.isGenericContinuationText('直接运行'), true);
	assert.equal(cr.isGenericContinuationText('run it'), true);
	assert.equal(cr.isGenericContinuationText('排查 Blender MCP 选型和连接失败问题'), false);
	assert.equal(
		cr.deriveInvestigationTarget('你来运行', [{ role: 'user', text: '排查 Blender MCP 选型和连接失败问题' }]),
		'排查 Blender MCP 选型和连接失败问题',
	);
	assert.equal(cr.deriveInvestigationTarget('你来运行', []), undefined);

	// Without file edits, no-trace reminder must NOT claim "this turn changed files".
	const s = new cr.CausalSession('conv-no-edit-trace');
	s.beginTurn('排查 Blender MCP 选型');
	s.recordToolResult('t1', 'read_file', { Path: '/proj/a.py' }, { text: 'ok' });
	s.recordToolResult('t2', 'grep_search', { Query: 'mcp' }, { text: 'ok' });
	s.recordToolResult('t3', 'find_by_name', { Pattern: '*.py' }, { text: 'ok' });
	const investigateNudge = s.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' });
	assert.equal(investigateNudge.decision, 'continue');
	assert.doesNotMatch(investigateNudge.reason, /changed files/);
	assert.match(investigateNudge.reason, /investigation tools/);

	// If update_causal_trace itself failed (e.g. tool unavailable), Stop guard must NOT nag the model into a dead loop.
	const s2 = new cr.CausalSession('conv-trace-failed');
	s2.beginTurn('排查 Blender MCP 选型');
	s2.recordToolResult('t1', 'read_file', { Path: '/proj/a.py' }, { text: 'ok' });
	s2.recordToolResult('t2', 'grep_search', { Query: 'mcp' }, { text: 'ok' });
	s2.recordToolResult('t3', 'find_by_name', { Pattern: '*.py' }, { text: 'ok' });
	s2.recordTraceFailure();
	assert.deepEqual(s2.evaluateStopGuard({ terminationReason: 'NO_TOOL_CALL' }), {});
});

test('eslint/pylint/mypy/pyright/unittest validation recognition, <current_causal_state> stream stripping, sole-hypothesis auto-confirm, and HIGH cap feedback', () => {
	// 1. Word-boundary-safe validation/test command recognition (eslint, pylint, mypy, pyright, unittest, pnpm/bun).
	assert.deepEqual(
		cr.parseToolVerificationOutcome('run_terminal_cmd', { command: 'npx eslint src/index.ts' }, { text: '0 problems\n(exit code 0)' }),
		{ kind: 'passed', check: 'diagnostics', summary: 'npx eslint src/index.ts exited 0' },
	);
	assert.deepEqual(
		cr.parseToolVerificationOutcome('run_terminal_cmd', { command: 'pyright --project .' }, { text: '1 error\n(exit code 1)' }),
		{ kind: 'failed', check: 'diagnostics', summary: 'pyright --project . failed (exit code 1)' },
	);
	assert.deepEqual(
		cr.parseToolVerificationOutcome('run_terminal_cmd', { command: 'python -m unittest discover' }, { text: 'OK\n(exit code 0)' }),
		{ kind: 'passed', check: 'test', summary: 'python -m unittest discover exited 0' },
	);
	assert.equal(
		cr.parseToolVerificationOutcome('run_terminal_cmd', { command: 'echo contest latest' }, { text: 'contest latest\n(exit code 0)' }),
		undefined,
		'substrings inside unrelated words (contest/latest) are not misclassified as test runs',
	);

	// 2. Streaming and batch stripping of leaked <current_causal_state> blocks.
	const filter = new cr.CausalTextStreamFilter();
	const chunks = ['Leading answer.\n', '<current_causal_', 'state>\nPhase: OBSERVE\nRoot cause: UNKNOWN\n</current_', 'causal_state>\n', 'Final paragraph.'];
	const out = chunks.map(c => filter.push(c)).join('') + filter.flush();
	assert.equal(out, 'Leading answer.\nFinal paragraph.');
	assert.equal(filter.dropped, true);
	const batch = cr.stripCausalProtocolText('Hello\n<current_causal_state>\nPhase: CONVERGE\n</current_causal_state>\nWorld');
	assert.equal(batch.dropped, true);
	assert.equal(batch.text, 'Hello\n\nWorld');

	// Inline mention of triple-backtick-causal mid-sentence must NOT be misclassified as a leaked fence block.
	const inlineFilter = new cr.CausalTextStreamFilter();
	const inlineProse = '已过滤 ```causal 围栏与状态块。\n下一行正常输出。';
	assert.equal(inlineFilter.push(inlineProse) + inlineFilter.flush(), inlineProse);
	assert.equal(inlineFilter.dropped, false);

	// 3. HIGH confidence cap feedback + sole active hypothesis auto-confirmation on `verdict: matched` when `hypotheses` omitted.
	const s = new cr.CausalSession('conv-auto-hyp');
	s.beginTurn('Diagnose ESLint config crash');
	const t1 = s.ingestTraceCall({
		phase: 'OBSERVE',
		reason: 'Suspect flat config export shape.',
		summary: '检查配置导出',
		confidence: 'HIGH',
		hypotheses: ['H1: default export is object instead of array | Kill: Array.isArray(cfg) is true'],
		intervention: 'read_file(eslint.config.mjs)',
		predict: 'export default {} instead of []',
	});
	assert.equal(t1.snapshot.confidence.level, 'LOW');
	assert.match(t1.feedback, /Confidence capped at LOW: HIGH requires a concrete root_cause/);

	// Backed by a real tool observation, closing prediction with `verdict: matched` (omitting `hypotheses`) auto-confirms sole H1.
	s.recordToolStart('r1', 'read_file', { Path: '/proj/eslint.config.mjs' });
	s.recordToolResult('r1', 'read_file', { Path: '/proj/eslint.config.mjs' }, { text: 'export default { rules: {} };' });
	const t2 = s.ingestTraceCall({
		phase: 'INTERVENE',
		reason: 'Confirmed export default is plain object.',
		summary: '确认单假说',
		root_cause: 'non-array flat config@eslint.config.mjs:1',
		verdict: 'matched',
		recheck: 'eslint v9 requires an array export',
	});
	assert.equal(t2.snapshot.hypotheses[0].status, 'confirmed');
	assert.equal(t2.snapshot.pendingPrediction, undefined);
});
