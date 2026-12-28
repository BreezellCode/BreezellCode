/** A colour made lighter or darker, as files say it of the colours of their theme. */
export function tinted(hex: string, tint: number): string {
	if (!tint) {
		return hex;
	}
	const [red, green, blue] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
	const max = Math.max(red, green, blue);
	const min = Math.min(red, green, blue);
	const range = max - min;
	let lightness = (max + min) / 2;
	let hue = 0;
	const saturation = range === 0 ? 0 : range / (1 - Math.abs(2 * lightness - 1));
	if (range) {
		hue =
			max === red
				? (green - blue) / range + (green < blue ? 6 : 0)
				: max === green
					? (blue - red) / range + 2
					: (red - green) / range + 4;
	}
	lightness = tint < 0 ? lightness * (1 + tint) : lightness * (1 - tint) + tint;
	const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
	const second = chroma * (1 - Math.abs((hue % 2) - 1));
	const offset = lightness - chroma / 2;
	return [
		[chroma, second, 0],
		[second, chroma, 0],
		[0, chroma, second],
		[0, second, chroma],
		[second, 0, chroma],
		[chroma, 0, second],
	][Math.floor(hue) % 6]
		.map(channel =>
			Math.round(Math.min(1, Math.max(0, channel + offset)) * 255)
				.toString(16)
				.padStart(2, '0'),
		)
		.join('')
		.toUpperCase();
}
