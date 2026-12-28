import { Problem } from './problem';

/** An edit that cannot be done; the reason is for the one who gave it. */
export const refuse = (reason: string): never => {
	throw new Problem('badEdit', reason);
};
