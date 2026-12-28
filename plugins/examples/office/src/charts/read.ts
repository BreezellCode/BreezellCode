import {
	attribute,
	isSwitchedOn,
	childNamed,
	childrenNamed,
	localName,
	numberAttribute,
	parseXml,
	descendantAt,
	textOf,
	walk,
	Xml,
} from '../core/xml';
import { css, fillIn, rgbaOf, Hues, paint, Stroke, stroke, Theme } from '../slides/theme';
import { Axis, Chart, ErrorBars, Font, Group, Kind, KIND_OF_PLOT, Labels, Look, Marker, Series, Spot, Trend, Values, Words } from './model';

const UNITS: Record<string, number> = {
	hundreds: 1e2,
	thousands: 1e3,
	tenThousands: 1e4,
	hundredThousands: 1e5,
	millions: 1e6,
	tenMillions: 1e7,
	hundredMillions: 1e8,
	billions: 1e9,
	trillions: 1e12,
};
const valueIn = (element: Xml | undefined, name: string): string | undefined => attribute(childNamed(element, name), 'val');
const numberIn = (element: Xml | undefined, name: string): number | undefined => numberAttribute(childNamed(element, name), 'val');

/** What a chart part says. `theme`: the colours by their names (`accent1`, `dk1` and so on, also `tx1` and `bg1` where the page has its own), each as `#rrggbb` or `rrggbb`. */
export function readChart(xml: string, theme: Record<string, string>): Chart {
	const colors: Theme['colors'] = {};
	for (const [name, given] of Object.entries(theme)) {
		const hex = /^#?([0-9a-f]{6})/i.exec(given)?.[1];
		if (hex) {
			colors[name] = [0, 2, 4].map(start => parseInt(hex.slice(start, start + 2), 16)).concat(1) as Theme['colors'][string];
		}
	}
	const hues: Hues = {
		theme: { colors, fonts: {}, fills: [], backs: [], lines: [] },
		map: {
			tx1: colors.tx1 ? 'tx1' : 'dk1',
			tx2: colors.tx2 ? 'tx2' : 'dk2',
			bg1: colors.bg1 ? 'bg1' : 'lt1',
			bg2: colors.bg2 ? 'bg2' : 'lt2',
		},
	};
	const root = parseXml(xml).children.find(child => localName(child) === 'chartSpace');
	const chart = childNamed(root, 'chart');
	const plot = childNamed(chart, 'plotArea');
	const font = fontOf(childNamed(root, 'txPr'), hues);
	const groups = (plot?.children ?? []).flatMap(element =>
		KIND_OF_PLOT[localName(element)] ? [readGroup(element, KIND_OF_PLOT[localName(element)], hues)] : [],
	);
	const axes = (plot?.children ?? [])
		.filter(child => /^(cat|val|date|ser)Ax$/.test(localName(child)))
		.map(element => readAxis(element, hues));
	const allSeries = groups.flatMap(group => group.series);
	const title = childNamed(chart, 'title');
	const ownTitle = title && readWords(title, hues);
	const legend = childNamed(chart, 'legend');
	const hasNoTitle = isSwitchedOn(childNamed(chart, 'autoTitleDeleted'));
	const properties = childNamed(root, 'spPr');
	const plotProperties = childNamed(plot, 'spPr');
	return {
		groups,
		axes,
		font,
		palette: paletteOf(hues),
		fill: paint(fillIn(properties), hues),
		line: outlineOf(properties, hues),
		plotFill: paint(fillIn(plotProperties), hues),
		plotLine: outlineOf(plotProperties, hues),
		plotAt: readPlace(plot),
		blanks: valueIn(chart, 'dispBlanksAs') ?? 'zero',
		round: isSwitchedOn(childNamed(root, 'roundedCorners')),
		visible: (valueIn(chart, 'plotVisOnly') ?? '1') !== '0',
		y1904: childNamed(root, 'date1904') && isSwitchedOn(childNamed(root, 'date1904')),
		// a chart of one series is called after it, unless that was taken away
		title:
			ownTitle && !ownTitle.text && allSeries.length === 1 && !hasNoTitle
				? { ...ownTitle, text: allSeries[0].name.text, f: allSeries[0].name.f }
				: ownTitle?.text
					? ownTitle
					: !title && !hasNoTitle && allSeries.length === 1 && allSeries[0].name.text
						? { text: allSeries[0].name.text, f: allSeries[0].name.f, font: {} }
						: undefined,
		legend: legend && {
			side: valueIn(legend, 'legendPos') ?? 'r',
			over: isSwitchedOn(childNamed(legend, 'overlay')),
			gone: new Set(
				childrenNamed(legend, 'legendEntry')
					.filter(entry => isSwitchedOn(childNamed(entry, 'delete')))
					.map(entry => numberIn(entry, 'idx') ?? -1),
			),
			font: fontOf(childNamed(legend, 'txPr'), hues),
			at: readPlace(legend),
			fill: paint(fillIn(childNamed(legend, 'spPr')), hues),
			line: outlineOf(childNamed(legend, 'spPr'), hues),
		},
	};
}

/** The order of colours: the six of the theme, then darker and lighter ones of them. */
function paletteOf(hues: Hues): string[] {
	const tones = [
		'',
		'<lumMod val="60000"/>',
		'<lumMod val="80000"/><lumOff val="20000"/>',
		'<lumMod val="80000"/>',
		'<lumMod val="60000"/><lumOff val="40000"/>',
		'<lumMod val="50000"/>',
	];
	return tones.flatMap(tone =>
		[1, 2, 3, 4, 5, 6].map((number, index) => {
			const found = rgbaOf(parseXml(`<x><schemeClr val="accent${number}">${tone}</schemeClr></x>`).children[0], hues);
			return found ? css(found) : ['#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47'][index];
		}),
	);
}
/** The outline: null when there is none, undefined when it does not say. */
function outlineOf(properties: Xml | undefined, hues: Hues): Stroke | null | undefined {
	const line = childNamed(properties, 'ln');
	if (!line || (!fillIn(line) && !attribute(line, 'w'))) {
		return undefined;
	}
	return fillIn(line) && !stroke([line], hues) ? null : (stroke([line], hues) ?? undefined);
}
function fontOf(element: Xml | undefined, hues: Hues): Font {
	const body = childNamed(element, 'bodyPr');
	const para = childNamed(element, 'p');
	const looks = [childNamed(childNamed(para, 'pPr'), 'defRPr'), childNamed(childNamed(para, 'r') ?? childNamed(para, 'fld'), 'rPr')];
	const rotation = numberAttribute(body, 'rot');
	const direction = attribute(body, 'vert');
	return {
		...(looks[0] ? lettersOf(looks[0], hues) : {}),
		...(looks[1] ? lettersOf(looks[1], hues) : {}),
		...(direction === 'vert270'
			? { turn: -90 }
			: direction === 'vert' || direction === 'eaVert'
				? { turn: 90 }
				: rotation !== undefined && Math.abs(rotation) <= 5400000
					? { turn: rotation / 60000 }
					: {}),
	};
}
function lettersOf(properties: Xml, hues: Hues): Font {
	const size = numberAttribute(properties, 'sz');
	const color = rgbaOf(childNamed(properties, 'solidFill'), hues);
	const bold = attribute(properties, 'b');
	const italic = attribute(properties, 'i');
	const typeface = attribute(childNamed(properties, 'latin'), 'typeface') ?? attribute(childNamed(properties, 'ea'), 'typeface');
	return {
		...(size ? { size: size / 75 } : {}),
		...(color ? { color: css(color) } : {}),
		...(bold !== undefined ? { bold: /^(1|true)$/.test(bold) } : {}),
		...(italic !== undefined ? { italic: /^(1|true)$/.test(italic) } : {}),
		...(typeface && !typeface.startsWith('+') ? { face: typeface } : {}),
	};
}
function readPlace(element: Xml | undefined): Spot | undefined {
	const layout = descendantAt(element, 'layout', 'manualLayout');
	return (
		layout && {
			x: numberIn(layout, 'x'),
			y: numberIn(layout, 'y'),
			w: numberIn(layout, 'w'),
			h: numberIn(layout, 'h'),
			inner: valueIn(layout, 'layoutTarget') === 'inner',
			...(valueIn(layout, 'xMode') !== 'edge' ? { isOffset: true } : {}),
		}
	);
}
/** Lines of text of rich words. */
const richText = (element: Xml | undefined): string =>
	childrenNamed(element, 'p')
		.map(para =>
			para.children
				.map(child => (/^(r|fld)$/.test(localName(child)) ? textOf(childNamed(child, 't')) : localName(child) === 'br' ? '\n' : ''))
				.join(''),
		)
		.join('\n');
function readWords(element: Xml, hues: Hues): Words {
	const source = childNamed(element, 'tx');
	const rich = childNamed(source, 'rich');
	const reference = childNamed(source, 'strRef');
	const formula = reference && textOf(childNamed(reference, 'f'));
	return {
		...(formula ? { f: formula } : {}),
		text: rich
			? richText(rich)
			: reference
				? readValues(reference, 'str')
						.list.map(value => value ?? '')
						.join(' ')
				: '',
		font: { ...fontOf(childNamed(element, 'txPr'), hues), ...fontOf(rich, hues) },
		over: isSwitchedOn(childNamed(element, 'overlay')),
		at: readPlace(element),
	};
}

function readValues(element: Xml, kind?: 'str'): Values {
	const reference = kind
		? element
		: (childNamed(element, 'numRef') ?? childNamed(element, 'strRef') ?? childNamed(element, 'multiLvlStrRef') ?? element);
	const cache =
		childNamed(reference, 'numCache') ??
		childNamed(reference, 'strCache') ??
		childNamed(reference, 'multiLvlStrCache') ??
		childNamed(reference, 'numLit') ??
		childNamed(reference, 'strLit');
	const isText = !!cache && /^str|Str/.test(localName(cache));
	const size = Math.min(numberIn(cache, 'ptCount') ?? 0, 200000);
	const formula = textOf(childNamed(reference, 'f'));
	const readPoints = (parent: Xml | undefined): (number | string | null)[] => {
		const list = new Array<number | string | null>(size).fill(null);
		for (const point of childrenNamed(parent, 'pt')) {
			const index = numberAttribute(point, 'idx') ?? -1;
			const value = textOf(childNamed(point, 'v'));
			if (index >= 0 && index < size) {
				list[index] = isText ? value : value.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
			}
		}
		return list;
	};
	const levels = childrenNamed(cache, 'lvl');
	return {
		...(formula ? { f: formula } : {}),
		format: textOf(childNamed(cache, 'formatCode')) || 'General',
		list: readPoints(levels[0] ?? cache),
		...(levels.length > 1 ? { levels: levels.slice(1).map(level => readPoints(level) as (string | null)[]) } : {}),
	};
}
function readLook(element: Xml | undefined, hues: Hues): Look {
	const properties = childNamed(element, 'spPr');
	const marker = childNamed(element, 'marker');
	const explosion = numberIn(element, 'explosion');
	return {
		fill: paint(fillIn(properties), hues),
		line: outlineOf(properties, hues),
		...(marker ? { marker: readMarker(marker, hues) } : {}),
		...(explosion ? { explode: explosion } : {}),
	};
}
function readMarker(element: Xml, hues: Hues): Marker | null {
	const shape = valueIn(element, 'symbol') ?? 'auto';
	const properties = childNamed(element, 'spPr');
	return shape === 'none'
		? null
		: {
				shape,
				size: ((numberIn(element, 'size') ?? 5) * 4) / 3,
				fill: paint(fillIn(properties), hues),
				line: outlineOf(properties, hues),
			};
}
function readLabels(element: Xml | undefined, hues: Hues): Labels | undefined {
	if (!element) {
		return undefined;
	}
	const isOn = (name: string) => {
		const child = childNamed(element, name);
		return !!child && isSwitchedOn(child);
	};
	const properties = childNamed(element, 'spPr');
	const numberFormat = childNamed(element, 'numFmt');
	const each: Labels['each'] = new Map();
	for (const label of childrenNamed(element, 'dLbl')) {
		const index = numberIn(label, 'idx') ?? -1;
		if (isSwitchedOn(childNamed(label, 'delete'))) {
			each.set(index, null);
			continue;
		}
		const ownLabels = readLabels(label, hues)!;
		const rich = descendantAt(label, 'tx', 'rich');
		const moved = readPlace(label);
		each.set(index, {
			...ownLabels,
			...(moved ? { moved } : {}),
			...(rich ? { text: richText(rich), font: { ...ownLabels.font, ...fontOf(rich, hues) } } : {}),
		});
	}
	if (isSwitchedOn(childNamed(element, 'delete'))) {
		return { font: {}, each };
	}
	return {
		showsValue: isOn('showVal'),
		showsPercent: isOn('showPercent'),
		showsCategory: isOn('showCatName'),
		showsSeries: isOn('showSerName'),
		showsSize: isOn('showBubbleSize'),
		at: valueIn(element, 'dLblPos'),
		separator: childNamed(element, 'separator') && textOf(childNamed(element, 'separator')),
		...(numberFormat && attribute(numberFormat, 'sourceLinked') !== '1' ? { format: attribute(numberFormat, 'formatCode') } : {}),
		font: fontOf(childNamed(element, 'txPr'), hues),
		fill: paint(fillIn(properties), hues),
		line: outlineOf(properties, hues),
		each,
	};
}
function readSeries(element: Xml, kind: Kind, hues: Hues): Series {
	const nameElement = childNamed(element, 'tx');
	const reference = childNamed(nameElement, 'strRef');
	const formula = reference && textOf(childNamed(reference, 'f'));
	const categories = childNamed(element, 'cat') ?? childNamed(element, 'xVal');
	const values = childNamed(element, 'val') ?? childNamed(element, 'yVal');
	const sizes = childNamed(element, 'bubbleSize');
	const ownLabels = readLabels(childNamed(element, 'dLbls'), hues);
	const extensions = [...childrenNamed(childNamed(element, 'extLst'), 'ext')].flatMap(extension => [...walk(extension)]);
	const cellRange = extensions.find(child => localName(child) === 'dlblRangeCache');
	if (
		ownLabels &&
		cellRange &&
		[...walk(childNamed(element, 'dLbls')!)].some(child => localName(child) === 'showDataLabelsRange' && isSwitchedOn(child))
	) {
		ownLabels.cells = readValues({ ...cellRange, children: [{ ...cellRange, name: 'strCache' }] }, 'str').list as string[];
	}
	return {
		...readLook(element, hues),
		index: numberIn(element, 'idx') ?? 0,
		order: numberIn(element, 'order') ?? 0,
		name: {
			...(formula ? { f: formula } : {}),
			text: reference
				? readValues(reference, 'str')
						.list.filter(value => value !== null)
						.join(' ')
				: textOf(childNamed(nameElement, 'v')),
		},
		...(categories ? { cats: readValues(categories) } : {}),
		...(values ? { vals: readValues(values) } : {}),
		...(sizes ? { sizes: readValues(sizes) } : {}),
		smooth: childNamed(element, 'smooth') ? isSwitchedOn(childNamed(element, 'smooth')) : false,
		points: new Map(childrenNamed(element, 'dPt').map(point => [numberIn(point, 'idx') ?? -1, readLook(point, hues)])),
		labels: ownLabels,
		trends: childrenNamed(element, 'trendline').map((trend): Trend => ({
			type: valueIn(trend, 'trendlineType') ?? 'linear',
			order: numberIn(trend, 'order') ?? 2,
			period: numberIn(trend, 'period') ?? 2,
			forward: numberIn(trend, 'forward') ?? 0,
			back: numberIn(trend, 'backward') ?? 0,
			line: outlineOf(childNamed(trend, 'spPr'), hues),
			name: textOf(childNamed(trend, 'name')) || undefined,
		})),
		errors: childrenNamed(element, 'errBars').map((bars): ErrorBars => ({
			along: (valueIn(bars, 'errDir') ?? 'y') === 'x' ? 'x' : 'y',
			direction: (valueIn(bars, 'errBarType') ?? 'both') as ErrorBars['direction'],
			type: valueIn(bars, 'errValType') ?? 'fixedVal',
			amount: numberIn(bars, 'val') ?? 0,
			hasCaps: !isSwitchedOn(childNamed(bars, 'noEndCap')),
			...(childNamed(bars, 'plus') ? { plus: readValues(childNamed(bars, 'plus')!) } : {}),
			...(childNamed(bars, 'minus') ? { minus: readValues(childNamed(bars, 'minus')!) } : {}),
			line: outlineOf(childNamed(bars, 'spPr'), hues),
		})),
	};
}
function readGroup(element: Xml, kind: Kind, hues: Hues): Group {
	const grouping = valueIn(element, 'grouping');
	const highLow = childNamed(element, 'hiLowLines');
	const upDown = childNamed(element, 'upDownBars');
	const dropLines = childNamed(element, 'dropLines');
	const varies = childNamed(element, 'varyColors');
	const seriesList = childrenNamed(element, 'ser')
		.map(child => readSeries(child, kind, hues))
		.sort((one, other) => one.order - other.order);
	const plainLine: Stroke = { c: '#808080', w: 1 };
	// lines of a kind without markers say so once for all of them
	if (kind === 'line' && !isSwitchedOn(childNamed(element, 'marker'))) {
		for (const series of seriesList) {
			series.marker ??= null;
		}
	}
	return {
		kind,
		flat: valueIn(element, 'barDir') === 'bar',
		...(grouping === 'stacked' ? { stack: 'stacked' } : grouping === 'percentStacked' ? { stack: 'percent' } : {}),
		series: seriesList,
		axes: childrenNamed(element, 'axId').map(axis => attribute(axis, 'val') ?? ''),
		gap: numberIn(element, 'gapWidth') ?? 150,
		overlap: numberIn(element, 'overlap') ?? 0,
		vary: varies ? isSwitchedOn(varies) : kind === 'pie' || kind === 'doughnut',
		hole: numberIn(element, 'holeSize') ?? 50,
		turn: numberIn(element, 'firstSliceAng') ?? 0,
		scale: numberIn(element, 'bubbleScale') ?? 100,
		style: valueIn(element, 'scatterStyle') ?? valueIn(element, 'radarStyle'),
		labels: readLabels(childNamed(element, 'dLbls'), hues),
		...(highLow ? { highLow: outlineOf(childNamed(highLow, 'spPr'), hues) ?? plainLine } : {}),
		...(dropLines ? { drop: outlineOf(childNamed(dropLines, 'spPr'), hues) ?? plainLine } : {}),
		...(upDown
			? {
					upDown: {
						up: readLook(childNamed(upDown, 'upBars'), hues),
						down: readLook(childNamed(upDown, 'downBars'), hues),
						gap: numberIn(upDown, 'gapWidth') ?? 150,
					},
				}
			: {}),
	};
}
function readAxis(element: Xml, hues: Hues): Axis {
	const scaling = childNamed(element, 'scaling');
	const numberFormat = childNamed(element, 'numFmt');
	const majorLines = childNamed(element, 'majorGridlines');
	const minorLines = childNamed(element, 'minorGridlines');
	const title = childNamed(element, 'title');
	const crossesAt = numberIn(element, 'crossesAt');
	const units = childNamed(element, 'dispUnits');
	const unitName = valueIn(units, 'builtInUnit');
	const plainLine: Stroke = { c: '#d9d9d9', w: 1 };
	const kind = localName(element);
	const ownTitle = title && readWords(title, hues);
	return {
		id: valueIn(element, 'axId') ?? '',
		kind: kind === 'valAx' ? 'val' : kind === 'dateAx' ? 'date' : 'cat',
		side: valueIn(element, 'axPos') ?? 'b',
		gone: isSwitchedOn(childNamed(element, 'delete')),
		min: numberIn(scaling, 'min'),
		max: numberIn(scaling, 'max'),
		step: numberIn(element, 'majorUnit'),
		log: numberIn(scaling, 'logBase'),
		flip: valueIn(scaling, 'orientation') === 'maxMin',
		...(ownTitle ? { title: ownTitle } : {}),
		format: attribute(numberFormat, 'formatCode') ?? 'General',
		linked: !numberFormat || /^(1|true)$/.test(attribute(numberFormat, 'sourceLinked') ?? '0'),
		...(majorLines
			? {
					grid:
						outlineOf(childNamed(majorLines, 'spPr'), hues) ??
						(childNamed(childNamed(majorLines, 'spPr'), 'ln') && outlineOf(childNamed(majorLines, 'spPr'), hues) === null
							? null
							: plainLine),
				}
			: {}),
		...(minorLines ? { fine: outlineOf(childNamed(minorLines, 'spPr'), hues) ?? { ...plainLine, c: '#ececec' } } : {}),
		line: outlineOf(childNamed(element, 'spPr'), hues),
		font: fontOf(childNamed(element, 'txPr'), hues),
		labels: valueIn(element, 'tickLblPos') ?? 'nextTo',
		tick: childNamed(element, 'majorTickMark') ? (valueIn(element, 'majorTickMark') ?? 'cross') : 'out',
		cross: valueIn(element, 'crossAx') ?? '',
		crosses: crossesAt ?? valueIn(element, 'crosses') ?? 'autoZero',
		between: valueIn(element, 'crossBetween') !== 'midCat',
		skip: numberIn(element, 'tickLblSkip'),
		...(units
			? { unit: numberIn(units, 'custUnit') ?? UNITS[unitName ?? ''], unitName: childNamed(units, 'dispUnitsLbl') && unitName }
			: {}),
		base: valueIn(element, 'baseTimeUnit'),
	};
}
