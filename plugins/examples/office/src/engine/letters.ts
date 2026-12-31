import type { Look, RunLook } from './styles';

/** The looks inside a cell's text as pages and prints want them: how many letters have each; without one they look as the cell does. */
export type ShownRuns = readonly { readonly length: number; readonly look?: RunLook }[];
/** How small raised and lowered letters are beside the others. */
export const RAISED_SIZE = 0.66;
/** Each piece of the text with the whole of its look. */
export function lettersOf(text: string, runs: ShownRuns, look: Look): { text: string; look: Look & RunLook }[] {
	let at = 0;
	return runs.map((run, i) => ({
		text: text.slice(at, i === runs.length - 1 ? undefined : (at += run.length)),
		look: { ...look, ...run.look },
	}));
}
