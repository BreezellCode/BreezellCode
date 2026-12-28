import type { Kind } from '../../core/kinds';

/** `node:worker_threads` for a browser: both ends of a thread, as far as the plugin uses them. */

type Listener = (value: never) => void;

// --- the end that starts it ---
let make: (kind: Kind) => globalThis.Worker;
/** Where the threads come from: the app knows the address of each script. */
export const setWorkers = (given: typeof make): void => {
	make = given;
};
export class Worker {
	private readonly thread: globalThis.Worker;
	/** `file`: as on a computer, `<kind>-worker.js`. */
	constructor(file: string) {
		this.thread = make(/([a-z]+)-worker\.js$/.exec(file)![1] as Kind);
	}
	on(event: 'message' | 'error' | 'exit', listener: Listener): void {
		if (event === 'message') {
			this.thread.addEventListener('message', ({ data }) => (listener as (value: unknown) => void)(data));
		} else if (event === 'error') {
			this.thread.addEventListener('error', ({ message }) => (listener as (value: unknown) => void)(new Error(message || 'the thread ended')));
		}
	}
	postMessage(message: unknown): void {
		this.thread.postMessage(message);
	}
	unref(): void {}
	async terminate(): Promise<void> {
		this.thread.terminate();
	}
}

// --- the end that is started ---
const inside = globalThis as unknown as {
	addEventListener(event: 'message', listener: (event: { data: unknown }) => void): void;
	postMessage(message: unknown, transfer: Transferable[]): void;
};
export const parentPort = {
	on: (_event: 'message', listener: (value: never) => void): void =>
		inside.addEventListener('message', ({ data }) => listener(data as never)),
	postMessage: (message: unknown, transfer: Transferable[] = []): void => inside.postMessage(message, transfer),
};
