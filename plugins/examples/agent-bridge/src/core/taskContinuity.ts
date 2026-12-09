/*
 * Mid-task interjection & Task Stack Continuity Engine for Agent Bridge (Antigravity CLI & Claude Code).
 *
 * Solves three failure modes when a user sends a message while a task is already in flight (or suspended):
 *   1. Blind hard-switching / target pollution: a side check ("检查一下语法", "run lint") or incremental tweak
 *      ("顺便支持暗色模式") previously overwrote the active task goal and reset CausalRuntime episodes.
 *   2. Premature stopping after an aside check: models often answer the check ("语法无报错") and immediately
 *      end the turn, leaving the interrupted primary task ("帮我写一个门户页面") half-built.
 *   3. Stubborn continuation on genuine pivots: when the user explicitly says "停，别写门户了，改做登录", the old
 *      primary task must be cleanly popped without forcing unwanted continuation.
 *
 * Architecture:
 *   - Maintains a lightweight per-conversation `PrimaryTaskRecord` (persisted per session in `vscode.Memento`).
 *   - Captures exact mid-flight interruption signals (`handOver('message' | 'stop')` and `CancellationToken`
 *     firing while tools/model are still running, including which tool step was interrupted).
 *   - Classifies incoming messages against an interrupted/active task into 5 semantic intents:
 *     `resume_only` | `aside_check` | `amend_constraint` | `mid_flight_steer` | `abort_or_pivot` (or `none`).
 *   - Injects a concise `<breezell-task-continuity>` execution contract into the prompt and arms a bounded
 *     (max 1 recovery per turn) Premature-Stop Guard wired into both Antigravity CLI's `Stop` hook and
 *     Claude Code's `stream-json` result boundary.
 */
import { canonicalToolName, extractToolArtifacts, isGenericContinuationText } from './causalRuntime';

/** Configuration key under `agentBridge`: enable intelligent mid-task interjection & task-stack continuity. */
export const TASK_CONTINUITY_KEY = 'taskContinuity.enabled';

export type InterjectionKind =
	| 'none'
	| 'resume_only'
	| 'aside_check'
	| 'amend_constraint'
	| 'mid_flight_steer'
	| 'abort_or_pivot';

export interface PrimaryTaskRecord {
	readonly goal: string;
	readonly constraints: readonly string[];
	readonly modifiedFiles: readonly string[];
	readonly pendingSteps?: readonly string[];
	readonly completedToolsCount: number;
	readonly lastToolSummary?: string;
	readonly interruptedStep?: string;
	readonly status: 'running' | 'interrupted' | 'completed';
	readonly startedAt: number;
	readonly updatedAt: number;
}

export interface PersistedTaskContinuityState {
	readonly version: 1;
	readonly primaryTask?: PrimaryTaskRecord;
	readonly lastEndedAs?: 'completed' | 'interrupted_by_message' | 'interrupted_by_stop' | 'error';
	readonly lastEndedAt?: number;
}

export interface TurnContinuityContext {
	readonly kind: InterjectionKind;
	readonly primaryGoal?: string;
	readonly interjectionText?: string;
	/** True when `CausalSession` and dashboards must preserve the primary task target rather than overwriting it with this message. */
	readonly preservePrimaryTarget: boolean;
	/** Structured `<breezell-task-continuity>` guidance block injected into the turn prompt (empty when `kind` is `none` or `abort_or_pivot`). */
	readonly promptBlock: string;
	/** True when the bounded Stop guard should nudge the model if it stops right after a read-only check without resuming the interrupted task. */
	readonly armStopGuard: boolean;
}

const MAX_GOAL_CHARS = 300;
const MAX_CONSTRAINT_CHARS = 220;
const MAX_CONSTRAINTS = 8;
const MAX_MODIFIED_FILES = 40;
const MAX_PENDING_STEPS = 12;
const MAX_STEP_CHARS = 120;

function cleanLine(value: string | undefined, maxChars: number): string {
	if (!value) {
		return '';
	}
	const collapsed = value.replace(/\s+/g, ' ').trim();
	return collapsed.length <= maxChars ? collapsed : `${collapsed.slice(0, maxChars - 1)}…`;
}

function dedupeTail(items: readonly string[], max: number): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of items) {
		const trimmed = item.trim();
		if (!trimmed) {
			continue;
		}
		const key = /^[A-Za-z]:/.test(trimmed) ? trimmed.replace(/\\/g, '/').toLowerCase() : trimmed.replace(/\\/g, '/');
		if (!seen.has(key)) {
			seen.add(key);
			out.push(trimmed);
		}
	}
	return out.length > max ? out.slice(out.length - max) : out;
}

const ABORT_OR_PIVOT_ZH_RE = /^(?:停(?:下|止|一停|住)?(?:[，,。！!\s]|$)|先停(?:一下|下)?|别(?:做|写|改|弄|跑|管|继续|动)|先别(?:做|写|改|弄|跑|管|继续)|不要(?:做|写|改|弄|继续|管)(?:了|这个|刚才)?|不用(?:做|写|改|弄|管)了?|算了(?:[，,。！!\s]|不)|取消(?:当前|刚才|这个|之前)?(?:任务|操作|修改)?|放弃(?:当前|刚才|这个)?|忘掉刚才|忽略刚才|全部重来|重头开始|换(?:一个|成|做)(?:别的|其他|新)|改做(?:别的|其他))/i;
const ABORT_OR_PIVOT_ZH_INLINE_RE = /(?:别管刚才的?|不要管刚才的?|停掉当前任务|取消当前任务|放弃当前任务|停止之前的任务|不用继续刚才的)/i;
const ABORT_OR_PIVOT_EN_RE = /^(?:stop(?:\s+(?:that|it|working|doing|the\s+current))?\b|cancel(?:\s+(?:that|it|current|the\s+task))?\b|abort\b|forget\s+(?:that|it|about\s+that|the\s+previous)|never\s*mind\b|drop\s+(?:that|it|the\s+current)\b|don'?t\s+(?:continue|finish|do\s+that|bother)\b|scratch\s+that\b|switch\s+(?:tasks?|to\s+something\s+else)\b|instead\s*,?\s*(?:stop|drop|forget|let'?s\s+do\s+something\s+else)\b)/i;

/** Returns true when the user explicitly cancels, aborts, or pivots away from the ongoing primary task. */
export function isAbortOrHardPivotText(text: string): boolean {
	const t = text.trim();
	if (!t) {
		return false;
	}
	return ABORT_OR_PIVOT_ZH_RE.test(t) || ABORT_OR_PIVOT_ZH_INLINE_RE.test(t) || ABORT_OR_PIVOT_EN_RE.test(t);
}

const ASIDE_CHECK_ZH_TOPIC_RE = /(?:检查|核对|核查|排查|看看|看下|查看|确认|验证|跑一下|跑下|测一下|测试一下|试一下|校验|审视|扫描)(?:一下|下)?[^。！？\n]{0,32}(?:语法|类型|报错|错误|警告|问题|异常|编译|构建|打包|lint|tsc|typecheck|test|单测|单元测试|测试|代码规范|格式|括号|拼写|导入|依赖|冲突|状态|进度|日志|输出)/i;
const ASIDE_CHECK_ZH_SHORT_RE = /^(?:先|顺便|帮我|麻烦|请|你先|中间)?\s*(?:检查(?:一下|下)?(?:语法|代码|类型|错误|报错|文件|刚才写的)?|核对(?:一下|下)?(?:语法|代码|类型)?|验证(?:一下|下)?(?:语法|构建|类型|测试)?|跑(?:一下|下)?(?:测试|单测|lint|tsc|typecheck|构建|编译)|看(?:看|一下|下)(?:有没有(?:语法|类型)?(?:错误|报错|问题)|语法|报错|错误|日志|进度|状态)|查(?:一下|下)(?:语法|报错|错误|类型)|测试(?:一下|下)|校验(?:一下|下))[！!。.？?~]*$/i;
const ASIDE_CHECK_ZH_STATUS_RE = /^(?:现在|目前|当前)?(?:做到哪|改到哪|写到哪|进行到哪|进展如何|进度怎么样|改了哪些文件|有哪些(?:语法|类型|编译|构建)?(?:报错|错误|问题|警告)|有没有(?:什么|任何)?(?:语法|类型|编译|构建|代码)?(?:报错|错误|问题|警告|异常)|语法有问题吗|类型有问题吗|编译能过吗)[了呢吗？?！!。.\s]*$/i;
const ASIDE_CHECK_EN_RE = /^(?:please\s+|can\s+you\s+|could\s+you\s+|quickly\s+|first\s+|also\s+|btw\s+|hold\s+on\s*,?\s*)?(?:check|verify|validate|inspect|lint|typecheck|run|see\s+if)\b[^.!?\n]{0,60}\b(?:syntax|types?|typecheck|lint(?:er)?|errors?|warnings?|build|compile|tests?|diagnostics?|status|progress)\b/i;
const ASIDE_CHECK_EN_SHORT_RE = /^(?:please\s+|quickly\s+)?(?:check\s+(?:the\s+)?(?:syntax|code|types?|errors?)|run\s+(?:the\s+)?(?:tests?|lint(?:er)?|tsc|typecheck|build|diagnostics?)|any\s+(?:syntax\s+)?errors\??|what'?s\s+the\s+(?:status|progress)\??|how\s+far\s+along[^?]*\??)[.!?\s]*$/i;

/**
 * Returns true when a message is a focused side-check, diagnostic verification, or progress query
 * (e.g. "检查一下语法", "跑下 tsc", "check syntax", "有没有报错") rather than a brand-new deliverable.
 */
export function isAsideCheckText(text: string): boolean {
	const t = text.trim();
	if (!t || t.length > 180 || isAbortOrHardPivotText(t)) {
		return false;
	}
	// Guard against broad build orders that merely mention testing at the end (e.g. "帮我写一个完整的后台系统并跑测试").
	if (/(?:帮我(?:写|做|开发|搭建|实现|创建|生成|重构)(?:一个|一套|个)?|重新(?:写|做|搭建|开发)|从零(?:搭建|开发|实现)|build\s+a\s+new|create\s+a\s+(?:new|full)|implement\s+a\s+new)/i.test(t)) {
		return false;
	}
	return ASIDE_CHECK_ZH_TOPIC_RE.test(t)
		|| ASIDE_CHECK_ZH_SHORT_RE.test(t)
		|| ASIDE_CHECK_ZH_STATUS_RE.test(t)
		|| ASIDE_CHECK_EN_RE.test(t)
		|| ASIDE_CHECK_EN_SHORT_RE.test(t);
}

const ADDITIVE_CONSTRAINT_ZH_RE = /^(?:顺便|另外|此外|还有(?:就是|一点)?|同时|并且|补充(?:一下|一点|个要求)?|再加(?:上|一个|一点)?|加上|补上|注意(?:一下)?|记得|别忘了|对了[，,\s]*|顺带|在此基础上|把(?:它|这个|刚才|里面|页面|组件|样式|配色|布局|按钮|导航|顶栏|底栏|接口|字体|动画|卡片)|改成|换成|调整(?:一下|为)?|改用|统一用|使用|采用|保持|确保)/i;
const ADDITIVE_CONSTRAINT_EN_RE = /^(?:also\b|and\s+also\b|plus\b|by\s+the\s+way\b|btw\b|in\s+addition\b|additionally\b|while\s+you'?re\s+at\s+it\b|make\s+sure\b|be\s+sure\s+to\b|remember\s+to\b|don'?t\s+forget\s+to\b|keep\s+in\s+mind\b|note\s+that\b|use\s+[a-z0-9_-]+|add\s+(?:a|an|the|support\s+for)\b|change\s+(?:the|it|this)\b)/i;

/** Returns true when a message adds a constraint or local adjustment onto an in-progress task. */
export function isAdditiveConstraintText(text: string): boolean {
	const t = text.trim();
	if (!t || t.length > 420 || isAbortOrHardPivotText(t) || isAsideCheckText(t)) {
		return false;
	}
	return ADDITIVE_CONSTRAINT_ZH_RE.test(t) || ADDITIVE_CONSTRAINT_EN_RE.test(t);
}

/**
 * Classifies how an incoming user message relates to an interrupted or unfinished primary task.
 */
export function classifyMidTaskMessage(
	userText: string,
	options: { readonly hasInterruptedPrimary: boolean; readonly hasUnfinishedCausalEpisode?: boolean },
): InterjectionKind {
	const clean = userText.trim();
	if (!clean) {
		return 'none';
	}
	const hasActiveContext = options.hasInterruptedPrimary || Boolean(options.hasUnfinishedCausalEpisode);
	if (!hasActiveContext) {
		return 'none';
	}
	if (isGenericContinuationText(clean)) {
		return 'resume_only';
	}
	if (isAbortOrHardPivotText(clean)) {
		return 'abort_or_pivot';
	}
	if (isAsideCheckText(clean)) {
		return 'aside_check';
	}
	if (isAdditiveConstraintText(clean)) {
		return 'amend_constraint';
	}
	if (options.hasInterruptedPrimary) {
		return 'mid_flight_steer';
	}
	return 'none';
}

const MUTATING_TOOL_NAMES: ReadonlySet<string> = new Set([
	'edit_file', 'write_to_file', 'delete_file_or_folder', 'rename_file_or_folder',
	'Edit', 'MultiEdit', 'Write', 'NotebookEdit',
]);

const QUESTION_TOOL_NAMES: ReadonlySet<string> = new Set(['ask_question', 'AskUserQuestion']);
const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set(['invoke_subagent', 'Agent', 'Task']);

const READ_OR_DIAGNOSTIC_TOOLS: ReadonlySet<string> = new Set([
	'read_file', 'view_file', 'read', 'Read', 'Grep', 'Glob', 'LS', 'NotebookRead',
	'read_lint_errors', 'find_symbol', 'memories_recall',
	'breezell_lsp_find_definition', 'breezell_lsp_find_references', 'breezell_lsp_call_hierarchy', 'breezell_lsp_hover',
	'update_causal_trace', 'update_steps', 'update_todo_list', 'TodoWrite', 'TodoRead', 'list_user_terminals', 'read_user_terminal',
]);

const PLAN_STEP_TOOLS: ReadonlySet<string> = new Set(['update_steps', 'update_todo_list', 'TodoWrite']);
const COMPLETED_STEP_STATUSES: ReadonlySet<string> = new Set(['done', 'completed', 'complete', 'cancelled', 'canceled', 'skipped']);

/**
 * Extracts remaining unfinished steps from Antigravity CLI (`update_steps`) or Claude Code (`TodoWrite`),
 * returning `[]` when a valid non-empty plan was updated with every step completed, or `undefined` if not a plan update.
 */
export function extractPlanPendingSteps(toolName: string, input: Record<string, unknown> | undefined): readonly string[] | undefined {
	if (!PLAN_STEP_TOOLS.has(toolName) || !input) {
		return undefined;
	}
	const rawList = input.steps ?? input.Steps ?? input.todos ?? input.Todos ?? input.items;
	let parsed: unknown = rawList;
	if (typeof rawList === 'string') {
		try {
			parsed = JSON.parse(rawList);
		} catch {
			return undefined;
		}
	}
	if (!Array.isArray(parsed) || parsed.length === 0) {
		return undefined;
	}
	const pending: string[] = [];
	let validCount = 0;
	for (const entry of parsed) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const obj = entry as Record<string, unknown>;
		const rawTitle = obj.title ?? obj.content ?? obj.description ?? obj.step ?? obj.text;
		if (typeof rawTitle !== 'string' || !rawTitle.trim()) {
			continue;
		}
		validCount++;
		const status = typeof obj.status === 'string'
			? obj.status.trim().toLowerCase()
			: typeof obj.state === 'string'
				? obj.state.trim().toLowerCase()
				: '';
		if (COMPLETED_STEP_STATUSES.has(status)) {
			continue;
		}
		const title = cleanLine(rawTitle, MAX_STEP_CHARS);
		if (title) {
			pending.push(status === 'in_progress' || status === 'running' || status === 'active' ? `${title} (in progress)` : title);
		}
	}
	return validCount > 0 ? pending.slice(0, MAX_PENDING_STEPS) : undefined;
}

const CHECK_ONLY_SHELL_RE = /^\s*(?:npx\s+|pnpm\s+|yarn\s+|npm\s+run\s+|bun\s+run\s+)?(?:tsc|eslint|biome|prettier\s+--check|flake8|ruff|mypy|pyright|cargo\s+check|go\s+vet|git\s+(?:status|diff|log)|node\s+--check|python\s+-m\s+py_compile|npm\s+test|node\s+--test|pytest|vitest|jest)\b/i;

function isMutatingCall(name: string, input: Record<string, unknown> | undefined): boolean {
	if (MUTATING_TOOL_NAMES.has(name)) {
		return true;
	}
	if (name === 'run_script' && typeof input?.script === 'string') {
		return /tools\.(?:edit_file|write_to_file)\s*\(/.test(input.script);
	}
	return false;
}

function isDiagnosticOrReadOnlyCall(name: string, input: Record<string, unknown> | undefined): boolean {
	if (READ_OR_DIAGNOSTIC_TOOLS.has(name)) {
		return true;
	}
	if (name === 'run_script' && typeof input?.script === 'string') {
		return !/tools\.(?:edit_file|write_to_file)\s*\(/.test(input.script);
	}
	if (name === 'run_terminal_cmd' || name === 'Bash') {
		const cmd = typeof input?.command === 'string' ? input.command.trim() : '';
		return Boolean(cmd && CHECK_ONLY_SHELL_RE.test(cmd));
	}
	return false;
}

function summarizeToolStep(name: string, input: Record<string, unknown> | undefined): string {
	const artifacts = extractToolArtifacts(name, input);
	if (artifacts[0]) {
		return `${name} (${cleanLine(artifacts[0], 80)})`;
	}
	const cmd = typeof input?.command === 'string' ? cleanLine(input.command, 60) : '';
	if (cmd) {
		return `${name} (${cmd})`;
	}
	return name;
}

function formatProgressSnapshot(task: PrimaryTaskRecord): string[] {
	const lines: string[] = [`- Suspended primary task: ${task.goal}`];
	if (task.constraints.length > 0) {
		lines.push(`- Active constraints: ${task.constraints.join(' ; ')}`);
	}
	if (task.modifiedFiles.length > 0) {
		const preview = task.modifiedFiles.slice(-6).join(', ');
		const extra = task.modifiedFiles.length > 6 ? ` (+${task.modifiedFiles.length - 6} more)` : '';
		lines.push(`- Files already modified (${task.modifiedFiles.length}): ${preview}${extra}`);
	} else if (task.completedToolsCount > 0) {
		lines.push(`- Steps completed before pause: ${task.completedToolsCount}${task.lastToolSummary ? ` (last: ${task.lastToolSummary})` : ''}`);
	}
	if (task.interruptedStep) {
		lines.push(`- Interrupted while running: ${task.interruptedStep}`);
	}
	if (task.pendingSteps && task.pendingSteps.length > 0) {
		const preview = task.pendingSteps.slice(0, 5).join(' ; ');
		const extra = task.pendingSteps.length > 5 ? ` (+${task.pendingSteps.length - 5} more)` : '';
		lines.push(`- Remaining planned steps (${task.pendingSteps.length}): ${preview}${extra}`);
	}
	return lines;
}

function buildContinuityPromptBlock(kind: InterjectionKind, task: PrimaryTaskRecord, userText: string): string {
	const interjection = cleanLine(userText, 240);
	if (kind === 'aside_check') {
		return [
			'<breezell-task-continuity>',
			'Mid-task interjection detected (ASIDE CHECK / QUERY) while an unfinished primary task is in progress:',
			...formatProgressSnapshot(task),
			`- User's mid-task interjection: ${interjection}`,
			'Execution contract for this turn (follow strictly):',
			'1. Address the user\'s interjection first (run the requested syntax/lint/type/test check or answer the status query, fixing any syntax/diagnostic error found if appropriate).',
			'2. Emit a concise 1-3 sentence interim report summarizing the check result.',
			`3. DO NOT STOP after the interim report — immediately resume and continue executing the unfinished primary task ("${task.goal}") in this same turn from where it paused, without redoing already-completed files.`,
			'</breezell-task-continuity>',
		].join('\n');
	}
	if (kind === 'amend_constraint') {
		return [
			'<breezell-task-continuity>',
			'Mid-task interjection detected (INCREMENTAL REQUIREMENT / REFINEMENT) for an unfinished primary task:',
			...formatProgressSnapshot(task),
			`- New requirement to fold in: ${interjection}`,
			'Execution contract for this turn:',
			'1. Integrate this new requirement/constraint directly into the active primary task without discarding valid work already completed.',
			`2. Briefly note the adjustment if helpful, then continue driving the full primary task ("${task.goal}") to completion in this turn.`,
			'</breezell-task-continuity>',
		].join('\n');
	}
	if (kind === 'resume_only') {
		if (task.status !== 'interrupted' && !(task.pendingSteps && task.pendingSteps.length > 0)) {
			return '';
		}
		return [
			'<breezell-task-continuity>',
			'Resuming an interrupted primary task from where it paused:',
			...formatProgressSnapshot(task),
			'Continue directly from the interrupted point without repeating completed steps.',
			'</breezell-task-continuity>',
		].join('\n');
	}
	if (kind === 'mid_flight_steer') {
		return [
			'<breezell-task-continuity>',
			'The previous turn was interrupted mid-execution by a new message from the user:',
			...formatProgressSnapshot(task),
			`- User's new message: ${interjection}`,
			'Smart routing rule:',
			'- If the user\'s new message checks, refines, or adds to the suspended primary task above, handle it, give a brief interim note, and continue completing the primary task in this turn.',
			'- Only abandon the suspended primary task if the user\'s new message is clearly an unrelated replacement task.',
			'</breezell-task-continuity>',
		].join('\n');
	}
	return '';
}

/**
 * Per-conversation controller tracking the primary task stack, mid-flight interruptions, tool progress,
 * and bounded premature-stop recovery across turns.
 */
export class ConversationTaskTracker {
	private primaryTask: PrimaryTaskRecord | undefined;
	private lastEndedAs: PersistedTaskContinuityState['lastEndedAs'];
	private lastEndedAt: number | undefined;
	private pendingHandOverReason: 'message' | 'stop' | undefined;
	private turnContext: TurnContinuityContext = { kind: 'none', preservePrimaryTarget: false, promptBlock: '', armStopGuard: false };
	private readonly inFlightTools = new Map<string, string>();
	private readonly turnMutatedFiles = new Set<string>();
	private turnAskedQuestion = false;
	private turnSpawnedSubagent = false;
	private turnExecutionToolCalls = 0;
	private turnCheckToolCalls = 0;
	private turnAllStepsCompleted = false;
	private stopRecoveryCount = 0;
	private activeTurnSeq = 0;
	private readonly nowFn: () => number;

	constructor(saved?: PersistedTaskContinuityState, options?: { readonly now?: () => number }) {
		this.nowFn = options?.now ?? (() => Date.now());
		if (saved?.version === 1) {
			// If a previous extension host exited/reloaded mid-turn while `status` was still `'running'`,
			// recover it immediately as `'interrupted'` so the next turn in the new window resumes cleanly.
			this.primaryTask = saved.primaryTask?.status === 'running'
				? { ...saved.primaryTask, status: 'interrupted' }
				: saved.primaryTask;
			this.lastEndedAs = saved.primaryTask?.status === 'running' ? 'interrupted_by_stop' : saved.lastEndedAs;
			this.lastEndedAt = saved.lastEndedAt;
		}
	}

	get currentPrimaryTask(): PrimaryTaskRecord | undefined {
		return this.primaryTask;
	}

	get currentTurnContext(): TurnContinuityContext {
		return this.turnContext;
	}

	/** Monotonic sequence id for the active turn; pass back to `endTurn(..., seq)` to guard against overlapping-turn teardown races. */
	get currentTurnSeq(): number {
		return this.activeTurnSeq;
	}

	/** Records that Breezell invoked `handOver(conversationId, reason)` right before ending/cancelling the running turn. */
	noteHandOver(reason: 'message' | 'stop'): void {
		this.pendingHandOverReason = reason;
	}

	/**
	 * Prepares task-continuity state at the start of a new user turn (skipping `continuing`, `compact`, `once`, or empty-notice turns).
	 */
	beginTurn(
		userText: string,
		options?: {
			readonly enabled?: boolean;
			readonly hasUnfinishedCausalEpisode?: boolean;
			readonly activeCausalTarget?: string;
			readonly readOnlyMode?: boolean;
		},
	): TurnContinuityContext {
		const now = this.nowFn();
		this.activeTurnSeq++;
		// Overlapping-turn safety: if the previous turn is still draining its process close handler when the user's
		// new interjection starts, capture its in-flight step and mark it interrupted before resetting turn counters.
		if (this.primaryTask && this.primaryTask.status === 'running') {
			const prevActiveTool = [...this.inFlightTools.values()].pop();
			this.primaryTask = {
				...this.primaryTask,
				status: 'interrupted',
				interruptedStep: prevActiveTool ?? this.primaryTask.interruptedStep ?? this.primaryTask.lastToolSummary,
				updatedAt: now,
			};
			this.lastEndedAs = this.pendingHandOverReason === 'stop' ? 'interrupted_by_stop' : 'interrupted_by_message';
			this.lastEndedAt = now;
		}
		this.inFlightTools.clear();
		this.turnMutatedFiles.clear();
		this.turnAskedQuestion = false;
		this.turnSpawnedSubagent = false;
		this.turnExecutionToolCalls = 0;
		this.turnCheckToolCalls = 0;
		this.turnAllStepsCompleted = false;
		this.stopRecoveryCount = 0;
		this.pendingHandOverReason = undefined;

		const enabled = options?.enabled !== false;
		const clean = userText.trim();
		if (!enabled || !clean) {
			this.turnContext = { kind: 'none', preservePrimaryTarget: false, promptBlock: '', armStopGuard: false };
			return this.turnContext;
		}

		// Seed a virtual primaryTask from an active unfinished Entanglement episode if none was recorded yet (e.g. mode switched mid-session).
		if (!this.primaryTask && options?.hasUnfinishedCausalEpisode && options.activeCausalTarget && !isGenericContinuationText(options.activeCausalTarget)) {
			this.primaryTask = {
				goal: cleanLine(options.activeCausalTarget, MAX_GOAL_CHARS),
				constraints: [],
				modifiedFiles: [],
				completedToolsCount: 0,
				status: 'running',
				startedAt: now,
				updatedAt: now,
			};
		}

		const hasInterrupted = Boolean(this.primaryTask?.status === 'interrupted');
		const hasPendingPlan = Boolean(this.primaryTask?.pendingSteps && this.primaryTask.pendingSteps.length > 0);
		const kind = classifyMidTaskMessage(clean, {
			hasInterruptedPrimary: hasInterrupted,
			hasUnfinishedCausalEpisode: Boolean((options?.hasUnfinishedCausalEpisode || hasPendingPlan) && this.primaryTask),
		});

		if (kind === 'abort_or_pivot') {
			// Cleanly pop the old task; if the user included a replacement task after "停，改做...", adopt the new directive if substantive.
			const stripped = clean
				.replace(/^(?:停(?:下|止|一停|住)?|先停(?:一下|下)?|算了|取消(?:当前任务)?|放弃(?:当前任务)?|stop(?:\s+that)?|cancel(?:\s+that)?|abort|forget\s+that|never\s*mind|scratch\s+that)[，,。！!.\s]*/i, '')
				.replace(/^(?:别(?:做|写|改|弄|管)[^，,。！!\n]*[，,。！!\s]*)/i, '')
				.trim();
			if (stripped.length >= 6 && !isAbortOrHardPivotText(stripped) && !isGenericContinuationText(stripped)) {
				this.primaryTask = {
					goal: cleanLine(stripped, MAX_GOAL_CHARS),
					constraints: [],
					modifiedFiles: [],
					completedToolsCount: 0,
					status: 'running',
					startedAt: now,
					updatedAt: now,
				};
			} else {
				this.primaryTask = undefined;
			}
			this.turnContext = { kind: 'abort_or_pivot', preservePrimaryTarget: false, promptBlock: '', armStopGuard: false };
			return this.turnContext;
		}

		if ((kind === 'aside_check' || kind === 'amend_constraint' || kind === 'resume_only' || kind === 'mid_flight_steer') && this.primaryTask) {
			const wasInterrupted = this.primaryTask.status === 'interrupted';
			const nextConstraints = kind === 'amend_constraint'
				? dedupeTail([...this.primaryTask.constraints, cleanLine(clean, MAX_CONSTRAINT_CHARS)], MAX_CONSTRAINTS)
				: this.primaryTask.constraints;
			const snapshotForPrompt: PrimaryTaskRecord = {
				...this.primaryTask,
				constraints: nextConstraints,
			};
			const promptBlock = options?.readOnlyMode ? '' : buildContinuityPromptBlock(kind, snapshotForPrompt, clean);
			this.primaryTask = {
				...snapshotForPrompt,
				status: 'running',
				updatedAt: now,
			};
			const preservePrimaryTarget = kind === 'aside_check' || kind === 'amend_constraint' || kind === 'resume_only';
			const armStopGuard = !options?.readOnlyMode && (kind === 'aside_check' || (kind === 'amend_constraint' && (wasInterrupted || hasPendingPlan))) && (wasInterrupted || hasPendingPlan || Boolean(options?.hasUnfinishedCausalEpisode));
			this.turnContext = {
				kind,
				primaryGoal: this.primaryTask.goal,
				interjectionText: cleanLine(clean, 240),
				preservePrimaryTarget,
				promptBlock,
				armStopGuard,
			};
			return this.turnContext;
		}

		// Brand-new standalone task turn.
		if (!isGenericContinuationText(clean) && !isAsideCheckText(clean)) {
			this.primaryTask = {
				goal: cleanLine(clean.split(/\r?\n/, 1)[0] || clean, MAX_GOAL_CHARS),
				constraints: [],
				modifiedFiles: [],
				completedToolsCount: 0,
				status: 'running',
				startedAt: now,
				updatedAt: now,
			};
		}
		this.turnContext = { kind: 'none', primaryGoal: this.primaryTask?.goal, preservePrimaryTarget: false, promptBlock: '', armStopGuard: false };
		return this.turnContext;
	}

	/** Records the start of a lead-agent tool call so an unexpected interruption knows which step was cut off. */
	recordToolStart(toolId: string, toolName: string, input: Record<string, unknown> | undefined): void {
		const name = canonicalToolName(toolName);
		if (name === 'update_causal_trace') {
			return;
		}
		this.inFlightTools.set(toolId, summarizeToolStep(name, input));
	}

	/** Records the completion of a lead-agent tool call to track progress, file edits, and blocking user questions. */
	recordToolResult(
		toolId: string,
		toolName: string,
		input: Record<string, unknown> | undefined,
		result: { readonly text?: string; readonly isError?: boolean },
	): void {
		const name = canonicalToolName(toolName);
		this.inFlightTools.delete(toolId);
		if (QUESTION_TOOL_NAMES.has(name)) {
			this.turnAskedQuestion = true;
			return;
		}
		if (result.isError || name === 'update_causal_trace') {
			return;
		}
		const planPending = extractPlanPendingSteps(name, input);
		if (planPending !== undefined) {
			this.turnAllStepsCompleted = planPending.length === 0;
		}
		if (SUBAGENT_TOOL_NAMES.has(name)) {
			this.turnSpawnedSubagent = true;
			this.turnExecutionToolCalls++;
		} else if (isMutatingCall(name, input)) {
			const artifacts = extractToolArtifacts(name, input, result.text);
			for (const f of artifacts) {
				this.turnMutatedFiles.add(f);
			}
			this.turnExecutionToolCalls++;
		} else if (isDiagnosticOrReadOnlyCall(name, input)) {
			this.turnCheckToolCalls++;
		} else {
			this.turnExecutionToolCalls++;
		}

		if (this.primaryTask) {
			const artifacts = isMutatingCall(name, input) ? extractToolArtifacts(name, input, result.text) : [];
			const nextPendingSteps = planPending !== undefined
				? (planPending.length > 0 ? planPending : undefined)
				: this.primaryTask.pendingSteps;
			this.primaryTask = {
				...this.primaryTask,
				modifiedFiles: artifacts.length ? dedupeTail([...this.primaryTask.modifiedFiles, ...artifacts], MAX_MODIFIED_FILES) : this.primaryTask.modifiedFiles,
				pendingSteps: nextPendingSteps,
				completedToolsCount: this.primaryTask.completedToolsCount + 1,
				lastToolSummary: summarizeToolStep(name, input),
				updatedAt: this.nowFn(),
			};
		}
	}

	/**
	 * Bounded Premature-Stop Guard (at most 1 continuation per turn):
	 * Fires ONLY when the user interjected with an `aside_check` (or `amend_constraint` on an interrupted turn)
	 * and the model is attempting to stop right after running read/diagnostic checks without resuming execution
	 * on the unfinished primary task and without asking a blocking user question.
	 */
	evaluateStopGuard(params?: { readonly terminationReason?: string }): { readonly decision?: 'continue'; readonly reason?: string } {
		const reason = params?.terminationReason;
		if (reason && reason !== 'NO_TOOL_CALL') {
			return {};
		}
		if (!this.turnContext.armStopGuard || !this.primaryTask || this.turnAskedQuestion || this.turnAllStepsCompleted || this.stopRecoveryCount >= 1) {
			return {};
		}
		const resumedExecution = this.turnMutatedFiles.size > 0 || this.turnSpawnedSubagent || this.turnExecutionToolCalls > 0;
		if (resumedExecution) {
			return {};
		}
		this.stopRecoveryCount++;
		const filesNote = this.primaryTask.modifiedFiles.length > 0
			? ` (already modified: ${this.primaryTask.modifiedFiles.slice(-4).join(', ')})`
			: '';
		return {
			decision: 'continue',
			reason: `[System Notice — Task Continuity] You completed the user's mid-task interjection ("${this.turnContext.interjectionText ?? 'check'}"), but the unfinished primary task ("${this.primaryTask.goal}"${filesNote}) is still suspended. Your interim report above stands — do NOT repeat it. Immediately call the next tool to resume and complete the primary task from where it paused. If the primary task was already 100% finished, state so in one short line and stop. (Continuity reminder 1 of 1 this turn.)`,
		};
	}

	/** Marks how the turn concluded so the next turn knows whether the primary task completed or was interrupted mid-flight. */
	endTurn(outcome: { readonly cancelled: boolean; readonly hasError?: boolean }, turnSeq?: number): void {
		if (turnSeq !== undefined && turnSeq !== this.activeTurnSeq) {
			// A newer turn already pre-empted this one and transitioned state in `beginTurn`.
			return;
		}
		const now = this.nowFn();
		const handOver = this.pendingHandOverReason;
		this.pendingHandOverReason = undefined;
		const interrupted = outcome.cancelled || handOver === 'message' || handOver === 'stop';
		const activeTool = [...this.inFlightTools.values()].pop();
		this.inFlightTools.clear();

		if (interrupted) {
			this.lastEndedAs = handOver === 'message' ? 'interrupted_by_message' : 'interrupted_by_stop';
			this.lastEndedAt = now;
			if (this.primaryTask) {
				this.primaryTask = {
					...this.primaryTask,
					status: 'interrupted',
					interruptedStep: activeTool ?? this.primaryTask.lastToolSummary,
					updatedAt: now,
				};
			}
			return;
		}
		if (outcome.hasError) {
			this.lastEndedAs = 'error';
			this.lastEndedAt = now;
			if (this.primaryTask && this.primaryTask.status === 'running') {
				this.primaryTask = {
					...this.primaryTask,
					status: 'interrupted',
					updatedAt: now,
				};
			}
			return;
		}
		this.lastEndedAs = 'completed';
		this.lastEndedAt = now;
		if (this.primaryTask) {
			this.primaryTask = {
				...this.primaryTask,
				status: 'completed',
				interruptedStep: undefined,
				updatedAt: now,
			};
		}
	}

	exportState(): PersistedTaskContinuityState | undefined {
		if (!this.primaryTask && !this.lastEndedAs) {
			return undefined;
		}
		return {
			version: 1,
			...(this.primaryTask ? { primaryTask: this.primaryTask } : {}),
			...(this.lastEndedAs ? { lastEndedAs: this.lastEndedAs } : {}),
			...(this.lastEndedAt !== undefined ? { lastEndedAt: this.lastEndedAt } : {}),
		};
	}
}
