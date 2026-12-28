import { attribute, childNamed, childrenNamed, localName, numberAttribute, textOf, Xml } from '../core/xml';
import { cssColor, css, rgbaOf, Hues, paint, px } from './theme';

/** How letters look; the size is in points. */
export interface Look {
	s?: number;
	b?: true;
	i?: true;
	u?: true;
	x?: true;
	c?: string;
	f?: string;
	r?: 'super' | 'sub';
	sp?: number;
	cap?: 'all' | 'small';
	hl?: string;
	a?: string;
}
/** A stretch of text. `k` says which one of the file it is: paragraph and place in it. */
export interface Run extends Look {
	k: string;
	t: string;
	br?: true;
	/** A field, a formula: kept as it is. */
	atom?: true;
}
export interface Para {
	lvl: number;
	al?: string;
	/** Indents in pixels: all lines, and the first one besides. */
	l: number;
	i: number;
	/** Height of a line: in lines, or in pixels. */
	lh?: number;
	lp?: number;
	/** Space before and after in pixels; below zero, in lines. */
	sb?: number;
	sa?: number;
	rtl?: true;
	bu?: { t: string; c?: string; f?: string; s: number };
	runs: Run[];
	end: Look;
}
export interface Body {
	paras: Para[];
	anchor: 'top' | 'middle' | 'bottom';
	mid?: true;
	ins: [number, number, number, number];
	wrap: boolean;
	vert?: string;
	/** The box grows with its text. */
	grow?: true;
	/** The letters shrink until they fit. */
	shrink?: true;
	scale?: number;
	cut?: number;
	cols?: number;
}
/** What a body is made of besides itself. `lists` go from the general to the particular. */
export interface TextEnv {
	hues: Hues;
	lists: (Xml | undefined)[];
	boxes: (Xml | undefined)[];
	/** The colour the shape's style gives its text; it goes over the first `under` lists, which hold for the whole file. */
	ink?: string;
	bold?: boolean;
	italic?: boolean;
	under: number;
	no: number;
	/** Where a link leads: an address, or `#` and a slide's number or `next`, `prev`, `first`, `last`, `end`. */
	link(element: Xml): string | undefined;
}

const SIGNS: Record<string, string> = {
	'§': '▪',
	Ø: '➢',
	ü: '✓',
	v: '❖',
	q: '❑',
	à: '→',
	l: '●',
	n: '■',
	u: '◆',
	w: '⬥',
	Ü: '➔',
	F: '☞',
	û: '✗',
	o: '□',
	è: '➔',
	'·': '•',
	'\uf0b7': '•',
	'\uf0a7': '▪',
	'\uf0d8': '➢',
	'\uf0fc': '✓',
	'\uf076': '❖',
	'\uf071': '❑',
	'\uf0e0': '→',
	'\uf06c': '●',
	'\uf06e': '■',
};
const roman = (number: number): string => {
	let text = '';
	for (const [value, sign] of [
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
		while (number >= value) {
			text += sign;
			number -= value;
		}
	}
	return text;
};
const chinese = (number: number): string => {
	const digits = '〇一二三四五六七八九';
	return number < 10
		? digits[number]
		: number < 20
			? `十${number % 10 ? digits[number % 10] : ''}`
			: number < 100
				? `${digits[Math.floor(number / 10)]}十${number % 10 ? digits[number % 10] : ''}`
				: [...String(number)].map(digit => digits[+digit]).join('');
};
function numerals(type: string, number: number): string {
	if (!(number >= 1 && number <= 32767)) {
		return String(number);
	}
	if (/^alpha/.test(type)) {
		return String.fromCharCode(97 + ((number - 1) % 26)).repeat(Math.floor((number - 1) / 26) + 1);
	}
	if (/^roman/.test(type)) {
		return roman(number);
	}
	if (/^ea1Ch/.test(type)) {
		return chinese(number);
	}
	if (/^circle/.test(type) && number <= 20) {
		return String.fromCodePoint(0x245f + number);
	}
	return String(number);
}
/** A number as a way of counting such as `alphaLcParenR` writes it. */
function numberText(type: string, number: number): string {
	const text = numerals(type, number);
	const cased = /Uc/.test(type) ? text.toUpperCase() : text;
	if (/ParenBoth$/.test(type)) {
		return `(${cased})`;
	}
	if (/ParenR$/.test(type)) {
		return `${cased})`;
	}
	if (/Period$/.test(type)) {
		return `${cased}${/^ea1Ch/.test(type) ? '、' : '.'}`;
	}
	return /Minus$/.test(type) ? `- ${cased} -` : cased;
}

const fontFamily = (names: (string | undefined)[]): string | undefined => {
	const quoted = [...new Set(names.filter((name): name is string => !!name))].map(name => `"${name.replace(/["\\<>]/g, '')}"`);
	return quoted.length ? quoted.join(',') : undefined;
};
/** The look of letters from its descriptions, the more particular ones last. */
function lookFrom(list: (Xml | undefined)[], env: TextEnv): Look {
	const look: Look = {};
	const fonts = env.hues.theme.fonts;
	const fontNamed = (element: Xml): string | undefined => {
		const typeface = attribute(element, 'typeface');
		return typeface?.startsWith('+') ? fonts[typeface] : typeface;
	};
	let latin: string | undefined;
	let asia: string | undefined;
	const toggle = (key: 'b' | 'i' | 'u' | 'x', value: string | undefined) => {
		if (value === undefined) {
			return;
		}
		if (/^(0|false|none|noStrike)$/.test(value)) {
			delete look[key];
		} else {
			look[key] = true;
		}
	};
	for (const [index, description] of list.entries()) {
		if (index === env.under) {
			if (env.ink) {
				look.c = env.ink;
			}
			if (env.bold) {
				look.b = true;
			}
			if (env.italic) {
				look.i = true;
			}
		}
		if (!description) {
			continue;
		}
		const size = numberAttribute(description, 'sz');
		if (size) {
			look.s = size / 100;
		}
		toggle('b', attribute(description, 'b'));
		toggle('i', attribute(description, 'i'));
		toggle('u', attribute(description, 'u'));
		toggle('x', attribute(description, 'strike'));
		const cap = attribute(description, 'cap');
		const spacing = numberAttribute(description, 'spc');
		const baseline = numberAttribute(description, 'baseline');
		if (cap) {
			if (cap === 'none') {
				delete look.cap;
			} else {
				look.cap = cap as 'all';
			}
		}
		if (spacing !== undefined) {
			look.sp = Math.round((spacing / 100 / 0.75) * 100) / 100;
		}
		if (baseline !== undefined) {
			if (baseline) {
				look.r = baseline > 0 ? 'super' : 'sub';
			} else {
				delete look.r;
			}
		}
		for (const child of description.children) {
			switch (localName(child)) {
				case 'solidFill':
				case 'gradFill':
				case 'pattFill': {
					const fill = paint(child, env.hues);
					look.c = fill?.c ?? fill?.g?.stops[0][1] ?? look.c;
					break;
				}
				case 'noFill':
					look.c = 'transparent';
					break;
				case 'latin':
					latin = fontNamed(child) ?? latin;
					break;
				case 'ea':
					asia = fontNamed(child) || asia;
					break;
				case 'highlight':
					look.hl = cssColor(child, env.hues);
					break;
				case 'hlinkClick': {
					look.a = env.link(child) ?? '';
					look.u = true;
					const linkColor = rgbaOf({ ...child, children: [] }, env.hues) ?? env.hues.theme.colors[env.hues.map.hlink ?? 'hlink'];
					if (linkColor) {
						look.c = css(linkColor);
					}
					break;
				}
			}
		}
	}
	look.f = fontFamily([latin, asia]);
	return look;
}

/** The frame of a text as its descriptions have it, the more particular ones last; still without paragraphs. */
function frameOf(boxes: TextEnv['boxes']): Body {
	const given: Record<string, string> = {};
	let fit: string | undefined;
	for (const properties of boxes) {
		if (!properties) {
			continue;
		}
		for (const name of ['lIns', 'tIns', 'rIns', 'bIns', 'anchor', 'anchorCtr', 'wrap', 'vert', 'numCol']) {
			const value = attribute(properties, name);
			if (value !== undefined) {
				given[name] = value;
			}
		}
		const fitting = properties.children.find(child => /^(norm|sp|no)Aut[of]+it$/i.test(localName(child)));
		fit = fitting ? localName(fitting) : fit;
	}
	const inset = (name: string, otherwise: number) => px(given[name] === undefined ? otherwise : Number(given[name]) || 0);
	const frame: Body = {
		paras: [],
		anchor: given.anchor === 'ctr' ? 'middle' : given.anchor === 'b' ? 'bottom' : 'top',
		ins: [inset('lIns', 91440), inset('tIns', 45720), inset('rIns', 91440), inset('bIns', 45720)],
		wrap: given.wrap !== 'none',
	};
	if (given.anchorCtr === '1' || given.anchorCtr === 'true') {
		frame.mid = true;
	}
	if (given.vert && given.vert !== 'horz') {
		frame.vert = given.vert;
	}
	if (fit === 'spAutoFit') {
		frame.grow = true;
	}
	if (fit === 'normAutofit') {
		frame.shrink = true;
	}
	// how far it is shrunk already is told by the shape itself only
	const shrinking = childNamed(boxes[boxes.length - 1], 'normAutofit');
	const scale = numberAttribute(shrinking, 'fontScale');
	const cut = numberAttribute(shrinking, 'lnSpcReduction');
	if (scale && scale < 100000) {
		frame.scale = scale / 100000;
	}
	if (cut) {
		frame.cut = cut / 100000;
	}
	if (Number(given.numCol) > 1) {
		frame.cols = Number(given.numCol);
	}
	return frame;
}

function readIndents(para: Para, description: Xml): void {
	const align = attribute(description, 'algn');
	const margin = numberAttribute(description, 'marL');
	const indent = numberAttribute(description, 'indent');
	const rtl = attribute(description, 'rtl');
	if (align) {
		para.al = ({ ctr: 'center', r: 'right', just: 'justify', dist: 'justify' } as Record<string, string>)[align] ?? 'left';
	}
	if (margin !== undefined) {
		para.l = px(margin);
	}
	if (indent !== undefined) {
		para.i = px(indent);
	}
	if (rtl !== undefined) {
		if (rtl === '1' || rtl === 'true') {
			para.rtl = true;
		} else {
			delete para.rtl;
		}
	}
}
function readSpacing(para: Para, element: Xml): void {
	const percent =
		numberAttribute(childNamed(element, 'spcPct'), 'val') ??
		(/^([\d.]+)%$/.exec(attribute(childNamed(element, 'spcPct'), 'val') ?? '')?.[1] as unknown as number) * 1000;
	const points = numberAttribute(childNamed(element, 'spcPts'), 'val');
	const space = points !== undefined ? points / 75 : percent ? -percent / 100000 : 0;
	switch (localName(element)) {
		case 'lnSpc':
			delete para.lh;
			delete para.lp;
			if (points !== undefined) {
				para.lp = points / 75;
			} else if (percent) {
				para.lh = percent / 100000;
			}
			break;
		case 'spcBef':
			para.sb = space;
			break;
		case 'spcAft':
			para.sa = space;
			break;
	}
}

/** The mark in front of a paragraph as it is described; without `sign` there is none. */
interface Bullet {
	sign?: { char?: string; type?: string; start: number };
	color?: string;
	font?: string;
	/** Its size in parts of the text's, or in points. */
	size: number;
	points?: number;
}
function readBullet(bullet: Bullet, element: Xml, hues: Hues): void {
	switch (localName(element)) {
		case 'buNone':
			bullet.sign = undefined;
			break;
		case 'buChar':
			bullet.sign = { char: attribute(element, 'char') ?? '•', start: 1 };
			break;
		case 'buBlip':
			bullet.sign = { char: '•', start: 1 };
			break;
		case 'buAutoNum':
			bullet.sign = { type: attribute(element, 'type') ?? 'arabicPeriod', start: numberAttribute(element, 'startAt') ?? 1 };
			break;
		case 'buClr':
			bullet.color = cssColor(element, hues);
			break;
		case 'buClrTx':
			bullet.color = undefined;
			break;
		case 'buFont':
			bullet.font = attribute(element, 'typeface');
			break;
		case 'buFontTx':
			bullet.font = undefined;
			break;
		case 'buSzPct':
			bullet.size = (numberAttribute(element, 'val') ?? 100000) / 100000;
			bullet.points = undefined;
			break;
		case 'buSzPts':
			bullet.points = (numberAttribute(element, 'val') ?? 0) / 100;
			break;
		case 'buSzTx':
			bullet.size = 1;
			bullet.points = undefined;
			break;
	}
}
/** How far each level of a list has counted. */
type Counters = { type: string; n: number }[];
/** The mark as it is shown; a counted one goes on from the paragraph before it on the same level. */
function markOf({ sign, color, font, size, points }: Bullet, para: Para, counters: Counters): Para['bu'] {
	let text = sign?.char ?? '';
	let family = font;
	if (sign?.type) {
		const counter = counters[para.lvl];
		const number = counter?.type === sign.type ? counter.n + 1 : sign.start;
		counters[para.lvl] = { type: sign.type, n: number };
		text = numberText(sign.type, number);
	} else {
		delete counters[para.lvl];
		if (/wingdings|symbol|webdings/i.test(font ?? '') || (text >= '\uf000' && text <= '\uf0ff')) {
			text = SIGNS[text] ?? '•';
			family = undefined;
		}
	}
	const firstRun = para.runs.find(run => !run.br)!;
	return {
		t: text,
		s: points !== undefined ? points / (firstRun.s ?? 18) : size,
		...(color ? { c: color } : {}),
		...(family && !family.startsWith('+') ? { f: family } : {}),
	};
}

function runsOf(paraElement: Xml, paraIndex: number, baseLooks: (Xml | undefined)[], env: TextEnv): Run[] {
	return paraElement.children
		.filter(child => !/^(pPr|endParaRPr)$/.test(localName(child)))
		.map((child, runIndex): Run => {
			const key = `${paraIndex}.${runIndex}`;
			const look = lookFrom([...baseLooks, childNamed(child, 'rPr')], env);
			switch (localName(child)) {
				case 'br':
					return { k: key, t: '\n', br: true, ...look };
				case 'r':
					return { k: key, t: textOf(childNamed(child, 't')), ...look };
				case 'fld': {
					const text = attribute(child, 'type') === 'slidenum' ? String(env.no) : textOf(childNamed(child, 't'));
					return { k: key, t: text, atom: true, ...look };
				}
				default:
					return { k: key, t: textOf(child).trim() || '□', atom: true, ...look };
			}
		});
}
const levelOf = (element: Xml | undefined, no: number): Xml | undefined => childNamed(element, `lvl${no + 1}pPr`);
function paraOf(paraElement: Xml, paraIndex: number, env: TextEnv): { para: Para; bullet: Bullet } {
	const properties = childNamed(paraElement, 'pPr');
	const level = Math.min(8, Math.max(0, numberAttribute(properties, 'lvl') ?? 0));
	const levels = env.lists.map(list => levelOf(list, level) ?? childNamed(list, 'defPPr'));
	const para: Para = { lvl: level, l: 0, i: 0, runs: [], end: {} };
	const bullet: Bullet = { size: 1 };
	for (const description of [...levels, properties]) {
		if (!description) {
			continue;
		}
		readIndents(para, description);
		for (const child of description.children) {
			readSpacing(para, child);
			readBullet(bullet, child, env.hues);
		}
	}
	const baseLooks = levels.map(levelProperties => childNamed(levelProperties, 'defRPr'));
	para.runs = runsOf(paraElement, paraIndex, baseLooks, env);
	para.end = lookFrom([...baseLooks, para.runs.length ? undefined : childNamed(paraElement, 'endParaRPr')], env);
	return { para, bullet };
}
/** The text of a shape or cell with all that its lists, boxes and style say about it. */
export function body(element: Xml, env: TextEnv): Body {
	const body = frameOf(env.boxes);
	const counters: Counters = [];
	childrenNamed(element, 'p').forEach((paraElement, paraIndex) => {
		const { para, bullet } = paraOf(paraElement, paraIndex, env);
		counters.length = Math.min(counters.length, para.lvl + 1);
		if (para.runs.some(run => !run.br && run.t)) {
			if (bullet.sign) {
				para.bu = markOf(bullet, para, counters);
			} else {
				delete counters[para.lvl];
			}
		}
		body.paras.push(para);
	});
	return body;
}
/** A body's text, paragraph by paragraph, tabs for its levels. */
export const plain = (body: Body): string =>
	body.paras.map(para => '\t'.repeat(para.lvl) + para.runs.map(run => run.t).join('')).join('\n');
