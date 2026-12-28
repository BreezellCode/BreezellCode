import { TextIndex, indexOf, spotsOf, Spot } from '../pdf/find';
import { FindBar } from './find-bar';
import { t } from './kit';
import type { View } from './pdf';
import type { Sheet } from './pdf-sheet';

/** Finding in the whole file, page after page, from the one that is looked at. */
export class Finder {
	private readonly bar = new FindBar(this);
	hits: { leaf: number; spot: Spot }[] = [];
	current = -1;
	turn = 0;
	readonly texts = new Map<string, TextIndex>();
	constructor(private readonly view: View) {}
	get bars(): HTMLElement {
		return this.bar.box;
	}
	open(): void {
		if (!this.bars.isConnected) {
			this.bar.putOn(this.view.desk);
			this.bar.want.addEventListener('keydown', event => this.bar.keyIn(event, () => this.step(event.shiftKey ? -1 : 1)));
		}
		this.bar.show(getSelection()?.toString().trim());
	}
	close(): void {
		this.bars.hidden = true;
		this.turn++;
		this.hits = [];
		this.current = -1;
		this.texts.clear();
		this.glow();
		this.view.roll.focus({ preventScroll: true });
	}
	async seek(): Promise<void> {
		const turn = ++this.turn;
		const wanted = this.bar.want.value;
		const exact = this.bar.isExact;
		const { leaves } = this.view.model;
		const firstIndex = this.view.front();
		this.hits = [];
		this.current = -1;
		if (!wanted.trim()) {
			this.bar.count.textContent = '';
			this.glow();
			return;
		}
		let lastPause = performance.now();
		for (let offset = 0; offset < leaves.length; offset++) {
			const leafIndex = (firstIndex + offset) % leaves.length;
			const leaf = leaves[leafIndex];
			const key = `${leaf.id} ${this.view.key(leaf)}`;
			let pageIndex = this.texts.get(key);
			if (!pageIndex) {
				const { page } = await this.view.sheetOf(leaf);
				const content = await page.getTextContent();
				pageIndex = indexOf(content.items.filter(item => 'str' in item) as { str: string; hasEOL: boolean }[]);
				if (turn !== this.turn) {
					return;
				}
				this.texts.set(key, pageIndex);
				if (!this.view.sheets.has(leaf.id)) {
					page.cleanup();
				}
			}
			const found = spotsOf(pageIndex, wanted, exact);
			if (found.length) {
				this.hits.push(...found.map(spot => ({ leaf: leaf.id, spot })));
				if (this.current < 0) {
					this.current = 0;
					this.goHit();
				}
			}
			if (performance.now() - lastPause > 60) {
				lastPause = performance.now();
				this.tally(true);
				await new Promise(resolve => setTimeout(resolve));
				if (turn !== this.turn) {
					return;
				}
			}
		}
		const current = this.hits[this.current];
		const placeOf = new Map(leaves.map((leaf, position) => [leaf.id, position]));
		this.hits.sort((one, other) => placeOf.get(one.leaf)! - placeOf.get(other.leaf)!);
		this.current = current ? this.hits.indexOf(current) : -1;
		this.tally(false);
		this.glow();
	}
	tally(more: boolean): void {
		this.bar.count.textContent = this.hits.length
			? `${more ? '' : `${this.current + 1} / `}${this.hits.length}${more ? '…' : ''}`
			: more
				? '…'
				: t('ui.noHits');
	}
	step(by: number): void {
		if (!this.hits.length) {
			if (this.bars.hidden) {
				this.open();
			}
			return;
		}
		this.current = (this.current + by + this.hits.length) % this.hits.length;
		this.tally(false);
		this.goHit();
	}
	spotOf(sheet: Sheet, spot: Spot): Range | undefined {
		const firstText = sheet.textDivs?.[spot.firstPiece]?.firstChild;
		const lastText = sheet.textDivs?.[spot.lastPiece]?.firstChild;
		if (!firstText || !lastText) {
			return undefined;
		}
		const range = new Range();
		try {
			range.setStart(firstText, spot.firstLetter);
			range.setEnd(lastText, Math.min(spot.endLetter, lastText.textContent!.length));
		} catch {
			return undefined;
		}
		return range;
	}
	goHit(tries = 0): void {
		const hit = this.hits[this.current];
		if (!hit) {
			return;
		}
		const leafIndex = this.view.model.leaves.findIndex(leaf => leaf.id === hit.leaf);
		const sheet = this.view.sheets.get(hit.leaf);
		const range = sheet && this.spotOf(sheet, hit.spot);
		if (!range) {
			if (!tries) {
				void this.view.jump(leafIndex);
			}
			if (tries < 60) {
				setTimeout(() => this.hits[this.current] === hit && this.goHit(tries + 1), 50);
			}
			return;
		}
		const box = range.getBoundingClientRect();
		const frame = this.view.roll.getBoundingClientRect();
		if (box.top < frame.top + 50 || box.bottom > frame.bottom - 30) {
			this.view.roll.scrollTop += box.top - frame.top - frame.height * 0.35;
		}
		if (box.left < frame.left || box.right > frame.right) {
			this.view.roll.scrollLeft += box.left - frame.left - 60;
		}
		this.glow();
	}
	glow(): void {
		if (!this.hits.length) {
			CSS.highlights.delete('hit');
			CSS.highlights.delete('here');
			return;
		}
		const others: Range[] = [];
		const current: Range[] = [];
		this.hits.forEach((hit, hitIndex) => {
			const sheet = this.view.sheets.get(hit.leaf);
			if (!sheet?.textDivs) {
				return;
			}
			const range = this.spotOf(sheet, hit.spot);
			if (range) {
				(hitIndex === this.current ? current : others).push(range);
			}
		});
		CSS.highlights.set('hit', new Highlight(...others));
		CSS.highlights.set('here', new Highlight(...current));
	}
}
