/** pdf.js's own files (character maps, fonts, decoders): each is a file of the app, which says where. */

declare global {
	/** The address of each file, by its folder and name; the app sets it in the page and in the thread. */
	// eslint-disable-next-line no-var
	var officePdfFiles: Readonly<Record<string, string>> | undefined;
}
const FOLDERS: Record<string, string> = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };

class AppFiles {
	async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
		const name = `${FOLDERS[kind]}/${filename}`;
		const address = globalThis.officePdfFiles?.[name];
		const answer = address === undefined ? undefined : await fetch(address);
		if (!answer?.ok) {
			throw new Error(`Unable to load ${name}`);
		}
		return new Uint8Array(await answer.arrayBuffer());
	}
}
export const pdfPlaces = (): object => ({ BinaryDataFactory: AppFiles, useWorkerFetch: false });
