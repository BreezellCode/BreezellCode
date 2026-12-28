import { Mark, Node, Schema } from 'prosemirror-model';
import type { Paper } from './section';
import { inList, changeLetters, changeParagraph, LetterChange, makeTable, newList } from './edit';
import { Looks } from './looks';

let nextLinkId = 1e9;
/** Paragraphs from the simple Markdown an agent writes: headings, lists, tables, quotes, bold, italic, links. */
export function fromMarkdown(text: string, schema: Schema, looks: Looks, paper: Paper, doc: Node, takenLists: number[]): Node[] {
	const { para } = schema.nodes;
	const nodes: Node[] = [];
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	const style = (name: string) => {
		const found = looks.named(name);
		return found ? changeParagraph('', { style: found.id }, looks) : '';
	};
	let list: { kind: 'bullet' | 'number'; id: number } | undefined;
	let heldLines: string[] = [];
	const flush = () => {
		if (heldLines.length) {
			nodes.push(para.create(null, inlineOf(heldLines.join('\n'), schema)));
			heldLines = [];
		}
	};
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (!line.trim()) {
			flush();
			if (!/^\s*([-*+]|\d+[.)])\s/.test(lines[index + 1] ?? '')) {
				list = undefined;
			}
			continue;
		}
		const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
		const item = /^(\s*)(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line);
		const quote = /^>\s?(.*)$/.exec(line);
		if (heading) {
			flush();
			list = undefined;
			nodes.push(para.create({ ppr: style(`heading ${heading[1].length}`) }, inlineOf(heading[2], schema)));
			continue;
		}
		if (item) {
			flush();
			const kind = item[2] ? ('bullet' as const) : ('number' as const);
			const level = Math.min(8, Math.floor(item[1].replace(/\t/g, '    ').length / 2));
			if (!list || (list.kind !== kind && level === 0)) {
				const id = newList(doc, looks, kind, takenLists);
				takenLists.push(id);
				list = { kind, id };
			}
			nodes.push(para.create({ ppr: inList('', list.id, level) }, inlineOf(item[3], schema)));
			continue;
		}
		list = undefined;
		if (quote) {
			flush();
			nodes.push(para.create({ ppr: style('quote') }, inlineOf(quote[1], schema)));
			continue;
		}
		if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line) && !heldLines.length) {
			continue;
		}
		if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[index + 1] ?? '')) {
			flush();
			const splitCells = (row: string) =>
				row
					.trim()
					.replace(/^\||\|$/g, '')
					.split(/(?<!\\)\|/)
					.map(cell => cell.trim().replace(/\\\|/g, '|'));
			const rows = [splitCells(line)];
			let end = index + 2;
			for (; end < lines.length && lines[end].includes('|'); end++) {
				rows.push(splitCells(lines[end]));
			}
			index = end - 1;
			nodes.push(
				makeTable(schema, looks, paper, rows.length, rows[0].length, (row, col) =>
					inlineOf(rows[row][col] ?? '', schema, row === 0 ? { bold: true } : {}),
				),
			);
			continue;
		}
		heldLines.push(line.trim());
	}
	flush();
	return nodes;
}
export function inlineOf(text: string, schema: Schema, base: LetterChange = {}): Node[] {
	const nodes: Node[] = [];
	const addText = (text: string, look: LetterChange, marks: Mark[]) => {
		text.split('\n').forEach((line, index) => {
			const rpr = changeLetters('', look, {});
			const allMarks = rpr ? [...marks, schema.marks.run.create({ rpr })] : marks;
			if (index) {
				nodes.push(schema.nodes.br.create(null, null, allMarks));
			}
			if (line) {
				nodes.push(schema.text(line.replace(/\\([\\*_[\]`|#])/g, '$1'), allMarks));
			}
		});
	};
	const parse = (text: string, look: LetterChange, marks: Mark[]) => {
		const pattern =
			/\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*|(?<![*\w])\*(?=[^\s*])([^*\n]+?)(?<=\S)\*(?![*\w])|~~(?=\S)([^~]+?)~~|\[([^\]\n]+)\]\(((?:https?|mailto):[^)\s]+|#[^)\s]+)\)/g;
		let at = 0;
		for (const match of text.matchAll(pattern)) {
			addText(text.slice(at, match.index), look, marks);
			if (match[1]) {
				parse(match[1], { ...look, bold: true }, marks);
			} else if (match[2]) {
				parse(match[2], { ...look, italic: true }, marks);
			} else if (match[3]) {
				parse(match[3], { ...look, strike: true }, marks);
			} else {
				addText(match[4], { ...look, color: '#0563c1', under: true }, [
					...marks,
					schema.marks.hold.create({ id: nextLinkId++, kind: 'link', href: match[5] }),
				]);
			}
			at = match.index + match[0].length;
		}
		addText(text.slice(at), look, marks);
	};
	parse(text, base, []);
	return nodes;
}
