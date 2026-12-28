import { Fragment, Mark, Node, Schema } from 'prosemirror-model';
import type { Paper } from '../word/section';
import { copyOf, inList, changeParagraph, makeTable, newList, rprOf } from '../word/edit';
import { parsedProperties, Looks, paraLook, patch, RunLook } from '../word/looks';
import { HtmlReader } from './clip-html';

const escapeHtml = (text: string): string =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cssOf = (look: RunLook): string =>
	[
		look.bold && 'font-weight:bold',
		look.italic && 'font-style:italic',
		((look.under && look.under !== 'none') || look.strike) &&
			`text-decoration:${[look.under && look.under !== 'none' ? 'underline' : '', look.strike ? 'line-through' : ''].join(' ').trim()}`,
		look.color && look.color !== 'auto' && `color:${look.color}`,
		look.back && look.back !== 'none' && `background:${look.back}`,
		look.size && `font-size:${look.size}pt`,
		look.font && `font-family:'${look.font.replace(/['"\\;<>]/g, '')}'`,
		look.raise && `vertical-align:${look.raise}`,
	]
		.filter(Boolean)
		.join(';');
/** Paragraphs and tables as HTML for other programs. */
export function toHtml(content: Fragment, looks: Looks): string {
	const inlineHtml = (para: Node, ppr: string) => {
		let html = '';
		para.forEach(node => {
			const link = node.marks.find(mark => mark.type.name === 'hold' && mark.attrs.kind === 'link')?.attrs.href as string | undefined;
			let text = node.isText
				? escapeHtml(node.text!).replace(/\t/g, '&emsp;')
				: node.type.name === 'br'
					? '<br>'
					: node.type.name === 'bit' && node.attrs.kind !== 'del'
						? escapeHtml(node.attrs.text as string)
						: '';
			if (!text) {
				return;
			}
			const style = cssOf(looks.full(ppr, rprOf(node.marks)));
			if (style && node.isText) {
				text = `<span style="${style}">${text}</span>`;
			}
			html += link && !link.startsWith('#') ? `<a href="${escapeHtml(link)}">${text}</a>` : text;
		});
		return html;
	};
	let result = '';
	let openLists: string[] = [];
	const closeLists = (level: number) => {
		while (openLists.length > level) {
			result += `</${openLists.pop()}>`;
		}
	};
	const add = (node: Node) => {
		if (node.type.name === 'para') {
			const ppr = node.attrs.ppr as string;
			const look = looks.para(ppr);
			if (look.num) {
				const tag = looks.level(look.num.id, look.num.level)?.format === 'bullet' ? 'ul' : 'ol';
				closeLists(look.num.level + 1);
				if (openLists.length === look.num.level + 1 && openLists[look.num.level] !== tag) {
					closeLists(look.num.level);
				}
				while (openLists.length <= look.num.level) {
					openLists.push(tag);
					result += `<${tag}>`;
				}
				result += `<li>${inlineHtml(node, ppr)}</li>`;
				return;
			}
			closeLists(0);
			const tag = look.outline !== undefined && look.outline < 6 ? `h${look.outline + 1}` : 'p';
			result += `<${tag}${look.align ? ` style="text-align:${look.align}"` : ''}>${inlineHtml(node, ppr) || '<br>'}</${tag}>`;
			return;
		}
		closeLists(0);
		if (node.type.name === 'table') {
			result += `<table border="1" style="border-collapse:collapse">${childrenHtml(node)}</table>`;
		} else if (node.type.name === 'row') {
			result += `<tr>${childrenHtml(node)}</tr>`;
		} else if (node.type.name === 'cell') {
			result += `<td${node.attrs.colspan > 1 ? ` colspan="${node.attrs.colspan}"` : ''}${node.attrs.rowspan > 1 ? ` rowspan="${node.attrs.rowspan}"` : ''}>${childrenHtml(node)}</td>`;
		} else if (node.isText || node.isInline) {
			result += escapeHtml(node.text ?? '');
		} else {
			node.forEach(add);
		}
	};
	const childrenHtml = (node: Node) => {
		const outer = [result, openLists] as const;
		result = '';
		openLists = [];
		node.forEach(add);
		closeLists(0);
		const inner = result;
		[result, openLists] = outer as [string, string[]];
		return inner;
	};
	content.forEach(add);
	closeLists(0);
	return result;
}

interface Piece {
	key: string;
	uri: string;
	styles: Record<string, string>;
	lists: Record<number, 'bullet' | 'number'>;
	content: unknown;
}
/** The same piece as the plugin itself understands it, hidden in the HTML. */
export function packClipboard(content: Fragment, looks: Looks, key: string, uri: string): string {
	const styles: Record<string, string> = {};
	const lists: Record<number, 'bullet' | 'number'> = {};
	content.descendants(node => {
		if (node.type.name === 'para') {
			const look = looks.para(node.attrs.ppr as string);
			if (look.style) {
				styles[look.style] = looks.styles[look.style]?.name ?? '';
			}
			if (look.num) {
				lists[look.num.id] = looks.level(look.num.id, 0)?.format === 'bullet' ? 'bullet' : 'number';
			}
		}
		return true;
	});
	return `<div data-office="${escapeHtml(JSON.stringify({ key, uri, styles, lists, content: content.toJSON() } satisfies Piece))}">${toHtml(content, looks)}</div>`;
}

/** What is on the clipboard, as nodes of this document. `lost` counts pictures and other things that could not come along. */
export function unpackClipboard(
	html: string,
	plain: string,
	schema: Schema,
	looks: Looks,
	paper: Paper,
	doc: Node,
	key: string,
	uri: string,
): { nodes: Node[]; lost: number } {
	if (html) {
		const parsed = new DOMParser().parseFromString(html, 'text/html');
		const packed = parsed.querySelector('[data-office]')?.getAttribute('data-office');
		if (packed) {
			try {
				const piece = JSON.parse(packed) as Piece;
				if (piece.key === key) {
					const content = Fragment.fromJSON(schema, piece.content);
					if (piece.uri === uri) {
						const points = new Set<string>();
						doc.descendants(node => {
							if (node.type.name === 'point' || node.type.name === 'bit') {
								points.add(node.attrs.xml as string);
							}
							return true;
						});
						return { nodes: [...copyOf(content, xml => points.has(xml)).content], lost: 0 };
					}
					return adopt(content, piece, schema, looks, paper, doc);
				}
			} catch {
				/* read it as HTML */
			}
		}
		const read = new HtmlReader(parsed.body, schema, looks, paper, doc).readAll();
		if (read.nodes.length) {
			return read;
		}
	}
	return {
		nodes: plain
			.replace(/\r\n?/g, '\n')
			.replace(/\n$/, '')
			.split('\n')
			.map(line => schema.nodes.para.create(null, line ? schema.text(line) : null)),
		lost: 0,
	};
}
/** A piece of another document: its styles are found by name, lists begin anew, and what belongs to that file stays there. */
function adopt(content: Fragment, piece: Piece, schema: Schema, looks: Looks, paper: Paper, doc: Node): { nodes: Node[]; lost: number } {
	let lost = 0;
	const listIds = new Map<number, number>();
	const takenIds: number[] = [];
	const adopted = (content: Fragment): Node[] => {
		const nodes: Node[] = [];
		content.forEach(node => {
			const marks = node.marks.flatMap((mark): Mark[] =>
				mark.type.name !== 'hold'
					? [
							schema.marks.run.create({
								rpr: patch(mark.attrs.rpr as string, { rStyle: null, rPrChange: null, ins: null, del: null }, 'r'),
							}),
						]
					: mark.attrs.kind === 'link' && !(mark.attrs.href as string).startsWith('#')
						? [schema.marks.hold.create({ ...mark.attrs, open: '', close: '' })]
						: [],
			);
			switch (node.type.name) {
				case 'point':
					return;
				case 'pic':
				case 'other':
					lost++;
					return;
				case 'bit':
					if (node.attrs.kind === 'page' || node.attrs.kind === 'column') {
						nodes.push(node.mark(marks));
					} else if (node.attrs.kind !== 'del' && node.attrs.text) {
						nodes.push(schema.text(node.attrs.text as string, marks));
					} else {
						lost++;
					}
					return;
				case 'wrap':
					nodes.push(...adopted(node.content));
					return;
				case 'para': {
					let ppr = patch(node.attrs.ppr as string, { sectPr: null, pPrChange: null, rPr: null }, 'p');
					const look = paraLook(parsedProperties(ppr));
					if (look.style) {
						const style = looks.named(piece.styles[look.style] ?? '');
						ppr = patch(ppr, { pStyle: null }, 'p');
						if (style) {
							ppr = changeParagraph(ppr, { style: style.id }, looks);
						}
					}
					if (look.num) {
						ppr = patch(ppr, { numPr: null }, 'p');
						if (look.num.id > 0) {
							let id = listIds.get(look.num.id);
							if (id === undefined) {
								id = newList(doc, looks, piece.lists[look.num.id] ?? 'bullet', takenIds);
								takenIds.push(id);
								listIds.set(look.num.id, id);
							}
							ppr = inList(ppr, id, look.num.level);
						}
					}
					nodes.push(schema.nodes.para.create({ ppr }, adopted(node.content)));
					return;
				}
				case 'table': {
					const table = makeTable(schema, looks, paper, 1, 1);
					nodes.push(schema.nodes.table.create({ ...table.attrs, odd: node.attrs.odd }, adopted(node.content)));
					return;
				}
				case 'row':
				case 'cell':
					nodes.push(node.type.create({ ...node.attrs, src: -1, pre: '', post: '', below: [], trpr: '' }, adopted(node.content)));
					return;
				default:
					nodes.push(node.isText ? node.mark(marks) : node.type.create(node.attrs, null, marks));
			}
		});
		return nodes;
	};
	return { nodes: adopted(content), lost };
}
