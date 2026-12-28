import type { Way } from '../charts/edit';

export interface ChartKind {
	id: string;
	ways: { id: string; way: Way }[];
}
/** Whether two ways of drawing are the same variant. */
export const isSameWay = (first: Way, second: Way): boolean =>
	first.kind === second.kind &&
	!!first.flat === !!second.flat &&
	first.stack === second.stack &&
	((first.kind !== 'line' && first.kind !== 'scatter' && first.kind !== 'radar') || !!first.marks === !!second.marks) &&
	(first.kind !== 'scatter' || (!!first.lines === !!second.lines && !!first.smooth === !!second.smooth));
/** The kinds of charts as people choose them, each with its variants. */
export const CHART_KINDS: ChartKind[] = [
	{
		id: 'columns',
		ways: [
			{ id: 'columns', way: { kind: 'bar' } },
			{ id: 'stacked', way: { kind: 'bar', stack: 'stacked' } },
			{ id: 'percent', way: { kind: 'bar', stack: 'percent' } },
		],
	},
	{
		id: 'bars',
		ways: [
			{ id: 'bars', way: { kind: 'bar', flat: true } },
			{ id: 'stacked', way: { kind: 'bar', flat: true, stack: 'stacked' } },
			{ id: 'percent', way: { kind: 'bar', flat: true, stack: 'percent' } },
		],
	},
	{
		id: 'lines',
		ways: [
			{ id: 'lines', way: { kind: 'line' } },
			{ id: 'marked', way: { kind: 'line', marks: true } },
		],
	},
	{
		id: 'areas',
		ways: [
			{ id: 'areas', way: { kind: 'area' } },
			{ id: 'stacked', way: { kind: 'area', stack: 'stacked' } },
			{ id: 'percent', way: { kind: 'area', stack: 'percent' } },
		],
	},
	{ id: 'pie', ways: [{ id: 'pie', way: { kind: 'pie' } }] },
	{ id: 'ring', ways: [{ id: 'ring', way: { kind: 'doughnut' } }] },
	{
		id: 'dots',
		ways: [
			{ id: 'dots', way: { kind: 'scatter', marks: true } },
			{ id: 'joined', way: { kind: 'scatter', marks: true, lines: true } },
			{ id: 'smooth', way: { kind: 'scatter', lines: true, smooth: true } },
		],
	},
	{ id: 'bubbles', ways: [{ id: 'bubbles', way: { kind: 'bubble' } }] },
	{
		id: 'radar',
		ways: [
			{ id: 'radar', way: { kind: 'radar', marks: true } },
			{ id: 'filled', way: { kind: 'radar', stack: 'stacked' } },
		],
	},
];
