/** Reading numbers and pieces of old Word files: what lies outside the data reads as nothing. */
export const NO_BYTES = Buffer.alloc(0);
export const u8 = (bytes: Buffer, offset: number): number => bytes[offset] ?? 0;
export const u16 = (bytes: Buffer, offset: number): number => (offset >= 0 && offset + 2 <= bytes.length ? bytes.readUInt16LE(offset) : 0);
export const i16 = (bytes: Buffer, offset: number): number => (offset >= 0 && offset + 2 <= bytes.length ? bytes.readInt16LE(offset) : 0);
export const u32 = (bytes: Buffer, offset: number): number => (offset >= 0 && offset + 4 <= bytes.length ? bytes.readUInt32LE(offset) : 0);
export const i32 = (bytes: Buffer, offset: number): number => (offset >= 0 && offset + 4 <= bytes.length ? bytes.readInt32LE(offset) : 0);
export const slice = (bytes: Buffer, from: number, length: number): Buffer =>
	from < 0 || length <= 0 || from >= bytes.length ? NO_BYTES : bytes.subarray(from, from + length);
/** The last place in a rising row whose value is not above `x`; -1 when there is none. */
export const lastAtOrBelow = (sorted: ArrayLike<number>, value: number): number => {
	let low = -1;
	let high = sorted.length - 1;
	while (low < high) {
		const middle = (low + high + 1) >> 1;
		if (sorted[middle] <= value) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}
	return low;
};

/** A change of a property: its code and its operand. */
export type Change = [code: number, operand: Buffer];
/** Goes through a list of property changes: the code of each and its operand. */
export function forEachChange(bytes: Buffer, onChange: (code: number, operand: Buffer) => void): void {
	for (let offset = 0; offset + 2 < bytes.length;) {
		const code = bytes.readUInt16LE(offset);
		offset += 2;
		let length = [1, 1, 2, 4, 2, 2, 0, 3][code >> 13];
		if (code >> 13 === 6) {
			if (code === 0xd608) {
				length = u16(bytes, offset) - 1;
				offset += 2;
			} else if (code === 0xc615 && bytes[offset] === 255) {
				const deletedLength = u8(bytes, offset + 1) * 4;
				length = 2 + deletedLength + u8(bytes, offset + 2 + deletedLength) * 3;
				offset++;
			} else {
				length = bytes[offset++];
			}
			if (length < 0) {
				return;
			}
		}
		if (offset + length > bytes.length) {
			return;
		}
		onChange(code, bytes.subarray(offset, offset + length));
		offset += length;
	}
}
