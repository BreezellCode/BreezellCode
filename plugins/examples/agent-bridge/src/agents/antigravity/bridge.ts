/*
 * Antigravity CLI's tile: its switch is the setting `agentBridge.antigravity.enabled`, which Breezell turns on only
 * after the user agreed to its consent. While it is on, the bridge asks the user's own agy whether it is signed in
 * (`agy models` answers only then) and answers conversations on its models (turn.ts). Breezell's tools reach agy as
 * its MCP server, hosted here on the loopback (core/mcpHttp.ts), through the relay for an agy in WSL.
 * Everything agy is given lives in this plugin's own folder: nothing is written to agy's settings.
 */
import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AgentBridge, asReply, SECTION, type BridgeDeps } from '../../core/bridge';
import { versionAtLeast, withTargetEnv, wslPathOf, type Target } from '../../core/cli';
import type { UsageLine } from '../../core/limits';
import { MCP_RELAY_SCRIPT, McpHttpServer, type McpAnswer } from '../../core/mcpHttp';
import {
	AGY_PROXY_CONFIGURE_COMMAND,
	AGY_PROXY_MODE_KEY,
	AGY_PROXY_URL_KEY,
	classifyAgyNetworkError,
	type ProxyIssueKind,
	type ResolvedProxyRoute,
} from '../../core/networkProxy';
import type { SkillBridgeResult } from '../../core/skills';
import { languageKey } from '../../core/texts';
import type { Turn, TurnControls, TurnFiles, TurnResult } from '../../core/turn';
import { AGY_HOOK_SCRIPT, agyHookCommand } from './approvals';
import { deleteAgyConversations } from './conversations';
import { agyDatabasePath, agyLiveSteps } from './liveSteps';
import { AGY_COMPACT_SINCE, AGY_PROGRAM, agyConfigDir, agyModelId, agyNotInstalled, fetchAgyUsage, forgetAgyConversation, groupAgyModels, inspectAgy, type AgyCheck, type AgyModel } from './program';
import { AGY_TEXTS, agyStatusOf } from './texts';
import { agyTranscriptPath } from './transcript';
import { agyReadablePaths, runAgyTurn, type AgyFolders, type AgyRun } from './turn';

export const AGY_TILE = 'antigravity';
export const AGY_ENABLED_KEY = 'antigravity.enabled';
export const AGY_RECHECK_COMMAND = 'agentBridge.antigravity.recheck';
export { AGY_PROXY_CONFIGURE_COMMAND, AGY_PROXY_MODE_KEY, AGY_PROXY_URL_KEY };
/** On: a conversation deleted in Breezell is deleted in agy too (conversations.ts). */
export const AGY_DELETE_KEY = 'antigravity.deleteConversations';
/** What an agy session was last told of its own MCP servers, kept with the plugin (turn.ts AgyRun.ownMcpTold). */
const OWN_MCP_TOLD_PREFIX = 'antigravity.ownMcpTold.';
/** Files and folders agy may read beyond its project (turn.ts agyReadablePaths). */
export const AGY_READABLE_KEY = 'antigravity.readablePaths';
/** The plugin's folder of an agy session's conversation (foldersOf), kept with the plugin: it goes when the conversation is deleted. */
const FOLDER_OF_PREFIX = 'antigravity.folderOf.';
/** How long an agy whose `/usage` printed no limits is not asked again. */
const NO_USAGE_AGAIN_MS = 6 * 60 * 60 * 1000;

export class AntigravityBridge extends AgentBridge<AgyCheck> {
	protected readonly program = AGY_PROGRAM;
	/** The agy installs (by where and path) that do not support custom `--agent` profiles. */
	private readonly noCustomAgent = new Set<string>();
	/** The models offered last, with the agy id of each effort level (agyModelId). */
	private models: AgyModel[] = [];
	private readonly mcp = new McpHttpServer();
	/**
	 * Installs whose `/usage` printed no limits, and when: not asked again for a while (Breezell sends it nothing it could
	 * take for a message); asked again after NO_USAGE_AGAIN_MS, as an answer that came empty once may not again.
	 */
	private readonly noUsage = new Map<string, number>();
	/** The plugin's scripts as written this run (scriptFile), so that each is read and written at most once. */
	private readonly scripts = new Map<string, Promise<string>>();
	/** Outside-workspace files already approved for `read_file` per conversation (avoids re-prompting across chunks & turns). */
	private readonly approvedReadsByConversation = new Map<string, Set<string>>();
	/** Most recent network / regional connectivity diagnosis for the sign-in tile when `agy` failed to connect. */
	private lastNetworkIssue: { readonly issue: ProxyIssueKind; readonly route: ResolvedProxyRoute } | undefined;

	constructor(deps: BridgeDeps) {
		super(deps, AGY_TILE, AGY_ENABLED_KEY, 'antigravity');
		const deleted = this.agentsApi()?.onDidDeleteConversations;
		if (typeof deleted === 'function') {
			this.listeners.push(deleted(e => { void this.deleteConversations(e); }));
		}
		this.listeners.push(vscode.workspace.onDidChangeConfiguration(e => {
			if (
				e.affectsConfiguration(`${SECTION}.${AGY_PROXY_MODE_KEY}`)
				|| e.affectsConfiguration(`${SECTION}.${AGY_PROXY_URL_KEY}`)
				|| e.affectsConfiguration('http.proxy')
			) {
				this.deps.proxy?.invalidate();
				this.lastNetworkIssue = undefined;
				void this.kept.closeAll('proxy configuration changed');
				void this.handedOver.closeAll('proxy configuration changed');
				if (this.enabled()) {
					void this.check(true);
				}
			}
		}));
		// The tile's network row follows the route as it changes (a proxy started or stopped, a failover), not only on checks.
		const routeChanged = this.deps.proxy?.onDidChangeRoute;
		if (typeof routeChanged === 'function') {
			this.listeners.push(routeChanged.call(this.deps.proxy, () => {
				if (!this.disposed && this.enabled() && this.lastCheck) {
					this.show();
				}
			}));
		}
		this.start();
	}

	protected prewarmTurn(target: Target): void {
		this.deps.proxy?.prewarm(target);
	}

	/** Opens the interactive Antigravity CLI Network & Proxy selector QuickPick. */
	async configureProxy(): Promise<void> {
		if (!this.deps.proxy) {
			return;
		}
		await this.deps.proxy.configureInteractive(() => {
			if (this.enabled()) {
				void this.check(true);
			}
		});
	}

	/**
	 * Conversations the user deleted in Breezell: what this plugin kept of them goes (its folder for each, with the
	 * pictures attached in it); in agy, they and their subagents' are deleted only while the user turned that on
	 * (AGY_DELETE_KEY), and stay otherwise.
	 */
	async deleteConversations(e: vscode.breezell.AgentDeletedConversations): Promise<void> {
		if (e.tileId !== AGY_TILE) {
			return;
		}
		for (const { session } of e.conversations) {
			void this.deps.memento?.update(`${OWN_MCP_TOLD_PREFIX}${session}`, undefined);
			const folder = this.deps.memento?.get<string>(`${FOLDER_OF_PREFIX}${session}`);
			if (typeof folder === 'string' && /^[0-9a-f]{16}$/.test(folder)) {
				void this.deps.memento?.update(`${FOLDER_OF_PREFIX}${session}`, undefined);
				await fs.promises.rm(path.join(this.storageRoot(), 'antigravity', 'conversations', folder), { recursive: true, force: true }).catch(() => undefined);
			}
		}
		const target = this.target;
		if (!target || !this.enabled() || vscode.workspace.getConfiguration(SECTION).get<boolean>(AGY_DELETE_KEY, false) !== true) {
			return;
		}
		const configDir = await this.configDirOf(target);
		if (!configDir) {
			return;
		}
		const sessions = e.conversations.map(c => c.session);
		const deleted = await deleteAgyConversations(configDir, sessions).catch(error => { console.warn(`[Agent Bridge] an Antigravity CLI conversation was not deleted: ${error?.message ?? error}`); return sessions; });
		const route = this.deps.proxy && !this.deps.proxy.isPassive ? await this.deps.proxy.resolveForTarget(target) : undefined;
		const effectiveTarget = withTargetEnv(target, route?.env);
		// Its title and words in agy's history list and search (and its subagents'): forgotten by agy itself, where it can (1.5.19 and newer).
		for (const session of new Set([...sessions, ...deleted])) {
			await forgetAgyConversation(effectiveTarget, this.located?.version, session);
		}
	}

	protected nativeConfigDir(): string {
		return agyConfigDir(this.deps.home, this.deps.platform);
	}

	protected async inspect(target: Target, known: { readonly version?: string }, loud?: boolean): Promise<AgyCheck> {
		const proxy = this.deps.proxy;
		if (!proxy || proxy.isPassive) {
			return inspectAgy(target, known);
		}
		let route = await proxy.resolveForTarget(target, { forceRefresh: loud === true });
		let check = await inspectAgy(withTargetEnv(target, route.env), known);
		if (check.kind === 'signedIn') {
			this.lastNetworkIssue = undefined;
			return check;
		}
		const firstMsg = 'message' in check ? check.message : undefined;
		const firstClass = classifyAgyNetworkError(firstMsg);
		// Smart auto failover: if Direct hit a regional block or transport timeout while a System Proxy is available, fail over immediately.
		if (route.mode === 'auto' && route.effective === 'direct' && (firstClass === 'region_restricted' || firstClass === 'network_failed' || !route.reachable)) {
			proxy.markDirectBlocked();
			const fallback = await proxy.resolveForTarget(target, { forceRefresh: true, skipDirect: true });
			if (fallback.effective === 'system' && fallback.reachable) {
				route = fallback;
				const knownVersion = ('version' in check && check.version) ? check.version : known.version;
				check = await inspectAgy(withTargetEnv(target, route.env), knownVersion ? { version: knownVersion } : {});
				if (check.kind === 'signedIn') {
					this.lastNetworkIssue = undefined;
					return check;
				}
			}
		}
		const errMsg = 'message' in check ? check.message : undefined;
		const errClass = classifyAgyNetworkError(errMsg);
		let issue: ProxyIssueKind | undefined;
		if (errClass === 'region_restricted') {
			issue = 'region_restricted';
		} else if (route.issue) {
			issue = route.issue;
		} else if (errClass === 'network_failed') {
			issue = route.effective === 'system'
				? 'system_proxy_unreachable'
				: route.effective === 'custom'
					? 'custom_proxy_unreachable'
					: 'direct_unreachable';
		}
		this.lastNetworkIssue = issue ? { issue, route } : undefined;
		if (issue) {
			proxy.notifyIssue(issue, route, {
				force: loud === true,
				onRecheck: () => {
					if (this.enabled()) {
						void this.check(true);
					}
				},
			});
		}
		return check;
	}

	protected notInstalled(): AgyCheck {
		return agyNotInstalled(this.deps.platform);
	}

	protected isSignedIn(check: AgyCheck): boolean {
		return check.kind === 'signedIn';
	}

	protected keepAgentOnDisconnect(check: AgyCheck, target: Target | undefined): boolean {
		if (!target) {
			return false;
		}
		if (check.kind === 'failed') {
			return Boolean(this.lastNetworkIssue) || classifyAgyNetworkError(check.message) !== undefined;
		}
		if (check.kind === 'notSignedIn') {
			const kind = classifyAgyNetworkError(check.message);
			return Boolean(this.lastNetworkIssue) || kind === 'network_failed' || kind === 'region_restricted';
		}
		return false;
	}

	protected beforeDisconnectedTurn(): void {
		this.deps.proxy?.invalidate();
	}

	protected disconnectedTurnError(_check: AgyCheck | undefined): string {
		if (this.deps.proxy && !this.deps.proxy.isPassive && this.lastNetworkIssue) {
			const lang = languageKey(vscode.breezell?.language || vscode.env.language);
			return this.deps.proxy.describeIssue(this.lastNetworkIssue.issue, this.lastNetworkIssue.route, lang);
		}
		return this.texts().notConnected;
	}

	protected modelsKey(check: AgyCheck): string {
		return check.kind === 'signedIn' ? `${check.version ?? ''}:${check.models.map(m => m.id).join(',')}` : '';
	}

	/** Its models, as `agy models` listed them when it was checked (signed in): one a model, its effort levels in Breezell's menu. */
	protected async listModels(_target: Target, check: AgyCheck): Promise<readonly vscode.breezell.AgentModel[]> {
		this.models = check.kind === 'signedIn' ? groupAgyModels(check.models) : [];
		const compacts = check.kind === 'signedIn' && (!check.version || versionAtLeast(check.version, AGY_COMPACT_SINCE));
		return this.models.map(({ variants: _variants, ...model }) => ({ ...model, ...(compacts ? { compacts: true } : {}) }) as vscode.breezell.AgentModel);
	}

	protected statusOf(check: AgyCheck) {
		const lang = languageKey(vscode.breezell?.language || vscode.env.language);
		const proxy = this.deps.proxy && !this.deps.proxy.isPassive ? this.deps.proxy : undefined;
		const networkRow = proxy?.statusRow(lang);
		const networkHint = check.kind !== 'signedIn' && proxy && this.lastNetworkIssue
			? proxy.describeIssue(this.lastNetworkIssue.issue, this.lastNetworkIssue.route, lang)
			: undefined;
		return agyStatusOf(check, this.texts(), this.limits, new Date(), networkRow || networkHint ? { ...(networkRow ? { networkRow } : {}), ...(networkHint ? { networkHint } : {}) } : undefined);
	}

	/** Its plan's limits, through its own `/usage`. */
	protected async fetchLimits(target: Target, check: AgyCheck): Promise<UsageLine[] | undefined> {
		const key = `${target.where}:${target.distro ?? ''}:${target.path}:${check.kind === 'signedIn' ? check.version ?? '' : ''}`;
		const emptyAt = this.noUsage.get(key);
		if (check.kind !== 'signedIn' || (emptyAt !== undefined && Date.now() - emptyAt < NO_USAGE_AGAIN_MS)) {
			return undefined;
		}
		const route = this.deps.proxy && !this.deps.proxy.isPassive ? await this.deps.proxy.resolveForTarget(target) : undefined;
		const limits = await fetchAgyUsage(withTargetEnv(target, route?.env), check.version);
		if (limits && !limits.length) {
			this.noUsage.set(key, Date.now());
		} else if (limits) {
			this.noUsage.delete(key);
		}
		return limits?.length ? limits : undefined;
	}

	protected texts() {
		return AGY_TEXTS[languageKey(vscode.breezell?.language || vscode.env.language)];
	}

	protected async runOn(rawTarget: Target, turn: Turn, reply: vscode.breezell.AgentReply, token: vscode.CancellationToken, pathFor: (path: string) => string, files: TurnFiles, controls: TurnControls, conversationId: string, skills?: SkillBridgeResult): Promise<TurnResult> {
		const proxy = this.deps.proxy && !this.deps.proxy.isPassive ? this.deps.proxy : undefined;
		// Route, config folder and hook script are independent: looked up together, not one after another.
		const [route, configDir, hook] = await Promise.all([
			proxy ? proxy.resolveForTarget(rawTarget) : Promise.resolve(undefined),
			Promise.resolve(this.configDirOf(rawTarget)),
			// Its own MCP calls asked about at each call (approvals.ts); without the hook they run as its permissions allow.
			this.hookOf(rawTarget).catch(error => { console.warn(`[Agent Bridge] Antigravity CLI's MCP approvals are not asked at each call: ${error?.message ?? error}`); return undefined; }),
		]);
		const target = withTargetEnv(rawTarget, route?.env);
		const notifyTurnNetworkFailure = async (errorText: string | undefined) => {
			if (!proxy || !errorText || token.isCancellationRequested) {
				return;
			}
			const kind = classifyAgyNetworkError(errorText);
			if (kind === 'region_restricted') {
				if (route?.mode === 'auto' && route.effective === 'direct') {
					proxy.markDirectBlocked();
				}
				proxy.notifyIssue('region_restricted', route, { force: true, onRecheck: () => { if (this.enabled()) { void this.check(true); } } });
				return;
			}
			if (kind === 'network_failed' || route?.issue) {
				proxy.invalidate();
				const fresh = await proxy.resolveForTarget(rawTarget, { forceRefresh: true });
				const issue: ProxyIssueKind = fresh.issue ?? (
					fresh.effective === 'system'
						? 'system_proxy_unreachable'
						: fresh.effective === 'custom'
							? 'custom_proxy_unreachable'
							: 'direct_unreachable'
				);
				proxy.notifyIssue(issue, fresh, { force: true, onRecheck: () => { if (this.enabled()) { void this.check(true); } } });
			}
		};
		const userReadable = agyReadablePaths(vscode.workspace.getConfiguration(SECTION).get<unknown>(AGY_READABLE_KEY), target.where === 'wsl' ? wslPathOf : undefined);
		const safeReadRoots = configDir ? agySafeReadRootsOf(configDir, target) : undefined;
		const approvedReads = this.approvedReadsOf(conversationId);
		const run: AgyRun = {
			folders: this.foldersOf(conversationId, target),
			model: agyModelId(this.models, turn.model, turn.effort),
			serve: answer => this.serve(answer, target),
			...(hook ? { hook } : {}),
			texts: this.texts(),
			readable: skills?.readableDirs.length ? [...new Set([...userReadable, ...skills.readableDirs])] : userReadable,
			...(safeReadRoots?.length ? { safeReadRoots } : {}),
			approvedReads,
			...(skills?.skillEntries.length ? { skillEntries: skills.skillEntries } : {}),
			...(configDir ? {
				transcriptOf: (conversation: string) => agyTranscriptPath(configDir, conversation),
				liveStepsOf: (conversation: string) => {
					const file = agyDatabasePath(configDir, conversation);
					return file ? agyLiveSteps(file) : undefined;
				},
			} : {}),
			ownMcpTold: {
				get: session => {
					const told = this.deps.memento?.get<boolean>(`${OWN_MCP_TOLD_PREFIX}${session}`);
					return typeof told === 'boolean' ? told : undefined;
				},
				set: (session, on) => { void this.deps.memento?.update(`${OWN_MCP_TOLD_PREFIX}${session}`, on); },
			},
			modelIdOf: agyModel => this.models.find(m => m.id === agyModel || Object.values(m.variants ?? {}).includes(agyModel))?.id,
		};
		if (!turn.once) {
			const key = `${target.where}\0${target.path}`;
			const useCustomAgents = !this.noCustomAgent.has(key);
			let result = await runAgyTurn(target, turn, asReply(reply), token, pathFor, { ...run, customAgents: useCustomAgents }, files, controls);
			if (useCustomAgents && !turn.session && !turn.compact && result.error && !result.session && !token.isCancellationRequested && /unknown agent|no custom agents/i.test(result.error)) {
				result = await runAgyTurn(target, turn, asReply(reply), token, pathFor, { ...run, customAgents: false }, files, controls);
				if (!result.error) {
					this.noCustomAgent.add(key);
				}
			}
			if (result.error) {
				await notifyTurnNetworkFailure(result.error);
			}
			// Its session's folder here, kept: it goes when the conversation is deleted (deleteConversations).
			const session = result.session ?? turn.session;
			const folder = folderKeyOf(conversationId);
			if (session && this.deps.memento?.get<string>(`${FOLDER_OF_PREFIX}${session}`) !== folder) {
				void this.deps.memento?.update(`${FOLDER_OF_PREFIX}${session}`, folder);
			}
			return result;
		}
		// A request of Breezell's own is no conversation of the user's: nothing of it stays in agy or here.
		let session: string | undefined;
		const told = asReply(reply);
		try {
			const telling = { ...told, session: (id: string) => { session = id; told.session(id); } };
			const answer = (answerAgent: boolean) => runAgyTurn(target, turn, telling, token, pathFor, { ...run, answerAgent, customAgents: false }, files, controls);
			// Answered by an agent of its own. An older agy has none: it ends before it begins, with no request to its
			// model; it is asked as any other then, and from then on when that went well.
			const key = `${target.where}\0${target.path}`;
			const light = turn.once.textOnly === true && !this.noCustomAgent.has(key);
			let result = await answer(light);
			if (light && result.error && !session && !result.session && !token.isCancellationRequested) {
				result = await answer(false);
				if (!result.error) {
					this.noCustomAgent.add(key);
				}
			}
			session = result.session ?? session;
			return result;
		} finally {
			if (session) {
				const finishedSession = session;
				void this.deps.memento?.update(`${OWN_MCP_TOLD_PREFIX}${finishedSession}`, undefined);
				const deleted = configDir
					? await deleteAgyConversations(configDir, [finishedSession]).catch(error => { console.warn(`[Agent Bridge] an Antigravity CLI conversation was not deleted: ${error?.message ?? error}`); return [finishedSession]; })
					: [finishedSession];
				for (const id of new Set([finishedSession, ...deleted])) {
					await forgetAgyConversation(target, this.located?.version, id);
				}
			}
			await fs.promises.rm(path.dirname(run.folders.tools.local), { recursive: true, force: true }).catch(() => undefined);
		}
	}

	/** A conversation's transcript, in agy's own folder (agy writes it as its steps are done). */
	protected async recordOf(target: Target): Promise<((session: string) => string | undefined) | undefined> {
		const configDir = await this.configDirOf(target);
		return configDir ? session => agyTranscriptPath(configDir, session) : undefined;
	}

	/** A conversation's own folders for agy: the same each turn, so what its session was given stays where it was. */
	private foldersOf(conversationId: string, target: Target): AgyFolders {
		const base = path.join(this.storageRoot(), 'antigravity', 'conversations', folderKeyOf(conversationId));
		const agentPath = (local: string) => target.where === 'wsl' ? wslPathOf(local) : local;
		const tools = path.join(base, 'tools');
		const attachments = path.join(base, 'attachments');
		return { tools: { local: tools, agent: agentPath(tools) }, attachments: { local: attachments, agent: agentPath(attachments) } };
	}

	private approvedReadsOf(conversationId: string): Set<string> {
		let set = this.approvedReadsByConversation.get(conversationId);
		if (!set) {
			set = new Set<string>();
			this.approvedReadsByConversation.set(conversationId, set);
			if (this.approvedReadsByConversation.size > 200) {
				this.approvedReadsByConversation.delete(this.approvedReadsByConversation.keys().next().value!);
			}
		}
		return set;
	}

	/**
	 * This turn's MCP server for agy: its address on this computer; for an agy in WSL (whose loopback is not this
	 * computer's), the relay, which Breezell's own program runs as Node on this side and agy starts through WSL.
	 */
	private async serve(answer: McpAnswer, target: Target): Promise<Awaited<ReturnType<AgyRun['serve']>>> {
		const endpoint = await this.mcp.open(answer);
		const address = { url: endpoint.url, token: endpoint.token };
		if (target.where !== 'wsl') {
			return { entry: { serverUrl: endpoint.url, headers: { Authorization: `Bearer ${endpoint.token}` } }, endpoint: address, dispose: () => endpoint.dispose() };
		}
		try {
			const relay = await this.scriptFile('mcp-relay.js', MCP_RELAY_SCRIPT);
			return {
				entry: {
					command: wslPathOf(this.deps.execPath ?? process.execPath),
					args: [relay],
					// Windows' side gets only the variables WSLENV names.
					env: { ELECTRON_RUN_AS_NODE: '1', BREEZELL_MCP_URL: endpoint.url, BREEZELL_MCP_TOKEN: endpoint.token, WSLENV: 'ELECTRON_RUN_AS_NODE:BREEZELL_MCP_URL:BREEZELL_MCP_TOKEN' },
				},
				endpoint: address,
				dispose: () => endpoint.dispose(),
			};
		} catch (error) {
			endpoint.dispose();
			throw error;
		}
	}

	/**
	 * agy's hook for its own MCP calls (approvals.ts): Breezell's own program run as Node with the hook script, as agy's
	 * shell starts it (cmd for an agy on Windows; sh elsewhere, an agy in WSL starting Breezell's Windows program). The
	 * script and the address file are read by Breezell's program, so they are named as this computer names them.
	 */
	private async hookOf(target: Target): Promise<NonNullable<AgyRun['hook']>> {
		const exec = this.deps.execPath ?? process.execPath;
		const script = await this.scriptFile('agy-hook.cjs', AGY_HOOK_SCRIPT);
		const wsl = target.where === 'wsl';
		const shell = !wsl && this.deps.platform === 'win32' ? 'cmd' : 'sh';
		return { command: address => agyHookCommand({ shell, exec: wsl ? wslPathOf(exec) : exec, script, address, wsl }) };
	}

	/** A script of the plugin's in its folder (written again when this version's differs, looked at once a run): the relay, the hook. */
	private scriptFile(name: string, content: string): Promise<string> {
		const known = this.scripts.get(name);
		if (known) {
			return known;
		}
		const file = path.join(this.storageRoot(), 'antigravity', name);
		const written = (async () => {
			const now = await fs.promises.readFile(file, 'utf8').catch(() => undefined);
			if (now !== content) {
				await fs.promises.mkdir(path.dirname(file), { recursive: true });
				await fs.promises.writeFile(file, content, 'utf8');
			}
			return file;
		})();
		this.scripts.set(name, written);
		// One that failed is tried again next time.
		written.catch(() => this.scripts.delete(name));
		return written;
	}

	dispose(): void {
		super.dispose();
		this.mcp.close();
	}
}

/** The name of a Breezell conversation's own folder here: the same each turn, nothing of its id in it. */
function folderKeyOf(conversationId: string): string {
	return createHash('sha1').update(conversationId).digest('hex').slice(0, 16);
}

/**
 * agy's own runtime helper folders (transcripts/brain, lazy MCP tool schemas, bundled skills) allowed to be read
 * without prompting in PreToolUse — explicitly excluding top-level `settings.json` / `mcp_config.json`.
 */
function agySafeReadRootsOf(configDir: string, target: Target): string[] {
	const wslMatch = target.where === 'wsl' ? /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.+)$/i.exec(configDir) : null;
	const base = wslMatch ? wslMatch[1].replace(/\\/g, '/') : configDir;
	const joiner = target.where === 'wsl' || base.startsWith('/') ? path.posix.join : path.join;
	return ['brain', 'mcp', 'builtin', 'skills'].map(sub => joiner(base, sub));
}
