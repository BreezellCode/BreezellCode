import { BUILTIN_FORMATS } from './format';
import { colorXml } from './ooxml';
import type { Look, LookPatch } from './styles';
import { attribute, childNamed, childrenNamed, localName, numberAttribute, rawOf, tagOf, withAttrs, Xml } from '../core/xml';
import { Problem } from '../core/problem';
import { escapeAttr } from '../core/zip';

export const SIDES = ['left', 'right', 'top', 'bottom'] as const;
const FONT_ORDER = [
	'b',
	'i',
	'strike',
	'condense',
	'extend',
	'outline',
	'shadow',
	'u',
	'vertAlign',
	'sz',
	'color',
	'name',
	'family',
	'charset',
	'scheme',
];
/** The parts of a look that are its font. */
export const FONT_PARTS = ['font', 'size', 'bold', 'italic', 'underline', 'strike', 'color'] as const;
/** The elements of a font (`name`) or of letters inside a cell (`rFont`) after a patch, in the order Office has them. */
export function fontChildren(
	prefix: string,
	look: Look,
	patch: LookPatch,
	old: Xml | undefined,
	nameTag: 'name' | 'rFont' = 'name',
): string {
	const parts = new Map((old?.children ?? []).map(element => [localName(element), rawOf(element)]));
	const setPart = (name: string, xml: string | undefined) => {
		if (xml) {
			parts.set(name, xml);
		} else {
			parts.delete(name);
		}
	};
	if ('bold' in patch) {
		setPart('b', look.bold ? `<${prefix}b/>` : undefined);
	}
	if ('italic' in patch) {
		setPart('i', look.italic ? `<${prefix}i/>` : undefined);
	}
	if ('strike' in patch) {
		setPart('strike', look.strike ? `<${prefix}strike/>` : undefined);
	}
	if ('underline' in patch) {
		setPart('u', look.underline ? `<${prefix}u/>` : undefined);
	}
	if ('size' in patch) {
		setPart('sz', `<${prefix}sz val="${look.size}"/>`);
	}
	if ('color' in patch) {
		setPart('color', look.color ? colorXml(prefix, look.color) : undefined);
	}
	if ('font' in patch) {
		setPart(nameTag, `<${prefix}${nameTag} val="${escapeAttr(look.font)}"/>`);
		parts.delete('scheme');
		parts.delete('family');
		parts.delete('charset');
	}
	const place = (name: string) => FONT_ORDER.indexOf(name === 'rFont' ? 'name' : name);
	return [...parts]
		.sort((a, b) => place(a[0]) - place(b[0]))
		.map(([, xml]) => xml)
		.join('');
}
const LISTS = ['numFmts', 'fonts', 'fills', 'borders', 'cellXfs', 'dxfs'] as const;
type List = (typeof LISTS)[number];
type Attributes = Record<string, string | number>;

/** Writes looks made here into styles.xml, after those it has. */
export class StylesWriter {
	private readonly added: Record<List, string[]> = { numFmts: [], fonts: [], fills: [], borders: [], cellXfs: [], dxfs: [] };
	/** Where pieces that were added are, so equal ones are written once. */ private readonly indexes = new Map<string, number>();
	private readonly formatIds = new Map<string, number>();
	private readonly formats: readonly Xml[];
	private readonly fonts: readonly Xml[];
	private readonly borders: readonly Xml[];
	private readonly prefix: string;
	private lastFormatId: number;
	constructor(
		private readonly src: string,
		private readonly root: Xml,
	) {
		this.formats = childrenNamed(childNamed(root, 'numFmts'), 'numFmt');
		this.fonts = childrenNamed(childNamed(root, 'fonts'), 'font');
		this.borders = childrenNamed(childNamed(root, 'borders'), 'border');
		this.prefix = /^(\w+:)/.exec(root.name)?.[1] ?? '';
		this.lastFormatId = Math.max(163, ...this.formats.map(element => numberAttribute(element, 'numFmtId') ?? 0));
	}

	// --- looks of cells ---
	/** Adds the look of a cell, made by `patch` from the one of `baseXf`; gives its place among those added. */
	addCellLook(look: Look, patch: LookPatch, baseXf: Xml | undefined): number {
		const { prefix } = this;
		const attributes: Attributes = {};
		const changes = (...parts: (keyof Look)[]) => parts.some(part => part in patch);
		if (changes('fmt')) {
			attributes.numFmtId = this.formatId(look.fmt);
			attributes.applyNumberFormat = 1;
		}
		if (changes(...FONT_PARTS)) {
			attributes.fontId = this.fontId(look, patch, this.fonts[numberAttribute(baseXf, 'fontId') ?? 0]);
			attributes.applyFont = 1;
		}
		if (changes('fill')) {
			attributes.fillId = look.fill ? this.fillId(look.fill) : 0;
			attributes.applyFill = 1;
		}
		if (changes(...SIDES)) {
			attributes.borderId = this.borderId(look, patch, this.borders[numberAttribute(baseXf, 'borderId') ?? 0]);
			attributes.applyBorder = 1;
		}
		let inner = baseXf?.children.map(rawOf).join('') ?? '';
		if (changes('h', 'v', 'wrap', 'indent', 'turn', 'shrink')) {
			const others = baseXf?.children.filter(element => localName(element) !== 'alignment') ?? [];
			inner = this.alignmentXml(look, patch, childNamed(baseXf, 'alignment')) + others.map(rawOf).join('');
			attributes.applyAlignment = 1;
		}
		if (changes('open')) {
			inner = `${inner.replace(/<(?:\w+:)?protection[^>]*\/>/, '')}<${prefix}protection locked="${look.open ? 0 : 1}"/>`;
			attributes.applyProtection = 1;
		}
		const tag = withAttrs(
			baseXf ? tagOf(baseXf).replace(/\s*\/?>$/, '/>') : `<${prefix}xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`,
			attributes,
		);
		return this.added.cellXfs.push(inner ? `${tag.slice(0, -2)}>${inner}</${prefix}xf>` : tag) - 1;
	}
	private formatId(format: string): number {
		const builtin = Object.entries(BUILTIN_FORMATS).find(([, f]) => f === format)?.[0];
		if (builtin !== undefined) {
			return +builtin;
		}
		const existing = this.formats.find(element => attribute(element, 'formatCode') === format);
		let id = existing ? (numberAttribute(existing, 'numFmtId') ?? 0) : this.formatIds.get(format);
		if (id === undefined) {
			id = ++this.lastFormatId;
			this.formatIds.set(format, id);
			this.added.numFmts.push(this.formatXml(id, format));
		}
		return id;
	}
	private fontId(look: Look, patch: LookPatch, oldFont: Xml | undefined): number {
		const { prefix } = this;
		return this.indexIn('fonts', `<${prefix}font>${fontChildren(prefix, look, patch, oldFont)}</${prefix}font>`);
	}
	private fillId(color: string): number {
		const { prefix } = this;
		return this.indexIn(
			'fills',
			`<${prefix}fill><${prefix}patternFill patternType="solid">${colorXml(prefix, color, 'fgColor')}<${prefix}bgColor indexed="64"/></${prefix}patternFill></${prefix}fill>`,
		);
	}
	private borderId(look: Look, patch: LookPatch, oldBorder: Xml | undefined): number {
		const { prefix } = this;
		const tag = oldBorder ? tagOf(oldBorder).replace(/\s*\/>$/, '>') : `<${prefix}border>`;
		const sides = SIDES.map(side => {
			const edge = look[side];
			const oldSide = childNamed(oldBorder, side);
			if (!(side in patch) && oldSide) {
				return rawOf(oldSide);
			}
			return edge
				? `<${prefix}${side} style="${edge.style}">${edge.color ? colorXml(prefix, edge.color) : `<${prefix}color auto="1"/>`}</${prefix}${side}>`
				: `<${prefix}${side}/>`;
		});
		const others = oldBorder?.children.filter(element => !(SIDES as readonly string[]).includes(localName(element))) ?? [];
		return this.indexIn('borders', `${tag}${sides.join('')}${others.map(rawOf).join('')}</${prefix}border>`);
	}
	private alignmentXml(look: Look, patch: LookPatch, old: Xml | undefined): string {
		return withAttrs(old ? tagOf(old).replace(/\s*\/?>$/, '/>') : `<${this.prefix}alignment/>`, {
			...('h' in patch ? { horizontal: look.h } : {}),
			...('v' in patch ? { vertical: look.v } : {}),
			...('wrap' in patch ? { wrapText: look.wrap ? 1 : undefined } : {}),
			...('indent' in patch ? { indent: look.indent } : {}),
			...('turn' in patch ? { textRotation: look.turn } : {}),
			...('shrink' in patch ? { shrinkToFit: look.shrink ? 1 : undefined } : {}),
		});
	}

	// --- looks of rules ---
	addRuleLook(look: Partial<Look>): void {
		const { prefix } = this;
		const fontXml = [
			look.bold !== undefined ? `<${prefix}b${look.bold ? '' : ' val="0"'}/>` : '',
			look.italic !== undefined ? `<${prefix}i${look.italic ? '' : ' val="0"'}/>` : '',
			look.strike ? `<${prefix}strike/>` : '',
			look.underline ? `<${prefix}u/>` : '',
			look.color ? colorXml(prefix, look.color) : '',
		].join('');
		const sidesXml = SIDES.map(side => {
			const edge = look[side];
			return edge ? `<${prefix}${side} style="${edge.style}">${colorXml(prefix, edge.color ?? '#000000')}</${prefix}${side}>` : '';
		}).join('');
		const parts = [
			fontXml && `<${prefix}font>${fontXml}</${prefix}font>`,
			look.fmt ? this.formatXml(++this.lastFormatId, look.fmt) : '',
			look.fill
				? `<${prefix}fill><${prefix}patternFill>${colorXml(prefix, look.fill, 'bgColor')}</${prefix}patternFill></${prefix}fill>`
				: '',
			sidesXml && `<${prefix}border>${sidesXml}</${prefix}border>`,
		];
		this.added.dxfs.push(`<${prefix}dxf>${parts.join('')}</${prefix}dxf>`);
	}

	// --- pieces ---
	private formatXml(id: number, format: string): string {
		return `<${this.prefix}numFmt numFmtId="${id}" formatCode="${escapeAttr(format)}"/>`;
	}
	/** The number of a piece in its list, added when it is not among those that were. */
	private indexIn(list: List, xml: string): number {
		const key = list + xml;
		let index = this.indexes.get(key);
		if (index === undefined) {
			index = (childNamed(this.root, list)?.children.length ?? 0) + this.added[list].length;
			this.added[list].push(xml);
			this.indexes.set(key, index);
		}
		return index;
	}

	/** The part with all that was added. */
	xml(): string {
		const { src, root, prefix, added } = this;
		let newXml = '';
		let copied = 0;
		const insert = (at: number, name: List) => {
			newXml += src.slice(copied, at) + `<${prefix}${name} count="${added[name].length}">${added[name].join('')}</${prefix}${name}>`;
			copied = at;
		};
		for (const name of LISTS) {
			const list = added[name];
			const element = childNamed(root, name);
			if (!list.length) {
				continue;
			}
			if (element) {
				const tag = withAttrs(tagOf(element).replace(/\s*\/>$/, '>'), { count: element.children.length + list.length });
				newXml +=
					src.slice(copied, element.start) + tag + src.slice(element.open, element.close) + list.join('') + `</${element.name}>`;
				copied = element.end;
			} else if (name === 'numFmts') {
				insert(root.open, name);
			} else if (name === 'dxfs') {
				const next = childNamed(root, 'tableStyles') ?? childNamed(root, 'colors') ?? childNamed(root, 'extLst');
				insert(next ? next.start : root.close, name);
			} else {
				throw new Problem('cannotKeep', 'styles.xml');
			}
		}
		return newXml + src.slice(copied);
	}
}
