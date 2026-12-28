import { childNamed, localName, Xml } from '../core/xml';
import type { DocxOut, Level } from './docx-out';
import { Props } from './docx-props';
import { OdtFile } from './odt-file';
import { letterProps } from './odt-letters';
import { paragraphProps } from './odt-paragraphs';
import { Attributes, attributesOf, countOf, merged, numberFormatOf, rounded, toggle, twipsOf } from './odt-values';
import { styleName } from './word-names';

const STYLE_ALIASES: Record<string, string> = {
	Standard: 'Normal',
	'Text body': 'Body Text',
	'First line indent': 'Body Text First Indent',
	'Text body indent': 'Body Text Indent',
	Footnote: 'footnote text',
	Endnote: 'endnote text',
	'Contents Heading': 'TOC Heading',
	Quotations: 'Quote',
	'Preformatted Text': 'HTML Preformatted',
	'Internet link': 'Hyperlink',
	'Visited Internet Link': 'FollowedHyperlink',
	'Footnote anchor': 'footnote reference',
	'Endnote anchor': 'endnote reference',
	'Strong Emphasis': 'Strong',
	'Line numbering': 'line number',
	'Source Text': 'HTML Code',
};
const wordStyleName = (name: string): string => STYLE_ALIASES[name] ?? styleName(name.replace(/^Contents (\d)$/, 'toc $1'));

/** What a paragraph and its letters say. */
export interface LookProps {
	paragraphProps: Props;
	runProps: Props;
}
/** What a style comes to. */
export interface StyleLook extends LookProps {
	id?: string;
	/** It is a style of the finished file too, so nothing of it has to be said again. */ isNamed: boolean;
	/** The same with what it inherits. */ withInherited: LookProps;
	list?: string;
	masterPage?: string;
	firstPageNumber?: string;
	breakBefore?: string;
	breakAfter?: string;
	dropCap?: Attributes;
	outline?: number;
}
export interface ListStyle {
	id: number;
	levels: Level[];
	isUsed: boolean;
}
type NamedStyle = [element: Xml, attributes: Attributes, name: string];

/** The styles and lists of an OpenDocument text, and what each comes to. */
export class Styles {
	/** The unnamed styles that count where text is written now. */
	unnamed: ReadonlyMap<string, Xml>;
	/** The names in the new document of the styles that it has too. */
	readonly ids = new Map<Xml, string>();
	/** How headings are numbered. */
	outline?: ListStyle & { num: number };
	hyphenates = false;
	private readonly looks = new Map<Xml, StyleLook>();
	private readonly listStyles = new Map<Xml, ListStyle>();

	constructor(
		private readonly file: OdtFile,
		private readonly out: DocxOut,
	) {
		this.unnamed = file.textStyles;
	}
	find(family: string, name: string | undefined): Xml | undefined {
		const key = `${family} ${name}`;
		return name ? (this.unnamed.get(key) ?? this.file.commonStyles.get(key)) : undefined;
	}
	/** The properties of a table, a cell, a frame … with what its style inherits. */
	plain(family: string, name: string | undefined, group: string): Attributes {
		const chain: Attributes[] = [];
		const visited = new Set<Xml>();
		for (
			let style = this.find(family, name);
			style && !visited.has(style) && visited.size < 100;
			style = this.file.commonStyles.get(`${family} ${attributesOf(style)['parent-style-name']}`)
		) {
			visited.add(style);
			chain.push(attributesOf(childNamed(style, group)));
		}
		return Object.assign({}, attributesOf(childNamed(this.file.commonStyles.get(family), group)), ...chain.reverse());
	}
	look(style: Xml | undefined): StyleLook {
		if (!style) {
			return { isNamed: false, paragraphProps: {}, runProps: {}, withInherited: { paragraphProps: {}, runProps: {} } };
		}
		const known = this.looks.get(style);
		if (known) {
			return known;
		}
		const look: StyleLook = {
			id: this.ids.get(style),
			isNamed: this.ids.has(style),
			paragraphProps: {},
			runProps: {},
			withInherited: { paragraphProps: {}, runProps: {} },
		};
		this.looks.set(style, look);
		const attributes = attributesOf(style);
		const family = attributes.family ?? '';
		const parent =
			localName(style) === 'default-style'
				? this.look(undefined)
				: this.look(
						this.file.commonStyles.get(`${family} ${attributes['parent-style-name']}`) ??
							(family === 'text' ? undefined : this.file.commonStyles.get(family)),
					);
		const paragraphElement = childNamed(style, 'paragraph-properties');
		const paragraph = attributesOf(paragraphElement);
		look.runProps = this.letterProps(style, parent.withInherited.runProps);
		if (family !== 'text') {
			look.paragraphProps = paragraphProps(paragraphElement, paragraph, parent.withInherited.paragraphProps, this.file);
			if (attributesOf(childNamed(style, 'text-properties')).hyphenate) {
				const isHyphenated = attributesOf(childNamed(style, 'text-properties')).hyphenate === 'true';
				this.hyphenates ||= isHyphenated;
				look.paragraphProps.suppressAutoHyphens = toggle(!isHyphenated);
			}
		}
		look.list = attributes['list-style-name'] ?? parent.list;
		look.masterPage = attributes['master-page-name'] ?? parent.masterPage;
		look.firstPageNumber = paragraph['page-number'];
		look.breakBefore = paragraph['break-before'] ?? parent.breakBefore;
		look.breakAfter = paragraph['break-after'] ?? parent.breakAfter;
		const dropCap = childNamed(paragraphElement, 'drop-cap');
		look.dropCap = dropCap ? attributesOf(dropCap) : parent.dropCap;
		const level = attributes['default-outline-level'];
		look.outline = level === undefined ? parent.outline : +level || undefined;
		if (level !== undefined) {
			look.paragraphProps.outlineLvl = { val: look.outline ? Math.min(9, look.outline - 1) : 9 };
		}
		if (paragraph['break-before'] === 'page' || (paragraph['break-before'] && parent.withInherited.paragraphProps.pageBreakBefore)) {
			look.paragraphProps.pageBreakBefore = toggle(paragraph['break-before'] === 'page');
		}
		if (look.isNamed && family === 'paragraph') {
			this.numberStyle(look, parent, attributes['list-style-name'], +(level ?? 0));
		}
		look.withInherited = {
			paragraphProps: merged(parent.withInherited.paragraphProps, look.paragraphProps),
			runProps: merged(parent.withInherited.runProps, look.runProps),
		};
		if (!look.id) {
			look.id = parent.id;
		}
		return look;
	}
	private numberStyle(look: StyleLook, parent: StyleLook, listName: string | undefined, headingLevel: number): void {
		const list = listName ? this.file.commonStyles.get(`list ${listName}`) : undefined;
		if (list) {
			const listStyle = this.listOf(list);
			look.paragraphProps['numPr/numId'] = { val: this.newNumbering(listStyle) };
		} else if (headingLevel && this.outline?.levels[headingLevel - 1]?.style === look.id) {
			look.paragraphProps['numPr/ilvl'] = { val: headingLevel - 1 };
			look.paragraphProps['numPr/numId'] = { val: this.outline!.num };
		} else if (listName === '' && parent.withInherited.paragraphProps['numPr/numId']) {
			look.paragraphProps['numPr/numId'] = { val: 0 };
		}
	}
	private letterProps(element: Xml, inherited: Props): Props {
		return letterProps(attributesOf(childNamed(element, 'text-properties')), inherited, this.file.fontNames);
	}
	writeStyles(): void {
		const usedNames = new Set<string>();
		const all: NamedStyle[] = [];
		for (const [key, style] of this.file.commonStyles) {
			const attributes = attributesOf(style);
			const isText = key.startsWith('text ');
			const displayName =
				attributes['display-name'] ??
				(attributes.name ?? '').replace(/_([\da-f]{2})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
			if ((!isText && !key.startsWith('paragraph ')) || /^ListLabel \d+$/.test(displayName)) {
				continue;
			}
			let name = wordStyleName(displayName) || 'Style';
			if (usedNames.has(name.toLowerCase())) {
				name += ` ${isText ? 'Char' : ''}${usedNames.size}`;
			}
			usedNames.add(name.toLowerCase());
			this.ids.set(style, this.out.styleId(name));
			all.push([style, attributes, name]);
		}
		this.readOutline(all);
		for (const [style, attributes, name] of all) {
			const look = this.look(style);
			const parent = this.file.commonStyles.get(`${attributes.family} ${attributes['parent-style-name']}`);
			const next = this.file.commonStyles.get(`paragraph ${attributes['next-style-name']}`);
			const isParagraph = attributes.family === 'paragraph';
			this.out.addStyle({
				id: look.id!,
				name,
				type: isParagraph ? 'paragraph' : 'character',
				isDefault: isParagraph && name === 'Normal',
				basedOn: parent && parent !== style ? this.ids.get(parent) : undefined,
				next: next && this.ids.get(next),
				paragraphProps: look.paragraphProps,
				runProps: look.runProps,
			});
		}
	}
	private readOutline(all: readonly NamedStyle[]): void {
		const outlineStyle = childNamed(childNamed(this.file.styles, 'styles'), 'outline-style');
		if (outlineStyle) {
			const headingStyles = new Map(
				all.map(([style, attributes]) => [+(attributes['default-outline-level'] ?? 0), this.ids.get(style)] as const).reverse(),
			);
			const levels = this.levels(outlineStyle);
			if (levels.some(level => level.format !== 'none' || level.text)) {
				levels.forEach((level, index) => {
					level.style = headingStyles.get(index + 1);
				});
				const id = this.out.addList(levels);
				this.outline = { id, levels, isUsed: true, num: this.out.addNumbering(id) };
			}
		}
	}

	// lists
	private levels(listStyle: Xml): Level[] {
		const levels: Level[] = [];
		for (const element of listStyle.children) {
			const attributes = attributesOf(element);
			const index = countOf(attributes.level, 1, 10) - 1;
			if (index < 0 || index > 8) {
				continue;
			}
			const positionElement = childNamed(element, 'list-level-properties');
			const position = attributesOf(positionElement);
			const alignment = attributesOf(childNamed(positionElement, 'list-level-label-alignment'));
			const isAligned = position['list-level-position-and-space-mode'] === 'label-alignment';
			const labelWidth = twipsOf(position['min-label-width']) ?? 0;
			const left = isAligned ? (twipsOf(alignment['margin-left']) ?? 0) : (twipsOf(position['space-before']) ?? 0) + labelWidth;
			const first = Math.round(isAligned ? (twipsOf(alignment['text-indent']) ?? 0) : -labelWidth);
			const tabStop = rounded(twipsOf(alignment['list-tab-stop-position']));
			const namedLook = this.look(this.file.commonStyles.get(`text ${attributes['style-name']}`)).withInherited.runProps;
			const runProps = merged(namedLook, this.letterProps(element, namedLook));
			const isNumbered = !/-(bullet|image)$/.test(localName(element));
			const shownLevels = Math.min(index + 1, countOf(attributes['display-levels'], 1, 9) || 1);
			const follow = isAligned
				? ({ space: 'space', nothing: 'nothing' }[alignment['label-followed-by'] ?? ''] ?? 'tab')
				: labelWidth || twipsOf(position['min-label-distance'])
					? 'tab'
					: 'nothing';
			const textAlign = position['text-align'];
			const paragraphProps: Props = { ind: { left: Math.round(left), [first < 0 ? 'hanging' : 'firstLine']: Math.abs(first) } };
			if (tabStop !== undefined) {
				paragraphProps[`tabs/${tabStop}`] = { val: 'left', pos: tabStop };
			}
			const text = !isNumbered
				? attributes['bullet-char'] || '\u2022'
				: (attributes['num-list-format']?.replace(/%(\d+)%/g, '%$1') ??
					`${attributes['num-prefix'] ?? ''}${numberFormatOf(attributes['num-format']) === 'none' ? '' : Array.from({ length: shownLevels }, (_, offset) => `%${index - shownLevels + 2 + offset}`).join('.')}${attributes['num-suffix'] ?? ''}`);
			levels[index] = {
				start: countOf(attributes['start-value'], 1, 32767),
				format: isNumbered ? numberFormatOf(attributes['num-format']) : 'bullet',
				text: text.slice(0, 200),
				alignment: textAlign === 'center' ? 'center' : textAlign === 'end' || textAlign === 'right' ? 'right' : 'left',
				followedBy: follow,
				paragraphProps: paragraphProps,
				runProps: runProps,
			};
		}
		return Array.from(
			{ length: Math.max(1, levels.length) },
			(_, index): Level => levels[index] ?? { start: 1, format: 'none', text: '', paragraphProps: {}, runProps: {} },
		);
	}
	listOf(style: Xml | undefined): ListStyle {
		const key = style ?? this.file.text;
		const known = this.listStyles.get(key);
		if (known) {
			return known;
		}
		const levels: Level[] = style
			? this.levels(style)
			: [{ start: 1, format: 'bullet', text: '\u2022', paragraphProps: { ind: { left: 360, hanging: 360 } }, runProps: {} }];
		const listStyle: ListStyle = { id: this.out.addList(levels), levels, isUsed: false };
		this.listStyles.set(key, listStyle);
		return listStyle;
	}
	/** Numbers that count from the start: those of the same list would go on by themselves. */
	newNumbering(listStyle: ListStyle): number {
		const overrides = listStyle.isUsed ? listStyle.levels.map((entry, level) => ({ level, start: entry.start })) : [];
		listStyle.isUsed = true;
		return this.out.addNumbering(listStyle.id, overrides);
	}
}
