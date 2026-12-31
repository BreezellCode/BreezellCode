import type { Look } from '../engine/styles';
import { RAISED_SIZE, type ShownRuns } from '../engine/letters';
import { WORDS, type TextMeasure } from './sheet-measure';

/** How letters of one look are drawn inside a cell. */
export interface Letters {
	text: string;
	look: Look;
	font: string;
	/** In pixels. */ size: number;
	width: number;
	/** How far above the line it stands. */ lift: number;
}
export interface LettersLine {
	pieces: Letters[];
	width: number;
	height: number;
}
/** The text of a cell with several looks inside, in lines; `width`: where they turn, for one that is wrapped. */
export function linesOfLetters(measure: TextMeasure, text: string, runs: ShownRuns, look: Look, width: number | undefined): LettersLine[] {
	const lines: LettersLine[] = [];
	const plainHeight = ((look.size * 4) / 3) * 1.25;
	let line: LettersLine = { pieces: [], width: 0, height: plainHeight };
	const turn = () => {
		lines.push(line);
		line = { pieces: [], width: 0, height: plainHeight };
	};
	const put = (pieces: Letters[]) => {
		for (const piece of pieces) {
			const last = line.pieces[line.pieces.length - 1];
			if (last && last.look === piece.look) {
				last.text += piece.text;
				last.width = measure.textWidth(last.font, last.text);
			} else {
				line.pieces.push({ ...piece });
			}
			line.height = Math.max(line.height, ((piece.look.size * 4) / 3) * 1.25);
		}
		line.width = line.pieces.reduce((sum, piece) => sum + piece.width, 0);
	};
	const cut = lettersCutter(measure, text, runs, look);
	let start = 0;
	for (const paragraph of width === undefined ? [text] : text.split('\n')) {
		const words = width === undefined ? [paragraph] : (paragraph.match(WORDS) ?? []);
		let at = start;
		for (const word of words) {
			const wordEnd = at + word.trimEnd().length;
			const wordWidth = width === undefined ? 0 : cut(at, wordEnd).reduce((sum, piece) => sum + piece.width, 0);
			if (width !== undefined && line.pieces.length && line.width + wordWidth > width) {
				turn();
			}
			if (width !== undefined && wordWidth > width) {
				for (let i = at; i < at + word.length; i++) {
					const letter = cut(i, i + 1);
					if (line.pieces.length && line.width + letter[0].width > width) {
						turn();
					}
					put(letter);
				}
			} else {
				put(cut(at, at + word.length));
			}
			at += word.length;
		}
		turn();
		start += paragraph.length + 1;
	}
	return lines;
}
/** Gives the letters from one place to another, cut where the look changes. */
function lettersCutter(measure: TextMeasure, text: string, runs: ShownRuns, look: Look): (from: number, to: number) => Letters[] {
	const looks = runs.map(run => {
		const own: Look = run.look ? { ...look, ...run.look } : look;
		const drawn = run.look?.raised ? { ...own, size: own.size * RAISED_SIZE } : own;
		const size = (drawn.size * 4) / 3;
		const lift = run.look?.raised === 'superscript' ? size * 0.5 : run.look?.raised === 'subscript' ? -size * 0.2 : 0;
		return { look: own, font: measure.font(drawn), size, lift };
	});
	return (from, to) => {
		const pieces: Letters[] = [];
		let start = 0;
		runs.forEach((run, i) => {
			const end = i === runs.length - 1 ? text.length : start + run.length;
			const piece = text.slice(Math.max(start, from), Math.min(end, to)).replace(/\n/g, ' ');
			if (piece && Math.max(start, from) < Math.min(end, to)) {
				pieces.push({ ...looks[i], text: piece, width: measure.textWidth(looks[i].font, piece) });
			}
			start = end;
		});
		return pieces;
	};
}
