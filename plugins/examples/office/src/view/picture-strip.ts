import { factsOf } from '../picture/look';
import { thumbnail } from './picture-draw';
import { el, reducedMotion } from './kit';

const SLOT_WIDTH = 78;
const PICTURE_SIDE = 52;
const MOST_KEPT = 300;
/** The pictures of a folder in a row. Only what is seen of it is made, and each file is read once, for a small picture of a few kilobytes. */
export class Strip {
	readonly box = el('div', { class: 'film', role: 'listbox' });
	private readonly row = el('div', { class: 'row' });
	private names: readonly string[] = [];
	private at = -1;
	private readonly made = new Map<string, HTMLElement>();
	private readonly small = new Map<string, string>();
	private busy = 0;
	private stopped = false;
	private folder = 0;
	constructor(
		private readonly peek: (name: string) => Promise<Uint8Array>,
		pick: (i: number) => void,
	) {
		this.box.append(this.row);
		this.box.addEventListener('scroll', () => this.draw(), { passive: true });
		this.box.addEventListener(
			'wheel',
			event => {
				if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
					this.box.scrollLeft += event.deltaY;
				}
			},
			{ passive: true },
		);
		this.box.addEventListener('click', event => {
			const index = (event.target as HTMLElement).closest<HTMLElement>('.shot')?.dataset.i;
			if (index) {
				pick(+index);
			}
		});
		new ResizeObserver(() => this.see()).observe(this.box);
	}
	show(names: readonly string[], current: number): void {
		if (names !== this.names) {
			/* those that stay are only moved */
			this.names = names;
			this.row.style.width = `${names.length * SLOT_WIDTH}px`;
		}
		if (current !== this.at) {
			const isFirst = this.at < 0;
			this.at = current;
			this.see(!isFirst);
		} else {
			this.draw();
		}
	}
	/** Another folder: the same name is another picture there. */
	clear(): void {
		this.names = [];
		this.at = -1;
		this.made.forEach(shot => shot.remove());
		this.made.clear();
		this.small.forEach(url => url && URL.revokeObjectURL(url));
		this.small.clear();
		this.folder++;
	}
	/** Off while other things are more urgent, or nobody sees it. */
	stop(isStopped: boolean): void {
		this.stopped = isStopped;
		if (!isStopped) {
			this.draw();
		}
	}
	/** This file is another one now. */
	forget(name: string): void {
		const url = this.small.get(name);
		if (url !== undefined) {
			URL.revokeObjectURL(url);
			this.small.delete(name);
			this.made.get(name)?.remove();
			this.made.delete(name);
			this.draw();
		}
	}
	/** Brings the picture into the middle, gliding there where its place can already be seen. */
	private see(isGliding = false): void {
		const { box } = this;
		const left = this.at * SLOT_WIDTH - (box.clientWidth - SLOT_WIDTH) / 2;
		const isNear = Math.abs(left - box.scrollLeft) < box.clientWidth;
		box.scrollTo({ left, behavior: isGliding && isNear && !reducedMotion.matches ? 'smooth' : 'auto' });
		this.draw();
	}
	private get range(): [number, number] {
		return [
			Math.max(0, Math.floor(this.box.scrollLeft / SLOT_WIDTH) - 1),
			Math.min(this.names.length, Math.ceil((this.box.scrollLeft + this.box.clientWidth) / SLOT_WIDTH) + 1),
		];
	}
	private draw(): void {
		if (this.box.hidden || !this.box.clientWidth) {
			return;
		}
		const [first, end] = this.range;
		const visible = new Set(this.names.slice(first, end));
		for (const [name, shot] of this.made) {
			if (!visible.has(name)) {
				shot.remove();
				this.made.delete(name);
			}
		}
		for (let i = first; i < end; i++) {
			const name = this.names[i];
			let shot = this.made.get(name);
			if (!shot) {
				shot = el('button', { class: 'shot', title: name, 'aria-label': name, role: 'option', tabIndex: -1 });
				this.made.set(name, shot);
				this.row.append(shot);
				this.fill(name, shot);
			}
			shot.dataset.i = String(i);
			shot.style.left = `${i * SLOT_WIDTH}px`;
			shot.classList.toggle('on', i === this.at);
			shot.setAttribute('aria-selected', String(i === this.at));
		}
		this.next();
	}
	private fill(name: string, shot: HTMLElement): void {
		const url = this.small.get(name);
		if (url === undefined) {
			return;
		}
		if (url) {
			shot.replaceChildren(el('img', { src: url, alt: '', decoding: 'async', draggable: false }));
		} else {
			shot.textContent = /[^.]*$/.exec(name)![0].toUpperCase();
		}
	}
	/** Two at a time, first the ones in the middle. */
	private next(): void {
		while (this.busy < 2 && !this.stopped) {
			const [first, end] = this.range;
			const middle = this.at >= first && this.at < end ? this.at : (first + end) / 2;
			let name: string | undefined;
			let best = Infinity;
			for (let i = first; i < end; i++) {
				const candidate = this.names[i];
				const distance = Math.abs(i - middle);
				if (distance < best && !this.small.has(candidate)) {
					name = candidate;
					best = distance;
				}
			}
			if (name === undefined) {
				return;
			}
			const wanted = name;
			const { folder } = this;
			this.busy++;
			this.small.set(wanted, '');
			void (async () => {
				const bytes = await this.peek(wanted);
				const facts = factsOf(bytes);
				return facts.type && facts.type !== 'tif'
					? URL.createObjectURL(await thumbnail(bytes, facts, PICTURE_SIDE * Math.min(2, devicePixelRatio)))
					: '';
			})()
				.catch(() => '')
				.then(url => {
					this.busy--;
					if (folder !== this.folder) {
						if (url) {
							URL.revokeObjectURL(url);
						}
						this.next();
						return;
					}
					this.small.set(wanted, url);
					for (const [otherName, otherUrl] of this.small) {
						if (this.small.size <= MOST_KEPT) {
							break;
						}
						if (!this.made.has(otherName)) {
							if (otherUrl) {
								URL.revokeObjectURL(otherUrl);
							}
							this.small.delete(otherName);
						}
					}
					const shot = this.made.get(wanted);
					if (shot) {
						this.fill(wanted, shot);
					}
					this.next();
				});
		}
	}
}
