/*
 * A turn of a Breezell conversation, answered by the user's own Antigravity CLI (agy) in its stream mode
 * (`--input-format stream-json --output-format stream-json`): the message goes in as one line, its steps come back as
 * they happen (its words as they are written, its tool calls and their results, what each model request used). The
 * conversation goes on with `--conversation`.
 *
 * Managed Gemini uses a custom main agent with Breezell's instructions, tool catalog and approval flow.
 * RuntimeGate verifies the local relay, both hooks and the conversation before releasing a message.
 * Other models and older installations keep the original bridge. Its per-conversation MCP configuration
 * is loaded via --add-dir and approvals.ts handles requests from agy's own MCP servers.
 *
 * Its stream says how much its model thought, not what: the text comes from agy's own record of the conversation while
 * it is written (liveSteps.ts), and from its transcript of the conversation, a line a step once the step is done
 * (transcript.ts). Its subagents work off its stream, each in a conversation of its own: their pages follow their
 * transcripts. Those records and transcripts are the one kind of agy's files read here; never its settings or its
 * credentials.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Target } from '../../core/cli';
import { withoutArg, type KeptProcess } from '../../core/keepAlive';
import type { McpAnswer } from '../../core/mcpHttp';
import { joinFor } from '../../core/paths';
import { AgentChild, AgentProcess, type ChildListener } from '../../core/process';
import { fill } from '../../core/texts';
import { BREEZELL_MCP_SERVER, createBreezellToolHost, isEditorSubagentCall, mcpToolViews, NOT_ALLOWED, type OwnTool } from '../../core/tools';
import { attachedOutside, firstLine, planCardOf, PLAN_SHOWN, pluginModeToldOf, promptOf, rulesTextOf, type Attachment, type Cancel, type Reply, type Turn, type TurnControls, type TurnFiles, type TurnResult } from '../../core/turn';
import { hasTokens, tokenCount, usageRow } from '../../core/usage';
import { memoriesViewOf, withUri, type ToolView } from '../../core/views';
import { AGY_HOOK_METHOD, agyGrantedText, agyMcpCallOf, agyRefusalOf, writeAgyHook, type AgyHookDecision } from './approvals';
import { runtimeCatalog } from './runtimeCatalog';
import { RUNTIME_ENDED, RUNTIME_FAILURE, RUNTIME_PROBE, RuntimeGate, runtimeAgentName, type RuntimeLauncher } from './runtime';
import { agyContextPartsOf, type AgyLiveSteps } from './liveSteps';
import type { AgyTexts } from './texts';
import { AGY_THOUGHT_WAIT_MS, AgyTranscript, agyThoughtOf, agyTranscriptOutput, type AgyTranscriptStep } from './transcript';
import { agyCallOf, agyStepOf, agyViewOfUse, viewTitleOf } from './views';

/** A conversation's folders of its own for agy, each as this computer reaches it and as agy names it. */
export interface AgyFolders {
	/** Given to agy (`--add-dir`): Breezell's MCP server for it (`.agents/mcp_config.json`). Fenced off from its model. */
	readonly tools: { readonly local: string; readonly agent: string };
	/** Where attached pictures and PDFs are saved for agy to open (its stream takes text only). */
	readonly attachments: { readonly local: string; readonly agent: string };
}

/** How agy's MCP config names Breezell's server: an address on this computer, or a program it starts (the relay, for an agy in WSL). */
export type AgyServerEntry =
	| { readonly serverUrl: string; readonly headers: Readonly<Record<string, string>> }
	| { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> };

export interface AgyRun {
	readonly runtime?: RuntimeLauncher;
	readonly folders: AgyFolders;
	/** Opens this turn's MCP server for these answers, and says how agy reaches it and where it is (its hook asks there). */
	readonly serve: (answer: McpAnswer) => Promise<{ readonly entry: AgyServerEntry; readonly endpoint?: { readonly url: string; readonly token: string }; dispose(): void }>;
	/**
	 * agy's hook for its own MCP calls (approvals.ts): the command its shell runs for the hook, given the file the hook
	 * reads the program's address from. None: no hook; its own MCP servers then run as its permissions allow at the start.
	 */
	readonly hook?: { command(address: string): string };
	/** What the turn tells the user of calls agy could not ask about (texts.ts); none: nothing is told. */
	readonly texts?: Pick<AgyTexts, 'grantQuestion' | 'grantAllow' | 'grantDeny' | 'refusedByUser' | 'refusedMcp' | 'refusedOther'>;
	/** The id agy's `--model` takes (program.ts agyModelId); none: agy's own. */
	readonly model?: string;
	/** Answered by an agent of its own (AGY_ANSWER_AGENT_FILE) in place of agy's: a request of Breezell's own, from its text alone. */
	readonly answerAgent?: boolean;
	/** Where agy writes down a conversation's steps, as this computer reaches it (agyTranscriptPath); none: not known. */
	readonly transcriptOf?: (conversation: string) => string | undefined;
	/** agy's record of a conversation, its model steps as they are written (liveSteps.ts); none: not read. */
	readonly liveStepsOf?: (conversation: string) => AgyLiveSteps | undefined;
	/** How often that record is read while its model works (AGY_LIVE_MS); tests give their own. */
	readonly liveMs?: number;
	/** What each of its sessions was last told of its own MCP servers (on or off); none: nothing kept, nothing told again. */
	readonly ownMcpTold?: { get(session: string): boolean | undefined; set(session: string, on: boolean): void };
	/** How long a step's thought is waited for (AGY_THOUGHT_WAIT_MS); tests give their own. */
	readonly thoughtWaitMs?: number;
	/** How often a subagent's transcript is read while it works (AGY_FOLLOW_MS); tests give their own. */
	readonly followMs?: number;
	/** The picker's model a model of agy's is (its effort levels are one): a subagent's row and page show the one it works on. */
	readonly modelIdOf?: (agyModel: string) => string | undefined;
	/** Max ms to wait after `init` for agy's Mendel flags before sending `/compact` (AGY_COMPACT_READY_MS); tests set 0. */
	readonly compactWaitMs?: number;
}

/**
 * Breezell's MCP server for one agy program: the turn under way answers its calls; between turns (a kept program) a
 * call has none, and `idle` is told of it (the program went on by itself: it is closed).
 */
type AgyRoute = { answer: McpAnswer | undefined; idle?: McpAnswer };
/** What a kept agy program keeps with it: its MCP route, and whether it was given the hook for its own MCP calls. */
type AgyKept = { readonly gate?: RuntimeGate; readonly route: AgyRoute; readonly hooked: boolean };

/** A call of Breezell's tools with no turn under way to answer it. */
function noTurnAnswer(rpc: { id?: unknown }): unknown {
	return { jsonrpc: '2.0', id: rpc.id ?? null, error: { code: -32000, message: 'No turn of this conversation is under way in Breezell.' } };
}

/**
 * What agy says that is work: a step of its model or of a tool, its end. Said between turns by a kept program, it has
 * no turn to go to (keepAlive.ts).
 */
export function agyIsWork(message: Record<string, unknown>): boolean {
	return message.event === 'step_update' || message.event === 'result' || message.event === 'init';
}

/** How often agy's record of the conversation is read while its model works: its thought as it is written. */
export const AGY_LIVE_MS = 300;
/** How often a working subagent's transcript is read (its steps are written down as each is done). */
export const AGY_FOLLOW_MS = 400;
/** Max wait after `init` for agy's background Mendel flag fetch before sending `/compact` on a cold process. */
export const AGY_COMPACT_READY_MS = 2_500;
/** Each agy model's context window as gen_metadata last reported it, kept for turns when gen_metadata is unreadable. */
const agyContextWindows = new Map<string, number>();

/**
 * A model response that went silent (no event of agy's) for this long is taken for a dead connection: the turn stops
 * with a "stalled" model error, which Breezell sends on in the session. agy tells nothing while its model thinks, so
 * this is wider than Claude Code's (claudeCode/turn.ts MODEL_STALL_MS); a call waiting on Breezell (an approval, a
 * command) never counts.
 */
export const AGY_STALL_MS = 600_000;

/** The states of agy's steps that end them: done, or failed (agy 1.5.25 ends a call it refused in ERROR). */
const AGY_ENDED_STATES: ReadonlySet<string> = new Set(['DONE', 'ERROR']);
/** What the row of a call of agy's own MCP servers says when agy refused it and ended its step with nothing said. */
export const AGY_NOT_RUN = 'Not run: Antigravity CLI needs an approval for this call that it cannot ask for here.';

/** agy's own tools that write files or run commands: off for every run (Breezell's take their place), so never shown. */
const OWN_TOOLS_OFF: ReadonlySet<string> = new Set(['write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit', 'run_command', 'send_command_input']);
/** agy's own steps that are no action of the user's concern. Not shown. */
const UNSHOWN_TOOLS: ReadonlySet<string> = new Set(['finish', 'wait', 'wait_5_seconds', 'list_permissions', 'ask_permission', 'ask_custom_permission']);

/** What the model is told of Breezell's question card and plan card, its tools for asking the user and for a plan. */
const ASK_DESCRIPTION = 'Ask the user one or more questions in Breezell\'s question card, each with choices to pick from, and wait for the answers. Use it whenever you need the user to decide something, instead of asking in your reply.';
const PLAN_DESCRIPTION = 'Give your plan to the user as Breezell\'s plan card, where the user chooses Execute to have you carry it out or tells you what to change. markdown: the whole plan, a title heading first, then its steps as a numbered list.';
/** What the model is told of its own MCP servers while the user does not auto-approve MCP tools, and when that changed. */
export const OWN_MCP_OFF_NOTE = 'Your own MCP servers (all but breezell) are turned off in this conversation: their calls are refused, so do not call their tools.';
export const OWN_MCP_ON_NOTE = 'Your own MCP servers are turned on in this conversation now: you may call their tools.';
/** What the model is told of its own MCP servers when each of their calls is asked about at the call (the hook, approvals.ts). */
export const OWN_MCP_ASK_NOTE = 'Calls of your own MCP servers\' tools (all but breezell) are asked about in Breezell first, unless the user approves MCP tools automatically: a refused call says so, and you go on without it.';
/** What a teammate in Breezell's Teams is told instead of how to ask the user (Turn.teammate). */
export const TEAMMATE_NOTE = 'You are a teammate in Breezell\'s Teams: do not ask the user anything (only the lead talks to the user) and do not start subagents of your own (invoke_subagent): do the work yourself, and end your turn with your report to the lead.';
const PLAN_NOTE = 'Breezell is in Plan mode for this message: read and investigate, but change no files and run no commands. When your plan is ready, give it to the user with the breezell tool update_plan (the whole plan as Markdown), then end your turn.';

function agyConversationOf(params: Record<string, unknown> | undefined): unknown {
	return (params?._meta as Record<string, unknown> | undefined)?.['antigravity.google/conversation_id'];
}

/** The id of the call an MCP request is for, as agy's stream names its step: its conversation and the step's index. */
export function agyCallIdOf(params: Record<string, unknown> | undefined): string | undefined {
	const meta = params?._meta && typeof params._meta === 'object' ? params._meta as Record<string, unknown> : undefined;
	const conversation = agyConversationOf(params);
	const step = typeof meta?.progressToken === 'string' ? /:(\d+)$/.exec(meta.progressToken)?.[1] : undefined;
	return typeof conversation === 'string' && conversation && step ? `${conversation}:${step}` : undefined;
}

/** What a new session is told before its first message: how it works in Breezell, and the user's rules (agy keeps both with the conversation). */
export function agySessionNote(turn: Pick<Turn, 'cwd' | 'addDirs' | 'rules' | 'teammate'>, pathFor: (path: string) => string, toolsFolder: string, options?: { readonly ownMcp?: boolean; readonly asked?: boolean }): string {
	const project = turn.cwd ? pathFor(turn.cwd) : undefined;
	const more = turn.addDirs?.length ? ` (with ${turn.addDirs.join(', ')})` : '';
	const lines = [
		'<breezell-session>',
		`Breezell, the user's editor, runs you for this conversation, and the user reads your replies there.${project ? ` The project folder is ${project}${more}.` : ''}`,
		`Your own tools that write files and run commands are turned off here. Change files with the breezell tools edit_file and write_to_file, and run shell commands with the breezell tool run_terminal_cmd, whenever Breezell offers them: Breezell shows each change and each command to the user. ${turn.teammate ? TEAMMATE_NOTE : 'To ask the user something, use the breezell tool ask_question.'}`,
		`The folder ${toolsFolder} only holds Breezell's connection settings: never read or change anything in it.`,
		...(options?.asked ? [OWN_MCP_ASK_NOTE] : options?.ownMcp ? [] : [OWN_MCP_OFF_NOTE]),
		'</breezell-session>',
	];
	const rules = turn.rules?.trim() ? `\n\n<breezell-rules>\n${rulesTextOf(turn.rules, 'GEMINI.md and AGENTS.md')}\n</breezell-rules>` : '';
	return `${lines.join('\n')}${rules}`;
}

/**
 * The rules of one run: Breezell's MCP server and reading files (`read_file(*)`, as Claude Code's `Read` runs without
 * asking) allowed, agy's own MCP servers too when `ownMcp` (the user auto-approves MCP tools; otherwise agy refuses
 * their calls, as it refuses every call it would have to ask about, unless its hook lets one through), and those the
 * user let through after agy refused them (`granted`, as `<server>/<tool>`); agy's own writing and commands denied
 * (Breezell's tools do those); the conversation's own folder fenced off (deny overrides allow in agy); attachments
 * saved for it readable; `trustedWorkspaces` trusts the conversation's tools folder and workspace folders for this
 * session only so untrusted projects still load `.agents/mcp_config.json` and `hooks.json`.
 */
export function agySettings(folders: AgyFolders, readable: readonly string[], options?: { readonly ownMcp?: boolean; readonly granted?: readonly string[]; readonly trusted?: readonly string[] }): Record<string, unknown> {
	const spelled = (folder: string) => [...new Set([folder, folder.replace(/\\/g, '/')])].map(f => `${f.replace(/[\\/]+$/, '')}/`);
	const clean = (folder: string) => /^[A-Za-z]:[\\/]*$/.test(folder) ? `${folder.slice(0, 2)}\\` : folder.replace(/[\\/]+$/, '') || '/';
	const trustedWorkspaces = [...new Set([folders.tools.agent, ...(options?.trusted ?? [])].filter(Boolean).map(clean))];
	return {
		permissions: {
			allow: [`mcp(${BREEZELL_MCP_SERVER}/*)`, 'read_file(*)', ...(options?.ownMcp ? ['mcp(*)'] : []), ...(options?.granted ?? []).map(target => `mcp(${target})`), ...spelled(folders.attachments.agent).map(f => `read_file(${f})`), ...readable.map(file => `read_file(${file})`)],
			deny: ['command(*)', 'write_file(*)', ...spelled(folders.tools.agent).map(f => `read_file(${f})`)],
		},
		trustedWorkspaces,
	};
}

/** The agent that answers a request of Breezell's own from its text alone (AgyRun.answerAgent): none of agy's tools, MCP servers, rules and skills, nor its own instructions, each of which is sent with every request otherwise. */
export const AGY_ANSWER_AGENT = 'breezell-answer';
export const AGY_ANSWER_AGENT_FILE = `---
name: ${AGY_ANSWER_AGENT}
description: Answers one request of Breezell's from its text alone.
tools: []
excludeDefaultComponents: true
inheritMcp: false
inheritCustomizations: false
---
Answer the message.
`;

/** The arguments of one turn. */
export function agyTurnArgs(turn: Turn, run: Pick<AgyRun, 'folders' | 'model' | 'answerAgent'>, settings: Record<string, unknown>, extra?: { readonly logFile?: string }): string[] {
	return [
		'--input-format', 'stream-json', '--output-format', 'stream-json', '--print=',
		...(turn.compact ? [] : ['--disable-slash-commands']),
		'--add-dir', run.folders.tools.agent,
		...(turn.addDirs ?? []).flatMap(dir => ['--add-dir', dir]),
		'--settings', JSON.stringify(settings),
		...(extra?.logFile ? ['--log-file', extra.logFile] : []),
		...(run.model ? ['--model', run.model] : []),
		...(turn.breezellRuntime ? ['--agent', runtimeAgentName(run.folders.tools.local)] : run.answerAgent ? ['--agent', AGY_ANSWER_AGENT] : []),
		...(turn.session ? ['--conversation', turn.session] : []),
	];
}

/** A failed run's model error, of Breezell's kinds (AgentTurnResult.apiError), when its words say it is one; else none. */
export function agyApiErrorOf(error: string | undefined): string | undefined {
	if (!error) {
		return undefined;
	}
	return /quota|rate.?limit|resource.?exhausted|\b429\b|too many requests/i.test(error) ? 'rate_limit'
		: /overload|\bunavailable\b|\b503\b|capacity|try again later/i.test(error) ? 'overloaded'
			: /internal error|\b500\b|server error/i.test(error) ? 'server_error'
				: /network|connection|ECONN|timed? ?out|deadline exceeded|socket|unexpected EOF|stream (?:closed|reset)/i.test(error) ? 'unknown'
					: undefined;
}

/** The text of a tool's output as agy writes it. */
function outputOf(output: unknown): string {
	return typeof output === 'string' ? output : output === undefined ? '' : JSON.stringify(output);
}

/** What a call of agy's own tools is on, as an approval names it (its first text parameter: a read's `Path`), kept short. */
export function agyTargetOf(input: Record<string, unknown> | undefined): string | undefined {
	const first = input && Object.values(input).find((value): value is string => typeof value === 'string' && !!value.trim());
	const line = first?.trim().split('\n')[0];
	return line ? line.length > 160 ? `${line.slice(0, 159)}…` : line : undefined;
}

/** A file name for an attachment saved for agy: its own name made safe, with the extension its kind has. */
function savedName(attachment: Attachment, index: number): string {
	const base = attachment.name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'attachment';
	const ext = /\.[A-Za-z0-9]{1,5}$/.test(base) ? '' : attachment.data?.mimeType === 'application/pdf' ? '.pdf' : `.${(attachment.data?.mimeType.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin'}`;
	return `${index + 1}-${base}${ext}`;
}

/** The most bytes of a picture that agy hands its model within a tool result (agy 1.6.4): a larger one it saves as a file, and the result only names it. */
export const AGY_INLINE_PICTURE_BYTES = 10_240;
const savedByAgy = (image: { readonly data: string }) => image.data.length * 3 / 4 - (/=*$/.exec(image.data)![0].length) > AGY_INLINE_PICTURE_BYTES;
export const PICTURES_SAVED_NOTE = 'A picture of this result may be named below as a saved file instead of being shown. Open that path with read_file to see it, before you say anything about it or examine it in another way.';
export const PICTURES_UNSEEN_NOTE = 'You cannot see a picture of this size in this conversation, because it began before that was possible. Say so, and ask the user to send the picture in a new conversation. Do not guess what it shows.';

/** How many times a turn asks the user to let refused calls through (runAgyTurn), each time going on in a new program. */
export const AGY_GRANT_ROUNDS = 3;

/** What one program's part of a turn ended with, and the calls agy refused for want of an approval and ended its turn on. */
type AgyProgramResult = TurnResult & { readonly refused?: { readonly mcp: readonly string[]; readonly other: readonly string[] } };

/**
 * Runs one turn. Resolves with the session to go on with and the error agy ended with; rejects only when it could not
 * be run at all. When agy ended it because calls needed an approval it could not ask for (its own MCP servers', where
 * its hook did not run: approvals.ts), the user is asked in Breezell's question card, and the turn goes on in a program
 * allowed them; otherwise the user is told why it stopped.
 */
export async function runAgyTurn(target: Target, turn: Turn, reply: Reply, token: Cancel, pathFor: (path: string) => string, run: AgyRun, files?: TurnFiles, controls?: TurnControls): Promise<TurnResult> {
	const granted: string[] = [];
	let current = turn;
	let currentControls = controls;
	for (let round = 0; ; round++) {
		const { refused, ...result } = await runAgyProgram(target, current, reply, token, pathFor, run, files, currentControls, granted);
		const texts = run.texts;
		if (turn.breezellRuntime || !refused || token.isCancellationRequested || result.error || turn.once || !texts) {
			return result;
		}
		const asked = refused.mcp.filter(target => !granted.includes(target));
		const session = result.session ?? current.session;
		const ask = !turn.teammate && controls?.callBreezellTool && controls.breezellTools?.some(tool => tool.name === 'ask_question') ? controls.callBreezellTool : undefined;
		const named = (items: readonly string[]) => items.map(item => `\`${item}\``).join(', ');
		if (!asked.length || !session || !ask || round >= AGY_GRANT_ROUNDS) {
			const why = [refused.mcp.length ? fill(texts.refusedMcp, { tools: named(refused.mcp) }) : '', refused.other.length ? fill(texts.refusedOther, { actions: named(refused.other) }) : ''].filter(Boolean);
			reply.text(`\n\n${why.join('\n\n')}\n`);
			return result;
		}
		const tools = named(asked);
		const question = { id: 'agy_grant', question: fill(texts.grantQuestion, { tools }), options: [{ id: 'allow', label: texts.grantAllow }, { id: 'deny', label: texts.grantDeny }] };
		const answer = await Promise.resolve(ask('ask_question', { questions: [question] }, `${session}:grant-${round + 1}`)).then(r => r, () => undefined);
		if (token.isCancellationRequested) {
			return result;
		}
		if (!answer?.answers?.some(a => a.selected.includes(texts.grantAllow))) {
			reply.text(`\n\n${fill(texts.refusedByUser, { tools })}\n`);
			return result;
		}
		// Let through: the turn goes on in its session, in a program allowed them (a new one: its rules are set at its start).
		granted.push(...asked);
		const { history: _history, memories: _memories, rules: _rules, notices: _notices, continuing: _continuing, ...same } = turn;
		current = { ...same, session, text: agyGrantedText(asked), attachments: [] };
		// What its session was told of Breezell's plugin mode was told in the program before.
		currentControls = controls && { ...controls, pluginModeTold: pluginModeToldOf(turn.pluginMode) };
	}
}

/** Waits after `init` for a cold agy process's Mendel flag fetch (which enables `/compact`) to settle before sending `/compact`. */
async function waitForCompactReady(logFile: string, maxWaitMs: number, token: Cancel): Promise<void> {
	if (maxWaitMs <= 0 || token.isCancellationRequested) {
		return;
	}
	const deadline = Date.now() + maxWaitMs;
	let mendelSeenAt: number | undefined;
	while (!token.isCancellationRequested && Date.now() < deadline) {
		const text = await fs.promises.readFile(logFile, 'utf8').catch(() => '');
		const at = Math.max(text.indexOf('UseAICodeMendel'), text.indexOf('Mendel flags'));
		if (at >= 0) {
			mendelSeenAt ??= Date.now();
			const after = text.slice(at);
			if (after.includes('Slash commands unchanged') || Date.now() - mendelSeenAt >= 350) {
				return;
			}
		}
		await new Promise(resolve => setTimeout(resolve, 50));
	}
}

/** One program's part of a turn (runAgyTurn); `granted`: the calls of agy's own MCP servers the user let through in it. */
async function runAgyProgram(target: Target, turn: Turn, reply: Reply, token: Cancel, pathFor: (path: string) => string, run: AgyRun, files: TurnFiles | undefined, controls: TurnControls | undefined, granted: readonly string[]): Promise<AgyProgramResult> {
	if (turn.compact && !turn.session) {
		return { error: 'No Antigravity CLI conversation to compress yet.' };
	}
	const named = (view: ToolView | undefined) => files ? withUri(view, p => files.uriOf(p)) : view;
	const listed = controls?.callBreezellTool ? controls.breezellTools ?? [] : [];
	const call = controls?.callBreezellTool;
	// Breezell's question card and, in Plan mode, its plan card: agy's model asks and plans with these.
	const runtime = turn.breezellRuntime;
	const classicGemini = !runtime && !turn.compact && !run.answerAgent && /^gemini-/i.test(turn.model);
	const blockDelegation = classicGemini ? (target.where === 'native' && process.platform === 'win32' ? 'cmd' : 'sh') : undefined;
	if (runtime && (runtime.version !== 1 || !run.runtime || !listed.length || !call || turn.once || run.answerAgent)) {
		return { error: RUNTIME_FAILURE };
	}
	const catalog = runtime ? runtimeCatalog(listed) : undefined;
	const own: OwnTool[] = catalog ? [catalog.help] : [];
	const asking = listed.find(tool => tool.name === 'ask_question');
	if (!runtime && asking && call) {
		own.push({ name: 'ask_question', description: ASK_DESCRIPTION, inputSchema: asking.inputSchema, run: (input, callId) => call('ask_question', input, callId) });
	}
	if (!runtime && turn.mode === 'plan' && call && listed.some(tool => tool.name === 'update_plan')) {
		own.push({
			name: 'update_plan', description: PLAN_DESCRIPTION,
			inputSchema: { type: 'object', properties: { markdown: { type: 'string', description: 'The whole plan, in Markdown.' } }, required: ['markdown'] },
			run: async (input, callId) => {
				const shown = await call('update_plan', planCardOf(typeof input.markdown === 'string' ? input.markdown : ''), callId);
				return shown.isError ? { text: `The plan card could not be shown (${shown.text.slice(0, 300)}). End your turn with the plan written out in your reply; make no changes.`, isError: true } : { text: PLAN_SHOWN };
			},
		});
	}
	/** Tool rows told so far, by id: a call Breezell asks about is told first (its card goes with its row). */
	const told = new Map<string, { name: string; input?: Record<string, unknown>; parent?: string; view?: ToolView }>();
	/** The conversation this run is in (agy's init): steps of another one are a subagent's, under its call. */
	let root: string | undefined;
	const subagentCalls = new Map<string, string>();
	const tell = (id: string, name: string, input: Record<string, unknown> | undefined, status: 'running' | 'done' | 'error', view: ToolView | undefined, parent: string | undefined, output?: string) => {
		told.set(id, { name, ...(input ? { input } : {}), ...(parent ? { parent } : {}), ...(view ? { view } : {}) });
		const title = viewTitleOf(view);
		reply.tool({ id, name, ...(title ? { title } : {}), ...(input ? { input } : {}), status, ...(output !== undefined ? { output } : {}), ...(view ? { view } : {}), ...(parent ? { parent } : {}) });
	};
	// The tools of the user's MCP servers in Breezell, as agy names them: drawn as Breezell's MCP row of that server.
	const mcpViews = mcpToolViews(controls, name => `mcp_${BREEZELL_MCP_SERVER}_${name}`);
	const viewOf = (name: string, input: Record<string, unknown> | undefined): ToolView | undefined => mcpViews.get(name) ?? named(agyViewOfUse(name, input));
	/** A call as agyCallOf tells it: one of agy's own MCP servers' drawn as an MCP row of that server. */
	const viewOfCall = (call: { name: string; input?: Record<string, unknown>; mcp?: { server: string; tool: string } }): ToolView | undefined => viewOf(call.name, call.input) ?? (call.mcp ? { kind: 'mcp', ...call.mcp } : undefined);
	let approvals = 0;
	/** Calls of Breezell's tools under way: an approval or a command waiting is no silence of the model's. */
	let inFlight = 0;
	/** agy's process, once started: a call of Breezell's tools that ends is word from it. */
	let proc: AgentProcess | undefined;
	// One at a time, in order: a step done waits for its thought before its calls are told or run.
	let queue: Promise<void> = Promise.resolve();
	const host = createBreezellToolHost(catalog ? { ...controls, breezellTools: catalog.declarations } : controls, {
		nativeRuntime: !!runtime,
		own,
		toolPathOf: files?.toolPathOf,
		pictureNote: images => images.some(savedByAgy) ? gate?.pictures === false ? PICTURES_UNSEEN_NOTE : PICTURES_SAVED_NOTE : undefined,
		callIdOf: agyCallIdOf,
		approve: async request => {
			const name = `mcp_${BREEZELL_MCP_SERVER}_${request.name}`;
			const toolId = request.callId ?? `ask-${++approvals}`;
			const view = viewOf(name, request.input);
			const known = told.get(toolId);
			// A subagent's call (its conversation names it): its row is on the subagent's page.
			const conversation = request.callId?.slice(0, request.callId.lastIndexOf(':'));
			const parent = conversation && conversation !== root ? subagentCalls.get(conversation) : undefined;
			if (!known) {
				tell(toolId, name, request.input, 'running', view, parent);
			}
			const title = viewTitleOf(view);
			const allowed = await reply.approve({ toolId, name, kind: request.kind, input: request.input, ...(title ? { title } : {}), ...(view ? { view } : {}) });
			return allowed && !token.isCancellationRequested;
		},
	});
	/**
	 * agy's hook asking about one of its MCP calls (approvals.ts): Breezell's own server's are asked about by that server;
	 * one of agy's own servers' is Breezell's approval of an MCP tool, decided as the user's auto-approve for them is now.
	 */
	const decide = async (params: Record<string, unknown> | undefined): Promise<AgyHookDecision> => {
		const call = agyMcpCallOf(params);
		if (!call?.own) {
			return { decision: 'allow' };
		}
		const toolId = call.id ?? `ask-${++approvals}`;
		const parent = call.conversation && call.conversation !== root ? subagentCalls.get(call.conversation) : undefined;
		const view: ToolView = { kind: 'mcp', server: call.own.server, tool: call.own.tool };
		if (!told.has(toolId)) {
			tell(toolId, call.name, call.input, 'running', view, parent);
		}
		const allowed = await Promise.resolve(reply.approve({ toolId, name: call.name, kind: 'other', input: call.input, view })).then(ok => ok, () => false);
		return allowed && !token.isCancellationRequested ? { decision: 'auto_approve' } : { decision: 'deny', reason: NOT_ALLOWED };
	};
	let gate: RuntimeGate | undefined;
	let released = !runtime;
	const answer: McpAnswer = async rpc => {
		if (runtime && (!gate?.allows(rpc.method) || rpc.method === AGY_HOOK_METHOD || (rpc.method === 'tools/call' && (turn.compact || !released || token.isCancellationRequested)))) {
			return noTurnAnswer(rpc);
		}
		inFlight++;
		try {
			// MCP arrives apart from the stream: finish its preceding thoughts before a question or approval opens.
			// Wait only for events already queued; the user's answer must not block later stream events or discovery.
			if (rpc.method === 'tools/call' || rpc.method === AGY_HOOK_METHOD) {
				await queue;
				if (runtime && (token.isCancellationRequested || !released || !root || !gate?.acceptCall(agyCallIdOf(rpc.params)))) return noTurnAnswer(rpc);
				if (classicGemini && rpc.method === 'tools/call' && typeof rpc.params?.name === 'string' && isEditorSubagentCall(rpc.params.name)) {
					const conversation = agyConversationOf(rpc.params);
					if (token.isCancellationRequested || !root || (conversation !== undefined && conversation !== root)) return noTurnAnswer(rpc);
				}
			}
			return rpc.method === AGY_HOOK_METHOD ? { jsonrpc: '2.0', id: rpc.id ?? null, result: await decide(rpc.params) } : await host.answer(rpc);
		} finally {
			inFlight--;
			proc?.heard();
		}
	};

	// Its own MCP servers (not Breezell's): Breezell never sees their calls, so they run only while the user auto-approves
	// MCP tools, and agy refuses them otherwise. Its model is told they are off when its session starts, and told again
	// when that changed since it was last told (a session told nothing had them as on).
	const ownMcp = !runtime && turn.autoApprove?.mcp === true;
	const trusted: string[] = [];
	if (turn.cwd) {
		trusted.push(pathFor(turn.cwd));
		if (target.where === 'native') {
			try {
				trusted.push(fs.realpathSync(turn.cwd));
			} catch {
				// Synthetic test path or not on disk yet.
			}
		}
	}
	if (turn.addDirs?.length) {
		trusted.push(...turn.addDirs);
	}
	const compactLogName = turn.compact ? `compact-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log` : undefined;
	const compactLog = compactLogName ? { local: path.join(run.folders.tools.local, compactLogName), agent: joinFor(run.folders.tools.agent)(run.folders.tools.agent, compactLogName) } : undefined;
	const settings = agySettings(run.folders, attachedOutside(turn, pathFor).map(a => a.folder ? `${a.path.replace(/[\\/]+$/, '')}/` : a.path), { ownMcp, granted, trusted });
	// Its read_file is answered for by a hook (runtime.ts RUNTIME_LOOK): a rule against it here would win over the hook.
	if (runtime) settings.permissions = { allow: ['mcp(breezell/*)'], deny: ['command(*)', 'write_file(*)'] };
	const args = agyTurnArgs(turn, run, settings, compactLog ? { logFile: compactLog.agent } : undefined);
	const eager = Object.fromEntries(host.names.filter(name => host.eager.has(name) || own.some(tool => tool.name === name)).map(name => [name, { eager: true }]));
	// Breezell's own tool names (excluding user MCP tools bridged through Breezell), for separating tools vs MCP in TokenBreakdown.
	const ownTools = turn.compact ? undefined : new Set(host.names.filter(name => !mcpViews.has(`mcp_${BREEZELL_MCP_SERVER}_${name}`)));
	// Its program kept between this conversation's turns: the kept one, when it was started just so (its session aside).
	controls?.keepAlive?.pool.offersScreen(controls.keepAlive.conversation, controls.breezellTools?.some(tool => tool.name === 'desktop_steps') === true);
	const keep = controls?.keepAlive?.pool.mayKeep(controls.keepAlive.conversation) ? controls.keepAlive : undefined;
	// A kept program started with other variables of Breezell's (Turn.env) is not this turn's.
	const key = JSON.stringify({ args: withoutArg(args, '--conversation'), cwd: turn.cwd ?? '', tools: host.listTools(), eager, blockDelegation, ...(runtime ? { systemPrompt: runtime.systemPrompt, launch: run.runtime } : {}), ...(turn.env ? { env: turn.env } : {}) });
	const taken = keep ? await keep.pool.take(keep.conversation, key, turn.session, turn.session ? keep.recordOf?.(turn.session) : undefined) : undefined;
	if (runtime && taken?.busy) return { error: 'Gemini is still finishing the previous turn.' };
	const started = !taken?.kept;
	gate = (taken?.kept?.extra as AgyKept | undefined)?.gate;
	// Breezell's MCP server for it, for as long as its program runs (agy connects to it once): answered by the turn under
	// way. A call between turns has no turn to answer it.
	const route: AgyRoute = taken?.kept ? (taken.kept.extra as AgyKept).route : { answer: undefined };
	route.answer = answer;
	/** Its program was given the hook for its own MCP calls: they are asked about at each call, not told on or off. */
	let hooked = taken?.kept ? (taken.kept.extra as AgyKept).hooked === true : false;
	let served: Awaited<ReturnType<AgyRun['serve']>> | undefined;
	const saved: Attachment[] = [];
	try {
		// What it is given when it starts: its MCP server in the conversation's own folder (an empty one when it is offered
		// nothing, so an old address is never left there).
		if (started) {
			served = (!turn.compact || runtime) && (host.names.length || run.hook) ? await run.serve(rpc => route.answer ? route.answer(rpc) : route.idle?.(rpc) ?? Promise.resolve(noTurnAnswer(rpc))) : undefined;
			if (runtime) {
				if (!served?.endpoint) throw new Error(RUNTIME_FAILURE);
				gate = new RuntimeGate(run.folders.tools.local, run.runtime!, served.endpoint, host.names, runtime.systemPrompt, turn.session);
			} else {
				const agents = path.join(run.folders.tools.local, '.agents');
				await fs.promises.mkdir(agents, { recursive: true });
				await fs.promises.writeFile(path.join(agents, 'mcp_config.json'), JSON.stringify({ mcpServers: served && host.names.length ? { [BREEZELL_MCP_SERVER]: { ...served.entry, timeoutSeconds: -1, tools: eager } } : {} }, null, 1), 'utf8');
				// Its own MCP calls asked about at each call (approvals.ts); a hook an earlier program left goes when there is none.
				const hook = turn.compact ? undefined : run.hook;
				hooked = await writeAgyHook(agents, served?.endpoint && hook ? { endpoint: served.endpoint, command: address => hook.command(address) } : undefined, blockDelegation);
				if (run.answerAgent) {
					const agents = path.join(run.folders.tools.local, '.agents', 'agents');
					await fs.promises.mkdir(agents, { recursive: true });
					await fs.promises.writeFile(path.join(agents, `${AGY_ANSWER_AGENT}.md`), AGY_ANSWER_AGENT_FILE, 'utf8');
				}
			}
		} else if (runtime) {
			if (!gate?.ready) throw new Error(RUNTIME_FAILURE);
			gate.verifyFiles();
		}
		// Managed Gemini reads turn-scoped references via Breezell. Never spill
		// its media to a path agy cannot open, even with a mismatched host.
		const media = runtime || turn.continuing ? [] : turn.attachments.filter(a => a.data);
		if (media.length) {
			await fs.promises.mkdir(run.folders.attachments.local, { recursive: true });
		}
		for (const [index, attachment] of media.entries()) {
			const file = path.join(run.folders.attachments.local, savedName(attachment, index));
			await fs.promises.writeFile(file, Buffer.from(attachment.data!.base64, 'base64'));
			saved.push({ name: attachment.name, kind: 'file', path: file });
		}
	} catch (error) {
		route.answer = undefined;
		if (started) gate?.dispose();
		if (taken?.kept) {
			await keep!.pool.retire(keep!.conversation, taken.kept, 'its turn could not be set up');
		}
		served?.dispose();
		if (runtime) return { error: RUNTIME_FAILURE };
		throw error;
	}
	const toldOwnMcp = turn.session ? run.ownMcpTold?.get(turn.session) ?? true : undefined;
	// Told on or off only when its calls are not asked about at each call (no hook): that is what decides them then.
	const mcpNotice = !runtime && !hooked && turn.session && !turn.compact && run.ownMcpTold && toldOwnMcp !== ownMcp ? ownMcp ? OWN_MCP_ON_NOTE : OWN_MCP_OFF_NOTE : undefined;
	const notices = [...turn.notices ?? []];
	if (mcpNotice) notices.push(mcpNotice);
	if (classicGemini && host.names.includes('spawn_subagent')) {
		notices.push('Use mcp_breezell_spawn_subagent instead of invoke_subagent. Breezell chooses the model or asks the user. Only specify a model when the user requested it.');
	}
	const noticed: Turn = notices.length ? { ...turn, notices } : turn;
	// Pictures and PDFs as files it opens; everything else as every agent gets it. Manual compress sends `/compact` alone.
	const given: Turn = saved.length ? { ...noticed, attachments: [...turn.attachments.filter(a => !a.data), ...saved] } : noticed;
	const content = turn.compact ? '/compact' : runtime ? [
		promptOf({ ...given, mode: undefined, rules: undefined, pluginMode: undefined }, pathFor, { media: false }),
		...(runtime.context && !turn.continuing ? [runtime.context] : []),
	].join('\n\n') : promptOf(given, pathFor, { media: false, newSession: run.answerAgent ? undefined : agySessionNote(turn, pathFor, run.folders.tools.agent, { ownMcp, asked: hooked }), modeNotes: { plan: PLAN_NOTE }, pluginModeTold: controls?.pluginModeTold });

	// Its model's thoughts: Breezell's "Thinking" from each request of the lead's on (agy tells nothing meanwhile), their
	// text from its transcript once each step is done. A Breezell that has no "Thinking" told after gets none of this.
	const thinkingStarted = !turn.compact && reply.thinkingStarted ? () => reply.thinkingStarted?.() : undefined;
	const transcripts = new Map<string, AgyTranscript | undefined>();
	const transcriptOf = (conversation: string): AgyTranscript | undefined => {
		if (!transcripts.has(conversation)) {
			const file = run.transcriptOf?.(conversation);
			transcripts.set(conversation, file ? new AgyTranscript(file) : undefined);
		}
		return transcripts.get(conversation);
	};
	/** A step's line did not come in time once: the turn's other steps are not waited for. */
	let thoughtWait = run.thoughtWaitMs ?? AGY_THOUGHT_WAIT_MS;
	/** The lead's calls under way: when the last one ends, its model is asked again. */
	const leadCalls = new Set<string>();
	/** The last step whose words began: its thought, if any, ended then. */
	let wordsOf: string | undefined;
	// The lead's thoughts as they are written (agy's record of the conversation, where it can be read): each step's
	// thought grows while no word of it came; its transcript line, once the step is done, tells only the rest.
	let live: AgyLiveSteps | undefined;
	let liveTimer: ReturnType<typeof setInterval> | undefined;
	/** The step of this turn's message: the steps after it are this turn's. */
	let liveFrom: number | undefined;
	/** Of each step, its thought as shown so far. */
	const shownThoughts = new Map<number, string>();
	const readLive = async () => {
		if (!live || liveFrom === undefined) {
			return;
		}
		for (const [index, written] of await live.read(liveFrom + 1) ?? []) {
			// Its words began: the rest of its thought comes once it is done.
			if (written.text) {
				continue;
			}
			const thought = written.thinking.trim();
			const shown = shownThoughts.get(index) ?? '';
			if (thought.length > shown.length && thought.startsWith(shown)) {
				shownThoughts.set(index, thought);
				reply.reasoning(thought.slice(shown.length));
			}
		}
	};

	// Its subagents: agy runs each in a conversation of its own, off its stream, and its call returns at once. Each is
	// Breezell's subagent working in the background (its row, its page), its page following its transcript: its
	// thoughts, words and calls as each step is done; its report the message it sends the lead.
	type Followed = {
		readonly id: string;
		readonly input: Record<string, unknown>;
		readonly view: Extract<ToolView, { kind: 'subagent' }>;
		readonly parent?: string;
		conversation?: string;
		transcript?: AgyTranscript;
		/** Its calls not done yet, by their step; `hidden`: not shown (its message to the lead, a tool turned off). */
		readonly calls: Map<string, { name: string; input?: Record<string, unknown>; view?: ToolView; hidden?: boolean }>;
		report?: string;
		/** Its last words, its report when it sent none. */
		last?: string;
		/** The model it works on, as the picker names it (its transcript says it). */
		model?: string;
		ended: boolean;
	};
	const followed = new Map<string, Followed>();
	const viewOfFollowed = (f: Followed, more: Partial<Extract<ToolView, { kind: 'subagent' }>> = {}): Extract<ToolView, { kind: 'subagent' }> => ({ ...f.view, ...(f.model ? { model: f.model } : {}), ...more });
	const endFollowed = (f: Followed, outcome: 'done' | 'stopped' | 'failed') => {
		if (f.ended) {
			return;
		}
		f.ended = true;
		const report = f.report ?? f.last;
		const done = outcome === 'done';
		tell(f.id, 'invoke_subagent', f.input, done ? 'done' : 'error', viewOfFollowed(f, { ...(done && report ? { report } : {}), ...(outcome === 'stopped' ? { stopped: true } : {}) }), f.parent, report);
	};
	const sawSubagentStep = (f: Followed, step: AgyTranscriptStep) => {
		if (step.type === 'GENERIC') {
			// A call's result: the call of this step, else the one waiting longest.
			const exact = `${f.conversation}:${step.step_index}`;
			const callId = f.calls.has(exact) ? exact : f.calls.keys().next().value;
			const call = callId ? f.calls.get(callId) : undefined;
			if (!callId || !call) {
				return;
			}
			f.calls.delete(callId);
			if (!call.hidden) {
				tell(callId, call.name, call.input, step.status && step.status !== 'DONE' ? 'error' : 'done', call.view, f.id, agyTranscriptOutput(step.content));
			}
			return;
		}
		if (step.type !== 'PLANNER_RESPONSE') {
			return;
		}
		const row = usageRow(typeof step.model === 'string' && step.model ? step.model : run.model ?? turn.model, { input: step.input_tokens, output: step.output_tokens, cacheRead: step.cache_read_tokens });
		if (reply.usage && hasTokens(row)) {
			reply.usage({ models: [row] });
		}
		// The model it works on (the lead's, unless it was started on another): its row and page say it.
		const model = typeof step.model === 'string' && step.model ? run.modelIdOf?.(step.model) ?? step.model : undefined;
		if (model && model !== f.model) {
			f.model = model;
			tell(f.id, 'invoke_subagent', f.input, 'running', viewOfFollowed(f), f.parent);
		}
		const words = typeof step.content === 'string' ? step.content.trim() : '';
		const thought = typeof step.thinking === 'string' ? step.thinking.trim() : '';
		if (thought && thought !== words) {
			reply.reasoning(thought, f.id);
		}
		if (words) {
			reply.text(step.content!, f.id);
			f.last = words;
		}
		const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
		calls.forEach((raw, k) => {
			if (typeof raw?.name !== 'string') {
				return;
			}
			const callId = `${f.conversation}:${step.step_index + 1 + k}`;
			const args = raw.args && typeof raw.args === 'object' ? raw.args as Record<string, unknown> : undefined;
			// Its report: what it tells the lead.
			if (raw.name === 'send_message' && args && root && args.Recipient === root && typeof args.Message === 'string') {
				f.report = args.Message.trim() || f.report;
				f.calls.set(callId, { name: raw.name, hidden: true });
				return;
			}
			const { name, input, mcp } = agyCallOf(raw.name, args);
			if (OWN_TOOLS_OFF.has(name) || UNSHOWN_TOOLS.has(name)) {
				f.calls.set(callId, { name, hidden: true });
				return;
			}
			const view = viewOfCall({ name, input, mcp });
			f.calls.set(callId, { name, ...(input ? { input } : {}), ...(view ? { view } : {}) });
			if (!told.has(callId)) {
				tell(callId, name, input, 'running', view, f.id);
			}
			tell(f.id, 'invoke_subagent', f.input, 'running', viewOfFollowed(f, { step: agyStepOf(view, name) }), f.parent);
		});
		// A response that calls nothing is its last.
		if (!calls.length) {
			endFollowed(f, 'done');
		}
	};
	let following: ReturnType<typeof setInterval> | undefined;
	let readingSubagents: Promise<void> | undefined;
	const readSubagents = (): Promise<void> => readingSubagents ??= (async () => {
		for (const f of followed.values()) {
			for (const step of f.ended || !f.transcript ? [] : await f.transcript.read()) {
				if (!f.ended) {
					sawSubagentStep(f, step);
				}
			}
		}
	})().catch(() => undefined).finally(() => { readingSubagents = undefined; });
	const follow = () => {
		if (!following) {
			following = setInterval(() => void readSubagents(), run.followMs ?? AGY_FOLLOW_MS);
			following.unref?.();
		}
	};
	/** The turn is over: what they wrote down last, then each still at work ends (done when it reported, or the turn went well). */
	const endSubagents = async (wentWell: boolean) => {
		if (following) {
			clearInterval(following);
			following = undefined;
		}
		await readingSubagents;
		await readSubagents();
		for (const f of followed.values()) {
			endFollowed(f, f.report || wentWell ? 'done' : 'stopped');
		}
	};
	/** The files it kept open for this turn (its transcripts and its subagents'). */
	const closeTranscripts = () => {
		for (const transcript of transcripts.values()) {
			transcript?.dispose();
		}
		for (const f of followed.values()) {
			f.transcript?.dispose();
		}
	};

	// Its program: the conversation's kept one, or one started now (kept from here, unless a turn of this conversation
	// is under way in the kept one: this one is then its own).
	let agent: AgentChild;
	let kept: KeptProcess | undefined = taken?.kept;
	if (kept) {
		agent = kept.agent;
	} else {
		try {
			// With Breezell's variables (Turn.env), which what it starts (its hooks, its own MCP servers) inherits.
			agent = new AgentChild(target.start(args, turn.cwd, turn.env));
		} catch (error) {
			gate?.dispose();
			route.answer = undefined;
			served?.dispose();
			throw error;
		}
		const ownServer = served;
		agent.onExit(() => {
			ownServer?.dispose();
			// An active listener drains the final result before releasing the gate.
			if (!route.answer) gate?.dispose();
		});
		if (keep && !taken?.busy && !turn.compact) {
			const extra: AgyKept = { route, hooked, gate };
			const candidate: KeptProcess = { agent, key, session: undefined, isWork: agyIsWork, extra };
			kept = keep.pool.adopt(keep.conversation, candidate) ? candidate : undefined;
		}
	}
	// A call of Breezell's tools between turns: the program went on by itself, with no turn to show it (it is closed).
	const keptHere = kept;
	route.idle = keptHere && keep ? async rpc => { void keep.pool.retire(keep.conversation, keptHere, 'it called a tool between turns'); return noTurnAnswer(rpc); } : undefined;

	return new Promise<AgyProgramResult>((resolve, reject) => {
		let session: string | undefined;
		let error: string | undefined;
		let apiError: string | undefined;
		let gotResult = false;
		let compacting = Boolean(turn.compact);
		let compacted = false;
		let compactionFailed = false;
		let compactSent = false;
		const modelKey = run.model ?? turn.model;
		const contextOf = async (tokens: number) => {
			const meta = await live?.readContext?.().catch(() => undefined);
			if (meta?.maxContextTokens) {
				agyContextWindows.set(modelKey, meta.maxContextTokens);
			}
			const window = meta?.maxContextTokens ?? agyContextWindows.get(modelKey);
			const parts = agyContextPartsOf(meta, tokens, BREEZELL_MCP_SERVER, ownTools);
			return { tokens, ...(window ? { window } : {}), ...(parts ? { parts, ...(!runtime ? { rulesInConversation: true } : {}) } : {}) };
		};
		if (turn.compact) {
			reply.compaction?.({ phase: 'started', trigger: 'manual' });
		}
		/** Calls agy refused for want of an approval it could not ask for: its MCP servers' (`<server>/<tool>`), the rest by kind. */
		const refusedMcp = new Set<string>();
		const refusedOther = new Set<string>();
		/** What its result says it refused so (agy ends its turn on such a call). */
		let denied: string[] = [];
		/**
		 * Its calls that ended with nothing (no output, no error), by step: agy ends a call it refused so at times (a read of a
		 * file under .vscode, its own MCP servers' calls), as it ends one that ran and returned nothing. Their rows wait: its
		 * model asked again, they ran; its result naming what it refused, they did not. (Breezell keeps a row's first end.)
		 */
		const quiet = new Map<string, { readonly index: number; readonly name: string; readonly input?: Record<string, unknown>; readonly view?: ToolView; readonly parent?: string; readonly kind: string; readonly target?: string }>();
		/** The calls of `quiet` up to a step: they ran (its model was asked again after them). */
		const quietRan = (before: number) => {
			for (const [id, call] of quiet) {
				if (call.index < before) {
					quiet.delete(id);
					tell(id, call.name, call.input, 'done', call.view, call.parent, '');
				}
			}
		};
		const stallMs = controls?.stallMs ?? AGY_STALL_MS;
		// An agy here ends at its interrupt, as at Ctrl+C; one in WSL ends with wsl.exe. Ended if it does not.
		const running = proc = new AgentProcess(agent, {
			token,
			askToStop: () => {
				running.endInput();
				agent.kill(target.where === 'native' ? 'SIGINT' : undefined);
			},
			killSignal: 'SIGKILL',
			stall: {
				ms: stallMs,
				counts: () => !gotResult && inFlight === 0,
				onStall: () => {
					error = `No answer from the model for ${Math.round(stallMs / 1000)} s.`;
					apiError = 'stalled';
				},
			},
		});
		const step = async (s: Record<string, unknown>) => {
			const conversation = typeof s.conversation_id === 'string' ? s.conversation_id : root;
			const id = `${conversation}:${String(s.step_index)}`;
			const parent = conversation && conversation !== root ? subagentCalls.get(conversation) : undefined;
			const lead = !!conversation && conversation === root;
			// The user's message is in: its model's first request.
			if (s.step_type === 'user_input') {
				if (lead && typeof s.step_index === 'number') {
					liveFrom = Math.max(liveFrom ?? -1, s.step_index);
				}
				if (lead && s.state === 'DONE') {
					thinkingStarted?.();
				}
				return;
			}
			if (s.step_type === 'checkpoint') {
				if (!lead) {
					return;
				}
				const trigger = turn.compact ? 'manual' : 'auto';
				if (!AGY_ENDED_STATES.has(String(s.state))) {
					if (!compacting) {
						compacting = true;
						reply.compaction?.({ phase: 'started', trigger });
					}
					return;
				}
				compacting = false;
				if (s.state === 'ERROR') {
					compactionFailed = true;
					reply.compaction?.({ phase: 'failed', trigger });
					return;
				}
				compacted = true;
				const used = s.usage && typeof s.usage === 'object' ? s.usage as Record<string, unknown> : undefined;
				const row = used ? usageRow(modelKey, { input: used.input_tokens, output: used.output_tokens, cacheRead: used.cache_read_tokens }) : undefined;
				const preTokens = row ? row.inputTokens + row.cacheReadTokens : 0;
				const summaryTokens = row ? Math.max(0, row.outputTokens - tokenCount(used?.thinking_tokens)) : 0;
				let postTokens: number | undefined;
				if (preTokens > 0) {
					const pre = await contextOf(preTokens);
					const overhead = pre.parts ? Object.values(pre.parts).reduce((sum, n) => sum + (n ?? 0), 0) : 0;
					postTokens = overhead > 0 ? Math.min(preTokens, overhead + summaryTokens) : undefined;
					if (reply.usage && (postTokens || (row && hasTokens(row)))) {
						const context = postTokens ? turn.compact ? { tokens: postTokens, ...(pre.window ? { window: pre.window } : {}) } : { ...pre, tokens: postTokens } : undefined;
						reply.usage({ ...(context ? { context } : {}), models: row && hasTokens(row) ? [row] : [] });
					}
				} else if (reply.usage && row && hasTokens(row)) {
					reply.usage({ models: [row] });
				}
				reply.compaction?.({ phase: 'done', trigger, ...(preTokens > 0 ? { preTokens } : {}), ...(postTokens !== undefined ? { postTokens } : {}) });
				return;
			}
			if (s.step_type === 'agent_response') {
				if (lead && quiet.size && typeof s.step_index === 'number') {
					quietRan(s.step_index);
				}
				if (!turn.compact && typeof s.text_delta === 'string' && s.text_delta) {
					// Its words begin: what is written of its thought is told first.
					if (lead && wordsOf !== id) {
						await readLive();
					}
					wordsOf = id;
					reply.text(s.text_delta, parent);
				}
				// A model request done: its tokens, a record of its own in Breezell's usage; the lead's input is the context it takes.
				const used = s.state === 'DONE' && s.usage && typeof s.usage === 'object' ? s.usage as Record<string, unknown> : undefined;
				if (used && reply.usage) {
					const row = usageRow(modelKey, { input: used.input_tokens, output: used.output_tokens, cacheRead: used.cache_read_tokens });
					if (hasTokens(row)) {
						const contextTokens = !turn.compact && !parent ? row.inputTokens + row.cacheReadTokens : 0;
						const context = contextTokens > 0 ? await contextOf(contextTokens) : undefined;
						reply.usage({ ...(context ? { context } : {}), models: [row] });
					}
				}
				// Its thought: its size while no word of the step came (its calls come next), then its text, as written down.
				const thought = tokenCount(used?.thinking_tokens);
				if (thinkingStarted && thought && conversation && (lead || parent) && typeof s.step_index === 'number') {
					if (lead && wordsOf !== id) {
						reply.thinking?.(thought);
					}
					const transcript = transcriptOf(conversation);
					const written = transcript ? await transcript.waitFor(s.step_index, thoughtWait, token) : undefined;
					if (transcript && !written) {
						thoughtWait = 0;
					}
					const text = agyThoughtOf(written, thought);
					// What was shown of it as it was written: only the rest.
					const shown = lead ? shownThoughts.get(s.step_index) : undefined;
					const rest = !text ? undefined : !shown ? text : text.startsWith(shown) ? text.slice(shown.length) : undefined;
					if (rest) {
						reply.reasoning(rest, parent);
					}
				}
				return;
			}
			if (turn.compact) {
				return;
			}
			// A message to it (a subagent's report, a notice of agy's): its model goes on with it.
			if (s.step_type === 'system_message') {
				if (lead && s.state === 'DONE' && !gotResult) {
					thinkingStarted?.();
				}
				return;
			}
			// A call that starts subagents: each one Breezell's subagent under it, its page following its transcript.
			if (s.step_type === 'subagent') {
				const listed = (s.subagent_info as { subagents?: unknown } | undefined)?.subagents;
				const subagents = Array.isArray(listed) ? listed.filter((sub): sub is Record<string, unknown> => !!sub && typeof sub === 'object') : [];
				const textOf = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
				subagents.forEach((sub, index) => {
					const rowId = subagents.length === 1 ? id : `${id}/${index}`;
					let f = followed.get(rowId);
					if (!f) {
						const role = textOf(sub.role);
						const type = textOf(sub.type_name);
						const prompt = textOf(sub.initial_prompt);
						const input = { ...(role ? { Role: role } : {}), ...(type ? { TypeName: type } : {}), ...(prompt ? { Prompt: prompt } : {}) };
						const view = { kind: 'subagent' as const, description: role ?? type ?? 'Subagent', ...(prompt ? { prompt } : {}), ...(type ? { agentType: type } : {}), background: true };
						f = { id: rowId, input, view, ...(parent ? { parent } : {}), calls: new Map(), ended: false };
						followed.set(rowId, f);
						tell(rowId, 'invoke_subagent', input, 'running', view, parent);
					}
					const conversation = textOf(sub.conversation_id);
					if (conversation && !f.conversation) {
						f.conversation = conversation;
						subagentCalls.set(conversation, rowId);
						const file = run.transcriptOf?.(conversation);
						if (file) {
							f.transcript = new AgyTranscript(file, true);
							follow();
						}
					} else if (AGY_ENDED_STATES.has(String(s.state)) && !f.conversation) {
						// Its call is over and no subagent started.
						endFollowed(f, 'failed');
					}
				});
				// Its call returns at once (its subagents work on): its model goes on, as after any call.
				if (lead) {
					if (!AGY_ENDED_STATES.has(String(s.state))) {
						leadCalls.add(id);
					} else {
						leadCalls.delete(id);
						if (!leadCalls.size && !gotResult) {
							thinkingStarted?.();
						}
					}
				}
				return;
			}
			if (s.step_type !== 'tool') {
				return;
			}
			const info = (s.tool_info && typeof s.tool_info === 'object' ? s.tool_info : {}) as { name?: unknown; parameters?: unknown; output?: unknown; error?: { message?: unknown } };
			const { name, input, mcp } = agyCallOf(typeof s.tool_name === 'string' ? s.tool_name : typeof info.name === 'string' ? info.name : 'tool', info.parameters && typeof info.parameters === 'object' ? info.parameters as Record<string, unknown> : undefined);
			// Breezell renders these calls directly, including its own approval and result cards.
			// Its look at a picture a result saved belongs to that result's card.
			if (runtime ? name.startsWith('mcp_breezell_') || name === 'read_file' : isEditorSubagentCall(name, 'mcp_breezell_')) return;
			if (OWN_TOOLS_OFF.has(name) || UNSHOWN_TOOLS.has(name)) {
				return;
			}
			const view = viewOfCall({ name, input, mcp });
			if (!AGY_ENDED_STATES.has(String(s.state))) {
				if (lead) {
					leadCalls.add(id);
				}
				tell(id, name, input, 'running', view, parent);
				return;
			}
			const failure = info.error && typeof info.error.message === 'string' ? info.error.message : undefined;
			// A call it refused for want of an approval it could not ask for: it ends its turn on it (its result says so).
			const refusal = lead ? agyRefusalOf(failure) : undefined;
			if (refusal?.kind === 'mcp') {
				refusedMcp.add(refusal.target);
			} else if (refusal) {
				refusedOther.add(`${refusal.kind}(${refusal.target})`);
			}
			// A lookup in Breezell's memories: its row says what kind of result and how many, as the call returned them.
			const shown = view?.kind === 'memories' ? memoriesViewOf(view, host.recalled(input)) : view;
			const output = outputOf(info.output);
			if (lead && !failure && !output && typeof s.step_index === 'number') {
				const target = mcp ? `${mcp.server}/${mcp.tool}` : agyTargetOf(input);
				quiet.set(id, { index: s.step_index, name, ...(input ? { input } : {}), ...(shown ? { view: shown } : {}), ...(parent ? { parent } : {}), kind: mcp ? 'mcp' : name, ...(target ? { target } : {}) });
			} else {
				tell(id, name, input, failure ? 'error' : 'done', shown, parent, failure ?? output);
			}
			// Its calls are over: its model is asked again, with what they returned.
			if (lead) {
				leadCalls.delete(id);
				if (!leadCalls.size && !gotResult) {
					thinkingStarted?.();
				}
			}
		};
		const result = (r: Record<string, unknown>) => {
			if (gate) {
				if (gotResult) return;
				try {
					gate.record(r);
				} catch {
					error = RUNTIME_ENDED;
					gotResult = true;
					released = false;
					running.endInput();
					return;
				}
			}
			released = false;
			gotResult = true;
			if (typeof r.conversation_id === 'string' && r.conversation_id) {
				session = r.conversation_id;
			}
			denied = Array.isArray(r.denied_actions) ? r.denied_actions.flatMap(d => d && typeof d === 'object' && typeof (d as { action?: unknown }).action === 'string' ? [(d as { action: string }).action] : []) : [];
			const stoppedByUser = token.isCancellationRequested && (r.status === 'INTERRUPTED' || r.status === 'CANCELED');
			if (r.status !== 'SUCCESS' && !stoppedByUser && !running.stalled) {
				error = firstLine(r.error, 600) ?? `Antigravity CLI ended with ${String(r.status ?? 'an error')}.`;
				apiError = agyApiErrorOf(typeof r.error === 'string' ? r.error : undefined);
			}
			if (turn.compact && !compacted && !stoppedByUser && !token.isCancellationRequested) {
				if (!compactionFailed) {
					compactionFailed = true;
					reply.compaction?.({ phase: 'failed', trigger: 'manual' });
				}
				error ??= 'Antigravity CLI did not compact this conversation.';
			}
			// The turn is told. Its program kept (keepAlive): at rest for the conversation's next turn when the turn went
			// well, once what agy said is told (below); otherwise its input closes, and agy ends.
			keeping = !!kept && !!keep && keep.pool.holds(keep.conversation, kept) && r.status === 'SUCCESS' && !error && !running.stopAsked && !token.isCancellationRequested && agent.alive;
			if (!keeping) {
				running.endInput();
			}
		};
		/** The turn ended well in a kept program: it is left at rest, not ended. */
		let keeping = false;
		let settled = false;
		/** The start of the turn's conversation (agy says it once a program; a kept program's later turns are in it already). */
		const begin = async (conversation: string) => {
			root = conversation;
			session = root;
			reply.session(root);
			// What its session was told of its own MCP servers: kept only when it changed (each write is the plugin's whole state).
			if (!runtime && !turn.compact && run.ownMcpTold && run.ownMcpTold.get(root) !== ownMcp) {
				run.ownMcpTold.set(root, ownMcp);
			}
			// Open agy's SQLite record when reading live thoughts or gen_metadata context breakdown.
			if (thinkingStarted || reply.usage) {
				live ??= run.liveStepsOf?.(root);
			}
			// What its transcript holds already is of the conversation's earlier turns.
			if (thinkingStarted) {
				await transcriptOf(root)?.skipToEnd();
				// Read while its model works: not while its calls run, nor once its answer is over.
				liveTimer ??= live && setInterval(() => {
					if (!readingLive && !gotResult && !leadCalls.size && inFlight === 0 && liveFrom !== undefined) {
						readingLive = true;
						queue = queue.then(readLive).catch(() => undefined).then(() => { readingLive = false; });
					}
				}, run.liveMs ?? AGY_LIVE_MS);
				liveTimer?.unref?.();
			}
		};
		let readingLive = false;
		const failStartup = () => {
			if (settled || released) return;
			error = RUNTIME_FAILURE;
			route.answer = undefined;
			running.stop('stop');
		};
		const guardTimer = started && gate ? setTimeout(failStartup, 45_000) : undefined;
		const finish = () => {
			clearTimeout(guardTimer);
			running.dispose();
			if (liveTimer) {
				clearInterval(liveTimer);
			}
			live?.dispose();
			closeTranscripts();
			if (compactLog) {
				try {
					fs.rmSync(compactLog.local, { force: true });
				} catch {
					void fs.promises.rm(compactLog.local, { force: true }).catch(() => undefined);
				}
			}
			route.answer = undefined;
			if (!keeping || agent.exited) gate?.dispose();
			// A kept program's MCP server stays with it; a program of the turn's own goes with the turn.
			if (!kept) {
				served?.dispose();
			}
		};
		const outcome = (): AgyProgramResult => {
			const failure = error && !token.isCancellationRequested ? error : undefined;
			// Ended for want of approvals (its result says so): the calls it refused, and the kinds it names besides. agy names
			// a call it refused in that step's error, or at times ends the step with nothing: then its calls that ended so and
			// were waiting still are the ones (those of a kind it names; when it names none of theirs, all of them), and their
			// rows say they did not run. Without a refusal they ran.
			const waiting = [...quiet];
			quiet.clear();
			const ofNamedKind = waiting.filter(([, call]) => call.kind === 'mcp' ? denied.includes('mcp') && !refusedMcp.size : denied.includes(call.kind));
			const notRun = new Set((ofNamedKind.length ? ofNamedKind : denied.length ? waiting : []).map(([id]) => id));
			for (const [id, call] of waiting) {
				if (!notRun.has(id)) {
					tell(id, call.name, call.input, 'done', call.view, call.parent, '');
					continue;
				}
				if (call.kind === 'mcp') {
					refusedMcp.add(call.target!);
				} else {
					refusedOther.add(call.target ? `${call.kind}(${call.target})` : call.kind);
				}
				tell(id, call.name, call.input, 'error', call.view, call.parent, AGY_NOT_RUN);
			}
			const mcp = denied.length ? [...refusedMcp] : [];
			const named = denied.length ? [...refusedOther] : [];
			const other = [...new Set([...named, ...denied.filter(action => action === 'mcp' ? !mcp.length : !named.some(n => n.startsWith(`${action}(`)))])];
			return { ...(session ? { session } : {}), ...(failure ? { error: failure } : {}), ...(failure && apiError ? { apiError } : {}), ...(mcp.length || other.length ? { refused: { mcp, other } } : {}) };
		};
		/** Its turn went well: what its subagents wrote last told, the program left at rest for the next turn. */
		const rest = async () => {
			if (settled) {
				return;
			}
			settled = true;
			agent.unlisten(listener);
			await endSubagents(true);
			finish();
			kept!.session = session ?? kept!.session;
			await keep!.pool.release(keep!.conversation, kept!, kept!.session ? keep!.recordOf?.(kept!.session) : undefined).catch(() => undefined);
			resolve(outcome());
		};
		const listener: ChildListener = {
			message: message => {
				running.heard();
				queue = queue.then(async () => {
					if (gate && (gotResult || running.stopAsked || token.isCancellationRequested)) return;
					if (gate && !released) {
						if (error || token.isCancellationRequested || running.stopAsked) return;
						if (message.event === 'init' && typeof message.conversation_id === 'string') {
							gate.start(message.conversation_id, (message.init as { agent?: string } | undefined)?.agent);
							running.write({ event: 'user', message: { content: RUNTIME_PROBE } });
						} else if (message.event === 'step_update') {
							gate.observe(message.step_update as Record<string, unknown>);
						} else if (message.event === 'result') {
							const id = gate.confirm(message.result as Record<string, unknown>);
							clearTimeout(guardTimer);
							await begin(id);
							if (compactLog) await waitForCompactReady(compactLog.local, run.compactWaitMs ?? AGY_COMPACT_READY_MS, token);
							if (!token.isCancellationRequested && agent.alive && !running.stopAsked) {
								gate.verifyFiles();
								released = true;
								running.write(request);
							}
						} else {
							throw new Error(RUNTIME_FAILURE);
						}
						return;
					}
					if (gate && (message.event === 'init' || (message.event === 'step_update' && (message.step_update as { conversation_id?: string })?.conversation_id !== root))) throw new Error(RUNTIME_ENDED);
					if (message.event === 'init' && typeof message.conversation_id === 'string' && message.conversation_id) {
						if (message.conversation_id !== root) {
							await begin(message.conversation_id);
						}
						if (turn.compact && !compactSent) {
							compactSent = true;
							if (compactLog) {
								await waitForCompactReady(compactLog.local, run.compactWaitMs ?? AGY_COMPACT_READY_MS, token);
							}
							if (!token.isCancellationRequested && !settled && agent.alive) {
								running.write(compactMessage);
							}
						}
					} else if (message.event === 'step_update' && message.step_update && typeof message.step_update === 'object') {
						await step(message.step_update as Record<string, unknown>);
					} else if (message.event === 'result' && message.result && typeof message.result === 'object') {
						result(message.result as Record<string, unknown>);
						if (keeping) {
							await rest();
						}
					}
				}).catch(() => {
					if (!gate || gotResult) return;
					if (!released) failStartup();
					else {
						error = RUNTIME_ENDED;
						route.answer = undefined;
						running.stop('stop');
					}
				});
			},
			error: err => {
				if (settled) {
					return;
				}
				settled = true;
				agent.unlisten(listener);
				if (following) {
					clearInterval(following);
				}
				finish();
				reject(err);
			},
			close: code => {
				// Everything it said is told first, its subagents' last steps too.
				void queue.then(async () => {
					if (settled) {
						return;
					}
					settled = true;
					agent.unlisten(listener);
					await endSubagents(!token.isCancellationRequested && !running.stalled && !error && (gotResult || code === 0));
					finish();
					if (gate && !gotResult && !token.isCancellationRequested) error ??= released ? RUNTIME_ENDED : RUNTIME_FAILURE;
					if (!gotResult && !token.isCancellationRequested && !running.stalled && code !== 0) {
						error = error ?? running.exitError('Antigravity CLI', code);
						apiError = apiError ?? agyApiErrorOf(running.lastErrorLine());
					}
					if (turn.compact && !compacted && !compactionFailed && !token.isCancellationRequested) {
						compactionFailed = true;
						reply.compaction?.({ phase: 'failed', trigger: 'manual' });
						error ??= 'Antigravity CLI did not compact this conversation.';
					}
					resolve(outcome());
				});
			},
		};
		agent.listen(listener);
		const request = { event: 'user', message: { content } };
		const compactMessage = request;
		if (turn.compact) {
			// agy emits `init` before reading stdin when resuming a conversation; wait for `init` + Mendel readiness
			// before sending `/compact` so agy expands it as its system slash command rather than literal text.
		} else if (started) {
			if (!gate) running.write(request);
		} else {
			// A kept program says nothing of its conversation at its later turns: its start is set here, before the message.
			queue = queue.then(async () => {
				await begin(kept!.session ?? turn.session!);
				if (!token.isCancellationRequested && !running.stopAsked && agent.alive) {
					gate?.verifyFiles();
					released = true;
					running.write(request);
				}
			}).catch(() => { if (gate) failStartup(); });
		}
	});
}
