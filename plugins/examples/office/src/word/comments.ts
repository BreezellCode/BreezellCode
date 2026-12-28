import type { Node } from 'prosemirror-model';
import type { Transform } from 'prosemirror-transform';
import { textIn } from './edit';
import { partsOf, Said } from './schema';

/** A comment with its answers. `from` and `to`: the text it is about; an answer has the place of its comment. */
export interface Comment extends Said {
	id: string;
	text: string;
	from: number;
	to: number;
	answers: Comment[];
}
interface SignPlaces {
	from?: number;
	to?: number;
	sign?: number;
}
/** Where the signs of the comments are in the text, by their numbers. */
function signPlaces(doc: Node): Map<string, SignPlaces> {
	const places = new Map<string, SignPlaces>();
	const placesOf = (id: string) => places.get(id) ?? places.set(id, {}).get(id)!;
	doc.descendants((node, pos) => {
		if (node.type.name === 'point' || node.type.name === 'other') {
			const match = /^<w:commentRange(Start|End)\b[^>]*?\sw:id="([^"]*)"/.exec(node.attrs.xml as string);
			if (match) {
				placesOf(match[2])[match[1] === 'Start' ? 'from' : 'to'] = pos;
			}
		} else if (node.attrs.kind === 'comment' && node.type.name === 'bit') {
			placesOf(node.attrs.title as string).sign = pos;
		}
		return node.type.name !== 'store' && !node.isAtom;
	});
	return places;
}
/** The comments in the order of the text; those whose place is gone are left out, as in the file. */
export function commentsOf(doc: Node): Comment[] {
	const places = signPlaces(doc);
	const comments = partsOf(doc)
		.filter(part => part.kind === 'comment')
		.map((part): Comment => {
			const place = places.get(part.id);
			const end = place?.to ?? place?.sign ?? -1;
			return {
				...(part.node.attrs.info as Said),
				id: part.id,
				text: textIn(part.node).trim(),
				from: place?.from ?? end,
				to: end,
				answers: [],
			};
		});
	const byId = new Map(comments.map(comment => [comment.id, comment]));
	const topOf = (comment: Comment): Comment => {
		let top = comment;
		for (let depth = 0; depth < 50 && top.up !== undefined && byId.has(top.up); depth++) {
			top = byId.get(top.up)!;
		}
		return top;
	};
	for (const comment of comments) {
		const top = topOf(comment);
		if (top !== comment) {
			top.answers.push(comment);
		}
	}
	return comments
		.filter(comment => topOf(comment) === comment && comment.to >= 0)
		.sort((first, second) => first.from - second.from || first.to - second.to);
}
const paragraphs = (doc: Node, text: string): Node[] => {
	const { schema } = doc.type;
	return text
		.split('\n')
		.map((line, index) =>
			schema.nodes.para.create(null, [
				...(index ? [] : [schema.nodes.bit.create({ xml: '<w:annotationRef/>', kind: 'ref' })]),
				...(line ? [schema.text(line)] : []),
			]),
		);
};
/** Puts a comment on a range, or an answer (`up`) beside the comment it is for; its number. */
export function addComment(tr: Transform, from: number, to: number, said: Said, text: string): string {
	const { nodes } = tr.doc.type.schema;
	const id = String(Math.max(-1, ...partsOf(tr.doc).map(part => (part.kind === 'comment' ? parseInt(part.id, 10) || 0 : -1))) + 1);
	const place = said.up === undefined ? undefined : signPlaces(tr.doc).get(said.up);
	const point = (side: string) => nodes.point.create({ xml: `<w:commentRange${side} w:id="${id}"/>` });
	const sign = nodes.bit.create({ xml: `<w:commentReference w:id="${id}"/>`, kind: 'comment', title: id });
	if (place?.sign !== undefined) {
		const end = place.to ?? place.sign;
		tr.insert(place.sign + 1, sign);
		tr.insert(end, point('End'));
		if (place.from !== undefined) {
			tr.insert(place.from + 1, point('Start'));
		}
	} else {
		tr.insert(to, [point('End'), sign]);
		tr.insert(from, point('Start'));
	}
	tr.insert(tr.doc.content.size - 1, nodes.part.create({ kind: 'comment', id, info: said }, paragraphs(tr.doc, text)));
	return id;
}
const partOf = (doc: Node, id: string) => partsOf(doc).find(part => part.kind === 'comment' && part.id === id);
export function writeComment(tr: Transform, id: string, text: string): void {
	const part = partOf(tr.doc, id);
	if (part) {
		tr.replaceWith(part.pos + 1, part.pos + part.node.nodeSize - 1, paragraphs(tr.doc, text));
	}
}
/** Calls a comment settled, or open again. */
export function resolveComment(tr: Transform, id: string, done: boolean): void {
	const part = partOf(tr.doc, id);
	if (part) {
		tr.setNodeAttribute(part.pos, 'info', { ...(part.node.attrs.info as Said), done });
	}
}
/** Takes a comment away, with its answers. */
export function dropComment(tr: Transform, id: string): void {
	const comment = commentsOf(tr.doc)
		.flatMap(comment => [comment, ...comment.answers])
		.find(comment => comment.id === id);
	const ids = new Set([id, ...(comment?.answers.map(answer => answer.id) ?? [])]);
	for (const part of partsOf(tr.doc).reverse()) {
		if (part.kind === 'comment' && ids.has(part.id)) {
			tr.delete(part.pos, part.pos + part.node.nodeSize);
		}
	}
	const positions: number[] = [];
	const places = signPlaces(tr.doc);
	for (const commentId of ids) {
		const place = places.get(commentId);
		for (const pos of [place?.from, place?.to, place?.sign]) {
			if (pos !== undefined) {
				positions.push(pos);
			}
		}
	}
	for (const pos of positions.sort((first, second) => second - first)) {
		tr.delete(pos, pos + tr.doc.nodeAt(pos)!.nodeSize);
	}
}
