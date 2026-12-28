/** Cuts a text at separators or at fixed places. */
export function pieces(text: string, op: { by: string; join?: boolean; quote?: boolean; widths?: readonly number[] }): string[] {
	if (op.widths) {
		const edges = [0, ...op.widths, Infinity];
		return edges.slice(1).map((e, i) => text.slice(edges[i], e).trim());
	}
	const parts: string[] = [];
	let current = '';
	let inQuotes = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (op.quote !== false && char === '"' && (inQuotes || !current)) {
			if (inQuotes && text[i + 1] === '"') {
				current += '"';
				i++;
			} else {
				inQuotes = !inQuotes;
			}
			continue;
		}
		if (!inQuotes && op.by.includes(char)) {
			if (!op.join || current || (!parts.length && i === 0)) {
				parts.push(current);
			}
			current = '';
			continue;
		}
		current += char;
	}
	if (current || !op.join) {
		parts.push(current);
	}
	return parts;
}
