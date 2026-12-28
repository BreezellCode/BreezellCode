import { clamp } from './geometry';
import type { Shown } from './picture-draw';

/** Between two pictures while one takes the place of the other, in points. */
const GAP = 16;
/** A finger that is faster than this goes on to the next picture, in points per millisecond. */
const FAST = 0.3;
/** The picture beside the shown one, while a finger pulls it in. */
export class Pull {
	/** How far everything is pulled, in canvas pixels. */
	by = 0;
	shown?: Shown;
	private slide?: { from: number; to: number; at: number; time: number };
	constructor(
		/** 1 for the next one, -1 for the one before. */ readonly side: 1 | -1,
		/** Its number in the folder; -1: there is none. */ readonly index: number,
	) {}
	/** How far away the one beside lies. */
	static distance(width: number, dots: number): number {
		return width + GAP * dots;
	}
	move(by: number): void {
		this.by = this.index < 0 ? by * 0.3 : by;
	}
	/** The finger is gone: on to the other one, or back. */
	letGo(speed: number, width: number, dots: number, isSlow: boolean): void {
		const isFast = Math.abs(speed) > FAST * dots;
		const isOn = this.index >= 0 && (isFast ? speed * this.by > 0 : Math.abs(this.by) > width / 3);
		const to = isOn ? -this.side * Pull.distance(width, dots) : 0;
		const time = isSlow ? clamp(Math.abs(to - this.by) / Math.max(Math.abs(speed), dots), 140, 260) : 0;
		this.slide = { from: this.by, to, at: performance.now(), time };
	}
	/** Goes on by itself; true when it has come to its end. */
	step(): boolean {
		const { slide } = this;
		if (!slide) {
			return false;
		}
		const progress = slide.time ? Math.min(1, (performance.now() - slide.at) / slide.time) : 1;
		this.by = slide.from + (slide.to - slide.from) * (1 - (1 - progress) ** 3);
		return progress === 1;
	}
	/** Goes to its end at once. */
	end(): void {
		if (this.slide) {
			this.slide.time = 0;
		}
	}
	get isSliding(): boolean {
		return !!this.slide;
	}
	/** Whether the other picture takes the place. */
	get isOn(): boolean {
		return !!this.slide?.to;
	}
}
