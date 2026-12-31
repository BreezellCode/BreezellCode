import { attribute, isSwitchedOn, childNamed, childrenNamed, numberAttribute, parseXml, descendantAt, Xml } from '../core/xml';
import { BUILTIN_FORMATS } from './format';
import { isTrue, SHEET_NS, XML_HEAD } from './ooxml';
import type { TableSet } from './table-look';
import { tinted } from './tint';
import { SIDES, StylesWriter } from './xlsx-styles';

export interface Edge {
	readonly style: string;
	readonly color?: string;
}
/** How a cell looks. Colours are `#rrggbb`; one that is left out is the page's own. */
export interface Look {
	readonly font: string;
	readonly size: number;
	readonly bold?: boolean;
	readonly italic?: boolean;
	readonly underline?: boolean;
	readonly strike?: boolean;
	readonly color?: string;
	readonly fill?: string;
	readonly left?: Edge;
	readonly right?: Edge;
	readonly top?: Edge;
	readonly bottom?: Edge;
	readonly h?: string;
	readonly v?: string;
	readonly wrap?: boolean;
	readonly indent?: number;
	readonly turn?: number;
	readonly shrink?: boolean;
	/** May be changed on a protected sheet. */ readonly open?: boolean;
	readonly fmt: string;
}
/** How some letters inside a cell look; the rest is the cell's. */
export type RunLook = Partial<Look> & { readonly raised?: 'superscript' | 'subscript' };
/** What an edit changes of a look; null takes a part away. */
export type LookPatch = { [K in keyof Look]?: Look[K] | null };

export const INDEXED: readonly string[] =
	'000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'.split(
		' ',
	);
const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];

export function themeColors(xml: string | undefined): string[] {
	if (!xml) {
		return THEME;
	}
	const scheme = descendantAt(parseXml(xml).children[0], 'themeElements', 'clrScheme');
	const readColor = (name: string, byDefault: string) => {
		const el = childNamed(scheme, name)?.children[0];
		return (attribute(el, 'lastClr') ?? attribute(el, 'val') ?? byDefault).slice(-6).toUpperCase();
	};
	return ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map((n, i) =>
		readColor(n, THEME[i]),
	);
}
export function colorOf(el: Xml | undefined, theme: string[]): string | undefined {
	if (!el || attribute(el, 'auto') === '1') {
		return undefined;
	}
	const rgb = attribute(el, 'rgb');
	const themeIndex = numberAttribute(el, 'theme');
	const colorIndex = numberAttribute(el, 'indexed');
	const hex = rgb
		? rgb.slice(-6)
		: themeIndex !== undefined
			? theme[themeIndex]
			: colorIndex !== undefined
				? INDEXED[colorIndex]
				: undefined;
	return hex && /^[0-9a-f]{6}$/i.test(hex) ? `#${tinted(hex.toUpperCase(), numberAttribute(el, 'tint') ?? 0)}` : undefined;
}

export const NO_STYLES = `${XML_HEAD}<styleSheet xmlns="${SHEET_NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
/** Raw pieces a look was made from, so a changed look keeps what this plugin does not show. */
interface Made {
	base: number;
	patch: LookPatch;
}

export class Styles {
	readonly looks: Look[] = [];
	private readonly made = new Map<number, Made>();
	private readonly byKey = new Map<string, number>();
	private readonly root: Xml;
	private readonly xfs: Xml[];
	private readonly lookCountInFile: number;
	readonly dxfs: Partial<Look>[];
	private readonly dxfCountInFile: number;
	/** Styles of tables the file brings itself. */ readonly tables = new Map<string, TableSet>();
	constructor(
		private readonly src: string = NO_STYLES,
		readonly theme: string[] = THEME,
	) {
		this.root = parseXml(src).children[0];
		const codes = new Map(
			childrenNamed(childNamed(this.root, 'numFmts'), 'numFmt').map(element => [
				numberAttribute(element, 'numFmtId'),
				attribute(element, 'formatCode') ?? 'General',
			]),
		);
		this.xfs = childrenNamed(childNamed(this.root, 'cellXfs'), 'xf');
		const fonts = childrenNamed(childNamed(this.root, 'fonts'), 'font').map(f => this.font(f));
		const fills = childrenNamed(childNamed(this.root, 'fills'), 'fill').map(f => this.fill(f, false));
		const borders = childrenNamed(childNamed(this.root, 'borders'), 'border').map(b => this.border(b));
		for (const xf of this.xfs) {
			const formatId = numberAttribute(xf, 'numFmtId') ?? 0;
			this.looks.push({
				font: 'Calibri',
				size: 11,
				...fonts[numberAttribute(xf, 'fontId') ?? 0],
				...(fills[numberAttribute(xf, 'fillId') ?? 0] ? { fill: fills[numberAttribute(xf, 'fillId') ?? 0] } : {}),
				...borders[numberAttribute(xf, 'borderId') ?? 0],
				...this.align(childNamed(xf, 'alignment')),
				...(attribute(childNamed(xf, 'protection'), 'locked') === '0' ||
				attribute(childNamed(xf, 'protection'), 'locked') === 'false'
					? { open: true }
					: {}),
				fmt: codes.get(formatId) ?? BUILTIN_FORMATS[formatId] ?? 'General',
			});
		}
		if (!this.looks.length) {
			this.looks.push({ font: 'Calibri', size: 11, fmt: 'General' });
		}
		this.lookCountInFile = this.looks.length;
		this.dxfs = childrenNamed(childNamed(this.root, 'dxfs'), 'dxf').map(d => this.dress(d));
		this.dxfCountInFile = this.dxfs.length;
		for (const table of childrenNamed(childNamed(this.root, 'tableStyles'), 'tableStyle')) {
			const set: Record<string, Partial<Look>> = {};
			for (const element of childrenNamed(table, 'tableStyleElement')) {
				const part = {
					wholeTable: 'all',
					headerRow: 'head',
					totalRow: 'foot',
					firstRowStripe: 'band',
					secondRowStripe: 'band2',
					firstColumn: 'side',
				}[attribute(element, 'type') ?? ''];
				const look = this.dxfs[numberAttribute(element, 'dxfId') ?? -1];
				if (part && look) {
					set[part] = look;
				}
			}
			this.tables.set(attribute(table, 'name') ?? '', set);
		}
	}
	/** The look of a rule or of a part of a table. */
	dress(element: Xml): Partial<Look> {
		const fill = this.fill(childNamed(element, 'fill'), true);
		const font = childNamed(element, 'font');
		const format = attribute(childNamed(element, 'numFmt'), 'formatCode');
		return {
			...(font ? this.font(font) : {}),
			...(fill ? { fill } : {}),
			...this.border(childNamed(element, 'border')),
			...(format ? { fmt: format } : {}),
		};
	}
	/** The number a rule's look has in the file; new ones are written with the rest. */
	dxf(look: Partial<Look>): number {
		let i = this.dxfs.indexOf(look);
		if (i < 0) {
			i = this.dxfs.findIndex((x, k) => k >= this.dxfCountInFile && JSON.stringify(x) === JSON.stringify(look));
		}
		if (i < 0) {
			i = this.dxfs.push(look) - 1;
		}
		return i;
	}
	private font(font: Xml): Partial<Look> {
		const color = colorOf(childNamed(font, 'color'), this.theme);
		const name = attribute(childNamed(font, 'name') ?? childNamed(font, 'rFont'), 'val');
		const size = numberAttribute(childNamed(font, 'sz'), 'val');
		return {
			...(name ? { font: name } : {}),
			...(size ? { size } : {}),
			...(isSwitchedOn(childNamed(font, 'b')) ? { bold: true } : {}),
			...(isSwitchedOn(childNamed(font, 'i')) ? { italic: true } : {}),
			...(isSwitchedOn(childNamed(font, 'u')) ? { underline: true } : {}),
			...(isSwitchedOn(childNamed(font, 'strike')) ? { strike: true } : {}),
			...(color ? { color } : {}),
		};
	}
	/** How letters inside a cell look that say it themselves; what they leave out is plain, whatever the cell is. */
	runLook(font: string): RunLook {
		let look = this.runLooks.get(font);
		if (!look) {
			const element = parseXml(`<rPr>${font}</rPr>`).children[0];
			const raised = attribute(childNamed(element, 'vertAlign'), 'val');
			look = {
				bold: false,
				italic: false,
				underline: false,
				strike: false,
				color: undefined,
				...this.font(element),
				...(raised === 'superscript' || raised === 'subscript' ? { raised } : {}),
			};
			this.runLooks.set(font, look);
		}
		return look;
	}
	private readonly runLooks = new Map<string, RunLook>();
	private fill(fill: Xml | undefined, rule: boolean): string | undefined {
		const pattern = childNamed(fill, 'patternFill');
		if (pattern) {
			const kind = attribute(pattern, 'patternType');
			return kind === 'none' || (!kind && !rule)
				? undefined
				: rule
					? (colorOf(childNamed(pattern, 'bgColor'), this.theme) ?? colorOf(childNamed(pattern, 'fgColor'), this.theme))
					: (colorOf(childNamed(pattern, 'fgColor'), this.theme) ?? (kind === 'solid' ? undefined : '#C0C0C0'));
		}
		return colorOf(childNamed(childNamed(childNamed(fill, 'gradientFill'), 'stop'), 'color'), this.theme);
	}
	private border(border: Xml | undefined): Partial<Look> {
		const edges: { [k: string]: Edge } = {};
		for (const side of SIDES) {
			const element = childNamed(border, side) ?? childNamed(border, side === 'left' ? 'start' : side === 'right' ? 'end' : side);
			const style = attribute(element, 'style');
			if (style && style !== 'none') {
				const color = colorOf(childNamed(element, 'color'), this.theme);
				edges[side] = { style, ...(color ? { color } : {}) };
			}
		}
		return edges;
	}
	private align(alignment: Xml | undefined): Partial<Look> {
		if (!alignment) {
			return {};
		}
		const horizontal = attribute(alignment, 'horizontal');
		const vertical = attribute(alignment, 'vertical');
		const indent = numberAttribute(alignment, 'indent');
		const turn = numberAttribute(alignment, 'textRotation');
		return {
			...(horizontal && horizontal !== 'general' ? { h: horizontal } : {}),
			...(vertical && vertical !== 'bottom' ? { v: vertical } : {}),
			...(isTrue(alignment, 'wrapText') ? { wrap: true } : {}),
			...(indent ? { indent } : {}),
			...(turn ? { turn } : {}),
			...(isTrue(alignment, 'shrinkToFit') ? { shrink: true } : {}),
		};
	}

	/** The number of the look that is `base` with `patch` on it, made when there is none yet. */
	with(base: number, patch: LookPatch): number {
		const baseLook = this.looks[base] ?? this.looks[0];
		const look = { ...baseLook } as Record<string, unknown>;
		let unchanged = true;
		for (const [part, value] of Object.entries(patch)) {
			if (JSON.stringify(look[part]) === JSON.stringify(value ?? undefined)) {
				continue;
			}
			unchanged = false;
			if (value === null || value === undefined || value === false) {
				delete look[part];
				if (part === 'fmt') {
					look.fmt = 'General';
				}
				if (part === 'font') {
					look.font = this.looks[0].font;
				}
				if (part === 'size') {
					look.size = this.looks[0].size;
				}
			} else {
				look[part] = value;
			}
		}
		if (unchanged) {
			return base;
		}
		const derived = this.made.get(base);
		const baseId = derived ? derived.base : base;
		const allPatches: LookPatch = { ...derived?.patch, ...patch };
		const key = `${baseId}|${JSON.stringify(Object.entries(look).sort())}`;
		let id = this.byKey.get(key);
		if (id === undefined) {
			id = this.looks.length;
			if (id > 64000) {
				return base;
			}
			this.looks.push(look as unknown as Look);
			this.made.set(id, { base: baseId, patch: allPatches });
			this.byKey.set(key, id);
		}
		return id;
	}

	private written = new Map<number, number>();
	/** The number a look has in the file, once `write` has run. */
	inFile(id: number): number {
		return this.written.get(id) ?? id;
	}
	/** styles.xml with the new looks that are in use after its own; undefined when there are none. */
	write(used: ReadonlySet<number>): string | undefined {
		this.written = new Map();
		if (![...used].some(id => id >= this.lookCountInFile) && this.dxfs.length === this.dxfCountInFile) {
			return undefined;
		}
		const writer = new StylesWriter(this.src, this.root);
		for (let id = this.lookCountInFile; id < this.looks.length; id++) {
			if (used.has(id)) {
				const { base, patch } = this.made.get(id)!;
				this.written.set(id, this.xfs.length + writer.addCellLook(this.looks[id], patch, this.xfs[base]));
			}
		}
		for (const look of this.dxfs.slice(this.dxfCountInFile)) {
			writer.addRuleLook(look);
		}
		return writer.xml();
	}
}

export const isDateFormat = (format: string): boolean =>
	format !== 'General' &&
	/[ymdhs]/i.test(format.replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]|_.|\*./gi, '')) &&
	!/0.*0|#/.test(format.replace(/ss?\.0+/g, ''));
