import * as vscode from 'vscode';
import { LANGS, WORDS } from '../core/words';

const langIndex = (): number => {
	const language = (vscode as unknown as { breezell?: { language?: string } }).breezell?.language ?? vscode.env.language;
	const wanted = language.toLowerCase();
	const exact = LANGS.findIndex(lang => lang.toLowerCase() === wanted);
	return exact >= 0
		? exact
		: wanted.startsWith('zh')
			? /tw|hk|mo|hant/.test(wanted)
				? 1
				: 2
			: Math.max(
					0,
					LANGS.findIndex(lang => lang.toLowerCase().split('-')[0] === wanted.split('-')[0]),
				);
};
const textOf = (key: string): string | undefined => {
	const texts = WORDS[key];
	return texts && (texts[langIndex()] || texts[0]);
};
/** A text in the user's language; `{0}` takes the detail. */
export function say(key: string, ...detail: string[]): string {
	if (key === 'lang') {
		return LANGS[langIndex()];
	}
	const text = textOf(key) ?? (key.startsWith('problem.') ? `${say('problem.failed')} (${key.slice(8)})` : '');
	return text.replace(/\{(\d)\}/g, (_match, place) => detail[+place] ?? '');
}
/** The texts a page of this kind needs. */
export const wordsFor = (kind: string): Record<string, string> =>
	Object.fromEntries(
		Object.keys(WORDS)
			.filter(key => key.startsWith('ui.') || key.startsWith(`${kind}.`) || key.startsWith('problem.'))
			.map(key => [key, textOf(key)!]),
	);
