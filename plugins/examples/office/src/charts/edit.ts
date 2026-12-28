import {
	attribute,
	childNamed,
	childrenNamed,
	localName,
	numberAttribute,
	parseXml,
	descendantAt,
	rawOf,
	tagOf,
	textOf,
	walk,
	withAttrs,
	Xml,
} from '../core/xml';
import { escapeText } from '../core/zip';
import { place } from '../engine/place';
import { Kind, KIND_OF_PLOT, Values } from './model';

/** One way of drawing series, as people choose it. */
export interface Way {
	kind: Kind;
	/** Bars that lie. */ flat?: boolean;
	stack?: 'stacked' | 'percent';
	/** Points of lines, radar and points themselves. */ marks?: boolean;
	/** Lines between points. */ lines?: boolean;
	smooth?: boolean;
}
/** Where a series takes its values from: places as formulas write them. */
export interface From {
	name?: string;
	/** A name that is in no cell. */ text?: string;
	cats?: string;
	vals: string;
	sizes?: string;
}
/** What people change on a chart; what is left out stays, null takes it away. */
export interface ChartChange {
	way?: Way;
	from?: readonly From[];
	/** Series drawn in another way than the rest, by their place in the list. */ mix?: readonly {
		n: number;
		way?: Way;
		second?: boolean;
	}[];
	title?: string | null;
	legend?: 'r' | 'b' | 't' | 'l' | null;
	labels?: 'val' | 'pct' | 'cat' | null;
	xTitle?: string | null;
	yTitle?: string | null;
	grid?: boolean;
	min?: number | null;
	max?: number | null;
	colors?: readonly { n: number; color: string }[];
}
const CHART_NAMESPACE = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const DRAWING_NAMESPACE = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const RELATIONS_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CHART =
	'title autoTitleDeleted pivotFmts view3D floor sideWall backWall plotArea legend plotVisOnly dispBlanksAs showDLblsOverMax extLst'.split(
		' ',
	);
const AXIS =
	'axId scaling delete axPos majorGridlines minorGridlines title numFmt majorTickMark minorTickMark tickLblPos spPr txPr crossAx crosses crossesAt auto lblOffset noMultiLvlLbl crossBetween majorUnit minorUnit dispUnits extLst'.split(
		' ',
	);
const SERIES: Record<Kind, string[]> = Object.fromEntries(
	Object.entries({
		bar: 'spPr invertIfNegative pictureOptions dPt dLbls trendline errBars cat val shape',
		line: 'spPr marker dPt dLbls trendline errBars cat val smooth',
		area: 'spPr pictureOptions dPt dLbls trendline errBars cat val',
		pie: 'spPr explosion dPt dLbls cat val',
		doughnut: 'spPr explosion dPt dLbls cat val',
		scatter: 'spPr marker dPt dLbls trendline errBars xVal yVal smooth',
		bubble: 'spPr invertIfNegative dPt dLbls trendline errBars xVal yVal bubbleSize bubble3D',
		radar: 'spPr marker dPt dLbls cat val',
	}).map(([kind, names]) => [kind, `idx order tx ${names}`.split(' ')]),
) as Record<Kind, string[]>;
const GREY = '<a:solidFill><a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr></a:solidFill>';
const FAINT =
	'<a:ln w="9525"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill></a:ln>';
const EMPTY = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace xmlns:c="${CHART_NAMESPACE}" xmlns:a="${DRAWING_NAMESPACE}" xmlns:r="${RELATIONS_NAMESPACE}"><c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/></c:plotArea><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill>${FAINT}</c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr></c:chartSpace>`;

interface SeriesPart {
	way: Way;
	second: boolean;
	/** The pieces of a series the file had. */ element?: Xml;
	from?: From;
	/** Its place among all series. */ index: number;
}
const fontXml = (prefix: string, size: number, bold = false) =>
	`<${prefix}txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold ? 1 : 0}">${GREY}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></${prefix}txPr>`;
const placeParts = (xml: string, element: Xml, parts: Record<string, string>, order: string[]): string =>
	place(xml, element, new Map(Object.entries(parts)), order);
const rootOf = (xml: string): Xml => {
	const root = parseXml(xml).children.find(child => localName(child) === 'chartSpace');
	if (!root) {
		throw new Error('no chart');
	}
	return root;
};
const prefixOf = (root: Xml): string => /^([\w.-]+:)/.exec(root.name)?.[1] ?? '';
/** A new chart. */
export const newChart = (change: ChartChange & { way: Way; from: readonly From[] }): string => editChart(EMPTY, change);
/** The same chart, changed; all that was not named stays as it is. */
export function editChart(xml: string, change: ChartChange): string {
	const editor = new ChartEditor(xml);
	editor.apply(change);
	return editor.xml;
}
/** A chart that is changed one thing after the other; its elements are read again after each. */
class ChartEditor {
	private root: Xml;
	private readonly prefix: string;
	constructor(public xml: string) {
		this.root = rootOf(xml);
		this.prefix = prefixOf(this.root);
		const { root } = this;
		if (!/xmlns:a\s*=/.test(tagOf(root))) {
			this.update(xml.slice(0, root.start) + withAttrs(tagOf(root), { 'xmlns:a': DRAWING_NAMESPACE }) + xml.slice(root.open));
		}
	}
	apply(change: ChartChange): void {
		if (change.way || change.from || change.mix) {
			this.update(replotted(this.xml, this.root, this.prefix, change));
		}
		for (const { n: index, color } of change.colors ?? []) {
			this.update(withColor(this.xml, this.root, this.prefix, index, color));
		}
		if (change.title !== undefined) {
			this.setTitle(change.title);
		}
		if (change.legend !== undefined) {
			this.setLegend(change.legend);
		}
		if (change.labels !== undefined) {
			this.update(withLabels(this.xml, this.root, this.prefix, change.labels));
		}
		if (change.xTitle !== undefined) {
			this.setAxisTitle(0, change.xTitle);
		}
		if (change.yTitle !== undefined) {
			this.setAxisTitle(1, change.yTitle);
		}
		if (change.grid !== undefined) {
			this.setGrid(change.grid);
		}
		if (change.min !== undefined || change.max !== undefined) {
			this.setLimits(change.min, change.max);
		}
	}
	private update(xml: string): void {
		this.xml = xml;
		this.root = rootOf(xml);
	}
	/** Puts parts into an element, in the order that the format wants; an empty one is taken away. */
	private place(element: Xml, parts: Record<string, string>, order: string[]): void {
		this.update(placeParts(this.xml, element, parts, order));
	}
	private get chart(): Xml {
		return childNamed(this.root, 'chart')!;
	}
	private setTitle(title: string | null): void {
		const { chart, prefix } = this;
		const parts = {
			title: title === null ? '' : titleXml(prefix, title, childNamed(chart, 'title'), 1400),
			autoTitleDeleted: `<${prefix}autoTitleDeleted val="${title === null ? 1 : 0}"/>`,
		};
		this.place(chart, parts, CHART);
	}
	private setLegend(side: NonNullable<ChartChange['legend']> | null): void {
		const { chart, prefix } = this;
		this.place(chart, { legend: side === null ? '' : legendXml(prefix, side, childNamed(chart, 'legend')) }, CHART);
	}
	private setAxisTitle(index: 0 | 1, title: string | null): void {
		const axis = axesOf(this.root)[index];
		if (!axis) {
			return;
		}
		const isUpright = index === 1 && !/^[tb]$/.test(attribute(childNamed(axis, 'axPos'), 'val') ?? '');
		this.place(axis, { title: title === null ? '' : titleXml(this.prefix, title, childNamed(axis, 'title'), 1000, isUpright) }, AXIS);
	}
	private setGrid(isShown: boolean): void {
		const { prefix } = this;
		const [, valueAxis] = axesOf(this.root);
		if (!valueAxis) {
			return;
		}
		const old = childNamed(valueAxis, 'majorGridlines');
		this.place(valueAxis, { majorGridlines: !isShown ? '' : old ? rawOf(old) : gridXml(prefix) }, AXIS);
	}
	/** Where the axis of values begins and ends; undefined leaves an end as it is, null leaves it to the program. */
	private setLimits(min: number | null | undefined, max: number | null | undefined): void {
		const { prefix } = this;
		const [, valueAxis] = axesOf(this.root);
		if (!valueAxis) {
			return;
		}
		const parts = {
			...(min !== undefined ? { min: min === null ? '' : `<${prefix}min val="${min}"/>` } : {}),
			...(max !== undefined ? { max: max === null ? '' : `<${prefix}max val="${max}"/>` } : {}),
		};
		this.place(childNamed(valueAxis, 'scaling')!, parts, 'logBase orientation max min'.split(' '));
	}
}
const gridXml = (prefix: string) => `<${prefix}majorGridlines><${prefix}spPr>${FAINT}</${prefix}spPr></${prefix}majorGridlines>`;
/** A legend that moves keeps its look. */
function legendXml(prefix: string, side: string, old: Xml | undefined): string {
	const position = `<${prefix}legendPos val="${side}"/>`;
	return old
		? placeParts(
				rawOf(old),
				parseXml(rawOf(old)).children[0],
				{ legendPos: position, layout: '' },
				'legendPos legendEntry layout overlay spPr txPr'.split(' '),
			)
		: `<${prefix}legend>${position}<${prefix}overlay val="0"/>${fontXml(prefix, 900)}</${prefix}legend>`;
}
/** The first group's own axes: the one along the bottom of the thought and the one of values. */
function axesOf(root: Xml): [Xml | undefined, Xml | undefined] {
	const plotArea = descendantAt(root, 'chart', 'plotArea');
	const firstGroup = plotArea?.children.find(child => KIND_OF_PLOT[localName(child)]);
	const ids = childrenNamed(firstGroup, 'axId').map(axisId => attribute(axisId, 'val'));
	const axes = (plotArea?.children ?? []).filter(
		child => /Ax$/.test(localName(child)) && ids.includes(attribute(childNamed(child, 'axId'), 'val')),
	);
	const isXY = !!firstGroup && /^(scatter|bubble)/.test(localName(firstGroup));
	const first = isXY
		? (axes.find(axis => /^[bt]$/.test(attribute(childNamed(axis, 'axPos'), 'val') ?? '')) ?? axes[0])
		: axes.find(a => localName(a) !== 'valAx');
	return [first, axes.find(axis => axis !== first && localName(axis) === 'valAx')];
}
/** A title with other words keeps the look the file gave it. */
function titleXml(prefix: string, text: string, old: Xml | undefined, size: number, isUpright = false): string {
	const lines = text.split('\n');
	const rich = descendantAt(old, 'tx', 'rich');
	const firstParagraph = childNamed(rich, 'p');
	const paragraphLook = firstParagraph && childNamed(firstParagraph, 'pPr');
	const runLook = firstParagraph && childNamed(childNamed(firstParagraph, 'r'), 'rPr');
	const textLook = childNamed(old, 'txPr');
	const body = childNamed(rich, 'bodyPr') ?? childNamed(textLook, 'bodyPr');
	const look = paragraphLook ?? childNamed(childNamed(textLook, 'p'), 'pPr');
	const paragraph = (line: string) =>
		`<a:p>${look ? rawOf(look) : `<a:pPr><a:defRPr sz="${size}" b="0">${GREY}</a:defRPr></a:pPr>`}<a:r>${runLook ? rawOf(runLook) : `<a:rPr lang="en-US" sz="${size}" b="0">${GREY}</a:rPr>`}<a:t>${escapeText(line)}</a:t></a:r></a:p>`;
	const titleText = `<${prefix}tx><${prefix}rich>${body ? rawOf(body) : `<a:bodyPr${isUpright ? ' rot="-5400000" vert="horz"' : ''}/>`}<a:lstStyle/>${lines.map(paragraph).join('')}</${prefix}rich></${prefix}tx>`;
	return old
		? placeParts(rawOf(old), parseXml(rawOf(old)).children[0], { tx: titleText, txPr: '' }, 'tx layout overlay spPr txPr'.split(' '))
		: `<${prefix}title>${titleText}<${prefix}overlay val="0"/></${prefix}title>`;
}
interface PlacedSeries {
	element: Xml;
	/** The group of the plot that it is in. */ group: Xml;
	kind: Kind;
}
const placedSeries = (root: Xml): PlacedSeries[] =>
	(descendantAt(root, 'chart', 'plotArea')?.children ?? []).flatMap(group =>
		KIND_OF_PLOT[localName(group)]
			? childrenNamed(group, 'ser').map(element => ({ element, group, kind: KIND_OF_PLOT[localName(group)] }))
			: [],
	);
function withLabels(xml: string, root: Xml, prefix: string, what: 'val' | 'pct' | 'cat' | null): string {
	const flag = (tag: string, isOn: boolean) => `<${prefix}${tag} val="${isOn ? 1 : 0}"/>`;
	const labels = `<${prefix}dLbls>${what ? fontXml(prefix, 900) : ''}${flag('showLegendKey', false)}${flag('showVal', what === 'val')}${flag('showCatName', what === 'cat')}${flag('showSerName', false)}${flag('showPercent', what === 'pct' || what === 'cat')}${flag('showBubbleSize', false)}</${prefix}dLbls>`;
	// from the last to the first, so that the places of the others still hold
	return placedSeries(root)
		.reverse()
		.reduce((result, { element, kind }) => placeParts(result, element, { dLbls: what ? labels : '' }, SERIES[kind]), xml);
}
const isDrawnAsLine = (way: Way) => way.kind === 'line' || way.kind === 'scatter' || (way.kind === 'radar' && !way.stack);
/** The look of a series: its colour on the line of a line and in the inside of a bar. */
function seriesLook(prefix: string, way: Way, fill: string): string {
	const hasMarks = way.marks || (way.kind === 'scatter' && way.marks !== false);
	return way.kind === 'pie' || way.kind === 'doughnut'
		? ''
		: isDrawnAsLine(way)
			? `<${prefix}spPr><a:ln w="28575" cap="rnd">${way.kind === 'scatter' && !way.lines ? '<a:noFill/>' : fill}<a:round/></a:ln></${prefix}spPr>${hasMarks ? `<${prefix}marker><${prefix}symbol val="circle"/><${prefix}size val="5"/><${prefix}spPr>${fill}<a:ln w="9525">${fill}</a:ln></${prefix}spPr></${prefix}marker>` : `<${prefix}marker><${prefix}symbol val="none"/></${prefix}marker>`}`
			: `<${prefix}spPr>${fill}</${prefix}spPr>`;
}
const accent = (n: number) =>
	`<a:solidFill><a:schemeClr val="accent${(n % 6) + 1}">${n > 5 ? `<a:lumMod val="${n % 12 > 5 ? 60000 : 80000}"/>` : ''}</a:schemeClr></a:solidFill>`;
const solid = (color: string) => `<a:solidFill><a:srgbClr val="${color.replace('#', '').toUpperCase()}"/></a:solidFill>`;

/** Another colour for a series, or for a part of a pie; `index`: which of them. */
function withColor(xml: string, root: Xml, prefix: string, index: number, color: string): string {
	const allSeries = placedSeries(root);
	const fill = solid(color);
	// the parts of a pie have a colour each
	if (allSeries[0]?.kind === 'doughnut' || (allSeries.length === 1 && allSeries[0].kind === 'pie')) {
		return allSeries
			.reverse()
			.reduce(
				(result, { element, kind }) =>
					placeParts(result, element, { dPt: pointLooksXml(prefix, element, index, fill) }, SERIES[kind]),
				xml,
			);
	}
	const target = allSeries
		.map(series => ({ ...series, order: numberAttribute(childNamed(series.element, 'order'), 'val') ?? 0 }))
		.sort((a, b) => a.order - b.order)[index];
	return target ? placeParts(xml, target.element, recoloured(prefix, target, fill), SERIES[target.kind]) : xml;
}
/** The parts of a pie that have a look of their own, with a new one for this part. */
function pointLooksXml(prefix: string, series: Xml, index: number, fill: string): string {
	const others = childrenNamed(series, 'dPt')
		.filter(point => numberAttribute(childNamed(point, 'idx'), 'val') !== index)
		.map(point => [numberAttribute(childNamed(point, 'idx'), 'val') ?? 0, rawOf(point)] as const);
	const point = `<${prefix}dPt><${prefix}idx val="${index}"/><${prefix}bubble3D val="0"/><${prefix}spPr>${fill}<a:ln w="19050"><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></a:ln></${prefix}spPr></${prefix}dPt>`;
	return [...others, [index, point] as const]
		.sort((a, b) => a[0] - b[0])
		.map(([, pointXml]) => pointXml)
		.join('');
}
/** The parts of a series that have its colour; the rest of its look stays. */
function recoloured(prefix: string, { element, group, kind }: PlacedSeries, fill: string): Record<string, string> {
	const outline = childNamed(childNamed(element, 'spPr'), 'ln');
	const hasLine =
		kind === 'line' || kind === 'scatter' || (kind === 'radar' && attribute(childNamed(group, 'radarStyle'), 'val') !== 'filled');
	if (!hasLine) {
		return { spPr: `<${prefix}spPr>${fill}${outline ? rawOf(outline) : ''}</${prefix}spPr>` };
	}
	const isInvisible = !!childNamed(outline, 'noFill');
	const outlineTag = outline ? withAttrs(tagOf(outline).replace(/\s*\/>$/, '>'), {}) : '<a:ln w="28575" cap="rnd">';
	const otherParts = outline ? outline.children.filter(child => !/Fill$/.test(localName(child))).map(rawOf) : ['<a:round/>'];
	const look = `<${prefix}spPr>${outlineTag}${isInvisible ? '<a:noFill/>' : fill}${otherParts.join('')}</a:ln></${prefix}spPr>`;
	const marker = childNamed(element, 'marker');
	if (!marker || attribute(childNamed(marker, 'symbol'), 'val') === 'none') {
		return { spPr: look };
	}
	return {
		spPr: look,
		marker: placeParts(
			rawOf(marker),
			parseXml(rawOf(marker)).children[0],
			{ spPr: `<${prefix}spPr>${fill}<a:ln w="9525">${fill}</a:ln></${prefix}spPr>` },
			'symbol size spPr extLst'.split(' '),
		),
	};
}

/** The way a group of the file is drawn. */
export function wayOf(group: Xml): Way {
	const kind = KIND_OF_PLOT[localName(group)];
	const firstSeries = childNamed(group, 'ser');
	const grouping = attribute(childNamed(group, 'grouping'), 'val');
	const hasNoMarker = attribute(childNamed(childNamed(firstSeries, 'marker'), 'symbol'), 'val') === 'none';
	return {
		kind,
		...(attribute(childNamed(group, 'barDir'), 'val') === 'bar' ? { flat: true } : {}),
		...(grouping === 'stacked' ? { stack: 'stacked' } : grouping === 'percentStacked' ? { stack: 'percent' } : {}),
		...(kind === 'line'
			? { marks: !!childNamed(group, 'marker') && !hasNoMarker }
			: kind === 'scatter'
				? {
						marks: !hasNoMarker,
						lines:
							!descendantAt(firstSeries, 'spPr', 'ln', 'noFill') &&
							attribute(childNamed(group, 'scatterStyle'), 'val') !== 'marker',
					}
				: kind === 'radar'
					? attribute(childNamed(group, 'radarStyle'), 'val') === 'filled'
						? { stack: 'stacked' }
						: { marks: attribute(childNamed(group, 'radarStyle'), 'val') === 'marker' && !hasNoMarker }
					: {}),
		...(attribute(childNamed(firstSeries, 'smooth'), 'val') === '1' ? { smooth: true } : {}),
	};
}
/** The plot with other series, another way of drawing, or series on a second axis. */
function replotted(xml: string, root: Xml, prefix: string, change: ChartChange): string {
	const plotArea = descendantAt(root, 'chart', 'plotArea')!;
	const oldGroups = plotArea.children.filter(child => KIND_OF_PLOT[localName(child)]);
	const parts = changedParts(partsOf(oldGroups), change);
	const isXY = parts.some(part => part.way.kind === 'scatter' || part.way.kind === 'bubble');
	const isFlat = parts.some(part => part.way.flat);
	const keptAxes = fittingAxes(root, oldGroups, parts, isXY, isFlat);
	const ids = keptAxes ? keptAxes.map(axis => attribute(childNamed(axis, 'axId'), 'val')!) : ['500000001', '500000002'];
	const groups = groupsOf(parts)
		.map(group => groupXml(prefix, group, oldGroups, group[0].second ? SECOND_AXES : ids))
		.join('');
	const isRound = parts.length > 0 && parts.every(part => part.way.kind === 'pie' || part.way.kind === 'doughnut');
	const axes = isRound
		? ''
		: (keptAxes
				? keptAxes.map(rawOf).join('')
				: axisXml(prefix, isXY, {
						id: ids[0],
						cross: ids[1],
						isValue: isXY,
						side: isFlat ? 'l' : 'b',
						hasGrid: isXY || parts[0]?.way.kind === 'radar',
					}) + axisXml(prefix, isXY, { id: ids[1], cross: ids[0], isValue: true, side: isFlat ? 'b' : 'l', hasGrid: true })) +
			(parts.some(part => part.second) ? secondAxesXml(prefix, isXY, isFlat) : '');
	const others = plotArea.children.filter(
		child => !KIND_OF_PLOT[localName(child)] && !/Ax$/.test(localName(child)) && localName(child) !== 'dTable',
	);
	const layout = others.filter(child => localName(child) === 'layout');
	const after = others.filter(child => localName(child) !== 'layout');
	return (
		xml.slice(0, plotArea.start) +
		tagOf(plotArea).replace(/\s*\/>$/, '>') +
		(keptAxes ? layout.map(rawOf).join('') : `<${prefix}layout/>`) +
		groups +
		axes +
		after.map(rawOf).join('') +
		`</${plotArea.name}>` +
		xml.slice(plotArea.end)
	);
}
/** The series that the file has, in their order. */
function partsOf(groups: Xml[]): SeriesPart[] {
	const axisIds = (group: Xml) =>
		childrenNamed(group, 'axId')
			.map(axisId => attribute(axisId, 'val'))
			.join();
	return groups
		.flatMap(group =>
			childrenNamed(group, 'ser').map(element => ({
				element,
				way: wayOf(group),
				second: groups[0] !== group && axisIds(group) !== axisIds(groups[0]),
				index: numberAttribute(childNamed(element, 'order'), 'val') ?? 0,
			})),
		)
		.sort((a, b) => a.index - b.index);
}
function changedParts(oldParts: SeriesPart[], change: ChartChange): SeriesPart[] {
	const usualWay = oldParts[0]?.way ?? change.way!;
	const sources = change.from
		? change.from.map((from, index) => ({ ...(oldParts[index] ?? { way: usualWay, second: false }), from }))
		: oldParts;
	const parts = sources.map((part, index): SeriesPart => ({
		...part,
		index,
		way: change.way ?? part.way,
		second: change.way ? false : part.second,
	}));
	for (const mixed of change.mix ?? []) {
		const part = parts[mixed.n];
		if (part) {
			parts[mixed.n] = { ...part, way: mixed.way ?? part.way, second: mixed.second ?? part.second };
		}
	}
	// a second axis needs a first one
	return parts.every(part => part.second) ? parts.map(part => ({ ...part, second: false })) : parts;
}
/** The series that are drawn together. */
function groupsOf(parts: SeriesPart[]): SeriesPart[][] {
	const groups = new Map<string, SeriesPart[]>();
	for (const part of parts) {
		const { kind, flat, stack, smooth } = part.way;
		const key = JSON.stringify([kind, flat, stack, part.second, kind === 'scatter' && smooth]);
		groups.set(key, [...(groups.get(key) ?? []), part]);
	}
	return [...groups.values()];
}
/** The axes of the file, if the plot can go on with them. */
function fittingAxes(root: Xml, oldGroups: Xml[], parts: SeriesPart[], isXY: boolean, isFlat: boolean): [Xml, Xml] | undefined {
	const [first, second] = axesOf(root);
	return second &&
		first &&
		(localName(first) === 'valAx') === isXY &&
		/^[lr]$/.test(attribute(childNamed(first, 'axPos'), 'val') ?? '') === isFlat &&
		!(oldGroups[0] && KIND_OF_PLOT[localName(oldGroups[0])] === 'radar') &&
		parts[0]?.way.kind !== 'radar'
		? [first, second]
		: undefined;
}
const SECOND_AXES = ['500000003', '500000004'];
interface NewAxis {
	id: string;
	/** The axis that it crosses. */ cross: string;
	/** Whether it is one of numbers. */ isValue: boolean;
	side: string;
	hasGrid?: boolean;
	crossesAtEnd?: boolean;
	isHidden?: boolean;
}
/** `isXY`: both axes of the plot are ones of numbers. */
function axisXml(prefix: string, isXY: boolean, { id, cross, isValue, side, hasGrid, crossesAtEnd, isHidden }: NewAxis): string {
	const tag = `${prefix}${isValue ? 'valAx' : 'catAx'}`;
	const line = isValue && !isXY ? '<a:ln><a:noFill/></a:ln>' : FAINT;
	const own = isValue
		? `<${prefix}crossBetween val="${isXY ? 'midCat' : 'between'}"/>`
		: `<${prefix}auto val="1"/><${prefix}lblOffset val="100"/><${prefix}noMultiLvlLbl val="0"/>`;
	return `<${tag}><${prefix}axId val="${id}"/><${prefix}scaling><${prefix}orientation val="minMax"/></${prefix}scaling><${prefix}delete val="${isHidden ? 1 : 0}"/><${prefix}axPos val="${side}"/>${hasGrid ? gridXml(prefix) : ''}<${prefix}numFmt formatCode="General" sourceLinked="1"/><${prefix}majorTickMark val="none"/><${prefix}minorTickMark val="none"/><${prefix}tickLblPos val="nextTo"/><${prefix}spPr>${line}</${prefix}spPr>${fontXml(prefix, 900)}<${prefix}crossAx val="${cross}"/><${prefix}crosses val="${crossesAtEnd ? 'max' : 'autoZero'}"/>${own}</${tag}>`;
}
/** An axis of values on the other side, and the one it stands on, which is not shown. */
function secondAxesXml(prefix: string, isXY: boolean, isFlat: boolean): string {
	const [first, second] = SECOND_AXES;
	return (
		axisXml(prefix, isXY, { id: second, cross: first, isValue: true, side: isFlat ? 't' : 'r', crossesAtEnd: true }) +
		axisXml(prefix, isXY, { id: first, cross: second, isValue: isXY, side: isFlat ? 'r' : 'b', isHidden: true })
	);
}
function groupXml(prefix: string, parts: SeriesPart[], oldGroups: Xml[], ids: string[]): string {
	const way = parts[0].way;
	const kind = way.kind;
	const setting = (tag: string, value: string | number) => `<${prefix}${tag} val="${value}"/>`;
	const oldGroup = oldGroups.find(child => KIND_OF_PLOT[localName(child)] === kind);
	const kept = (tag: string, fallback: string) => {
		const element = childNamed(oldGroup, tag);
		return element ? rawOf(element) : fallback;
	};
	const allSeries = parts.map(part => seriesXml(prefix, part)).join('');
	const axisIds = ids.map(id => setting('axId', id)).join('');
	const grouping = way.stack === 'percent' ? 'percentStacked' : (way.stack ?? 'standard');
	const isSameStacking = !!way.stack === !!(oldGroup && /tacked$/.test(attribute(childNamed(oldGroup, 'grouping'), 'val') ?? ''));
	switch (kind) {
		case 'bar':
			return `<${prefix}barChart>${setting('barDir', way.flat ? 'bar' : 'col')}${setting('grouping', way.stack ? grouping : 'clustered')}${kept('varyColors', setting('varyColors', 0))}${allSeries}${isSameStacking ? kept('gapWidth', setting('gapWidth', way.stack ? 150 : 219)) : setting('gapWidth', way.stack ? 150 : 219)}${way.stack ? setting('overlap', 100) : isSameStacking ? kept('overlap', setting('overlap', -27)) : setting('overlap', -27)}${axisIds}</${prefix}barChart>`;
		case 'line':
			return `<${prefix}lineChart>${setting('grouping', grouping)}${setting('varyColors', 0)}${allSeries}${setting('marker', 1)}${axisIds}</${prefix}lineChart>`;
		case 'area':
			return `<${prefix}areaChart>${setting('grouping', grouping)}${setting('varyColors', 0)}${allSeries}${axisIds}</${prefix}areaChart>`;
		case 'pie':
			return `<${prefix}pieChart>${setting('varyColors', 1)}${allSeries}${kept('firstSliceAng', setting('firstSliceAng', 0))}</${prefix}pieChart>`;
		case 'doughnut':
			return `<${prefix}doughnutChart>${setting('varyColors', 1)}${allSeries}${kept('firstSliceAng', setting('firstSliceAng', 0))}${kept('holeSize', setting('holeSize', 60))}</${prefix}doughnutChart>`;
		case 'scatter':
			return `<${prefix}scatterChart>${setting('scatterStyle', way.smooth ? 'smoothMarker' : 'lineMarker')}${setting('varyColors', 0)}${allSeries}${axisIds}</${prefix}scatterChart>`;
		case 'bubble':
			return `<${prefix}bubbleChart>${setting('varyColors', 0)}${allSeries}${kept('bubbleScale', setting('bubbleScale', 100))}${setting('showNegBubbles', 0)}${axisIds}</${prefix}bubbleChart>`;
		default:
			return `<${prefix}radarChart>${setting('radarStyle', way.stack ? 'filled' : 'marker')}${setting('varyColors', 0)}${allSeries}${axisIds}</${prefix}radarChart>`;
	}
}
function seriesXml(prefix: string, part: SeriesPart): string {
	const way = part.way;
	const kind = way.kind;
	const pieceOf = (tag: string) => {
		const element = childNamed(part.element, tag);
		return element && rawOf(element);
	};
	const oldLook = part.element && childNamed(part.element, 'spPr');
	const oldFill =
		childNamed(childNamed(oldLook, 'ln'), 'solidFill') ??
		childNamed(oldLook, 'solidFill') ??
		childNamed(descendantAt(part.element, 'marker', 'spPr'), 'solidFill');
	const fill = oldFill ? rawOf(oldFill) : accent(part.index);
	const drawn = part.element ? drawnAs(part.element) : undefined;
	const isSameKind = drawn?.line === isDrawnAsLine(way) && drawn.kind !== 'pie' && kind !== 'pie' && kind !== 'doughnut';
	const from = part.from;
	const ref = (tag: string, text: string, isNumber = false) =>
		`<${prefix}${tag}><${prefix}${isNumber ? 'numRef' : 'strRef'}><${prefix}f>${escapeText(text)}</${prefix}f></${prefix}${isNumber ? 'numRef' : 'strRef'}></${prefix}${tag}>`;
	const retagged = (oldTag: string, newTag: string) => {
		const element = childNamed(part.element, oldTag) ?? childNamed(part.element, newTag);
		return element
			? rawOf(element)
					.replace(/^<([\w.-]+:)?[\w]+/, `<$1${newTag}`)
					.replace(/<\/([\w.-]+:)?\w+>$/, `</$1${newTag}>`)
			: '';
	};
	const hasMarks = isDrawnAsLine(way) ? way.marks || (way.kind === 'scatter' && way.marks !== false) : false;
	const oldSymbol = attribute(childNamed(childNamed(part.element, 'marker'), 'symbol'), 'val');
	const keepsLine = way.lines === undefined || kind !== 'scatter' || !descendantAt(part.element, 'spPr', 'ln', 'noFill') === !!way.lines;
	const keepsMarker = isSameKind && oldSymbol !== undefined && (oldSymbol !== 'none') === !!hasMarks;
	const look =
		isSameKind && keepsLine && oldLook
			? rawOf(oldLook) +
				(isDrawnAsLine(way)
					? keepsMarker
						? pieceOf('marker')
						: seriesLook(prefix, way, fill).replace(new RegExp(`^<${prefix}spPr>.*?</${prefix}spPr>`), '')
					: '')
			: seriesLook(prefix, way, fill);
	const pieces: Record<string, string> = {
		idx: `<${prefix}idx val="${part.element ? (numberAttribute(childNamed(part.element, 'idx'), 'val') ?? part.index) : part.index}"/>`,
		order: `<${prefix}order val="${part.index}"/>`,
		tx: from
			? from.name
				? ref('tx', from.name)
				: from.text
					? `<${prefix}tx><${prefix}v>${escapeText(from.text)}</${prefix}v></${prefix}tx>`
					: ''
			: (pieceOf('tx') ?? ''),
		look,
		dPt:
			kind === 'pie' || kind === 'doughnut' || isSameKind
				? pieceOf('dPt')
					? childrenNamed(part.element, 'dPt').map(rawOf).join('')
					: ''
				: '',
		dLbls: pieceOf('dLbls')?.replace(/<([\w.-]+:)?dLblPos[^>]*\/>/g, '') ?? '',
		trendline: childrenNamed(part.element, 'trendline').map(rawOf).join(''),
		errBars: childrenNamed(part.element, 'errBars').map(rawOf).join(''),
		cat: from ? (from.cats ? ref('cat', from.cats) : '') : retagged('xVal', 'cat'),
		val: from ? ref('val', from.vals, true) : retagged('yVal', 'val'),
		xVal: from ? (from.cats ? ref('xVal', from.cats) : '') : retagged('cat', 'xVal'),
		yVal: from ? ref('yVal', from.vals, true) : retagged('val', 'yVal'),
		bubbleSize: from?.sizes ? ref('bubbleSize', from.sizes, true) : (pieceOf('bubbleSize') ?? ''),
		bubble3D: `<${prefix}bubble3D val="0"/>`,
		smooth: `<${prefix}smooth val="${way.smooth ? 1 : 0}"/>`,
		invertIfNegative: `<${prefix}invertIfNegative val="0"/>`,
	};
	return `<${prefix}ser>${SERIES[kind].map(tag => (tag === 'spPr' ? pieces.look : tag === 'marker' ? '' : (pieces[tag] ?? ''))).join('')}</${prefix}ser>`;
}
const drawnAs = (element: Xml): { kind: Kind; line: boolean } => {
	const kind = childNamed(element, 'xVal')
		? childNamed(element, 'bubbleSize')
			? 'bubble'
			: 'scatter'
		: childNamed(element, 'marker') || childNamed(element, 'smooth')
			? 'line'
			: 'bar';
	return { kind, line: kind === 'line' || kind === 'scatter' };
};

/** The places a chart takes its values from, each rewritten by `rewrite`. */
export const refsMoved = (xml: string, rewrite: (f: string) => string): string =>
	xml.replace(/<((?:[\w.-]+:)?f)(\s[^>]*)?>([^<]*)<\/\1>/g, (whole, tag, attributes, escapedPlace) => {
		const oldPlace = textOf(parseXml(`<f>${escapedPlace}</f>`).children[0]);
		const newPlace = rewrite(oldPlace);
		return newPlace === oldPlace ? whole : `<${tag}${attributes ?? ''}>${escapeText(newPlace)}</${tag}>`;
	});
/** The chart with the values its places hold now, for programs that show what the file remembers. */
export function withValues(xml: string, valuesAt: (f: string) => Values | undefined): string {
	const root = rootOf(xml);
	const prefix = prefixOf(root);
	let out = '';
	let copiedTo = 0;
	for (const reference of walk(root)) {
		if (!/^(numRef|strRef|multiLvlStrRef)$/.test(localName(reference)) || reference.start < copiedTo) {
			continue;
		}
		const place = textOf(childNamed(reference, 'f'));
		const values = valuesAt(place);
		if (!values) {
			continue;
		}
		const isCategory = /<(?:[\w.-]+:)?(cat|xVal)[^>]*>\s*$/.test(xml.slice(Math.max(0, reference.start - 80), reference.start));
		const isText = isCategory
			? !values.list.some(value => typeof value === 'number') || values.list.some(value => typeof value === 'string')
			: localName(reference) !== 'numRef';
		const kind = values.levels ? 'multiLvlStr' : isText ? 'str' : 'num';
		const pointsXml = (list: (number | string | null)[]) =>
			list
				.map((value, index) =>
					value === null || (!isText && !values.levels && typeof value !== 'number')
						? ''
						: `<${prefix}pt idx="${index}"><${prefix}v>${escapeText(String(value))}</${prefix}v></${prefix}pt>`,
				)
				.join('');
		const count = `<${prefix}ptCount val="${values.list.length}"/>`;
		out +=
			xml.slice(copiedTo, reference.start) +
			`<${prefix}${kind}Ref><${prefix}f>${escapeText(place)}</${prefix}f><${prefix}${kind}Cache>${kind === 'num' ? `<${prefix}formatCode>${escapeText(values.format)}</${prefix}formatCode>` : ''}${count}${values.levels ? [values.list, ...values.levels].map(level => `<${prefix}lvl>${pointsXml(level)}</${prefix}lvl>`).join('') : pointsXml(values.list)}</${prefix}${kind}Cache></${prefix}${kind}Ref>`;
		copiedTo = reference.end;
	}
	return out + xml.slice(copiedTo);
}
