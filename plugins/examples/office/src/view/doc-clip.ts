import { Fragment, Mark, Node, ResolvedPos, Slice } from 'prosemirror-model';
import { Selection, Transaction } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { makeTable, textIn } from '../word/edit';
import { packClipboard, unpackClipboard } from './clip';
import { addPicture } from './doc-picture';
import type { Page } from './document';
import { call, reportProblem, t } from './kit';

/** Puts what is selected on the clipboard, and takes it out of the text if it is cut. */
export function copySelection(page: Page, event: ClipboardEvent, isCut: boolean): void {
	const { state } = page.view;
	event.preventDefault();
	if (state.selection.empty || !event.clipboardData) {
		return;
	}
	const content = withoutTable(state.selection.content());
	event.clipboardData.setData('text/html', packClipboard(content, page.looks, page.start.key, page.start.uri));
	event.clipboardData.setData(
		'text/plain',
		state.selection instanceof CellSelection
			? rowsText(content)
			: textIn(state.doc, state.selection.from, state.selection.to).replace(/\ufffc/g, ''),
	);
	if (isCut && !page.isReadonly) {
		page.view.dispatch(state.tr.deleteSelection().scrollIntoView());
	}
}
/** Without the table around a piece that lies in one cell. */
function withoutTable(slice: Slice): Fragment {
	let { content, openStart, openEnd } = slice;
	while (openStart > 1 && openEnd > 1 && content.childCount === 1 && content.firstChild!.type.name !== 'para') {
		content = content.firstChild!.content;
		openStart--;
		openEnd--;
	}
	return content;
}
function rowsText(content: Fragment): string {
	const lines: string[] = [];
	content.descendants(node => {
		if (node.type.name === 'row') {
			const cells: string[] = [];
			node.forEach(cell => cells.push(textIn(cell).replace(/\s*\n\s*/g, ' ')));
			lines.push(cells.join('\t'));
			return false;
		}
		return true;
	});
	return lines.join('\n');
}

/** Puts in what was pasted or dropped: pictures, or text with or without its looks. */
export function pasteData(page: Page, data: DataTransfer | null): void {
	if (!data || page.isReadonly) {
		return;
	}
	const html = data.getData('text/html');
	const text = data.getData('text/plain');
	const pictures = [...data.files].filter(file => file.type.startsWith('image/'));
	if (pictures.length && !text.trim()) {
		void (async () => {
			for (const file of pictures) {
				try {
					await addPicture(page, file, file.name);
				} catch (error) {
					reportProblem(error);
				}
			}
		})();
		return;
	}
	insert(page, html, text);
}
/** The same from a menu, where the page has to ask for the clipboard. */
export async function pasteFromMenu(page: Page): Promise<void> {
	let html = '';
	let text = '';
	try {
		for (const item of await navigator.clipboard.read()) {
			const pictureType = item.types.find(type => type.startsWith('image/'));
			if (item.types.includes('text/html')) {
				html = await (await item.getType('text/html')).text();
			}
			if (item.types.includes('text/plain')) {
				text = await (await item.getType('text/plain')).text();
			}
			if (pictureType && !html && !text) {
				await addPicture(page, await item.getType(pictureType));
				return;
			}
		}
	} catch {
		text = await call<string>('paste');
	}
	insert(page, html, text);
}

function insert(page: Page, html: string, text: string): void {
	const { storedMarks } = page.view.state;
	const { nodes, lost: lostCount } = unpackClipboard(
		html,
		text,
		page.schema,
		page.looks,
		page.paperHere(),
		page.main.state.doc,
		page.start.key,
		page.start.uri,
	);
	if (lostCount) {
		page.hints.show('lost', t('document.pasteLost', lostCount), []);
	}
	if (!nodes.length) {
		return;
	}
	page.edit(tr => {
		if (!tr.selection.empty) {
			tr.deleteSelection();
		}
		const isPlain = !html;
		const blocks = blocksOf(page, nodes);
		const { $from } = tr.selection;
		insertBlocks(page, tr, isPlain ? blocks.map(block => inLookAt($from, block, storedMarks)) : blocks, isPlain);
	});
}
/** What was unpacked as whole blocks: loose text gets a paragraph, a loose row a table, and a loose cell gives what is in it. */
function blocksOf(page: Page, nodes: readonly Node[]): Node[] {
	const { schema, looks } = page;
	return nodes.every(node => node.isInline)
		? [schema.nodes.para.create(null, nodes)]
		: nodes.map(node =>
				node.type.name === 'row'
					? schema.nodes.table.create({ tblpr: makeTable(schema, looks, page.paperHere(), 1, 1).attrs.tblpr }, node)
					: node.type.name === 'cell'
						? node.content.firstChild!
						: node,
			);
}
/** A paragraph of plain text with the look that typing at this place would have. */
function inLookAt($from: ResolvedPos, para: Node, storedMarks: readonly Mark[] | null): Node {
	const runMarks = (storedMarks ?? $from.marks()).filter(mark => mark.type.name === 'run');
	const { schema } = para.type;
	return schema.nodes.para.create(
		{ ppr: $from.parent.attrs.ppr },
		runMarks.length ? Fragment.fromArray(para.content.content.map(child => child.mark(runMarks))) : para.content,
	);
}
/** One paragraph goes into the line, more take the place of an empty one or part the one they are put in. */
function insertBlocks(page: Page, tr: Transaction, blocks: Node[], isPlain: boolean): void {
	const first = blocks[0];
	const last = blocks[blocks.length - 1];
	const { $from } = tr.selection;
	if (blocks.length === 1 && first.type.name === 'para') {
		const { content } = first;
		tr.replaceWith(tr.selection.from, tr.selection.to, content);
		tr.setSelection(
			Selection.near(
				tr.doc.resolve(tr.mapping.maps.length ? Math.min(tr.doc.content.size, $from.pos + content.size) : $from.pos),
				-1,
			),
		);
		tr.scrollIntoView();
		return;
	}
	if (!$from.parent.content.size && $from.parent.type.name === 'para') {
		const at = $from.before();
		const needsPara = last.type.name !== 'para' && $from.index(-1) === $from.node(-1).childCount - 1;
		tr.replaceWith(at, $from.after(), needsPara ? [...blocks, page.schema.nodes.para.create()] : blocks);
		const end = at + blocks.reduce((total, node) => total + node.nodeSize, 0);
		tr.setSelection(Selection.near(tr.doc.resolve(end), -1)).scrollIntoView();
		return;
	}
	tr.replaceSelection(
		new Slice(
			Fragment.fromArray(blocks),
			first.type.name === 'para' && (isPlain || !first.attrs.ppr) ? 1 : 0,
			last.type.name === 'para' ? 1 : 0,
		),
	).scrollIntoView();
}
