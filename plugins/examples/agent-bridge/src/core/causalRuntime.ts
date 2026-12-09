/*
 * Breezell Entanglement (Causal Verification) runtime for Agent Bridge: a self-contained, event-sourced
 * CausalRuntime v2 engine modeled directly on Breezell's own causal state machine, clarification ledger,
 * completion verifier, anomaly guards, <current_causal_state> injector, and native Eoa trace card payload.
 *
 * The model proposes causal updates via the `update_causal_trace` MCP tool; this engine independently grounds
 * evidence from real tool calls, recomputes confidence, verifies completion proofs (diagnostics / test / user),
 * tracks stagnation, strips leaked ```causal fences from visible replies, and drives Stop-hook recovery guards.
 */

export const CAUSAL_TRACE_TOOL = 'update_causal_trace';

export type CausalPhase = 'OBSERVE' | 'INTERVENE' | 'CONVERGE' | 'BACKTRACK';
export type CausalStage = 'locate' | 'verify' | 'fix' | 'validate' | 'backtrack' | 'resolved';
export type CausalConfidenceLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type CausalEvidenceTier = '++' | '+' | '~' | '-' | '--';
export type CausalProof = 'diagnostics' | 'test' | 'user';
export type CausalRequirement = CausalProof | 'evidence';
export type CausalAuthority = 'machine' | 'user';
export type CausalCompletionStatus = 'investigating' | 'modified' | 'verified' | 'resolved' | 'failed';
export type CausalToolPurpose = 'locate' | 'verify' | 'mutate' | 'validate';

export type CausalAnomalyKind =
	| 'no_tool_recovery'
	| 'wrong_tool_recovery'
	| 'counterfactual_stuck'
	| 'stale_hypothesis'
	| 'unsupported_high'
	| 'all_rejected_backtrack'
	| 'converge_verify_required'
	| 'protocol_drop'
	| 'ungrounded_evidence'
	| 'prediction_unresolved'
	| 'bisect_suggested'
	| 'parallel_hypotheses'
	| 'probe_cleanup_required';

export const CAUSAL_ANOMALY_POLICIES: Readonly<Record<CausalAnomalyKind, { readonly classification: 'blocking' | 'advisory' }>> = {
	no_tool_recovery: { classification: 'blocking' },
	wrong_tool_recovery: { classification: 'blocking' },
	counterfactual_stuck: { classification: 'blocking' },
	stale_hypothesis: { classification: 'blocking' },
	unsupported_high: { classification: 'blocking' },
	all_rejected_backtrack: { classification: 'blocking' },
	converge_verify_required: { classification: 'blocking' },
	protocol_drop: { classification: 'advisory' },
	ungrounded_evidence: { classification: 'blocking' },
	prediction_unresolved: { classification: 'advisory' },
	bisect_suggested: { classification: 'advisory' },
	parallel_hypotheses: { classification: 'advisory' },
	probe_cleanup_required: { classification: 'blocking' },
};

export interface CausalHypothesis {
	readonly id: string;
	readonly description: string;
	readonly status: 'testing' | 'confirmed' | 'rejected';
	readonly killCriterion?: string;
	readonly lesson?: string;
	readonly createdAtTurn: number;
	readonly lastTouchedTurn: number;
}

export interface CausalEvidence {
	readonly tier: CausalEvidenceTier;
	readonly content: string;
	readonly turn: number;
	readonly sourceTool?: string;
	readonly origin: 'model' | 'engine';
}

export interface CausalGraphEdge {
	readonly from: string;
	readonly to: string;
	readonly weight?: CausalEvidenceTier;
	readonly ruledOut?: boolean;
}

export interface CausalPendingPrediction {
	readonly intervention: string;
	readonly prediction: string;
	readonly madeAtTurn: number;
}

export interface CausalCorrection {
	readonly kind: CausalAnomalyKind;
	readonly turn: number;
	readonly summary: string;
	readonly fingerprint?: string;
}

export interface CausalIntervention {
	readonly id: string;
	readonly files: readonly string[];
}

export interface CausalFacts {
	readonly runningToolIds: readonly string[];
	readonly successfulToolIds: readonly string[];
	readonly failedToolIds: readonly string[];
	readonly editedFiles: readonly string[];
	readonly passedValidations: readonly string[];
	readonly failedValidations: readonly string[];
	readonly failedInterventionIds: readonly string[];
	readonly revertedInterventionIds: readonly string[];
	readonly interventions: readonly CausalIntervention[];
}

export interface CausalCompletion {
	readonly status: CausalCompletionStatus;
	readonly requiredAuthority: CausalAuthority;
	readonly requirement: CausalRequirement;
	readonly verifiedBy?: CausalAuthority;
	readonly verifiedCheck?: CausalRequirement;
	readonly verificationSufficient?: boolean;
	readonly modifiedArtifacts: readonly string[];
	readonly verifiedArtifacts: readonly string[];
	readonly unresolvedReason?: string;
}

export interface CausalProposal {
	readonly phase: CausalPhase;
	readonly rootCause: string;
	readonly target?: string;
	readonly symptom?: string;
	readonly doneCriteria?: string;
	readonly confidence: { readonly level: CausalConfidenceLevel; readonly history: readonly string[] };
	readonly hypotheses: readonly CausalHypothesis[];
	readonly evidenceLog: readonly CausalEvidence[];
	readonly evidenceSummary?: string;
	readonly causalGraph: string;
	readonly causalGraphEdges?: readonly CausalGraphEdge[];
	readonly counterfactual?: string;
	readonly mechanism?: string;
	readonly fix?: string;
	readonly verify?: string;
	readonly pendingPrediction?: CausalPendingPrediction;
	readonly verdict?: string;
	readonly verdictAtTurn?: number;
	readonly reason?: string;
	readonly reasonAtTurn?: number;
	readonly recheck?: string;
	readonly recheckAtTurn?: number;
	readonly summaryChip?: string;
	readonly summaryChipAtTurn?: number;
	readonly turnCount: number;
	readonly stuckTurns: number;
	readonly stagnationKey?: string;
	readonly corrections?: readonly CausalCorrection[];
}

export interface CausalSnapshot extends CausalProposal {
	readonly schemaVersion: 2;
	readonly episodeId: string;
	readonly stage: CausalStage;
	readonly completion: CausalCompletion;
	readonly facts: CausalFacts;
	readonly revision: number;
	readonly lastEventId?: string;
}

export interface CausalEpisode {
	readonly id: string;
	readonly target: string;
	readonly symptom: string;
	readonly doneCriteria: string;
	readonly verificationRequirement: CausalRequirement;
	readonly startedAtTurn: number;
	readonly startedAtMessageIndex: number;
	readonly status: 'active' | 'resolved' | 'failed';
}

export interface CausalEventBase {
	readonly eventId: string;
	readonly at: number;
	readonly turn: number;
	readonly messageIndex: number;
}

export type CausalEvent =
	| (CausalEventBase & { readonly type: 'legacy_migrated' })
	| (CausalEventBase & {
		readonly type: 'episode_started';
		readonly episodeId: string;
		readonly target: string;
		readonly symptom: string;
		readonly doneCriteria: string;
		readonly requiredAuthority: CausalAuthority;
		readonly verificationRequirement: CausalRequirement;
	})
	| (CausalEventBase & { readonly type: 'model_proposed'; readonly proposal: CausalProposal })
	| (CausalEventBase & { readonly type: 'tool_started'; readonly toolId: string; readonly toolName: string; readonly purpose: CausalToolPurpose })
	| (CausalEventBase & { readonly type: 'tool_succeeded'; readonly toolId: string; readonly toolName: string; readonly purpose: CausalToolPurpose; readonly summary?: string; readonly artifacts?: readonly string[] })
	| (CausalEventBase & { readonly type: 'tool_failed'; readonly toolId: string; readonly toolName: string; readonly purpose: CausalToolPurpose; readonly summary: string; readonly interventionId?: string })
	| (CausalEventBase & { readonly type: 'hypothesis_tested'; readonly hypothesisId: string; readonly outcome: 'confirmed' | 'rejected'; readonly evidenceId: string; readonly summary: string; readonly sourceTool?: string; readonly lesson?: string })
	| (CausalEventBase & { readonly type: 'edit_applied'; readonly interventionId: string; readonly files: readonly string[] })
	| (CausalEventBase & { readonly type: 'verification_passed'; readonly verificationId: string; readonly authority: CausalAuthority; readonly check: CausalRequirement; readonly artifacts: readonly string[]; readonly summary: string; readonly sufficient: boolean })
	| (CausalEventBase & { readonly type: 'verification_failed'; readonly verificationId: string; readonly artifacts: readonly string[]; readonly summary: string })
	| (CausalEventBase & { readonly type: 'verification_requirement_changed'; readonly requirement: CausalRequirement; readonly summary: string })
	| (CausalEventBase & { readonly type: 'user_reported_reproduction'; readonly interventionId?: string; readonly summary: string })
	| (CausalEventBase & { readonly type: 'agent_hunks_reverted'; readonly interventionId: string; readonly files: readonly string[] })
	| (CausalEventBase & { readonly type: 'user_confirmed_resolved'; readonly summary?: string })
	| (CausalEventBase & { readonly type: 'correction_added'; readonly correction: CausalCorrection })
	| (CausalEventBase & { readonly type: 'episode_resolved'; readonly authority: CausalAuthority; readonly summary?: string });

export interface ClarificationQuestion {
	readonly id: string;
	readonly question: string;
	readonly why?: string;
	readonly status: 'open' | 'answered' | 'dropped';
	readonly answer?: string;
	readonly source: 'model' | 'panel';
	readonly raisedAtTurn?: number;
	readonly settledAtTurn?: number;
	readonly episodeId?: string;
}

export interface ClarificationLedger {
	readonly questions: readonly ClarificationQuestion[];
}

export interface CausalRuntime {
	readonly version: 2;
	readonly activeEpisode: CausalEpisode;
	readonly baseSnapshot: CausalSnapshot;
	readonly baseThroughMessageIndex?: number;
	readonly baseEpisodeStatus: 'active' | 'resolved' | 'failed';
	readonly snapshot: CausalSnapshot;
	readonly eventTail: readonly CausalEvent[];
	readonly episodeHistory: readonly { readonly episode: CausalEpisode; readonly snapshot: CausalSnapshot }[];
}

export interface PersistedCausalState {
	readonly version: 2;
	readonly runtime?: CausalRuntime;
	readonly clarificationLedger?: ClarificationLedger;
	readonly messageIndex: number;
}

export interface ValidatedCausalTraceInput {
	readonly phase: CausalPhase;
	readonly reason: string | null;
	readonly summary: string | null;
	readonly rootCause: string | null;
	readonly recheck: string | null;
	readonly confidence: string | null;
	readonly hypotheses: readonly string[] | null;
	readonly intervention: string | null;
	readonly predict: string | null;
	readonly verdict: string | null;
	readonly fix: string | null;
	readonly verify: string | null;
	readonly target: string | null;
	readonly symptom: string | null;
	readonly doneWhen: string | null;
	readonly graph: string | null;
	readonly openQuestions: readonly string[] | null;
	readonly proof: CausalProof | null;
	readonly userResult: 'works' | 'still_broken' | null;
	readonly userQuote: string | null;
}

/** Tool description + schema for `update_causal_trace`, kept under AGY_TOOL_SIZE_MAX (1,000 chars) so all 20 fields stay eager and are never evicted. */
export const CAUSAL_TRACE_DESCRIPTION = 'Record Entanglement state (parallel with tools; no ```causal). root_cause=mech@file:line; summary<=6 CJK.';

export const CAUSAL_TRACE_SCHEMA = {
	type: 'object',
	properties: {
		phase: { type: 'string', enum: ['OBSERVE', 'INTERVENE', 'CONVERGE', 'BACKTRACK'] },
		reason: { type: 'string' },
		summary: { type: 'string' },
		root_cause: { type: 'string' },
		recheck: { type: 'string' },
		confidence: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'] },
		hypotheses: { type: 'array', items: { type: 'string' } },
		intervention: { type: 'string' },
		predict: { type: 'string' },
		verdict: { type: 'string', enum: ['matched', 'mismatched'] },
		fix: { type: 'string' },
		verify: { type: 'string' },
		proof: { type: 'string', enum: ['diagnostics', 'test', 'user'] },
		target: { type: 'string' },
		symptom: { type: 'string' },
		done_when: { type: 'string' },
		graph: { type: 'string' },
		open_questions: { type: 'array', items: { type: 'string' } },
		user_result: { type: 'string', enum: ['works', 'still_broken'] },
		user_quote: { type: 'string' },
	},
	required: ['phase', 'reason', 'summary'],
} as const;

export const CLARIFICATION_RESULT_NOTE = 'These answers are now in the causal state as user clarifications and outrank your assumptions. Fold them in before acting: when one changes the target, scope, done-when or a hypothesis, update the causal trace first. If the answers raise a new unknown only the user can settle, record it and ask again.';

const NO_TRACE_EDIT_NOTICE = '[System Notice] Entanglement protocol: this turn changed files without recording the causal trace. Call update_causal_trace once now with what the change rests on (phase, root_cause, fix, verify, proof, reason, summary). Your reply above stands: after the call, add only what the trace changes, without repeating the reply.';
const NO_TRACE_INVESTIGATE_NOTICE = '[System Notice] Entanglement protocol: this turn ran multiple investigation tools without recording the causal trace. Call update_causal_trace once now with your current phase, target, root_cause (or hypotheses), reason, and summary. Your reply above stands: after the call, add only what the trace changes, without repeating the reply.';
export const noTraceReminder = (n = 1, edited = true): string => `${edited ? NO_TRACE_EDIT_NOTICE : NO_TRACE_INVESTIGATE_NOTICE} (Trace reminder ${n} of 1 this turn.)`;

const EMPTY_FACTS: CausalFacts = {
	runningToolIds: [],
	successfulToolIds: [],
	failedToolIds: [],
	editedFiles: [],
	passedValidations: [],
	failedValidations: [],
	failedInterventionIds: [],
	revertedInterventionIds: [],
	interventions: [],
};

const EMPTY_LEDGER: ClarificationLedger = { questions: [] };
const MAX_EVENTS = 120;
const MAX_HISTORY = 8;
const MAX_CLARIFICATIONS = 40;
const MAX_CLARIFICATION_CHARS = 500;

const sanitizeText = (value: unknown): string | null => {
	if (value === null || value === undefined) {
		return null;
	}
	const cleaned = String(value).replace(/`{3,}/g, '``').replace(/\s+/g, ' ').trim();
	return cleaned || null;
};

const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max - 3)}...` : value;
const dedupe = (items: readonly string[]): string[] => [...new Set(items.filter(Boolean))];
const without = (items: readonly string[], item: string): string[] => items.filter(x => x !== item);
const addUnique = (items: readonly string[], item: string): string[] => item && !items.includes(item) ? [...items, item] : [...items];
const tail = <T>(items: readonly T[], max: number): T[] => items.length > max ? items.slice(items.length - max) : [...items];
const hasConcreteRootCause = (rootCause: string | undefined): boolean => !!rootCause && !/^UNKNOWN\b/i.test(rootCause);
const stageOfPhase = (phase: CausalPhase): CausalStage => phase === 'BACKTRACK' ? 'backtrack' : phase === 'CONVERGE' ? 'fix' : phase === 'INTERVENE' ? 'verify' : 'locate';
const normalizePath = (p: string): string => {
	const plain = p.replace(/^file:\/\//i, '').replace(/\\/g, '/').replace(/\/+$/, '');
	return /^[A-Za-z]:/.test(plain) ? plain.toLowerCase() : plain;
};
const normalizeForQuote = (text: string): string => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const correctionKey = (c: CausalCorrection): string => c.fingerprint ? `fingerprint:${c.fingerprint}` : `legacy:${c.turn}:${c.kind}:${c.summary}`;

export const anomalyFingerprint = (kind: CausalAnomalyKind, parts: readonly string[]): string =>
	`${kind}:${JSON.stringify(parts.map(p => p.trim()).filter(Boolean).sort())}`;

/** Verifies `user_quote` verbatim (ignoring whitespace/punctuation/case) against the latest user message (`pxs`). */
export function quoteMatchesUserMessage(latestUserText: string, userQuote: string | null | undefined): boolean {
	const needle = normalizeForQuote(userQuote ?? '');
	return needle.length >= 2 && normalizeForQuote(latestUserText).includes(needle);
}

/** Parses an array, JSON array string, or newline-delimited string into clean lines. */
function parseStringList(value: unknown): string[] | null {
	let items: string[] = [];
	if (Array.isArray(value)) {
		items = value.map(sanitizeText).filter((s): s is string => !!s);
	} else if (typeof value === 'string' && value.trim()) {
		try {
			const parsed = JSON.parse(value);
			if (Array.isArray(parsed)) {
				items = parsed.map(sanitizeText).filter((s): s is string => !!s);
			}
		} catch {
			// Fall back to newline split.
		}
		if (!items.length) {
			items = value.split(/\r?\n/).map(sanitizeText).filter((s): s is string => !!s);
		}
	}
	return items.length ? items : null;
}

/** Validates and normalizes `update_causal_trace` arguments (matching Breezell's forgiving validator). */
export function validateCausalTraceInput(raw: Record<string, unknown>): ValidatedCausalTraceInput {
	const phaseRaw = (sanitizeText(raw.phase) ?? '').toUpperCase();
	const phase = (['OBSERVE', 'INTERVENE', 'CONVERGE', 'BACKTRACK'] as const).find(p => p === phaseRaw);
	if (!phase) {
		throw new Error('phase must be one of OBSERVE | INTERVENE | CONVERGE | BACKTRACK.');
	}
	const proofRaw = (sanitizeText(raw.proof) ?? '').toLowerCase();
	const proof = (['diagnostics', 'test', 'user'] as const).find(p => p === proofRaw) ?? null;
	const userResultRaw = (sanitizeText(raw.user_result ?? raw.userResult) ?? '').toLowerCase().replace(/[\s-]+/g, '_');
	const userResult = (['works', 'still_broken'] as const).find(r => r === userResultRaw) ?? null;
	return {
		phase,
		reason: sanitizeText(raw.reason),
		summary: sanitizeText(raw.summary),
		rootCause: sanitizeText(raw.root_cause ?? raw.rootCause),
		recheck: sanitizeText(raw.recheck),
		confidence: sanitizeText(raw.confidence),
		hypotheses: parseStringList(raw.hypotheses),
		intervention: sanitizeText(raw.intervention),
		predict: sanitizeText(raw.predict),
		verdict: sanitizeText(raw.verdict),
		fix: sanitizeText(raw.fix),
		verify: sanitizeText(raw.verify),
		target: sanitizeText(raw.target),
		symptom: sanitizeText(raw.symptom),
		doneWhen: sanitizeText(raw.done_when ?? raw.doneWhen),
		graph: sanitizeText(raw.graph),
		openQuestions: parseStringList(raw.open_questions ?? raw.openQuestions),
		proof,
		userResult,
		userQuote: sanitizeText(raw.user_quote ?? raw.userQuote),
	};
}

/** Formats normalized trace fields into the exact camelCase `params` object rendered by Breezell's native `Eoa` inline card. */
export function toEoaToolInput(raw: Record<string, unknown> | ValidatedCausalTraceInput): Record<string, unknown> {
	const phaseRaw = (sanitizeText((raw as Record<string, unknown>).phase) ?? 'OBSERVE').toUpperCase();
	const phase = (['OBSERVE', 'INTERVENE', 'CONVERGE', 'BACKTRACK'] as const).find(p => p === phaseRaw) ?? 'OBSERVE';
	const r = raw as Record<string, unknown>;
	const summary = sanitizeText(r.summary);
	const reason = sanitizeText(r.reason);
	const recheck = sanitizeText(r.recheck);
	const rootCause = sanitizeText(r.rootCause ?? r.root_cause);
	const hypotheses = parseStringList(r.hypotheses);
	const intervention = sanitizeText(r.intervention);
	const predict = sanitizeText(r.predict);
	const verdict = sanitizeText(r.verdict);
	const fix = sanitizeText(r.fix);
	const verify = sanitizeText(r.verify);
	return {
		phase,
		...(summary ? { summary } : {}),
		...(reason ? { reason } : {}),
		...(recheck ? { recheck } : {}),
		...(rootCause ? { rootCause } : {}),
		...(hypotheses ? { hypotheses } : {}),
		...(intervention ? { intervention } : {}),
		...(predict ? { predict } : {}),
		...(verdict ? { verdict } : {}),
		...(fix ? { fix } : {}),
		...(verify ? { verify } : {}),
	};
}

/** Parses causal graph sketches like `A -> B [++]; C -x D` into structured edges (`lic`). */
export function parseCausalGraphEdges(graph: string | undefined): CausalGraphEdge[] {
	if (!graph) {
		return [];
	}
	const edges: CausalGraphEdge[] = [];
	for (const part of graph.split(';')) {
		const item = part.trim();
		if (!item) {
			continue;
		}
		const m = /^(.+?)\s*(->|-x|\u2192|\u21d2)\s*(.+?)(?:\s*\[(\+\+|\+|~|-|--)\])?$/.exec(item);
		if (!m) {
			continue;
		}
		const from = m[1].trim();
		const rest = m[3].trim();
		if (!from || !rest) {
			continue;
		}
		const ruledOut = m[2] === '-x';
		const weight = m[4] as CausalEvidenceTier | undefined;
		const chain = [from, ...rest.split(/\s*(?:->|\u2192|\u21d2)\s*/)].map(s => s.trim()).filter(Boolean);
		for (let i = 0; i < chain.length - 1; i++) {
			edges.push({
				from: chain[i],
				to: chain[i + 1],
				...(weight && i === chain.length - 2 ? { weight } : {}),
				...(ruledOut && i === 0 ? { ruledOut: true } : {}),
			});
		}
	}
	const seen = new Set<string>();
	return edges.filter(edge => {
		const key = `${edge.from.toLowerCase()}\0${edge.to.toLowerCase()}\0${edge.ruledOut ? 'x' : ''}`;
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

function emptyProposal(): CausalProposal {
	return {
		phase: 'OBSERVE',
		rootCause: 'UNKNOWN',
		confidence: { level: 'LOW', history: ['LOW'] },
		hypotheses: [],
		evidenceLog: [],
		causalGraph: '',
		turnCount: 0,
		stuckTurns: 0,
		corrections: [],
	};
}

function cloneProposal(p: CausalProposal): CausalProposal {
	return {
		phase: p.phase ?? 'OBSERVE',
		rootCause: p.rootCause ?? 'UNKNOWN',
		target: p.target,
		symptom: p.symptom,
		doneCriteria: p.doneCriteria,
		confidence: { level: p.confidence?.level ?? 'LOW', history: [...(p.confidence?.history ?? [])] },
		hypotheses: (p.hypotheses ?? []).map(h => ({ ...h })),
		evidenceLog: (p.evidenceLog ?? []).map(e => ({ ...e })),
		evidenceSummary: p.evidenceSummary,
		causalGraph: p.causalGraph ?? '',
		causalGraphEdges: p.causalGraphEdges?.map(e => ({ ...e })),
		counterfactual: p.counterfactual,
		mechanism: p.mechanism,
		fix: p.fix,
		verify: p.verify,
		pendingPrediction: p.pendingPrediction ? { ...p.pendingPrediction } : undefined,
		verdict: p.verdict,
		verdictAtTurn: p.verdictAtTurn,
		reason: p.reason,
		reasonAtTurn: p.reasonAtTurn,
		recheck: p.recheck,
		recheckAtTurn: p.recheckAtTurn,
		summaryChip: p.summaryChip,
		summaryChipAtTurn: p.summaryChipAtTurn,
		turnCount: p.turnCount ?? 0,
		stuckTurns: p.stuckTurns ?? 0,
		stagnationKey: p.stagnationKey,
		corrections: p.corrections?.map(c => ({ ...c })),
	};
}

function buildSnapshot(episode: CausalEpisode, proposal: CausalProposal, requiredAuthority: CausalAuthority): CausalSnapshot {
	return {
		...cloneProposal(proposal),
		schemaVersion: 2,
		episodeId: episode.id,
		target: episode.target,
		symptom: episode.symptom,
		doneCriteria: episode.doneCriteria,
		stage: stageOfPhase(proposal.phase),
		completion: {
			status: 'investigating',
			requiredAuthority,
			requirement: episode.verificationRequirement,
			modifiedArtifacts: [],
			verifiedArtifacts: [],
		},
		facts: { ...EMPTY_FACTS },
		revision: 0,
	};
}

/** Creates a fresh CausalRuntime v2 for a new episode. */
export function createCausalRuntime(seed: {
	readonly episodeId: string;
	readonly target: string;
	readonly symptom: string;
	readonly doneCriteria: string;
	readonly requiredAuthority?: CausalAuthority;
	readonly verificationRequirement?: CausalRequirement;
	readonly turn?: number;
	readonly messageIndex?: number;
	readonly at?: number;
}): CausalRuntime {
	const requirement = seed.verificationRequirement ?? 'diagnostics';
	const authority = seed.requiredAuthority ?? (requirement === 'user' ? 'user' : 'machine');
	const episode: CausalEpisode = {
		id: seed.episodeId,
		target: seed.target,
		symptom: seed.symptom,
		doneCriteria: seed.doneCriteria,
		verificationRequirement: requirement,
		startedAtTurn: seed.turn ?? 0,
		startedAtMessageIndex: seed.messageIndex ?? 0,
		status: 'active',
	};
	const event: CausalEvent = {
		type: 'episode_started',
		eventId: `${seed.episodeId}:started`,
		at: seed.at ?? Date.now(),
		turn: seed.turn ?? 0,
		messageIndex: seed.messageIndex ?? 0,
		episodeId: episode.id,
		target: episode.target,
		symptom: episode.symptom,
		doneCriteria: episode.doneCriteria,
		requiredAuthority: authority,
		verificationRequirement: requirement,
	};
	const snapshot: CausalSnapshot = { ...buildSnapshot(episode, emptyProposal(), authority), lastEventId: event.eventId };
	return {
		version: 2,
		activeEpisode: episode,
		baseSnapshot: snapshot,
		baseThroughMessageIndex: seed.messageIndex ?? 0,
		baseEpisodeStatus: 'active',
		snapshot,
		eventTail: [event],
		episodeHistory: [],
	};
}

/** Merges model-proposed hypotheses while protecting engine-verified status (`Xtc`). */
function mergeHypotheses(existing: readonly CausalHypothesis[], proposed: readonly CausalHypothesis[]): CausalHypothesis[] {
	const map = new Map(existing.map(h => [h.id, { ...h }]));
	for (const h of proposed) {
		const prev = map.get(h.id);
		map.set(h.id, {
			...prev,
			...h,
			status: prev?.status ?? 'testing',
			lesson: prev?.status === 'rejected' ? (prev.lesson ?? h.lesson) : prev?.lesson,
		});
	}
	return [...map.values()];
}

function mergeCorrections(a: readonly CausalCorrection[] | undefined, b: readonly CausalCorrection[] | undefined): CausalCorrection[] | undefined {
	if (!a?.length && !b?.length) {
		return undefined;
	}
	const map = new Map([...(a ?? []), ...(b ?? [])].map(c => [correctionKey(c), { ...c }]));
	return tail([...map.values()], 50);
}

/** Downgrades ungrounded model evidence to `~` when its `sourceTool` has no prior grounded observation (`Jtc`). */
function mergeGroundedEvidence(snapshot: CausalSnapshot, proposal: CausalProposal): CausalEvidence[] {
	const groundedTools = new Set(snapshot.evidenceLog.filter(e => !!e.sourceTool && (e.tier === '++' || e.tier === '+')).map(e => e.sourceTool!));
	const out = [...snapshot.evidenceLog];
	for (const entry of proposal.evidenceLog) {
		const grounded = !!entry.sourceTool && groundedTools.has(entry.sourceTool);
		const next: CausalEvidence = { ...entry, tier: grounded ? entry.tier : '~' };
		if (!out.some(e => e.content === next.content && e.sourceTool === next.sourceTool)) {
			out.push(next);
		}
	}
	return tail(out, 50);
}

/** Recomputes confidence strictly from concrete rootCause + grounded positive evidence (`Ztc`). */
export function recomputeConfidence(snapshot: CausalSnapshot): CausalSnapshot {
	const positive = snapshot.evidenceLog.filter(e => e.tier === '++' || e.tier === '+').length;
	const level: CausalConfidenceLevel = hasConcreteRootCause(snapshot.rootCause) && positive >= 2
		? 'HIGH'
		: (hasConcreteRootCause(snapshot.rootCause) || positive >= 1) ? 'MEDIUM' : 'LOW';
	if (level === snapshot.confidence.level) {
		return snapshot;
	}
	return {
		...snapshot,
		confidence: {
			level,
			history: tail([...snapshot.confidence.history, `${snapshot.confidence.level}\u2192${level}`], 30),
		},
	};
}

function appendEngineEvidence(snapshot: CausalSnapshot, event: CausalEventBase, tier: CausalEvidenceTier, content: string | undefined, sourceTool?: string): CausalSnapshot {
	if (!content || snapshot.evidenceLog.some(e => e.content === content && e.sourceTool === sourceTool)) {
		return snapshot;
	}
	return {
		...snapshot,
		stuckTurns: 0,
		evidenceLog: tail([...snapshot.evidenceLog, { tier, content, turn: event.turn, ...(sourceTool ? { sourceTool } : {}), origin: 'engine' }], 50),
	};
}

function markEpisodeResolved(runtime: CausalRuntime, snapshot: CausalSnapshot, authority: CausalAuthority): CausalRuntime {
	const resolvedEpisode: CausalEpisode = { ...runtime.activeEpisode, status: 'resolved' };
	const resolvedSnapshot: CausalSnapshot = {
		...snapshot,
		phase: 'CONVERGE',
		stage: 'resolved',
		completion: {
			...snapshot.completion,
			status: 'resolved',
			verifiedBy: authority,
			unresolvedReason: undefined,
		},
	};
	return {
		...runtime,
		activeEpisode: resolvedEpisode,
		snapshot: resolvedSnapshot,
		episodeHistory: tail([...runtime.episodeHistory.filter(h => h.episode.id !== resolvedEpisode.id), { episode: resolvedEpisode, snapshot: resolvedSnapshot }], MAX_HISTORY),
	};
}

function compactProposalEvent(runtime: CausalRuntime, event: CausalEvent): CausalEvent {
	if (event.type !== 'model_proposed') {
		return event;
	}
	const seenEvidence = new Set(runtime.snapshot.evidenceLog.map(e => `${e.sourceTool ?? ''}\0${e.content}`));
	const seenCorrections = new Set((runtime.snapshot.corrections ?? []).map(correctionKey));
	return {
		...event,
		proposal: {
			...cloneProposal(event.proposal),
			confidence: { ...event.proposal.confidence, history: event.proposal.confidence.history.slice(-2) },
			evidenceLog: event.proposal.evidenceLog.filter(e => !seenEvidence.has(`${e.sourceTool ?? ''}\0${e.content}`)),
			corrections: event.proposal.corrections?.filter(c => !seenCorrections.has(correctionKey(c))),
		},
	};
}

/** Event-sourced CausalRuntime v2 reducer (`y3i`). */
export function reduceCausalEvent(runtime: CausalRuntime, event: CausalEvent): CausalRuntime {
	if (
		runtime.eventTail.some(e => e.eventId === event.eventId)
		|| (event.type === 'model_proposed' && runtime.snapshot.completion.status === 'resolved')
		|| (event.type === 'tool_succeeded' && runtime.snapshot.facts.failedToolIds.includes(event.toolId))
		|| (event.type === 'tool_failed' && runtime.snapshot.facts.successfulToolIds.includes(event.toolId))
		|| (event.type === 'tool_started' && (runtime.snapshot.facts.failedToolIds.includes(event.toolId) || runtime.snapshot.facts.successfulToolIds.includes(event.toolId)))
	) {
		return runtime;
	}
	if (event.type === 'episode_resolved') {
		const c = runtime.snapshot.completion;
		const contractOk = c.verificationSufficient === true && (
			c.requirement === 'evidence' ? c.verifiedCheck === 'evidence'
				: c.requirement === 'test' ? c.verifiedCheck === 'test'
					: c.requirement === 'diagnostics' ? (c.verifiedCheck === 'diagnostics' || c.verifiedCheck === 'test')
						: event.authority === 'user'
		);
		if (c.status !== 'verified' || event.authority !== c.requiredAuthority || !contractOk) {
			return runtime;
		}
	}

	const storedEvent = compactProposalEvent(runtime, event);
	if (event.type === 'episode_started') {
		const nextEpisode: CausalEpisode = {
			id: event.episodeId,
			target: event.target,
			symptom: event.symptom,
			doneCriteria: event.doneCriteria,
			verificationRequirement: event.verificationRequirement,
			startedAtTurn: event.turn,
			startedAtMessageIndex: event.messageIndex,
			status: 'active',
		};
		const fresh = buildSnapshot(nextEpisode, emptyProposal(), event.requiredAuthority);
		const hasActivity = runtime.activeEpisode.status !== 'active'
			|| runtime.snapshot.turnCount > 0
			|| runtime.snapshot.evidenceLog.length > 0
			|| runtime.snapshot.facts.successfulToolIds.length > 0
			|| runtime.snapshot.facts.failedToolIds.length > 0
			|| runtime.snapshot.facts.editedFiles.length > 0;
		const archivedEpisode: CausalEpisode = runtime.activeEpisode.status === 'resolved'
			? runtime.activeEpisode
			: { ...runtime.activeEpisode, status: 'failed' };
		const archivedSnapshot: CausalSnapshot = archivedEpisode.status === 'resolved' || runtime.snapshot.completion.status === 'failed'
			? runtime.snapshot
			: {
				...runtime.snapshot,
				phase: 'BACKTRACK',
				stage: 'backtrack',
				completion: { ...runtime.snapshot.completion, status: 'failed', unresolvedReason: 'Episode superseded by a new target' },
			};
		const history = hasActivity
			? tail([...runtime.episodeHistory.filter(h => h.episode.id !== archivedEpisode.id), { episode: archivedEpisode, snapshot: archivedSnapshot }], MAX_HISTORY)
			: runtime.episodeHistory;
		const nextSnapshot: CausalSnapshot = { ...fresh, revision: runtime.snapshot.revision + 1, lastEventId: event.eventId };
		return {
			version: 2,
			activeEpisode: nextEpisode,
			baseSnapshot: nextSnapshot,
			baseThroughMessageIndex: event.messageIndex,
			baseEpisodeStatus: 'active',
			snapshot: nextSnapshot,
			eventTail: [event],
			episodeHistory: history,
		};
	}

	let next: CausalSnapshot = {
		...runtime.snapshot,
		completion: { ...runtime.snapshot.completion },
		facts: {
			...runtime.snapshot.facts,
			runningToolIds: [...runtime.snapshot.facts.runningToolIds],
			successfulToolIds: [...runtime.snapshot.facts.successfulToolIds],
			failedToolIds: [...runtime.snapshot.facts.failedToolIds],
			editedFiles: [...runtime.snapshot.facts.editedFiles],
			passedValidations: [...runtime.snapshot.facts.passedValidations],
			failedValidations: [...runtime.snapshot.facts.failedValidations],
			failedInterventionIds: [...runtime.snapshot.facts.failedInterventionIds],
			revertedInterventionIds: [...runtime.snapshot.facts.revertedInterventionIds],
			interventions: runtime.snapshot.facts.interventions.map(i => ({ ...i, files: [...i.files] })),
		},
		revision: runtime.snapshot.revision + 1,
		lastEventId: event.eventId,
	};

	switch (event.type) {
		case 'model_proposed': {
			const p = event.proposal;
			const prevStagnation = next.stagnationKey;
			next = {
				...next,
				rootCause: p.rootCause || next.rootCause,
				hypotheses: mergeHypotheses(next.hypotheses, p.hypotheses),
				evidenceLog: mergeGroundedEvidence(next, p),
				causalGraph: p.causalGraph || next.causalGraph,
				causalGraphEdges: p.causalGraphEdges?.map(e => ({ ...e })) ?? next.causalGraphEdges,
				counterfactual: p.counterfactual ?? next.counterfactual,
				mechanism: p.mechanism ?? next.mechanism,
				fix: p.fix ?? next.fix,
				verify: p.verify ?? next.verify,
				pendingPrediction: p.verdict ? undefined : p.pendingPrediction ? { ...p.pendingPrediction } : next.pendingPrediction,
				verdict: p.verdict ?? next.verdict,
				verdictAtTurn: p.verdict ? (p.verdictAtTurn ?? p.turnCount) : next.verdictAtTurn,
				reason: p.reason ?? next.reason,
				reasonAtTurn: p.reason ? (p.reasonAtTurn ?? p.turnCount) : next.reasonAtTurn,
				recheck: p.recheck ?? next.recheck,
				recheckAtTurn: p.recheck ? (p.recheckAtTurn ?? p.turnCount) : next.recheckAtTurn,
				summaryChip: p.summaryChip ?? next.summaryChip,
				summaryChipAtTurn: p.summaryChip ? (p.summaryChipAtTurn ?? p.turnCount) : next.summaryChipAtTurn,
				corrections: mergeCorrections(next.corrections, p.corrections),
				turnCount: Math.max(next.turnCount, p.turnCount),
				stagnationKey: p.stagnationKey,
				stuckTurns: p.stagnationKey && p.stagnationKey === prevStagnation ? Math.min(99, next.stuckTurns + 1) : 0,
			};
			if (p.phase === 'BACKTRACK') {
				next = { ...next, phase: 'BACKTRACK', stage: 'backtrack' };
			} else if (p.phase === 'CONVERGE' && p.fix) {
				const positive = next.evidenceLog.filter(e => e.tier === '++' || e.tier === '+').length;
				const hasEditOrProgress = next.facts.editedFiles.length > 0 || next.completion.status !== 'investigating';
				const strongEvidence = hasConcreteRootCause(next.rootCause) && positive >= 2;
				if (hasEditOrProgress || strongEvidence) {
					next = { ...next, phase: 'CONVERGE', stage: 'fix' };
					if (!hasEditOrProgress) {
						const needsUser = next.completion.requirement === 'user';
						next = {
							...next,
							completion: {
								...next.completion,
								status: 'verified',
								...(needsUser ? {} : { requiredAuthority: 'machine', requirement: 'evidence' }),
								verifiedBy: 'machine',
								verifiedCheck: 'evidence',
								verificationSufficient: true,
							},
						};
					}
				} else {
					next = { ...next, phase: 'INTERVENE', stage: 'verify' };
				}
			} else if (p.phase === 'INTERVENE' && next.stage !== 'fix' && next.stage !== 'validate') {
				next = { ...next, phase: 'INTERVENE', stage: 'verify' };
			}
			break;
		}
		case 'tool_started': {
			next = {
				...next,
				facts: { ...next.facts, runningToolIds: addUnique(next.facts.runningToolIds, event.toolId) },
				...(event.purpose === 'verify' || event.purpose === 'validate'
					? { phase: event.purpose === 'verify' ? 'INTERVENE' : 'CONVERGE', stage: event.purpose }
					: {}),
			};
			break;
		}
		case 'tool_succeeded': {
			next = {
				...next,
				facts: {
					...next.facts,
					runningToolIds: without(next.facts.runningToolIds, event.toolId),
					successfulToolIds: tail(addUnique(next.facts.successfulToolIds, event.toolId), 80),
				},
			};
			if (event.purpose === 'verify') {
				next = appendEngineEvidence({ ...next, phase: 'INTERVENE', stage: 'verify' }, event, '++', event.summary || `${event.toolName} produced discriminating evidence`, event.toolName);
			} else if (event.purpose === 'locate') {
				next = appendEngineEvidence(next, event, '+', event.summary || `${event.toolName} located relevant context`, event.toolName);
			} else if (event.purpose === 'mutate') {
				const artifacts = event.artifacts ?? [];
				next = {
					...next,
					phase: 'CONVERGE',
					stage: 'fix',
					stuckTurns: 0,
					completion: {
						...next.completion,
						status: 'modified',
						verifiedBy: undefined,
						verifiedCheck: undefined,
						verificationSufficient: undefined,
						verifiedArtifacts: next.completion.verifiedArtifacts.filter(a => !artifacts.includes(a)),
					},
				};
			} else {
				next = { ...next, phase: 'CONVERGE', stage: 'validate' };
			}
			break;
		}
		case 'tool_failed': {
			next = {
				...next,
				facts: {
					...next.facts,
					runningToolIds: without(next.facts.runningToolIds, event.toolId),
					failedToolIds: tail(addUnique(next.facts.failedToolIds, event.toolId), 80),
				},
			};
			next = appendEngineEvidence(next, event, '-', event.summary || `${event.toolName} failed`, event.toolName);
			break;
		}
		case 'hypothesis_tested': {
			if (next.facts.successfulToolIds.includes(event.evidenceId) || next.facts.passedValidations.includes(event.evidenceId)) {
				const updated = next.hypotheses.map(h => h.id === event.hypothesisId
					? { ...h, status: event.outcome, lesson: event.outcome === 'rejected' ? event.lesson : undefined }
					: h);
				next = {
					...next,
					hypotheses: updated,
					...(updated.length > 0 && updated.every(h => h.status !== 'testing') ? { pendingPrediction: undefined } : {}),
					...(event.outcome === 'rejected' && runtime.snapshot.completion.status === 'resolved'
						? { phase: 'BACKTRACK', stage: 'backtrack', completion: { ...next.completion, status: 'failed', unresolvedReason: event.summary } }
						: {}),
				};
				next = appendEngineEvidence(next, event, event.outcome === 'confirmed' ? '++' : '--', event.summary, event.sourceTool);
			}
			break;
		}
		case 'edit_applied': {
			const interventions = tail([...next.facts.interventions.filter(i => i.id !== event.interventionId), { id: event.interventionId, files: [...event.files] }], 40);
			const modifiedArtifacts = tail(dedupe(interventions.flatMap(i => i.files)), 200);
			const editedNorm = new Set(event.files.map(normalizePath));
			next = {
				...next,
				phase: 'CONVERGE',
				stage: 'fix',
				stuckTurns: 0,
				completion: {
					...next.completion,
					status: 'modified',
					verifiedBy: undefined,
					verifiedCheck: undefined,
					verificationSufficient: undefined,
					modifiedArtifacts,
					verifiedArtifacts: next.completion.verifiedArtifacts.filter(a => !editedNorm.has(normalizePath(a))),
				},
				facts: {
					...next.facts,
					editedFiles: tail(dedupe([...next.facts.editedFiles, ...event.files]), 200),
					interventions,
				},
			};
			break;
		}
		case 'verification_passed': {
			const verifiedArtifacts = tail(dedupe([...next.completion.verifiedArtifacts, ...event.artifacts]), 200);
			const verifiedNorm = new Set(verifiedArtifacts.map(normalizePath));
			const allCovered = next.completion.modifiedArtifacts.every(a => verifiedNorm.has(normalizePath(a)));
			// Never downgrade a passing test check back to diagnostics when a later build/lint check runs with no intervening edit.
			const keptTestCheck = next.completion.verifiedCheck === 'test' && event.check === 'diagnostics';
			const effectiveCheck: CausalRequirement = keptTestCheck ? 'test' : event.check;
			const effectiveSufficient = (event.sufficient || (keptTestCheck && next.completion.verificationSufficient === true)) && allCovered;
			next = {
				...next,
				phase: 'CONVERGE',
				stage: 'validate',
				completion: {
					...next.completion,
					status: 'verified',
					verifiedBy: event.authority,
					verifiedCheck: effectiveCheck,
					verifiedArtifacts,
					verificationSufficient: effectiveSufficient,
				},
				facts: {
					...next.facts,
					passedValidations: tail(addUnique(next.facts.passedValidations, event.verificationId), 80),
				},
			};
			next = appendEngineEvidence(next, event, '++', event.summary);
			break;
		}
		case 'verification_requirement_changed': {
			const nextAuthority: CausalAuthority = event.requirement === 'user' ? 'user' : 'machine';
			const existingSatisfies = next.completion.status === 'verified'
				&& next.completion.verifiedBy === nextAuthority
				&& next.completion.verificationSufficient === true
				&& (
					event.requirement === 'diagnostics' ? (next.completion.verifiedCheck === 'diagnostics' || next.completion.verifiedCheck === 'test')
						: event.requirement === 'test' ? next.completion.verifiedCheck === 'test'
							: event.requirement === 'evidence' ? next.completion.verifiedCheck === 'evidence'
								: false
				);
			next = {
				...next,
				...(next.completion.status === 'resolved' ? { phase: 'CONVERGE', stage: 'validate' } : {}),
				completion: {
					...next.completion,
					status: next.completion.status === 'resolved' ? 'verified' : next.completion.status,
					requirement: event.requirement,
					requiredAuthority: nextAuthority,
					...(existingSatisfies ? {} : {
						verifiedBy: undefined,
						verifiedCheck: undefined,
						verificationSufficient: undefined,
					}),
				},
			};
			break;
		}
		case 'verification_failed': {
			next = {
				...next,
				phase: 'BACKTRACK',
				stage: 'backtrack',
				completion: { ...next.completion, status: 'failed', unresolvedReason: event.summary },
				facts: { ...next.facts, failedValidations: tail(addUnique(next.facts.failedValidations, event.verificationId), 80) },
			};
			next = appendEngineEvidence(next, event, '--', event.summary);
			break;
		}
		case 'user_reported_reproduction': {
			next = {
				...next,
				phase: 'BACKTRACK',
				stage: 'backtrack',
				completion: { ...next.completion, status: 'failed', unresolvedReason: event.summary },
				facts: {
					...next.facts,
					...(event.interventionId ? { failedInterventionIds: tail(addUnique(next.facts.failedInterventionIds, event.interventionId), 40) } : {}),
				},
			};
			next = appendEngineEvidence(next, event, '--', event.summary);
			break;
		}
		case 'agent_hunks_reverted': {
			const interventions = next.facts.interventions.filter(i => i.id !== event.interventionId);
			const remaining = dedupe(interventions.flatMap(i => i.files));
			const revertedNorm = new Set(event.files.map(normalizePath));
			next = {
				...next,
				phase: remaining.length > 0 ? 'CONVERGE' : 'OBSERVE',
				stage: remaining.length > 0 ? 'fix' : 'locate',
				fix: undefined,
				verify: undefined,
				pendingPrediction: undefined,
				completion: {
					...next.completion,
					status: remaining.length > 0 ? 'modified' : 'investigating',
					verifiedBy: undefined,
					verifiedCheck: undefined,
					verificationSufficient: undefined,
					unresolvedReason: undefined,
					modifiedArtifacts: remaining,
					verifiedArtifacts: next.completion.verifiedArtifacts.filter(a => !revertedNorm.has(normalizePath(a))),
				},
				facts: {
					...next.facts,
					interventions,
					revertedInterventionIds: tail(addUnique(next.facts.revertedInterventionIds, event.interventionId), 40),
				},
			};
			break;
		}
		case 'user_confirmed_resolved': {
			next = appendEngineEvidence(next, event, '++', event.summary || 'User confirmed that the original symptom no longer reproduces');
			break;
		}
		case 'correction_added': {
			next = { ...next, stuckTurns: 0, corrections: mergeCorrections(next.corrections, [event.correction]) };
			break;
		}
		case 'episode_resolved': {
			next = appendEngineEvidence(next, event, '++', event.summary || 'Completion contract satisfied');
			break;
		}
		case 'legacy_migrated':
			break;
	}

	next = recomputeConfidence(next);

	const reopens = event.type === 'edit_applied'
		|| (event.type === 'tool_succeeded' && event.purpose === 'mutate')
		|| (event.type === 'hypothesis_tested' && event.outcome === 'rejected' && next.completion.status === 'failed')
		|| event.type === 'verification_requirement_changed'
		|| event.type === 'verification_failed'
		|| event.type === 'user_reported_reproduction'
		|| event.type === 'agent_hunks_reverted';

	const updatedEpisode: CausalEpisode = event.type === 'verification_requirement_changed'
		? { ...runtime.activeEpisode, verificationRequirement: event.requirement }
		: next.completion.requirement !== runtime.activeEpisode.verificationRequirement
			? { ...runtime.activeEpisode, verificationRequirement: next.completion.requirement }
			: runtime.activeEpisode;

	const eventTail = [...runtime.eventTail, storedEvent];
	let result: CausalRuntime = {
		...runtime,
		activeEpisode: reopens ? { ...updatedEpisode, status: 'active' } : updatedEpisode,
		snapshot: next,
		eventTail,
	};

	if (eventTail.length > MAX_EVENTS) {
		const oldest = eventTail[0];
		const baseRuntime: CausalRuntime = {
			...runtime,
			activeEpisode: { ...runtime.activeEpisode, status: runtime.baseEpisodeStatus ?? 'active' },
			snapshot: runtime.baseSnapshot,
			eventTail: [],
		};
		const stepped = oldest.type === 'legacy_migrated' || oldest.type === 'episode_started'
			? { snapshot: runtime.baseSnapshot, activeEpisode: { ...runtime.activeEpisode, status: runtime.baseEpisodeStatus ?? 'active' } }
			: reduceCausalEvent(baseRuntime, oldest);
		result = {
			...result,
			baseSnapshot: stepped.snapshot,
			baseThroughMessageIndex: oldest.messageIndex ?? runtime.baseThroughMessageIndex,
			baseEpisodeStatus: stepped.activeEpisode.status,
			eventTail: eventTail.slice(eventTail.length - MAX_EVENTS),
		};
	}

	if (event.type === 'user_confirmed_resolved') {
		const confirmed: CausalSnapshot = {
			...next,
			completion: { ...next.completion, verifiedCheck: 'user', verificationSufficient: true },
		};
		return markEpisodeResolved({ ...result, snapshot: confirmed }, confirmed, 'user');
	}

	const satisfied = next.completion.verificationSufficient === true && (
		next.completion.requirement === 'user' ? (event.type === 'episode_resolved' && event.authority === 'user')
			: next.completion.requirement === 'evidence' ? next.completion.verifiedCheck === 'evidence'
				: next.completion.requirement === 'test' ? next.completion.verifiedCheck === 'test'
					: (next.completion.verifiedCheck === 'diagnostics' || next.completion.verifiedCheck === 'test')
	);
	if (event.type === 'episode_resolved' && event.authority === next.completion.requiredAuthority && next.completion.status === 'verified' && satisfied) {
		return markEpisodeResolved(result, next, event.authority);
	}
	return result;
}

/** Parses model `open_questions` lines and updates the clarification ledger (`Tfs`). */
export function applyOpenQuestions(ledger: ClarificationLedger, lines: readonly string[], turn: number, episodeId?: string): ClarificationLedger {
	const questions = [...ledger.questions];
	let changed = false;
	const sameId = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
	for (const raw of lines) {
		const line = raw.trim();
		const answered = /^([A-Za-z]+\d+)\s*(?:->|\u2192)\s*answered\b\s*(?:\|\s*(?:Answer|Reason)\s*:\s*(.*))?$/i.exec(line);
		if (answered) {
			const ans = clip((answered[2] ?? '').replace(/\s+/g, ' ').trim(), MAX_CLARIFICATION_CHARS);
			const idx = questions.findIndex(q => sameId(q.id, answered[1]));
			if (ans && idx >= 0 && questions[idx].status !== 'answered') {
				questions[idx] = { ...questions[idx], status: 'answered', answer: ans, settledAtTurn: turn };
				changed = true;
			}
			continue;
		}
		const dropped = /^([A-Za-z]+\d+)\s*(?:->|\u2192)\s*(?:dropped|resolved|not needed)\b\s*(?:\|\s*(?:Reason|Why)\s*:\s*(.*))?$/i.exec(line);
		if (dropped) {
			const idx = questions.findIndex(q => sameId(q.id, dropped[1]));
			if (idx >= 0 && questions[idx].status !== 'answered' && questions[idx].status !== 'dropped') {
				const reason = clip((dropped[2] ?? '').replace(/\s+/g, ' ').trim(), MAX_CLARIFICATION_CHARS) || 'no longer needed';
				questions[idx] = { ...questions[idx], status: 'dropped', answer: reason, settledAtTurn: turn };
				changed = true;
			}
			continue;
		}
		const opened = /^([A-Za-z]+\d+)\s*[:.)]\s*(.+)$/.exec(line);
		if (!opened) {
			continue;
		}
		const [qText, ...whyParts] = opened[2].split(/\s*\|\s*(?:Why|Because)\s*:\s*/i);
		if (!qText.trim()) {
			continue;
		}
		const id = opened[1].toUpperCase();
		const idx = questions.findIndex(q => sameId(q.id, id));
		const existing = idx >= 0 ? questions[idx] : undefined;
		if (existing?.status === 'answered') {
			continue;
		}
		const why = whyParts.join(' ').trim();
		const item: ClarificationQuestion = {
			id,
			question: clip(qText.replace(/\s+/g, ' ').trim(), MAX_CLARIFICATION_CHARS),
			...(why ? { why: clip(why.replace(/\s+/g, ' ').trim(), MAX_CLARIFICATION_CHARS) } : {}),
			status: 'open',
			source: 'model',
			raisedAtTurn: existing?.raisedAtTurn ?? turn,
			...(episodeId ? { episodeId } : {}),
		};
		if (existing) {
			if (existing.status === 'open' && existing.question === item.question && existing.why === item.why) {
				continue;
			}
			questions[idx] = item;
		} else {
			questions.push(item);
		}
		changed = true;
	}
	if (!changed) {
		return ledger;
	}
	if (questions.length <= MAX_CLARIFICATIONS) {
		return { questions };
	}
	let toDrop = questions.length - MAX_CLARIFICATIONS;
	return { questions: questions.filter(q => (toDrop <= 0 || q.status === 'open') ? true : (toDrop--, false)) };
}

/** Records user answers from `ask_question` into the clarification ledger (`Bfs`). */
export function applyAskQuestionAnswers(
	ledger: ClarificationLedger,
	asked: readonly { readonly id: string; readonly question: string; readonly options?: readonly { readonly id: string; readonly label: string }[] }[],
	answers: readonly { readonly question_id: string; readonly selected: readonly string[] }[],
	turn: number,
): ClarificationLedger {
	const questions = [...ledger.questions];
	let changed = false;
	const sameId = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
	for (const q of asked) {
		const picked = (answers.find(a => sameId(a.question_id, q.id))?.selected ?? []).map(s => s.trim()).filter(Boolean);
		const resolved = picked.length
			? clip(picked.map(s => q.options?.find(o => o.id === s || o.label.trim() === s)?.label.trim() ?? s).join('; '), MAX_CLARIFICATION_CHARS)
			: undefined;
		const idx = questions.findIndex(item => sameId(item.id, q.id));
		const prev = idx >= 0 ? questions[idx] : undefined;
		const nextItem: ClarificationQuestion = resolved
			? {
				id: prev?.id ?? q.id,
				question: prev?.question ?? clip(q.question.replace(/\s+/g, ' ').trim(), MAX_CLARIFICATION_CHARS),
				...(prev?.why ? { why: prev.why } : {}),
				status: 'answered',
				answer: resolved,
				source: prev?.source ?? 'panel',
				...(prev?.raisedAtTurn !== undefined ? { raisedAtTurn: prev.raisedAtTurn } : {}),
				settledAtTurn: turn,
			}
			: {
				id: prev?.id ?? q.id,
				question: prev?.question ?? clip(q.question.replace(/\s+/g, ' ').trim(), MAX_CLARIFICATION_CHARS),
				...(prev?.why ? { why: prev.why } : {}),
				status: 'dropped',
				answer: 'the user skipped it; go on with your best guess and say so',
				source: prev?.source ?? 'panel',
				...(prev?.raisedAtTurn !== undefined ? { raisedAtTurn: prev.raisedAtTurn } : {}),
				settledAtTurn: turn,
			};
		if (prev) {
			questions[idx] = nextItem;
		} else {
			questions.push(nextItem);
		}
		changed = true;
	}
	return changed ? { questions } : ledger;
}

export function openQuestionsOf(ledger: ClarificationLedger | undefined, episodeId?: string): ClarificationQuestion[] {
	return (ledger?.questions ?? []).filter(q => q.status === 'open' && (!episodeId || !q.episodeId || q.episodeId === episodeId));
}

export function formatClarificationLines(ledger: ClarificationLedger | undefined, episodeId?: string, asker: 'self' | 'lead' = 'self'): string[] {
	const answered = (ledger?.questions ?? []).filter(q => q.status === 'answered');
	const open = openQuestionsOf(ledger, episodeId);
	const lines: string[] = [];
	if (answered.length > 0) {
		lines.push('User clarifications (the user\'s own answers: they outrank your assumptions, and are settled, so do not ask them again; when one changes the target, scope, done-when or a hypothesis, update the causal trace):');
		for (const q of answered.slice(-12)) {
			lines.push(`  - ${q.id}: ${q.question} -> ${q.answer}`);
		}
	}
	if (open.length > 0) {
		lines.push(asker === 'lead'
			? `Open questions for the user (${open.length}; put them with their ids in your report; record an answer with "Qn -> answered | Answer: ...", or drop with "Qn -> dropped | Reason: ..." once the code settles it):`
			: `Open questions for the user (${open.length}; ask them with ask_question, question id = the Q id, or drop one with "Qn -> dropped | Reason: ..." once the code settles it):`);
		for (const q of open) {
			lines.push(`  - ${q.id}: ${q.question}${q.why ? ` (why: ${q.why})` : ''}`);
		}
	}
	return lines;
}

/** Completion guard line (`gxs`). */
export function completionGuardLine(completion: CausalCompletion | undefined): string | undefined {
	if (!completion || completion.status === 'resolved') {
		return undefined;
	}
	return completion.requirement === 'user'
		? 'Completion: only the user can confirm this outcome — once it is changed, say what changed and exactly what they should check; do not call it fixed before they confirm.'
		: 'Completion guard: not proven yet — say what changed and how it was checked; do not call it fixed until the proof passes.';
}

const formatFileList = (files: readonly string[]): string =>
	files.length === 0 ? 'the last change' : `the change to ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` (+${files.length - 3} more)` : ''}`;

/** Failed user-report reminder (`fxs`). */
export function failedUserReportLine(snapshot: CausalSnapshot): string | undefined {
	if (snapshot.completion.status === 'resolved') {
		return undefined;
	}
	const last = snapshot.facts.interventions[snapshot.facts.interventions.length - 1];
	if (!last || !snapshot.facts.failedInterventionIds.includes(last.id) || snapshot.facts.revertedInterventionIds.includes(last.id)) {
		return undefined;
	}
	return `User report: ${formatFileList(last.files)} did not fix it; it is still in the files — keep, adjust or undo it as the evidence shows.`;
}

/** Whether a snapshot has real causal state worth injecting (`U0a`). */
export function hasMeaningfulCausalState(snapshot: CausalSnapshot | undefined): boolean {
	if (!snapshot) {
		return false;
	}
	return snapshot.phase !== 'OBSERVE'
		|| snapshot.confidence.level !== 'LOW'
		|| hasConcreteRootCause(snapshot.rootCause)
		|| !!snapshot.causalGraph
		|| snapshot.hypotheses.length > 0
		|| snapshot.evidenceLog.length > 0
		|| !!snapshot.mechanism
		|| !!snapshot.fix
		|| !!snapshot.pendingPrediction
		|| snapshot.facts.editedFiles.length > 0;
}

/** Builds Breezell's `<current_causal_state>` dynamic state block for the current turn. */
export function formatCurrentCausalState(
	snapshot: CausalSnapshot | undefined,
	ledger?: ClarificationLedger,
	asker: 'self' | 'lead' = 'self',
	interjection?: { readonly kind: string; readonly primaryGoal?: string; readonly text?: string },
): string {
	const hasClarifications = (ledger?.questions.length ?? 0) > 0;
	const hasCustomProof = !!snapshot && snapshot.completion.requirement !== 'diagnostics';
	const hasInterjection = Boolean(interjection && interjection.kind !== 'none');
	if (!snapshot || (!hasMeaningfulCausalState(snapshot) && !hasClarifications && !hasCustomProof && !hasInterjection)) {
		return '';
	}
	const evidence = snapshot.evidenceLog ?? [];
	const hypotheses = snapshot.hypotheses ?? [];
	const positive = evidence.filter(e => e.tier === '++' || e.tier === '+').length;
	const negative = evidence.filter(e => e.tier === '-' || e.tier === '--').length;
	const c = snapshot.completion;
	const activeH = hypotheses.filter(h => h.status === 'testing').map(h => {
		const age = c.status !== 'resolved' && h.createdAtTurn !== undefined ? snapshot.turnCount - h.createdAtTurn : null;
		const stale = age !== null && age >= 2 ? ` (testing for ${age} turns)` : '';
		return `${h.id}: ${h.description || '(no description)'} \u2192 Kill: ${h.killCriterion || '(none)'}${stale}`;
	}).join('\n  ');
	const confirmedH = hypotheses.filter(h => h.status === 'confirmed').map(h => `${h.id} (confirmed)`).join(', ');
	const rejectedH = hypotheses.filter(h => h.status === 'rejected').map(h => `${h.id}${h.lesson ? ` (lesson: ${h.lesson})` : ''}`).join(', ');
	const stuck = snapshot.stagnationKey && snapshot.stuckTurns >= 2 ? ` (STUCK ${snapshot.stuckTurns} unchanged causal updates)` : '';
	const recentCorr = snapshot.corrections?.slice(-3) ?? [];
	const corrLine = recentCorr.length > 0
		? `Recent system corrections: ${recentCorr.map(cItem => `${cItem.kind}@t${cItem.turn}${cItem.summary ? ` (${cItem.summary.length > 160 ? `${cItem.summary.slice(0, 159)}\u2026` : cItem.summary})` : ''}`).join('; ')}`
		: null;
	const recentEv = evidence.slice(-6).map(e => `  - [${e.tier}${e.sourceTool ? `@${e.sourceTool}` : ''}] ${e.content}`).join('\n');
	const lines = [
		'<current_causal_state>',
		snapshot.target ? `Target: ${snapshot.target}` : null,
		interjection && interjection.kind !== 'none'
			? `Active task stack: primary="${interjection.primaryGoal || snapshot.target || ''}" | interjection(${interjection.kind})="${interjection.text || ''}" (keep Target locked on the primary task)`
			: null,
		snapshot.symptom ? `Symptom: ${snapshot.symptom}` : null,
		snapshot.doneCriteria ? `Done when: ${snapshot.doneCriteria}` : null,
		`Phase: ${snapshot.phase}`,
		`Reducer stage: ${snapshot.stage}`,
		`Completion: ${c.status} (requirement: ${c.requirement}, required authority: ${c.requiredAuthority}${c.verifiedCheck ? `, strongest check: ${c.verifiedCheck}` : ''}${c.verificationSufficient === false ? ', coverage: partial' : c.verificationSufficient === true ? ', coverage: complete' : ''}${c.verifiedBy ? `, verified by: ${c.verifiedBy}` : ''})`,
		completionGuardLine(c) ?? null,
		failedUserReportLine(snapshot) ?? null,
		`Root cause: ${snapshot.rootCause || '(unidentified)'}`,
		snapshot.mechanism ? `Mechanism: ${snapshot.mechanism}` : null,
		`Confidence: ${snapshot.confidence.level}${stuck}`,
		snapshot.confidence.history.length > 0 ? `Confidence history: ${snapshot.confidence.history.slice(-4).join(' \u2192 ')}` : null,
		activeH ? `Active hypotheses:\n  ${activeH}` : 'Active hypotheses: (none — propose new ones if root cause not yet identified)',
		confirmedH ? `Confirmed hypotheses: ${confirmedH}` : null,
		rejectedH ? `Rejected hypotheses: ${rejectedH}` : null,
		`Evidence count: ${positive} positive, ${negative} negative (of ${evidence.length} entries${snapshot.evidenceSummary ? ` + earlier summary: ${snapshot.evidenceSummary}` : ''})`,
		recentEv ? `Recent grounded evidence:\n${recentEv}` : null,
		snapshot.causalGraph ? `Causal graph: ${snapshot.causalGraph}` : null,
		snapshot.counterfactual ? `Last counterfactual: ${snapshot.counterfactual}` : null,
		snapshot.fix ? `Pending fix: ${snapshot.fix}` : null,
		snapshot.verify ? `Pending verify: ${snapshot.verify}` : null,
		snapshot.pendingPrediction ? `OPEN PREDICTION (turn ${snapshot.pendingPrediction.madeAtTurn}) — close with Verdict: matched/mismatched: "${snapshot.pendingPrediction.prediction.slice(0, 200)}"` : null,
		...formatClarificationLines(ledger, snapshot.episodeId, asker),
		`Turn: ${snapshot.turnCount}`,
		corrLine,
		'</current_causal_state>',
	];
	return lines.filter((line): line is string => Boolean(line)).join('\n');
}

const MODE_LABELS: Readonly<Record<string, string>> = {
	agent: 'Agent',
	entanglement: 'Entanglement',
	analyze: 'Analyze',
	plan: 'Plan',
	chat: 'Chat',
	normal: 'Chat',
};

/** Authoritative Entanglement protocol bootstrap injected once on resumed/mid-session turns where a custom system prompt was not bound at session creation. */
export function entanglementSessionBootstrapNotice(): string {
	return [
		'<breezell-entanglement>',
		'Breezell is running this conversation in Entanglement (Causal Verification) mode.',
		'- Record causal progress with the `update_causal_trace` tool IN PARALLEL with your read, edit, MCP, or test tool calls (0 extra turns). On your first trace of an episode, set `target`, `symptom`, `proof` (`diagnostics` | `test` | `user`), `phase`, `reason`, `summary`, and concrete `hypotheses` / `graph` / `root_cause` grounded in real tool output.',
		'- Do NOT call `update_steps` or `update_todo_list` while in Entanglement mode — the Entanglement Dashboard tracks investigation state instead.',
		'- NEVER write ```causal fences, causal field lists (`Phase:`, `Root cause:`, `H1:`), or `<current_causal_state>` in your visible reply. Lead with the concrete result.',
		'</breezell-entanglement>',
	].join('\n');
}

const GENERIC_CONTINUATION_TOKEN = '(?:(?:继续|接着)(?:写|做|改|弄|干|跑|执行|运行|推进|完成)?|开始|开始执行|全面推进|好的|好|行|嗯|收到|确定|重试|再试|再试试|再来一次|试试|试一下|安装了|装好了|已安装|更新了|现在呢|你来运行|你来执行|你来跑|你来弄|你来修|你来改|你来做|你来处理|你来操作|帮我运行|帮我执行|帮我跑|直接运行|直接执行|运行一下|执行一下|跑一下|吧|啊|呀|请|continue|go on|proceed|resume|keep going|keep working|go ahead|start|ok|okay|yes|yep|sure|done|retry|try again|next|please|pls|run it|you run it|execute it|do it|please run|run that)';
const GENERIC_CONTINUATION_RE = new RegExp(`^${GENERIC_CONTINUATION_TOKEN}(?:[！!。.？?…~，,\\s]+${GENERIC_CONTINUATION_TOKEN}){0,2}[！!。.？?…~，,\\s]*$`, 'i');

/** Returns true when a user message is a short continuation/ack phrase (e.g. "继续", "continue", "ok") rather than a substantive task description. */
export function isGenericContinuationText(text: string | undefined): boolean {
	const clean = sanitizeText(text);
	if (!clean) {
		return true;
	}
	return GENERIC_CONTINUATION_RE.test(clean);
}

/**
 * Extracts a meaningful investigation target from the latest user message, falling back to recent conversation
 * history when the latest message is a generic continuation phrase such as "继续" or "continue".
 */
export function deriveInvestigationTarget(
	userText: string | undefined,
	history?: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[],
): string | undefined {
	const ownLine = sanitizeText((userText ?? '').split(/\r?\n/, 1)[0] ?? '');
	if (ownLine && !isGenericContinuationText(ownLine)) {
		return clip(ownLine, 180);
	}
	if (!history?.length) {
		return undefined;
	}
	// First pass: latest substantive user message in history.
	for (let i = history.length - 1; i >= 0; i--) {
		const entry = history[i];
		if (entry.role !== 'user') {
			continue;
		}
		const line = sanitizeText(entry.text.split(/\r?\n/, 1)[0] ?? '');
		if (line && !isGenericContinuationText(line) && !/^\[[^\]]+\s+used\s+/i.test(line)) {
			return clip(line, 180);
		}
	}
	// Second pass: latest substantive assistant prose line (skipping synthetic tool-call logs).
	for (let i = history.length - 1; i >= 0; i--) {
		const entry = history[i];
		if (entry.role !== 'assistant') {
			continue;
		}
		for (const rawLine of entry.text.split(/\r?\n/)) {
			const line = sanitizeText(rawLine.replace(/^#+\s*/, ''));
			if (!line || /^\[[^\]]+\s+used\s+/i.test(line) || /^\[STOPPED BY USER\]/i.test(line) || /^(?:OK|File created successfully|No lint errors)/i.test(line)) {
				continue;
			}
			if (line.length >= 6 && !isGenericContinuationText(line)) {
				return clip(line, 180);
			}
		}
	}
	return undefined;
}

/** Mode-switch notice matching Breezell's `Kkn` when a conversation switches to or from Entanglement mid-session. */
export function entanglementModeSwitchNotice(fromMode: string, toMode: string): string {
	if (!fromMode || !toMode || fromMode === toMode || (fromMode !== 'entanglement' && toMode !== 'entanglement')) {
		return '';
	}
	const from = MODE_LABELS[fromMode] ?? fromMode;
	const to = MODE_LABELS[toMode] ?? toMode;
	const detail = toMode === 'entanglement'
		? ' Entanglement starts a fresh causal episode for the next causal work: look at what the request points at first, then call update_causal_trace (in parallel with your reads/edits) with phase, root_cause and target/symptom/done_when for the new target, and hypotheses grounded in what you saw — even if earlier turns already worked on it in Agent mode. Never write causal field labels or ```causal fences in your visible reply. Do not continue the previous Agent reply shape.'
		: ` ${to} Mode does not use the causal engine. Do not call update_causal_trace (it is not available), do not emit a \`\`\`causal\`\`\` block, do not continue the Entanglement episode, and do not copy earlier causal-card formatting. Answer with ordinary ${to} prose and tools only.`;
	const leftPlan = fromMode === 'plan' && toMode !== 'plan'
		? ' You are no longer in Plan mode. Do not say the user is still in Plan and do not refuse code edits because of Plan permissions — you may edit implementation files now.'
		: '';
	return `[System Notice] The user changed the chat mode from ${from} to ${to} for this turn. Earlier messages in this thread were produced under ${from} mode and are not a style or workflow to continue. Follow ${to} Mode now.${detail}${leftPlan}`;
}

/** Strips accidental ```` ```causal ... ``` ```` blocks, `<entanglement_intent>`, and `<current_causal_state>` tags from visible reply text. */
export function stripCausalProtocolText(text: string): { readonly text: string; readonly dropped: boolean } {
	if (!text) {
		return { text: '', dropped: false };
	}
	let out = text;
	let dropped = false;
	const fenced = /(?:^|\r?\n)[ \t]*```causal[^\n]*\r?\n[\s\S]*?(?:\r?\n[ \t]*```[ \t]*(?=\r?\n|$)|```|$)/gi;
	if (fenced.test(out)) {
		dropped = true;
		out = out.replace(fenced, '');
	}
	const stateBlock = /<current_causal_state\b[^>]*>[\s\S]*?(?:<\/current_causal_state>|$)|<\/current_causal_state>/gi;
	if (stateBlock.test(out)) {
		dropped = true;
		out = out.replace(stateBlock, '');
	}
	const intent = /<entanglement_intent\b[^>]*>[\s\S]*?(?:<\/entanglement_intent>|$)|<\/entanglement_intent>/gi;
	if (intent.test(out)) {
		out = out.replace(intent, '');
	}
	if (dropped) {
		out = out.replace(/\n{3,}/g, '\n\n').replace(/^\s*\n+/, '');
	}
	return { text: out, dropped };
}

/**
 * Low-latency streaming filter for Entanglement replies: emits ordinary text chunks immediately and only buffers
 * when a potential ```` ```causal ```` fence, `<entanglement_intent>`, or `<current_causal_state>` tag begins.
 */
export class CausalTextStreamFilter {
	private mode: 'pass' | 'causal' | 'intent' | 'state' = 'pass';
	private pending = '';
	private droppedFlag = false;
	private atLineStart = true;

	get dropped(): boolean {
		return this.droppedFlag;
	}

	private emitText(text: string): string {
		if (text) {
			this.atLineStart = text.endsWith('\n');
		}
		return text;
	}

	push(chunk: string): string {
		if (!chunk) {
			return '';
		}
		this.pending += chunk;
		let emitted = '';
		while (this.pending.length > 0) {
			if (this.mode === 'causal') {
				const close = /(?:^|\r?\n)[ \t]*```[ \t]*(?=\r?\n|$)/.exec(this.pending);
				if (!close) {
					// Keep only the tail that could contain the start of a closing fence.
					if (this.pending.length > 32) {
						this.pending = this.pending.slice(-32);
					}
					break;
				}
				this.pending = this.pending.slice(close.index + close[0].length).replace(/^\r?\n/, '');
				this.atLineStart = true;
				this.mode = 'pass';
				continue;
			}
			if (this.mode === 'intent') {
				const close = /<\/entanglement_intent>/i.exec(this.pending);
				if (!close) {
					if (this.pending.length > 32) {
						this.pending = this.pending.slice(-32);
					}
					break;
				}
				this.pending = this.pending.slice(close.index + close[0].length);
				this.mode = 'pass';
				continue;
			}
			if (this.mode === 'state') {
				const close = /<\/current_causal_state>/i.exec(this.pending);
				if (!close) {
					if (this.pending.length > 32) {
						this.pending = this.pending.slice(-32);
					}
					break;
				}
				this.pending = this.pending.slice(close.index + close[0].length).replace(/^\r?\n/, '');
				this.atLineStart = true;
				this.mode = 'pass';
				continue;
			}
			// Pass mode: find earliest marker (` ```causal ` at start-of-line, `<entanglement_intent>`, or `<current_causal_state>`).
			const causalMatch = this.atLineStart
				? /^[ \t]*```causal\b/i.exec(this.pending) ?? /\r?\n[ \t]*```causal\b/i.exec(this.pending)
				: /\r?\n[ \t]*```causal\b/i.exec(this.pending);
			const causalAt = causalMatch ? causalMatch.index + (/^\r?\n/.exec(causalMatch[0])?.[0].length ?? 0) : -1;
			const candidates = [
				{ kind: 'causal' as const, at: causalAt },
				{ kind: 'intent' as const, at: this.pending.search(/<entanglement_intent\b/i) },
				{ kind: 'state' as const, at: this.pending.search(/<current_causal_state\b/i) },
			].filter(c => c.at >= 0).sort((a, b) => a.at - b.at);
			const earliest = candidates[0];
			if (earliest) {
				emitted += this.emitText(this.pending.slice(0, earliest.at));
				this.pending = this.pending.slice(earliest.at);
				if (earliest.kind === 'causal') {
					const nl = this.pending.indexOf('\n');
					if (nl < 0) {
						// Wait for the opening fence line to finish.
						break;
					}
					this.droppedFlag = true;
					this.pending = this.pending.slice(nl + 1);
					this.mode = 'causal';
				} else {
					const gt = this.pending.indexOf('>');
					if (gt < 0) {
						break;
					}
					if (earliest.kind === 'state') {
						this.droppedFlag = true;
					}
					this.pending = this.pending.slice(gt + 1);
					this.mode = earliest.kind;
				}
				continue;
			}
			// Check for a partial marker prefix at the very end of `pending` (e.g. "```cau", "<entangle", or "<current_").
			const hold = partialMarkerLength(this.pending, this.atLineStart);
			if (hold > 0) {
				emitted += this.emitText(this.pending.slice(0, this.pending.length - hold));
				this.pending = this.pending.slice(this.pending.length - hold);
			} else {
				emitted += this.emitText(this.pending);
				this.pending = '';
			}
			break;
		}
		return emitted;
	}

	flush(): string {
		if (this.mode !== 'pass') {
			this.pending = '';
			this.mode = 'pass';
			return '';
		}
		const rest = this.emitText(this.pending);
		this.pending = '';
		return rest;
	}
}

function partialMarkerLength(text: string, atLineStart = true): number {
	const prefixes = ['<entanglement_intent>', '<current_causal_state>'];
	const lastNl = text.lastIndexOf('\n');
	const tailLine = lastNl >= 0 ? text.slice(lastNl + 1) : text;
	const lineIsFresh = lastNl >= 0 || atLineStart;
	let maxHold = 0;
	if (lineIsFresh) {
		const trimmed = tailLine.replace(/^[ \t]+/, '').toLowerCase();
		if (trimmed.length > 0 && trimmed.length < '```causal'.length && '```causal'.startsWith(trimmed)) {
			maxHold = Math.max(maxHold, tailLine.length);
		}
	}
	const lower = text.toLowerCase();
	for (const marker of prefixes) {
		const limit = Math.min(marker.length - 1, lower.length);
		for (let len = limit; len >= 1; len--) {
			if (lower.endsWith(marker.slice(0, len))) {
				maxHold = Math.max(maxHold, len);
				break;
			}
		}
	}
	return maxHold;
}

const VALIDATION_COMMAND_RE = /(?:^|[\s"'/\\;&|])(?:test|tests|unittest|ctest|lint|[a-z0-9_-]*lint|flake8|mypy|pyright|biome|ruff\s+check|check|build|compile|typecheck|tsc|mocha|pytest|vitest|jest|phpunit|rspec|go\s+(?:test|vet)|cargo\s+(?:test|check|clippy)|dotnet\s+(?:test|build)|(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+(?:test|lint|check|typecheck|validate|build)))\b/i;
const TEST_COMMAND_RE = /(?:^|[\s"'/\\;&|])(?:test|tests|unittest|ctest|mocha|pytest|vitest|jest|phpunit|rspec|go\s+test|cargo\s+test|dotnet\s+test|node\s+--test|(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+test))\b/i;
const MUTATE_TOOLS: ReadonlySet<string> = new Set(['edit_file', 'write_to_file', 'delete_file_or_folder', 'rename_file_or_folder', 'Edit', 'MultiEdit', 'Write']);
const READ_VERIFY_TOOLS: ReadonlySet<string> = new Set([
	'read_file', 'read', 'Read', 'Grep', 'Glob', 'LS', 'search_web', 'WebFetch', 'WebSearch',
	'find_symbol', 'read_lint_errors', 'memories_recall',
	'breezell_lsp_find_definition', 'breezell_lsp_find_references', 'breezell_lsp_call_hierarchy', 'breezell_lsp_hover',
	'run_terminal_cmd', 'Bash', 'run_script', 'browser', 'db',
]);
const IGNORED_TOOLS: ReadonlySet<string> = new Set([
	CAUSAL_TRACE_TOOL, 'ask_question', 'update_plan', 'update_todo_list', 'update_steps',
	'list_user_terminals', 'read_user_terminal', 'find_setting', 'update_memory', 'await',
]);

/** Strips MCP prefix (`mcp_breezell_` / `mcp__breezell__`) and formats bridged user MCP names cleanly (`blender/execute_blender_code`). */
export function canonicalToolName(name: string): string {
	const stripped = name.replace(/^mcp_+breezell_+/, '');
	const mcp = /^([a-zA-Z0-9-]+)__(.+)$/.exec(stripped);
	if (mcp) {
		const server = mcp[1];
		const rawTool = mcp[2];
		const prefix = `${server.replace(/-/g, '_')}_`;
		const tool = rawTool.toLowerCase().startsWith(prefix.toLowerCase()) && rawTool.length > prefix.length
			? rawTool.slice(prefix.length)
			: rawTool;
		return `${server}/${tool}`;
	}
	return stripped;
}

/** Classifies a tool call's causal purpose (`_causalToolPurpose`). */
export function classifyCausalToolPurpose(toolName: string, input: Record<string, unknown> | undefined, snapshot: CausalSnapshot | undefined): CausalToolPurpose | undefined {
	const name = canonicalToolName(toolName);
	if (IGNORED_TOOLS.has(name)) {
		return undefined;
	}
	const status = snapshot?.completion.status;
	const hasEdits = status === 'modified' || status === 'verified';
	if (name === 'read_lint_errors') {
		return hasEdits && (snapshot?.completion.modifiedArtifacts.length ?? 0) > 0 ? 'validate' : 'verify';
	}
	if (MUTATE_TOOLS.has(name) || (name === 'run_script' && /tools\.(?:edit_file|write_to_file)\s*\(/.test(typeof input?.script === 'string' ? input.script : ''))) {
		return 'mutate';
	}
	if ((name === 'run_terminal_cmd' || name === 'Bash') && hasEdits) {
		const cmd = typeof input?.command === 'string' ? input.command : '';
		if (VALIDATION_COMMAND_RE.test(cmd)) {
			return 'validate';
		}
	}
	return READ_VERIFY_TOOLS.has(name) && (snapshot?.stage === 'verify' || snapshot?.pendingPrediction) ? 'verify' : 'locate';
}

/** Extracts file artifact paths from tool input and/or `run_script` result text. */
export function extractToolArtifacts(toolName: string, input: Record<string, unknown> | undefined, resultText?: string): string[] {
	const name = canonicalToolName(toolName);
	const out: string[] = [];
	if (input && typeof input === 'object') {
		const fields = name === 'delete_file_or_folder'
			? []
			: name === 'rename_file_or_folder'
				? [input.new_uri, input.newUri]
				: [input.uri, input.file_path, input.path, input.filepath, input.Path, input.AbsolutePath, input.FilePath, input.old_uri, input.new_uri];
		for (const f of fields) {
			if (typeof f === 'string' && f.trim()) {
				out.push(f.trim());
			}
		}
	}
	if (name === 'run_script' && resultText) {
		const section = /Edited files:\r?\n((?:- .+\r?\n?)+)/.exec(resultText);
		if (section) {
			for (const line of section[1].split(/\r?\n/)) {
				const m = /^-\s+(.+)$/.exec(line.trim());
				if (m?.[1]) {
					out.push(m[1].trim());
				}
			}
		}
	}
	return dedupe(out);
}

/** Parses Breezell edit/lint/terminal result text into an objective diagnostics/test verification outcome. */
export function parseToolVerificationOutcome(
	toolName: string,
	input: Record<string, unknown> | undefined,
	result: { readonly text: string; readonly isError?: boolean },
): { readonly kind: 'passed' | 'failed'; readonly check: 'diagnostics' | 'test'; readonly summary: string } | undefined {
	const name = canonicalToolName(toolName);
	const text = result.text ?? '';
	if (name === 'edit_file' || name === 'write_to_file' || name === 'run_script') {
		if (result.isError) {
			return undefined;
		}
		if (/Lint errors INTRODUCED by this change|Lint errors found after this change:|Batch diagnostics:[^.\n]*?[1-9]\d* issue\(s\) reported/i.test(text)) {
			return { kind: 'failed', check: 'diagnostics', summary: `${name} reported lint errors` };
		}
		if (/No lint errors in this file\.|No new lint errors from this change\.|Lint warnings introduced by this change|Batch diagnostics:\s*completed;[^.\n]*?0 issue\(s\) reported/i.test(text)) {
			return { kind: 'passed', check: 'diagnostics', summary: `${name} diagnostics clean` };
		}
		return undefined;
	}
	if (name === 'read_lint_errors') {
		if (result.isError) {
			return undefined;
		}
		if (/No lint errors found\./i.test(text)) {
			return { kind: 'passed', check: 'diagnostics', summary: 'read_lint_errors reported no errors' };
		}
		if (/Error message:\s*\(error\)/i.test(text) || (/Error\s+1:/i.test(text) && !/Error message:\s*\(warning\)/i.test(text))) {
			return { kind: 'failed', check: 'diagnostics', summary: 'read_lint_errors reported errors' };
		}
		if (/Error\s+1:/i.test(text)) {
			return { kind: 'passed', check: 'diagnostics', summary: 'read_lint_errors reported warnings only' };
		}
		return undefined;
	}
	if (name === 'run_terminal_cmd' || name === 'Bash') {
		const cmd = typeof input?.command === 'string' ? input.command : '';
		if (!VALIDATION_COMMAND_RE.test(cmd)) {
			return undefined;
		}
		if (/interrupted by the user|Exit code UNKNOWN|\(exit code unknown\)|task_id:\s*\S+.*still running/i.test(text)) {
			return undefined;
		}
		const check: 'diagnostics' | 'test' = TEST_COMMAND_RE.test(cmd) ? 'test' : 'diagnostics';
		const exitMatch = /\(exit code (\d+)(?: \(inferred|\))/.exec(text);
		if (exitMatch) {
			const code = Number(exitMatch[1]);
			return code === 0
				? { kind: 'passed', check, summary: `${cmd.slice(0, 80)} exited 0` }
				: { kind: 'failed', check, summary: `${cmd.slice(0, 80)} failed (exit code ${code})` };
		}
		if (result.isError) {
			return { kind: 'failed', check, summary: `${cmd.slice(0, 80)} failed` };
		}
		return { kind: 'passed', check, summary: `${cmd.slice(0, 80)} passed` };
	}
	return undefined;
}

function parseHypothesesFromLines(lines: readonly string[] | null, existing: readonly CausalHypothesis[], turn: number): CausalHypothesis[] {
	const byId = new Map(existing.map(h => [h.id, h]));
	const out: CausalHypothesis[] = [];
	const seen = new Set<string>();
	for (const raw of lines ?? []) {
		const m = /^\s*-?\s*(H\d+)\s*[:\uff1a]\s*(.+)/i.exec(raw);
		if (!m) {
			continue;
		}
		const id = m[1].toUpperCase();
		if (seen.has(id)) {
			continue;
		}
		seen.add(id);
		const body = m[2].trim();
		let status: 'testing' | 'confirmed' | 'rejected' = 'testing';
		if (/[([]confirmed[)\]]/i.test(body) || /(?:\u2192|->|\u2014|--|\bstatus\s*[:\uff1a])\s*confirmed\b/i.test(body)) {
			status = 'confirmed';
		} else if (/[([]rejected[)\]]/i.test(body) || /(?:\u2192|->|\u2014|--|\bstatus\s*[:\uff1a])\s*rejected\b/i.test(body)) {
			status = 'rejected';
		}
		const prev = byId.get(id);
		const kill = /Kill\s*(?:(?:criterion|criteria)\s*)?[:\uff1a]\s*([^|]+?)(?:\s*\||\s*$)/i.exec(body)?.[1]?.trim() || prev?.killCriterion || '';
		const lesson = /Lesson\s*[:\uff1a]\s*(.+)/i.exec(body)?.[1]?.trim() ?? prev?.lesson;
		const description = body
			.replace(/\s*[([]\s*(?:testing|confirmed|rejected)\s*[)\]]/gi, '')
			.replace(/\s*(?:\u2192|->|\u2014|--|\bstatus\s*[:\uff1a])\s*(?:testing|confirmed|rejected)\b/gi, '')
			.replace(/\s*\|\s*Kill\s*(?:(?:criterion|criteria)\s*)?[:\uff1a].*/i, '')
			.replace(/Kill\s*(?:(?:criterion|criteria)\s*)?[:\uff1a].*/i, '')
			.replace(/\s*\|\s*Lesson\s*[:\uff1a].*/i, '')
			.replace(/Lesson\s*[:\uff1a].*/i, '')
			.trim() || prev?.description || '';
		out.push({
			id,
			description,
			status,
			...(kill ? { killCriterion: kill } : {}),
			...(lesson ? { lesson } : {}),
			createdAtTurn: prev?.createdAtTurn ?? turn,
			lastTouchedTurn: turn,
		});
	}
	for (const prev of existing) {
		if (!seen.has(prev.id)) {
			out.push({ ...prev, createdAtTurn: prev.createdAtTurn ?? Math.max(0, turn - 1) });
		}
	}
	return out;
}

function fnv1aHash(text: string): string {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return `v2-${text.length}-${(h >>> 0).toString(36)}`;
}

function buildProposalFromTrace(input: ValidatedCausalTraceInput, prev: CausalSnapshot | undefined, options?: { readonly preserveEpisode?: boolean }): CausalProposal {
	const normTarget = (t?: string | null) => (t ?? '').trim().replace(/\s+/g, '').toLowerCase();
	const targetChanged = !options?.preserveEpisode && !!prev?.target && !!input.target && normTarget(prev.target) !== normTarget(input.target);
	const restarting = !options?.preserveEpisode && !!prev && (targetChanged || (input.phase === 'OBSERVE' && /^UNKNOWN\b/i.test(input.rootCause ?? '') && (prev.phase !== 'OBSERVE' || hasConcreteRootCause(prev.rootCause))));
	const base = restarting ? undefined : prev;
	const turnCount = (base?.turnCount ?? 0) + 1;
	const rootCause = input.rootCause || base?.rootCause || 'UNKNOWN';
	let hypotheses = parseHypothesesFromLines(input.hypotheses, base?.hypotheses ?? [], turnCount);
	// When the model closes an open prediction with `verdict: matched` while omitting `hypotheses` (per "Omit unchanged fields"),
	// automatically mark the sole active testing hypothesis as confirmed (still subject to grounded backing-tool check in ingestTraceCall).
	if (!input.hypotheses?.length && base?.pendingPrediction && input.verdict && /^matched\b/i.test(input.verdict)) {
		const testingIds = hypotheses.filter(h => h.status === 'testing').map(h => h.id);
		if (testingIds.length === 1) {
			hypotheses = hypotheses.map(h => h.id === testingIds[0] ? { ...h, status: 'confirmed', lastTouchedTurn: turnCount } : h);
		}
	}
	const evidenceLog: CausalEvidence[] = [...(base?.evidenceLog ?? [])];
	const graph = input.graph || base?.causalGraph || '';
	const edges = parseCausalGraphEdges(graph);
	let pendingPrediction = base?.pendingPrediction;
	if (input.verdict) {
		pendingPrediction = undefined;
	}
	if (pendingPrediction && hypotheses.length > 0 && hypotheses.every(h => h.status !== 'testing')) {
		pendingPrediction = undefined;
	}
	if (input.predict) {
		pendingPrediction = { intervention: input.intervention || pendingPrediction?.intervention || '', prediction: input.predict, madeAtTurn: turnCount };
	}
	let level: CausalConfidenceLevel = base?.confidence.level ?? 'LOW';
	if (input.confidence) {
		const arrow = /\b(LOW|MEDIUM|HIGH)\s*(?:\u2192|->)\s*(LOW|MEDIUM|HIGH)\b/i.exec(input.confidence);
		if (arrow) {
			level = arrow[2].toUpperCase() as CausalConfidenceLevel;
		} else if (/\bHIGH\b/i.test(input.confidence)) {
			level = 'HIGH';
		} else if (/\bMEDIUM\b/i.test(input.confidence)) {
			level = 'MEDIUM';
		} else if (/\bLOW\b/i.test(input.confidence)) {
			level = 'LOW';
		}
	}
	const positive = evidenceLog.filter(e => e.tier === '++' || e.tier === '+').length;
	if (level === 'HIGH' && (!hasConcreteRootCause(rootCause) || positive < 2)) {
		level = 'MEDIUM';
	}
	const history = [...(base?.confidence.history ?? [])];
	history.push(base && base.confidence.level !== level ? `${base.confidence.level}\u2192${level}` : level);
	const latestEv = evidenceLog[evidenceLog.length - 1];
	const stagnationKey = fnv1aHash(JSON.stringify({
		phase: input.phase,
		confidence: level,
		rootCause,
		target: input.target ?? base?.target ?? '',
		symptom: input.symptom ?? base?.symptom ?? '',
		doneCriteria: input.doneWhen ?? base?.doneCriteria ?? '',
		fix: input.fix ?? base?.fix ?? '',
		verify: input.verify ?? base?.verify ?? '',
		causalGraph: graph,
		evidenceCount: evidenceLog.length,
		latestEvidence: latestEv ? [latestEv.tier, latestEv.content, latestEv.sourceTool ?? ''] : null,
		hypotheses: hypotheses.map(h => [h.id, h.status, h.description, h.killCriterion ?? '', h.lesson ?? '']),
		pendingPrediction: pendingPrediction ? [pendingPrediction.intervention, pendingPrediction.prediction] : null,
		verdict: input.verdict ?? '',
	}));
	const stuckTurns = level === 'HIGH' ? 0 : base?.stagnationKey === stagnationKey ? Math.min(99, (base.stuckTurns ?? 0) + 1) : 0;
	return {
		phase: input.phase,
		rootCause,
		target: input.target ?? base?.target,
		symptom: input.symptom ?? base?.symptom,
		doneCriteria: input.doneWhen ?? base?.doneCriteria,
		confidence: { level, history },
		hypotheses,
		evidenceLog,
		evidenceSummary: base?.evidenceSummary,
		causalGraph: graph,
		causalGraphEdges: edges.length > 0 ? edges : base?.causalGraphEdges,
		fix: input.fix ?? base?.fix,
		verify: input.verify ?? base?.verify,
		pendingPrediction,
		verdict: input.verdict ?? base?.verdict,
		verdictAtTurn: input.verdict ? turnCount : base?.verdictAtTurn,
		reason: input.reason ?? base?.reason,
		reasonAtTurn: input.reason ? turnCount : base?.reasonAtTurn,
		recheck: input.recheck ?? base?.recheck,
		recheckAtTurn: input.recheck ? turnCount : base?.recheckAtTurn,
		summaryChip: input.summary ?? base?.summaryChip,
		summaryChipAtTurn: input.summary ? turnCount : base?.summaryChipAtTurn,
		turnCount,
		stuckTurns,
		stagnationKey,
		corrections: base?.corrections,
	};
}

export interface StopGuardDecision {
	readonly decision?: 'continue';
	readonly reason?: string;
}

/**
 * Per-conversation causal session controller shared between `AgentBridge`, `antigravity/turn.ts`, and `claudeCode/turn.ts`.
 * Owns the live `CausalRuntime v2`, clarification ledger, per-turn observation counters, and Stop-hook guards.
 */
export class CausalSession {
	private runtime: CausalRuntime | undefined;
	private ledger: ClarificationLedger = EMPTY_LEDGER;
	private messageIndex = 0;
	private eventSeq = 0;
	private latestUserText = '';
	private derivedTargetHint: string | undefined;
	private turnInterjection: { readonly kind: string; readonly primaryGoal?: string; readonly text?: string; readonly preservePrimaryTarget?: boolean } | undefined;
	private readonly turnEditedFiles = new Set<string>();
	private turnToolCalls = 0;
	private turnTraceCalls = 0;
	private turnTraceFailed = false;
	private noTraceRecoveryCount = 0;
	private guardRecoveryCount = 0;
	private readonly conversationKey: string;
	private onChange: (() => void) | undefined;

	constructor(conversationKey: string, saved?: PersistedCausalState) {
		this.conversationKey = conversationKey;
		if (saved?.version === 2) {
			if (saved.runtime?.version === 2 && saved.runtime.activeEpisode && saved.runtime.snapshot) {
				this.runtime = saved.runtime;
			}
			if (saved.clarificationLedger && Array.isArray(saved.clarificationLedger.questions)) {
				this.ledger = saved.clarificationLedger;
			}
			if (typeof saved.messageIndex === 'number' && Number.isFinite(saved.messageIndex)) {
				this.messageIndex = saved.messageIndex;
			}
		}
	}

	get currentRuntime(): CausalRuntime | undefined {
		return this.runtime;
	}

	get snapshot(): CausalSnapshot | undefined {
		return this.runtime?.snapshot;
	}

	get clarificationLedger(): ClarificationLedger {
		return this.ledger;
	}

	get latestUserMessage(): string {
		return this.latestUserText;
	}

	/** Substantive task target hint derived from user text or conversation history (never generic "继续"/"continue"). */
	get targetHint(): string | undefined {
		return this.derivedTargetHint;
	}

	/** Subscribes to live causal state mutations (used by the Entanglement Dashboard space & top bar). */
	setOnChange(listener: (() => void) | undefined): void {
		this.onChange = listener;
	}

	private notifyChange(): void {
		try {
			this.onChange?.();
		} catch {
			// Dashboard observer failures must never disrupt causal runtime execution.
		}
	}

	/** Starts a new user turn: resets per-turn guard counters, protects active targets during mid-task interjections, and stores latest user message for quote verification. */
	beginTurn(
		userText: string,
		history?: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[],
		interjection?: { readonly kind: string; readonly primaryGoal?: string; readonly text?: string; readonly preservePrimaryTarget?: boolean },
	): void {
		this.messageIndex++;
		this.latestUserText = userText.trim();
		this.turnInterjection = interjection && interjection.kind !== 'none' ? interjection : undefined;
		if (interjection?.preservePrimaryTarget) {
			if (interjection.primaryGoal && !this.derivedTargetHint) {
				this.derivedTargetHint = clip(interjection.primaryGoal, 180);
			}
		} else {
			const hint = deriveInvestigationTarget(this.latestUserText, history);
			if (hint) {
				this.derivedTargetHint = hint;
			}
		}
		this.turnEditedFiles.clear();
		this.turnToolCalls = 0;
		this.turnTraceCalls = 0;
		this.turnTraceFailed = false;
		this.noTraceRecoveryCount = 0;
		this.guardRecoveryCount = 0;
		this.notifyChange();
	}

	/** Serializes compact state for persistence in `vscode.Memento`. */
	exportState(): PersistedCausalState | undefined {
		if (!this.runtime && this.ledger.questions.length === 0) {
			return undefined;
		}
		return {
			version: 2,
			...(this.runtime ? { runtime: this.runtime } : {}),
			...(this.ledger.questions.length ? { clarificationLedger: this.ledger } : {}),
			messageIndex: this.messageIndex,
		};
	}

	private nextBase(kind: string): CausalEventBase {
		const at = Date.now();
		return {
			eventId: `${this.conversationKey}:${kind}:${at}:${++this.eventSeq}`,
			at,
			turn: this.runtime?.snapshot.turnCount ?? 0,
			messageIndex: this.messageIndex,
		};
	}

	private seedForCurrentTurn(overrides?: { readonly target?: string; readonly symptom?: string; readonly doneCriteria?: string }) {
		const clean = sanitizeText(this.latestUserText) ?? '';
		const first = this.derivedTargetHint || (!isGenericContinuationText(clean) ? sanitizeText(this.latestUserText.split(/\r?\n/, 1)[0] ?? '') : undefined) || 'Technical investigation';
		const at = Date.now();
		return {
			episodeId: `${this.conversationKey}:ep:${this.messageIndex}:${at}`,
			target: overrides?.target || clip(first, 180),
			symptom: overrides?.symptom || clip((!isGenericContinuationText(clean) ? clean : '') || first, 600),
			doneCriteria: overrides?.doneCriteria || `Resolve the reported symptom for: ${clip(first, 220)}`,
			requiredAuthority: 'machine' as const,
			verificationRequirement: 'diagnostics' as const,
			turn: this.runtime?.snapshot.turnCount ?? 0,
			messageIndex: this.messageIndex,
			at,
		};
	}

	private ensureRuntime(overrides?: { readonly target?: string; readonly symptom?: string; readonly doneCriteria?: string }): CausalRuntime {
		this.runtime ??= createCausalRuntime(this.seedForCurrentTurn(overrides));
		return this.runtime;
	}

	private commit(event: CausalEvent): CausalRuntime {
		const current = this.ensureRuntime();
		const next = reduceCausalEvent(current, event);
		this.runtime = next;
		if (next !== current) {
			this.notifyChange();
		}
		return this.runtime;
	}

	/** Processes an `update_causal_trace` tool call and returns Eoa card params + concise engine feedback. */
	ingestTraceCall(rawInput: Record<string, unknown>, options?: { readonly isSubagent?: boolean }): {
		readonly eoaInput: Record<string, unknown>;
		readonly feedback: string;
		readonly snapshot: CausalSnapshot;
	} {
		const input = validateCausalTraceInput(rawInput);
		this.turnTraceCalls++;
		const notes: string[] = [];

		const verifiedUserResult = input.userResult && quoteMatchesUserMessage(this.latestUserText, input.userQuote) ? input.userResult : null;
		if (input.userResult && !verifiedUserResult) {
			notes.push('user_result ignored: user_quote must quote the user\'s latest message.');
		}
		if (verifiedUserResult === 'still_broken') {
			const snap = this.runtime?.snapshot;
			const st = snap?.completion.status;
			if (!this.runtime || !snap || (st !== 'modified' && st !== 'verified' && st !== 'resolved')) {
				notes.push('user_result: no change of this episode is on record yet, so nothing was recorded.');
			} else if (!this.runtime.eventTail.some(e => e.type === 'user_reported_reproduction' && e.messageIndex === this.messageIndex)) {
				const lastActive = [...snap.facts.interventions].reverse().find(i => !snap.facts.revertedInterventionIds.includes(i.id));
				this.commit({
					...this.nextBase('user_reported_reproduction'),
					type: 'user_reported_reproduction',
					...(lastActive ? { interventionId: lastActive.id } : {}),
					summary: clip(`User reported it still does not work: ${input.userQuote ?? ''}`, 500),
				});
				notes.push(lastActive?.files.length
					? `Recorded the user's report that ${formatFileList(lastActive.files)} did not work; it is still in the files — keep, adjust or undo it as the evidence shows.`
					: 'Recorded the user\'s report that it still does not work; the episode is open again.');
			}
		}

		// Protect active episode target during mid-task aside checks / incremental refinements so a side check ("检查一下语法")
		// never overwrites the primary target or falsely marks the in-progress episode as failed/superseded.
		const preserveTarget = Boolean(this.turnInterjection?.preservePrimaryTarget && this.runtime && this.runtime.activeEpisode.status === 'active');
		const effectiveTarget = preserveTarget ? this.runtime!.activeEpisode.target : (input.target ?? undefined);
		const sanitizedInput: ValidatedCausalTraceInput = preserveTarget && input.target && input.target.trim().toLowerCase() !== this.runtime!.activeEpisode.target.trim().toLowerCase()
			? { ...input, target: this.runtime!.activeEpisode.target }
			: input;

		// Ensure active episode exists before building the proposal so target/symptom/doneCriteria stay consistent for FNV-1a stagnation tracking.
		let rt = this.ensureRuntime({
			...(effectiveTarget ? { target: effectiveTarget } : {}),
			...(!preserveTarget && sanitizedInput.symptom ? { symptom: sanitizedInput.symptom } : {}),
			...(!preserveTarget && sanitizedInput.doneWhen ? { doneCriteria: sanitizedInput.doneWhen } : {}),
		});
		const laterTurn = this.messageIndex > (rt.activeEpisode.startedAtMessageIndex ?? -1);
		const targetChanged = !preserveTarget && !!sanitizedInput.target && sanitizedInput.target.trim().toLowerCase() !== rt.activeEpisode.target.trim().toLowerCase();
		const reproRecordedThisTurn = rt.eventTail.some(e => e.type === 'user_reported_reproduction' && e.messageIndex === this.messageIndex);
		// Only start a fresh episode on a later turn when `target` explicitly changed (outside a side-check interjection),
		// OR when the previous episode was already resolved and new OBSERVE work begins without a carryover root cause.
		const restartAfterResolved = !preserveTarget
			&& !reproRecordedThisTurn
			&& rt.activeEpisode.status === 'resolved'
			&& sanitizedInput.phase === 'OBSERVE'
			&& !hasConcreteRootCause(sanitizedInput.rootCause ?? undefined);
		if (laterTurn && (targetChanged || restartAfterResolved)) {
			const seed = this.seedForCurrentTurn({
				...(sanitizedInput.target ? { target: sanitizedInput.target } : {}),
				...(sanitizedInput.symptom ? { symptom: sanitizedInput.symptom } : {}),
				...(sanitizedInput.doneWhen ? { doneCriteria: sanitizedInput.doneWhen } : {}),
			});
			rt = this.commit({
				...this.nextBase('episode_started'),
				type: 'episode_started',
				episodeId: seed.episodeId,
				target: seed.target,
				symptom: seed.symptom,
				doneCriteria: seed.doneCriteria,
				requiredAuthority: seed.requiredAuthority,
				verificationRequirement: seed.verificationRequirement,
			});
		}
		const proposal = buildProposalFromTrace(sanitizedInput, rt.snapshot, { preserveEpisode: preserveTarget });

		const lastProposalIdx = (() => {
			for (let i = rt.eventTail.length - 1; i >= 0; i--) {
				if (rt.eventTail[i].type === 'model_proposed') {
					return i;
				}
			}
			return -1;
		})();
		const backing = [...rt.eventTail.slice(lastProposalIdx + 1)].reverse().find(e =>
			(e.type === 'tool_succeeded' && (e.purpose === 'locate' || e.purpose === 'verify'))
			|| e.type === 'verification_passed',
		);
		const prevHypotheses = rt.snapshot.hypotheses;
		rt = this.commit({ ...this.nextBase('model_proposed'), type: 'model_proposed', proposal });

		const evidenceId = backing?.type === 'tool_succeeded' ? backing.toolId : backing?.type === 'verification_passed' ? backing.verificationId : undefined;
		if (evidenceId) {
			const evidenceLabel = backing?.type === 'tool_succeeded'
				? clip(backing.summary || backing.toolName, 140)
				: backing?.type === 'verification_passed'
					? clip(backing.summary, 140)
					: evidenceId;
			const backingTool = backing?.type === 'tool_succeeded' ? backing.toolName : undefined;
			for (const h of proposal.hypotheses) {
				if ((h.status === 'confirmed' || h.status === 'rejected') && prevHypotheses.find(p => p.id === h.id)?.status !== h.status) {
					rt = this.commit({
						...this.nextBase('hypothesis_tested'),
						type: 'hypothesis_tested',
						hypothesisId: h.id,
						outcome: h.status,
						evidenceId,
						summary: clip(`${h.id} ${h.status} — ${evidenceLabel}`, 240),
						...(backingTool ? { sourceTool: backingTool } : {}),
						...(h.lesson ? { lesson: h.lesson } : {}),
					});
				}
			}
		}

		// Proof change (`dxs`).
		const c = rt.snapshot.completion;
		if (input.proof && c.status !== 'resolved' && input.proof !== c.requirement && !(c.requirement === 'evidence' && input.proof === 'diagnostics')) {
			rt = this.commit({
				...this.nextBase('verification_requirement_changed'),
				type: 'verification_requirement_changed',
				requirement: input.proof,
				summary: `Proof set to ${input.proof} by the model`,
			});
			notes.push(`Proof set to ${input.proof}.`);
		}

		if (verifiedUserResult === 'works') {
			const comp = rt.snapshot.completion;
			const canConfirm = comp.requiredAuthority === 'user'
				&& (comp.status === 'modified' || comp.status === 'verified')
				&& !rt.eventTail.some(e => e.type === 'user_confirmed_resolved' && e.messageIndex === this.messageIndex);
			if (canConfirm) {
				rt = this.commit({
					...this.nextBase('user_confirmed_resolved'),
					type: 'user_confirmed_resolved',
					summary: clip(`User confirmed it works: ${input.userQuote ?? ''}`, 500),
				});
				notes.push('The user confirmed it works; the episode is resolved.');
			} else if (comp.requiredAuthority !== 'user' && (comp.status === 'modified' || comp.status === 'verified')) {
				notes.push(`Noted; this episode is proven by ${comp.requirement}, so it closes when that passes — set proof: user if only the user can confirm it.`);
			}
		}

		const snap = rt.snapshot;
		if (input.confidence && /\bHIGH\b/i.test(input.confidence) && snap.confidence.level !== 'HIGH') {
			notes.push(`Confidence capped at ${snap.confidence.level}: HIGH requires a concrete root_cause and >=2 grounded positive tool observations.`);
		}
		const feedbackParts = [`Causal state committed (phase ${snap.phase}, turn ${snap.turnCount}, confidence ${snap.confidence.level}).`, ...notes];
		if (input.openQuestions?.length) {
			const beforeLedger = this.ledger;
			this.ledger = applyOpenQuestions(this.ledger, input.openQuestions, snap.turnCount, rt.activeEpisode.id);
			if (this.ledger !== beforeLedger) {
				this.notifyChange();
			}
			const open = openQuestionsOf(this.ledger, rt.activeEpisode.id);
			if (open.length > 0) {
				const ids = open.map(q => q.id).join(', ');
				feedbackParts.push(options?.isSubagent
					? `Open questions for the user: ${ids}. Put them with their ids in your report and end this turn.`
					: `Open questions for the user: ${ids}. Ask them with ask_question (question id = the Q id) before acting on a guess.`);
			}
		}
		if (snap.pendingPrediction) {
			feedbackParts.push(`OPEN PREDICTION (turn ${snap.pendingPrediction.madeAtTurn}) — run the intervention, then close it with verdict: matched/mismatched.`);
		}
		if (snap.stagnationKey && snap.stuckTurns >= 2) {
			feedbackParts.push(`State unchanged for ${snap.stuckTurns} updates — bring one NEW discriminating observation (runtime log, bisect, minimized input), not a rewording.`);
		}

		return {
			eoaInput: toEoaToolInput(input),
			feedback: feedbackParts.join(' '),
			snapshot: snap,
		};
	}

	/** Records the start of a real tool call for objective grounding. */
	recordToolStart(toolId: string, toolName: string, input: Record<string, unknown> | undefined): void {
		const purpose = classifyCausalToolPurpose(toolName, input, this.runtime?.snapshot);
		if (!purpose) {
			return;
		}
		this.commit({
			...this.nextBase('tool_started'),
			type: 'tool_started',
			toolId,
			toolName: canonicalToolName(toolName),
			purpose,
		});
	}

	/** Records the completion of a real tool call: edits, diagnostics, tests, reads, and user clarifications. */
	recordToolResult(
		toolId: string,
		toolName: string,
		input: Record<string, unknown> | undefined,
		result: { readonly text: string; readonly isError?: boolean; readonly answers?: readonly { readonly question_id: string; readonly selected: readonly string[] }[] },
	): void {
		const name = canonicalToolName(toolName);
		if (name === 'ask_question' && Array.isArray(input?.questions) && Array.isArray(result.answers)) {
			const asked = (input.questions as { id?: unknown; question?: unknown; options?: unknown }[])
				.filter(q => typeof q?.id === 'string' && typeof q?.question === 'string')
				.map(q => ({
					id: q.id as string,
					question: q.question as string,
					...(Array.isArray(q.options) ? { options: (q.options as { id?: unknown; label?: unknown }[]).filter(o => typeof o?.id === 'string' && typeof o?.label === 'string') as { id: string; label: string }[] } : {}),
				}));
			if (asked.length > 0) {
				const beforeLedger = this.ledger;
				this.ledger = applyAskQuestionAnswers(this.ledger, asked, result.answers, this.runtime?.snapshot.turnCount ?? 0);
				if (this.ledger !== beforeLedger) {
					this.notifyChange();
				}
			}
			return;
		}
		const purpose = classifyCausalToolPurpose(name, input, this.runtime?.snapshot);
		if (!purpose) {
			return;
		}
		const artifacts = extractToolArtifacts(name, input, result.text);
		if (result.isError) {
			this.commit({
				...this.nextBase('tool_failed'),
				type: 'tool_failed',
				toolId,
				toolName: name,
				purpose,
				summary: clip(result.text || `${name} failed`, 240),
				...(purpose === 'mutate' ? { interventionId: toolId } : {}),
			});
			if (purpose === 'validate') {
				this.commit({
					...this.nextBase('verification_failed'),
					type: 'verification_failed',
					verificationId: `${toolId}:validate`,
					artifacts,
					summary: clip(`${name} validation failed: ${result.text || 'error'}`, 240),
				});
			}
			return;
		}

		this.turnToolCalls++;
		const rawCommand = typeof input?.command === 'string' ? input.command.trim() : '';
		const commandLabel = rawCommand && /\{script\}/.test(rawCommand)
			? (typeof input?.explanation === 'string' && input.explanation.trim())
				|| (typeof input?.toolSummary === 'string' && input.toolSummary.trim())
				|| rawCommand
			: rawCommand;
		const outputSnippet = !artifacts[0] && !commandLabel
			? sanitizeText((result.text ?? '').split(/\r?\n/).find(line => {
				const l = line.trim();
				return l.length >= 4 && !/^(?:Created At|Completed At|Duration):/i.test(l);
			}))
			: null;
		const targetLabel = artifacts[0]
			? ` (${artifacts[0]})`
			: commandLabel
				? ` (${clip(commandLabel, 60)})`
				: outputSnippet
					? `: ${clip(outputSnippet, 90)}`
					: '';
		this.commit({
			...this.nextBase('tool_succeeded'),
			type: 'tool_succeeded',
			toolId,
			toolName: name,
			purpose,
			summary: outputSnippet && !artifacts[0] && !commandLabel ? `${name}${targetLabel}` : `${name}${targetLabel} succeeded`,
			...(artifacts.length ? { artifacts } : {}),
		});

		if (purpose === 'mutate' && artifacts.length > 0 && !/No changes were needed:/i.test(result.text)) {
			for (const file of artifacts) {
				this.turnEditedFiles.add(file);
			}
			this.commit({
				...this.nextBase('edit_applied'),
				type: 'edit_applied',
				interventionId: toolId,
				files: artifacts,
			});
		}

		const outcome = parseToolVerificationOutcome(name, input, result);
		if (!outcome) {
			return;
		}
		if (outcome.kind === 'failed') {
			this.commit({
				...this.nextBase('verification_failed'),
				type: 'verification_failed',
				verificationId: `${toolId}:${outcome.check}`,
				artifacts,
				summary: outcome.summary,
			});
			return;
		}
		const snap = this.runtime?.snapshot;
		const modified = snap?.completion.modifiedArtifacts ?? [];
		const verifiedSet = new Set([...(snap?.completion.verifiedArtifacts ?? []), ...artifacts].map(normalizePath));
		// A project-wide test/build command covers all modified artifacts; per-file lint covers the checked file(s).
		const coveredArtifacts = (name === 'run_terminal_cmd' || name === 'Bash') ? modified : artifacts;
		const nextVerified = new Set([...verifiedSet, ...coveredArtifacts.map(normalizePath)]);
		const allCovered = modified.every(f => nextVerified.has(normalizePath(f)));
		const requirement = snap?.completion.requirement ?? 'diagnostics';
		const checkSatisfies = outcome.check === 'test' || requirement !== 'test';
		this.commit({
			...this.nextBase('verification_passed'),
			type: 'verification_passed',
			verificationId: `${toolId}:${outcome.check}`,
			authority: 'machine',
			check: outcome.check,
			artifacts: coveredArtifacts,
			summary: outcome.summary,
			sufficient: snap?.completion.requiredAuthority === 'machine' && allCovered && checkSatisfies,
		});
	}

	/** Records a `protocol_drop` advisory correction when leaked ```` ```causal ```` fences were stripped from visible output. */
	recordProtocolDrop(): void {
		if (!this.runtime) {
			return;
		}
		const turn = this.runtime.snapshot.turnCount;
		const summary = 'Stripped leaked ```causal fence from visible reply — use update_causal_trace tool only.';
		this.commit({
			...this.nextBase('correction_added'),
			type: 'correction_added',
			correction: {
				kind: 'protocol_drop',
				turn,
				summary,
				fingerprint: anomalyFingerprint('protocol_drop', [String(this.messageIndex)]),
			},
		});
	}

	/** Formats `<current_causal_state>` for the current turn (empty when no active state exists yet). */
	formatStateForPrompt(asker: 'self' | 'lead' = 'self'): string {
		return formatCurrentCausalState(this.runtime?.snapshot, this.ledger, asker, this.turnInterjection);
	}

	/** Marks that `update_causal_trace` failed at transport/host level this turn so Stop guard does not loop on an unavailable tool. */
	recordTraceFailure(): void {
		this.turnTraceFailed = true;
	}

	/**
	 * Evaluates Breezell's Entanglement completion & anomaly guards when an agent is about to stop (e.g. agy `Stop` hook).
	 * Strictly bounded (<=1 no-trace recovery + <=1 blocking-guard recovery per turn) and auto-resolves verified episodes.
	 */
	evaluateStopGuard(params?: { readonly terminationReason?: string }): StopGuardDecision {
		const reason = params?.terminationReason;
		if (reason && reason !== 'NO_TOOL_CALL') {
			return {};
		}
		// Guard 1: Edited files (or ran substantial multi-step investigation >= 3 tool calls) without calling `update_causal_trace` (max 1 per turn).
		if (!this.turnTraceFailed && (this.turnEditedFiles.size > 0 || this.turnToolCalls >= 3) && this.turnTraceCalls === 0 && this.noTraceRecoveryCount < 1) {
			this.noTraceRecoveryCount++;
			return { decision: 'continue', reason: noTraceReminder(this.noTraceRecoveryCount, this.turnEditedFiles.size > 0) };
		}

		const snap = this.runtime?.snapshot;
		if (!snap || !hasMeaningfulCausalState(snap)) {
			return {};
		}

		const anomalies: { kind: CausalAnomalyKind; summary: string; fingerprint: string }[] = [];
		const blockingPrompts: string[] = [];

		if (snap.stagnationKey && snap.stuckTurns >= 3 && snap.completion.status !== 'resolved') {
			const summary = `Causal progress unchanged for ${snap.stuckTurns} updates — bring counterfactual reasoning or a new observation.`;
			anomalies.push({ kind: 'counterfactual_stuck', summary, fingerprint: anomalyFingerprint('counterfactual_stuck', [snap.stagnationKey]) });
			blockingPrompts.push(`State unchanged for ${snap.stuckTurns} causal updates: test a discriminating observation or counterfactual instead of repeating the same reasoning.`);
		}

		if (snap.hypotheses.length > 0 && snap.hypotheses.every(h => h.status === 'rejected') && snap.phase !== 'BACKTRACK') {
			const summary = 'All hypotheses rejected — forcing BACKTRACK.';
			anomalies.push({ kind: 'all_rejected_backtrack', summary, fingerprint: anomalyFingerprint('all_rejected_backtrack', snap.hypotheses.map(h => h.id)) });
			blockingPrompts.push('All current hypotheses were rejected: call update_causal_trace with phase: BACKTRACK and propose a new hypothesis grounded in the evidence.');
		}

		const comp = snap.completion;
		if (comp.status === 'modified' || comp.status === 'verified' || comp.status === 'failed') {
			const verifiedNorm = new Set(comp.verifiedArtifacts.map(normalizePath));
			const unverified = comp.modifiedArtifacts.filter(f => !verifiedNorm.has(normalizePath(f)));
			if (unverified.length > 0) {
				const summary = `CONVERGE with ${unverified.length} unverified file(s) — requested targeted diagnostics.`;
				anomalies.push({ kind: 'converge_verify_required', summary, fingerprint: anomalyFingerprint('converge_verify_required', ['diagnostics', ...unverified]) });
				blockingPrompts.push(`Modified file(s) lack clean diagnostics (${unverified.slice(0, 3).join(', ')}): run read_lint_errors or fix remaining diagnostic errors before finishing.`);
			}
			if (comp.requirement === 'test' && (comp.verifiedCheck !== 'test' || comp.verificationSufficient !== true)) {
				const summary = 'Behavioral contract still lacks its required focused test.';
				anomalies.push({ kind: 'converge_verify_required', summary, fingerprint: anomalyFingerprint('converge_verify_required', ['focused-test', ...comp.modifiedArtifacts]) });
				blockingPrompts.push('Proof is set to "test" but no passing test run has been recorded since the last edit: run the focused test with run_terminal_cmd before concluding.');
			}
			if (comp.status === 'failed' && comp.unresolvedReason && !unverified.length && comp.requirement !== 'test') {
				const summary = `Latest verification failed: ${comp.unresolvedReason}`;
				anomalies.push({ kind: 'converge_verify_required', summary, fingerprint: anomalyFingerprint('converge_verify_required', ['failed', comp.unresolvedReason]) });
				blockingPrompts.push(`Latest verification failed (${comp.unresolvedReason}): fix the issue or update the causal trace with BACKTRACK and report the blocker clearly.`);
			}
		}

		// Advisory anomalies (recorded into corrections without forcing a Stop continuation).
		if (snap.pendingPrediction && snap.turnCount > snap.pendingPrediction.madeAtTurn) {
			if (!(snap.corrections ?? []).some(c => c.kind === 'prediction_unresolved' && c.turn > snap.pendingPrediction!.madeAtTurn)) {
				anomalies.push({
					kind: 'prediction_unresolved',
					summary: `Prediction from turn ${snap.pendingPrediction.madeAtTurn} never got a verdict.`,
					fingerprint: anomalyFingerprint('prediction_unresolved', [String(snap.pendingPrediction.madeAtTurn)]),
				});
			}
		}

		const prevByFp = new Map((snap.corrections ?? []).filter(c => !!c.fingerprint).map(c => [c.fingerprint!, c]));
		const blocksResolution = anomalies.some(a => CAUSAL_ANOMALY_POLICIES[a.kind].classification === 'blocking');
		for (const anomaly of anomalies) {
			if (prevByFp.get(anomaly.fingerprint)?.summary !== anomaly.summary) {
				this.commit({
					...this.nextBase('correction_added'),
					type: 'correction_added',
					correction: { kind: anomaly.kind, turn: snap.turnCount, summary: anomaly.summary, fingerprint: anomaly.fingerprint },
				});
			}
		}

		if (blockingPrompts.length > 0 && this.guardRecoveryCount < 1) {
			this.guardRecoveryCount++;
			return {
				decision: 'continue',
				reason: `[System Notice — Causal Engine] ${blockingPrompts.join(' ')} (Guard reminder ${this.guardRecoveryCount} of 1 this turn.)`,
			};
		}

		// Auto-resolve machine-verified episodes when no blocking anomaly remains.
		if (!blocksResolution) {
			this.resolveIfVerified();
		}

		return {};
	}

	/** Auto-resolves a machine-verified episode at turn end when no blocking anomaly remains (used when Stop hooks are not present, e.g. Claude Code). */
	finalizeTurn(): void {
		const snap = this.runtime?.snapshot;
		if (!snap || snap.completion.status !== 'verified') {
			return;
		}
		const verifiedNorm = new Set(snap.completion.verifiedArtifacts.map(normalizePath));
		const hasUnverified = snap.completion.modifiedArtifacts.some(f => !verifiedNorm.has(normalizePath(f)));
		const missingTest = snap.completion.requirement === 'test' && (snap.completion.verifiedCheck !== 'test' || snap.completion.verificationSufficient !== true);
		const allRejected = snap.hypotheses.length > 0 && snap.hypotheses.every(h => h.status === 'rejected') && snap.phase !== 'BACKTRACK';
		const stuck = Boolean(snap.stagnationKey && snap.stuckTurns >= 3);
		if (!hasUnverified && !missingTest && !allRejected && !stuck) {
			this.resolveIfVerified();
		}
	}

	private resolveIfVerified(): void {
		const latestComp = this.runtime?.snapshot.completion;
		const contractMet = latestComp?.requirement === 'evidence'
			? latestComp.verifiedCheck === 'evidence'
			: latestComp?.requirement === 'diagnostics'
				? (latestComp.verifiedCheck === 'diagnostics' || latestComp.verifiedCheck === 'test')
				: latestComp?.requirement === 'test' && latestComp.verifiedCheck === 'test';
		if (latestComp?.status === 'verified' && latestComp.requiredAuthority === 'machine' && latestComp.verificationSufficient === true && contractMet) {
			this.commit({
				...this.nextBase('episode_resolved'),
				type: 'episode_resolved',
				authority: 'machine',
				summary: `${latestComp.verifiedCheck} verification and causal guards passed`,
			});
		}
	}
}
