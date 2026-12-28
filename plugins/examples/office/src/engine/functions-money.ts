import {
	defineMany,
	dayOf,
	eachNumber,
	ensure,
	requireFinite,
	numberOr,
	numberFunction,
	numbersOf,
	defineSingle,
	pairs,
	single,
	singleArguments,
	stepsOf,
	raiseError,
	wholeNumber,
} from './functions';
import { DIV0, NUM, One, parts, serial, toBool, toNum, Val } from './values';
import { addMonths } from './functions-dates';

// --- money ---
const paymentOf = (rate: number, periods: number, present: number, future: number, type: number) =>
	rate === 0
		? -(present + future) / periods
		: -(rate * (future + present * (1 + rate) ** periods)) / ((1 + rate * type) * ((1 + rate) ** periods - 1));
const futureOf = (rate: number, periods: number, payment: number, present: number, type: number) =>
	rate === 0
		? -(present + payment * periods)
		: -(present * (1 + rate) ** periods + (payment * (1 + rate * type) * ((1 + rate) ** periods - 1)) / rate);
defineSingle('PMT', 3, 5, args =>
	requireFinite(paymentOf(toNum(args[0]), toNum(args[1]), toNum(args[2]), numberOr(args[3], 0), numberOr(args[4], 0))),
);
defineSingle('FV', 3, 5, args =>
	requireFinite(futureOf(toNum(args[0]), toNum(args[1]), toNum(args[2]), numberOr(args[3], 0), numberOr(args[4], 0))),
);
defineSingle('PV', 3, 5, args => {
	const rate = toNum(args[0]);
	const periods = toNum(args[1]);
	const payment = toNum(args[2]);
	const future = numberOr(args[3], 0);
	const type = numberOr(args[4], 0);
	return requireFinite(
		rate === 0
			? -(future + payment * periods)
			: -(future + (payment * (1 + rate * type) * ((1 + rate) ** periods - 1)) / rate) / (1 + rate) ** periods,
	);
});
defineSingle('NPER', 3, 5, args => {
	const rate = toNum(args[0]);
	const payment = toNum(args[1]);
	const present = toNum(args[2]);
	const future = numberOr(args[3], 0);
	const type = numberOr(args[4], 0);
	if (rate === 0) {
		return -(present + future) / payment;
	}
	const perpetuity = (payment * (1 + rate * type)) / rate;
	return requireFinite(Math.log((perpetuity - future) / (present + perpetuity)) / Math.log(1 + rate));
});
const interestOf = (rate: number, period: number, periods: number, present: number, future: number, type: number) => {
	const payment = paymentOf(rate, periods, present, future, type);
	return type === 1 && period === 1 ? 0 : (futureOf(rate, period - 1, payment, present, type) * rate) / (type === 1 ? 1 + rate : 1);
};
defineSingle('IPMT', 4, 6, args =>
	requireFinite(interestOf(toNum(args[0]), toNum(args[1]), toNum(args[2]), toNum(args[3]), numberOr(args[4], 0), numberOr(args[5], 0))),
);
defineSingle('PPMT', 4, 6, args =>
	requireFinite(
		paymentOf(toNum(args[0]), toNum(args[2]), toNum(args[3]), numberOr(args[4], 0), numberOr(args[5], 0)) -
			interestOf(toNum(args[0]), toNum(args[1]), toNum(args[2]), toNum(args[3]), numberOr(args[4], 0), numberOr(args[5], 0)),
	),
);
export const findRoot = (equation: (r: number) => number, guess: number): One => {
	let rate = guess;
	for (let i = 0; i < 100; i++) {
		const value = equation(rate);
		const slope = (equation(rate + 1e-6) - value) / 1e-6;
		if (!Number.isFinite(value) || !slope) {
			break;
		}
		const next = rate - value / slope;
		if (Math.abs(next - rate) < 1e-10) {
			return next;
		}
		rate = next <= -1 ? (rate - 1) / 2 : next;
	}
	return NUM;
};
defineSingle('RATE', 3, 6, args => {
	const periods = toNum(args[0]);
	const payment = toNum(args[1]);
	const present = toNum(args[2]);
	const future = numberOr(args[3], 0);
	const type = numberOr(args[4], 0);
	return findRoot(
		rate =>
			Math.abs(rate) < 1e-12
				? present + payment * periods + future
				: present * (1 + rate) ** periods + (payment * (1 + rate * type) * ((1 + rate) ** periods - 1)) / rate + future,
		numberOr(args[5], 0.1),
	);
});
defineMany('NPV', 2, 255, args => {
	const rate = toNum(single(args[0]));
	return numbersOf(args.slice(1)).reduce((sum, value, i) => sum + value / (1 + rate) ** (i + 1), 0);
});
defineMany('IRR', 1, 2, args => {
	const flows = numbersOf([args[0]]);
	return flows.some(flow => flow > 0) && flows.some(flow => flow < 0)
		? findRoot(rate => flows.reduce((sum, flow, i) => sum + flow / (1 + rate) ** i, 0), numberOr(single(args[1]), 0.1))
		: NUM;
});
singleArguments('IRR', [1]);
/** Payments, each with its day. */
const datedPayments = (amounts: Val, dates: Val): [number, number][] =>
	pairs(amounts, dates).map(([amount, date]) => [amount, dayOf(date)]);
defineMany('XIRR', 2, 3, args => {
	const payments = datedPayments(args[0], args[1]);
	return findRoot(
		rate => payments.reduce((sum, [flow, date]) => sum + flow / (1 + rate) ** ((date - payments[0][1]) / 365), 0),
		numberOr(single(args[2]), 0.1),
	);
});
numberFunction('SLN', 3, 3, (cost, salvage, life) => (life ? (cost - salvage) / life : DIV0));
defineSingle('EFFECT', 2, 2, args => (1 + toNum(args[0]) / wholeNumber(args[1])) ** wholeNumber(args[1]) - 1);
defineSingle('NOMINAL', 2, 2, args => wholeNumber(args[1]) * ((1 + toNum(args[0])) ** (1 / wholeNumber(args[1])) - 1));

// --- days as money counts them ---
const isLeapYear = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const isMonthEnd = (day: number) => parts(day + 1).d === 1;
/** Days between two dates when every month has 30; `american`: as in the USA, else as in Europe. */
const days360 = (start: number, end: number, american: boolean, bothEnds = false): number => {
	const from = parts(start);
	const to = parts(end);
	const startsAtFebruaryEnd = american && from.m === 2 && isMonthEnd(start);
	let firstDay = from.d === 31 || startsAtFebruaryEnd ? 30 : from.d;
	let lastDay = to.d;
	if (bothEnds && startsAtFebruaryEnd && to.m === 2 && isMonthEnd(end)) {
		lastDay = 30;
	}
	if (lastDay === 31 && (!american || firstDay >= 30)) {
		lastDay = 30;
	}
	firstDay = Math.min(firstDay, 30);
	return (to.y - from.y) * 360 + (to.m - from.m) * 30 + lastDay - firstDay;
};
/** Days between two dates by a kind of counting: 0 = 30/360, 1 = real days, 2 = real/360, 3 = real/365, 4 = 30/360 in Europe. */
const daysBetween = (start: number, end: number, basis: number): number =>
	basis === 0 ? days360(start, end, true, true) : basis === 4 ? days360(start, end, false) : end - start;
const yearFraction = (start: number, end: number, basis: number): number => {
	if (start === end) {
		return 0;
	}
	if (basis !== 1) {
		return daysBetween(start, end, basis) / (basis === 3 ? 365 : 360);
	}
	const from = parts(start);
	const to = parts(end);
	const withinYear = from.y === to.y || (to.y === from.y + 1 && (from.m > to.m || (from.m === to.m && from.d >= to.d)));
	if (!withinYear) {
		return (end - start) / ((serial(to.y + 1, 1, 1) - serial(from.y, 1, 1)) / (to.y - from.y + 1));
	}
	const hasLeapDay = (year: number) => isLeapYear(year) && serial(year, 2, 29) >= start && serial(year, 2, 29) <= end;
	return (end - start) / (from.y === to.y ? (isLeapYear(from.y) ? 366 : 365) : hasLeapDay(from.y) || hasLeapDay(to.y) ? 366 : 365);
};
const basisOf = (value: number | undefined): number => {
	const basis = Math.trunc(value ?? 0);
	ensure(basis >= 0 && basis <= 4);
	return basis;
};
const orderedDates = (start: number, end: number): [number, number] => {
	start = dayOf(start);
	end = dayOf(end);
	ensure(start < end);
	return [start, end];
};
defineSingle('DAYS360', 2, 3, args => {
	const [start, end] = args.slice(0, 2).map(toNum).map(dayOf);
	const european = args[2] !== undefined && args[2] !== null && toBool(args[2]);
	return start <= end ? days360(start, end, !european) : -days360(end, start, !european);
});
numberFunction('YEARFRAC', 2, 3, (start, end, basis) => {
	start = dayOf(start);
	end = dayOf(end);
	return yearFraction(Math.min(start, end), Math.max(start, end), basisOf(basis));
});

// --- loans ---
const payment = (rate: number, periods: number, present: number): number =>
	rate === 0 ? -present / periods : (-rate * present * (1 + rate) ** periods) / ((1 + rate) ** periods - 1);
for (const [name, isInterest] of [
	['CUMIPMT', true],
	['CUMPRINC', false],
] as const) {
	numberFunction(name, 6, 6, (rate, periods, present, from, to, type) => {
		from = Math.ceil(from);
		to = Math.floor(to);
		ensure(rate > 0 && periods > 0 && present > 0 && from >= 1 && to >= from && to <= periods && (type === 0 || type === 1));
		stepsOf(to);
		const paid = payment(rate, periods, present) / (type ? 1 + rate : 1);
		let left = present;
		let sum = 0;
		for (let period = 1; period <= to; period++) {
			const interest = type && period === 1 ? 0 : -left * rate;
			left += paid - interest;
			if (period >= from) {
				sum += isInterest ? interest : paid - interest;
			}
		}
		return sum;
	});
}
numberFunction('ISPMT', 4, 4, (rate, period, periods, present) => (periods ? present * rate * (period / periods - 1) : raiseError(DIV0)));
numberFunction('RRI', 3, 3, (periods, present, future) => {
	ensure(periods > 0 && present !== 0);
	return (future / present) ** (1 / periods) - 1;
});
numberFunction('PDURATION', 3, 3, (rate, present, future) => {
	ensure(rate > 0 && present > 0 && future > 0);
	return Math.log(future / present) / Math.log(1 + rate);
});
defineMany('FVSCHEDULE', 2, 2, args => {
	let value = toNum(single(args[0]));
	eachNumber([args[1]], rate => {
		value *= 1 + rate;
	});
	return value;
});
singleArguments('FVSCHEDULE', [0]);
defineMany('MIRR', 3, 3, args => {
	const flows = numbersOf([args[0]]);
	const financeRate = toNum(single(args[1]));
	const reinvestRate = toNum(single(args[2]));
	const count = flows.length;
	const presentValue = (sign: number, rate: number) =>
		flows.reduce((sum, flow, i) => (flow * sign > 0 ? sum + flow / (1 + rate) ** i : sum), 0);
	const gains = presentValue(1, reinvestRate);
	const losses = presentValue(-1, financeRate);
	return gains && losses
		? requireFinite(((-gains * (1 + reinvestRate) ** count) / (losses * (1 + reinvestRate))) ** (1 / (count - 1)) - 1)
		: DIV0;
});
singleArguments('MIRR', [1, 2]);
for (const [name, toFraction] of [
	['DOLLARDE', false],
	['DOLLARFR', true],
] as const) {
	numberFunction(name, 2, 2, (value, fraction) => {
		fraction = Math.trunc(fraction);
		ensure(fraction >= 0);
		if (!fraction) {
			raiseError(DIV0);
		}
		const whole = Math.trunc(value);
		const scale = 10 ** Math.ceil(Math.log10(fraction));
		return toFraction ? whole + ((value - whole) * fraction) / scale : whole + ((value - whole) * scale) / fraction;
	});
}

// --- what things lose in worth ---
numberFunction('SYD', 4, 4, (cost, salvage, life, period) => {
	ensure(life > 0 && period > 0 && period <= life);
	return ((cost - salvage) * (life - period + 1) * 2) / (life * (life + 1));
});
numberFunction('DB', 4, 5, (cost, salvage, life, period, months = 12) => {
	months = Math.trunc(months);
	period = Math.trunc(period);
	ensure(cost >= 0 && salvage >= 0 && life > 0 && period > 0 && months >= 1 && months <= 12 && period <= (months < 12 ? life + 1 : life));
	if (!cost) {
		return 0;
	}
	const rate = Math.round((1 - (salvage / cost) ** (1 / life)) * 1000) / 1000;
	let written = (cost * rate * months) / 12;
	if (period === 1) {
		return written;
	}
	for (let i = 2; i < period; i++) {
		const before = written;
		written += (cost - written) * rate;
		if (written === before) {
			break; // nothing is lost any more, however many periods follow
		}
	}
	return period > life ? ((cost - written) * rate * (12 - months)) / 12 : (cost - written) * rate;
});
numberFunction('DDB', 4, 5, (cost, salvage, life, period, factor = 2) => {
	ensure(cost >= 0 && salvage >= 0 && life > 0 && period > 0 && period <= life && factor > 0);
	const rate = Math.min(1, factor / life);
	const value = cost * (1 - rate) ** (period - 1);
	return Math.max(0, Math.min(value * rate, value - salvage));
});
defineSingle('VDB', 5, 7, args => {
	const [cost, salvage, life, from, to] = args.slice(0, 5).map(toNum);
	const factor = numberOr(args[5], 2);
	const noSwitch = args[6] !== undefined && args[6] !== null && toBool(args[6]);
	ensure(cost >= 0 && salvage >= 0 && life > 0 && from >= 0 && to >= from && to <= life && factor > 0);
	const periodCount = stepsOf(Math.ceil(to));
	let value = cost;
	let sum = 0;
	for (let i = 0; i < periodCount; i++) {
		const declining = Math.max(0, Math.min(value * Math.min(1, factor / life), value - salvage));
		const straight = Math.max(0, value - salvage) / Math.max(1, life - i);
		const loss = noSwitch ? declining : Math.max(declining, straight);
		const share = Math.min(i + 1, to) - Math.max(i, from);
		if (share > 0) {
			sum += loss * share;
		}
		value -= loss;
	}
	return requireFinite(sum);
});

// --- bonds ---
const FREQUENCIES = [1, 2, 4];
const frequencyOf = (value: number) => {
	value = Math.trunc(value);
	ensure(FREQUENCIES.includes(value));
	return value;
};
/** The coupon dates around a day: the last one before it, the next, and how many are left. */
function couponDates(settlement: number, maturity: number, frequency: number): { last: number; next: number; n: number } {
	const months = 12 / frequency;
	const toMonthEnd = isMonthEnd(maturity);
	let periodsLeft = Math.max(0, Math.floor(((maturity - settlement) / 366) * frequency) - 1);
	let next = addMonths(maturity, -periodsLeft * months, toMonthEnd);
	for (;;) {
		const last = addMonths(maturity, -(periodsLeft + 1) * months, toMonthEnd);
		if (last <= settlement) {
			return { last, next, n: periodsLeft + 1 };
		}
		next = last;
		periodsLeft++;
	}
}
const periodDays = (dates: { last: number; next: number }, frequency: number, basis: number): number =>
	basis === 1 ? dates.next - dates.last : basis === 3 ? 365 / frequency : 360 / frequency;
const daysToCoupon = (settlement: number, dates: { last: number; next: number }, frequency: number, basis: number): number =>
	basis === 0 || basis === 4 ? periodDays(dates, frequency, basis) - daysBetween(dates.last, settlement, basis) : dates.next - settlement;
const couponFunction = (name: string, calculate: (x: number, c: ReturnType<typeof couponDates>, f: number, k: number) => number) =>
	numberFunction(name, 3, 4, (settlement, maturity, frequency, basis) => {
		[settlement, maturity] = orderedDates(settlement, maturity);
		frequency = frequencyOf(frequency);
		return calculate(settlement, couponDates(settlement, maturity, frequency), frequency, basisOf(basis));
	});
couponFunction('COUPDAYBS', (settlement, dates, _, basis) => daysBetween(dates.last, settlement, basis));
couponFunction('COUPDAYS', (_, dates, frequency, basis) => periodDays(dates, frequency, basis));
couponFunction('COUPDAYSNC', daysToCoupon);
couponFunction('COUPNCD', (_, dates) => dates.next);
couponFunction('COUPPCD', (_, dates) => dayOf(dates.last));
couponFunction('COUPNUM', (_, dates) => dates.n);
const priceOf = (
	settlement: number,
	maturity: number,
	rate: number,
	yieldRate: number,
	redemption: number,
	frequency: number,
	basis: number,
): number => {
	const dates = couponDates(settlement, maturity, frequency);
	const days = periodDays(dates, frequency, basis);
	const fraction = daysToCoupon(settlement, dates, frequency, basis) / days;
	const coupon = (100 * rate) / frequency;
	const accrued = (coupon * daysBetween(dates.last, settlement, basis)) / days;
	if (dates.n === 1) {
		return (coupon + redemption) / (1 + (fraction * yieldRate) / frequency) - accrued;
	}
	let sum = redemption / (1 + yieldRate / frequency) ** (dates.n - 1 + fraction);
	for (let i = 0; i < dates.n; i++) {
		const worth = coupon / (1 + yieldRate / frequency) ** (i + fraction);
		sum += worth;
		if (worth < sum * 1e-17) {
			break; // too little to count, and those after it are less still
		}
	}
	return sum - accrued;
};
numberFunction('PRICE', 6, 7, (settlement, maturity, rate, yieldRate, redemption, frequency, basis) => {
	[settlement, maturity] = orderedDates(settlement, maturity);
	ensure(rate >= 0 && yieldRate >= 0 && redemption > 0);
	return priceOf(settlement, maturity, rate, yieldRate, redemption, frequencyOf(frequency), basisOf(basis));
});
defineSingle('YIELD', 6, 7, args => {
	const [start, end, rate, price, redemption, perYear] = args.slice(0, 6).map(toNum);
	const basis = basisOf(numberOr(args[6], 0));
	const [settlement, maturity] = orderedDates(start, end);
	const frequency = frequencyOf(perYear);
	ensure(rate >= 0 && price > 0 && redemption > 0);
	return findRoot(yieldRate => priceOf(settlement, maturity, rate, yieldRate, redemption, frequency, basis) - price, rate || 0.05);
});
const durationOf = (
	settlement: number,
	maturity: number,
	rate: number,
	yieldRate: number,
	perYear: number,
	basisArg: number | undefined,
): number => {
	[settlement, maturity] = orderedDates(settlement, maturity);
	const frequency = frequencyOf(perYear);
	const basis = basisOf(basisArg);
	ensure(rate >= 0 && yieldRate >= 0);
	const dates = couponDates(settlement, maturity, frequency);
	const fraction = daysToCoupon(settlement, dates, frequency, basis) / periodDays(dates, frequency, basis);
	let sum = 0;
	let weighted = 0;
	for (let i = 0; i < dates.n; i++) {
		const worth = ((100 * rate) / frequency + (i === dates.n - 1 ? 100 : 0)) / (1 + yieldRate / frequency) ** (i + fraction);
		sum += worth;
		weighted += worth * (i + fraction);
	}
	return weighted / sum / frequency;
};
numberFunction('DURATION', 5, 6, durationOf);
numberFunction(
	'MDURATION',
	5,
	6,
	(settlement, maturity, rate, yieldRate, frequency, basis) =>
		durationOf(settlement, maturity, rate, yieldRate, frequency, basis) / (1 + yieldRate / Math.trunc(frequency)),
);
defineSingle('ACCRINT', 6, 8, args => {
	const [issue, first, until, rate, par, perYear] = args.slice(0, 6).map(toNum);
	const basis = basisOf(numberOr(args[6], 0));
	const frequency = frequencyOf(perYear);
	const fromIssue = args[7] === undefined || args[7] === null || toBool(args[7]);
	const [start, end] = orderedDates(issue, until);
	const months = 12 / frequency;
	const firstCoupon = dayOf(first);
	const toMonthEnd = isMonthEnd(firstCoupon);
	const countedFrom = fromIssue || end <= firstCoupon ? start : firstCoupon;
	ensure(rate > 0 && par > 0);
	let i = Math.max(0, Math.floor(((firstCoupon - countedFrom) / 366) * frequency) - 1);
	let last = addMonths(firstCoupon, -i * months, toMonthEnd);
	while (last > countedFrom) {
		i++;
		last = addMonths(firstCoupon, -i * months, toMonthEnd);
	}
	let sum = 0;
	for (; ; i--) {
		const next = addMonths(firstCoupon, -(i - 1) * months, toMonthEnd);
		const from = Math.max(last, countedFrom);
		const to = Math.min(next, end);
		if (from >= end) {
			return requireFinite((sum * par * rate) / frequency);
		}
		if (to > from) {
			sum += daysBetween(from, to, basis) / periodDays({ last, next }, frequency, basis);
		}
		last = next;
	}
});
numberFunction('ACCRINTM', 4, 5, (settlement, maturity, rate, par, basis) => {
	[settlement, maturity] = orderedDates(settlement, maturity);
	ensure(rate > 0 && par > 0);
	return par * rate * yearFraction(settlement, maturity, basisOf(basis));
});
const discountFunction = (name: string, calculate: (a: number, b: number, part: number) => number) =>
	numberFunction(name, 4, 5, (settlement, maturity, first, second, basis) => {
		[settlement, maturity] = orderedDates(settlement, maturity);
		ensure(first > 0 && second > 0);
		return calculate(first, second, yearFraction(settlement, maturity, basisOf(basis)));
	});
discountFunction('DISC', (price, redemption, years) => (redemption - price) / redemption / years);
discountFunction('INTRATE', (price, redemption, years) => (redemption - price) / price / years);
discountFunction('RECEIVED', (price, discount, years) => {
	ensure(discount * years < 1);
	return price / (1 - discount * years);
});
discountFunction('PRICEDISC', (discount, redemption, years) => redemption - discount * redemption * years);
discountFunction('YIELDDISC', (price, redemption, years) => (redemption / price - 1) / years);
numberFunction('PRICEMAT', 5, 6, (settlement, maturity, issue, rate, yieldRate, basis) => {
	[settlement, maturity] = orderedDates(settlement, maturity);
	basis = basisOf(basis);
	issue = dayOf(issue);
	ensure(rate >= 0 && yieldRate >= 0 && issue <= settlement);
	return (
		((1 + yearFraction(issue, maturity, basis) * rate) / (1 + yearFraction(settlement, maturity, basis) * yieldRate)) * 100 -
		yearFraction(issue, settlement, basis) * rate * 100
	);
});
numberFunction('YIELDMAT', 5, 6, (settlement, maturity, issue, rate, price, basis) => {
	[settlement, maturity] = orderedDates(settlement, maturity);
	basis = basisOf(basis);
	issue = dayOf(issue);
	ensure(rate >= 0 && price > 0 && issue <= settlement);
	return (
		((1 + yearFraction(issue, maturity, basis) * rate) / (price / 100 + yearFraction(issue, settlement, basis) * rate) - 1) /
		yearFraction(settlement, maturity, basis)
	);
});
const billFunction = (name: string, calculate: (n: number, v: number) => number) =>
	numberFunction(name, 3, 3, (settlement, maturity, value) => {
		[settlement, maturity] = orderedDates(settlement, maturity);
		ensure(value > 0 && maturity <= addMonths(settlement, 12, false));
		return calculate(maturity - settlement, value);
	});
billFunction('TBILLPRICE', (days, discount) => {
	const price = 100 * (1 - (discount * days) / 360);
	ensure(price >= 0);
	return price;
});
billFunction('TBILLYIELD', (days, price) => (((100 - price) / price) * 360) / days);
billFunction('TBILLEQ', (days, discount) => {
	if (days <= 182) {
		return (365 * discount) / (360 - discount * days);
	}
	const price = 1 - (discount * days) / 360;
	const years = days / (days === 366 ? 366 : 365);
	return (-2 * years + 2 * Math.sqrt(years * years - (2 * years - 1) * (1 - 1 / price))) / (2 * years - 1);
});

/** Rates of cash flows with dates of their own. */
defineMany('XNPV', 3, 3, args => {
	const rate = toNum(single(args[0]));
	const payments = datedPayments(args[1], args[2]);
	ensure(rate > -1 && payments.length > 0 && payments.every(([, day]) => day >= payments[0][1]));
	return payments.reduce((sum, [amount, day]) => sum + amount / (1 + rate) ** ((day - payments[0][1]) / 365), 0);
});
singleArguments('XNPV', [0]);
