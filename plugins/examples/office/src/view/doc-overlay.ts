import type { Node } from 'prosemirror-model';
import { Plugin, PluginKey, Transaction } from 'prosemirror-state';
import { AttrStep, ReplaceStep } from 'prosemirror-transform';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { Looks } from '../word/looks';
import { labels, lightSet } from './near';

/*
 * What is drawn over the text without being in it: the numbers of lists and notes, the paragraphs that were changed
 * from elsewhere, and what a search has found.
 */

export interface Range {
	from: number;
	to: number;
}

const LABELS_KEY = new PluginKey<DecorationSet>('labels');
/** Counts lists and notes anew with this change, whatever it is. */
export const recountLabels = (tr: Transaction): Transaction => tr.setMeta(LABELS_KEY, true);
/** `notes` is where the numbers of the notes go. */
export function labelPlugin(page: { looks: Looks }, notes: Map<string, string>): Plugin<DecorationSet> {
	return new Plugin<DecorationSet>({
		key: LABELS_KEY,
		state: {
			init: (_, state) => labels(state.doc, page.looks, notes),
			apply: (tr, decorations) =>
				tr.getMeta(LABELS_KEY)
					? labels(tr.doc, page.looks, notes)
					: !tr.docChanged
						? decorations
						: staysInLines(tr)
							? decorations === DecorationSet.empty
								? decorations
								: lightSet(decorations.map(tr.mapping, tr.doc))
							: labels(tr.doc, page.looks, notes),
		},
		props: { decorations: state => LABELS_KEY.getState(state) },
	});
}
/** Whether a change stays within lines of text, so no list has to be counted again. */
function staysInLines(tr: Transaction): boolean {
	const holdsBit = (node: Node) => {
		let hasBit = false;
		node.forEach(child => {
			hasBit = hasBit || child.type.name === 'bit';
		});
		return hasBit;
	};
	return tr.steps.every((step, index) => {
		if (step instanceof AttrStep) {
			return step.attr !== 'ppr';
		}
		if (!(step instanceof ReplaceStep)) {
			return !/Around/.test(step.constructor.name) && step.getMap() !== undefined && 'mark' in step;
		}
		if (step.slice.openStart || step.slice.openEnd || step.slice.content.firstChild?.isBlock) {
			return false;
		}
		const $from = tr.docs[index].resolve(step.from);
		const $to = tr.docs[index].resolve(step.to);
		return (
			$from.sameParent($to) &&
			$from.parent.isTextblock &&
			!holdsBit($from.parent) &&
			step.slice.content.content.every(node => node.type.name !== 'bit')
		);
	});
}

interface SpotChange {
	/** Paragraphs that were changed from elsewhere. */ marks?: Range[];
	/** What a search has found. */ hits?: Range[];
	/** The number of the hit that is shown. */ now?: number;
}
interface Spots extends Required<SpotChange> {
	set: DecorationSet;
}
const SPOTS_KEY = new PluginKey<Spots>('spots');
export const setSpots = (tr: Transaction, change: SpotChange): Transaction => tr.setMeta(SPOTS_KEY, change);
export const setsSpots = (tr: Transaction): boolean => !!tr.getMeta(SPOTS_KEY);
export function spotPlugin(): Plugin<Spots> {
	return new Plugin<Spots>({
		key: SPOTS_KEY,
		state: {
			init: () => ({ set: DecorationSet.empty, marks: [], hits: [], now: -1 }),
			apply: (tr, before) => {
				const change = tr.getMeta(SPOTS_KEY) as SpotChange | undefined;
				if (!change) {
					return tr.docChanged && before.set !== DecorationSet.empty
						? { ...before, set: before.set.map(tr.mapping, tr.doc) }
						: before;
				}
				const next = {
					marks:
						change.marks ??
						before.set
							.find(undefined, undefined, spec => spec.changed)
							.map(decoration => ({ from: decoration.from, to: decoration.to })),
					hits: change.hits ?? before.hits,
					now: change.now ?? before.now,
				};
				return {
					...next,
					set: DecorationSet.create(tr.doc, [
						...next.marks
							.filter(mark => tr.doc.nodeAt(mark.from)?.type.name === 'para')
							.map(mark =>
								Decoration.node(
									mark.from,
									mark.from + tr.doc.nodeAt(mark.from)!.nodeSize,
									{ class: 'changed' },
									{ changed: true },
								),
							),
						...next.hits.map((hit, index) =>
							Decoration.inline(hit.from, hit.to, { class: `hit${index === next.now ? ' now' : ''}` }),
						),
					]),
				};
			},
		},
		props: { decorations: state => SPOTS_KEY.getState(state)?.set },
	});
}
