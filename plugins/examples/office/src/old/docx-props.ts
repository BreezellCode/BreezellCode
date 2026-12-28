import { escapeAttr } from '../core/escape';
import { patch } from '../word/looks';

/** What the readers of the older document formats share: a Word document put together piece by piece. */
export type XmlAttributes = Record<string, string | number | undefined>;
/** Properties by the name of their element (`jc`) or of one inside another (`pBdr/top`): the attributes, or the whole element. */
export type Props = Record<string, XmlAttributes | string>;
const TABLE_ORDER =
	'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook'.split(
		' ',
	);
const SECTION_ORDER =
	'footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid'.split(
		' ',
	);
const INNER_ORDER = 'pos numFmt numStart numRestart ilvl numId top left bottom right between bar insideH insideV tl2br tr2bl'.split(' ');
const elementXml = (name: string, attributes: XmlAttributes | string): string => {
	if (typeof attributes === 'string') {
		return attributes;
	}
	let xml = `<w:${name}`;
	for (const name in attributes) {
		if (attributes[name] !== undefined) {
			xml += ` w:${name}="${escapeAttr(String(attributes[name]))}"`;
		}
	}
	return `${xml}/>`;
};
/** The elements in the order Word asks for: of a run, a paragraph, a cell, a table, a section or (in no order) a row. */
export function propsXml(properties: Props, owner: 'r' | 'p' | 'c' | 't' | 's' | 'row'): string {
	const elements: Record<string, string> = {};
	const innerByParent = new Map<string, [string, XmlAttributes | string][]>();
	let hasAny = false;
	for (const key in properties) {
		const slash = key.indexOf('/');
		hasAny = true;
		if (slash < 0) {
			elements[key] = elementXml(key, properties[key]);
		} else {
			const parent = key.slice(0, slash);
			const members = innerByParent.get(parent) ?? [];
			members.push([key.slice(slash + 1), properties[key]]);
			innerByParent.set(parent, members);
		}
	}
	if (!hasAny) {
		return '';
	}
	for (const [parent, members] of innerByParent) {
		const isTabs = parent === 'tabs';
		elements[parent] = `<w:${parent}>${members
			.sort((first, second) => (isTabs ? +first[0] - +second[0] : INNER_ORDER.indexOf(first[0]) - INNER_ORDER.indexOf(second[0])))
			.map(([name, attributes]) => elementXml(isTabs ? 'tab' : name, attributes))
			.join('')}</w:${parent}>`;
	}
	return owner === 'row'
		? Object.values(elements).join('')
		: owner === 't' || owner === 's'
			? (owner === 't' ? TABLE_ORDER : SECTION_ORDER).map(name => elements[name] ?? '').join('')
			: patch('', elements, owner);
}
const OFF_VALUES: Props = {
	sz: { val: 20 },
	szCs: { val: 20 },
	u: { val: 'none' },
	color: { val: 'auto' },
	highlight: { val: 'none' },
	shd: { val: 'clear', color: 'auto', fill: 'auto' },
	vertAlign: { val: 'baseline' },
	w: { val: 100 },
	kern: { val: 0 },
	position: { val: 0 },
	em: { val: 'none' },
	bdr: { val: 'nil' },
	jc: { val: 'left' },
	outlineLvl: { val: 9 },
	spacing: { val: 0 },
	'numPr/numId': { val: 0 },
};
const NO_LINE = { val: 'nil' };
const sameValue = (left: XmlAttributes | string, right: XmlAttributes | string | undefined): boolean => {
	if (left === right || typeof left === 'string' || typeof right !== 'object') {
		return left === right;
	}
	for (const name in left) {
		if (left[name] !== right[name] && String(left[name]) !== String(right[name])) {
			return false;
		}
	}
	for (const name in right) {
		if (right[name] !== undefined && left[name] === undefined) {
			return false;
		}
	}
	return true;
};
/** What `own` says beyond `base`, both being whole states; what only the base has is turned off. `spacing` and `ind` of a paragraph are always there. */
export function differenceFrom(own: Props, base: Props): Props {
	const difference: Props = {};
	for (const key in own) {
		if (!sameValue(own[key], base[key])) {
			difference[key] = own[key];
		}
	}
	for (const key in base) {
		if (!(key in own)) {
			const offValue = key.startsWith('tabs/')
				? { val: 'clear', pos: key.slice(5) }
				: key.startsWith('pBdr/')
					? NO_LINE
					: key === 'rFonts' || key === 'lang' || key === 'rStyle' || key === 'framePr' || key === 'numPr/ilvl'
						? undefined
						: (OFF_VALUES[key] ?? { val: 0 });
			if (offValue) {
				difference[key] = offValue;
			}
		}
	}
	return difference;
}
