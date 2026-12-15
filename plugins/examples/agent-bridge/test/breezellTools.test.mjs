// Breezell's tools as the plugin's MCP server serves them to an agent that does not ask itself (Antigravity CLI): which
// are offered, what each is described as, and which are asked about first (Breezell's approval card).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function load(entry) {
	const out = mkdtempSync(join(tmpdir(), 'agent-bridge-tools-'));
	await esbuild.build({ entryPoints: [join(root, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'm.cjs'), logLevel: 'silent' });
	const m = require(join(out, 'm.cjs'));
	rmSync(out, { recursive: true, force: true });
	return m;
}

const tools = await load('src/core/tools.ts');
const schema = { type: 'object', properties: {}, required: [] };

// Myth mode's memory (2026-12-10): Breezell describes myth_memory itself; it was dropped from the list.
test('a tool Breezell describes itself: offered with that description, run without the plugin asking', async () => {
	const asked = [];
	const ran = [];
	const host = tools.createBreezellToolHost({
		breezellTools: [
			{ name: 'myth_memory', inputSchema: schema, description: 'Keep Myth mode\'s notes.' },
			{ name: 'edit_file', inputSchema: schema },
			{ name: 'unknown_and_undescribed', inputSchema: schema },
			{ name: 'mcp:docs/search', mcpServer: 'docs', mcpTool: 'search', inputSchema: schema, description: 'Search the docs.' },
		],
		callBreezellTool: async (name, input) => { ran.push(name); return { text: 'done' }; },
	}, { callIdOf: () => undefined, approve: async call => { asked.push(call.name); return true; } });
	assert.deepEqual(host.offered.map(tool => tool.name), ['myth_memory', 'edit_file']);
	const listed = host.listTools();
	assert.equal(listed.find(tool => tool.name === 'myth_memory').description, 'Keep Myth mode\'s notes.');
	const call = (name, id) => host.answer({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });
	await call('myth_memory', 1);
	await call('edit_file', 2);
	await call('docs__search', 3);
	assert.deepEqual(asked, ['edit_file', 'docs__search'], 'Breezell asks about myth_memory itself; an edit and an MCP server\'s tool are asked here');
	assert.deepEqual(ran, ['myth_memory', 'edit_file', 'mcp:docs/search']);
	assert.equal(tools.describedByBreezell({ name: 'browser', description: 'Commands…' }), false, 'one the plugin describes keeps its own rules');
	assert.equal(tools.unaskedBreezellTool({ name: 'run_terminal_cmd' }), false);
});
