import { Area, colIndex, MAX_COLS } from '../engine/formula';

/** The names that Excel itself gives, by their number. */
export const BUILT_IN_NAMES =
	'Consolidate_Area Auto_Open Auto_Close Extract Database Criteria Print_Area Print_Titles Recorder Data_Form Auto_Activate Auto_Deactivate Sheet_Title _FilterDatabase'.split(
		' ',
	);

/** A number in four bytes: whole or with a point, some of them a hundredth. */
export const unpackedNumber = (packed: number): number => {
	let value: number;
	if (packed & 2) {
		value = packed >> 2;
	} else {
		const bytes = Buffer.alloc(8);
		bytes.writeUInt32LE((packed & 0xfffffffc) >>> 0, 4);
		value = bytes.readDoubleLE(0);
	}
	return packed & 1 ? value / 100 : value;
};
/** A name that is a cell now that sheets have more columns gets a `_`, as Excel does it. */
export const escapedName = (name: string): string => {
	const match = /^([a-z]{1,3})\d{1,7}$/i.exec(name);
	return match && colIndex(match[1]) < MAX_COLS ? `_${name}` : name;
};
export const isWithin = (area: Area, cell: { r: number; c: number }) =>
	cell.r >= area.r1 && cell.r <= area.r2 && cell.c >= area.c1 && cell.c <= area.c2;
