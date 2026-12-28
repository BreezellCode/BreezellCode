import { parts } from '../engine/values';
import type { Box, Canvas } from './canvas';
import { textWidth } from './measure';
import { Axis, Group, isNumber, Series, Values } from './model';
import { errorSpread, valueCount } from './statistics';

/** An axis with what it runs through. `at`: where a value (or the middle of a category, counted from 0) lies. `band`: how wide a category is. */
export interface Scale {
	axis: Axis;
	isUpright: boolean;
	low: number;
	high: number;
	step: number;
	/** How many categories; 0 on an axis of values. */ count: number;
	band: number;
	texts: string[];
	at(value: number): number;
}
/** The two axes of a group. */
export interface AxisPair {
	category: Axis;
	value: Axis;
}
/** What a scale is made for. `positionOf`: where a part (0 to 1) of the axis lies. */
interface Stretch {
	axis: Axis;
	isUpright: boolean;
	groups: Group[];
	length: number;
	fontSize: number;
	positionOf(part: number): number;
}

const DAYS_FROM_1900_TO_1904 = 1462;
const withoutNoise = (value: number) => +value.toPrecision(12);
const dayNumber = (year: number, month: number): number => Math.round((Date.UTC(year, month - 1, 1) - Date.UTC(1899, 11, 30)) / 86400000);
/** 1, 2 or 5 and its tenfolds, not below `value`. */
const niceStep = (value: number): number => {
	const power = 10 ** Math.floor(Math.log10(value));
	const factor = value / power;
	return (factor <= 1.0001 ? 1 : factor <= 2.0001 ? 2 : factor <= 5.0001 ? 5 : 10) * power;
};

/** The scale of an axis within the box, for the groups that stand on it. */
export function scaleOf(
	canvas: Canvas,
	axis: Axis,
	isUpright: boolean,
	groups: Group[],
	axesOf: Map<Group, AxisPair>,
	box: Box,
	fontSize: number,
): Scale {
	const from = isUpright ? box.b : box.l;
	const to = isUpright ? box.t : box.r;
	const stretch: Stretch = {
		axis,
		isUpright,
		groups,
		length: Math.abs(to - from),
		fontSize,
		positionOf: part => from + (to - from) * (axis.flip ? 1 - part : part),
	};
	if (axis.kind === 'val') {
		const range = valueRange(axis, groups, axesOf);
		return axis.log ? logScale(canvas, stretch, axis.log, range) : linearScale(canvas, stretch, range);
	}
	const allSeries = groups.flatMap(group => group.series);
	const categories = allSeries.find(series => series.cats)?.cats;
	axis.between = groups.some(group => group.kind === 'bar') || axesOf.get(groups[0])!.value.between !== false;
	return axis.kind === 'date' && categories && categories.list.some(isNumber)
		? dateScale(canvas, stretch, axis.between, categories)
		: categoryScale(canvas, stretch, axis.between, categories, allSeries);
}

function categoryScale(
	canvas: Canvas,
	{ axis, isUpright, length, positionOf }: Stretch,
	between: boolean,
	categories: Values | undefined,
	allSeries: Series[],
): Scale {
	const count = Math.max(1, ...allSeries.map(series => Math.max(series.vals?.list.length ?? 0, series.cats?.list.length ?? 0)));
	return {
		axis,
		isUpright,
		low: 0,
		high: count - 1,
		step: 1,
		count,
		band: length / (between ? count : Math.max(1, count - 1)),
		texts: Array.from({ length: Math.min(count, 100000) }, (_, index) =>
			canvas.categoryText(
				categories && !axis.linked && axis.format !== 'General' ? { ...categories, format: axis.format } : categories,
				index,
			),
		),
		at: index => positionOf(between ? (index + 0.5) / count : count > 1 ? index / (count - 1) : 0.5),
	};
}

/** Days, months or years of the same width, each at its date. */
function dateScale(
	canvas: Canvas,
	{ axis, isUpright, length, fontSize, positionOf }: Stretch,
	between: boolean,
	categories: Values,
): Scale {
	const counts1904 = canvas.chart.y1904;
	const days = categories.list.filter(isNumber);
	const highestDay = Math.max(...days);
	const baseUnit = axis.base ?? unitBetween(days);
	const unitOf = (day: number) => {
		if (baseUnit === 'days') {
			return Math.floor(day);
		}
		const date = parts(day + (counts1904 ? DAYS_FROM_1900_TO_1904 : 0));
		return baseUnit === 'years' ? date.y : date.y * 12 + date.m;
	};
	const low = unitOf(axis.min ?? Math.min(...days));
	const high = unitOf(axis.max ?? highestDay);
	const count = Math.min(1e5, high - low + 1);
	const band = length / (between ? count : Math.max(1, count - 1));
	const texts = new Array<string>(count).fill('');
	const format = axis.linked ? categories.format : axis.format;
	const skip = Math.max(
		1,
		Math.ceil((isUpright ? fontSize * 1.3 : textWidth(canvas.valueText(highestDay, format), fontSize) + 10) / band),
	);
	const dayAt = (index: number) =>
		baseUnit === 'days'
			? low + index
			: baseUnit === 'years'
				? dayNumber(low + index, 1)
				: dayNumber(Math.floor((low + index - 1) / 12), ((low + index - 1) % 12) + 1);
	axis.skip = skip;
	for (let index = 0; index < count; index += skip) {
		texts[index] = canvas.valueText(dayAt(index) - (counts1904 && baseUnit !== 'days' ? DAYS_FROM_1900_TO_1904 : 0), format);
	}
	return {
		axis,
		isUpright,
		low,
		high,
		step: 1,
		count,
		band,
		texts,
		at: index => {
			const value = categories.list[index];
			const unit =
				Number.isInteger(index) && index >= 0 && index < categories.list.length
					? isNumber(value)
						? unitOf(value) - low
						: NaN
					: index;
			return positionOf(between ? (unit + 0.5) / count : unit / Math.max(1, count - 1));
		},
	};
}
/** The unit that the smallest step between the days suggests. */
function unitBetween(days: number[]): string {
	const sorted = [...new Set(days)].sort((a, b) => a - b);
	const smallestGap = sorted.reduce((smallest, day, index) => (index ? Math.min(smallest, day - sorted[index - 1]) : smallest), Infinity);
	return smallestGap >= 365 ? 'years' : smallestGap >= 28 && smallestGap < Infinity ? 'months' : 'days';
}

/** From the smallest to the largest thing that has to be seen on an axis. */
class Range {
	min = Infinity;
	max = -Infinity;
	isPercent = false;
	include(value: number | null | undefined | string): void {
		if (isNumber(value)) {
			this.min = Math.min(this.min, value);
			this.max = Math.max(this.max, value);
		}
	}
}
function valueRange(axis: Axis, groups: Group[], axesOf: Map<Group, AxisPair>): Range {
	const range = new Range();
	for (const group of groups) {
		if (axesOf.get(group)!.category === axis) {
			includePlaces(range, group);
		} else if (group.stack === 'percent') {
			range.isPercent = true;
			const hasNegative = group.series.some(series => series.vals?.list.some(value => isNumber(value) && value < 0));
			range.include(hasNegative ? -1 : 0);
			range.include(1);
		} else if (group.stack) {
			includeStacks(range, group);
		} else {
			includeValues(range, group);
		}
	}
	if (range.min > range.max) {
		range.min = 0;
		range.max = 1;
	}
	return range;
}
/** The values along the lying axis of points: their own, or 1, 2, 3 … */
function includePlaces(range: Range, group: Group): void {
	for (const series of group.series) {
		if (series.cats?.list.some(isNumber)) {
			series.cats.list.forEach(value => range.include(value));
		} else {
			range.include(1);
			range.include(series.vals?.list.length);
		}
	}
}
/** Bars pile up on both sides of zero, lines and areas on one. */
function includeStacks(range: Range, group: Group): void {
	const count = valueCount(group);
	for (let index = 0; index < count; index++) {
		let positive = 0;
		let negative = 0;
		for (const series of group.series) {
			const value = series.vals?.list[index];
			if (isNumber(value)) {
				if (group.kind === 'bar' && value < 0) {
					negative += value;
				} else {
					positive += value;
				}
				if (group.kind !== 'bar') {
					range.include(positive);
				}
			}
		}
		if (group.kind === 'bar') {
			range.include(positive);
			range.include(negative);
		}
	}
}
function includeValues(range: Range, group: Group): void {
	for (const series of group.series) {
		series.vals?.list.forEach((value, index) => {
			range.include(value);
			if (isNumber(value)) {
				for (const errorBar of series.errors) {
					if (errorBar.along === 'y') {
						const [plus, minus] = errorSpread(errorBar, series, index, value);
						range.include(value + plus);
						range.include(value - minus);
					}
				}
			}
		});
	}
}

function logScale(canvas: Canvas, { axis, isUpright, groups, positionOf }: Stretch, base: number, { min, max }: Range): Scale {
	const low = axis.min ?? base ** Math.floor(Math.log(Math.max(1e-300, min > 0 ? min : 1)) / Math.log(base) + 1e-9);
	const high = Math.max(low * base, axis.max ?? base ** Math.ceil(Math.log(Math.max(low, max)) / Math.log(base) - 1e-9));
	const span = Math.log(high / low);
	const scale: Scale = {
		axis,
		isUpright,
		low,
		high,
		step: 1,
		count: 0,
		band: 0,
		texts: [],
		at: value => positionOf(Math.log(Math.max(value, 1e-300) / low) / span),
	};
	scale.texts = ticksOf(scale).map(value => canvas.valueText(value / (axis.unit ?? 1), formatOf(axis, groups[0])));
	return scale;
}

function linearScale(canvas: Canvas, { axis, isUpright, groups, length, fontSize, positionOf }: Stretch, range: Range): Scale {
	let { min, max } = range;
	const format = formatOf(axis, groups[0]);
	const maxTicks = Math.max(
		1,
		isUpright
			? Math.floor(length / (fontSize * 1.7))
			: Math.floor(length / (Math.max(textWidth(canvas.valueText(max, format), fontSize), fontSize) * 1.35 + 8)),
	);
	if (groups[0].kind === 'bubble') {
		const margin = (max - min || 1) * 0.12;
		if (min !== 0) {
			min -= margin;
		}
		max += margin;
	}
	const lowEnd = min > 0 && max > min && (max - min) / max < 0.1667 ? min - (max - min) / 2 : Math.min(0, min);
	const highEnd = range.isPercent ? max : max <= 0 ? 0 : max + (max - (min > 0 && lowEnd > 0 ? min : Math.min(0, min))) * 0.05;
	const wantedLow = axis.min ?? (range.isPercent || lowEnd >= 0 ? lowEnd : min - (max - min) * 0.05);
	const wantedHigh = axis.max ?? (highEnd <= wantedLow ? wantedLow + 1 : highEnd);
	const step = axis.step && (wantedHigh - wantedLow) / axis.step < 200 ? axis.step : niceStep((wantedHigh - wantedLow) / maxTicks);
	const low = axis.min ?? withoutNoise(Math.floor(wantedLow / step + 1e-9) * step);
	const roundedHigh = axis.max ?? withoutNoise(Math.ceil(wantedHigh / step - 1e-9) * step);
	const end = roundedHigh > low ? roundedHigh : low + step;
	const high = range.isPercent && !axis.max ? Math.min(end, 1) : end;
	const scale: Scale = {
		axis,
		isUpright,
		low,
		high,
		step,
		count: 0,
		band: 0,
		texts: [],
		at: value => positionOf((value - low) / (high - low)),
	};
	scale.texts = ticksOf(scale).map(value => canvas.valueText(withoutNoise(value / (axis.unit ?? 1)), format));
	return scale;
}
function formatOf(axis: Axis, group: Group): string {
	if (group.stack === 'percent' && (axis.linked || axis.format === 'General')) {
		return '0%';
	}
	const withFormat = group.series.find(series => series.vals && series.vals.format !== 'General');
	return axis.linked
		? (((group.kind === 'scatter' || group.kind === 'bubble') && /[bt]/.test(axis.side)
				? group.series[0]?.cats?.format
				: withFormat?.vals?.format) ?? 'General')
		: axis.format;
}

/** The values at which an axis has its ticks and gridlines. */
export function ticksOf(scale: Scale, step = scale.step): number[] {
	const values: number[] = [];
	if (scale.axis.log) {
		for (let value = scale.low; value <= scale.high * 1.0001 && values.length < 40; value *= scale.axis.log) {
			values.push(value);
		}
		return values;
	}
	const first = Math.ceil(scale.low / step - 1e-9);
	for (let index = 0; index < 1000; index++) {
		const value = withoutNoise((first + index) * step);
		if (value > scale.high + step * 1e-6) {
			break;
		}
		values.push(value);
	}
	return values;
}
/** Where a category lies, also between two of them and on an axis of dates. */
export function categoryPlace(scale: Scale, index: number): number {
	const from = scale.at(-0.5);
	const to = scale.at(scale.count - 0.5);
	return scale.axis.kind === 'date' ? from + ((to - from) * (index + 0.5)) / scale.count : scale.at(index);
}
/** The value itself, or the end of the axis that it goes beyond. */
export const within = (scale: Scale, value: number): number => Math.min(scale.high, Math.max(scale.low, value));
