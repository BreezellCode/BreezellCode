import type { DocxOut } from './docx-out';
import { XmlAttributes, differenceFrom, Props } from './docx-props';
import type { Fonts } from './rtf-fonts';
import type { Lists } from './rtf-lists';
import { lengthProps, shadingOf } from './rtf-props';
import type { ParagraphState, StyleEntry, StyleType } from './rtf-state';

/** The styles of the file, and what paragraphs look like with them. */
export class Styles {
	/** By their kinds and numbers. */
	readonly all = new Map<string, StyleEntry>();
	isWritten = false;

	constructor(
		private readonly out: DocxOut,
		private readonly fonts: Fonts,
		private readonly lists: Lists,
		private readonly docNumbers: Readonly<Record<string, number>>,
	) {}
	get(type: StyleType, number: number | undefined): StyleEntry | undefined {
		return this.all.get(`${type} ${number}`);
	}
	/** Each gets a name that no other has. */
	giveNames(): void {
		const usedNames = new Set<string>();
		for (const style of this.all.values()) {
			if (!style.name || usedNames.has(style.name.toLowerCase())) {
				style.name = `${style.name || 'Style'} ${style.number}`;
			}
			usedNames.add(style.name.toLowerCase());
			style.id = this.out.styleId(style.name);
		}
	}
	/** The styles, when the text begins: by then all lists are known. Each says only what the one it is based on does not. */
	write(): void {
		this.isWritten = true;
		const styles = [...this.all.values()];
		for (const style of styles) {
			style.runProps = this.fonts.letterProps(style.letters, style.type === 'paragraph');
			if (style.type === 'paragraph') {
				style.paragraphProps = this.paragraphProps(style.paragraph);
			}
		}
		for (const style of styles) {
			const otherStyle = (number: number | undefined, type = style.type) =>
				number === style.number && type === style.type ? undefined : this.get(type, number);
			const baseStyle = otherStyle(style.based);
			const isParagraph = style.type === 'paragraph';
			this.out.addStyle({
				id: style.id,
				name: style.name,
				type: style.type,
				isDefault: isParagraph ? style.number === 0 : /^(Default Paragraph Font|Normal Table)$/.test(style.name),
				basedOn: baseStyle?.id,
				next: isParagraph ? otherStyle(style.next)?.id : undefined,
				link: otherStyle(style.link, isParagraph ? 'character' : 'paragraph')?.id,
				isHidden: style.isHidden,
				isQuick: style.isQuick,
				paragraphProps: isParagraph
					? this.beyondStyle(style.paragraphProps, baseStyle?.paragraphProps ?? this.plainParagraph, style.paragraph)
					: {},
				runProps: differenceFrom(style.runProps, baseStyle?.runProps ?? (isParagraph ? this.fonts.startProps() : {})),
				tableProps: style.tableProps,
			});
		}
	}
	/** Everything the paragraph says. */
	paragraphProps(paragraph: ParagraphState): Props {
		const paragraphProps: Props = { ...this.plainParagraph, ...paragraph.props, ...lengthProps(paragraph.lengths) };
		const list = this.lists.numberings.get(paragraph.list);
		const frame = paragraph.frame;
		for (const key in paragraphProps) {
			if (key.startsWith('pBdr/') && (paragraphProps[key] as XmlAttributes).val === 'nil') {
				delete paragraphProps[key];
			}
		}
		if (Object.keys(paragraph.shade).length) {
			paragraphProps.shd = shadingOf(paragraph.shade);
		}
		if (frame.w || frame.h || frame.dropCap || frame.x !== undefined || frame.xAlign || frame.y !== undefined || frame.yAlign) {
			paragraphProps.framePr = frame;
		}
		if (list) {
			paragraphProps['numPr/ilvl'] = { val: paragraph.level };
			paragraphProps['numPr/numId'] = { val: list.id };
		}
		return paragraphProps;
	}
	/** What a paragraph is when no style says anything. */
	get plainParagraph(): Props {
		return { ...lengthProps({}), widowControl: this.docNumbers.widowctrl ? {} : { val: 0 } };
	}
	/** What a paragraph says beyond a style. In a list that the style does not have, the list says how far in it lies. */
	beyondStyle(paragraphProps: Props, styleProps: Props, paragraph: ParagraphState): Props {
		const list = this.lists.numberings.get(paragraph.list);
		const difference = differenceFrom(
			paragraphProps,
			list && (styleProps['numPr/numId'] as XmlAttributes | undefined)?.val !== list.id
				? { ...styleProps, ind: list.levels[paragraph.level]?.paragraphProps.ind ?? styleProps.ind }
				: styleProps,
		);
		if (list && ('numPr/ilvl' in difference || 'numPr/numId' in difference)) {
			for (const key of ['numPr/ilvl', 'numPr/numId']) {
				difference[key] = paragraphProps[key];
			}
		}
		return difference;
	}
}
