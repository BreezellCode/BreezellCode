import { Worker } from 'node:worker_threads';
import { Problem } from '../core/problem';

/** A worker thread with one file in it. Calls are answered in the order they were made. */
export class Link {
	private readonly worker: Worker;
	private readonly waiting = new Map<number, { ok(v: unknown): void; no(e: unknown): void }>();
	private next = 1;
	private over = false;
	constructor(
		file: string,
		private readonly died: () => void,
	) {
		this.worker = new Worker(file, { resourceLimits: { maxOldGenerationSizeMb: 3072 }, stdout: false, stderr: false });
		this.worker.unref();
		this.worker.on('message', (answer: { id: number; v?: unknown; e?: { key: string; detail: string } }) => {
			const caller = this.waiting.get(answer.id);
			if (!caller) {
				return;
			}
			this.waiting.delete(answer.id);
			if (answer.e) {
				caller.no(new Problem(answer.e.key, answer.e.detail));
			} else {
				caller.ok(answer.v);
			}
		});
		const onEnd = (error?: Error) => {
			if (this.over) {
				return;
			}
			this.over = true;
			for (const caller of this.waiting.values()) {
				caller.no(new Problem(error && /memory/i.test(error.message) ? 'tooLarge' : 'failed', error?.message ?? 'stopped'));
			}
			this.waiting.clear();
			this.died();
		};
		this.worker.on('error', onEnd);
		this.worker.on('exit', () => onEnd());
	}
	call<T>(method: string, ...args: unknown[]): Promise<T> {
		if (this.over) {
			return Promise.reject(new Problem('failed', 'stopped'));
		}
		const id = this.next++;
		return new Promise<T>((ok, no) => {
			this.waiting.set(id, { ok: ok as (v: unknown) => void, no });
			this.worker.postMessage({ id, m: method, a: args });
		});
	}
	get busy(): boolean {
		return this.waiting.size > 0;
	}
	stop(): void {
		this.over = true;
		for (const caller of this.waiting.values()) {
			caller.no(new Problem('failed', 'closed'));
		}
		this.waiting.clear();
		void this.worker.terminate();
	}
}
