/** Widths of the signs from space to ~ in thousandths of the size, as in Helvetica and its like. */
const WIDTHS = [
	278,
	278,
	355,
	556,
	556,
	889,
	667,
	191,
	333,
	333,
	389,
	584,
	278,
	333,
	278,
	278,
	...new Array<number>(10).fill(556),
	278,
	278,
	584,
	584,
	584,
	556,
	1015,
	667,
	667,
	722,
	722,
	667,
	611,
	778,
	722,
	278,
	500,
	667,
	556,
	833,
	722,
	778,
	667,
	778,
	722,
	667,
	611,
	722,
	667,
	944,
	667,
	667,
	611,
	278,
	278,
	278,
	469,
	556,
	333,
	556,
	556,
	500,
	556,
	556,
	278,
	556,
	556,
	222,
	222,
	500,
	222,
	833,
	556,
	556,
	556,
	556,
	333,
	500,
	278,
	556,
	500,
	722,
	500,
	500,
	500,
	334,
	260,
	334,
	584,
];
/** About how wide a line of text is, where nothing can measure it (a worker has no fonts). */
export function textWidth(text: string, size: number, bold = false): number {
	let width = 0;
	for (const char of text) {
		const code = char.codePointAt(0)!;
		width +=
			code < 32
				? 0
				: code < 127
					? WIDTHS[code - 32]
					: code < 0x300
						? 556
						: code < 0x1100
							? 600
							: code >= 0x2010 && code < 0x2e80
								? 700
								: 1000;
	}
	return ((width * size) / 1000) * (bold ? 1.06 : 1);
}
/** Text cut into lines of at most `max`, between words and between signs of Chinese and Japanese. */
export function wrapToWidth(text: string, size: number, max: number, bold = false): string[] {
	const lines: string[] = [];
	for (const paragraph of text.split('\n')) {
		if (textWidth(paragraph, size, bold) <= max) {
			lines.push(paragraph);
			continue;
		}
		let line = '';
		for (const piece of paragraph.match(
			/[\u2e80-\u9fff\uac00-\ud7a3\uff00-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7a3\uff00-\uffef]+\s*|\s+/g,
		) ?? []) {
			if (line && textWidth((line + piece).trimEnd(), size, bold) > max) {
				lines.push(line.trimEnd());
				line = piece.trimStart();
			} else {
				line += piece;
			}
		}
		lines.push(line.trimEnd());
	}
	return lines;
}
/** The text, shortened with an ellipsis when it is too long. */
export function cutToWidth(text: string, size: number, max: number, bold = false): string {
	if (textWidth(text, size, bold) <= max) {
		return text;
	}
	let length = text.length;
	while (length > 1 && textWidth(text.slice(0, length), size, bold) + size > max) {
		length--;
	}
	return `${text.slice(0, length)}…`;
}
