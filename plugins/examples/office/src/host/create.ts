import * as path from 'node:path';
import type { Kind } from '../core/kinds';
import { Link } from './link';

/** The bytes of a new, empty file of the kind its name says; the worker of that kind makes them. */
export async function fresh(root: string, kind: Kind, name: string): Promise<Uint8Array> {
	const link = new Link(path.join(root, 'dist', `${kind}-worker.js`), () => {});
	try {
		return await link.call<Uint8Array>('fresh', name);
	} finally {
		link.stop();
	}
}
