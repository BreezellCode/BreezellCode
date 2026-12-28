import type { Area } from '../engine/formula';
import type { Look } from '../engine/styles';
import { Attrs, fillXml, Font, COMPARISONS, SheetOut, Side } from './xlsx-out';

/** Looks and rules in old Excel files. xls and xlsb lay them out in different ways, but their numbers and bits stand for the same. */
const FILL_PATTERNS =
	'none solid mediumGray darkGray lightGray darkHorizontal darkVertical darkDown darkUp darkGrid darkTrellis lightHorizontal lightVertical lightDown lightUp lightGrid lightTrellis gray125 gray0625'.split(
		' ',
	);
const BORDER_STYLES =
	' thin medium dashed dotted thick double hair mediumDashed dashDot mediumDashDot dashDotDot mediumDashDotDot slantDashDot'.split(' ');
const HORIZONTAL_ALIGNMENTS = ' left center right fill justify centerContinuous distributed'.split(' ');
const VERTICAL_ALIGNMENTS = 'top center  justify distributed'.split(' ');
const UNDERLINES: Record<number, string> = { 1: 'single', 2: 'double', 33: 'singleAccounting', 34: 'doubleAccounting' };
const BOLD = 600;

/** A look that a rule gives; only what it changes is named. */
export type RuleLook = { -readonly [K in keyof Look]?: Look[K] };

/** `height`: in twentieths of a point; `flags`: italic and struck through. */
export const fontOf = (font: {
	name: string;
	height: number;
	flags: number;
	weight: number;
	raised: number;
	underline: number;
	color: string | undefined;
}): Font => ({
	name: font.name,
	size: font.height / 20,
	bold: isBold(font.weight),
	italic: !!(font.flags & 2),
	strike: !!(font.flags & 8),
	line: UNDERLINES[font.underline],
	raise: [, 'superscript', 'subscript'][font.raised],
	color: font.color,
});
export const isBold = (weight: number): boolean => weight >= BOLD;
/** The xml of a fill; undefined for none. */
export const fillOf = (pattern: number, foreground: string | undefined, background: string | undefined): string | undefined =>
	!pattern || (pattern === 1 && !foreground) ? undefined : fillXml(FILL_PATTERNS[pattern] ?? 'solid', foreground, background);
export const sideOf = (style: number, color: string | undefined): Side | undefined =>
	BORDER_STYLES[style] ? { style: BORDER_STYLES[style], color } : undefined;
export const alignmentOf = (alignment: {
	across: number;
	down: number;
	isWrapped: boolean;
	rotation: number | undefined;
	indent: number;
	isShrunk: boolean;
}): Attrs => ({
	horizontal: HORIZONTAL_ALIGNMENTS[alignment.across] || undefined,
	vertical: VERTICAL_ALIGNMENTS[alignment.down] || undefined,
	wrapText: alignment.isWrapped ? 1 : undefined,
	textRotation: alignment.rotation || undefined,
	indent: alignment.indent || undefined,
	shrinkToFit: alignment.isShrunk ? 1 : undefined,
});

// --- rules ---
/** Colours of rules have a `#`; a side always has one. */
export const ruleSideOf = (style: number, color: string | undefined): { style: string; color: string } | undefined =>
	BORDER_STYLES[style] ? { style: BORDER_STYLES[style], color: color ?? '#000000' } : undefined;
/** In a rule the background is the colour of a plain fill, other than in the look of a cell. */
export const ruleFillOf = (pattern: number, foreground: string | undefined, background: string | undefined): string | undefined =>
	pattern <= 1 ? (background ?? foreground) : (foreground ?? background);
/** `operator`: how cells are compared with the formulas, by its number; without it the formula itself says yes or no. */
export function addRule(sheet: SheetOut, areas: Area[], operator: number | undefined, formulas: string[], look: RuleLook): void {
	sheet.ops.push({
		t: 'rule',
		s: sheet.id,
		do: 'add',
		rule: {
			areas,
			type: operator === undefined ? 'expression' : 'cellIs',
			op: operator === undefined ? undefined : COMPARISONS[operator],
			formulas,
			look,
		},
	});
}
