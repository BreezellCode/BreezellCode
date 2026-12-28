import type { Grid } from './sheet';
import { Box, oneCell, Spot } from './sheet-areas';
import { HAS_LIST } from './sheet-data';
import { ask, menu, t } from './kit';
import { onPhone } from './touch';

/** How wide the arrow is and how far from the cell; a finger drags the corner of the cell there. */
const [WIDE, BESIDE] = onPhone() ? [24, 10] : [16, 2];
/** Where the arrow of a cell with a list is: right of the cell, or inside when there is no room. */
export function listButtonBox(grid: Grid): Box | undefined {
	const { r, c } = grid.active;
	if (grid.isReadonly || !((grid.cell(r, c)?.flags ?? 0) & HAS_LIST)) {
		return undefined;
	}
	const box = grid.boxOf(grid.mergeAt(r, c) ?? oneCell(r, c));
	const size = Math.min(18, box.h);
	return {
		x: box.x + box.w + WIDE + BESIDE > grid.width - 14 ? box.x + box.w - WIDE - 1 : box.x + box.w + BESIDE,
		y: box.y + box.h - size,
		w: WIDE,
		h: size,
	};
}
export function isOnListButton(grid: Grid, event: Spot): boolean {
	const arrow = listButtonBox(grid);
	const { x, y } = grid.stagePoint(event);
	const near = grid.fingers ? 10 / grid.zoom : 0;
	return !!arrow && x >= arrow.x && x <= arrow.x + arrow.w + near && y >= arrow.y - near && y <= arrow.y + arrow.h + near;
}
export async function openList(grid: Grid): Promise<void> {
	const { r, c } = grid.active;
	const sheetId = grid.id;
	const current = grid.cell(r, c)?.text;
	const box = grid.boxOf(grid.mergeAt(r, c) ?? oneCell(r, c));
	const stage = grid.stage.getBoundingClientRect();
	const list = await ask<string[]>('choices', { s: sheetId, r, c });
	if (list.length) {
		menu(
			list.slice(0, 500).map(choice => ({
				text: choice || t('sheet.blank'),
				on: choice === current,
				act: () =>
					void grid.run({
						t: 'set',
						s: sheetId,
						cells: [{ r, c, v: choice.startsWith('=') ? `'${choice}` : choice }],
						lang: grid.file.lang,
					}),
			})),
			{ x: stage.left + box.x * grid.zoom, y: stage.top + (box.y + box.h) * grid.zoom + 2 },
			() => grid.focus(),
		);
	}
}
