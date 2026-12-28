/*
 * `node:vm` for a browser, for the one script that is run in it: a pattern of the user's on a text. No
 * browser stops a pattern in the middle, so one that may never end is refused before it begins.
 */

/** A repetition of what repeats already: `(a+)*`. */
const ENDLESS = /\([^()]*[*+}][^()]*\)[*+{]/;
export const createContext = (given: object): object => given;
export class Script {
	constructor(_source: string) {}
	runInContext(context: object): void {
		if (ENDLESS.test((context as { re: RegExp }).re.source)) {
			throw new Error('Script execution timed out');
		}
	}
}
