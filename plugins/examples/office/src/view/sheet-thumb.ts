import { followMouse } from './drag';
import { el } from './kit';
import type { Grid } from './sheet';
import { dragAsMouse } from './touch';

/** So many screens of cells are run through quickly without it. */
const FROM_SCREENS = 5;
const REST_MS = 1400;

/** On a long sheet something at the edge that a finger takes to run through it, with the row it is at; it shows while the sheet moves. */
export class ScrollThumb {
	private readonly row = el('span', { class: 'at' });
	private readonly box = el('div', { class: 'thumb', hidden: true }, this.row, el('i'));
	private rest = 0;
	private isDragged = false;
	constructor(private readonly grid: Grid) {
		grid.stage.append(this.box);
		grid.scroll.addEventListener('scroll', () => this.show(), { passive: true });
		dragAsMouse(this.box, () => true);
		this.box.addEventListener('mousedown', event => this.take(event));
	}
	/** How far the sheet can go, and how far the thumb. */
	private get ways(): { sheet: number; thumb: number } {
		const { scroll } = this.grid;
		return { sheet: scroll.scrollHeight - scroll.clientHeight, thumb: scroll.clientHeight - this.grid.headHeight * this.grid.zoom - 48 };
	}
	private show(): void {
		const { scroll } = this.grid;
		const { sheet, thumb } = this.ways;
		const { rows, view, zoom } = this.grid;
		if (rows.start(view.usedR) * zoom < FROM_SCREENS * scroll.clientHeight || thumb < 60 || this.grid.fingers?.isPinching) {
			this.box.hidden = true;
			return;
		}
		this.box.hidden = false;
		this.box.style.transform = `translateY(${this.grid.headHeight * this.grid.zoom + (thumb * scroll.scrollTop) / sheet}px)`;
		if (this.isDragged) {
			this.row.textContent = (this.grid.rows.find(this.grid.scrollY + this.grid.rows.start(this.grid.frozen.r)) + 1).toLocaleString();
		}
		clearTimeout(this.rest);
		this.rest = window.setTimeout(() => {
			this.box.hidden = !this.isDragged;
		}, REST_MS);
	}
	private take(event: MouseEvent): void {
		event.preventDefault();
		const { scroll } = this.grid;
		const from = { y: event.clientY, top: scroll.scrollTop };
		const { sheet, thumb } = this.ways;
		this.isDragged = true;
		this.box.classList.add('held');
		followMouse(
			move => {
				scroll.scrollTop = from.top + ((move.clientY - from.y) * sheet) / thumb;
			},
			() => {
				this.isDragged = false;
				this.box.classList.remove('held');
				this.show();
			},
		);
	}
}
