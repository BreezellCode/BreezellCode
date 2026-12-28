import {
	attribute,
	childNamed,
	childrenNamed,
	localName,
	numberAttribute,
	parseXml,
	rawOf,
	tagOf,
	textOf,
	withAttrs,
	Xml,
} from '../core/xml';
import { escapeText } from '../core/zip';
import type { Book } from './book';
import type { Sheet } from './sheet';
import { Area, areaName, cellName, parseArea } from './formula';
import { isTrue } from './ooxml';
import { forFile } from './spelling';
import { colorOf, Look } from './styles';
import { compare, Err, general, One, toBool, toNum } from './values';

/** A point of a scale: `num`, `percent`, `percentile`, `formula`, `min`, `max`. */
export interface Point {
	readonly type: string;
	readonly val: string;
	readonly color?: string;
	/** Only above it, not from it on. */ readonly over?: boolean;
}
/** A conditional format. `text` holds words, a period, or `rank=10;percent;bottom;` and `below;`. */
export interface Rule {
	readonly areas: readonly Area[];
	readonly type: string;
	readonly op?: string;
	readonly formulas: readonly string[];
	readonly text?: string;
	readonly look?: Partial<Look>;
	readonly scale?: readonly Point[];
	readonly bar?: string;
	readonly solid?: boolean;
	/** Pictures for the steps of the scale; `bare`: without the value. */ readonly icons?: {
		readonly set: string;
		readonly back?: boolean;
		readonly bare?: boolean;
	};
	readonly stop?: boolean;
	readonly priority: number;
	/** The cell its formulas are written for. */ readonly from: { r: number; c: number };
	/** Its element in the file, as long as nobody changed it. */ readonly raw?: string;
	/** Its number in the list at the end of the sheet, where newer kinds are. */ readonly extensionId?: string;
	/** It is only there. */ readonly isInExtensionOnly?: boolean;
}
export type NewRule = Pick<Rule, 'areas' | 'type' | 'op' | 'text' | 'look' | 'scale' | 'bar' | 'solid' | 'icons' | 'stop'> & {
	readonly formulas?: readonly string[];
};
/** What may be put into cells. */
export interface Valid {
	readonly areas: readonly Area[];
	readonly from: { r: number; c: number };
	readonly type: string;
	readonly op?: string;
	readonly a?: string;
	readonly b?: string;
	readonly blank?: boolean;
	/** The list has no arrow. */ readonly bare?: boolean;
	/** What happens to other input; nothing when missing. */ readonly stop?: {
		readonly style: string;
		readonly title?: string;
		readonly text?: string;
	};
	readonly tip?: { readonly title?: string; readonly text?: string };
}

export type MarkOp =
	| { t: 'rule'; s: number; do: 'add'; rule: NewRule; lang?: string }
	| { t: 'rule'; s: number; do: 'set'; at: number; rule: NewRule; lang?: string }
	| { t: 'rule'; s: number; do: 'remove'; at: number }
	| { t: 'rule'; s: number; do: 'move'; at: number; to: number }
	| { t: 'rule'; s: number; do: 'clear'; areas?: readonly Area[] }
	| { t: 'valid'; s: number; areas: readonly Area[]; set: Omit<Valid, 'areas' | 'from'> | null; lang?: string };

export const areasOf = (text: string | undefined): Area[] => (text ?? '').split(/\s+/).flatMap(t => parseArea(t) ?? []);
export const topOf = (areas: readonly Area[]) => ({
	r: Math.min(...areas.map(area => area.r1)),
	c: Math.min(...areas.map(area => area.c1)),
});
export const inAreas = (areas: readonly Area[], r: number, c: number) =>
	areas.some(area => r >= area.r1 && r <= area.r2 && c >= area.c1 && c <= area.c2);
/** What is left of the areas without the cells of `cut`. */
export function without(areas: readonly Area[], cut: readonly Area[]): Area[] {
	let left = [...areas];
	for (const hole of cut) {
		left = left.flatMap(area => {
			if (area.r1 > hole.r2 || area.r2 < hole.r1 || area.c1 > hole.c2 || area.c2 < hole.c1) {
				return [area];
			}
			const r1 = Math.max(area.r1, hole.r1);
			const r2 = Math.min(area.r2, hole.r2);
			return [
				{ ...area, r2: hole.r1 - 1 },
				{ ...area, r1: hole.r2 + 1 },
				{ r1, r2, c1: area.c1, c2: hole.c1 - 1 },
				{ r1, r2, c1: hole.c2 + 1, c2: area.c2 },
			].filter(x => x.r1 <= x.r2 && x.c1 <= x.c2);
		});
	}
	return left;
}

// --- reading ---

const RULES_EXT = '{78C0D931-6437-407d-A8EE-F0AAD7539E65}';
const VALID_EXT = '{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}';
const ID_EXT = '{B025F937-C7B1-47D3-B67F-A62EFF666E3E}';
const inExtension = (root: Xml, name: string): Xml | undefined =>
	childrenNamed(childNamed(root, 'extLst'), 'ext')
		.map(element => childNamed(element, name))
		.find(Boolean);
export function readRules(root: Xml, book: Book): Rule[] {
	const rules: Rule[] = [];
	const farRules = new Map<string, Xml>();
	const onlyFar = new Set<string>();
	const { styles } = book;
	const readRule = (element: Xml, areas: Area[], from: { r: number; c: number }, far: boolean): void => {
		const type = attribute(element, 'type') ?? '';
		const dxfIndex = numberAttribute(element, 'dxfId');
		const scale = childNamed(element, 'colorScale') ?? childNamed(element, 'dataBar') ?? childNamed(element, 'iconSet');
		const rank = attribute(element, 'rank');
		const ruleText = `${rank ? `rank=${rank};` : ''}${isTrue(element, 'percent') ? 'percent;' : ''}${isTrue(element, 'bottom') ? 'bottom;' : ''}${isTrue(element, 'aboveAverage', true) ? '' : 'below;'}${isTrue(element, 'equalAverage') ? 'equal;' : ''}${attribute(element, 'stdDev') ? `dev=${attribute(element, 'stdDev')};` : ''}`;
		const pointValue = (c: Xml) => attribute(c, 'val') ?? textOf(childNamed(c, 'f'));
		const colors = childrenNamed(scale, 'color').map(c => colorOf(c, styles.theme));
		const ownLook = childNamed(element, 'dxf');
		const extId = far
			? attribute(element, 'id')
			: textOf(
					childrenNamed(childNamed(element, 'extLst'), 'ext')
						.map(e => childNamed(e, 'id'))
						.find(Boolean),
				) || undefined;
		const farBar = extId && !far ? childNamed(farRules.get(extId), 'dataBar') : undefined;
		if (extId && !far) {
			onlyFar.delete(extId);
		}
		rules.push({
			areas,
			from,
			type,
			op: attribute(element, 'operator'),
			text: attribute(element, 'text') ?? attribute(element, 'timePeriod') ?? (ruleText || undefined),
			formulas: childrenNamed(element, far ? 'f' : 'formula').map(textOf),
			look: ownLook ? styles.dress(ownLook) : dxfIndex === undefined ? undefined : styles.dxfs[dxfIndex],
			stop: isTrue(element, 'stopIfTrue'),
			priority: numberAttribute(element, 'priority') ?? 0,
			raw: rawOf(element),
			...(extId ? { extensionId: extId } : {}),
			...(far ? { isInExtensionOnly: far } : {}),
			...(scale
				? {
						scale: childrenNamed(scale, 'cfvo').map((point, i) => ({
							type: attribute(point, 'type') ?? '',
							val: pointValue(point),
							...(colors[i] && type === 'colorScale' ? { color: colors[i] } : {}),
							...(isTrue(point, 'gte', true) ? {} : { over: true }),
						})),
					}
				: {}),
			...(type === 'dataBar'
				? {
						bar: colors[0] ?? colorOf(childNamed(scale, 'fillColor'), styles.theme),
						...((farBar && !isTrue(farBar, 'gradient', true)) || (far && !isTrue(scale, 'gradient', true))
							? { solid: true }
							: {}),
					}
				: {}),
			...(type === 'iconSet'
				? {
						icons: {
							set: attribute(scale, 'iconSet') ?? '3TrafficLights1',
							...(isTrue(scale, 'reverse') ? { back: true } : {}),
							...(isTrue(scale, 'showValue', true) ? {} : { bare: true }),
						},
					}
				: {}),
		});
	};
	const farLists = childrenNamed(inExtension(root, 'conditionalFormattings'), 'conditionalFormatting');
	for (const formatting of farLists) {
		for (const rule of childrenNamed(formatting, 'cfRule')) {
			const id = attribute(rule, 'id');
			if (id) {
				farRules.set(id, rule);
				onlyFar.add(id);
			}
		}
	}
	for (const formatting of childrenNamed(root, 'conditionalFormatting')) {
		const areas = areasOf(attribute(formatting, 'sqref'));
		if (areas.length) {
			for (const rule of childrenNamed(formatting, 'cfRule')) {
				readRule(rule, areas, topOf(areas), false);
			}
		}
	}
	for (const formatting of farLists) {
		const areas = areasOf(textOf(childNamed(formatting, 'sqref')));
		if (areas.length) {
			for (const rule of childrenNamed(formatting, 'cfRule')) {
				if (onlyFar.has(attribute(rule, 'id') ?? '')) {
					readRule(rule, areas, topOf(areas), true);
				}
			}
		}
	}
	return rules.sort((a, b) => a.priority - b.priority);
}
export function readValid(root: Xml): Valid[] {
	const readOne = (element: Xml, far: boolean): Valid[] => {
		const areas = areasOf(far ? textOf(childNamed(element, 'sqref')) : attribute(element, 'sqref'));
		if (!areas.length) {
			return [];
		}
		const formula = (name: string) => {
			const child = childNamed(element, name);
			return child ? textOf(far ? childNamed(child, 'f') : child) : undefined;
		};
		const title = attribute(element, 'errorTitle');
		const text = attribute(element, 'error');
		const tipTitle = attribute(element, 'promptTitle');
		const tipText = attribute(element, 'prompt');
		return [
			{
				areas,
				from: topOf(areas),
				type: attribute(element, 'type') ?? 'none',
				op: attribute(element, 'operator'),
				a: formula('formula1'),
				b: formula('formula2'),
				blank: isTrue(element, 'allowBlank'),
				bare: isTrue(element, 'showDropDown'),
				...(isTrue(element, 'showErrorMessage')
					? { stop: { style: attribute(element, 'errorStyle') ?? 'stop', title, text } }
					: {}),
				...(isTrue(element, 'showInputMessage') && (tipTitle || tipText) ? { tip: { title: tipTitle, text: tipText } } : {}),
			},
		];
	};
	return [
		...childrenNamed(childNamed(root, 'dataValidations'), 'dataValidation').flatMap(d => readOne(d, false)),
		...childrenNamed(inExtension(root, 'dataValidations'), 'dataValidation').flatMap(d => readOne(d, true)),
	];
}

// --- writing ---
function ruleXml(rule: Rule, prefix: string, lookId: (l: Partial<Look>) => number): string {
	if (rule.raw) {
		const el = parseXml(rule.raw).children[0];
		let formulaIndex = 0;
		let pointIndex = 0;
		const rewritten = (element: Xml): string => {
			const name = localName(element);
			if (name === 'formula') {
				const formula = rule.formulas[formulaIndex++] ?? textOf(element);
				return `${tagOf(element)}${escapeText(forFile(formula))}</${element.name}>`;
			}
			if (name === 'cfvo') {
				const point = rule.scale?.[pointIndex++];
				return attribute(element, 'type') === 'formula' && point ? withAttrs(rawOf(element), { val: point.val }) : rawOf(element);
			}
			if (name !== 'colorScale' && name !== 'dataBar' && name !== 'iconSet') {
				return rawOf(element);
			}
			return tagOf(element) + element.children.map(rewritten).join('') + `</${element.name}>`;
		};
		return (
			withAttrs(tagOf(el).replace(/\s*\/>$/, '>'), { priority: rule.priority }) +
			el.children.map(rewritten).join('') +
			`</${el.name}>`
		);
	}
	const text = rule.text ?? '';
	const attributes: Record<string, string | number | undefined> = {
		type: rule.type,
		dxfId: rule.look ? lookId(rule.look) : undefined,
		priority: rule.priority,
		stopIfTrue: rule.stop ? 1 : undefined,
		operator:
			rule.type === 'cellIs'
				? rule.op
				: { containsText: 'containsText', notContainsText: 'notContains', beginsWith: 'beginsWith', endsWith: 'endsWith' }[
						rule.type
					],
	};
	if (rule.type === 'timePeriod') {
		attributes.timePeriod = text;
	} else if (/Text$|With$/.test(rule.type)) {
		attributes.text = text;
	} else if (rule.type === 'top10') {
		attributes.rank = /rank=(\d+)/.exec(text)?.[1] ?? 10;
		attributes.percent = text.includes('percent;') ? 1 : undefined;
		attributes.bottom = text.includes('bottom;') ? 1 : undefined;
	} else if (rule.type === 'aboveAverage' && text.includes('below;')) {
		attributes.aboveAverage = 0;
	}
	const points = (rule.scale ?? [])
		.map(point =>
			withAttrs(`<${prefix}cfvo/>`, {
				type: point.type,
				val: /^(min|max)$/.test(point.type) ? undefined : point.val,
				gte: point.over ? 0 : undefined,
			}),
		)
		.join('');
	const colorXml = (c: string) => `<${prefix}color rgb="FF${c.slice(1).toUpperCase()}"/>`;
	const inner =
		rule.type === 'colorScale'
			? `<${prefix}colorScale>${points}${rule.scale!.map(v => colorXml(v.color ?? '#FFFFFF')).join('')}</${prefix}colorScale>`
			: rule.type === 'dataBar'
				? `<${prefix}dataBar>${points}${colorXml(rule.bar ?? '#638EC6')}</${prefix}dataBar>`
				: rule.type === 'iconSet'
					? `${withAttrs(`<${prefix}iconSet>`, { iconSet: rule.icons!.set, reverse: rule.icons!.back ? 1 : undefined, showValue: rule.icons!.bare ? 0 : undefined })}${points}</${prefix}iconSet>`
					: rule.formulas.map(f => `<${prefix}formula>${escapeText(forFile(f))}</${prefix}formula>`).join('');
	const tag = withAttrs(`<${prefix}cfRule/>`, attributes);
	const id =
		rule.solid && rule.type === 'dataBar'
			? `<${prefix}extLst><${prefix}ext xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" uri="${ID_EXT}"><x14:id>${rule.extensionId}</x14:id></${prefix}ext></${prefix}extLst>`
			: '';
	return inner ? `${tag.replace(/\s*\/>$/, '>')}${inner}${id}</${prefix}cfRule>` : tag;
}
const X14_NS = 'xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"';
const XM_NS = 'xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"';
const sqref = (areas: readonly Area[]) => areas.map(areaName).join(' ');
/** The end of the sheet with one list in it made anew; `list` undefined: as it is, '': gone. */
function extended(root: Xml, prefix: string, uri: string, list: string | undefined): string {
	const extensions = childNamed(root, 'extLst');
	const current = childrenNamed(extensions, 'ext').find(element => attribute(element, 'uri')?.toLowerCase() === uri.toLowerCase());
	const rest = childrenNamed(extensions, 'ext')
		.filter(element => element !== current)
		.map(rawOf);
	const body = list === undefined ? current && rawOf(current) : list && `<${prefix}ext ${X14_NS} uri="${uri}">${list}</${prefix}ext>`;
	const all = [...(body ? [body] : []), ...rest].join('');
	return all ? `${extensions ? tagOf(extensions).replace(/\s*\/>$/, '>') : `<${prefix}extLst>`}${all}</${prefix}extLst>` : '';
}
/** The elements that hold the rules, and what says input: only for sheets where people changed them. */
export function marksXml(
	root: Xml,
	prefix: string,
	sheet: Sheet,
	lookId: (l: Partial<Look>) => number,
	/** Its last element, when places in it moved. */ moved?: string,
): Map<string, string> {
	const set = new Map<string, string>();
	const { rules, valid, changedLists: changed } = sheet.meta;
	let lastElement = moved === undefined ? root : parseXml(`<x>${moved}</x>`).children[0];
	const farLists = childrenNamed(inExtension(lastElement, 'conditionalFormattings'), 'conditionalFormatting');
	if (changed.has('rules')) {
		const groups = new Map<string, string[]>();
		for (const rule of rules) {
			if (!rule.isInExtensionOnly && rule.areas.length) {
				const places = sqref(rule.areas);
				const list = groups.get(places) ?? [];
				list.push(ruleXml(rule, prefix, lookId));
				groups.set(places, list);
			}
		}
		set.set(
			'conditionalFormatting',
			[...groups]
				.map(([k, l]) => `<${prefix}conditionalFormatting sqref="${k}">${l.join('')}</${prefix}conditionalFormatting>`)
				.join(''),
		);
		const kept = farLists.flatMap(formatting =>
			childrenNamed(formatting, 'cfRule').flatMap(element => {
				const rule = rules.find(q => q.extensionId === attribute(element, 'id'));
				return rule?.raw
					? [
							`<x14:conditionalFormatting ${XM_NS}>${rule.isInExtensionOnly ? withAttrs(tagOf(element), { priority: rule.priority }) + element.children.map(rawOf).join('') + `</${element.name}>` : rawOf(element)}<xm:sqref>${sqref(rule.areas)}</xm:sqref></x14:conditionalFormatting>`,
						]
					: [];
			}),
		);
		const added = rules.flatMap(rule =>
			!rule.raw && rule.extensionId && rule.areas.length
				? [
						`<x14:conditionalFormatting ${XM_NS}><x14:cfRule type="dataBar" id="${rule.extensionId}"><x14:dataBar minLength="0" maxLength="100" gradient="0">${rule.scale!.map(v => (/^(min|max)$/.test(v.type) ? `<x14:cfvo type="${v.type === 'min' ? 'autoMin' : 'autoMax'}"/>` : `<x14:cfvo type="${v.type}"><xm:f>${escapeText(v.val)}</xm:f></x14:cfvo>`)).join('')}<x14:negativeFillColor rgb="FFFF0000"/><x14:axisColor rgb="FF000000"/></x14:dataBar></x14:cfRule><xm:sqref>${sqref(rule.areas)}</xm:sqref></x14:conditionalFormatting>`,
					]
				: [],
		);
		const extension = extended(
			lastElement,
			prefix,
			RULES_EXT,
			[...kept, ...added].join('') && `<x14:conditionalFormattings>${[...kept, ...added].join('')}</x14:conditionalFormattings>`,
		);
		set.set('extLst', extension);
		lastElement = parseXml(`<x ${X14_NS} ${XM_NS}>${extension}</x>`).children[0];
	}
	if (changed.has('valid')) {
		const elements = valid
			.filter(v => v.areas.length)
			.map(entry => {
				const formulaXml = (n: number, text: string | undefined) =>
					text === undefined ? '' : `<${prefix}formula${n}>${escapeText(forFile(text))}</${prefix}formula${n}>`;
				return `${withAttrs(`<${prefix}dataValidation>`, { type: entry.type === 'none' ? undefined : entry.type, errorStyle: entry.stop && entry.stop.style !== 'stop' ? entry.stop.style : undefined, operator: entry.op && entry.op !== 'between' ? entry.op : undefined, allowBlank: entry.blank ? 1 : undefined, showDropDown: entry.bare ? 1 : undefined, showInputMessage: entry.tip ? 1 : undefined, showErrorMessage: entry.stop ? 1 : undefined, errorTitle: entry.stop?.title || undefined, error: entry.stop?.text || undefined, promptTitle: entry.tip?.title || undefined, prompt: entry.tip?.text || undefined, sqref: sqref(entry.areas) })}${formulaXml(1, entry.a)}${formulaXml(2, entry.b)}</${prefix}dataValidation>`;
			});
		set.set(
			'dataValidations',
			elements.length ? `<${prefix}dataValidations count="${elements.length}">${elements.join('')}</${prefix}dataValidations>` : '',
		);
		if (inExtension(lastElement, 'dataValidations')) {
			set.set('extLst', extended(lastElement, prefix, VALID_EXT, ''));
		}
	}
	return set;
}

// --- edits ---
/** The formula Office wants beside a rule that is no formula to people. */
function meant(type: string, text: string, cell: string): string[] {
	const quoted = `"${text.replace(/"/g, '""')}"`;
	const length = text.length;
	switch (type) {
		case 'containsText':
			return [`NOT(ISERROR(SEARCH(${quoted},${cell})))`];
		case 'notContainsText':
			return [`ISERROR(SEARCH(${quoted},${cell}))`];
		case 'beginsWith':
			return [`LEFT(${cell},${length})=${quoted}`];
		case 'endsWith':
			return [`RIGHT(${cell},${length})=${quoted}`];
		case 'containsBlanks':
			return [`LEN(TRIM(${cell}))=0`];
		case 'notContainsBlanks':
			return [`LEN(TRIM(${cell}))>0`];
		case 'containsErrors':
			return [`ISERROR(${cell})`];
		case 'notContainsErrors':
			return [`NOT(ISERROR(${cell}))`];
		case 'timePeriod':
			return [
				(
					{
						today: `FLOOR(${cell},1)=TODAY()`,
						yesterday: `FLOOR(${cell},1)=TODAY()-1`,
						tomorrow: `FLOOR(${cell},1)=TODAY()+1`,
						last7Days: `AND(TODAY()-FLOOR(${cell},1)<=6,FLOOR(${cell},1)<=TODAY())`,
						thisWeek: `AND(TODAY()-ROUNDDOWN(${cell},0)<=WEEKDAY(TODAY())-1,ROUNDDOWN(${cell},0)-TODAY()<=7-WEEKDAY(TODAY()))`,
						lastWeek: `AND(TODAY()-ROUNDDOWN(${cell},0)>=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN(${cell},0)<(WEEKDAY(TODAY())+7))`,
						nextWeek: `AND(ROUNDDOWN(${cell},0)-TODAY()>(7-WEEKDAY(TODAY())),ROUNDDOWN(${cell},0)-TODAY()<(15-WEEKDAY(TODAY())))`,
						thisMonth: `AND(MONTH(${cell})=MONTH(TODAY()),YEAR(${cell})=YEAR(TODAY()))`,
						lastMonth: `AND(MONTH(${cell})=MONTH(EDATE(TODAY(),0-1)),YEAR(${cell})=YEAR(EDATE(TODAY(),0-1)))`,
						nextMonth: `AND(MONTH(${cell})=MONTH(EDATE(TODAY(),0+1)),YEAR(${cell})=YEAR(EDATE(TODAY(),0+1)))`,
					} as Record<string, string>
				)[text] ?? 'FALSE',
			];
	}
	return [];
}
export function doMark(book: Book, op: MarkOp): void {
	const sheet = book.sheet(op.s);
	const ownLists = new Set(sheet.meta.changedLists).add(op.t === 'rule' ? 'rules' : 'valid');
	const asFormula = (formula: string | undefined, cell: { r: number; c: number }) => {
		const trimmed = formula?.trim();
		return trimmed ? book.kept(trimmed.replace(/^=/, ''), cell.r, cell.c) : undefined;
	};
	const asTyped = (input: string | undefined, cell: { r: number; c: number }) => {
		const trimmed = input?.trim();
		if (!trimmed || /^[="]/.test(trimmed) || parseArea(trimmed) || book.places(trimmed)) {
			return asFormula(trimmed, cell);
		}
		const { v: value } = book.read(trimmed);
		return typeof value === 'number'
			? general(value)
			: typeof value === 'boolean' ||
				  /[(&]/.test(trimmed) ||
				  book.names.some(named => named.name.toLowerCase() === trimmed.toLowerCase())
				? asFormula(trimmed, cell)
				: `"${trimmed.replace(/"/g, '""')}"`;
	};
	if (op.t === 'valid') {
		const from = topOf(op.areas);
		const rest = sheet.meta.valid.flatMap(valid => {
			const areas = without(valid.areas, op.areas);
			return areas.length ? [{ ...valid, areas }] : [];
		});
		const settings = op.set;
		const quotedList =
			settings?.type === 'list' && settings.a && !settings.a.trim().startsWith('=')
				? `"${settings.a
						.split(/\s*[,;，、\n]\s*/)
						.filter(Boolean)
						.join(',')
						.replace(/"/g, '""')}"`
				: undefined;
		book.meta(sheet, {
			changedLists: ownLists,
			valid: settings
				? [
						...rest,
						{
							...settings,
							areas: op.areas,
							from,
							a:
								quotedList ??
								(settings.type === 'custom' || settings.type === 'list' ? asFormula : asTyped)(settings.a, from),
							b: asTyped(settings.b, from),
						},
					]
				: rest,
		});
		return;
	}
	const list = [...sheet.meta.rules];
	const newRule = (draft: NewRule): Rule => {
		const from = topOf(draft.areas);
		const cell = cellName(from.r, from.c);
		const implied = meant(draft.type, draft.text ?? '', cell);
		return {
			...draft,
			from,
			priority: 0,
			formulas: implied.length
				? implied
				: (draft.formulas ?? []).map(f => (draft.type === 'cellIs' ? asTyped : asFormula)(f, from) ?? ''),
			raw: undefined,
			scale: draft.scale?.map(v => ({ ...v, val: v.type === 'formula' ? (asFormula(v.val, from) ?? '') : v.val })),
			...(draft.solid
				? {
						extensionId: `{${[8, 4, 4, 4, 12].map((n, i) => (0x5a17c3 * (book.sheets.indexOf(sheet) + 1) * (i + 3) + sheet.meta.rules.length * 7919 + Math.max(0, ...list.map(rule => rule.priority)) * 104729 + i).toString(16).toUpperCase().padStart(n, '0').slice(-n)).join('-')}}`,
					}
				: { extensionId: undefined }),
		};
	};
	if (op.do === 'add') {
		list.unshift(newRule(op.rule));
	} else if (op.do === 'clear') {
		const left = op.areas
			? list.flatMap(rule => {
					const areas = without(rule.areas, op.areas!);
					return areas.length
						? [
								areas.length === rule.areas.length && areas.every((area, i) => area === rule.areas[i])
									? rule
									: { ...rule, areas },
							]
						: [];
				})
			: [];
		list.splice(0, list.length, ...left);
	} else if (list[op.at]) {
		if (op.do === 'set') {
			list[op.at] = newRule(op.rule);
		} else if (op.do === 'remove') {
			list.splice(op.at, 1);
		} else {
			list.splice(Math.max(0, Math.min(list.length - 1, op.to)), 0, ...list.splice(op.at, 1));
		}
	}
	book.meta(sheet, {
		changedLists: ownLists,
		rules: list.map((rule, i) => (rule.priority === i + 1 ? rule : { ...rule, priority: i + 1 })),
	});
}

// --- input ---
export const validAt = (sheet: Sheet, r: number, c: number): Valid | undefined =>
	sheet.meta.valid.find(valid => inAreas(valid.areas, r, c));
/** What the drop-down list of a cell offers. */
export function choices(book: Book, sheet: Sheet, valid: Valid, r: number, c: number): string[] {
	if (valid.type !== 'list' || !valid.a) {
		return [];
	}
	const match = /^"((?:[^"]|"")*)"$/.exec(valid.a.trim());
	if (match) {
		return match[1]
			.replace(/""/g, '"')
			.split(',')
			.map(x => x.trim());
	}
	const options: string[] = [];
	const place = book.reach(sheet, valid.a, r, c, valid.from);
	if (place) {
		for (let y = place.area.r1; y <= Math.min(place.area.r2, place.sheet.meta.usedR - 1); y++) {
			for (let x = place.area.c1; x <= place.area.c2; x++) {
				const text = book.shown(place.sheet, y, x);
				if (text && options.length < 5000) {
					options.push(text);
				}
			}
		}
		return options;
	}
	const found = book.asked(sheet, valid.a, r, c, valid.from);
	if (found) {
		for (let y = 0; y < found.rows; y++) {
			for (let x = 0; x < found.cols; x++) {
				const value = found.get(y, x);
				if (value !== null && options.length < 5000) {
					options.push(String(value instanceof Err ? value.code : value));
				}
			}
		}
	}
	return options;
}
/** Whether a cell may not hold what is typed. */
export function refuses(book: Book, sheet: Sheet, r: number, c: number, text: string): Valid | undefined {
	const valid = validAt(sheet, r, c);
	if (!valid?.stop || valid.type === 'none') {
		return undefined;
	}
	const trimmed = text.trim();
	if (!trimmed) {
		return valid.blank ? undefined : valid;
	}
	if (trimmed[0] === '=') {
		return undefined;
	}
	const value: One = book.read(text).v;
	const limit = (formula: string | undefined) => (formula === undefined ? undefined : book.ask(sheet, formula, r, c, valid.from));
	if (valid.type === 'list') {
		const lower = trimmed.toLowerCase();
		const options = choices(book, sheet, valid, r, c);
		return !options.length || options.some(k => k.toLowerCase() === lower || (typeof value === 'number' && book.read(k).v === value))
			? undefined
			: valid;
	}
	if (valid.type === 'custom') {
		const outcome = book.tried(sheet, r, c, value, () => limit(valid.a));
		try {
			return outcome === undefined || (!(outcome instanceof Err) && toBool(outcome)) ? undefined : valid;
		} catch {
			return valid;
		}
	}
	const measured = valid.type === 'textLength' ? trimmed.length : value;
	if (typeof measured !== 'number' || (valid.type === 'whole' && measured % 1)) {
		return valid;
	}
	const minimum = limit(valid.a);
	const maximum = limit(valid.b);
	if (minimum === undefined || minimum instanceof Err) {
		return undefined;
	}
	const difference = compare(measured, toNum(minimum));
	let ok = true;
	switch (valid.op ?? 'between') {
		case 'between':
		case 'notBetween':
			ok = difference >= 0 && compare(measured, toNum(maximum ?? null)) <= 0;
			if (valid.op === 'notBetween') {
				ok = !ok;
			}
			break;
		case 'equal':
			ok = difference === 0;
			break;
		case 'notEqual':
			ok = difference !== 0;
			break;
		case 'greaterThan':
			ok = difference > 0;
			break;
		case 'lessThan':
			ok = difference < 0;
			break;
		case 'greaterThanOrEqual':
			ok = difference >= 0;
			break;
		case 'lessThanOrEqual':
			ok = difference <= 0;
			break;
	}
	return ok ? undefined : valid;
}
