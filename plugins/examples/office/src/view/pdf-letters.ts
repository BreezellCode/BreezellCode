import type { Sheet } from './pdf-sheet';

/** One letter of a page: which of its pieces of text, and where in it. */
interface Letter {
	readonly piece: number;
	readonly from: number;
	readonly to: number;
}
interface Placed extends Letter {
	readonly box: DOMRect;
}
/** Down counts more than across: a finger between two lines means the nearer line, not the nearer end of one. */
const distance = (box: DOMRect, x: number, y: number): number =>
	Math.hypot(Math.max(box.left - x, 0, x - box.right), 2 * Math.max(box.top - y, 0, y - box.bottom));

/** The letters of a page by their place on the screen, for a finger that goes over them. It counts as long as the pages stay where they are. */
export class Letters {
	private readonly pieces: { node: Text; box: DOMRect }[] = [];
	private readonly known = new Map<number, Placed[]>();
	constructor(sheet: Sheet) {
		for (const div of sheet.textDivs ?? []) {
			const node = div.firstChild;
			if (node instanceof Text && node.data.trim()) {
				this.pieces.push({ node, box: div.getBoundingClientRect() });
			}
		}
	}
	private lettersOf(piece: number): Placed[] {
		let letters = this.known.get(piece);
		if (!letters) {
			const { node } = this.pieces[piece];
			const range = document.createRange();
			let from = 0;
			letters = [...node.data].map(letter => {
				range.setStart(node, from);
				range.setEnd(node, from + letter.length);
				const placed = { piece, from, to: from + letter.length, box: range.getBoundingClientRect() };
				from = placed.to;
				return placed;
			});
			this.known.set(piece, letters);
		}
		return letters;
	}
	/** The one nearest to a place on the screen; `most`: no farther away than this. */
	at(x: number, y: number, most = Infinity): Letter | undefined {
		let best = -1;
		let least = most;
		this.pieces.forEach(({ box }, index) => {
			const far = distance(box, x, y);
			if (far < least) {
				[best, least] = [index, far];
			}
		});
		if (best < 0) {
			return undefined;
		}
		const letters = this.lettersOf(best);
		return letters.reduce((nearest, letter) => (distance(letter.box, x, y) < distance(nearest.box, x, y) ? letter : nearest));
	}
	/** From one letter to another, both with it. */
	between(one: Letter, other: Letter): Range {
		const [first, last] = one.piece < other.piece || (one.piece === other.piece && one.from <= other.from) ? [one, other] : [other, one];
		const range = document.createRange();
		range.setStart(this.pieces[first.piece].node, first.from);
		range.setEnd(this.pieces[last.piece].node, last.to);
		return range;
	}
	/** The word that a letter is in. */
	word(letter: Letter): Letter {
		const text = this.pieces[letter.piece].node.data;
		for (const { index, segment } of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
			if (index + segment.length > letter.from) {
				return { piece: letter.piece, from: index, to: index + segment.length };
			}
		}
		return letter;
	}
	/** The block of text around a place: the lines that lie close below and above each other there, from its left to its right on the screen. */
	column(x: number, y: number): { left: number; right: number } | undefined {
		const start = this.at(x, y, 24);
		if (!start) {
			return undefined;
		}
		const block = new Set([this.pieces[start.piece].box]);
		const rest = new Set(this.pieces.map(({ box }) => box));
		for (const box of block) {
			rest.delete(box);
			for (const other of rest) {
				const line = Math.min(box.height, other.height);
				const isBeside = other.left < box.right + line && other.right > box.left - line;
				const isNear = other.top < box.bottom + 1.3 * line && other.bottom > box.top - 1.3 * line;
				if (isBeside && isNear) {
					/* what is added is looked at in its turn */
					block.add(other);
					rest.delete(other);
				}
			}
		}
		const boxes = [...block];
		return { left: Math.min(...boxes.map(box => box.left)), right: Math.max(...boxes.map(box => box.right)) };
	}
}
