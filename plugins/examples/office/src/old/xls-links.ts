import { Area, areaName } from '../engine/formula';
import type { BiffRecord } from './biff';
import { RECORD, XlsContext } from './xls-context';
import type { SheetOut } from './xlsx-out';

const FLAG = { path: 1, location: 8, description: 0x10, frame: 0x80, plainPath: 0x100 };
/** How the path is written, by the id in front of it. */
const URL_ID = 'e0c9ea79f9bace118c8200aa004ba90b';
const FILE_ID = '0303000000000000c000000000000046';
const beforeZero = (text: string) => text.replace(/\0[\s\S]*$/, '');

/** The links of a sheet, whose hints come in records of their own. */
export class XlsLinks {
	private readonly links: { area: Area; to: string }[] = [];
	private readonly tips: { area: Area; text: string }[] = [];
	constructor(
		private readonly context: XlsContext,
		private readonly sheet: SheetOut,
	) {}
	/** Whether the record is about links. */
	read(record: BiffRecord): boolean {
		const { data: bytes } = record;
		switch (record.id) {
			case RECORD.link: {
				const target = linkOf(bytes);
				if (target) {
					this.links.push({ area: this.context.areaAt(bytes, 0), to: target });
				}
				return true;
			}
			case RECORD.linkTip:
				this.tips.push({ area: this.context.areaAt(bytes, 2), text: beforeZero(bytes.toString('utf16le', 10)) });
				return true;
			default:
				return false;
		}
	}
	write(): void {
		for (const { area, to } of this.links) {
			const tip = this.tips.find(candidate => areaName(candidate.area) === areaName(area))?.text;
			this.sheet.links.push({ area, to, ...(tip ? { tip } : {}) });
		}
	}
}

/** Where a link leads ([MS-OSHARED] 2.3.7.1). */
function linkOf(bytes: Buffer): string | undefined {
	let at = 28;
	const u32 = () => {
		at += 4;
		return bytes.readUInt32LE(at - 4);
	};
	const readWide = (length: number) => {
		const text = bytes.toString('utf16le', at, at + length);
		at += length;
		return beforeZero(text);
	};
	const flags = u32();
	let target = '';
	if (flags & FLAG.description) {
		readWide(u32() * 2);
	}
	if (flags & FLAG.frame) {
		readWide(u32() * 2);
	}
	if (flags & FLAG.plainPath) {
		target = readWide(u32() * 2);
	} else if (flags & FLAG.path) {
		const id = bytes.toString('hex', at, at + 16);
		at += 16;
		if (id === URL_ID) {
			const length = u32();
			const end = at + length;
			target = readWide(length);
			at = end;
		} else if (id === FILE_ID) {
			const levelsUp = bytes.readUInt16LE(at);
			at += 2;
			const length = u32();
			const shortPath = beforeZero(bytes.toString('latin1', at, at + length));
			at += length + 24;
			const hasLongPath = u32();
			if (hasLongPath) {
				const length = u32();
				at += 2;
				target = readWide(length);
			}
			target = '../'.repeat(levelsUp) + (target || shortPath).replace(/\\/g, '/');
		} else {
			return undefined;
		}
	}
	const location = flags & FLAG.location ? readWide(u32() * 2) : '';
	return target ? target + (location ? `#${location}` : '') : location ? `#${location}` : undefined;
}
