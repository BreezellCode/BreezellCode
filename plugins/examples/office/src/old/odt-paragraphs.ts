import { childNamed, childrenNamed, Xml } from '../core/xml';
import { XmlAttributes, Props } from './docx-props';
import { Attributes, attributesOf, borderOf, rounded, shadingOf, shareOf, toggle, twipsOf } from './odt-values';

/** How a file means what it says of paragraphs. */
export interface ParagraphRules {
	/** Tab stops count from the indent, not from the margin. */ readonly tabsFromIndent: boolean;
	/** Borders of a paragraph lie outside its text, as in Word; otherwise they take their room from it. */ readonly bordersOutside: boolean;
}
/** What OpenDocument text says of a paragraph, as Word has it. `inherited`: what holds without it. */
export function paragraphProps(element: Xml | undefined, attributes: Attributes, inherited: Props, rules: ParagraphRules): Props {
	return new ParagraphReader(attributes, inherited, rules).read(element);
}
class ParagraphReader {
	private readonly result: Props = {};

	constructor(
		private readonly attributes: Attributes,
		private readonly inherited: Props,
		private readonly rules: ParagraphRules,
	) {}
	read(element: Xml | undefined): Props {
		const left = this.indent();
		this.spacing();
		this.alignment();
		this.switches();
		if (this.attributes['background-color']) {
			this.result.shd = shadingOf(this.attributes['background-color'])!;
		}
		this.indentWithBorder('top');
		this.indentWithBorder('bottom');
		this.tabs(childNamed(element, 'tab-stops'), left);
		return this.result;
	}
	private inheritedNumber(key: string, name: string): number {
		return Number((this.inherited[key] as XmlAttributes | undefined)?.[name] ?? 0);
	}
	private sizeOfProperty(name: string, key: string, attribute: string): number | undefined {
		const text = this.attributes[name] ?? (name.startsWith('margin') ? this.attributes.margin : undefined);
		const relative = shareOf(text);
		return rounded(relative === undefined ? twipsOf(text) : relative * this.inheritedNumber(key, attribute));
	}
	/** Says how far the text is from the left, if anything is said of it. */
	private indent(): number | undefined {
		const indent: XmlAttributes = {};
		const left = this.indentWithBorder('left');
		const right = this.indentWithBorder('right');
		const first = this.sizeOfProperty('text-indent', 'ind', 'firstLine');
		if (left !== undefined) {
			indent.left = left;
		}
		if (right !== undefined) {
			indent.right = right;
		}
		if (first !== undefined) {
			indent[first < 0 ? 'hanging' : 'firstLine'] = Math.abs(first);
		}
		if (Object.keys(indent).length) {
			this.result.ind = indent;
		}
		return left;
	}
	/** The room at one side: the margin, and what the line there takes. */
	private indentWithBorder(side: string): number | undefined {
		const { attributes, inherited } = this;
		const borderRoom = (property: Props[string] | undefined) => {
			const line = property as XmlAttributes | undefined;
			return !line || line.val === 'nil' || this.rules.bordersOutside ? 0 : Number(line.space) * 20 + Number(line.sz) * 2.5;
		};
		const margin = this.sizeOfProperty(`margin-${side}`, 'ind', side);
		const oldRoom = borderRoom(inherited[`pBdr/${side}`]);
		const line = borderOf(
			attributes[`border-${side}`] ?? attributes.border,
			twipsOf(attributes[`padding-${side}`] ?? attributes.padding),
		);
		if (line) {
			this.result[`pBdr/${side}`] = line;
		}
		const newRoom = line ? borderRoom(line) : oldRoom;
		return margin === undefined && newRoom === oldRoom
			? undefined
			: Math.round((margin ?? this.inheritedNumber('ind', side) - oldRoom) + newRoom);
	}
	private spacing(): void {
		const spacing: XmlAttributes = {};
		const top = this.sizeOfProperty('margin-top', 'spacing', 'before');
		const bottom = this.sizeOfProperty('margin-bottom', 'spacing', 'after');
		const lineHeight = this.attributes['line-height'];
		const minimumHeight = twipsOf(this.attributes['line-height-at-least']);
		if (top !== undefined) {
			spacing.before = Math.max(0, top);
		}
		if (bottom !== undefined) {
			spacing.after = Math.max(0, bottom);
		}
		if (lineHeight) {
			const ratio = lineHeight === 'normal' ? 1 : shareOf(lineHeight);
			const exact = twipsOf(lineHeight);
			if (ratio) {
				spacing.line = Math.max(1, Math.round(ratio * 240));
				spacing.lineRule = 'auto';
			} else if (exact) {
				spacing.line = Math.round(exact);
				spacing.lineRule = 'exact';
			}
		} else if (minimumHeight) {
			spacing.line = Math.round(minimumHeight);
			spacing.lineRule = 'atLeast';
		}
		if (Object.keys(spacing).length) {
			this.result.spacing = spacing;
		}
	}
	private alignment(): void {
		const { attributes, inherited, result } = this;
		const isRightToLeft = attributes['writing-mode']?.startsWith('rl');
		const textAlign = attributes['text-align'];
		if (textAlign) {
			result.jc = {
				val:
					textAlign === 'center'
						? 'center'
						: textAlign === 'justify'
							? 'both'
							: textAlign === 'end' || textAlign === (isRightToLeft ? 'left' : 'right')
								? 'right'
								: 'left',
			};
		}
		if (attributes['writing-mode'] && (isRightToLeft || inherited.bidi)) {
			result.bidi = toggle(!!isRightToLeft);
		}
	}
	private switches(): void {
		const { attributes, result } = this;
		const setWhen = (name: string, target: string, wanted: string) => {
			if (attributes[name]) {
				result[target] = toggle(attributes[name] === wanted);
			}
		};
		setWhen('contextual-spacing', 'contextualSpacing', 'true');
		setWhen('keep-with-next', 'keepNext', 'always');
		setWhen('keep-together', 'keepLines', 'always');
		if (attributes.orphans ?? attributes.widows) {
			result.widowControl = toggle(+(attributes.orphans ?? 0) > 1 || +(attributes.widows ?? 0) > 1);
		}
		if (attributes['number-lines'] === 'false') {
			result.suppressLineNumbers = {};
		}
		if (attributes['text-autospace'] === 'none') {
			result.autoSpaceDE = result.autoSpaceDN = toggle(false);
		}
		if (attributes['snap-to-layout-grid'] === 'false') {
			result.snapToGrid = toggle(false);
		}
		if (attributes['punctuation-wrap'] === 'simple') {
			result.overflowPunct = toggle(false);
		}
		if (attributes['line-break'] === 'normal') {
			result.kinsoku = toggle(false);
		}
		const verticalAlign = { top: 'top', middle: 'center', baseline: 'baseline', bottom: 'bottom' }[attributes['vertical-align'] ?? ''];
		if (verticalAlign) {
			result.textAlignment = { val: verticalAlign };
		}
	}
	private tabs(tabs: Xml | undefined, left: number | undefined): void {
		const { inherited, result } = this;
		if (tabs) {
			const origin = this.rules.tabsFromIndent ? (left ?? this.inheritedNumber('ind', 'left')) : 0;
			for (const key in inherited) {
				if (key.startsWith('tabs/')) {
					result[key] = { val: 'clear', pos: key.slice(5) };
				}
			}
			for (const stop of childrenNamed(tabs, 'tab-stop').slice(0, 60)) {
				const stopAttributes = attributesOf(stop);
				const position = Math.round((twipsOf(stopAttributes.position) ?? 0) + origin);
				const leaderText = stopAttributes['leader-text'] ?? '';
				const leaderStyle = stopAttributes['leader-style'];
				if (Math.abs(position) < 31681) {
					result[`tabs/${position}`] = {
						val: { center: 'center', right: 'right', char: 'decimal' }[stopAttributes.type ?? ''] ?? 'left',
						pos: position,
						leader:
							!leaderStyle || leaderStyle === 'none'
								? undefined
								: leaderText === '-'
									? 'hyphen'
									: leaderText === '\u00b7'
										? 'middleDot'
										: leaderText === '.' || leaderStyle === 'dotted'
											? 'dot'
											: 'underscore',
					};
				}
			}
		}
	}
}
