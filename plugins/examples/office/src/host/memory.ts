import * as fs from 'node:fs/promises';
import * as path from 'node:path';

interface Kept {
	places: Record<string, unknown>;
	signatures: string[];
	name?: string;
}
const FILES = 200;
/** What pages want to find again: where someone stopped reading in a file, and for all files their signatures and the name their comments carry. It stays on this computer. */
export class Memory {
	private readonly file: string;
	private news: { places: Record<string, unknown>; signatures?: string[]; name?: string } = { places: {} };
	private wait?: NodeJS.Timeout;
	private line: Promise<void> = Promise.resolve();
	constructor(folder: string) {
		this.file = path.join(folder, 'remembered.json');
	}
	private async read(): Promise<Kept> {
		try {
			const stored = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<Kept>;
			return {
				places: stored.places && typeof stored.places === 'object' ? stored.places : {},
				signatures: Array.isArray(stored.signatures) ? stored.signatures.filter(signature => typeof signature === 'string') : [],
				...(typeof stored.name === 'string' ? { name: stored.name } : {}),
			};
		} catch {
			return { places: {}, signatures: [] };
		}
	}
	async of(key: string): Promise<{ place?: unknown; signatures: string[]; name?: string }> {
		await this.write();
		const { places, ...rest } = await this.read();
		return { place: places[key], ...rest };
	}
	/** Told at every step of the reading, so it is written once things are quiet. */
	keep(key: string, told: { place?: unknown; signatures?: unknown; name?: unknown }): void {
		if (told.place !== undefined && JSON.stringify(told.place).length < 4096) {
			this.news.places[key] = told.place;
		}
		if (Array.isArray(told.signatures)) {
			this.news.signatures = told.signatures
				.filter(
					(signature): signature is string =>
						typeof signature === 'string' && /^data:image\//.test(signature) && signature.length < 3e6,
				)
				.slice(0, 4);
		}
		if (typeof told.name === 'string') {
			this.news.name = told.name.slice(0, 200);
		}
		clearTimeout(this.wait);
		this.wait = setTimeout(() => void this.write(), 1500);
	}
	/** Other windows write here too: only what is new here is put into what is there. */
	write(): Promise<void> {
		clearTimeout(this.wait);
		const { places, signatures, name } = this.news;
		if (!Object.keys(places).length && !signatures && name === undefined) {
			return this.line;
		}
		this.news = { places: {} };
		return (this.line = this.line
			.then(async () => {
				const stored = await this.read();
				for (const [key, place] of Object.entries(places)) {
					delete stored.places[key];
					stored.places[key] = place;
				}
				const lastPlaces = Object.entries(stored.places).slice(-FILES);
				const ownFile = `${this.file}.${process.pid}`;
				await fs.mkdir(path.dirname(this.file), { recursive: true });
				await fs.writeFile(
					ownFile,
					JSON.stringify({
						places: Object.fromEntries(lastPlaces),
						signatures: signatures ?? stored.signatures,
						name: name ?? stored.name,
					}),
					{ mode: 0o600 },
				);
				await fs.rename(ownFile, this.file);
			})
			.catch(error => console.warn(`office: ${String(error)}`)));
	}
}
