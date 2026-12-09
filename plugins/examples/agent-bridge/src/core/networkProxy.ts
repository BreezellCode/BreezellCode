/*
 * Lightweight, driverless network & system-proxy bridge for Antigravity CLI (agy).
 *
 * Why this exists:
 * - Google's Antigravity endpoints (`daily-cloudcode-pa.googleapis.com`, `cloudcode-pa.googleapis.com`,
 *   `aicode.googleapis.com`, `oauth2.googleapis.com`) enforce regional restrictions and are unreachable directly from
 *   mainland China without a proxy.
 * - `agy` is a Go binary using `net/http.ProxyFromEnvironment`, which ignores OS-level GUI system proxies (Windows
 *   WinINET `Internet Settings` set by Clash / Clash Verge / v2rayN / sing-box "System Proxy" mode, macOS `scutil`,
 *   GNOME `gsettings`, and editor `http.proxy`) unless `HTTPS_PROXY` / `HTTP_PROXY` environment variables are injected,
 *   and times out when `HTTPS_PROXY` points directly to a `socks5://` listener.
 *
 * What this module provides (zero extra permissions, zero kernel drivers / TUN requirement):
 * 1. Cross-platform system proxy detection aligned with Breezell's own Model Management network resolver.
 * 2. Built-in RFC 1928/1929 SOCKS5-to-HTTP-CONNECT loopback bridge (`127.0.0.1:0`) so SOCKS5-only proxies work seamlessly.
 * 3. Mandatory `NO_PROXY=127.0.0.1,localhost,::1,...` preservation so Breezell's local MCP HTTP server & hooks stay direct.
 * 4. Smart `auto` mode: uses verified System Proxy automatically when enabled, falls back to verified Direct connection
 *    when System Proxy is off or closed, fails over on regional/network errors, and alerts the user with actionable
 *    configuration guidance when neither path can reach Antigravity.
 */
import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import * as http from 'node:http';
import * as net from 'node:net';
import * as tls from 'node:tls';
import type { Env, Target } from './cli';
import { envValue } from './cli';
import { fill, languageKey, type LanguageKey } from './texts';

export const AGY_PROXY_SECTION = 'agentBridge';
export const AGY_PROXY_MODE_KEY = 'antigravity.proxyMode';
export const AGY_PROXY_URL_KEY = 'antigravity.proxyUrl';
export const AGY_PROXY_CONFIGURE_COMMAND = 'agentBridge.antigravity.configureProxy';

export const AGY_PROBE_HOST = 'daily-cloudcode-pa.googleapis.com';
export const AGY_PROBE_PORT = 443;

const ROUTE_CACHE_TTL_MS = 3 * 60_000;
/** A healthy route older than the TTL is still reused (after a ~1 ms local proxy port check) while it refreshes in the background. */
const ROUTE_STALE_MAX_MS = 6 * 60 * 60_000;
/** How long a detected OS / editor system proxy is reused before `reg query` / `scutil` / `gsettings` runs again. */
const SYSTEM_PROXY_CACHE_MS = 15_000;
/** Local proxy liveness check (TCP connect only) used before reusing a stale route. */
const UPSTREAM_ALIVE_TIMEOUT_MS = 400;
const ALERT_COOLDOWN_MS = 90_000;
const DIRECT_PROBE_TIMEOUT_MS = 2_400;
const PROXY_PROBE_TIMEOUT_MS = 3_500;
const REG_QUERY_TIMEOUT_MS = 1_800;

export type ProxyMode = 'auto' | 'direct' | 'system' | 'custom';

export type ProxySource = 'vscode' | 'env' | 'wininet' | 'macos' | 'gnome';

export interface DetectedSystemProxy {
	readonly url: string;
	readonly source: ProxySource;
	readonly bypass?: readonly string[];
}

export type ProxyIssueKind =
	| 'direct_unreachable'
	| 'system_proxy_missing'
	| 'system_proxy_unreachable'
	| 'custom_proxy_invalid'
	| 'custom_proxy_unreachable'
	| 'both_unreachable'
	| 'region_restricted';

export interface ProbeOutcome {
	readonly ok: boolean;
	readonly latencyMs: number;
	readonly error?: string;
}

export interface ResolvedProxyRoute {
	readonly mode: ProxyMode;
	readonly effective: 'direct' | 'system' | 'custom';
	/** Display-safe upstream proxy URL (credentials redacted) when routing via proxy. */
	readonly displayProxyUrl?: string;
	/** Display-safe detected system proxy URL (even if unreachable or bypassed). */
	readonly detectedSystemProxy?: string;
	/** Environment variables to inject into `agy` child processes (`Target.ask` / `Target.start`). */
	readonly env: Readonly<Record<string, string>>;
	/** Verified probe result for the chosen route, when probed. */
	readonly reachable: boolean;
	readonly latencyMs?: number;
	readonly issue?: ProxyIssueKind;
	readonly detail?: string;
}

export type ExecCommand = (file: string, args: readonly string[], timeoutMs: number) => Promise<string>;
export type DirectProber = (host: string, port: number, timeoutMs: number) => Promise<ProbeOutcome>;
export type ProxyProber = (proxyUrl: string, host: string, port: number, timeoutMs: number) => Promise<ProbeOutcome>;
export type TcpProber = (host: string, port: number, timeoutMs: number) => Promise<boolean>;

/** Whether a TCP listener answers at `host:port` (no TLS, no request): a dead local proxy port fails in ~1 ms. */
export function defaultProbeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
	return new Promise(resolve => {
		let settled = false;
		const done = (ok: boolean) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				sock.destroy();
				resolve(ok);
			}
		};
		const sock = net.connect({ host, port }, () => done(true));
		const timer = setTimeout(() => done(false), timeoutMs);
		timer.unref?.();
		sock.on('error', () => done(false));
	});
}

export interface NetworkProxyTexts {
	readonly rowLabel: string;
	readonly routeDirect: string;
	readonly routeSystem: string;
	readonly routeCustom: string;
	readonly routeAutoPrefix: string;
	readonly routeUnverifiedSuffix: string;
	readonly pickerTitle: string;
	readonly pickerPlaceholderDetected: string;
	readonly pickerPlaceholderNone: string;
	readonly choiceAuto: string;
	readonly choiceAutoDetail: string;
	readonly choiceSystem: string;
	readonly choiceSystemDetailDetected: string;
	readonly choiceSystemDetailNone: string;
	readonly choiceDirect: string;
	readonly choiceDirectDetail: string;
	readonly choiceCustom: string;
	readonly choiceCustomDetailSet: string;
	readonly choiceCustomDetailEmpty: string;
	readonly choiceTest: string;
	readonly choiceTestDetail: string;
	readonly currentTag: string;
	readonly customInputTitle: string;
	readonly customInputPrompt: string;
	readonly customInputPlaceholder: string;
	readonly customInputInvalid: string;
	readonly testingProgress: string;
	readonly testResultOk: string;
	readonly testResultFail: string;
	readonly testSummary: string;
	readonly btnConfigure: string;
	readonly btnRecheck: string;
	readonly warnDirectUnreachable: string;
	readonly warnBothUnreachable: string;
	readonly warnSystemMissing: string;
	readonly warnSystemUnreachable: string;
	readonly warnCustomInvalid: string;
	readonly warnCustomUnreachable: string;
	readonly warnRegionRestricted: string;
}

export const NETWORK_PROXY_TEXTS: Readonly<Record<LanguageKey, NetworkProxyTexts>> = {
	'en': {
		rowLabel: 'Network',
		routeDirect: 'Direct',
		routeSystem: 'System proxy ({proxy})',
		routeCustom: 'Custom proxy ({proxy})',
		routeAutoPrefix: 'Auto · {route}',
		routeUnverifiedSuffix: ' · unreachable',
		pickerTitle: 'Antigravity CLI — Network & Proxy',
		pickerPlaceholderDetected: 'Detected system proxy: {proxy} (no TUN mode required)',
		pickerPlaceholderNone: 'No active OS system proxy detected',
		choiceAuto: '$(sparkle) Auto (Direct / System proxy)',
		choiceAutoDetail: 'Uses your active system proxy (Clash / V2Ray without TUN) when reachable, or connects directly when available.',
		choiceSystem: '$(globe) System proxy',
		choiceSystemDetailDetected: 'Always route through detected system proxy ({proxy}).',
		choiceSystemDetailNone: 'Always route through OS / editor system proxy (none detected right now).',
		choiceDirect: '$(arrow-swap) Direct',
		choiceDirectDetail: 'Send requests directly from this machine without any proxy.',
		choiceCustom: '$(settings-gear) Custom proxy…',
		choiceCustomDetailSet: 'Route through {proxy} (HTTP / HTTPS / SOCKS5 supported).',
		choiceCustomDetailEmpty: 'Specify an HTTP, HTTPS, or SOCKS5 proxy URL (e.g. http://127.0.0.1:7890 or socks5://127.0.0.1:10808).',
		choiceTest: '$(pulse) Test Antigravity connectivity now',
		choiceTestDetail: 'Probe direct connection and proxy latency to Google Antigravity endpoints.',
		currentTag: 'current',
		customInputTitle: 'Custom Proxy for Antigravity CLI',
		customInputPrompt: 'Enter an HTTP, HTTPS, or SOCKS5 proxy URL (e.g. http://127.0.0.1:7890 or socks5://127.0.0.1:10808)',
		customInputPlaceholder: 'http://127.0.0.1:7890',
		customInputInvalid: 'Enter a valid proxy address such as http://127.0.0.1:7890 or socks5://127.0.0.1:10808',
		testingProgress: 'Testing connection to Google Antigravity…',
		testResultOk: 'OK ({ms} ms)',
		testResultFail: 'Unreachable',
		testSummary: 'Antigravity network check — Direct: {direct} · Proxy ({proxy}): {proxyStatus}',
		btnConfigure: 'Network & Proxy…',
		btnRecheck: 'Check Again',
		warnDirectUnreachable: 'Antigravity CLI could not reach Google servers directly (regional or network restriction), and no system proxy is active. Turn on your Clash / V2Ray System Proxy (no TUN mode needed) or configure a custom proxy.',
		warnBothUnreachable: 'Antigravity CLI could not connect: detected system proxy ({proxy}) is unreachable (check if your proxy app is running), and direct connection is unavailable.',
		warnSystemMissing: 'Antigravity CLI is set to System proxy mode, but no active OS or editor system proxy was detected.',
		warnSystemUnreachable: 'Antigravity CLI could not connect through system proxy ({proxy}). Make sure your proxy client is running and its port is open.',
		warnCustomInvalid: 'Antigravity CLI custom proxy URL is empty or invalid. Please configure a valid HTTP or SOCKS5 proxy URL.',
		warnCustomUnreachable: 'Antigravity CLI could not connect through custom proxy ({proxy}). Verify the proxy address, port, and node status.',
		warnRegionRestricted: 'Connected to Google servers, but your current IP / proxy node region is not supported by Google Antigravity. Enable a proxy or switch your proxy node to a supported region.',
	},
	'zh-tw': {
		rowLabel: '網路路由',
		routeDirect: '本機直連',
		routeSystem: '系統代理（{proxy}）',
		routeCustom: '自訂代理（{proxy}）',
		routeAutoPrefix: '智慧自動 · {route}',
		routeUnverifiedSuffix: ' · 無法連線',
		pickerTitle: 'Antigravity CLI — 網路與代理設定',
		pickerPlaceholderDetected: '已偵測到系統代理：{proxy}（免開 TUN 模式即可直通）',
		pickerPlaceholderNone: '目前未偵測到已開啟的系統代理',
		choiceAuto: '$(sparkle) 智慧自動（推薦）',
		choiceAutoDetail: '開啟系統代理且可連通時自動走系統代理（免開 Clash TUN），未開代理或代理關閉時自動走本機直連。',
		choiceSystem: '$(globe) 系統代理',
		choiceSystemDetailDetected: '強制經由系統代理發出（目前偵測：{proxy}）。',
		choiceSystemDetailNone: '強制經由系統或編輯器代理發出（目前未偵測到系統代理）。',
		choiceDirect: '$(arrow-swap) 本機直連',
		choiceDirectDetail: '不經過任何代理，請求直接從本機發出。',
		choiceCustom: '$(settings-gear) 自訂代理…',
		choiceCustomDetailSet: '經由 {proxy} 發出（支援 HTTP / HTTPS / SOCKS5）。',
		choiceCustomDetailEmpty: '手動指定 HTTP、HTTPS 或 SOCKS5 代理位址（例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808）。',
		choiceTest: '$(pulse) 立即測試 Antigravity 網路連通性',
		choiceTestDetail: '即時檢測本機直連與代理到 Google Antigravity 服務的連線延遲與狀態。',
		currentTag: '目前',
		customInputTitle: 'Antigravity CLI 自訂代理位址',
		customInputPrompt: '請輸入 HTTP、HTTPS 或 SOCKS5 代理位址（例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808）',
		customInputPlaceholder: 'http://127.0.0.1:7890',
		customInputInvalid: '請輸入有效的代理位址，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808',
		testingProgress: '正在檢測 Google Antigravity 網路連通性…',
		testResultOk: '連通（{ms} ms）',
		testResultFail: '無法連通',
		testSummary: 'Antigravity 網路檢測 — 本機直連：{direct} · 代理（{proxy}）：{proxyStatus}',
		btnConfigure: '網路與代理…',
		btnRecheck: '重新檢查',
		warnDirectUnreachable: '無法直連存取 Google Antigravity 服務（可能受網路或地區限制），且未偵測到已開啟的系統代理。請開啟 Clash / V2Ray「系統代理」（無需開 TUN 模式）或設定自訂代理。',
		warnBothUnreachable: '無法連線至 Google Antigravity：偵測到的系統代理（{proxy}）無法連線（代理程式可能已關閉），且本機直連不可用。',
		warnSystemMissing: 'Antigravity CLI 已設為「系統代理」模式，但目前未偵測到已開啟的系統代理。',
		warnSystemUnreachable: '無法透過系統代理（{proxy}）連線至 Google Antigravity，請確認代理軟體已啟動且連接埠正常。',
		warnCustomInvalid: 'Antigravity CLI 的自訂代理位址為空或格式無效，請設定有效的 HTTP 或 SOCKS5 代理位址。',
		warnCustomUnreachable: '無法透過自訂代理（{proxy}）連線至 Google Antigravity，請檢查代理位址、連接埠與節點狀態。',
		warnRegionRestricted: '已連上 Google 伺服器，但目前 IP 或代理節點所在地區不受 Google Antigravity 支援。請開啟代理或將代理節點切換至支援地區（如美、日、新等）後重試。',
	},
	'zh-cn': {
		rowLabel: '网络路由',
		routeDirect: '本机直连',
		routeSystem: '系统代理（{proxy}）',
		routeCustom: '自定义代理（{proxy}）',
		routeAutoPrefix: '智能自动 · {route}',
		routeUnverifiedSuffix: ' · 不可达',
		pickerTitle: 'Antigravity CLI — 网络与代理设置',
		pickerPlaceholderDetected: '已检测到系统代理：{proxy}（无需开启 TUN 模式即可直通）',
		pickerPlaceholderNone: '当前未检测到已开启的系统代理',
		choiceAuto: '$(sparkle) 智能自动（推荐）',
		choiceAutoDetail: '开启系统代理且能连通时自动走系统代理（免开 Clash TUN），未开代理或直连可用时自动走本机直连。',
		choiceSystem: '$(globe) 系统代理',
		choiceSystemDetailDetected: '强制经系统代理发出（当前检测：{proxy}）。',
		choiceSystemDetailNone: '强制经操作系统或编辑器系统代理发出（当前未检测到系统代理）。',
		choiceDirect: '$(arrow-swap) 本机直连',
		choiceDirectDetail: '不经过任何代理，请求从本机直连发出。',
		choiceCustom: '$(settings-gear) 自定义代理…',
		choiceCustomDetailSet: '经 {proxy} 发出（支持 HTTP / HTTPS / SOCKS5）。',
		choiceCustomDetailEmpty: '手动指定 HTTP、HTTPS 或 SOCKS5 代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808）。',
		choiceTest: '$(pulse) 立即测试 Antigravity 网络连通性',
		choiceTestDetail: '即时检测本机直连与代理到 Google Antigravity 服务的连通延迟与状态。',
		currentTag: '当前',
		customInputTitle: 'Antigravity CLI 自定义代理地址',
		customInputPrompt: '请输入 HTTP、HTTPS 或 SOCKS5 代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808）',
		customInputPlaceholder: 'http://127.0.0.1:7890',
		customInputInvalid: '请输入有效的代理地址，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:10808',
		testingProgress: '正在检测 Google Antigravity 网络连通性…',
		testResultOk: '连通（{ms} ms）',
		testResultFail: '不可达',
		testSummary: 'Antigravity 网络检测 — 本机直连：{direct} · 代理（{proxy}）：{proxyStatus}',
		btnConfigure: '网络与代理…',
		btnRecheck: '重新检查',
		warnDirectUnreachable: '无法直连访问 Google Antigravity 服务（可能受当前网络或地区限制），且未检测到已开启的系统代理。请开启 Clash / V2Ray「系统代理」（无需开启 TUN 模式）或配置自定义代理。',
		warnBothUnreachable: '无法连接 Google Antigravity：检测到的系统代理（{proxy}）无法连通（代理软件可能未启动），且本机直连不可用。',
		warnSystemMissing: 'Antigravity CLI 已设为「系统代理」模式，但当前未检测到已开启的系统代理。',
		warnSystemUnreachable: '无法通过系统代理（{proxy}）连接 Google Antigravity，请确认代理客户端已启动且端口正常。',
		warnCustomInvalid: 'Antigravity CLI 的自定义代理地址为空或格式无效，请配置有效的 HTTP 或 SOCKS5 代理地址。',
		warnCustomUnreachable: '无法通过自定义代理（{proxy}）连接 Google Antigravity，请检查代理地址、端口与节点状态。',
		warnRegionRestricted: '已连接至 Google 服务器，但当前 IP 或代理节点所在地区暂不支持 Google Antigravity 服务。请开启代理或将代理节点切换至受支持地区（如美、日、新等）后重试。',
	},
};

export function parseProxyMode(raw: unknown): ProxyMode {
	return raw === 'direct' || raw === 'system' || raw === 'custom' || raw === 'auto' ? raw : 'auto';
}

/**
 * Normalizes a proxy server string from WinINET (`127.0.0.1:7897` or `http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:1080`),
 * environment variables, or user input into a canonical URL (`http://...`, `https://...`, `socks5://...`, `socks5h://...`).
 */
export function normalizeProxyUrl(raw: string | undefined): string | undefined {
	if (!raw) {
		return undefined;
	}
	let text = raw.trim();
	if (!text) {
		return undefined;
	}
	if (text.includes('=') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
		const map = new Map<string, string>();
		for (const part of text.split(';')) {
			const trimmed = part.trim();
			const eq = trimmed.indexOf('=');
			if (eq > 0) {
				const k = trimmed.slice(0, eq).trim().toLowerCase();
				const v = trimmed.slice(eq + 1).trim();
				if (v) {
					map.set(k, v);
				}
			}
		}
		const pickedHttps = map.get('https') ?? map.get('http');
		if (pickedHttps) {
			text = /^[a-z][a-z0-9+.-]*:\/\//i.test(pickedHttps) ? pickedHttps : `http://${pickedHttps}`;
		} else {
			const pickedSocks = map.get('socks5') ?? map.get('socks');
			if (!pickedSocks) {
				return undefined;
			}
			text = /^[a-z][a-z0-9+.-]*:\/\//i.test(pickedSocks) ? pickedSocks : `socks5://${pickedSocks}`;
		}
	} else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
		text = `http://${text}`;
	}
	try {
		const parsed = new URL(text);
		const proto = parsed.protocol.toLowerCase();
		if (proto !== 'http:' && proto !== 'https:' && proto !== 'socks5:' && proto !== 'socks5h:' && proto !== 'socks:') {
			return undefined;
		}
		if (!parsed.hostname || !parsed.port) {
			const defaultPort = proto === 'https:' ? '443' : proto === 'http:' ? '80' : '';
			if (!parsed.hostname || !defaultPort) {
				return undefined;
			}
		}
		const portNum = parsed.port ? Number(parsed.port) : (proto === 'https:' ? 443 : 80);
		if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
			return undefined;
		}
		const normalizedProto = proto === 'socks:' ? 'socks5:' : proto;
		const auth = parsed.username
			? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
			: '';
		const host = parsed.hostname.includes(':') && !parsed.hostname.startsWith('[') ? `[${parsed.hostname}]` : parsed.hostname;
		return `${normalizedProto}//${auth}${host}:${portNum}`;
	} catch {
		return undefined;
	}
}

/** Strips any `user:password@` credentials from a proxy URL before displaying in UI rows or alerts. */
export function redactProxyUrl(url: string | undefined): string {
	if (!url) {
		return '';
	}
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.includes(':') && !parsed.hostname.startsWith('[') ? `[${parsed.hostname}]` : parsed.hostname;
		const port = parsed.port ? `:${parsed.port}` : '';
		if (parsed.protocol === 'http:' && !parsed.username) {
			return `${host}${port}`;
		}
		return `${parsed.protocol}//${host}${port}`;
	} catch {
		return url.replace(/\/\/[^/@]+@/, '//');
	}
}

export function isSocksProxyUrl(url: string): boolean {
	return /^socks5h?:\/\//i.test(url);
}

/** Parses `reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"` output. */
export function parseWindowsRegProxy(stdout: string): { readonly enabled: boolean; readonly url?: string; readonly bypass?: readonly string[] } {
	let enabled = false;
	let rawServer: string | undefined;
	let rawOverride: string | undefined;
	for (const line of stdout.split(/\r?\n/)) {
		const enableMatch = /^\s*ProxyEnable\s+REG_DWORD\s+(.+?)\s*$/i.exec(line);
		if (enableMatch) {
			const val = enableMatch[1].trim().toLowerCase();
			enabled = val === '0x1' || val === '1' || Number(val) === 1;
			continue;
		}
		const serverMatch = /^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$/i.exec(line);
		if (serverMatch) {
			rawServer = serverMatch[1].trim();
			continue;
		}
		const overrideMatch = /^\s*ProxyOverride\s+REG_SZ\s+(.+?)\s*$/i.exec(line);
		if (overrideMatch) {
			rawOverride = overrideMatch[1].trim();
		}
	}
	if (!enabled || !rawServer) {
		return { enabled: false };
	}
	const url = normalizeProxyUrl(rawServer);
	if (!url) {
		return { enabled: false };
	}
	const bypass = rawOverride
		? rawOverride.split(';').map(s => s.trim()).filter(s => Boolean(s) && s.toLowerCase() !== '<local>')
		: undefined;
	return { enabled: true, url, ...(bypass?.length ? { bypass } : {}) };
}

/** Parses macOS `scutil --proxy` output. */
export function parseMacScutilProxy(stdout: string): { readonly url?: string; readonly bypass?: readonly string[] } {
	const kv = new Map<string, string>();
	const exceptions: string[] = [];
	let inExceptions = false;
	for (const line of stdout.split(/\r?\n/)) {
		if (inExceptions) {
			if (line.includes('}')) {
				inExceptions = false;
				continue;
			}
			const m = /^\s*\d+\s*:\s*(.+?)\s*$/.exec(line);
			if (m?.[1]) {
				exceptions.push(m[1]);
			}
			continue;
		}
		if (/^\s*ExceptionsList\s*:\s*<array>\s*\{/.test(line)) {
			inExceptions = true;
			continue;
		}
		const m = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/.exec(line);
		if (m) {
			kv.set(m[1], m[2]);
		}
	}
	let url: string | undefined;
	if (kv.get('HTTPSEnable') === '1' && kv.get('HTTPSProxy') && kv.get('HTTPSPort')) {
		url = normalizeProxyUrl(`http://${kv.get('HTTPSProxy')}:${kv.get('HTTPSPort')}`);
	} else if (kv.get('HTTPEnable') === '1' && kv.get('HTTPProxy') && kv.get('HTTPPort')) {
		url = normalizeProxyUrl(`http://${kv.get('HTTPProxy')}:${kv.get('HTTPPort')}`);
	} else if (kv.get('SOCKSEnable') === '1' && kv.get('SOCKSProxy') && kv.get('SOCKSPort')) {
		url = normalizeProxyUrl(`socks5://${kv.get('SOCKSProxy')}:${kv.get('SOCKSPort')}`);
	}
	return { ...(url ? { url } : {}), ...(exceptions.length ? { bypass: exceptions } : {}) };
}

/** Parses GNOME `gsettings` manual proxy values on Desktop Linux. */
export function parseGnomeProxy(values: {
	readonly mode?: string;
	readonly httpsHost?: string;
	readonly httpsPort?: string;
	readonly httpHost?: string;
	readonly httpPort?: string;
	readonly socksHost?: string;
	readonly socksPort?: string;
}): string | undefined {
	const clean = (v: string | undefined) => (v ?? '').trim().replace(/^'(.*)'$/, '$1').trim();
	if (clean(values.mode) !== 'manual') {
		return undefined;
	}
	const httpsH = clean(values.httpsHost);
	const httpsP = Number(clean(values.httpsPort));
	if (httpsH && Number.isInteger(httpsP) && httpsP > 0) {
		return normalizeProxyUrl(`http://${httpsH}:${httpsP}`);
	}
	const httpH = clean(values.httpHost);
	const httpP = Number(clean(values.httpPort));
	if (httpH && Number.isInteger(httpP) && httpP > 0) {
		return normalizeProxyUrl(`http://${httpH}:${httpP}`);
	}
	const socksH = clean(values.socksHost);
	const socksP = Number(clean(values.socksPort));
	if (socksH && Number.isInteger(socksP) && socksP > 0) {
		return normalizeProxyUrl(`socks5://${socksH}:${socksP}`);
	}
	return undefined;
}

/**
 * Builds a `NO_PROXY` list that ALWAYS preserves loopback (`127.0.0.1,localhost,::1`) so Breezell's in-process MCP
 * HTTP server and `PreToolUse` / `Stop` hooks never route through external proxies.
 */
export function buildNoProxyValue(existingNoProxy?: string, osBypass?: readonly string[]): string {
	const items: string[] = ['127.0.0.1', 'localhost', '::1'];
	const seen = new Set(items.map(s => s.toLowerCase()));
	const add = (raw: string) => {
		let entry = raw.trim();
		if (!entry || entry.toLowerCase() === '<local>') {
			return;
		}
		// Go `ProxyFromEnvironment` supports `.example.com` / `*.example.com`, but rejects CIDR or wildcard IP prefixes like `192.168.*`.
		if (/^\d+\./.test(entry) && entry.includes('*')) {
			return;
		}
		if (entry.startsWith('*.')) {
			entry = entry.slice(1);
		}
		const key = entry.toLowerCase();
		if (!seen.has(key)) {
			seen.add(key);
			items.push(entry);
		}
	};
	if (existingNoProxy) {
		for (const part of existingNoProxy.split(',')) {
			add(part);
		}
	}
	if (osBypass) {
		for (const part of osBypass) {
			add(part);
		}
	}
	return items.join(',');
}

/** Environment override dictionary forcing direct connection (stripping any inherited proxy variables). */
export const DIRECT_CONNECT_ENV: Readonly<Record<string, string>> = Object.freeze({
	HTTP_PROXY: '',
	HTTPS_PROXY: '',
	ALL_PROXY: '',
	http_proxy: '',
	https_proxy: '',
	all_proxy: '',
});

/** Builds child environment variables routing Go's `net/http.ProxyFromEnvironment` through `httpProxyUrl`. */
export function buildProxyEnv(httpProxyUrl: string, existingNoProxy?: string, osBypass?: readonly string[]): Readonly<Record<string, string>> {
	const noProxy = buildNoProxyValue(existingNoProxy, osBypass);
	return {
		HTTPS_PROXY: httpProxyUrl,
		HTTP_PROXY: httpProxyUrl,
		ALL_PROXY: httpProxyUrl,
		NO_PROXY: noProxy,
		https_proxy: httpProxyUrl,
		http_proxy: httpProxyUrl,
		all_proxy: httpProxyUrl,
		no_proxy: noProxy,
	};
}

/**
 * Classifies an `agy` failure message into regional restriction, transport/proxy network error, or genuine sign-in prompt.
 */
export function classifyAgyNetworkError(message: string | undefined): 'region_restricted' | 'network_failed' | 'auth_only' | undefined {
	if (!message) {
		return undefined;
	}
	const text = message.trim();
	if (!text) {
		return undefined;
	}
	if (/location is not supported|not available in your country|unsupported[\s_-]*region|region[\s_-]*not[\s_-]*supported|country[\s_-]*is[\s_-]*not[\s_-]*supported|geo[\s_-]*restricted|FAILED_PRECONDITION.*(?:country|region|location)/i.test(text)) {
		return 'region_restricted';
	}
	if (/no answer within \d+\s*s|dial tcp|proxyconnect tcp|connectex:|connection refused|connection reset|i\/o timeout|TLS handshake timeout|context deadline exceeded|network is unreachable|no such host|unexpected EOF|\bEOF\b|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout/i.test(text)) {
		return 'network_failed';
	}
	if (/not signed in|sign in|login|unauthenticated|authentication required/i.test(text)) {
		return 'auth_only';
	}
	return undefined;
}

/**
 * Connects a raw TCP socket through an RFC 1928 / RFC 1929 SOCKS5 proxy to `(targetHost, targetPort)`.
 * Uses `ATYP = 0x03` (domain name) for hostnames so DNS resolution occurs on the proxy side (avoiding local DNS poisoning).
 */
export function connectViaSocks5(proxyUrl: string, targetHost: string, targetPort: number, timeoutMs: number): Promise<net.Socket> {
	return new Promise((resolve, reject) => {
		let parsed: URL;
		try {
			parsed = new URL(proxyUrl);
		} catch (err) {
			reject(err);
			return;
		}
		const proxyHost = parsed.hostname.replace(/^\[|\]$/g, '');
		const proxyPort = Number(parsed.port);
		const username = parsed.username ? decodeURIComponent(parsed.username) : '';
		const password = parsed.password ? decodeURIComponent(parsed.password) : '';
		const hasAuth = Boolean(username || password);

		const socket = net.connect({ host: proxyHost, port: proxyPort });
		let settled = false;
		let stage: 'greeting' | 'auth' | 'connect' | 'done' = 'greeting';
		let buf = Buffer.alloc(0);

		const fail = (err: Error) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				socket.removeAllListeners();
				socket.destroy();
				reject(err);
			}
		};

		const timer = setTimeout(() => fail(new Error(`SOCKS5 timeout (${timeoutMs} ms)`)), timeoutMs);
		timer.unref?.();

		const sendConnectRequest = () => {
			stage = 'connect';
			const cleanHost = targetHost.replace(/^\[|\]$/g, '');
			const ipKind = net.isIP(cleanHost);
			let addrBuf: Buffer;
			if (ipKind === 4) {
				const octets = cleanHost.split('.').map(Number);
				addrBuf = Buffer.from([0x01, octets[0], octets[1], octets[2], octets[3]]);
			} else if (ipKind === 6) {
				// Use domain-type fallback or expanded IPv6 16-byte form
				const hostBytes = Buffer.from(cleanHost, 'utf8');
				addrBuf = Buffer.concat([Buffer.from([0x03, hostBytes.length]), hostBytes]);
			} else {
				const hostBytes = Buffer.from(cleanHost, 'utf8');
				if (hostBytes.length > 255) {
					fail(new Error('SOCKS5 target hostname too long'));
					return;
				}
				addrBuf = Buffer.concat([Buffer.from([0x03, hostBytes.length]), hostBytes]);
			}
			const portBuf = Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]);
			socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrBuf, portBuf]));
		};

		const processBuffer = () => {
			while (!settled && buf.length > 0) {
				if (stage === 'greeting') {
					if (buf.length < 2) {
						return;
					}
					const ver = buf[0];
					const method = buf[1];
					buf = buf.subarray(2);
					if (ver !== 0x05) {
						fail(new Error(`Invalid SOCKS5 version: ${ver}`));
						return;
					}
					if (method === 0x00) {
						sendConnectRequest();
					} else if (method === 0x02 && hasAuth) {
						stage = 'auth';
						const uBytes = Buffer.from(username, 'utf8');
						const pBytes = Buffer.from(password, 'utf8');
						socket.write(Buffer.concat([Buffer.from([0x01, uBytes.length]), uBytes, Buffer.from([pBytes.length]), pBytes]));
					} else {
						fail(new Error(`SOCKS5 authentication method rejected (${method})`));
						return;
					}
				} else if (stage === 'auth') {
					if (buf.length < 2) {
						return;
					}
					const status = buf[1];
					buf = buf.subarray(2);
					if (status !== 0x00) {
						fail(new Error('SOCKS5 username/password authentication failed'));
						return;
					}
					sendConnectRequest();
				} else if (stage === 'connect') {
					if (buf.length < 4) {
						return;
					}
					const ver = buf[0];
					const rep = buf[1];
					const atyp = buf[3];
					if (ver !== 0x05 || rep !== 0x00) {
						fail(new Error(`SOCKS5 connect failed (code ${rep})`));
						return;
					}
					let totalLen = 0;
					if (atyp === 0x01) {
						totalLen = 4 + 4 + 2;
					} else if (atyp === 0x04) {
						totalLen = 4 + 16 + 2;
					} else if (atyp === 0x03) {
						if (buf.length < 5) {
							return;
						}
						totalLen = 4 + 1 + buf[4] + 2;
					} else {
						fail(new Error(`Unknown SOCKS5 ATYP ${atyp}`));
						return;
					}
					if (buf.length < totalLen) {
						return;
					}
					const leftover = buf.subarray(totalLen);
					buf = Buffer.alloc(0);
					stage = 'done';
					settled = true;
					clearTimeout(timer);
					socket.removeAllListeners('data');
					socket.removeAllListeners('error');
					socket.removeAllListeners('close');
					if (leftover.length > 0) {
						socket.unshift(leftover);
					}
					resolve(socket);
					return;
				} else {
					return;
				}
			}
		};

		socket.on('connect', () => {
			socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
		});
		socket.on('data', (chunk: Buffer) => {
			buf = Buffer.concat([buf, chunk]);
			processBuffer();
		});
		socket.on('error', err => fail(err));
		socket.on('close', () => fail(new Error('SOCKS5 socket closed before tunnel established')));
	});
}

/** Connects a raw TCP tunnel through an HTTP or HTTPS `CONNECT` proxy to `(targetHost, targetPort)`. */
export function connectViaHttpProxy(proxyUrl: string, targetHost: string, targetPort: number, timeoutMs: number): Promise<net.Socket> {
	return new Promise((resolve, reject) => {
		let parsed: URL;
		try {
			parsed = new URL(proxyUrl);
		} catch (err) {
			reject(err);
			return;
		}
		const proxyHost = parsed.hostname.replace(/^\[|\]$/g, '');
		const proxyPort = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
		const isTlsProxy = parsed.protocol === 'https:';
		const socket: net.Socket = isTlsProxy
			? tls.connect({ host: proxyHost, port: proxyPort, servername: proxyHost })
			: net.connect({ host: proxyHost, port: proxyPort });

		let settled = false;
		let buf = Buffer.alloc(0);
		const fail = (err: Error) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				socket.removeAllListeners();
				socket.destroy();
				reject(err);
			}
		};
		const timer = setTimeout(() => fail(new Error(`HTTP proxy timeout (${timeoutMs} ms)`)), timeoutMs);
		timer.unref?.();

		const authHeader = parsed.username || parsed.password
			? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`, 'utf8').toString('base64')}\r\n`
			: '';
		const authority = `${targetHost.includes(':') && !targetHost.startsWith('[') ? `[${targetHost}]` : targetHost}:${targetPort}`;

		const onConnected = () => {
			socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${authHeader}Proxy-Connection: Keep-Alive\r\n\r\n`);
		};
		socket.once(isTlsProxy ? 'secureConnect' : 'connect', onConnected);
		socket.on('data', (chunk: Buffer) => {
			buf = Buffer.concat([buf, chunk]);
			const headerEnd = buf.indexOf('\r\n\r\n');
			if (headerEnd === -1) {
				if (buf.length > 16384) {
					fail(new Error('HTTP proxy header too large'));
				}
				return;
			}
			const firstLineEnd = buf.indexOf('\r\n');
			const statusLine = buf.subarray(0, firstLineEnd).toString('utf8');
			const codeMatch = /^HTTP\/1\.[01]\s+(\d{3})\b/i.exec(statusLine);
			const statusCode = codeMatch ? Number(codeMatch[1]) : 0;
			if (statusCode !== 200) {
				fail(new Error(`HTTP proxy CONNECT failed (${statusLine})`));
				return;
			}
			const leftover = buf.subarray(headerEnd + 4);
			buf = Buffer.alloc(0);
			settled = true;
			clearTimeout(timer);
			socket.removeAllListeners('data');
			socket.removeAllListeners('error');
			socket.removeAllListeners('close');
			if (leftover.length > 0) {
				socket.unshift(leftover);
			}
			resolve(socket);
		});
		socket.on('error', err => fail(err));
		socket.on('close', () => fail(new Error('HTTP proxy closed before CONNECT completed')));
	});
}

/** Verifies direct TCP + CA-validated TLS handshake to `host:port`. */
export function defaultProbeDirect(host: string, port: number, timeoutMs: number): Promise<ProbeOutcome> {
	const started = Date.now();
	return new Promise(resolve => {
		let settled = false;
		const finish = (ok: boolean, error?: string) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				sock.destroy();
				resolve({ ok, latencyMs: Math.max(1, Date.now() - started), ...(error ? { error } : {}) });
			}
		};
		const sock = tls.connect({ host, port, servername: host, rejectUnauthorized: true }, () => finish(true));
		const timer = setTimeout(() => finish(false, `direct TLS timeout (${timeoutMs} ms)`), timeoutMs);
		timer.unref?.();
		sock.on('error', err => finish(false, err.message));
	});
}

/** Verifies proxy tunnel (HTTP CONNECT or SOCKS5) + CA-validated TLS handshake to `host:port`. */
export async function defaultProbeViaProxy(proxyUrl: string, host: string, port: number, timeoutMs: number): Promise<ProbeOutcome> {
	const started = Date.now();
	let tunnel: net.Socket;
	try {
		tunnel = isSocksProxyUrl(proxyUrl)
			? await connectViaSocks5(proxyUrl, host, port, timeoutMs)
			: await connectViaHttpProxy(proxyUrl, host, port, timeoutMs);
	} catch (err) {
		return { ok: false, latencyMs: Math.max(1, Date.now() - started), error: err instanceof Error ? err.message : String(err) };
	}
	const remaining = Math.max(600, timeoutMs - (Date.now() - started));
	return new Promise(resolve => {
		let settled = false;
		const finish = (ok: boolean, error?: string) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				tlsSock.destroy();
				tunnel.destroy();
				resolve({ ok, latencyMs: Math.max(1, Date.now() - started), ...(error ? { error } : {}) });
			}
		};
		const tlsSock = tls.connect({ socket: tunnel, servername: host, rejectUnauthorized: true }, () => finish(true));
		const timer = setTimeout(() => finish(false, `proxy TLS timeout (${remaining} ms)`), remaining);
		timer.unref?.();
		tlsSock.on('error', err => finish(false, err.message));
	});
}

/**
 * Lightweight local loopback HTTP `CONNECT` -> SOCKS5 relay (`127.0.0.1:0`).
 * Started lazily only when a `socks5://` / `socks5h://` upstream proxy is selected, because `agy` requires an HTTP
 * `CONNECT` proxy in `HTTPS_PROXY`. Bound strictly to `127.0.0.1` so no external host can reach it.
 */
export class SocksToHttpBridge implements vscode.Disposable {
	private server: http.Server | undefined;
	private currentSocksUrl: string | undefined;
	private localUrlPromise: Promise<string> | undefined;
	private readonly sockets = new Set<net.Socket>();

	async ensureFor(socksProxyUrl: string): Promise<string> {
		if (this.currentSocksUrl === socksProxyUrl && this.localUrlPromise) {
			return this.localUrlPromise;
		}
		this.closeServer();
		this.currentSocksUrl = socksProxyUrl;
		const promise = new Promise<string>((resolve, reject) => {
			const srv = http.createServer((req, res) => {
				this.handlePlainHttp(socksProxyUrl, req, res);
			});
			srv.on('connection', sock => {
				this.sockets.add(sock);
				sock.on('close', () => this.sockets.delete(sock));
			});
			srv.on('connect', (req, clientSocket, head) => {
				const rawTarget = req.url ?? '';
				const colon = rawTarget.lastIndexOf(':');
				const host = (colon > 0 ? rawTarget.slice(0, colon) : rawTarget).replace(/^\[|\]$/g, '');
				const port = colon > 0 ? Number(rawTarget.slice(colon + 1)) : 443;
				if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
					clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
					return;
				}
				connectViaSocks5(socksProxyUrl, host, port, 10_000).then(upstream => {
					this.sockets.add(upstream);
					upstream.on('close', () => this.sockets.delete(upstream));
					if (clientSocket.destroyed) {
						upstream.destroy();
						return;
					}
					clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
					if (head && head.length > 0) {
						upstream.write(head);
					}
					upstream.pipe(clientSocket);
					clientSocket.pipe(upstream);
					upstream.on('error', () => clientSocket.destroy());
					clientSocket.on('error', () => upstream.destroy());
				}, () => {
					if (!clientSocket.destroyed) {
						clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
					}
				});
			});
			srv.once('error', err => {
				if (this.localUrlPromise === promise) {
					this.localUrlPromise = undefined;
				}
				reject(err);
			});
			srv.listen(0, '127.0.0.1', () => {
				srv.unref();
				const addr = srv.address();
				if (!addr || typeof addr === 'string') {
					srv.close();
					reject(new Error('Failed to bind local SOCKS-to-HTTP bridge'));
					return;
				}
				this.server = srv;
				resolve(`http://127.0.0.1:${addr.port}`);
			});
		});
		this.localUrlPromise = promise;
		return promise;
	}

	private handlePlainHttp(socksProxyUrl: string, req: http.IncomingMessage, res: http.ServerResponse): void {
		let parsed: URL;
		try {
			parsed = new URL(req.url ?? '');
		} catch {
			res.writeHead(400);
			res.end();
			return;
		}
		const port = Number(parsed.port) || 80;
		connectViaSocks5(socksProxyUrl, parsed.hostname, port, 10_000).then(upstream => {
			this.sockets.add(upstream);
			upstream.on('close', () => this.sockets.delete(upstream));
			const pathWithQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;
			const lines = [`${req.method ?? 'GET'} ${pathWithQuery} HTTP/1.1`];
			for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
				const k = req.rawHeaders[i];
				if (!/^proxy-/i.test(k)) {
					lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
				}
			}
			lines.push('', '');
			upstream.write(lines.join('\r\n'));
			req.pipe(upstream);
			upstream.pipe(res.socket ?? res);
			upstream.on('error', () => res.destroy());
			req.on('error', () => upstream.destroy());
		}, () => {
			if (!res.headersSent) {
				res.writeHead(502);
			}
			res.end();
		});
	}

	private closeServer(): void {
		this.localUrlPromise = undefined;
		this.currentSocksUrl = undefined;
		for (const s of this.sockets) {
			s.destroy();
		}
		this.sockets.clear();
		if (this.server) {
			try {
				this.server.close();
			} catch {
				// ignore
			}
			this.server = undefined;
		}
	}

	dispose(): void {
		this.closeServer();
	}
}

function defaultExecCommand(file: string, args: readonly string[], timeoutMs: number): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(file, [...args], { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024 }, (err, stdout) => {
			if (err) {
				reject(err);
			} else {
				resolve(stdout);
			}
		});
	});
}

export interface NetworkProxyManagerOptions {
	readonly platform?: string;
	readonly env?: Env;
	readonly now?: () => number;
	/** Passive mode used when unit tests inject fake CLI runners without explicit proxy fixtures: skips live OS/network I/O. */
	readonly passive?: boolean;
	readonly execCommand?: ExecCommand;
	readonly probeDirect?: DirectProber;
	readonly probeProxy?: ProxyProber;
	readonly probeTcp?: TcpProber;
	readonly getMode?: () => ProxyMode;
	readonly getCustomUrl?: () => string;
	readonly getEditorHttpProxy?: () => string | undefined;
}

interface CachedResolution {
	readonly key: string;
	readonly at: number;
	readonly route: ResolvedProxyRoute;
	/** The upstream proxy the route goes through (credentials kept in memory only), for the stale-route liveness check. */
	readonly upstream?: string;
}

/** What tells two routes apart on the tile: a change re-renders it. */
const routeSignature = (r: ResolvedProxyRoute | undefined): string => r ? `${r.mode}|${r.effective}|${r.displayProxyUrl ?? ''}|${r.detectedSystemProxy ?? ''}|${r.reachable ? 1 : 0}|${r.issue ?? ''}` : '';

interface RouteContext {
	readonly mode: ProxyMode;
	readonly rawCustom: string;
	readonly sys: DetectedSystemProxy | undefined;
	readonly where: 'native' | 'wsl';
	readonly skipDirect: boolean;
	readonly cacheKey: string;
}

export class NetworkProxyManager implements vscode.Disposable {
	private readonly platform: string;
	private readonly env: Env;
	private readonly now: () => number;
	private readonly passive: boolean;
	private readonly execCommand: ExecCommand;
	private readonly probeDirect: DirectProber;
	private readonly probeProxy: ProxyProber;
	private readonly probeTcp: TcpProber;
	private readonly getModeFn: () => ProxyMode;
	private readonly getCustomUrlFn: () => string;
	private readonly getEditorHttpProxyFn: () => string | undefined;
	private readonly socksBridge = new SocksToHttpBridge();

	private cached: CachedResolution | undefined;
	private lastResolved: ResolvedProxyRoute | undefined;
	private directMarkedBlockedAt = 0;
	private readonly lastAlertAt = new Map<string, number>();
	private sysCache: { readonly at: number; readonly value: DetectedSystemProxy | undefined } | undefined;
	private sysInflight: Promise<DetectedSystemProxy | undefined> | undefined;
	/** Route computations under way, by cache key: concurrent turns / checks share one probe. */
	private readonly computing = new Map<string, Promise<ResolvedProxyRoute>>();
	private readonly routeListeners = new Set<(route: ResolvedProxyRoute) => void>();

	constructor(options: NetworkProxyManagerOptions = {}) {
		this.platform = options.platform ?? process.platform;
		this.env = options.env ?? process.env;
		this.now = options.now ?? (() => Date.now());
		this.passive = options.passive === true;
		this.execCommand = options.execCommand ?? defaultExecCommand;
		this.probeDirect = options.probeDirect ?? defaultProbeDirect;
		this.probeProxy = options.probeProxy ?? defaultProbeViaProxy;
		this.probeTcp = options.probeTcp ?? defaultProbeTcp;
		this.getModeFn = options.getMode ?? (() => parseProxyMode(vscode.workspace.getConfiguration(AGY_PROXY_SECTION).get<string>(AGY_PROXY_MODE_KEY, 'auto')));
		this.getCustomUrlFn = options.getCustomUrl ?? (() => (vscode.workspace.getConfiguration(AGY_PROXY_SECTION).get<string>(AGY_PROXY_URL_KEY, '') ?? '').trim());
		this.getEditorHttpProxyFn = options.getEditorHttpProxy ?? (() => {
			const raw = vscode.workspace.getConfiguration('http').get<string>('proxy');
			return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
		});
	}

	get isPassive(): boolean {
		return this.passive;
	}

	mode(): ProxyMode {
		return this.getModeFn();
	}

	customUrl(): string {
		return this.getCustomUrlFn();
	}

	lastRoute(): ResolvedProxyRoute | undefined {
		return this.lastResolved;
	}

	invalidate(): void {
		this.cached = undefined;
		this.sysCache = undefined;
		this.directMarkedBlockedAt = 0;
	}

	/** Told whenever the route shown on the tile changes (mode, path, proxy, reachability). */
	onDidChangeRoute(listener: (route: ResolvedProxyRoute) => void): vscode.Disposable {
		this.routeListeners.add(listener);
		return { dispose: () => { this.routeListeners.delete(listener); } };
	}

	/** Starts resolving the route now (e.g. the moment a turn arrives) so the turn itself finds it ready. */
	prewarm(target?: Pick<Target, 'where'>): void {
		if (!this.passive) {
			void this.resolveForTarget(target).catch(() => undefined);
		}
	}

	private setLastResolved(route: ResolvedProxyRoute): void {
		const changed = routeSignature(route) !== routeSignature(this.lastResolved);
		this.lastResolved = route;
		if (changed) {
			for (const listener of [...this.routeListeners]) {
				try {
					listener(route);
				} catch {
					// a listener's failure is its own
				}
			}
		}
	}

	/** The system proxy, reused for a few seconds (`reg query` / `scutil` / `gsettings` cost a process each); concurrent callers share one look. */
	private async detectSystemProxyCached(): Promise<DetectedSystemProxy | undefined> {
		if (this.sysCache && this.now() - this.sysCache.at < SYSTEM_PROXY_CACHE_MS) {
			return this.sysCache.value;
		}
		if (!this.sysInflight) {
			this.sysInflight = this.detectSystemProxy().then(value => {
				this.sysCache = { at: this.now(), value };
				return value;
			}).finally(() => { this.sysInflight = undefined; });
		}
		return this.sysInflight;
	}

	/** A stale route's upstream still listens (direct routes need no check). */
	private async upstreamAlive(cached: CachedResolution): Promise<boolean> {
		if (!cached.upstream) {
			return true;
		}
		try {
			const u = new URL(cached.upstream);
			const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
			return await this.probeTcp(u.hostname.replace(/^\[|\]$/g, ''), port, UPSTREAM_ALIVE_TIMEOUT_MS);
		} catch {
			return false;
		}
	}

	/** Marks direct connection as blocked/unusable (e.g. regional restriction in HK) so `auto` fails over to System Proxy. */
	markDirectBlocked(): void {
		this.directMarkedBlockedAt = this.now();
		this.cached = undefined;
	}

	/** Detects any active system proxy from editor `http.proxy`, process env, or OS settings (WinINET / macOS `scutil` / GNOME). */
	async detectSystemProxy(): Promise<DetectedSystemProxy | undefined> {
		if (this.passive) {
			return undefined;
		}
		const editorProxy = normalizeProxyUrl(this.getEditorHttpProxyFn());
		if (editorProxy) {
			return { url: editorProxy, source: 'vscode' };
		}
		const envProxy = normalizeProxyUrl(
			envValue(this.env, 'HTTPS_PROXY')
			|| envValue(this.env, 'HTTP_PROXY')
			|| envValue(this.env, 'ALL_PROXY'),
		);
		if (envProxy) {
			return { url: envProxy, source: 'env' };
		}
		if (this.platform === 'win32') {
			try {
				const regExe = `${envValue(this.env, 'SystemRoot') ?? 'C:\\Windows'}\\System32\\reg.exe`;
				const out = await this.execCommand(regExe, ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], REG_QUERY_TIMEOUT_MS);
				const parsed = parseWindowsRegProxy(out);
				if (parsed.enabled && parsed.url) {
					return { url: parsed.url, source: 'wininet', ...(parsed.bypass ? { bypass: parsed.bypass } : {}) };
				}
			} catch {
				// Fall back to direct
			}
			return undefined;
		}
		if (this.platform === 'darwin') {
			try {
				const out = await this.execCommand('/usr/sbin/scutil', ['--proxy'], REG_QUERY_TIMEOUT_MS);
				const parsed = parseMacScutilProxy(out);
				if (parsed.url) {
					return { url: parsed.url, source: 'macos', ...(parsed.bypass ? { bypass: parsed.bypass } : {}) };
				}
			} catch {
				// ignore
			}
			return undefined;
		}
		try {
			const mode = await this.execCommand('gsettings', ['get', 'org.gnome.system.proxy', 'mode'], REG_QUERY_TIMEOUT_MS);
			if (mode.includes('manual')) {
				const [httpsHost, httpsPort, httpHost, httpPort, socksHost, socksPort] = await Promise.all([
					this.execCommand('gsettings', ['get', 'org.gnome.system.proxy.https', 'host'], REG_QUERY_TIMEOUT_MS).catch(() => ''),
					this.execCommand('gsettings', ['get', 'org.gnome.system.proxy.https', 'port'], REG_QUERY_TIMEOUT_MS).catch(() => ''),
					this.execCommand('gsettings', ['get', 'org.gnome.system.proxy.http', 'host'], REG_QUERY_TIMEOUT_MS).catch(() => ''),
					this.execCommand('gsettings', ['get', 'org.gnome.system.proxy.http', 'port'], REG_QUERY_TIMEOUT_MS).catch(() => ''),
					this.execCommand('gsettings', ['get', 'org.gnome.system.proxy.socks', 'host'], REG_QUERY_TIMEOUT_MS).catch(() => ''),
					this.execCommand('gsettings', ['get', 'org.gnome.system.proxy.socks', 'port'], REG_QUERY_TIMEOUT_MS).catch(() => ''),
				]);
				const url = parseGnomeProxy({ mode, httpsHost, httpsPort, httpHost, httpPort, socksHost, socksPort });
				if (url) {
					return { url, source: 'gnome' };
				}
			}
		} catch {
			// gsettings not installed or headless Linux
		}
		return undefined;
	}

	/**
	 * Resolves the effective network route and `HTTPS_PROXY` / `NO_PROXY` environment for an `agy` invocation.
	 * Cached for `ROUTE_CACHE_TTL_MS` unless `forceRefresh` is requested or configuration/system-proxy changed.
	 */
	async resolveForTarget(target?: Pick<Target, 'where'>, options?: { readonly forceRefresh?: boolean; readonly skipDirect?: boolean }): Promise<ResolvedProxyRoute> {
		if (this.passive) {
			const passiveRoute: ResolvedProxyRoute = { mode: 'auto', effective: 'direct', env: {}, reachable: true };
			this.lastResolved = passiveRoute;
			return passiveRoute;
		}

		const mode = this.mode();
		const rawCustom = this.customUrl();
		const sys = options?.forceRefresh ? await this.detectSystemProxy() : await this.detectSystemProxyCached();
		if (options?.forceRefresh) {
			this.sysCache = { at: this.now(), value: sys };
		}
		const where = target?.where ?? 'native';
		const skipDirect = options?.skipDirect === true || (this.directMarkedBlockedAt > 0 && this.now() - this.directMarkedBlockedAt < ROUTE_CACHE_TTL_MS);
		const cacheKey = `${mode}|${rawCustom}|${sys?.url ?? ''}|${where}|${skipDirect ? '1' : '0'}`;

		const cached = this.cached;
		if (!options?.forceRefresh && cached && cached.key === cacheKey) {
			const age = this.now() - cached.at;
			if (age < ROUTE_CACHE_TTL_MS) {
				this.setLastResolved(cached.route);
				return cached.route;
			}
			// Stale but healthy, its proxy still listening: used at once, refreshed behind the turn (no TLS probe before the first token).
			if (cached.route.reachable && age < ROUTE_STALE_MAX_MS && await this.upstreamAlive(cached)) {
				void this.computeShared({ mode, rawCustom, sys, where, skipDirect, cacheKey }).catch(() => undefined);
				this.setLastResolved(cached.route);
				return cached.route;
			}
		}
		return this.computeShared({ mode, rawCustom, sys, where, skipDirect, cacheKey }, options?.forceRefresh === true);
	}

	/** One computation per cache key at a time (a forced one starts afresh). */
	private computeShared(ctx: RouteContext, fresh = false): Promise<ResolvedProxyRoute> {
		const running = fresh ? undefined : this.computing.get(ctx.cacheKey);
		if (running) {
			return running;
		}
		const p = this.computeRoute(ctx).finally(() => {
			if (this.computing.get(ctx.cacheKey) === p) {
				this.computing.delete(ctx.cacheKey);
			}
		});
		this.computing.set(ctx.cacheKey, p);
		return p;
	}

	private async computeRoute({ mode, rawCustom, sys, where, skipDirect, cacheKey }: RouteContext): Promise<ResolvedProxyRoute> {
		const existingNoProxy = envValue(this.env, 'NO_PROXY') ?? envValue(this.env, 'no_proxy');
		const detectedDisplay = sys ? redactProxyUrl(sys.url) : undefined;

		const buildUpstreamEnv = async (upstreamUrl: string, bypass?: readonly string[]): Promise<Readonly<Record<string, string>>> => {
			// When `agy` runs on Windows or native macOS/Linux and upstream is SOCKS5, bridge via local HTTP CONNECT listener.
			const connectUrl = isSocksProxyUrl(upstreamUrl) && where === 'native'
				? await this.socksBridge.ensureFor(upstreamUrl)
				: upstreamUrl;
			return buildProxyEnv(connectUrl, existingNoProxy, bypass);
		};

		let route: ResolvedProxyRoute;

		if (mode === 'direct') {
			const direct = await this.probeDirect(AGY_PROBE_HOST, AGY_PROBE_PORT, DIRECT_PROBE_TIMEOUT_MS);
			route = {
				mode,
				effective: 'direct',
				...(detectedDisplay ? { detectedSystemProxy: detectedDisplay } : {}),
				env: DIRECT_CONNECT_ENV,
				reachable: direct.ok,
				latencyMs: direct.latencyMs,
				...(!direct.ok ? { issue: 'direct_unreachable', detail: direct.error } : {}),
			};
		} else if (mode === 'custom') {
			const normalized = normalizeProxyUrl(rawCustom);
			if (!normalized) {
				route = {
					mode,
					effective: 'custom',
					...(rawCustom ? { displayProxyUrl: redactProxyUrl(rawCustom) } : {}),
					...(detectedDisplay ? { detectedSystemProxy: detectedDisplay } : {}),
					env: DIRECT_CONNECT_ENV,
					reachable: false,
					issue: 'custom_proxy_invalid',
				};
			} else {
				const [probe, proxyEnv] = await Promise.all([
					this.probeProxy(normalized, AGY_PROBE_HOST, AGY_PROBE_PORT, PROXY_PROBE_TIMEOUT_MS),
					buildUpstreamEnv(normalized),
				]);
				route = {
					mode,
					effective: 'custom',
					displayProxyUrl: redactProxyUrl(normalized),
					...(detectedDisplay ? { detectedSystemProxy: detectedDisplay } : {}),
					env: proxyEnv,
					reachable: probe.ok,
					latencyMs: probe.latencyMs,
					...(!probe.ok ? { issue: 'custom_proxy_unreachable', detail: probe.error } : {}),
				};
			}
		} else if (mode === 'system') {
			if (!sys) {
				route = {
					mode,
					effective: 'system',
					env: DIRECT_CONNECT_ENV,
					reachable: false,
					issue: 'system_proxy_missing',
				};
			} else {
				const [probe, proxyEnv] = await Promise.all([
					this.probeProxy(sys.url, AGY_PROBE_HOST, AGY_PROBE_PORT, PROXY_PROBE_TIMEOUT_MS),
					buildUpstreamEnv(sys.url, sys.bypass),
				]);
				route = {
					mode,
					effective: 'system',
					displayProxyUrl: detectedDisplay,
					detectedSystemProxy: detectedDisplay,
					env: proxyEnv,
					reachable: probe.ok,
					latencyMs: probe.latencyMs,
					...(!probe.ok ? { issue: 'system_proxy_unreachable', detail: probe.error } : {}),
				};
			}
		} else {
			// Smart `auto` mode:
			// - If an OS / editor system proxy is actively turned on AND reachable -> route via System Proxy (no TUN needed,
			//   and avoids HK/split-route direct IP regional blocks on the first try).
			// - If System Proxy is NOT turned on (or its port is closed, e.g. stale registry after closing Clash) -> probe Direct;
			//   if Direct works -> route Direct cleanly!
			// - If neither can reach Antigravity -> flag exact issue (`direct_unreachable` or `both_unreachable`).
			if (sys) {
				const proxyProbe = await this.probeProxy(sys.url, AGY_PROBE_HOST, AGY_PROBE_PORT, PROXY_PROBE_TIMEOUT_MS);
				if (proxyProbe.ok) {
					const proxyEnv = await buildUpstreamEnv(sys.url, sys.bypass);
					route = {
						mode: 'auto',
						effective: 'system',
						displayProxyUrl: detectedDisplay,
						detectedSystemProxy: detectedDisplay,
						env: proxyEnv,
						reachable: true,
						latencyMs: proxyProbe.latencyMs,
					};
				} else if (!skipDirect) {
					const directProbe = await this.probeDirect(AGY_PROBE_HOST, AGY_PROBE_PORT, DIRECT_PROBE_TIMEOUT_MS);
					if (directProbe.ok) {
						route = {
							mode: 'auto',
							effective: 'direct',
							detectedSystemProxy: detectedDisplay,
							env: DIRECT_CONNECT_ENV,
							reachable: true,
							latencyMs: directProbe.latencyMs,
						};
					} else {
						route = {
							mode: 'auto',
							effective: 'direct',
							detectedSystemProxy: detectedDisplay,
							env: DIRECT_CONNECT_ENV,
							reachable: false,
							issue: 'both_unreachable',
							detail: proxyProbe.error || directProbe.error,
						};
					}
				} else {
					route = {
						mode: 'auto',
						effective: 'system',
						displayProxyUrl: detectedDisplay,
						detectedSystemProxy: detectedDisplay,
						env: DIRECT_CONNECT_ENV,
						reachable: false,
						issue: 'both_unreachable',
						detail: proxyProbe.error,
					};
				}
			} else {
				const directProbe = skipDirect
					? { ok: false, latencyMs: 0, error: 'direct blocked' }
					: await this.probeDirect(AGY_PROBE_HOST, AGY_PROBE_PORT, DIRECT_PROBE_TIMEOUT_MS);
				route = {
					mode: 'auto',
					effective: 'direct',
					env: DIRECT_CONNECT_ENV,
					reachable: directProbe.ok,
					...(directProbe.latencyMs ? { latencyMs: directProbe.latencyMs } : {}),
					...(!directProbe.ok ? { issue: 'direct_unreachable', detail: directProbe.error } : {}),
				};
			}
		}

		// Cache healthy routes for 3 min; unreachable routes expire quickly (15 s) so starting Clash immediately recovers.
		const upstream = route.effective === 'system' ? sys?.url : route.effective === 'custom' ? normalizeProxyUrl(rawCustom) : undefined;
		this.cached = {
			key: cacheKey,
			at: route.reachable ? this.now() : this.now() - (ROUTE_CACHE_TTL_MS - 15_000),
			route,
			...(upstream ? { upstream } : {}),
		};
		this.setLastResolved(route);
		return route;
	}

	/** Formats the `{ label, value }` account row shown on `Box › Models › Sign in › Antigravity CLI`. */
	statusRow(language?: LanguageKey): { readonly label: string; readonly value: string } | undefined {
		if (this.passive) {
			return undefined;
		}
		const texts = NETWORK_PROXY_TEXTS[language ?? this.currentLanguage()];
		const route = this.lastResolved;
		const mode = route?.mode ?? this.mode();
		if (!route) {
			const base = mode === 'direct'
				? texts.routeDirect
				: mode === 'system'
					? fill(texts.routeSystem, { proxy: '…' })
					: mode === 'custom'
						? fill(texts.routeCustom, { proxy: redactProxyUrl(this.customUrl()) || '…' })
						: fill(texts.routeAutoPrefix, { route: texts.routeDirect });
			return { label: texts.rowLabel, value: base };
		}
		const inner = route.effective === 'system'
			? fill(texts.routeSystem, { proxy: route.displayProxyUrl ?? route.detectedSystemProxy ?? 'OS' })
			: route.effective === 'custom'
				? fill(texts.routeCustom, { proxy: route.displayProxyUrl ?? redactProxyUrl(this.customUrl()) })
				: texts.routeDirect;
		const base = route.mode === 'auto' ? fill(texts.routeAutoPrefix, { route: inner }) : inner;
		const value = route.reachable ? base : `${base}${texts.routeUnverifiedSuffix}`;
		return { label: texts.rowLabel, value };
	}

	/** Human-readable localized diagnosis for a proxy/connectivity failure. */
	describeIssue(issue: ProxyIssueKind, route?: ResolvedProxyRoute, language?: LanguageKey): string {
		const texts = NETWORK_PROXY_TEXTS[language ?? this.currentLanguage()];
		const proxy = route?.displayProxyUrl || route?.detectedSystemProxy || redactProxyUrl(this.customUrl()) || '127.0.0.1';
		switch (issue) {
			case 'direct_unreachable':
				return texts.warnDirectUnreachable;
			case 'both_unreachable':
				return fill(texts.warnBothUnreachable, { proxy });
			case 'system_proxy_missing':
				return texts.warnSystemMissing;
			case 'system_proxy_unreachable':
				return fill(texts.warnSystemUnreachable, { proxy });
			case 'custom_proxy_invalid':
				return texts.warnCustomInvalid;
			case 'custom_proxy_unreachable':
				return fill(texts.warnCustomUnreachable, { proxy });
			case 'region_restricted':
				return texts.warnRegionRestricted;
		}
	}

	/**
	 * Shows a throttled, actionable warning popup in Breezell when Antigravity cannot connect due to network, proxy, or
	 * regional restrictions, with direct buttons to open the proxy selector or re-check.
	 */
	notifyIssue(issue: ProxyIssueKind, route: ResolvedProxyRoute | undefined, options?: { readonly force?: boolean; readonly onRecheck?: () => void }): void {
		if (this.passive || typeof vscode.window?.showWarningMessage !== 'function') {
			return;
		}
		const key = `${issue}:${route?.displayProxyUrl ?? route?.detectedSystemProxy ?? ''}`;
		const now = this.now();
		const last = this.lastAlertAt.get(key);
		if (!options?.force && last !== undefined && now - last < ALERT_COOLDOWN_MS) {
			return;
		}
		this.lastAlertAt.set(key, now);
		const texts = NETWORK_PROXY_TEXTS[this.currentLanguage()];
		const message = this.describeIssue(issue, route);
		void Promise.resolve(vscode.window.showWarningMessage(message, texts.btnConfigure, texts.btnRecheck)).then(picked => {
			if (picked === texts.btnConfigure) {
				void this.configureInteractive(options?.onRecheck);
			} else if (picked === texts.btnRecheck) {
				this.invalidate();
				options?.onRecheck?.();
			}
		});
	}

	/**
	 * Opens Breezell's native-style Network & Proxy selector QuickPick for Antigravity CLI, allowing instant switching
	 * between Auto, System Proxy, Direct, Custom Proxy, and live latency testing.
	 */
	async configureInteractive(onRecheck?: () => void): Promise<void> {
		const texts = NETWORK_PROXY_TEXTS[this.currentLanguage()];
		const currentMode = this.mode();
		const currentCustom = this.customUrl();
		const sys = await this.detectSystemProxy();
		const detectedLabel = sys ? redactProxyUrl(sys.url) : undefined;
		const customLabel = currentCustom ? redactProxyUrl(normalizeProxyUrl(currentCustom) ?? currentCustom) : undefined;

		type PickItem = vscode.QuickPickItem & { readonly action: ProxyMode | 'test' };
		const items: PickItem[] = [
			{
				label: texts.choiceAuto,
				detail: texts.choiceAutoDetail,
				...(currentMode === 'auto' ? { description: texts.currentTag } : {}),
				action: 'auto',
			},
			{
				label: texts.choiceSystem,
				detail: detectedLabel ? fill(texts.choiceSystemDetailDetected, { proxy: detectedLabel }) : texts.choiceSystemDetailNone,
				...(currentMode === 'system' ? { description: texts.currentTag } : {}),
				action: 'system',
			},
			{
				label: texts.choiceDirect,
				detail: texts.choiceDirectDetail,
				...(currentMode === 'direct' ? { description: texts.currentTag } : {}),
				action: 'direct',
			},
			{
				label: texts.choiceCustom,
				detail: customLabel ? fill(texts.choiceCustomDetailSet, { proxy: customLabel }) : texts.choiceCustomDetailEmpty,
				...(currentMode === 'custom' ? { description: `${texts.currentTag}${customLabel ? ` · ${customLabel}` : ''}` } : {}),
				action: 'custom',
			},
			{
				label: texts.choiceTest,
				detail: texts.choiceTestDetail,
				action: 'test',
			},
		];

		const picked = await vscode.window.showQuickPick(items, {
			title: texts.pickerTitle,
			placeHolder: detectedLabel
				? fill(texts.pickerPlaceholderDetected, { proxy: detectedLabel })
				: texts.pickerPlaceholderNone,
		});
		if (!picked) {
			return;
		}

		if (picked.action === 'test') {
			await this.runConnectivityDiagnostic(sys?.url);
			return;
		}

		const cfg = vscode.workspace.getConfiguration(AGY_PROXY_SECTION);
		if (picked.action === 'custom') {
			const typed = await vscode.window.showInputBox({
				title: texts.customInputTitle,
				prompt: texts.customInputPrompt,
				placeHolder: texts.customInputPlaceholder,
				value: currentCustom || (sys?.url ?? ''),
				validateInput: val => normalizeProxyUrl(val) ? undefined : texts.customInputInvalid,
			});
			const normalized = typed !== undefined ? normalizeProxyUrl(typed) : undefined;
			if (!normalized) {
				return;
			}
			this.invalidate();
			await cfg.update(AGY_PROXY_URL_KEY, normalized, vscode.ConfigurationTarget.Global);
			if (currentMode !== 'custom') {
				await cfg.update(AGY_PROXY_MODE_KEY, 'custom', vscode.ConfigurationTarget.Global);
			}
			onRecheck?.();
			return;
		}

		this.invalidate();
		if (picked.action !== currentMode) {
			await cfg.update(AGY_PROXY_MODE_KEY, picked.action, vscode.ConfigurationTarget.Global);
		}
		onRecheck?.();
	}

	private async runConnectivityDiagnostic(detectedSysUrl?: string): Promise<void> {
		const texts = NETWORK_PROXY_TEXTS[this.currentLanguage()];
		const custom = normalizeProxyUrl(this.customUrl());
		const candidateProxy = this.mode() === 'custom' && custom ? custom : (detectedSysUrl ?? custom);

		const runProbes = async () => {
			const [directRes, proxyRes] = await Promise.all([
				this.probeDirect(AGY_PROBE_HOST, AGY_PROBE_PORT, DIRECT_PROBE_TIMEOUT_MS),
				candidateProxy
					? this.probeProxy(candidateProxy, AGY_PROBE_HOST, AGY_PROBE_PORT, PROXY_PROBE_TIMEOUT_MS)
					: Promise.resolve<ProbeOutcome | undefined>(undefined),
			]);
			return { directRes, proxyRes };
		};

		const { directRes, proxyRes } = typeof vscode.window?.withProgress === 'function'
			? await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: texts.testingProgress }, runProbes)
			: await runProbes();

		const directText = directRes.ok ? fill(texts.testResultOk, { ms: String(directRes.latencyMs) }) : texts.testResultFail;
		const proxyLabel = candidateProxy ? redactProxyUrl(candidateProxy) : '—';
		const proxyText = !proxyRes ? '—' : proxyRes.ok ? fill(texts.testResultOk, { ms: String(proxyRes.latencyMs) }) : texts.testResultFail;
		const summary = fill(texts.testSummary, { direct: directText, proxy: proxyLabel, proxyStatus: proxyText });

		if (directRes.ok || proxyRes?.ok) {
			void vscode.window.showInformationMessage?.(summary);
		} else {
			void vscode.window.showWarningMessage?.(summary, texts.btnConfigure)?.then(choice => {
				if (choice === texts.btnConfigure) {
					void this.configureInteractive();
				}
			});
		}
	}

	private currentLanguage(): LanguageKey {
		return languageKey(vscode.breezell?.language || vscode.env.language);
	}

	dispose(): void {
		this.routeListeners.clear();
		this.socksBridge.dispose();
	}
}
