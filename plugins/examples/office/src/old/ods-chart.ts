import type { ChartChange, From, Way } from '../charts/edit';
import { attribute, childNamed, childrenNamed, descendantAt, Xml } from '../core/xml';
import { partProps, Props } from './ods-styles';
import { textIn } from './ods-texts';

type Source = From & { element: Xml };
const LEGEND_SIDES = { start: 'l', end: 'r', top: 't', bottom: 'b' } as const;

/** A chart, which is a small document of its own. */
export function chartOf(root: Xml, placeIn: (address: string) => string | undefined): ChartChange | undefined {
	const chart = descendantAt(root, 'body', 'chart', 'chart');
	const plot = childNamed(chart, 'plot-area');
	if (!chart || !plot) {
		return undefined;
	}
	const styles = new Map(
		childrenNamed(childNamed(root, 'automatic-styles'), 'style').map(style => [attribute(style, 'style:name') ?? '', partProps(style)]),
	);
	const lookOf = (element: Xml | undefined) => styles.get(attribute(element, 'chart:style-name') ?? '') ?? {};
	const plotLook = lookOf(plot);
	const way = wayOf(attribute(chart, 'chart:class'), plotLook);
	const axes = childrenNamed(plot, 'axis');
	const axisOf = (dimension: string) => axes.find(axis => attribute(axis, 'dimension') === dimension);
	const categories = placeIn(attribute(childNamed(axisOf('x'), 'categories'), 'cell-range-address') ?? '');
	if (!way) {
		return undefined;
	}
	const allSeries = childrenNamed(plot, 'series');
	const sources = sourcesOf(allSeries, way, categories, placeIn);
	if (!sources.length) {
		return undefined;
	}
	const mix = sources.flatMap(({ element }, index) => {
		const ownWay = wayOf(attribute(element, 'chart:class'), plotLook);
		const isSecond = attribute(element, 'attached-axis') === 'secondary-y';
		return (ownWay && ownWay.kind !== way.kind) || isSecond ? [{ n: index, way: ownWay, second: isSecond }] : [];
	});
	const colors = sources.flatMap(({ element }, index) => {
		const color = colorIn(lookOf(element), way.kind);
		return color ? [{ n: index, color }] : [];
	});
	const labelKind = [plotLook, lookOf(allSeries[0])].map(look => look['chart:data-label-number']).find(kind => kind && kind !== 'none');
	const legend = childNamed(chart, 'legend');
	return {
		way,
		from: sources.map(({ element: _, ...source }) => source),
		title: titleOf(chart) ?? null,
		xTitle: titleOf(axisOf('x')),
		yTitle: titleOf(axisOf('y')),
		legend: legend ? (LEGEND_SIDES[(attribute(legend, 'legend-position') ?? 'end') as 'end'] ?? 'r') : null,
		labels: labelKind === 'percentage' ? 'pct' : labelKind ? 'val' : null,
		...(mix.length ? { mix } : {}),
		...(colors.length ? { colors } : {}),
	};
}
function titleOf(element: Xml | undefined): string | undefined {
	const title = childNamed(element, 'title');
	return title ? childrenNamed(title, 'p').map(textIn).join('\n') : undefined;
}

/** The kind of a chart or series by its class; stacking and marks are told by the plot. */
function wayOf(chartClass: string | undefined, plotLook: Props): Way | undefined {
	const stack: Pick<Way, 'stack'> =
		plotLook['chart:percentage'] === 'true' ? { stack: 'percent' } : plotLook['chart:stacked'] === 'true' ? { stack: 'stacked' } : {};
	switch ((chartClass ?? '').replace(/^chart:/, '')) {
		case 'bar':
			return { kind: 'bar', flat: plotLook['chart:vertical'] === 'true', ...stack };
		case 'line':
			return { kind: 'line', marks: !!plotLook['chart:symbol-type'] && plotLook['chart:symbol-type'] !== 'none', ...stack };
		case 'area':
			return { kind: 'area', ...stack };
		case 'circle':
			return { kind: 'pie' };
		case 'ring':
			return { kind: 'doughnut' };
		case 'scatter':
			return { kind: 'scatter', marks: plotLook['chart:symbol-type'] !== 'none', lines: plotLook['chart:lines'] === 'true' };
		case 'bubble':
			return { kind: 'bubble' };
		case 'radar':
		case 'filled-radar':
			return { kind: 'radar' };
		default:
			return undefined;
	}
}
/** The series with the cells they come from; one without values is left out. */
function sourcesOf(allSeries: Xml[], way: Way, categories: string | undefined, placeIn: (address: string) => string | undefined): Source[] {
	const isBubble = way.kind === 'bubble';
	const sources = allSeries.flatMap((series): Source[] => {
		const values = placeIn(attribute(series, 'values-cell-range-address') ?? '');
		const name = placeIn(attribute(series, 'label-cell-address') ?? '');
		const domains = childrenNamed(series, 'domain').map(domain => placeIn(attribute(domain, 'cell-range-address') ?? ''));
		if (!values) {
			return [];
		}
		return [
			{
				element: series,
				name,
				text: name ? undefined : attribute(series, 'label-string'),
				vals: isBubble && domains[1] ? domains[0]! : values,
				cats: isBubble ? (domains[1] ?? domains[0]) : (domains[0] ?? categories),
				...(isBubble ? { sizes: values } : {}),
			},
		];
	});
	if (way.kind === 'scatter' && sources.length) {
		// only the first series has to say where the points lie along the plot
		const shared = sources[0].cats;
		for (const source of sources) {
			source.cats = shared ? (source.cats ?? shared) : categories;
		}
	}
	return sources;
}
function colorIn(look: Props, kind: Way['kind']): string | undefined {
	switch (kind) {
		case 'pie':
		case 'doughnut':
			return undefined;
		case 'line':
		case 'scatter':
		case 'radar':
			return look['svg:stroke-color'] ?? look['draw:fill-color'];
		default:
			return look['draw:fill-color'];
	}
}
