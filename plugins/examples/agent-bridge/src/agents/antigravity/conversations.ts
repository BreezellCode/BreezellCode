/*
 * Deleting a conversation of agy's, with the conversations of its subagents. Its files are deleted, as agy keeps them
 * in its own folder (program.ts agyConfigDir): its record (`conversations/<id>.db`, with its `-wal` and `-shm`), its
 * folder of notes and transcripts (`brain/<id>/`), its lock (`presence/<id>.lock`). The lines of its history list and
 * search (`conversation_summaries.db`) are not written here (from Windows, agy's databases in WSL cannot be written
 * safely: their locks do not cross over): an agy that has `conversations clean` (program.ts forgetAgyConversation,
 * 1.5.19 and newer) forgets them itself, asked by the bridge.
 *
 * Its subagents' conversations are found from its transcript: each id it names whose own transcript begins with the
 * message agy gave the subagent its task in (a SYSTEM_MESSAGE agy says the lead sent: isSubagentStart). A link (a
 * symlink or a junction) inside a folder is never followed nor deleted: that folder stays.
 */
import * as fs from 'node:fs';
import { firstLineOf, removeTree } from '../../core/files';
import { isAgentId, joinFor } from '../../core/paths';
import { agyTranscriptPath } from './transcript';

const IDS_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** A transcript longer than this is not searched for its subagents. */
const TRANSCRIPT_MAX_BYTES = 64 * 1024 * 1024;
const SCAN_CHUNK_BYTES = 512 * 1024;
const UUID_OVERLAP_BYTES = 35;
/** How far down subagents of subagents are looked for, and how many conversations one delete takes at most. */
const DEPTH_MAX = 4;
const CONVERSATIONS_MAX = 500;

/**
 * Whether a transcript's first line is the message agy started a subagent of `lead` with: a SYSTEM_MESSAGE at step 0
 * that agy says `lead` sent (`[Message] … sender=<lead> …`, as agy 1.5.x writes it). A message sent by another
 * conversation that only names `lead` in its words is not one. A first line in no form of agy's known here (no sender)
 * is taken by the lead's id in it, as before.
 */
export function isSubagentStart(first: string, lead: string): boolean {
	let step: { type?: unknown; step_index?: unknown; content?: unknown } | undefined;
	try {
		step = JSON.parse(first) as typeof step;
	} catch {
		return false;
	}
	if (step?.type !== 'SYSTEM_MESSAGE' || step.step_index !== 0) {
		return false;
	}
	const content = typeof step.content === 'string' ? step.content : '';
	const sender = /\[Message\][^\n]*?\bsender=([0-9A-Za-z_-]+)/.exec(content)?.[1];
	return sender !== undefined ? sender === lead : first.includes(lead);
}

/** The conversations of a conversation's subagents, as its transcript names them and theirs confirm. */
export async function agySubagentsOf(configDir: string, lead: string): Promise<string[]> {
	const file = agyTranscriptPath(configDir, lead);
	if (!file) {
		return [];
	}
	const size = await fs.promises.stat(file).then(stat => stat.size, () => 0);
	if (!size || size > TRANSCRIPT_MAX_BYTES) {
		return [];
	}
	const named = new Set<string>();
	let handle: fs.promises.FileHandle | undefined;
	try {
		handle = await fs.promises.open(file, 'r');
		const chunk = Buffer.allocUnsafe(Math.min(SCAN_CHUNK_BYTES, size));
		let offset = 0;
		let tail = '';
		while (offset < size) {
			const want = Math.min(chunk.length, size - offset);
			const { bytesRead } = await handle.read(chunk, 0, want, offset);
			if (!bytesRead) {
				break;
			}
			offset += bytesRead;
			// UUIDs are pure ASCII and UTF-8 continuation bytes are >= 0x80, so latin1 chunking with a 35-byte overlap finds every UUID cleanly.
			const windowText = tail + chunk.toString('latin1', 0, bytesRead);
			for (const match of windowText.match(IDS_IN_TEXT) ?? []) {
				named.add(match);
			}
			tail = windowText.length > UUID_OVERLAP_BYTES ? windowText.slice(-UUID_OVERLAP_BYTES) : windowText;
		}
	} catch {
		return [];
	} finally {
		await handle?.close().catch(() => undefined);
	}
	named.delete(lead);
	const out: string[] = [];
	for (const id of named) {
		const transcript = agyTranscriptPath(configDir, id);
		const first = transcript ? await firstLineOf(transcript) : undefined;
		if (first && isSubagentStart(first, lead)) {
			out.push(id);
		}
	}
	return out;
}

/** Deletes one conversation's files; nothing for an id agy would not give. */
export async function deleteAgyConversation(configDir: string, id: string): Promise<void> {
	if (!isAgentId(id)) {
		return;
	}
	const join = joinFor(configDir);
	const record = join(configDir, 'conversations', `${id}.db`);
	for (const file of [record, `${record}-wal`, `${record}-shm`, join(configDir, 'presence', `${id}.lock`)]) {
		await fs.promises.unlink(file).catch(error => {
			if (error?.code !== 'ENOENT') {
				throw error;
			}
		});
	}
	// A link inside stays (never followed), and so does the folder holding it.
	await removeTree(join(configDir, 'brain', id), join, 'keep');
}

/** Deletes conversations with their subagents' (and theirs, a few levels down); says which it deleted. */
export async function deleteAgyConversations(configDir: string, leads: readonly string[]): Promise<string[]> {
	const found = new Set<string>();
	let level = leads.filter(isAgentId);
	for (let depth = 0; level.length && depth <= DEPTH_MAX && found.size < CONVERSATIONS_MAX; depth++) {
		const next: string[] = [];
		for (const id of level) {
			if (found.has(id) || found.size >= CONVERSATIONS_MAX) {
				continue;
			}
			found.add(id);
			// Found before it goes: its transcript names them.
			next.push(...await agySubagentsOf(configDir, id).catch(() => []));
		}
		level = next;
	}
	for (const id of found) {
		await deleteAgyConversation(configDir, id);
	}
	return [...found];
}
