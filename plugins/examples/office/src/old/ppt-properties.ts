import type { DrawnShape } from './escher';

/** The numbered properties of shapes that presentations use, after their names in [MS-ODRAW] 2.3. */
export const PROPERTY = {
	rotation: 4,
	marginLeft: 129,
	marginTop: 130,
	marginRight: 131,
	marginBottom: 132,
	wrap: 133,
	textAnchor: 135,
	textFlow: 136,
	textSwitches: 191,
	artText: 192,
	artFont: 197,
	artSwitches: 255,
	cropTop: 256,
	cropBottom: 257,
	cropLeft: 258,
	cropRight: 259,
	picture: 260,
	clearColor: 263,
	contrast: 264,
	brightness: 265,
	pictureSwitches: 319,
	fillSwitches: 447,
	lineSwitches: 511,
	name: 896,
	description: 897,
	tableSwitches: 927,
	shapeSwitches: 959,
};
/** What a shape says itself. (What the file says for all shapes is only meant for new ones.) */
export const numbersOf =
	(shape: DrawnShape) =>
	(id: number): number | undefined =>
		shape.numbers.get(id);
/** Fractions are kept in 65536 parts. */
export const FIXED = 65536;
/** The text of a property, up to its first zero. */
export const wordsOf = (shape: DrawnShape, id: number): string | undefined => shape.data.get(id)?.toString('utf16le').replace(/\0.*$/s, '');
