import { escapeAttr } from '../core/escape';
import type { Flow } from './docx-flow';
import type { DocxOut } from './docx-out';

/** The bookmarks of an OpenDocument text. Word allows them fewer signs, and each only once. */
export class Bookmarks {
	private readonly wordNames = new Map<string, string>();
	private readonly open = new Map<string, number>();
	private readonly begun = new Set<string>();

	constructor(private readonly out: DocxOut) {}
	/** A name that Word takes for a bookmark. */
	wordName(name: string): string {
		let wordName = this.wordNames.get(name);
		if (!wordName) {
			wordName = name.replace(/[^\p{L}\p{N}_]+/gu, '_').slice(0, 30);
			if (!/^[\p{L}_]/u.test(wordName)) {
				wordName = `_${wordName}`;
			}
			if (wordName !== name) {
				wordName += `_${this.wordNames.size}`;
			}
			this.wordNames.set(name, wordName);
		}
		return wordName;
	}
	write(flow: Flow, name: string, part: 'start' | 'end' | 'both'): void {
		const id = part === 'end' ? this.open.get(name) : this.begun.has(name) ? undefined : this.out.nextId();
		if (id === undefined) {
			return;
		}
		if (part !== 'end') {
			this.begun.add(name);
			flow.mark(`<w:bookmarkStart w:id="${id}" w:name="${escapeAttr(this.wordName(name))}"/>`);
		}
		if (part === 'start') {
			this.open.set(name, id);
		} else {
			this.open.delete(name);
			flow.mark(`<w:bookmarkEnd w:id="${id}"/>`);
		}
	}
	/** The ends of those that the text does not end. */
	endAll(): string {
		return [...this.open.values()].map(id => `<w:bookmarkEnd w:id="${id}"/>`).join('');
	}
}
