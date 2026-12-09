/*
 * A turn of a Breezell conversation answered by one of the user's own command-line agents (Claude Code,
 * Antigravity CLI): what Breezell gives it and takes back, and what is the same for each agent — the message it
 * is sent (the user's words, the attachments, what Breezell remembers, the rules, the notices, the mode) and the
 * plan card it can end with. How each agent is run is its own (agents/<agent>/turn.ts), on what every agent's turn
 * shares: its process (process.ts), its output's lines (lines.ts), Breezell's tools (tools.ts).
 */
import { createHash } from 'node:crypto';
import type { CausalSession } from './causalRuntime';
import type { HandedOverProcesses } from './handOver';
import type { KeptProcesses } from './keepAlive';
import type { ConversationTaskTracker } from './taskContinuity';
import type { ToolView } from './views';

/** A mode a Breezell plugin added (vscode.breezell.AgentPluginMode, kept plain here). */
export type PluginMode = { readonly id: string; readonly plugin: string; readonly title: string; readonly instructions: string };

/** A remote workspace (SSH, tunnel or dev container) bridged through Breezell's remote-capable tools. */
export type RemoteTurnFolder = { readonly host: string; readonly path: string; readonly uri: string; readonly otherPaths?: readonly string[] };

export type Attachment = { readonly name: string; readonly kind: string; readonly path?: string; readonly lines?: readonly [number, number]; readonly text?: string; readonly data?: { readonly mimeType: string; readonly base64: string } };

/** What Breezell gives a turn and takes back (vscode.breezell.AgentTurn / AgentReply, kept plain here for tests). */
export interface Turn {
	readonly model: string;
	readonly text: string;
	/**
	 * What the user attached in Breezell. A file or a folder: its path, the agent opens it. A picture or a PDF: its
	 * bytes, sent with the message (or, for an agent that takes text only, saved as a file it opens). Anything else:
	 * the text Breezell's own model is given of it (a code selection's lines, problems, console or terminal output, a
	 * quoted message, a skill…). None of these: its name only.
	 */
	readonly attachments: readonly Attachment[];
	/**
	 * Breezell's chat mode, as the agent works in it (vscode.breezell.AgentTurn.mode). `plan`: it plans, and its
	 * plan shows as Breezell's plan card; `analyze` and `chat`: it reads and answers, with no tool that changes a
	 * file or runs a command. None or `agent`: as it is set up to work.
	 */
	readonly mode?: 'agent' | 'plan' | 'analyze' | 'chat';
	/** Breezell's Entanglement (Causal Verification) mode is active for this turn (runs CausalRuntime v2 + `update_causal_trace`). */
	readonly entanglement?: true;
	/**
	 * A mode a Breezell plugin added that the user picked for the conversation (vscode.breezell.AgentTurn.pluginMode; none
	 * from a Breezell up to 1.4.697), on `mode`, whose tools and limits it has: its instructions are told to the session as
	 * the mode it works in, once, and again only when they changed or the mode ended (pluginModeNoteOf).
	 */
	readonly pluginMode?: PluginMode;
	/** Breezell's Manual compress: the agent compresses the session's context, and nothing else. */
	readonly compact?: true;
	/**
	 * The user's auto-approve settings for the agent's own calls, which Breezell never sees before they run
	 * (vscode.breezell.AgentTurn.autoApprove; none from a Breezell up to 1.4.68). `mcp`: its own MCP servers' tools.
	 */
	readonly autoApprove?: { readonly mcp: boolean };
	/**
	 * A teammate in Breezell's Teams (vscode.breezell.AgentTurn.teammate; none from a Breezell up to 1.4.694): the agent
	 * asks the user nothing and starts no subagents of its own, as Breezell's own teammates.
	 */
	readonly teammate?: true;
	/**
	 * The user's Stop ends only the lead's turn (vscode.breezell.AgentTurn.keepSubagentsOnStop; none from a Breezell up to
	 * 1.4.699): the agent starts its subagents in the background, and Stop hands its program over as a new message does
	 * (TurnControls.handOver 'stop'), its subagents at work and its own model kept from answering until the next turn.
	 */
	readonly keepSubagentsOnStop?: true;
	/** The folder it works in, as a path of this computer or of WSL. */
	readonly cwd?: string;
	/** Set when the window's workspace is on a remote host (SSH/tunnel/container) and `cwd` is only a local scratch folder. */
	readonly remote?: RemoteTurnFolder;
	readonly session?: string;
	/** The effort level the user picked for the model; none: the agent's own. */
	readonly effort?: string;
	/** The window's other folders, as the agent reaches them: the whole workspace is its to work in. */
	readonly addDirs?: readonly string[];
	/** What was said in the conversation that this session has not seen. */
	readonly history?: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[];
	/** What Breezell remembers that bears on this message: told with it. */
	readonly memories?: string;
	/**
	 * The user's rules in Breezell for this conversation's project. Without `session`: a new session takes them once
	 * (Claude Code in its system prompt, an agent without one in its first message); resuming never repeats them.
	 * With `session`: they changed since the session started (`''`: they were removed), told once with this message.
	 */
	readonly rules?: string;
	/** Breezell's notices for the agent (how commands it ran in Breezell's terminal ended in the background); with an empty `text`, the whole message. */
	readonly notices?: readonly string[];
	/** Going on in `session` after its model request failed (`after`: that error): asked to continue, not told the message again. */
	readonly continuing?: { readonly after: string };
	/**
	 * One request of Breezell's own, no message of a conversation (onceOf): no session, program or usage total of it is
	 * kept. `textOnly`: it is answered from `text` alone.
	 */
	readonly once?: TurnOnce;
}

export type TurnOnce = { readonly textOnly?: true };
/** Whether a turn is one request of Breezell's own: it says so (vscode.breezell.AgentTurn.once), or (a Breezell up to 1.4.6991) its conversation's name does. */
export const onceOf = (turn: { readonly conversationId: string; readonly once?: unknown }): TurnOnce | undefined =>
	turn.once && typeof turn.once === 'object' ? ((turn.once as TurnOnce).textOnly === true ? { textOnly: true } : {}) : turn.conversationId.startsWith('answer:') ? {} : undefined;

export interface Reply {
	/** `parent`: the subagent call whose words they are. */
	text(text: string, parent?: string): void;
	reasoning(text: string, parent?: string): void;
	/** How far a thought whose text the model keeps hidden has gone (its estimate of its tokens). */
	thinking?(tokens: number): void;
	/** Its model began a request whose thought is told after (a Breezell newer than 1.4.68): "Thinking" from now. */
	thinkingStarted?(): void;
	tool(tool: { id: string; name: string; title?: string; input?: Record<string, unknown>; status: 'running' | 'done' | 'error'; output?: string; view?: ToolView; parent?: string }): void;
	session(id: string): void;
	approve(request: { toolId: string; name: string; title?: string; input?: Record<string, unknown>; kind: 'edit' | 'command' | 'other'; reason?: string; view?: ToolView }): PromiseLike<boolean>;
	/** The agent sends a failed model request again by itself, in `delayMs`. */
	retrying?(retry: { attempt: number; maxAttempts: number; delayMs: number; error?: string }): void;
	/** What its model requests used (a Breezell newer than 1.4.65): the context ring, Box › Usage, the reply's tokens. */
	usage?(usage: Usage): void;
	/** The agent compresses its context (a Breezell newer than 1.4.65): Breezell's "Compressing…", then the ring's new size. */
	compaction?(compaction: { phase: 'started' | 'done' | 'failed'; trigger: 'manual' | 'auto'; preTokens?: number; postTokens?: number }): void;
}

export type ModelUsage = { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
export type Usage = { context?: { tokens: number; window?: number; parts?: ContextParts; rulesInConversation?: boolean }; models: ModelUsage[] };
/**
 * What the context holds besides the conversation, in tokens, as the agent counts it (vscode.breezell.AgentContextParts):
 * Breezell counts the rest of `tokens` as the conversation.
 */
export type ContextParts = { systemPrompt?: number; tools?: number; rules?: number; skills?: number; mcp?: number; subagents?: number };

/** One of Breezell's tools an agent may call through this plugin (vscode.breezell.AgentBreezellTool, kept plain here). */
export type BreezellTool = { readonly name: string; readonly inputSchema: unknown; readonly shell?: string; readonly mcpServer?: string; readonly mcpTool?: string; readonly description?: string; readonly loadAtStart?: boolean };
/** What a call of one of them returned (vscode.breezell.AgentBreezellToolResult). */
export type BreezellToolResult = { text: string; isError?: boolean; resultType?: string; count?: number; answers?: readonly { question_id: string; selected: readonly string[] }[]; images?: readonly { mediaType: string; data: string }[] };

/** What Breezell may ask of a turn under way: stopping one of its subagents (its call's id), the turn going on. */
export interface TurnControls {
	stopSubagent?: (toolId: string) => boolean;
	/**
	 * A new message of the user's while the turn's subagents work (vscode.breezell.Agent.handOver): the turn ends without
	 * stopping them, its result naming them (`working`), and its program goes on for the next turn (handOver.ts). False:
	 * it cannot (nothing works in the background), and Breezell stops the turn as before. Set by the turn while it runs.
	 * `stop`: the user's Stop (Turn.keepSubagentsOnStop): the same, and the agent's own model does not answer by itself
	 * meanwhile (its subagents' ends wait for the next turn, as Breezell's own subagents' reports wait for theirs).
	 */
	handOver?: (reason?: 'message' | 'stop') => boolean;
	/** Where a turn ended for a new message leaves its program, with its subagents at work, for the conversation's next turn. */
	handedOver?: { readonly pool: HandedOverProcesses; readonly conversation: string };
	/** One of the plugin's models for a model a message names (claude-haiku-5-5 → haiku): a subagent's, for its page. */
	modelIdOf?: (model: string) => string | undefined;
	/** How long a model response may stay silent before the turn stops as stalled; tests set a shorter one. */
	stallMs?: number;
	/** Breezell's tools to offer the agent in this turn (its memory lookup, its terminal, its edits…), and how to run its calls of them. */
	breezellTools?: readonly BreezellTool[];
	/** Claude Code's own MCP servers (its settings, its plugins, claude.ai's connectors) stay on beside Breezell's. Default: on. */
	ownMcpServers?: boolean;
	/** Its subagents work on the conversation's model and at its effort, whatever the agent would pick for them. Default: off. */
	subagentsFollowModel?: boolean;
	callBreezellTool?: (name: string, input: Record<string, unknown>, toolUseId?: string) => PromiseLike<BreezellToolResult>;
	/**
	 * What each session has used so far, per model, as Claude Code last said it: its totals are the whole session's,
	 * so a turn tells only what it added to them.
	 */
	usageTotals?: { of(session: string): Readonly<Record<string, ModelUsage>> | undefined; keep(session: string, totals: Record<string, ModelUsage>): void };
	/**
	 * The agent's program kept between this conversation's turns (keepAlive.ts), while the user turned that on; none: a
	 * program a turn. `recordOf`: where the agent keeps a session's record, as this computer reaches it (a kept program
	 * is not gone on with once that changed by something else).
	 */
	keepAlive?: { readonly pool: KeptProcesses; readonly conversation: string; readonly recordOf?: (session: string) => string | undefined };
	/** What the session in `turn.session` was told of Breezell's plugin mode (pluginModeToldOf), as kept with the plugin; none: nothing. */
	pluginModeTold?: string;
	/** Cross-ecosystem smart skill folders and symlink realpath read directories prepared for this run (skills.ts). */
	skillDirs?: { readonly addDirs?: readonly string[]; readonly readDirs?: readonly string[] };
	/** Plugin-side CausalRuntime v2 controller active during Entanglement mode turns (causalRuntime.ts). */
	causal?: CausalSession;
	/** Per-conversation primary task stack & mid-task interjection controller (taskContinuity.ts). */
	taskContinuity?: ConversationTaskTracker;
	/** True when `turn.session` was already given Entanglement instructions (new session system prompt or bootstrap notice). */
	readonly entanglementTold?: boolean;
}

/** The files the agent names, as Breezell reaches them: their URIs, and (for a Write it asks about) their text now. */
export interface TurnFiles {
	uriOf(path: string): string | undefined;
	textOf(path: string): Promise<string | undefined>;
	/**
	 * A path the agent names, as Breezell's own tools take it, when that is not the agent's own spelling: an agent in
	 * WSL working on a folder of this computer names `/mnt/c/…`, which Breezell's window knows as `C:\…`. Undefined: as it is.
	 */
	toolPathOf?(path: string): string | undefined;
}

export interface Cancel {
	readonly isCancellationRequested: boolean;
	onCancellationRequested(listener: () => void): { dispose(): void };
}

/** What a turn ends with: the session to go on with, the error the agent ended with, its last record, the kind of model error. */
export type TurnResult = { session?: string; error?: string; entry?: string; apiError?: string; /** Ended for a new message (TurnControls.handOver): the subagent calls that go on working. */ working?: string[] };

/** After asking it to stop, how long the agent may take before its process is ended. */
export const STOP_GRACE_MS = 3000;

/** The effort levels Breezell's model menu offers. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = typeof EFFORTS[number];

export const firstLine = (value: unknown, max = 160): string | undefined => {
	if (typeof value !== 'string') {
		return undefined;
	}
	const line = value.split(/\r?\n/).map(l => l.trim()).find(Boolean);
	return line ? (line.length > max ? `${line.slice(0, max - 1)}…` : line) : undefined;
};

/** Normalized MIME type for multimodal blocks (`image/jpg` -> `image/jpeg`). */
export const normalizedMediaType = (mimeType: string): string => mimeType.trim().toLowerCase().replace(/^image\/jpg$/, 'image/jpeg');

/** Pictures and PDFs whose bytes go with the message (Claude Code takes them as image and document blocks). */
export function sentWithMessage(attachments: readonly Attachment[]): Attachment[] {
	return attachments.filter(a => {
		if (!a.data) {
			return false;
		}
		const mime = normalizedMediaType(a.data.mimeType);
		return ((a.kind === 'image' || a.kind === 'file') && /^image\/(png|jpeg|gif|webp)$/.test(mime))
			|| ((a.kind === 'document' || a.kind === 'file') && mime === 'application/pdf');
	});
}

/** How one agent takes its message, beyond what every agent gets. */
export interface PromptOptions {
	/** Pictures and PDFs go with the message as blocks of their own (sentWithMessage). Off: an agent that takes text only. Default: on. */
	readonly media?: boolean;
	/**
	 * What a new session (no `session`) is told before the message: what an agent without a system prompt of its own
	 * for Breezell would find there (how it works in Breezell, the user's rules). Never with `continuing`.
	 */
	readonly newSession?: string;
	/** A note for the message in these modes, besides Breezell's own for Analyze and Chat (modeNoteOf). */
	readonly modeNotes?: Partial<Record<NonNullable<Turn['mode']>, string>>;
	/** What the session was told of Breezell's plugin mode (TurnControls.pluginModeTold): a change is told with this message. */
	readonly pluginModeTold?: string;
	/** True when `newSession` already explained a remote workspace (`Turn.remote`). */
	readonly remoteInSession?: boolean;
	/** Dynamic `<current_causal_state>` block injected on Entanglement turns when an episode has state. */
	readonly causalState?: string;
	/** Dynamic `<breezell-task-continuity>` block injected when a mid-task interjection occurs over an unfinished primary task. */
	readonly taskContinuity?: string;
}

/** Instructions for a new session working on a remote SSH/container workspace through Breezell's remote tools. */
export function remoteWorkspaceNoteOf(remote: RemoteTurnFolder): string {
	const more = remote.otherPaths?.length ? ` (and ${remote.otherPaths.join(', ')})` : '';
	return [
		'<breezell-remote>',
		`This workspace lives on the remote host "${remote.host}" at ${remote.path}${more}, not in your local working directory.`,
		`Your own local file tools see only this computer, not the remote machine. Operate on the remote workspace exclusively through Breezell's tools with remote POSIX paths under ${remote.path}: read and search files with run_script (tools.read, tools.read_slices, tools.grep_search, tools.glob_search, tools.browse_folder_tree) and Breezell's language tools (find_symbol, read_lint_errors, breezell_lsp_*), edit and create files with edit_file and write_to_file, and run commands on the remote host with run_terminal_cmd.`,
		'</breezell-remote>',
	].join('\n');
}

/**
 * What the user sends, with the attachments named so the agent can read them where they are, after what was
 * said in the conversation that its session has not seen.
 */
export function promptOf(turn: Turn, pathFor: (path: string) => string, options: PromptOptions = {}): string {
	// Going on after a failed model request: its session has the message and what was done so far.
	if (turn.continuing) {
		const after = turn.continuing.after.split(/\r?\n/)[0].trim().slice(0, 300);
		return `Your previous request to the model failed before you finished${after ? ` (${after})` : ''}. Continue the task from where you stopped. Do not start over, and do not repeat steps that are already done.`;
	}
	const withMessage = options.media === false ? [] : sentWithMessage(turn.attachments);
	const fileHint = (a: Attachment): string => options.media === false && a.kind === 'image'
		? ' (attached image — call read_file on this path to view its pixels)'
		: options.media === false && a.kind === 'document'
			? ' (attached PDF — call read_file on this path to read it)'
			: '';
	const files = turn.attachments.filter(a => a.path && !a.text && !withMessage.includes(a)).map(a => `- ${a.kind === 'folder' ? 'Folder' : 'File'}: ${pathFor(a.path!)}${fileHint(a)}`);
	const sent = withMessage.map(a => `- ${normalizedMediaType(a.data!.mimeType) === 'application/pdf' ? 'PDF' : 'Image'}: ${a.name} (with this message)`);
	// Neither a path to open, nor sent, nor told as text (a video, a kind the agent does not take, one too large): its name.
	const others = turn.attachments.filter(a => !a.text && !withMessage.includes(a) && !a.path).map(a => `- ${a.name} (${a.kind}, not passed on)`);
	const lines = [...files, ...sent, ...others];
	// Code selections, problems, console output and the like, as Breezell's own model is given them: with the agent's paths.
	const texts = turn.attachments.filter(a => a.text).map(a => a.path ? a.text!.split(a.path).join(pathFor(a.path)) : a.text!);
	const remembered = turn.memories?.trim()
		? `\n\n<breezell-memories>\nWhat Breezell remembers that may bear on this message (notes from earlier work: check them against the code before relying on them):\n\n${turn.memories.trim()}\n</breezell-memories>`
		: '';
	// The rules changed while the session went on: the agent keeps the ones it started with, so this message says the new ones.
	const rulesChange = turn.session && turn.rules !== undefined
		? turn.rules.trim()
			? `<breezell-rules>\nThe user changed their rules in Breezell. These replace the Breezell rules you were given at the start of this conversation:\n\n${turn.rules.trim()}\n</breezell-rules>`
			: '<breezell-rules>\nThe user removed their rules in Breezell: the Breezell rules you were given at the start of this conversation no longer apply.\n</breezell-rules>'
		: '';
	const notices = turn.notices?.map(notice => notice.trim()).filter(Boolean) ?? [];
	const noticed = notices.length ? `<breezell-notices>\nFrom Breezell, not from the user:\n\n${notices.join('\n\n')}\n</breezell-notices>` : '';
	const text = turn.text.trim() ? turn.text : 'No new message from the user. Breezell has news of commands you ran in its terminal:';
	const modeNote = (turn.mode && options.modeNotes?.[turn.mode]) || modeNoteOf(turn.mode);
	const pluginModeNote = pluginModeNoteOf(turn, options.pluginModeTold);
	const causalState = !turn.compact && options.causalState?.trim() ? options.causalState.trim() : '';
	const taskContinuity = !turn.compact && options.taskContinuity?.trim() ? options.taskContinuity.trim() : '';
	const remoteNote = !turn.session && !turn.compact && turn.remote && !options.remoteInSession ? remoteWorkspaceNoteOf(turn.remote) : '';
	const message = [(lines.length ? `${text}\n\nAttached in Breezell:\n${lines.join('\n')}` : text), ...texts, remoteNote, remembered.trim(), rulesChange, pluginModeNote, taskContinuity, causalState, noticed, modeNote].filter(Boolean).join('\n\n');
	const preface = !turn.session && options.newSession?.trim() ? `${options.newSession.trim()}\n\n` : '';
	if (!turn.history?.length) {
		return `${preface}${message}`;
	}
	const said = turn.history.map(entry => `[${entry.role === 'user' ? 'User' : 'Assistant'}]\n${entry.text}`).join('\n\n');
	return `${preface}Earlier in this Breezell conversation, in messages you have not seen (oldest first):\n\n${said}\n\n---\nThe user's new message:\n\n${message}`;
}

/**
 * The files and folders the user attached from outside the folders the agent works in, as the agent names them: the
 * user gave them, so it may open them without asking (each agent writes its own rules for them). None when it goes on.
 */
export function attachedOutside(turn: Turn, pathFor: (path: string) => string): { readonly path: string; readonly folder: boolean }[] {
	const comparable = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
	const roots = [turn.cwd, turn.cwd && pathFor(turn.cwd), ...(turn.addDirs ?? [])].filter((dir): dir is string => !!dir).map(comparable);
	const remoteRoots = turn.remote ? [turn.remote.path, ...(turn.remote.otherPaths ?? [])].map(p => p.replace(/\/+$/, '')) : [];
	const out: { path: string; folder: boolean }[] = [];
	for (const attachment of turn.continuing ? [] : turn.attachments) {
		if (!attachment.path || attachment.lines || (attachment.text && !attachment.data) || (attachment.kind !== 'file' && attachment.kind !== 'folder' && attachment.kind !== 'image' && attachment.kind !== 'document')) {
			continue;
		}
		if (remoteRoots.some(root => attachment.path === root || attachment.path!.startsWith(`${root}/`))) {
			continue;
		}
		const at = pathFor(attachment.path);
		if (!roots.some(root => comparable(at) === root || comparable(at).startsWith(`${root}/`))) {
			out.push({ path: at, folder: attachment.kind === 'folder' });
		}
	}
	return out;
}

/** A line for the message in a mode that changes nothing: its tools for changes are off, and it should not try. */
export function modeNoteOf(mode: Turn['mode']): string {
	return mode === 'analyze' ? 'Breezell is in Analyze mode for this message: read, search and answer. Make no changes and run no commands.'
		: mode === 'chat' ? 'Breezell is in Chat mode for this message: answer in the conversation. Make no changes and run no commands.'
			: '';
}

/** A plugin mode as Breezell gave it, checked (an older or a changed Breezell may send something else); none: not one. */
export function pluginModeOf(value: unknown): PluginMode | undefined {
	const mode = value as Partial<Record<keyof PluginMode, unknown>> | null | undefined;
	return mode && typeof mode === 'object' && typeof mode.id === 'string' && typeof mode.title === 'string' && typeof mode.instructions === 'string' && mode.instructions.trim()
		? { id: mode.id, plugin: typeof mode.plugin === 'string' ? mode.plugin : '', title: mode.title, instructions: mode.instructions }
		: undefined;
}

/** Mode id and sentinel marker for Agent Bridge's own cross-window Entanglement mode (`modes/entanglement.md`). */
export const AGENT_BRIDGE_ENTANGLEMENT_MODE_ID = 'entanglement';
export const AGENT_BRIDGE_ENTANGLEMENT_MODE_MARKER = '<!-- agent-bridge:entanglement-mode -->';

/** True when `mode` is Agent Bridge's own Entanglement mode (reliably forwarded per-thread across all windows & background projects). */
export function isAgentBridgeEntanglementMode(mode: PluginMode | undefined): boolean {
	return Boolean(mode && mode.id === AGENT_BRIDGE_ENTANGLEMENT_MODE_ID && mode.instructions.includes(AGENT_BRIDGE_ENTANGLEMENT_MODE_MARKER));
}

/** What a session is told of a plugin mode, in short ('' for none): told again only when this changes. */
export function pluginModeToldOf(mode: PluginMode | undefined): string {
	return mode ? createHash('sha1').update(JSON.stringify([mode.plugin, mode.id, mode.title, mode.instructions])).digest('hex').slice(0, 16) : '';
}

/**
 * Breezell's plugin mode for the message, when the session has not been told it as it is now: a new session in one,
 * one whose mode changed, or one whose mode ended (a session told nothing was told none). Within the limits of `mode`
 * (its tools are still that mode's) and the user's rules.
 */
export function pluginModeNoteOf(turn: Pick<Turn, 'pluginMode' | 'session' | 'continuing' | 'compact'>, told: string | undefined): string {
	if (turn.continuing || turn.compact) {
		return '';
	}
	const before = turn.session ? told ?? '' : '';
	const now = pluginModeToldOf(turn.pluginMode);
	if (now === before) {
		return '';
	}
	const mode = turn.pluginMode;
	if (!mode) {
		return '<breezell-mode>\nThe user left the mode a Breezell plugin added: the instructions you were given for it no longer apply.\n</breezell-mode>';
	}
	const from = mode.plugin ? ` from the Breezell plugin ${mode.plugin}` : '';
	const replaces = before ? ' It replaces the Breezell mode you were given earlier in this conversation.' : '';
	return `<breezell-mode>\nThe user is in "${mode.title}", a mode${from}, for this conversation.${replaces} Follow its instructions from now on, within the limits of Breezell's mode and the user's rules:\n\n${mode.instructions.trim()}\n</breezell-mode>`;
}

/** The user's Breezell rules, as a new session is told them. */
export function rulesTextOf(rules: string, standsFor: string): string {
	return `The user set these rules in Breezell, the editor this conversation runs in, for this project. Follow them as you follow the instructions in ${standsFor}.\n\n${rules.trim()}`;
}

/**
 * An agent's plan, as Breezell's plan card takes it: its title (the first heading), the plan itself, and its steps
 * for the card's to-dos (the numbered lines, else the bulleted ones outside a Context section, else the sections),
 * at least one.
 */
export function planCardOf(markdown: string): { title?: string; markdown: string; plan: { step: string }[] } {
	const lines = markdown.split(/\r?\n/);
	const heading = lines.map(line => /^#\s+(.+)$/.exec(line.trim())?.[1]).find(Boolean);
	const title = heading?.replace(/^plan\s*:\s*/i, '').trim();
	const plain = (text: string) => text.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim().slice(0, 240);
	let section = '';
	const numbered: string[] = [];
	const bulleted: string[] = [];
	const sections: string[] = [];
	for (const line of lines) {
		const sub = /^#{2,3}\s+(.+)$/.exec(line.trim());
		if (sub) {
			section = sub[1].trim();
			if (!/^(context|overview|summary|background|verification|testing|notes?)\b/i.test(section)) {
				sections.push(plain(section));
			}
			continue;
		}
		const aside = /^(context|overview|background)\b/i.test(section);
		const number = /^(\d+)[.)]\s+(.+)$/.exec(line);
		if (number) {
			numbered.push(plain(number[2]));
		} else if (!aside && /^[-*]\s+(.+)$/.test(line)) {
			bulleted.push(plain(line.replace(/^[-*]\s+/, '')));
		}
	}
	const steps = (numbered.length ? numbered : bulleted.length ? bulleted : sections).filter(Boolean).slice(0, 30);
	return { ...(title ? { title } : {}), markdown, plan: (steps.length ? steps : [title || 'Carry out the plan']).map(step => ({ step })) };
}

/** What the agent is told when its plan went to Breezell's plan card: its turn ends there. */
export const PLAN_SHOWN = 'Breezell shows your plan to the user as a plan card. End your turn now with one short line and make no changes: the user chooses Execute to have you carry it out, or tells you what to change.';
