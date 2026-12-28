import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const MOST = 20;
/** The files that were opened in windows of their own, the last one first. */
export class Recent {
	constructor(private readonly file: string) {}
	private async read(): Promise<string[]> {
		try {
			const files = JSON.parse(await fs.readFile(this.file, 'utf8')) as unknown;
			return Array.isArray(files) ? files.filter(file => typeof file === 'string') : [];
		} catch {
			return [];
		}
	}
	private async write(files: string[]): Promise<void> {
		await fs.mkdir(path.dirname(this.file), { recursive: true });
		const ownFile = `${this.file}.${process.pid}`;
		await fs.writeFile(ownFile, JSON.stringify(files));
		await fs.rename(ownFile, this.file);
	}
	async add(file: string): Promise<void> {
		try {
			await this.write([file, ...(await this.read()).filter(other => other !== file)].slice(0, MOST));
		} catch {
			/* only a convenience */
		}
	}
	/** Those that are still there. */
	async list(): Promise<{ path: string; name: string; folder: string }[]> {
		const files = await this.read();
		const exists = await Promise.all(
			files.map(file =>
				fs.access(file).then(
					() => true,
					() => false,
				),
			),
		);
		return files
			.filter((_file, index) => exists[index])
			.map(file => ({ path: file, name: path.basename(file), folder: path.dirname(file) }));
	}
	async clear(): Promise<void> {
		await this.write([]);
	}
}
