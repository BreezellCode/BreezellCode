// An agent's program ended on Windows when it was started through its .cmd launcher (npm's): the agent the launcher
// started goes with it, and its end is told (with the agent left running, its output stayed open and it never was).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-core-process-'));
await esbuild.build({ stdin: { contents: "export * from './src/core/process'; export { createStarter } from './src/core/cli';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'process.cjs'), logLevel: 'silent' });
const core = require(join(out, 'process.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

const running = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('ended, an agent started through a .cmd launcher goes with it, and its end is told', { skip: process.platform !== 'win32' && 'a .cmd launcher runs on Windows only' }, async () => {
	writeFileSync(join(out, 'agent.js'), 'process.stdout.write(JSON.stringify({ pid: process.pid }) + "\\n"); setInterval(() => { }, 1000);');
	writeFileSync(join(out, 'agent.cmd'), `@ECHO off\r\n"${process.execPath}" "%~dp0agent.js" %*\r\n`);
	const agent = new core.AgentChild(core.createStarter()(join(out, 'agent.cmd'), [], {}));
	let pid;
	try {
		pid = await new Promise((resolve, reject) => agent.listen({ message: m => resolve(m.pid), close: code => reject(new Error(`ended first (${code})`)), error: reject }));
		assert.ok(running(pid), 'the agent runs, under cmd.exe');
		agent.kill();
		let timer;
		const told = await Promise.race([
			agent.whenExited().then(() => true),
			new Promise(resolve => { timer = setTimeout(() => resolve(false), 10_000); }),
		]);
		clearTimeout(timer);
		assert.equal(told, true, 'its end is told');
		for (let i = 0; i < 100 && running(pid); i++) {
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		assert.equal(running(pid), false, 'the agent the launcher started is gone too');
	} finally {
		if (pid && running(pid)) {
			process.kill(pid);
		}
	}
});
