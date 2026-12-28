import { FindBar } from './find-bar';
import { ask, el, t } from './kit';
import { rangeOf, replaceText } from './slide-text';
import type { View } from './slides';

interface Hit {
	s: number;
	at: string;
	p: number;
	from: number;
	to: number;
}
/** Finding and replacing words on all slides. */
export class Finder {
	private hits: Hit[] = [];
	private current = -1;
	private turn = 0;
	private readonly bar = new FindBar(this);
	private readonly instead = el('input', {
		class: 'field',
		placeholder: t('ui.replaceWith'),
		'aria-label': t('ui.replaceWith'),
		spellcheck: false,
	});
	constructor(private readonly view: View) {}
	get shown(): boolean {
		return !this.bar.box.hidden;
	}
	open(): void {
		const { view: view } = this;
		if (view.side.wide) {
			view.side.sorter(false);
		}
		if (!this.bar.box.isConnected) {
			if (!view.readOnly) {
				this.bar.box.append(
					el(
						'div',
						{},
						this.instead,
						el('button', { class: 'do quiet', onclick: () => void this.one() }, t('ui.replace')),
						el('button', { class: 'do quiet', onclick: () => void this.all() }, t('ui.replaceAll')),
					),
				);
			}
			this.bar.putOn(view.desk);
			for (const field of [this.bar.want, this.instead]) {
				field.addEventListener('keydown', event =>
					this.bar.keyIn(event, () => (field === this.instead ? void this.one() : this.step(event.shiftKey ? -1 : 1))),
				);
			}
		}
		this.bar.show(view.edit ? getSelection()?.toString().trim() : '');
	}
	close(): void {
		this.bar.box.hidden = true;
		this.turn++;
		this.hits = [];
		this.current = -1;
		this.glow();
		this.view.roll.focus({ preventScroll: true });
	}
	async seek(stay = false): Promise<void> {
		const turn = ++this.turn;
		const find = this.bar.want.value;
		await this.view.flush();
		const hits = find ? await ask<Hit[]>('find', { find, exact: this.bar.isExact }) : [];
		if (turn !== this.turn) {
			return;
		}
		this.hits = hits;
		const currentNo = this.view.indexOf();
		if (!stay) {
			this.current = hits.findIndex(hit => this.view.indexOf(hit.s) >= currentNo);
			if (this.current < 0 && hits.length) {
				this.current = 0;
			}
		} else {
			this.current = Math.min(this.current, hits.length - 1);
		}
		this.go();
	}
	step(by: number): void {
		if (!this.hits.length) {
			return;
		}
		this.current = (this.current + by + this.hits.length) % this.hits.length;
		this.go();
	}
	private go(): void {
		this.bar.count.textContent = !this.bar.want.value
			? ''
			: this.hits.length
				? `${this.current + 1} / ${this.hits.length}`
				: t('ui.noHits');
		const hit = this.hits[this.current];
		if (hit && hit.s !== this.view.slideId) {
			void this.view.show(hit.s).then(() => this.glow());
			return;
		}
		this.glow();
	}
	/** Marks the hits on the slide that is open. */
	glow(): void {
		const { view: view } = this;
		const paint = (name: string, hits: Hit[]) => {
			const ranges = hits.flatMap(hit => {
				const body = view.bodyOf(hit.at);
				return body && body.children[hit.p] ? [rangeOf(body, { a: [hit.p, hit.from], b: [hit.p, hit.to] })] : [];
			});
			if (ranges.length) {
				CSS.highlights.set(name, new Highlight(...ranges));
			} else {
				CSS.highlights.delete(name);
			}
			return ranges;
		};
		const current = this.hits[this.current];
		paint(
			'hit',
			this.hits.filter(hit => hit.s === view.slideId && hit !== current),
		);
		const [range] = paint('here', current?.s === view.slideId ? [current] : []);
		if (range && view.zoom !== undefined) {
			const box = range.getBoundingClientRect();
			const frame = view.roll.getBoundingClientRect();
			if (box.top < frame.top + 80 || box.bottom > frame.bottom - 20) {
				view.roll.scrollTop += box.top - frame.top - frame.height * 0.4;
			}
			if (box.left < frame.left || box.right > frame.right) {
				view.roll.scrollLeft += box.left - frame.left - 60;
			}
		}
	}
	private async one(): Promise<void> {
		const { view: view } = this;
		const hit = this.hits[this.current];
		if (!hit || view.readOnly) {
			return;
		}
		await view.leave();
		if (hit.s !== view.slideId) {
			this.go();
			return;
		}
		const body = view.find(view.scene, hit.at)?.b;
		if (!body) {
			return;
		}
		await view.run({ t: 'words', s: hit.s, at: hit.at, paras: replaceText(body, hit.p, hit.from, hit.to, this.instead.value) });
		await this.seek(true);
	}
	private async all(): Promise<void> {
		const { view: view } = this;
		const count = this.hits.length;
		if (!count || view.readOnly) {
			return;
		}
		await view.leave();
		await view.run({
			t: 'replace',
			find: this.bar.want.value,
			put: this.instead.value,
			...(this.bar.isExact ? { exact: true } : {}),
		});
		await this.seek(true);
		this.bar.count.textContent = t('ui.replaced', count);
	}
}
