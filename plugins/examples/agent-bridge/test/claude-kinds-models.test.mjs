// Two small things of Claude Code's: its Monitor tool runs commands, so it is asked about as a command (Breezell's
// auto-approve setting for commands decides it); and its model picker's "Default" that does not say which model it
// stands for keeps its own name, never another model's.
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
const out = mkdtempSync(join(tmpdir(), 'agent-bridge-kinds-models-'));
await esbuild.build({ entryPoints: [join(root, 'src/agents/claudeCode/index.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: join(out, 'claude.cjs'), logLevel: 'silent' });
const claude = require(join(out, 'claude.cjs'));
rmSync(out, { recursive: true, force: true });

test('Monitor runs commands: asked about as a command, as Bash is', () => {
	assert.equal(claude.toolKind('Monitor'), 'command');
	assert.equal(claude.toolKind('Bash'), 'command');
	assert.equal(claude.toolKind('Read'), 'other');
	assert.equal(claude.toolKind('Edit'), 'edit');
});

test('"Default" without the model it stands for keeps its own name; with one, it is named after that model', () => {
	const unsaid = claude.modelsOfInitialize([
		{ value: 'default', displayName: 'Default' },
		{ value: 'opus', displayName: 'Opus' },
		{ value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-sonnet-5-5' },
	]);
	assert.deepEqual(unsaid.map(m => m.title), ['Default', 'Opus', 'Sonnet'], 'not "Default (Opus)": neither says which model it is');
	assert.equal(unsaid[0].resolved, undefined);
	const said = claude.modelsOfInitialize([
		{ value: 'default', displayName: 'Default', resolvedModel: 'claude-opus-5-5' },
		{ value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
		{ value: 'haiku', displayName: 'Haiku' },
	]);
	assert.deepEqual(said.map(m => m.title), ['Default (Opus 5.5)', 'Opus 5.5', 'Haiku']);
	assert.equal(said[0].resolved, 'claude-opus-5-5');
});
