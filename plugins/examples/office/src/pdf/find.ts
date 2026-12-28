/** A page's text as pdf.js gives it: pieces in reading order. */
export interface Piece {
	str: string;
	hasEOL: boolean;
}
export interface Spot {
	/** Piece and letter in it. */
	firstPiece: number;
	firstLetter: number;
	lastPiece: number;
	/** After the last letter. */
	endLetter: number;
}
export interface TextIndex {
	text: string;
	piece: Int32Array;
	letter: Int32Array;
}

const WIDE = /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
/** The text as one line, with the place each letter came from. */
export function indexOf(pieces: readonly Piece[]): TextIndex {
	const letters: string[] = [];
	const pieceIndices: number[] = [];
	const letterIndices: number[] = [];
	let isAfterGap = true;
	let isAfterBreak = false;
	const put = (letter: string, pieceIndex: number, letterIndex: number) => {
		letters.push(letter);
		pieceIndices.push(pieceIndex);
		letterIndices.push(letterIndex);
	};
	pieces.forEach((piece, pieceIndex) => {
		for (let letterIndex = 0; letterIndex < piece.str.length; letterIndex++) {
			const letter = piece.str[letterIndex];
			if (/\s/.test(letter) || letter === '\0') {
				if (!isAfterGap) {
					put(' ', pieceIndex, letterIndex);
					isAfterGap = true;
				}
				continue;
			}
			if (isAfterBreak && isAfterGap && WIDE.test(letter) && letters.length > 1 && WIDE.test(letters[letters.length - 2])) {
				letters.pop();
				pieceIndices.pop();
				letterIndices.pop();
			}
			put(letter, pieceIndex, letterIndex);
			isAfterGap = false;
			isAfterBreak = false;
		}
		if (piece.hasEOL) {
			if (!isAfterGap) {
				if (letters[letters.length - 1] === '-' && letters.length > 1 && /[a-z]/.test(letters[letters.length - 2])) {
					letters.pop();
					pieceIndices.pop();
					letterIndices.pop();
				} else {
					put(' ', pieceIndex, piece.str.length);
				}
				isAfterGap = true;
			}
			isAfterBreak = true;
		}
	});
	return { text: letters.join(''), piece: Int32Array.from(pieceIndices), letter: Int32Array.from(letterIndices) };
}
export function spotsOf(pageIndex: TextIndex, find: string, exact = false, max = 2000): Spot[] {
	const folded = (text: string) =>
		exact
			? text
			: [...text]
					.map(letter => {
						const lower = letter.toLowerCase();
						return lower.length === letter.length ? lower : letter;
					})
					.join('');
	const haystack = folded(pageIndex.text);
	const wanted = folded(find.replace(/\s+/g, ' ').trim());
	const spots: Spot[] = [];
	if (!wanted) {
		return spots;
	}
	for (let at = haystack.indexOf(wanted); at >= 0 && spots.length < max; at = haystack.indexOf(wanted, at + wanted.length)) {
		const end = at + wanted.length - 1;
		spots.push({
			firstPiece: pageIndex.piece[at],
			firstLetter: pageIndex.letter[at],
			lastPiece: pageIndex.piece[end],
			endLetter: pageIndex.letter[end] + 1,
		});
	}
	return spots;
}
/** Around a hit, for lists. */
export const excerpt = (pageIndex: TextIndex, spot: Spot, margin = 60): string => {
	let start = 0;
	while (
		start < pageIndex.text.length &&
		(pageIndex.piece[start] < spot.firstPiece ||
			(pageIndex.piece[start] === spot.firstPiece && pageIndex.letter[start] < spot.firstLetter))
	) {
		start++;
	}
	let end = start;
	while (
		end < pageIndex.text.length &&
		(pageIndex.piece[end] < spot.lastPiece || (pageIndex.piece[end] === spot.lastPiece && pageIndex.letter[end] < spot.endLetter))
	) {
		end++;
	}
	return pageIndex.text.slice(Math.max(0, start - margin), end + margin);
};
