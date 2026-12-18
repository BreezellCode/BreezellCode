// These tests never contact Google or send a chat. The model list has to come from the CLI being checked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'agy-proxy-'));
const outfile = join(dir, 'subject.cjs');
await require('esbuild').build({ stdin: { contents: ['core/cli', 'agents/antigravity/program', 'agents/antigravity/proxySources', 'agents/antigravity/texts']
	.map(file => `export * from './src/${file}'`).join('\n'), resolveDir: root, loader: 'ts' }, platform: 'node', format: 'cjs', bundle: true, outfile });
const { AGY_TEXTS, agyStatusOf, createRunner, discoverProxies, inspectAgy, proxyEnv, proxyOrigin, wslTarget } = require(outfile);
rmSync(dir, { recursive: true, force: true });

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = stderr => ({ code: 1, stderr, stdout: '' });
const models = 'gemini-x\tGemini X\n';
const version = { version: '1.5.31' };
const original = { where: 'native', path: '/bin/agy' };
const wsl = { ...original, where: 'wsl', distro: 'Ubuntu' };
const signal = () => new AbortController().signal;
const options = (extra = {}) => ({ platform: 'linux', env: {}, home: '/missing-bridge-home', run: async () => ok(), ...extra });
const proxy = (port, source = 'editor') => ({ source, url: `http://127.0.0.1:${port}` });
const noNetwork = fail('Error: Eligibility check failed: Post "https://example.test/": Bad Gateway');

test('proxy origins accept HTTP(S), SOCKS5 and IPv6. Never accept credentials, shell expansions, paths or invalid ports', () => {
	for (const [raw, url] of [
		[' LOCALHOST:8080 ', 'http://localhost:8080'], ['https://Proxy.TEST:443/', 'https://proxy.test'],
		['[::1]:8080', 'http://[::1]:8080'], ['socks5h://[::1]:1080', 'socks5://[::1]:1080'],
		['SOCKS5://LOCALHOST:1080', 'socks5://localhost:1080'], ['http://proxy.test:80', 'http://proxy.test'],
	]) assert.equal(proxyOrigin(raw), url);
	for (const bad of [null, 7, '', 'undefined', 'localhost', 'localhost:', 'a:0', 'a:65536', 'a:-2', 'proxy:3/..', 'ssh://test:9',
		'http://:8', 'http://usr:secret@host:8', 'user@host:8', 'socks5://x', 'socks4://x:4', 'host:4/?token=xx', 'x:4#fragment',
		'http://x%40bad:9', 'host:4;echo', 'http://$(cmd):2', 'x:9\nhost:7', 'http://127.0.0.1:88/a', 'http://x:78\\foo']) {
		assert.equal(proxyOrigin(bad), undefined, String(bad));
	}
});

test('merging keeps both NO_PROXY lists, MCP loopback and unrelated variables for this child only', () => {
	const extra = { http_proxy: 'stale', HF_NO_BROWSER: '1', DELETE: null, NO_PROXY: 'git.test,localhost', no_proxy: '.corp.test' };
	const env = proxyEnv(proxy(41).url, '*.example.test;127.0.0.1;<local>;10.0.0.0/8', extra);
	for (const name of ['https_proxy', 'http_proxy', 'all_proxy', 'ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY']) assert.equal(env[name], proxy(41).url);
	assert.equal(env.no_proxy, env.NO_PROXY);
	assert.deepEqual(env.NO_PROXY.split(','), ['localhost', '127.0.0.1', '::1', '.example.test', '10.0.0.0/8', 'git.test', '.corp.test']);
	assert.equal(env.HF_NO_BROWSER, '1');
	assert.equal(env.DELETE, null);
	assert.equal(extra.http_proxy, 'stale');
});

test('a healthy original environment needs one listing and zero discovery, even with automatic proxy enabled', async () => {
	let discoveries = 0;
	const calls = [];
	const target = { ...original, ask: async ([cmd], opts) => {
		calls.push([cmd, opts?.env]);
		return ok(cmd === '--version' ? version.version : models);
	} };
	const result = await inspectAgy(target, {}, { proxies: async () => { discoveries++; return [proxy(42)]; } });
	assert.equal(result.kind, 'signedIn');
	assert.equal(result.connection.source, 'original');
	assert.equal(result.connection.apply, undefined);
	assert.deepEqual(calls, [['--version', undefined], ['models', undefined]]);
	assert.equal(discoveries, 0);
});

test('off, broken CLI, sign-in, permissions, quota and invalid output never trigger discovery', async () => {
	let discoveries = 0;
	const proxies = async () => { discoveries++; return [proxy(4)]; };
	for (const error of ['Please sign in', '401 unauthenticated: timed out', '403 permission denied', '429 quota timeout', 'resource_exhausted',
		'login required', 'spawn ENOENT', 'invalid_grant', 'timed out: rate limit', 'unknown model', '']) {
		const result = await inspectAgy({ ...original, ask: async () => fail(error) }, version, { proxies });
		assert.equal(result.kind, 'notSignedIn');
	}
	const target = { ...original, ask: async () => noNetwork };
	assert.equal((await inspectAgy(target, version)).kind, 'notSignedIn');
	assert.equal((await inspectAgy(target, {}, { proxies })).kind, 'failed');
	assert.equal(discoveries, 0);
});

test('bad gateway, open but unusable proxy, nonzero listing, then a real model list. No extra listing or chat', async () => {
	const seen = [];
	const answers = [noNetwork, ok('HTTP/1.1 200 Connection established'), { ...ok(models), code: 1 }, ok(models)];
	const ask = async (args, opts) => { seen.push([args, opts]); return answers.shift(); };
	const check = await inspectAgy({ ...wsl, ask }, version, { signal: signal(), proxies: async () => [
		proxy(3), proxy(4), proxy(5, 'system'), proxy(6),
	] });
	assert.equal(check.kind, 'signedIn');
	assert.equal(check.connection.source, 'system');
	assert.equal(check.connection.apply().HTTPS_PROXY, proxy(5).url);
	assert.deepEqual(seen.map(([, opts]) => opts.env?.HTTPS_PROXY), [undefined, proxy(3).url, proxy(4).url, proxy(5).url]);
	assert.ok(seen.every(([args, opts]) => args.join() === 'models' && opts.signal && opts.timeoutMs));
	assert.ok(seen[0][1].timeoutMs >= 12000);
	assert.doesNotMatch(JSON.stringify(check), /https?:|127\.0\.0\.1/);
	for (const lang of Object.values(AGY_TEXTS)) {
		assert.equal(agyStatusOf(check, lang).account.at(-1).value, lang.connections.system);
	}
});

test('DNS, TCP, TLS, socket and agy timeout errors are retried, but an auth response stops the search', async () => {
	for (const msg of ['dial tcp: lookup example.test: no such host', 'connectex: failed', 'TLS handshake timeout', 'unexpected EOF',
		'ECONNREFUSED', 'EAI_AGAIN', 'ERR_CONNECTION_RESET', 'read: connection reset by peer', 'timed out waiting for available models',
		'context deadline exceeded', 'no answer within 18 s', 'proxyconnect tcp', 'network is unreachable', '407 Proxy Authentication Required']) {
		let calls = 0;
		const ask = async () => { if (++calls === 1) throw new Error(msg); return fail('401 invalid token'); };
		const result = await inspectAgy({ ...original, ask }, version, { proxies: async () => [proxy(8), proxy(9)] });
		assert.equal(calls, 2, msg);
		assert.equal(result.message, '401 invalid token');
	}
});

test('empty or exhausted lists stay disconnected, diagnostics and check data do not include a URL, login or secret', async () => {
	for (const count of [0, 2, 40]) {
		let starts = 0;
		const ask = async () => { starts++; return fail('proxyconnect tcp http://name:secret@proxy.example:8080'); };
		const result = await inspectAgy({ ...original, ask }, version, { proxies: async () => Array.from({ length: count }, (_, i) => proxy(i + 1)) });
		assert.equal(result.kind, 'networkError');
		assert.equal(starts, 1 + Math.min(5, count));
		assert.equal(result.attempted, starts - 1);
		for (const lang of Object.values(AGY_TEXTS)) {
			const status = agyStatusOf(result, lang);
			assert.equal(status.connected, false);
			assert.ok(status.detail && status.detail.length <= 300);
			assert.doesNotMatch(JSON.stringify([status, result]), /secret|proxy\.example|@|\{count\}/);
		}
		assert.doesNotMatch(JSON.stringify(await inspectAgy({ ...original, ask }, version)), /secret|proxy\.example/);
	}
});

test('abort before version, during discovery or during a late successful proxy listing is final', async () => {
	for (const at of ['version', 'discovery', 'listing']) {
		const controller = new AbortController();
		let calls = 0;
		if (at === 'version') controller.abort();
		const ask = async () => {
			if (++calls === 1) return noNetwork;
			controller.abort();
			return ok(models);
		};
		const result = await inspectAgy({ ...original, ask }, version, { signal: controller.signal, proxies: async () => {
			if (at === 'discovery') controller.abort();
			return [proxy(47), proxy(48)];
		} });
		assert.notEqual(result.kind, 'signedIn');
		assert.equal(calls, at === 'version' ? 0 : at === 'discovery' ? 1 : 2);
	}
});

test('Windows combines protocol-specific WinINET, WinHTTP, PAC and user variables, with restricted registry reads', async () => {
	const commands = [];
	const run = async (file, args) => {
		commands.push([file, args]);
		if (file.endsWith('powershell.exe')) return ok('http://pac.test:7030/\r\n');
		if (file.endsWith('netsh.exe')) return ok('目前的 WinHTTP Proxy 設定:\r\n    Proxy 伺服器 : http=manual.test:7021;https=manual.test:7020\r\n    略過清單 : *.corp\r\n');
		if (args.includes('Auto*')) return ok(' AutoConfigURL REG_SZ https://pac.example/with-secret');
		if (args.includes('*_proxy')) return ok(' https_proxy REG_SZ winenv.test:7040\n NO_PROXY REG_SZ internal.local');
		return ok(' ProxyEnable REG_DWORD 0x1\r\n ProxyServer REG_SZ http=127.0.0.1:7011; https = 127.0.0.1:7010; socks=localhost:7012\r\n ProxyOverride REG_SZ localhost;*.work;<local>\r\n');
	};
	const candidates = await discoverProxies(options({ platform: 'win32', home: 'Z:\\none', run }), original, signal());
	assert.deepEqual(candidates.map(c => c.url), ['http://127.0.0.1:7010', 'http://manual.test:7020', 'http://winenv.test:7040',
		'http://127.0.0.1:7011', 'socks5://localhost:7012', 'http://manual.test:7021', 'http://pac.test:7030']);
	assert.match(candidates[0].bypass, /\.work/);
	assert.match(candidates[1].bypass, /\.corp/);
	assert.match(candidates[2].bypass, /internal.local/);
	assert.doesNotMatch(JSON.stringify([candidates, commands]), /with-secret/);
	for (const [file, args] of commands.filter(([file]) => file.endsWith('reg.exe'))) {
		assert.ok(file.endsWith('System32\\reg.exe'));
		assert.deepEqual(args.slice(2), ['/f', args[1] === 'HKCU\\Environment' ? '*_proxy' : args[3], '/v']);
	}
});

test('disabled Windows configuration, credential-bearing URLs and a workspace value produce no candidate', async () => {
	const run = async (file, args) => args.includes('Proxy*') ? ok('ProxyEnable REG_DWORD 0x0\nProxyServer REG_SZ 127.0.0.1:77') : ok();
	const candidates = await discoverProxies(options({ platform: 'win32', home: 'Z:\\none', run, editorProxy: 'http://user:pass@host:4',
		env: { HTTPS_PROXY: 'socks5://user:pass@host:5' }, terminalEnvs: [{ http_proxy: null }] }), original, signal());
	assert.deepEqual(candidates, []);
});

test('WSL maps host loopback only for NAT or a verified WSL adapter, preserving the shell bypass rules', async () => {
	for (const [mode, gateway, hostMatch, expect] of [
		['nat', '172.28.0.1', false, true], ['mirrored', '192.168.1.1', true, false],
		['', '172.20.18.1', true, true], ['', '192.168.1.1', false, false], ['nat', '203.0.113.10', false, false],
	]) {
		const run = async (file, args) => {
			if (file.endsWith('wsl.exe')) {
				assert.deepEqual(args.slice(0, 2), ['-d', 'Ubuntu']);
				return ok(`https_proxy=socks5://localhost:1081\nNO_PROXY=git.test\nWSL_MODE=${mode}\ndefault via ${gateway} dev eth0\n`);
			}
			return ok();
		};
		const candidates = await discoverProxies(options({ platform: 'win32', home: 'Z:\\none', run, editorProxy: '127.0.0.1:1080',
			env: { Http_Proxy: '127.0.0.1:1080', NO_PROXY: 'local.test' },
			interfaces: () => ({ [hostMatch ? 'vEthernet (WSL)' : 'Ethernet']: [{ address: gateway }] }) }), wsl, signal());
		assert.deepEqual(candidates.map(c => c.url), ['http://127.0.0.1:1080', 'socks5://localhost:1081', ...(expect ? [`http://${gateway}:1080`] : [])]);
		assert.ok(candidates.every(c => c.bypass.includes('git.test') && c.bypass.includes('local.test')));
	}
});

test('macOS scutil includes HTTPS, HTTP and SOCKS, with disabled entries skipped and IPv6 preserved', async () => {
	const run = async () => ok('ExceptionsList : <array> {\n 0 : *.test\n 1 : *.local\n}\nHTTPEnable : 0\nHTTPProxy : unused\nHTTPPort : 9\n'
		+ 'HTTPSEnable : 1\nHTTPSProxy : ::1\nHTTPSPort : 8000\nSOCKSEnable : 1\nSOCKSProxy : localhost\nSOCKSPort : 1080');
	const found = await discoverProxies(options({ platform: 'darwin', run }), original, signal());
	assert.deepEqual(found.map(c => c.url), ['http://[::1]:8000', 'socks5://localhost:1080']);
	assert.match(found[1].bypass, /\.test,\.local/);
});

test('GNOME manual and libproxy entries coexist with editor, terminal and mixed-case environment values', async () => {
	const run = async (file, args) => {
		if (file.endsWith('/proxy')) return ok('direct:// http://manual.test:8 socks5://127.0.0.1:1081');
		if (args.at(-1) === 'mode') return ok("'manual'");
		if (args.at(-1) === 'ignore-hosts') return ok("['*.corp', '10.0.0.0/8']");
		if (!args[1].endsWith('.https')) return ok("''");
		return ok(args.at(-1) === 'host' ? "'manual.test'" : '8');
	};
	const found = await discoverProxies(options({ run, editorProxy: 'EDITOR.test:7000', env: { HtTpS_pRoXy: 'mixed.test:7001', http_proxy: 'http://editor.test:7000/' },
		terminalEnvs: [{ ALL_PROXY: 'socks5h://term.test:1080' }] }), original, signal());
	assert.deepEqual(found.map(c => c.url), ['http://editor.test:7000', 'http://mixed.test:7001', 'http://manual.test:8', 'socks5://term.test:1080', 'socks5://127.0.0.1:1081']);
	assert.match(found[2].bypass, /\.corp,10\.0\.0\.0\/8/);
});

test('client configuration contributes only top-level listener ports in a bounded header. Ignore links and embedded endpoints', async t => {
	if (process.platform === 'win32') return t.skip('POSIX config paths');
	const home = mkdtempSync(join(tmpdir(), 'agy-home-'));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const folder = (...parts) => { const f = join(home, ...parts); mkdirSync(f, { recursive: true }); return f; };
	const clash = folder('.local', 'share', 'io.github.clash-verge-rev.clash-verge-rev');
	writeFileSync(join(clash, 'clash-verge.yaml'), '\uFEFFmixed-port: 7890 # listener\r\nexternal-controller: 127.0.0.1:9090\r\nproxies:\r\n  - server: remote.test\r\n    port: 9880\r\n');
	writeFileSync(join(folder('.config', 'mihomo'), 'config.yaml'), "mixed-port: 7890\nsocks-port: '7891'\nport: 0\nport: 99999\n" + '#'.repeat(9000) + '\nport: 9801\n');
	writeFileSync(join(home, 'other'), 'port: 5432');
	symlinkSync(join(home, 'other'), join(folder('.config', 'clash'), 'config.yaml'));
	const candidates = await discoverProxies(options({ home, run: async () => { throw new Error('not installed'); } }), original, signal());
	assert.deepEqual(candidates.map(c => c.url), ['http://127.0.0.1:7890', 'socks5://127.0.0.1:7891']);
});

test('native CLI receives an isolated environment for checks and honors abort', async () => {
	const runner = createRunner(tmpdir(), { ...process.env, HTTPS_PROXY: 'inherited' });
	const args = ['-e', 'process.stdout.write(process.env.HTTPS_PROXY || "missing")'];
	assert.equal((await runner(process.execPath, args, { env: { HTTPS_PROXY: 'child' } })).stdout, 'child');
	assert.equal((await runner(process.execPath, args)).stdout, 'inherited');
	const controller = new AbortController();
	const running = runner(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { signal: controller.signal });
	controller.abort();
	await assert.rejects(running);
	await assert.rejects(runner(process.execPath, args, { signal: controller.signal }));
});

test('WSL asks and starts use WSLENV without proxy values in the command, keeping unrelated WSL variables', async t => {
	const calls = [];
	const invoke = (file, args, opts) => { calls.push([args, opts]); return ok(); };
	const cli = wslTarget({}, '/usr/bin/printenv', 'Ubuntu', invoke, { WSLENV: 'OLD/u' }, invoke);
	const env = proxyEnv(proxy(65123).url, 'internal.example', { HF_NO_BROWSER: '1', GONE: null });
	const keys = ['http_proxy', 'HTTPS_PROXY', 'all_proxy', 'NO_PROXY', 'HF_NO_BROWSER'];
	await cli.ask(keys, { env, timeoutMs: 123 });
	cli.start(keys, '/home/test', env);
	assert.equal(calls[0][1].timeoutMs, 123);
	for (const [args, opts] of calls) {
		assert.doesNotMatch(args.join(' '), /65123|internal\.example/);
		assert.match(opts.env.WSLENV, /:OLD\/u$/);
		assert.match(args.at(-1), /unset GONE/);
		if (process.platform !== 'win32') {
			const stdout = execFileSync('sh', ['-c', args.at(-1)], { env: { ...opts.env, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
			assert.deepEqual(stdout.trim().split('\n'), keys.map(k => env[k]));
		}
	}
});

test('without OS settings a known local proxy client can contribute a listener, never a remote, controller or arbitrary port', async () => {
	const commands = [];
	const run = async (file, args) => {
		if (!file.endsWith('powershell.exe')) return ok();
		commands.push(args.at(-1));
		return ok('127.0.0.1 10808\r\n0.0.0.0 10809\r\n::1 7897\r\n127.0.0.1 9090\r\n192.168.1.1 7890\r\n:: 5555\r\n');
	};
	const found = await discoverProxies(options({ platform: 'win32', home: 'Z:\\missing', run }), original, signal());
	assert.deepEqual(found.map(c => c.url), ['socks5://127.0.0.1:10808', 'http://127.0.0.1:10809', 'http://[::1]:7897']);
	assert.ok(found.every(c => c.source === 'client'));
	assert.equal(commands.length, 1);
	assert.match(commands[0], /Get-NetTCPConnection -State Listen -OwningProcess \$ids/);
});

test('avoid retrying the native HTTPS proxy and reserve starts for distinct sources. Respect all-hosts bypass', async () => {
	const env = { HTTPS_PROXY: 'http://localhost:8191/', HTTP_PROXY: 'localhost:8192', ALL_PROXY: 'socks://localhost:8193' };
	const context = options({ env, editorProxy: 'localhost:8191', terminalEnvs: [{ HTTPS_PROXY: 'localhost:8194' }] });
	const candidates = await discoverProxies(context, original, signal());
	assert.deepEqual(candidates.map(c => c.url), ['http://localhost:8192', 'http://localhost:8194', 'socks5://localhost:8193']);
	assert.deepEqual(await discoverProxies({ ...context, env: { ...env, NO_PROXY: '*' } }, original, signal()), []);
});

test('a tab-separated header, an empty title and an error line with zero exit status are not a model listing', async () => {
	const ask = async (args, opts) => opts.env ? ok('ID\tName\nx\t  \nError\tunavailable\n') : noNetwork;
	const check = await inspectAgy({ ...original, ask }, version, { proxies: async () => [proxy(80)] });
	assert.equal(check.kind, 'networkError');
});

test('discovery and CLI starts share one fallback budget, even when an individual attempt is slow', async t => {
	let clock = 0;
	t.mock.method(Date, 'now', () => clock);
	const timeouts = [];
	const ask = async (args, opts) => {
		if (opts.env) {
			timeouts.push(opts.timeoutMs);
			clock += opts.timeoutMs;
		}
		return noNetwork;
	};
	const result = await inspectAgy({ ...original, ask }, version, { proxies: async () => {
		clock += 4500;
		return [1, 2, 3, 4, 5].map(i => proxy(i));
	} });
	assert.deepEqual(timeouts, [12000, 12000, 3500]);
	assert.equal(result.attempted, 3);
	assert.equal(clock, 32000);
});
