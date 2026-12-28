import { el } from './kit';

/** A picture as an address that needs nothing else, for paper. One much larger than it is drawn is made smaller: `wide` is its width there, in pixels. */
export async function inline(blob: Blob, width: number): Promise<string> {
	let smallest = blob;
	if (blob.size > 400_000 && blob.type !== 'image/svg+xml') {
		const bitmap = await createImageBitmap(blob);
		const scale = (Math.max(width, 200) * 3) / bitmap.width;
		if (scale < 0.8) {
			const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
			canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			const scaled = await new Promise<Blob | null>(done =>
				canvas.toBlob(done, blob.type === 'image/jpeg' ? blob.type : 'image/png', 0.92),
			);
			if (scaled && scaled.size < blob.size) {
				smallest = scaled;
			}
		}
		bitmap.close();
	}
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(smallest);
	});
}
/** What kind of picture these bytes are. */
export const kindOf = (bytes: Uint8Array): string =>
	bytes[0] === 0x89 && bytes[1] === 0x50
		? 'image/png'
		: bytes[0] === 0xff && bytes[1] === 0xd8
			? 'image/jpeg'
			: bytes[0] === 0x47 && bytes[1] === 0x49
				? 'image/gif'
				: bytes[0] === 0x42 && bytes[1] === 0x4d
					? 'image/bmp'
					: bytes[8] === 0x57 && bytes[9] === 0x45
						? 'image/webp'
						: /^[\s\ufeff]*<(\?xml|svg|!)/.test(new TextDecoder().decode(bytes.subarray(0, 100)))
							? 'image/svg+xml'
							: '';
