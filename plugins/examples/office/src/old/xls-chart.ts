import type { ChartChange, From, Way } from '../charts/edit';
import type { BiffRecord } from './biff';

const RECORD = {
	begin: 0x1033,
	end: 0x1034,
	series: 0x1003,
	link: 0x1051,
	text: 0x100d,
	textBox: 0x1025,
	textTarget: 0x1027,
	pointFormat: 0x1006,
	areaFormat: 0x100a,
	lineFormat: 0x1007,
	markFormat: 0x1009,
	labels: 0x100c,
	seriesGroup: 0x1045,
	axesParent: 0x1041,
	group: 0x1014,
	legend: 0x1015,
	bar: 0x1017,
	line: 0x1018,
	pie: 0x1019,
	area: 0x101a,
	scatter: 0x101b,
	radar: 0x103e,
	radarArea: 0x1040,
};
const LEGEND_SIDES = { 0: 'b', 1: 'r', 2: 't', 3: 'r', 4: 'l', 7: 'r' } as const;
/** What a link gives to its series, by its first byte; anything further is the sizes of bubbles. */
const LINKED = ['name', 'vals', 'cats'] as const;
/** What a text belongs to. */
const TITLE = { chart: 1, valueAxis: 2, categoryAxis: 3 };

interface Series extends Partial<From> {
	group: number;
	/** Colours of its area, its line and its points. */ area?: string;
	line?: string;
	mark?: string;
}
interface Group {
	way: Way;
	second: boolean;
	at: number;
}
const rgb = (bytes: Buffer) => `#${bytes.toString('hex', 0, 3).toUpperCase()}`;

/** A chart of an old file: its kinds, its series with the cells they come from, titles, legend and colours. The finer look (fonts, lines, places) is the usual one. */
export function chartOf(
	records: readonly BiffRecord[],
	placeIn: (code: Buffer) => string | undefined,
	textOf: (r: BiffRecord) => string,
): ChartChange | undefined {
	const reader = new ChartReader(placeIn, textOf);
	for (const record of records) {
		reader.read(record);
	}
	return reader.chart();
}

class ChartReader {
	private readonly allSeries: Series[] = [];
	private readonly groups: Group[] = [];
	private readonly titles = new Map<number, string>();
	private legend: ChartChange['legend'] = null;
	private labels: ChartChange['labels'] = null;
	private hasMarks = false;
	/** The series whose records are being read. */
	private current: Series | undefined;
	private depth = 0;
	private seriesDepth = 0;
	/** Whether the formats that follow are for the whole series and not for one of its points. */
	private isOwnFormat = false;
	private isSecond = false;
	private lastLink = -1;
	private lastText = '';
	constructor(
		private readonly placeIn: (code: Buffer) => string | undefined,
		private readonly textOf: (record: BiffRecord) => string,
	) {}
	read(record: BiffRecord): void {
		const { data: bytes } = record;
		const { current } = this;
		switch (record.id) {
			case RECORD.begin:
				this.depth++;
				break;
			case RECORD.end:
				this.depth--;
				if (this.depth <= this.seriesDepth) {
					this.current = undefined;
				}
				this.isOwnFormat &&= this.depth > this.seriesDepth + 1;
				break;
			case RECORD.series:
				this.current = { group: 0 };
				this.seriesDepth = this.depth;
				this.allSeries.push(this.current);
				break;
			case RECORD.link:
				this.readLink(bytes);
				break;
			case RECORD.text:
				this.lastText = this.textOf(record);
				if (current && this.lastLink === 0) {
					current.text = this.lastText;
				}
				break;
			case RECORD.textTarget: {
				const target = bytes.readUInt16LE(0);
				if (this.lastText && target <= 3) {
					this.titles.set(target, this.lastText);
				}
				this.lastText = '';
				break;
			}
			case RECORD.textBox:
				this.lastText = '';
				break;
			case RECORD.pointFormat:
				this.isOwnFormat = !!current && bytes.readUInt16LE(0) === 0xffff;
				break;
			case RECORD.areaFormat:
				if (this.isOwnFormat && current && !(bytes.readUInt16LE(10) & 1)) {
					current.area ??= rgb(bytes);
				}
				break;
			case RECORD.lineFormat:
				if (this.isOwnFormat && current && !(bytes.readUInt16LE(8) & 1)) {
					current.line ??= rgb(bytes);
				}
				break;
			case RECORD.markFormat:
				if (bytes.readUInt16LE(8)) {
					this.hasMarks = true;
				}
				if (this.isOwnFormat && current && !(bytes.readUInt16LE(10) & 1)) {
					current.mark ??= rgb(bytes);
				}
				break;
			case RECORD.labels: {
				const flags = bytes.readUInt16LE(0);
				if (current || this.groups.length) {
					this.labels = flags & 1 ? 'val' : flags & 6 ? 'pct' : flags & 16 ? 'cat' : this.labels;
				}
				break;
			}
			case RECORD.seriesGroup:
				if (current) {
					current.group = bytes.readUInt16LE(0);
				}
				break;
			case RECORD.axesParent:
				this.isSecond = bytes.readUInt16LE(0) === 1;
				break;
			case RECORD.group:
				this.groups.push({ way: { kind: 'bar' }, second: this.isSecond, at: bytes.readUInt16LE(18) });
				break;
			case RECORD.legend:
				this.legend = (LEGEND_SIDES as Record<number, ChartChange['legend']>)[bytes[16]] ?? 'r';
				break;
			default: {
				const group = this.groups[this.groups.length - 1];
				if (group) {
					group.way = wayIn(record) ?? group.way;
				}
			}
		}
	}
	/** Where the series being read takes its name, values, categories or sizes from. */
	private readLink(bytes: Buffer): void {
		this.lastLink = bytes[0];
		const length = bytes.readUInt16LE(6);
		const place = this.current && bytes[1] === 2 && length ? this.placeIn(bytes.subarray(8, 8 + length)) : undefined;
		if (this.current && place) {
			this.current[LINKED[this.lastLink] ?? 'sizes'] = place;
		}
	}
	chart(): ChartChange | undefined {
		const { groups, titles } = this;
		const drawn = this.allSeries.filter((series): series is Series & { vals: string } => !!series.vals);
		const first = groups[0];
		if (!first || !drawn.length) {
			return undefined;
		}
		if (first.way.kind === 'line' && this.hasMarks) {
			first.way.marks = true;
		}
		const groupOf = (series: Series) => groups.find((group, index) => (group.at || index) === series.group) ?? first;
		const mix = drawn.flatMap((series, index) => {
			const group = groupOf(series);
			return group === first ? [] : [{ n: index, way: group.way, second: group.second }];
		});
		const colors =
			first.way.kind === 'pie' || first.way.kind === 'doughnut'
				? []
				: drawn.flatMap((series, index) => {
						const color = colorIn(series, groupOf(series).way.kind);
						return color ? [{ n: index, color }] : [];
					});
		return {
			way: first.way,
			from: drawn.map(series => ({
				name: series.name,
				text: series.name ? undefined : series.text,
				cats: series.cats,
				vals: series.vals,
				sizes: series.sizes,
			})),
			title: titles.get(TITLE.chart) ?? null,
			xTitle: titles.get(TITLE.categoryAxis),
			yTitle: titles.get(TITLE.valueAxis),
			legend: this.legend,
			labels: this.labels,
			...(mix.length ? { mix } : {}),
			...(colors.length ? { colors } : {}),
		};
	}
}
const colorIn = (series: Series, kind: Way['kind']): string | undefined =>
	kind === 'scatter' ? series.mark : kind === 'line' || kind === 'radar' ? series.line : series.area;

/** The kind of a group; undefined for a record that does not tell it. */
function wayIn({ id, data: bytes }: BiffRecord): Way | undefined {
	const fieldAt = (at: number) => bytes.readUInt16LE(at);
	const stacking = (flags: number, percentBit: number): Pick<Way, 'stack'> =>
		flags & percentBit ? { stack: 'percent' } : flags & (percentBit >> 1) ? { stack: 'stacked' } : {};
	switch (id) {
		case RECORD.bar:
			return { kind: 'bar', flat: !!(fieldAt(4) & 1), ...stacking(fieldAt(4), 4) };
		case RECORD.line:
			return { kind: 'line', ...stacking(fieldAt(0), 2) };
		case RECORD.pie:
			return { kind: fieldAt(2) ? 'doughnut' : 'pie' };
		case RECORD.area:
			return { kind: 'area', ...stacking(fieldAt(0), 2) };
		case RECORD.scatter:
			return { kind: fieldAt(4) & 1 ? 'bubble' : 'scatter', marks: true };
		case RECORD.radar:
		case RECORD.radarArea:
			return { kind: 'radar' };
		default:
			return undefined;
	}
}
