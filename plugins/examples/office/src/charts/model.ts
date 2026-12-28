import type { Paint, Stroke } from '../slides/theme';

/** How the words of a chart look; what is left out comes from the chart, then from the page. Sizes in pixels. */
export interface Font {
	size?: number;
	color?: string;
	bold?: boolean;
	italic?: boolean;
	face?: string;
	/** Degrees, clockwise. */ turn?: number;
}
/** A place set by hand, in parts of the whole chart. */
export interface Spot {
	x?: number;
	y?: number;
	w?: number;
	h?: number;
	/** Of the plot: without the labels of its axes. */ inner?: boolean;
	/** x and y are a way from where it would be. */ isOffset?: boolean;
}
export interface Words {
	/** The cell it is taken from. */ f?: string;
	text: string;
	font: Font;
	over?: boolean;
	at?: Spot;
}
/** Values of a series or its categories. `f`: the cells they come from. `levels`: categories of categories, the outer ones after the inner. */
export interface Values {
	f?: string;
	format: string;
	list: (number | string | null)[];
	levels?: (string | null)[][];
}
export interface Labels {
	showsValue?: boolean;
	showsPercent?: boolean;
	showsCategory?: boolean;
	showsSeries?: boolean;
	showsSize?: boolean;
	/** Texts from cells. */ cells?: (string | null)[];
	at?: string;
	separator?: string;
	format?: string;
	font: Font;
	fill?: Paint | null;
	line?: Stroke | null;
	/** Labels with a look or a text of their own; null: this one is taken away. */ each: Map<
		number,
		(Labels & { text?: string; moved?: Spot }) | null
	>;
}
export interface Marker {
	shape: string;
	size: number;
	fill?: Paint | null;
	line?: Stroke | null;
}
/** Null: nothing is painted; undefined: the chart's own order of colours. */
export interface Look {
	fill?: Paint | null;
	line?: Stroke | null;
	marker?: Marker | null;
	explode?: number;
}
export interface Trend {
	type: string;
	order: number;
	period: number;
	forward: number;
	back: number;
	line?: Stroke | null;
	name?: string;
}
export interface ErrorBars {
	along: 'x' | 'y';
	direction: 'both' | 'plus' | 'minus';
	type: string;
	amount: number;
	plus?: Values;
	minus?: Values;
	hasCaps: boolean;
	line?: Stroke | null;
}
export interface Series extends Look {
	index: number;
	order: number;
	name: { f?: string; text: string };
	cats?: Values;
	vals?: Values;
	sizes?: Values;
	smooth?: boolean;
	points: Map<number, Look>;
	labels?: Labels;
	trends: Trend[];
	errors: ErrorBars[];
}
export type Kind = 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter' | 'bubble' | 'radar';
/** Which kind is drawn for each element that a chart's plot can hold; those with depth are drawn flat. */
export const KIND_OF_PLOT: Record<string, Kind> = {
	barChart: 'bar',
	bar3DChart: 'bar',
	lineChart: 'line',
	line3DChart: 'line',
	stockChart: 'line',
	areaChart: 'area',
	area3DChart: 'area',
	pieChart: 'pie',
	pie3DChart: 'pie',
	ofPieChart: 'pie',
	doughnutChart: 'doughnut',
	scatterChart: 'scatter',
	bubbleChart: 'bubble',
	radarChart: 'radar',
	surfaceChart: 'line',
	surface3DChart: 'line',
};
/** Series drawn in one way. `axes`: the ids of its two axes. */
export interface Group {
	kind: Kind;
	/** Bars that lie. */ flat?: boolean;
	stack?: 'stacked' | 'percent';
	series: Series[];
	axes: string[];
	gap: number;
	overlap: number;
	vary?: boolean;
	hole: number;
	turn: number;
	/** How large bubbles are, 100 for as usual. */ scale: number;
	/** Lines, markers or both (scatter), filled or not (radar). */ style?: string;
	labels?: Labels;
	highLow?: Stroke | null;
	upDown?: { up: Look; down: Look; gap: number };
	drop?: Stroke | null;
}
export interface Axis {
	id: string;
	kind: 'cat' | 'date' | 'val';
	side: string;
	gone?: boolean;
	min?: number;
	max?: number;
	step?: number;
	log?: number;
	flip?: boolean;
	title?: Words;
	format: string;
	linked: boolean;
	grid?: Stroke | null;
	fine?: Stroke | null;
	line?: Stroke | null;
	font: Font;
	labels: string;
	tick: string;
	cross: string;
	crosses?: string | number;
	between?: boolean;
	skip?: number;
	unit?: number;
	unitName?: string;
	/** The unit of dates: days, months or years. */ base?: string;
}
export interface Legend {
	side: string;
	over?: boolean;
	gone: Set<number>;
	font: Font;
	at?: Spot;
	fill?: Paint | null;
	line?: Stroke | null;
}
export interface Chart {
	groups: Group[];
	axes: Axis[];
	title?: Words;
	legend?: Legend;
	font: Font;
	palette: string[];
	plotAt?: Spot;
	/** Undefined: the file does not say, so it is as the page likes it. */ fill?: Paint | null;
	line?: Stroke | null;
	plotFill?: Paint | null;
	plotLine?: Stroke | null;
	blanks: string;
	round?: boolean;
	/** Rows and columns that are hidden are left out. */ visible: boolean;
	/** Dates count from 1904. */ y1904?: boolean;
}
export const isNumber = (value: unknown): value is number => typeof value === 'number';
/** What a series is called where it has no name. */
export const nameOf = (series: Series): string => series.name.text || `Series${series.index + 1}`;
export const seriesOf = (chart: Chart): Series[] => chart.groups.flatMap(group => group.series);
