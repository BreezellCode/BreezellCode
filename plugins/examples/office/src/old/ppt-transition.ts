import { firstOf, DrawingRecord } from './escher';
import { RECORD } from './ppt-records';
import { attrs } from './pptx-out';

/** The bits of a slide's show: what goes on to the next one, and whether it is left out. */
const SHOW = { click: 1, hidden: 4, time: 0x400 };
const SPEEDS = ['slow', 'med', 'fast'];
const SIDES = ['l', 'u', 'r', 'd', 'lu', 'ru', 'ld', 'rd'];

/** How a slide is shown. `records`: those that it consists of. */
export function slideShowOf(records: DrawingRecord[]): { isHidden: boolean; transition?: string } {
	const record = firstOf(records, RECORD.slideShowInfo);
	const flags = record && record.end - record.start >= 12 ? record.buffer.readUInt16LE(record.start + 10) : 0;
	return { isHidden: !!(flags & SHOW.hidden), transition: record && transitionXml(record, flags) };
}
function transitionXml(record: DrawingRecord, flags: number): string {
	const direction = record.buffer[record.start + 8];
	const kind = record.buffer[record.start + 9];
	const speed = SPEEDS[record.buffer[record.start + 12]] ?? 'fast';
	const advanceAfter = flags & SHOW.time ? record.buffer.readInt32LE(record.start) : undefined;
	const effect = effectXml(kind, direction);
	if (!effect && advanceAfter === undefined && flags & SHOW.click) {
		return '';
	}
	return `<p:transition${attrs({ spd: speed, advClick: flags & SHOW.click ? undefined : 0, advTm: advanceAfter })}>${effect ?? (kind === 0 && direction ? '<p:cut thruBlk="1"/>' : '')}</p:transition>`;
}
/** Undefined for a kind that the new format has not. */
function effectXml(kind: number, direction: number): string | undefined {
	const side = SIDES[direction] ?? 'l';
	const orientation = direction === 1 ? 'horz' : 'vert';
	const effect = (name: string, attributes = '') => `<p:${name}${attributes ? ` ${attributes}` : ''}/>`;
	const effects: Record<number, string | undefined> = {
		1: effect('random'),
		2: effect('blinds', `dir="${orientation}"`),
		3: effect('checker', `dir="${direction === 1 ? 'vert' : 'horz'}"`),
		4: effect('cover', `dir="${side}"`),
		5: effect('dissolve'),
		6: effect('fade', 'thruBlk="1"'),
		7: effect('pull', `dir="${side}"`),
		8: effect('randomBar', `dir="${orientation}"`),
		9: effect('strips', `dir="${['lu', 'ru', 'ld', 'rd'].includes(side) ? side : 'ld'}"`),
		10: effect('wipe', `dir="${side}"`),
		11: effect('zoom', `dir="${direction === 1 ? 'in' : 'out'}"`),
		13: effect('split', `orient="${direction < 2 ? 'horz' : 'vert'}" dir="${direction % 2 ? 'in' : 'out'}"`),
		17: effect('diamond'),
		18: effect('plus'),
		19: effect('wedge'),
		20: effect('push', `dir="${side}"`),
		21: effect('comb', `dir="${direction === 1 ? 'vert' : 'horz'}"`),
		22: effect('newsflash'),
		23: effect('fade'),
		26: effect('wheel', `spokes="${direction || 1}"`),
		27: effect('circle'),
	};
	return effects[kind];
}
