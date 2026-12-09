/*
 * Agent Bridge: the user's own command-line agents in Breezell's chat, each on a tile of its own on Box › Models ›
 * Sign in (agents/index.ts lists them). What every tile does is core/bridge.ts; what is each agent's own is its
 * folder in agents/. While a tile's switch is off, nothing of it runs.
 */
import * as vscode from 'vscode';
import * as os from 'node:os';
import { sharedChecksIn, type BridgeDeps } from './core/bridge';
import { CausalDashboardHub, ENTANGLEMENT_REFRESH_COMMAND, ENTANGLEMENT_SELECT_COMMAND, ENTANGLEMENT_TOGGLE_COMMAND } from './core/causalDashboard';
import { createRunner } from './core/cli';
import { KEEP_ALIVE_COMMAND, pickKeepAlive } from './core/keepAlivePicker';
import {
	AGY_PROXY_CONFIGURE_COMMAND,
	AGY_PROXY_MODE_KEY,
	AGY_PROXY_URL_KEY,
	NetworkProxyManager,
	SocksToHttpBridge,
	buildNoProxyValue,
	buildProxyEnv,
	classifyAgyNetworkError,
	normalizeProxyUrl,
	parseGnomeProxy,
	parseMacScutilProxy,
	parseProxyMode,
	parseWindowsRegProxy,
	redactProxyUrl,
} from './core/networkProxy';
import { USAGE_REFRESH_COMMAND, USAGE_TOGGLE_PANEL_COMMAND, UsageStatusBar } from './core/usageStatusBar';
import { AGENTS } from './agents';
import type { ClaudeCodeBridge } from './agents/claudeCode/bridge';

// What the tests (and other parts) know from here.
export { FOCUS_RECHECK_MS, POST_TURN_LIMITS_REFRESH_MS, SECTION, type BridgeDeps, type BridgeTexts } from './core/bridge';
export { folderName, localPathOf, wslWindowOf } from './core/paths';
export { SameMachineHosts, folderFor, remoteWorkspaceOf, uriOfPath } from './core/workspace';
export { clearSkillBridgeCache, prepareSkillBridge, SHARED_SKILLS_KEY } from './core/skills';
export { ENABLED_KEY, ENABLED_SETTING, TILE, RECHECK_COMMAND, SYNC_COMMAND, DELETE_SESSIONS_KEY, OWN_MCP_SERVERS_KEY, SUBAGENTS_FOLLOW_KEY, AUTO_SYNC_MS, ClaudeCodeBridge } from './agents/claudeCode/bridge';
export { AGY_TILE, AGY_ENABLED_KEY, AGY_RECHECK_COMMAND, AGY_DELETE_KEY, AntigravityBridge } from './agents/antigravity/bridge';
export { CheckCache } from './core/checks';
export {
	CausalDashboardHub,
	ENTANGLEMENT_SPACE_ID,
	ENTANGLEMENT_BAR_SURFACE_ID,
	ENTANGLEMENT_GRAPH_SURFACE_ID,
	ENTANGLEMENT_REFRESH_COMMAND,
	ENTANGLEMENT_SELECT_COMMAND,
	ENTANGLEMENT_TOGGLE_COMMAND,
	buildEntanglementSpaceState,
	buildDashboardPayload,
} from './core/causalDashboard';
export { AGENT_BRIDGE_ENTANGLEMENT_MODE_ID, AGENT_BRIDGE_ENTANGLEMENT_MODE_MARKER, isAgentBridgeEntanglementMode } from './core/turn';
export { KeptProcesses, KEEP_ALIVE_SETTING } from './core/keepAlive';
export { KEEP_ALIVE_COMMAND, minutesOf } from './core/keepAlivePicker';
export {
	ConversationTaskTracker,
	TASK_CONTINUITY_KEY,
	classifyMidTaskMessage,
	isAbortOrHardPivotText,
	isAdditiveConstraintText,
	isAsideCheckText,
} from './core/taskContinuity';
export {
	AGY_PROXY_CONFIGURE_COMMAND,
	AGY_PROXY_MODE_KEY,
	AGY_PROXY_URL_KEY,
	NetworkProxyManager,
	SocksToHttpBridge,
	buildNoProxyValue,
	buildProxyEnv,
	classifyAgyNetworkError,
	normalizeProxyUrl,
	parseGnomeProxy,
	parseMacScutilProxy,
	parseProxyMode,
	parseWindowsRegProxy,
	redactProxyUrl,
};
export {
	UsageStatusBar,
	USAGE_BAR_SURFACE_ID,
	USAGE_DISPLAY_SETTING,
	USAGE_REFRESH_COMMAND,
	USAGE_TOGGLE_PANEL_COMMAND,
	buildUsageStatusView,
	buildUsageSurfacePayload,
	parseAgentBridgeModelChoice,
	primaryLimitsForTile,
	shortWindowTag,
} from './core/usageStatusBar';

/** Starts every agent's tile; hands back Claude Code's bridge (the first). */
export function activate(context: vscode.ExtensionContext, deps?: Partial<BridgeDeps>): ClaudeCodeBridge {
	const home = deps?.home ?? os.homedir();
	const storageDir = deps?.storageDir ?? context.globalStorageUri?.fsPath;
	const dashboard = deps?.dashboard ?? new CausalDashboardHub({ storageDir });
	if (!deps?.dashboard) {
		context.subscriptions.push(dashboard);
	}
	const usageBar = deps?.usageBar ?? new UsageStatusBar({ now: deps?.now });
	if (!deps?.usageBar) {
		context.subscriptions.push(usageBar);
	}
	const proxy = deps?.proxy ?? new NetworkProxyManager({
		platform: deps?.platform ?? process.platform,
		env: deps?.env ?? process.env,
		now: deps?.now,
		// Hermetic test harnesses inject fake `run` / `start`: keep proxy passive unless tests pass `deps.proxy` explicitly.
		passive: Boolean(deps?.run || deps?.start),
	});
	if (!deps?.proxy) {
		context.subscriptions.push(proxy);
	}
	const full: BridgeDeps = {
		run: deps?.run ?? createRunner(home),
		env: deps?.env ?? process.env,
		platform: deps?.platform ?? process.platform,
		home,
		isFile: deps?.isFile,
		listDir: deps?.listDir,
		now: deps?.now,
		start: deps?.start,
		storageDir,
		memento: deps?.memento ?? context.globalState,
		workspaceMemento: deps?.workspaceMemento ?? context.workspaceState,
		execPath: deps?.execPath ?? process.execPath,
		shared: deps?.shared ?? (storageDir ? sharedChecksIn(storageDir) : undefined),
		dashboard,
		usageBar,
		proxy,
	};
	const bridges = AGENTS.map(agent => {
		const bridge = agent.create(full);
		context.subscriptions.push(bridge);
		return { agent, bridge };
	});
	for (const { agent, bridge } of bridges) {
		for (const [command, run] of Object.entries(agent.commands)) {
			context.subscriptions.push(vscode.commands.registerCommand(command, () => run(bridge)));
		}
	}
	const refreshAllUsage = async () => {
		await Promise.all(bridges.map(({ bridge }) => bridge.refreshUsageNow()));
	};
	dashboard.setOnRefreshUsage(refreshAllUsage);
	usageBar.bind({
		isEntangledConversation: id => dashboard.isEntangledConversation(id),
		onRefreshRequest: refreshAllUsage,
		onDidChange: (entries, selectedModel) => dashboard.setUsageEntries(entries, selectedModel),
	});
	// Every tile's "Keep running between messages": one setting for all of them.
	context.subscriptions.push(vscode.commands.registerCommand(KEEP_ALIVE_COMMAND, () => pickKeepAlive()));
	context.subscriptions.push(vscode.commands.registerCommand(ENTANGLEMENT_REFRESH_COMMAND, () => dashboard.refresh()));
	context.subscriptions.push(vscode.commands.registerCommand(ENTANGLEMENT_SELECT_COMMAND, (arg?: string | { readonly item?: string }) => dashboard.select(arg)));
	context.subscriptions.push(vscode.commands.registerCommand(ENTANGLEMENT_TOGGLE_COMMAND, (arg?: string | { readonly conversationId?: string }) => {
		const res = dashboard.toggleEntanglement(arg);
		usageBar.refreshSurfaces();
		return res;
	}));
	context.subscriptions.push(vscode.commands.registerCommand(USAGE_REFRESH_COMMAND, refreshAllUsage));
	context.subscriptions.push(vscode.commands.registerCommand(USAGE_TOGGLE_PANEL_COMMAND, (arg?: string | { readonly conversationId?: string }) => usageBar.togglePanel(arg)));
	dashboard.setUsageEntries(usageBar.entriesSnapshot(), usageBar.selectedModelSnapshot());
	dashboard.refresh();
	return bridges[0].bridge as ClaudeCodeBridge;
}

export function deactivate(): void {
	// The bridges go with the extension's subscriptions; Breezell forgets the tiles' status with the extension host.
}
