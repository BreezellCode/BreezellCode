import { command, floating, keepTypingInField, hasMainKey, FIELDS } from './kit';
import type { Edit, View } from './slides';
import { dropWaiting } from './slide-text';

const stop = (event: KeyboardEvent): void => {
	event.preventDefault();
	event.stopPropagation();
};

/** What the keys do on the page of a presentation. */
export class Keys {
	constructor(private readonly view: View) {}

	press(event: KeyboardEvent): void {
		if (floating()) {
			return;
		}
		const { view } = this;
		const key = event.key.toLowerCase();
		const target = event.target as HTMLElement;
		const field = target.closest?.(FIELDS);
		if (event.isComposing || view.currentShow) {
			return;
		}
		if (target.closest?.('.menu, .panel')) {
			return;
		}
		if (view.edit && /^(?:arrow|home|end)/.test(key)) {
			dropWaiting(view.edit.body, true);
		}
		if (key === 'f5') {
			stop(event);
			void view.startShow(event.shiftKey, event.altKey);
			return;
		}
		if (hasMainKey(event) && !event.altKey) {
			this.withMain(event, key, field);
			return;
		}
		if (field) {
			if (key === 'escape' && field === view.speak) {
				stop(event);
				view.roll.focus();
			}
			return;
		}
		if (key === 'escape') {
			this.escape(event);
			return;
		}
		if (view.hands.cuts && key === 'enter') {
			stop(event);
			view.hands.cutEnd(true);
			return;
		}
		if (key === 'pagedown' || key === 'pageup') {
			stop(event);
			void view.leave();
			view.turn(key === 'pagedown' ? 1 : -1);
			return;
		}
		if (view.edit) {
			this.whileTyping(event, key, view.edit);
			return;
		}
		if (this.inSide) {
			view.side.key(event, key, () => stop(event));
			return;
		}
		if (key === 'tab') {
			this.nextShape(event, target);
			return;
		}
		if (view.selected.length && this.onSelection(event, key)) {
			return;
		}
		this.toOtherSlide(event, key);
	}
	/** The list of slides has the keyboard. */
	private get inSide(): boolean {
		return document.activeElement === this.view.side.thumbs;
	}

	private withMain(event: KeyboardEvent, key: string, field: Element | null | undefined): void {
		const { view } = this;
		if (key === 's' || key === 'z' || key === 'y') {
			if (field && field !== view.speak && key !== 's') {
				return;
			}
			stop(event);
			void view
				.flush()
				.then(() =>
					command(
						key === 's'
							? event.shiftKey
								? 'workbench.action.files.saveAs'
								: 'workbench.action.files.save'
							: key === 'y' || event.shiftKey
								? 'redo'
								: 'undo',
					),
				);
			return;
		}
		if (key === 'f' || key === 'h') {
			if (event.shiftKey) {
				return;
			}
			stop(event);
			view.finder.open();
			return;
		}
		if (field) {
			return;
		}
		if (key === '=' || key === '+') {
			stop(event);
			if (view.edit) {
				const raised = event.shiftKey ? 'super' : 'sub';
				view.format.setLetters({ r: view.format.now().r === raised ? null : raised });
			} else {
				view.zoomTo(view.scale * 1.15);
			}
			return;
		}
		if (key === '-') {
			stop(event);
			view.zoomTo(view.scale / 1.15);
			return;
		}
		if (key === '0') {
			stop(event);
			view.zoomTo(undefined);
			return;
		}
		if (key === 'm' && !event.shiftKey) {
			stop(event);
			view.side.add();
			return;
		}
		if ((view.edit || view.selected.length) && this.formatKey(event, key)) {
			return;
		}
		if (this.inSide) {
			if (key === 'd') {
				stop(event);
				view.side.twin();
			} else if (key === 'a') {
				stop(event);
				view.side.chooseAll();
			}
			return;
		}
		if (view.edit) {
			if (key === 'a' && view.area) {
				stop(event);
				return;
			}
			keepTypingInField(event);
			return;
		}
		this.shapeKey(event, key);
	}
	/** Keys for the text and the shapes that are selected; true when it was one. */
	private formatKey(event: KeyboardEvent, key: string): boolean {
		const { view } = this;
		if (!event.shiftKey && (key === 'b' || key === 'i' || key === 'u')) {
			stop(event);
			view.format.toggle(key);
			return true;
		}
		if (!event.shiftKey && (key === 'e' || key === 'j' || key === 'r')) {
			stop(event);
			view.format.setParas({ al: { e: 'center', j: 'justify', r: 'right' }[key] });
			return true;
		}
		if (!event.shiftKey && key === 'k') {
			stop(event);
			view.bar.link();
			return true;
		}
		if (event.shiftKey && (key === '>' || key === '<' || key === '.' || key === ',')) {
			stop(event);
			view.bar.larger(key === '>' || key === '.' ? 1 : -1);
			return true;
		}
		return false;
	}
	private shapeKey(event: KeyboardEvent, key: string): void {
		const { view } = this;
		if (key === 'a') {
			stop(event);
			view.pick((view.scene?.items ?? []).filter(item => !item.fixed));
		} else if (key === 'd' && view.selected.length) {
			stop(event);
			view.hands.nudged();
			void view.clip.again(
				view.selected.map(item => item.id),
				16,
				16,
			);
		} else if (key === 'g' && view.selected.length) {
			stop(event);
			if (event.shiftKey) {
				view.bar.apart();
			} else {
				view.bar.together();
			}
		} else if (key === ']' || key === '[' || key === '}' || key === '{') {
			stop(event);
			const isUp = key === ']' || key === '}';
			view.editSelected(ids => ({
				t: 'layer',
				s: view.slideId,
				ids,
				to: event.shiftKey ? (isUp ? 'front' : 'back') : isUp ? 'up' : 'down',
			}));
		}
	}
	private escape(event: KeyboardEvent): void {
		if (this.endOne()) {
			stop(event);
		}
	}
	/** Ends what is going on, one thing each time; `false` when nothing was. */
	endOne(): boolean {
		const { view } = this;
		if (view.hands.undraw()) {
			return true;
		}
		if (view.format.brush) {
			view.format.takeBrush(false);
		} else if (view.hands.cuts) {
			view.hands.cutEnd(false);
		} else if (view.edit) {
			view.area = undefined;
			view.paintArea();
			void view.leave();
			view.roll.focus({ preventScroll: true });
		} else if (view.finder.shown) {
			view.finder.close();
		} else if (view.selected.length) {
			const groupId = view.selected[0].id.split('.').slice(0, -1).join('.');
			const group = groupId ? view.item(groupId) : undefined;
			view.pick(group ? [group] : []);
		} else if (view.side.wide) {
			view.side.sorter(false);
		} else {
			return false;
		}
		return true;
	}
	private whileTyping(event: KeyboardEvent, key: string, edit: Edit): void {
		const { view } = this;
		if (view.area && (key === 'delete' || key === 'backspace')) {
			stop(event);
			view.format.emptyCells();
			return;
		}
		if (key !== 'tab') {
			keepTypingInField(event);
			return;
		}
		stop(event);
		if (edit.at.includes('/')) {
			this.nextCell(edit, event.shiftKey);
		} else {
			view.format.indent(event.shiftKey ? -1 : 1);
		}
	}
	/** To the cell after or before; after the last one there is a new row. */
	private nextCell(edit: Edit, isBack: boolean): void {
		const { view } = this;
		const cells = [...view.box(edit.item.id)!.querySelectorAll<HTMLElement>('.body')];
		view.area = undefined;
		view.paintArea();
		const next = cells[cells.indexOf(edit.body) + (isBack ? -1 : 1)];
		if (next) {
			view.enter(next);
		} else if (!isBack && !view.readOnly) {
			const { item: item } = edit;
			const rowCount = item.rows!.length;
			void view
				.leave()
				.then(() => view.run({ t: 'rows', s: view.slideId, id: item.id, at: rowCount, n: 1 }))
				.then(() => {
					const body = view.bodyOf(`${item.id}/${rowCount},0`);
					if (body) {
						view.enter(body);
					}
				});
		}
	}
	private nextShape(event: KeyboardEvent, target: HTMLElement): void {
		const { view } = this;
		const items = (view.scene?.items ?? []).filter(item => !item.fixed);
		if (items.length && view.side.box !== target) {
			stop(event);
			const index = view.selected.length ? items.indexOf(view.selected[0]) : event.shiftKey ? 0 : -1;
			view.hands.nudged();
			view.pick([items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length]]);
		}
	}
	/** Keys for the shapes that are selected, with none being typed in; true when it was one. */
	private onSelection(event: KeyboardEvent, key: string): boolean {
		const { view } = this;
		const step = (hasMainKey(event) || event.shiftKey ? 1 : 8) / view.scale;
		const shift = (
			{ arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] } as Record<string, [number, number]>
		)[key];
		if (shift && event.altKey && /left|right/.test(key)) {
			stop(event);
			view.hands.turn(key === 'arrowright' ? 90 : -90);
			return true;
		}
		if (shift) {
			stop(event);
			view.hands.nudge(...shift);
			return true;
		}
		if (key === 'delete' || key === 'backspace') {
			stop(event);
			view.deleteSelected();
			return true;
		}
		if ((key === 'enter' || key === 'f2') && view.selected.length === 1) {
			stop(event);
			view.hands.nudged();
			view.typeInShape(view.selected[0]);
			return true;
		}
		if (
			((key.length === 1 && key !== ' ') || /* the first key of an input method */ event.keyCode === 229) &&
			!hasMainKey(event) &&
			!event.altKey &&
			view.selected.length === 1 &&
			view.selected[0].k === 'shape' &&
			!view.readOnly
		) {
			view.typeInShape(view.selected[0]);
			return true;
		}
		return false;
	}
	private toOtherSlide(event: KeyboardEvent, key: string): void {
		const { view } = this;
		if (key === 'arrowdown' || key === 'arrowright' || key === 'arrowup' || key === 'arrowleft') {
			if (view.roll.scrollHeight > view.roll.clientHeight + 2 || view.roll.scrollWidth > view.roll.clientWidth + 2) {
				return;
			}
			stop(event);
			view.turn(/down|right/.test(key) ? 1 : -1);
		} else if (key === 'home' || key === 'end') {
			stop(event);
			const slide = key === 'home' ? view.overview.slides[0] : view.overview.slides.at(-1);
			if (slide) {
				void view.show(slide.id);
			}
		}
	}
}
