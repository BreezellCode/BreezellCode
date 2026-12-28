import { escapeAttr } from '../core/escape';
import { attribute, isSwitchedOn, childNamed, childrenNamed, localName, numberAttribute, parseXml, rawOf, Xml } from '../core/xml';

/** How letters look. What is undefined comes from the style or the document. */
export interface RunLook {
	bold?: boolean;
	italic?: boolean;
	under?: string;
	strike?: boolean;
	caps?: boolean;
	small?: boolean;
	color?: string;
	back?: string;
	size?: number;
	font?: string;
	asia?: string;
	raise?: 'super' | 'sub';
	hidden?: boolean;
	style?: string;
	/** Space between letters and height above the line, in points. */ space?: number;
	rise?: number;
}
export interface Line {
	color?: string;
	style: string;
	width: number;
	space?: number;
}
export interface Tab {
	at: number;
	kind: string;
	lead?: string;
}
/** How a paragraph lies. Lengths are in points. */
export interface ParaLook {
	style?: string;
	align?: string;
	left?: number;
	right?: number;
	first?: number;
	before?: number;
	after?: number;
	auto?: boolean;
	line?: number;
	exact?: number;
	/** No less than this, in points. */ least?: number;
	num?: { id: number; level: number };
	outline?: number;
	back?: string;
	rtl?: boolean;
	newPage?: boolean;
	snug?: boolean;
	top?: Line;
	bottom?: Line;
	leftLine?: Line;
	rightLine?: Line;
	between?: Line;
	/** On one page with the next paragraph; in one piece; no single lines left alone. */ stay?: boolean;
	whole?: boolean;
	widow?: boolean;
	/** Off the lines of the section's grid. */ loose?: boolean;
	tabs?: Tab[];
}
export interface Style {
	id: string;
	name: string;
	type: string;
	based?: string;
	next?: string;
	quick: boolean;
	p: ParaLook;
	r: RunLook;
	table?: TableLook;
	/** As the file has it, for a change of the style. */ xml?: string;
}
export interface TableLook {
	lines?: Record<string, Line | null>;
	pad?: Record<string, number>;
	parts?: Record<string, { back?: string; r: RunLook }>;
	back?: string;
}
export interface Level {
	format: string;
	text: string;
	start: number;
	p: ParaLook;
	r: RunLook;
	tail: string;
	/** The level it begins again after; 0: never. */ restart?: number;
	/** Every number in it is written 1, 2, 3 (as in 1.2.3 under I.). */ plain?: boolean;
}
/** What the page has to know of the document's styles and lists. */
export interface Sheet {
	p: ParaLook;
	r: RunLook;
	styles: Record<string, Style>;
	normal?: string;
	lists: Record<number, { levels: Level[]; key: string; starts?: Record<number, number> }>;
	/** The first number for lists made here: even ones are bullets, odd ones count. */ ownLists: number;
	fonts: Record<string, string>;
	/** The colours of the theme by their names. */ colors: Record<string, string>;
}

const HIGHLIGHT: Record<string, string> = {
	yellow: '#ffff00',
	green: '#00ff00',
	cyan: '#00ffff',
	magenta: '#ff00ff',
	blue: '#0000ff',
	red: '#ff0000',
	darkBlue: '#000080',
	darkCyan: '#008080',
	darkGreen: '#008000',
	darkMagenta: '#800080',
	darkRed: '#800000',
	darkYellow: '#808000',
	darkGray: '#808080',
	lightGray: '#c0c0c0',
	black: '#000000',
	white: '#ffffff',
};
export const highlightName = (color: string): string | undefined =>
	Object.keys(HIGHLIGHT).find(name => HIGHLIGHT[name] === color.toLowerCase());
const hexColor = (value: string | undefined): string | undefined =>
	value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : undefined;
const toPoints = (value: number | undefined): number | undefined => (value === undefined ? undefined : value / 20);
const shadeOf = (element: Xml | undefined): string | undefined => {
	if (!element) {
		return undefined;
	}
	const fill = hexColor(attribute(element, 'fill'));
	const pattern = attribute(element, 'val');
	return pattern === 'solid' ? (hexColor(attribute(element, 'color')) ?? '#000000') : fill;
};
export const lineOf = (element: Xml | undefined): Line | undefined => {
	if (!element) {
		return undefined;
	}
	const style = attribute(element, 'val') ?? 'nil';
	return style === 'nil' || style === 'none'
		? undefined
		: {
				style,
				width: (numberAttribute(element, 'sz') ?? 4) / 8,
				color: hexColor(attribute(element, 'color')),
				space: numberAttribute(element, 'space'),
			};
};

export function runLook(properties: Xml, fonts: Record<string, string> = {}): RunLook {
	const look: RunLook = {};
	for (const child of properties.children) {
		switch (localName(child)) {
			case 'b':
				look.bold = isSwitchedOn(child);
				break;
			case 'i':
				look.italic = isSwitchedOn(child);
				break;
			case 'strike':
			case 'dstrike':
				look.strike = look.strike || isSwitchedOn(child);
				break;
			case 'caps':
				look.caps = isSwitchedOn(child);
				break;
			case 'smallCaps':
				look.small = isSwitchedOn(child);
				break;
			case 'vanish':
				look.hidden = isSwitchedOn(child);
				break;
			case 'u':
				look.under = attribute(child, 'val') ?? 'single';
				break;
			case 'color':
				look.color = hexColor(attribute(child, 'val')) ?? 'auto';
				break;
			case 'highlight':
				look.back = HIGHLIGHT[attribute(child, 'val') ?? ''] ?? 'none';
				break;
			case 'shd':
				look.back ??= shadeOf(child);
				break;
			case 'sz': {
				const halfPoints = numberAttribute(child, 'val');
				if (halfPoints) {
					look.size = halfPoints / 2;
				}
				break;
			}
			case 'vertAlign': {
				const value = attribute(child, 'val');
				look.raise = value === 'superscript' ? 'super' : value === 'subscript' ? 'sub' : undefined;
				break;
			}
			case 'rStyle':
				look.style = attribute(child, 'val');
				break;
			case 'spacing':
				look.space = (numberAttribute(child, 'val') ?? 0) / 20;
				break;
			case 'position':
				look.rise = (numberAttribute(child, 'val') ?? 0) / 2;
				break;
			case 'rFonts': {
				const themeFont = (name: string) => {
					const themeName = attribute(child, name);
					return themeName ? fonts[themeName] : undefined;
				};
				look.font = themeFont('asciiTheme') ?? attribute(child, 'ascii') ?? attribute(child, 'hAnsi') ?? undefined;
				look.asia = themeFont('eastAsiaTheme') ?? attribute(child, 'eastAsia') ?? undefined;
				if (!look.font) {
					delete look.font;
				}
				if (!look.asia) {
					delete look.asia;
				}
				break;
			}
		}
	}
	return look;
}
export function paraLook(properties: Xml): ParaLook {
	const look: ParaLook = {};
	for (const child of properties.children) {
		switch (localName(child)) {
			case 'pStyle':
				look.style = attribute(child, 'val');
				break;
			case 'jc': {
				const value = attribute(child, 'val');
				look.align =
					value === 'both' || value === 'distribute' ? 'justify' : value === 'end' ? 'right' : value === 'start' ? 'left' : value;
				break;
			}
			case 'outlineLvl':
				look.outline = numberAttribute(child, 'val');
				break;
			case 'shd':
				look.back = shadeOf(child);
				break;
			case 'bidi':
				look.rtl = isSwitchedOn(child);
				break;
			case 'pageBreakBefore':
				look.newPage = isSwitchedOn(child);
				break;
			case 'contextualSpacing':
				look.snug = isSwitchedOn(child);
				break;
			case 'keepNext':
				look.stay = isSwitchedOn(child);
				break;
			case 'keepLines':
				look.whole = isSwitchedOn(child);
				break;
			case 'widowControl':
				look.widow = isSwitchedOn(child);
				break;
			case 'snapToGrid':
				look.loose = !isSwitchedOn(child);
				break;
			case 'tabs':
				look.tabs = childrenNamed(child, 'tab').map(tab => ({
					at: (numberAttribute(tab, 'pos') ?? 0) / 20,
					kind: (attribute(tab, 'val') ?? 'left').replace('start', 'left').replace('end', 'right'),
					lead: attribute(tab, 'leader'),
				}));
				break;
			case 'ind': {
				const left = numberAttribute(child, 'left') ?? numberAttribute(child, 'start');
				const right = numberAttribute(child, 'right') ?? numberAttribute(child, 'end');
				const hanging = numberAttribute(child, 'hanging');
				const firstLine = numberAttribute(child, 'firstLine');
				if (left !== undefined) {
					look.left = left / 20;
				}
				if (right !== undefined) {
					look.right = right / 20;
				}
				if (hanging !== undefined) {
					look.first = -hanging / 20;
				} else if (firstLine !== undefined) {
					look.first = firstLine / 20;
				}
				break;
			}
			case 'spacing': {
				const before = toPoints(numberAttribute(child, 'before'));
				const after = toPoints(numberAttribute(child, 'after'));
				const line = numberAttribute(child, 'line');
				const rule = attribute(child, 'lineRule') ?? 'auto';
				if (before !== undefined) {
					look.before = before;
				}
				if (after !== undefined) {
					look.after = after;
				}
				if (/^(1|true|on)$/.test(attribute(child, 'beforeAutospacing') ?? '')) {
					look.before = 14;
				}
				if (/^(1|true|on)$/.test(attribute(child, 'afterAutospacing') ?? '')) {
					look.after = 14;
				}
				if (line !== undefined) {
					look.line = rule === 'auto' ? line / 240 : 1;
					look.exact = rule === 'exact' ? line / 20 : 0;
					look.least = rule === 'atLeast' ? line / 20 : 0;
				}
				break;
			}
			case 'numPr': {
				const id = numberAttribute(childNamed(child, 'numId'), 'val');
				const level = numberAttribute(childNamed(child, 'ilvl'), 'val');
				if (id !== undefined || level !== undefined) {
					look.num = { id: id ?? -1, level: level ?? 0 };
				}
				break;
			}
			case 'pBdr':
				look.top = lineOf(childNamed(child, 'top'));
				look.bottom = lineOf(childNamed(child, 'bottom'));
				look.leftLine = lineOf(childNamed(child, 'left'));
				look.rightLine = lineOf(childNamed(child, 'right'));
				look.between = lineOf(childNamed(child, 'between'));
				break;
		}
	}
	return look;
}
export function tableLook(properties: Xml | undefined): TableLook {
	const look: TableLook = {};
	const borders = childNamed(properties, 'tblBorders') ?? childNamed(properties, 'tcBorders');
	const margins = childNamed(properties, 'tblCellMar') ?? childNamed(properties, 'tcMar');
	if (borders) {
		look.lines = {};
		for (const child of borders.children) {
			look.lines[localName(child).replace('start', 'left').replace('end', 'right')] = lineOf(child) ?? null;
		}
	}
	if (margins) {
		look.pad = {};
		for (const child of margins.children) {
			look.pad[localName(child).replace('start', 'left').replace('end', 'right')] = (numberAttribute(child, 'w') ?? 0) / 20;
		}
	}
	const fill = shadeOf(childNamed(properties, 'shd'));
	if (fill) {
		look.back = fill;
	}
	return look;
}

const parsedByXml = new Map<string, Xml>();
/** The properties inside `rPr` or `pPr`, as the document keeps them: a row of elements without the element around them. */
export function parsedProperties(xml: string): Xml {
	let element = parsedByXml.get(xml);
	if (!element) {
		element = parseXml(xml);
		if (parsedByXml.size > 4000) {
			parsedByXml.clear();
		}
		parsedByXml.set(xml, element);
	}
	return element;
}

const RUN_ORDER =
	'ins del moveFrom moveTo rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange'.split(
		' ',
	);
const PARAGRAPH_ORDER =
	'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange'.split(
		' ',
	);
const CELL_ORDER =
	'cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark headers cellIns cellDel cellMerge tcPrChange'.split(
		' ',
	);
const ORDER = { r: RUN_ORDER, p: PARAGRAPH_ORDER, c: CELL_ORDER };
/** Properties with some set (an element's text) or taken away (null), in the order Word asks for. */
export function patch(xml: string, changes: Record<string, string | null>, order: 'r' | 'p' | 'c'): string {
	const names = ORDER[order];
	const properties = new Map(parsedProperties(xml).children.map(child => [localName(child), rawOf(child)]));
	for (const [name, xml] of Object.entries(changes)) {
		if (xml === null) {
			properties.delete(name);
		} else {
			properties.set(name, xml);
		}
	}
	/* what Word does not name comes before the change that ends the list */ return inOrder([...properties], names, names.length - 1.5);
}
/** What is in an element, with some of it set or (null) taken away, in the order Word asks for. */
export const elementsWith = (element: Xml | undefined, changes: Record<string, string | null>, names: string[]): string =>
	inOrder(
		[
			...(element?.children ?? [])
				.filter(child => !(localName(child) in changes))
				.map((child): [string, string] => [localName(child), rawOf(child)]),
			...Object.entries(changes).filter((entry): entry is [string, string] => !!entry[1]),
		],
		names,
		names.length,
	);
function inOrder(elements: [string, string][], names: string[], placeOfOthers: number): string {
	const orderOf = (name: string) => {
		const index = names.indexOf(name);
		return index < 0 ? placeOfOthers : index;
	};
	return elements
		.sort((first, second) => orderOf(first[0]) - orderOf(second[0]))
		.map(element => element[1])
		.join('');
}
export const val = (name: string, value?: string | number): string =>
	value === undefined ? `<w:${name}/>` : `<w:${name} w:val="${escapeAttr(String(value))}"/>`;
/** An element of the properties with some attributes changed, keeping its others. */
export function attrs(xml: string, name: string, changes: Record<string, string | number | undefined>): string {
	const element = childNamed(parsedProperties(xml), name);
	let tag = element ? element.source.slice(element.start, element.open).replace(/\s*\/?>$/, '') : `<w:${name}`;
	for (const [key, value] of Object.entries(changes)) {
		tag = tag.replace(new RegExp(`\\s+w:${key}\\s*=\\s*(?:"[^"]*"|'[^']*')`), '');
		if (value !== undefined) {
			tag += ` w:${key}="${escapeAttr(String(value))}"`;
		}
	}
	return `${tag}/>`;
}

/** Looks put together from the document's styles, for the page. */
export class Looks {
	private readonly paras = new Map<string, ParaLook & { chain: Style[] }>();
	private readonly runs = new Map<string, RunLook>();
	private readonly css = new Map<string, string>();
	/** The document's styles, and those of Word's own that it does not name. */ readonly styles: Record<string, Style>;
	constructor(readonly sheet: Sheet) {
		const existing = new Set(Object.values(sheet.styles).map(style => style.name.toLowerCase()));
		this.styles = {
			...Object.fromEntries(
				BUILT_IN.filter(style => !existing.has(style.name.toLowerCase()) && !sheet.styles[style.id]).map(style => [
					style.id,
					{ ...style, based: sheet.normal, next: sheet.normal },
				]),
			),
			...sheet.styles,
		};
	}
	/** A paragraph style by the name people see, such as `Heading 1`. */
	named(name: string): Style | undefined {
		const wanted = name.trim().toLowerCase();
		return Object.values(this.styles).find(
			style => style.type === 'paragraph' && (style.name.toLowerCase() === wanted || style.id.toLowerCase() === wanted),
		);
	}
	chain(id: string | undefined): Style[] {
		const styles: Style[] = [];
		for (
			let style = id ? this.styles[id] : undefined, depth = 0;
			style && depth < 20;
			style = style.based ? this.styles[style.based] : undefined, depth++
		) {
			styles.unshift(style);
		}
		return styles;
	}
	/** A paragraph's look with its style, its list and what it says itself. */
	para(ppr: string): ParaLook & { chain: Style[] } {
		let look = this.paras.get(ppr);
		if (look) {
			return look;
		}
		const ownLook = paraLook(parsedProperties(ppr));
		const chain = this.chain(ownLook.style ?? this.sheet.normal);
		const mergeLooks = (...looks: ParaLook[]): ParaLook =>
			Object.assign(
				{},
				...looks.map(look => Object.fromEntries(Object.entries(look).filter(([, value]) => value !== undefined))),
			) as ParaLook;
		const tabs = [this.sheet.p, ...chain.map(style => style.p), ownLook].flatMap(look => look.tabs ?? []);
		let base = mergeLooks(this.sheet.p, ...chain.map(style => style.p));
		let list = ownLook.num ?? base.num;
		if (list && list.id < 0) {
			list = base.num && { id: base.num.id, level: list.level };
		}
		if (ownLook.num && base.num && ownLook.num.id === -1) {
			ownLook.num = list;
		}
		const level = list && list.id > 0 ? this.level(list.id, list.level) : undefined;
		if (level) {
			const hasOwnIndent = !ownLook.num && chain.some(style => style.p.num && style.p.left !== undefined);
			base = mergeLooks(base, hasOwnIndent ? {} : { left: level.p.left, first: level.p.first });
		}
		look = { ...mergeLooks(base, ownLook), num: list && list.id > 0 ? list : undefined, chain };
		if (tabs.length) {
			const tabByPos = new Map<number, Tab>();
			for (const tab of tabs) {
				if (tab.kind === 'clear') {
					tabByPos.delete(tab.at);
				} else {
					tabByPos.set(tab.at, tab);
				}
			}
			look.tabs = [...tabByPos.values()].sort((first, second) => first.at - second.at);
		}
		if (this.paras.size > 3000) {
			this.paras.clear();
		}
		this.paras.set(ppr, look);
		return look;
	}
	level(id: number, level: number): Level | undefined {
		const list = this.sheet.lists[id];
		if (list) {
			return list.levels[Math.min(level, list.levels.length - 1)];
		}
		if (id >= this.sheet.ownLists) {
			return ownLevel(id - this.sheet.ownLists, level);
		}
		return undefined;
	}
	/** What the letters say themselves, with their own letter style. */
	run(rpr: string): RunLook {
		let look = this.runs.get(rpr);
		if (!look) {
			const ownLook = runLook(parsedProperties(rpr), this.sheet.fonts);
			look = Object.assign({}, ...this.chain(ownLook.style).map(style => style.r), ownLook) as RunLook;
			if (this.runs.size > 3000) {
				this.runs.clear();
			}
			this.runs.set(rpr, look);
		}
		return look;
	}
	/** The whole look of letters in a paragraph, as the toolbar shows it. */
	full(ppr: string, rpr: string): RunLook {
		return Object.assign({}, this.sheet.r, ...this.para(ppr).chain.map(style => style.r), this.run(rpr)) as RunLook;
	}
	/** The numbers and signs before list paragraphs, counted from the beginning. */
	label(counters: Map<string, number[]>, item: { id: number; level: number }): { text: string; look: RunLook } | undefined {
		const list = this.sheet.lists[item.id];
		const level = this.level(item.id, item.level);
		if (!level) {
			return undefined;
		}
		const key = list?.key ?? `own${item.id}`;
		const numbers = counters.get(key) ?? [];
		if (list?.starts && !counters.has(`s${item.id}`)) {
			counters.set(`s${item.id}`, []);
			for (const [index, start] of Object.entries(list.starts)) {
				numbers[+index] = start - 1;
			}
		}
		for (let index = 0; index < item.level; index++) {
			numbers[index] ??= this.level(item.id, index)?.start ?? 1;
		}
		numbers[item.level] = (numbers[item.level] ?? level.start - 1) + 1;
		for (let index = item.level + 1; index < numbers.length; index++) {
			if (this.level(item.id, index)?.restart !== 0) {
				delete numbers[index];
			}
		}
		counters.set(key, numbers);
		if (level.format === 'none') {
			return { text: level.text.replace(/%\d/g, ''), look: level.r };
		}
		return {
			text:
				level.format === 'bullet'
					? signOf(level)
					: level.text.replace(/%(\d)/g, (_, digit) =>
							formatNumber(
								numbers[+digit - 1] ?? 1,
								level.plain ? 'decimal' : (this.level(item.id, +digit - 1)?.format ?? 'decimal'),
							),
						),
			look: level.r,
		};
	}
	runCss(look: RunLook, inkOf: (c: string, behind?: string) => string): string {
		const key = JSON.stringify(look);
		let css = this.css.get(key);
		if (css === undefined) {
			const rules: string[] = [];
			const decoration = [look.under && look.under !== 'none' ? 'underline' : '', look.strike ? 'line-through' : '']
				.filter(Boolean)
				.join(' ');
			if (look.bold !== undefined) {
				rules.push(`font-weight:${look.bold ? 700 : 400}`);
			}
			if (look.italic !== undefined) {
				rules.push(`font-style:${look.italic ? 'italic' : 'normal'}`);
			}
			if (decoration) {
				rules.push(
					`text-decoration:${decoration}${look.under && /double|dotted|dash|wav/i.test(look.under) ? ` ${/double/i.test(look.under) ? 'double' : /dot/i.test(look.under) ? 'dotted' : /wav/i.test(look.under) ? 'wavy' : 'dashed'}` : ''}`,
				);
			} else if (look.under === 'none' || look.strike === false) {
				rules.push('text-decoration:none');
			}
			if (look.back && look.back !== 'none') {
				rules.push(`background:${look.back}`);
			}
			if (look.color && look.color !== 'auto') {
				rules.push(`color:${inkOf(look.color, look.back && look.back !== 'none' ? look.back : undefined)}`);
			} else if (look.back && look.back !== 'none') {
				rules.push(`color:${inkOf('#000000', look.back)}`);
			}
			if (look.size) {
				rules.push(`font-size:${look.size * (look.raise ? 0.65 : 1)}pt`);
			} else if (look.raise) {
				rules.push('font-size:65%');
			}
			if (look.raise) {
				rules.push(`vertical-align:${look.raise}`);
			}
			if (look.space) {
				rules.push(`letter-spacing:${look.space}pt`);
			}
			if (look.rise) {
				rules.push(`vertical-align:${look.rise}pt`);
			}
			if (look.caps) {
				rules.push('text-transform:uppercase');
			}
			if (look.small) {
				rules.push('font-variant:small-caps');
			}
			if (look.hidden) {
				rules.push('opacity:.45;text-decoration:underline dotted');
			}
			if (look.font || look.asia) {
				rules.push(
					`font-family:${[look.font, look.asia]
						.filter(Boolean)
						.map(font => `'${font!.replace(/['"\\;<>]/g, '')}'`)
						.join(',')},Carlito,'Segoe UI','PingFang TC','Microsoft JhengHei','Noto Sans CJK TC',sans-serif`,
				);
			}
			css = rules.join(';');
			if (this.css.size > 3000) {
				this.css.clear();
			}
			this.css.set(key, css);
		}
		return css;
	}
	clear(): void {
		this.css.clear();
	}
}
const BULLETS = ['•', '◦', '▪'];
const COUNTS = ['decimal', 'lowerLetter', 'lowerRoman'];
/** The lists made here. */
export const ownLevel = (kind: number, level: number): Level => ({
	format: kind % 2 ? COUNTS[level % 3] : 'bullet',
	text: kind % 2 ? `%${level + 1}.` : BULLETS[level % 3],
	start: 1,
	tail: 'tab',
	p: { left: 36 * (level + 1), first: -18 },
	r: {},
});
const SIGNS: Record<string, string> = {
	'\uf0b7': '•',
	'\uf0a7': '▪',
	'\uf0d8': '➢',
	'\uf0fc': '✓',
	'\uf076': '❖',
	'\uf0a8': '□',
	'\uf06f': '□',
	'\uf0e0': '→',
	'\uf0fe': '☑',
	'\uf0e8': '➔',
	'\uf02d': '-',
};
/** What a sign of the old picture fonts looks like. */
export const picture = (char: string): string => SIGNS[char] ?? '•';
const signOf = (level: Level): string =>
	/[\uf000-\uf0ff]/.test(level.text) ? picture(level.text) : level.text === 'o' && /courier/i.test(level.r.font ?? '') ? '◦' : level.text;
const CHINESE_DIGITS = '零一二三四五六七八九';
const chineseFigure = (number: number): string =>
	number < 10
		? CHINESE_DIGITS[number]
		: number < 20
			? `十${number % 10 ? CHINESE_DIGITS[number % 10] : ''}`
			: number < 100
				? `${CHINESE_DIGITS[Math.floor(number / 10)]}十${number % 10 ? CHINESE_DIGITS[number % 10] : ''}`
				: String(number);
/** The highest number a list of Word counts to. */
const MAX_COUNT = 32767;
/** A number in one of Word's ways of counting. */
export function formatNumber(number: number, format: string): string {
	if (!(number >= 1 && number <= MAX_COUNT)) {
		return String(number);
	}
	switch (format) {
		case 'lowerLetter':
		case 'upperLetter': {
			const letters = String.fromCharCode(97 + ((number - 1) % 26)).repeat(Math.floor((number - 1) / 26) + 1);
			return format === 'upperLetter' ? letters.toUpperCase() : letters;
		}
		case 'lowerRoman':
		case 'upperRoman': {
			let roman = '';
			let rest = number;
			for (const [value, letter] of [
				[1000, 'm'],
				[900, 'cm'],
				[500, 'd'],
				[400, 'cd'],
				[100, 'c'],
				[90, 'xc'],
				[50, 'l'],
				[40, 'xl'],
				[10, 'x'],
				[9, 'ix'],
				[5, 'v'],
				[4, 'iv'],
				[1, 'i'],
			] as const) {
				while (rest >= value) {
					roman += letter;
					rest -= value;
				}
			}
			return format === 'upperRoman' ? roman.toUpperCase() : roman;
		}
		case 'decimalZero':
			return String(number).padStart(2, '0');
		case 'numberInDash':
			return `- ${number} -`;
		case 'chineseCounting':
		case 'taiwaneseCountingThousand':
		case 'taiwaneseCounting':
		case 'chineseCountingThousand':
		case 'ideographDigital':
		case 'japaneseCounting':
			return chineseFigure(number);
		case 'ideographTraditional':
			return '甲乙丙丁戊己庚辛壬癸'[(number - 1) % 10];
		case 'ideographLegalTraditional':
			return '零壹貳參肆伍陸柒捌玖'[number % 10];
		case 'decimalEnclosedCircle':
		case 'decimalEnclosedCircleChinese':
			return number <= 20 ? String.fromCharCode(0x2460 + number - 1) : String(number);
		case 'decimalFullWidth':
			return String(number).replace(/\d/g, digit => String.fromCharCode(0xff10 + +digit));
		default:
			return String(number);
	}
}
/** The styles Word has without the file saying so; added to a file that uses one of them here. */
export const BUILT_IN: Style[] = [
	...[
		[16, '#2e74b5', 12],
		[13, '#2e74b5', 2],
		[12, '#1f4d78', 2],
		[11, '#2e74b5', 2],
		[11, '#2e74b5', 2],
		[11, '#1f4d78', 2],
	].map(([size, color, before], index): Style => ({
		id: `Heading${index + 1}`,
		name: `heading ${index + 1}`,
		type: 'paragraph',
		next: 'Normal',
		based: 'Normal',
		quick: true,
		p: { outline: index, before: before as number, after: 0 },
		r: { size: size as number, color: color as string, ...(index === 3 ? { italic: true } : {}) },
	})),
	{
		id: 'Title',
		name: 'Title',
		type: 'paragraph',
		next: 'Normal',
		based: 'Normal',
		quick: true,
		p: { after: 0, snug: true },
		r: { size: 28 },
	},
	{
		id: 'Subtitle',
		name: 'Subtitle',
		type: 'paragraph',
		next: 'Normal',
		based: 'Normal',
		quick: true,
		p: { after: 8 },
		r: { size: 14, color: '#5a5a5a' },
	},
	{
		id: 'Quote',
		name: 'Quote',
		type: 'paragraph',
		next: 'Normal',
		based: 'Normal',
		quick: true,
		p: { before: 10, after: 8, left: 43.2, right: 43.2 },
		r: { italic: true, color: '#404040' },
	},
	{
		id: 'Caption',
		name: 'caption',
		type: 'paragraph',
		next: 'Normal',
		based: 'Normal',
		quick: true,
		p: { after: 10, line: 1 },
		r: { size: 9, italic: true, color: '#44546a' },
	},
	{
		id: 'TOCHeading',
		name: 'TOC Heading',
		type: 'paragraph',
		next: 'Normal',
		based: 'Normal',
		quick: true,
		p: { before: 12, after: 6 },
		r: { size: 16, color: '#2e74b5' },
	},
	...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((level): Style => ({
		id: `TOC${level}`,
		name: `toc ${level}`,
		type: 'paragraph',
		next: 'Normal',
		based: 'Normal',
		quick: false,
		p: { after: 5, left: 11 * (level - 1) },
		r: {},
	})),
	{
		id: 'Header',
		name: 'header',
		type: 'paragraph',
		based: 'Normal',
		quick: false,
		p: {
			after: 0,
			line: 1,
			tabs: [
				{ at: 225.65, kind: 'center' },
				{ at: 451.3, kind: 'right' },
			],
		},
		r: {},
	},
	{
		id: 'Footer',
		name: 'footer',
		type: 'paragraph',
		based: 'Normal',
		quick: false,
		p: {
			after: 0,
			line: 1,
			tabs: [
				{ at: 225.65, kind: 'center' },
				{ at: 451.3, kind: 'right' },
			],
		},
		r: {},
	},
	{
		id: 'FootnoteText',
		name: 'footnote text',
		type: 'paragraph',
		based: 'Normal',
		quick: false,
		p: { after: 0, line: 1 },
		r: { size: 10 },
	},
	{
		id: 'EndnoteText',
		name: 'endnote text',
		type: 'paragraph',
		based: 'Normal',
		quick: false,
		p: { after: 0, line: 1 },
		r: { size: 10 },
	},
];
const toTwips = (points: number): number => Math.round(points * 20);
/** The properties of a paragraph look, as Word writes them. */
export const pprOf = (look: ParaLook): string =>
	patch(
		'',
		{
			...(look.stay ? { keepNext: val('keepNext') } : {}),
			...(look.whole ? { keepLines: val('keepLines') } : {}),
			...(look.tabs
				? {
						tabs: `<w:tabs>${look.tabs.map(tab => `<w:tab w:val="${tab.kind}"${tab.lead ? ` w:leader="${tab.lead}"` : ''} w:pos="${toTwips(tab.at)}"/>`).join('')}</w:tabs>`,
					}
				: {}),
			...(look.before !== undefined || look.after !== undefined || look.line !== undefined
				? {
						spacing: `<w:spacing${look.before !== undefined ? ` w:before="${toTwips(look.before)}"` : ''}${look.after !== undefined ? ` w:after="${toTwips(look.after)}"` : ''}${look.line !== undefined ? ` w:line="${Math.round(look.line * 240)}" w:lineRule="auto"` : ''}/>`,
					}
				: {}),
			...(look.left || look.right || look.first
				? {
						ind: `<w:ind${look.left ? ` w:left="${toTwips(look.left)}"` : ''}${look.right ? ` w:right="${toTwips(look.right)}"` : ''}${look.first ? (look.first < 0 ? ` w:hanging="${toTwips(-look.first)}"` : ` w:firstLine="${toTwips(look.first)}"`) : ''}/>`,
					}
				: {}),
			...(look.snug ? { contextualSpacing: val('contextualSpacing') } : {}),
			...(look.outline !== undefined ? { outlineLvl: val('outlineLvl', look.outline) } : {}),
		},
		'p',
	);
/** A new style; it stands on `normal` and is followed by it. */
export const styleXml = (style: Style, normal: string): string => {
	const letters = style.r;
	const isCharacterStyle = style.type === 'character';
	const ppr = pprOf(style.p.outline !== undefined ? { ...style.p, stay: true, whole: true } : style.p);
	return `<w:style w:type="${style.type}"${/^(Heading|Title|Subtitle|Quote|Caption|TOC|Header|Footer|FootnoteText|EndnoteText)/.test(style.id) ? '' : ' w:customStyle="1"'} w:styleId="${escapeAttr(style.id)}"><w:name w:val="${escapeAttr(style.name)}"/>${isCharacterStyle ? '' : `<w:basedOn w:val="${escapeAttr(style.based && style.based !== 'Normal' ? style.based : normal)}"/>${style.next ? `<w:next w:val="${escapeAttr(style.next === 'Normal' ? normal : style.next)}"/>` : ''}`}<w:uiPriority w:val="${style.quick ? 9 : 39}"/>${style.quick ? '<w:qFormat/>' : '<w:unhideWhenUsed/>'}${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}<w:rPr>${letters.italic ? '<w:i/><w:iCs/>' : ''}${letters.color ? `<w:color w:val="${letters.color.slice(1).toUpperCase()}"/>` : ''}${letters.size ? `<w:sz w:val="${letters.size * 2}"/><w:szCs w:val="${letters.size * 2}"/>` : ''}</w:rPr></w:style>`;
};
export { childrenNamed };
