/*
 * A program of the agent that is started before anybody asks for it: once a conversation has worked the user's screen,
 * the next new one should answer with a hand on the mouse, not with a program that starts (a second or two). It is
 * started the way the last new conversation's was, does nothing until a turn takes it, and is closed when none comes
 * in time, when a turn wants another kind, or when the plugin goes.
 */
import type { AgentChild } from './process';

/** How a new conversation's program was started last: what tells it from others, and how to start one more. */
export interface ReadyRecipe {
	readonly key: string;
	readonly start: () => AgentChild;
}

export interface ReadyProgramOptions {
	/** How long it waits for a turn; 0: none is made ready. */
	readonly idleMs: () => number;
	readonly log?: (line: string) => void;
}

export class ReadyProgram {
	private recipe: ReadyRecipe | undefined;
	private slot: { readonly key: string; readonly agent: AgentChild; timer?: ReturnType<typeof setTimeout> } | undefined;
	private disposed = false;

	constructor(private readonly options: ReadyProgramOptions) { }

	/** Whether one waits now. */
	get waiting(): boolean { return !!this.slot?.agent.alive; }

	/** A new conversation's program starts, or has been taken: the next one would be started like this. */
	like(recipe: ReadyRecipe): void { this.recipe = recipe; }

	/** The one that waits, for a new conversation that wants it so. One of another kind is closed. */
	take(key: string): AgentChild | undefined {
		const slot = this.slot;
		if (!slot) { return undefined; }
		if (slot.key !== key || !slot.agent.alive) {
			this.close('another kind is wanted');
			return undefined;
		}
		this.forget();
		slot.agent.stray = undefined;
		return slot.agent;
	}

	/** Starts one, unless one waits already. Another one that waits longer takes its time from here. */
	prepare(): void {
		const idleMs = this.disposed ? 0 : this.options.idleMs(), { recipe, slot } = this;
		if (idleMs <= 0 || !recipe) { return; }
		if (slot && (slot.key !== recipe.key || !slot.agent.alive)) { this.close('started otherwise'); }
		if (!this.slot) {
			try {
				const next = this.slot = { key: recipe.key, agent: recipe.start() };
				next.agent.onExit(() => { if (this.slot === next) { this.forget(); } });
			} catch (error) {
				this.options.log?.(`[Agent Bridge] no program made ready: ${String((error as Error)?.message ?? error)}`);
				return;
			}
		}
		const now = this.slot;
		if (!now) { return; }
		if (now.timer) { clearTimeout(now.timer); }
		now.timer = setTimeout(() => { if (this.slot === now) { this.close('nobody came for it'); } }, idleMs);
		now.timer.unref?.();
	}

	close(why: string): void {
		const slot = this.slot;
		if (!slot) { return; }
		this.forget();
		this.options.log?.(`[Agent Bridge] the program made ready is closed: ${why}`);
		void slot.agent.close();
	}

	dispose(): void {
		this.disposed = true;
		this.close('the plugin goes');
	}

	private forget(): void {
		if (this.slot?.timer) { clearTimeout(this.slot.timer); }
		this.slot = undefined;
	}
}
