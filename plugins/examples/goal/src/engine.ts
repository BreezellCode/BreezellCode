import type * as vscode from 'vscode';
import {
	activeMinutes, checkModelOf, checkModeOf, checkRequest, ContinuationCause, continuationContext, declinedClaimSince, freshTokens, instructionsKey, InstructionsFacts, lastMessageIndex, LimitKind, limitReached,
	LIMITS, limitsOf, Overrides, parseVerdict, PauseReason, persistentInstructions, readStoredSessions, REMOVAL_NOTICE, Report, RunFacts, sameBlocker, Session, Settings, shortCount,
	sleepMinutes, storedSessions, toolUseSince, tokensUsed, usedFraction, userMessageContext, userRequestsSince, Verdict, WorkMessage, workRecord,
} from './logic';
import { fill, persistentStrings, PersistentStrings } from './strings';

/*
 * Keeps conversations in persistent mode going. Each turn that ends in a conversation with a run going is
 * looked at: is something still at work that will start the next turn itself, did the AI report it is done,
 * blocked or wants to sleep, does the check find the work done, is a limit reached; if nothing says stop,
 * the next message goes out. It decides nothing for the user: tool approvals stay theirs, Stop holds, and
 * nothing starts by itself after a restart unless the user's settings say so.
 */

type Api = typeof vscode.breezell;

export type ViewStatus = 'working' | 'checking' | 'waiting' | 'sleeping' | 'plan' | 'idle' | 'paused' | 'done' | 'blocked' | 'limit';
export type ViewTone = 'neutral' | 'working' | 'waiting' | 'success' | 'warning' | 'error';
export type ActionId = 'pause' | 'go' | 'wake' | 'off';

/** How a conversation's persistent mode stands, for its status line (or the strip on an older Breezell). */
export interface SessionView {
	readonly id: string;
	readonly status: ViewStatus;
	readonly tone: ViewTone;
	readonly statusText: string;
	/** Round, tokens and minutes of the run, in a line. */
	readonly progress: string;
	/** What the last check or report said, else the request. */
	readonly detail: string;
	readonly objective: string;
	/** How much of its limits the run has used, from 0 to 1; undefined when no run goes. */
	readonly fraction?: number;
	readonly actions: readonly { readonly id: ActionId; readonly label: string }[];
}

export interface EngineDeps {
	readonly api: Api;
	/** What was kept: this version's sessions, and Goal 1.x's goals. */
	readonly load: () => { readonly sessions: unknown; readonly legacy: unknown };
	readonly save: (sessions: unknown[]) => void;
	readonly cancellation: () => vscode.CancellationTokenSource;
	readonly settings: () => Settings;
	readonly tell: (text: string, warn?: boolean) => void;
	/** Breezell takes hidden context with chat.send (1.4.755 and newer). */
	readonly sendsContext: () => boolean;
	/** The AI has the plugin's tools to report through. */
	readonly hasTools: () => boolean;
	readonly now?: () => number;
	/** Minutes east of UTC on the user's clock. */
	readonly utcOffsetMinutes?: () => number;
}

/** What it cannot go without. `chat.intercept`, `agent.tools` and `models.select` are extras it does well without. */
export const REQUIRED_PERMISSIONS = ['chat.events', 'chat.read', 'chat.send', 'models.request'] as const;

/** The errors that mean it may not go on, whatever it tries. */
const REFUSALS: ReadonlySet<string> = new Set(['BreezellNotSignedIn', 'BreezellPermissionDenied', 'BreezellBlocked']);

type ToolAnswer = string | { text: string; isError: boolean };
type Outcome = 'completed' | 'error' | 'stopped';

const errorName = (error: unknown): string => (error as { name?: string })?.name ?? '';
const workOf = (conversation: vscode.breezell.Conversation) => conversation.messages as readonly WorkMessage[];
/** Where what comes next in the conversation will be. */
const nextIndexOf = (conversation: vscode.breezell.Conversation): number => lastMessageIndex(workOf(conversation)) + 1;
/** What a tool says where no run goes. Nothing went wrong, so it is no error: the user paused or ended it while the AI worked. */
const PAUSED_ANSWER = 'The user paused persistent mode in this conversation, so nothing was recorded. Finish the step you are on, say in your answer where the work stands, and end your turn. Do not call the persistent tools again until the user goes on.';
const NOT_ON_ANSWER = 'Persistent mode is not at work in this conversation now, so there is nothing to report to. Answer the user as usual, and end your turn when you are done.';
const clipped = (text: string, chars: number) => text.length > chars ? `${text.slice(0, chars)}...` : text;

/** One timer per conversation: setting another replaces it. */
class Timers {
	private readonly _timers = new Map<string, ReturnType<typeof setTimeout>>();

	get size(): number {
		return this._timers.size;
	}

	has(conversationId: string): boolean {
		return this._timers.has(conversationId);
	}

	set(conversationId: string, run: () => void, afterMs: number): void {
		this.clear(conversationId);
		this._timers.set(conversationId, setTimeout(() => {
			this._timers.delete(conversationId);
			run();
		}, afterMs));
	}

	clear(conversationId: string): void {
		clearTimeout(this._timers.get(conversationId));
		this._timers.delete(conversationId);
	}
}

export class PersistentEngine {
	private readonly _sessions = new Map<string, Session>();
	private readonly _queues = new Map<string, Promise<void>>();
	private readonly _checks = new Map<string, vscode.CancellationTokenSource>();
	private readonly _retryTimers = new Timers();
	private readonly _retryAttempts = new Map<string, number>();
	private readonly _firstTurn = new Timers();
	private readonly _waiting = new Timers();
	private readonly _sleepers = new Timers();
	private readonly _delays = new Timers();
	private readonly _listeners = new Set<(conversationId: string) => void>();
	/** Conversations whose mode was turned off: the AI is told so with the user's next message. */
	private readonly _removed = new Set<string>();
	private _nextId = 1;

	/** How long things wait. */
	readonly timing = { retryMs: 5000, rateLimitMs: 60_000, retries: 6, firstTurnMs: 20_000, waitCheckMs: 15_000 };

	constructor(private readonly _deps: EngineDeps) {
		const kept = _deps.load();
		for (const session of readStoredSessions(kept.sessions, kept.legacy, this._now())) {
			this._sessions.set(session.conversationId, session);
		}
		this._save();
	}

	private _now(): number {
		return this._deps.now?.() ?? Date.now();
	}

	private get _t(): PersistentStrings {
		return persistentStrings(this._deps.api.language);
	}

	onDidChange(listener: (conversationId: string) => void): { dispose(): void } {
		this._listeners.add(listener);
		return { dispose: () => this._listeners.delete(listener) };
	}

	private _changed(session: Session): void {
		this._save();
		for (const listener of [...this._listeners]) {
			listener(session.conversationId);
		}
	}

	/** It has not been turned off or replaced since. */
	private _isCurrent(session: Session): boolean {
		return this._sessions.get(session.conversationId) === session;
	}

	private _isRunning(session: Session): boolean {
		return this._isCurrent(session) && session.status === 'working';
	}

	private _save(): void {
		this._deps.save(storedSessions(this._sessions.values(), this._now()));
	}

	get(conversationId: string): Session | undefined {
		return this._sessions.get(conversationId);
	}

	get sessions(): Session[] {
		return [...this._sessions.values()];
	}

	get running(): Session[] {
		return this.sessions.filter(session => session.status === 'working');
	}

	private _limits(session: Session) {
		return limitsOf(this._deps.settings(), session.overrides);
	}

	// --- what is shown -----------------------------------------------------------------------------

	viewOf(conversationId: string): SessionView | undefined {
		const session = this._sessions.get(conversationId);
		if (!session) {
			return undefined;
		}
		const t = this._t;
		const now = this._now();
		const limits = this._limits(session);
		const run = session.status !== 'idle';
		const tokens = tokensUsed(session);
		const minutes = Math.floor(activeMinutes(session, now));
		const progress = run ? [
			fill(t.round, { n: session.rounds, max: limits.rounds }),
			limits.tokens ? fill(t.tokensOf, { n: shortCount(tokens), max: shortCount(limits.tokens) }) : fill(t.tokens, { n: shortCount(tokens) }),
			limits.minutes ? fill(t.minutesOf, { n: minutes, max: limits.minutes }) : fill(t.minutes, { n: minutes }),
			...(session.uncountedReplies > 0 ? [t.uncounted] : []),
		].join(' · ') : '';
		const status = this._viewStatus(session);
		return {
			id: session.id,
			status,
			tone: ({ working: 'working', checking: 'working', waiting: 'waiting', sleeping: 'waiting', plan: 'waiting', idle: 'neutral', paused: 'warning', done: 'success', blocked: 'warning', limit: 'warning' } as const)[status],
			statusText: this._statusText(session, status, t),
			progress,
			detail: session.note || session.objective,
			objective: session.objective,
			...(session.status === 'working' ? { fraction: usedFraction(session, limits, now) } : {}),
			actions: this._actions(status, t),
		};
	}

	private _viewStatus(session: Session): ViewStatus {
		if (session.status !== 'working') {
			return session.status;
		}
		return this._checks.has(session.conversationId) ? 'checking'
			: session.sleepUntil !== undefined ? 'sleeping'
				: session.waitingFor > 0 ? 'waiting'
					: session.waitingForPlan ? 'plan' : 'working';
	}

	private _actions(status: ViewStatus, t: PersistentStrings): SessionView['actions'] {
		const off = { id: 'off', label: t.off } as const;
		switch (status) {
			case 'sleeping': return [{ id: 'wake', label: t.wake }, { id: 'pause', label: t.pause }, off];
			case 'working': case 'checking': case 'waiting': case 'plan': return [{ id: 'pause', label: t.pause }, off];
			// On with no run: the user's next message starts one, and there is nothing to go on with.
			case 'idle': return [off];
			default: return [{ id: 'go', label: t.go }, off];
		}
	}

	private _statusText(session: Session, status: ViewStatus, t: PersistentStrings): string {
		switch (status) {
			case 'checking': return t.checking;
			case 'sleeping': return fill(t.sleeping, { time: this._clock(session.sleepUntil ?? this._now()) });
			case 'waiting': return session.waitingSubagents ? fill(t.waitingSubagents, { n: session.waitingSubagents }) : fill(t.waiting, { n: session.waitingFor });
			case 'plan': return t.waitingPlan;
			case 'working': return t.working;
			case 'idle': return t.idle;
			case 'paused': return session.pause === 'stop' && this._deps.settings().afterStop === 'resumeWhenYouWrite' ? `${t.paused} · ${t.goesOnWhenYouWrite}` : t.paused;
			case 'done': return t.done;
			case 'blocked': return t.blocked;
			case 'limit': return t.limit;
		}
	}

	/** A time on the user's clock, hours and minutes. */
	private _clock(at: number): string {
		const local = new Date(at + (this._deps.utcOffsetMinutes?.() ?? -new Date(at).getTimezoneOffset()) * 60_000);
		return `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
	}

	/** How it stands, in a few lines. */
	describe(conversationId: string): string {
		const view = this.viewOf(conversationId);
		if (!view) {
			return this._t.noSession;
		}
		return [`${this._t.title}: ${view.statusText}`, view.progress, view.detail].filter(Boolean).join('\n');
	}

	// --- turning it on and off -----------------------------------------------------------------------

	/** Which permissions it would have to ask for. Asks no one, so it is quick. */
	async missingPermissions(): Promise<string[]> {
		const states = await Promise.all(REQUIRED_PERMISSIONS.map(permission => this._deps.api.permissionState(permission)));
		return REQUIRED_PERMISSIONS.filter((_, index) => states[index] !== 'granted');
	}

	/** Asks the user for what it needs, one dialog at a time. */
	async askPermissions(): Promise<boolean> {
		for (const permission of REQUIRED_PERMISSIONS) {
			if (!await this._deps.api.requestPermission(permission)) {
				return false;
			}
		}
		return true;
	}

	/** Persistent mode does not run in a subagent's conversation: its lead's run covers it. */
	async isSubagentConversation(conversationId: string): Promise<boolean> {
		try {
			const conversations = await this._deps.api.chat.listConversations();
			return !!conversations.find(conversation => conversation.id === conversationId)?.subagent;
		} catch {
			return false;
		}
	}

	private _session(conversationId: string, overrides: Overrides): Session {
		const existing = this._sessions.get(conversationId);
		if (existing) {
			existing.overrides = { ...existing.overrides, ...overrides };
			return existing;
		}
		const now = this._now();
		const session: Session = {
			id: `p${now.toString(36)}${(this._nextId++).toString(36)}`,
			conversationId,
			objective: '',
			status: 'idle',
			overrides,
			rounds: 0,
			idleTurns: 0,
			failingTurns: 0,
			unreportedTurns: 0,
			checksFailed: 0,
			blockedReports: 0,
			runStartedAt: now,
			activeMs: 0,
			checkTokens: 0,
			uncountedReplies: 0,
			startIndex: 0,
			checkedIndex: 0,
			waitingFor: 0,
			totalRounds: 0,
			createdAt: now,
		};
		this._removed.delete(conversationId);
		this._sessions.set(conversationId, session);
		return session;
	}

	/** On, with no run: the next message of the user starts one. */
	turnOn(conversationId: string, overrides: Overrides = {}): Session {
		const session = this._session(conversationId, overrides);
		void this._startIndex(session);
		this._changed(session);
		return session;
	}

	/** Where the record of the session starts: what was there before it is not its work. */
	private async _startIndex(session: Session): Promise<void> {
		try {
			const conversation = await this._deps.api.chat.getConversation(session.conversationId);
			if (this._isCurrent(session) && session.status === 'idle' && !session.rounds) {
				session.startIndex = session.checkedIndex = nextIndexOf(conversation);
				this._save();
			}
		} catch {
			// The first run reads it again.
		}
	}

	turnOff(conversationId: string): boolean {
		const session = this._sessions.get(conversationId);
		if (!session) {
			return false;
		}
		this._stopWork(session);
		this._sessions.delete(conversationId);
		this._removed.add(conversationId);
		if (session.status === 'working') {
			this._releaseNotice(session, false);
		}
		this._changed(session);
		return true;
	}

	/** `/persistent` alone. */
	toggle(conversationId: string): 'on' | 'off' {
		if (this.turnOff(conversationId)) {
			return 'off';
		}
		this.turnOn(conversationId);
		return 'on';
	}

	setOverrides(conversationId: string, overrides: Overrides): Session {
		const session = this._session(conversationId, overrides);
		this._changed(session);
		return session;
	}

	/** The facts the instructions depend on: when they change, the AI is given them again. */
	private _instructionsFacts(session: Session): InstructionsFacts {
		const settings = this._deps.settings();
		return { tools: this._deps.hasTools(), allowSleep: settings.allowSleep, maxSleepMinutes: settings.maxSleepMinutes, checkMode: checkModeOf(settings, session.overrides) };
	}

	private _runFacts(session: Session): RunFacts {
		const now = this._now();
		return {
			round: session.rounds,
			limits: this._limits(session),
			tokensUsed: tokensUsed(session),
			minutesUsed: activeMinutes(session, now),
			now,
			utcOffsetMinutes: this._deps.utcOffsetMinutes?.() ?? -new Date(now).getTimezoneOffset(),
		};
	}

	/** The hidden context of a message: the instructions when due (first, changed, or every few rounds), then `more`. */
	private _context(session: Session, more: string): string {
		const facts = this._instructionsFacts(session);
		const key = instructionsKey(facts);
		const due = session.instructionsKey !== key || session.rounds - (session.instructionsRound ?? 0) >= LIMITS.instructionsEveryRounds;
		const parts: string[] = [];
		if (due) {
			parts.push(persistentInstructions(facts, session.instructionsKey !== undefined));
			session.instructionsKey = key;
			session.instructionsRound = session.rounds;
		}
		parts.push(more);
		return parts.join('\n\n');
	}

	/** A run begins: its counts from zero, and the hold on the notice that a turn ended. */
	private _beginRun(session: Session, objective: string | undefined): void {
		this._cancelPending(session.conversationId);
		const now = this._now();
		if (objective !== undefined) {
			session.objective = objective.slice(0, LIMITS.objectiveChars);
		}
		session.status = 'working';
		session.pause = session.limit = session.note = undefined;
		session.report = session.sleep = undefined;
		session.sleepUntil = undefined;
		session.waitingForPlan = undefined;
		session.rounds = session.idleTurns = session.failingTurns = session.unreportedTurns = session.checksFailed = session.blockedReports = 0;
		session.lastBlocker = undefined;
		session.runStartedAt = now;
		session.activeMs = 0;
		session.resumedAt = now;
		session.checkTokens = 0;
		session.waitingFor = 0;
		session.waitingSubagents = 0;
	}

	/** Where the run starts counting from. Gives the conversation as it found it; nothing once the session went. */
	private async _prepare(session: Session): Promise<vscode.breezell.Conversation | undefined> {
		const { chat } = this._deps.api;
		const conversation = await chat.getConversation(session.conversationId);
		if (!this._isRunning(session)) {
			return undefined;
		}
		session.baseline = session.used = conversation.usage;
		session.checkedIndex = nextIndexOf(conversation);
		if (!session.totalRounds && !session.startIndex) {
			session.startIndex = session.checkedIndex;
		}
		await chat.holdDoneNotice(session.conversationId);
		this._changed(session);
		return conversation;
	}

	/** What the user's message becomes with `/goal`: the goal, said as one. */
	private _taskText(text: string, asGoal: boolean): string {
		return asGoal ? fill(this._t.goalMessage, { goal: text }) : text;
	}

	/**
	 * `/persistent <task>` or `/goal <goal>` in the chat box: the message goes out as the user's, with the
	 * instructions beside it. This has to answer quickly, so the rest happens beside it, and a first turn
	 * that never comes pauses the run.
	 */
	startFromMessage(conversationId: string, text: string, asGoal: boolean, overrides: Overrides): { text: string; context: string } {
		const session = this._session(conversationId, overrides);
		this._beginRun(session, text);
		const context = this._context(session, userMessageContext(this._runFacts(session), true));
		this._watchFirstTurn(session);
		this._prepare(session).catch(error => this._failed(session, error));
		this._changed(session);
		return { text: this._taskText(text, asGoal), context };
	}

	/** A task from the button, or after being asked for permissions: this sends the first message itself. */
	async start(conversationId: string, text: string, asGoal: boolean, overrides: Overrides): Promise<void> {
		if (!await this.askPermissions()) {
			this._deps.tell(this._t.needsPermission, true);
			return;
		}
		const session = this._session(conversationId, overrides);
		this._beginRun(session, text);
		this._changed(session);
		let conversation: vscode.breezell.Conversation | undefined;
		try {
			conversation = await this._prepare(session);
		} catch (error) {
			this._failed(session, error);
			return;
		}
		if (!conversation) {
			return;
		}
		const first = this._taskText(text, asGoal);
		if (conversation.activity !== 'idle') {
			session.pendingStart = first;
			this._changed(session);
			this._deps.tell(this._t.startsLater);
			return;
		}
		await this._sendFirst(session, first);
	}

	private async _sendFirst(session: Session, text: string): Promise<void> {
		const context = this._context(session, userMessageContext(this._runFacts(session), true));
		await this._send(session, this._deps.sendsContext() ? text : fill(this._t.legacyFirst, { text }), context, false);
	}

	private _watchFirstTurn(session: Session): void {
		this._firstTurn.set(session.conversationId, () => {
			if (this._isRunning(session)) {
				this._pause(session, 'notSent');
			}
		}, this.timing.firstTurnMs);
	}

	/** Whether the user's own message starts a run where none goes: not after their Pause, nor after Stop when they said so. */
	private _userMessageStartsRun(session: Session): boolean {
		if (session.status === 'working') {
			return false;
		}
		if (session.status === 'paused') {
			return session.pause !== 'user' && !(session.pause === 'stop' && this._deps.settings().afterStop === 'wait');
		}
		return true;
	}

	/**
	 * The user sends a message of their own (the send handler sees it first): it goes as written, with what the
	 * AI should know of persistent mode beside it. A run begins with it where none goes.
	 */
	userMessage(conversationId: string, text: string): string | undefined {
		const session = this._sessions.get(conversationId);
		if (!session) {
			// Turned off since the last message: the AI is told once that the instructions no longer hold.
			return this._removed.delete(conversationId) ? REMOVAL_NOTICE : undefined;
		}
		if (session.status !== 'working' && !this._userMessageStartsRun(session)) {
			return 'Persistent mode is paused by the user: answer this message and end your turn. Do not go on with earlier work unless the message asks for it.';
		}
		const newRun = session.status !== 'working';
		if (newRun) {
			this._beginRun(session, text);
			this._watchFirstTurn(session);
			this._prepare(session).catch(error => this._failed(session, error));
		}
		// A run that sleeps wakes for the user, and what it waited for is theirs to say.
		this._sleepers.clear(conversationId);
		session.sleepUntil = undefined;
		const context = this._context(session, userMessageContext(this._runFacts(session), newRun));
		this._changed(session);
		return context;
	}

	// --- what the user says ------------------------------------------------------------------------

	pause(conversationId: string): boolean {
		const session = this._sessions.get(conversationId);
		if (!session || session.status !== 'working') {
			return false;
		}
		this._pause(session, 'user');
		return true;
	}

	/** Wakes a run that sleeps, now. */
	async wake(conversationId: string): Promise<boolean> {
		const session = this._sessions.get(conversationId);
		if (!session || session.status !== 'working' || session.sleepUntil === undefined) {
			return false;
		}
		this._sleepers.clear(conversationId);
		await this._inTurn(conversationId, () => this._wake(session));
		return true;
	}

	/**
	 * The user asks it to go on (Keep going, `/persistent resume`): a new run, sent as their message, so a
	 * Stop no longer holds. A run that goes takes what they asked for of its limits.
	 */
	async resume(conversationId: string, overrides: Overrides = {}): Promise<'resumed' | 'none' | 'idle' | 'running' | 'refused' | 'later'> {
		const session = this._sessions.get(conversationId);
		if (!session) {
			return 'none';
		}
		if (session.status === 'idle') {
			if (Object.keys(overrides).length) {
				session.overrides = { ...session.overrides, ...overrides };
				this._changed(session);
			}
			return 'idle';
		}
		if (session.status === 'working') {
			if (Object.keys(overrides).length) {
				session.overrides = { ...session.overrides, ...overrides };
				this._changed(session);
			}
			return 'running';
		}
		if (!await this.askPermissions()) {
			this._deps.tell(this._t.needsPermission, true);
			return 'refused';
		}
		session.overrides = { ...session.overrides, ...overrides };
		const pending = session.pendingStart;
		this._beginRun(session, undefined);
		session.pendingStart = pending;
		this._changed(session);
		let conversation: vscode.breezell.Conversation | undefined;
		try {
			conversation = await this._prepare(session);
		} catch (error) {
			this._failed(session, error);
			return 'refused';
		}
		if (!conversation) {
			return 'refused';
		}
		if (conversation.activity !== 'idle') {
			// The turn under way is the run's first: its end is looked at as any other.
			return 'later';
		}
		if (session.pendingStart) {
			await this._sendFirst(session, session.pendingStart);
			return 'resumed';
		}
		await this._continue(session, { kind: 'resume' }, false);
		return 'resumed';
	}

	/** After a restart, when the user's settings say runs go on: those the restart paused. */
	async resumeAfterRestart(): Promise<number> {
		if (this._deps.settings().afterRestart !== 'continue') {
			return 0;
		}
		let resumed = 0;
		for (const session of this.sessions.filter(s => s.status === 'paused' && s.pause === 'restart')) {
			try {
				const conversation = (await this._deps.api.chat.listConversations()).find(c => c.id === session.conversationId);
				if (!conversation || conversation.activity !== 'idle' || session.status !== 'paused') {
					continue;
				}
				this._beginRun(session, undefined);
				session.activeMs = 0;
				if (!await this._prepare(session)) {
					continue;
				}
				await this._continue(session, { kind: 'continue' }, true);
				resumed++;
			} catch (error) {
				this._failed(session, error);
			}
		}
		return resumed;
	}

	// --- what the AI reports -----------------------------------------------------------------------

	/**
	 * The session a call of the AI is about: a tool is not told which conversation called it. One that is paused counts,
	 * too: its turn may still be going, and what it says is not another conversation's.
	 */
	private async _sessionOfCall(sessionId: unknown): Promise<Session | ToolAnswer> {
		const { sessions, running } = this;
		if (typeof sessionId === 'string' && sessionId) {
			return sessions.find(session => session.id === sessionId) ?? { text: `No conversation in persistent mode has the session id ${sessionId}.`, isError: true };
		}
		if (sessions.length <= 1) {
			return sessions[0] ?? NOT_ON_ANSWER;
		}
		const conversations = await this._deps.api.chat.listConversations();
		const atWork = sessions.filter(session => conversations.some(conversation => conversation.id === session.conversationId && conversation.activity !== 'idle'));
		const asked = atWork.length ? atWork : running;
		return asked.length === 1 ? asked[0] : !asked.length ? NOT_ON_ANSWER : {
			text: `Several conversations are in persistent mode. Call again with the session_id of this conversation's:\n${asked.map(session => `${session.id}: ${clipped(session.objective || '(the user\'s requests)', 200)}`).join('\n')}`,
			isError: true,
		};
	}

	private async _forSessionOfCall(sessionId: unknown, answer: (session: Session) => ToolAnswer): Promise<ToolAnswer> {
		const session = await this._sessionOfCall(sessionId);
		return typeof session === 'string' || 'text' in session ? session
			: session.status === 'working' ? answer(session)
				: session.status === 'paused' ? PAUSED_ANSWER : NOT_ON_ANSWER;
	}

	toolStatus(input: { readonly session_id?: unknown }): Promise<ToolAnswer> {
		return this._forSessionOfCall(input.session_id, session => {
			const facts = this._runFacts(session);
			const limits = facts.limits;
			return JSON.stringify({
				session_id: session.id,
				request: session.objective,
				status: this._viewStatus(session),
				time_now: new Date(facts.now).toISOString(),
				...(limits.minutes ? { deadline: new Date(facts.now + Math.max(0, limits.minutes - facts.minutesUsed) * 60_000).toISOString() } : {}),
				rounds: { used: session.rounds, limit: limits.rounds },
				tokens: { used: facts.tokensUsed, ...(limits.tokens ? { limit: limits.tokens } : {}) },
				minutes: { used: Math.round(facts.minutesUsed), ...(limits.minutes ? { limit: limits.minutes } : {}) },
				last_check: session.note ?? '',
			});
		});
	}

	toolReport(input: { readonly status?: unknown; readonly summary?: unknown; readonly evidence?: unknown; readonly session_id?: unknown }): Promise<ToolAnswer> {
		return this._forSessionOfCall(input.session_id, session => {
			const { status } = input;
			const raw = typeof input.summary === 'string' ? input.summary : input.evidence;
			const summary = typeof raw === 'string' ? raw.trim().slice(0, LIMITS.summaryChars) : '';
			if ((status !== 'complete' && status !== 'blocked' && status !== 'progress') || !summary) {
				return { text: 'status must be complete, blocked or progress, with a summary.', isError: true };
			}
			if (status === 'progress') {
				session.note = clipped(summary, LIMITS.noteChars);
				this._changed(session);
				if (this._deps.settings().notify) {
					this._deps.tell(fill(this._t.progressToast, { note: clipped(summary, LIMITS.noteChars) }));
				}
				return 'Sent to the user. Go on with the work.';
			}
			session.report = { status, summary } satisfies Report;
			if (status === 'blocked') {
				return 'Recorded. If the same blocker still holds after another look, persistent mode stops for the user once this turn ends. End your turn now.';
			}
			return checkModeOf(this._deps.settings(), session.overrides) === 'off'
				? 'Recorded. Persistent mode stops once this turn ends. End your turn now.'
				: 'Recorded. The work is checked against the record once this turn ends. End your turn now.';
		});
	}

	toolSleep(input: { readonly minutes?: unknown; readonly reason?: unknown; readonly session_id?: unknown }): Promise<ToolAnswer> {
		return this._forSessionOfCall(input.session_id, session => {
			const settings = this._deps.settings();
			if (!settings.allowSleep) {
				return { text: 'Sleeping is turned off in the user\'s settings for persistent mode. Go on with the work, or end your turn if you can only wait.', isError: true };
			}
			const minutes = typeof input.minutes === 'number' && Number.isFinite(input.minutes) ? input.minutes : NaN;
			if (!(minutes >= 1)) {
				return { text: `minutes must be a number from 1 to ${settings.maxSleepMinutes}.`, isError: true };
			}
			const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, LIMITS.noteChars) : '';
			const granted = Math.max(1, Math.floor(sleepMinutes(minutes, settings, session, this._limits(session), this._now())));
			session.sleep = { minutes: granted, reason };
			return `You sleep ${granted} minutes once this turn ends${granted < minutes ? ' (as long as the user\'s settings and the run\'s time limit allow)' : ''}. A message of the user, or a background command or subagent of yours ending, wakes you sooner. End your turn now.`;
		});
	}

	/**
	 * The tokens shown follow what the conversation has spent so far, also in the middle of a long turn:
	 * its subagents and teammates work for minutes before the lead's turn ends, and Breezell counts their
	 * tokens in the conversation's usage as they land. Limits are still checked when a turn ends.
	 */
	async refreshUsage(): Promise<void> {
		for (const session of this.running) {
			if (this._checks.has(session.conversationId)) {
				continue;
			}
			try {
				const conversation = await this._deps.api.chat.getConversation(session.conversationId);
				if (!this._isRunning(session) || !conversation.usage) {
					continue;
				}
				const before = tokensUsed(session);
				const uncountedBefore = session.uncountedReplies;
				this._account(session, conversation);
				if (tokensUsed(session) !== before || session.uncountedReplies !== uncountedBefore) {
					this._changed(session);
				}
			} catch {
				// The end of the turn reads it again.
			}
		}
	}

	// --- what happens in the chat ------------------------------------------------------------------

	turnStarted(turnId: string): void {
		if (!this._sessions.size) {
			return;
		}
		void this._deps.api.chat.conversationOfTurn(turnId).then(conversationId => {
			const session = conversationId ? this._sessions.get(conversationId) : undefined;
			if (!session) {
				return;
			}
			this._firstTurn.clear(session.conversationId);
			if (session.status === 'working') {
				this._waiting.clear(session.conversationId);
				this._sleepers.clear(session.conversationId);
				this._delays.clear(session.conversationId);
				session.sleepUntil = undefined;
				session.waitingFor = 0;
				session.waitingSubagents = 0;
				session.waitingForPlan = undefined;
				this._changed(session);
			} else if (this._userMessageStartsRun(session)) {
				// Without the send handler the plugin hears of the user's message only now.
				void this._inTurn(session.conversationId, () => this._runFromUserTurn(session));
			}
		}, () => { /* it hears at the end of the turn, or the call there says why not */ });
	}

	/** A turn began with the user's own message where no run goes: a run begins with it. */
	private async _runFromUserTurn(session: Session): Promise<void> {
		const conversation = await this._deps.api.chat.getConversation(session.conversationId);
		if (!this._isCurrent(session) || session.status === 'working' || !this._userMessageStartsRun(session)) {
			return;
		}
		const messages = workOf(conversation);
		const last = [...messages].reverse().find(message => message.kind === 'user');
		// Only the user's own, new: a turn a command's end or a subagent's report starts is not theirs.
		if (!last || last.kind !== 'user' || last.automatedBy || last.index < session.checkedIndex) {
			return;
		}
		this._beginRun(session, userRequestsSince(messages, last.index)[0] ?? last.text);
		session.baseline = session.used = conversation.usage;
		session.checkedIndex = last.index;
		await this._deps.api.chat.holdDoneNotice(session.conversationId);
		this._changed(session);
	}

	turnFinished(turn: { readonly turnId: string; readonly outcome: Outcome; readonly mode?: string }): Promise<void> {
		if (!this.running.length) {
			return Promise.resolve();
		}
		return Promise.resolve(this._deps.api.chat.conversationOfTurn(turn.turnId)).then(conversationId => {
			if (conversationId && this._sessions.has(conversationId)) {
				// The turn before the user's message can end this late: it is not the run's, whose own first turn is still to begin.
				return this._firstTurn.has(conversationId) ? undefined : this._inTurn(conversationId, () => this._afterTurn(conversationId, turn.outcome, turn.mode));
			}
			return undefined;
		}, error => {
			for (const session of this.running) {
				this._failed(session, error);
			}
		});
	}

	/** One at a time per conversation, in the order they came. */
	private _inTurn(conversationId: string, work: () => Promise<void>): Promise<void> {
		const next = (this._queues.get(conversationId) ?? Promise.resolve())
			.then(work)
			.catch(error => {
				const session = this._sessions.get(conversationId);
				if (session) {
					this._failed(session, error);
				}
			});
		this._queues.set(conversationId, next);
		return next;
	}

	/**
	 * A turn ended with a command still to end, and the command's end starts the next one. Should none come
	 * (the user pressed Stop meanwhile, or the command ended unnoticed), or a limit run out while it waits,
	 * it must not wait for ever.
	 */
	private _watchWaiting(session: Session, sawItEnd = false): void {
		const stillWaiting = () => this._isRunning(session) && session.waitingFor > 0;
		this._waiting.set(session.conversationId, () => void this._inTurn(session.conversationId, async () => {
			if (!stillWaiting()) {
				return;
			}
			const conversation = (await this._deps.api.chat.listConversations()).find(c => c.id === session.conversationId);
			if (!conversation || !stillWaiting() || conversation.activity !== 'idle' || this._endIfAtLimit(session)) {
				return;
			}
			const waitingFor = await this._waitingFor(session, conversation);
			if (waitingFor > 0) {
				session.waitingFor = waitingFor;
				this._changed(session);
				this._watchWaiting(session);
			} else if (!sawItEnd) {
				// The turn its end starts may be about to begin.
				this._watchWaiting(session, true);
			} else {
				await this._afterTurn(session.conversationId, 'completed');
			}
		}), this.timing.waitCheckMs);
	}

	/**
	 * What is still at work for the conversation and starts its next turn by itself: background commands that
	 * will end, and subagents working or waiting for an approval, whose reports wake their lead (Breezell newer
	 * than 1.4.56 lists them). Also notes how many are subagents, for the status line.
	 */
	private async _waitingFor(session: Session, conversation: { readonly id: string; readonly backgroundCommands?: { readonly willEnd: number } }): Promise<number> {
		const commands = conversation.backgroundCommands?.willEnd ?? 0;
		let subagents = 0;
		const list = this._deps.api.chat.listSubagents;
		if (typeof list === 'function') {
			try {
				subagents = (await list.call(this._deps.api.chat, conversation.id)).filter(subagent => subagent.status === 'working' || subagent.status === 'awaitingApproval').length;
			} catch {
				// A Breezell that cannot list them now: the background commands are all there is to go by.
			}
		}
		session.waitingSubagents = subagents;
		return commands + subagents;
	}

	private _endIfAtLimit(session: Session): boolean {
		const limit = limitReached(session, this._limits(session), this._now());
		if (limit) {
			session.limit = limit;
			this._end(session, 'limit', this._t.limitHit[limit]);
		}
		return !!limit;
	}

	private async _afterTurn(conversationId: string, outcome: Outcome, mode?: string): Promise<void> {
		const session = this._sessions.get(conversationId);
		if (!session || session.status !== 'working') {
			return;
		}
		this._firstTurn.clear(conversationId);
		this._retryTimers.clear(conversationId);
		this._waiting.clear(conversationId);
		if (outcome !== 'completed') {
			this._pause(session, outcome === 'stopped' ? 'stop' : 'error');
			return;
		}
		const conversation = await this._deps.api.chat.getConversation(conversationId);
		if (!this._isRunning(session)) {
			return;
		}
		this._account(session, conversation);
		session.waitingFor = 0;
		session.waitingSubagents = 0;
		// A turn has begun since, or waits on the user: its end is what to look at.
		if (conversation.activity !== 'idle') {
			this._changed(session);
			return;
		}
		// A plan waits for the user to approve it: Plan turns do not drive the run, the turn that carries it out does.
		if (mode === 'plan') {
			session.waitingForPlan = true;
			session.checkedIndex = nextIndexOf(conversation);
			this._changed(session);
			return;
		}
		session.waitingForPlan = undefined;
		if (session.pendingStart) {
			const first = session.pendingStart;
			await this._sendFirst(session, first);
			return;
		}
		const waitingFor = await this._waitingFor(session, conversation);
		if (!this._isRunning(session)) {
			return;
		}
		// Its end starts a turn by itself. The work is not done, so there is nothing to look at or send yet.
		if (waitingFor > 0) {
			session.waitingFor = waitingFor;
			this._changed(session);
			this._watchWaiting(session);
			return;
		}
		const settings = this._deps.settings();
		const report = session.report;
		const sleep = session.sleep;
		session.report = session.sleep = undefined;
		const messages = workOf(conversation);
		const use = toolUseSince(messages, session.checkedIndex);
		session.idleTurns = use.worked ? 0 : session.idleTurns + 1;
		session.failingTurns = use.allFailed ? session.failingTurns + 1 : 0;
		const seenUpTo = nextIndexOf(conversation);

		// It can say how it stands, and did not. Told to go on it looks at finished work again, and again: so that ends in a check.
		session.unreportedTurns = use.worked && !report ? session.unreportedTurns + 1 : 0;
		const canReport = this._deps.hasTools();

		// Blocked: once is answered with a blocked audit; the same blocker again, and it stops for the user.
		let cause: ContinuationCause = { kind: 'continue', unreported: canReport && session.unreportedTurns > 0 };
		if (report?.status === 'blocked') {
			session.blockedReports = sameBlocker(session.lastBlocker, report.summary) ? session.blockedReports + 1 : 1;
			session.lastBlocker = report.summary;
			if (session.blockedReports >= LIMITS.blockedReports) {
				session.checkedIndex = seenUpTo;
				this._end(session, 'blocked', clipped(report.summary, LIMITS.noteChars));
				return;
			}
			cause = { kind: 'blockedAudit', blocker: report.summary };
		} else {
			session.blockedReports = 0;
			session.lastBlocker = undefined;
		}
		if (session.failingTurns >= LIMITS.failingTurns) {
			session.checkedIndex = seenUpTo;
			this._end(session, 'blocked', this._t.toolsFailing);
			return;
		}
		// Sleeping costs nothing: it is the AI's to ask, within the user's settings and the run's time.
		if (sleep && settings.allowSleep && report?.status !== 'complete') {
			const minutes = Math.floor(sleepMinutes(sleep.minutes, settings, session, this._limits(session), this._now()));
			if (minutes >= 1) {
				session.checkedIndex = seenUpTo;
				this._sleep(session, minutes, sleep.reason);
				return;
			}
		}
		const checkMode = checkModeOf(settings, session.overrides);
		if (report?.status === 'complete' && checkMode === 'off') {
			session.checkedIndex = seenUpTo;
			this._end(session, 'done', clipped(report.summary, LIMITS.noteChars));
			return;
		}
		if (checkMode === 'off' && !use.worked && cause.kind !== 'blockedAudit') {
			// Nothing checks the work: a turn with no work and no report is where it stops for the user.
			session.checkedIndex = seenUpTo;
			this._end(session, 'done', this._t.stoppedWorking);
			return;
		}
		// A report that did not run (declined, failed) still claims the work is done: that is checked, as a report is.
		const claimsDone = report?.status === 'complete' || (!report && declinedClaimSince(messages, session.checkedIndex) === 'complete');
		// Without the tools its words are all it can say it with, and only the check reads those.
		const silent = session.unreportedTurns >= (canReport ? LIMITS.unreportedTurns : 1);
		const needsCheck = cause.kind !== 'blockedAudit' && (checkMode === 'everyTurn' || (checkMode === 'whenDone' && (claimsDone || !use.worked || silent)));
		let verdict = needsCheck ? await this._check(session, messages, report) : undefined;
		if (needsCheck && !verdict && claimsDone && this._isRunning(session)) {
			// To go on with work that the AI says is done helps nobody: asked once more, then it is the user's to look at.
			verdict = await this._check(session, messages, report);
			if (!verdict && this._isRunning(session)) {
				session.checkedIndex = seenUpTo;
				this._end(session, 'blocked', this._t.cantCheck);
			}
		}
		if (!this._isRunning(session)) {
			return;
		}
		session.checkedIndex = seenUpTo;
		if (verdict?.status === 'met') {
			this._end(session, 'done', verdict.reason);
			return;
		}
		if (verdict?.status === 'impossible' || verdict?.status === 'needs_user') {
			this._end(session, 'blocked', verdict.reason);
			return;
		}
		if (needsCheck) {
			// Looked at now: long work is checked again after as many turns, not after each.
			session.unreportedTurns = 0;
		}
		if (verdict) {
			session.checksFailed = 0;
			session.note = verdict.reason;
			cause = { kind: 'notMet', reason: verdict.reason, next: verdict.next };
		} else if (needsCheck && ++session.checksFailed >= LIMITS.checksFailed) {
			this._end(session, 'blocked', this._t.cantCheck);
			return;
		}
		if (this._endIfAtLimit(session)) {
			return;
		}
		if (session.idleTurns >= settings.idleTurns) {
			this._end(session, 'blocked', this._t.noProgress);
			return;
		}
		if (settings.delaySeconds > 0) {
			this._changed(session);
			this._delays.set(conversationId, () => void this._inTurn(conversationId, async () => {
				if (this._isRunning(session) && !session.sleepUntil && !this._endIfAtLimit(session)) {
					await this._continue(session, cause, true);
				}
			}), settings.delaySeconds * 1000);
			return;
		}
		await this._continue(session, cause, true);
	}

	private _account(session: Session, conversation: vscode.breezell.Conversation): void {
		if (conversation.usage) {
			session.used = conversation.usage;
			session.uncountedReplies = conversation.usage.repliesWithoutUsage;
		}
	}

	private _inMessage(session: Session): string {
		return clipped(session.objective, LIMITS.objectiveInMessageChars);
	}

	/** The next message, as the user sees it, and what the AI reads with it. */
	private async _continue(session: Session, cause: ContinuationCause, automated: boolean): Promise<void> {
		const t = this._t;
		const round = { ...session, rounds: session.rounds + (automated ? 1 : 0) };
		const progress = fill(t.round, { n: round.rounds, max: this._limits(session).rounds });
		let visible = cause.kind === 'notMet' && cause.reason
			? fill(t.notMetMessage, { reason: cause.reason, next: cause.next || t.continueMessage })
			: cause.kind === 'woke' ? fill(t.wokeMessage, { n: cause.minutes, reason: cause.reason || '-' })
				: cause.kind === 'blockedAudit' ? t.blockedAuditMessage
					: t.continueMessage;
		if (!this._deps.sendsContext()) {
			// An older Breezell reads no hidden context: what the AI needs goes in the message.
			visible = fill(t.legacyContinue, { message: visible, request: this._inMessage(session) || '-', progress });
		}
		const context = this._context(session, continuationContext(cause, { ...this._runFacts(session), round: round.rounds }, session.objective, this._deps.hasTools()));
		await this._send(session, visible, context, automated);
	}

	private _sleep(session: Session, minutes: number, reason: string): void {
		session.sleepUntil = this._now() + minutes * 60_000;
		session.sleep = { minutes, reason };
		session.note = reason ? fill(this._t.sleepNote, { reason }) : session.note;
		this._changed(session);
		this._sleepers.set(session.conversationId, () => void this._inTurn(session.conversationId, () => this._wake(session)), minutes * 60_000);
	}

	private async _wake(session: Session): Promise<void> {
		if (!this._isRunning(session) || session.sleepUntil === undefined) {
			return;
		}
		const slept = session.sleep ?? { minutes: 0, reason: '' };
		session.sleepUntil = undefined;
		session.sleep = undefined;
		if (this._endIfAtLimit(session)) {
			return;
		}
		await this._continue(session, { kind: 'woke', minutes: slept.minutes, reason: slept.reason }, true);
	}

	/** Has the work met the user's requests? Undefined when no answer could be had: nothing can be concluded from that. */
	private async _check(session: Session, messages: readonly WorkMessage[], report: Report | undefined): Promise<Verdict | undefined> {
		const { system, content } = checkRequest(session.objective, workRecord(messages, session.startIndex), report, this._deps.api.language);
		const cancellation = this._deps.cancellation();
		this._checks.set(session.conversationId, cancellation);
		this._changed(session);
		const model = checkModelOf(this._deps.settings().checkModel);
		const ask = (withModel: boolean) => this._deps.api.models.request({ system, messages: [{ role: 'user', content }], ...(withModel && model ? { model } : {}) }, cancellation.token);
		try {
			let answer: vscode.breezell.ModelResponse;
			try {
				answer = await ask(true);
			} catch (error) {
				// A model no longer in the picker: the chat model checks instead, and the user is told once.
				if (!model || errorName(error) !== 'BreezellInvalidRequest') {
					throw error;
				}
				this._deps.tell(fill(this._t.checkModelGone, { model: this._deps.settings().checkModel }), true);
				answer = await ask(false);
			}
			if (answer.usage) {
				session.checkTokens += freshTokens(answer.usage);
			}
			return parseVerdict(answer.text);
		} catch (error) {
			if (REFUSALS.has(errorName(error))) {
				this._failed(session, error);
			}
			return undefined;
		} finally {
			if (this._checks.get(session.conversationId) === cancellation) {
				this._checks.delete(session.conversationId);
			}
			cancellation.dispose();
			if (this._isCurrent(session)) {
				this._changed(session);
			}
		}
	}

	private async _send(session: Session, text: string, context: string, automated: boolean): Promise<void> {
		try {
			await this._deps.api.chat.send(text, { conversationId: session.conversationId, automated, ...(this._deps.sendsContext() ? { context } : {}) });
		} catch (error) {
			if (!this._isRunning(session)) {
				return;
			}
			switch (errorName(error)) {
				case 'BreezellStoppedByUser':
					this._pause(session, 'stop');
					return;
				case 'BreezellRateLimited':
					this._retry(session, text, context, automated, this.timing.rateLimitMs);
					return;
				case 'BreezellInvalidRequest':
					if (/No conversation/.test(String((error as Error)?.message))) {
						this._failed(session, error);
						return;
					}
					// Busy, or a message of the user's goes first. The end of that turn brings it back here.
					this._retry(session, text, context, automated, this.timing.retryMs);
					return;
				default:
					this._failed(session, error);
					return;
			}
		}
		if (!this._isCurrent(session)) {
			return;
		}
		session.pendingStart = undefined;
		if (automated) {
			session.rounds++;
			session.totalRounds++;
		}
		this._retryAttempts.delete(session.conversationId);
		this._changed(session);
	}

	private _retry(session: Session, text: string, context: string, automated: boolean, afterMs: number): void {
		const { conversationId } = session;
		const attempts = (this._retryAttempts.get(conversationId) ?? 0) + 1;
		if (attempts > this.timing.retries) {
			this._pause(session, 'notSent');
			return;
		}
		this._retryAttempts.set(conversationId, attempts);
		this._retryTimers.set(conversationId, () => {
			if (this._isRunning(session)) {
				void this._send(session, text, context, automated);
			}
		}, afterMs);
	}

	// --- where a run ends --------------------------------------------------------------------------

	/** Nothing started for it goes on. */
	private _cancelPending(conversationId: string): void {
		this._checks.get(conversationId)?.cancel();
		this._checks.delete(conversationId);
		this._retryTimers.clear(conversationId);
		this._retryAttempts.delete(conversationId);
		this._firstTurn.clear(conversationId);
		this._waiting.clear(conversationId);
		this._sleepers.clear(conversationId);
		this._delays.clear(conversationId);
	}

	private _stopWork(session: Session): void {
		this._cancelPending(session.conversationId);
		if (session.resumedAt !== undefined) {
			session.activeMs += Math.max(0, this._now() - session.resumedAt);
			session.resumedAt = undefined;
		}
		session.waitingFor = 0;
		session.waitingSubagents = 0;
		session.sleepUntil = undefined;
		session.sleep = undefined;
		session.waitingForPlan = undefined;
	}

	private _releaseNotice(session: Session, announce: boolean): void {
		// After a sign-out or a block this is refused, and the hold has ended without it.
		void Promise.resolve(this._deps.api.chat.releaseDoneNotice(session.conversationId, { announce })).catch(() => undefined);
	}

	private _pause(session: Session, reason: PauseReason): void {
		const wasWorking = session.status === 'working';
		this._stopWork(session);
		session.status = 'paused';
		session.pause = reason;
		session.report = undefined;
		session.note = this._t.pausedBecause[reason];
		if (wasWorking) {
			this._releaseNotice(session, false);
		}
		this._changed(session);
	}

	private _end(session: Session, status: 'done' | 'blocked' | 'limit', note: string): void {
		this._stopWork(session);
		session.status = status;
		session.note = note;
		const t = this._t;
		this._releaseNotice(session, true);
		this._changed(session);
		if (this._deps.settings().notify) {
			this._deps.tell(fill(status === 'done' ? t.doneToast : status === 'limit' ? t.limitToast : t.blockedToast, { note }), status !== 'done');
		}
	}

	private _failed(session: Session, error: unknown): void {
		const name = errorName(error);
		if (name === 'BreezellInvalidRequest' && /No conversation/.test(String((error as Error)?.message))) {
			// The conversation was deleted, and its session with it.
			this._stopWork(session);
			this._sessions.delete(session.conversationId);
			this._changed(session);
			return;
		}
		if (!this._isRunning(session)) {
			return;
		}
		this._pause(session, name === 'BreezellNotSignedIn' ? 'signedOut' : name === 'BreezellPermissionDenied' ? 'permission' : 'refused');
	}

	// --- what changes around it --------------------------------------------------------------------

	private _pauseAll(reason: PauseReason): void {
		for (const session of this.running) {
			this._pause(session, reason);
		}
	}

	signedOut(): void {
		this._pauseAll('signedOut');
	}

	async permissionsChanged(): Promise<void> {
		if (!this.running.length) {
			return;
		}
		const missing = await this.missingPermissions().catch(() => []);
		if (missing.length) {
			this._pauseAll('permission');
		}
	}

	/** A setting changed: a run going takes the new limits at its next look; the status lines say so now. */
	settingsChanged(): void {
		for (const session of this.sessions) {
			this._changed(session);
		}
	}

	dispose(): void {
		for (const conversationId of this._sessions.keys()) {
			this._cancelPending(conversationId);
		}
		this._listeners.clear();
		this._save();
	}
}

export type { LimitKind };
