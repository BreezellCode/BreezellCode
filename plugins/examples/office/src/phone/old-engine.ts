/*
 * What the pages take from a browser and an engine from Chromium 95 on may not have yet. What it has
 * stays its own.
 */

/** Marks on text without changing it (Chromium 105): here boxes that lie under the finger's reach, in what the text scrolls with. */
const MARK_COLORS: Record<string, string> = { hit: '#ffd33d70', here: '#ff7a0080' };
class Marks extends Map<string, Iterable<Range>> {
	private readonly boxes = new Map<string, HTMLElement[]>();
	override set(name: string, ranges: Iterable<Range>): this {
		this.delete(name);
		const boxes: HTMLElement[] = [];
		for (const range of ranges) {
			const around = (range.startContainer.parentElement as HTMLElement | null)?.offsetParent;
			if (!around) {
				continue;
			}
			const from = around.getBoundingClientRect();
			/* what is drawn larger or smaller has other lengths inside */
			const scale = from.width / ((around as HTMLElement).offsetWidth || 1) || 1;
			for (const { left, top, width, height } of range.getClientRects()) {
				const box = document.createElement('div');
				box.style.cssText = `position:absolute;pointer-events:none;border-radius:2px;background:${MARK_COLORS[name]};left:${(left - from.left) / scale + around.scrollLeft}px;top:${(top - from.top) / scale + around.scrollTop}px;width:${width / scale}px;height:${height / scale}px`;
				around.append(box);
				boxes.push(box);
			}
		}
		this.boxes.set(name, boxes);
		return super.set(name, ranges);
	}
	override delete(name: string): boolean {
		this.boxes?.get(name)?.forEach(box => box.remove());
		return super.delete(name);
	}
}

/** A rectangle with round corners (Chromium 99); `corners`: one for all, or from the top left on. */
function roundRect(this: CanvasPath, x: number, y: number, width: number, height: number, corners: number | number[] = 0): void {
	const given = typeof corners === 'number' ? [corners] : corners;
	const [first, second = first, third = first, fourth = second] = given;
	const most = Math.min(Math.abs(width), Math.abs(height)) / 2;
	const [topLeft, topRight, bottomRight, bottomLeft] = [first, second, third, fourth].map(radius => Math.min(radius, most));
	this.moveTo(x + topLeft, y);
	this.arcTo(x + width, y, x + width, y + height, topRight);
	this.arcTo(x + width, y + height, x, y + height, bottomRight);
	this.arcTo(x, y + height, x, y, bottomLeft);
	this.arcTo(x, y, x + width, y, topLeft);
	this.closePath();
}

export function fillOldEngine(): void {
	const add = (target: object, name: string, value: unknown) => {
		if (!(name in target)) {
			Object.defineProperty(target, name, { value, configurable: true, writable: true });
		}
	};
	add(CanvasRenderingContext2D.prototype, 'roundRect', roundRect);
	add(Path2D.prototype, 'roundRect', roundRect);
	add(CSS, 'highlights', new Marks());
	add(window, 'Highlight', function (...ranges: Range[]) {
		return ranges;
	});
	/* what is behind something else and not to be reached (Chromium 102) */
	if (!('inert' in HTMLElement.prototype)) {
		Object.defineProperty(HTMLElement.prototype, 'inert', {
			configurable: true,
			get(this: HTMLElement) {
				return this.hasAttribute('inert');
			},
			set(this: HTMLElement, on: boolean) {
				this.toggleAttribute('inert', on);
				this.style.pointerEvents = on ? 'none' : '';
			},
		});
	}
}
