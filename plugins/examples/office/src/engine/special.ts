/** The functions that distributions are made of, to about 14 digits. */
const LANCZOS = [
	0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
	-0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];
export function lnGamma(x: number): number {
	if (x < 0.5) {
		return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lnGamma(1 - x);
	}
	let sum = LANCZOS[0];
	for (let i = 1; i < 9; i++) {
		sum += LANCZOS[i] / (x - 1 + i);
	}
	const shifted = x + 6.5;
	return 0.5 * Math.log(2 * Math.PI) + (x - 0.5) * Math.log(shifted) - shifted + Math.log(sum);
}
export function gamma(x: number): number {
	if (Number.isInteger(x)) {
		if (x < 1) {
			return NaN;
		}
		let product = 1;
		for (let i = 2; i < x; i++) {
			product *= i;
		}
		return product;
	}
	return x < 0.5 ? Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x)) : Math.exp(lnGamma(x));
}
/** The part of the gamma function up to x, from 0 to 1; `up`: the rest. */
export function gammaPart(a: number, x: number, up = false): number {
	if (x <= 0) {
		return up ? 1 : 0;
	}
	if (x === Infinity) {
		return up ? 0 : 1;
	}
	const lead = Math.exp(a * Math.log(x) - x - lnGamma(a));
	if (x < a + 1) {
		let sum = 1 / a;
		let term = sum;
		for (let n = a + 1; Math.abs(term) > Math.abs(sum) * 1e-17 && n < a + 5000; n++) {
			term *= x / n;
			sum += term;
		}
		return up ? 1 - sum * lead : sum * lead;
	}
	let b = x + 1 - a;
	let c = 1e300;
	let d = 1 / b;
	let h = d;
	for (let i = 1; i < 5000; i++) {
		const k = -i * (i - a);
		b += 2;
		d = k * d + b;
		d = 1 / (Math.abs(d) < 1e-300 ? 1e-300 : d);
		c = b + k / c;
		if (Math.abs(c) < 1e-300) {
			c = 1e-300;
		}
		const step = d * c;
		h *= step;
		if (Math.abs(step - 1) < 1e-16) {
			break;
		}
	}
	return up ? lead * h : 1 - lead * h;
}
/** The part of the beta function up to x, from 0 to 1. */
export function betaPart(x: number, a: number, b: number): number {
	if (x <= 0) {
		return 0;
	}
	if (x >= 1) {
		return 1;
	}
	if (x > (a + 1) / (a + b + 2)) {
		return 1 - betaPart(1 - x, b, a);
	}
	const lead = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log1p(-x)) / a;
	const safe = (v: number) => (Math.abs(v) < 1e-300 ? 1e-300 : v);
	let c = 1;
	let d = 1 / safe(1 - ((a + b) * x) / (a + 1));
	let h = d;
	for (let m = 1; m < 5000; m++) {
		let k = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
		d = 1 / safe(1 + k * d);
		c = safe(1 + k / c);
		h *= d * c;
		k = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
		d = 1 / safe(1 + k * d);
		c = safe(1 + k / c);
		const step = d * c;
		h *= step;
		if (Math.abs(step - 1) < 1e-16) {
			break;
		}
	}
	return lead * h;
}
export const erf = (x: number): number => (x < 0 ? -gammaPart(0.5, x * x) : gammaPart(0.5, x * x));
export const erfc = (x: number): number => (x < 0 ? 2 - gammaPart(0.5, x * x, true) : gammaPart(0.5, x * x, true));
export const normal = (z: number): number => erfc(-z / Math.SQRT2) / 2;
export const bell = (z: number): number => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
/** Where a growing function reaches p, between two ends. */
export function where(f: (x: number) => number, goal: number, low: number, high: number): number {
	for (let i = 0; i < 200 && f(high) < goal && high < 1e300; i++) {
		low = high;
		high *= 2;
	}
	for (let i = 0; i < 200; i++) {
		const middle = (low + high) / 2;
		if (middle === low || middle === high) {
			break;
		}
		if (f(middle) < goal) {
			low = middle;
		} else {
			high = middle;
		}
	}
	return (low + high) / 2;
}
export function normalAt(p: number): number {
	let x = where(normal, p, -40, 40);
	const density = bell(x);
	if (density > 1e-300) {
		x -= (normal(x) - p) / density;
	}
	return x;
}
/** Student's t up to x. */
export const student = (x: number, n: number): number => {
	const tail = betaPart(n / (n + x * x), n / 2, 0.5) / 2;
	return x > 0 ? 1 - tail : tail;
};
export const studentAt = (p: number, n: number): number =>
	p === 0.5 ? 0 : p > 0.5 ? where(x => student(x, n), p, 0, 10) : -where(x => student(x, n), 1 - p, 0, 10);
export const choose = (n: number, k: number): number => {
	if (k < 0 || k > n) {
		return 0;
	}
	k = Math.min(k, n - k);
	if (k > 500) {
		return Math.exp(lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1));
	}
	let product = 1;
	for (let i = 1; i <= k; i++) {
		product = (product * (n - k + i)) / i;
	}
	return n < 60 ? Math.round(product) : product;
};
/** The chance of k hits in n tries. */
export const binomial = (k: number, n: number, p: number): number =>
	k < 0 || k > n
		? 0
		: p === 0
			? k === 0
				? 1
				: 0
			: p === 1
				? k === n
					? 1
					: 0
				: n < 1000
					? choose(n, k) * p ** k * (1 - p) ** (n - k) ||
						Math.exp(lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1) + k * Math.log(p) + (n - k) * Math.log1p(-p))
					: Math.exp(lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1) + k * Math.log(p) + (n - k) * Math.log1p(-p));
