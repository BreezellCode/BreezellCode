/** Where rows (or columns) lie, when most have one size and some their own. Ready for a million of them. */
export class Track {
	private readonly pos: Float64Array;
	constructor(
		readonly base: number,
		private readonly at: ArrayLike<number>,
		private readonly px: ArrayLike<number>,
	) {
		this.pos = new Float64Array(at.length);
		let extra = 0;
		for (let k = 0; k < at.length; k++) {
			this.pos[k] = at[k] * base + extra;
			extra += px[k] - base;
		}
	}
	/** The last own-sized one at or before `i`, or -1. */
	private last(i: number): number {
		let low = 0;
		let high = this.at.length - 1;
		let found = -1;
		while (low <= high) {
			const middle = (low + high) >> 1;
			if (this.at[middle] <= i) {
				found = middle;
				low = middle + 1;
			} else {
				high = middle - 1;
			}
		}
		return found;
	}
	size(i: number): number {
		const k = this.last(i);
		return k >= 0 && this.at[k] === i ? this.px[k] : this.base;
	}
	start(i: number): number {
		const k = this.last(i - 1);
		return k < 0 ? i * this.base : this.pos[k] + this.px[k] + (i - this.at[k] - 1) * this.base;
	}
	find(y: number): number {
		if (y <= 0) {
			return 0;
		}
		let low = 0;
		let high = this.at.length - 1;
		let found = -1;
		while (low <= high) {
			const middle = (low + high) >> 1;
			if (this.pos[middle] <= y) {
				found = middle;
				low = middle + 1;
			} else {
				high = middle - 1;
			}
		}
		if (found < 0) {
			return Math.floor(y / this.base);
		}
		const rest = y - this.pos[found] - this.px[found];
		return rest < 0 ? this.at[found] : this.at[found] + 1 + Math.floor(rest / this.base);
	}
	/** The next one from `i` on in this direction that is not hidden. */
	shown(i: number, step: number, max: number): number {
		while (i >= 0 && i <= max && this.size(i) === 0) {
			i += step;
		}
		return i;
	}
}
