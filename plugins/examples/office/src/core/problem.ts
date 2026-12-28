/** A problem the user is told about in their own language: `key` names the text (view/words.ts, host/words.ts). */
export class Problem extends Error {
	constructor(
		readonly key: string,
		readonly detail = '',
	) {
		super(detail ? `${key}: ${detail}` : key);
		this.name = 'Problem';
	}
}
