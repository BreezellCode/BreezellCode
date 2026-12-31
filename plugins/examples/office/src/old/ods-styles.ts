import { unescapeXml } from '../core/escape';
import { attribute, childrenNamed, localName, tagOf, Xml } from '../core/xml';
import type { Look } from '../engine/styles';
import { formatCode } from './ods-formats';
import { Attrs, borderXml, fillXml, Font, fontXml, Side, XlsxOut } from './xlsx-out';

/** Attributes by their full names, of one tag or of several put together. */
export type Props = Record<string, string>;
/** All attributes of a tag by their full names. */
export function attributesOf(tag: string): Props {
	const attributes: Props = {};
	for (const match of tag.matchAll(/\s([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
		const value = match[2] ?? match[3];
		attributes[match[1]] = value.includes('&') ? unescapeXml(value) : value;
	}
	return attributes;
}
/** The attributes of all parts that a style consists of: for its cells, texts, paragraphs. */
export const partProps = (style: Xml): Props =>
	style.children.reduce<Props>(
		(merged, child) => (/-properties$/.test(child.name) ? { ...merged, ...attributesOf(tagOf(child)) } : merged),
		{},
	);
const POINTS_PER_UNIT: Record<string, number> = { in: 72, cm: 72 / 2.54, mm: 7.2 / 2.54, pt: 1, px: 0.75, pc: 12 };
/** A length in points. */
export const pointsOf = (value: string | undefined): number | undefined => {
	const match = /^(-?[\d.]+)(in|cm|mm|pt|px|pc)$/.exec(value ?? '');
	return match ? +match[1] * POINTS_PER_UNIT[match[2]] : undefined;
};
const hex = (value: string | undefined): string | undefined =>
	/^#[\da-f]{6}$/i.test(value ?? '') ? value!.slice(1).toUpperCase() : undefined;

/** Kinds of lines as Excel calls them; all others are plain. */
const THIN_LINES: Record<string, string> = {
	double: 'double',
	dotted: 'dotted',
	dashed: 'dashed',
	'fine-dashed': 'dashed',
	'dash-dot': 'dashDot',
	'dash-dot-dot': 'dashDotDot',
};
const WIDE_LINES: Record<string, string> = {
	double: 'double',
	dotted: 'dotted',
	dashed: 'mediumDashed',
	'fine-dashed': 'mediumDashed',
	'dash-dot': 'mediumDashDot',
	'dash-dot-dot': 'mediumDashDotDot',
};
const HORIZONTAL: Record<string, string> = {
	start: 'left',
	left: 'left',
	end: 'right',
	right: 'right',
	center: 'center',
	justify: 'justify',
};
const VERTICAL: Record<string, string> = { top: 'top', middle: 'center' };
const MONEY_OF_COUNTRY: Record<string, string> = {
	GB: '£',
	DE: '€',
	FR: '€',
	IT: '€',
	ES: '€',
	NL: '€',
	AT: '€',
	JP: '¥',
	CN: '¥',
	KR: '₩',
	TW: 'NT$',
	RU: '₽',
	BR: 'R$',
};

function sideOf(value: string | undefined): Side | undefined {
	const match = /^(\S+)\s+(\S+)\s+(\S+)/.exec(value ?? '');
	if (!match || match[2] === 'none') {
		return undefined;
	}
	const width = pointsOf(match[1]) ?? 0.75;
	const isWide = width >= 1.4;
	/* LibreOffice has several double ones: double-thin, double-wave */
	const line = match[2].replace(/^double-.*/, 'double');
	const style = (isWide ? WIDE_LINES : THIN_LINES)[line] ?? (width >= 2.2 ? 'thick' : isWide ? 'medium' : 'thin');
	return { style, color: hex(match[3]) };
}

/** The styles of OpenDocument sheets: named, each on top of its parent. */
export class OdsStyles {
	/** By family and name, as the file has them. */
	private readonly own = new Map<string, { element: Xml; properties: Props }>();
	/** The same with everything that they take from others. */
	private readonly complete = new Map<string, Props>();
	/** The families of fonts, by the names the file has for them. */
	private readonly fonts = new Map<string, string>();
	private readonly formats = new Map<string, Xml>();
	/** What holds where no style says anything, by family. */
	private readonly defaults = new Map<string, Props>();
	/** The numbers of the looks in the new file, by style. */
	private readonly looks = new Map<string, number>();
	private readonly codes = new Map<string, string>();
	/** `roots`: the styles of the whole file, then those of the sheets. */
	constructor(
		private readonly out: XlsxOut,
		roots: readonly (Xml | undefined)[],
	) {
		for (const root of roots) {
			for (const group of root?.children ?? []) {
				for (const element of group.children) {
					const properties = attributesOf(tagOf(element));
					const name = properties['style:name'];
					const kind = localName(element);
					if (kind === 'font-face') {
						this.fonts.set(name, (properties['svg:font-family'] ?? name).replace(/^'|'$/g, ''));
					} else if (kind === 'default-style') {
						const usual = { ...properties, ...partProps(element) };
						// LibreOffice says it there and does not mean it
						delete usual['fo:wrap-option'];
						this.defaults.set(properties['style:family'], usual);
					} else if (kind === 'style') {
						this.own.set(`${properties['style:family']}/${name}`, { element, properties });
					} else if (name && element.name.startsWith('number:')) {
						this.formats.set(name, element);
					}
				}
			}
		}
	}
	/** Everything a style says, its parents' words and the usual ones below its own. */
	propertiesOf(family: string, name: string | undefined, depth = 0): Props {
		const key = `${family}/${name}`;
		const known = this.complete.get(key);
		if (known) {
			return known;
		}
		const style = name === undefined ? undefined : this.own.get(key);
		const properties = !style
			? (this.defaults.get(family) ?? {})
			: {
					...(depth < 20 ? this.propertiesOf(family, style.properties['style:parent-style-name'], depth + 1) : {}),
					...style.properties,
					...partProps(style.element),
				};
		this.complete.set(key, properties);
		return properties;
	}
	private font(properties: Props): Font {
		const position = properties['style:text-position'] ?? '';
		const line = properties['style:text-underline-style'];
		const fontName = properties['style:font-name'];
		const family = (fontName ? (this.fonts.get(fontName) ?? fontName) : (properties['fo:font-family'] ?? 'Arial'))
			.split(',')[0]
			.replace(/^\s*'|'\s*$/g, '');
		return {
			name: family,
			size: pointsOf(properties['fo:font-size']) ?? 10,
			bold: /^(bold|[6-9]00)$/.test(properties['fo:font-weight'] ?? ''),
			italic: /italic|oblique/.test(properties['fo:font-style'] ?? ''),
			strike: !!properties['style:text-line-through-style'] && properties['style:text-line-through-style'] !== 'none',
			line:
				line && line !== 'none'
					? properties['style:text-underline-type'] === 'double' || /double/.test(line)
						? 'double'
						: 'single'
					: undefined,
			raise: /^(super|[1-9]\d*%)/.test(position) ? 'superscript' : /^(sub|-)/.test(position) ? 'subscript' : undefined,
			color: hex(properties['fo:color']),
		};
	}
	/** The look of a piece of a text; undefined when it has none of its own. */
	runFont(name: string | undefined, cell: string | undefined): Font | undefined {
		return name !== undefined && this.own.has(`text/${name}`)
			? this.font({ ...this.propertiesOf('table-cell', cell), ...this.propertiesOf('text', name) })
			: undefined;
	}
	private align(properties: Props): Attrs {
		const angle = +(properties['style:rotation-angle'] ?? 0) % 360;
		const isAlignedByStyle = properties['style:text-align-source'] !== 'value-type';
		return {
			horizontal:
				properties['style:repeat-content'] === 'true'
					? 'fill'
					: isAlignedByStyle
						? HORIZONTAL[properties['fo:text-align'] ?? '']
						: undefined,
			vertical: VERTICAL[properties['style:vertical-align'] ?? ''],
			wrapText: properties['fo:wrap-option'] === 'wrap' ? 1 : undefined,
			textRotation:
				properties['style:direction'] === 'ttb'
					? 255
					: !angle
						? undefined
						: Math.round(angle <= 90 ? angle : angle >= 270 ? 90 + 360 - angle : 0) || undefined,
			indent: (isAlignedByStyle && Math.round((pointsOf(properties['fo:margin-left']) ?? 0) / 10)) || undefined,
			shrinkToFit: properties['style:shrink-to-fit'] === 'true' ? 1 : undefined,
		};
	}
	/** The number of a cell style's look in the new file. */
	lookId(name: string | undefined): number {
		const known = this.looks.get(name ?? '');
		if (known !== undefined) {
			return known;
		}
		const properties = this.propertiesOf('table-cell', name);
		const borderOf = (edge: string) => sideOf(properties[`fo:border-${edge}`] ?? properties['fo:border']);
		const rising = sideOf(properties['style:diagonal-bl-tr']);
		const falling = sideOf(properties['style:diagonal-tl-br']);
		const background = hex(properties['fo:background-color']);
		const protection = properties['style:cell-protect'] ?? 'protected';
		const id = this.out.lookId({
			font: fontXml(this.font(properties)),
			fill: background && fillXml('solid', background),
			border: borderXml({
				left: borderOf('left'),
				right: borderOf('right'),
				top: borderOf('top'),
				bottom: borderOf('bottom'),
				diagonal: rising ?? falling,
				up: !!rising,
				down: !!falling,
			}),
			format: this.formatNamed(properties['style:data-style-name']),
			align: this.align(properties),
			open: !/protected/.test(protection),
			veiled: /hidden/.test(protection),
		});
		this.looks.set(name ?? '', id);
		return id;
	}
	/** What a rule's style changes. */
	ruleLook(name: string): Partial<Look> {
		let properties: Props = {};
		for (let parentName: string | undefined = name, i = 0; parentName && parentName !== 'Default' && i < 20; i++) {
			const style = this.own.get(`table-cell/${parentName}`);
			if (!style) {
				break;
			}
			properties = { ...style.properties, ...partProps(style.element), ...properties };
			parentName = style.properties['style:parent-style-name'];
		}
		const font = this.font(properties);
		const changes: { -readonly [K in keyof Look]?: Look[K] } = {};
		const background = hex(properties['fo:background-color']);
		if (properties['fo:font-weight']) {
			changes.bold = !!font.bold;
		}
		if (properties['fo:font-style']) {
			changes.italic = !!font.italic;
		}
		if (font.line) {
			changes.underline = true;
		}
		if (font.strike) {
			changes.strike = true;
		}
		if (font.color) {
			changes.color = `#${font.color}`;
		}
		if (background) {
			changes.fill = `#${background}`;
		}
		for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
			const border = sideOf(properties[`fo:border-${edge}`] ?? properties['fo:border']);
			if (border) {
				changes[edge] = { style: border.style, color: `#${border.color ?? '000000'}` };
			}
		}
		return changes;
	}

	// --- number formats ---
	/** The money of the file's country, which a format may leave unsaid. */
	private get money(): string {
		return MONEY_OF_COUNTRY[this.defaults.get('table-cell')?.['fo:country'] ?? ''] ?? '$';
	}
	private formatNamed(name: string | undefined): string {
		if (name === undefined) {
			return 'General';
		}
		const known = this.codes.get(name);
		if (known !== undefined) {
			return known;
		}
		// a format whose conditions lead back to itself ends here
		this.codes.set(name, 'General');
		const element = this.formats.get(name);
		const code = element ? this.codeWithConditions(element) : 'General';
		this.codes.set(name, code);
		return code;
	}
	private codeWithConditions(element: Xml): string {
		const ownCode = formatCode(element, this.money);
		const maps = childrenNamed(element, 'map').map(map => ({
			on: (attribute(map, 'condition') ?? '').replace(/^value\(\)\s*/, '').replace('!=', '<>'),
			code: this.formatNamed(attribute(map, 'apply-style-name')),
		}));
		const isText = localName(element) === 'text-style';
		if (!maps.length) {
			return ownCode;
		}
		if (maps.length === 1 && maps[0].on.startsWith('<=1.79')) {
			return `${maps[0].code};${ownCode}`;
		}
		const [first, second] = maps;
		const conditionsAre = (...conditions: string[]) => conditions.every((condition, index) => maps[index]?.on === condition);
		if (isText && conditionsAre('>0', '<0', '=0')) {
			return [...maps.map(map => map.code), ownCode].join(';');
		}
		if ((maps.length === 1 && conditionsAre('>=0')) || (maps.length === 2 && conditionsAre('>0', '<0'))) {
			return [...maps.map(map => map.code), ownCode].join(';');
		}
		return maps.length > 2 ? ownCode : `[${first.on}]${first.code};${second ? `[${second.on}]${second.code};` : ''}${ownCode}`;
	}
}
