/*
 * Smart skill links and symlink realpath read rules across Breezell, Claude Code and Antigravity CLI.
 *
 * Skills placed in `.breezell/skills`, `.claude/skills`, `.agents/skills` or the user's global skill folders are
 * exposed to the other agent through directory junctions (Windows, no elevation needed) or directory symlinks (POSIX)
 * inside this plugin's own storage folder, never touching the user's project or global config. Native and linked
 * skills whose symlinks or junctions resolve outside the workspace have their real target folders added to the run's
 * read rules so headless permission checks do not refuse `SKILL.md` or bundled reference files.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Setting under `agentBridge`: share skills across Breezell, Claude Code and Antigravity CLI via smart links. */
export const SHARED_SKILLS_KEY = 'sharedSkills';
/** How long a folder's discovered skill links and realpaths are reused before checking disk again. */
export const SKILL_BRIDGE_TTL_MS = 30_000;
/** Total global+native skill ceiling so cross-ecosystem global skills never flood the prompt or overflow agy's 20k budget. */
const GLOBAL_SKILL_CAP = 45;
const WORKSPACE_SKILL_CAP = 25;

export type SkillAgentKind = 'claudeCode' | 'antigravity';

export interface SkillBridgeOptions {
	readonly agent: SkillAgentKind;
	readonly sharedSkills: boolean;
	readonly storageRoot: string;
	readonly home: string;
	readonly configDir?: string;
	readonly localRoots: readonly string[];
	readonly platform: string;
	readonly wsl?: boolean;
	readonly agentPathOf: (localPath: string) => string;
	readonly now?: () => number;
}

export interface SkillBridgeResult {
	/** Extra `--add-dir` folders for Claude Code (holds `.claude/skills/<name>` junctions/symlinks). */
	readonly addDirs: readonly string[];
	/** Skill folder paths for Antigravity CLI's `.agents/skills.json` (`entries: [{ path }]`). */
	readonly skillEntries: readonly string[];
	/** Resolved folder paths (ending in `/`, in the agent's spelling) that the agent may read without asking. */
	readonly readableDirs: readonly string[];
}

const EMPTY_RESULT: SkillBridgeResult = { addDirs: [], skillEntries: [], readableDirs: [] };
const cache = new Map<string, { readonly at: number; readonly result: SkillBridgeResult }>();
const CACHE_MAX = 32;

export function clearSkillBridgeCache(): void {
	cache.clear();
}

const normKey = (dir: string, win: boolean): string => {
	const plain = dir.replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '');
	return win || /^[A-Za-z]:/.test(plain) || plain.startsWith('//') ? plain.toLowerCase() : plain;
};

const isWithinAny = (candidate: string, roots: ReadonlySet<string>, win: boolean): boolean => {
	const key = normKey(candidate, win);
	for (const root of roots) {
		if (key === root || key.startsWith(`${root}/`)) {
			return true;
		}
	}
	return false;
};

const isSafeReadableDir = (agentDir: string): boolean => {
	if (!agentDir || agentDir.length > 1024 || /[*?"<>|\0]/.test(agentDir)) {
		return false;
	}
	const plain = agentDir.replace(/\\/g, '/').replace(/\/+$/, '');
	if (!plain || (!plain.startsWith('/') && !/^[A-Za-z]:\//.test(plain))) {
		return false;
	}
	return !/^[A-Za-z]:$/.test(plain) && !/^\/mnt\/[A-Za-z]$/i.test(plain) && !/^\/\/[^/]+(\/[^/]+)?$/.test(plain);
};

async function readSkillFrontmatterName(skillFile: string): Promise<string | undefined> {
	let handle: fs.promises.FileHandle | undefined;
	try {
		handle = await fs.promises.open(skillFile, 'r');
		const buf = Buffer.allocUnsafe(1024);
		const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
		const head = buf.toString('utf8', 0, bytesRead);
		if (!head.startsWith('---')) {
			return undefined;
		}
		const end = head.indexOf('\n---', 3);
		const block = end >= 0 ? head.slice(3, end) : head.slice(3);
		const match = /^\s*name\s*:\s*['"]?([^\r\n'"#]+)['"]?/m.exec(block);
		return match?.[1]?.trim() || undefined;
	} catch {
		return undefined;
	} finally {
		await handle?.close().catch(() => undefined);
	}
}

type FoundSkill = { readonly folderName: string; readonly skillDir: string; readonly realTarget: string; readonly declaredName?: string };

async function scanSkillsIn(parentDir: string): Promise<FoundSkill[]> {
	if (!fs.existsSync(parentDir)) {
		return [];
	}
	let entries: fs.Dirent[];
	try {
		entries = await fs.promises.readdir(parentDir, { withFileTypes: true });
	} catch {
		return [];
	}
	entries.sort((a, b) => a.name.localeCompare(b.name));
	const found: FoundSkill[] = [];
	for (const entry of entries) {
		if (!entry.name || entry.name.startsWith('.') || !/^[A-Za-z0-9._-]+$/.test(entry.name)) {
			continue;
		}
		if (!entry.isDirectory() && !entry.isSymbolicLink()) {
			continue;
		}
		const skillDir = path.join(parentDir, entry.name);
		const skillFile = path.join(skillDir, 'SKILL.md');
		const stat = await fs.promises.stat(skillFile).catch(() => undefined);
		if (!stat?.isFile()) {
			continue;
		}
		const realTarget = await fs.promises.realpath(skillDir).catch(() => skillDir);
		const declaredName = await readSkillFrontmatterName(skillFile);
		found.push({ folderName: entry.name, skillDir, realTarget, ...(declaredName ? { declaredName } : {}) });
	}
	return found;
}

/** Unlinks only a symbolic link or Windows junction; never recurses into target directories. */
async function unlinkIfSymlink(linkPath: string): Promise<boolean> {
	const stat = await fs.promises.lstat(linkPath).catch(() => undefined);
	if (!stat) {
		return true;
	}
	if (!stat.isSymbolicLink()) {
		return false;
	}
	return fs.promises.unlink(linkPath).then(() => true, () => false);
}

async function ensureDirectoryLink(targetDir: string, linkPath: string, win: boolean): Promise<boolean> {
	if (win && !/^[A-Za-z]:[\\/]/.test(targetDir)) {
		// Windows junctions require a local drive target (not a \\wsl.localhost UNC share).
		return false;
	}
	const current = await fs.promises.readlink(linkPath).catch(() => undefined);
	if (current && normKey(path.resolve(path.dirname(linkPath), current), win) === normKey(targetDir, win)) {
		return true;
	}
	if (!await unlinkIfSymlink(linkPath)) {
		return false;
	}
	return fs.promises.symlink(targetDir, linkPath, win ? 'junction' : 'dir').then(() => true, () => false);
}

export async function prepareSkillBridge(options: SkillBridgeOptions): Promise<SkillBridgeResult> {
	const win = options.platform === 'win32';
	const now = options.now ? options.now() : Date.now();
	const roots = [...new Map(options.localRoots.filter(Boolean).map(r => [normKey(r, win), r])).values()];
	const key = [options.agent, options.sharedSkills ? '1' : '0', options.storageRoot, options.home, options.configDir ?? '', options.platform, options.wsl ? 'wsl' : 'native', ...roots].join('\0');
	const hit = cache.get(key);
	if (hit && now - hit.at < SKILL_BRIDGE_TTL_MS) {
		return hit.result;
	}

	const workspaceRoots = new Set<string>(roots.map(r => normKey(r, win)));
	const readableLocal = new Map<string, string>();
	const addReadableLocal = (dir: string) => {
		const k = normKey(dir, win);
		if (k && !readableLocal.has(k)) {
			readableLocal.set(k, dir);
		}
	};

	// Workspace folders that are themselves symlinks or junctions: allow their resolved targets too.
	for (const root of roots) {
		if (!fs.existsSync(root)) {
			continue;
		}
		const real = await fs.promises.realpath(root).catch(() => undefined);
		if (real && normKey(real, win) !== normKey(root, win)) {
			addReadableLocal(real);
			workspaceRoots.add(normKey(real, win));
		}
	}

	const uniqueDirs = (candidates: (string | undefined)[]): string[] => {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const dir of candidates) {
			if (!dir) {
				continue;
			}
			const k = normKey(dir, win);
			if (k && !seen.has(k)) {
				seen.add(k);
				out.push(dir);
			}
		}
		return out;
	};

	const home = options.home;
	const cfg = options.configDir;
	const nativeParents = options.agent === 'antigravity'
		? uniqueDirs([
			...roots.flatMap(r => [path.join(r, '.agent', 'skills'), path.join(r, '.agents', 'skills'), path.join(r, '.gemini', 'skills')]),
			cfg ? path.join(cfg, 'skills') : undefined,
			cfg ? path.join(cfg, 'builtin', 'skills') : undefined,
			home ? path.join(home, '.gemini', 'antigravity-cli', 'skills') : undefined,
			home ? path.join(home, '.gemini', 'antigravity', 'skills') : undefined,
			home ? path.join(home, '.gemini', 'skills') : undefined,
			home ? path.join(home, '.agents', 'skills') : undefined,
		])
		: uniqueDirs([
			...roots.flatMap(r => [path.join(r, '.claude', 'skills')]),
			cfg ? path.join(cfg, 'skills') : undefined,
			home ? path.join(home, '.claude', 'skills') : undefined,
		]);

	const nativeParentKeys = new Set(nativeParents.map(d => normKey(d, win)));
	const seenSkills = new Set<string>();
	let nativeCount = 0;

	for (const parent of nativeParents) {
		const parentKey = normKey(parent, win);
		for (const skill of await scanSkillsIn(parent)) {
			nativeCount++;
			seenSkills.add(skill.folderName.toLowerCase());
			if (skill.declaredName) {
				seenSkills.add(skill.declaredName.toLowerCase());
			}
			const realKey = normKey(skill.realTarget, win);
			if (realKey !== normKey(skill.skillDir, win) && !realKey.startsWith(`${parentKey}/`) && !isWithinAny(skill.realTarget, workspaceRoots, win)) {
				addReadableLocal(skill.realTarget);
			}
		}
	}

	const bridged: FoundSkill[] = [];
	if (options.sharedSkills) {
		const workspaceExternal = options.agent === 'antigravity'
			? uniqueDirs(roots.flatMap(r => [path.join(r, '.breezell', 'skills'), path.join(r, '.claude', 'skills')]))
			: uniqueDirs(roots.flatMap(r => [path.join(r, '.breezell', 'skills'), path.join(r, '.agents', 'skills'), path.join(r, '.agent', 'skills'), path.join(r, '.gemini', 'skills')]));
		// Global cross-agent bridging only shares curated active global skill dirs (~/.claude/skills <-> ~/.gemini/antigravity-cli/skills
		// and ~/.agents/skills), never ~/.breezell/skills (Breezell's master catalog, which holds disabled/uninstalled pool items too).
		const globalExternal = options.agent === 'antigravity'
			? uniqueDirs([
				home ? path.join(home, '.claude', 'skills') : undefined,
			])
			: uniqueDirs([
				home ? path.join(home, '.agents', 'skills') : undefined,
				home ? path.join(home, '.gemini', 'antigravity-cli', 'skills') : undefined,
				home ? path.join(home, '.gemini', 'skills') : undefined,
			]);

		const collectFrom = async (parents: readonly string[], limit: () => number) => {
			for (const parent of parents) {
				if (nativeParentKeys.has(normKey(parent, win)) || limit() <= 0) {
					continue;
				}
				for (const skill of await scanSkillsIn(parent)) {
					if (limit() <= 0) {
						break;
					}
					const folderKey = skill.folderName.toLowerCase();
					const nameKey = skill.declaredName?.toLowerCase();
					if (seenSkills.has(folderKey) || (nameKey && seenSkills.has(nameKey))) {
						continue;
					}
					seenSkills.add(folderKey);
					if (nameKey) {
						seenSkills.add(nameKey);
					}
					bridged.push(skill);
				}
			}
		};

		// Workspace skills always come first; global cross-ecosystem skills stay within GLOBAL_SKILL_CAP across native + bridged.
		await collectFrom(workspaceExternal, () => WORKSPACE_SKILL_CAP - bridged.length);
		const workspaceBridged = bridged.length;
		const globalLimit = () => Math.max(0, GLOBAL_SKILL_CAP - nativeCount - (bridged.length - workspaceBridged));
		await collectFrom(globalExternal, globalLimit);
	}

	const hash = createHash('sha1').update(roots.join('\0') || 'global').digest('hex').slice(0, 16);
	const bridgeRoot = path.join(options.storageRoot, 'shared-skills', options.agent === 'claudeCode' ? 'claude-code' : 'antigravity', hash);
	const linksDir = options.agent === 'claudeCode' ? path.join(bridgeRoot, '.claude', 'skills') : path.join(bridgeRoot, 'skills');

	const addDirs: string[] = [];
	const skillEntries: string[] = [];

	if (bridged.length > 0) {
		const madeDir = await fs.promises.mkdir(linksDir, { recursive: true }).then(() => true, () => false);
		if (madeDir) {
			const wanted = new Set(bridged.map(s => s.folderName));
			const existing = await fs.promises.readdir(linksDir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
			for (const entry of existing) {
				if (!wanted.has(entry.name)) {
					await unlinkIfSymlink(path.join(linksDir, entry.name));
				}
			}
		}
		let linkedCount = 0;
		for (const skill of bridged) {
			const linkPath = path.join(linksDir, skill.folderName);
			const linked = madeDir && (!options.wsl || /^[A-Za-z]:[\\/]/.test(linkPath)) && await ensureDirectoryLink(skill.realTarget, linkPath, win);
			if (linked) {
				linkedCount++;
				if (options.agent === 'antigravity') {
					skillEntries.push(options.agentPathOf(linkPath));
				}
				addReadableLocal(skill.realTarget);
			} else if (options.agent === 'antigravity') {
				skillEntries.push(options.agentPathOf(skill.skillDir));
				addReadableLocal(skill.skillDir);
				addReadableLocal(skill.realTarget);
			}
		}
		if (linkedCount > 0) {
			addReadableLocal(bridgeRoot);
			if (options.agent === 'claudeCode') {
				addDirs.push(options.agentPathOf(bridgeRoot));
			}
		}
	} else if (fs.existsSync(linksDir)) {
		// Clean up stale links if sharedSkills was turned off or all external skills were removed.
		const existing = await fs.promises.readdir(linksDir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
		for (const entry of existing) {
			await unlinkIfSymlink(path.join(linksDir, entry.name));
		}
	}

	const readableSet = new Set<string>();
	for (const localDir of readableLocal.values()) {
		const agentDir = options.agentPathOf(localDir).replace(/[\\/]+$/, '');
		if (!isSafeReadableDir(agentDir)) {
			continue;
		}
		for (const spelling of new Set([agentDir.replace(/\\/g, '/'), agentDir])) {
			readableSet.add(`${spelling}/`);
		}
	}

	const result: SkillBridgeResult = !addDirs.length && !skillEntries.length && !readableSet.size
		? EMPTY_RESULT
		: { addDirs, skillEntries, readableDirs: [...readableSet] };
	if (cache.size >= CACHE_MAX) {
		cache.delete(cache.keys().next().value!);
	}
	cache.set(key, { at: now, result });
	return result;
}
