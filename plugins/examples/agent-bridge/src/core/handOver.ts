/*
 * A conversation's program between a turn that ended for a new message and that message's turn, while subagents it
 * started still work in it (Claude Code's background subagents live inside its program: ending the program ends them).
 *
 * A new message is not a Stop (owner 2026-11-30). So the turn ends without closing the program's input, the program
 * waits here, and the conversation's next turn (the new message's, which Breezell starts at once) goes on in it: what
 * the program said meanwhile is told to that turn first, then its message is written.
 *
 * What it must never do: leave a program running that nothing will close, or keep one longer than its work needs. So:
 * - A conversation has one waiting program at most; another put for it closes the one before.
 * - It is kept only while there is work in it: once the agent says none is left (its subagents ended, its model not
 *   answering) and the program has said nothing for HANDED_OVER_IDLE_MS, it is let go as a turn's program is: kept idle
 *   when it is the conversation's kept program (keepAlive.ts), closed otherwise. Its subagents' ends then reach the
 *   conversation only through its record (the next turn resumes the session, which has them).
 * - A program that says more than HANDED_OVER_MAX_SAID messages with no turn to hear them is closed.
 * - One that ends by itself is forgotten; all are closed when the tile is turned off or the plugin goes.
 * - A turn takes it only in its session; another session's turn closes it. One started otherwise than the turn would
 *   start its own (`key`) is closed by that turn, with its subagents, before it starts its own (close).
 * - Let go as the conversation's kept program, it is stamped with its record as a turn's is (`kept.record`), so that
 *   a later turn does not go on in it once something else changed that record.
 */
import type { KeptProcess, KeptProcesses } from './keepAlive';
import type { AgentChild, ChildListener } from './process';

/** How long a waiting program whose work is over may stay unclaimed before it is let go. */
export const HANDED_OVER_IDLE_MS = 60_000;
/** What a waiting program says is kept for the next turn, at most this many messages or characters. */
export const HANDED_OVER_MAX_SAID = 20_000;
export const HANDED_OVER_MAX_CHARS = 32 * 1024 * 1024;

function approxCharsOf(value: unknown, ceiling: number): number {
	let total = 0;
	const walk = (node: unknown, depth: number) => {
		if (total > ceiling || depth > 24) {
			return;
		}
		if (typeof node === 'string') {
			total += node.length + 2;
		} else if (Array.isArray(node)) {
			total += 2;
			for (const item of node) {
				walk(item, depth + 1);
				if (total > ceiling) {
					return;
				}
			}
		} else if (node && typeof node === 'object') {
			total += 2;
			for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
				total += k.length + 3;
				walk(v, depth + 1);
				if (total > ceiling) {
					return;
				}
			}
		} else {
			total += 4;
		}
	};
	walk(value, 0);
	return total;
}

/** A program left by a turn that ended for a new message. */
export interface HandedOver<S> {
	readonly agent: AgentChild;
	/**
	 * It is the conversation's kept program (keepAlive.ts), busy until the turn that takes it ends. `record`: where the
	 * agent keeps its session's record (TurnControls.keepAlive.recordOf), stamped when it is let go idle.
	 */
	readonly kept?: { readonly pool: KeptProcesses; readonly process: KeptProcess; readonly record?: string };
	/** How it was started, its session aside (as KeptProcess.key): a turn that would start one otherwise does not go on in it. */
	readonly key?: string;
	readonly session: string | undefined;
	/** What the agent's next turn needs to go on with its subagents (Claude Code: their tasks and calls). */
	readonly state: S;
	/** Whether work is under way in it, as of this message it said (or as it was left, with none). */
	readonly busy: (message?: Record<string, unknown>) => boolean;
}

/** What the next turn takes: the program, what the turn left it with, and what it said since. */
export interface TakenOver<S> {
	readonly agent: AgentChild;
	readonly kept?: { readonly pool: KeptProcesses; readonly process: KeptProcess; readonly record?: string };
	readonly key?: string;
	readonly session: string | undefined;
	readonly state: S;
	readonly said: readonly Record<string, unknown>[];
}

type Slot = {
	readonly handed: HandedOver<unknown>;
	readonly said: Record<string, unknown>[];
	readonly listener: ChildListener;
	timer?: ReturnType<typeof setTimeout>;
};

export interface HandedOverOptions {
	readonly idleMs?: number;
	readonly maxSaid?: number;
	readonly maxChars?: number;
	/** The waiting programs changed (one left, taken, let go). */
	readonly onChange?: () => void;
	readonly log?: (line: string) => void;
}

export class HandedOverProcesses {
	private readonly waiting = new Map<string, Slot>();

	constructor(private readonly options: HandedOverOptions = {}) { }

	/** How many programs wait for their conversation's next turn. */
	get size(): number {
		return this.waiting.size;
	}

	has(conversation: string): boolean {
		return this.waiting.has(conversation);
	}

	/** A turn of the conversation ended for a new message: its program waits here for the next turn, listened to. */
	put<S>(conversation: string, handed: HandedOver<S>): void {
		const before = this.waiting.get(conversation);
		if (before) {
			void this.retire(conversation, before, 'another was left for it');
		}
		const said: Record<string, unknown>[] = [];
		let saidChars = 0;
		const maxSaid = this.options.maxSaid ?? HANDED_OVER_MAX_SAID;
		const maxChars = this.options.maxChars ?? HANDED_OVER_MAX_CHARS;
		const slot: Slot = {
			handed: handed as HandedOver<unknown>,
			said,
			listener: {
				message: message => {
					saidChars += approxCharsOf(message, maxChars - saidChars + 1);
					if (said.length >= maxSaid || saidChars > maxChars) {
						void this.retire(conversation, slot, 'it said too much with no turn to hear it');
						return;
					}
					said.push(message);
					this.arm(conversation, slot, handed.busy(message));
				},
				close: () => this.forget(conversation, slot),
				error: () => { /* its close follows */ },
			},
		};
		this.waiting.set(conversation, slot);
		handed.agent.listen(slot.listener);
		handed.agent.onExit(() => this.forget(conversation, slot));
		this.arm(conversation, slot, handed.busy());
		this.changed();
	}

	/**
	 * The conversation's next turn takes its waiting program, in `session` (the turn's; none: a new one, which takes it
	 * too, as the program's session is the conversation's). One that ended, or of another session, is let go: none.
	 */
	take<S>(conversation: string, session: string | undefined): TakenOver<S> | undefined {
		const slot = this.waiting.get(conversation);
		if (!slot) {
			return undefined;
		}
		this.waiting.delete(conversation);
		this.clearTimer(slot);
		slot.handed.agent.unlisten(slot.listener);
		this.changed();
		const { agent, kept, key, session: own, state } = slot.handed;
		if (!agent.alive || (session && own && session !== own)) {
			this.log(`${conversation}: not gone on with (${!agent.alive ? 'it ended' : 'another session'})`);
			void this.letGo(conversation, slot);
			return undefined;
		}
		return { agent, ...(kept ? { kept } : {}), ...(key !== undefined ? { key } : {}), session: own, state: state as S, said: [...slot.said] };
	}

	/**
	 * A program taken that its turn cannot go on in (started otherwise than the turn would start one): closed with its
	 * subagents, and no longer the conversation's kept one. Resolves once it is gone, so that the turn starts its own after it.
	 */
	async close(conversation: string, taken: TakenOver<unknown>, why: string): Promise<void> {
		this.log(`${conversation}: closed (${why})`);
		const { agent, kept } = taken;
		if (kept && kept.pool.holds(conversation, kept.process)) {
			await kept.pool.retire(conversation, kept.process, why);
			return;
		}
		if (!agent.exited) {
			await agent.close();
		}
	}

	/** Every waiting program closed (the tile turned off, the plugin going): resolves once all are gone. */
	async closeAll(why: string): Promise<void> {
		await Promise.all([...this.waiting].map(([conversation, slot]) => this.retire(conversation, slot, why, true)));
	}

	private arm(conversation: string, slot: Slot, busy: boolean): void {
		this.clearTimer(slot);
		if (busy) {
			return;
		}
		slot.timer = setTimeout(() => {
			slot.timer = undefined;
			void this.retire(conversation, slot, 'its work ended, and no turn came for it');
		}, this.options.idleMs ?? HANDED_OVER_IDLE_MS);
		slot.timer.unref?.();
	}

	private clearTimer(slot: Slot): void {
		if (slot.timer) {
			clearTimeout(slot.timer);
			slot.timer = undefined;
		}
	}

	/** It ended by itself: nothing to close. */
	private forget(conversation: string, slot: Slot): void {
		this.clearTimer(slot);
		if (this.waiting.get(conversation) === slot) {
			this.waiting.delete(conversation);
			this.log(`${conversation}: its program ended`);
			this.changed();
		}
	}

	private async retire(conversation: string, slot: Slot, why: string, close = false): Promise<void> {
		this.clearTimer(slot);
		if (this.waiting.get(conversation) === slot) {
			this.waiting.delete(conversation);
			this.changed();
		}
		slot.handed.agent.unlisten(slot.listener);
		this.log(`${conversation}: let go (${why})`);
		await this.letGo(conversation, slot, close);
	}

	/** As a turn's program is let go: kept idle when it is the conversation's kept one (unless `close`), closed otherwise. */
	private async letGo(conversation: string, slot: Slot, close = false): Promise<void> {
		const { agent, kept } = slot.handed;
		if (kept && kept.pool.holds(conversation, kept.process)) {
			await (close ? kept.pool.retire(conversation, kept.process, 'its subagents were left waiting') : kept.pool.release(conversation, kept.process, kept.record));
			return;
		}
		if (!agent.exited) {
			await agent.close();
		}
	}

	private changed(): void {
		try {
			this.options.onChange?.();
		} catch {
			// told next time
		}
	}

	private log(line: string): void {
		this.options.log?.(`[Agent Bridge] program left for the next message, of ${line}`);
	}
}
