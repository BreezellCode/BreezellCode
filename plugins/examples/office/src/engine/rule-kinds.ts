import type { Area } from './formula';
import type { NewRule, Point } from './marks';
import type { Look } from './styles';

/** The looks offered for cells a rule picks out. */
export const LOOKS: Partial<Look>[] = [
	{ fill: '#FFC7CE', color: '#9C0006' },
	{ fill: '#FFEB9C', color: '#9C5700' },
	{ fill: '#C6EFCE', color: '#006100' },
	{ fill: '#BDD7EE', color: '#1F4E79' },
	{ color: '#C00000' },
	{ bold: true },
];
export const BARS = ['#638EC6', '#63C384', '#FF555A', '#FFB628', '#008AEF', '#D6007B'];
export const SCALES: string[][] = [
	['#F8696B', '#FFEB84', '#63BE7B'],
	['#63BE7B', '#FFEB84', '#F8696B'],
	['#F8696B', '#FFFFFF', '#5A8AC6'],
	['#FFFFFF', '#63BE7B'],
	['#FFFFFF', '#F8696B'],
	['#FFEF9C', '#63BE7B'],
];
export const steps = (n: number): Point[] =>
	Array.from({ length: n }, (_, i) => ({ type: 'percent', val: String(Math.round((i * 100) / n)) }));
export const ends = (): Point[] => [
	{ type: 'min', val: '' },
	{ type: 'max', val: '' },
];
export const scale = (colors: readonly string[]): Point[] =>
	colors.map((color, i) => ({
		type: i ? (i === colors.length - 1 ? 'max' : 'percentile') : 'min',
		val: i && i < colors.length - 1 ? '50' : '',
		color,
	}));
/** A rule of a kind with what people want of it most often. */
export function usual(kind: string, areas: readonly Area[]): NewRule {
	switch (kind) {
		case 'text':
			return { areas, type: 'containsText', text: '', look: LOOKS[0] };
		case 'cellIs':
			return { areas, type: kind, op: 'greaterThan', formulas: ['0'], look: LOOKS[0] };
		case 'timePeriod':
			return { areas, type: kind, text: 'today', look: LOOKS[1] };
		case 'top10':
			return { areas, type: kind, text: 'rank=10;', look: LOOKS[2] };
		case 'expression':
			return { areas, type: kind, formulas: [''], look: LOOKS[0] };
		case 'colorScale':
			return { areas, type: kind, scale: scale(SCALES[0]) };
		case 'dataBar':
			return { areas, type: kind, scale: ends(), bar: BARS[0] };
		case 'iconSet':
			return { areas, type: kind, scale: steps(3), icons: { set: '3TrafficLights1' } };
		default:
			return { areas, type: kind, look: LOOKS[kind === 'aboveAverage' || kind === 'uniqueValues' ? 2 : 0] };
	}
}
