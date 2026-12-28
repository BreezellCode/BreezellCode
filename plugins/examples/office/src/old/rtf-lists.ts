import type { DocxOut, Level } from './docx-out';
import type { ListOverride } from './rtf-state';

/** The lists of the file, and what they are in the new document. */
export class Lists {
	/** The levels of each list, by its number in the file. */
	readonly levels = new Map<number, Level[]>();
	/** What paragraphs name: a list, perhaps with changes of its own. */
	readonly numberings = new Map<number, { id: number; levels: Level[] }>();
	/** The next paragraph of an old list begins at one again. */
	restartsOld = false;
	private readonly listIds = new Map<number, number>();
	private readonly oldIds = new Map<string, number>();
	private lastOld = '';

	constructor(private readonly out: DocxOut) {}
	write(override: ListOverride): void {
		const levels = this.levels.get(override.list);
		if (!levels?.length || override.number < 1 || this.numberings.has(override.number)) {
			return;
		}
		let id = this.listIds.get(override.list);
		if (id === undefined) {
			id = this.out.addList(levels);
			this.listIds.set(override.list, id);
		}
		this.numberings.set(override.number, {
			id: this.out.addNumbering(id, override.levels),
			levels: levels.map((level, index) => override.levels.find(entry => entry.level === index)?.as ?? level),
		});
	}
	/** A list of Word 95 and WordPad: each paragraph says itself how it is numbered. */
	oldList(old: { key: string; level: Level }): number {
		let id = this.oldIds.get(old.key);
		if (!id || (this.restartsOld && this.lastOld !== old.key)) {
			id = this.out.addNumbering(this.out.addList([old.level]));
			this.oldIds.set(old.key, id);
		}
		this.lastOld = old.key;
		this.restartsOld = false;
		return id;
	}
	/** A paragraph that is in no old list came. */
	endOldList(): void {
		this.lastOld = '';
	}
}
