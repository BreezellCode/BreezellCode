import { DIV0, isMany, NA, NUM, One, toNum, toText, Val, VALUE } from './values';
import { defineMany, angleOf, ensure, requireFinite, numberOr, defineSingle, raiseError } from './functions';

// --- numbers written with other digits ---
/** Ten digits hold numbers below 0 too: the upper half stands for them. */
const BASES = [
	['BIN', 2, 512],
	['OCT', 8, 2 ** 29],
	['HEX', 16, 2 ** 39],
] as const;
const readDigits = (value: One, base: number, halfRange: number): number => {
	const text = toText(value).trim();
	if (typeof value === 'boolean') {
		raiseError(VALUE);
	}
	ensure(text.length <= 10 && (base === 2 ? /^[01]*$/ : base === 8 ? /^[0-7]*$/ : /^[\da-f]*$/i).test(text));
	const number = text ? parseInt(text, base) : 0;
	return number >= halfRange ? number - 2 * halfRange : number;
};
const writeDigits = (number: number, base: number, halfRange: number, places: One | undefined): string => {
	number = Math.trunc(number);
	ensure(number >= -halfRange && number < halfRange);
	if (number < 0) {
		return (number + 2 * halfRange).toString(base).toUpperCase();
	}
	const digits = number.toString(base).toUpperCase();
	if (places === undefined || places === null) {
		return digits;
	}
	const length = Math.trunc(toNum(places));
	ensure(length >= digits.length && length <= 10);
	return digits.padStart(length, '0');
};
for (const [name, base, halfRange] of BASES) {
	defineSingle(`${name}2DEC`, 1, 1, args => readDigits(args[0], base, halfRange));
	defineSingle(`DEC2${name}`, 1, 2, args => writeDigits(toNum(args[0]), base, halfRange, args[1]));
	for (const [otherName, otherBase, otherHalf] of BASES) {
		if (name !== otherName) {
			defineSingle(`${name}2${otherName}`, 1, 2, args =>
				writeDigits(readDigits(args[0], base, halfRange), otherBase, otherHalf, args[1]),
			);
		}
	}
}
defineSingle('BASE', 2, 3, args => {
	const number = Math.floor(toNum(args[0]));
	const base = Math.floor(toNum(args[1]));
	const length = Math.floor(numberOr(args[2], 0));
	ensure(number >= 0 && number < 2 ** 53 && base >= 2 && base <= 36 && length >= 0 && length < 256);
	return number.toString(base).toUpperCase().padStart(length, '0');
});
defineSingle('DECIMAL', 2, 2, args => {
	const text = toText(args[0]).trim().toLowerCase();
	const base = Math.floor(toNum(args[1]));
	ensure(base >= 2 && base <= 36);
	let number = 0;
	for (const char of base === 16 ? text.replace(/^0?x|h$/g, '') : text) {
		const digit = parseInt(char, 36);
		ensure(digit < base);
		number = number * base + digit;
	}
	return number;
});

// --- numbers of two parts ---
interface Pair {
	re: number;
	im: number;
	unit?: string;
}
const complexOf = (value: One): Pair => {
	if (typeof value !== 'string') {
		return { re: toNum(value), im: 0 };
	}
	const text = value.trim();
	const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?![\d.]*[ij]))?(?:([+-]?)((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)?([ij]))?$/i.exec(
		text,
	);
	if (!text || !match || (match[1] && match[4] && !match[2])) {
		return raiseError(NUM);
	}
	return {
		re: match[1] ? +match[1] : 0,
		im: match[4] ? (match[2] === '-' ? -1 : 1) * (match[3] === undefined ? 1 : +match[3]) : 0,
		unit: match[4],
	};
};
const written = (number: Pair): One => {
	const re = +requireFinite(number.re).toPrecision(15);
	const im = +requireFinite(number.im).toPrecision(15);
	const unit = number.unit ?? 'i';
	const numberText = (n: number) => String(n).replace('e', 'E');
	const imaginary = im === 1 ? unit : im === -1 ? `-${unit}` : `${numberText(im)}${unit}`;
	return !im ? numberText(re) : !re ? imaginary : `${numberText(re)}${im > 0 ? '+' : ''}${imaginary}`;
};
const product = (left: Pair, right: Pair): Pair => ({
	re: left.re * right.re - left.im * right.im,
	im: left.re * right.im + left.im * right.re,
	unit: left.unit ?? right.unit,
});
const quotient = (left: Pair, right: Pair): Pair => {
	const divisor = right.re ** 2 + right.im ** 2;
	ensure(divisor !== 0);
	return {
		re: (left.re * right.re + left.im * right.im) / divisor,
		im: (left.im * right.re - left.re * right.im) / divisor,
		unit: left.unit ?? right.unit,
	};
};
const magnitude = (number: Pair) => Math.hypot(number.re, number.im);
const angle = (number: Pair) => {
	if (!number.re && !number.im) {
		raiseError(DIV0);
	}
	return Math.atan2(number.im, number.re);
};
const fromPolar = (radius: number, angle: number, unit?: string): Pair => ({
	re: radius * Math.cos(angle),
	im: radius * Math.sin(angle),
	unit,
});
defineSingle('COMPLEX', 2, 3, args => {
	const unit = args[2] === undefined || args[2] === null || args[2] === '' ? 'i' : toText(args[2]);
	return unit === 'i' || unit === 'j' ? written({ re: toNum(args[0]), im: toNum(args[1]), unit: unit }) : VALUE;
});
defineSingle('IMREAL', 1, 1, args => complexOf(args[0]).re);
defineSingle('IMAGINARY', 1, 1, args => complexOf(args[0]).im);
defineSingle('IMABS', 1, 1, args => magnitude(complexOf(args[0])));
defineSingle('IMARGUMENT', 1, 1, args => angle(complexOf(args[0])));
defineSingle('IMDIV', 2, 2, args => written(quotient(complexOf(args[0]), complexOf(args[1]))));
defineSingle('IMSUB', 2, 2, args => {
	const left = complexOf(args[0]);
	const right = complexOf(args[1]);
	return written({ re: left.re - right.re, im: left.im - right.im, unit: left.unit ?? right.unit });
});
const complexFunction = (name: string, calculate: (p: Pair) => Pair) =>
	defineSingle(name, 1, 1, args => {
		const number = complexOf(args[0]);
		return written({ ...calculate(number), unit: number.unit });
	});
const sineAndCosine = ({ re, im }: Pair): [Pair, Pair] => {
	angleOf(re);
	return [
		{ re: Math.sin(re) * Math.cosh(im), im: Math.cos(re) * Math.sinh(im) },
		{ re: Math.cos(re) * Math.cosh(im), im: -Math.sin(re) * Math.sinh(im) },
	];
};
const logarithm = (number: Pair, scale: number): Pair => {
	ensure(magnitude(number) !== 0);
	return { re: Math.log(magnitude(number)) / scale, im: angle(number) / scale };
};
complexFunction('IMCONJUGATE', number => ({ re: number.re, im: -number.im }));
complexFunction('IMEXP', number => fromPolar(Math.exp(number.re), number.im));
complexFunction('IMSQRT', number => (magnitude(number) ? fromPolar(Math.sqrt(magnitude(number)), angle(number) / 2) : number));
complexFunction('IMLN', number => logarithm(number, 1));
complexFunction('IMLOG10', number => logarithm(number, Math.LN10));
complexFunction('IMLOG2', number => logarithm(number, Math.LN2));
complexFunction('IMSIN', number => sineAndCosine(number)[0]);
complexFunction('IMCOS', number => sineAndCosine(number)[1]);
complexFunction('IMTAN', number => quotient(...sineAndCosine(number)));
defineSingle('IMPOWER', 2, 2, args => {
	const number = complexOf(args[0]);
	const exponent = toNum(args[1]);
	return magnitude(number)
		? written(fromPolar(magnitude(number) ** exponent, angle(number) * exponent, number.unit))
		: exponent > 0
			? written(number)
			: NUM;
});
const combined = (args: Val[], combine: (x: Pair, y: Pair) => Pair): One => {
	let result: Pair | undefined;
	const add = (value: One) => {
		const number = complexOf(value);
		result = result ? combine(result, number) : number;
	};
	for (const value of args) {
		if (isMany(value)) {
			value.each(add);
		} else {
			add(value);
		}
	}
	return result ? written(result) : 0;
};
defineMany('IMSUM', 1, 255, args => combined(args, (x, y) => ({ re: x.re + y.re, im: x.im + y.im, unit: x.unit ?? y.unit })));
defineMany('IMPRODUCT', 1, 255, args => combined(args, product));

// --- units ---
/** What each unit is in the first of its kind. A name after `*` takes 1000 times and so on before it; after `2` its square. */
const UNITS = [
	'*g 1 sg 14593.9029372064 lbm 453.59237 *u 1.66053886282586e-24 ozm 28.349523125 grain 0.06479891 cwt 45359.237 shweight 45359.237 lcwt 50802.34544 uk_cwt 50802.34544 hweight 50802.34544 stone 6350.29318 ton 907184.74 uk_ton 1016046.9088 LTON 1016046.9088 brton 1016046.9088',
	'*m 1 mi 1609.344 Nmi 1852 in 0.0254 ft 0.3048 yd 0.9144 *ang 1e-10 ell 1.143 *ly 9460730472580800 *parsec 30856775812815500 *pc 30856775812815500 Picapt 0.000352777777777778 Pica 0.000352777777777778 pica 0.00423333333333333 survey_mi 1609.34721869444',
	'*sec 1 *s 1 yr 31557600 day 86400 d 86400 hr 3600 mn 60 min 60',
	'*Pa 1 *p 1 *atm 101325 *at 101325 *mmHg 133.322 psi 6894.75729316836 Torr 133.322368421053',
	'*N 1 *dyn 1e-5 *dy 1e-5 lbf 4.4482216152605 *pond 0.00980665',
	'*J 1 *e 1e-7 *c 4.184 *cal 4.1868 *eV 1.60217653e-19 *ev 1.60217653e-19 HPh 2684519.53769617 hh 2684519.53769617 *Wh 3600 *wh 3600 flb 1.3558179483314 BTU 1055.05585262 btu 1055.05585262',
	'*W 1 *w 1 HP 745.69987158227 h 745.69987158227 PS 735.49875',
	'*T 1 *ga 1e-4',
	'*l 1 *L 1 *lt 1 tsp 0.00492892159375 tspm 0.005 tbs 0.01478676478125 oz 0.0295735295625 cup 0.2365882365 pt 0.473176473 us_pt 0.473176473 uk_pt 0.56826125 qt 0.946352946 uk_qt 1.1365225 gal 3.785411784 uk_gal 4.54609 ang3 1e-27 barrel 158.987294928 bushel 35.23907016688 ft3 28.316846592 in3 0.016387064 ly3 8.46786664623715e50 *3m3 1000 mi3 4168181825440.58 yd3 764.554857984 Nmi3 6352182208000 GRT 2831.6846592 regton 2831.6846592 MTON 1132.67386368',
	'*2m2 1 uk_acre 4046.8564224 us_acre 4046.87260987425 *2ang2 1e-20 *ar 100 ft2 0.09290304 *ha 10000 in2 0.00064516 ly2 8.95054210748189e31 Morgen 2500 mi2 2589988.110336 Nmi2 3429904 yd2 0.83612736',
	'*bit 1 *byte 8',
	'*m/s 1 *m/sec 1 *m/h 0.000277777777777778 *m/hr 0.000277777777777778 mph 0.44704 kn 0.514444444444444 admkn 0.514773333333333',
];
const PREFIX: Record<string, number> = {
	Y: 1e24,
	Z: 1e21,
	E: 1e18,
	P: 1e15,
	T: 1e12,
	G: 1e9,
	M: 1e6,
	k: 1e3,
	h: 100,
	da: 10,
	e: 10,
	d: 0.1,
	c: 0.01,
	m: 1e-3,
	u: 1e-6,
	n: 1e-9,
	p: 1e-12,
	f: 1e-15,
	a: 1e-18,
	z: 1e-21,
	y: 1e-24,
};
const TEMPERATURES: Record<string, [number, number]> = {
	C: [1, 273.15],
	cel: [1, 273.15],
	F: [5 / 9, (459.67 * 5) / 9],
	fah: [5 / 9, (459.67 * 5) / 9],
	K: [1, 0],
	kel: [1, 0],
	Rank: [5 / 9, 0],
	Reau: [1.25, 273.15],
};
let unitTable: Map<string, { kind: number; k: number; pre: number }> | undefined;
const unitOf = (name: string): { kind: number; k: number } => {
	if (!unitTable) {
		unitTable = new Map();
		UNITS.forEach((list, kind) => {
			const words = list.split(' ');
			for (let i = 0; i < words.length; i += 2) {
				const match = /^(\*([23](?=\D))?)?(.+)$/.exec(words[i])!;
				unitTable!.set(match[3], { kind, k: +words[i + 1], pre: match[1] ? +(match[2] ?? 1) : 0 });
			}
		});
	}
	const known = unitTable.get(name);
	if (known) {
		return known;
	}
	for (const length of [1, 2]) {
		const factor = PREFIX[name.slice(0, length)];
		const base = unitTable.get(name.slice(length));
		if (factor && base?.pre) {
			return { kind: base.kind, k: base.k * factor ** base.pre };
		}
	}
	const match = /^([kMGTPEZY])i(bit|byte)$/.exec(name);
	return match ? { kind: 11, k: 1024 ** ('kMGTPEZY'.indexOf(match[1]) + 1) * (match[2] === 'byte' ? 8 : 1) } : raiseError(NA);
};
defineSingle('CONVERT', 3, 3, args => {
	const number = toNum(args[0]);
	const from = toText(args[1]);
	const to = toText(args[2]);
	const fromHeat = TEMPERATURES[from];
	const toHeat = TEMPERATURES[to];
	if (fromHeat || toHeat) {
		return fromHeat && toHeat
			? from === to
				? number
				: +((number * fromHeat[0] + fromHeat[1] - toHeat[1]) / toHeat[0]).toPrecision(14)
			: NA;
	}
	const fromUnit = unitOf(from);
	const toUnit = unitOf(to);
	return fromUnit.kind === toUnit.kind ? +((number * fromUnit.k) / toUnit.k).toPrecision(14) : NA;
});
