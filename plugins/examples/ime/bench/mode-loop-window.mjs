#!/usr/bin/env node
// One Breezell window for bench/mode-loop.mjs: the input method plugin's bundle on the fake vscode,
// run as on Windows, where it tells the host where its focus is and follows the system's native /
// English. Its parent drives it over IPC (focus, the toggle) and asks what it did.
//   mode-loop-window.mjs <bundle> <plugin root> <scratch home> <data dir> <focused 0|1>   (BREEZELL_IME_PIPE: the host's socket)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [bundle, root, home, data, focused] = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
// Nothing of the user's: this window's own folders, and no text service installed in Program Files
// (so the plugin neither copies nor starts a host: the bench's host is the one).
process.env.APPDATA = join(home, 'roaming');
process.env.LOCALAPPDATA = join(home, 'local');
process.env.ProgramFiles = join(home, 'programs');
mkdirSync(join(process.env.APPDATA, 'BreezellIME'), { recursive: true });
writeFileSync(join(process.env.APPDATA, 'BreezellIME', 'plugin-set-up'), 'test');
// Windows is where the plugin reports its focus (the text service runs in Breezell's process: here, the bench).
Object.defineProperty(process, 'platform', { value: 'win32' });
const vscode = await import(pathToFileURL(join(here, 'fake-vscode.mjs')).href);
Object.assign(vscode.settings, { dataPath: data, useSystemHost: true, layout: 'pinyin', displayLanguage: 'en' });
vscode.window.state.focused = focused === '1';
vscode.window.activeTextEditor = new vscode.FakeEditor('', 'markdown');
const ext = await import(pathToFileURL(bundle).href);
const state = new Map();
ext.activate({
	extensionPath: root, extensionUri: { fsPath: root }, extension: { packageJSON: { version: '0.0.0-bench' } },
	globalState: { get: k => state.get(k), update: async (k, v) => { state.set(k, v); } },
	globalStorageUri: { fsPath: join(home, 'storage') }, subscriptions: [],
});

/** What the window did, from its log: on / off, how often it followed the system, the sign it showed. */
function report() {
	const logs = vscode.calls.filter(c => c[0] === 'log').map(c => String(c[1]));
	const last = logs.filter(l => l.startsWith('on: ') || l === 'off').at(-1);
	return {
		enabled: last !== undefined && last !== 'off',
		follows: logs.filter(l => l.startsWith('system input method: ')).length,
		signs: vscode.calls.filter(c => c[0] === 'panel' && c[1]?.flash).length,
		connected: logs.some(l => l === 'system input method host: connected'),
		composing: logs.some(l => l.startsWith('composing in the system input method\'s host')),
		log: vscode.calls.filter(c => c[0] === 'log' || c[0] === 'warn' || c[0] === 'error').slice(-12).map(c => `${c[0]} ${c[1]}`),
	};
}

process.on('message', async m => {
	if (m.op === 'focus') {
		vscode.setWindowFocused(m.focused);
	} else if (m.op === 'surface') {
		await vscode.commands.executeCommand('breezellIme.surface', m.internal, m.internal ? 'editor' : 'none');
	} else if (m.op === 'toggle') {
		await vscode.commands.executeCommand('breezellIme.toggle');
	}
	process.send({ id: m.id, ...report() });
});
process.send({ ready: true });
