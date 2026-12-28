import { Problem } from './problem';

/** The container of the old Office files, and of new ones with a password: a small file system in one file ([MS-CFB]). */
const MAGIC = 0xd0cf11e0a1b11ae1n;
const END = 0xfffffffe;
const FREE = 0xffffffff;
const FAT_SECTOR = 0xfffffffd;
const TABLE_SECTOR = 0xfffffffc;
/** So many places of the FAT stand in the head of the file; those of a longer one stand in table sectors. */
const FATS_IN_HEAD = 109;
/** A shorter stream lies in the small area, in blocks of 64 bytes. */
const SMALL_LIMIT = 4096;
export const isCfb = (bytes: Uint8Array): boolean =>
	bytes.length >= 512 && new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0) === MAGIC;

interface Entry {
	name: string;
	type: number;
	left: number;
	right: number;
	child: number;
	start: number;
	size: number;
}
export class Cfb {
	private readonly size: number;
	private readonly fat: number[] = [];
	private readonly smallFat: number[] = [];
	private readonly entries: Entry[] = [];
	private readonly smallStreams: Buffer;
	private readonly paths = new Map<string, Entry>();
	constructor(private readonly source: Buffer) {
		if (!isCfb(source)) {
			throw new Problem('damaged');
		}
		this.size = 1 << source.readUInt16LE(30);
		if (this.size !== 512 && this.size !== 4096) {
			throw new Problem('damaged');
		}
		this.readFat();
		this.readDirectory(source.readUInt32LE(48));
		const miniTable = this.chain(source.readUInt32LE(60));
		for (let i = 0; i + 4 <= miniTable.length; i += 4) {
			this.smallFat.push(miniTable.readUInt32LE(i));
		}
		const root = this.entries[0];
		this.smallStreams = root ? this.chain(root.start).subarray(0, root.size) : Buffer.alloc(0);
		if (root) {
			this.collectPaths(root.child, '', new Set());
		}
	}
	private readFat(): void {
		const { source: src } = this;
		const fatSectors: number[] = [];
		for (let i = 0; i < FATS_IN_HEAD; i++) {
			fatSectors.push(src.readUInt32LE(76 + i * 4));
		}
		let nextTableSector = src.readUInt32LE(68);
		const numbersPerSector = this.size / 4;
		for (let guard = Math.min(src.readUInt32LE(72), src.length / this.size); guard > 0 && nextTableSector < END; guard--) {
			const tableSector = this.sector(nextTableSector);
			for (let i = 0; i < numbersPerSector - 1; i++) {
				fatSectors.push(tableSector.readUInt32LE(i * 4));
			}
			nextTableSector = tableSector.readUInt32LE((numbersPerSector - 1) * 4);
		}
		if (fatSectors.length > src.length / this.size + FATS_IN_HEAD) {
			throw new Problem('damaged');
		}
		for (const fatSector of fatSectors) {
			if (fatSector < TABLE_SECTOR) {
				const fatPart = this.sector(fatSector);
				for (let i = 0; i < numbersPerSector; i++) {
					this.fat.push(fatPart.readUInt32LE(i * 4));
				}
			}
		}
	}
	private readDirectory(firstSector: number): void {
		const directory = this.chain(firstSector);
		for (let i = 0; i + 128 <= directory.length; i += 128) {
			const nameLength = directory.readUInt16LE(i + 64);
			this.entries.push({
				name: directory.toString('utf16le', i, i + Math.max(0, Math.min(64, nameLength) - 2)),
				type: directory[i + 66],
				left: directory.readUInt32LE(i + 68),
				right: directory.readUInt32LE(i + 72),
				child: directory.readUInt32LE(i + 76),
				start: directory.readUInt32LE(i + 116),
				size: directory.readUInt32LE(i + 120),
			});
		}
	}
	/** The streams of a folder and of those in it; `seen` keeps a damaged directory from going round in circles. */
	private collectPaths(firstEntry: number, folder: string, seen: Set<number>): void {
		const waiting = [firstEntry];
		while (waiting.length) {
			const index = waiting.pop()!;
			const entry = this.entries[index];
			if (!entry || seen.has(index)) {
				continue;
			}
			seen.add(index);
			waiting.push(entry.left, entry.right);
			if (entry.type === 2) {
				this.paths.set(`${folder}${entry.name}`, entry);
			} else if (entry.type === 1) {
				this.collectPaths(entry.child, `${folder}${entry.name}/`, seen);
			}
		}
	}
	private sector(index: number): Buffer {
		const start = (index + 1) * this.size;
		if (start >= this.source.length) {
			throw new Problem('damaged');
		}
		const sector = this.source.subarray(start, start + this.size);
		return sector.length === this.size ? sector : Buffer.concat([sector, Buffer.alloc(this.size - sector.length)]);
	}
	private chain(first: number): Buffer {
		const sectors: Buffer[] = [];
		for (let guard = Math.min(this.fat.length, this.source.length / this.size) + 1; first < TABLE_SECTOR && guard > 0; guard--) {
			sectors.push(this.sector(first));
			first = this.fat[first] ?? END;
		}
		return Buffer.concat(sectors);
	}
	/** Every stream, folders before it: `WordDocument`, `ObjectPool/_1/Ole10Native`. */
	get names(): string[] {
		return [...this.paths.keys()];
	}
	has(path: string): boolean {
		return this.paths.has(path);
	}
	read(path: string): Buffer {
		const entry = this.paths.get(path);
		if (!entry) {
			throw new Problem('damaged', path);
		}
		if (entry.size >= SMALL_LIMIT) {
			return this.chain(entry.start).subarray(0, entry.size);
		}
		const pieces: Buffer[] = [];
		let smallSector = entry.start;
		for (let guard = this.smallFat.length + 1; smallSector < TABLE_SECTOR && guard > 0; guard--) {
			pieces.push(this.smallStreams.subarray(smallSector * 64, smallSector * 64 + 64));
			smallSector = this.smallFat[smallSector] ?? END;
		}
		return Buffer.concat(pieces).subarray(0, entry.size);
	}
}

/** A folder or a stream of a container that is being written. */
interface Node {
	name: string;
	data?: Uint8Array;
	kids: Map<string, Node>;
	id: number;
	start: number;
}
/** The folders and streams that these paths name, the root first and every folder before what is in it. */
function nodesOf(streams: Record<string, Uint8Array>): Node[] {
	const root: Node = { name: 'Root Entry', kids: new Map(), id: 0, start: END };
	const nodes: Node[] = [root];
	for (const [path, data] of Object.entries(streams)) {
		let folder = root;
		const names = path.split('/');
		names.forEach((name, i) => {
			let node = folder.kids.get(name);
			if (!node) {
				node = { name, kids: new Map(), id: nodes.length, start: END };
				folder.kids.set(name, node);
				nodes.push(node);
			}
			if (i === names.length - 1) {
				node.data = data;
			}
			folder = node;
		});
	}
	return nodes;
}

/** The numbers of a table, four bytes each, in whole sectors. */
function tableOf(numbers: number[]): Buffer {
	const table = Buffer.alloc(Math.ceil((numbers.length * 4) / 512) * 512, 0xff);
	numbers.forEach((next, index) => table.writeUInt32LE(next, index * 4));
	return table;
}
/** Adds a chain of so many links to a table, and says where it begins. */
function addChain(table: number[], count: number): number {
	const first = table.length;
	for (let i = 0; i < count; i++) {
		table.push(i === count - 1 ? END : first + i + 1);
	}
	return first;
}

/** The sectors of a container that is being written, with the table of which follows which. */
class Sectors {
	readonly body: Buffer[] = [];
	readonly fat: number[] = [];
	/** Puts these bytes into sectors of their own, and says which one is the first. */
	put(bytes: Uint8Array): number {
		if (!bytes.length) {
			return END;
		}
		const count = Math.ceil(bytes.length / 512);
		this.body.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), Buffer.alloc(count * 512 - bytes.length));
		return addChain(this.fat, count);
	}
}

/** Puts every stream in its place; the short ones come together in the small area, which is given back with its table. */
function placeStreams(nodes: Node[], sectors: Sectors): { smallArea: Buffer; mini: number[] } {
	const smallData: Buffer[] = [];
	const mini: number[] = [];
	for (const node of nodes) {
		if (!node.data) {
			continue;
		}
		if (node.data.length >= SMALL_LIMIT) {
			node.start = sectors.put(node.data);
		} else if (node.data.length) {
			const blockCount = Math.ceil(node.data.length / 64);
			node.start = addChain(mini, blockCount);
			smallData.push(Buffer.from(node.data), Buffer.alloc(blockCount * 64 - node.data.length));
		}
	}
	return { smallArea: Buffer.concat(smallData), mini };
}

/** The directory: what is in a folder hangs on it as a tree in the order of the names. */
function directoryOf(nodes: Node[], smallSize: number): Buffer {
	const byName = (a: string, b: string) => a.length - b.length || (a.toUpperCase() < b.toUpperCase() ? -1 : 1);
	const links = new Map<Node, { left: number; right: number; child: number }>();
	nodes.forEach(node => links.set(node, { left: FREE, right: FREE, child: FREE }));
	const linkTree = (siblings: Node[]): number => {
		if (!siblings.length) {
			return FREE;
		}
		const middle = siblings.length >> 1;
		const node = siblings[middle];
		const link = links.get(node)!;
		link.left = linkTree(siblings.slice(0, middle));
		link.right = linkTree(siblings.slice(middle + 1));
		return node.id;
	};
	nodes.forEach(node => {
		links.get(node)!.child = linkTree([...node.kids.values()].sort((a, b) => byName(a.name, b.name)));
	});
	const directory = Buffer.alloc(Math.ceil(nodes.length / 4) * 512);
	for (let i = 0; i < directory.length / 128; i++) {
		const node = nodes[i];
		const entryStart = i * 128;
		if (!node) {
			directory.fill(0xff, entryStart + 68, entryStart + 80);
			continue;
		}
		const link = links.get(node)!;
		const encodedName = Buffer.from(node.name.slice(0, 31), 'utf16le');
		encodedName.copy(directory, entryStart);
		directory.writeUInt16LE(encodedName.length + 2, entryStart + 64);
		directory[entryStart + 66] = i === 0 ? 5 : node.data ? 2 : 1;
		directory[entryStart + 67] = 1;
		directory.writeUInt32LE(link.left, entryStart + 68);
		directory.writeUInt32LE(link.right, entryStart + 72);
		directory.writeUInt32LE(link.child, entryStart + 76);
		directory.writeUInt32LE(node.start === END && i && !node.data ? 0 : node.start, entryStart + 116);
		directory.writeUInt32LE(i === 0 ? smallSize : (node.data?.length ?? 0), entryStart + 120);
	}
	return directory;
}

/** Where the FAT lies at the end of the file, and the tables of its sectors that find no room in the head. */
interface FatPlace {
	fatStart: number;
	fatCount: number;
	tableStart: number;
	tableCount: number;
}
/** Makes room in the FAT for the sectors it takes itself, which makes it longer. */
function placeFat(fat: number[]): FatPlace {
	let fatCount = 0;
	let tableCount = 0;
	for (;;) {
		const neededFats = Math.ceil((fat.length + fatCount + tableCount) / 128);
		const neededTables = Math.max(0, Math.ceil((neededFats - FATS_IN_HEAD) / 127));
		if (neededFats === fatCount && neededTables === tableCount) {
			break;
		}
		fatCount = neededFats;
		tableCount = neededTables;
	}
	const fatStart = fat.length;
	for (let i = 0; i < fatCount; i++) {
		fat.push(FAT_SECTOR);
	}
	const tableStart = fat.length;
	for (let i = 0; i < tableCount; i++) {
		fat.push(TABLE_SECTOR);
	}
	return { fatStart, fatCount, tableStart, tableCount };
}
function fatTablesOf({ fatStart, fatCount, tableStart, tableCount }: FatPlace): Buffer {
	const tables = Buffer.alloc(tableCount * 512, 0xff);
	for (let i = FATS_IN_HEAD; i < fatCount; i++) {
		const tableIndex = i - FATS_IN_HEAD;
		tables.writeUInt32LE(fatStart + i, Math.floor(tableIndex / 127) * 512 + (tableIndex % 127) * 4);
	}
	for (let i = 0; i < tableCount; i++) {
		tables.writeUInt32LE(i === tableCount - 1 ? END : tableStart + i + 1, i * 512 + 508);
	}
	return tables;
}

function headOf(directoryStart: number, miniTableStart: number, miniTableSize: number, place: FatPlace): Buffer {
	const { fatStart, fatCount, tableStart, tableCount } = place;
	const head = Buffer.alloc(512);
	head.writeBigUInt64BE(MAGIC, 0);
	head.writeUInt16LE(0x3e, 24);
	head.writeUInt16LE(3, 26);
	head.writeUInt16LE(0xfffe, 28);
	head.writeUInt16LE(9, 30);
	head.writeUInt16LE(6, 32);
	head.writeUInt32LE(fatCount, 44);
	head.writeUInt32LE(directoryStart, 48);
	head.writeUInt32LE(SMALL_LIMIT, 56);
	head.writeUInt32LE(miniTableStart, 60);
	head.writeUInt32LE(miniTableSize / 512, 64);
	head.writeUInt32LE(tableCount ? tableStart : END, 68);
	head.writeUInt32LE(tableCount, 72);
	for (let i = 0; i < FATS_IN_HEAD; i++) {
		head.writeUInt32LE(i < fatCount ? fatStart + i : FREE, 76 + i * 4);
	}
	return head;
}

/** A container with these streams; `/` in a name makes folders. */
export function writeCfb(streams: Record<string, Uint8Array>): Buffer {
	const nodes = nodesOf(streams);
	const sectors = new Sectors();
	const { smallArea, mini } = placeStreams(nodes, sectors);
	nodes[0].start = sectors.put(smallArea);
	const miniTable = tableOf(mini);
	const miniTableStart = sectors.put(miniTable);
	const directoryStart = sectors.put(directoryOf(nodes, smallArea.length));
	const place = placeFat(sectors.fat);
	const head = headOf(directoryStart, miniTableStart, miniTable.length, place);
	return Buffer.concat([head, ...sectors.body, tableOf(sectors.fat), fatTablesOf(place)]);
}
