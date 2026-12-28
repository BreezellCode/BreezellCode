import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import type { Facts } from '../word/docx';
import type { Looks } from '../word/looks';
import { tabWidths } from './near';

/** Holds decorations that are worked out from the drawn page and handed over whole. */
export const decorationPlugin = (key: PluginKey<DecorationSet>): Plugin<DecorationSet> =>
	new Plugin<DecorationSet>({
		key,
		state: {
			init: () => DecorationSet.empty,
			apply: (tr, decorations) =>
				(tr.getMeta(key) as DecorationSet | undefined) ??
				(tr.docChanged && decorations !== DecorationSet.empty ? decorations.map(tr.mapping, tr.doc) : decorations),
		},
		props: { decorations: state => key.getState(state) },
	});
/** The widths of the tabs. */
export const TABS_KEY = new PluginKey<DecorationSet>('tabs');

interface Settings {
	looks: Looks;
	facts: Facts;
	zoom: number;
}
/** Sets the tabs of the paragraphs at these places. A wider tab can move what comes after it into another line, so it takes up to three rounds. */
export function setTabs(view: EditorView, places: number[], settings: Settings): void {
	for (let round = 0; places.length && round < 3; round++) {
		const decorations = TABS_KEY.getState(view.state)!;
		const removed: Decoration[] = [];
		const added: Decoration[] = [];
		for (const pos of places) {
			const change = tabsAt(view, pos, decorations, settings);
			if (change) {
				removed.push(...change.removed);
				added.push(...change.added);
			}
		}
		if (!added.length && !removed.length) {
			return;
		}
		view.dispatch(view.state.tr.setMeta(TABS_KEY, decorations.remove(removed).add(view.state.doc, added)).setMeta('look', true));
	}
}
/** What is to change so that the tabs of a paragraph are as wide as they should be; undefined when they are. */
function tabsAt(
	view: EditorView,
	pos: number,
	decorations: DecorationSet,
	{ looks, facts, zoom }: Settings,
): { removed: Decoration[]; added: Decoration[] } | undefined {
	const para = view.state.doc.nodeAt(pos);
	const element = view.nodeDOM(pos) as HTMLElement | null;
	if (!para || !element) {
		return undefined;
	}
	const tabPlaces: number[] = [];
	para.forEach((child, offset) => {
		if (child.isText) {
			for (let index = child.text!.indexOf('\t'); index >= 0; index = child.text!.indexOf('\t', index + 1)) {
				tabPlaces.push(pos + 1 + offset + index);
			}
		}
	});
	const rangeOf = (from: number, to: number) => {
		const range = document.createRange();
		const start = view.domAtPos(from, 1);
		const end = view.domAtPos(to, -1);
		range.setStart(start.node, start.offset);
		range.setEnd(end.node, end.offset);
		return range;
	};
	// a range that begins inside of the tab's own box would only see the sign in it
	const boxOf = (range: Range) => {
		const node = range.startContainer;
		return (
			node instanceof Text && range.startOffset < node.length ? (node.parentElement!.closest('.tab') ?? range) : range
		).getBoundingClientRect();
	};
	const paraEnd = pos + para.nodeSize - 1;
	const widths = tabWidths(
		element,
		tabPlaces.map((place, index) => ({
			rect: boxOf(rangeOf(place, place + 1)),
			after: () => [...rangeOf(place + 1, tabPlaces[index + 1] ?? paraEnd).getClientRects()],
		})),
		looks.para(para.attrs.ppr as string),
		facts.tab,
		zoom,
	);
	const previous = decorations.find(pos, pos + para.nodeSize);
	if (
		previous.length === widths.length &&
		previous.every(
			(decoration, index) =>
				decoration.from === tabPlaces[index] && Math.abs((decoration.spec as { w: number }).w - widths[index].width) < 0.3,
		)
	) {
		return undefined;
	}
	const added = widths.map((tab, index) =>
		Decoration.inline(
			tabPlaces[index],
			tabPlaces[index] + 1,
			{
				class: 'tab',
				style: `width:${tab.width.toFixed(2)}px`,
				...(tab.lead ? { 'data-lead': tab.lead } : {}),
			},
			{ w: tab.width },
		),
	);
	return { removed: previous, added };
}
