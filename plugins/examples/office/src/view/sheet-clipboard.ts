import type { Grid } from './sheet';
import { ask, call, reportProblem, keyText, menu, t, tell } from './kit';
import { isOneCell, MAX_COLS, MAX_ROWS } from './sheet-areas';

export async function copy(grid: Grid, cut: boolean): Promise<void> {
	if (grid.ranges.length > 1) {
		reportProblem(t('sheet.oneRange'));
		return;
	}
	const sheetId = grid.id;
	const area = grid.range;
	try {
		const clip = await ask<{ text: string; html: string }>('clip', { s: sheetId, area });
		grid.copied = { s: sheetId, area, cut: cut && !grid.file.readonly, text: clip.text };
		grid.painter.draw();
		try {
			await navigator.clipboard.write([
				new ClipboardItem({
					'text/plain': new Blob([clip.text], { type: 'text/plain' }),
					'text/html': new Blob([clip.html], { type: 'text/html' }),
				}),
			]);
		} catch {
			tell('copy', clip.text);
		}
	} catch (error) {
		reportProblem(error);
	}
}
type PasteKind = 'values' | 'formats' | 'formulas';
export async function paste(grid: Grid, text: string, what?: PasteKind, turned = false): Promise<void> {
	const copied = grid.copied;
	const isOwn = copied && copied.text.replace(/\r/g, '') === text.replace(/\r/g, '').replace(/\n$/, '');
	const range = grid.range;
	if (copied && isOwn) {
		await pasteCopied(grid, copied, what, turned);
		return;
	}
	if (!text || (!what && grid.things.paste(text))) {
		return;
	}
	const rows = parseRows(text);
	const width = Math.max(...rows.map(row => row.length));
	const pasted = turned
		? Array.from({ length: width }, (_, col) => rows.map(row => row[col] ?? ''))
		: rows.length === 1 && width === 1 && !isOneCell(range) && (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1) < 100000
			? Array.from({ length: range.r2 - range.r1 + 1 }, () => Array.from({ length: range.c2 - range.c1 + 1 }, () => rows[0][0]))
			: rows.map(row => Array.from({ length: width }, (_, col) => row[col] ?? ''));
	await grid.run({ t: 'paste', s: grid.id, r: range.r1, c: range.c1, rows: pasted, lang: grid.file.lang });
	grid.select({
		r1: range.r1,
		c1: range.c1,
		r2: Math.min(MAX_ROWS - 1, range.r1 + pasted.length - 1),
		c2: Math.min(MAX_COLS - 1, range.c1 + pasted[0].length - 1),
	});
}
/** Puts in what was copied here, with its looks and formulas; into a bigger selection as often as it fits. */
async function pasteCopied(grid: Grid, copied: NonNullable<Grid['copied']>, what: PasteKind | undefined, turned: boolean): Promise<void> {
	const range = grid.range;
	const height = copied.area.r2 - copied.area.r1 + 1;
	const width = copied.area.c2 - copied.area.c1 + 1;
	const rangeHeight = range.r2 - range.r1 + 1;
	const rangeWidth = range.c2 - range.c1 + 1;
	const times =
		!copied.cut &&
		!turned &&
		(rangeHeight > height || rangeWidth > width) &&
		rangeHeight % height === 0 &&
		rangeWidth % width === 0 &&
		rangeHeight < MAX_ROWS &&
		rangeWidth < MAX_COLS
			? { r: rangeHeight / height, c: rangeWidth / width }
			: undefined;
	const stillCopied = copied.cut ? undefined : copied;
	if (turned) {
		await grid.run({ t: 'flip', from: copied.s, area: copied.area, s: grid.id, r: range.r1, c: range.c1, what });
		grid.copied = stillCopied;
		grid.select({
			r1: range.r1,
			c1: range.c1,
			r2: Math.min(MAX_ROWS - 1, range.r1 + width - 1),
			c2: Math.min(MAX_COLS - 1, range.c1 + height - 1),
		});
		return;
	}
	await grid.run({
		t: 'copy',
		from: copied.s,
		area: copied.area,
		s: grid.id,
		r: range.r1,
		c: range.c1,
		cut: copied.cut && !what,
		what,
		times,
	});
	grid.copied = stillCopied;
	if (height < MAX_ROWS && width < MAX_COLS) {
		grid.select({
			r1: range.r1,
			c1: range.c1,
			r2: Math.min(MAX_ROWS - 1, range.r1 + height * (times?.r ?? 1) - 1),
			c2: Math.min(MAX_COLS - 1, range.c1 + width * (times?.c ?? 1) - 1),
		});
	}
}
/** Text with tabs between the cells, as other programs copy it; a cell with line ends in it stands in quotes. */
function parseRows(text: string): string[][] {
	const rows: string[][] = [[]];
	let start = 0;
	const source = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
	while (start <= source.length) {
		let value = '';
		if (source[start] === '"') {
			let index = start + 1;
			for (; index < source.length; index++) {
				if (source[index] === '"') {
					if (source[index + 1] === '"') {
						value += '"';
						index++;
						continue;
					}
					break;
				}
				value += source[index];
			}
			if (index < source.length && (index + 1 === source.length || /[\t\n]/.test(source[index + 1]))) {
				start = index + 1;
			} else {
				value = '';
				const end = /[\t\n]|$/.exec(source.slice(start))!.index + start;
				value = source.slice(start, end);
				start = end;
			}
		} else {
			const match = /[\t\n]/.exec(source.slice(start, start + 40000));
			const end = match ? match.index + start : source.length;
			value = source.slice(start, end);
			start = end;
		}
		rows[rows.length - 1].push(value);
		if (start >= source.length) {
			break;
		}
		if (source[start] === '\n') {
			rows.push([]);
		}
		start++;
	}
	return rows;
}
/** The kinds of pasting, at a point. */
export function pasteMenu(grid: Grid, at: { x: number; y: number }): void {
	const isForeign = !grid.copied;
	const paster =
		(what?: PasteKind, turned = false) =>
		() =>
			void pasteClipboard(grid, what, turned);
	menu(
		[
			{ text: t('sheet.pasteValues'), key: keyText('Ctrl+Shift+V'), act: paster('values') },
			{ text: t('sheet.pasteFormulas'), off: isForeign, act: paster('formulas') },
			{ text: t('sheet.pasteFormats'), off: isForeign, act: paster('formats') },
			'-',
			{ text: t('sheet.pasteTurned'), icon: 'rotate', act: paster(undefined, true) },
			{ text: t('sheet.pasteTurnedValues'), act: paster('values', true) },
		],
		at,
		() => grid.editor.cellField.focus(),
	);
}
export async function pasteClipboard(grid: Grid, what?: PasteKind, turned = false): Promise<void> {
	let text = '';
	try {
		text = await navigator.clipboard.readText();
	} catch {
		text = await call<string>('paste');
	}
	await paste(grid, text, what, turned);
}
