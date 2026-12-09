// The loopback MCP server's life against turns opening and closing at once: a turn waiting for the server while the
// last path is disposed is given a server that answers, one closed under a waiting turn is started anew, a path
// disposed twice counts once, and the server goes with the last path.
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-core-mcp-'));
await esbuild.build({ entryPoints: [join(root, 'src/core/mcpHttp.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'mcp.cjs'), logLevel: 'silent' });
const mcp = require(join(out, 'mcp.cjs'));
test.after(() => rmSync(out, { recursive: true, force: true }));

const post = (url, token, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const answering = result => async rpc => ({ jsonrpc: '2.0', id: rpc.id, result });
const resultOf = async (endpoint, id) => {
	const response = await post(endpoint.url, endpoint.token, { jsonrpc: '2.0', id, method: 'x' });
	assert.equal(response.status, 200);
	return (await response.json()).result;
};

test('a turn opening while the last path is disposed is given a server that answers, not the port of one closed under it', async () => {
	const server = new mcp.McpHttpServer();
	const first = await server.open(answering('first'));
	const opening = server.open(answering('second'));
	// The last path goes while the second turn waits for the server.
	first.dispose();
	const second = await opening;
	assert.equal(await resultOf(second, 1), 'second');
	second.dispose();
	await assert.rejects(post(second.url, second.token, { jsonrpc: '2.0', id: 2, method: 'x' }), 'the server went with the last path');
});

test('a server closed while a turn waits for it is started anew for that turn; the turns before keep it open until they go', async () => {
	const server = new mcp.McpHttpServer();
	const first = await server.open(answering('first'));
	const opening = server.open(answering('second'));
	server.close();
	const second = await opening;
	assert.equal(await resultOf(second, 1), 'second', 'a server that answers');
	second.dispose();
	assert.equal(await resultOf({ ...first, url: first.url.replace(/:\d+\//, `:${new URL(second.url).port}/`) }, 2), 'first', 'still held by the first turn\'s path');
	first.dispose();
	await assert.rejects(post(second.url, second.token, { jsonrpc: '2.0', id: 3, method: 'x' }), 'closed with the last');
});

test('a path disposed twice counts once: the server stays for the other turn', async () => {
	const server = new mcp.McpHttpServer();
	const a = await server.open(answering('a'));
	const b = await server.open(answering('b'));
	a.dispose();
	a.dispose();
	assert.equal(await resultOf(b, 1), 'b');
	const c = await server.open(answering('c'));
	b.dispose();
	assert.equal(await resultOf(c, 2), 'c', 'the server is still there for the third');
	c.dispose();
	await assert.rejects(post(c.url, c.token, { jsonrpc: '2.0', id: 3, method: 'x' }));
});
