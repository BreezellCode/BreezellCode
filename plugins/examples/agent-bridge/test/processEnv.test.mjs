// Breezell's variables for an agent's program (vscode.breezell.AgentTurn.processEnv): which system's the bridge takes,
// how they are checked, and that the program it starts, and a command that program runs, see them: here in its
// environment, in WSL through the script wsl.exe runs. Stand-in programs only: no real Claude Code or agy runs here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-env-'));
await esbuild.build({ entryPoints: [join(root, 'src/core/cli.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'cli.cjs'), logLevel: 'silent' });
await esbuild.build({ entryPoints: [join(root, 'src/core/turn.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'turn.cjs'), logLevel: 'silent' });
const { createStarter, nativeTarget, withVariables, wslRunScript } = require(join(out, 'cli.cjs'));
const { processEnvOf, processSystemOf } = require(join(out, 'turn.cjs'));
rmSync(out, { recursive: true, force: true });

/** What a command of the program printed: the variables it saw ("unset" for none). */
const SEEN = 'printf "%s|%s|%s" "${HF_NO_BROWSER-unset}" "${DROP_ME-unset}" "${KEEP_ME-unset}"';
const outputOf = child => new Promise((resolve, reject) => {
	let printed = '';
	child.stdout.on('data', data => { printed += data; });
	child.on('error', reject);
	child.on('close', () => resolve(printed));
});

test('the system whose variables the program gets: inside WSL linux, else this computer\'s', () => {
	assert.equal(processSystemOf('wsl', 'win32'), 'linux');
	assert.equal(processSystemOf('native', 'win32'), 'windows');
	assert.equal(processSystemOf('native', 'darwin'), 'osx');
	assert.equal(processSystemOf('native', 'linux'), 'linux');
});

test('what Breezell gave, checked: that system\'s entry, names a shell takes, a text or null; nothing usable: none', () => {
	const given = {
		linux: { HF_NO_BROWSER: '1', HYPERFRAMES_SKIP_SKILLS: null, EMPTY: '', 'BAD-NAME': 'x', '1X': 'x', NUMBER: 1, NESTED: { a: 1 }, NUL: 'a\0b' },
		windows: { HF_NO_BROWSER: 'W' },
	};
	assert.deepEqual(processEnvOf(given, 'linux'), { HF_NO_BROWSER: '1', HYPERFRAMES_SKIP_SKILLS: null, EMPTY: '' });
	assert.deepEqual(processEnvOf(given, 'windows'), { HF_NO_BROWSER: 'W' });
	for (const value of [undefined, null, 'HF_NO_BROWSER=1', [], { osx: { A: '1' } }, { linux: [] }, { linux: 'A=1' }, { linux: { 'BAD NAME': '1' } }, { linux: {} }]) {
		assert.equal(processEnvOf(value, 'linux'), undefined, JSON.stringify(value));
	}
});

test('set over the environment, a null one unset; on Windows a name replaces the one of any case', () => {
	const base = { Path: 'C:\\bin', hf_no_browser: '0', DROP_ME: 'x', KEEP_ME: 'k' };
	assert.deepEqual(withVariables(base, { HF_NO_BROWSER: '1', drop_me: null }, true), { Path: 'C:\\bin', KEEP_ME: 'k', HF_NO_BROWSER: '1' });
	assert.deepEqual(withVariables(base, { HF_NO_BROWSER: '1', DROP_ME: null }, false), { Path: 'C:\\bin', hf_no_browser: '0', KEEP_ME: 'k', HF_NO_BROWSER: '1' }, 'elsewhere case counts');
	assert.deepEqual(base, { Path: 'C:\\bin', hf_no_browser: '0', DROP_ME: 'x', KEEP_ME: 'k' }, 'the environment given is left as it was');
	assert.equal(wslRunScript('/u/agy', ['-p'], { HF_NO_BROWSER: '1', DROP_ME: null, 'BAD-NAME': null, OTHER: null }),
		"unset DROP_ME OTHER; HF_NO_BROWSER='1' PATH='/u':$PATH exec '/u/agy' '-p'");
	assert.equal(wslRunScript('/u/agy', ['models']), "PATH='/u':$PATH exec '/u/agy' 'models'", 'none: as before');
});

test('a stand-in program started with them: the command it runs sees them, a null one gone, the rest inherited', async t => {
	if (process.platform === 'win32') {
		t.skip('the stand-in runs sh');
		return;
	}
	const dir = mkdtempSync(join(tmpdir(), 'agent-bridge-standin-'));
	try {
		// as an agent's program runs a command of its own (its shell tool, a hook, an MCP server): a child of its own
		const program = join(dir, 'standin-cli.mjs');
		writeFileSync(program, `import { execFileSync } from 'node:child_process';\nprocess.stdout.write(execFileSync('sh', ['-c', ${JSON.stringify(SEEN)}], { encoding: 'utf8' }));\n`);
		const base = { ...process.env, DROP_ME: 'inherited', KEEP_ME: 'kept' };
		delete base.HF_NO_BROWSER;
		const starter = createStarter(base, process.platform);
		const given = { HF_NO_BROWSER: '1', DROP_ME: null };
		assert.equal(await outputOf(starter(process.execPath, [program], { env: given })), '1|unset|kept');
		assert.equal(await outputOf(starter(process.execPath, [program], {})), 'unset|inherited|kept', 'none given: its environment as before');
		// through the target a turn starts it with (on this computer)
		const target = nativeTarget(process.execPath, async () => ({ code: 0, stdout: '', stderr: '' }), starter);
		assert.equal(await outputOf(target.start([program], dir, given)), '1|unset|kept');
		assert.equal(await outputOf(target.start([program], dir)), 'unset|inherited|kept');

		// inside WSL: the script wsl.exe has sh run there, run here by sh with the distribution's own environment
		const wslProgram = join(dir, 'standin-cli');
		writeFileSync(wslProgram, `#!/bin/sh\nsh -c '${SEEN}'\n`);
		chmodSync(wslProgram, 0o755);
		const inDistribution = script => outputOf(spawn('sh', ['-c', script], { env: { PATH: '/usr/bin:/bin', DROP_ME: 'inherited', KEEP_ME: 'kept' } }));
		assert.equal(await inDistribution(wslRunScript(wslProgram, [], given)), '1|unset|kept');
		assert.equal(await inDistribution(wslRunScript(wslProgram, [])), 'unset|inherited|kept');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
