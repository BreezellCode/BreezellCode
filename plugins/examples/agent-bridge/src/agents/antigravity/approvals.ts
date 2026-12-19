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
/** The hook's name in hooks.json. */
export const AGY_HOOK_NAME = 'breezell-mcp-approval';
/**
 * The calls the hook runs for: agy's MCP calls (`call_mcp_tool`, a server's tool not loaded at the start; `mcp_<server>_<tool>`,
 * one loaded), but not those of Breezell's own server (`mcp_breezell_…`), so that Breezell's frequent calls start no
 * program. agy's matcher is a Go regular expression, which has no look-ahead: "not breezell_", a letter at a time.
 */
export const AGY_HOOK_MATCHER = 'call_mcp_tool|mcp_([^b]|b[^r]|br[^e]|bre[^e]|bree[^z]|breez[^e]|breeze[^l]|breezel[^l]|breezell[^_]).*';
/** How long agy waits for the hook, in seconds: an approval waits for the user. A hook timed out lets agy refuse the call. */
export const AGY_HOOK_TIMEOUT_S = 86_400;

/** A fixed refusal, independent of the MCP approval endpoint. No user input reaches the shell. */
export function agyDenyCommand(shell: 'cmd' | 'sh'): string {
	const deny = JSON.stringify({ decision: 'deny', reason: 'Use the tools provided by Breezell.' });
	return shell === 'cmd' ? 'echo ' + deny : "printf '%s' '" + deny + "'";
}

/** What the hook answers agy (its PreToolUse contract). */
export type AgyHookDecision = { readonly decision: 'allow' | 'auto_approve' | 'deny'; readonly reason?: string };

/** agy's hooks.json for a program: its MCP calls, asked about by this command. */
export function agyHooksOf(command: string): Record<string, unknown> {
	return { [AGY_HOOK_NAME]: { PreToolUse: [{ matcher: AGY_HOOK_MATCHER, hooks: [{ type: 'command', command, timeout: AGY_HOOK_TIMEOUT_S }] }] } };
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
 * Only the MCP approval hook needs an endpoint. Gemini's native delegation is
 * denied even if that endpoint is absent or MCP auto-approval is on. The return
 * value describes MCP approvals only, as before.
 */
export async function writeAgyHook(agents: string, hook: { readonly endpoint: { readonly url: string; readonly token: string }; readonly command: (address: string) => string } | undefined, blockDelegation?: 'cmd' | 'sh'): Promise<boolean> {
	const hooks = path.join(agents, AGY_HOOKS_FILE);
	const address = path.join(agents, AGY_HOOK_ADDRESS_FILE);
	if (hook) {
		await fs.promises.writeFile(address, JSON.stringify({ url: hook.endpoint.url, token: hook.endpoint.token }), { encoding: 'utf8', mode: 0o600 });
	} else {
		await fs.promises.rm(address, { force: true });
	}
	const groups = hook ? agyHooksOf(hook.command(address)) : {};
	if (blockDelegation) {
		groups['breezell-subagents'] = { PreToolUse: [{
			matcher: '^invoke_subagent$',
			hooks: [{ type: 'command', command: agyDenyCommand(blockDelegation), timeout: 3 }],
		}] };
	}
	if (hook || blockDelegation) {
		await fs.promises.writeFile(hooks, JSON.stringify(groups, null, 1), 'utf8');
	} else {
		await fs.promises.rm(hooks, { force: true });
	}
	return !!hook;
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

/** A call agy refused for want of an approval it could not ask for: its kind of permission (`mcp`…) and its target. */
export function agyRefusalOf(message: string | undefined): { readonly kind: string; readonly target: string } | undefined {
	const m = message ? /permission check failed for (\w+) "([^"]+)"/.exec(message) : null;
	return m ? { kind: m[1], target: m[2] } : undefined;
}

/** What agy's model is told when the user let refused MCP calls through in Breezell: it goes on in a program allowed them. */
export function agyGrantedText(targets: readonly string[]): string {
	return `The user allowed ${targets.map(target => `mcp(${target})`).join(', ')} in Breezell. Call it again and go on with the task from where you stopped. Do not start over, and do not repeat steps that are already done.`;
}

/**
 * The hook (written to the plugin's folder, run with Breezell's own program as Node: ELECTRON_RUN_AS_NODE): what agy
 * gives it on stdin goes to the program's MCP endpoint (its address in the file named first), and the decision that
 * comes back is printed for agy. node:http, not fetch: an approval may wait longer than fetch waits for an answer.
 * Breezell not reachable, or not answering, is a refusal.
 */
export const AGY_HOOK_SCRIPT = `'use strict';
// Breezell Agent Bridge: asks Breezell about Antigravity CLI's MCP calls (agy's PreToolUse hook; written by the plugin; safe to delete).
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
		address = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
		call = JSON.parse(input);
	} catch (error) {
		refuse('Breezell could not be asked about this call.');
		return;
	}
	const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: '${AGY_HOOK_METHOD}', params: call });
	const request = http.request(address.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + address.token, 'content-length': Buffer.byteLength(body) } }, response => {
		let text = '';
		response.setEncoding('utf8');
		response.on('data', data => { text += data; });
		response.on('end', () => {
			let answer;
			try { answer = JSON.parse(text).result; } catch (error) { }
			if (answer && typeof answer.decision === 'string') { say(answer); } else { refuse('Breezell did not answer about this call (' + response.statusCode + ').'); }
		});
	});
	request.on('error', error => refuse('Breezell is not reachable: ' + String(error && error.message || error)));
	request.end(body);
});
`;
