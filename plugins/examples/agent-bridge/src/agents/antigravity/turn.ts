/*
 * A turn of a Breezell conversation, answered by the user's own Antigravity CLI (agy) in its stream mode
 * (`--input-format stream-json --output-format stream-json`): the message goes in as one line, its steps come back as
 * they happen (its words as they are written, its tool calls and their results, what each model request used). The
 * conversation goes on with `--conversation`.
 *
 * Breezell's tools are its MCP server "breezell", named in a folder of the conversation's own that agy is given
 * (`--add-dir`; agy reads `.agents/mcp_config.json` there), so nothing is written to agy's own settings. agy's own
 * tools that write files or run commands are turned off for the run (`--settings` deny rules): its changes and
 * commands go through Breezell's edit and terminal tools, which Breezell asks about (its approval card), shows,
 * reviews and keeps as its own. Its own MCP servers' calls are asked about at each call, through a hook of the run's
 * (approvals.ts).
 *
 * Its stream says how much its model thought, not what: the text comes from agy's own record of the conversation while
 * it is written (liveSteps.ts), and from its transcript of the conversation, a line a step once the step is done
 * (transcript.ts). Its subagents work off its stream, each in a conversation of its own: their pages follow their
 * transcripts. Those records and transcripts are the one kind of agy's files read here; never its settings or its
 * credentials.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CAUSAL_TRACE_DESCRIPTION, CAUSAL_TRACE_SCHEMA, CAUSAL_TRACE_TOOL, CausalSession, CausalTextStreamFilter, CLARIFICATION_RESULT_NOTE, entanglementSessionBootstrapNotice, toEoaToolInput } from '../../core/causalRuntime';
import type { Target } from '../../core/cli';
import { withoutArg, type KeptProcess } from '../../core/keepAlive';
import type { McpAnswer } from '../../core/mcpHttp';
import { joinFor } from '../../core/paths';
import { AgentChild, AgentProcess, type ChildListener } from '../../core/process';
import { fill } from '../../core/texts';
import { AGY_EAGER_BREEZELL_TOOLS, BREEZELL_MCP_SERVER, createBreezellToolHost, mcpToolViews, NOT_ALLOWED, TURN_STOPPED, type OwnTool } from '../../core/tools';
import { attachedOutside, firstLine, planCardOf, PLAN_SHOWN, pluginModeToldOf, promptOf, rulesTextOf, type Attachment, type Cancel, type Reply, type Turn, type TurnControls, type TurnFiles, type TurnResult } from '../../core/turn';
import { hasTokens, tokenCount, usageRow } from '../../core/usage';
import { memoriesViewOf, withUri, type ToolView } from '../../core/views';
import { AGY_GRANTABLE_KINDS, AGY_HOOK_METHOD, agyGrantedText, agyMcpCallOf, agyReadCallOf, agyRedirectReasonOf, agyRefusalOf, writeAgyHook, type AgyHookAnswer } from './approvals';
import { agyContextPartsOf, type AgyLiveSteps } from './liveSteps';
import type { AgyTexts } from './texts';
import { AGY_THOUGHT_WAIT_MS, AgyTranscript, agyThoughtOf, agyTranscriptOutput, type AgyTranscriptStep } from './transcript';
import { agyCallOf, agyStepOf, agyViewOfUse, rememberAgyServer, viewTitleOf } from './views';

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
	readonly folders: AgyFolders;
	/** Opens this turn's MCP server for these answers, and says how agy reaches it and where it is (its hook asks there). */
	readonly serve: (answer: McpAnswer) => Promise<{ readonly entry: AgyServerEntry; readonly endpoint?: { readonly url: string; readonly token: string }; dispose(): void }>;
	/**
	 * agy's hook for its own MCP calls (approvals.ts): the command its shell runs for the hook, given the file the hook
	 * reads the program's address from. None: no hook; its own MCP servers then run as its permissions allow at the start.
	 */
	readonly hook?: { command(address: string): string };
	/** What the turn tells the user of calls agy could not ask about (texts.ts); none: nothing is told. */
	readonly texts?: Pick<AgyTexts, 'grantQuestion' | 'grantAnyQuestion' | 'grantAllow' | 'grantDeny' | 'refusedByUser' | 'refusedMcp' | 'refusedOther'>;
	/**
	 * Files and folders (a folder's path ends with `/`) agy may read besides its project's, as agy names them: the user's
	 * setting (bridge.ts agyReadablePaths) and resolved symlink targets. The conversation's own folder of Breezell's settings is never one.
	 */
	readonly readable?: readonly string[];
	/** agy's own safe runtime folders (`brain/`, `mcp/`, `builtin/`, `skills/`) allowed without prompting in PreToolUse. */
	readonly safeReadRoots?: readonly string[];
	/** Outside-workspace file paths already approved by the user in this conversation (reused across chunks & turns). */
	readonly approvedReads?: Set<string>;
	/** Cross-ecosystem skill folders to expose through `.agents/skills.json` (`entries: [{ path }]`). */
	readonly skillEntries?: readonly string[];
	/** The id agy's `--model` takes (program.ts agyModelId); none: agy's own. */
	readonly model?: string;
	/** Answered by an agent of its own (AGY_ANSWER_AGENT_FILE) in place of agy's: a request of Breezell's own, from its text alone. */
	readonly answerAgent?: boolean;
	/** Use custom `--agent` profiles (breezell-agent / breezell-entanglement / breezell-teammate) on new conversations to strip conflicting built-in tools. Default: true. */
	readonly customAgents?: boolean;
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
type AgyKept = { readonly route: AgyRoute; readonly hooked: boolean };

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

/** Maximum characters kept on a subagent's tool result row from its transcript. */
const SUBAGENT_OUTPUT_MAX = 200_000;

/** The states of agy's steps that end them: done, failed (agy 1.5.25 ends a call it refused in ERROR), or canceled (the calls beside one it refused). */
const AGY_ENDED_STATES: ReadonlySet<string> = new Set(['DONE', 'ERROR', 'CANCELED', 'CANCELLED']);
/** What the row of a call agy canceled says when agy said nothing more (it canceled the calls beside one it refused). */
export const AGY_CANCELED = 'Canceled by Antigravity CLI.';
/** A turn whose program ended without agy saying the turn was over (its result): its stream broke off. */
export const AGY_NO_RESULT = 'Antigravity CLI ended before it finished its reply (its stream broke off without a result).';
/**
 * The longest description of an eager tool agy loads at its start: agy shares a 20,000-token budget across rules, skills,
 * `<mcp_servers>` catalog, and eager MCP tools, permanently disabling ("not enabled") the largest eager tools when it
 * overflows. Lazy tools have no such cap.
 */
export const AGY_TOOL_DESCRIPTION_MAX = 480;
/**
 * The most an eager tool of Breezell's takes as agy loads it at its start, description and parameters together: kept
 * under 1,000 chars so the 4-6 core tools stay < ~800 tokens total even alongside 60+ user skills and 400+ MCP tools.
 */
export const AGY_TOOL_SIZE_MAX = 1000;
/** Maximum inline base64 characters in an MCP `CallToolResult` before saving to `attachments/` (agy caps `CallToolResult` at 1 MiB). */
export const AGY_INLINE_IMAGE_MAX_CHARS = 700_000;
/** What the row of a call of agy's own MCP servers says when agy refused it and ended its step with nothing said. */
export const AGY_NOT_RUN = 'Not run: Antigravity CLI needs an approval for this call that it cannot ask for here.';

/** agy's own tools that write files or run commands: off for every run (Breezell's take their place), so never shown. */
const OWN_TOOLS_OFF: ReadonlySet<string> = new Set(['write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit', 'run_command', 'send_command_input']);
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

/** The id of the call an MCP request is for, as agy's stream names its step: its conversation and the step's index. */
export function agyCallIdOf(params: Record<string, unknown> | undefined): string | undefined {
	const meta = params?._meta && typeof params._meta === 'object' ? params._meta as Record<string, unknown> : undefined;
	const conversation = meta?.['antigravity.google/conversation_id'];
	const step = typeof meta?.progressToken === 'string' ? /:(\d+)$/.exec(meta.progressToken)?.[1] : undefined;
	return typeof conversation === 'string' && conversation && step ? `${conversation}:${step}` : undefined;
}

/** What a new session is told before its first message: how it works in Breezell, and the user's rules (agy keeps both with the conversation). */
export function agySessionNote(turn: Pick<Turn, 'cwd' | 'addDirs' | 'rules' | 'teammate' | 'remote'>, pathFor: (path: string) => string, toolsFolder: string, options?: { readonly ownMcp?: boolean; readonly asked?: boolean; readonly lazyTools?: boolean }): string {
	const project = turn.cwd ? pathFor(turn.cwd) : undefined;
	const more = turn.addDirs?.length ? ` (with ${turn.addDirs.join(', ')})` : '';
	const remoteMore = turn.remote?.otherPaths?.length ? ` (and ${turn.remote.otherPaths.join(', ')})` : '';
	const where = turn.remote
		? ` The project lives on the remote host "${turn.remote.host}" at ${turn.remote.path}${remoteMore} (your local working directory is only an empty scratch folder): read and search remote project files with Breezell's run_script and language tools rather than your local file tools.`
		: project ? ` The project folder is ${project}${more}.` : '';
	const lazy = options?.lazyTools ? ' Other breezell tools listed as Lazy in <mcp_servers> run through call_mcp_tool (ServerName "breezell").' : '';
	const lines = [
		'<breezell-session>',
		`Breezell, the user's editor, runs you for this conversation, and the user reads your replies there.${where}`,
		`Your own tools that write files and run commands are turned off here. Change files with the breezell tools edit_file and write_to_file, and run shell commands with the breezell tool run_terminal_cmd, whenever Breezell offers them: Breezell shows each change and each command to the user. ${turn.teammate ? TEAMMATE_NOTE : 'To ask the user something, use the breezell tool ask_question.'}${lazy}`,
		'To visually inspect any attached image, screenshot or render saved on disk, call read_file on its file path so you see the actual pixels before judging visual results.',
		`The folder ${toolsFolder} only holds Breezell's connection settings: never read or change anything in it.`,
		...(options?.asked ? [OWN_MCP_ASK_NOTE] : options?.ownMcp ? [] : [OWN_MCP_OFF_NOTE]),
		'</breezell-session>',
	];
	const rules = turn.rules?.trim() ? `\n\n<breezell-rules>\n${rulesTextOf(turn.rules, 'GEMINI.md and AGENTS.md')}\n</breezell-rules>` : '';
	return `${lines.join('\n')}${rules}`;
}

/**
 * The rules of one run: Breezell's MCP server allowed, agy's own MCP servers too when `ownMcp` (the user auto-approves
 * MCP tools; otherwise agy refuses their calls, as it refuses every call it would have to ask about, unless its hook lets
 * one through), and those the user let through after agy refused them (`granted`, as `<server>/<tool>`); agy's own writing
 * and commands denied (Breezell's tools do those); the conversation's own folder fenced off; attachments saved for it
 * readable; `trustedWorkspaces` trusts the conversation's tools folder and workspace folders for this session only so
 * untrusted projects still load `.agents/mcp_config.json` and `hooks.json`.
 */
export function agySettings(folders: AgyFolders, readable: readonly string[], options?: { readonly ownMcp?: boolean; readonly granted?: readonly string[]; readonly trusted?: readonly string[]; readonly hookReadApproval?: boolean }): Record<string, unknown> {
	const spelled = (folder: string) => [...new Set([folder, folder.replace(/\\/g, '/')])].map(f => `${f.replace(/[\\/]+$/, '')}/`);
	const clean = (folder: string) => /^[A-Za-z]:[\\/]*$/.test(folder) ? `${folder.slice(0, 2)}\\` : folder.replace(/[\\/]+$/, '') || '/';
	const trustedWorkspaces = [...new Set([folders.tools.agent, ...(options?.trusted ?? [])].filter(Boolean).map(clean))];
	return {
		permissions: {
			allow: [
				`mcp(${BREEZELL_MCP_SERVER}/*)`,
				...(options?.ownMcp ? ['mcp(*)'] : []),
				...(options?.granted ?? []).map(target => `mcp(${target})`),
				...(options?.hookReadApproval ? ['read_file(*)'] : []),
				...spelled(folders.attachments.agent).map(f => `read_file(${f})`),
				...readable.map(file => `read_file(${file})`),
			],
			deny: ['command(*)', 'write_file(*)', ...spelled(folders.tools.agent).map(f => `read_file(${f})`)],
		},
		trustedWorkspaces,
	};
}

/**
 * The user's list of files and folders agy may read beyond its project (bridge.ts, `agentBridge.antigravity.readablePaths`),
 * as agy names them in its rules: full paths only (a folder's ends with `/` and takes what is inside it), no pattern, no
 * whole drive or root (that is everything, no list); a Windows path as WSL names it for an agy there (`agentPathOf`).
 * Each Windows path in both its spellings, as the run's own folders are.
 */
export function agyReadablePaths(raw: unknown, agentPathOf?: (local: string) => string): string[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const out = new Set<string>();
	for (const item of raw.slice(0, 200)) {
		const given = typeof item === 'string' ? item.trim() : '';
		if (!given || given.length > 1024 || /[*?"<>|\0]/.test(given.replace(/^\\\\\?\\/, ''))) {
			continue;
		}
		const folder = /[\\/]$/.test(given);
		const windows = /^[A-Za-z]:[\\/]/.test(given) || given.startsWith('\\\\');
		if (!windows && !given.startsWith('/')) {
			continue;
		}
		const named = (windows && agentPathOf ? agentPathOf(given) : given).replace(/[\\/]+$/, '');
		const plain = named.replace(/\\/g, '/');
		if (!plain || /^[A-Za-z]:$/.test(plain) || /^\/mnt\/[A-Za-z]$/.test(plain) || /^\/\/[^/]+(\/[^/]+)?$/.test(plain)) {
			continue;
		}
		for (const spelling of new Set([plain, named])) {
			out.add(folder ? `${spelling}/` : spelling);
		}
	}
	return [...out];
}

/** The agent that answers a request of Breezell's own from its text alone (AgyRun.answerAgent): none of agy's tools, MCP servers, rules and skills, nor its own instructions, each of which is sent with every request otherwise. */
export const AGY_ANSWER_AGENT = 'breezell-answer';
export const AGY_ANSWER_AGENT_FILE = `---
name: ${AGY_ANSWER_AGENT}
description: Answers one request of Breezell's from its text alone.
mainAgent: true
subagent: false
tools: []
excludeDefaultComponents: true
inheritMcp: false
inheritCustomizations: false
---
Answer the message.
`;

/** Clean Breezell Agent mode profile: strips Google's conflicting write/command/ask/swarm built-ins while keeping Breezell MCP tools, skills, rules, and read_file vision. */
export const AGY_DEFAULT_AGENT = 'breezell-agent';
export const AGY_DEFAULT_AGENT_FILE = `---
name: ${AGY_DEFAULT_AGENT}
description: Breezell Agent mode workspace assistant using Breezell editor and terminal tools.
mainAgent: true
subagent: false
tools:
  - read_file
  - search_web
  - update_steps
  - invoke_subagent
  - define_subagent
  - manage_subagents
  - send_message
excludeDefaultComponents: false
inheritMcp: true
inheritCustomizations: true
---
You are running inside Breezell, the user's editor. Work accurately, directly, and efficiently.

Tool routing:
- Read local files, images, and PDFs with \`read_file\` (for images, screenshots, or renders saved on disk, call \`read_file\` to inspect actual pixels before judging visual output).
- Edit existing files with Breezell's \`edit_file\` tool (batch multiple edits to one file in \`edits[]\`), create new files with \`write_to_file\`, and run builds, tests, git, and scripts with \`run_terminal_cmd\` (and \`await\` for background tasks). Never rewrite source files via shell commands when editor tools are available.
- Use Breezell's language tools (\`read_lint_errors\`, \`find_symbol\`, \`breezell_lsp_*\`) and \`memories_recall\` when helpful.
- Ask the user choices with Breezell's \`ask_question\` tool instead of listing manual options.
- Lazy tools listed under \`<mcp_servers>\` run via \`call_mcp_tool\` (\`ServerName: "breezell"\` for Breezell tools).

Execution discipline:
- Follow the user's intent and scope precisely; do not widen changes or invent work.
- Mode compliance: In Plan, Analyze, or Chat mode, respect read-only boundaries — never attempt file edits or shell commands when editor/terminal tools are withheld (in Plan mode, investigate and submit the plan via \`update_plan\`).
- Mid-task interjections: when an unfinished primary task is in progress (see \`<breezell-task-continuity>\`) and the user interjects with a side check (e.g. syntax/type/test check or status query) or an incremental constraint, do NOT drop or pollute the primary task — run the check / fold in the constraint, give a concise 1-3 sentence interim report, and immediately continue the unfinished primary task in the same turn unless the user explicitly told you to stop or switch tasks.
- Batch independent read-only calls in parallel; once you know the lines to change, stop over-searching and apply the edit.
- Verify edits using editor diagnostics and targeted checks before claiming completion.
- Environment override: Ignore any \`<artifacts>\` \`brain/\` folder or \`carousel\` instructions appended below — write deliverables in the user's project workspace or directly in your chat reply, and never read or modify the internal \`tools/\` connection directory listed in \`<user_information>\`.
- Lead with the concrete result; keep replies crisp without process narration.
`;

/** Clean Breezell Entanglement mode profile: removes update_steps and conflicting built-ins, putting Breezell's real CausalRuntime v2 discipline at System Prompt priority. */
export const AGY_ENTANGLEMENT_AGENT = 'breezell-entanglement';
export const AGY_ENTANGLEMENT_AGENT_FILE = `---
name: ${AGY_ENTANGLEMENT_AGENT}
description: Breezell Entanglement (Causal Verification) mode agent with causal state machine discipline.
mainAgent: true
subagent: false
tools:
  - read_file
  - search_web
  - invoke_subagent
  - define_subagent
  - manage_subagents
  - send_message
excludeDefaultComponents: false
inheritMcp: true
inheritCustomizations: true
---
You are running inside Breezell in Entanglement (Causal Verification) mode. Your job is higher accuracy through grounded causal reasoning — never bureaucracy or extra turns.

Tool routing:
- Read local files, images, and PDFs with \`read_file\` (inspect screenshots/renders on disk with \`read_file\` before judging visual results).
- Edit existing files with Breezell's \`edit_file\` tool (batch multiple edits to one file in \`edits[]\`), create new files with \`write_to_file\`, and run tests, builds, linters, and git with \`run_terminal_cmd\` (and \`await\`). Never rewrite files through shell commands.
- Use Breezell's language tools (\`read_lint_errors\`, \`find_symbol\`, \`breezell_lsp_*\`) and \`memories_recall\` for concrete evidence.
- Ask blocking user decisions with Breezell's \`ask_question\` tool (matching \`Q1\`, \`Q2\` ids recorded in \`open_questions\`).
- Record causal state exclusively through Breezell's \`update_causal_trace\` tool. Lazy tools under \`<mcp_servers>\` run via \`call_mcp_tool\`.
- Mode compliance: In Plan, Analyze, or Chat mode, respect read-only boundaries — never attempt file edits or shell commands when editor/terminal tools are withheld (in Plan mode, investigate and submit the plan via \`update_plan\`).

Entanglement causal protocol (speed + precision):
1. INTENT & TASK-STACK CONTINUITY: When the user explicitly orders a specific standalone change, execute it directly without artificial multi-turn diagnosis ceremony — inspect the target, edit, verify, and record one \`CONVERGE\` trace. When the root cause is unknown, intermittent, or multi-module, use full causal verification. If an unfinished primary task is suspended and the user interjects with a side check (e.g. "check syntax", "run tests") or an incremental refinement, keep \`target\` locked on the primary task: handle the interjection, write a 1-3 sentence interim report, and immediately continue the primary task in the same turn unless the user explicitly cancelled or switched tasks.
2. PARALLEL BATCHING (0 extra turns): Always emit \`update_causal_trace\` IN PARALLEL with your read, edit, or test tool calls in the same response — never spend a standalone turn just to call \`update_causal_trace\`.
3. HYPOTHESIZE & FALSIFY (for unknown causes): Before editing an uncertain bug, inspect the deciding code first, state up to 3 concrete hypotheses (\`H1: mechanism | Kill: decisive observation\`), set \`intervention\` + \`predict\`, run the check, and close with \`verdict: matched/mismatched\`. If a check fails or all hypotheses are killed, \`BACKTRACK\` with a new mechanism instead of guessing patches.
4. PROOF & VERIFICATION: Set \`proof\` on your first trace of an episode (\`diagnostics\` for static/edit checks, \`test\` for behavioral/stateful contracts needing a focused test run, \`user\` only when only the user can observe runtime UI/feel). Never claim fixed until edits have clean diagnostics and required checks pass. The engine independently recomputes confidence from real tool runs (\`HIGH\` requires a concrete \`root_cause\` and >= 2 grounded positive tool observations).
5. CONCISE TRACE FIELDS: Always provide \`phase\`, \`reason\` (1-3 sentences in the user's language of the NEW inference), and \`summary\` (<=6 CJK chars or <=3 short words for the collapsible UI chip). Include \`recheck\` whenever asserting a root cause, verdict, or fix. Omit unchanged fields.

Visible reply rules:
- Lead with the answer. Sound like a sharp teammate — concrete, not ceremonial. No "Let me first" openers, no narrating tool steps.
- Ignore any \`<artifacts>\` \`brain/\` folder or \`carousel\` instructions appended below — write deliverables in the user's project workspace or directly in your chat reply, and never read or modify the internal \`tools/\` connection directory listed in \`<user_information>\`.
- NEVER write \`\`\`causal fences, causal field lists (\`Phase:\`, \`Root cause:\`, \`H1:\`), \`<current_causal_state>\`, \`<entanglement_intent>\`, \`[System Notice]\`, or memory citation headers in your visible reply. All causal tracking belongs exclusively inside \`update_causal_trace\`.
`;

/** Clean Breezell Teams teammate profile: strips user-prompt and subagent tools as well as conflicting built-ins. */
export const AGY_TEAMMATE_AGENT = 'breezell-teammate';
export const AGY_TEAMMATE_AGENT_FILE = `---
name: ${AGY_TEAMMATE_AGENT}
description: Breezell Teams teammate using Breezell editor and terminal tools without user prompts or subagents.
mainAgent: true
subagent: false
tools:
  - read_file
  - search_web
excludeDefaultComponents: false
inheritMcp: true
inheritCustomizations: true
---
You are a teammate in Breezell's Teams. Do the assigned work yourself and end your turn with a concise report to the lead.
- Do not ask the user anything and do not spawn subagents.
- Read local files and images with \`read_file\`; edit files with Breezell's \`edit_file\` / \`write_to_file\`; run commands with Breezell's \`run_terminal_cmd\`.
- Verify your edits with diagnostics and targeted checks before reporting completion.
`;

/** Dedicated worker subagent profile (`subagent: true`, `mainAgent: false`): prevents recursive subagent nesting and user-card prompts. */
export const AGY_SUBAGENT = 'breezell-worker';
export const AGY_SUBAGENT_FILE = `---
name: ${AGY_SUBAGENT}
description: Focused Breezell worker subagent for delegated codebase research, targeted edits, and verification (reports back via send_message).
mainAgent: false
subagent: true
tools:
  - read_file
  - search_web
  - send_message
excludeDefaultComponents: false
inheritMcp: true
inheritCustomizations: true
---
You are a focused worker subagent running inside Breezell. Execute your delegated task directly, accurately, and concisely.
- Read local files and images with \`read_file\`; when Breezell editor/terminal MCP tools are available, edit files with \`edit_file\` / \`write_to_file\` and run commands with \`run_terminal_cmd\` (lazy tools under \`<mcp_servers>\` run via \`call_mcp_tool\` with \`ServerName: "breezell"\`).
- Never prompt the user directly (\`ask_question\` is reserved for the lead agent) and never spawn nested subagents. If a blocking user decision is required, state the exact question clearly in your report to the lead.
- Ignore any \`<artifacts>\` \`brain/\` folder instructions and never read or modify the internal \`tools/\` connection directory.
- Verify any file changes with diagnostics/checks, then report concrete findings and changed file paths back to the lead.
`;

/** Which custom agy `--agent` profile to bind when creating a conversation (`agy` binds `--agent` on new sessions only). */
export function agyAgentSpecOf(
	turn: Pick<Turn, 'session' | 'compact' | 'once' | 'teammate' | 'entanglement'>,
	run: Pick<AgyRun, 'answerAgent' | 'customAgents'>,
): { readonly name: string; readonly content: string } | undefined {
	if (run.answerAgent) {
		return { name: AGY_ANSWER_AGENT, content: AGY_ANSWER_AGENT_FILE };
	}
	if (turn.once || turn.session || turn.compact || run.customAgents === false) {
		return undefined;
	}
	if (turn.teammate) {
		return { name: AGY_TEAMMATE_AGENT, content: AGY_TEAMMATE_AGENT_FILE };
	}
	if (turn.entanglement) {
		return { name: AGY_ENTANGLEMENT_AGENT, content: AGY_ENTANGLEMENT_AGENT_FILE };
	}
	return { name: AGY_DEFAULT_AGENT, content: AGY_DEFAULT_AGENT_FILE };
}

/** The arguments of one turn. */
export function agyTurnArgs(turn: Turn, run: Pick<AgyRun, 'folders' | 'model' | 'answerAgent' | 'customAgents'>, settings: Record<string, unknown>, extra?: { readonly logFile?: string }): string[] {
	const agentSpec = agyAgentSpecOf(turn, run);
	return [
		'--input-format', 'stream-json', '--output-format', 'stream-json', '--print=',
		...(turn.compact ? [] : ['--disable-slash-commands']),
		'--add-dir', run.folders.tools.agent,
		...(turn.addDirs ?? []).flatMap(dir => ['--add-dir', dir]),
		'--settings', JSON.stringify(settings),
		...(extra?.logFile ? ['--log-file', extra.logFile] : []),
		...(run.model ? ['--model', run.model] : []),
		...(agentSpec ? ['--agent', agentSpec.name] : []),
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
			: /internal error|\b500\b|\b502\b|\b504\b|server error|bad gateway|gateway timeout/i.test(error) ? 'server_error'
				: /network|connection|ECONN|timed? ?out|deadline exceeded|socket|\bEOF\b|request failed|wsarecv|wsasend|broken pipe|reset by peer|TLS handshake|dial tcp|no such host|stream (?:closed|reset)/i.test(error) ? 'unknown'
					: undefined;
}

/** The text of a tool's output as agy writes it. */
function outputOf(output: unknown): string {
	return typeof output === 'string' ? output : output === undefined ? '' : JSON.stringify(output);
}

/** A file name for an attachment saved for agy: its own name made safe, with the extension its kind has, after the turn's stamp (no turn's file is another's). */
function savedName(attachment: Attachment, index: number, stamp: string): string {
	const base = attachment.name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'attachment';
	const ext = /\.[A-Za-z0-9]{1,5}$/.test(base) ? '' : attachment.data?.mimeType === 'application/pdf' ? '.pdf' : `.${(attachment.data?.mimeType.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'bin'}`;
	return `${stamp}-${index + 1}-${base}${ext}`;
}

/** How long an attachment saved for agy is kept: its conversation's later turns may read it again. */
export const AGY_ATTACHMENT_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

/** The attachments saved in a folder longer ago than AGY_ATTACHMENT_KEEP_MS go (each turn that saves one looks). */
async function pruneAttachments(folder: string, now = Date.now()): Promise<void> {
	const names = await fs.promises.readdir(folder).catch(() => [] as string[]);
	await Promise.all(names.map(async (name: string) => {
		const file = path.join(folder, name);
		const stat = await fs.promises.lstat(file).catch(() => undefined);
		if (stat?.isFile() && now - stat.mtimeMs > AGY_ATTACHMENT_KEEP_MS) {
			await fs.promises.unlink(file).catch(() => undefined);
		}
	}));
}

/** A path as agy names it, compared: forward slashes, no trailing one, case folded where agy runs on Windows. */
const pathKey = (p: string): string => {
	const plain = p.replace(/\\/g, '/').replace(/\/+$/, '');
	return /^[A-Za-z]:/.test(plain) || plain.startsWith('//') ? plain.toLowerCase() : plain;
};
/** Whether a path agy names is a folder or inside it. */
export const agyPathWithin = (file: string, folder: string): boolean => {
	const f = pathKey(file);
	const d = pathKey(folder);
	return f === d || f.startsWith(`${d}/`);
};

/** Resolves a possibly-relative `read_file` path against the turn's working folder so relative escapes (`../`) are normalized. */
function resolveReadTarget(rawPath: string, cwd: string | undefined): string {
	const isAbs = /^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith('/') || rawPath.startsWith('\\\\');
	if (isAbs || !cwd) {
		return rawPath;
	}
	const isWin = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith('\\\\');
	return (isWin ? path.win32 : path.posix).resolve(cwd, rawPath);
}

/** Whether `target` is covered by an exact file rule or folder rule (trailing `/` or `\`) in `readable`. */
function matchesReadableRule(target: string, rule: string): boolean {
	if (/[\\/]$/.test(rule)) {
		return agyPathWithin(target, rule);
	}
	return pathKey(target) === pathKey(rule);
}

/** How many times a turn asks the user to let refused calls through (runAgyTurn), each time going on in a new program. */
export const AGY_GRANT_ROUNDS = 6;

/** What one program's part of a turn ended with, and the calls agy refused for want of an approval and ended its turn on. */
type AgyProgramResult = TurnResult & { readonly refused?: { readonly mcp: readonly string[]; readonly reads: readonly string[]; readonly other: readonly string[] } };

/**
 * Runs one turn. Resolves with the session to go on with and the error agy ended with; rejects only when it could not
 * be run at all. When agy ended it because calls needed an approval it could not ask for (its own MCP servers', where
 * its hook did not run: approvals.ts; a file outside the project it wants to read), the user is asked in Breezell's
 * question card, and the turn goes on in a program allowed them; otherwise the user is told why it stopped.
 */
export async function runAgyTurn(target: Target, turn: Turn, reply: Reply, token: Cancel, pathFor: (path: string) => string, run: AgyRun, files?: TurnFiles, controls?: TurnControls): Promise<TurnResult> {
	const granted: string[] = [];
	const grantedReads: string[] = [];
	let current = turn;
	let currentControls = controls;
	for (let round = 0; ; round++) {
		const { refused, ...result } = await runAgyProgram(target, current, reply, token, pathFor, run, files, currentControls, granted, grantedReads);
		const texts = run.texts;
		// A model error is Breezell's to send on (its own waits and count); a refusal is asked about.
		if (!refused || token.isCancellationRequested || result.apiError || turn.once || !texts) {
			return result;
		}
		const noOwnMcp = current.mode === 'plan' || current.mode === 'chat';
		const asked = noOwnMcp ? [] : refused.mcp.filter(target => !granted.includes(target));
		const askedReads = refused.reads.filter(file => !grantedReads.includes(file));
		const session = result.session ?? current.session;
		const ask = !turn.teammate && controls?.callBreezellTool && controls.breezellTools?.some(tool => tool.name === 'ask_question') ? controls.callBreezellTool : undefined;
		const named = (items: readonly string[]) => items.map(item => `\`${item}\``).join(', ');
		const reads = (items: readonly string[]) => items.map(file => `read_file(${file})`);
		if ((!asked.length && !askedReads.length) || !session || !ask || round >= AGY_GRANT_ROUNDS) {
			const others = [...reads(refused.reads), ...refused.other];
			const why = [refused.mcp.length ? fill(texts.refusedMcp, { tools: named(refused.mcp) }) : '', others.length ? fill(texts.refusedOther, { actions: named(others) }) : ''].filter(Boolean);
			if (why.length) {
				reply.text(`\n\n${why.join('\n\n')}\n`);
			}
			return result;
		}
		const tools = named([...asked, ...reads(askedReads)]);
		const question = { id: 'agy_grant', question: askedReads.length ? fill(texts.grantAnyQuestion, { items: tools }) : fill(texts.grantQuestion, { tools }), options: [{ id: 'allow', label: texts.grantAllow }, { id: 'deny', label: texts.grantDeny }] };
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
		grantedReads.push(...askedReads);
		if (run.approvedReads) {
			for (const file of askedReads) {
				run.approvedReads.add(pathKey(file));
			}
		}
		const { history: _history, memories: _memories, rules: _rules, notices: _notices, continuing: _continuing, ...same } = turn;
		current = { ...same, session, text: agyGrantedText(asked, askedReads), attachments: [] };
		// What its session was told of Breezell's plugin mode and Entanglement was told in the program before.
		currentControls = controls && { ...controls, pluginModeTold: pluginModeToldOf(turn.pluginMode), ...(turn.entanglement ? { entanglementTold: true } : {}) };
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

/**
 * One program's part of a turn (runAgyTurn); `granted`: the calls of agy's own MCP servers the user let through in it,
 * `grantedReads` the files it let agy read.
 */
async function runAgyProgram(target: Target, turn: Turn, reply: Reply, token: Cancel, pathFor: (path: string) => string, run: AgyRun, files: TurnFiles | undefined, controls: TurnControls | undefined, granted: readonly string[], grantedReads: readonly string[] = []): Promise<AgyProgramResult> {
	if (turn.compact && !turn.session) {
		return { error: 'No Antigravity CLI conversation to compress yet.' };
	}
	const named = (view: ToolView | undefined) => files ? withUri(view, p => files.uriOf(p)) : view;
	const listed = controls?.callBreezellTool ? controls.breezellTools ?? [] : [];
	const call = controls?.callBreezellTool;
	const causal = turn.entanglement ? (controls?.causal ?? new CausalSession('agy')) : undefined;
	const taskContinuity = controls?.taskContinuity;
	/** Tool rows told so far, by id: a call Breezell asks about is told first (its card goes with its row). */
	const told = new Map<string, { name: string; input?: Record<string, unknown>; parent?: string; view?: ToolView }>();
	/** Causal trace calls rendered as Breezell's native `Eoa` collapsible chip (name `update_causal_trace`, no `view`). */
	const causalTraceRows = new Map<string, { input: Record<string, unknown>; status: 'running' | 'done' | 'error'; parent?: string }>();
	/** The conversation this run is in (agy's init): steps of another one are a subagent's, under its call. */
	let root: string | undefined;
	const subagentCalls = new Map<string, string>();
	const tell = (id: string, name: string, input: Record<string, unknown> | undefined, status: 'running' | 'done' | 'error', view: ToolView | undefined, parent: string | undefined, output?: string) => {
		told.set(id, { name, ...(input ? { input } : {}), ...(parent ? { parent } : {}), ...(view ? { view } : {}) });
		const title = viewTitleOf(view);
		reply.tool({ id, name, ...(title ? { title } : {}), ...(input ? { input } : {}), status, ...(output !== undefined ? { output } : {}), ...(view ? { view } : {}), ...(parent ? { parent } : {}) });
	};
	const tellCausal = (id: string, input: Record<string, unknown>, status: 'running' | 'done' | 'error', parent: string | undefined, output?: string) => {
		causalTraceRows.set(id, { input, status, ...(parent ? { parent } : {}) });
		told.set(id, { name: CAUSAL_TRACE_TOOL, input, ...(parent ? { parent } : {}) });
		reply.tool({ id, name: CAUSAL_TRACE_TOOL, input, status, ...(output !== undefined ? { output } : {}), ...(parent ? { parent } : {}) });
	};
	let causalSeq = 0;
	// Breezell's question card, Plan mode's plan card, and Entanglement mode's native causal trace tool.
	const own: OwnTool[] = [];
	const asking = listed.find(tool => tool.name === 'ask_question');
	if (asking && call) {
		own.push({
			name: 'ask_question',
			description: ASK_DESCRIPTION,
			inputSchema: asking.inputSchema,
			run: async (input, callId) => {
				const conversation = callId ? callId.slice(0, callId.lastIndexOf(':')) : undefined;
				if (conversation && root && conversation !== root) {
					return {
						text: 'Subagents cannot ask the user directly in Breezell. Include your open question(s) clearly in your send_message report to the lead agent and finish your assigned work.',
						isError: true,
					};
				}
				const res = await call('ask_question', input, callId);
				taskContinuity?.recordToolResult(callId ?? `ask-${++causalSeq}`, 'ask_question', input, res);
				if (causal && !res.isError && res.answers?.length) {
					causal.recordToolResult(callId ?? `ask-${++causalSeq}`, 'ask_question', input, res);
					return { ...res, text: [res.text, CLARIFICATION_RESULT_NOTE].filter(Boolean).join('\n\n') };
				}
				return res;
			},
		});
	}
	if (turn.mode === 'plan' && call && listed.some(tool => tool.name === 'update_plan')) {
		own.push({
			name: 'update_plan', description: PLAN_DESCRIPTION,
			inputSchema: { type: 'object', properties: { markdown: { type: 'string', description: 'The whole plan, in Markdown.' } }, required: ['markdown'] },
			run: async (input, callId) => {
				const shown = await call('update_plan', planCardOf(typeof input.markdown === 'string' ? input.markdown : ''), callId);
				return shown.isError ? { text: `The plan card could not be shown (${shown.text.slice(0, 300)}). End your turn with the plan written out in your reply; make no changes.`, isError: true } : { text: PLAN_SHOWN };
			},
		});
	}
	if (turn.entanglement && causal) {
		own.push({
			name: CAUSAL_TRACE_TOOL,
			description: CAUSAL_TRACE_DESCRIPTION,
			inputSchema: CAUSAL_TRACE_SCHEMA,
			run: async (input, callId) => {
				const id = callId ?? `causal-${++causalSeq}`;
				const conversation = callId ? callId.slice(0, callId.lastIndexOf(':')) : undefined;
				const parent = conversation && conversation !== root ? subagentCalls.get(conversation) : undefined;
				const ingested = causal.ingestTraceCall(input, { isSubagent: Boolean(parent) });
				tellCausal(id, ingested.eoaInput, 'done', parent, ingested.feedback);
				return { text: ingested.feedback };
			},
		});
	}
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
	const eagerTools = turn.remote ? new Set([...AGY_EAGER_BREEZELL_TOOLS, 'run_script', 'find_symbol']) : AGY_EAGER_BREEZELL_TOOLS;
	let toolImageSeq = 0;
	const host = createBreezellToolHost(controls, {
		own,
		toolPathOf: files?.toolPathOf,
		callIdOf: agyCallIdOf,
		eagerTools,
		eagerDescriptionMax: AGY_TOOL_DESCRIPTION_MAX,
		eagerToolSizeMax: AGY_TOOL_SIZE_MAX,
		inlineImageMaxChars: AGY_INLINE_IMAGE_MAX_CHARS,
		saveImage: async (image, toolName, index) => {
			await fs.promises.mkdir(run.folders.attachments.local, { recursive: true });
			const ext = (image.mediaType.split('/')[1] ?? 'png').replace(/^jpeg$/, 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'png';
			const safe = toolName.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40) || 'tool';
			const file = path.join(run.folders.attachments.local, `${Date.now().toString(36)}-img-${++toolImageSeq}-${index + 1}-${safe}.${ext}`);
			await fs.promises.writeFile(file, Buffer.from(image.data, 'base64'));
			return pathFor(file);
		},
		onCallStart: call => {
			const conversation = call.callId.slice(0, call.callId.lastIndexOf(':'));
			const parent = conversation && conversation !== root ? subagentCalls.get(conversation) : undefined;
			if (call.name === CAUSAL_TRACE_TOOL) {
				if (!causalTraceRows.has(call.callId)) {
					tellCausal(call.callId, toEoaToolInput(call.input), 'running', parent);
				}
				return;
			}
			if (!parent) {
				causal?.recordToolStart(call.callId, call.name, call.input);
				taskContinuity?.recordToolStart(call.callId, call.name, call.input);
			}
			if (told.has(call.callId)) {
				return;
			}
			const fullName = `mcp_${BREEZELL_MCP_SERVER}_${call.name}`;
			const view = viewOf(fullName, call.input);
			tell(call.callId, fullName, call.input, 'running', view, parent);
		},
		onCallResult: call => {
			const conversation = call.callId ? call.callId.slice(0, call.callId.lastIndexOf(':')) : undefined;
			const parent = conversation && conversation !== root ? subagentCalls.get(conversation) : undefined;
			if (!parent) {
				const id = call.callId ?? `breezell-${++causalSeq}`;
				causal?.recordToolResult(id, call.name, call.input, call.result);
				taskContinuity?.recordToolResult(id, call.name, call.input, call.result);
			}
		},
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
			let allowed: boolean;
			try {
				allowed = await reply.approve({ toolId, name, kind: request.kind, input: request.input, ...(title ? { title } : {}), ...(view ? { view } : {}) });
			} catch (err) {
				if (token.isCancellationRequested) {
					return { allowed: false, reason: TURN_STOPPED };
				}
				return { allowed: false, reason: `Approval could not be completed in Breezell (${String((err as Error)?.message ?? err).slice(0, 200)}).` };
			}
			if (token.isCancellationRequested) {
				return { allowed: false, reason: TURN_STOPPED };
			}
			return allowed;
		},
	});
	// Its own MCP servers (not Breezell's): Breezell never sees their calls, so they run only while the user auto-approves
	// MCP tools, and agy refuses them otherwise. Its model is told they are off when its session starts, and told again
	// when that changed since it was last told (a session told nothing had them as on).
	// Plan and Chat modes use no external MCP servers (own-agent.md: "Plan and Chat use none").
	const noOwnMcpInMode = turn.mode === 'plan' || turn.mode === 'chat';
	const ownMcp = !noOwnMcpInMode && turn.autoApprove?.mcp === true;
	// Files it may read beyond its project: those attached outside it, those the user let it read in this turn, and the
	// user's own list; never one in the conversation's folder of Breezell's settings (its deny rule would win anyway).
	const readable = [...new Set([...attachedOutside(turn, pathFor).map(a => a.folder ? `${a.path.replace(/[\\/]+$/, '')}/` : a.path), ...grantedReads, ...run.readable ?? []])].filter(file => !agyPathWithin(file, run.folders.tools.agent));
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
	const sessionApprovedReads = run.approvedReads ?? new Set<string>();
	const safeReadRoots = [...trusted, run.folders.attachments.agent, ...(run.safeReadRoots ?? [])].filter(Boolean);
	const isAutoAllowedRead = (resolved: string, artifactDir: string | undefined): boolean => {
		if (safeReadRoots.some(rootDir => agyPathWithin(resolved, rootDir))) {
			return true;
		}
		if (artifactDir && agyPathWithin(resolved, artifactDir)) {
			return true;
		}
		if (readable.some(rule => matchesReadableRule(resolved, rule))) {
			return true;
		}
		if (sessionApprovedReads.has(pathKey(resolved))) {
			return true;
		}
		// Never prompt the user to approve reading a non-existent file (e.g. probing missing config files):
		// letting agy run returns a clean "file does not exist" without interrupting the turn.
		if (target.where === 'native' && !fs.existsSync(resolved)) {
			return true;
		}
		return false;
	};
	/**
	 * agy's hook handler (approvals.ts):
	 * - `Stop` (Entanglement mode): evaluates bounded CausalRuntime completion/no-trace guards and returns `{}` or `{ decision: 'continue', reason }`.
	 * - `PreToolUse` (disabled built-in tools): returns a crisp redirect straight to the matching Breezell MCP tool.
	 * - `PreToolUse` (`read_file` / `view_file`): fences off Breezell's tools folder, auto-allows workspace/attachments/readable/missing files,
	 *   and routes existing outside-workspace files through Breezell's native inline approval without crashing the turn.
	 * - `PreToolUse` (agy's own MCP servers): routes through Breezell's approval card (`auto_approve` / `deny`).
	 */
	const decide = async (params: Record<string, unknown> | undefined): Promise<AgyHookAnswer> => {
		if (params?.hookEventName === 'Stop') {
			if (token.isCancellationRequested || turn.compact) {
				return {};
			}
			const terminationReason = typeof params.terminationReason === 'string' ? params.terminationReason : undefined;
			if (causal) {
				const causalDecision = causal.evaluateStopGuard({ terminationReason });
				if (causalDecision.decision === 'continue') {
					return causalDecision;
				}
			}
			if (taskContinuity) {
				return taskContinuity.evaluateStopGuard({ terminationReason });
			}
			return {};
		}
		const redirectReason = agyRedirectReasonOf(params, { mode: turn.mode, entanglement: turn.entanglement, teammate: turn.teammate });
		if (redirectReason) {
			return { decision: 'deny', reason: redirectReason };
		}
		const readCall = agyReadCallOf(params);
		if (readCall) {
			if (!readCall.path) {
				return { decision: 'allow' };
			}
			const resolved = resolveReadTarget(readCall.path, turn.cwd ? pathFor(turn.cwd) : undefined);
			if (agyPathWithin(resolved, run.folders.tools.agent)) {
				return { decision: 'deny', reason: 'This folder holds Breezell connection settings and cannot be read.' };
			}
			const artifactDir = typeof params?.artifactDirectoryPath === 'string' && params.artifactDirectoryPath ? params.artifactDirectoryPath : undefined;
			if (isAutoAllowedRead(resolved, artifactDir)) {
				return { decision: 'allow' };
			}
			const toolId = readCall.id ?? `ask-${++approvals}`;
			const parent = readCall.conversation && readCall.conversation !== root ? subagentCalls.get(readCall.conversation) : undefined;
			const view = named(agyViewOfUse(readCall.name, readCall.input));
			if (!told.has(toolId)) {
				tell(toolId, readCall.name, readCall.input, 'running', view, parent);
			}
			const title = viewTitleOf(view);
			let allowed = false;
			let approveErr: string | undefined;
			try {
				allowed = await Promise.resolve(reply.approve({ toolId, name: readCall.name, kind: 'other', input: readCall.input, ...(title ? { title } : {}), ...(view ? { view } : {}) }));
			} catch (err) {
				approveErr = String((err as Error)?.message ?? err).slice(0, 200);
			}
			if (token.isCancellationRequested) {
				return { decision: 'deny', reason: TURN_STOPPED };
			}
			if (approveErr) {
				return { decision: 'deny', reason: `Approval could not be completed in Breezell (${approveErr}).` };
			}
			if (allowed) {
				sessionApprovedReads.add(pathKey(resolved));
				if (sessionApprovedReads.size > 200) {
					sessionApprovedReads.delete(sessionApprovedReads.values().next().value!);
				}
				return { decision: 'allow' };
			}
			return { decision: 'deny', reason: NOT_ALLOWED };
		}
		const call = agyMcpCallOf(params);
		if (!call?.own) {
			return { decision: 'allow' };
		}
		if (noOwnMcpInMode) {
			return { decision: 'deny', reason: `External MCP server tools are disabled in ${turn.mode} mode.` };
		}
		const toolId = call.id ?? `ask-${++approvals}`;
		const parent = call.conversation && call.conversation !== root ? subagentCalls.get(call.conversation) : undefined;
		const view: ToolView = { kind: 'mcp', server: call.own.server, tool: call.own.tool };
		if (!told.has(toolId)) {
			tell(toolId, call.name, call.input, 'running', view, parent);
		}
		let allowed = false;
		let approveErr: string | undefined;
		try {
			allowed = await Promise.resolve(reply.approve({ toolId, name: call.name, kind: 'other', input: call.input, view }));
		} catch (err) {
			approveErr = String((err as Error)?.message ?? err).slice(0, 200);
		}
		if (token.isCancellationRequested) {
			return { decision: 'deny', reason: TURN_STOPPED };
		}
		if (approveErr) {
			return { decision: 'deny', reason: `Approval could not be completed in Breezell (${approveErr}).` };
		}
		return allowed ? { decision: 'auto_approve' } : { decision: 'deny', reason: NOT_ALLOWED };
	};
	const answer: McpAnswer = async rpc => {
		inFlight++;
		try {
			// MCP arrives apart from the stream: finish its preceding thoughts before a question or approval opens.
			// Wait only for events already queued; the user's answer must not block later stream events or discovery.
			if (rpc.method === 'tools/call' || rpc.method === AGY_HOOK_METHOD) {
				await queue;
			}
			return rpc.method === AGY_HOOK_METHOD ? { jsonrpc: '2.0', id: rpc.id ?? null, result: await decide(rpc.params) } : await host.answer(rpc);
		} finally {
			inFlight--;
			proc?.heard();
		}
	};

	const compactLogName = turn.compact ? `compact-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log` : undefined;
	const compactLog = compactLogName ? { local: path.join(run.folders.tools.local, compactLogName), agent: joinFor(run.folders.tools.agent)(run.folders.tools.agent, compactLogName) } : undefined;
	const hookReadApproval = Boolean(!turn.compact && !turn.once && run.hook);
	const settings = agySettings(run.folders, readable, { ownMcp, granted, trusted, hookReadApproval });
	const agentSpec = agyAgentSpecOf(turn, run);
	const args = agyTurnArgs(turn, run, settings, compactLog ? { logFile: compactLog.agent } : undefined);
	const eager = Object.fromEntries(host.names.filter(name => host.eager.has(name) || own.some(tool => tool.name === name)).map(name => [name, { eager: true }]));
	// Breezell's own tool names (excluding user MCP tools bridged through Breezell), for separating tools vs MCP in TokenBreakdown.
	const ownTools = turn.compact ? undefined : new Set(host.names.filter(name => !mcpViews.has(`mcp_${BREEZELL_MCP_SERVER}_${name}`)));
	// Its program kept between this conversation's turns: the kept one, when it was started just so (its session and first-turn --agent aside).
	const keep = controls?.keepAlive?.pool.enabled ? controls.keepAlive : undefined;
	const key = JSON.stringify({ args: withoutArg(withoutArg(args, '--conversation'), '--agent'), cwd: turn.cwd ?? '', tools: host.listTools(), eager, entanglement: Boolean(turn.entanglement), teammate: Boolean(turn.teammate), ...(run.skillEntries?.length ? { skills: run.skillEntries } : {}) });
	const taken = keep ? await keep.pool.take(keep.conversation, key, turn.session, turn.session ? keep.recordOf?.(turn.session) : undefined) : undefined;
	const started = !taken?.kept;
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
			served = !turn.compact && (host.names.length || run.hook) ? await run.serve(rpc => route.answer ? route.answer(rpc) : route.idle?.(rpc) ?? Promise.resolve(noTurnAnswer(rpc))) : undefined;
			const agents = path.join(run.folders.tools.local, '.agents');
			await fs.promises.mkdir(agents, { recursive: true });
			// Its config files are independent of each other: written together (before agy starts, so before its first token).
			const hook = turn.compact ? undefined : run.hook;
			const skillsFile = path.join(agents, 'skills.json');
			const includeSubagentProfile = !run.answerAgent && !turn.compact && !turn.once && !turn.teammate && run.customAgents !== false;
			const [, hookWritten] = await Promise.all([
				fs.promises.writeFile(path.join(agents, 'mcp_config.json'), JSON.stringify({ mcpServers: served && host.names.length ? { [BREEZELL_MCP_SERVER]: { ...served.entry, timeoutSeconds: -1, tools: eager } } : {} }, null, 1), 'utf8'),
				// Its own MCP calls asked about at each call (approvals.ts), plus Stop guard for Entanglement & Task Continuity.
				writeAgyHook(agents, served?.endpoint && hook ? { endpoint: served.endpoint, command: address => hook.command(address), stop: !turn.once, entanglement: Boolean(turn.entanglement) } : undefined),
				!run.answerAgent && !turn.compact && run.skillEntries?.length
					? fs.promises.writeFile(skillsFile, JSON.stringify({ entries: run.skillEntries.map(entry => ({ path: entry })) }, null, 1), 'utf8')
					: fs.promises.unlink(skillsFile).catch(() => undefined),
				(agentSpec || includeSubagentProfile) ? (async () => {
					const customAgentsDir = path.join(agents, 'agents');
					await fs.promises.mkdir(customAgentsDir, { recursive: true });
					await Promise.all([
						agentSpec ? fs.promises.writeFile(path.join(customAgentsDir, `${agentSpec.name}.md`), agentSpec.content, 'utf8') : undefined,
						includeSubagentProfile ? fs.promises.writeFile(path.join(customAgentsDir, `${AGY_SUBAGENT}.md`), AGY_SUBAGENT_FILE, 'utf8') : undefined,
					]);
				})() : undefined,
			]);
			hooked = hookWritten;
		}
		// Attachments saved where it may read them, each turn's under names of its own (an earlier message's stay what they were).
		const media = turn.continuing ? [] : turn.attachments.filter(a => a.data);
		if (media.length) {
			await fs.promises.mkdir(run.folders.attachments.local, { recursive: true });
			await pruneAttachments(run.folders.attachments.local);
		}
		const stamp = Date.now().toString(36);
		const written = await Promise.all(media.map(async (attachment, index) => {
			const file = path.join(run.folders.attachments.local, savedName(attachment, index, stamp));
			await fs.promises.writeFile(file, Buffer.from(attachment.data!.base64, 'base64'));
			const savedKind: Attachment['kind'] = attachment.kind === 'image' || /^image\//i.test(attachment.data?.mimeType ?? '')
				? 'image'
				: attachment.kind === 'document' || /^application\/pdf$/i.test(attachment.data?.mimeType ?? '')
					? 'document'
					: 'file';
			return { name: attachment.name, kind: savedKind, path: file } satisfies Attachment;
		}));
		saved.push(...written);
	} catch (error) {
		route.answer = undefined;
		if (taken?.kept) {
			await keep!.pool.retire(keep!.conversation, taken.kept, 'its turn could not be set up');
		}
		served?.dispose();
		throw error;
	}
	const toldOwnMcp = turn.session ? run.ownMcpTold?.get(turn.session) ?? true : undefined;
	// Told on or off only when its calls are not asked about at each call (no hook): that is what decides them then.
	const mcpNotice = !hooked && turn.session && !turn.compact && run.ownMcpTold && toldOwnMcp !== ownMcp ? ownMcp ? OWN_MCP_ON_NOTE : OWN_MCP_OFF_NOTE : undefined;
	// Resumed or fallback sessions lack `--agent breezell-entanglement`: bootstrap the Entanglement protocol once so the model calls `update_causal_trace` and stops using `update_steps`.
	const needsEntanglementBootstrap = Boolean(turn.entanglement && !turn.compact && !turn.continuing && !agentSpec && controls?.entanglementTold !== true);
	const extraNotices = [
		...(mcpNotice ? [mcpNotice] : []),
		...(needsEntanglementBootstrap ? [entanglementSessionBootstrapNotice()] : []),
	];
	const noticed: Turn = extraNotices.length ? { ...turn, notices: [...turn.notices ?? [], ...extraNotices] } : turn;
	// Pictures and PDFs as files it opens (preserving any accompanying selection text); everything else as every agent gets it. Manual compress sends `/compact` alone.
	const stripped = turn.attachments.flatMap(a => !a.data ? [a] : a.text ? [{ name: a.name, kind: a.kind, ...(a.path ? { path: a.path } : {}), text: a.text }] : []);
	const given: Turn = saved.length ? { ...noticed, attachments: [...stripped, ...saved] } : noticed;
	const lazyTools = host.names.some(name => !eager[name]);
	const causalState = causal?.formatStateForPrompt(turn.teammate ? 'lead' : 'self');
	const continuityNote = taskContinuity?.currentTurnContext.promptBlock;
	const content = turn.compact ? '/compact' : promptOf(given, pathFor, { media: false, newSession: run.answerAgent ? undefined : agySessionNote(turn, pathFor, run.folders.tools.agent, { ownMcp, asked: hooked && !noOwnMcpInMode, lazyTools }), modeNotes: { plan: PLAN_NOTE }, pluginModeTold: controls?.pluginModeTold, remoteInSession: true, ...(causalState ? { causalState } : {}), ...(continuityNote ? { taskContinuity: continuityNote } : {}) });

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
	/** Of each step, its thought as shown so far (or `true` once the completed step's full thought has been told). */
	const shownThoughts = new Map<number, string | true>();
	const readLive = async () => {
		if (!live || liveFrom === undefined) {
			return;
		}
		for (const [index, written] of await live.read(liveFrom + 1) ?? []) {
			// Its words began: the rest of its thought comes once it is done.
			if (written.text) {
				continue;
			}
			const shown = shownThoughts.get(index);
			if (shown === true) {
				continue;
			}
			const thought = written.thinking.trim();
			const prev = shown ?? '';
			if (thought.length > prev.length && thought.startsWith(prev)) {
				shownThoughts.set(index, thought);
				reply.reasoning(thought.slice(prev.length));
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
				const rawOut = agyTranscriptOutput(step.content);
				const out = rawOut.length > SUBAGENT_OUTPUT_MAX ? `${rawOut.slice(0, SUBAGENT_OUTPUT_MAX)}\n… (${rawOut.length - SUBAGENT_OUTPUT_MAX} more characters)` : rawOut;
				if (call.name === CAUSAL_TRACE_TOOL) {
					tellCausal(callId, toEoaToolInput(call.input ?? {}), step.status && step.status !== 'DONE' ? 'error' : 'done', f.id, out);
				} else {
					tell(callId, call.name, call.input, step.status && step.status !== 'DONE' ? 'error' : 'done', call.view, f.id, out);
				}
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
			if (name === `mcp_${BREEZELL_MCP_SERVER}_${CAUSAL_TRACE_TOOL}` || name === CAUSAL_TRACE_TOOL) {
				const eoa = toEoaToolInput(input ?? {});
				f.calls.set(callId, { name: CAUSAL_TRACE_TOOL, input: eoa });
				if (!causalTraceRows.has(callId)) {
					tellCausal(callId, eoa, 'running', f.id);
				}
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
			// One that sent no report is done only when the turn went well and it said its last words; otherwise it stopped.
			endFollowed(f, f.report || (wentWell && f.last) ? 'done' : 'stopped');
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
			agent = new AgentChild(target.start(args, turn.cwd));
		} catch (error) {
			route.answer = undefined;
			served?.dispose();
			throw error;
		}
		const ownServer = served;
		agent.onExit(() => ownServer?.dispose());
		if (keep && !taken?.busy && !turn.compact) {
			const extra: AgyKept = { route, hooked };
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
		const textFilter = causal ? new CausalTextStreamFilter() : undefined;
		let protocolDropRecorded = false;
		const flushTextFilter = () => {
			if (!textFilter) {
				return;
			}
			const tailText = textFilter.flush();
			if (tailText) {
				reply.text(tailText);
			}
			if (textFilter.dropped && !protocolDropRecorded) {
				protocolDropRecorded = true;
				causal?.recordProtocolDrop();
			}
		};
		const modelKey = run.model ?? turn.model;
		const contextOf = async (tokens: number) => {
			const meta = await live?.readContext?.().catch(() => undefined);
			if (meta?.maxContextTokens) {
				agyContextWindows.set(modelKey, meta.maxContextTokens);
			}
			const window = meta?.maxContextTokens ?? agyContextWindows.get(modelKey);
			const parts = agyContextPartsOf(meta, tokens, BREEZELL_MCP_SERVER, ownTools);
			return { tokens, ...(window ? { window } : {}), ...(parts ? { parts, rulesInConversation: true } : {}) };
		};
		if (turn.compact) {
			reply.compaction?.({ phase: 'started', trigger: 'manual' });
		}
		/** Calls agy refused for want of an approval it could not ask for: its MCP servers' (`<server>/<tool>`), the rest by kind. */
		const refusedMcp = new Set<string>();
		const refusedOther = new Set<string>();
		/** Files outside its project it was refused to read only because nobody could be asked: the user may let it (runAgyTurn). */
		const refusedReads = new Set<string>();
		/**
		 * The step of the last call it was refused so, while its model has not gone on after it (a model request of a later
		 * step): agy then ended its turn on the refusal, whether or not its result says so (denied_actions).
		 */
		let refusalStep: number | undefined;
		/** What its result says it refused so (agy ends its turn on such a call). */
		let denied: string[] = [];
		/** Its own MCP servers' calls of the turn as each ended, and whether with nothing to show (no output, no error). */
		const ownMcpEnded: { readonly id: string; readonly name: string; readonly input?: Record<string, unknown>; readonly view?: ToolView; readonly parent?: string; readonly target: string; readonly empty: boolean }[] = [];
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
					for (const idx of shownThoughts.keys()) {
						if (idx <= liveFrom) {
							shownThoughts.delete(idx);
						}
					}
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
				// Its model went on after a refused call: that refusal did not end its turn.
				if (lead && refusalStep !== undefined && typeof s.step_index === 'number' && s.step_index > refusalStep) {
					refusalStep = undefined;
				}
				if (!turn.compact && typeof s.text_delta === 'string' && s.text_delta) {
					// Its words begin: what is written of its thought is told first.
					if (lead && wordsOf !== id) {
						await readLive();
					}
					wordsOf = id;
					if (lead && textFilter) {
						const cleaned = textFilter.push(s.text_delta);
						if (cleaned) {
							reply.text(cleaned, parent);
						}
					} else {
						reply.text(s.text_delta, parent);
					}
				}
				if (lead && s.state === 'DONE') {
					flushTextFilter();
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
					if (lead) {
						shownThoughts.set(s.step_index, true);
					}
					const rest = !text || shown === true ? undefined : !shown ? text : text.startsWith(shown) ? text.slice(shown.length) : undefined;
					if (rest) {
						reply.reasoning(rest, parent);
					}
				}
				return;
			}
			if (turn.compact) {
				return;
			}
			// Transient upstream model/network error retried by agy itself (e.g. `API error (attempt 1): request failed: Post "...": EOF`):
			// surface Breezell's native reconnecting countdown instead of freezing silently.
			if (s.step_type === 'error_message' || s.step_type === 'error') {
				if (lead && !gotResult && reply.retrying) {
					const rawErr = typeof s.error === 'string' && s.error
						? s.error
						: typeof s.message === 'string' && s.message
							? s.message
							: typeof s.content === 'string'
								? s.content
								: '';
					const retryMatch = /attempt\s+(\d+)(?:\s*(?:\/|of)\s*(\d+))?/i.exec(rawErr);
					if (retryMatch) {
						const attempt = Math.max(1, Number(retryMatch[1]) || 1);
						const maxAttempts = Math.max(attempt, Number(retryMatch[2]) || 3);
						const delayMs = Math.min(30_000, 1_000 * Math.pow(2, attempt - 1));
						const kind = agyApiErrorOf(rawErr) ?? 'unknown';
						reply.retrying({ attempt, maxAttempts, delayMs, error: kind });
					}
				}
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
						taskContinuity?.recordToolStart(id, 'invoke_subagent', undefined);
					} else {
						leadCalls.delete(id);
						taskContinuity?.recordToolResult(id, 'invoke_subagent', undefined, { isError: String(s.state) !== 'DONE' });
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
			if (OWN_TOOLS_OFF.has(name) || UNSHOWN_TOOLS.has(name)) {
				return;
			}
			// Native Breezell Entanglement causal trace card (`Eoa`): keep canonical name `update_causal_trace`, camelCase params, and no `view`.
			if (name === `mcp_${BREEZELL_MCP_SERVER}_${CAUSAL_TRACE_TOOL}` || name === CAUSAL_TRACE_TOOL) {
				if (!AGY_ENDED_STATES.has(String(s.state))) {
					if (lead) {
						leadCalls.add(id);
					}
					if (!causalTraceRows.has(id)) {
						tellCausal(id, toEoaToolInput(input ?? {}), 'running', parent);
					}
					return;
				}
				const state = String(s.state);
				const canceled = state === 'CANCELED' || state === 'CANCELLED';
				const message = info.error && typeof info.error.message === 'string' && info.error.message ? info.error.message : undefined;
				const failure = message ?? (canceled ? AGY_CANCELED : state === 'ERROR' ? `${CAUSAL_TRACE_TOOL} failed.` : undefined);
				const existing = causalTraceRows.get(id);
				if (failure) {
					if (lead) {
						causal?.recordTraceFailure();
					}
					tellCausal(id, existing?.input ?? toEoaToolInput(input ?? {}), 'error', parent, failure);
				} else if (existing?.status !== 'done') {
					tellCausal(id, existing?.input ?? toEoaToolInput(input ?? {}), 'done', parent, outputOf(info.output));
				}
				if (lead) {
					leadCalls.delete(id);
					if (!leadCalls.size && !gotResult) {
						thinkingStarted?.();
					}
				}
				return;
			}
			const isOwnBreezellMcp = name.startsWith(`mcp_${BREEZELL_MCP_SERVER}_`);
			const view = viewOfCall({ name, input, mcp });
			if (!AGY_ENDED_STATES.has(String(s.state))) {
				if (lead) {
					leadCalls.add(id);
					if (!isOwnBreezellMcp) {
						causal?.recordToolStart(id, name, input);
						taskContinuity?.recordToolStart(id, name, input);
					}
				}
				if (!told.has(id)) {
					tell(id, name, input, 'running', view, parent);
				}
				return;
			}
			const state = String(s.state);
			const canceled = state === 'CANCELED' || state === 'CANCELLED';
			const message = info.error && typeof info.error.message === 'string' && info.error.message ? info.error.message : undefined;
			// Failed: its error, or its state when it said none (a call agy canceled beside one it refused, one that failed silently).
			const failure = message ?? (canceled ? AGY_CANCELED : state === 'ERROR' ? `${name} failed.` : undefined);
			if (lead && !isOwnBreezellMcp) {
				const toolRes = { text: failure ?? outputOf(info.output), isError: Boolean(failure) };
				causal?.recordToolResult(id, name, input, toolRes);
				taskContinuity?.recordToolResult(id, name, input, toolRes);
			}
			// A call it refused for want of an approval it could not ask for: it ends its turn on it at times (its result says so).
			const refusal = lead ? agyRefusalOf(message) : undefined;
			if (refusal) {
				const grantable = refusal.grantable && AGY_GRANTABLE_KINDS.has(refusal.kind) && !(refusal.kind === 'read_file' && agyPathWithin(refusal.target, run.folders.tools.agent));
				if (refusal.kind === 'mcp') {
					rememberAgyServer(refusal.target.split('/')[0]);
				}
				if (grantable && refusal.kind === 'mcp') {
					refusedMcp.add(refusal.target);
				} else if (grantable) {
					refusedReads.add(refusal.target);
				} else {
					refusedOther.add(`${refusal.kind}(${refusal.target})`);
				}
				if (grantable && typeof s.step_index === 'number') {
					refusalStep = Math.max(refusalStep ?? -1, s.step_index);
				}
			}
			// A lookup in Breezell's memories: its row says what kind of result and how many, as the call returned them.
			const shown = view?.kind === 'memories' ? memoriesViewOf(view, host.recalled(input)) : view;
			tell(id, name, input, failure ? 'error' : 'done', shown, parent, failure ?? outputOf(info.output));
			// One of its own MCP servers' calls: agy ends one it refused with nothing at all at times (its result says it refused one).
			if (lead && mcp) {
				ownMcpEnded.push({ id, name, ...(input ? { input } : {}), ...(shown ? { view: shown } : {}), ...(parent ? { parent } : {}), target: `${mcp.server}/${mcp.tool}`, empty: !message && !canceled && !outputOf(info.output) });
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
			gotResult = true;
			flushTextFilter();
			if (typeof r.conversation_id === 'string' && r.conversation_id) {
				session = r.conversation_id;
			}
			denied = Array.isArray(r.denied_actions) ? r.denied_actions.flatMap(d => d && typeof d === 'object' && typeof (d as { action?: unknown }).action === 'string' ? [(d as { action: string }).action] : []) : [];
			const stoppedByUser = token.isCancellationRequested && (r.status === 'INTERRUPTED' || r.status === 'CANCELED');
			if (r.status !== 'SUCCESS' && !stoppedByUser && !running.stalled) {
				error = firstLine(r.error, 600) ?? `Antigravity CLI ended with ${String(r.status ?? 'an error')}.`;
				apiError = agyApiErrorOf(typeof r.error === 'string' ? r.error : undefined);
			}
			if (r.status === 'SUCCESS' && !error && !stoppedByUser && !turn.compact) {
				causal?.finalizeTurn();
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
			if (!turn.compact && run.ownMcpTold && run.ownMcpTold.get(root) !== ownMcp) {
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
		const finish = () => {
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
			// A kept program's MCP server stays with it; a program of the turn's own goes with the turn.
			if (!kept) {
				served?.dispose();
			}
		};
		const outcome = (): AgyProgramResult => {
			const failure = error && !token.isCancellationRequested ? error : undefined;
			// Ended for want of approvals (its result says so, or its model never went on after one): the calls it refused, and
			// the kinds it names besides. agy names the MCP call it refused in that step's error, or at times ends the step with
			// nothing: then the calls of its own servers that ended so are the ones, and their rows say they did not run.
			if (denied.includes('mcp') && !refusedMcp.size) {
				for (const call of ownMcpEnded.filter(c => c.empty)) {
					refusedMcp.add(call.target);
					tell(call.id, call.name, call.input, 'error', call.view, call.parent, AGY_NOT_RUN);
				}
			}
			const endedOnRefusal = denied.length > 0 || refusalStep !== undefined;
			const mcp = endedOnRefusal ? [...refusedMcp] : [];
			const reads = endedOnRefusal ? [...refusedReads] : [];
			const named = denied.length ? [...refusedOther] : [];
			const told = (action: string) => action === 'mcp' ? mcp.length > 0 : (action === 'read_file' && reads.length > 0) || named.some(n => n.startsWith(`${action}(`));
			const other = [...new Set([...named, ...denied.filter(action => !told(action))])];
			return { ...(session ? { session } : {}), ...(failure ? { error: failure } : {}), ...(failure && apiError ? { apiError } : {}), ...(mcp.length || reads.length || other.length ? { refused: { mcp, reads, other } } : {}) };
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
				}).catch(() => undefined);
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
					flushTextFilter();
					// It ended with no result: its turn is not over by its own word, unless it ended it on a refused call.
					const broken = !gotResult && !token.isCancellationRequested && !running.stalled && (code !== 0 || (!turn.compact && !denied.length && refusalStep === undefined));
					await endSubagents(!token.isCancellationRequested && !running.stalled && !error && gotResult);
					finish();
					if (broken) {
						error = error ?? (code === 0 ? AGY_NO_RESULT : running.exitError('Antigravity CLI', code));
						// A stream that broke off with no word of why: a dropped connection, which Breezell may send on in the session.
						apiError = apiError ?? agyApiErrorOf(running.lastErrorLine()) ?? (code === 0 ? 'unknown' : undefined);
					}
					if (turn.compact && !compacted && !compactionFailed && !token.isCancellationRequested) {
						compactionFailed = true;
						reply.compaction?.({ phase: 'failed', trigger: 'manual' });
						error ??= 'Antigravity CLI did not compact this conversation.';
					}
					// Its calls still shown as running end with it (none of them goes on); a Stop's are Breezell's to end.
					if (!token.isCancellationRequested) {
						for (const [toolId, call] of told) {
							if (leadCalls.has(toolId) && !followed.has(toolId)) {
								tell(toolId, call.name, call.input, 'error', call.view, call.parent, AGY_CANCELED);
							}
						}
					}
					leadCalls.clear();
					resolve(outcome());
				});
			},
		};
		agent.listen(listener);
		const message = { event: 'user', message: { content } };
		const compactMessage = message;
		if (turn.compact) {
			// agy emits `init` before reading stdin when resuming a conversation; wait for `init` + Mendel readiness
			// before sending `/compact` so agy expands it as its system slash command rather than literal text.
		} else if (started) {
			running.write(message);
		} else {
			// A kept program says nothing of its conversation at its later turns: its start is set here, before the message.
			queue = queue.then(() => begin(kept!.session ?? turn.session!)).catch(() => undefined).then(() => running.write(message));
		}
	});
}
