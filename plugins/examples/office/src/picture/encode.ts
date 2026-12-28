/* The two formats that a browser reads but does not write. */

export interface Pixels {
	width: number;
	height: number;
	/** Red, green, blue, alpha. */
	data: Uint8ClampedArray;
}

/** 24 bits for a point, or 32 where one can see through. */
export function bmp({ width, height, data }: Pixels): Uint8Array {
	const rowBytes = (width * 3 + 3) & ~3;
	const file = new Uint8Array(54 + rowBytes * height);
	const view = new DataView(file.buffer);
	file.set([0x42, 0x4d]);
	view.setUint32(2, file.length, true);
	view.setUint32(10, 54, true);
	view.setUint32(14, 40, true);
	view.setInt32(18, width, true);
	view.setInt32(22, height, true);
	view.setUint16(26, 1, true);
	view.setUint16(28, 24, true);
	view.setUint32(34, rowBytes * height, true);
	view.setInt32(38, 3780, true);
	view.setInt32(42, 3780, true);
	for (let y = 0, source = 0; y < height; y++) {
		let target = 54 + (height - 1 - y) * rowBytes;
		for (let x = 0; x < width; x++, source += 4) {
			file[target++] = data[source + 2];
			file[target++] = data[source + 1];
			file[target++] = data[source];
		}
	}
	return file;
}

/** Up to 256 colours: the very same ones if there are no more, otherwise the ones that stand for the most points. */
function palette(data: Uint8ClampedArray): { colors: number[]; of(r: number, g: number, b: number): number } {
	const exact = new Map<number, number>();
	for (let i = 0; i < data.length && exact.size < 256; i += 4) {
		if (data[i + 3] > 127) {
			const color = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
			if (!exact.has(color)) {
				exact.set(color, exact.size);
			}
		}
	}
	if (exact.size < 256) {
		return { colors: [...exact.keys()], of: (r, g, b) => exact.get((r << 16) | (g << 8) | b)! };
	}
	const counts = new Float64Array(32768);
	const sums = new Float64Array(32768 * 3);
	for (let i = 0; i < data.length; i += 4) {
		if (data[i + 3] > 127) {
			const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
			counts[key]++;
			sums[key * 3] += data[i];
			sums[key * 3 + 1] += data[i + 1];
			sums[key * 3 + 2] += data[i + 2];
		}
	}
	const channel = (key: number, channelIndex: number) => sums[key * 3 + channelIndex] / counts[key];
	const measure = (keys: number[]) => {
		let widest = 0;
		let widestRange = -1;
		let count = 0;
		for (let channelIndex = 0; channelIndex < 3; channelIndex++) {
			let [lowest, highest] = [255, 0];
			for (const key of keys) {
				const value = channel(key, channelIndex);
				lowest = Math.min(lowest, value);
				highest = Math.max(highest, value);
			}
			if (highest - lowest > widestRange) {
				widestRange = highest - lowest;
				widest = channelIndex;
			}
		}
		for (const key of keys) {
			count += counts[key];
		}
		return { keys, c: widest, weight: keys.length > 1 ? widestRange * Math.sqrt(count) : -1, count };
	};
	const boxes = [measure([...counts.keys()].filter(key => counts[key]))];
	while (boxes.length < 255) {
		let heaviest = 0;
		boxes.forEach((box, boxIndex) => {
			if (box.weight > boxes[heaviest].weight) {
				heaviest = boxIndex;
			}
		});
		const box = boxes[heaviest];
		if (box.weight <= 0) {
			break;
		}
		box.keys.sort((keyA, keyB) => channel(keyA, box.c) - channel(keyB, box.c));
		let countBefore = 0;
		let lastBefore = 0;
		while (lastBefore < box.keys.length - 2 && countBefore + counts[box.keys[lastBefore]] < box.count / 2) {
			countBefore += counts[box.keys[lastBefore++]];
		}
		boxes.splice(heaviest, 1, measure(box.keys.slice(0, lastBefore + 1)), measure(box.keys.slice(lastBefore + 1)));
	}
	const nearest = new Uint8Array(32768);
	const colors = boxes.map((box, boxIndex) => {
		let red = 0;
		let green = 0;
		let blue = 0;
		for (const key of box.keys) {
			nearest[key] = boxIndex;
			red += sums[key * 3];
			green += sums[key * 3 + 1];
			blue += sums[key * 3 + 2];
		}
		return (Math.round(red / box.count) << 16) | (Math.round(green / box.count) << 8) | Math.round(blue / box.count);
	});
	return { colors, of: (r, g, b) => nearest[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)] };
}
/** Packs rows of points: each longer row that was met once has a number from then on. */
function lzw(pixels: Uint8Array, colorBits: number): number[] {
	const packed: number[] = [];
	const clearCode = 1 << colorBits;
	// from a row of points and one more to the number of the longer row
	const longerRows = new Int32Array(4096 * 256);
	let codeBits = colorBits + 1;
	let nextCode = clearCode + 2;
	let heldBits = 0;
	let heldCount = 0;
	let rowCode = pixels[0];
	const putCode = (code: number) => {
		heldBits |= code << heldCount;
		heldCount += codeBits;
		while (heldCount >= 8) {
			packed.push(heldBits & 255);
			heldBits >>>= 8;
			heldCount -= 8;
		}
	};
	putCode(clearCode);
	for (let i = 1; i < pixels.length; i++) {
		const key = (rowCode << 8) | pixels[i];
		const longer = longerRows[key];
		if (longer) {
			rowCode = longer;
			continue;
		}
		putCode(rowCode);
		if (nextCode < 4096) {
			if (nextCode === 1 << codeBits) {
				codeBits++;
			}
			longerRows[key] = nextCode++;
		} else {
			putCode(clearCode);
			longerRows.fill(0);
			codeBits = colorBits + 1;
			nextCode = clearCode + 2;
		}
		rowCode = pixels[i];
	}
	putCode(rowCode);
	putCode(clearCode + 1);
	if (heldCount > 0) {
		packed.push(heldBits & 255);
	}
	return packed;
}
/** One picture that does not move. */
export function gif({ width, height, data }: Pixels): Uint8Array {
	const { colors, of: indexOf } = palette(data);
	const pixels = new Uint8Array(width * height);
	const transparent = colors.length;
	let hasTransparent = false;
	for (let i = 0; i < pixels.length; i++) {
		const source = i * 4;
		if (data[source + 3] > 127) {
			pixels[i] = indexOf(data[source], data[source + 1], data[source + 2]);
		} else {
			pixels[i] = transparent;
			hasTransparent = true;
		}
	}
	const colorBits = Math.max(2, Math.ceil(Math.log2(Math.max(2, transparent + (hasTransparent ? 1 : 0)))));
	const header: number[] = [];
	const putUint16 = (value: number) => header.push(value & 255, value >> 8);
	const magic = [...'GIF89a'].map(char => char.charCodeAt(0));
	header.push(...magic);
	putUint16(width);
	putUint16(height);
	header.push(0xf0 | (colorBits - 1), 0, 0);
	for (let i = 0; i < 1 << colorBits; i++) {
		const color = colors[i] ?? 0;
		header.push(color >> 16, (color >> 8) & 255, color & 255);
	}
	if (hasTransparent) {
		header.push(0x21, 0xf9, 4, 1, 0, 0, transparent, 0);
	}
	header.push(0x2c, 0, 0, 0, 0);
	putUint16(width);
	putUint16(height);
	header.push(0, colorBits);
	const packed = lzw(pixels, colorBits);
	const file = new Uint8Array(header.length + packed.length + Math.ceil(packed.length / 255) + 2);
	file.set(header);
	let target = header.length;
	for (let i = 0; i < packed.length; i += 255) {
		const part = packed.slice(i, i + 255);
		file[target++] = part.length;
		file.set(part, target);
		target += part.length;
	}
	file[target++] = 0;
	file[target] = 0x3b;
	return file;
}
