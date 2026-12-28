/** `node:path` for a browser: paths with `/`. */

const plain = (path: string): string => {
	const parts: string[] = [];
	for (const part of path.split('/')) {
		if (part === '..' && parts.length) {
			parts.pop();
		} else if (part && part !== '.') {
			parts.push(part);
		}
	}
	return `${path.startsWith('/') ? '/' : ''}${parts.join('/')}`;
};
export const join = (...parts: string[]): string => plain(parts.filter(Boolean).join('/'));
export const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const dirname = (path: string): string => plain(path.slice(0, Math.max(0, path.lastIndexOf('/')))) || (path.startsWith('/') ? '/' : '.');
export const posix = { join, basename, dirname };
