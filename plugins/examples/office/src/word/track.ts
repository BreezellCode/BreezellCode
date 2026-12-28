import { Fragment, Mark, Node, Slice } from 'prosemirror-model';
import { AttrStep, Mapping, ReplaceAroundStep, ReplaceStep, Step, StepMap, Transform } from 'prosemirror-transform';
import { innerOf, childNamed, childrenNamed, localName, rawOf } from '../core/xml';
import { escapeAttr } from '../core/escape';
import { rprOf } from './edit';
import { fieldsIn } from './fields';
import { parsedProperties, patch } from './looks';
import { bodyEnd } from './schema';
import { rowWith } from './table';

/** Who changes something, and when (as in the file: `2026-12-27T10:00:00Z`). */
export interface By {
	name: string;
	at: string;
}
/** A time as the file has it: Word writes the clock on the wall and calls it Z. */
export const timeStamp = (): string => {
	const now = new Date();
	return `${new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19)}Z`;
};
type Direction = 'ins' | 'del';
interface Author {
	by: string;
	at: string;
}
const MOVE_TAGS = { ins: 'moveTo', del: 'moveFrom' } as const;
const openTag = (kind: Direction, by: By): string =>
	`<w:${kind} w:id="${Math.floor(Math.random() * 2e9)}" w:author="${escapeAttr(by.name)}" w:date="${by.at}"`;
const readAuthor = (open: string): Author => {
	const attribute = (name: string) =>
		new RegExp(`\\sw:${name}="([^"]*)"`)
			.exec(open)?.[1]
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&quot;/g, '"')
			.replace(/&amp;/g, '&') ?? '';
	return { by: attribute('author'), at: attribute('date') };
};
const markOf = (marks: readonly Mark[], kind: Direction): Mark | undefined => marks.find(mark => mark.attrs.kind === kind);
const authorOf = (marks: readonly Mark[], kind: Direction): Author | undefined => {
	const mark = markOf(marks, kind);
	return mark && readAuthor(mark.attrs.open as string);
};
/** What was done with the end of a paragraph, or with a row, by its properties. */
export function endSign(ppr: string, kind: Direction): Author | undefined {
	if (!ppr.includes(`<w:${kind} `) && !ppr.includes(`<w:${MOVE_TAGS[kind]} `)) {
		return undefined;
	}
	const letters = childNamed(parsedProperties(ppr), 'rPr');
	const element = childNamed(letters, kind) ?? childNamed(letters, MOVE_TAGS[kind]);
	return element && readAuthor(rawOf(element));
}
export function rowSign(trpr: string, kind: Direction): Author | undefined {
	const element = trpr.includes(`<w:${kind} `) ? childNamed(childNamed(parsedProperties(trpr), 'trPr'), kind) : undefined;
	return element && readAuthor(rawOf(element));
}
const withEndSign = (ppr: string, kind: Direction, xml: string | null): string => {
	const letters = childNamed(parsedProperties(ppr), 'rPr');
	const content = patch(letters ? innerOf(letters) : '', { [kind]: xml, [MOVE_TAGS[kind]]: null }, 'r');
	return patch(ppr, { rPr: content ? `<w:rPr>${content}</w:rPr>` : null }, 'p');
};
/** The signs of one paragraph's end on another paragraph. */
const withEndSignsOf = (from: string, to: string): string =>
	(['ins', 'del'] as const).reduce((result, kind) => {
		const letters = childNamed(parsedProperties(from), 'rPr');
		const sign = childNamed(letters, kind) ?? childNamed(letters, MOVE_TAGS[kind]);
		return withEndSign(result, kind, sign ? rawOf(sign).replace(/^<w:move\w+/, `<w:${kind}`) : null);
	}, to);

/** Takes the end of a paragraph away, so it goes on with the one after it. One without anything in it goes as a whole. */
function joinWithNext(tr: Transform, pos: number): void {
	const paragraph = tr.doc.nodeAt(pos)!;
	const end = pos + paragraph.nodeSize;
	const next = tr.doc.resolve(end).nodeAfter;
	const ppr = paragraph.attrs.ppr as string;
	if (next?.type.name !== 'para') {
		tr.setNodeAttribute(pos, 'ppr', withEndSign(withEndSign(ppr, 'ins', null), 'del', null));
		return;
	}
	if (!paragraph.content.size) {
		tr.delete(pos, end);
		return;
	}
	const nextPpr = next.attrs.ppr as string;
	const sectionXml = childNamed(parsedProperties(nextPpr), 'sectPr');
	tr.join(end);
	tr.setNodeAttribute(pos, 'ppr', patch(withEndSignsOf(nextPpr, ppr), { sectPr: sectionXml ? rawOf(sectionXml) : null }, 'p'));
}
/** Takes a row away, and with the last one the table. */
function dropRow(tr: Transform, pos: number): void {
	const $pos = tr.doc.resolve(pos);
	if ($pos.parent.childCount === 1) {
		tr.delete($pos.before(), $pos.after());
	} else {
		tr.delete(pos, pos + $pos.nodeAfter!.nodeSize);
	}
}
const runBackwards = (tasks: (() => void)[]): void => {
	for (const task of tasks.reverse()) {
		task();
	}
};

/** Calls what is new in a range put in. What the same person put in right before or after it goes on. */
function markInserted(tr: Transform, from: number, to: number, by: By): void {
	const { hold } = tr.doc.type.schema.marks;
	const ownMark = (node: Node | null | undefined) => {
		const mark = node && markOf(node.marks, 'ins');
		return mark && readAuthor(mark.attrs.open as string).by === by.name && !markOf(node!.marks, 'del') ? mark : undefined;
	};
	const mark =
		ownMark(tr.doc.resolve(from).nodeBefore) ??
		ownMark(tr.doc.resolve(to).nodeAfter) ??
		hold.create({ id: Math.floor(Math.random() * 1e12), kind: 'ins', open: `${openTag('ins', by)}>`, close: '</w:ins>' });
	const tasks: (() => void)[] = [];
	tr.doc.nodesBetween(from, to, (node, pos) => {
		const end = pos + node.nodeSize;
		if (node.isInline) {
			const clipStart = Math.max(from, pos);
			const clipEnd = Math.min(to, end);
			for (const other of node.marks) {
				if (/^(ins|del)$/.test(other.attrs.kind as string) && !other.eq(mark)) {
					tasks.push(() => tr.removeMark(clipStart, clipEnd, other));
				}
			}
			if (clipEnd > clipStart && !mark.isInSet(node.marks)) {
				tasks.push(() => tr.addMark(clipStart, clipEnd, mark));
			}
			return false;
		}
		if (node.type.name === 'para') {
			if (end - 1 >= from && end <= to) {
				tasks.push(() =>
					tr.setNodeAttribute(
						pos,
						'ppr',
						withEndSign(withEndSign(node.attrs.ppr as string, 'del', null), 'ins', `${openTag('ins', by)}/>`),
					),
				);
			}
			return true;
		}
		if (node.type.name === 'row' && pos >= from && end <= to) {
			tasks.push(() =>
				tr.setNodeAttribute(pos, 'trpr', rowWith(node.attrs.trpr as string, { ins: `${openTag('ins', by)}/>`, del: null })),
			);
		}
		return node.type.name !== 'store' && !node.isAtom;
	});
	runBackwards(tasks);
}
/** Calls what is in a range taken out; what the same person had put in goes for good. */
function markDeleted(tr: Transform, from: number, to: number, by: By): void {
	if (to <= from) {
		return;
	}
	const { hold } = tr.doc.type.schema.marks;
	const ownMark = (node: Node | null | undefined) => {
		const mark = node && markOf(node.marks, 'del');
		return mark && readAuthor(mark.attrs.open as string).by === by.name ? mark : undefined;
	};
	const mark =
		ownMark(tr.doc.resolve(from).nodeBefore) ??
		ownMark(tr.doc.resolve(to).nodeAfter) ??
		hold.create({ id: Math.floor(Math.random() * 1e12), kind: 'del', open: `${openTag('del', by)}>`, close: '</w:del>' });
	const tasks: (() => void)[] = [];
	tr.doc.nodesBetween(from, to, (node, pos, parent, index) => {
		const end = pos + node.nodeSize;
		const clipStart = Math.max(from, pos);
		const clipEnd = Math.min(to, end);
		if (node.isInline) {
			if (
				clipEnd <= clipStart ||
				(node.type.name === 'point' &&
					!fieldsIn(parent!).some(field => {
						const paragraphStart = pos - tr.doc.resolve(pos).parentOffset;
						return (
							paragraphStart + field.from >= from &&
							paragraphStart + field.to <= to &&
							paragraphStart + field.from <= pos &&
							paragraphStart + field.to >= end
						);
					}))
			) {
				return false;
			}
			if (authorOf(node.marks, 'ins')?.by === by.name) {
				tasks.push(() => tr.delete(clipStart, clipEnd));
			} else if (!markOf(node.marks, 'del')) {
				tasks.push(() => tr.addMark(clipStart, clipEnd, mark));
			}
			return false;
		}
		if (node.type.name === 'para') {
			if (end - 1 >= from && end - 1 < to && parent!.maybeChild(index + 1)?.type.name === 'para') {
				const ppr = node.attrs.ppr as string;
				if (endSign(ppr, 'ins')?.by === by.name) {
					tasks.push(() => joinWithNext(tr, pos));
				} else if (!endSign(ppr, 'del')) {
					tasks.push(() => tr.setNodeAttribute(pos, 'ppr', withEndSign(ppr, 'del', `${openTag('del', by)}/>`)));
				}
			}
			return true;
		}
		if (node.type.name === 'row' && pos >= from && end <= to) {
			const trpr = node.attrs.trpr as string;
			if (rowSign(trpr, 'ins')?.by === by.name) {
				tasks.push(() => dropRow(tr, pos));
				return false;
			}
			if (!rowSign(trpr, 'del')) {
				tasks.push(() => tr.setNodeAttribute(pos, 'trpr', rowWith(trpr, { del: `${openTag('del', by)}/>` })));
			}
		}
		return node.type.name !== 'store' && !node.isAtom;
	});
	runBackwards(tasks);
}
/** Whether a step is about text, or whole blocks and rows. Single cells, and what a picture or the document keeps besides its text, are not recorded, as in Word. */
function isTextStep(doc: Node, step: Step): step is ReplaceStep {
	if (!(step instanceof ReplaceStep) || (doc.lastChild?.type.name === 'store' && step.to > bodyEnd(doc))) {
		return false;
	}
	const replaced = doc.resolve(step.from).nodeAfter;
	return !(
		replaced?.isAtom &&
		replaced.isInline &&
		!replaced.isText &&
		step.to === step.from + replaced.nodeSize &&
		step.slice.content.childCount === 1 &&
		step.slice.content.firstChild!.type === replaced.type
	);
}
/**
 * Does what `tr` did as recorded changes: `result` begins with the same document, keeps what was taken out, and says of both who
 * did it. The mapping leads from places after `tr` to those after `result`.
 */
export function record(tr: Transform, result: Transform, by: By): Mapping {
	/* cells that are joined, split or taken away: what moves with them is nothing new */ if (
		tr.steps.some((step, index) => step instanceof ReplaceStep && tr.docs[index].resolve(step.from).parent.type.name === 'row')
	) {
		tr.steps.forEach(step => result.step(step));
		return new Mapping();
	}
	const recorder = new Recorder(result, by);
	tr.steps.forEach((step, index) => recorder.add(step, tr.docs[index]));
	return recorder.mapping();
}
class Recorder {
	/** From the document after the steps so far back to the one before them, and on to that of `result`. */
	private maps: StepMap[] = [];
	/** Which of the maps undo each other. */
	private mirrors: [number, number][] = [];
	constructor(
		private readonly result: Transform,
		private readonly by: By,
	) {}

	mapping(): Mapping {
		const mapping = new Mapping();
		this.maps.forEach((map, index) => mapping.appendMap(map, this.mirrors.find(pair => pair[1] === index)?.[0]));
		return mapping;
	}
	add(step: Step, doc: Node): void {
		const mapCount = this.result.mapping.maps.length;
		const hasMirror = this.addStep(step, doc);
		this.mirrors = this.mirrors.map(([first, second]) => [first + 1, second + 1]);
		if (hasMirror) {
			this.mirrors.push([0, 1 + this.maps.length]);
		}
		this.maps = [step.getMap().invert(), ...this.maps, ...this.result.mapping.maps.slice(mapCount)];
	}
	/** Returns whether the first map that it adds to `result` is that of the step itself. */
	private addStep(step: Step, doc: Node): boolean {
		const mapping = this.mapping();
		if (isTextStep(doc, step)) {
			return this.addReplacement(step, doc, mapping);
		}
		if (
			step instanceof ReplaceAroundStep &&
			!(step as unknown as { structure: boolean }).structure &&
			!(doc.lastChild?.type.name === 'store' && step.to > bodyEnd(doc))
		) {
			this.addDeletionAround(step, mapping);
			return false;
		}
		return this.addUnrecorded(step, mapping);
	}
	/** Puts the new text before the old one, and marks both. */
	private addReplacement(step: ReplaceStep, doc: Node, mapping: Mapping): boolean {
		const { result, by } = this;
		const mapCount = result.mapping.maps.length;
		const from = mapping.map(step.from, -1);
		const to = Math.max(from, mapping.map(step.to, -1));
		const oldSize = result.doc.content.size;
		const oldParent = result.doc.resolve(from).parent;
		const slice = withoutKeptPoints(step, doc);
		let hasMirror = false;
		if (slice.size && !(step.to > step.from && isEmptyParagraph(slice))) {
			if (result.maybeStep(new ReplaceStep(from, from, slice)).failed) {
				result.replace(from, from, slice);
			}
			hasMirror = result.mapping.maps.length > mapCount;
		}
		const addedSize = result.doc.content.size - oldSize;
		if (addedSize) {
			this.keepEndSigns(oldParent, from + addedSize);
			markInserted(result, from, from + addedSize, by);
		}
		markDeleted(result, from + addedSize, to + addedSize, by);
		return hasMirror;
	}
	/** When a paragraph was cut in two, its end is still what it was. */
	private keepEndSigns(oldParent: Node, pos: number): void {
		const { result } = this;
		const { parent, depth } = result.doc.resolve(pos);
		if (oldParent.type.name === 'para' && parent.type.name === 'para') {
			const ppr = withEndSignsOf(oldParent.attrs.ppr as string, parent.attrs.ppr as string);
			if (ppr !== parent.attrs.ppr) {
				result.setNodeAttribute(result.doc.resolve(pos).before(depth), 'ppr', ppr);
			}
		}
	}
	/** A deletion from or into a table moves the rest of the last paragraph over; here it stays where it is. */
	private addDeletionAround(step: ReplaceAroundStep, mapping: Mapping): void {
		const { result, by } = this;
		const from = mapping.map(step.from, -1);
		const gapFrom = mapping.map(step.gapFrom, -1);
		const gapTo = mapping.map(step.gapTo, 1);
		const to = mapping.map(step.to, 1);
		const inserted: Node[] = [];
		markDeleted(result, gapTo, to, by);
		step.slice.content.descendants(node => {
			if (node.isInline) {
				inserted.push(node);
			}
			return !node.isInline;
		});
		if (inserted.length) {
			const oldSize = result.doc.content.size;
			result.insert(from, inserted);
			markInserted(result, from, from + result.doc.content.size - oldSize, by);
			markDeleted(result, from + result.doc.content.size - oldSize, gapFrom + result.doc.content.size - oldSize, by);
		} else {
			markDeleted(result, from, gapFrom, by);
		}
	}
	/** What Word does not record is only done. */
	private addUnrecorded(step: Step, mapping: Mapping): boolean {
		const { result } = this;
		const mapCount = result.mapping.maps.length;
		let mapped = step.map(mapping);
		if (mapped instanceof AttrStep && mapped.attr === 'ppr') {
			mapped = new AttrStep(
				mapped.pos,
				'ppr',
				withEndSignsOf(result.doc.nodeAt(mapped.pos)!.attrs.ppr as string, mapped.value as string),
			);
		}
		if (!mapped) {
			return false;
		}
		result.maybeStep(mapped);
		return mapped.getMap() !== StepMap.empty && result.mapping.maps.length > mapCount;
	}
}
/** What a step puts in; signs without a size that were there before it have stayed where they were. */
function withoutKeptPoints({ from, to, slice }: ReplaceStep, doc: Node): Slice {
	if (to <= from || !slice.size) {
		return slice;
	}
	const kept = new Set<string>();
	doc.nodesBetween(from, to, node => {
		if (node.type.name === 'point') {
			kept.add(node.attrs.xml as string);
		}
		return true;
	});
	if (!kept.size || !slice.content.firstChild?.isInline) {
		return slice;
	}
	const nodes: Node[] = [];
	slice.content.forEach(node => {
		if (node.type.name !== 'point' || !kept.has(node.attrs.xml as string)) {
			nodes.push(node);
		}
	});
	return new Slice(Fragment.fromArray(nodes), 0, 0);
}
const isEmptyParagraph = ({ openStart, content }: Slice): boolean =>
	!openStart && content.childCount === 1 && content.firstChild!.type.name === 'para' && !content.firstChild!.content.size;

/** One change that was recorded, with everything of the same person and kind that follows on it. */
export interface Change {
	kind: Direction | 'look';
	by: string;
	at: string;
	from: number;
	to: number;
	text: string;
}
const lookOf = (xml: string, name: string): { sign: Author; was: string } | undefined => {
	const element = xml.includes(`${name}Change`) ? childNamed(parsedProperties(xml), `${name}Change`) : undefined;
	return (
		element && {
			sign: readAuthor(rawOf(element).slice(0, element.open - element.start)),
			was: childNamed(element, name) ? innerOf(childNamed(element, name)!) : '',
		}
	);
};
export function changesOf(doc: Node, /** Names what is no text. */ describe?: (n: Node) => string | undefined): Change[] {
	const changes: Change[] = [];
	let last: Change | undefined;
	let nextStart = -1;
	const addChange = (kind: Change['kind'], author: Author, from: number, to: number, text: string, continuesAt = to) => {
		if (last && last.kind === kind && last.by === author.by && (from === last.to || from === nextStart)) {
			last.to = to;
			last.text += text;
		} else {
			changes.push((last = { kind, by: author.by, at: author.at, from, to, text }));
		}
		nextStart = continuesAt;
	};
	const addInline = (node: Node, pos: number) => {
		if (!node.marks.length) {
			return;
		}
		const end = pos + node.nodeSize;
		const text = node.isText
			? node.text!
			: node.type.name === 'point'
				? ''
				: describe?.(node) || node.type.spec.leafText?.(node) || '\u25ab';
		const deleted = authorOf(node.marks, 'del');
		const author = deleted ?? authorOf(node.marks, 'ins');
		const look = author ? undefined : lookOf(rprOf(node.marks), 'rPr');
		if (author) {
			addChange(deleted ? 'del' : 'ins', author, pos, end, text);
		} else if (look) {
			addChange('look', look.sign, pos, end, text);
		}
	};
	doc.descendants((node, pos) => {
		const end = pos + node.nodeSize;
		if (node.type.name === 'para') {
			const ppr = node.attrs.ppr as string;
			const deleted = endSign(ppr, 'del');
			const author = deleted ?? endSign(ppr, 'ins');
			const look = lookOf(ppr, 'pPr');
			node.forEach((child, offset) => addInline(child, pos + 1 + offset));
			if (author) {
				addChange(deleted ? 'del' : 'ins', author, end - 1, end, '\n', end + 1);
			} else if (look) {
				changes.push((last = { kind: 'look', by: look.sign.by, at: look.sign.at, from: pos, to: end, text: node.textContent }));
			}
			return false;
		}
		if (node.type.name === 'row') {
			const trpr = node.attrs.trpr as string;
			const deleted = rowSign(trpr, 'del');
			const inserted = deleted ? undefined : rowSign(trpr, 'ins');
			if (deleted || inserted) {
				const author = (deleted ?? inserted)!;
				let text = '';
				node.descendants(child => {
					text += child.isText ? child.text! : '';
					return true;
				});
				addChange(deleted ? 'del' : 'ins', author, pos, end, `${text}\n`);
				return false;
			}
		}
		return node.type.name !== 'store' && !node.isAtom;
	});
	return changes;
}
const LOOK_ELEMENTS: Record<string, string> = { ppr: 'pPr', tblpr: 'tblPr', tcpr: 'tcPr', sect: 'sectPr' };
const DIRECTIONS: readonly Direction[] = ['del', 'ins'];
/** Accepts or rejects one change, or all there are, in headers and notes too. */
export const settleChanges = (tr: Transform, accepts: boolean, only?: Change): void => new Settlement(tr, accepts, only).run();

class Settlement {
	private readonly from: number;
	private readonly to: number;
	/** Done from the last one up, so that the places of the others stay. */ private readonly tasks: (() => void)[] = [];
	constructor(
		private readonly tr: Transform,
		private readonly accepts: boolean,
		private readonly only?: Change,
	) {
		this.from = only?.from ?? 0;
		this.to = only?.to ?? tr.doc.content.size;
	}

	run(): void {
		this.tr.doc.nodesBetween(this.from, this.to, (node, pos) => {
			if (node.isInline) {
				this.settleInline(node, pos);
				return false;
			}
			if (node.type.name === 'row' && this.settleRow(node, pos)) {
				return false;
			}
			for (const [attribute, name] of Object.entries(LOOK_ELEMENTS)) {
				this.settleLook(node, pos, attribute, name);
			}
			if (node.type.name === 'para') {
				this.settleEnd(node, pos);
			}
			return true;
		});
		runBackwards(this.tasks);
	}
	private isMeant(kind: Change['kind'], author: Author | undefined): boolean {
		const { only } = this;
		return !!author && (!only || (only.kind === kind && only.by === author.by));
	}
	/** Whether what was put in or taken out is not there afterwards. */
	private goes(kind: Direction): boolean {
		return this.accepts === (kind === 'del');
	}

	private settleInline(node: Node, pos: number): void {
		const { tr, tasks } = this;
		const end = pos + node.nodeSize;
		const clipStart = Math.max(this.from, pos);
		const clipEnd = Math.min(this.to, end);
		if (!this.only && node.type.name === 'point' && /^<w:move(From|To)Range/.test(node.attrs.xml as string)) {
			tasks.push(() => tr.delete(pos, end));
			return;
		}
		for (const kind of DIRECTIONS) {
			const mark = markOf(node.marks, kind);
			if (!mark || !this.isMeant(kind, readAuthor(mark.attrs.open as string))) {
				continue;
			}
			if (this.goes(kind)) {
				tasks.push(() => tr.delete(clipStart, clipEnd));
				return;
			}
			tasks.push(() => tr.removeMark(clipStart, clipEnd, mark));
		}
		const rpr = rprOf(node.marks);
		const look = lookOf(rpr, 'rPr');
		if (look && this.isMeant('look', look.sign)) {
			const next = this.accepts ? patch(rpr, { rPrChange: null }, 'r') : look.was;
			const { run } = tr.doc.type.schema.marks;
			tasks.push(() => (next ? tr.addMark(clipStart, clipEnd, run.create({ rpr: next })) : tr.removeMark(clipStart, clipEnd, run)));
		}
	}
	/** Returns whether the row goes with all that is in it. */
	private settleRow(node: Node, pos: number): boolean {
		const { tr, tasks } = this;
		const trpr = node.attrs.trpr as string;
		for (const kind of DIRECTIONS) {
			if (pos < this.from || pos + node.nodeSize > this.to || !this.isMeant(kind, rowSign(trpr, kind))) {
				continue;
			}
			if (this.goes(kind)) {
				tasks.push(() => dropRow(tr, pos));
				return true;
			}
			tasks.push(() => tr.setNodeAttribute(pos, 'trpr', rowWith(tr.doc.nodeAt(pos)!.attrs.trpr as string, { [kind]: null })));
		}
		return false;
	}
	private settleLook(node: Node, pos: number, attribute: string, name: string): void {
		const { tr, accepts } = this;
		const xml = node.attrs[attribute] as string | undefined;
		const properties =
			xml && attribute === 'sect' ? innerOf(childrenNamed(parsedProperties(xml), 'sectPr')[0] ?? parsedProperties(xml)) : xml;
		const look = properties ? lookOf(properties, name) : undefined;
		if (!look || !this.isMeant('look', look.sign)) {
			return;
		}
		this.tasks.push(() => {
			const current = tr.doc.nodeAt(pos)!.attrs[attribute] as string;
			const next = accepts
				? current.replace(new RegExp(`<w:${name}Change\\b[^]*?</w:${name}Change>`), '')
				: attribute === 'sect'
					? sectionBefore(current, properties!, look.was)
					: attribute === 'ppr'
						? paragraphBefore(current, look.was)
						: look.was;
			tr.setNodeAttribute(pos, attribute, next);
		});
	}
	private settleEnd(node: Node, pos: number): void {
		const { tr, tasks } = this;
		const lastPos = pos + node.nodeSize - 1;
		if (lastPos < this.from || lastPos >= this.to) {
			return;
		}
		const ppr = node.attrs.ppr as string;
		for (const kind of DIRECTIONS) {
			if (!this.isMeant(kind, endSign(ppr, kind))) {
				continue;
			}
			if (this.goes(kind)) {
				tasks.push(() => joinWithNext(tr, pos));
				return;
			}
			tasks.push(() => tr.setNodeAttribute(pos, 'ppr', withEndSign(tr.doc.nodeAt(pos)!.attrs.ppr as string, kind, null)));
		}
	}
}
/** A change of a section says nothing of its headers and footers: these stay. */
const sectionBefore = (current: string, properties: string, was: string): string =>
	current.replace(/(<w:sectPr\b[^>]*>)[^]*(<\/w:sectPr>)/, (_, open, close) => {
		const refs = parsedProperties(properties).children.filter(child => /^(header|footer)Reference$/.test(localName(child)));
		return open + refs.map(rawOf).join('') + was + close;
	});
/** Nor does one of a paragraph of its end and its section. */
const paragraphBefore = (current: string, was: string): string => {
	const kept = ['rPr', 'sectPr'].map(name => {
		const element = childNamed(parsedProperties(current), name);
		return [name, element ? rawOf(element) : null];
	});
	return patch(was, Object.fromEntries(kept), 'p');
};
