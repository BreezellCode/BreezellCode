/*
 * Native Entanglement Dashboard hub for Agent Bridge.
 *
 * Bridges live CausalRuntime v2 sessions (Antigravity CLI & Claude Code) to two official
 * `ui.contribute` surfaces requiring zero extra permissions:
 *   1. Box Space (`contributes.breezell.ui.spaces`, id: "entanglement") updated via
 *      `vscode.breezell.ui.setState('entanglement', ...)`, strictly adhering to Breezell's
 *      PLUGIN_UI_DEFINITION_LIMITS.
 *   2. In-chat top floating bar (`contributes.breezell.ui.surfaces`, id: "entanglementBar",
 *      slot: "chat.messages.top", height: 0) and interactive Box Space Causal Graph page
 *      (`space:entanglement/graph`), both powered by `media/entanglement-dashboard.html`.
 */
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	CAUSAL_ANOMALY_POLICIES,
	isGenericContinuationText,
	parseCausalGraphEdges,
	type CausalAnomalyKind,
	type CausalCompletion,
	type CausalCorrection,
	type CausalEpisode,
	type CausalEvidence,
	type CausalGraphEdge,
	type CausalHypothesis,
	type CausalPhase,
	type CausalSession,
	type CausalSnapshot,
	type ClarificationQuestion,
} from './causalRuntime';
import { languageKey, type LanguageKey } from './texts';
import {
	buildUsageStatusView,
	buildUsageSurfacePayload,
	type SelectedModelSnapshot,
	type TileUsageState,
	type UsageTileCardView,
} from './usageStatusBar';

export const ENTANGLEMENT_SPACE_ID = 'entanglement';
export const ENTANGLEMENT_BAR_SURFACE_ID = 'entanglementBar';
export const ENTANGLEMENT_GRAPH_SURFACE_ID = 'space:entanglement/graph';
export const ENTANGLEMENT_REFRESH_COMMAND = 'agentBridge.entanglement.refresh';
export const ENTANGLEMENT_SELECT_COMMAND = 'agentBridge.entanglement.select';
export const ENTANGLEMENT_TOGGLE_COMMAND = 'agentBridge.entanglement.toggle';

/** Hard limits enforced by Breezell's readPluginUiState (breezellPluginUiDefinition.ts). */
export const SPACE_STATE_LIMITS = {
	textChars: 600,
	textLines: 12,
	rows: 12,
	labelChars: 40,
	valueChars: 160,
	meters: 6,
	meterDetailChars: 120,
	listItems: 50,
	itemIdChars: 64,
	itemTitleChars: 80,
	itemDetailChars: 160,
} as const;

const MAX_RECORDS = 100;
const MAX_SHARED_RECORDS = 30;
const MAX_SHARED_PINS = 200;
const SHARED_DASHBOARD_FILE = 'entanglement-dashboard.json';
const SHARED_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export interface EntanglementPin {
	readonly enabled: boolean;
	readonly updatedAt: number;
}

export interface CausalDashboardRecord {
	readonly conversationId: string;
	readonly tile: string;
	readonly model?: string;
	sessionId?: string;
	active: boolean;
	updatedAt: number;
	causal: CausalSession;
}

export interface DashboardConversationSummary {
	readonly conversationId: string;
	readonly itemId: string;
	readonly tile: string;
	readonly agentLabel: string;
	readonly model?: string;
	readonly active: boolean;
	readonly updatedAt: number;
	readonly phase: CausalPhase;
	readonly stage: string;
	readonly confidence: 'LOW' | 'MEDIUM' | 'HIGH';
	readonly completionStatus: string;
	readonly target: string;
	readonly rootCause: string;
	readonly turnCount: number;
}

export interface DashboardCurrentView {
	readonly conversationId: string;
	readonly tile: string;
	readonly agentLabel: string;
	readonly model?: string;
	readonly active: boolean;
	readonly updatedAt: number;
	readonly phase: CausalPhase;
	readonly stage: string;
	readonly turnCount: number;
	readonly stuckTurns: number;
	readonly target: string;
	readonly symptom: string;
	readonly doneCriteria: string;
	readonly rootCause: string;
	readonly summaryChip?: string;
	readonly reason?: string;
	readonly recheck?: string;
	readonly counterfactual?: string;
	readonly mechanism?: string;
	readonly fix?: string;
	readonly verify?: string;
	readonly confidence: { readonly level: 'LOW' | 'MEDIUM' | 'HIGH'; readonly history: readonly string[] };
	readonly completion: CausalCompletion;
	readonly pendingPrediction?: { readonly intervention: string; readonly prediction: string; readonly madeAtTurn: number };
	readonly hypotheses: readonly CausalHypothesis[];
	readonly evidenceLog: readonly CausalEvidence[];
	readonly causalGraph: string;
	readonly causalGraphEdges: readonly CausalGraphEdge[];
	readonly clarifications: readonly ClarificationQuestion[];
	readonly corrections: readonly CausalCorrection[];
	readonly editedFiles: readonly string[];
	readonly episodeHistory: readonly {
		readonly id: string;
		readonly target: string;
		readonly status: 'active' | 'resolved' | 'failed';
		readonly rootCause: string;
		readonly turnCount: number;
		readonly phase: CausalPhase;
	}[];
}

export interface DashboardQuotaWidget extends UsageTileCardView {
	readonly updatedClock?: string;
}

export interface DashboardSurfacePayload {
	readonly surfaceMode: 'bar' | 'space';
	readonly active: boolean;
	readonly language: LanguageKey;
	readonly conversationId: string | null;
	readonly selectedConversationId: string | null;
	readonly current: DashboardCurrentView | null;
	readonly conversations?: readonly DashboardConversationSummary[];
	readonly quotaSummary?: { readonly text: string; readonly severity: 'normal' | 'warning' | 'error' };
	readonly quotaWidget?: DashboardQuotaWidget;
}

interface DashboardLabels {
	readonly idleHeadline: string;
	readonly sessionsIdle: string;
	readonly sessionsHint: string;
	readonly phaseMeter: string;
	readonly confidenceMeter: string;
	readonly verificationMeter: string;
	readonly agentRow: string;
	readonly phaseRow: string;
	readonly completionRow: string;
	readonly targetRow: string;
	readonly rootCauseRow: string;
	readonly predictionRow: string;
	readonly fixRow: string;
	readonly verifyRow: string;
	readonly recheckRow: string;
	readonly filesRow: string;
	readonly stagnationRow: string;
	readonly reasonRow: string;
	readonly noHypotheses: string;
	readonly noEvidence: string;
	readonly noClarifications: string;
	readonly noCorrections: string;
	readonly noHistory: string;
	readonly waitingFirstTrace: string;
	readonly awaitingTarget: string;
	readonly phaseNames: Readonly<Record<CausalPhase, string>>;
	readonly completionNames: Readonly<Record<string, string>>;
	readonly confidenceNames: Readonly<Record<'LOW' | 'MEDIUM' | 'HIGH', string>>;
	readonly hypStatusNames: Readonly<Record<'testing' | 'confirmed' | 'rejected', string>>;
	readonly clarStatusNames: Readonly<Record<'open' | 'answered' | 'dropped', string>>;
	readonly anomalyNames: Readonly<Record<CausalAnomalyKind, string>>;
	readonly turnsUnit: string;
	readonly verifiedRatio: string;
	readonly groundedEvidence: string;
	readonly killPrefix: string;
	readonly lessonPrefix: string;
	readonly whyPrefix: string;
	readonly answerPrefix: string;
	readonly activeTag: string;
	readonly pausedTag: string;
	readonly toggleEnabled: string;
	readonly toggleDisabled: string;
	readonly toggleNoConversation: string;
	readonly quotaIdle: string;
	readonly quotaActiveIntro: string;
	readonly quotaResets: string;
	readonly quotaLocale: string;
}

const LABELS: Readonly<Record<LanguageKey, DashboardLabels>> = {
	'en': {
		idleHeadline: 'No active Entanglement conversation yet. Switch a chat on Antigravity CLI or Claude Code to Entanglement mode to stream live causal state here.',
		sessionsIdle: 'No Entanglement conversations recorded in this window yet.',
		sessionsHint: 'Pick a conversation below to inspect its live causal state across Overview, Evidence, and Causal Graph.',
		phaseMeter: 'Investigation Phase',
		confidenceMeter: 'Confidence',
		verificationMeter: 'Verification Coverage',
		agentRow: 'Agent',
		phaseRow: 'Phase',
		completionRow: 'Completion',
		targetRow: 'Target',
		rootCauseRow: 'Root Cause',
		predictionRow: 'Open Prediction',
		fixRow: 'Fix',
		verifyRow: 'Verification',
		recheckRow: 'Reverse Check',
		filesRow: 'Modified Files',
		stagnationRow: 'Stagnation',
		reasonRow: 'Latest Inference',
		noHypotheses: 'No hypotheses recorded yet',
		noEvidence: 'No tool-grounded evidence yet',
		noClarifications: 'No user clarifications yet',
		noCorrections: 'No engine guard corrections',
		noHistory: 'No archived episodes yet',
		waitingFirstTrace: 'Waiting for first causal trace update…',
		awaitingTarget: 'Awaiting investigation target…',
		phaseNames: { OBSERVE: 'Locate (OBSERVE)', INTERVENE: 'Verify (INTERVENE)', CONVERGE: 'Fix (CONVERGE)', BACKTRACK: 'Relocate (BACKTRACK)' },
		completionNames: { investigating: 'Investigating', modified: 'Modified · unverified', verified: 'Verified', resolved: 'Resolved', failed: 'Reopened' },
		confidenceNames: { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High' },
		hypStatusNames: { testing: 'testing', confirmed: 'confirmed', rejected: 'rejected' },
		clarStatusNames: { open: 'open', answered: 'answered', dropped: 'dropped' },
		anomalyNames: {
			no_tool_recovery: 'Tool call missing',
			wrong_tool_recovery: 'Wrong tool called',
			counterfactual_stuck: 'Stuck — counterfactual required',
			stale_hypothesis: 'Stale hypothesis',
			unsupported_high: 'HIGH confidence unsupported',
			all_rejected_backtrack: 'All hypotheses rejected — backtrack',
			converge_verify_required: 'CONVERGE without verification',
			protocol_drop: 'Leaked causal fence stripped',
			ungrounded_evidence: 'Ungrounded evidence',
			prediction_unresolved: 'Prediction left without verdict',
			bisect_suggested: 'Bisect suggested',
			parallel_hypotheses: 'Parallel hypotheses suggested',
			probe_cleanup_required: 'Probe cleanup required',
		},
		turnsUnit: 'updates',
		verifiedRatio: '{verified}/{total} files verified · proof: {req}',
		groundedEvidence: '{count} grounded observation(s)',
		killPrefix: 'Kill: ',
		lessonPrefix: 'Lesson: ',
		whyPrefix: 'Why: ',
		answerPrefix: 'Answer: ',
		activeTag: 'Active',
		pausedTag: 'Paused',
		toggleEnabled: 'Entanglement locked ON for this conversation — full causal tracing & live dashboard will run on the next message.',
		toggleDisabled: 'Entanglement lock turned OFF for this conversation.',
		toggleNoConversation: 'Open a conversation first to toggle Entanglement mode.',
		quotaIdle: 'No connected agent usage limits yet. Enable Antigravity CLI or Claude Code in Box › Models › Sign in to monitor live 5h and 7d quotas here.',
		quotaActiveIntro: 'Live 5-hour and 7-day usage limits reported by your connected CLI agents.',
		quotaResets: 'Resets {time}',
		quotaLocale: 'en-US',
	},
	'zh-cn': {
		idleHeadline: '当前尚无进行中的纠缠对话。将 Antigravity CLI 或 Claude Code 的对话切到纠缠模式后，实时因果状态会同步显示在这里。',
		sessionsIdle: '当前窗口尚未记录纠缠对话。',
		sessionsHint: '在下方点击对话，即可在总览、证据与因果图页面切换查看其实时状态。',
		phaseMeter: '排查阶段',
		confidenceMeter: '置信度',
		verificationMeter: '验证覆盖率',
		agentRow: '外部代理',
		phaseRow: '当前阶段',
		completionRow: '完成契约',
		targetRow: '调查目标',
		rootCauseRow: '定位根因',
		predictionRow: '待验预测',
		fixRow: '修复方案',
		verifyRow: '验证证据',
		recheckRow: '反向核查',
		filesRow: '修改文件',
		stagnationRow: '停滞告警',
		reasonRow: '最新推断',
		noHypotheses: '尚未记录假设',
		noEvidence: '尚未记录工具落地证据',
		noClarifications: '暂无用户澄清记录',
		noCorrections: '暂无引擎纠偏记录',
		noHistory: '暂无已归档的历史回合',
		waitingFirstTrace: '等待首次因果追踪提交…',
		awaitingTarget: '等待确立调查目标…',
		phaseNames: { OBSERVE: '定位 (OBSERVE)', INTERVENE: '验证 (INTERVENE)', CONVERGE: '修复 (CONVERGE)', BACKTRACK: '回退重定位 (BACKTRACK)' },
		completionNames: { investigating: '调查中', modified: '已修改 · 待验证', verified: '已验证', resolved: '已闭环解决', failed: '已重开' },
		confidenceNames: { LOW: '低 (LOW)', MEDIUM: '中 (MEDIUM)', HIGH: '高 (HIGH)' },
		hypStatusNames: { testing: '验证中', confirmed: '已证实', rejected: '已证伪' },
		clarStatusNames: { open: '待澄清', answered: '已澄清', dropped: '已取消' },
		anomalyNames: {
			no_tool_recovery: '缺少工具调用',
			wrong_tool_recovery: '工具类型不匹配',
			counterfactual_stuck: '进展停滞 — 需要反事实检验',
			stale_hypothesis: '假设未更新',
			unsupported_high: '高置信度缺乏落地证据',
			all_rejected_backtrack: '全部假设被证伪 — 需回退',
			converge_verify_required: '收敛前缺少必要验证',
			protocol_drop: '已剥离泄露的 causal 代码块',
			ungrounded_evidence: '证据缺乏工具支撑',
			prediction_unresolved: '预测未关闭结论',
			bisect_suggested: '建议二分缩小范围',
			parallel_hypotheses: '建议并行检验假设',
			probe_cleanup_required: '需清理临时探针',
		},
		turnsUnit: '次更新',
		verifiedRatio: '已验证 {verified}/{total} 个文件 · 证明方式：{req}',
		groundedEvidence: '{count} 条工具落地观察',
		killPrefix: '证伪条件：',
		lessonPrefix: '教训：',
		whyPrefix: '原因：',
		answerPrefix: '回复：',
		activeTag: '进行中',
		pausedTag: '已切换模式',
		toggleEnabled: '已为当前对话锁定开启纠缠模式，下一条消息将启用完整因果追踪与顶部仪表盘。',
		toggleDisabled: '已为当前对话取消纠缠模式锁定。',
		toggleNoConversation: '请先打开一个对话，再切换纠缠模式。',
		quotaIdle: '当前尚无已连接的外部代理额度。在 Box › 模型 › 账号登录 中开启 Antigravity CLI 或 Claude Code 后，5h / 7d 实时额度会同步显示在此。',
		quotaActiveIntro: '已连接外部代理（Antigravity CLI / Claude Code）实时 5h 与 7d 额度状态。',
		quotaResets: '重置：{time}',
		quotaLocale: 'zh-CN',
	},
	'zh-tw': {
		idleHeadline: '目前尚無進行中的糾纏對話。將 Antigravity CLI 或 Claude Code 的對話切到糾纏模式後，即時因果狀態會同步顯示在此。',
		sessionsIdle: '目前視窗尚未紀錄糾纏對話。',
		sessionsHint: '在下方點選對話，即可在總覽、證據與因果圖頁面切換檢視其即時狀態。',
		phaseMeter: '排查階段',
		confidenceMeter: '信心程度',
		verificationMeter: '驗證覆蓋率',
		agentRow: '外部代理',
		phaseRow: '目前階段',
		completionRow: '完成契約',
		targetRow: '調查目標',
		rootCauseRow: '定位根因',
		predictionRow: '待驗預測',
		fixRow: '修復方案',
		verifyRow: '驗證證據',
		recheckRow: '反向核查',
		filesRow: '修改檔案',
		stagnationRow: '停滯告警',
		reasonRow: '最新推斷',
		noHypotheses: '尚未紀錄假設',
		noEvidence: '尚未紀錄工具落地證據',
		noClarifications: '暫無使用者澄清紀錄',
		noCorrections: '暫無引擎糾偏紀錄',
		noHistory: '暫無已歸檔的歷史回合',
		waitingFirstTrace: '等待首次因果追蹤提交…',
		awaitingTarget: '等待確立調查目標…',
		phaseNames: { OBSERVE: '定位 (OBSERVE)', INTERVENE: '驗證 (INTERVENE)', CONVERGE: '修復 (CONVERGE)', BACKTRACK: '回退重定位 (BACKTRACK)' },
		completionNames: { investigating: '調查中', modified: '已修改 · 待驗證', verified: '已驗證', resolved: '已閉環解決', failed: '已重開' },
		confidenceNames: { LOW: '低 (LOW)', MEDIUM: '中 (MEDIUM)', HIGH: '高 (HIGH)' },
		hypStatusNames: { testing: '驗證中', confirmed: '已證實', rejected: '已證偽' },
		clarStatusNames: { open: '待澄清', answered: '已澄清', dropped: '已取消' },
		anomalyNames: {
			no_tool_recovery: '缺少工具呼叫',
			wrong_tool_recovery: '工具類型不符',
			counterfactual_stuck: '進展停滯 — 需要反事實檢驗',
			stale_hypothesis: '假設未更新',
			unsupported_high: '高信心缺乏落地證據',
			all_rejected_backtrack: '全部假設被證偽 — 需回退',
			converge_verify_required: '收斂前缺少必要驗證',
			protocol_drop: '已剝離洩漏的 causal 程式碼區塊',
			ungrounded_evidence: '證據缺乏工具支撐',
			prediction_unresolved: '預測未關閉結論',
			bisect_suggested: '建議二分縮小範圍',
			parallel_hypotheses: '建議並行檢驗假設',
			probe_cleanup_required: '需清理臨時探針',
		},
		turnsUnit: '次更新',
		verifiedRatio: '已驗證 {verified}/{total} 個檔案 · 證明方式：{req}',
		groundedEvidence: '{count} 條工具落地觀察',
		killPrefix: '證偽條件：',
		lessonPrefix: '教訓：',
		whyPrefix: '原因：',
		answerPrefix: '回覆：',
		activeTag: '進行中',
		pausedTag: '已切換模式',
		toggleEnabled: '已為目前對話鎖定開啟糾纏模式，下一則訊息將啟用完整因果追蹤與頂部儀表板。',
		toggleDisabled: '已為目前對話取消糾纏模式鎖定。',
		toggleNoConversation: '請先開啟一個對話，再切換糾纏模式。',
		quotaIdle: '目前尚無已連接的外部代理額度。在 Box › 模型 › 帳號登入 中開啟 Antigravity CLI 或 Claude Code 後，5h / 7d 即時額度會同步顯示在此。',
		quotaActiveIntro: '已連接外部代理（Antigravity CLI / Claude Code）即時 5h 與 7d 額度狀態。',
		quotaResets: '重設：{time}',
		quotaLocale: 'zh-TW',
	},
};

/** Strips control characters, collapses whitespace, and clips to Breezell's character limit. */
export function plainClip(value: string | undefined, maxChars: number): string {
	if (!value) {
		return '';
	}
	const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
	if (clean.length <= maxChars) {
		return clean;
	}
	return maxChars <= 1 ? clean.slice(0, maxChars) : `${clean.slice(0, maxChars - 1)}…`;
}

/** Multi-line plain text bounded to Breezell's `text` state limits (max 12 lines, 600 chars total). */
function plainLines(lines: readonly string[]): string {
	const cleaned = lines
		.map(line => plainClip(line, SPACE_STATE_LIMITS.textChars))
		.filter(Boolean)
		.slice(0, SPACE_STATE_LIMITS.textLines);
	return cleaned.join('\n').slice(0, SPACE_STATE_LIMITS.textChars);
}

/** Human-readable label for an Agent Bridge tile. */
export function agentDisplayName(tile: string): string {
	if (tile === 'antigravity') {
		return 'Antigravity CLI';
	}
	if (tile === 'claudeCode') {
		return 'Claude Code';
	}
	return tile;
}

/** Stable list item id bounded to 64 chars (`SPACE_STATE_LIMITS.itemIdChars`). */
export function spaceItemId(raw: string): string {
	const cleaned = plainClip(raw, SPACE_STATE_LIMITS.itemIdChars);
	return cleaned || 'item';
}

function phasePercent(phase: CausalPhase, completionStatus: string): number {
	if (completionStatus === 'resolved') {
		return 100;
	}
	switch (phase) {
		case 'CONVERGE': return completionStatus === 'verified' ? 92 : 82;
		case 'INTERVENE': return 58;
		case 'BACKTRACK': return 28;
		case 'OBSERVE':
		default: return 25;
	}
}

function confidencePercent(level: 'LOW' | 'MEDIUM' | 'HIGH'): number {
	return level === 'HIGH' ? 100 : level === 'MEDIUM' ? 66 : 33;
}

function fallbackTarget(record: CausalDashboardRecord): string {
	if (record.causal.targetHint) {
		return record.causal.targetHint;
	}
	const firstLine = record.causal.latestUserMessage.split(/\r?\n/, 1)[0]?.trim();
	if (firstLine && !isGenericContinuationText(firstLine)) {
		return firstLine;
	}
	return '';
}

function isRecord(entry: CausalDashboardRecord | DashboardCurrentView): entry is CausalDashboardRecord {
	return 'causal' in entry;
}

function viewOf(entry: CausalDashboardRecord | DashboardCurrentView): DashboardCurrentView {
	return isRecord(entry) ? toCurrentView(entry) : entry;
}

function snapshotOf(record: CausalDashboardRecord): {
	readonly snapshot: CausalSnapshot | undefined;
	readonly episode: CausalEpisode | undefined;
	readonly phase: CausalPhase;
	readonly stage: string;
	readonly confidence: { readonly level: 'LOW' | 'MEDIUM' | 'HIGH'; readonly history: readonly string[] };
	readonly completion: CausalCompletion;
	readonly target: string;
	readonly symptom: string;
	readonly doneCriteria: string;
	readonly rootCause: string;
	readonly turnCount: number;
	readonly stuckTurns: number;
} {
	const runtime = record.causal.currentRuntime;
	const snapshot = runtime?.snapshot;
	const episode = runtime?.activeEpisode;
	const rawTarget = snapshot?.target || episode?.target || '';
	const usableTarget = rawTarget && rawTarget !== 'Technical investigation' && !isGenericContinuationText(rawTarget) ? rawTarget : '';
	const target = usableTarget || fallbackTarget(record);
	const rawSymptom = snapshot?.symptom || episode?.symptom || '';
	const symptom = (rawSymptom && !isGenericContinuationText(rawSymptom) ? rawSymptom : '') || target;
	const doneCriteria = snapshot?.doneCriteria || episode?.doneCriteria || '';
	return {
		snapshot,
		episode,
		phase: snapshot?.phase ?? 'OBSERVE',
		stage: snapshot?.stage ?? 'locate',
		confidence: snapshot?.confidence ?? { level: 'LOW', history: ['LOW'] },
		completion: snapshot?.completion ?? {
			status: 'investigating',
			requiredAuthority: 'machine',
			requirement: 'diagnostics',
			modifiedArtifacts: [],
			verifiedArtifacts: [],
		},
		target,
		symptom,
		doneCriteria,
		rootCause: snapshot?.rootCause || 'UNKNOWN',
		turnCount: snapshot?.turnCount ?? 0,
		stuckTurns: snapshot?.stuckTurns ?? 0,
	};
}

function toConversationSummary(entry: CausalDashboardRecord | DashboardCurrentView): DashboardConversationSummary {
	const v = viewOf(entry);
	return {
		conversationId: v.conversationId,
		itemId: spaceItemId(v.conversationId),
		tile: v.tile,
		agentLabel: v.agentLabel,
		...(v.model ? { model: v.model } : {}),
		active: v.active,
		updatedAt: v.updatedAt,
		phase: v.phase,
		stage: v.stage,
		confidence: v.confidence.level,
		completionStatus: v.completion.status,
		target: v.target,
		rootCause: v.rootCause,
		turnCount: v.turnCount,
	};
}

function toCurrentView(record: CausalDashboardRecord): DashboardCurrentView {
	const runtime = record.causal.currentRuntime;
	const s = snapshotOf(record);
	const snap = s.snapshot;
	const edges = snap?.causalGraphEdges?.length ? snap.causalGraphEdges : parseCausalGraphEdges(snap?.causalGraph);
	return {
		conversationId: record.conversationId,
		tile: record.tile,
		agentLabel: agentDisplayName(record.tile),
		...(record.model ? { model: record.model } : {}),
		active: record.active,
		updatedAt: record.updatedAt,
		phase: s.phase,
		stage: s.stage,
		turnCount: s.turnCount,
		stuckTurns: s.stuckTurns,
		target: s.target,
		symptom: s.symptom,
		doneCriteria: s.doneCriteria,
		rootCause: s.rootCause,
		...(snap?.summaryChip ? { summaryChip: snap.summaryChip } : {}),
		...(snap?.reason ? { reason: snap.reason } : {}),
		...(snap?.recheck ? { recheck: snap.recheck } : {}),
		...(snap?.counterfactual ? { counterfactual: snap.counterfactual } : {}),
		...(snap?.mechanism ? { mechanism: snap.mechanism } : {}),
		...(snap?.fix ? { fix: snap.fix } : {}),
		...(snap?.verify ? { verify: snap.verify } : {}),
		confidence: s.confidence,
		completion: s.completion,
		...(snap?.pendingPrediction ? { pendingPrediction: snap.pendingPrediction } : {}),
		hypotheses: snap?.hypotheses ?? [],
		evidenceLog: snap?.evidenceLog ?? [],
		causalGraph: snap?.causalGraph ?? '',
		causalGraphEdges: edges,
		clarifications: record.causal.clarificationLedger.questions,
		corrections: snap?.corrections ?? [],
		editedFiles: snap?.facts.editedFiles ?? [],
		episodeHistory: (runtime?.episodeHistory ?? []).map(h => ({
			id: h.episode.id,
			target: h.episode.target,
			status: h.episode.status,
			rootCause: h.snapshot.rootCause,
			turnCount: h.snapshot.turnCount,
			phase: h.snapshot.phase,
		})),
	};
}

function evidenceIcon(tier: CausalEvidence['tier']): string {
	switch (tier) {
		case '++': return 'verified';
		case '+': return 'check';
		case '~': return 'question';
		case '-': return 'warning';
		case '--': return 'error';
	}
}

function hypothesisIcon(status: CausalHypothesis['status']): string {
	switch (status) {
		case 'confirmed': return 'pass-filled';
		case 'rejected': return 'error';
		case 'testing': return 'beaker';
	}
}

function clarificationIcon(status: ClarificationQuestion['status']): string {
	switch (status) {
		case 'answered': return 'check';
		case 'dropped': return 'circle-slash';
		case 'open': return 'comment-discussion';
	}
}

function sortedEntries<T extends { readonly active: boolean; readonly updatedAt: number }>(records: readonly T[]): T[] {
	return [...records].sort((a, b) => {
		if (a.active !== b.active) {
			return a.active ? -1 : 1;
		}
		return b.updatedAt - a.updatedAt;
	});
}

function pickSelectedEntry<T extends { readonly conversationId: string; readonly active: boolean; readonly updatedAt: number }>(records: readonly T[], selectedId: string | undefined): T | undefined {
	if (selectedId) {
		const hit = records.find(r => r.conversationId === selectedId);
		if (hit) {
			return hit;
		}
	}
	return sortedEntries(records)[0];
}

function buildQuotaSpaceBlocks(
	usageEntries: ReadonlyMap<string, TileUsageState> | undefined,
	language: LanguageKey,
	now: Date,
): {
	readonly quotaHeadline: string;
	readonly quotaMeters: readonly vscode.breezell.SpaceMeter[];
	readonly quotaRows: readonly vscode.breezell.SpaceRow[];
} {
	const t = LABELS[language] ?? LABELS.en;
	if (!usageEntries || usageEntries.size === 0) {
		return { quotaHeadline: t.quotaIdle, quotaMeters: [], quotaRows: [] };
	}
	const payload = buildUsageSurfacePayload(usageEntries, language, now, { visible: true });
	if (!payload.active || payload.tiles.length === 0) {
		return { quotaHeadline: t.quotaIdle, quotaMeters: [], quotaRows: [] };
	}
	const statusView = buildUsageStatusView(usageEntries, language, now);
	const quotaMeters: vscode.breezell.SpaceMeter[] = [];
	const quotaRows: vscode.breezell.SpaceRow[] = [];

	for (const tile of payload.tiles) {
		for (const grp of tile.groups) {
			for (const line of grp.lines) {
				const prefix = grp.groupLabel ? `${tile.shortName} · ${grp.groupLabel}` : tile.fullName;
				const label = plainClip(`${tile.shortName} · ${line.label}`, SPACE_STATE_LIMITS.labelChars);
				const detail = plainClip(
					[grp.groupLabel, `${line.usedText} (${line.leftText})`, line.resetLine].filter(Boolean).join(' · '),
					SPACE_STATE_LIMITS.meterDetailChars,
				);
				if (quotaMeters.length < SPACE_STATE_LIMITS.meters) {
					quotaMeters.push({
						label,
						percent: Math.round(Math.max(0, Math.min(100, line.percent))),
						...(detail ? { detail } : {}),
					});
				}
				if (quotaRows.length < SPACE_STATE_LIMITS.rows) {
					quotaRows.push({
						label: plainClip(prefix, SPACE_STATE_LIMITS.labelChars),
						value: plainClip(`${line.label}: ${line.usedText} · ${line.leftText}${line.resetLine ? ` · ${line.resetLine}` : ''}`, SPACE_STATE_LIMITS.valueChars),
					});
				}
			}
		}
	}

	const quotaHeadline = plainLines([
		statusView.plainText || t.quotaActiveIntro,
		payload.updatedClock ? `${t.quotaActiveIntro} (${payload.updatedClock})` : t.quotaActiveIntro,
	]);
	return { quotaHeadline, quotaMeters, quotaRows };
}

/**
 * Builds the state payload for Breezell's native Box Space (`ui.setState('entanglement', ...)`).
 * Every field is normalized and capped to Breezell's `PLUGIN_UI_DEFINITION_LIMITS`.
 */
export function buildEntanglementSpaceState(
	records: readonly (CausalDashboardRecord | DashboardCurrentView)[],
	selectedId: string | undefined,
	language: LanguageKey,
	usageEntries?: ReadonlyMap<string, TileUsageState>,
	now: Date = new Date(),
): Readonly<Record<string, vscode.breezell.SpaceState | null>> {
	const t = LABELS[language] ?? LABELS.en;
	const quotaBlocks = buildQuotaSpaceBlocks(usageEntries, language, now);
	const views = records.map(viewOf);
	const ordered = sortedEntries(views);
	const view = pickSelectedEntry(ordered, selectedId);

	if (!view) {
		return {
			headline: t.idleHeadline,
			meters: [],
			summary: [],
			hypotheses: [],
			evidence: [],
			clarifications: [],
			corrections: [],
			sessionsNote: t.sessionsIdle,
			conversations: [],
			history: [],
			...quotaBlocks,
		};
	}

	const agentText = view.model ? `${view.agentLabel} · ${view.model}` : view.agentLabel;
	const phaseText = t.phaseNames[view.phase] ?? view.phase;
	const completionText = t.completionNames[view.completion.status] ?? view.completion.status;
	const confidenceText = t.confidenceNames[view.confidence.level];
	const groundedCount = view.evidenceLog.filter(e => e.tier === '++' || e.tier === '+').length;
	const targetDisplay = view.target || t.awaitingTarget;

	const headline = plainLines([
		`${agentText} · ${phaseText} · ${confidenceText} · ${completionText}`,
		view.summaryChip ? `${view.summaryChip} — ${targetDisplay}` : targetDisplay,
		view.rootCause && !/^UNKNOWN\b/i.test(view.rootCause) ? `${t.rootCauseRow}: ${view.rootCause}` : t.waitingFirstTrace,
	]);

	const meters: vscode.breezell.SpaceMeter[] = [
		{
			label: plainClip(t.phaseMeter, SPACE_STATE_LIMITS.labelChars),
			percent: phasePercent(view.phase, view.completion.status),
			detail: plainClip(`${phaseText} · ${view.turnCount} ${t.turnsUnit}`, SPACE_STATE_LIMITS.meterDetailChars),
		},
		{
			label: plainClip(t.confidenceMeter, SPACE_STATE_LIMITS.labelChars),
			percent: confidencePercent(view.confidence.level),
			detail: plainClip(
				`${view.confidence.history.slice(-4).join(' → ')} · ${t.groundedEvidence.replace('{count}', String(groundedCount))}`,
				SPACE_STATE_LIMITS.meterDetailChars,
			),
		},
	];
	const totalFiles = view.completion.modifiedArtifacts.length;
	const verifiedFiles = view.completion.verifiedArtifacts.length;
	if (totalFiles > 0 || view.completion.status === 'resolved' || view.completion.status === 'verified') {
		const pct = view.completion.status === 'resolved'
			? 100
			: totalFiles > 0
				? Math.round((Math.min(verifiedFiles, totalFiles) / totalFiles) * 100)
				: view.completion.status === 'verified' ? 100 : 0;
		meters.push({
			label: plainClip(t.verificationMeter, SPACE_STATE_LIMITS.labelChars),
			percent: pct,
			detail: plainClip(
				t.verifiedRatio
					.replace('{verified}', String(Math.min(verifiedFiles, totalFiles)))
					.replace('{total}', String(totalFiles))
					.replace('{req}', view.completion.requirement),
				SPACE_STATE_LIMITS.meterDetailChars,
			),
		});
	}

	const summary: vscode.breezell.SpaceRow[] = [];
	const pushRow = (label: string, value: string | undefined) => {
		const l = plainClip(label, SPACE_STATE_LIMITS.labelChars);
		const v = plainClip(value, SPACE_STATE_LIMITS.valueChars);
		if (l && v && summary.length < SPACE_STATE_LIMITS.rows) {
			summary.push({ label: l, value: v });
		}
	};
	pushRow(t.agentRow, agentText);
	pushRow(t.phaseRow, `${phaseText} (${view.turnCount} ${t.turnsUnit})`);
	pushRow(t.completionRow, `${completionText} · proof: ${view.completion.requirement}${view.completion.unresolvedReason ? ` — ${view.completion.unresolvedReason}` : ''}`);
	pushRow(t.targetRow, targetDisplay);
	pushRow(t.rootCauseRow, view.rootCause);
	if (view.pendingPrediction) {
		pushRow(t.predictionRow, `${view.pendingPrediction.intervention} → ${view.pendingPrediction.prediction}`);
	}
	if (view.fix) {
		pushRow(t.fixRow, view.fix);
	}
	if (view.verify) {
		pushRow(t.verifyRow, view.verify);
	}
	if (view.recheck || view.counterfactual) {
		pushRow(t.recheckRow, view.recheck || view.counterfactual);
	}
	if (view.editedFiles.length > 0) {
		pushRow(t.filesRow, `${verifiedFiles}/${totalFiles} · ${view.editedFiles.slice(-4).join(', ')}`);
	}
	if (view.stuckTurns >= 2) {
		pushRow(t.stagnationRow, `${view.stuckTurns} ${t.turnsUnit}`);
	}
	if (view.reason) {
		pushRow(t.reasonRow, view.reason);
	}

	const hypotheses: vscode.breezell.SpaceListItem[] = view.hypotheses.length > 0
		? view.hypotheses.slice(0, SPACE_STATE_LIMITS.listItems).map((h, i) => ({
			id: spaceItemId(`hyp-${h.id}-${i}`),
			title: plainClip(`${h.id} [${t.hypStatusNames[h.status]}] ${h.description}`, SPACE_STATE_LIMITS.itemTitleChars),
			...(h.status === 'rejected' && h.lesson
				? { detail: plainClip(`${t.lessonPrefix}${h.lesson}`, SPACE_STATE_LIMITS.itemDetailChars) }
				: h.killCriterion
					? { detail: plainClip(`${t.killPrefix}${h.killCriterion}`, SPACE_STATE_LIMITS.itemDetailChars) }
					: {}),
			icon: hypothesisIcon(h.status),
		}))
		: [{ id: 'hyp-empty', title: plainClip(t.noHypotheses, SPACE_STATE_LIMITS.itemTitleChars), icon: 'beaker' }];

	const evidence: vscode.breezell.SpaceListItem[] = view.evidenceLog.length > 0
		? [...view.evidenceLog].reverse().slice(0, SPACE_STATE_LIMITS.listItems).map((e, i) => ({
			id: spaceItemId(`ev-${e.turn}-${i}`),
			title: plainClip(`[${e.tier} · t${e.turn}${e.sourceTool ? ` · @${e.sourceTool}` : ''}] ${e.content}`, SPACE_STATE_LIMITS.itemTitleChars),
			detail: plainClip(e.content, SPACE_STATE_LIMITS.itemDetailChars),
			icon: evidenceIcon(e.tier),
		}))
		: [{ id: 'ev-empty', title: plainClip(t.noEvidence, SPACE_STATE_LIMITS.itemTitleChars), icon: 'info' }];

	const clarifications: vscode.breezell.SpaceListItem[] = view.clarifications.length > 0
		? view.clarifications.slice(0, SPACE_STATE_LIMITS.listItems).map((q, i) => ({
			id: spaceItemId(`clar-${q.id}-${i}`),
			title: plainClip(`${q.id} [${t.clarStatusNames[q.status]}] ${q.question}`, SPACE_STATE_LIMITS.itemTitleChars),
			...(q.answer
				? { detail: plainClip(`${t.answerPrefix}${q.answer}`, SPACE_STATE_LIMITS.itemDetailChars) }
				: q.why
					? { detail: plainClip(`${t.whyPrefix}${q.why}`, SPACE_STATE_LIMITS.itemDetailChars) }
					: {}),
			icon: clarificationIcon(q.status),
		}))
		: [{ id: 'clar-empty', title: plainClip(t.noClarifications, SPACE_STATE_LIMITS.itemTitleChars), icon: 'comment-discussion' }];

	const corrections: vscode.breezell.SpaceListItem[] = view.corrections.length > 0
		? [...view.corrections].reverse().slice(0, SPACE_STATE_LIMITS.listItems).map((c, i) => ({
			id: spaceItemId(`corr-${c.turn}-${i}`),
			title: plainClip(`[t${c.turn}] ${t.anomalyNames[c.kind] ?? c.kind}`, SPACE_STATE_LIMITS.itemTitleChars),
			detail: plainClip(c.summary, SPACE_STATE_LIMITS.itemDetailChars),
			icon: CAUSAL_ANOMALY_POLICIES[c.kind]?.classification === 'blocking' ? 'shield' : 'info',
		}))
		: [{ id: 'corr-empty', title: plainClip(t.noCorrections, SPACE_STATE_LIMITS.itemTitleChars), icon: 'pass' }];

	const conversations: vscode.breezell.SpaceListItem[] = ordered.slice(0, SPACE_STATE_LIMITS.listItems).map(r => {
		const item = toConversationSummary(r);
		const isSelected = r.conversationId === view.conversationId;
		const statusTag = r.active ? t.activeTag : t.pausedTag;
		return {
			id: item.itemId,
			title: plainClip(`${isSelected ? '● ' : ''}${item.target || t.awaitingTarget}`, SPACE_STATE_LIMITS.itemTitleChars),
			detail: plainClip(
				`${item.agentLabel} · ${statusTag} · ${t.phaseNames[item.phase]} · ${t.confidenceNames[item.confidence]} · ${item.turnCount} ${t.turnsUnit}`,
				SPACE_STATE_LIMITS.itemDetailChars,
			),
			icon: isSelected ? 'star-full' : r.active ? 'pulse' : 'history',
		};
	});

	const history: vscode.breezell.SpaceListItem[] = view.episodeHistory.length > 0
		? [...view.episodeHistory].reverse().slice(0, SPACE_STATE_LIMITS.listItems).map((ep, i) => ({
			id: spaceItemId(`ep-${i}-${ep.id}`),
			title: plainClip(`[${t.completionNames[ep.status] ?? ep.status}] ${ep.target}`, SPACE_STATE_LIMITS.itemTitleChars),
			detail: plainClip(`${ep.rootCause} · ${ep.turnCount} ${t.turnsUnit}`, SPACE_STATE_LIMITS.itemDetailChars),
			icon: ep.status === 'resolved' ? 'pass-filled' : 'history',
		}))
		: [{ id: 'ep-empty', title: plainClip(t.noHistory, SPACE_STATE_LIMITS.itemTitleChars), icon: 'history' }];

	return {
		headline,
		meters: meters.slice(0, SPACE_STATE_LIMITS.meters),
		summary,
		hypotheses,
		evidence,
		clarifications,
		corrections,
		sessionsNote: plainClip(t.sessionsHint, SPACE_STATE_LIMITS.textChars),
		conversations,
		history,
		...quotaBlocks,
	};
}

const GEMINI_ONLY_SET: ReadonlySet<string> = new Set(['antigravity']);

function buildGeminiQuotaForView(
	targetView: DashboardCurrentView | undefined,
	usageEntries: ReadonlyMap<string, TileUsageState> | undefined,
	language: LanguageKey,
	now: Date,
	selectedModel?: SelectedModelSnapshot,
): {
	readonly quotaSummary?: { readonly text: string; readonly severity: 'normal' | 'warning' | 'error' };
	readonly quotaWidget?: DashboardQuotaWidget;
} {
	if (!targetView || !usageEntries?.size) {
		return {};
	}
	// Show quota ONLY when an Antigravity CLI (Gemini CLI) model is selected / active on this conversation.
	const pickerRejectedGemini = selectedModel?.knownFromPicker === true && (
		selectedModel.source === 'otherProvider'
		|| (selectedModel.source === 'explicitPlugin' && selectedModel.tile !== 'antigravity')
		|| (!selectedModel.source && selectedModel.tile !== 'antigravity')
	);
	if (pickerRejectedGemini) {
		return {};
	}
	const isGeminiConv = targetView.tile === 'antigravity'
		|| (targetView.tile === 'agentBridge' && (selectedModel?.tile === 'antigravity' || (!selectedModel?.knownFromPicker && usageEntries.get('antigravity')?.connected === true)));
	if (!isGeminiConv) {
		return {};
	}
	const activeModelId = (selectedModel?.tile === 'antigravity' ? selectedModel.modelId : undefined) ?? targetView.model;
	const statusView = buildUsageStatusView(usageEntries, language, now, {
		onlyTiles: GEMINI_ONLY_SET,
		...(activeModelId ? { activeModelId } : {}),
	});
	const surfacePayload = buildUsageSurfacePayload(usageEntries, language, now, {
		visible: true,
		onlyTiles: GEMINI_ONLY_SET,
		...(activeModelId ? { activeModelId } : {}),
	});
	const tileCard = surfacePayload.tiles[0];
	return {
		...(statusView.visible && statusView.plainText ? { quotaSummary: { text: statusView.plainText, severity: statusView.severity } } : {}),
		...(tileCard ? { quotaWidget: { ...tileCard, ...(surfacePayload.updatedClock ? { updatedClock: surfacePayload.updatedClock } : {}) } } : {}),
	};
}

/**
 * Builds the message payload sent to `media/entanglement-dashboard.html`.
 * In `'bar'` mode (`chat.messages.top`), returns `{ active: false }` unless that exact conversation
 * is currently an active Agent Bridge Entanglement session — allowing the bar to collapse to 0px.
 */
export function buildDashboardPayload(
	surfaceMode: 'bar' | 'space',
	surfaceConversationId: string | undefined,
	records: readonly (CausalDashboardRecord | DashboardCurrentView)[],
	selectedId: string | undefined,
	language: LanguageKey,
	usageEntries?: ReadonlyMap<string, TileUsageState>,
	now: Date = new Date(),
	selectedModel?: SelectedModelSnapshot,
): DashboardSurfacePayload {
	const views = records.map(viewOf);
	if (surfaceMode === 'bar') {
		const matched = surfaceConversationId ? views.find(r => r.conversationId === surfaceConversationId) : undefined;
		if (!matched || !matched.active) {
			return {
				surfaceMode: 'bar',
				active: false,
				language,
				conversationId: surfaceConversationId ?? null,
				selectedConversationId: null,
				current: null,
			};
		}
		const geminiQuota = buildGeminiQuotaForView(matched, usageEntries, language, now, selectedModel);
		return {
			surfaceMode: 'bar',
			active: true,
			language,
			conversationId: matched.conversationId,
			selectedConversationId: matched.conversationId,
			current: matched,
			...geminiQuota,
		};
	}

	const ordered = sortedEntries(views);
	const selected = pickSelectedEntry(ordered, selectedId);
	const geminiQuota = buildGeminiQuotaForView(selected, usageEntries, language, now, selectedModel);
	return {
		surfaceMode: 'space',
		active: Boolean(selected),
		language,
		conversationId: selected?.conversationId ?? null,
		selectedConversationId: selected?.conversationId ?? null,
		current: selected ?? null,
		conversations: ordered.slice(0, SPACE_STATE_LIMITS.listItems).map(toConversationSummary),
		...geminiQuota,
	};
}

interface SharedDashboardEntry {
	readonly view: DashboardCurrentView;
	readonly sessionId?: string;
}

interface SharedDashboardFile {
	readonly version: 1;
	readonly entries: Record<string, SharedDashboardEntry>;
	readonly pins?: Record<string, EntanglementPin>;
}

interface TrackedSurface {
	readonly surface: vscode.breezell.PluginSurface;
	readonly mode: 'bar' | 'space';
	conversationId: string | undefined;
	readonly disposables: vscode.Disposable[];
}

type BreezellDashboardUi = {
	readonly onDidOpenSurface?: vscode.Event<vscode.breezell.PluginSurface>;
	setState?(spaceId: string, values: Readonly<Record<string, vscode.breezell.SpaceState | null>>): Thenable<void>;
};

export interface CausalDashboardHubOptions {
	readonly debounceMs?: number;
	readonly now?: () => number;
	/** Global plugin storage folder shared across all Breezell windows for cross-window & reload dashboard sync. */
	readonly storageDir?: string;
}

/**
 * Coordinates live CausalSession streams across all Agent Bridge tiles (Antigravity CLI, Claude Code)
 * and keeps both the Box Entanglement Space and open HTML dashboard surfaces in sync across windows.
 */
export class CausalDashboardHub implements vscode.Disposable {
	private readonly records = new Map<string, CausalDashboardRecord>();
	private readonly remoteEntries = new Map<string, SharedDashboardEntry>();
	private readonly dirtyRemoteIds = new Set<string>();
	private readonly removedIds = new Set<string>();
	private readonly pins = new Map<string, EntanglementPin>();
	private readonly dirtyPinIds = new Set<string>();
	private readonly clearedPinIds = new Set<string>();
	private usageEntries: ReadonlyMap<string, TileUsageState> = new Map();
	private selectedModel: SelectedModelSnapshot | undefined;
	private onRefreshUsageFn: (() => void | Promise<void>) | undefined;
	private readonly surfaces = new Set<TrackedSurface>();
	private readonly listeners: vscode.Disposable[] = [];
	private readonly debounceMs: number;
	private readonly nowFn: () => number;
	private readonly sharedFile: string | undefined;
	private watcher: fs.FSWatcher | undefined;
	private watchTimer: ReturnType<typeof setTimeout> | undefined;
	private lastDiskRaw: string | undefined;
	private selectedId: string | undefined;
	private lastBarConversationId: string | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	/** Last payloads sent, as JSON: an unchanged one is not sent again (no IPC, no re-render of the panel). */
	private lastSpaceState: string | undefined;
	private readonly lastSurfacePayload = new Map<TrackedSurface, string>();
	/** Cross-window file writes are synchronous: at most one a second while a reply streams (the last change always written). */
	private persistTimer: ReturnType<typeof setTimeout> | undefined;
	private lastPersistAt = 0;
	private pendingPersist = false;

	constructor(options?: CausalDashboardHubOptions) {
		this.debounceMs = options?.debounceMs ?? 30;
		this.nowFn = options?.now ?? (() => Date.now());
		this.sharedFile = options?.storageDir ? path.join(options.storageDir, SHARED_DASHBOARD_FILE) : undefined;
		if (this.sharedFile) {
			this.syncFromDisk();
			this.startWatching(options!.storageDir!);
		}

		const ui = this.uiApi();
		if (typeof ui?.onDidOpenSurface === 'function') {
			this.listeners.push(ui.onDidOpenSurface(surface => this.attachSurface(surface)));
		}
		const languageChanged = vscode.breezell?.onDidChangeLanguage;
		if (typeof languageChanged === 'function') {
			this.listeners.push(languageChanged(() => {
				if (!this.disposed) {
					this.flush(false);
				}
			}));
		}
		// Hydrate Box › Entanglement Space immediately when cross-window records already exist on disk.
		if (this.remoteEntries.size > 0) {
			this.flush(false);
		}
	}

	/** Registers or refreshes an Entanglement conversation and binds live state-change notifications. */
	upsert(conversationId: string, info: {
		readonly tile: string;
		readonly model?: string;
		readonly sessionId?: string;
		readonly causal: CausalSession;
		readonly active?: boolean;
	}): void {
		if (this.disposed) {
			return;
		}
		this.removedIds.delete(conversationId);
		const existing = this.records.get(conversationId);
		if (existing && existing.causal !== info.causal) {
			existing.causal.setOnChange(undefined);
		}
		const record: CausalDashboardRecord = {
			conversationId,
			tile: info.tile,
			...(info.model ? { model: info.model } : existing?.model ? { model: existing.model } : {}),
			...(info.sessionId ? { sessionId: info.sessionId } : existing?.sessionId ? { sessionId: existing.sessionId } : {}),
			active: info.active ?? true,
			updatedAt: this.nowFn(),
			causal: info.causal,
		};
		this.records.set(conversationId, record);
		if (this.records.size > MAX_RECORDS) {
			const oldestKey = this.records.keys().next().value;
			if (oldestKey && oldestKey !== conversationId) {
				this.records.get(oldestKey)?.causal.setOnChange(undefined);
				this.records.delete(oldestKey);
				if (this.selectedId === oldestKey) {
					this.selectedId = undefined;
				}
			}
		}
		if (record.active) {
			this.selectedId = conversationId;
		}
		info.causal.setOnChange(() => {
			if (!this.disposed) {
				record.updatedAt = this.nowFn();
				this.scheduleFlush();
			}
		});
		this.scheduleFlush();
	}

	/** Marks a conversation active or inactive (e.g. switched out of Entanglement back to Agent/Chat/Plan). */
	setActive(conversationId: string, active: boolean): void {
		if (this.disposed) {
			return;
		}
		const record = this.records.get(conversationId);
		if (record) {
			if (record.active === active) {
				return;
			}
			record.active = active;
			record.updatedAt = this.nowFn();
			this.scheduleFlush();
			return;
		}
		const remote = this.remoteEntries.get(conversationId);
		if (remote && remote.view.active !== active) {
			this.remoteEntries.set(conversationId, { ...remote, view: { ...remote.view, active, updatedAt: this.nowFn() } });
			this.dirtyRemoteIds.add(conversationId);
			this.scheduleFlush();
		}
	}

	/** Associates a CLI session id with a conversation once assigned so deletion cleanup can match it. */
	updateSession(conversationId: string, sessionId: string | undefined): void {
		if (this.disposed || !sessionId) {
			return;
		}
		const record = this.records.get(conversationId);
		if (record) {
			record.sessionId = sessionId;
			this.persistShared();
		}
	}

	/** Removes dashboard records for conversations deleted in Breezell. */
	removeBySessions(tile: string, sessions: readonly string[]): void {
		if (this.disposed || sessions.length === 0) {
			return;
		}
		const dropped = new Set(sessions);
		let changed = false;
		for (const [id, record] of this.records) {
			if (record.tile === tile && record.sessionId && dropped.has(record.sessionId)) {
				record.causal.setOnChange(undefined);
				this.records.delete(id);
				this.removedIds.add(id);
				this.pins.delete(id);
				this.dirtyPinIds.delete(id);
				this.clearedPinIds.add(id);
				if (this.selectedId === id) {
					this.selectedId = undefined;
				}
				changed = true;
			}
		}
		for (const [id, entry] of this.remoteEntries) {
			if (entry.view.tile === tile && entry.sessionId && dropped.has(entry.sessionId)) {
				this.remoteEntries.delete(id);
				this.removedIds.add(id);
				this.pins.delete(id);
				this.dirtyPinIds.delete(id);
				this.clearedPinIds.add(id);
				if (this.selectedId === id) {
					this.selectedId = undefined;
				}
				changed = true;
			}
		}
		if (changed) {
			this.flush(true);
		}
	}

	/** Selects which conversation the Box Space & Graph page inspect (accepts raw conversationId or clipped itemId). */
	select(conversationOrItemId: string | { readonly item?: string } | undefined): void {
		if (this.disposed) {
			return;
		}
		this.syncFromDisk();
		const raw = typeof conversationOrItemId === 'string' ? conversationOrItemId : conversationOrItemId?.item;
		if (!raw) {
			return;
		}
		const allIds = [...new Set([...this.records.keys(), ...this.remoteEntries.keys()])];
		const matched = allIds.includes(raw) ? raw : allIds.find(id => spaceItemId(id) === raw);
		if (matched) {
			this.selectedId = matched;
			this.flush(false);
		}
	}

	/** Immediately syncs cross-window state and pushes the latest state to the Box Space and every open HTML surface. */
	refresh(): void {
		if (!this.disposed) {
			this.syncFromDisk();
			// An explicit refresh redraws everything, even what looks unchanged.
			this.lastSpaceState = undefined;
			this.lastSurfacePayload.clear();
			this.flush(false);
		}
	}

	/** Binds a live usage-refresh callback for the top-bar Quota tab's inline Refresh button. */
	setOnRefreshUsage(fn: (() => void | Promise<void>) | undefined): void {
		this.onRefreshUsageFn = fn;
	}

	/** Syncs live 5h/7d usage snapshots & current picker model into the Box Space Quota page and Entanglement top bar header. */
	setUsageEntries(entries: ReadonlyMap<string, TileUsageState>, selectedModel?: SelectedModelSnapshot): void {
		if (this.disposed) {
			return;
		}
		this.usageEntries = new Map(entries);
		if (selectedModel !== undefined) {
			this.selectedModel = selectedModel;
		}
		this.scheduleFlush(false);
	}

	/** True when `conversationId` currently has an active Entanglement session or ON pin. */
	isEntangledConversation(conversationId: string | undefined): boolean {
		if (this.disposed || !conversationId) {
			return false;
		}
		const pin = this.pins.get(conversationId);
		if (pin && pin.updatedAt >= this.nowFn() - SHARED_STALE_MS) {
			return pin.enabled;
		}
		const local = this.records.get(conversationId);
		if (local) {
			return local.active;
		}
		const remote = this.remoteEntries.get(conversationId);
		return Boolean(remote?.view.active);
	}

	/**
	 * Reads the cross-window Entanglement pin for a conversation (`syncFromDisk` first so a background
	 * project window sees a pin written moments earlier in another window without waiting on `fs.watch`).
	 */
	getEntanglementPin(conversationId: string): EntanglementPin | undefined {
		if (this.disposed || !conversationId) {
			return undefined;
		}
		this.syncFromDisk();
		const pin = this.pins.get(conversationId);
		if (!pin || pin.updatedAt < this.nowFn() - SHARED_STALE_MS) {
			return undefined;
		}
		return pin;
	}

	/** Clears a stored cross-window Entanglement pin (e.g. when a newer explicit mode-picker choice supersedes an OFF pin). */
	clearEntanglementPin(conversationId: string): void {
		if (this.disposed || !conversationId) {
			return;
		}
		if (!this.pins.has(conversationId) && !this.dirtyPinIds.has(conversationId)) {
			return;
		}
		this.pins.delete(conversationId);
		this.dirtyPinIds.delete(conversationId);
		this.clearedPinIds.add(conversationId);
		this.persistShared();
	}

	/**
	 * Toggles the cross-window Entanglement pin for the given conversation (invoked from `chat.input.toolbar`,
	 * `/entanglement` slash command, or Command Palette). Immediately shows or hides the top Entanglement bar
	 * across windows and ensures headless/background project windows honor Entanglement on the next turn.
	 */
	toggleEntanglement(arg?: string | { readonly conversationId?: string }, options?: { readonly silent?: boolean }): boolean | undefined {
		if (this.disposed) {
			return undefined;
		}
		this.syncFromDisk();
		const raw = typeof arg === 'string'
			? arg.trim()
			: typeof arg?.conversationId === 'string'
				? arg.conversationId.trim()
				: '';
		const conversationId = raw || this.lastBarConversationId || this.selectedId || '';
		const t = LABELS[this.language()] ?? LABELS.en;
		if (!conversationId) {
			if (!options?.silent) {
				void vscode.window?.showInformationMessage?.(t.toggleNoConversation);
			}
			return undefined;
		}
		const existingPin = this.pins.get(conversationId);
		const record = this.records.get(conversationId);
		const remote = this.remoteEntries.get(conversationId);
		const currentlyOn = existingPin ? existingPin.enabled : Boolean(record?.active || remote?.view.active);
		const nextEnabled = !currentlyOn;
		const now = this.nowFn();

		this.clearedPinIds.delete(conversationId);
		this.pins.set(conversationId, { enabled: nextEnabled, updatedAt: now });
		this.dirtyPinIds.add(conversationId);

		if (nextEnabled) {
			this.removedIds.delete(conversationId);
			if (record) {
				record.active = true;
				record.updatedAt = now;
			} else if (remote) {
				this.remoteEntries.set(conversationId, { ...remote, view: { ...remote.view, active: true, updatedAt: now } });
				this.dirtyRemoteIds.add(conversationId);
			} else {
				this.remoteEntries.set(conversationId, { view: this.pinnedPlaceholderView(conversationId, now) });
				this.dirtyRemoteIds.add(conversationId);
			}
			this.selectedId = conversationId;
		} else {
			if (record) {
				record.active = false;
				record.updatedAt = now;
			}
			if (remote) {
				this.remoteEntries.set(conversationId, { ...remote, view: { ...remote.view, active: false, updatedAt: now } });
				this.dirtyRemoteIds.add(conversationId);
			}
		}

		this.flush(true);
		if (!options?.silent) {
			void vscode.window?.showInformationMessage?.(nextEnabled ? t.toggleEnabled : t.toggleDisabled);
		}
		return nextEnabled;
	}

	private pinnedPlaceholderView(conversationId: string, updatedAt: number): DashboardCurrentView {
		return {
			conversationId,
			tile: 'agentBridge',
			agentLabel: 'Agent Bridge',
			active: true,
			updatedAt,
			phase: 'OBSERVE',
			stage: 'locate',
			turnCount: 0,
			stuckTurns: 0,
			target: '',
			symptom: '',
			doneCriteria: '',
			rootCause: 'UNKNOWN',
			confidence: { level: 'LOW', history: ['LOW'] },
			completion: {
				status: 'investigating',
				requiredAuthority: 'machine',
				requirement: 'diagnostics',
				modifiedArtifacts: [],
				verifiedArtifacts: [],
			},
			hypotheses: [],
			evidenceLog: [],
			causalGraph: '',
			causalGraphEdges: [],
			clarifications: [],
			corrections: [],
			editedFiles: [],
			episodeHistory: [],
		};
	}

	private allViews(): DashboardCurrentView[] {
		const merged = new Map<string, DashboardCurrentView>();
		const cutoff = this.nowFn() - SHARED_STALE_MS;
		for (const [id, entry] of this.remoteEntries) {
			if (entry.view.updatedAt >= cutoff) {
				merged.set(id, entry.view);
			}
		}
		for (const [id, record] of this.records) {
			const existing = merged.get(id);
			if (!existing || record.updatedAt >= existing.updatedAt) {
				merged.set(id, toCurrentView(record));
			}
		}
		return [...merged.values()];
	}

	private startWatching(storageDir: string): void {
		try {
			fs.mkdirSync(storageDir, { recursive: true });
			this.watcher = fs.watch(storageDir, (_event, filename) => {
				if (this.disposed || (filename && filename !== SHARED_DASHBOARD_FILE)) {
					return;
				}
				if (this.watchTimer) {
					return;
				}
				this.watchTimer = setTimeout(() => {
					this.watchTimer = undefined;
					if (!this.disposed && this.syncFromDisk()) {
						this.flush(false);
					}
				}, 50);
			});
			this.watcher.unref?.();
		} catch {
			// Fall back cleanly to on-demand syncFromDisk() on surface events and refresh().
		}
	}

	/** Reads shared cross-window dashboard snapshots if changed on disk; returns true when remote views changed. */
	private syncFromDisk(): boolean {
		if (!this.sharedFile) {
			return false;
		}
		try {
			const raw = fs.readFileSync(this.sharedFile, 'utf8');
			if (raw === this.lastDiskRaw) {
				return false;
			}
			const parsed = JSON.parse(raw) as Partial<SharedDashboardFile>;
			if (parsed?.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') {
				return false;
			}
			this.lastDiskRaw = raw;
			this.remoteEntries.clear();
			const cutoff = this.nowFn() - SHARED_STALE_MS;
			for (const [id, entry] of Object.entries(parsed.entries)) {
				if (entry?.view && typeof entry.view.conversationId === 'string' && typeof entry.view.updatedAt === 'number' && entry.view.updatedAt >= cutoff && !this.removedIds.has(id)) {
					this.remoteEntries.set(id, entry);
					const local = this.records.get(id);
					if (local && entry.view.updatedAt > local.updatedAt && entry.view.active !== local.active) {
						local.active = entry.view.active;
						local.updatedAt = entry.view.updatedAt;
					}
				}
			}
			const nextPins = new Map<string, EntanglementPin>();
			if (parsed.pins && typeof parsed.pins === 'object') {
				for (const [id, pin] of Object.entries(parsed.pins)) {
					if (pin && typeof pin.enabled === 'boolean' && typeof pin.updatedAt === 'number' && pin.updatedAt >= cutoff && !this.clearedPinIds.has(id)) {
						nextPins.set(id, pin);
					}
				}
			}
			for (const id of this.dirtyPinIds) {
				const localPin = this.pins.get(id);
				const diskPin = nextPins.get(id);
				if (localPin && (!diskPin || localPin.updatedAt >= diskPin.updatedAt)) {
					nextPins.set(id, localPin);
				}
			}
			this.pins.clear();
			for (const [id, pin] of nextPins) {
				this.pins.set(id, pin);
			}
			return true;
		} catch {
			return false;
		}
	}

	/** Atomically merges this window's records into the shared cross-window dashboard snapshot file. */
	private persistShared(): void {
		if (!this.sharedFile) {
			return;
		}
		try {
			const entries = new Map<string, SharedDashboardEntry>();
			const pins = new Map<string, EntanglementPin>();
			const cutoff = this.nowFn() - SHARED_STALE_MS;
			if (fs.existsSync(this.sharedFile)) {
				try {
					const disk = JSON.parse(fs.readFileSync(this.sharedFile, 'utf8')) as Partial<SharedDashboardFile>;
					if (disk?.version === 1 && disk.entries && typeof disk.entries === 'object') {
						for (const [id, entry] of Object.entries(disk.entries)) {
							if (entry?.view && typeof entry.view.updatedAt === 'number' && entry.view.updatedAt >= cutoff && !this.removedIds.has(id)) {
								entries.set(id, entry);
							}
						}
					}
					if (disk?.version === 1 && disk.pins && typeof disk.pins === 'object') {
						for (const [id, pin] of Object.entries(disk.pins)) {
							if (pin && typeof pin.enabled === 'boolean' && typeof pin.updatedAt === 'number' && pin.updatedAt >= cutoff && !this.clearedPinIds.has(id)) {
								pins.set(id, pin);
							}
						}
					}
				} catch {
					// Ignore malformed prior file; rewrite fresh.
				}
			}
			for (const id of this.dirtyRemoteIds) {
				const entry = this.remoteEntries.get(id);
				if (entry && !this.removedIds.has(id)) {
					const prev = entries.get(id);
					if (!prev || entry.view.updatedAt >= prev.view.updatedAt) {
						entries.set(id, entry);
					}
				}
			}
			for (const [id, record] of this.records) {
				const prev = entries.get(id);
				if (!prev || record.updatedAt >= prev.view.updatedAt) {
					entries.set(id, { view: toCurrentView(record), ...(record.sessionId ? { sessionId: record.sessionId } : {}) });
				}
			}
			for (const id of this.dirtyPinIds) {
				const pin = this.pins.get(id);
				if (pin && !this.clearedPinIds.has(id)) {
					const prev = pins.get(id);
					if (!prev || pin.updatedAt >= prev.updatedAt) {
						pins.set(id, pin);
					}
				}
			}
			const trimmed = [...entries.entries()]
				.sort((a, b) => b[1].view.updatedAt - a[1].view.updatedAt)
				.slice(0, MAX_SHARED_RECORDS);
			const trimmedPins = [...pins.entries()]
				.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
				.slice(0, MAX_SHARED_PINS);
			const payload: SharedDashboardFile = {
				version: 1,
				entries: Object.fromEntries(trimmed),
				...(trimmedPins.length ? { pins: Object.fromEntries(trimmedPins) } : {}),
			};
			const serialized = JSON.stringify(payload);
			fs.mkdirSync(path.dirname(this.sharedFile), { recursive: true });
			const tmp = `${this.sharedFile}.tmp.${process.pid}.${Date.now()}`;
			fs.writeFileSync(tmp, serialized, 'utf8');
			try {
				fs.renameSync(tmp, this.sharedFile);
			} catch {
				try {
					fs.writeFileSync(this.sharedFile, serialized, 'utf8');
				} finally {
					try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
				}
			}
			this.lastDiskRaw = serialized;
			this.dirtyRemoteIds.clear();
			this.removedIds.clear();
			this.dirtyPinIds.clear();
			this.clearedPinIds.clear();
		} catch {
			// Cross-window persistence is best-effort and must never fail a turn.
		}
	}

	private attachSurface(surface: vscode.breezell.PluginSurface): void {
		if (this.disposed) {
			return;
		}
		const mode: 'bar' | 'space' | undefined = surface.surfaceId === ENTANGLEMENT_BAR_SURFACE_ID
			? 'bar'
			: surface.surfaceId === ENTANGLEMENT_GRAPH_SURFACE_ID
				? 'space'
				: undefined;
		if (!mode) {
			return;
		}
		this.syncFromDisk();
		const initialConv = typeof surface.context?.conversationId === 'string' && surface.context.conversationId
			? surface.context.conversationId
			: undefined;
		if (mode === 'bar' && initialConv) {
			this.lastBarConversationId = initialConv;
		}
		const tracked: TrackedSurface = { surface, mode, conversationId: initialConv, disposables: [] };
		this.surfaces.add(tracked);

		if (typeof surface.onDidReceiveMessage === 'function') {
			tracked.disposables.push(surface.onDidReceiveMessage(raw => {
				if (this.disposed || !raw || typeof raw !== 'object') {
					return;
				}
				const msg = raw as Record<string, unknown>;
				if (msg.type === 'ready') {
					this.syncFromDisk();
					this.pushSurface(tracked, undefined, undefined, undefined, true);
				} else if (msg.type === 'surface.context') {
					const nextConv = typeof msg.conversationId === 'string' && msg.conversationId ? msg.conversationId : undefined;
					if (nextConv !== tracked.conversationId) {
						tracked.conversationId = nextConv;
					}
					if (tracked.mode === 'bar' && nextConv) {
						this.lastBarConversationId = nextConv;
					}
					this.syncFromDisk();
					this.pushSurface(tracked, undefined, undefined, undefined, true);
				} else if (msg.type === 'selectConversation' && typeof msg.conversationId === 'string') {
					this.select(msg.conversationId);
				} else if (msg.type === 'refresh') {
					this.refresh();
				} else if (msg.type === 'refreshUsage') {
					if (this.onRefreshUsageFn) {
						void Promise.resolve(this.onRefreshUsageFn()).catch(() => undefined);
					}
				}
			}));
		}
		if (typeof surface.onDidClose === 'function') {
			tracked.disposables.push(surface.onDidClose(() => {
				this.detachSurface(tracked);
			}));
		}

		this.pushSurface(tracked);
	}

	private detachSurface(tracked: TrackedSurface): void {
		this.surfaces.delete(tracked);
		this.lastSurfacePayload.delete(tracked);
		for (const d of tracked.disposables) {
			d.dispose();
		}
		tracked.disposables.length = 0;
	}

	private scheduleFlush(persist = true): void {
		if (this.disposed) {
			return;
		}
		if (this.debounceMs <= 0) {
			this.flush(persist);
			return;
		}
		// A change to be written joins a flush already scheduled for display only (it is not dropped).
		this.pendingPersist = this.pendingPersist || persist;
		if (this.timer) {
			return;
		}
		this.timer = setTimeout(() => {
			this.timer = undefined;
			const writeIt = this.pendingPersist;
			this.pendingPersist = false;
			if (!this.disposed) {
				this.flush(writeIt);
			}
		}, this.debounceMs);
	}

	private flush(persist = false): void {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		if (this.disposed) {
			return;
		}
		if (persist) {
			this.schedulePersist();
		}
		const all = this.allViews();
		const lang = this.language();
		const now = new Date(this.nowFn());
		const ui = this.uiApi();
		if (typeof ui?.setState === 'function') {
			const state = buildEntanglementSpaceState(all, this.selectedId, lang, this.usageEntries, now);
			const json = JSON.stringify(state);
			if (json !== this.lastSpaceState) {
				this.lastSpaceState = json;
				Promise.resolve(ui.setState(ENTANGLEMENT_SPACE_ID, state)).catch(error => {
					this.lastSpaceState = undefined;
					console.warn(`[Agent Bridge] entanglement space state was not taken: ${error?.message ?? error}`);
				});
			}
		}
		for (const tracked of this.surfaces) {
			this.pushSurface(tracked, all, lang, now);
		}
	}

	/** Writes the cross-window file now, or once the last write is a second old (the latest state is always written). */
	private schedulePersist(): void {
		if (this.debounceMs <= 0) {
			this.persistShared();
			return;
		}
		const wait = 1_000 - (Date.now() - this.lastPersistAt);
		if (wait <= 0 && !this.persistTimer) {
			this.lastPersistAt = Date.now();
			this.persistShared();
			return;
		}
		if (!this.persistTimer) {
			this.persistTimer = setTimeout(() => {
				this.persistTimer = undefined;
				this.lastPersistAt = Date.now();
				this.persistShared();
			}, Math.max(wait, 0));
			this.persistTimer.unref?.();
		}
	}

	private pushSurface(tracked: TrackedSurface, all = this.allViews(), lang = this.language(), now = new Date(this.nowFn()), force = false): void {
		const payload = buildDashboardPayload(tracked.mode, tracked.conversationId, all, this.selectedId, lang, this.usageEntries, now, this.selectedModel);
		const json = JSON.stringify(payload);
		if (!force && this.lastSurfacePayload.get(tracked) === json) {
			return;
		}
		this.lastSurfacePayload.set(tracked, json);
		Promise.resolve(tracked.surface.postMessage({ type: 'entanglement.state', payload })).catch(() => {
			this.lastSurfacePayload.delete(tracked);
			// Surface may already be closing; onDidClose will clean it up.
		});
	}

	private uiApi(): BreezellDashboardUi | undefined {
		return (vscode.breezell as unknown as { ui?: BreezellDashboardUi } | undefined)?.ui;
	}

	private language(): LanguageKey {
		return languageKey(vscode.breezell?.language || vscode.env.language);
	}

	dispose(): void {
		// The last change of a streaming reply is written before the window goes (other windows still read it).
		if (this.persistTimer || this.pendingPersist) {
			if (this.persistTimer) {
				clearTimeout(this.persistTimer);
				this.persistTimer = undefined;
			}
			this.pendingPersist = false;
			this.persistShared();
		}
		this.disposed = true;
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		if (this.watchTimer) {
			clearTimeout(this.watchTimer);
			this.watchTimer = undefined;
		}
		try {
			this.watcher?.close();
		} catch {
			// Ignore watcher close errors.
		}
		this.watcher = undefined;
		for (const record of this.records.values()) {
			record.causal.setOnChange(undefined);
		}
		this.records.clear();
		this.remoteEntries.clear();
		this.pins.clear();
		this.dirtyPinIds.clear();
		this.clearedPinIds.clear();
		for (const tracked of [...this.surfaces]) {
			this.detachSurface(tracked);
		}
		for (const l of this.listeners) {
			l.dispose();
		}
		this.listeners.length = 0;
	}
}
