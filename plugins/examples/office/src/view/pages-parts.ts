import type { Node } from 'prosemirror-model';
import { partsOf, storeOf } from '../word/schema';
import { refsOf, Section, Span, Which } from '../word/section';
import { PT } from './brush';
import { el } from './kit';
import { stillTabs } from './near';
import type { Host } from './pages';
import { truncate } from './pages-text';

/** The least room for text that a high header and footer leave on a page, in pixels. */
const MIN_BODY = 40;

/** Headers, footers and notes: which of them a page shows, and how much room they take there. */
export class PageParts {
	/** Pages with an even number have headers and footers of their own. */ even = false;
	private sections: Section[] = [];
	private refs: {
		heads: Partial<Record<Which, string>>;
		feet: Partial<Record<Which, string>>;
	}[] = [];
	private readonly parts = new Map<string, Node>();
	private heights = new WeakMap<Node, Map<string, number>>();
	/** The short line above notes takes the room of a line of text; 0 until that was measured. */ ruleHeight = 0;
	/** Where something is drawn for a moment to be measured. */ private readonly gauge = el('div', { class: 'gauge2' });
	constructor(private readonly host: Host) {
		host.paper.append(this.gauge);
	}
	/** Everything is measured anew: other fonts, other styles. */
	forget(): void {
		this.heights = new WeakMap();
		this.ruleHeight = 0;
	}
	stop(): void {
		this.gauge.remove();
	}
	read(doc: Node, spans: Span[]): void {
		this.sections = spans.map(span => span.at);
		const headerRefs = refsOf(spans, 'heads');
		const footerRefs = refsOf(spans, 'feet');
		this.refs = spans.map((_, index) => ({
			heads: headerRefs[index],
			feet: footerRefs[index],
		}));
		this.parts.clear();
		for (const part of partsOf(doc)) {
			this.parts.set(`${part.kind}:${part.id}`, part.node);
		}
		this.even = (storeOf(doc).attrs.set as { even?: boolean }).even ?? this.host.facts.even;
	}
	which(sectionIndex: number, isFirst: boolean, pageNumber: number): Which {
		return isFirst && this.sections[sectionIndex].first ? 'first' : this.even && pageNumber % 2 === 0 ? 'even' : 'default';
	}
	/** The header or footer that a page shows. */
	partOf(kind: 'header' | 'footer', sectionIndex: number, isFirst: boolean, pageNumber: number): Node | undefined {
		const id = this.refs[sectionIndex]?.[kind === 'header' ? 'heads' : 'feet'][this.which(sectionIndex, isFirst, pageNumber)];
		return id ? this.parts.get(`${kind}:${id}`) : undefined;
	}
	note(kind: 'footnote' | 'endnote', id: string): Node | undefined {
		return this.parts.get(`${kind}:${id}`);
	}
	/** A note as it stands on a page, with its number. */
	noteBox(kind: 'footnote' | 'endnote', id: string): HTMLElement {
		const part = this.note(kind, id);
		const box = this.host.brush.still(part ? (part.content.content as Node[]) : []);
		box.dataset.note = `${kind}:${id}`;
		box.classList.add('noted');
		const reference = box.querySelector('.ref');
		if (reference) {
			reference.textContent = this.host.notes.get(`${kind}:${id}`) ?? '';
		}
		return box;
	}

	// --- how much room they take ---
	/** How high something is that is only looked at. */
	private heightOf(
		node: Node,
		width: number,
		make: () => HTMLElement = () => this.host.brush.still(node.content.content as Node[]),
	): number {
		let heights = this.heights.get(node);
		if (!heights) {
			this.heights.set(node, (heights = new Map()));
		}
		const key = width.toFixed(1);
		let height = heights.get(key);
		if (height === undefined) {
			const element = make();
			element.style.width = `${width}px`;
			this.gauge.append(element);
			stillTabs(element, this.host.facts.tab, this.host.zoom);
			height = element.getBoundingClientRect().height / this.host.zoom;
			element.remove();
			heights.set(key, height);
		}
		return height;
	}
	noteHeight(kind: 'footnote' | 'endnote', id: string, width: number): number {
		const part = this.note(kind, id);
		return part ? this.heightOf(part, width, () => this.noteBox(kind, id)) : 0;
	}
	measureRule(): void {
		if (this.ruleHeight) {
			return;
		}
		const rulePara = this.host.brush.still([
			this.host.main.state.schema.nodes.para.create({
				ppr: '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>',
			}),
		]);
		this.gauge.append(rulePara);
		const height = rulePara.getBoundingClientRect().height / this.host.zoom;
		rulePara.remove();
		this.ruleHeight = height || 16;
	}
	/** Where the text of a page begins and ends, between its header and footer. */
	edges(sectionIndex: number, isFirst: boolean, pageNumber: number): { top: number; bottom: number } {
		const section = this.sections[sectionIndex];
		const paper = section.paper;
		const width = section.room * PT;
		const header = this.partOf('header', sectionIndex, isFirst, pageNumber);
		const footer = this.partOf('footer', sectionIndex, isFirst, pageNumber);
		const top = Math.max(paper.top * PT, header ? paper.header * PT + this.heightOf(header, width) : 0);
		const bottom = Math.min((paper.h - paper.bottom) * PT, footer ? (paper.h - paper.footer) * PT - this.heightOf(footer, width) : 1e9);
		return bottom - top > MIN_BODY
			? { top: truncate(top), bottom }
			: {
					top: truncate(paper.top * PT),
					bottom: Math.max(paper.top * PT + MIN_BODY, (paper.h - paper.bottom) * PT),
				};
	}
}
