// A .cmd launcher (npm's, on Windows) run through cmd.exe: each argument quoted for the program's command line and
// escaped for both of cmd.exe's readings (the line, then the launcher's %*), so it reaches the program as it was,
// spaces, quotes and cmd.exe's special characters included; a word with none of them goes as it is, and a program
// that is not a batch file is run as itself with its arguments as they are.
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-core-cli-'));
await esbuild.build({ entryPoints: [join(root, 'src/core/cli.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'cli.cjs'), logLevel: 'silent' });
const cli = require(join(out, 'cli.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

const windowsOnly = process.platform !== 'win32' && 'cmd.exe runs on Windows only';

/** What reaches a program, as hard as cmd.exe can make it. */
const HARD = [
	'plain', 'with space', 'a"b', '"quoted"', 'a&b', 'a|b', '<in>', 'out>', '^caret', '100%', '%PATH%', '%~dp0', 'bang!',
	'trailing\\', 'back\\"slash', 'two\\\\"', '', ' ', '(paren)', 'semi;colon,comma=eq', '數一數', '--flag=value with spaces',
	'{"json":"value","n":[1,2]}', 'a && echo injected', '"&calc&"', '`tick`', '*?[x]',
];

test('the line given to cmd.exe: plain words as they are, the rest quoted and escaped for both readings', () => {
	assert.deepEqual(cli.batchArgs('C:\\npm\\claude.cmd', ['auth', 'status', '--json', 'C:\\a\\b', '--model', 'opus-4.5']), ['/d', '/s', '/c', '""C:\\npm\\claude.cmd" auth status --json C:\\a\\b --model opus-4.5"']);
	assert.deepEqual(cli.batchArgs('C:\\npm\\claude.cmd', ['a b', 'x&y', 'say "hi"', 'end\\']), ['/d', '/s', '/c', String.raw`""C:\npm\claude.cmd" ^^^"a^^^ b^^^" ^^^"x^^^&y^^^" ^^^"say^^^ \^^^"hi\^^^"^^^" ^^^"end\\^^^""`]);
	assert.deepEqual(cli.batchArgs('C:\\npm\\claude.cmd', ['']), ['/d', '/s', '/c', '""C:\\npm\\claude.cmd" ^^^"^^^""'], 'an empty argument stays one');
});

test('a program that is not a batch file is run as itself, its arguments as they are', async () => {
	const childProcess = require('node:child_process');
	const original = childProcess.execFile;
	const calls = [];
	childProcess.execFile = (file, args, options, done) => { calls.push({ file, args, verbatim: options.windowsVerbatimArguments, shell: options.shell }); done(null, Buffer.from(''), Buffer.from('')); };
	try {
		await cli.createRunner('C:\\Users\\u', { Path: 'C:\\Windows' }, 'win32')('C:\\Users\\u\\.local\\bin\\claude.exe', ['a b', 'x&y', '"q"']);
	} finally {
		childProcess.execFile = original;
	}
	assert.deepEqual(calls, [{ file: 'C:\\Users\\u\\.local\\bin\\claude.exe', args: ['a b', 'x&y', '"q"'], verbatim: false, shell: undefined }]);
});

/** A folder (a space in its name) with echo.js, which writes its arguments as JSON, and launcher.cmd running it as npm's launchers do (%*). */
function launcher() {
	const dir = mkdtempSync(join(tmpdir(), 'agent bridge cli '));
	writeFileSync(join(dir, 'echo.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
	writeFileSync(join(dir, 'launcher.cmd'), `@ECHO off\r\n"${process.execPath}" "%~dp0echo.js" %*\r\n`);
	return { dir, file: join(dir, 'launcher.cmd') };
}

test('run through a .cmd launcher, each argument reaches the program as it was', { skip: windowsOnly }, async () => {
	const { dir, file } = launcher();
	try {
		const result = await cli.createRunner(dir)(file, HARD);
		assert.equal(result.code, 0, result.stderr);
		assert.deepEqual(JSON.parse(result.stdout), HARD);
		// One at a time too: what an argument does cannot hide behind another's.
		for (const arg of HARD) {
			const one = await cli.createRunner(dir)(file, [arg, 'after']);
			assert.deepEqual(JSON.parse(one.stdout), [arg, 'after'], JSON.stringify(arg));
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('started through a .cmd launcher (a turn\'s program), each argument reaches the program as it was', { skip: windowsOnly }, async () => {
	const { dir, file } = launcher();
	try {
		const child = cli.createStarter()(file, HARD, { cwd: dir });
		let text = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', data => { text += data; });
		child.stdin.end();
		const code = await new Promise(resolve => child.on('close', resolve));
		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(text), HARD);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
