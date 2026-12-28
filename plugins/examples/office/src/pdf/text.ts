import { PDFFont } from '@cantoo/pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { arrange } from './order';
import { Problem } from '../core/problem';
import { TextIndex, indexOf, Spot } from './find';
import { library, places } from './load-library';

interface Item {
	str: string;
	hasEOL: boolean;
	transform: number[];
	width: number;
	height: number;
	fontName: string;
}
export interface PageText {
	items: Item[];
	index: TextIndex;
	styles: Record<string, { ascent: number; descent: number }>;
	/** What of the page is seen, and how it is turned by the file. */ view: number[];
	turn: number;
}
export interface FieldInfo {
	name: string;
	type: string;
	value: unknown;
	options?: string[];
	page: number;
	readonly?: boolean;
	max?: number;
}
export interface NoteInfo {
	key: string;
	page: number;
	kind: string;
	text: string;
	by: string;
}


/** Reads the text, the fields and the notes of one PDF. It goes again when nothing was asked for a while. */
export class Reader {
	private doc?: Promise<PDFDocumentProxy>;
	private rest?: NodeJS.Timeout;
	private readonly kept = new Map<number, PageText>();
	constructor(
		private readonly bytes: Uint8Array,
		private readonly data: string,
		private readonly password?: string,
	) {}
	private open(): Promise<PDFDocumentProxy> {
		clearTimeout(this.rest);
		this.rest = setTimeout(() => this.close(), 30_000);
		this.rest.unref?.();
		return (this.doc ??= library()
			.getDocument({
				data: new Uint8Array(this.bytes),
				password: this.password,
				verbosity: 0,
				...places(this.data),
				useSystemFonts: true,
				isOffscreenCanvasSupported: false,
			})
			.promise.catch((error: Error) => {
				throw new Problem(error.name === 'PasswordException' ? 'pdfPassword' : 'damaged', '');
			}));
	}
	close(): void {
		clearTimeout(this.rest);
		void this.doc?.then(doc => doc.loadingTask.destroy()).catch(() => {});
		this.doc = undefined;
		this.kept.clear();
	}
	async count(): Promise<number> {
		return (await this.open()).numPages;
	}
	async page(pageIndex: number): Promise<PageText> {
		let text = this.kept.get(pageIndex);
		if (!text) {
			const page = await (await this.open()).getPage(pageIndex + 1).catch(() => undefined);
			if (!page) {
				return { items: [], index: indexOf([]), styles: {}, view: [0, 0, 612, 792], turn: 0 };
			}
			const content = await page
				.getTextContent()
				.catch(() => ({ items: [], styles: {} })); /* a damaged page is shown as far as it goes; and reads as empty */
			const items = content.items.filter(item => 'str' in item) as unknown as Item[];
			text = { items, index: indexOf(items), styles: content.styles as PageText['styles'], view: page.view, turn: page.rotate };
			page.cleanup();
			if (this.kept.size > 200) {
				this.kept.clear();
			}
			this.kept.set(pageIndex, text);
		}
		return text;
	}
	async plain(pageIndex: number): Promise<string> {
		const { items, view } = await this.page(pageIndex);
		if (items.every(item => !item.transform[1] && !item.transform[2] && item.transform[0] > 0)) {
			return arrange(
				items.map(item => {
					const height = Math.abs(item.transform[3]) || item.height;
					return {
						str: item.str.replace(/\0/g, ''),
						x: item.transform[4],
						y: view[3] - item.transform[5] - height,
						w: item.width,
						h: height,
					};
				}),
			);
		}
		return items
			.map(item => item.str + (item.hasEOL ? '\n' : ''))
			.join('')
			.replace(/\0/g, '')
			.replace(/[ \t]+\n/g, '\n')
			.replace(/\n{3,}/g, '\n\n')
			.trim();
	}
	async info(): Promise<{ title: string; outline: [string, number][] }> {
		const doc = await this.open();
		const metadata = await doc.getMetadata().catch(() => undefined);
		const outline: [string, number][] = [];
		const addEntries = async (entries: { title: string; dest: unknown; items: unknown[] }[] | null, depth: number): Promise<void> => {
			for (const entry of entries ?? []) {
				if (outline.length >= 200) {
					return;
				}
				let page = -1;
				try {
					const target = typeof entry.dest === 'string' ? await doc.getDestination(entry.dest) : (entry.dest as unknown[] | null);
					if (target) {
						page = typeof target[0] === 'number' ? target[0] : await doc.getPageIndex(target[0] as never);
					}
				} catch {
					/* a dead entry */
				}
				outline.push([`${'  '.repeat(depth)}${entry.title}`, page]);
				await addEntries(entry.items as never, depth + 1);
			}
		};
		await addEntries((await doc.getOutline().catch(() => null)) as never, 0);
		return { title: String((metadata?.info as { Title?: string } | undefined)?.Title ?? ''), outline };
	}
	async fields(): Promise<FieldInfo[]> {
		const fields = (await (await this.open()).getFieldObjects().catch(() => null)) as unknown as Map<
			string,
			{
				type: string;
				value: unknown;
				page: number;
				editable?: boolean;
				charLimit?: number;
				items?: { displayValue: string; exportValue: string }[];
				exportValues?: string;
			}[]
		> | null;
		const result: FieldInfo[] = [];
		for (const [name, list] of fields ?? []) {
			const field = list.find(widget => widget.type);
			const kind = field?.type;
			if (!field || !kind || kind === 'button' || kind === 'signature') {
				continue;
			}
			result.push({
				name,
				type: { text: 'text', checkbox: 'checkbox', radiobutton: 'choice of one', combobox: 'list', listbox: 'list' }[kind] ?? kind,
				value: field.value,
				page: field.page,
				readonly: field.editable === false,
				max: field.charLimit || undefined,
				options:
					kind === 'checkbox' || kind === 'radiobutton'
						? [...new Set(list.map(widget => widget.exportValues).filter((value): value is string => !!value)), 'Off']
						: field.items?.map(item =>
								item.exportValue === item.displayValue ? item.exportValue : `${item.exportValue} (${item.displayValue})`,
							),
			});
		}
		return result;
	}
	async notes(limit = 300): Promise<NoteInfo[]> {
		const doc = await this.open();
		const notes: NoteInfo[] = [];
		for (let pageIndex = 0; pageIndex < Math.min(doc.numPages, 500) && notes.length < limit; pageIndex++) {
			for (const annotation of await doc
				.getPage(pageIndex + 1)
				.then(page => page.getAnnotations())
				.catch(() => [])) {
				if (annotation.subtype === 'Widget' || annotation.subtype === 'Link' || annotation.subtype === 'Popup') {
					continue;
				}
				notes.push({
					key: annotation.id,
					page: pageIndex,
					kind: annotation.subtype,
					text: annotation.contentsObj?.str ?? '',
					by: annotation.titleObj?.str ?? '',
				});
			}
		}
		return notes;
	}
}

/** The four corners of the lines of a found text. Parts of a piece are measured with the letters of a common font, stretched to the piece. */
export function quads(page: PageText, spot: Spot, font: PDFFont): number[][] {
	const result: number[][] = [];
	const naturalWidth = (text: string) => {
		let width = 0;
		for (const letter of text) {
			if (letter <= '\u00ff' && letter >= ' ') {
				try {
					width += font.widthOfTextAtSize(letter, 1);
				} catch {
					width += 0.5;
				}
			} else {
				width += 1;
			}
		}
		return width;
	};
	for (let itemIndex = spot.firstPiece; itemIndex <= spot.lastPiece; itemIndex++) {
		const item = page.items[itemIndex];
		const from = itemIndex === spot.firstPiece ? spot.firstLetter : 0;
		const to = itemIndex === spot.lastPiece ? spot.endLetter : item.str.length;
		if (!item.str.trim() || to <= from) {
			continue;
		}
		const [xx, xy, yx, yy, originX, originY] = item.transform;
		const scaleX = Math.hypot(xx, xy) || 1;
		const height = Math.hypot(yx, yy) || item.height || 1;
		const alongX = xx / scaleX;
		const alongY = xy / scaleX;
		const upX = yx / height;
		const upY = yy / height;
		const fullWidth = naturalWidth(item.str) || 1;
		const startX = (item.width * naturalWidth(item.str.slice(0, from))) / fullWidth;
		const endX = (item.width * naturalWidth(item.str.slice(0, to))) / fullWidth;
		const style = page.styles[item.fontName];
		const ascent = height * Math.min(1, style?.ascent > 0 ? style.ascent : 0.85);
		const descent = height * Math.max(-0.35, style?.descent < 0 ? style.descent : -0.2);
		const pointAt = (x: number, y: number) => [originX + alongX * x + upX * y, originY + alongY * x + upY * y];
		const previous = result[result.length - 1];
		const corners = [...pointAt(startX, ascent), ...pointAt(endX, ascent), ...pointAt(startX, descent), ...pointAt(endX, descent)];
		if (
			previous &&
			Math.hypot(previous[6] - corners[4], previous[7] - corners[5]) < height * 0.8 &&
			Math.abs((previous[6] - corners[4]) * upX + (previous[7] - corners[5]) * upY) < height * 0.2
		) {
			previous[2] = corners[2];
			previous[3] = corners[3];
			previous[6] = corners[6];
			previous[7] = corners[7];
		} else {
			result.push(corners);
		}
	}
	return result;
}
