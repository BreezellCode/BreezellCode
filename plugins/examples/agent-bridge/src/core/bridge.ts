/*
 * What every agent's tile does, whichever agent it connects (Claude Code, Antigravity CLI): the framework an agent of
 * Agent Bridge is built on (agents/README.md). Breezell draws the tile on Box › Models › Sign in from package.json
 * (contributes.breezell.ui.signIns): its switch is a setting, which Breezell turns on only after the user agreed to
 * the tile's consent. While it is on, the bridge asks the user's own agent whether it is signed in and tells Breezell
 * (ui.setSignInStatus); signed in, it answers conversations on its models: a turn's folders, the files it names and
 * Breezell's tools it is offered are found here, the turn itself is the agent's (agents/<agent>/turn.ts). While it is
 * off, nothing of it runs the agent or reads anything.
 *
 * Checking costs the agent's own programs (each start of Claude Code or agy is a few hundred MB and up to seconds of
 * CPU), so a check asks no more than it must: coming back to Breezell, the program found before and its version (its
 * file unchanged) are taken as they were, and what another of Breezell's windows found moments ago is taken as it is
 * (checks.ts). "Check again" and turning the switch on always ask everything.
 */
import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CheckCache, type SharedCheck } from './checks';
import type { CausalDashboardHub } from './causalDashboard';
import { CausalSession, entanglementModeSwitchNotice, type PersistedCausalState } from './causalRuntime';
import { installOf, locateProgram, nativeTarget, programStamp, wslPathOf, wslTarget, type Install, type ProgramSpec, type Runner, type Starter, type Target } from './cli';
import { HandedOverProcesses } from './handOver';
import { KEEP_ALIVE_SETTING, KeptProcesses, keepAliveMs } from './keepAlive';
import type { UsageLine } from './limits';
import { localPathOf, wslWindowOf } from './paths';
import type { NetworkProxyManager } from './networkProxy';
import { prepareSkillBridge, SHARED_SKILLS_KEY, type SkillAgentKind, type SkillBridgeResult } from './skills';
import { ConversationTaskTracker, TASK_CONTINUITY_KEY, type PersistedTaskContinuityState } from './taskContinuity';
import { keepAliveRow, languageKey, type LanguageKey, type SignInStatus } from './texts';
import { isAgentBridgeEntanglementMode, onceOf, pluginModeOf, pluginModeToldOf, type RemoteTurnFolder, type Reply, type Turn, type TurnControls, type TurnFiles, type TurnResult } from './turn';
import type { UsageStatusBar } from './usageStatusBar';
import { folderFor, remoteWorkspaceOf, SameMachineHosts, textNow, uriOfPath } from './workspace';

export const SECTION = 'agentBridge';
/** Coming back to Breezell checks again, at most this often: a sign-in made in a terminal shows up by itself. */
export const FOCUS_RECHECK_MS = 30_000;
/**
 * An agent's `/usage` takes seconds of CPU (Claude Code's reads all of its local history): a quiet check asks it again
 * at most this often, by any of Breezell's windows; "Check again" always does.
 */
export const LIMITS_REFRESH_MS = 5 * 60_000;
/** After a completed conversation turn, refresh usage limits quietly at most once per minute (matching direct sign-in cadence). */
export const POST_TURN_LIMITS_REFRESH_MS = 60_000;

export interface BridgeDeps {
	readonly run: Runner;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly platform: string;
	readonly home: string;
	readonly isFile?: (file: string) => boolean;
	readonly listDir?: (dir: string) => string[];
	readonly now?: () => number;
	readonly start?: Starter;
	/** The plugin's own folder (its global storage): where an agent works for a window without a folder, and what windows share. */
	readonly storageDir?: string;
	/** Where the plugin keeps small things between runs (its global state): each session's usage so far. */
	readonly memento?: Pick<vscode.Memento, 'get' | 'update'>;
	/** Where it keeps what is the window's project's own between runs (its workspace state): the sessions brought in. */
	readonly workspaceMemento?: Pick<vscode.Memento, 'get' | 'update'>;
	/** A file of this computer, as text (a distribution's through \\wsl.localhost): tests give their own. */
	readonly readLocal?: (file: string) => Promise<string>;
	/** A file of the window's remote (an SSH host), as text, read through the window: tests give their own. */
	readonly readRemote?: (uri: vscode.Uri) => Promise<string>;
	/** Breezell's own program (the extension host's): run as Node, it is the relay for an agent in WSL (mcpHttp.ts). */
	readonly execPath?: string;
	/** What windows share of their checks (checks.ts); none: each window asks its agent itself. */
	readonly shared?: (tile: string) => CheckCache | undefined;
	/** Live Entanglement Dashboard hub shared across all tiles (Box Space + chat.messages.top bar). */
	readonly dashboard?: CausalDashboardHub;
	/** Bottom status bar 5h / 7d usage indicator shared across all tiles. */
	readonly usageBar?: UsageStatusBar;
	/** Smart system-proxy & direct connectivity manager for Antigravity CLI. */
	readonly proxy?: NetworkProxyManager;
}

type BreezellUi = { setSignInStatus?(tileId: string, status: SignInStatus | undefined): Thenable<void> };

/** How soon after Breezell says a turn started the agent's turn begins: wide enough to survive slow memory recalls while expiring stale events (< 60 s). */
const ENTANGLEMENT_NOTE_WINDOW_MS = 45_000;
const MAX_RECENT_TURN_STARTS = 64;
const MAX_CONVERSATION_HASH_MAP = 500;

type TurnStartRecord = { readonly conversationId: string; readonly mode: string; readonly at: number };

/** What a tile's bridge says in the conversation (in Breezell's display language). */
export interface BridgeTexts {
	/** A conversation sent while the agent is not connected. */
	readonly notConnected: string;
	/** Said once at the top of a conversation's reply when the user picked Entanglement, which is Breezell's own models' mode. */
	readonly entanglementNote: string;
	/** A conversation whose folder the agent connected cannot work in: {folder}. */
	readonly folderUnreachable: string;
}

/**
 * A check, as it was asked for: `loud`, the page says it is checking meanwhile and everything is asked again (the
 * switch was just turned on, or "Check again" was pressed); `start`, the window just opened (the page says it is
 * checking, and what another window found moments ago is taken). Neither: coming back to Breezell, quietly.
 */
type CheckAsked = { readonly loud: boolean; readonly start?: boolean };

/** What one check came to: what was found out, the agent that answers turns (signed in), and its program then. */
type Found<C> = { readonly check: C; readonly target?: Target; readonly stamp?: string };

/** The program a check found, kept for the next quiet one (its version, while its file is unchanged). */
type Located = { readonly window: string; readonly target: Target; readonly stamp?: string; readonly version?: string; readonly signedIn: boolean };

/** Where an install is, as one string. */
const installKey = (install: Pick<Target, 'where' | 'path' | 'distro'>): string => `${install.where}:${install.distro ?? ''}:${install.path}`;

/**
 * One agent's tile: its switch, the checks of the agent (when switched on, on "Check again", on coming back to
 * Breezell), its models in Breezell's picker, and the turns of conversations on them. `C`: what a check found out.
 */
export abstract class AgentBridge<C extends { readonly kind: string }> implements vscode.Disposable {
	protected readonly listeners: vscode.Disposable[] = [];
	/**
	 * Recent turns Breezell said started (chat.events), correlated per conversation so concurrent turns in the same
	 * window never clobber each other's picked mode (Entanglement included, which the turn itself carries as Agent).
	 */
	private readonly recentTurnStarts: TurnStartRecord[] = [];
	/** Learned bidirectional mapping between raw `turn.conversationId` and salted `chat.events` conversationId. */
	private readonly rawToHashedConversation = new Map<string, string>();
	private readonly hashedToRawConversation = new Map<string, string>();
	/** Conversations told, this run, that Entanglement does not show its panel on the agent. */
	private readonly entanglementTold = new Set<string>();
	/** Conversations currently working under Entanglement's CausalRuntime v2 engine (capped FIFO). */
	private readonly entangledConversations = new Set<string>();
	/** Last effective chat mode per conversation (`agent`, `entanglement`, `plan`, …) for mode-switch notices. */
	private readonly lastConversationMode = new Map<string, string>();
	/** Live CausalRuntime v2 sessions per conversation (persisted by session id in `memento`). */
	private readonly causalSessions = new Map<string, CausalSession>();
	/** Per-conversation primary task stack & mid-task interjection trackers (persisted by session id in `memento`). */
	private readonly taskTrackers = new Map<string, ConversationTaskTracker>();
	/** Each install's config folder, as this computer reaches it (asked of WSL once). */
	private readonly targetConfigDirs = new WeakMap<Target, Promise<string | undefined>>();
	private running: Promise<void> | undefined;
	/** A check asked for while one runs: one more runs after it, as loud as the loudest asked. */
	private queued: CheckAsked | undefined;
	protected lastCheckAt = 0;
	protected lastCheck: C | undefined;
	/** Its usage limits as its own usage command printed them (fetchLimits): shown with the agent they were read of. */
	protected limits: UsageLine[] | undefined;
	private limitsAt = 0;
	private limitsRefreshing = false;
	protected lastTargetKey: string | undefined;
	/** The agent that answers turns: the one the last check found signed in. */
	protected target: Target | undefined;
	protected agent: vscode.Disposable | undefined;
	/** Turns under way, by the Breezell conversation they answer: how to stop one of their subagents. */
	protected readonly turns = new Map<string, TurnControls>();
	/** Which agent (where, path, version) the models offered are of. */
	private modelsOf: string | undefined;
	/** The program the last check found, for the next quiet one. */
	protected located: Located | undefined;
	/** SSH windows whose host is the agent's WSL distribution: their folders are its own. */
	protected readonly hosts: SameMachineHosts;
	/** What Breezell's windows share of this tile's checks. */
	private readonly shared: CheckCache | undefined;
	/** The agent's programs kept between their conversations' turns, while the user turned that on (keepAlive.ts). */
	protected readonly kept: KeptProcesses;
	/** Programs of turns that ended for a new message with subagents still at work in them, for their conversations' next turns (handOver.ts). */
	protected readonly handedOver = new HandedOverProcesses({ log: line => console.log(line) });
	protected disposed = false;

	constructor(protected readonly deps: BridgeDeps, protected readonly tile: string, private readonly enabledKey: string, private readonly ownFolderName: string) {
		this.hosts = new SameMachineHosts(
			deps.readLocal ?? (file => fs.promises.readFile(file, 'utf8')),
			deps.readRemote ?? (async uri => new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))),
		);
		this.shared = deps.shared?.(tile);
		this.kept = new KeptProcesses({
			idleMs: () => this.enabled() ? keepAliveMs(vscode.workspace.getConfiguration(SECTION).get<number>(KEEP_ALIVE_SETTING, 0)) : 0,
			onChange: () => {
				if (!this.disposed && this.enabled()) {
					this.show();
				}
			},
			...(deps.now ? { now: deps.now } : {}),
			log: line => console.log(line),
		});
	}

	/** The agent's program: what it is called and where its installers put it. */
	protected abstract readonly program: ProgramSpec;
	/** Its config folder on this computer, for an install found here (its sessions, its records). */
	protected abstract nativeConfigDir(): string | undefined;
	/** Asks the agent found: whether it is signed in, and to what. `version`: known already (its program unchanged). */
	protected abstract inspect(target: Target, known: { readonly version?: string }, loud?: boolean): Promise<C>;
	/** What a check says when the agent is nowhere to be found. */
	protected abstract notInstalled(): C;
	protected abstract isSignedIn(check: C): boolean;
	/** What tells one install of the agent from another, for its models (its version, and what it said of them). */
	protected abstract modelsKey(check: C): string;
	/** Its models for Breezell's picker. */
	protected abstract listModels(target: Target, check: C): Promise<readonly vscode.breezell.AgentModel[]>;
	/** What the tile's page shows of a check. */
	protected abstract statusOf(check: C): SignInStatus;
	protected abstract texts(): BridgeTexts;
	/** Runs a turn on the agent, as found ready here (its folder, the paths as it names them, its controls). */
	protected abstract runOn(target: Target, turn: Turn, reply: vscode.breezell.AgentReply, token: vscode.CancellationToken, pathFor: (path: string) => string, files: TurnFiles, controls: TurnControls, conversationId: string, skills?: SkillBridgeResult): Promise<TurnResult>;

	/** Which agent ecosystem's skill folders are native to this tile (`claudeCode` or `antigravity`). */
	protected get skillAgent(): SkillAgentKind {
		return this.tile === 'antigravity' ? 'antigravity' : 'claudeCode';
	}

	/** An install's config folder, cached per Target so WSL is asked at most once. */
	protected configDirOf(target: Target): string | undefined | Promise<string | undefined> {
		if (target.where === 'native') {
			return this.nativeConfigDir();
		}
		let dir = this.targetConfigDirs.get(target);
		if (!dir) {
			dir = target.configDir().catch(() => undefined);
			this.targetConfigDirs.set(target, dir);
		}
		return dir;
	}

	/** Another agent was found, or none signed in: what was kept of the last one goes. */
	protected forgetTarget(): void { }
	/**
	 * Whether a failed/disconnected check is a transient network/proxy outage on an installed agent rather than an
	 * actual sign-out or missing binary. When true, the registered `chat.agent` handler stays alive so sending a
	 * message can auto-reconnect once the proxy comes back (or surface a clear proxy error instead of Breezell's
	 * generic "plugin is not running" timeout).
	 */
	protected keepAgentOnDisconnect(_check: C, _target: Target | undefined): boolean {
		return false;
	}
	/** Hook run right before an automatic reconnect check triggered by sending a message while temporarily offline. */
	protected beforeDisconnectedTurn(): void { }
	/** Starts what a turn on `target` will need (its network route) the moment the turn arrives, overlapping the rest of its setup. */
	protected prewarmTurn(_target: Target): void { }
	/** Error message shown in chat when a turn cannot run because the agent is still disconnected. */
	protected disconnectedTurnError(_check: C | undefined): string {
		return this.texts().notConnected;
	}
	/** After its models were offered. */
	protected afterModels(_loud: boolean): void { }
	/** Its usage limits, through its own usage command (no model request); undefined: it has none, or could not tell. */
	protected fetchLimits(_target: Target, _check: C): Promise<UsageLine[] | undefined> {
		return Promise.resolve(undefined);
	}
	/** The turn's controls of the agent's own, besides Breezell's tools. */
	protected controlsOf(): Partial<TurnControls> {
		return {};
	}
	/**
	 * Its models take a run of its program to list (Claude Code's `initialize`): the list another window was given by
	 * the same install is taken as it is (tookModels). An agent that lists them from its check has nothing to share.
	 */
	protected readonly sharesModels: boolean = false;
	/** The models another window was given, taken as this window's (sharesModels). */
	protected tookModels(_models: readonly vscode.breezell.AgentModel[]): void { }
	/**
	 * Where the agent keeps a session's record (`cwd`: the folder as the agent names it), as this computer reaches it:
	 * a kept program is not gone on with once that record changed by something else. None: not told.
	 */
	protected recordOf(_target: Target, _cwd: string): Promise<((session: string) => string | undefined) | undefined> {
		return Promise.resolve(undefined);
	}

	/** Where what a session of this agent was told of Breezell's plugin mode is kept (core/turn.ts pluginModeToldOf). */
	private pluginModeToldKey(session: string): string {
		return `${this.tile}.pluginModeTold.${session}`;
	}

	/** Where a session's persisted Entanglement CausalRuntime v2 state is kept. */
	private causalStateKey(session: string): string {
		return `${this.tile}.causalRuntime.${session}`;
	}

	/** Whether a session was last running in Entanglement mode (survives reload / interrupted turns). */
	private entangledSessionKey(session: string): string {
		return `${this.tile}.entangled.${session}`;
	}

	/** Whether a session already received Entanglement protocol instructions (`'on'` once told, cleared on leaving). */
	private entanglementToldKey(session: string): string {
		return `${this.tile}.entanglementTold.${session}`;
	}

	/** Where a session's persisted primary task stack & mid-task continuity state is kept. */
	private taskContinuityKey(session: string): string {
		return `${this.tile}.taskContinuity.${session}`;
	}

	/** Starts listening and checking: the last thing a bridge's constructor does. */
	protected start(): void {
		// Conversations deleted in Breezell: what their sessions were told of a plugin mode and causal state goes with them.
		const deleted = this.agentsApi()?.onDidDeleteConversations;
		if (typeof deleted === 'function') {
			this.listeners.push(deleted(e => {
				if (e.tileId === this.tile) {
					for (const { session } of e.conversations) {
						void this.deps.memento?.update(this.pluginModeToldKey(session), undefined);
						void this.deps.memento?.update(this.causalStateKey(session), undefined);
						void this.deps.memento?.update(this.entangledSessionKey(session), undefined);
						void this.deps.memento?.update(this.entanglementToldKey(session), undefined);
						void this.deps.memento?.update(this.taskContinuityKey(session), undefined);
					}
					this.deps.dashboard?.removeBySessions(this.tile, e.conversations.map(c => c.session));
				}
			}));
		}
		// The mode of each turn as the user picked it (no content): Entanglement is said once in the conversation.
		try {
			const started = (vscode as { breezell?: { chat?: { onDidStartTurn?: vscode.Event<{ readonly conversationId?: string; readonly mode: string }> } } }).breezell?.chat?.onDidStartTurn;
			if (typeof started === 'function') {
				this.listeners.push(started(e => {
					this.recordTurnStart(typeof e?.conversationId === 'string' ? e.conversationId : '', String(e?.mode ?? ''));
				}));
			}
		} catch {
			// chat.events turned off by the user: nothing is said.
		}
		this.listeners.push(vscode.workspace.onDidChangeConfiguration(e => {
			// How long programs are kept: off closes the idle ones at once; another time counts from each one's last turn.
			if (e.affectsConfiguration(`${SECTION}.${KEEP_ALIVE_SETTING}`)) {
				this.kept.configure();
				if (this.enabled()) {
					this.show();
				}
			}
			if (e.affectsConfiguration(`${SECTION}.${this.enabledKey}`)) {
				if (this.enabled()) {
					void this.check(true);
				} else {
					this.lastCheck = undefined;
					this.lastTargetKey = undefined;
					this.target = undefined;
					this.located = undefined;
					this.limits = undefined;
					this.limitsAt = 0;
					this.deps.usageBar?.clear(this.tile);
					this.forgetTarget();
					this.dropAgent();
					this.report(undefined);
				}
			}
		}));
		this.listeners.push(vscode.window.onDidChangeWindowState(state => {
			if (state.focused && this.enabled() && this.now() - this.lastCheckAt >= FOCUS_RECHECK_MS) {
				void this.check(false);
			}
		}));
		const languageChanged = vscode.breezell?.onDidChangeLanguage;
		if (languageChanged) {
			this.listeners.push(languageChanged(() => {
				if (this.enabled()) {
					this.show();
				}
			}));
		}
		// Zero-permission cross-window quota broadcast: when any Breezell window refreshes `/usage` (e.g. after a turn
		// or via click), Agent Panel and IDE windows update their 5h/7d quota indicators immediately without duplicate CLI runs.
		const onBroadcast = (vscode.breezell as unknown as {
			windows?: { onDidReceiveBroadcast?: vscode.Event<{ readonly fromWindow: number; readonly message: unknown }> };
		} | undefined)?.windows?.onDidReceiveBroadcast;
		if (typeof onBroadcast === 'function') {
			this.listeners.push(onBroadcast(evt => {
				if (this.disposed || !this.enabled() || !this.lastCheck || !this.isSignedIn(this.lastCheck)) {
					return;
				}
				const msg = evt?.message as { readonly type?: unknown; readonly tile?: unknown; readonly install?: unknown; readonly limits?: unknown; readonly updatedAt?: unknown } | undefined;
				if (msg?.type === 'agentBridge.limitsUpdated' && msg.tile === this.tile && Array.isArray(msg.limits) && (!msg.install || msg.install === this.lastTargetKey)) {
					const at = typeof msg.updatedAt === 'number' && Number.isFinite(msg.updatedAt) ? msg.updatedAt : this.now();
					if (at >= this.limitsAt) {
						this.limits = msg.limits as UsageLine[];
						this.limitsAt = at;
						this.show();
					}
				}
			}));
		}
		if (this.enabled()) {
			void this.ask({ loud: true, start: true });
		}
	}

	/** The switch on the tile; off until the user turned it on and agreed. */
	enabled(): boolean {
		return vscode.workspace.getConfiguration(SECTION).get<boolean>(this.enabledKey, false) === true;
	}

	/**
	 * Asks the agent again. `loud`: the page says it is checking meanwhile, and everything is asked again (the switch
	 * was just turned on, or "Check again" was pressed); a quiet check after coming back to Breezell keeps what the page
	 * shows until the answer differs, and asks only what may have changed.
	 */
	check(loud: boolean): Promise<void> {
		return this.ask({ loud });
	}

	private ask(asked: CheckAsked): Promise<void> {
		if (!this.enabled() || this.disposed) {
			return Promise.resolve();
		}
		if (this.running) {
			const before = this.queued;
			this.queued = { loud: asked.loud || !!before?.loud, start: !!asked.start && (!before || !!before.start) };
			return this.running;
		}
		this.running = this.runChecks(asked).finally(() => { this.running = undefined; });
		return this.running;
	}

	private async runChecks(first: CheckAsked): Promise<void> {
		for (let next: CheckAsked | undefined = first; next && !this.disposed; next = this.takeQueued()) {
			this.lastCheckAt = this.now();
			if (next.loud) {
				this.report({ connected: false, busy: true });
			}
			const wslWindow = wslWindowOf(vscode.env.remoteName, vscode.workspace.workspaceFolders);
			const window = wslWindow ? `wsl:${wslWindow.distro ?? ''}` : 'local';
			// Another window's check of moments ago, unless everything is to be asked; else this window's own.
			const { check, target, stamp } = (next.loud && !next.start ? undefined : this.takeShared(window)) ?? await this.detect(wslWindow, window, next.loud);
			// Turned off while it ran: what was found is not to be shown.
			if (this.disposed || !this.enabled()) {
				return;
			}
			const key = target ? installKey(target) : undefined;
			const signedIn = this.isSignedIn(check);
			if (key !== this.lastTargetKey || !signedIn) {
				this.limits = undefined;
				this.forgetTarget();
				// Programs of another install (or of one no longer signed in) are not gone on with.
				void this.kept.closeAll(signedIn ? 'another install' : 'not signed in');
				void this.handedOver.closeAll(signedIn ? 'another install' : 'not signed in');
			}
			this.lastTargetKey = key;
			this.lastCheck = check;
			this.located = target ? { window, target, stamp, version: versionOf(check), signedIn } : undefined;
			this.show();
			// Stale-while-revalidate for UsageStatusBar / Agent Panel only (keeps setSignInStatus's two-step contract intact):
			// pre-hydrates last session's 5h/7d numbers at 0ms while `refreshLimits` fetches or validates freshness below.
			if (signedIn && key && !this.limits) {
				const cached = this.shared?.anyLimits(key);
				if (cached) {
					this.deps.usageBar?.update(this.tile, { connected: true, limits: cached.lines, updatedAt: cached.at });
				}
			}
			// Signed in, it answers conversations; otherwise its models leave the picker unless the disconnect is a transient network/proxy drop.
			this.target = signedIn ? target : undefined;
			if (this.target) {
				await this.offerModels(this.target, check, `${key}:${this.modelsKey(check)}`, next.loud && !next.start);
				this.afterModels(next.loud);
			} else if (target && this.keepAgentOnDisconnect(check, target)) {
				if (!this.agent) {
					const prev = this.shared?.anyCheck<C>(window);
					if (prev?.install && installKey({ where: prev.install.where, path: prev.install.location, distro: prev.install.distro }) === key && this.isSignedIn(prev.check)) {
						await this.offerModels(target, prev.check, `${key}:${this.modelsKey(prev.check)}`, false);
					}
				}
			} else {
				this.dropAgent();
			}
			await this.refreshLimits(check, target, next.loud && !next.start);
		}
	}

	/**
	 * The agent, asked. A quiet check takes the program found before while it was signed in (its version too, its file
	 * unchanged); should that one say anything else now, it is looked for again, as a loud check does.
	 */
	private async detect(wslWindow: { distro?: string } | undefined, window: string, loud: boolean): Promise<Found<C>> {
		const before = !loud && this.located?.window === window && this.located.signedIn ? this.located : undefined;
		if (before) {
			const stamp = await this.stampOf(before.target);
			const check = await this.inspect(before.target, stamp !== undefined && stamp === before.stamp && before.version ? { version: before.version } : {}, false);
			if (this.isSignedIn(check)) {
				this.publish(window, { check, target: before.target, stamp });
				return { check, target: before.target, stamp };
			}
		}
		const target = await locateProgram(this.program, { env: this.deps.env, platform: this.deps.platform, home: this.deps.home, run: this.deps.run, isFile: this.deps.isFile, listDir: this.deps.listDir, start: this.deps.start, wslWindow }, this.nativeConfigDir());
		const found: Found<C> = target ? { check: await this.inspect(target, {}, loud), target, stamp: await this.stampOf(target) } : { check: this.notInstalled() };
		this.publish(window, found);
		return found;
	}

	/** The program file's stamp (cli.ts programStamp): at once for one on this computer, through \\wsl$ for one in WSL. */
	private async stampOf(target: Target): Promise<string | undefined> {
		if (target.where === 'native') {
			try {
				const stat = fs.statSync(target.path);
				return stat.isFile() ? `${stat.size}:${stat.mtimeMs}` : undefined;
			} catch {
				return undefined;
			}
		}
		return programStamp(target);
	}

	/** A check another window made moments ago of this kind of window, its agent ready to run here. */
	private takeShared(window: string): Found<C> | undefined {
		const shared = this.shared?.check<C>(window, FOCUS_RECHECK_MS);
		if (!shared?.check || typeof (shared.check as { kind?: unknown }).kind !== 'string') {
			return undefined;
		}
		const target = shared.install ? this.targetOf(shared.install) : undefined;
		// Signed in there, but its agent cannot be run from here the same way: asked here instead.
		if (this.isSignedIn(shared.check) && !target) {
			return undefined;
		}
		return { check: shared.check, ...(target ? { target } : {}), ...(shared.stamp ? { stamp: shared.stamp } : {}) };
	}

	private publish(window: string, found: Found<C>): void {
		const version = versionOf(found.check);
		this.shared?.putCheck<C>(window, { check: found.check, ...(found.target ? { install: installOf(found.target) } : {}), ...(found.stamp ? { stamp: found.stamp } : {}), ...(version ? { version } : {}) } satisfies Omit<SharedCheck<C>, 'at'>);
	}

	/** An install another window found, as a target here: run the same way, without looking for it again. */
	private targetOf(install: Install): Target | undefined {
		if (install.where === 'native') {
			return nativeTarget(install.location, this.deps.run, this.deps.start, this.nativeConfigDir());
		}
		return this.deps.platform === 'win32' && install.location.startsWith('/') ? wslTarget(this.program, install.location, install.distro, this.deps.run, this.deps.env, this.deps.start) : undefined;
	}

	/**
	 * Forces a limits-only `/usage` refresh for this tile (triggered by clicking the status bar indicator)
	 * without re-running binary discovery or model listing. No-ops while switched off or signed out.
	 */
	async refreshUsageNow(): Promise<void> {
		if (this.disposed || !this.enabled() || !this.target || !this.lastCheck || !this.isSignedIn(this.lastCheck)) {
			return;
		}
		this.deps.usageBar?.setBusy(this.tile, true);
		try {
			await this.refreshLimits(this.lastCheck, this.target, true);
		} finally {
			this.deps.usageBar?.setBusy(this.tile, false);
		}
	}

	/**
	 * Its limits come after the check was shown: the connection at once, its limits a few seconds later. Asked again
	 * at most every `maxAgeMs` (by any of Breezell's windows), except on a loud check or manual click refresh.
	 */
	private async refreshLimits(check: C, target: Target | undefined, loud: boolean, maxAgeMs = LIMITS_REFRESH_MS): Promise<void> {
		if (!target || !this.isSignedIn(check) || this.limitsRefreshing) {
			return;
		}
		const install = installKey(target);
		if (!loud) {
			const shared = this.shared?.limits(install, maxAgeMs);
			if (shared && (!this.limits || this.limitsAt < this.now() - shared.ageMs)) {
				this.limits = shared.lines;
				this.limitsAt = this.now() - shared.ageMs;
				this.show();
				return;
			}
			if (this.limits && this.now() - this.limitsAt < maxAgeMs) {
				return;
			}
		}
		this.limitsRefreshing = true;
		try {
			const limits = await this.fetchLimits(target, check);
			if (this.disposed || !this.enabled() || this.lastCheck !== check) {
				return;
			}
			this.limitsAt = this.now();
			if (limits) {
				this.limits = limits;
				this.shared?.putLimits(install, limits);
				this.show();
				const broadcast = (vscode.breezell as unknown as { windows?: { broadcast?: (msg: unknown) => Thenable<boolean> } } | undefined)?.windows?.broadcast;
				if (typeof broadcast === 'function') {
					Promise.resolve(broadcast({ type: 'agentBridge.limitsUpdated', tile: this.tile, install, limits, updatedAt: this.limitsAt })).catch(() => undefined);
				}
			}
		} finally {
			this.limitsRefreshing = false;
		}
	}

	/** Breezell's plugin agents API; an older Breezell has none. */
	protected agentsApi(): typeof vscode.breezell.agents | undefined {
		return (vscode.breezell as unknown as { agents?: typeof vscode.breezell.agents } | undefined)?.agents;
	}

	/**
	 * Registers the agent once, and lists the models it offers: asked again on a loud check, or of another install. The
	 * models another window was given by the same install are taken as they are.
	 */
	private async offerModels(target: Target, check: C, which: string, refresh: boolean): Promise<void> {
		const agents = this.agentsApi();
		if (!agents || typeof agents.register !== 'function') {
			return;
		}
		if (!this.agent) {
			this.agent = agents.register(this.tile, {
				runTurn: (turn, reply, token) => this.answer(turn, reply, token),
				stopSubagent: (conversationId, toolId) => this.turns.get(conversationId)?.stopSubagent?.(toolId) ?? false,
				// A new message (or a Stop that keeps them) while its subagents work: the turn ends without stopping them (an
				// agent that cannot says false). Also notifies the conversation's task tracker of mid-flight interruption intent.
				handOver: (conversationId, reason) => {
					const kind = reason === 'stop' ? 'stop' : 'message';
					this.taskTrackers.get(conversationId)?.noteHandOver(kind);
					return this.turns.get(conversationId)?.handOver?.(kind) ?? false;
				},
			});
			this.modelsOf = undefined;
		}
		if (!refresh && this.modelsOf === which) {
			return;
		}
		const known = refresh || !this.sharesModels ? undefined : this.shared?.models(which) as readonly vscode.breezell.AgentModel[] | undefined;
		if (known?.length) {
			this.tookModels(known);
		}
		const models = known?.length ? known : await this.listModels(target, check);
		if (this.disposed || !this.agent || this.target !== target) {
			return;
		}
		this.modelsOf = which;
		if (!known?.length && this.sharesModels) {
			this.shared?.putModels(which, models);
		}
		await Promise.resolve(agents.setModels(this.tile, models)).catch(error => console.warn(`[Agent Bridge] the models were not taken: ${error?.message ?? error}`));
	}

	protected dropAgent(): void {
		this.agent?.dispose();
		this.agent = undefined;
		this.modelsOf = undefined;
		// No more turns: none of its programs is kept.
		void this.kept.closeAll('the agent is not offered now');
		void this.handedOver.closeAll('the agent is not offered now');
	}

	/** A turn of a Breezell conversation on one of its models: the agent answers it in the conversation's folder. */
	private async answer(turn: vscode.breezell.AgentTurn, reply: vscode.breezell.AgentReply, token: vscode.CancellationToken): Promise<TurnResult> {
		if (!this.enabled()) {
			throw new Error(this.texts().notConnected);
		}
		if (!this.target && this.running) {
			await this.running;
		}
		if (!this.target && this.enabled() && this.lastCheck && this.keepAgentOnDisconnect(this.lastCheck, this.located?.target)) {
			this.beforeDisconnectedTurn();
			await this.check(true);
		}
		const target = this.target;
		if (!target || !this.enabled()) {
			throw new Error(this.disconnectedTurnError(this.lastCheck));
		}
		this.prewarmTurn(target);
		// Breezell's own tools its agent may call (its memory lookup, its terminal, its edits…), offered in this turn.
		// A request of Breezell's own is answered with none of them, and no program is kept for it.
		const once = onceOf(turn as { conversationId: string; once?: unknown });
		if (!once && turn.conversationId) {
			this.deps.usageBar?.noteConversationModel(turn.conversationId, this.tile, turn.model);
		}
		const breezellTools = !once && typeof reply.breezellTools === 'function' && typeof reply.callBreezellTool === 'function'
			? await Promise.resolve(reply.breezellTools()).then(tools => tools, () => [])
			: [];
		// The agent works in a folder: the conversation's own, or for a window without one a folder of the plugin's
		// own, never one this plugin happens to run in. An SSH window whose host is this WSL distribution is local too;
		// another remote host (SSH/tunnel/container) works through Breezell's remote tools when Breezell offers them.
		const folder = turn.folders[0];
		const localCwd = folder ? folderFor(folder, target) ?? await this.hosts.folderFor(folder, target) : await this.ownFolder();
		const remoteRoot = !localCwd ? remoteWorkspaceOf(folder) : undefined;
		if (!localCwd && (!remoteRoot || !breezellTools.length)) {
			throw new Error(this.texts().folderUnreachable.replace('{folder}', folder));
		}
		const cwd = localCwd ?? await this.remoteFolder(remoteRoot!.uri);
		// Resolve Entanglement activation across all 3 sanctioned paths:
		//   1. Agent Bridge's own mode picker entry (`modes/entanglement.md`) — forwarded per-thread across every window & background project.
		//   2. Cross-window conversation pin (`chat.input.toolbar` button / `/entanglement`) — overrides headless background window `_watchChat`.
		//   3. Built-in Entanglement via per-conversation `chat.events.onDidStartTurn` + `memento` persistence across reload.
		const rawPluginMode = pluginModeOf((turn as { pluginMode?: unknown }).pluginMode);
		const ownEntanglementMode = isAgentBridgeEntanglementMode(rawPluginMode);
		const pluginMode = ownEntanglementMode ? undefined : rawPluginMode;
		const nonAgentMode = turn.mode === 'chat' || turn.mode === 'analyze' || turn.mode === 'plan';
		const start = !once && !turn.continuing ? this.takeTurnStart(turn.conversationId) : undefined;
		const freshStart = Boolean(start);
		let pin = !once && !turn.compact ? this.deps.dashboard?.getEntanglementPin(turn.conversationId) : undefined;
		if (pin && !pin.enabled && (ownEntanglementMode || (start?.mode === 'entanglement' && start.at > pin.updatedAt))) {
			this.deps.dashboard?.clearEntanglementPin(turn.conversationId);
			pin = undefined;
		}
		if (freshStart && start && !turn.continuing && !pin) {
			if (start.mode === 'entanglement') {
				this.entangledConversations.add(turn.conversationId);
				if (this.entangledConversations.size > 500) {
					this.entangledConversations.delete(this.entangledConversations.values().next().value!);
				}
			} else if (start.mode) {
				this.entangledConversations.delete(turn.conversationId);
			}
		}
		const persistedEntangled = Boolean(turn.session && !freshStart && !pin && !ownEntanglementMode && this.deps.memento?.get<boolean>(this.entangledSessionKey(turn.session)) === true);
		if (persistedEntangled && !pluginMode && !nonAgentMode) {
			this.entangledConversations.add(turn.conversationId);
		}
		const entangled = !once && !turn.compact && !pluginMode && !nonAgentMode && (
			ownEntanglementMode
			|| (pin ? pin.enabled : this.entangledConversations.has(turn.conversationId))
		);
		const entanglementTold = Boolean(turn.session && this.deps.memento?.get<string>(this.entanglementToldKey(turn.session)) === 'on');
		if (entangled && (start?.mode === 'entanglement' || ownEntanglementMode || pin?.enabled === true) && turn.text && !turn.continuing && !this.entanglementTold.has(turn.conversationId) && !entanglementTold) {
			this.entanglementTold.add(turn.conversationId);
			reply.text(`> ${this.texts().entanglementNote}\n\n`);
		}
		// The rest of the window's folders too: the agent works in the whole workspace (those it can reach).
		const otherLocals = remoteRoot || turn.folders.length <= 1 ? [] : (await Promise.all(turn.folders.slice(1).map(async other => folderFor(other, target) ?? await this.hosts.folderFor(other, target)))).filter((dir): dir is string => !!dir);
		const addDirs = otherLocals.map(dir => target.where === 'wsl' ? wslPathOf(dir) : dir);
		const otherRemotePaths = remoteRoot ? turn.folders.slice(1).map(remoteWorkspaceOf).filter((r): r is NonNullable<typeof r> => !!r).map(r => r.path) : [];
		const remote: RemoteTurnFolder | undefined = remoteRoot ? { ...remoteRoot, ...(otherRemotePaths.length ? { otherPaths: otherRemotePaths } : {}) } : undefined;
		// The files it names, as Breezell opens them; a window without a folder works in this computer's own.
		const sameMachine = this.hosts.knownFolderFor(folder, target) !== undefined;
		// An agent in WSL on a folder of this computer names it /mnt/c/…: Breezell's tools take it as this computer's path.
		const localFolder = !folder || /^file:/i.test(folder);
		const files: TurnFiles = {
			uriOf: (filePath: string) => uriOfPath(filePath, folder, target, sameMachine, remote),
			textOf: (filePath: string) => remote ? this.remoteTextNow(uriOfPath(filePath, folder, target, sameMachine, remote)) : textNow(localPathOf(filePath, target)),
			...(target.where === 'wsl' && localFolder ? { toolPathOf: (filePath: string) => filePath.startsWith('/') ? localPathOf(filePath, target) : undefined } : {}),
		};
		// Smart cross-ecosystem skill junctions/symlinks and symlink realpath read rules.
		const agentPathOf = (localPath: string) => target.where === 'wsl' ? wslPathOf(localPath) : localPath;
		const localRootsForSkills = remote ? [] : [cwd, ...otherLocals].map(dir => target.where === 'wsl' ? localPathOf(dir, target) ?? dir : dir);
		const skills = once?.textOnly ? undefined : await prepareSkillBridge({
			agent: this.skillAgent,
			sharedSkills: vscode.workspace.getConfiguration(SECTION).get<boolean>(SHARED_SKILLS_KEY, true) !== false,
			storageRoot: this.storageRoot(),
			home: this.deps.home,
			configDir: await this.configDirOf(target),
			localRoots: localRootsForSkills,
			platform: this.deps.platform,
			wsl: target.where === 'wsl',
			agentPathOf,
			now: () => this.now(),
		}).catch(() => undefined);
		// Breezell may stop one of its subagents (Stop on that subagent's page) while it runs.
		// Its program kept between this conversation's turns, while the user turned that on.
		const agentCwd = target.where === 'wsl' ? wslPathOf(cwd) : cwd;
		const keeps = this.kept.enabled && !once;
		const recordOf = keeps ? await this.recordOf(target, agentCwd).catch(() => undefined) : undefined;
		const effectiveMode = entangled ? 'entanglement' : (turn.mode ?? 'agent');
		let modeSwitchNotice = '';
		if (!once && !turn.compact && !turn.continuing) {
			const prevMode = this.lastConversationMode.get(turn.conversationId) ?? (entanglementTold ? 'entanglement' : undefined);
			if (prevMode && prevMode !== effectiveMode) {
				modeSwitchNotice = entanglementModeSwitchNotice(prevMode, effectiveMode);
			}
			this.lastConversationMode.set(turn.conversationId, effectiveMode);
			if (this.lastConversationMode.size > 500) {
				this.lastConversationMode.delete(this.lastConversationMode.keys().next().value!);
			}
		}
		let taskTracker: ConversationTaskTracker | undefined;
		if (!once && !turn.compact) {
			taskTracker = this.taskTrackers.get(turn.conversationId);
			if (!taskTracker) {
				const savedTask = turn.session ? this.deps.memento?.get<PersistedTaskContinuityState>(this.taskContinuityKey(turn.session)) : undefined;
				taskTracker = new ConversationTaskTracker(savedTask, { now: () => this.now() });
				this.taskTrackers.set(turn.conversationId, taskTracker);
				if (this.taskTrackers.size > 200) {
					this.taskTrackers.delete(this.taskTrackers.keys().next().value!);
				}
			}
		}
		let causal: CausalSession | undefined;
		const persistBuiltInEntangled = entangled && !ownEntanglementMode && !pin?.enabled;
		if (entangled) {
			causal = this.causalSessions.get(turn.conversationId);
			if (!causal) {
				const saved = turn.session ? this.deps.memento?.get<PersistedCausalState>(this.causalStateKey(turn.session)) : undefined;
				causal = new CausalSession(turn.conversationId, saved);
				this.causalSessions.set(turn.conversationId, causal);
				if (this.causalSessions.size > 200) {
					this.causalSessions.delete(this.causalSessions.keys().next().value!);
				}
			}
		}
		const activeCausalEpisode = causal?.currentRuntime?.activeEpisode;
		const hasUnfinishedCausal = Boolean(entangled && activeCausalEpisode && activeCausalEpisode.status === 'active' && (causal?.snapshot?.turnCount ?? 0) > 0);
		const readOnlyTurn = turn.mode === 'chat' || turn.mode === 'analyze' || turn.mode === 'plan';
		const continuityEnabled = vscode.workspace.getConfiguration(SECTION).get<boolean>(TASK_CONTINUITY_KEY, true) !== false;
		const continuityCtx = taskTracker && !turn.continuing
			? taskTracker.beginTurn(turn.text, {
				enabled: continuityEnabled,
				hasUnfinishedCausalEpisode: hasUnfinishedCausal,
				activeCausalTarget: causal?.snapshot?.target || activeCausalEpisode?.target,
				readOnlyMode: readOnlyTurn,
			})
			: undefined;
		const trackedTurnSeq = taskTracker?.currentTurnSeq;
		// Checkpoint running task state immediately so an extension-host exit or window switch mid-turn still recovers in the new window.
		if (taskTracker && turn.session && !turn.continuing) {
			void this.deps.memento?.update(this.taskContinuityKey(turn.session), taskTracker.exportState());
		}
		if (entangled && causal) {
			this.deps.dashboard?.upsert(turn.conversationId, {
				tile: this.tile,
				model: turn.model,
				sessionId: turn.session,
				causal,
				active: true,
			});
			if (!turn.continuing) {
				causal.beginTurn(turn.text, turn.history, continuityCtx && continuityCtx.kind !== 'none'
					? {
						kind: continuityCtx.kind,
						primaryGoal: continuityCtx.primaryGoal,
						text: continuityCtx.interjectionText,
						preservePrimaryTarget: continuityCtx.preservePrimaryTarget,
					}
					: undefined);
			}
			// Persist built-in Entanglement flag immediately so a mid-turn cancel, interrupt, or reload never drops the mode.
			if (turn.session && persistBuiltInEntangled) {
				void this.deps.memento?.update(this.entangledSessionKey(turn.session), true);
			}
		} else if (!once && !turn.compact) {
			this.deps.dashboard?.setActive(turn.conversationId, false);
			if (turn.session && ((freshStart && start?.mode && start.mode !== 'entanglement') || pin?.enabled === false) && this.deps.memento?.get<boolean>(this.entangledSessionKey(turn.session))) {
				void this.deps.memento?.update(this.entangledSessionKey(turn.session), undefined);
			}
		}
		this.deps.usageBar?.refreshSurfaces();
		const notices = modeSwitchNotice ? [...(turn.notices ?? []), modeSwitchNotice] : turn.notices;
		const pluginModeTold = turn.session ? this.deps.memento?.get<string>(this.pluginModeToldKey(turn.session)) : undefined;
		const controls: TurnControls = {
			...this.controlsOf(),
			...(typeof pluginModeTold === 'string' ? { pluginModeTold } : {}),
			...(entanglementTold ? { entanglementTold: true } : {}),
			...(skills && (skills.addDirs.length || skills.readableDirs.length) ? { skillDirs: { ...(skills.addDirs.length ? { addDirs: skills.addDirs } : {}), ...(skills.readableDirs.length ? { readDirs: skills.readableDirs } : {}) } } : {}),
			...(causal ? { causal } : {}),
			...(taskTracker ? { taskContinuity: taskTracker } : {}),
			...(breezellTools.length ? { breezellTools, callBreezellTool: (...call: Parameters<NonNullable<typeof reply.callBreezellTool>>) => reply.callBreezellTool!(...call) } : {}),
			...(keeps ? { keepAlive: { pool: this.kept, conversation: turn.conversationId, ...(recordOf ? { recordOf } : {}) } } : {}),
			handedOver: { pool: this.handedOver, conversation: turn.conversationId },
		};
		this.turns.set(turn.conversationId, controls);
		let resolvedSession = turn.session;
		let turnHadError = true;
		try {
			const result = await this.runOn(target, { model: turn.model, text: turn.text, attachments: turn.attachments, cwd, ...(remote ? { remote } : {}), session: turn.session, history: turn.history, effort: turn.effort, addDirs, memories: turn.memories, continuing: turn.continuing, notices, rules: turn.rules, mode: turn.mode, ...(entangled ? { entanglement: true } : {}), ...(pluginMode ? { pluginMode } : {}), ...(turn.compact ? { compact: true } : {}), ...(turn.autoApprove ? { autoApprove: { mcp: turn.autoApprove.mcp === true } } : {}), ...(turn.teammate === true ? { teammate: true } : {}), ...(turn.keepSubagentsOnStop === true ? { keepSubagentsOnStop: true } : {}), ...(once ? { once } : {}) }, reply, token,
				agentPathOf, files, controls, turn.conversationId, skills);
			turnHadError = Boolean(result.error);
			// The session heard the mode with this message (a turn that failed is told it again with the next one)
			const session = result.session ?? turn.session;
			resolvedSession = session;
			const told = pluginModeToldOf(pluginMode);
			if (session && !result.error && !turn.compact && !turn.continuing && told !== (pluginModeTold ?? '')) {
				void this.deps.memento?.update(this.pluginModeToldKey(session), told || undefined);
			}
			if (session && !once && !turn.compact) {
				if (entangled) {
					if (persistBuiltInEntangled) {
						void this.deps.memento?.update(this.entangledSessionKey(session), true);
					}
					if (!result.error && !turn.continuing && !entanglementTold) {
						void this.deps.memento?.update(this.entanglementToldKey(session), 'on');
					}
				} else if (!result.error && !turn.continuing) {
					if (this.deps.memento?.get<boolean>(this.entangledSessionKey(session))) {
						void this.deps.memento?.update(this.entangledSessionKey(session), undefined);
					}
					if (entanglementTold) {
						void this.deps.memento?.update(this.entanglementToldKey(session), undefined);
					}
				}
			}
			if (causal && session && !turn.compact) {
				this.deps.dashboard?.updateSession(turn.conversationId, session);
			}
			if (!once && !turn.compact && !result.error && !this.disposed && this.enabled() && this.lastCheck && this.target && this.now() - this.limitsAt >= POST_TURN_LIMITS_REFRESH_MS) {
				void this.refreshLimits(this.lastCheck, this.target, false, POST_TURN_LIMITS_REFRESH_MS);
			}
			return result;
		} finally {
			if (taskTracker) {
				taskTracker.endTurn({ cancelled: token.isCancellationRequested, hasError: turnHadError }, trackedTurnSeq);
				if (resolvedSession) {
					void this.deps.memento?.update(this.taskContinuityKey(resolvedSession), taskTracker.exportState());
				}
			}
			if (causal && resolvedSession && !turn.compact) {
				void this.deps.memento?.update(this.causalStateKey(resolvedSession), causal.exportState());
			}
			// What it wrote stays, an error shows after it, and the session goes on next time either way.
			if (this.turns.get(turn.conversationId) === controls) {
				this.turns.delete(turn.conversationId);
			}
		}
	}

	/** Where the agent works for a window without a folder: an empty folder of the plugin's own. */
	private async ownFolder(): Promise<string> {
		const dir = this.ownFolderPath();
		await fs.promises.mkdir(dir, { recursive: true });
		return dir;
	}

	/** Isolated empty local scratch folder for a bridged remote workspace (`vscode-remote://…`). */
	private async remoteFolder(remoteUri: string): Promise<string> {
		const key = createHash('sha1').update(remoteUri).digest('hex').slice(0, 16);
		const dir = path.join(this.ownFolderPath(), 'remote', key);
		await fs.promises.mkdir(dir, { recursive: true });
		return dir;
	}

	/** Reads a remote file's text through Breezell's workspace FS when under 1 MiB. */
	private async remoteTextNow(remoteUri: string | undefined): Promise<string | undefined> {
		if (!remoteUri || typeof vscode.workspace?.fs?.readFile !== 'function') {
			return undefined;
		}
		try {
			const uri = vscode.Uri.parse(remoteUri);
			if (typeof vscode.workspace.fs.stat === 'function') {
				const st = await vscode.workspace.fs.stat(uri);
				if (st.size > 1024 * 1024) {
					return undefined;
				}
			}
			const bytes = await vscode.workspace.fs.readFile(uri);
			return bytes.byteLength <= 1024 * 1024 ? new TextDecoder().decode(bytes) : undefined;
		} catch {
			return undefined;
		}
	}

	protected ownFolderPath(): string {
		return path.join(this.storageRoot(), this.ownFolderName);
	}

	/** The plugin's own folder (its global storage). */
	protected storageRoot(): string {
		return this.deps.storageDir ?? path.join(this.deps.home, '.agent-bridge');
	}

	/** Records an incoming `chat.events.onDidStartTurn` event into the bounded queue. */
	private recordTurnStart(hashedConversationId: string, mode: string): void {
		const now = this.now();
		this.pruneRecentTurnStarts(now);
		this.recentTurnStarts.push({ conversationId: hashedConversationId, mode, at: now });
		if (this.recentTurnStarts.length > MAX_RECENT_TURN_STARTS) {
			this.recentTurnStarts.splice(0, this.recentTurnStarts.length - MAX_RECENT_TURN_STARTS);
		}
	}

	/**
	 * Matches and consumes the freshest `chat.events.onDidStartTurn` event belonging to `rawConversationId`,
	 * learning the salted `raw <-> hashed` correspondence on first sight so concurrent conversations never overwrite
	 * each other's picked mode.
	 */
	private takeTurnStart(rawConversationId: string): TurnStartRecord | undefined {
		const now = this.now();
		this.pruneRecentTurnStarts(now);
		const knownHashed = this.rawToHashedConversation.get(rawConversationId);
		if (knownHashed) {
			for (let i = this.recentTurnStarts.length - 1; i >= 0; i--) {
				if (this.recentTurnStarts[i].conversationId === knownHashed) {
					const matched = this.recentTurnStarts[i];
					for (let j = i; j >= 0; j--) {
						if (this.recentTurnStarts[j].conversationId === knownHashed) {
							this.recentTurnStarts.splice(j, 1);
						}
					}
					return matched;
				}
			}
			// Fall back only to unkeyed events (empty conversationId from older hosts/tests), never another conversation's hash.
			for (let i = this.recentTurnStarts.length - 1; i >= 0; i--) {
				if (!this.recentTurnStarts[i].conversationId) {
					return this.recentTurnStarts.splice(i, 1)[0];
				}
			}
			return undefined;
		}
		for (let i = this.recentTurnStarts.length - 1; i >= 0; i--) {
			const candidate = this.recentTurnStarts[i];
			const owner = candidate.conversationId ? this.hashedToRawConversation.get(candidate.conversationId) : undefined;
			if (!owner || owner === rawConversationId) {
				this.recentTurnStarts.splice(i, 1);
				if (candidate.conversationId) {
					this.bindConversationHash(rawConversationId, candidate.conversationId);
				}
				return candidate;
			}
		}
		return undefined;
	}

	private pruneRecentTurnStarts(now: number): void {
		let keepFrom = 0;
		while (keepFrom < this.recentTurnStarts.length && now - this.recentTurnStarts[keepFrom].at >= ENTANGLEMENT_NOTE_WINDOW_MS) {
			keepFrom++;
		}
		if (keepFrom > 0) {
			this.recentTurnStarts.splice(0, keepFrom);
		}
	}

	private bindConversationHash(rawId: string, hashedId: string): void {
		const prevHash = this.rawToHashedConversation.get(rawId);
		if (prevHash && prevHash !== hashedId) {
			this.hashedToRawConversation.delete(prevHash);
		}
		this.rawToHashedConversation.set(rawId, hashedId);
		this.hashedToRawConversation.set(hashedId, rawId);
		if (this.rawToHashedConversation.size > MAX_CONVERSATION_HASH_MAP) {
			const oldestRaw = this.rawToHashedConversation.keys().next().value;
			if (oldestRaw) {
				const oldestHash = this.rawToHashedConversation.get(oldestRaw);
				this.rawToHashedConversation.delete(oldestRaw);
				if (oldestHash && this.hashedToRawConversation.get(oldestHash) === oldestRaw) {
					this.hashedToRawConversation.delete(oldestHash);
				}
			}
		}
	}

	private takeQueued(): CheckAsked | undefined {
		const queued = this.queued;
		this.queued = undefined;
		return queued;
	}

	protected now(): number {
		return this.deps.now ? this.deps.now() : Date.now();
	}

	/** The page as things are: what the agent's check found, and while connected whether its programs are kept. */
	protected show(): void {
		if (this.lastCheck) {
			const status = this.statusOf(this.lastCheck);
			this.report(status.connected ? { ...status, account: [...status.account ?? [], keepAliveRow(this.keepAliveMinutes(), this.kept.size, this.language())] } : status);
			this.deps.usageBar?.update(this.tile, {
				connected: status.connected,
				limits: status.connected ? this.limits : undefined,
				...(this.limitsAt > 0 ? { updatedAt: this.limitsAt } : {}),
			});
		}
	}

	/** How many minutes a program may stay idle, as the user set it; 0: not kept. */
	protected keepAliveMinutes(): number {
		return Math.round(keepAliveMs(vscode.workspace.getConfiguration(SECTION).get<number>(KEEP_ALIVE_SETTING, 0)) / 60_000);
	}

	/** The page's language. */
	protected language(): LanguageKey {
		return languageKey(vscode.breezell?.language || vscode.env.language);
	}

	protected report(status: SignInStatus | undefined): void {
		const ui = vscode.breezell?.ui as BreezellUi | undefined;
		// An older Breezell has no sign-in tiles: there is nothing to tell.
		if (typeof ui?.setSignInStatus !== 'function') {
			return;
		}
		Promise.resolve(ui.setSignInStatus(this.tile, status)).catch(error => console.warn(`[Agent Bridge] the tile's status was not taken: ${error?.message ?? error}`));
	}

	dispose(): void {
		this.disposed = true;
		this.deps.usageBar?.clear(this.tile);
		this.dropAgent();
		this.kept.dispose();
		void this.handedOver.closeAll('the plugin goes');
		this.listeners.forEach(l => l.dispose());
		this.listeners.length = 0;
	}
}

/** The version a check found, when it found the program. */
function versionOf(check: { readonly kind: string }): string | undefined {
	const version = (check as { version?: unknown }).version;
	return typeof version === 'string' && version ? version : undefined;
}

/** The reply, as the runners take it (the same shape as vscode.breezell.AgentReply). */
export const asReply = (reply: vscode.breezell.AgentReply): Reply => reply as Reply;

/** What windows share of each tile's checks, in the plugin's own folder (checks.ts). */
export const sharedChecksIn = (storageDir: string) => (tile: string): CheckCache => new CheckCache(path.join(storageDir, 'checks', `${tile}.json`));
