import type { Grid } from './sheet';
import { ask, command, keepTypingInField, hasMainKey, sentEditsDone } from './kit';
import { copy, paste, pasteClipboard } from './sheet-clipboard';
import { MAX_COLS, MAX_ROWS, oneCell } from './sheet-areas';
import { HAS_LIST } from './sheet-data';
import { openList } from './sheet-list';
import { openFilter } from './sheet-filter';
import { openPanel } from './sheet-panels';
import { closeFind, openFind } from './sheet-find';
import { contextMenu } from './sheet-menu';
import type { Area } from '../engine/formula';
import { clear, fillFrom, group, insertOrDelete, insertSum, setBrush, setLook, toggleFilter } from './sheet-edits';

// --- keys ---
export function listenToKeys(grid: Grid): void {
	listenToTyping(grid);
	commitBeforeLeaving(grid);
	listenToFieldKeys(grid);
	listenToClipboard(grid);
	listenToFocus(grid);
}
function listenToTyping(grid: Grid): void {
	const { cellField, formulaField } = grid.editor;
	cellField.addEventListener('compositionstart', () => {
		if (!grid.editor.edit) {
			void grid.editor.beginEdit(true, '', false);
		}
	});
	cellField.addEventListener('input', () => {
		if (!grid.editor.edit) {
			if (cellField.value) {
				void grid.editor.beginEdit(true, cellField.value, false);
			}
			return;
		}
		grid.editor.mirrorFields();
	});
	formulaField.addEventListener('focus', () => {
		if (!grid.editor.edit) {
			void grid.editor.beginEdit(false, undefined, true);
		} else {
			grid.editor.edit.bar = true;
		}
	});
	formulaField.addEventListener('input', () => {
		if (grid.editor.edit) {
			grid.editor.edit.bar = true;
			grid.editor.mirrorFields();
		}
	});
	cellField.addEventListener('focus', () => {
		if (grid.editor.edit?.bar && grid.fingers) {
			/* what gives the cells the keyboard back means the line below them */
			formulaField.focus();
		} else if (grid.editor.edit) {
			grid.editor.edit.bar = false;
		}
	});
}
/** What is still being typed belongs to the file that is saved, and is not lost with a page that goes. */
function commitBeforeLeaving(grid: Grid): void {
	document.addEventListener(
		'keydown',
		event => {
			if ((grid.editor.edit || sentEditsDone()) && hasMainKey(event) && !event.altKey && event.key.toLowerCase() === 's') {
				event.preventDefault();
				event.stopPropagation();
				void grid.editor
					.commit()
					.then(sentEditsDone)
					.then(() => {
						if (!grid.editor.edit) {
							command(`workbench.action.files.save${event.shiftKey ? 'As' : ''}`);
						}
					});
			}
		},
		true,
	);
	document.addEventListener('visibilitychange', () => {
		if (document.hidden) {
			void grid.editor.commit();
		}
	});
	document.querySelector('.bar')!.addEventListener(
		'pointerdown',
		event => {
			if (/* the file's own menu */ (event.currentTarget as HTMLElement).firstElementChild!.contains(event.target as Node)) {
				void grid.editor.commit();
			}
		},
		true,
	);
}
function listenToFieldKeys(grid: Grid): void {
	for (const field of [grid.editor.cellField, grid.editor.formulaField]) {
		field.addEventListener('keydown', event => {
			if (event.isComposing || event.keyCode === 229) {
				return;
			}
			if (grid.editor.edit ? editKey(grid, event) : cellKey(grid, event)) {
				event.preventDefault();
				event.stopPropagation();
			} else if (
				(grid.editor.edit && hasMainKey(event) && /^[zyacvx]$/i.test(event.key)) ||
				(!grid.editor.edit && hasMainKey(event) && !event.altKey && /^[cvx]$/i.test(event.key))
			) {
				event.stopPropagation();
			}
		});
		field.addEventListener('keyup', () => {
			if (grid.editor.edit && !grid.editor.suggestions.hidden) {
				grid.painter.draw();
			}
		});
	}
}
function listenToClipboard(grid: Grid): void {
	const { cellField } = grid.editor;
	cellField.addEventListener('copy', event => {
		if (!grid.editor.edit) {
			event.preventDefault();
			void copy(grid, false);
		}
	});
	cellField.addEventListener('cut', event => {
		if (!grid.editor.edit) {
			event.preventDefault();
			void copy(grid, true);
		}
	});
	cellField.addEventListener('paste', event => {
		if (!grid.editor.edit) {
			event.preventDefault();
			const file = [...(event.clipboardData?.files ?? [])].find(item => item.type.startsWith('image/'));
			if (file && !event.clipboardData!.getData('text/plain') && !grid.isReadonly) {
				void file.arrayBuffer().then(buffer => grid.things.insertPicture('', new Uint8Array(buffer), file.type));
				return;
			}
			void paste(grid, event.clipboardData?.getData('text/plain') ?? '');
		}
	});
}
function listenToFocus(grid: Grid): void {
	grid.stage.addEventListener('focusin', event => {
		if (event.target === grid.scroll || event.target === grid.painter.canvas) {
			grid.editor.cellField.focus({ preventScroll: true });
		}
	});
	grid.nameBox.addEventListener('focus', () => grid.nameBox.select());
	grid.nameBox.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			event.preventDefault();
			void grid.goTo(grid.nameBox.value);
		} else if (event.key === 'Escape') {
			grid.editor.cellField.focus();
			grid.afterSelection(false);
		}
		keepTypingInField(event);
	});
}
/** A key while a cell is being typed in; says whether it was taken. */
function editKey(grid: Grid, event: KeyboardEvent): boolean {
	if (grid.editor.suggestionKey(event)) {
		return true;
	}
	const field = grid.editor.editField;
	const goesOn = !!grid.fingers && grid.editor.edit!.bar && !hasMainKey(event);
	switch (event.key) {
		case 'Enter':
			if (event.altKey) {
				field.setRangeText('\n', field.selectionStart, field.selectionEnd, 'end');
				grid.editor.mirrorFields();
				return true;
			}
			void grid.editor.commit(hasMainKey(event) ? 0 : event.shiftKey ? -1 : 1, 0, hasMainKey(event), goesOn);
			return true;
		case 'Tab':
			void grid.editor.commit(0, event.shiftKey ? -1 : 1, false, goesOn);
			return true;
		case 'Escape':
			grid.editor.cancelEdit();
			return true;
		case 'F4':
			fixReference(grid, field);
			return true;
		case 'ArrowUp':
		case 'ArrowDown':
		case 'ArrowLeft':
		case 'ArrowRight': {
			const rows = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
			const cols = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
			if (grid.editor.isPointing() && grid.editor.edit!.typed) {
				const start = grid.editor.edit!.ref ?? grid.editor.edit!;
				const r = Math.max(0, start.r + rows);
				const c = Math.max(0, start.c + cols);
				grid.editor.writeReference(oneCell(r, c));
				grid.reveal(r, c);
				return true;
			}
			if (grid.editor.edit!.typed && !grid.editor.edit!.bar && !hasMainKey(event) && !event.shiftKey) {
				void grid.editor.commit(rows, cols);
				return true;
			}
			return false;
		}
	}
	return false;
}
/** Makes the reference at the caret fixed, or half of it, or free again. */
export function fixReference(grid: Grid, field: HTMLTextAreaElement): void {
	const value = field.value;
	const caret = field.selectionStart;
	const reference = [...value.matchAll(/(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![\w(])/g)].find(
		match => match.index <= caret && match.index + match[0].length >= caret,
	);
	if (reference) {
		const next = [
			['$', '$'],
			['', '$'],
			['$', ''],
			['', ''],
		][
			[
				['', ''],
				['$', '$'],
				['', '$'],
				['$', ''],
			].findIndex(signs => signs[0] === reference[1] && signs[1] === reference[3])
		];
		const text = `${next[0]}${reference[2]}${next[1]}${reference[4]}`;
		field.setRangeText(text, reference.index, reference.index + reference[0].length, 'end');
		grid.editor.mirrorFields();
	}
}
/** A key while no cell is being typed in; says whether it was taken. */
function cellKey(grid: Grid, event: KeyboardEvent): boolean {
	if (grid.things.chosen !== undefined && grid.things.pressKey(event)) {
		return true;
	}
	const pageRows = Math.max(1, Math.floor((grid.height - grid.headHeight) / grid.view.baseH) - 1);
	const taken = namedKey(grid, event, pageRows);
	if (taken !== undefined) {
		return taken;
	}
	const withCtrl = hasMainKey(event);
	const key = event.key;
	if (event.altKey && key === '=') {
		void insertSum(grid);
		return true;
	}
	if (event.shiftKey && !withCtrl && key === ' ') {
		grid.select({ r1: grid.range.r1, c1: 0, r2: grid.range.r2, c2: MAX_COLS - 1 }, grid.active);
		return true;
	}
	return withCtrl && !event.altKey && ctrlKey(grid, event);
}
/** Keys that have a name; undefined for the others. */
function namedKey(grid: Grid, event: KeyboardEvent, pageRows: number): boolean | undefined {
	const key = event.key;
	switch (key) {
		case 'ArrowDown':
			if (event.altKey) {
				if ((grid.cell(grid.active.r, grid.active.c)?.flags ?? 0) & HAS_LIST) {
					void openList(grid);
				} else {
					openFilter(grid, grid.active.r, grid.active.c);
				}
				return true;
			}
			return arrowKey(grid, event, 1, 0);
		case 'ArrowUp':
			return arrowKey(grid, event, -1, 0);
		case 'ArrowLeft':
		case 'ArrowRight':
			if (event.altKey && event.shiftKey) {
				group(grid, key === 'ArrowRight' ? 1 : -1);
				return true;
			}
			return arrowKey(grid, event, 0, key === 'ArrowLeft' ? -1 : 1);
		case 'Enter':
			grid.moveOn(event.shiftKey ? -1 : 1, 0);
			return true;
		case 'Tab':
			grid.moveOn(0, event.shiftKey ? -1 : 1);
			return true;
		case 'PageDown':
		case 'PageUp':
			pageKey(grid, event, pageRows);
			return true;
		case 'Home': {
			const r = hasMainKey(event) ? 0 : grid.active.r;
			if (event.shiftKey) {
				grid.extendSelection(r, 0);
			} else {
				grid.select(oneCell(r, 0));
			}
			grid.reveal(r, 0);
			return true;
		}
		case 'End':
			if (hasMainKey(event)) {
				const r = Math.max(0, grid.view.usedR - 1);
				const c = Math.max(0, grid.view.usedC - 1);
				if (event.shiftKey) {
					grid.extendSelection(r, c);
				} else {
					grid.select(oneCell(r, c));
				}
				grid.reveal(r, c);
			}
			return true;
		case 'F2':
			if (event.shiftKey) {
				openPanel(grid, 'note');
			} else {
				void grid.editor.beginEdit(false);
			}
			return true;
		case 'F3':
			if (event.shiftKey) {
				openPanel(grid, 'functions');
				return true;
			}
			return false;
		case 'Escape':
			return escapeKey(grid);
		case 'Delete':
			clear(grid);
			return true;
		case 'Backspace':
			void grid.editor.beginEdit(true, '');
			return true;
		case 'F5':
			return false;
		case 'ContextMenu': {
			const box = grid.boxOf(oneCell(grid.active.r, grid.active.c));
			const stage = grid.stage.getBoundingClientRect();
			contextMenu(grid, { x: stage.left + (box.x + box.w) * grid.zoom, y: stage.top + (box.y + box.h) * grid.zoom });
			return true;
		}
	}
	return undefined;
}
/** The end of a selection that moves while its other end stays. */
const farRow = (grid: Grid, range: Area) => (grid.anchor.r === range.r1 ? range.r2 : range.r1);
const farCol = (grid: Grid, range: Area) => (grid.anchor.c === range.c1 ? range.c2 : range.c1);
/** An arrow moves the active cell; with Shift the end of the selection, with Ctrl as far as the block of cells goes. */
function arrowKey(grid: Grid, event: KeyboardEvent, rows: number, cols: number): boolean {
	const direction = rows ? (rows > 0 ? 'down' : 'up') : cols > 0 ? 'right' : 'left';
	if (hasMainKey(event)) {
		const range = grid.range;
		const from = event.shiftKey
			? {
					r: rows ? farRow(grid, range) : grid.active.r,
					c: cols ? farCol(grid, range) : grid.active.c,
				}
			: grid.active;
		void ask<{ r: number; c: number }>('edge', { s: grid.id, r: from.r, c: from.c, text: direction }).then(target => {
			if (event.shiftKey) {
				grid.extendSelection(rows ? target.r : farRow(grid, range), cols ? target.c : farCol(grid, range));
			} else {
				grid.select(oneCell(target.r, target.c));
			}
			grid.reveal(target.r, target.c);
		});
		return true;
	}
	if (event.shiftKey) {
		const range = grid.range;
		let r = farRow(grid, range);
		let c = farCol(grid, range);
		r = Math.min(MAX_ROWS - 1, Math.max(0, grid.rows.shown(r + rows, rows || 1, MAX_ROWS - 1)));
		c = Math.min(MAX_COLS - 1, Math.max(0, grid.cols.shown(c + cols, cols || 1, MAX_COLS - 1)));
		grid.extendSelection(r, c);
		grid.reveal(r, c);
		return true;
	}
	grid.tabCol = undefined;
	grid.moveActive(rows, cols);
	return true;
}
/** Page up and down; with Ctrl the sheet before or after. */
function pageKey(grid: Grid, event: KeyboardEvent, pageRows: number): void {
	const key = event.key;
	if (hasMainKey(event)) {
		const visibleSheets = grid.sheets.filter(sheet => sheet.state === 'visible');
		const index = visibleSheets.findIndex(sheet => sheet.id === grid.id) + (key === 'PageDown' ? 1 : -1);
		if (visibleSheets[index]) {
			void grid.show(visibleSheets[index].id);
		}
		return;
	}
	if (event.shiftKey) {
		const range = grid.range;
		const r = Math.min(MAX_ROWS - 1, Math.max(0, farRow(grid, range) + (key === 'PageDown' ? pageRows : -pageRows)));
		grid.extendSelection(r, range.c2);
		grid.reveal(r, range.c2);
	} else {
		grid.moveActive(key === 'PageDown' ? pageRows : -pageRows, 0, true);
	}
}
/** Leaves what goes on beside the cells, one thing at a time. */
function escapeKey(grid: Grid): boolean {
	if (grid.brush) {
		setBrush(grid, undefined);
		return true;
	}
	if (grid.copied) {
		grid.copied = undefined;
		grid.painter.draw();
		return true;
	}
	if (grid.findBox) {
		closeFind(grid);
		return true;
	}
	return false;
}
/** Letters and figures with Ctrl. */
function ctrlKey(grid: Grid, event: KeyboardEvent): boolean {
	const key = event.key;
	switch (key.toLowerCase()) {
		case 'a':
			void grid.selectRegion();
			return true;
		case 'b':
			setLook(grid, { bold: !grid.activeLook.bold });
			return true;
		case 'i':
			setLook(grid, { italic: !grid.activeLook.italic });
			return true;
		case 'u':
			setLook(grid, { underline: !grid.activeLook.underline });
			return true;
		case '5':
			setLook(grid, { strike: !grid.activeLook.strike });
			return true;
		case 'd':
			fillFrom(grid, true);
			return true;
		case 'r':
			fillFrom(grid, false);
			return true;
		case 'f':
			openFind(grid, false);
			return true;
		case 'h':
			openFind(grid, true);
			return true;
		case ' ':
			grid.select({ r1: 0, c1: grid.range.c1, r2: MAX_ROWS - 1, c2: grid.range.c2 }, grid.active);
			return true;
		case 'l':
			if (event.shiftKey) {
				toggleFilter(grid);
				return true;
			}
			return false;
		case ';': {
			const now = new Date();
			const twoDigits = (n: number) => String(n).padStart(2, '0');
			void grid.editor.beginEdit(
				true,
				event.shiftKey
					? `${twoDigits(now.getHours())}:${twoDigits(now.getMinutes())}`
					: `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()}`,
			);
			return true;
		}
		case '1':
			if (event.shiftKey) {
				return false;
			}
			openPanel(grid, 'cells');
			return true;
		case 'k':
			openPanel(grid, 'link');
			return true;
		case 't':
			openPanel(grid, 'table');
			return true;
		case 'g':
			grid.nameBox.focus();
			return true;
		case 'v':
			if (event.shiftKey) {
				void pasteClipboard(grid, 'values');
				return true;
			}
			return false;
		case '9':
		case '0':
			if (event.shiftKey) {
				return false;
			}
			hideSelected(grid, key === '9');
			return true;
		case '-':
			insertOrDelete(grid, false);
			return true;
		case '=':
		case '+':
			if (event.shiftKey || key === '+') {
				insertOrDelete(grid, true);
				return true;
			}
			return false;
	}
	return false;
}
function hideSelected(grid: Grid, isRow: boolean): void {
	const range = grid.range;
	void grid.run({
		t: 'size',
		s: grid.id,
		axis: isRow ? 'r' : 'c',
		from: isRow ? range.r1 : range.c1,
		to: isRow ? range.r2 : range.c2,
		hidden: true,
	});
}
