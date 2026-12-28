import { Node } from 'prosemirror-model';
import { TableMap } from 'prosemirror-tables';
import { Transform } from 'prosemirror-transform';
import { refuse } from '../core/refuse';
import { DOCUMENT_ACTIONS, notesOf, paragraphText, UNRECORDED } from './deeds';
import type { Media } from './docx';
import { differ } from './edit';
import { Action, Edit, EditContext } from './edit-context';
import { Looks } from './looks';
import { storeOf } from './schema';
import type { Paper } from './section';
import { TEXT_ACTIONS } from './text-actions';
import { By, record } from './track';

const ACTIONS: Record<string, Action> = { ...TEXT_ACTIONS, ...DOCUMENT_ACTIONS };

/** The agent's edits as one change of the document, with the pictures it brings. Paragraph numbers are the ones it was given before any of them. While changes are recorded, what it does to the text is so too. */
export function plan(doc: Node, looks: Looks, paper: Paper, input: Edit, by: By, track: boolean): { tr: Transform; media: Media } {
	const edits = Array.isArray(input.edits) ? (input.edits as Edit[]) : refuse('edits is missing');
	const context = new EditContext(doc, looks, paper, by);
	const { result } = context;
	for (const edit of edits) {
		const name = String(edit.action);
		const isTracked = (storeOf(result.doc).attrs.set as { track?: boolean }).track ?? track;
		const tr = isTracked && !UNRECORDED.test(name) ? new Transform(result.doc) : result;
		context.tr = tr;
		const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : refuse(`there is no action ${name}`);
		action(context, edit);
		if (tr !== result) {
			record(name === 'set_text' ? smallest(tr) : tr, result, by);
		}
	}
	result.doc.check();
	return { tr: result, media: context.media };
}
/** The same change with no more in it than what is another text. */
const smallest = (tr: Transform): Transform => {
	const difference = differ(tr.before, tr.doc);
	const result = new Transform(tr.before);
	return difference ? result.replace(difference.from, difference.a, tr.doc.slice(difference.from, difference.b)) : result;
};

/** A line for each paragraph of a range, with its number and what it is. */
export function lines(doc: Node, looks: Looks, from: number, to: number, limit: number): string {
	const rows: string[] = [];
	const counted = { pic: 0 };
	const notes = notesOf(doc);
	let number = 0;
	let table = 0;
	let length = 0;
	let firstLeftOut = 0;
	const listCounters = new Map<string, number[]>();
	const visit = (node: Node, where: string) =>
		node.forEach(child => {
			if (child.type.name === 'store') {
				return;
			}
			if (child.type.name === 'para') {
				number++;
				const look = looks.para(child.attrs.ppr as string);
				const label = look.num && looks.label(listCounters, look.num)?.text;
				const text = paragraphText(child, counted, notes);
				if (number < from || number > to) {
					return;
				}
				const style = look.style && looks.styles[look.style]?.name;
				const line = `${number}${where}${style && look.style !== looks.sheet.normal ? ` [${style}]` : ''}${label ? ` ${'  '.repeat(look.num!.level)}${label}` : ''}\t${text}`;
				if (length + line.length > limit) {
					firstLeftOut ||= number;
					return;
				}
				length += line.length + 1;
				rows.push(line);
				return;
			}
			if (child.type.name === 'table') {
				table++;
				const tableNumber = table;
				const map = TableMap.get(child);
				let rowNumber = 0;
				let offset = 0;
				if (number + 1 <= to && number + 1 >= from) {
					rows.push(`-- table ${tableNumber}: ${map.height} rows, ${map.width} columns --`);
				}
				child.forEach(row => {
					rowNumber++;
					row.forEach((cell, index) => {
						visit(cell, ` (table ${tableNumber} r${rowNumber} c${map.findCell(offset + 1 + index).left + 1})`);
					});
					offset += row.nodeSize;
				});
				return;
			}
			if (child.type.name === 'other') {
				if (child.attrs.text && number >= from && number <= to) {
					rows.push(`-- ${String(child.attrs.text).slice(0, 200)} (cannot be edited here) --`);
				}
				return;
			}
			visit(child, where);
		});
	visit(doc, '');
	return `${rows.join('\n')}${firstLeftOut ? `\n(paragraphs ${firstLeftOut} to ${Math.min(to, number)} left out, ask for them with from and to)` : ''}`;
}
