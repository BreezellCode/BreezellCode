/** `node:fs` and `node:os` for a browser: there is no disk and nobody's name, which both have an answer to. */

const none = (): never => {
	throw Object.assign(new Error('There is no disk here'), { code: 'ENOENT' });
};
export { none as readdirSync, none as openSync, none as readSync, none as closeSync, none as readFileSync };
export const homedir = (): string => '/';
export const userInfo = (): { username: string } => ({ username: '' });
