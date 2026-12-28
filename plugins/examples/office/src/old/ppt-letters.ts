import { escapeText } from '../core/zip';
import type { DrawingRecord } from './escher';
import type { Block, Font, LetterLook, Level, ParagraphLook } from './ppt-text';
import { attrs, color } from './pptx-out';

/** Kinds of numbering, by their numbers in the file. */
const NUMBERINGS =
	'alphaLcPeriod alphaUcPeriod arabicParenR arabicPeriod romanLcParenBoth romanLcParenR romanLcPeriod romanUcPeriod alphaLcParenBoth alphaLcParenR alphaUcParenBoth alphaUcParenR arabicParenBoth arabicPlain romanUcParenBoth romanUcParenR ea1ChsPlain ea1ChsPeriod circleNumDbPlain circleNumWdWhitePlain circleNumWdBlackPlain ea1ChtPlain ea1ChtPeriod arabic1Minus arabic2Minus hebrew2Minus ea1JpnKorPlain ea1JpnKorPeriod arabicDbPlain arabicDbPeriod thaiAlphaPeriod thaiAlphaParenR thaiAlphaParenBoth thaiNumPeriod thaiNumParenR thaiNumParenBoth hindiAlphaPeriod hindiNumPeriod ea1JpnChsDbPeriod hindiNumParenR hindiAlpha1Period'.split(
		' ',
	);
const ALIGNMENTS = ['l', 'ctr', 'r', 'just', 'dist', 'thaiDist', 'justLow'];
const TAB_KINDS = ['l', 'ctr', 'r', 'dec'];
const SYMBOL_CHARSET = 2;
const EAST_ASIAN_CHARSETS = [128, 129, 130, 134, 136];
/** A colour that stands for the usual one of text. */
const TEXT_COLOR = 0x01000000;
/** Lengths of the file, 576 to the inch, in those of the new format. */
export const EMU_PER_UNIT = 1587.5;

/** The attributes of an element, and what is inside it. */
interface Properties {
	attributes: string;
	inner: string;
}
/** What comes from elsewhere. */
export interface TextSources {
	/** What a click on some letters does. */ link(action: DrawingRecord): string;
	/** What stands in the place of a date or a footer. */ word(kind: string): string | undefined;
}

/** What a date shows until the program that opens the file sets it anew. */
export const today = (): string => new Date().toLocaleDateString();
const isEastAsian = (font: Font | undefined) => !!font && EAST_ASIAN_CHARSETS.includes(font.charset);
const spacing = (value: number | undefined, tag: string): string =>
	value === undefined
		? ''
		: `<a:${tag}>${value >= 0 ? `<a:spcPct val="${value * 1000}"/>` : `<a:spcPts val="${Math.round(-value * 12.5)}"/>`}</a:${tag}>`;
const switchOf = (value: boolean | undefined): number | undefined => (value === undefined ? undefined : value ? 1 : 0);

/** Writes texts for the new format. */
export class Letters {
	constructor(
		readonly fonts: Font[],
		private readonly paint: (color: number) => string,
	) {}
	/** The paragraphs of a text. */
	paragraphs(block: Block, styles: Level[], sources: TextSources): string {
		return new BlockWriter(this, block, styles, sources).write();
	}
	/** The levels as a list of styles; the last one stands for those that are deeper. */
	levels(levels: Level[], count = 9): string {
		return levels.length
			? Array.from({ length: count }, (_, i) => {
					const { paragraph, letters } = levels[Math.min(i, levels.length - 1)];
					const { bullet = false } = paragraph;
					const paragraphXml = this.paragraphLook({ left: 0, indent: 0, ...paragraph, bullet }, { ...paragraph, bullet });
					return this.levelXml(i + 1, paragraphXml, this.letterLook({ color: TEXT_COLOR, ...letters }));
				}).join('')
			: '';
	}
	levelXml(level: number, paragraph: Properties, letters: Properties): string {
		return `<a:lvl${level}pPr${paragraph.attributes}>${paragraph.inner}<a:defRPr${letters.attributes}>${letters.inner}</a:defRPr></a:lvl${level}pPr>`;
	}
	/** `merged`: with what is inherited, which decides what a bullet is. */
	paragraphLook(own: ParagraphLook, merged: ParagraphLook, level?: number): Properties {
		const left = merged.left ?? 0;
		const isMoved = own.left !== undefined || own.indent !== undefined;
		const tabs = (own.tabs ?? []).map(
			([position, kind]) => `<a:tab pos="${Math.round(position * EMU_PER_UNIT)}" algn="${TAB_KINDS[kind] ?? 'l'}"/>`,
		);
		return {
			attributes: attrs({
				marL: isMoved ? Math.max(0, left * EMU_PER_UNIT) : undefined,
				lvl: level || undefined,
				indent: isMoved ? ((merged.indent ?? 0) - left) * EMU_PER_UNIT : undefined,
				algn: own.align === undefined ? undefined : ALIGNMENTS[own.align],
				defTabSz: own.defaultTab ? own.defaultTab * EMU_PER_UNIT : undefined,
				rtl: switchOf(own.isRightToLeft),
			}),
			inner:
				spacing(own.line, 'lnSpc') +
				spacing(own.before, 'spcBef') +
				spacing(own.after, 'spcAft') +
				this.bullet(own, merged) +
				(tabs.length ? `<a:tabLst>${tabs.join('')}</a:tabLst>` : ''),
		};
	}
	private bullet(own: ParagraphLook, merged: ParagraphLook): string {
		if (merged.bullet === false || (merged.bullet === undefined && !own.numbering)) {
			return own.bullet === false ? '<a:buNone/>' : '';
		}
		const isOwn =
			own.numbering ||
			[own.bullet, own.char, own.font, own.size, own.color, own.ownFont, own.ownColor, own.ownSize].some(
				value => value !== undefined,
			);
		return isOwn ? this.bulletLook(own, merged) + bulletSign(own, merged) : '';
	}
	private bulletLook(own: ParagraphLook, merged: ParagraphLook): string {
		const font = this.fontAt(merged.font);
		const colorXml =
			merged.ownColor && merged.color !== undefined
				? `<a:buClr>${this.paint(merged.color)}</a:buClr>`
				: own.ownColor === false
					? '<a:buClrTx/>'
					: '';
		const sizeXml =
			merged.ownSize && merged.size
				? merged.size > 0
					? `<a:buSzPct val="${Math.min(400, Math.max(25, merged.size)) * 1000}"/>`
					: `<a:buSzPts val="${-merged.size * 100}"/>`
				: own.ownSize === false
					? '<a:buSzTx/>'
					: '';
		const fontXml =
			merged.ownFont && font
				? `<a:buFont${attrs({ typeface: font.name, charset: font.charset === SYMBOL_CHARSET ? SYMBOL_CHARSET : undefined })}/>`
				: own.ownFont === false
					? '<a:buFontTx/>'
					: '';
		return colorXml + sizeXml + fontXml;
	}
	letterLook(look: LetterLook): Properties {
		const usual = this.fontAt(look.font);
		const latin = this.fontAt(look.ansi) ?? usual;
		const eastAsian = this.fontAt(look.eastAsian) ?? (isEastAsian(usual) ? usual : undefined);
		const symbols = this.fontAt(look.symbol) ?? (latin?.charset === SYMBOL_CHARSET ? latin : undefined);
		const fontXml = (tag: string, font: Font | undefined) => (font ? `<a:${tag}${attrs({ typeface: font.name })}/>` : '');
		const hasColor = look.color !== undefined && look.color >>> 24 !== 0xff;
		const shadow = look.shadow
			? `<a:effectLst><a:outerShdw blurRad="38100" dist="38100" dir="2700000" algn="tl">${color('000000', '<a:alpha val="43137"/>')}</a:outerShdw></a:effectLst>`
			: look.shadow === false
				? '<a:effectLst/>'
				: '';
		return {
			attributes: attrs({
				sz: look.size ? look.size * 100 : undefined,
				b: switchOf(look.bold),
				i: switchOf(look.italic),
				u: look.underline === undefined ? undefined : look.underline ? 'sng' : 'none',
				baseline: look.raise === undefined ? undefined : look.raise * 1000,
			}),
			inner: `${hasColor ? `<a:solidFill>${this.paint(look.color!)}</a:solidFill>` : ''}${shadow}${fontXml('latin', latin)}${fontXml('ea', eastAsian)}${fontXml('sym', symbols)}`,
		};
	}
	private fontAt(index: number | undefined): Font | undefined {
		return index === undefined ? undefined : this.fonts[index];
	}
}
/** The number or letter in front of a paragraph. */
function bulletSign(own: ParagraphLook, merged: ParagraphLook): string {
	if (own.numbering) {
		const { kind, from } = own.numbering;
		return `<a:buAutoNum type="${NUMBERINGS[kind] ?? 'arabicPeriod'}"${from > 1 ? ` startAt="${from}"` : ''}/>`;
	}
	if (!merged.char) {
		return '';
	}
	// letters of symbol fonts lie in a room of their own
	const charCode = merged.char >= 0xf000 && merged.char < 0xf100 ? merged.char - 0xf000 : merged.char;
	return charCode >= 32 ? `<a:buChar char="${escapeText(String.fromCharCode(charCode)).replace(/"/g, '&quot;')}"/>` : '';
}

/** What holds at a place, in a list whose items each hold for some letters; the last one goes on to the end. */
function itemAt<T extends { length: number }>(items: T[], position: number): T | undefined {
	let end = 0;
	for (const item of items) {
		end += item.length;
		if (position < end) {
			return item;
		}
	}
	return items.at(-1);
}
/** The places in a text where something changes. */
function changesIn(block: Block): Set<number> {
	const changes = new Set<number>();
	let end = 0;
	for (const run of block.runs) {
		changes.add((end += run.length));
	}
	for (const link of block.links) {
		changes.add(link.from).add(link.to);
	}
	for (const mark of block.marks) {
		changes.add(mark.at).add(mark.at + 1);
	}
	return changes;
}
/** Writes one text, paragraph by paragraph. */
class BlockWriter {
	private readonly text: string;
	private readonly changes: Set<number>;
	constructor(
		private readonly letters: Letters,
		private readonly block: Block,
		private readonly styles: Level[],
		private readonly sources: TextSources,
	) {
		this.text = block.text.replace(/\r$/, '');
		this.changes = changesIn(block);
	}
	write(): string {
		let xml = '';
		let start = 0;
		for (const line of this.text.split('\r')) {
			xml += this.paragraph(start, start + line.length);
			start += line.length + 1;
		}
		return xml;
	}
	private paragraph(start: number, end: number): string {
		const { block, styles } = this;
		const paragraph = itemAt(block.paragraphs, start);
		const level = paragraph?.level ?? 0;
		const style = styles[Math.min(level, styles.length - 1)];
		const extra = itemAt(block.runs, start)?.look.extra ?? 0;
		const own: ParagraphLook = { ...block.ruler[level], ...paragraph?.look, ...block.extras[extra] };
		const { attributes, inner } = this.letters.paragraphLook(own, { ...style?.paragraph, ...own }, level);
		const look = attributes || inner ? `<a:pPr${attributes}${inner ? `>${inner}</a:pPr>` : '/>'}` : '';
		return `<a:p>${look}${this.runs(start, end)}${block.runs.length ? this.lookXml(end, 'endParaRPr') : ''}</a:p>`;
	}
	private runs(start: number, end: number): string {
		const { text, block } = this;
		let xml = '';
		for (let position = start; position < end;) {
			const mark = block.marks.find(mark => mark.at === position);
			let runEnd = position + 1;
			if (text[position] === '\v') {
				xml += `<a:br>${this.lookXml(position)}</a:br>`;
			} else if (mark) {
				xml += this.markXml(mark.kind, position);
			} else {
				while (runEnd < end && text[runEnd] !== '\v' && !this.changes.has(runEnd)) {
					runEnd++;
				}
				const letters = text.slice(position, runEnd).replace(/[\0-\x08\x0c\x0e-\x1f\ufffe\uffff]/g, '');
				xml += letters ? this.runXml(letters, position) : '';
			}
			position = runEnd;
		}
		return xml;
	}
	private runXml(letters: string, position: number): string {
		return `<a:r>${this.lookXml(position)}<a:t>${escapeText(letters)}</a:t></a:r>`;
	}
	private markXml(kind: string, position: number): string {
		const word = this.sources.word(kind);
		if (word !== undefined) {
			return word ? this.runXml(word, position) : '';
		}
		const isNumber = kind === 'slidenum';
		return `<a:fld id="{${isNumber ? 'B1A2C3D4-0002' : 'B1A2C3D4-0003'}-4A5B-8C6D-000000000002}" type="${kind}">${this.lookXml(position)}<a:t>${isNumber ? '‹#›' : today()}</a:t></a:fld>`;
	}
	/** How the letter at a place looks, and what a click on it does. */
	private lookXml(position: number, tag = 'rPr'): string {
		const { block } = this;
		const link = block.links.find(link => position >= link.from && position < link.to);
		const look = itemAt(block.runs, position)?.look ?? {};
		const { attributes, inner } = this.letters.letterLook(link ? { ...look, underline: undefined } : look);
		const content = inner + (link ? this.sources.link(link.action) : '');
		return `<a:${tag}${attributes}${content ? `>${content}</a:${tag}>` : '/>'}`;
	}
}
