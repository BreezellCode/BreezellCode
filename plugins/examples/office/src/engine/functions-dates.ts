import { dateLike, NUM, One, parts, serial, toNum, toText, Val, VALUE } from './values';
import {
	defineMany,
	dayOf,
	eachNumber,
	ensure,
	numberOr,
	numberFunction,
	defineSingle,
	single,
	singleArguments,
	raiseError,
	wholeNumber,
} from './functions';

// --- dates ---
/** A date with its time, on a day that there is. */
const momentOf = (value: One): number => {
	const moment = toNum(value);
	dayOf(moment);
	return moment;
};
defineSingle('TODAY', 0, 0, (_, env) => Math.floor(env.now));
defineSingle('NOW', 0, 0, (_, env) => env.now);
defineSingle('DATE', 3, 3, args => {
	const [year, month, day] = args.map(value => wholeNumber(value));
	ensure(year >= 0 && year < 10000);
	return dayOf(serial(year < 1900 ? year + 1900 : year, month, 1) + day - 1);
});
defineSingle('TIME', 3, 3, args => {
	const [hours, minutes, seconds] = args.map(value => wholeNumber(value));
	ensure([hours, minutes, seconds].every(count => Math.abs(count) <= 32767));
	const time = (hours * 3600 + minutes * 60 + seconds) / 86400;
	return time < 0 ? NUM : time % 1;
});
defineSingle('YEAR', 1, 1, args => parts(momentOf(args[0])).y);
defineSingle('MONTH', 1, 1, args => parts(momentOf(args[0])).m);
defineSingle('DAY', 1, 1, args => parts(momentOf(args[0])).d);
defineSingle('HOUR', 1, 1, args => parts(momentOf(args[0])).h);
defineSingle('MINUTE', 1, 1, args => parts(momentOf(args[0])).mi);
defineSingle('SECOND', 1, 1, args => parts(momentOf(args[0])).s);
defineSingle('WEEKDAY', 1, 2, args => {
	const weekday = parts(momentOf(args[0])).w;
	const mode = wholeNumber(args[1], 1);
	return mode === 1
		? weekday + 1
		: mode === 2
			? ((weekday + 6) % 7) + 1
			: mode === 3
				? (weekday + 6) % 7
				: mode >= 11 && mode <= 17
					? ((weekday - (mode - 10) + 7) % 7) + 1
					: NUM;
});
defineSingle('DATEVALUE', 1, 1, args => {
	const date = dateLike(toText(args[0]));
	return date ? Math.floor(date.v) : VALUE;
});
defineSingle('TIMEVALUE', 1, 1, args => {
	const date = dateLike(toText(args[0]));
	return date ? date.v % 1 : VALUE;
});
export const addMonths = (day: number, months: number, toMonthEnd: boolean) => {
	const date = parts(day);
	const lastDay = new Date(Date.UTC(date.y, date.m + months, 0));
	const month = date.m - 1 + months;
	const year = date.y + Math.floor(month / 12);
	const monthNumber = (((month % 12) + 12) % 12) + 1;
	return serial(year, monthNumber, toMonthEnd ? lastDay.getUTCDate() : Math.min(date.d, lastDay.getUTCDate()));
};
numberFunction('EDATE', 2, 2, (day, months) => dayOf(addMonths(dayOf(day), Math.trunc(months), false)));
numberFunction('EOMONTH', 2, 2, (day, months) => dayOf(addMonths(dayOf(day), Math.trunc(months), true)));
numberFunction('DAYS', 2, 2, (end, start) => dayOf(end) - dayOf(start));
defineSingle('DATEDIF', 3, 3, args => {
	const [start, end] = args.slice(0, 2).map(toNum).map(dayOf);
	if (start > end) {
		return NUM;
	}
	const from = parts(start);
	const to = parts(end);
	const months = (to.y - from.y) * 12 + to.m - from.m - (to.d < from.d ? 1 : 0);
	switch (toText(args[2]).toUpperCase()) {
		case 'D':
			return end - start;
		case 'M':
			return months;
		case 'Y':
			return Math.floor(months / 12);
		case 'YM':
			return months % 12;
		case 'MD':
			return end - addMonths(start, months, false);
		case 'YD':
			return end - addMonths(start, Math.floor(months / 12) * 12, false);
		default:
			return NUM;
	}
});

// --- weeks ---
defineSingle('ISOWEEKNUM', 1, 1, args => isoWeek(dayOf(toNum(args[0]))));
const isoWeek = (day: number) => {
	const thursday = day - ((parts(day).w + 6) % 7) + 3;
	return Math.floor((thursday - serial(parts(thursday).y, 1, 1)) / 7) + 1;
};
defineSingle('WEEKNUM', 1, 2, args => {
	const day = dayOf(toNum(args[0]));
	const mode = Math.trunc(numberOr(args[1], 1));
	if (mode === 21) {
		return isoWeek(day);
	}
	const firstWeekday = mode === 1 ? 0 : mode === 2 ? 1 : mode >= 11 && mode <= 17 ? (mode - 10) % 7 : raiseError(NUM);
	const newYear = serial(parts(day).y, 1, 1);
	return Math.floor((day - newYear + ((parts(newYear).w - firstWeekday + 7) % 7)) / 7) + 1;
});
// --- working days, with any days of the week off ---
/** Which days of the week are off, Sunday first: by number, or as seven marks from Monday on. */
const offDays = (value: One | undefined): boolean[] => {
	const off = new Array<boolean>(7).fill(false);
	if (typeof value === 'string' && /^[01]{7}$/.test(value)) {
		[...value].forEach((mark, i) => {
			off[(i + 1) % 7] = mark === '1';
		});
		return off;
	}
	const code = value === undefined || value === null ? 1 : typeof value === 'string' ? raiseError(VALUE) : Math.trunc(toNum(value));
	if (code >= 1 && code <= 7) {
		off[(code + 5) % 7] = off[(code + 6) % 7] = true;
	} else if (code >= 11 && code <= 17) {
		off[code - 11] = true;
	} else {
		raiseError(NUM);
	}
	return off;
};
const holidaysOf = (value: Val | undefined): Set<number> => {
	const days = new Set<number>();
	if (value !== undefined && value !== null) {
		eachNumber([value], day => {
			days.add(dayOf(day));
		});
	}
	return days;
};
const workingDaysBetween = (args: Val[], off: boolean[], daysOff: Val | undefined): number => {
	let [start, end] = args
		.slice(0, 2)
		.map(value => toNum(single(value)))
		.map(dayOf);
	const holidays = holidaysOf(daysOff);
	const sign = start <= end ? 1 : -1;
	if (sign < 0) {
		[start, end] = [end, start];
	}
	const daysAWeek = 7 - off.filter(Boolean).length;
	const weekday = parts(start).w;
	const fullWeeks = Math.floor((end - start + 1) / 7);
	let count = fullWeeks * daysAWeek;
	for (let day = start + fullWeeks * 7; day <= end; day++) {
		if (!off[(weekday + day - start) % 7]) {
			count++;
		}
	}
	for (const day of holidays) {
		if (day >= start && day <= end && !off[(weekday + day - start) % 7]) {
			count--;
		}
	}
	return count * sign;
};
const workingDayAfter = (args: Val[], off: boolean[], daysOff: Val | undefined): One => {
	const [start, days] = args.slice(0, 2).map(value => toNum(single(value)));
	let day = dayOf(start);
	const holidays = holidaysOf(daysOff);
	if (off.every(Boolean)) {
		return VALUE;
	}
	const step = Math.sign(days);
	const daysAWeek = 7 - off.filter(Boolean).length;
	const workingHolidays = [...holidays].filter(holiday => !off[parts(holiday).w]);
	let left = Math.abs(Math.trunc(days));
	while (left) {
		// whole weeks at once, with what the holidays on the way take off; the last days one by one, to end on a working day
		const weeks = Math.floor((left - 1) / daysAWeek);
		if (weeks) {
			const from = day;
			day = dayOf(day + step * weeks * 7);
			left -= weeks * daysAWeek;
			left += workingHolidays.filter(holiday =>
				step > 0 ? holiday > from && holiday <= day : holiday < from && holiday >= day,
			).length;
			continue;
		}
		day = dayOf(day + step);
		if (!off[parts(day).w] && !holidays.has(day)) {
			left--;
		}
	}
	return day;
};
defineMany('NETWORKDAYS', 2, 3, args => workingDaysBetween(args, offDays(1), args[2]));
defineMany('WORKDAY', 2, 3, args => workingDayAfter(args, offDays(1), args[2]));
defineMany('NETWORKDAYS.INTL', 2, 4, args => {
	const off = offDays(single(args[2]));
	return off.every(Boolean) ? 0 : workingDaysBetween(args, off, args[3]);
});
defineMany('WORKDAY.INTL', 2, 4, args => workingDayAfter(args, offDays(single(args[2])), args[3]));
singleArguments('NETWORKDAYS WORKDAY', [0, 1]);
singleArguments('NETWORKDAYS.INTL WORKDAY.INTL', [0, 1, 2]);
