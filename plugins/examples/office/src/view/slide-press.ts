import type { Item } from '../slides/deck';
import { floating, hasMainKey } from './kit';
import type { View } from './slides';
import { followMouse } from './drag';

const isChild = (item: Item): boolean => item.id.includes('.');

/** What a press of the mouse on the slide does: it goes into a text, chooses cells, or selects and drags shapes. */
export class Press {
	constructor(private readonly view: View) {}

	down(event: MouseEvent): void {
		const { view } = this;
		const { phone } = view;
		const target = phone ? phone.under(event.target as HTMLElement, event) : (event.target as HTMLElement);
		if (event.button === 1 || view.hands.overlay.contains(target) || target.closest('.drawing')) {
			return;
		}
		const body = target.closest<HTMLElement>('.body');
		if (this.downInText(event, target, body)) {
			return;
		}
		const isRightButton = event.button === 2;
		event.preventDefault();
		const topElement = target.closest<HTMLElement>('.slide > .item:not(.fixed)');
		const topItem = topElement ? view.item(topElement.dataset.id!) : undefined;
		if (!topElement || !topItem) {
			this.downBeside(event);
			return;
		}
		const inner = this.innerItem(topItem, topElement, target);
		if (inner && inner !== view.selected[0]) {
			if (isRightButton) {
				return;
			}
			const isWholeGroup = view.selected[0] === topItem;
			if (isWholeGroup) {
				view.roll.focus({ preventScroll: true });
				view.hands.drag(event, () => {
					view.pick([inner]);
				});
				return;
			}
		}
		const item = inner ?? topItem;
		if ((event.shiftKey || hasMainKey(event) || phone?.gathering) && !isRightButton) {
			this.downWithShift(event, item);
			return;
		}
		const isSecondClick = view.selected.length === 1 && view.selected[0] === item && !view.edit;
		if (view.edit) {
			void view.leave();
		}
		if (!view.selected.includes(item)) {
			view.hands.nudged();
			view.pick([item]);
		}
		if (view.format.brush) {
			view.format.useBrush(item);
			return;
		}
		view.roll.focus({ preventScroll: true });
		if (isRightButton) {
			return;
		}
		view.hands.drag(event, () => {
			if (view.selected.length > 1) {
				view.pick([item]);
			}
			if (phone) {
				/* a finger selects first, for writing brings the keyboard over half of the page */
				if (isSecondClick) {
					this.goInto(target, item, event);
				}
				return;
			}
			if (body && !body.closest('.fixed') && view.item(body.dataset.at!.split('/')[0]) === item) {
				view.enter(body, undefined, { x: event.clientX, y: event.clientY });
			} else if (isSecondClick && item.k !== 'picture') {
				view.typeInShape(item);
			}
		});
	}
	/** A finger on what is selected goes into its text at that place, or to the numbers of a chart. */
	goInto(target: Element, item: Item, at: MouseEvent): void {
		const { view } = this;
		if (view.readOnly || floating()) {
			return;
		}
		const body = target.closest<HTMLElement>('.body') ?? target.closest('td')?.querySelector<HTMLElement>('.body');
		if (body && view.item(body.dataset.at!.split('/')[0]) === item) {
			view.enter(body, undefined, { x: at.clientX, y: at.clientY });
		} else if (item.k === 'chart') {
			void view.bar.numbers();
		} else if (item.k !== 'picture') {
			view.typeInShape(item);
		}
	}
	/** A press that is for the letters or the cells under it; false when it is for the shape. */
	private downInText(event: MouseEvent, target: HTMLElement, body: HTMLElement | null): boolean {
		const { view } = this;
		const isRightButton = event.button === 2;
		if (view.edit && body === view.edit.body) {
			if (view.area) {
				view.area = undefined;
				view.paintArea();
				view.updateBar();
				view.phone?.sawCells();
			}
			if (body.closest('td') && !isRightButton) {
				this.chooseCells(body);
			}
			return true;
		}
		if (view.phone && view.edit?.item.k !== 'table') {
			return false; /* the shape or the table is selected first */
		}
		if (view.readOnly && body && !isRightButton) {
			void view.leave();
			view.enter(body, undefined, { x: event.clientX, y: event.clientY });
			return true;
		}
		// in a table a press goes to the cell, and a drag chooses cells; its edges move it
		const cell = target.closest('td')?.querySelector<HTMLElement>('.body');
		if (cell && !isRightButton && !event.shiftKey && !hasMainKey(event) && !view.format.brush) {
			void view.leave();
			view.enter(cell, undefined, { x: event.clientX, y: event.clientY });
			if (cell !== body) {
				event.preventDefault();
			}
			this.chooseCells(cell);
			return true;
		}
		return false;
	}
	private downBeside(event: MouseEvent): void {
		const { view } = this;
		void view.leave();
		const isAdding = event.shiftKey || hasMainKey(event) || !!view.phone?.gathering;
		const before = isAdding ? view.selected : [];
		if (!isAdding) {
			view.pick([]);
		}
		view.roll.focus({ preventScroll: true });
		if (event.button !== 2 && !view.side.wide) {
			view.hands.marquee(event, before);
		}
	}
	/** A second click goes into a group: to what lies under the mouse in it. */
	private innerItem(topItem: Item, topElement: HTMLElement, target: HTMLElement): Item | undefined {
		const { selected: sel } = this.view;
		const isInGroup =
			topItem.kids &&
			!topItem.fixed &&
			topItem.k === 'group' &&
			sel.length === 1 &&
			(sel[0] === topItem || sel[0].id.startsWith(`${topItem.id}.`));
		const deepest = isInGroup ? target.closest<HTMLElement>('.item') : undefined;
		return deepest && deepest !== topElement ? this.view.item(deepest.dataset.id!) : undefined;
	}
	/** Takes a shape to those selected, or, when nothing was dragged, away from them. */
	private downWithShift(event: MouseEvent, item: Item): void {
		const { view } = this;
		if (view.edit) {
			void view.leave();
		}
		view.hands.nudged();
		const isSelected = view.selected.includes(item);
		const alike = view.selected.filter(other => isChild(other) === isChild(item));
		view.roll.focus({ preventScroll: true });
		if (!isSelected) {
			view.pick([...alike, item]);
		}
		view.hands.drag(event, () => {
			if (isSelected) {
				view.pick(alike.filter(other => other !== item));
			}
		});
	}
	/** A drag from one cell of a table to another chooses cells instead of letters. */
	chooseCells(from: HTMLElement): void {
		const { view } = this;
		const addressOf = (body: HTMLElement) => /^(.*)\/(\d+),(\d+)$/.exec(body.dataset.at ?? '')!;
		const [, id, startRow, startCol] = addressOf(from);
		const onMove = (mouse: MouseEvent) => {
			const body =
				(mouse.target as HTMLElement).closest?.<HTMLElement>('.sheet .body') ??
				(mouse.target as HTMLElement).closest?.('td')?.querySelector<HTMLElement>('.body');
			const address = body && addressOf(body);
			if (!address || address[1] !== id || (body === from && !view.area)) {
				return;
			}
			getSelection()?.removeAllRanges();
			const table = view.item(id);
			const area: [number, number, number, number] = [
				Math.min(+startRow, +address[2]),
				Math.min(+startCol, +address[3]),
				Math.max(+startRow, +address[2]),
				Math.max(+startCol, +address[3]),
			];
			for (let row = area[0]; row <= area[2]; row++) {
				for (let col = area[1]; col <= area[3]; col++) {
					const cell = table?.rows?.[row]?.c[col];
					if (cell) {
						area[2] = Math.max(area[2], row + cell.rs - 1);
						area[3] = Math.max(area[3], col + cell.cs - 1);
					}
				}
			}
			view.area = { id, a: area };
			view.paintArea();
		};
		const onUp = () => {
			if (view.area) {
				view.updateBar();
				view.phone?.sawCells();
			}
		};
		followMouse(onMove, onUp);
	}
}
