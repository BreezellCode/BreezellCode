// Unit & integration tests for Antigravity CLI's lightweight driverless system-proxy & smart network routing engine:
// - Cross-platform proxy parsing (Windows WinINET, macOS scutil, Linux GNOME gsettings, VS Code http.proxy, env)
// - Loopback NO_PROXY enforcement (preserving 127.0.0.1 / localhost / ::1 for Breezell's local MCP HTTP server)
// - Built-in RFC 1928 / RFC 1929 SOCKS5-to-HTTP-CONNECT loopback bridge against a real local SOCKS5 server
// - 4-mode routing (auto, system, direct, custom), stale-proxy fallback, regional failover, and throttled alerts
// - End-to-end AntigravityBridge proxy env injection, status row rendering, and QuickPick configuration command
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeChild } from './fake-child.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function loadBundle(vscodeApi = {}) {
	globalThis.__vscode = vscodeApi;
	const out = mkdtempSync(join(tmpdir(), 'agent-bridge-proxy-'));
	await esbuild.build({
		entryPoints: [join(root, 'src/extension.ts')],
		bundle: true,
		platform: 'node',
		format: 'cjs',
		outfile: join(out, 'extension.cjs'),
		logLevel: 'silent',
		alias: { vscode: join(root, 'test/vscode-stub.cjs') },
	});
	const ext = require(join(out, 'extension.cjs'));
	rmSync(out, { recursive: true, force: true });
	return ext;
}

const ext = await loadBundle({ env: { language: 'zh-CN' }, workspace: { getConfiguration: () => ({ get: (_k, fb) => fb }) } });

test('normalizeProxyUrl & redactProxyUrl: handles Clash bare host:port, WinINET multi-protocol strings, SOCKS5, and credentials', () => {
	assert.equal(ext.normalizeProxyUrl('127.0.0.1:7897'), 'http://127.0.0.1:7897');
	assert.equal(ext.normalizeProxyUrl('  http://127.0.0.1:7890/  '), 'http://127.0.0.1:7890');
	assert.equal(ext.normalizeProxyUrl('https://proxy.example.com:8443'), 'https://proxy.example.com:8443');
	assert.equal(ext.normalizeProxyUrl('socks5://127.0.0.1:10808'), 'socks5://127.0.0.1:10808');
	assert.equal(ext.normalizeProxyUrl('socks://127.0.0.1:1080'), 'socks5://127.0.0.1:1080');
	assert.equal(ext.normalizeProxyUrl('http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:1080'), 'http://127.0.0.1:7891');
	assert.equal(ext.normalizeProxyUrl('socks=127.0.0.1:10808'), 'socks5://127.0.0.1:10808');
	assert.equal(ext.normalizeProxyUrl('http://alice:s3cr3t@127.0.0.1:7890'), 'http://alice:s3cr3t@127.0.0.1:7890');
	assert.equal(ext.normalizeProxyUrl('ftp://127.0.0.1:21'), undefined);
	assert.equal(ext.normalizeProxyUrl(''), undefined);

	assert.equal(ext.redactProxyUrl('http://127.0.0.1:7897'), '127.0.0.1:7897');
	assert.equal(ext.redactProxyUrl('http://alice:s3cr3t@127.0.0.1:7890'), 'http://127.0.0.1:7890');
	assert.equal(ext.redactProxyUrl('socks5://bob:pw@127.0.0.1:10808'), 'socks5://127.0.0.1:10808');
});

test('OS system proxy parsers: Windows WinINET registry, macOS scutil --proxy, and Linux GNOME gsettings', () => {
	const winOn = [
		'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
		'    MigrateProxy    REG_DWORD    0x1',
		'    ProxyEnable    REG_DWORD    0x1',
		'    ProxyServer    REG_SZ    127.0.0.1:7897',
		'    ProxyOverride    REG_SZ    localhost;127.*;192.168.*;*.corp.internal;<local>',
	].join('\r\n');
	assert.deepEqual(ext.parseWindowsRegProxy(winOn), {
		enabled: true,
		url: 'http://127.0.0.1:7897',
		bypass: ['localhost', '127.*', '192.168.*', '*.corp.internal'],
	});

	const winOff = winOn.replace('ProxyEnable    REG_DWORD    0x1', 'ProxyEnable    REG_DWORD    0x0');
	assert.deepEqual(ext.parseWindowsRegProxy(winOff), { enabled: false });

	const macOut = [
		'<dictionary> {',
		'  ExceptionsList : <array> {',
		'    0 : *.local',
		'    1 : 169.254/16',
		'  }',
		'  FTPPassive : 1',
		'  HTTPEnable : 1',
		'  HTTPPort : 7890',
		'  HTTPProxy : 127.0.0.1',
		'  HTTPSEnable : 1',
		'  HTTPSPort : 7890',
		'  HTTPSProxy : 127.0.0.1',
		'}',
	].join('\n');
	assert.deepEqual(ext.parseMacScutilProxy(macOut), {
		url: 'http://127.0.0.1:7890',
		bypass: ['*.local', '169.254/16'],
	});

	const macSocksOnly = '<dictionary> {\n  SOCKSEnable : 1\n  SOCKSPort : 10808\n  SOCKSProxy : 127.0.0.1\n}\n';
	assert.deepEqual(ext.parseMacScutilProxy(macSocksOnly), { url: 'socks5://127.0.0.1:10808' });

	assert.equal(ext.parseGnomeProxy({ mode: "'manual'", httpsHost: "'127.0.0.1'", httpsPort: '7890' }), 'http://127.0.0.1:7890');
	assert.equal(ext.parseGnomeProxy({ mode: "'manual'", httpsHost: "''", httpsPort: '0', socksHost: "'127.0.0.1'", socksPort: '1080' }), 'socks5://127.0.0.1:1080');
	assert.equal(ext.parseGnomeProxy({ mode: "'none'", httpsHost: "'127.0.0.1'", httpsPort: '7890' }), undefined);
});

test('buildNoProxyValue & classifyAgyNetworkError: preserves local MCP loopback and classifies region vs transport vs auth errors', () => {
	const noProxy = ext.buildNoProxyValue('internal.dev', ['localhost', '192.168.*', '*.corp.local', '<local>']);
	assert.equal(noProxy, '127.0.0.1,localhost,::1,internal.dev,.corp.local');

	const env = ext.buildProxyEnv('http://127.0.0.1:7897', undefined, ['*.corp.local']);
	assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7897');
	assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:7897');
	assert.equal(env.NO_PROXY, '127.0.0.1,localhost,::1,.corp.local');
	assert.equal(env.no_proxy, '127.0.0.1,localhost,::1,.corp.local');

	assert.equal(ext.classifyAgyNetworkError('User location is not supported for the API use.'), 'region_restricted');
	assert.equal(ext.classifyAgyNetworkError('Service not available in your country'), 'region_restricted');
	assert.equal(ext.classifyAgyNetworkError('no answer within 20 s'), 'network_failed');
	assert.equal(ext.classifyAgyNetworkError('Post "https://daily-cloudcode-pa.googleapis.com/...": dial tcp 142.250.1.1:443: i/o timeout'), 'network_failed');
	assert.equal(ext.classifyAgyNetworkError('Error: not signed in. Run agy to sign in.'), 'auth_only');
});

test('SocksToHttpBridge: real RFC 1928/1929 SOCKS5 + domain ATYP 0x03 tunnel over local HTTP CONNECT', async () => {
	// 1. Start a target TCP echo server
	const targetServer = net.createServer(sock => {
		sock.on('data', d => sock.write(Buffer.concat([Buffer.from('ECHO:'), d])));
	});
	await new Promise(resolve => targetServer.listen(0, '127.0.0.1', resolve));
	const targetPort = targetServer.address().port;

	// 2. Start a minimal RFC 1928 + RFC 1929 (username/password) SOCKS5 server verifying ATYP=0x03 domain resolution
	const seenSocks = [];
	const socksServer = net.createServer(client => {
		let step = 0;
		client.on('data', chunk => {
			if (step === 0) {
				// Require username/password auth (0x02)
				assert.equal(chunk[0], 0x05);
				assert.ok(chunk.subarray(2).includes(0x02));
				step = 1;
				client.write(Buffer.from([0x05, 0x02]));
			} else if (step === 1) {
				assert.equal(chunk[0], 0x01);
				const uLen = chunk[1];
				const user = chunk.subarray(2, 2 + uLen).toString('utf8');
				const pLen = chunk[2 + uLen];
				const pass = chunk.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
				seenSocks.push(`auth:${user}:${pass}`);
				step = 2;
				client.write(Buffer.from([0x01, user === 'u1' && pass === 'p1' ? 0x00 : 0x01]));
			} else if (step === 2) {
				assert.equal(chunk[0], 0x05);
				assert.equal(chunk[1], 0x01); // CONNECT
				const atyp = chunk[3];
				assert.equal(atyp, 0x03, 'domain name ATYP=0x03 avoids local DNS poisoning');
				const hLen = chunk[4];
				const domain = chunk.subarray(5, 5 + hLen).toString('utf8');
				const port = (chunk[5 + hLen] << 8) | chunk[6 + hLen];
				seenSocks.push(`connect:${domain}:${port}`);
				step = 3;
				const upstream = net.connect(targetPort, '127.0.0.1', () => {
					client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, (targetPort >> 8) & 0xff, targetPort & 0xff]));
					upstream.pipe(client);
					client.pipe(upstream);
				});
			}
		});
	});
	await new Promise(resolve => socksServer.listen(0, '127.0.0.1', resolve));
	const socksPort = socksServer.address().port;

	const bridge = new ext.SocksToHttpBridge();
	try {
		const localHttpProxy = await bridge.ensureFor(`socks5://u1:p1@127.0.0.1:${socksPort}`);
		const bridgePort = Number(new URL(localHttpProxy).port);

		const response = await new Promise((resolve, reject) => {
			const s = net.connect(bridgePort, '127.0.0.1', () => {
				s.write(`CONNECT fake-antigravity.googleapis.com:${targetPort} HTTP/1.1\r\nHost: fake-antigravity.googleapis.com:${targetPort}\r\n\r\n`);
			});
			let stage = 'headers';
			let buf = Buffer.alloc(0);
			s.on('data', d => {
				buf = Buffer.concat([buf, d]);
				if (stage === 'headers') {
					const idx = buf.indexOf('\r\n\r\n');
					if (idx !== -1) {
						const head = buf.subarray(0, idx).toString('utf8');
						assert.match(head, /^HTTP\/1\.1 200 /);
						buf = buf.subarray(idx + 4);
						stage = 'payload';
						s.write('hello-agy');
					}
				}
				if (stage === 'payload' && buf.length >= 14) {
					const text = buf.toString('utf8');
					s.end();
					resolve(text);
				}
			});
			s.on('error', reject);
		});

		assert.equal(response, 'ECHO:hello-agy');
		assert.deepEqual(seenSocks, ['auth:u1:p1', `connect:fake-antigravity.googleapis.com:${targetPort}`]);
	} finally {
		bridge.dispose();
		socksServer.close();
		targetServer.close();
	}
});

test('NetworkProxyManager first-token path: stale healthy route reused after a TCP liveness check (no TLS probe before the turn), dead proxy forces a fresh route, system proxy lookup cached, route events only on visible change', async () => {
	let clock = 0;
	let regCalls = 0;
	let tlsProbes = 0;
	let portAlive = true;
	let proxyWorks = true;
	const mgr = new ext.NetworkProxyManager({
		platform: 'win32',
		env: { SystemRoot: 'C:\\Windows' },
		now: () => clock,
		getMode: () => 'auto',
		getCustomUrl: () => '',
		getEditorHttpProxy: () => undefined,
		execCommand: async () => { regCalls++; return 'ProxyEnable    REG_DWORD    0x1\r\nProxyServer    REG_SZ    127.0.0.1:7897\r\n'; },
		probeDirect: async () => { tlsProbes++; return { ok: true, latencyMs: 40 }; },
		probeProxy: async () => { tlsProbes++; return proxyWorks ? { ok: true, latencyMs: 900 } : { ok: false, latencyMs: 2, error: 'ECONNREFUSED' }; },
		probeTcp: async () => portAlive,
	});
	const events = [];
	mgr.onDidChangeRoute(r => events.push(`${r.effective}:${r.reachable}`));
	try {
		const first = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(first.effective, 'system');
		assert.equal(tlsProbes, 1);
		assert.equal(regCalls, 1);

		// Within 15 s: system proxy not looked up again; within 3 min: route reused, no probe.
		clock += 5_000;
		await mgr.resolveForTarget({ where: 'native' });
		assert.equal(regCalls, 1, 'reg.exe not spawned again within 15 s');
		assert.equal(tlsProbes, 1);

		// 10 min idle: stale but healthy and its port listens -> returned at once, refreshed behind the turn.
		clock += 10 * 60_000;
		const stale = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(stale, first, 'the cached route object itself: no wait for a TLS probe');
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(tlsProbes, 2, 'one background refresh');

		// Concurrent turns share one computation.
		mgr.invalidate();
		const [a, b] = await Promise.all([mgr.resolveForTarget({ where: 'native' }), mgr.resolveForTarget({ where: 'native' })]);
		assert.equal(a, b);
		assert.equal(tlsProbes, 3, 'deduplicated');

		// Clash closed while idle: stale route NOT reused (its port is dead) -> fresh route, falls back to direct.
		clock += 10 * 60_000;
		portAlive = false;
		proxyWorks = false;
		const fresh = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(fresh.effective, 'direct');
		assert.equal(fresh.reachable, true);
		assert.deepEqual(events, ['system:true', 'direct:true'], 'tile re-rendered only when what it shows changed');
	} finally {
		mgr.dispose();
	}
});

test('NetworkProxyManager: auto mode uses active Clash system proxy, falls back to direct when proxy port is closed, and alerts when both fail', async () => {
	const warnings = [];
	let mode = 'auto';
	let customUrl = '';
	let regEnabled = true;
	let directWorks = false;
	let proxyWorks = true;
	let clock = 10_000;

	const localExt = await loadBundle({
		env: { language: 'zh-CN' },
		breezell: { language: 'zh-CN' },
		window: {
			showWarningMessage: async (msg, ...btns) => {
				warnings.push({ msg, btns });
				return undefined;
			},
		},
		workspace: {
			getConfiguration: () => ({ get: (_k, fb) => fb }),
		},
	});

	const mgr = new localExt.NetworkProxyManager({
		platform: 'win32',
		env: { SystemRoot: 'C:\\Windows' },
		now: () => clock,
		getMode: () => mode,
		getCustomUrl: () => customUrl,
		getEditorHttpProxy: () => undefined,
		execCommand: async () => regEnabled
			? 'ProxyEnable    REG_DWORD    0x1\r\nProxyServer    REG_SZ    127.0.0.1:7897\r\n'
			: 'ProxyEnable    REG_DWORD    0x0\r\n',
		probeDirect: async () => ({ ok: directWorks, latencyMs: 85, ...(directWorks ? {} : { error: 'ETIMEDOUT' }) }),
		probeProxy: async () => ({ ok: proxyWorks, latencyMs: 120, ...(proxyWorks ? {} : { error: 'ECONNREFUSED' }) }),
	});

	try {
		// 1. Mainland China user: Clash System Proxy ON (127.0.0.1:7897), Direct blocked -> automatically uses System Proxy without TUN!
		const r1 = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(r1.effective, 'system');
		assert.equal(r1.reachable, true);
		assert.equal(r1.displayProxyUrl, '127.0.0.1:7897');
		assert.equal(r1.env.HTTPS_PROXY, 'http://127.0.0.1:7897');
		assert.match(r1.env.NO_PROXY, /^127\.0\.0\.1,localhost,::1/);
		assert.deepEqual(mgr.statusRow('zh-cn'), { label: '网络路由', value: '智能自动 · 系统代理（127.0.0.1:7897）' });

		// 2. Stale Windows Registry proxy (Clash closed -> ECONNREFUSED), while Direct works -> seamlessly falls back to Direct!
		mgr.invalidate();
		proxyWorks = false;
		directWorks = true;
		const r2 = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(r2.effective, 'direct');
		assert.equal(r2.reachable, true);
		assert.equal(r2.env.HTTPS_PROXY, '');
		assert.deepEqual(mgr.statusRow('zh-cn'), { label: '网络路由', value: '智能自动 · 本机直连' });

		// 3. Overseas user: No system proxy enabled, Direct works -> Direct!
		mgr.invalidate();
		regEnabled = false;
		directWorks = true;
		const r3 = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(r3.effective, 'direct');
		assert.equal(r3.reachable, true);

		// 4. Both unreachable (no proxy enabled + Direct blocked) -> flags direct_unreachable and pops up throttled Chinese guidance!
		mgr.invalidate();
		regEnabled = false;
		directWorks = false;
		const r4 = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(r4.reachable, false);
		assert.equal(r4.issue, 'direct_unreachable');
		mgr.notifyIssue(r4.issue, r4);
		mgr.notifyIssue(r4.issue, r4); // throttled duplicate within 90 s
		assert.equal(warnings.length, 1);
		assert.match(warnings[0].msg, /无需开启 TUN 模式/);
		assert.deepEqual(warnings[0].btns, ['网络与代理…', '重新检查']);

		// Force alert (user clicked "Check again") bypasses cooldown
		clock += 1_000;
		mgr.notifyIssue(r4.issue, r4, { force: true });
		assert.equal(warnings.length, 2);

		// 5. Custom SOCKS5 proxy -> spins up local HTTP CONNECT bridge for agy
		mgr.invalidate();
		mode = 'custom';
		customUrl = 'socks5://127.0.0.1:10808';
		proxyWorks = true;
		const r5 = await mgr.resolveForTarget({ where: 'native' });
		assert.equal(r5.effective, 'custom');
		assert.equal(r5.reachable, true);
		assert.match(r5.env.HTTPS_PROXY, /^http:\/\/127\.0\.0\.1:\d+$/);
		assert.deepEqual(mgr.statusRow('zh-cn'), { label: '网络路由', value: '自定义代理（socks5://127.0.0.1:10808）' });
	} finally {
		mgr.dispose();
	}
});

test('AntigravityBridge end-to-end: injects resolved proxy env into agy checks & usage, shows network row on tile, and fails over on regional block', async () => {
	const reported = [];
	const warnings = [];
	const seenEnvs = [];
	const configUpdates = [];
	const commands = new Map();
	const agyDirectBlockedInRegion = true;

	const localExt = await loadBundle({
		Uri: {
			parse: s => ({ scheme: 'file', fsPath: s, path: s, toString: () => s }),
			file: s => ({ scheme: 'file', fsPath: s, path: s, toString: () => `file://${s}` }),
		},
		env: { language: 'zh-CN' },
		ConfigurationTarget: { Global: 1 },
		ProgressLocation: { Notification: 15 },
		breezell: {
			language: 'zh-CN',
			ui: {
				setSignInStatus: async (tile, status) => {
					reported.push([tile, status ? JSON.parse(JSON.stringify(status)) : undefined]);
				},
			},
			agents: {
				register: () => ({ dispose() {} }),
				setModels: async () => {},
			},
		},
		commands: {
			registerCommand: (id, fn) => {
				commands.set(id, fn);
				return { dispose() { commands.delete(id); } };
			},
		},
		window: {
			onDidChangeWindowState: () => ({ dispose() {} }),
			showWarningMessage: async (msg, ...btns) => {
				warnings.push({ msg, btns });
				return undefined;
			},
			showQuickPick: async items => items.find(i => i.action === 'custom'),
			showInputBox: async () => '127.0.0.1:7890',
		},
		workspace: {
			onDidChangeConfiguration: () => ({ dispose() {} }),
			onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
			getConfiguration: section => ({
				get: (key, fb) => {
					if (section === 'agentBridge' && key === 'antigravity.enabled') {
						return true;
					}
					return fb;
				},
				update: async (key, val) => {
					configUpdates.push([key, val]);
				},
			}),
		},
	});

	const proxy = new localExt.NetworkProxyManager({
		platform: 'win32',
		env: { SystemRoot: 'C:\\Windows' },
		getMode: () => 'auto',
		getCustomUrl: () => '',
		getEditorHttpProxy: () => undefined,
		execCommand: async () => 'ProxyEnable    REG_DWORD    0x1\r\nProxyServer    REG_SZ    127.0.0.1:7897\r\n',
		probeDirect: async () => ({ ok: true, latencyMs: 50 }),
		probeProxy: async () => ({ ok: true, latencyMs: 110 }),
	});

	const subs = [];
	try {
		localExt.activate(
			{ subscriptions: subs, globalStorageUri: { fsPath: mkdtempSync(join(tmpdir(), 'agy-proxy-bridge-')) } },
			{
				platform: 'win32',
				home: 'C:\\Users\\u',
				env: { PATH: 'C:\\bin', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
				isFile: f => f === 'C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe',
				proxy,
				run: async (_file, args, options) => {
					seenEnvs.push([args.join(' '), options?.env?.HTTPS_PROXY ?? '<none>', options?.env?.NO_PROXY ?? '<none>']);
					if (args[0] === '--version') {
						return { code: 0, stdout: '1.5.27\n', stderr: '' };
					}
					if (args[0] === 'models') {
						if (!options?.env?.HTTPS_PROXY && agyDirectBlockedInRegion) {
							return { code: 1, stdout: '', stderr: 'Error: User location is not supported for the API use.\n' };
						}
						return { code: 0, stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\n', stderr: '' };
					}
					if (args[0] === '-p' && args[1] === '/usage') {
						return { code: 0, stdout: 'Gemini Models\tFive Hour Limit Remaining\t92%\t2026-12-09T14:00:00Z\n', stderr: '' };
					}
					return { code: 0, stdout: '', stderr: '' };
				},
			},
		);

		// Wait for async startup check + usage fetch
		await new Promise(resolve => setTimeout(resolve, 80));

		assert.ok(commands.has('agentBridge.antigravity.configureProxy'), 'proxy configuration command registered');
		const agyReports = reported.filter(([tile, st]) => tile === 'antigravity' && st?.connected === true);
		assert.ok(agyReports.length >= 1, 'Antigravity CLI connected via system proxy');
		const latest = agyReports.at(-1)[1];
		const networkRow = latest.account.find(r => r.label === '网络路由');
		assert.deepEqual(networkRow, { label: '网络路由', value: '智能自动 · 系统代理（127.0.0.1:7897）' });

		// Every agy invocation received HTTPS_PROXY=http://127.0.0.1:7897 and NO_PROXY preserving 127.0.0.1
		for (const [, httpsProxy, noProxy] of seenEnvs) {
			assert.equal(httpsProxy, 'http://127.0.0.1:7897');
			assert.match(noProxy, /^127\.0\.0\.1,localhost,::1/);
		}
		assert.equal(warnings.length, 0, 'zero warnings when system proxy connected cleanly');

		// Interactive QuickPick (`agentBridge.antigravity.configureProxy`) normalizes custom host:port and updates settings
		await commands.get('agentBridge.antigravity.configureProxy')();
		assert.deepEqual(configUpdates, [
			['antigravity.proxyUrl', 'http://127.0.0.1:7890'],
			['antigravity.proxyMode', 'custom'],
		]);
	} finally {
		for (const d of subs) {
			d?.dispose?.();
		}
	}
});

test('AntigravityBridge transient proxy outage resilience: closing Clash does not unregister gemini models, surfaces clear Chinese proxy error on turn, and auto-reconnects when Clash returns', async () => {
	const registered = new Map();
	let endedCount = 0;
	let proxyAlive = true;
	const warnings = [];
	const commands = new Map();
	const windowFocus = (() => {
		const ls = [];
		const fn = l => { ls.push(l); return { dispose() {} }; };
		fn.fire = v => ls.forEach(l => l(v));
		return fn;
	})();
	let clock = 1_000;

	const localExt = await loadBundle({
		Uri: {
			parse: s => ({ scheme: 'file', fsPath: s, path: s, toString: () => s }),
			file: s => ({ scheme: 'file', fsPath: s, path: s, toString: () => `file://${s}` }),
		},
		env: { language: 'zh-CN' },
		ConfigurationTarget: { Global: 1 },
		breezell: {
			language: 'zh-CN',
			ui: { setSignInStatus: async () => {} },
			agents: {
				register: (tile, handler) => {
					registered.set(tile, handler);
					return { dispose() { registered.delete(tile); endedCount++; } };
				},
				setModels: async () => {},
			},
		},
		commands: {
			registerCommand: (id, fn) => {
				commands.set(id, fn);
				return { dispose() { commands.delete(id); } };
			},
		},
		window: {
			onDidChangeWindowState: windowFocus,
			showWarningMessage: async (msg, ...btns) => {
				warnings.push({ msg, btns });
				return undefined;
			},
		},
		workspace: {
			onDidChangeConfiguration: () => ({ dispose() {} }),
			onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
			getConfiguration: section => ({
				get: (key, fb) => (section === 'agentBridge' && key === 'antigravity.enabled' ? true : fb),
			}),
		},
	});

	const proxy = new localExt.NetworkProxyManager({
		platform: 'win32',
		env: { SystemRoot: 'C:\\Windows' },
		now: () => clock,
		getMode: () => 'auto',
		getCustomUrl: () => '',
		getEditorHttpProxy: () => undefined,
		execCommand: async () => 'ProxyEnable    REG_DWORD    0x1\r\nProxyServer    REG_SZ    127.0.0.1:7897\r\n',
		probeDirect: async () => ({ ok: false, latencyMs: 100, error: 'ETIMEDOUT' }),
		probeProxy: async () => ({ ok: proxyAlive, latencyMs: 50, ...(proxyAlive ? {} : { error: 'ECONNREFUSED' }) }),
	});

	const subs = [];
	const startedTurnEnvs = [];
	const workspaceDir = mkdtempSync(join(tmpdir(), 'agy-outage-ws-'));
	try {
		localExt.activate(
			{ subscriptions: subs, globalStorageUri: { fsPath: mkdtempSync(join(tmpdir(), 'agy-outage-')) } },
			{
				platform: 'win32',
				home: 'C:\\Users\\u',
				now: () => clock,
				env: { PATH: 'C:\\bin', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
				isFile: f => f === 'C:\\Users\\u\\AppData\\Local\\agy\\bin\\agy.exe',
				proxy,
				start: (_file, _args, options) => {
					startedTurnEnvs.push(options?.env);
					const child = fakeChild();
					setTimeout(() => {
						child.say({ event: 'init', conversation_id: 's-recovered', init: {} });
						child.say({ event: 'result', result: { conversation_id: 's-recovered', status: 'SUCCESS' } });
						child.end(0);
					}, 10);
					return child;
				},
				run: async (_file, args) => {
					if (args[0] === '--version') {
						return { code: 0, stdout: '1.5.27\n', stderr: '' };
					}
					if (!proxyAlive) {
						throw new Error('no answer within 20 s');
					}
					if (args[0] === 'models') {
						return { code: 0, stdout: 'gemini-4-carbon-high\tGemini 4 Carbon (High)\n', stderr: '' };
					}
					return { code: 0, stdout: '', stderr: '' };
				},
			},
		);
		await new Promise(resolve => setTimeout(resolve, 80));
		assert.ok(registered.has('antigravity'), 'initially registered');

		// 1. User closes Clash -> focus recheck fails with network timeout -> agent MUST STAY REGISTERED (no dropAgent!)
		proxyAlive = false;
		proxy.invalidate();
		clock += 60_000;
		windowFocus.fire({ focused: true });
		await new Promise(resolve => setTimeout(resolve, 80));
		assert.ok(registered.has('antigravity'), 'antigravity stays registered across transient proxy outage');
		assert.equal(endedCount, 0, 'never disposed registration on network drop');

		// 2. Sending a turn while Clash is still off throws clear Chinese proxy diagnosis instead of "plugin is not running"
		const agyHandler = registered.get('antigravity');
		const noToken = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
		const dummyReply = { text: () => {}, reasoning: () => {}, tool: () => {}, session: () => {}, approve: async () => true };
		await assert.rejects(
			() => agyHandler.runTurn({ conversationId: 'c1', model: 'gemini-4-carbon', text: 'hi', attachments: [], folders: [] }, dummyReply, noToken),
			/127\.0\.0\.1:7897/,
		);
		assert.ok(warnings.length >= 1, 'warning popup shown with proxy configuration guidance');

		// 3. User starts Clash again and immediately sends a message (within <30s, before any focus recheck):
		//    runTurn auto-rechecks, reconnects through 127.0.0.1:7897, and completes the turn seamlessly!
		proxyAlive = true;
		const turnRes = await agyHandler.runTurn(
			{ conversationId: 'c1', model: 'gemini-4-carbon', text: 'hi', attachments: [], folders: [] },
			dummyReply,
			noToken,
		);
		assert.equal(turnRes.session, 's-recovered');
		assert.equal(startedTurnEnvs.length, 1);
		assert.equal(startedTurnEnvs[0].HTTPS_PROXY, 'http://127.0.0.1:7897');
	} finally {
		for (const d of subs) {
			d?.dispose?.();
		}
		rmSync(workspaceDir, { recursive: true, force: true });
	}
});
