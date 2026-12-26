/*
 * Breezell's own tools as an agent's MCP server ("breezell"): which of them an agent is offered and what it is
 * told of each, and the answers to its MCP requests (initialize, tools/list, tools/call). The same for every
 * agent; how the messages travel is the agent's: Claude Code's stdio control channel (its mcp_message requests),
 * Antigravity CLI's own MCP connection to this plugin (mcpHttp.ts).
 */
import { randomUUID } from 'node:crypto';
import type { BreezellTool, BreezellToolResult, TurnControls } from './turn';
import type { ToolView } from './views';

/** The MCP server this plugin hosts for an agent in a turn (its tools are Breezell's). */
export const BREEZELL_MCP_SERVER = 'breezell';

/** These editor tools already have a live row, a model card and a result in Breezell. */
const SUBAGENT_TOOLS = new Set(['spawn_subagent', 'message_subagent', 'read_subagent', 'close_subagent']);
export const isEditorSubagentCall = (name: string, prefix = ''): boolean =>
	name.startsWith(prefix) && SUBAGENT_TOOLS.has(name.slice(prefix.length));

/** What an agent is told of Breezell's tools (a description of each; their parameters come from Breezell). */
export const BREEZELL_TOOL_DESCRIPTIONS: Readonly<Record<string, string>> = {
	memories_recall: 'Look up what Breezell remembers for this user and project: notes and decisions from earlier conversations, lessons learned, records of past runs. Use it when earlier work may bear on the task (conventions, past fixes, what the user asked for before). A lookup lists matches by title with their ids; open the ones you need in full with ids.',
	run_terminal_cmd: 'Run a shell command in Breezell\'s terminal, the one the user watches: it shows the command and its output as it runs, and the user can open the terminal or stop the command. This is the only way to run shell commands here: use it for builds, tests, git, scripts and servers, not to read, search or change files. A file that a command or its temporary_script rewrites (sed, a heredoc, a Python script) shows no change in the editor: the user can neither review nor undo it (the project\'s own formatters and generators are fine). Write each command for the shell named below. It starts in the project folder; give cwd to run elsewhere, not a cd. A command still running after block_until_ms (default 30 s, longer while it keeps printing) moves to the background and the result says so with its terminal id: check on it or stop it with await, or go on with other work. Start servers and watchers (dev servers, npm run dev / start, watch modes) with purpose "serve" and no block_until_ms: they go to the background at once and the result shows their startup output (the address); never wait on one for it to end. When a background command ends, Breezell tells you in a later message.',
	await: 'Wait on a command that run_terminal_cmd moved to the background (task_id: its terminal id). Returns when the command ends, when its output matches pattern, or after block_until_ms, with what it printed. stop: true stops the command instead.',
	edit_file: 'Change a file through Breezell, the user\'s editor: the change shows there for the user to keep or undo, and the result lists the problems (lint and type errors) the file has afterwards. Replace old_string with new_string: exact text from the file, its indentation included, that matches once (or set replace_all). For several changes to one file, pass them in edits[], applied in order, all or none; for changes to several files, make one call for each, all in one response. uri: the file\'s full path, with forward slashes.',
	write_to_file: 'Create a new file through Breezell, the user\'s editor, with its whole content: the user can keep or undo it there, and the result lists the problems the file has. It does not replace a file that exists: change those with edit_file. uri: the file\'s full path, with forward slashes.',
	run_script: 'Make many of Breezell\'s tool calls in one call, as a short JavaScript program: changes already known across about 5 or more files, 8 or more repeated operations, or a search whose results go straight into edits and need not come back to you. For fewer, call the tools themselves, several in one response: a change to one file, however many replacements it takes, is one edit_file call with edits[], also when the changes before it were a batch. Use it rather than a shell or Python script that rewrites files: each file it changes shows in the editor for the user to keep or undo, and the result lists the problems the changes brought.\n\nscript is the body of an async function: await works at its top, return gives you its result as JSON, console.log its output (print counts and what failed, not whole files). It runs in a sandbox with nothing but the tools object: no shell, file system, network, import or require. Put exact text (what edits find and write) in data, [{ name, text }], read as data.name: there it needs no escaping.\n\nEach call is awaited and throws when it fails: catch per item, collect the failures and return them.\n- tools.read({ path, offset?, limit? }) → { content, totalLines, windowStart, windowEnd, truncated, contentHash? }: the text as it is now, with LF line ends and no line numbers; a whole file in one call (only while truncated, go on from windowEnd + 1).\n- tools.read_slices({ line_ranges: ["path:10-40,120-160"] }) → { files: [{ path, totalLines, slices: [{ startLine, endLine, content }], error? }] }: parts of up to 30 files.\n- tools.grep_search({ pattern, path?, glob?, output_mode?, head_limit? }) → text, empty when nothing matches.\n- tools.glob_search({ pattern, path?, max_results? }) → { files, truncated }; tools.browse_folder_tree({ path, depth? }) → { entries: [{ name, isDirectory }], hasNextPage }.\n- tools.edit_file({ path, edits: [{ old_string, new_string, replace_all? }], dry_run? }) → { editsApplied, added, removed, skippedEdits?, noop? }: as edit_file itself, all or none for a file; dry_run: true checks and writes nothing. For a file the script read and changed as a whole: tools.edit_file({ path, content, expected_hash: contentHash }).\n- tools.write_to_file({ path, content }): a new file, its folders made too.\n\nRun independent reads and searches with Promise.all; edits to different files may run at once. Dry-run first when you are not sure that the edits match. At most 1000 calls, 120 seconds (timeout_seconds up to 600). A script that only reads and searches runs without asking.',
	// Breezell's language tools: its language servers, as the user's editor has them (a tree-sitter index for a language
	// with no server, or one still starting). Read-only, in every mode.
	read_lint_errors: 'The problems the user\'s editor reports for a file now (type errors, lint errors and warnings from Breezell\'s language servers and linters), as the user sees them. uri: the file\'s full path, with forward slashes.',
	find_symbol: 'Find classes, functions, methods, types, variables and other symbols by name across the project, through Breezell\'s language servers: a fuzzy match on the name (kind_filter narrows it, e.g. "Function" or "Class,Interface"). Each result gives its file, line and container. Use it before a text search when you look for something by its name.',
	breezell_lsp_find_definition: 'Where a symbol is defined, through Breezell\'s language servers, as the editor\'s Go to Definition finds it: give a file where the symbol is used and its name, and line when the name appears more than once in that file. Use it instead of searching for the definition by text.',
	breezell_lsp_find_references: 'Every place a symbol is used, through Breezell\'s language servers, as the editor\'s Find All References lists them: give a file where the symbol is used or defined and its name, and line when the name appears more than once there. Real references only, not text matches of the name; include_declaration: false leaves the declaration out.',
	breezell_lsp_call_hierarchy: 'What calls a function or method and what it calls, through Breezell\'s language servers: direction incoming, outgoing or both; depth 2 or 3 follows the callers of its callers in one call. Use it to see what a change would reach.',
	breezell_lsp_hover: 'A symbol\'s type and documentation, as the editor shows them on hover, through Breezell\'s language servers: give a file where it appears and its name, and line when the name appears more than once there.',
	delete_file_or_folder: 'Delete a file or folder through Breezell, the user\'s editor: a file deleted here shows there for the user to undo, one removed by a command (rm, del, git rm) does not. Check the exact path and delete only what the task needs. is_recursive: true for a folder with files in it; a deleted folder comes back only from the system\'s trash. uri: the full path, with forward slashes.',
	rename_file_or_folder: 'Rename or move a file or folder through Breezell, the user\'s editor, where the user can undo it: use it rather than mv or git mv. It does not replace a file that exists. To rename something inside the code use edit_file. old_uri, new_uri: full paths, with forward slashes.',
	update_memory: 'Add to, correct or remove an entry of the user\'s memory in Breezell: the one they see and edit there, given to every model in Breezell in later conversations. Use it, not a memory file of your own, when the user asks to remember, note, change or forget something, or corrects you in a way that should stick. scope: "workspace" for what is tied to this project, "global" for preferences that hold everywhere; tell the user in one sentence what you kept and in which. mode: "add" (default), "replace" (rewrites the entry whose title equals match) or "delete". content: a short self-contained note of how things stand now, with the condition it holds under. Breezell also keeps memories by itself after turns, so otherwise call it only for what the user asked to keep, change or forget.',
	find_setting: 'Find where a setting of Breezell is in Box, its settings page (the "Box" tab at the top of the window): for "where is the switch for…" and "how do I turn … on or off". Returns the matching pages and options with their path as the user\'s screen shows it; give the user that path, you cannot change settings. open: true only when the user asks to be taken there: the window goes to Box and highlights the option.',
	list_user_terminals: 'List the terminal tabs the user opened in Breezell themselves (not those of run_terminal_cmd): id, name, folder, the active one first, which is almost always what "my terminal" means.',
	read_user_terminal: 'Read what a terminal tab the user opened in Breezell shows now ("look at the error in my terminal"); nothing is typed into it. wait_seconds is the longest to wait while output still comes: after a timeout go on, do not poll. Long output names its likely error lines; raise max_lines or use mode "full" for more.',
	// Breezell's Myth mode (its reuse check): offered on Myth turns only, read-only lookups in the project's
	// .breezell/myth/ files and its symbol index.
	search_reuse_docs: 'Search the project\'s reuse docs (.breezell/myth/reuse-docs/), Breezell\'s record of which implementation of a capability this project uses. Returns each matching doc\'s summary, status, canonical symbol, its duplicates with their line ranges and the files that use them; not the doc\'s body (read_reuse_doc). Query words match through the project\'s tag synonyms, in any language. A doc marked stale was written before its code changed: check the code before relying on it.',
	read_reuse_doc: 'Read one reuse doc in full, by its id from search_reuse_docs or the reuse doc index: how to use the canonical implementation, how the duplicates differ, the merge plan and why it was decided.',
	list_module_exports: 'List what one module of the project (a folder and the folders under it) exports, one per line: path#name(signature) — description, from Breezell\'s symbol index. Cheaper than reading its files when a module may already hold what is needed.',
	// Their commands, each with its parameters, come from Breezell (BreezellTool.description).
	browser: 'Use it to see a page you built or changed (its look, its console, its network) or to operate one for the user; what the code answers is answered there. Open an address the user gave, one a server printed as it started, one from the project\'s configuration, or a file of the project by its path. A screenshot comes back as a picture you see.',
	db: 'The connections are the ones the user saved in Breezell, named by connection_name: Breezell keeps their passwords and signs in itself, so never ask for one to use a connection that is there. A call that writes is asked about unless the user lets such calls run.',
};

/** Breezell's Myth mode lookups (its reuse check): read-only, so they run without asking. */
export const REUSE_TOOLS = ['search_reuse_docs', 'read_reuse_doc', 'list_module_exports'];
/** Breezell's language tools (its language servers): read-only, so they run without asking. */
export const LANGUAGE_TOOLS = ['read_lint_errors', 'find_symbol', 'breezell_lsp_find_definition', 'breezell_lsp_find_references', 'breezell_lsp_call_hierarchy', 'breezell_lsp_hover'];
/**
 * Breezell's tools an agent loads at the start, not behind a tool search of its own: with its own shell and edits
 * off, the model must see what it has instead (without it, it tried its own and worked around the refusal).
 */
export const EAGER_BREEZELL_TOOLS: ReadonlySet<string> = new Set(['run_terminal_cmd', 'await', 'edit_file', 'write_to_file', 'run_script', 'delete_file_or_folder', 'rename_file_or_folder', 'update_memory', ...LANGUAGE_TOOLS, ...REUSE_TOOLS]);
/** Breezell's tools that Breezell itself asks the user about where its settings say so (a deletion, a write to a database), as for its own model's calls. */
export const NATIVE_BREEZELL_TOOLS = ['delete_file_or_folder', 'rename_file_or_folder', 'update_memory', 'find_setting', 'list_user_terminals', 'read_user_terminal', 'browser', 'db'];
/**
 * Breezell's tools that run without asking here: a lookup, a wait, its language tools, its reuse lookups, and those Breezell asks about
 * itself. A command is asked about as Breezell's own are (a script: breezellToolUnasked).
 */
export const UNASKED_BREEZELL_TOOLS: ReadonlySet<string> = new Set(['memories_recall', 'await', ...LANGUAGE_TOOLS, ...REUSE_TOOLS, ...NATIVE_BREEZELL_TOOLS]);

/**
 * A tool of Breezell's that Breezell describes itself (BreezellTool.description) and this plugin does not: one newer than
 * the plugin (Myth mode's memory), offered as Breezell tells of it. Breezell describes only tools it runs as its own
 * model's, asking the user itself where its settings say so, so none of them is asked about here either. Not a tool of
 * the user's MCP servers, which carries its server's description.
 */
export const describedByBreezell = (tool: { readonly name: string; readonly description?: string; readonly mcpServer?: string }): boolean =>
	!BREEZELL_TOOL_DESCRIPTIONS[tool.name] && !tool.mcpServer && !!tool.description?.trim();

/** One of Breezell's tools offered that runs without asking, whatever its input: UNASKED_BREEZELL_TOOLS, and those Breezell describes itself. */
export const unaskedBreezellTool = (tool: { readonly name: string; readonly description?: string; readonly mcpServer?: string }): boolean =>
	UNASKED_BREEZELL_TOOLS.has(tool.name) || describedByBreezell(tool);

/** Loaded at the agent's start: one of EAGER_BREEZELL_TOOLS, or one Breezell asks for there (its rules ask the agent to use it: memory boost). */
export const loadsAtStart = (tool: BreezellTool): boolean => EAGER_BREEZELL_TOOLS.has(tool.name) || tool.loadAtStart === true;

/** A memory lookup by file, when the Breezell running it takes one (its parameters say so). */
const MEMORIES_BY_FILE = ' With file (a path or a name), it lists what Breezell remembers about that file: its past changes and what the conversations that made them left; worth a look before changing a file whose history you do not know.';

/** Breezell's tools that change files: run_terminal_cmd's description names those offered beside it. */
const EDITING = ['edit_file', 'write_to_file'];
/** Its tools that take a file away or move it, which a command does beyond the user's undo. */
const MOVING = ['delete_file_or_folder', 'rename_file_or_folder'];
/** When run_script is offered too: what it takes over from many edit_file calls. */
const SCRIPT_FOR_MANY = ' Only for changes across about 5 or more files, or one made many times over, is there run_script; a change to one file is made here.';
/** Where a script's paths are read: its agent's own spelling of them is converted in the other tools, which Breezell gets one path at a time. */
const scriptPaths = (toolPathOf: (path: string) => string | undefined): string => {
	const example = toolPathOf('/home/me/a.ts')?.replace(/\\/g, '/');
	return ` Paths in the script are relative to the project folder, or this computer's own: /mnt/c/app/a.ts is C:/app/a.ts${example ? `, /home/me/a.ts is ${example}` : ''}.`;
};

/**
 * What an agent is told of a Breezell tool: its description, for run_terminal_cmd the shell its commands run in. `beside`:
 * the names of all it is offered (a Breezell may have no run_script yet); `toolPathOf`: ToolHostOptions.
 */
export function descriptionOf(tool: { readonly name: string; readonly shell?: string; readonly inputSchema?: unknown; readonly description?: string }, beside: readonly string[] = [], toolPathOf?: (path: string) => string | undefined): string {
	const text = BREEZELL_TOOL_DESCRIPTIONS[tool.name];
	switch (tool.name) {
		case 'run_terminal_cmd': {
			const editing = EDITING.filter(name => beside.includes(name));
			const moving = MOVING.filter(name => beside.includes(name));
			return `${text}${editing.length ? ` Files are changed with ${editing.join(' and ')}${beside.includes('run_script') ? ' (changes across many files: run_script)' : ''}.` : ''}${moving.length ? ` They are deleted, renamed and moved with ${moving.join(' and ')}.` : ''}${tool.shell ? ` Commands run in: ${tool.shell.slice(0, 200)}.` : ''}`;
		}
		case 'edit_file':
			return beside.includes('run_script') ? `${text}${SCRIPT_FOR_MANY}` : text;
		case 'run_script':
			return toolPathOf ? `${text}${scriptPaths(toolPathOf)}` : text;
		case 'memories_recall':
			return hasParameter(tool.inputSchema, 'file') ? `${text}${MEMORIES_BY_FILE}` : text;
		case 'browser': case 'db':
			return [commandsOf(tool)?.lead, text].filter(Boolean).join(' ');
		default:
			// one Breezell describes itself (describedByBreezell)
			return text ?? tool.description?.trim() ?? '';
	}
}

/** What Breezell says of a tool with commands: what comes before its list of them, and that list (`- name(parameters) …`) with the sentence that opens it. */
function commandsOf(tool: { readonly description?: string }): { readonly lead: string; readonly list: string } | undefined {
	const text = tool.description?.trim() ?? '';
	const at = text.indexOf('\n- ');
	if (at < 0) {
		return text ? { lead: text, list: '' } : undefined;
	}
	const opening = text.lastIndexOf('. ', at);
	return { lead: text.slice(0, opening + 1), list: text.slice(opening + 1).trim() };
}

/**
 * The parameters of a Breezell tool as an agent is given them: a tool with commands says what each takes at its
 * `command`, not in its description, which Claude Code cuts (4,096 characters, 2,048 in older versions).
 */
export function schemaOf(tool: { readonly name: string; readonly inputSchema: unknown; readonly description?: string }): unknown {
	const list = tool.name === 'browser' || tool.name === 'db' ? commandsOf(tool)?.list : undefined;
	const schema = tool.inputSchema as { properties?: { command?: object } } | undefined;
	return list && schema?.properties?.command ? { ...schema, properties: { ...schema.properties, command: { ...schema.properties.command, description: list } } } : tool.inputSchema;
}

const hasParameter = (schema: unknown, name: string): boolean => {
	const properties = (schema as { properties?: unknown } | undefined)?.properties;
	return !!properties && typeof properties === 'object' && Object.prototype.hasOwnProperty.call(properties, name);
};

/** Which of Breezell's auto-approve settings decides a call of one of Breezell's tools. */
export function breezellToolKind(name: string): 'edit' | 'command' | 'other' {
	return name === 'edit_file' || name === 'write_to_file' || name === 'run_script' ? 'edit' : name === 'run_terminal_cmd' ? 'command' : 'other';
}

/**
 * A call of one of Breezell's tools that runs without asking: UNASKED_BREEZELL_TOOLS, and a script that can only read
 * and search. Wider than Breezell's own rule (a write tool named in the source), which refuses writes in any other script.
 */
export function breezellToolUnasked(name: string, input: Record<string, unknown> | undefined): boolean {
	return UNASKED_BREEZELL_TOOLS.has(name) || (name === 'run_script' && ![input?.script, input?.code].some(source => /edit|write|create/i.test(typeof source === 'string' ? source : '')));
}

/** The parameters of Breezell's tools that name files of this computer (`url`: a page of the project may be one). */
const PATH_PARAMETERS: readonly string[] = ['uri', 'old_uri', 'new_uri', 'save_to', 'url', 'database', 'tls_ca_path'];

/** A call's input with the files it names as Breezell's tools take them (ToolHostOptions.toolPathOf), when the agent spells any its own way. */
export function withToolPaths(input: Record<string, unknown>, toolPathOf: ((path: string) => string | undefined) | undefined): Record<string, unknown> {
	if (!toolPathOf) {
		return input;
	}
	const placed = (value: unknown): unknown => {
		if (typeof value !== 'string') {
			return value;
		}
		// A page opened by its file URL: the file's path opens it as well.
		const file = /^file:\/\/(\/(?![A-Za-z](?::|%3A)).*)$/i.exec(value)?.[1];
		let path = value;
		try {
			path = file ? decodeURIComponent(file) : value;
		} catch { /* not a URL: as it is */ }
		return toolPathOf(path) ?? value;
	};
	const changed = PATH_PARAMETERS.filter(name => typeof input[name] === 'string');
	return {
		...input,
		...Object.fromEntries(changed.map(name => [name, placed(input[name])])),
		...(Array.isArray(input.paths) ? { paths: input.paths.map(placed) } : {}),
	};
}

/**
 * The name an agent knows a tool of one of the user's MCP servers in Breezell by, under this plugin's server: the
 * server's and the tool's names, kept to what a tool name may hold and to 64 characters with the agent's prefix
 * (Claude Code's mcp__breezell__ is the longest), cut short with a hash of the whole when longer, so that two never meet.
 */
export function mcpToolNameOf(server: string, tool: string): string {
	const plain = (text: string) => text.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'x';
	const name = `${plain(server)}__${plain(tool)}`;
	const room = 64 - `mcp__${BREEZELL_MCP_SERVER}__`.length;
	if (name.length <= room && name === `${server}__${tool}`) {
		return name;
	}
	let hash = 0;
	for (const char of `${server}\n${tool}`) {
		hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
	}
	const tag = (hash >>> 0).toString(36);
	return `${name.slice(0, room - tag.length - 1)}_${tag}`;
}

/**
 * The tools of the user's MCP servers in Breezell offered in a turn, by the name the agent knows each by under this
 * plugin's server (`nameOf` the name mcpToolNameOf gives it): each is drawn as Breezell's MCP row of its server.
 */
export function mcpToolViews(controls: TurnControls | undefined, nameOf: (name: string) => string): ReadonlyMap<string, Extract<ToolView, { kind: 'mcp' }>> {
	const listed = controls?.callBreezellTool ? controls.breezellTools ?? [] : [];
	return new Map(listed.filter(tool => tool.mcpServer && tool.mcpTool).map(tool => [nameOf(mcpToolNameOf(tool.mcpServer!, tool.mcpTool!)), { kind: 'mcp' as const, server: tool.mcpServer!, tool: tool.mcpTool! }]));
}

/**
 * Commands that start a server or a watcher, as Breezell tells them (its localDevServerUrls.ts): they do not end by
 * themselves, so a fixed wait on one only holds the turn up.
 */
export const SERVER_COMMAND = /(?:\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?[^\s;&|]*(?:dev|start|serve|preview)[^\s;&|]*\b|\b(?:vite|next\s+dev|astro\s+dev|ng\s+serve|webpack(?:-dev-server)?|react-scripts\s+start|http-server|uvicorn|hypercorn|flask\s+run|rails\s+server)\b|\bpython(?:3)?(?:\.exe)?\s+-m\s+http\.server\b|\bphp\s+-S\b|\b(?:dotnet|cargo|go)\s+run\b)/i;

/**
 * A command call as Breezell's terminal gets it. A server or watcher is never held for a wait the agent named: started
 * as one (purpose "serve", background), it goes to the background at once; one that only looks like a server gets
 * Breezell's own wait, which ends as soon as the server shows it is up (and a build that only looks like one still
 * runs to its end, or to the background when it takes long). Anything else is passed as it is.
 */
export function terminalInputOf(input: Record<string, unknown>): Record<string, unknown> {
	const wait = input.block_until_ms;
	if (typeof wait !== 'number' || wait <= 0) {
		return input;
	}
	const startsServer = input.purpose === 'serve' || input.background === true;
	const looksLikeServer = typeof input.command === 'string' && SERVER_COMMAND.test(input.command) && input.purpose !== 'verify';
	if (!startsServer && !looksLikeServer) {
		return input;
	}
	const { block_until_ms: _dropped, ...rest } = input;
	return rest;
}

/** The longest a wait on a server in the background holds the turn: it never ends, so waiting for its end only blocks. */
export const SERVER_AWAIT_MAX_MS = 30_000;

/** A wait (await) on a server running in the background (`servers`: their task ids): at most SERVER_AWAIT_MAX_MS, unless it waits for some output (pattern) or stops it. */
export function awaitInputOf(input: Record<string, unknown>, servers: ReadonlySet<string>): Record<string, unknown> {
	const wait = input.block_until_ms;
	if (typeof input.task_id !== 'string' || !servers.has(input.task_id) || input.stop === true || (typeof input.pattern === 'string' && input.pattern) || (typeof wait === 'number' && wait <= SERVER_AWAIT_MAX_MS)) {
		return input;
	}
	return { ...input, block_until_ms: SERVER_AWAIT_MAX_MS };
}

/** A tool of this plugin's own beside Breezell's, for an agent that has no tool of its own for it (Breezell's question card, its plan card). */
export interface OwnTool {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: unknown;
	run(input: Record<string, unknown>, callId: string | undefined): PromiseLike<BreezellToolResult>;
}

export interface ToolHostOptions {
	/** The editor supplies the exact tools, validates calls and owns the approval cards. */
	readonly nativeRuntime?: boolean;
	/** What the agent is told with a result's pictures, when it does not see them as they are; none: nothing. */
	readonly pictureNote?: (images: NonNullable<BreezellToolResult['images']>) => string | undefined;
	/** A path the agent names, as Breezell's tools take it (TurnFiles.toolPathOf): their `uri` is the agent's spelling otherwise. */
	readonly toolPathOf?: (path: string) => string | undefined;
	/** Tools of this plugin's own for this agent, listed after Breezell's. */
	readonly own?: readonly OwnTool[];
	/** What tools/list says of a Breezell tool beyond its name, description and schema (Claude Code: load it at the start). */
	readonly listed?: (name: string, eager: boolean) => Record<string, unknown> | undefined;
	/** The agent's own id of the call an MCP request is for (its tool event's id), from the request's parameters. */
	readonly callIdOf: (params: Record<string, unknown> | undefined) => string | undefined;
	/**
	 * Asked before a call that changes something, runs a command or uses one of the user's MCP servers: Breezell's
	 * approval card. For an agent that does not ask itself (Antigravity CLI); Claude Code asks first (can_use_tool).
	 */
	readonly approve?: (call: { readonly name: string; readonly input: Record<string, unknown>; readonly callId?: string; readonly kind: 'edit' | 'command' | 'other'; readonly mcp?: { readonly server: string; readonly tool: string } }) => PromiseLike<boolean>;
}

type Rpc = { id?: unknown; method?: unknown; params?: Record<string, unknown> & { name?: unknown; arguments?: unknown; protocolVersion?: unknown } };

export interface BreezellToolHost {
	/** Breezell's tools offered (those it tells the agent of). */
	readonly offered: readonly BreezellTool[];
	/** The names of those loaded at the agent's start (loadsAtStart). */
	readonly eager: ReadonlySet<string>;
	/** The tools of the user's MCP servers in Breezell, by the name the agent knows them by (mcpToolNameOf). */
	readonly mcpOffered: ReadonlyMap<string, BreezellTool>;
	/** Every name it lists, Breezell's, the MCP servers' and its own. */
	readonly names: readonly string[];
	/** What tools/list answers: every tool it offers, as the agent is told of it (an agent kept between turns keeps the list it got). */
	listTools(): unknown[];
	/** The JSON-RPC answer to one MCP message (a notification's is an empty result). */
	answer(rpc: Rpc): Promise<unknown>;
	/** What a memory lookup with this input came to (its row's kind and count). */
	recalled(input: unknown): { resultType?: string; count?: number } | undefined;
}

/** The user did not allow it, as the agent's model is told. */
export const NOT_ALLOWED = 'The user did not allow this in Breezell.';

/** Breezell's tools of a turn, as the MCP server this plugin hosts for the agent. */
export function createBreezellToolHost(controls: TurnControls | undefined, options: ToolHostOptions): BreezellToolHost {
	const listed = controls?.callBreezellTool ? controls.breezellTools ?? [] : [];
	const offered = options.nativeRuntime ? listed : listed.filter(tool => BREEZELL_TOOL_DESCRIPTIONS[tool.name] || describedByBreezell(tool));
	// The tools of the user's MCP servers in Breezell, under this plugin's server: Breezell runs them with its own
	// connections. Not loaded at the start: the agent finds them as its own servers' tools.
	const mcpOffered = new Map(listed.filter(tool => !options.nativeRuntime && tool.mcpServer && tool.mcpTool).map(tool => [mcpToolNameOf(tool.mcpServer!, tool.mcpTool!), tool] as const));
	const own = options.own ?? [];
	const recalled = new Map<string, { resultType?: string; count?: number }>();
	/** The servers it started in Breezell's terminal this turn, by task id (awaitInputOf). */
	const servers = new Set<string>();
	const result = (ran: { text?: string; isError?: boolean; images?: BreezellToolResult['images'] }) => ({
		content: [{ type: 'text', text: [ran.text || '(nothing)', ran.images?.length ? options.pictureNote?.(ran.images) : undefined].filter(Boolean).join('\n\n') }, ...(ran.images ?? []).map(image => ({ type: 'image', data: image.data, mimeType: image.mediaType }))],
		...(ran.isError ? { isError: true } : {}),
	});
	const failed = (error: unknown) => ({ text: String((error as Error)?.message ?? error), isError: true });
	// Older CLI builds omit the tool id. Repeated JSON-RPC ids in this turn
	// must still reach the editor with the same id; a new turn gets a fresh map.
	const legacyIds = new Map<string | number, string>();
	const call = async (name: string, input: Record<string, unknown>, params: Rpc['params'], rpcId: unknown): Promise<unknown> => {
		let callId = options.callIdOf(params);
		if (!callId && !options.nativeRuntime && SUBAGENT_TOOLS.has(name)) {
			if (typeof rpcId !== 'string' && typeof rpcId !== 'number') return result({ text: 'Missing subagent request id.', isError: true });
			callId = legacyIds.get(rpcId) ?? randomUUID();
			legacyIds.set(rpcId, callId);
		}
		const ownTool = own.find(tool => tool.name === name);
		if (ownTool) {
			return result(await Promise.resolve(ownTool.run(input, callId)).then(r => r, failed));
		}
		const mcpTool = mcpOffered.get(name);
		const breezellTool = offered.find(tool => tool.name === name);
		if ((!breezellTool && !mcpTool) || !controls?.callBreezellTool) {
			return result({ text: `No tool named ${name}.`, isError: true });
		}
		if (!options.nativeRuntime && options.approve && (mcpTool || !(breezellToolUnasked(name, input) || (breezellTool && unaskedBreezellTool(breezellTool))))) {
			const allowed = await Promise.resolve(options.approve({ name, input, ...(callId ? { callId } : {}), kind: mcpTool ? 'other' : breezellToolKind(name), ...(mcpTool ? { mcp: { server: mcpTool.mcpServer!, tool: mcpTool.mcpTool! } } : {}) })).then(ok => ok, () => false);
			if (!allowed) {
				return result({ text: NOT_ALLOWED, isError: true });
			}
		}
		if (mcpTool) {
			return result(await Promise.resolve(controls.callBreezellTool(mcpTool.name, input, callId)).then(r => r, failed));
		}
		const named = withToolPaths(input, options.toolPathOf);
		const sent = options.nativeRuntime ? named : name === 'run_terminal_cmd' ? terminalInputOf(named) : name === 'await' ? awaitInputOf(named, servers) : named;
		const ran = await Promise.resolve(controls.callBreezellTool(name, sent, callId)).then(r => r, failed);
		// A memory lookup's row says what it came to; no other call's input is kept (an edit's or a new file's is large).
		if (name === 'memories_recall') {
			recalled.set(JSON.stringify(input), { resultType: (ran as BreezellToolResult).resultType, count: (ran as BreezellToolResult).count });
		}
		// A server it started, now in the background: its task id, for its waits (awaitInputOf).
		const backgroundTask = name === 'run_terminal_cmd' && (sent.purpose === 'serve' || sent.background === true || (typeof sent.command === 'string' && SERVER_COMMAND.test(sent.command))) ? /task_id:\s*([\w.-]+)/.exec(ran.text ?? '')?.[1] : undefined;
		if (backgroundTask) {
			servers.add(backgroundTask);
		}
		return result(ran);
	};
	const listTools = () => [
		...offered.map(tool => options.nativeRuntime
			? { name: tool.name, description: tool.description || tool.name, inputSchema: tool.inputSchema }
			: ({ name: tool.name, description: descriptionOf(tool, offered.map(other => other.name), options.toolPathOf), inputSchema: schemaOf(tool), ...options.listed?.(tool.name, loadsAtStart(tool)) })),
		...[...mcpOffered].map(([name, tool]) => ({ name, description: `${tool.description?.trim() || tool.mcpTool}\n\n(Tool "${tool.mcpTool}" of the user's MCP server "${tool.mcpServer}" in Breezell.)`, inputSchema: tool.inputSchema })),
		...own.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, ...options.listed?.(tool.name, true) })),
	];
	return {
		offered,
		eager: new Set(offered.filter(loadsAtStart).map(tool => tool.name)),
		mcpOffered,
		names: [...offered.map(tool => tool.name), ...mcpOffered.keys(), ...own.map(tool => tool.name)],
		listTools,
		recalled: input => recalled.get(JSON.stringify(input ?? {})),
		answer: async rpc => {
			const reply = (value: unknown) => ({ jsonrpc: '2.0', id: rpc.id ?? null, result: value });
			switch (rpc.method) {
				case 'initialize':
					return reply({ protocolVersion: typeof rpc.params?.protocolVersion === 'string' ? rpc.params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: BREEZELL_MCP_SERVER, version: '1.0.0' } });
				case 'tools/list':
					return reply({ tools: listTools() });
				case 'tools/call': {
					const name = typeof rpc.params?.name === 'string' ? rpc.params.name : '';
					const input = rpc.params?.arguments && typeof rpc.params.arguments === 'object' ? rpc.params.arguments as Record<string, unknown> : {};
					return reply(await call(name, input, rpc.params, rpc.id));
				}
				default:
					// A notification is answered with an empty result; a request it does not know, with an error.
					return rpc.id === undefined ? reply({}) : { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: `Method not found: ${String(rpc.method)}` } };
			}
		},
	};
}
