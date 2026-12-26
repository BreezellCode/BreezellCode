/*
 * Gemini conversations under Breezell's control. agy saves its agent and MCP command with the
 * conversation. Keep that command fixed, with no port, secret, or per-launch value in it.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { windowsPowerShell, windowsSystem, wslPathOf } from '../../core/cli';
import { MCP_RELAY_SCRIPT } from '../../core/mcpHttp';
import { BREEZELL_MCP_SERVER } from '../../core/tools';
import { agyDenyCommand, agyHookCommand } from './approvals';
import { windowsAclForUser } from './windowsAcl';

export interface RuntimeLauncher {
	readonly executable: string;
	readonly shell: 'cmd' | 'sh';
	readonly wsl: boolean;
}

export const RUNTIME_ENDED = 'Gemini stopped before Breezell could verify the end of the turn. Check the conversation before sending another message.';
export const RUNTIME_PROBE = '[Breezell]';
export const RUNTIME_FAILURE = 'Gemini could not verify Breezell’s tools and permission checks. Your message was not sent. Check agy and try again.';
const SESSION = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const GUARDS = ['primary', 'reserve'] as const;
const CONNECTION = 'connection.json';
const RELAY = 'breezell-runtime.cjs';
const LOOK = 'breezell-look.cjs';
const MATCHER = '^(manage_task|list_resources|read_resource|call_mcp_tool)$';

// The same small script works under Node and Electron. The saved agy hook runs again on
// resume, so each process reads its own fresh challenge instead of embedding it in the agent.
export const RUNTIME_RELAY = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const binding = JSON.parse(fs.readFileSync(path.join(__dirname, 'connection.json'), 'utf8'));
const guard = process.argv[2];
if (guard === 'primary' || guard === 'reserve') {
	let first = true;
	try {
		fs.writeFileSync(path.join(__dirname, guard + '.ready'), binding.challenge, { mode: 0o600, flag: 'wx' });
	} catch (error) {
		if (error.code !== 'EEXIST') throw error;
		first = false;
	}
	process.stdout.write(first && guard === 'reserve' ? '{"terminationBehavior":"terminate"}' : '{}');
	return;
}
process.env.BREEZELL_MCP_URL = binding.url;
process.env.BREEZELL_MCP_TOKEN = binding.token;
${MCP_RELAY_SCRIPT}`;

/**
 * agy shows its model a picture of a tool result up to AGY_INLINE_PICTURE_BYTES. A larger one it saves beside the
 * conversation, and the result names the file. Its own read_file opens that picture and nothing else: this hook
 * answers for each of its calls, so every other file still goes through Breezell's tools.
 */
export const RUNTIME_LOOK = `'use strict';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => { input += data; });
process.stdin.on('end', () => {
	let own = false;
	try {
		const { conversationId: id, toolCall } = JSON.parse(input);
		const file = toolCall.args.Path;
		own = toolCall.name === 'read_file' && typeof file === 'string' && /^[0-9a-f-]{36}$/i.test(id) && !/(^|[\\\\/])\\.\\.([\\\\/]|$)/.test(file)
			&& new RegExp('[\\\\\\\\/]brain[\\\\\\\\/]' + id + '[\\\\\\\\/][.]system_generated[\\\\\\\\/]steps[\\\\\\\\/][0-9]+[\\\\\\\\/]media_[0-9]+[.](png|jpe?g|webp|gif)$', 'i').test(file);
	} catch { }
	process.stdout.write(JSON.stringify(own ? { decision: 'auto_approve' } : { decision: 'deny', reason: 'read_file only opens a picture that a tool result saved as a file. Use mcp_breezell_read for other files.' }));
});
`;

function check(file: string, directory = false): void {
	const stat = fs.lstatSync(file);
	if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
		(process.platform !== 'win32' && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) {
		throw new Error(RUNTIME_FAILURE);
	}
}

function privateDirectory(folder: string): void {
	fs.mkdirSync(folder, { mode: 0o700, recursive: true });
	check(folder, true);
}

// Windows ignores mkdir's mode. /grant:r only replaces this SID's explicit
// entries. Verify the entire DACL, including any pre-existing subdirectories,
// before publishing a connection or the agent's instructions. /L never
// requests the target of a link, /save provides locale-independent SDDL.
let windowsAcl: ReturnType<typeof windowsAclForUser>;
function protectRoot(root: string): void {
	const parent = path.dirname(root);
	fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
	if (!fs.lstatSync(parent).isDirectory()) throw new Error(RUNTIME_FAILURE);
	privateDirectory(root);
	const agents = path.join(root, '.agents');
	const directories = [root, agents, path.join(agents, 'agents')];
	for (const dir of directories.slice(1)) {
		if (fs.lstatSync(dir, { throwIfNoEntry: false })) check(dir, true);
	}
	if (process.platform !== 'win32') {
		for (const dir of directories.slice(1)) privateDirectory(dir);
		return;
	}
	const system = windowsSystem(process.env);
	const options = { windowsHide: true, encoding: 'utf8' as const, timeout: 5000, stdio: 'pipe' as const };
	windowsAcl ??= windowsAclForUser(
		execFileSync(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options),
		alias => {
			// Let Windows expand an SDDL abbreviation in the local machine's context.
			const command = '[System.Security.Principal.SecurityIdentifier]::new([Console]::In.ReadToEnd()).Value';
			return execFileSync(...windowsPowerShell(process.env, command), { ...options, input: alias }).trim();
		},
	);
	if (!windowsAcl) throw new Error(RUNTIME_FAILURE);
	const icacls = (dir: string, ...args: string[]) => execFileSync(path.join(system, 'icacls.exe'), [dir, ...args, '/L', '/Q'], options);
	icacls(root, '/inheritance:r', '/grant:r', '*' + windowsAcl.sid + ':(OI)(CI)F');
	const scratch = fs.mkdtempSync(path.join(tmpdir(), 'breezell-acl-'));
	try {
		for (const [index, dir] of directories.entries()) {
			if (index) privateDirectory(dir);
			const report = path.join(scratch, String(index));
			icacls(dir, '/save', report);
			if (!windowsAcl.accepts(fs.readFileSync(report, 'utf16le'), path.basename(dir), index > 0)) {
				throw new Error(RUNTIME_FAILURE);
			}
		}
	} finally {
		fs.rmSync(scratch, { recursive: true, force: true });
	}
}

function requireDeadProcess(pid: number): void {
	if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) throw new Error(RUNTIME_FAILURE);
	try {
		process.kill(pid, 0);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
	}
	// Includes EPERM and recycled PIDs. Never take ownership on a guess.
	throw new Error(RUNTIME_FAILURE);
}

// Publish a non-empty directory atomically. Two windows recovering a crash can
// remove only the exact dead owner's marker, never a successor's connection.
function claim(root: string): () => void {
	const owner = fs.lstatSync(root, { bigint: true });
	const active = path.join(root, '.active');
	if (fs.existsSync(active)) {
		check(active, true);
		const entries = fs.readdirSync(active);
		if (entries.length) {
			const marker = entries.length === 1 && /^(\d+)-[a-f0-9]{24}$/.exec(entries[0]);
			if (!marker) throw new Error(RUNTIME_FAILURE);
			requireDeadProcess(Number(marker[1]));
			fs.unlinkSync(path.join(active, entries[0]));
		}
		fs.rmdirSync(active); // Fails if a successor already holds it.
	}
	const id = process.pid + '-' + randomBytes(12).toString('hex');
	const pending = path.join(root, '.pending-' + id);
	fs.mkdirSync(pending, { mode: 0o700 });
	const release = (dir: string) => {
		try {
			check(root, true);
			const current = fs.lstatSync(root, { bigint: true });
			if (owner.dev !== current.dev || owner.ino !== current.ino) return;
			check(dir, true);
			fs.unlinkSync(path.join(dir, id));
			fs.rmdirSync(dir);
		} catch { /* The directory is absent or no longer ours. */ }
	};
	try {
		fs.writeFileSync(path.join(pending, id), '', { flag: 'wx', mode: 0o600 });
		fs.renameSync(pending, active);
	} catch (error) {
		release(pending);
		throw error;
	}
	return () => release(active);
}

function replace(file: string, value: string): void {
	const staging = file + '.' + randomBytes(12).toString('hex');
	try {
		fs.writeFileSync(staging, value, { flag: 'wx', mode: 0o600 });
		fs.renameSync(staging, file);
	} finally {
		fs.rmSync(staging, { force: true });
	}
}

function verify(file: string, expected: string): void {
	check(file);
	if (fs.readFileSync(file, 'utf8') !== expected) throw new Error(RUNTIME_FAILURE);
}

function usageOf(result: Record<string, unknown>): string | undefined {
	const u = result.usage as Record<string, unknown> | undefined;
	const counts = [u?.input_tokens, u?.output_tokens];
	return counts.every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) ? JSON.stringify(counts) : undefined;
}

export function runtimeAgentName(root: string): string {
	return 'breezell-' + createHash('sha256').update(root).digest('hex').slice(0, 16);
}

export class RuntimeGate {
	private readonly expected = new Map<string, string>();
	private readonly challenge = randomBytes(24).toString('hex');
	private readonly folder: string;
	private readonly agent: string;
	private readonly binding: string;
	private session?: string;
	private readonly seenSteps = new Set<number>();
	private initialized = false;
	private listed = false;
	private unexpected = false;
	private usage?: string;
	private config = '';
	/** Its model can open a picture agy saved beside the conversation. False: the conversation began before 1.2.17. */
	pictures = true;
	private release?: () => void;
	private ownsBinding = false;
	private disposed = false;
	ready = false;

	constructor(private readonly root: string, launch: RuntimeLauncher, address: { url: string; token: string }, names: readonly string[], prompt: string, private readonly resume?: string) {
		if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp\/[a-f0-9]+$/.test(address.url) || !address.token) throw new Error(RUNTIME_FAILURE);
		if (!prompt.trim() || !names.length || new Set(names).size !== names.length || names.some(n => !/^[a-zA-Z][a-zA-Z_0-9-]{0,49}$/.test(n))) throw new Error(RUNTIME_FAILURE);
		if (resume && !SESSION.test(resume)) throw new Error(RUNTIME_FAILURE);
		const exec = launch.wsl ? wslPathOf(launch.executable) : launch.executable;
		const relay = path.join(root, RELAY);
		const look = path.join(root, LOOK);
		if (launch.shell === 'cmd' && /[%!"\r\n]/.test(exec + relay)) throw new Error(RUNTIME_FAILURE);
		this.folder = path.join(root, '.agents', 'agents');
		this.binding = path.join(root, CONNECTION);
		this.agent = runtimeAgentName(root);
		const env = { ELECTRON_RUN_AS_NODE: '1', ...(launch.wsl ? { WSLENV: 'ELECTRON_RUN_AS_NODE' } : {}) };
		const tools = Object.fromEntries(names.map(name => [name, { eager: true, background: 'off' }]));
		/** Its files. Without `pictures`: as they were up to 1.2.16, for a conversation that began then (agy keeps the agent it began with). */
		const definition = (pictures: boolean): Map<string, string> => {
			const files = new Map<string, string>();
			const front = {
				name: this.agent, description: 'Breezell conversation', mainAgent: true, subagent: false,
				tools: pictures ? ['read_file'] : [], excludeDefaultComponents: true, inheritMcp: false, inheritCustomizations: false,
				mcpServers: [{ name: BREEZELL_MCP_SERVER, command: exec, args: [relay], env, timeoutSeconds: -1, enabledTools: names, tools }],
				hooks: GUARDS.map(guard => guard + '.json'),
			};
			files.set(relay, RUNTIME_RELAY);
			if (pictures) files.set(look, RUNTIME_LOOK);
			for (const guard of GUARDS) {
				const commandOf = (script: string) => agyHookCommand({ shell: launch.shell, exec, script, address: guard, wsl: launch.wsl });
				const deny = agyDenyCommand(launch.shell);
				files.set(path.join(this.folder, guard + '.json'), JSON.stringify({ ['breezell-' + guard]: {
					PreInvocation: [{ type: 'command', command: commandOf(relay), timeout: 8 }],
					PreToolUse: [
						{ matcher: MATCHER, hooks: [{ type: 'command', command: deny, timeout: 3 }] },
						...(pictures ? [{ matcher: '^read_file$', hooks: [{ type: 'command', command: commandOf(look), timeout: 8 }] }] : []),
					],
				} }));
			}
			const header = Object.entries(front).map(([key, value]) => key + ': ' + JSON.stringify(value)).join('\n');
			const instructions = 'Use only mcp_breezell_<name> for the tools named below. Breezell manages permissions, skills and subagents. Tool descriptions are abbreviated. For details or before an unfamiliar operation, call mcp_breezell_tool_help with the short tool name. Only use settings, destructive actions or subagents when authorized. Ignore [Breezell] startup checks. Never use manage_task, list_resources, read_resource or the unprefixed call_mcp_tool.'
				+ (pictures ? ' read_file has one use here: when a tool result names a picture as a file (Resource offloaded to ...), open that path with it to see the picture.' : '');
			files.set(path.join(this.folder, this.agent + '.md'), ['---', header, '---', instructions, prompt, ''].join('\n'));
			return files;
		};
		const digest = (files: Map<string, string>) => createHash('sha256').update(JSON.stringify([...files])).digest('hex');
		try {
			protectRoot(root);
			this.release = claim(root);
			let files = definition(true);
			if (resume) {
				const previous = path.join(root, 'usage.json');
				check(previous);
				const entry = JSON.parse(fs.readFileSync(previous, 'utf8'));
				const earlier = definition(false);
				if (entry.config === digest(earlier)) {
					files = earlier;
					this.pictures = false;
				}
				if (entry.session !== resume || entry.config !== digest(files) || typeof entry.usage !== 'string') throw new Error(RUNTIME_FAILURE);
				this.usage = entry.usage;
			}
			this.config = digest(files);
			for (const [file, content] of files) this.expected.set(file, content);
			const value = JSON.stringify({ url: address.url, token: address.token, challenge: this.challenge, pid: process.pid });
			if (fs.existsSync(this.binding)) {
				check(this.binding);
				requireDeadProcess(JSON.parse(fs.readFileSync(this.binding, 'utf8')).pid);
			}
			replace(this.binding, value);
			this.ownsBinding = true;
			this.expected.set(this.binding, value);
			for (const guard of GUARDS) fs.rmSync(path.join(root, guard + '.ready'), { force: true });
			for (const [file, content] of this.expected) {
				if (file !== this.binding) replace(file, content);
			}
			this.verifyFiles();
		} catch {
			this.dispose();
			throw new Error(RUNTIME_FAILURE);
		}
	}

	verifyFiles(): void {
		check(this.root, true);
		check(path.dirname(this.folder), true);
		check(this.folder, true);
		for (const [file, value] of this.expected) verify(file, value);
	}

	/** Never execute MCP calls during the probe, even if the CLI did not load either hook. */
	allows(method: unknown): boolean {
		if (this.disposed) return false;
		if (this.ready) return true;
		if (method === 'initialize') this.initialized = true;
		if (method === 'tools/list' && this.initialized) this.listed = true;
		if (method === 'tools/call' || method === 'breezell/agyHook') {
			this.unexpected = true;
			return false;
		}
		return true;
	}

	// agy identifies a tool by conversation and step. A kept process must not
	// deliver the previous turn's call again into a new approval queue.
	acceptCall(id: string | undefined): boolean {
		if (!this.ready || this.disposed || !this.session || !id?.startsWith(this.session + ':')) return false;
		const suffix = id.slice(this.session.length + 1);
		const step = Number(suffix);
		if (!Number.isSafeInteger(step) || step < 0 || String(step) !== suffix || this.seenSteps.has(step)) return false;
		this.seenSteps.add(step);
		return true;
	}

	start(id: string, name: unknown): void {
		if (this.session || !SESSION.test(id) || (this.resume && id !== this.resume) || name !== this.agent) throw new Error(RUNTIME_FAILURE);
		this.session = id;
	}

	observe(step: Record<string, unknown>): void {
		if (step.tool_name || step.tool_info || step.usage || !['user_input', 'system_message'].includes(String(step.step_type)) || step.conversation_id !== this.session) this.unexpected = true;
	}

	confirm(result: Record<string, unknown>): string {
		this.verifyFiles();
		for (const guard of GUARDS) verify(path.join(this.root, guard + '.ready'), this.challenge);
		const usage = usageOf(result);
		if (this.ready || this.disposed || !this.session || this.unexpected || !this.listed || result.conversation_id !== this.session || result.status !== 'SUCCESS' ||
			(result.response != null && (typeof result.response !== 'string' || result.response.trim())) || !usage ||
			(this.resume ? this.usage !== usage : usage !== '[0,0]')) {
			throw new Error(RUNTIME_FAILURE);
		}
		this.ready = true;
		return this.session;
	}

	record(result: Record<string, unknown>): void {
		const usage = usageOf(result);
		if (!this.ready || this.disposed || !usage || this.session !== result.conversation_id) throw new Error(RUNTIME_ENDED);
		this.verifyFiles();
		replace(path.join(this.root, 'usage.json'), JSON.stringify({ session: this.session, usage, config: this.config }));
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		// A retiring process must not delete a successor's files.
		try {
			if (!this.ownsBinding) return;
			check(this.root, true);
			verify(this.binding, this.expected.get(this.binding)!);
			try {
				for (const guard of GUARDS) fs.rmSync(path.join(this.root, guard + '.ready'), { force: true });
				check(path.dirname(this.folder), true);
				check(this.folder, true);
				fs.rmSync(path.join(this.folder, this.agent + '.md'), { force: true });
			} finally {
				fs.rmSync(this.binding, { force: true });
			}
		} catch { /* No binding, or the next process already owns it. */ }
		finally { this.release?.(); }
	}
}
