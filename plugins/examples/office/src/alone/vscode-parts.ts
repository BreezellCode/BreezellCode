import * as path from 'node:path';

/** What of `vscode` is the same wherever a page has no editor around it: events and addresses. */

export interface Disposable {
	dispose(): void;
}
export class EventEmitter<T> {
	private readonly all = new Set<(e: T) => unknown>();
	readonly event = (listener: (e: T) => unknown): Disposable => {
		this.all.add(listener);
		return {
			dispose: () => {
				this.all.delete(listener);
			},
		};
	};
	fire(event: T): void {
		for (const listener of [...this.all]) {
			listener(event);
		}
	}
	dispose(): void {
		this.all.clear();
	}
}

export class Uri {
	private constructor(
		readonly scheme: string,
		readonly authority: string,
		readonly path: string,
	) {}
	static file(file: string): Uri {
		let rest = process.platform === 'win32' ? file.replace(/\\/g, '/') : file;
		let host = '';
		if (process.platform === 'win32' && rest.startsWith('//')) {
			const slash = rest.indexOf('/', 2);
			host = rest.slice(2, slash < 0 ? undefined : slash);
			rest = slash < 0 ? '/' : rest.slice(slash);
		}
		return new Uri('file', host, rest.startsWith('/') ? rest : `/${rest}`);
	}
	static from(parts: { scheme: string; path: string }): Uri {
		return new Uri(parts.scheme, '', parts.path);
	}
	static joinPath(base: Uri, ...parts: string[]): Uri {
		return base.with({ path: path.posix.join(base.path, ...parts) });
	}
	with(change: { path: string }): Uri {
		return new Uri(this.scheme, this.authority, change.path);
	}
	get fsPath(): string {
		if (process.platform !== 'win32') {
			return this.path;
		}
		const plain = /^\/[a-z]:/i.test(this.path) ? this.path.slice(1) : this.path;
		return (this.authority ? `//${this.authority}${plain}` : plain).replace(/\//g, '\\');
	}
	toString(): string {
		return `${this.scheme}://${this.authority}${this.path.split('/').map(encodeURIComponent).join('/')}`;
	}
}
export const FileType = { Unknown: 0, File: 1, Directory: 2 } as const;
export class RelativePattern {
	constructor(
		readonly base: Uri,
		readonly pattern: string,
	) {}
}
