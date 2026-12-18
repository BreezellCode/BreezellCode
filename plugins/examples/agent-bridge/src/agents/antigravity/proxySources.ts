/** Read proxy settings only after agy itself reports a connection problem. No network scans or system changes. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import * as path from 'node:path';
import { envValue, windowsPowerShell, windowsSystem, wslArgs, wslExe, type Env, type Runner, type Target } from '../../core/cli';
import type { ProcessEnv } from '../../core/turn';

export type ProxySource = 'editor' | 'environment' | 'system' | 'winhttp' | 'wsl' | 'client';
export type ProxyCandidate = { source: ProxySource; url: string; bypass?: string };
export interface ProxyContext {
	readonly env: Env;
	readonly platform: string;
	readonly home: string;
	readonly run: Runner;
	/** Only user settings. A project must never be able to redirect agy's account traffic. */
	readonly editorProxy?: string;
	readonly terminalEnvs?: readonly Env[];
	/** Windows addresses for older WSL releases without wslinfo. */
	readonly interfaces?: typeof networkInterfaces;
}

const proxyNames = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'];
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const google = 'https://daily-cloudcode-pa.googleapis.com/';

/** Only proxy origins. A URL containing credentials must never become part of a WSL command or a log. */
export function proxyOrigin(value: string, scheme = 'http'): string | undefined {
	const raw = typeof value === 'string' ? value.trim() : '';
	const match = raw.length <= 512 && /^(?:(https?|socks(?:5h?)?):\/\/)?(\[[a-f0-9:.]+\]|[\w.-]+)(?::(\d{1,5}))?\/?$/i.exec(raw);
	if (!match || (!match[1] && !match[3]) || match[2].startsWith('.') || match[2].includes('..') || (/^[0-9.]+$/.test(match[2]) && !isIPv4(match[2]))) {
		return undefined;
	}
	try {
		const protocol = (match[1] ?? scheme).toLowerCase().replace(/^socks(?:5h)?$/, 'socks5');
		const url = new URL(`${protocol}://${match[2].toLowerCase()}${match[3] ? ':' + match[3] : ''}`);
		if (!['http', 'https', 'socks5'].includes(protocol) || !url.hostname || url.port === '0' || (protocol === 'socks5' && !url.port)) {
			return undefined;
		}
		return `${protocol}://${url.host}`;
	} catch {
		return undefined;
	}
}

function values(env: Env, key: string): string[] {
	return [...new Set([env[key], env[key.toLowerCase()], envValue(env, key)].filter((v): v is string => typeof v === 'string' && !!v.trim()))];
}

function exclusions(...entries: (string | undefined)[]): string {
	const parts = entries.flatMap(raw => (raw ?? '').split(/[,;\s]+/)).map(s => s.replace(/^\*\./, '.'));
	return [...new Set(['localhost', '127.0.0.1', '::1', ...parts.filter(s => /^[\w.*:[\]/-]+$/.test(s))])].join(',');
}

/** Apply just to agy and its children. Go reads the upper case names first, other clients may use lower case. */
export function proxyEnv(url: string, bypass: string | undefined, extra?: ProcessEnv): ProcessEnv {
	const skip = exclusions(bypass, extra?.NO_PROXY ?? undefined, extra?.no_proxy ?? undefined);
	return { ...extra, http_proxy: url, https_proxy: url, all_proxy: url, no_proxy: skip, HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, NO_PROXY: skip };
}

type Add = (source: ProxySource, value?: string, scheme?: string, bypass?: string) => void;

/** WinINET and WinHTTP may list a different proxy for each destination protocol. */
function windowsServers(servers: string, source: ProxySource, add: Add, bypass?: string): void {
	const fields = servers.split(';').map(part => part.trim());
	for (const protocol of ['https', 'http', 'socks5', 'socks', '']) {
		for (const part of fields) {
			const [key, value, extra] = part.split('=').map(s => s.trim());
			if (extra === undefined && (value === undefined ? !protocol : key.toLowerCase() === protocol)) {
				add(source, value ?? key, protocol.startsWith('socks') ? 'socks5' : 'http', bypass);
			}
		}
	}
}

type Read = (file: string, args: string[], timeoutMs?: number) => Promise<string>;

const powershell = (context: ProxyContext, read: Read, command: string, timeoutMs?: number) =>
	read(...windowsPowerShell(context.env, command), timeoutMs);

/** Last resort for portable Windows proxy clients without system settings. Only consider known proxy ports
 * already listening on this machine and owned by a supported client. No port scans or controller requests. */
async function listeningClients(context: ProxyContext, read: Read, add: Add): Promise<void> {
	const listeners = await powershell(context, read, [
		"$ids=@(Get-Process -Name xray,v2ray,sing-box,mihomo,clash,clash-meta,verge-mihomo,verge-mihomo-alpha -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)",
		"if($ids.Count){Get-NetTCPConnection -State Listen -OwningProcess $ids -ErrorAction SilentlyContinue | ForEach-Object {if($_.LocalAddress -in '127.0.0.1','0.0.0.0','::','::1'){Write-Output ($_.LocalAddress+' '+$_.LocalPort)}}}",
	].join(';'), 4500); // Loading the Windows NetTCPIP module alone can take over two seconds.
	for (const line of listeners.split(/\r?\n/)) {
		const match = /^(127\.0\.0\.1|0\.0\.0\.0|::1?) (7890|7891|7897|1080|10808|10809|2080)$/.exec(line.trim());
		if (!match) continue;
		const [, address, port] = match;
		const host = address === '::1' ? '[::1]' : '127.0.0.1';
		add('client', host + ':' + port, /^(7891|1080|10808)$/.test(port) ? 'socks5' : 'http');
	}
}

async function windows(context: ProxyContext, read: Read, add: Add): Promise<void> {
	const system = windowsSystem(context.env);
	const reg = (key: string, pattern: string) => read(path.win32.join(system, 'reg.exe'), ['query', key, '/f', pattern, '/v']);
	const internet = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
	const [settings, auto, winHttp, user] = await Promise.all([
		reg(internet, 'Proxy*'), reg(internet, 'Auto*'),
		read(path.win32.join(system, 'netsh.exe'), ['winhttp', 'show', 'proxy']),
		reg('HKCU\\Environment', '*_proxy'),
	]);
	const field = (name: string, data = settings) => new RegExp(`^\\s*${name}\\s+REG_\\w+[ \\t]+(.+)$`, 'im').exec(data)?.[1].trim();
	if (Number(field('ProxyEnable')) === 1) {
		windowsServers(field('ProxyServer') ?? '', 'system', add, field('ProxyOverride'));
	}
	// netsh localizes its labels. The server line is followed by the bypass list.
	const entries = winHttp.split(/\r?\n/).map(line => /^\s*[^:：]+[:：]\s*(.+)$/.exec(line)?.[1].trim()).filter(Boolean);
	if (entries[0] && /:\d+/.test(entries[0])) {
		windowsServers(entries[0], 'winhttp', add, entries[1]);
	}
	// A GUI app may have started before the user set these variables, or without shell variables.
	for (const name of proxyNames) {
		add('environment', field(name, user), 'http', field('NO_PROXY', user));
	}
	if (field('AutoConfigURL', auto) || Number(field('AutoDetect', auto)) === 1) {
		// Let Windows apply the user's PAC file to this one URL. Never evaluate a PAC in the extension.
		const resolved = await powershell(context, read,
			`$u=[uri]'${google}';$p=[Net.WebRequest]::GetSystemWebProxy().GetProxy($u);if($p -and $p -ne $u){$p.AbsoluteUri}`);
		add('system', resolved);
	}
}

function hostPort(host: string | undefined, port: string | undefined): string | undefined {
	return host && port && /^\d+$/.test(port) ? `${host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host}:${port}` : undefined;
}

async function desktop(platform: string, read: Read, add: Add): Promise<void> {
	if (platform === 'darwin') {
		const system = await read('/usr/sbin/scutil', ['--proxy']);
		const field = (name: string) => new RegExp(`^\\s*${name}\\s*:[ \\t]+(.+)$`, 'm').exec(system)?.[1].trim();
		const exceptions = /ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/.exec(system)?.[1].replace(/\d+\s*:/g, ' ');
		for (const protocol of ['HTTPS', 'HTTP', 'SOCKS']) {
			if (field(protocol + 'Enable') === '1') {
				add('system', hostPort(field(protocol + 'Proxy'), field(protocol + 'Port')), protocol === 'SOCKS' ? 'socks5' : 'http', exceptions);
			}
		}
		return;
	}
	const setting = async (name: string, protocol = '') => (await read('/usr/bin/gsettings', ['get', 'org.gnome.system.proxy' + protocol, name])).replace(/^['"]|['"]$/g, '');
	const [mode, system] = await Promise.all([setting('mode'), read('/usr/bin/proxy', [google])]);
	if (mode === 'manual') {
		const bypass = (await setting('ignore-hosts')).replace(/['"\[\]]/g, '');
		const entries = await Promise.all(['https', 'http', 'socks'].map(async name => {
			const [host, port] = await Promise.all([setting('host', '.' + name), setting('port', '.' + name)]);
			return hostPort(host, port);
		}));
		entries.forEach((entry, i) => add('system', entry, i === 2 ? 'socks5' : 'http', bypass));
	}
	for (const url of system.split(/\s+/)) {
		if (/^(?:https?|socks(?:5h?)?):\/\//i.test(url)) {
			add('system', url);
		}
	}
}

/** Only local listening ports declared by the user's proxy app. Do not use node, subscription or controller URLs. */
async function clientPorts(context: ProxyContext, add: Add, signal: AbortSignal): Promise<void> {
	const { home, env, platform } = context;
	const { join, isAbsolute } = platform === 'win32' ? path.win32 : path.posix;
	const config = envValue(env, 'XDG_CONFIG_HOME') || join(home, '.config');
	const data = platform === 'win32' ? envValue(env, 'APPDATA') : platform === 'darwin' ? join(home, 'Library', 'Application Support') : envValue(env, 'XDG_DATA_HOME') || join(home, '.local', 'share');
	const paths = [join(config, 'mihomo', 'config.yaml'), join(config, 'clash', 'config.yaml')];
	if (data) {
		paths.unshift(join(data, 'io.github.clash-verge-rev.clash-verge-rev', 'clash-verge.yaml'));
	}
	for (const file of paths) {
		if (signal.aborted) return;
		if (!isAbsolute(file) || (platform === 'win32' && !/^[a-z]:\\/i.test(file))) continue;
		const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
		if (!handle) continue;
		try {
			if (!(await handle.stat()).isFile()) continue;
			const bytes = Buffer.alloc(8192);
			const { bytesRead } = await handle.read(bytes);
			const header = bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '');
			for (const match of header.matchAll(/^(mixed-port|port|socks-port):[ \t]*['"]?(\d{1,5})['"]?[ \t]*(?:#.*)?$/gm)) {
				add('client', '127.0.0.1:' + match[2], match[1] === 'socks-port' ? 'socks5' : 'http');
			}
		} catch {
			// A proxy app may be replacing its file.
		} finally {
			await handle.close().catch(() => {});
		}
	}
}

export async function discoverProxies(context: ProxyContext, target: Target, signal: AbortSignal): Promise<ProxyCandidate[]> {
	// agy uses HTTPS_PROXY for Google. A native CLI has just tried this exact setting.
	const inherited = target.where === 'native' ? values(context.env, 'HTTPS_PROXY')[0] : undefined;
	const tried = inherited && /^https?:\/\//i.test(inherited) ? proxyOrigin(inherited) : undefined;
	const candidates = new Map<string, ProxyCandidate>();
	const add: Add = (source, raw, scheme, bypass) => {
		const url = raw && proxyOrigin(raw, scheme);
		if (!url || signal.aborted || url === tried) return;
		const existing = candidates.get(url);
		if (existing) {
			existing.bypass = exclusions(existing.bypass, bypass);
		} else if (candidates.size < 24) {
			candidates.set(url, { source, url, bypass });
		}
	};
	const read: Read = async (file, args, timeoutMs = 1800) => {
		if (signal.aborted) return '';
		try {
			const result = await context.run(file, args, { timeoutMs, signal });
			return result.code === 0 ? result.stdout.trim() : '';
		} catch {
			return '';
		}
	};
	const fromEnv = (env: Env, source: ProxySource) => {
		for (const name of proxyNames) {
			for (const value of values(env, name)) add(source, value, 'http', values(env, 'NO_PROXY').join(','));
		}
	};
	if (signal.aborted) return [];
	add('editor', context.editorProxy);
	fromEnv(context.env, 'environment');
	for (const env of context.terminalEnvs ?? []) fromEnv(env, 'editor');
	const [output] = await Promise.all([
		target.where === 'wsl' ? read(wslExe(context.env), wslArgs(target.distro, [
			'for k in HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy NO_PROXY no_proxy; do printf %s= $k; printenv $k || echo; done',
			'echo WSL_MODE=$(wslinfo --networking-mode 2>/dev/null)',
			'ip -4 route show default 2>/dev/null || :',
		].join('; '), true)) : '',
		context.platform === 'win32' ? windows(context, read, add) : desktop(context.platform, read, add),
	]);
	let gateway: string | undefined;
	let wslSkip: string | undefined;
	if (output) {
		const pairs = [...output.matchAll(/^((?:https?|all|no)_proxy)=(.+)$/gim)];
		const env = Object.fromEntries(pairs.map(m => [m[1], m[2].trim()]));
		fromEnv(env, 'wsl');
		wslSkip = values(env, 'NO_PROXY').join(',');
		const mode = /^WSL_MODE=([a-z]*)\r?$/im.exec(output)?.[1]?.toLowerCase();
		const gw = /^default via ([\d.]+) /m.exec(output)?.[1];
		// Older WSL has no wslinfo. A LAN router must never be mistaken for the Windows host.
		if (gw && isIPv4(gw) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(gw) &&
			(mode === 'nat' || (!mode && Object.entries((context.interfaces ?? networkInterfaces)()).some(([name, rows]) => /wsl/i.test(name) && rows?.some(row => row.address === gw))))) {
			gateway = gw;
		}
	}
	await clientPorts(context, add, signal);
	if (signal.aborted) return [];
	if (context.platform === 'win32' && ![...candidates.values()].some(c => c.source === 'system' || c.source === 'client' || c.source === 'winhttp')) {
		await listeningClients(context, read, add);
	}
	if (signal.aborted) return [];
	const skip = exclusions(...values(context.env, 'NO_PROXY'), ...(context.terminalEnvs ?? []).flatMap(env => values(env, 'NO_PROXY')), wslSkip);
	const result = new Map<string, ProxyCandidate>();
	for (const candidate of candidates.values()) {
		const url = new URL(candidate.url);
		const bypass = exclusions(skip, candidate.bypass);
		if (bypass.split(',').includes('*')) continue;
		result.set(candidate.url, { ...candidate, bypass });
		// In NAT mode only, a Windows loopback proxy may also listen on the WSL host interface.
		if (gateway && candidate.source !== 'wsl' && loopback.has(url.hostname)) {
			url.hostname = gateway;
			const mapped = `${url.protocol}//${url.host}`;
			if (!candidates.has(mapped)) result.set(mapped, { ...candidate, url: mapped, bypass });
		}
	}
	// Give distinct sources a chance within the bounded number of CLI starts.
	const sources = new Set<ProxySource>();
	const primary: ProxyCandidate[] = [], rest: ProxyCandidate[] = [];
	for (const candidate of result.values()) {
		(sources.has(candidate.source) ? rest : primary).push(candidate);
		sources.add(candidate.source);
	}
	return [...primary, ...rest];
}
