/** A piece of text and its place, from the upper left of the page. */
export interface Bit {
	str: string;
	x: number;
	y: number;
	w: number;
	h: number;
}
interface Line extends Bit {
	bits: Bit[];
}
const LETTER = /[\u2e80-\u9fff\uff00-\uffef]/;

function join(bits: Bit[], belongs: (l: Line, b: Bit) => boolean): Line[] {
	const lines: Line[] = [];
	for (const bit of bits) {
		if (!bit.str) {
			continue;
		}
		let line: Line | undefined;
		for (let index = lines.length - 1; index >= Math.max(0, lines.length - 40); index--) {
			if (belongs(lines[index], bit)) {
				line = lines[index];
				break;
			}
		}
		if (line) {
			line.bits.push(bit);
			const right = Math.max(line.x + line.w, bit.x + bit.w);
			const bottom = Math.max(line.y + line.h, bit.y + bit.h);
			line.x = Math.min(line.x, bit.x);
			line.y = Math.min(line.y, bit.y);
			line.w = right - line.x;
			line.h = bottom - line.y;
		} else {
			lines.push({ ...bit, bits: [bit] });
		}
	}
	return lines;
}
const sameLevel = (a: Bit, b: Bit): boolean => Math.abs(a.y + a.h / 2 - b.y - b.h / 2) < 0.5 * Math.min(a.h, b.h);
function textOfLine(line: Line): string {
	let text = '';
	let end = 0;
	for (const bit of line.bits) {
		const gap = bit.x - end;
		if (
			text &&
			gap > (LETTER.test(text[text.length - 1]) && LETTER.test(bit.str[0]) ? 0.45 : 0.18) * bit.h &&
			!/\s$/.test(text) &&
			!/^\s/.test(bit.str)
		) {
			text += ' ';
		}
		text += bit.str;
		end = bit.x + bit.w;
	}
	return text.trimEnd();
}
/** Columns are read one after the other, what stands above all of them first. */
function readingOrder(lines: Line[], depth = 0): Line[] {
	if (lines.length < 2 || depth > 60) {
		return lines;
	}
	const widestGap = (start: 'x' | 'y', extent: 'w' | 'h'): { at: number; gap: number } => {
		const sorted = [...lines].sort((a, b) => a[start] - b[start]);
		let end = sorted[0][start] + sorted[0][extent];
		let best = { at: 0, gap: -Infinity };
		for (const line of sorted.slice(1)) {
			const gap = line[start] - end;
			if (gap > best.gap) {
				best = { at: line[start], gap };
			}
			end = Math.max(end, line[start] + line[extent]);
		}
		return best;
	};
	const middleHeight = [...lines].sort((a, b) => a.h - b.h)[lines.length >> 1].h;
	const columnGap = widestGap('x', 'w');
	if (columnGap.gap > 0.8 * middleHeight) {
		return [
			...readingOrder(
				lines.filter(line => line.x < columnGap.at),
				depth + 1,
			),
			...readingOrder(
				lines.filter(line => line.x >= columnGap.at),
				depth + 1,
			),
		];
	}
	const rowGap = widestGap('y', 'h');
	if (rowGap.gap > 0) {
		return [
			...readingOrder(
				lines.filter(line => line.y < rowGap.at),
				depth + 1,
			),
			...readingOrder(
				lines.filter(line => line.y >= rowGap.at),
				depth + 1,
			),
		];
	}
	return [...lines].sort((a, b) => a.y - b.y || a.x - b.x);
}
/** Pieces of text put together as one reads them. A file usually has them in that order; when its lines jump up and down the page they are put in order by where they stand. */
export function arrange(bits: Bit[]): string {
	let last: Line | undefined;
	let lines: Line[] = [];
	for (const bit of bits) {
		if (!bit.str) {
			continue;
		}
		if (last && sameLevel(last, bit) && bit.x > last.x + last.w - 0.5 * bit.h) {
			last.bits.push(bit);
			last.w = bit.x + bit.w - last.x;
			last.y = Math.min(last.y, bit.y);
			last.h = Math.max(last.h, bit.y + bit.h - last.y);
		} else {
			last = { ...bit, bits: [bit] };
			lines.push(last);
		}
	}
	const jumps = lines.filter((line, index) => {
		const above = lines[index - 1];
		return (
			above &&
			line.y + line.h * 0.5 < above.y &&
			Math.min(above.x + above.w, line.x + line.w) - Math.max(above.x, line.x) > 0.3 * Math.min(above.w, line.w)
		);
	}).length;
	if (jumps > Math.max(1, lines.length * 0.08)) {
		lines = readingOrder(
			join(
				[...bits].sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2 || a.x - b.x),
				(line, bit) => sameLevel(line, bit) && bit.x > line.x + line.w - 0.5 * bit.h && bit.x < line.x + line.w + 1.6 * bit.h,
			),
		);
	}
	let text = '';
	for (const [index, line] of lines.entries()) {
		const above = lines[index - 1];
		const lineText = textOfLine(line);
		text += above ? `\n${line.y - above.y - above.h > 1.1 * Math.min(above.h, line.h) && lineText ? '\n' : ''}${lineText}` : lineText;
	}
	return text.trim();
}
