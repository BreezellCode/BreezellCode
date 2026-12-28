import { getDocument, PDFDataRangeTransport, PDFDocumentProxy, PDFWorker, VerbosityLevel } from 'pdfjs-dist';
import { ask, el, reportProblem } from './kit';
import { DRAWS_IN_THREAD, places, startWorker } from './pdf-engine';

const WHOLE_FILE_LIMIT = 8 * 1024 * 1024;
let sharedWorker: Promise<PDFWorker> | undefined;
/** All files are read by the same thread. */
const pdfWorker = (): Promise<PDFWorker> => (sharedWorker ??= startWorker());
async function load(source: object, password?: string): Promise<PDFDocumentProxy> {
	const worker = await pdfWorker();
	return getDocument({
		...source,
		worker,
		password,
		verbosity: VerbosityLevel.ERRORS,
		...places(),
		enableXfa: false,
	}).promise;
}
/** A small PDF that is used once; whoever asks for it closes it. */
export const openOnce = (data: Uint8Array): Promise<PDFDocumentProxy> => load({ data, disableWorkerRendering: true });
export const closeLater = (pdf: Promise<PDFDocumentProxy>): void => {
	void pdf.then(opened => opened.loadingTask.destroy()).catch(() => {});
};

/** A large file is not sent as a whole: pdf.js asks for the parts it needs for the pages that are looked at. */
class RemoteRange extends PDFDataRangeTransport {
	constructor(
		private readonly file: number,
		size: number,
	) {
		super(size, null);
	}
	override requestDataRange(from: number, to: number): void {
		ask<Uint8Array>('bytes', { file: this.file, from, to }).then(bytes => this.onDataRange(from, bytes), reportProblem);
	}
}

/** The PDFs that the pages come from: the document itself, the ones whose pages were put into it, and each page that was changed as a small one of its own. */
export class Files {
	/** What opens the document, once it was typed. */
	password?: string;
	private readonly open = new Map<number, { size: number; pdf: Promise<PDFDocumentProxy> }>();
	private readonly pageFiles = new Map<number, { key: string; pdf: Promise<PDFDocumentProxy>; at: number }>();
	get(file: number, size: number): Promise<PDFDocumentProxy> {
		const known = this.open.get(file);
		if (known?.size === size) {
			return known.pdf;
		}
		if (known) {
			closeLater(known.pdf);
		}
		const pdf = this.fresh(file, size);
		this.open.set(file, { size, pdf });
		return pdf;
	}
	/** `still`: drawn here and not in the other thread, where letters always get the coloured edges that are meant for screens. */
	async fresh(file: number, size: number, still = false): Promise<PDFDocumentProxy> {
		return load(
			{
				...(size <= WHOLE_FILE_LIMIT
					? { data: await ask<Uint8Array>('bytes', { file, from: 0, to: size }) }
					: { range: new RemoteRange(file, size), disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144 }),
				disableWorkerRendering: still || !DRAWS_IN_THREAD,
			},
			file ? undefined : this.password,
		);
	}
	/** A page as it is after the changes that `key` stands for. */
	leaf(id: number, key: string): Promise<PDFDocumentProxy> {
		const known = this.pageFiles.get(id);
		if (known?.key === key) {
			known.at = Date.now();
			return known.pdf;
		}
		const pdf = (async () => load({ data: await ask<Uint8Array>('page', { id }), disableWorkerRendering: !DRAWS_IN_THREAD }))();
		/* the page that is shown goes on using the old one until it has been drawn anew */
		if (known) {
			setTimeout(() => closeLater(known.pdf), 4000);
		}
		this.pageFiles.set(id, { key, pdf, at: Date.now() });
		pdf.catch(() => {
			if (this.pageFiles.get(id)?.pdf === pdf) {
				this.pageFiles.delete(id);
			}
		});
		return pdf;
	}
	/** Lets go of the small ones that are not looked at any more. */
	trim(keep: { has(id: number): boolean }): void {
		for (const [id, entry] of this.pageFiles) {
			if (!keep.has(id) && Date.now() - entry.at > 4000) {
				closeLater(entry.pdf);
				this.pageFiles.delete(id);
			}
		}
	}
	drop(): void {
		for (const { pdf } of [...this.open.values(), ...this.pageFiles.values()]) {
			closeLater(pdf);
		}
		this.open.clear();
		this.pageFiles.clear();
	}
}

export const COLORS = ['#ffe066', '#8ce99a', '#8ecbff', '#ffa8d5', '#ffc078', '#b197fc', '#e03131', '#2f9e44', '#1971c2', '#1f1f1f'];
export const bytesOf = async (canvas: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Uint8Array> => {
	const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
	return new Uint8Array(await blob!.arrayBuffer());
};
/** Text as a picture, for letters that no font here can write. */
export function textPicture(
	text: string,
	width: number,
	height: number,
	size: number,
	options: { color?: string; align?: number; many?: boolean } = {},
): Promise<Uint8Array> {
	const scale = 4;
	const canvas = el('canvas', { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
	const ctx = canvas.getContext('2d')!;
	ctx.scale(scale, scale);
	ctx.fillStyle = options.color ?? '#000';
	ctx.font = `${size}px Helvetica, Arial, sans-serif`;
	ctx.textBaseline = 'alphabetic';
	const lines = text.split('\n');
	ctx.textAlign = options.align === 1 ? 'center' : options.align === 2 ? 'right' : 'left';
	lines.forEach((line, index) =>
		ctx.fillText(
			line,
			options.align === 1 ? width / 2 : options.align === 2 ? width - 2 : 2,
			options.many || lines.length > 1 ? 2 + size * (0.95 + 1.2 * index) : height / 2 + size * 0.35,
		),
	);
	return bytesOf(canvas);
}
const measureCtx = el('canvas').getContext('2d')!;
export function measureText(text: string, size: number, font = 'Helvetica, Arial, sans-serif'): { w: number; h: number } {
	measureCtx.font = `${size}px ${font}`;
	const lines = text.split('\n');
	return { w: Math.max(...lines.map(line => measureCtx.measureText(line).width)) + 6, h: lines.length * size * 1.2 + 4 };
}
/** Whether a photo stands upright only by a word in its head, which a PDF does not know. */
function isTurnedByExif(bytes: Uint8Array): boolean {
	for (let partAt = 2; bytes[partAt] === 0xff && partAt < bytes.length - 20;) {
		const partLength = (bytes[partAt + 2] << 8) | bytes[partAt + 3];
		if (bytes[partAt + 1] === 0xe1 && bytes[partAt + 4] === 0x45 && bytes[partAt + 5] === 0x78) {
			const view = new DataView(bytes.buffer, bytes.byteOffset + partAt + 10, Math.min(partLength - 8, bytes.length - partAt - 10));
			const isLittle = view.getUint16(0) === 0x4949;
			try {
				const listAt = view.getUint32(4, isLittle);
				for (let fieldIndex = 0; fieldIndex < view.getUint16(listAt, isLittle); fieldIndex++) {
					const fieldAt = listAt + 2 + fieldIndex * 12;
					if (view.getUint16(fieldAt, isLittle) === 0x112) {
						return view.getUint16(fieldAt + 8, isLittle) > 1;
					}
				}
			} catch {
				/* a broken head */
			}
			return false;
		}
		partAt += partLength + 2;
	}
	return false;
}
/** A picture of any kind the browser knows, as one that a PDF can hold. */
export async function asPdfPicture(bytes: Uint8Array): Promise<Uint8Array> {
	const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
	if (bytes[0] === 0x89 || (isJpeg && !isTurnedByExif(bytes))) {
		return bytes;
	}
	const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
	const canvas = el('canvas', { width: bitmap.width, height: bitmap.height });
	canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
	bitmap.close();
	const converted = await bytesOf(canvas, isJpeg ? 'image/jpeg' : 'image/png', 0.92);
	canvas.width = 0;
	return converted;
}
export const sizeOfPicture = async (bytes: Uint8Array): Promise<{ w: number; h: number }> => {
	const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
	const size = { w: bitmap.width, h: bitmap.height };
	bitmap.close();
	return size;
};
