/*
 * Antigravity CLI's own MCP servers, asked about in Breezell as Breezell's own MCP tools are. agy in its stream mode
 * cannot ask the user: a call its permissions would ask about is refused, and agy then ends its turn with no reply
 * (agy 1.5.25: "soft-denying tool confirmation", the result's `denied_actions`). So each program is given a PreToolUse
 * hook (agy's hooks.json, in the conversation's own folder beside its MCP config) for its MCP calls: a small script, run
 * by Breezell's own program as Node, that asks the turn under way through the program's MCP endpoint. Breezell's
 * approval decides at the call, as the user's auto-approve for MCP tools is at that moment: `auto_approve` (the one
 * decision agy runs such a call on), or `deny` with a reason its model goes on with. Calls of Breezell's own server are
 * asked about by that server (core/tools.ts): `allow`, as its permissions already allow them.
 *
 * agy loads the folder's hooks.json (and its MCP config) only when it trusts the project or that folder. Where it does
 * not, a refused call still ends the turn: that end is told by `denied_actions`, and the user is asked in Breezell's
 * question card whether to let the call through (turn.ts runAgyTurn).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { agyCallOf } from './views';

/** The JSON-RPC method the hook asks the program's MCP endpoint with: its params are what agy gave the hook. */
export const AGY_HOOK_METHOD = 'breezell/agyHook';
/** agy's hooks file in a customization folder (`.agents/`), and the file the hook reads the program's address from. */
export const AGY_HOOKS_FILE = 'hooks.json';
export const AGY_HOOK_ADDRESS_FILE = 'breezell-hook.json';
/** The hook's name in hooks.json for MCP call approvals. */
export const AGY_HOOK_NAME = 'breezell-mcp-approval';
/** The hook's name in hooks.json for real-time read_file approvals and disabled-tool redirects. */
export const AGY_TOOL_GUARD_HOOK_NAME = 'breezell-tool-guard';
/** The hook's name in hooks.json for Entanglement Stop-guard checks. */
export const AGY_STOP_HOOK_NAME = 'breezell-entanglement-stop';
/**
 * The calls the hook runs for: agy's MCP calls (`call_mcp_tool`, a server's tool not loaded at the start; `mcp_<server>_<tool>`,
 * one loaded), but not those of Breezell's own server (`mcp_breezell_…`), so that Breezell's frequent calls start no
 * program. agy's matcher is a Go regular expression, which has no look-ahead: "not breezell_", a letter at a time.
 */
export const AGY_HOOK_MATCHER = 'call_mcp_tool|mcp_([^b]|b[^r]|br[^e]|bre[^e]|bree[^z]|breez[^e]|breeze[^l]|breezel[^l]|breezell[^_]).*';
/** agy's built-in file read tools gated in-flight by Breezell instead of crashing the turn on headless soft-denial. */
export const AGY_READ_TOOLS: readonly string[] = ['read_file', 'view_file'];
/** agy's built-in tools replaced by Breezell's own tools: intercepted before permissions.deny to give crisp redirect errors. */
export const AGY_REDIRECTED_TOOLS: readonly string[] = [
	'write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit',
	'run_command', 'send_command_input', 'run_workflow', 'ask_question',
];
/** agy's built-in checklist tool blocked during Entanglement mode so resumed sessions use `update_causal_trace`. */
export const AGY_ENTANGLEMENT_BLOCKED_TOOL = 'update_steps';
/** Matcher for `breezell-tool-guard`: disjoint from `AGY_HOOK_MATCHER` and never matches `mcp_breezell_*`. */
export function agyToolGuardMatcher(options?: { readonly entanglement?: boolean }): string {
	return [...AGY_READ_TOOLS, ...AGY_REDIRECTED_TOOLS, ...(options?.entanglement ? [AGY_ENTANGLEMENT_BLOCKED_TOOL] : [])].join('|');
}
/** How long agy waits for the hook, in seconds: an approval waits for the user. A hook timed out lets agy refuse the call. */
export const AGY_HOOK_TIMEOUT_S = 86_400;
/** How long agy waits for the Entanglement Stop guard, in seconds (in-memory check; returns in milliseconds). */
export const AGY_STOP_HOOK_TIMEOUT_S = 15;

/** What the hook answers agy (its PreToolUse contract). */
export type AgyHookDecision = { readonly decision: 'allow' | 'auto_approve' | 'deny'; readonly reason?: string };
/** What the hook answers agy on Stop (empty object allows stopping; `continue` injects `reason` as a system message). */
export type AgyStopHookDecision = { readonly decision?: 'continue'; readonly reason?: string };
export type AgyHookAnswer = AgyHookDecision | AgyStopHookDecision;

/** agy's hooks.json for a program: its MCP calls, in-flight read_file/tool-redirect guard, plus Stop guard (Entanglement & Task Continuity) when enabled. */
export function agyHooksOf(command: string, options?: { readonly stop?: boolean; readonly entanglement?: boolean }): Record<string, unknown> {
	const entanglement = options?.entanglement ?? options?.stop;
	return {
		[AGY_HOOK_NAME]: { PreToolUse: [{ matcher: AGY_HOOK_MATCHER, hooks: [{ type: 'command', command, timeout: AGY_HOOK_TIMEOUT_S }] }] },
		[AGY_TOOL_GUARD_HOOK_NAME]: { PreToolUse: [{ matcher: agyToolGuardMatcher({ entanglement }), hooks: [{ type: 'command', command, timeout: AGY_HOOK_TIMEOUT_S }] }] },
		...(options?.stop ? { [AGY_STOP_HOOK_NAME]: { Stop: [{ type: 'command', command, timeout: AGY_STOP_HOOK_TIMEOUT_S }] } } : {}),
	};
}

/**
 * The command agy's shell runs for the hook: Breezell's own program (`exec`, as that shell names it) as Node, with the
 * hook script and the file of the program's address (both as Breezell's program reads them). `cmd`: agy on Windows
 * (`cmd /c`); `sh` otherwise, `wsl` for an agy in WSL starting Breezell's Windows program (WSLENV passes the variable on).
 */
export function agyHookCommand(o: { readonly shell: 'sh' | 'cmd'; readonly exec: string; readonly script: string; readonly address: string; readonly wsl?: boolean }): string {
	if (o.shell === 'cmd') {
		return `set "ELECTRON_RUN_AS_NODE=1" && ${[o.exec, o.script, o.address].map(a => `"${a}"`).join(' ')}`;
	}
	const quoted = (a: string) => `'${a.replace(/'/g, `'\\''`)}'`;
	return `${o.wsl ? 'WSLENV=ELECTRON_RUN_AS_NODE ' : ''}ELECTRON_RUN_AS_NODE=1 ${[o.exec, o.script, o.address].map(quoted).join(' ')}`;
}

/**
 * Writes a program's hook into its customization folder (`agents`): the address it asks and its hooks.json. Without one
 * (`hook` none), what an earlier program left there goes, so that no hook asks an address that is gone. Whether it is there.
 */
export async function writeAgyHook(agents: string, hook: { readonly endpoint: { readonly url: string; readonly token: string }; readonly command: (address: string) => string; readonly stop?: boolean; readonly entanglement?: boolean } | undefined): Promise<boolean> {
	const hooks = path.join(agents, AGY_HOOKS_FILE);
	const address = path.join(agents, AGY_HOOK_ADDRESS_FILE);
	if (!hook) {
		await Promise.all([hooks, address].map(file => fs.promises.rm(file, { force: true })));
		return false;
	}
	await fs.promises.writeFile(address, JSON.stringify({ url: hook.endpoint.url, token: hook.endpoint.token }), { encoding: 'utf8', mode: 0o600 });
	await fs.promises.writeFile(hooks, JSON.stringify(agyHooksOf(hook.command(address), { stop: hook.stop, entanglement: hook.entanglement }), null, 1), 'utf8');
	return true;
}

/** Parameters agy adds to its MCP calls for itself (a summary of the call…): not the tool's. */
const AGY_CALL_EXTRAS: ReadonlySet<string> = new Set(['toolSummary', 'toolAction', 'explanation', 'waitForPreviousTools']);

/** One of agy's MCP calls as its hook is told it: its row's id (`<conversation>:<step>`, as its stream names it), and whose. */
export type AgyMcpCall = {
	readonly id?: string;
	readonly conversation?: string;
	readonly name: string;
	readonly input: Record<string, unknown>;
	/** One of agy's own servers' (not Breezell's): its server and tool. */
	readonly own?: { readonly server: string; readonly tool: string };
};

/** What agy gave the hook, as an MCP call; none for anything else. */
export function agyMcpCallOf(params: Record<string, unknown> | undefined): AgyMcpCall | undefined {
	const call = params?.toolCall && typeof params.toolCall === 'object' ? params.toolCall as { name?: unknown; args?: unknown } : undefined;
	if (typeof call?.name !== 'string' || !(call.name === 'call_mcp_tool' || call.name.startsWith('mcp_'))) {
		return undefined;
	}
	const args = call.args && typeof call.args === 'object' ? call.args as Record<string, unknown> : {};
	const { name, input, mcp } = agyCallOf(call.name, args);
	const conversation = typeof params?.conversationId === 'string' && params.conversationId ? params.conversationId : undefined;
	const step = typeof params?.stepIdx === 'number' ? params.stepIdx : undefined;
	return {
		...(conversation && step !== undefined ? { id: `${conversation}:${step}` } : {}),
		...(conversation ? { conversation } : {}),
		name,
		input: Object.fromEntries(Object.entries(input ?? {}).filter(([key]) => !AGY_CALL_EXTRAS.has(key))),
		...(mcp ? { own: mcp } : {}),
	};
}

/** One of agy's built-in `read_file` / `view_file` calls as its PreToolUse hook receives it. */
export type AgyReadCall = {
	readonly id?: string;
	readonly conversation?: string;
	readonly name: string;
	readonly path?: string;
	readonly input: Record<string, unknown>;
};

const READ_PATH_KEYS = ['path', 'absolutepath', 'file', 'filepath', 'targetfile'];

/** Extracts an `AgyReadCall` when the PreToolUse payload is `read_file` or `view_file`; `undefined` otherwise. */
export function agyReadCallOf(params: Record<string, unknown> | undefined): AgyReadCall | undefined {
	const call = params?.toolCall && typeof params.toolCall === 'object' ? params.toolCall as { name?: unknown; args?: unknown } : undefined;
	if (typeof call?.name !== 'string' || !AGY_READ_TOOLS.includes(call.name)) {
		return undefined;
	}
	const args = call.args && typeof call.args === 'object' ? call.args as Record<string, unknown> : {};
	const input = Object.fromEntries(Object.entries(args).filter(([key]) => !AGY_CALL_EXTRAS.has(key)));
	let targetPath: string | undefined;
	for (const wanted of READ_PATH_KEYS) {
		const hitKey = Object.keys(input).find(k => k.toLowerCase() === wanted);
		if (hitKey && typeof input[hitKey] === 'string' && input[hitKey].trim()) {
			targetPath = input[hitKey].trim();
			break;
		}
	}
	const conversation = typeof params?.conversationId === 'string' && params.conversationId ? params.conversationId : undefined;
	const step = typeof params?.stepIdx === 'number' ? params.stepIdx : undefined;
	return {
		...(conversation && step !== undefined ? { id: `${conversation}:${step}` } : {}),
		...(conversation ? { conversation } : {}),
		name: call.name,
		...(targetPath ? { path: targetPath } : {}),
		input,
	};
}

/**
 * Returns a crisp redirection reason when a resumed/fallback agy session calls a disabled built-in tool
 * (so the model immediately switches to the corresponding Breezell MCP tool instead of seeing a generic deny rule).
 */
export function agyRedirectReasonOf(
	params: Record<string, unknown> | undefined,
	options: { readonly mode?: string; readonly entanglement?: boolean; readonly teammate?: boolean },
): string | undefined {
	const call = params?.toolCall && typeof params.toolCall === 'object' ? params.toolCall as { name?: unknown } : undefined;
	const name = typeof call?.name === 'string' ? call.name : '';
	if (!name) {
		return undefined;
	}
	const readOnlyMode = options.mode === 'plan' || options.mode === 'analyze' || options.mode === 'chat';
	if (name === 'run_command' || name === 'send_command_input') {
		return readOnlyMode
			? `Running shell commands is disabled in ${options.mode} mode. Read and answer without running commands.`
			: `Built-in ${name} is disabled in Breezell. Call mcp_breezell_run_terminal_cmd (and mcp_breezell_await for background tasks) instead.`;
	}
	if (name === 'write_file' || name === 'write_to_file') {
		return readOnlyMode
			? `Creating or writing files is disabled in ${options.mode} mode.`
			: `Built-in ${name} is disabled in Breezell. Call mcp_breezell_write_to_file (for a new file) or mcp_breezell_edit_file (for an existing file) instead.`;
	}
	if (name === 'edit_file' || name === 'replace_file_content' || name === 'multi_replace_file_content' || name === 'sed_file' || name === 'notebook_edit') {
		return readOnlyMode
			? `Editing files is disabled in ${options.mode} mode.`
			: `Built-in ${name} is disabled in Breezell. Call mcp_breezell_edit_file (supports single replacement or batched edits[]) instead.`;
	}
	if (name === 'ask_question') {
		return options.teammate
			? 'Teammates cannot ask the user directly. Complete your work and report to the lead.'
			: 'Built-in ask_question cannot display UI in Breezell. Call mcp_breezell_ask_question instead.';
	}
	if (name === 'run_workflow') {
		return 'Built-in run_workflow is unavailable in Breezell headless mode. Use Breezell\'s run_script via call_mcp_tool (ServerName "breezell", ToolName "run_script") or invoke_subagent for parallel delegated tasks.';
	}
	if (name === AGY_ENTANGLEMENT_BLOCKED_TOOL && options.entanglement) {
		return 'Entanglement mode is active: do not call update_steps. Record investigation progress via mcp_breezell_update_causal_trace in parallel with your tools.';
	}
	return undefined;
}

/**
 * A call agy refused for want of an approval it could not ask for: its kind of permission (`mcp`, `read_file`…) and its
 * target. `grantable`: refused only because nobody could be asked (agy's "user denied permission" in its stream mode,
 * where no user answers), so a program allowed it would run it; not a rule's refusal (a deny rule of the run's or the
 * user's, agy's own protection of its files), which no allow gets past.
 */
export function agyRefusalOf(message: string | undefined): { readonly kind: string; readonly target: string; readonly grantable: boolean } | undefined {
	if (!message) {
		return undefined;
	}
	const m = /permission check failed for (\w+) "([^"]+)"/.exec(message) ?? /user denied permission for (\w+)\((.+?)\)(?=[\s.,;]|$)/.exec(message);
	if (!m) {
		return undefined;
	}
	return { kind: m[1], target: m[2], grantable: !/deny rule|protection boundary|hardcoded/i.test(message) };
}

/** The kinds of agy's permissions a user may let through in Breezell (runAgyTurn): its own MCP servers' calls and reading files. */
export const AGY_GRANTABLE_KINDS: ReadonlySet<string> = new Set(['mcp', 'read_file']);

/** What agy's model is told when the user let refused calls through in Breezell: it goes on in a program allowed them. */
export function agyGrantedText(targets: readonly string[], reads: readonly string[] = []): string {
	const allowed = [...targets.map(target => `mcp(${target})`), ...reads.map(file => `read_file(${file})`)];
	return `The user allowed ${allowed.join(', ')} in Breezell. Call it again and go on with the task from where you stopped. Do not start over, and do not repeat steps that are already done.`;
}

/**
 * The hook (written to the plugin's folder, run with Breezell's own program as Node: ELECTRON_RUN_AS_NODE): what agy
 * gives it on stdin goes to the program's MCP endpoint (its address in the file named first), and the decision that
 * comes back is printed for agy. node:http, not fetch: an approval may wait longer than fetch waits for an answer.
 * Breezell not reachable, or not answering, is a refusal.
 */
export const AGY_HOOK_SCRIPT = `'use strict';
// Breezell Agent Bridge: handles Antigravity CLI PreToolUse (MCP approval) and Stop (Entanglement guard) hooks; written by the plugin; safe to delete.
const fs = require('fs');
const http = require('http');
const say = answer => process.stdout.write(JSON.stringify(answer));
const refuse = reason => say({ decision: 'deny', reason });
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => { input += data; });
process.stdin.on('end', () => {
	let address;
	let call;
	try {
		call = JSON.parse(input);
		address = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
	} catch (error) {
		if (call && call.hookEventName === 'Stop') { say({}); } else { refuse('Breezell could not be asked about this call.'); }
		return;
	}
	const isStop = Boolean(call && call.hookEventName === 'Stop');
	const fail = reason => isStop ? say({}) : refuse(reason);
	const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: '${AGY_HOOK_METHOD}', params: call });
	const request = http.request(address.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + address.token, 'content-length': Buffer.byteLength(body) } }, response => {
		let text = '';
		response.setEncoding('utf8');
		response.on('data', data => { text += data; });
		response.on('end', () => {
			let answer;
			try { answer = JSON.parse(text).result; } catch (error) { }
			if (isStop) {
				say(answer && typeof answer === 'object' ? answer : {});
			} else if (answer && typeof answer.decision === 'string') {
				say(answer);
			} else {
				refuse('Breezell did not answer about this call (' + response.statusCode + ').');
			}
		});
	});
	request.on('error', error => fail('Breezell is not reachable: ' + String(error && error.message || error)));
	request.end(body);
});
`;
