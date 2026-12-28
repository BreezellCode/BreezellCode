import { parentPort } from 'node:worker_threads';
import { Cfb, isCfb } from '../core/cfb';
import { isLocked, encryptPackage, decryptPackage } from '../core/lock';
import { Problem } from '../core/problem';

/** What a worker does with the one file it holds. Everything that goes in or out is plain data. */
export interface Doc {
	/** What the page needs to start. */ overview(): unknown;
	/** Does an edit; it is one step of undo. */ run(
		op: unknown,
		byAgent: boolean,
		/** Done again by a new worker. */ isAgain?: boolean,
	): Outcome | Promise<Outcome>;
	undo(): Outcome;
	redo(): Outcome;
	/** The file's bytes with all edits; `name` is the name it is saved under. */ save(
		name: string,
		options?: unknown,
	): Uint8Array | Promise<Uint8Array>;
	/** Questions of the page. */ ask(question: string, args: unknown): unknown;
	/** What the agent reads. */ read(args: unknown): string | Promise<string>;
	/** Marks what is different from the same file as it was before. */ since?(old: Doc): void | Promise<void>;
}
/** Under a name of the same kind a file stays what it is, even where its inside says something else than its name. */
export const sameKind = (first: string, second: string): boolean =>
	/[^.]*$/.exec(first)![0].toLowerCase() === /[^.]*$/.exec(second)![0].toLowerCase();
export interface Outcome {
	/** Where to look. */ at?: unknown;
	/** There was nothing to do again. */ none?: boolean;
	/** Told to the agent about its edit. */ said?: string;
}

/** The file itself, taken out of its password. */
function unlocked(bytes: Uint8Array, password?: string): Buffer {
	const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const container = isCfb(buffer) ? new Cfb(buffer) : undefined;
	if (!container || !isLocked(container)) {
		return buffer;
	}
	if (password === undefined) {
		throw new Problem('needsPassword');
	}
	return decryptPackage(container, password);
}
/** Only a package of Office can be locked; a text file has no place for a password. */
const locked = (bytes: Uint8Array, password: unknown): Uint8Array =>
	typeof password === 'string' && bytes[0] === 0x50 && bytes[1] === 0x4b ? new Uint8Array(encryptPackage(bytes, password)) : bytes;

/** `make` gives the bytes of a new, empty file. */
export function serve(
	open: (bytes: Buffer, name: string, /** Known when the file was open before. */ password?: string) => Doc | Promise<Doc>,
	make?: (name: string) => Uint8Array | Promise<Uint8Array>,
): void {
	let doc: Doc | undefined;
	let queue: Promise<unknown> = Promise.resolve();
	const answer = async (question: string, args: unknown[]): Promise<unknown> => {
		if (question === 'open') {
			doc = await open(
				unlocked(args[0] as Uint8Array, args[2] as string | undefined),
				args[1] as string,
				args[2] as string | undefined,
			);
			return undefined;
		}
		if (question === 'reload') {
			const next = await open(
				unlocked(args[0] as Uint8Array, args[2] as string | undefined),
				args[1] as string,
				args[2] as string | undefined,
			);
			if (doc) {
				await next.since?.(doc);
			}
			doc = next;
			return undefined;
		}
		if (question === 'fresh' && make) {
			return make(args[0] as string);
		}
		if (!doc) {
			throw new Error('nothing is open');
		}
		switch (question) {
			case 'overview':
				return doc.overview();
			case 'run':
				return doc.run(args[0], !!args[1], !!args[2]);
			case 'undo':
				return doc.undo();
			case 'redo':
				return doc.redo();
			case 'save':
				return locked(await doc.save(args[0] as string, args[1]), args[2]);
			case 'read':
				return doc.read(args[0]);
			default:
				return doc.ask(question, args[0]);
		}
	};
	parentPort!.on('message', (message: { id: number; m: string; a: unknown[] }) => {
		queue = queue.then(async () => {
			try {
				const value = await answer(message.m, message.a);
				parentPort!.postMessage(
					{ id: message.id, v: value },
					value instanceof Uint8Array && value.byteLength === value.buffer.byteLength ? [value.buffer as ArrayBuffer] : [],
				);
			} catch (error) {
				parentPort!.postMessage({
					id: message.id,
					e:
						error instanceof Problem
							? { key: error.key, detail: error.detail }
							: { key: 'failed', detail: error instanceof Error ? error.message : String(error) },
				});
			}
		});
	});
}
