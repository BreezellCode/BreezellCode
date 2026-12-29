/*
 * Finding the Antigravity CLI (agy) the user installed and asking it, through its own commands, whether it is
 * signed in, which models it offers and how much of its plan's limits is used. Nothing here reads its files or its
 * credentials: the answers are what `agy --version`, `agy models` and its own `/usage` print, as a person would see
 * them (`agy models` answers only when signed in).
 *
 * Where it is looked for: Google's installer puts the program in ~/.local/bin on macOS, Linux and WSL
 * (antigravity.google/cli/install.sh); PATH first, then the usual folders (core/cli.ts). On Windows, the agy inside
 * WSL is asked through wsl.exe, and comes first in a window that is itself in WSL.
 */
import * as path from 'node:path';
import { askVersion, installOf, locateProgram, messageOf, versionAtLeast, type Install, type LocateOptions, type ProgramSpec, type RunOptions, type Target } from '../../core/cli';
import type { UsageLine } from '../../core/limits';
import { EFFORTS, type Effort, type ProcessEnv } from '../../core/turn';
import { proxyEnv, type ProxyCandidate, type ProxySource } from './proxySources';

/** Antigravity CLI's program: agy (agy.exe on Windows); its own folder (its conversations) is ~/.gemini/antigravity-cli. */
export const AGY_PROGRAM: ProgramSpec = { windowsNames: ['agy.exe', 'agy.cmd'], names: ['agy'], wslConfigDir: '$HOME/.gemini/antigravity-cli' };

/** agy's own folder on this computer (it names no variable that moves it). */
export const agyConfigDir = (home: string, platform: string): string => (platform === 'win32' ? path.win32 : path.posix).join(home, '.gemini', 'antigravity-cli');

/** Only the source can be serialized. The selected proxy stays in the window that verified it. */
export interface AgyConnection {
	readonly source: 'original' | ProxySource;
	readonly apply?: (env?: ProcessEnv) => ProcessEnv;
}

export interface AgyInspection {
	readonly signal?: AbortSignal;
	/** Omitted when the user has left automatic proxy discovery off. */
	readonly proxies?: () => Promise<readonly ProxyCandidate[]>;
}

/** What was found out, before it is put into words. */
export type AgyCheck =
	| { readonly kind: 'notInstalled'; readonly lookedInWsl: boolean }
	| (Install & { readonly kind: 'notSignedIn'; readonly version?: string; readonly message?: string })
	| (Install & { readonly kind: 'signedIn'; readonly version?: string; readonly models: readonly AgyModelLine[]; readonly connection?: AgyConnection })
	| (Install & { readonly kind: 'networkError'; readonly version: string; readonly attempted: number })
	| ({ readonly kind: 'failed'; readonly message: string } & Partial<Install>);

/** One line of `agy models`: the id `--model` takes, and its name (`gemini-4-hydrogen-high	Gemini 4 Hydrogen (High)`). */
export type AgyModelLine = { readonly id: string; readonly title: string };

/** The models `agy models` lists, one a line (its id, a tab, its name); its other lines ("Fetching available models...") are passed over. */
export function parseAgyModels(stdout: string): AgyModelLine[] {
	const out: AgyModelLine[] = [];
	for (const line of stdout.split(/\r?\n/)) {
		const m = /^\s*([A-Za-z0-9][A-Za-z0-9._:@+\-[\]]*)\t+(.+?)\s*$/.exec(line);
		if (m && m[2].trim() && !/^(?:id|error|warning|info|debug)$/i.test(m[1]) && !out.some(model => model.id === m[1])) {
			out.push({ id: m[1], title: m[2].slice(0, 60) });
		}
	}
	return out;
}

/** A model of agy's in Breezell's picker; `variants`: the agy id of each effort level it is offered at. */
export type AgyModel = { id: string; title: string; family?: 'claude' | 'gemini' | 'openai'; efforts?: Effort[]; variants?: Partial<Record<Effort, string>> };

/** Whose model it is, for the picker's icon of its maker (a Breezell that does not know the name shows its own). */
function familyOf(id: string): AgyModel['family'] {
	return /^gemini|^gemma/i.test(id) ? 'gemini' : /^claude/i.test(id) ? 'claude' : /^gpt/i.test(id) ? 'openai' : undefined;
}

/**
 * The models as Breezell's picker offers them: a model agy lists at several effort levels (`…-low` "(Low)", `…-high`
 * "(High)") is one model with those levels, which Breezell's model menu offers; any other is as agy names it.
 */
export function groupAgyModels(lines: readonly AgyModelLine[]): AgyModel[] {
	const levelOf = (line: AgyModelLine): { base: string; title: string; effort: Effort } | undefined => {
		const id = /^(.+)-(low|medium|high|xhigh|max)$/i.exec(line.id);
		const title = /^(.+?)\s*\((low|medium|high|xhigh|max)\)$/i.exec(line.title);
		return id && title && id[2].toLowerCase() === title[2].toLowerCase() ? { base: id[1], title: title[1], effort: id[2].toLowerCase() as Effort } : undefined;
	};
	const out: AgyModel[] = [];
	for (const line of lines) {
		// These orchestration modes are hidden from Breezell's model picker by default.
		if (/^Orchestrator\s*\((?:Neon|Carbon|Argon)\)$/i.test(line.title)) {
			continue;
		}
		const level = levelOf(line);
		const family = familyOf(line.id);
		if (!level) {
			out.push({ id: line.id, title: line.title, ...(family ? { family } : {}) });
			continue;
		}
		let model = out.find(m => m.id === level.base && m.variants);
		if (!model) {
			model = { id: level.base, title: level.title, ...(family ? { family } : {}), efforts: [], variants: {} };
			out.push(model);
		}
		model.variants![level.effort] = line.id;
		model.efforts = EFFORTS.filter(effort => model!.variants![effort]);
	}
	// One level alone is no choice: that model as agy names it.
	return out.map(m => m.variants && Object.keys(m.variants).length === 1 ? { id: Object.values(m.variants)[0]!, title: lines.find(l => l.id === Object.values(m.variants!)[0])?.title ?? m.title, ...(m.family ? { family: m.family } : {}) } : m);
}

/** The level a model runs at when the user picked none: high, else the nearest one below it, else its first. */
const DEFAULT_EFFORT_ORDER: readonly Effort[] = ['high', 'medium', 'xhigh', 'low', 'max'];

/** The id agy's `--model` takes for a Breezell model and the level picked; the model's own id for one without levels. */
export function agyModelId(models: readonly AgyModel[], model: string, effort: string | undefined): string {
	const found = models.find(m => m.id === model);
	if (!found?.variants) {
		return model;
	}
	const picked = effort && found.variants[effort as Effort];
	return picked || DEFAULT_EFFORT_ORDER.map(level => found.variants![level]).find(Boolean) || model;
}

/**
 * The first agy seen to answer `/usage` by itself (its table, no model request, no conversation kept). An older one
 * is not asked: a slash command an agy does not know goes to its model as a message.
 */
export const AGY_USAGE_SINCE = '1.5.17';

/**
 * The limits in what `agy -p /usage` prints, a line a limit: its models, its name, how much of it is left and when it
 * resets, between tabs (`Gemini Models	Five Hour Limit Remaining	96%	2026-11-25T14:56:31Z`). Each one as how much
 * is used; in each group of models its five-hour limit before its weekly one, as Claude Code's session before its week.
 */
export function parseAgyUsage(stdout: string): UsageLine[] {
	const out: { line: UsageLine; rank: number }[] = [];
	const groups: string[] = [];
	for (const raw of stdout.split(/\r?\n/)) {
		const cells = raw.split('\t').map(cell => cell.trim());
		const left = cells.length >= 3 ? /^(\d+(?:\.\d+)?)\s*%$/.exec(cells[2]) : null;
		if (!left || !cells[0] || !cells[1] || Number(left[1]) > 100) {
			continue;
		}
		if (!groups.includes(cells[0])) {
			groups.push(cells[0]);
		}
		const name = cells[1].replace(/\s+remaining$/i, '');
		const used = Math.round((100 - Number(left[1])) * 10) / 10;
		const kind = /^five[\s-]?hour\b|^5[\s-]?hour\b/i.test(name) ? 0 : /^week/i.test(name) ? 1 : 2;
		out.push({ line: { name, group: cells[0], percent: used, ...(cells[3] ? { resets: cells[3] } : {}) }, rank: groups.indexOf(cells[0]) * 3 + kind });
	}
	return out.sort((a, b) => a.rank - b.rank).map(entry => entry.line);
}

/** The first agy with `conversations clean <id>` (its changelog). An older one would take the words for a message to its model. */
export const AGY_CLEAN_SINCE = '1.5.19';
/** The first agy with `/compact` to compress a conversation on demand (its changelog). */
export const AGY_COMPACT_SINCE = '1.3.5';

/**
 * Has agy forget a conversation itself: its record, and its title and words in the history and search agy keeps (which
 * deleting its files leaves). No model request. Its notes folder stays (deleteAgyConversations).
 */
export async function forgetAgyConversation(target: Target, version: string | undefined, id: string): Promise<void> {
	if (version && versionAtLeast(version, AGY_CLEAN_SINCE)) {
		await target.ask(['conversations', 'clean', '--yes', id]).catch(() => undefined);
	}
}

/** The limits of a signed-in agy, through its own `/usage`; undefined when it could not be asked, or is too old to be. */
export async function fetchAgyUsage(target: Target, version: string | undefined, options?: RunOptions): Promise<UsageLine[] | undefined> {
	if (!version || !versionAtLeast(version, AGY_USAGE_SINCE)) {
		return undefined;
	}
	try {
		const result = await target.ask(['-p', '/usage'], options);
		return result.code === 0 ? parseAgyUsage(result.stdout) : undefined;
	} catch {
		return undefined;
	}
}

/** agy can report auth failures, service errors and transport errors on the same stream. */
function accountOrProgramError(text: string): boolean {
	return /\b(?:401|403|429|unauthenticated|invalid_grant|permission_denied|resource_exhausted|ENOENT|EACCES|ENOEXEC)\b|not (?:signed|logged) in|please (?:sign|log) in|permission denied|invalid (?:token|credentials)|quota|rate.?limit|too many requests|cannot execute/i.test(text);
}

export function agyNetworkError(text: string): boolean {
	return !accountOrProgramError(text) &&
		/dial (?:tcp|udp)|proxyconnect|connectex:|connection[ _](?:refused|reset|closed|aborted|failed|timed_out)|(?:network|host) (?:is )?(?:unreachable|unavailable)|network error|no route to host|no such host|name resolution|DNS (?:lookup|error)|TLS handshake|certificate verify failed|x509:|deadline exceeded|timed? ?out|no answer within|bad gateway|proxy authentication required|socket hang up|failed to (?:connect|dial)|\b(?:EOF|407|502|504|ETIMEDOUT|ECONN\w+|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN)\b/i.test(text);
}

/** A check that names no sign-in problem: `agy models` also ends with an error when it cannot reach Google or is told to wait. */
export const agyUnsure = (check: AgyCheck): boolean => check.kind === 'networkError' || check.kind === 'failed' ||
	(check.kind === 'notSignedIn' && !!check.message && !/\b(?:401|403|unauthenticated|invalid_grant|permission_denied|expired)\b|(?:sign|log)(?:ed)?[ -]?(?:in|out)\b|permission denied|credentials?|invalid token/i.test(check.message));

/** Never echo a proxy URL, embedded credentials or an account address to the tile or shared checks. */
function diagnostic(text: string): string {
	return text.replace(/\S+/g, word => word.includes('://') || word.includes('@') ? '…' : word).slice(0, 200);
}

type Listing = { models: AgyModelLine[] } | { failed: boolean; message: string };

async function listAgy(target: Target, options: RunOptions): Promise<Listing> {
	try {
		const listed = await target.ask(['models'], options);
		const models = parseAgyModels(listed.stdout);
		if (listed.code === 0 && models.length) return { models };
		const said = [listed.stderr, listed.stdout].flatMap(text => text.split(/\r?\n/))
			.map(line => line.trim()).filter(line => line && !/^Fetching available models/i.test(line)).join(' ');
		return { failed: false, message: listed.code === null ? 'timed out' : said };
	} catch (error) {
		return { failed: true, message: error instanceof Error ? error.message : messageOf(error) };
	}
}

/** The existing connection always gets the first chance. A successful listing is both the probe and the sign-in result. */
export async function inspectAgy(target: Target, known?: { readonly version?: string }, { signal, proxies }: AgyInspection = {}): Promise<AgyCheck> {
	const found = installOf(target);
	const stopped = { kind: 'failed', ...found, message: 'Cancelled' } as const;
	if (signal?.aborted) return stopped;
	const asked = known?.version ? { version: known.version } : await askVersion(target, signal);
	if (signal?.aborted) return stopped;
	if (!('version' in asked)) {
		return { kind: 'failed', ...found, message: diagnostic(asked.message) };
	}
	const install = { ...found, version: asked.version };
	const failure = (result: Extract<Listing, { message: string }>): AgyCheck => {
		const message = diagnostic(result.message);
		return result.failed ? { kind: 'failed', ...found, message }
			: { kind: 'notSignedIn', ...install, ...(message ? { message } : {}) };
	};
	const original = await listAgy(target, { signal, ...(proxies ? { timeoutMs: 18_000 } : {}) });
	if (signal?.aborted) return stopped;
	if ('models' in original) {
		return { kind: 'signedIn', ...install, models: original.models, ...(proxies ? { connection: { source: 'original' as const } } : {}) };
	}
	if (!proxies || !agyNetworkError(original.message)) return failure(original);

	// Each agy instance is expensive. Bound both the number of starts and total fallback time, one at a time.
	const until = Date.now() + 32_000;
	const candidates = await Promise.resolve().then(proxies).catch(() => []);
	let attempted = 0;
	for (const { source, url, bypass } of candidates) {
		if (signal?.aborted) return stopped;
		const remaining = until - Date.now();
		if (attempted >= 5 || remaining <= 0) break;
		attempted++;
		const apply = (extra?: ProcessEnv) => proxyEnv(url, bypass, extra);
		const result = await listAgy(target, { signal, env: apply(), timeoutMs: Math.min(12_000, remaining) });
		if (signal?.aborted) return stopped;
		if ('models' in result) {
			return { kind: 'signedIn', ...install, models: result.models, connection: { source, apply } };
		}
		if (accountOrProgramError(result.message)) return failure(result);
	}
	return { kind: 'networkError', ...install, attempted };
}

/** Finds agy and asks it. On Windows, both this computer and WSL are looked at. */
export async function detectAgy(options: LocateOptions): Promise<{ check: AgyCheck; target?: Target }> {
	const target = await locateProgram(AGY_PROGRAM, options, agyConfigDir(options.home, options.platform));
	return target ? { check: await inspectAgy(target), target } : { check: agyNotInstalled(options.platform) };
}

/** What a check says when no agy was found (on Windows, WSL was looked in too). */
export const agyNotInstalled = (platform: string): AgyCheck => ({ kind: 'notInstalled', lookedInWsl: platform === 'win32' });
