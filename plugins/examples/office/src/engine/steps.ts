import type { Book } from './book';
import { Block, KIND, SLOTS } from './grid';
import { Meta, Named, Sheet, shownAt, Spread, Table } from './sheet';

/** What one edit changed, as it was before it; after an undo, as it was before the undo. */
export interface Step {
	ids: number;
	label: string;
	blocks: Map<Sheet, Map<number, Block | undefined>>;
	metas: Map<Sheet, Meta>;
	list?: Sheet[];
	names?: readonly Named[];
	tables?: readonly Table[];
	titles?: Map<Sheet, string>;
	states?: Map<Sheet, Sheet['state']>;
	spreads?: Map<Sheet, Map<number, Spread | undefined>>;
}
/** Gives a map in `maps` for the sheet, and notes in it what is there before the first change. */
export function noteBefore<T>(maps: Map<Sheet, Map<number, T>>, sheet: Sheet, key: number, before: () => T): void {
	let kept = maps.get(sheet);
	if (!kept) {
		maps.set(sheet, (kept = new Map()));
	}
	if (!kept.has(key)) {
		kept.set(key, before());
	}
}
function swapEntries<T>(kept: Map<number, T | undefined>, current: Map<number, T>): void {
	for (const [key, entry] of kept) {
		kept.set(key, current.get(key));
		if (entry) {
			current.set(key, entry);
		} else {
			current.delete(key);
		}
	}
}
/** Puts back what the step holds, and lets it hold what was there: the same undoes and does again. */
export function swapStep(book: Book, step: Step): void {
	// numbers of sheets are given again after an undo, so the same edits always lead to the same numbers
	[book.ids, step.ids] = [step.ids, book.ids];
	for (const [sheet, kept] of step.blocks) {
		swapEntries(kept, sheet.blocks);
	}
	for (const [sheet, meta] of step.metas) {
		step.metas.set(sheet, sheet.meta);
		sheet.meta = meta;
	}
	step.spreads?.forEach((kept, sheet) => swapEntries(kept, sheet.arrays));
	if (step.list) {
		[book.sheets, step.list] = [step.list, book.sheets];
	}
	if (step.names) {
		[book.names, step.names] = [step.names, book.names];
	}
	if (step.tables) {
		[book.tables, step.tables] = [step.tables, book.tables];
	}
	step.titles?.forEach((title, sheet, titles) => {
		titles.set(sheet, sheet.name);
		sheet.name = title;
	});
	step.states?.forEach((state, sheet, states) => {
		states.set(sheet, sheet.state);
		sheet.state = state;
	});
	book.calculation.forget();
}
const isSameCell = (before: Block | undefined, block: Block, i: number): boolean =>
	before
		? (before.kinds[i] & KIND) === (block.kinds[i] & KIND) &&
			before.values[i] === block.values[i] &&
			before.styles[i] === block.styles[i] &&
			(before.formulas?.[i] ?? 0) === (block.formulas?.[i] ?? 0)
		: !(block.kinds[i] & KIND) && !block.styles[i];
/** The cells whose content or look the step changed, as they show now; undefined when there are more than `max`. */
export function changedCells(step: Step | undefined, max: number): Map<Sheet, [number, number][]> | undefined {
	const result = new Map<Sheet, [number, number][]>();
	let count = 0;
	for (const [sheet, kept] of step?.blocks ?? []) {
		const cells: [number, number][] = [];
		for (const [key, before] of kept) {
			const block = sheet.blocks.get(key);
			if (!block) {
				continue;
			}
			for (let i = 0; i < SLOTS; i++) {
				if (isSameCell(before, block, i)) {
					continue;
				}
				if (++count > max) {
					return undefined;
				}
				const [r, c] = shownAt(sheet, key, i);
				if (r >= 0 && c >= 0) {
					cells.push([r, c]);
				}
			}
		}
		result.set(sheet, cells);
	}
	return result;
}
