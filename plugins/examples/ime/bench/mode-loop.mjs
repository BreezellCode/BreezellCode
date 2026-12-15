#!/usr/bin/env node
// Native / English with several Breezell windows open, end to end: a real host on a socket in a
// scratch home, fake text services (one in Breezell's process, one in another program), and the
// input method plugin itself in each window (bench/mode-loop-window.mjs, its own process, as on
// Windows). A Shift press must reach every window with one broadcast and settle, whatever order
// the lines cross in; a switch made in a window must still reach the system.
//
// On 12-14 two windows and the host passed the state back and forth about 600 times a second
// until the computer ran out of memory: a window's line saying where its focus is, or its echo of
// a state it had just been told, reached the host after a newer state and was taken for the user
// switching in Breezell, so the host told every window again.
//
//   mode-loop.mjs <scratch dir> <data dir> [--host <host.cjs>] [--plugin <plugin root>] [--windows <n>] [--only <step name regexp>]
//
// --host and --plugin (default: this checkout's dist/system/host.cjs and src/) let an older
// build stand on either side.
import { execFileSync, fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const here = dirname(fileURLToPath(import.meta.url));
const hostScript = resolve(option('--host', join(here, '..', 'dist', 'system', 'host.cjs')));
const pluginRoot = resolve(option('--plugin', join(here, '..')));
const windowCount = Number(option('--windows', '3'));
const only = args.includes('--only') ? new RegExp(option('--only')) : undefined;
const [scratch, data] = args.map(a => resolve(a));
/** More broadcasts than this after one press: the state is going round. */
const LOOP = 20;

// The plugin as Breezell loads it, built from --plugin's sources, beside a "vscode" that is the fake.
const tag = createHash('sha256').update(pluginRoot).digest('hex').slice(0, 8);
const bundle = join(scratch, 'mode-loop', `plugin-${tag}`, 'extension.mjs');
mkdirSync(dirname(bundle), { recursive: true });
execFileSync(join(here, '..', 'node_modules', '.bin', 'esbuild'), [join(pluginRoot, 'src', 'extension.ts'), '--bundle', '--platform=node', '--format=esm', '--external:vscode',
	`--outfile=${bundle}`, '--log-level=warning', '--banner:js=import { createRequire } from "module"; const require = createRequire(import.meta.url);']);
const fake = join(dirname(bundle), 'node_modules', 'vscode');
mkdirSync(fake, { recursive: true });
writeFileSync(join(fake, 'package.json'), JSON.stringify({ name: 'vscode', type: 'module', main: 'index.mjs' }));
writeFileSync(join(fake, 'index.mjs'), `export * from ${JSON.stringify(pathToFileURL(join(here, 'fake-vscode.mjs')).href)};\n`);

const home = join(scratch, 'mode-loop', 'home');
rmSync(home, { recursive: true, force: true });
const conf = join(home, '.config', 'breezell-ime');
mkdirSync(conf, { recursive: true });
writeFileSync(join(conf, 'config.json'), JSON.stringify({ zhLayout: 'pinyin', dataPath: data, pageSize: 5, learning: false }));
// A Unix socket path must be short: it is named relative to the scratch home.
const sock = 'host.sock';
process.chdir(conf);
const host = spawn(process.execPath, [hostScript], { cwd: conf, env: { ...process.env, HOME: home, APPDATA: '', XDG_CONFIG_HOME: '', XDG_DATA_HOME: '', BREEZELL_IME_PIPE: sock }, stdio: 'inherit' });
const windows = [];
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${got}`}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A connection that sends a line and waits for the reply; events are counted. */
function client() {
	return new Promise((resolve, reject) => {
		const s = connect(sock);
		let buf = '';
		const waiting = [];
		const seen = { modes: 0, last: '' };
		s.setEncoding('utf8');
		s.on('data', d => {
			buf += d;
			let nl;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				if (line.startsWith('EV\tmode\t')) { seen.modes++; seen.last = line.slice(8); }
				else if (!line.startsWith('EV\t')) waiting.shift()?.(line);
			}
		});
		s.on('connect', () => resolve({ send: line => new Promise(r => { waiting.push(r); s.write(line + '\n'); }), write: line => s.write(line + '\n'), seen, close: () => s.destroy() }));
		s.on('error', reject);
	});
}

/** A Breezell window in its own process; `ask` sends it something and returns what it has done. */
function openWindow(n, focused) {
	const child = fork(join(here, 'mode-loop-window.mjs'), [bundle, pluginRoot, join(scratch, 'mode-loop', `window-${n}`), data, focused ? '1' : '0'], {
		cwd: conf, env: { ...process.env, BREEZELL_IME_PIPE: sock }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
	});
	let nextId = 1;
	const pending = new Map();
	let ready, gone;
	const isReady = new Promise((r, reject) => { ready = r; gone = reject; });
	child.on('message', m => { if (m.ready) ready(); else pending.get(m.id)?.(m); });
	child.on('exit', code => gone(new Error(`window ${n} exited (${code})`)));
	const w = {
		n, child, isReady,
		ask: (m = { op: 'state' }) => new Promise((r, reject) => {
			const id = nextId++;
			const timer = setTimeout(() => reject(new Error(`window ${n} did not answer ${m.op}`)), 10000);
			pending.set(id, v => { clearTimeout(timer); r(v); });
			child.send({ ...m, id });
		}),
	};
	windows.push(w);
	return w;
}

const systemEnglish = async () => JSON.parse(await probe.send('Q')).english;
let probe;

/** Waits until nothing has been broadcast for `quietMs`, at most `limitMs`: how many were. */
async function broadcastsAfter(observer, before, quietMs = 600, limitMs = 4000) {
	const t0 = Date.now();
	let last = observer.seen.modes, lastChange = Date.now();
	while (Date.now() - t0 < limitMs) {
		await sleep(50);
		if (observer.seen.modes !== last) { last = observer.seen.modes; lastChange = Date.now(); }
		else if (Date.now() - lastChange >= quietMs) break;
		if (last - before > 5000) break;
	}
	return { count: observer.seen.modes - before, settled: Date.now() - lastChange >= quietMs };
}

/** Every window agrees with the system (on = native). */
async function agree() {
	const english = await systemEnglish();
	const states = await Promise.all(windows.map(w => w.ask()));
	return { english, ok: states.every(s => s.enabled === !english), states: states.map(s => s.enabled ? 'on' : 'off').join(' ') };
}

const results = [];
async function press(name, expected, action) {
	const before = observer.seen.modes;
	await action();
	const { count, settled } = await broadcastsAfter(observer, before);
	const looping = count > LOOP || !settled;
	const a = await agree();
	results.push({ name, count, looping, agree: a.ok });
	check(`${name}: ${count} broadcast(s)${looping ? ' (still going round)' : ''}, expected ${expected}`, count === expected && !looping, count);
	check(`${name}: every window agrees with the system (${a.english ? 'English' : 'native'}: ${a.states})`, a.ok, a.states);
	return !looping;
}

let observer;
try {
	for (let i = 0; i < 100; i++) {
		try { (await client()).close(); break; } catch { await sleep(200); }
	}
	const BREEZELL = process.pid, OTHER = 9999;
	// The text service in Breezell's process (the windows' extension hosts are its children) and in another program.
	const tipBreezell = await client();
	await tipBreezell.send(`H\tBreezell.exe\t${0x0404}\t${BREEZELL}\t7`);
	const tipOther = await client();
	await tipOther.send(`H\tWindowsTerminal.exe\t${0x0404}\t${OTHER}\t7`);
	probe = tipOther;
	// Counts what the host tells Breezell: one more window that never answers.
	observer = await client();
	await observer.send(`B\t${BREEZELL}\t0\t0\t0`);

	for (let n = 1; n <= windowCount; n++) {
		openWindow(n, n === 1);
	}
	await Promise.all(windows.map(w => w.isReady));
	// They connect, are told the system's state (native) and turn on, composing in the host.
	for (let i = 0; i < 300; i++) {
		const states = await Promise.all(windows.map(w => w.ask()));
		if (states.every(s => s.enabled && s.composing)) break;
		await sleep(100);
	}
	const start = await agree();
	check(`${windowCount} windows on, following the system (native)`, start.ok && !start.english, start.states);
	if (!start.ok) {
		for (const w of windows) console.log(`window ${w.n}:\n  ${(await w.ask()).log.join('\n  ')}`);
	}
	await broadcastsAfter(observer, observer.seen.modes);
	console.log(`host ${hostScript}\nplugin ${pluginRoot}`);

	// Each a press (or a switch) and the broadcasts it must cause. A state still going round ends the run.
	const steps = [
		// Shift in another program: the system switches; each window follows once.
		['Shift in another program', 1, () => tipOther.send('M')],
		// Shift twice in quick succession there: two states on their way to each window at once.
		['Shift twice quickly in another program', 2, async () => { tipOther.write('M'); tipOther.write('M'); }],
		// Shift while a window's focus moves: its line about the focus, with the state it had, crosses the new state.
		['Shift while a window loses the focus', 1, async () => { tipOther.write('M'); windows[1].child.send({ op: 'focus', focused: false, id: 0 }); }],
		['Shift while a window gets the focus', 1, async () => { windows[1].child.send({ op: 'focus', focused: true, id: 0 }); tipOther.write('M'); }],
		// The user switches in a window (Ctrl+Alt+Space): the system and every other window follow.
		['Switched in a Breezell window (its shortcut)', 1, async () => {
			const was = await systemEnglish();
			await windows[0].ask({ op: 'toggle' });
			return async () => check('  the system switched with it', (await systemEnglish()) !== was);
		}],
		['and switched back', 1, () => windows[0].ask({ op: 'toggle' })],
		// Shift in a Breezell editor: the window there shows the sign; one broadcast.
		['Shift in a Breezell editor', 1, async () => {
			await windows[0].ask({ op: 'surface', internal: true });
			await sleep(200);
			const signs = (await windows[0].ask()).signs;
			await tipBreezell.send('M');
			return async () => check('  that window shows the sign once', (await windows[0].ask()).signs === signs + 1);
		}],
		// A window opens while Shift is pressed: it is told the state; the others are not told again.
		['A window opens as Shift is pressed', 1, async () => { openWindow(windowCount + 1, false); tipOther.write('M'); await windows.at(-1).isReady; await sleep(1500); }],
	];
	for (const [name, expected, action] of steps.filter(([name]) => !only || only.test(name))) {
		let after;
		if (!await press(name, expected, async () => { after = await action(); })) {
			break;
		}
		if (typeof after === 'function') {
			await after();
		}
	}
	const total = results.reduce((s, r) => s + r.count, 0);
	console.log(`broadcasts: ${results.map(r => `${r.name}: ${r.count}${r.looping ? ' (loop)' : ''}`).join('; ')}`);
	console.log(`RESULT ${JSON.stringify({ host: hostScript, plugin: pluginRoot, windows: windowCount, results, total })}`);
} finally {
	for (const w of windows) w.child.kill();
	host.kill();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
