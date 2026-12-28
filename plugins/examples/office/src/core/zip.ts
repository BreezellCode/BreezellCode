import * as zlib from 'node:zlib';
import { escapeAttr, escapeText, unescapeXml } from './escape';
import { Problem } from './problem';

/** Limits against files made to blow up: how large one part and all parts together may become, and how many there may be. */
const MAX_PART = 500 * 1024 * 1024;
const MAX_ALL = 2 * 1024 * 1024 * 1024;
const MAX_PARTS = 20000;

interface Entry {
	name: string;
	flags: number;
	method: number;
	time: number;
	crc: number;
	packed: number;
	size: number;
	offset: number;
	attrs: number;
	madeBy: number;
}

let crcTable: Uint32Array | undefined;
function crc32(data: Uint8Array): number {
	const native = (zlib as unknown as { crc32?: (data: Uint8Array) => number }).crc32;
	if (native) {
		return native(data) >>> 0;
	}
	if (!crcTable) {
		crcTable = new Uint32Array(256);
		for (let index = 0; index < 256; index++) {
			let value = index;
			for (let bit = 0; bit < 8; bit++) {
				value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
			}
			crcTable[index] = value >>> 0;
		}
	}
	let crc = 0xffffffff;
	for (let i = 0; i < data.length; i++) {
		crc = crcTable[(crc ^ data[i]) & 255] ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/**
 * An Office file's package. Parts that nobody sets are written back with the very bytes they came with,
 * still packed, so whatever the plugin does not understand stays as it was.
 */
export class Package {
	private readonly entries = new Map<string, Entry>();
	private readonly changed = new Map<string, Buffer | null>();
	private readonly lowerCaseNames = new Map<string, string>();

	constructor(private readonly source: Buffer) {
		if (source.length >= 8 && source.readUInt32BE(0) === 0xd0cf11e0) {
			throw new Problem('oldOrLocked');
		}
		let end = -1;
		for (let i = source.length - 22; i >= Math.max(0, source.length - 65557); i--) {
			if (source.readUInt32LE(i) === 0x06054b50) {
				end = i;
				break;
			}
		}
		if (end < 0) {
			throw new Problem('damaged');
		}
		const count = source.readUInt16LE(end + 10);
		let pos = source.readUInt32LE(end + 16);
		let totalSize = 0;
		if (count === 0xffff || pos === 0xffffffff || count > MAX_PARTS) {
			throw new Problem('tooLarge');
		}
		for (let i = 0; i < count; i++) {
			if (pos + 46 > source.length || source.readUInt32LE(pos) !== 0x02014b50) {
				throw new Problem('damaged');
			}
			const nameLength = source.readUInt16LE(pos + 28);
			const extraLength = source.readUInt16LE(pos + 30);
			const commentLength = source.readUInt16LE(pos + 32);
			const name = source.toString('utf8', pos + 46, pos + 46 + nameLength).replace(/\\/g, '/');
			const entry: Entry = {
				name,
				madeBy: source.readUInt16LE(pos + 4),
				flags: source.readUInt16LE(pos + 8),
				method: source.readUInt16LE(pos + 10),
				time: source.readUInt32LE(pos + 12),
				crc: source.readUInt32LE(pos + 16),
				packed: source.readUInt32LE(pos + 20),
				size: source.readUInt32LE(pos + 24),
				attrs: source.readUInt32LE(pos + 38),
				offset: source.readUInt32LE(pos + 42),
			};
			if (entry.flags & 1) {
				throw new Problem('locked');
			}
			if (entry.method !== 0 && entry.method !== 8) {
				throw new Problem('damaged');
			}
			totalSize += entry.size;
			if (entry.size > MAX_PART || totalSize > MAX_ALL) {
				throw new Problem('tooLarge');
			}
			this.entries.set(name, entry);
			this.lowerCaseNames.set(name.toLowerCase(), name);
			pos += 46 + nameLength + extraLength + commentLength;
		}
	}

	get names(): string[] {
		return [...new Set([...this.entries.keys(), ...this.changed.keys()])].filter(name => this.has(name));
	}
	/** The part's name as the package spells it. */
	find(name: string): string | undefined {
		const own = this.changed.has(name) || this.entries.has(name) ? name : this.lowerCaseNames.get(name.toLowerCase());
		return own !== undefined && this.changed.get(own) !== null ? own : undefined;
	}
	has(name: string): boolean {
		return this.find(name) !== undefined;
	}
	sizeOf(name: string): number {
		const own = this.find(name);
		return own === undefined ? 0 : (this.changed.get(own)?.length ?? this.entries.get(own)?.size ?? 0);
	}

	read(name: string): Buffer {
		const own = this.find(name);
		if (own === undefined) {
			throw new Problem('damaged', name);
		}
		const changed = this.changed.get(own);
		if (changed) {
			return changed;
		}
		const entry = this.entries.get(own)!;
		const raw = this.unpack(entry);
		let data: Buffer;
		try {
			data = entry.method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) });
		} catch {
			throw new Problem('damaged', own);
		}
		if (data.length !== entry.size || crc32(data) !== entry.crc) {
			throw new Problem('damaged', own);
		}
		return data;
	}
	text(name: string): string {
		const data = this.read(name);
		if (data.length > 1 && ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff))) {
			return new TextDecoder(data[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(data);
		}
		return data.toString('utf8', data[0] === 0xef && data[1] === 0xbb ? 3 : 0);
	}
	set(name: string, data: Buffer | string): void {
		this.changed.set(this.find(name) ?? name, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
	}
	/** What was set or removed so far; given to `restore`, the package is as it was then. */
	snapshot(): ReadonlyMap<string, Buffer | null> {
		return new Map(this.changed);
	}
	restore(before: ReadonlyMap<string, Buffer | null>): void {
		this.changed.clear();
		for (const [name, data] of before) {
			this.changed.set(name, data);
		}
	}
	/** The bytes that were set for a part; the same object as long as nobody sets it again. */
	changedData(name: string): Buffer | undefined {
		const own = this.find(name);
		return own === undefined ? undefined : (this.changed.get(own) ?? undefined);
	}
	remove(name: string): void {
		const own = this.find(name);
		if (own !== undefined) {
			this.changed.set(own, null);
		}
	}

	private unpack(entry: Entry): Buffer {
		if (entry.offset + 30 > this.source.length || this.source.readUInt32LE(entry.offset) !== 0x04034b50) {
			throw new Problem('damaged', entry.name);
		}
		const start = entry.offset + 30 + this.source.readUInt16LE(entry.offset + 26) + this.source.readUInt16LE(entry.offset + 28);
		if (start + entry.packed > this.source.length) {
			throw new Problem('damaged', entry.name);
		}
		return this.source.subarray(start, start + entry.packed);
	}

	build(): Buffer {
		const out: Buffer[] = [];
		const directory: Buffer[] = [];
		let pos = 0;
		let count = 0;
		for (const name of this.names) {
			const original = this.entries.get(name);
			const changed = this.changed.get(name);
			let entry: Entry;
			let data: Buffer;
			if (changed) {
				const packed = zlib.deflateRawSync(changed, { level: 6 });
				const isSmaller = packed.length < changed.length;
				data = isSmaller ? packed : changed;
				entry = {
					name,
					madeBy: original?.madeBy ?? 45,
					flags: 0x800,
					method: isSmaller ? 8 : 0,
					time: original?.time ?? 0x00210000,
					crc: crc32(changed),
					packed: data.length,
					size: changed.length,
					offset: 0,
					attrs: original?.attrs ?? 0,
				};
			} else {
				data = this.unpack(original!);
				entry = original!;
			}
			const nameBytes = Buffer.from(name, 'utf8');
			const localHead = Buffer.alloc(30);
			const flags = (entry.flags & ~8) | (nameBytes.length !== name.length ? 0x800 : 0);
			localHead.writeUInt32LE(0x04034b50, 0);
			localHead.writeUInt16LE(20, 4);
			localHead.writeUInt16LE(flags, 6);
			localHead.writeUInt16LE(entry.method, 8);
			localHead.writeUInt32LE(entry.time, 10);
			localHead.writeUInt32LE(entry.crc, 14);
			localHead.writeUInt32LE(entry.packed, 18);
			localHead.writeUInt32LE(entry.size, 22);
			localHead.writeUInt16LE(nameBytes.length, 26);
			const centralHead = Buffer.alloc(46);
			centralHead.writeUInt32LE(0x02014b50, 0);
			centralHead.writeUInt16LE(entry.madeBy, 4);
			centralHead.writeUInt16LE(20, 6);
			centralHead.writeUInt16LE(flags, 8);
			centralHead.writeUInt16LE(entry.method, 10);
			centralHead.writeUInt32LE(entry.time, 12);
			centralHead.writeUInt32LE(entry.crc, 16);
			centralHead.writeUInt32LE(entry.packed, 20);
			centralHead.writeUInt32LE(entry.size, 24);
			centralHead.writeUInt16LE(nameBytes.length, 28);
			centralHead.writeUInt32LE(entry.attrs >>> 0, 38);
			centralHead.writeUInt32LE(pos, 42);
			out.push(localHead, nameBytes, data);
			directory.push(centralHead, nameBytes);
			pos += 30 + nameBytes.length + data.length;
			count++;
		}
		const directoryBytes = Buffer.concat(directory);
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		end.writeUInt16LE(count, 8);
		end.writeUInt16LE(count, 10);
		end.writeUInt32LE(directoryBytes.length, 12);
		end.writeUInt32LE(pos, 16);
		return Buffer.concat([...out, directoryBytes, end]);
	}

	/** An empty package, for new files. */
	static empty(): Package {
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		return new Package(end);
	}

	// --- relations and content types, as every Office file has them ---

	relations(part: string): Map<string, { type: string; target: string; external: boolean }> {
		const out = new Map<string, { type: string; target: string; external: boolean }>();
		const name = relationsOf(part);
		if (!this.has(name)) {
			return out;
		}
		for (const match of this.text(name).matchAll(/<(?:\w+:)?Relationship\s([^<>]*?)\/?>/g)) {
			const attribute = (name: string) => {
				const found = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(match[1]);
				return found ? unescapeXml(found[1] ?? found[2]) : '';
			};
			const external = attribute('TargetMode') === 'External';
			const target = attribute('Target');
			out.set(attribute('Id'), {
				type: attribute('Type').replace(/^.*\//, ''),
				target: external ? target : resolvePart(part, target),
				external,
			});
		}
		return out;
	}
	/** Adds a relation from `part` and gives its id. */
	relate(
		part: string,
		type: string,
		target: string,
		external = false,
		kind = `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}`,
	): string {
		const name = relationsOf(part);
		const xml = this.has(name)
			? this.text(name)
			: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
		let number = 1;
		while (new RegExp(`Id\\s*=\\s*["']rId${number}["']`).test(xml)) {
			number++;
		}
		const relation = `<Relationship Id="rId${number}" Type="${kind}" Target="${escapeAttr(external ? target : '/' + target)}"${external ? ' TargetMode="External"' : ''}/>`;
		this.set(
			name,
			/<\/(?:\w+:)?Relationships\s*>/.test(xml)
				? xml.replace(/<\/(?:\w+:)?Relationships\s*>/, end => relation + end)
				: xml.replace(/<((?:\w+:)?Relationships)([^>]*)\/>/, (_, tag, attributes) => `<${tag}${attributes}>${relation}</${tag}>`),
		);
		return `rId${number}`;
	}
	unrelate(part: string, test: (relation: { id: string; type: string; target: string }) => boolean): void {
		const name = relationsOf(part);
		if (!this.has(name)) {
			return;
		}
		const relations = this.relations(part);
		this.set(
			name,
			this.text(name).replace(/<(?:\w+:)?Relationship\s[^>]*?(?:\/>|>\s*<\/(?:\w+:)?Relationship>)/g, element => {
				const id = /\sId\s*=\s*["']([^"']*)["']/.exec(element)?.[1] ?? '';
				const relation = relations.get(id);
				return relation && test({ id, ...relation }) ? '' : element;
			}),
		);
	}
	contentType(part: string, type: string | undefined): void {
		const name = '[Content_Types].xml';
		const xml = this.text(name);
		const path = '/' + part;
		let next = xml.replace(/<(?:\w+:)?Override\s[^>]*?(?:\/>|>\s*<\/(?:\w+:)?Override>)/g, element =>
			(/PartName\s*=\s*["']([^"']*)["']/.exec(element)?.[1] ?? '').toLowerCase() === path.toLowerCase() ? '' : element,
		);
		if (type) {
			next = next.replace(
				/<\/((?:\w+:)?)Types\s*>/,
				(end, prefix) => `<${prefix}Override PartName="${escapeAttr(path)}" ContentType="${type}"/>${end}`,
			);
		}
		if (next !== xml) {
			this.set(name, next);
		}
	}
	defaultType(extension: string, type: string): void {
		const xml = this.text('[Content_Types].xml');
		if (new RegExp(`<(?:\\w+:)?Default\\s[^>]*Extension\\s*=\\s*["']${extension}["']`, 'i').test(xml)) {
			return;
		}
		this.set(
			'[Content_Types].xml',
			xml.replace(
				/(<((?:\w+:)?)Types[^>]*>)/,
				(start, _t, prefix) => `${start}<${prefix}Default Extension="${extension}" ContentType="${type}"/>`,
			),
		);
	}
	/** Parts that can be reached from the package's own relations. */
	reachable(): Set<string> {
		const out = new Set<string>();
		const visit = (part: string) => {
			for (const relation of this.relations(part).values()) {
				const name = relation.external ? undefined : this.find(relation.target);
				if (name !== undefined && !out.has(name)) {
					out.add(name);
					visit(name);
				}
			}
		};
		visit('');
		return out;
	}
	/** Takes away the parts that could be reached before and cannot now. */
	removeUnreachable(before: Set<string>): void {
		const reachable = this.reachable();
		for (const name of before) {
			if (!reachable.has(name)) {
				this.remove(name);
				this.remove(relationsOf(name));
				this.contentType(name, undefined);
			}
		}
	}
	/** The main part (the workbook, the document, the presentation). */
	mainPart(): string {
		for (const relation of this.relations('').values()) {
			if (relation.type === 'officeDocument' && this.has(relation.target)) {
				return this.find(relation.target)!;
			}
		}
		throw new Problem('damaged');
	}
}

export const relationsOf = (part: string): string => {
	const folderEnd = part.lastIndexOf('/');
	return `${part.slice(0, folderEnd + 1)}_rels/${part.slice(folderEnd + 1)}.rels`;
};
export function resolvePart(from: string, target: string): string {
	const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
	let name = target;
	try {
		name = decodeURI(target.replace(/%(?![0-9a-f]{2})/gi, '%25'));
	} catch {
		/* no text in UTF-8: the name as it stands */
	}
	for (const part of name.split('/')) {
		if (part === '..') {
			parts.pop();
		} else if (part && part !== '.') {
			parts.push(part);
		}
	}
	return parts.join('/');
}

export { escapeAttr, escapeText, unescapeXml };
