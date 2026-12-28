import { attribute, isSwitchedOn, childNamed, childrenNamed, localName, parseXml, textOf, Xml } from '../core/xml';
import { escapeText } from '../core/escape';

const FUNCTIONS = /^(sin|cos|tan|cot|sec|csc|sinh|cosh|tanh|arcsin|arccos|arctan|log|ln|lg|exp|lim|max|min|sup|inf|det|gcd|mod)$/;
const OPERATOR = /[^\p{L}\p{N}\s.]/u;
/** Word's equations as MathML, which the page draws itself. */
export function mathml(xml: string): string {
	const root = parseXml(xml).children[0];
	return `<math xmlns="http://www.w3.org/1998/Math/MathML"${localName(root) === 'oMathPara' ? ' display="block"' : ''}><mrow>${toMathml(root)}</mrow></math>`;
}
const rowOf = (element: Xml | undefined): string => `<mrow>${childrenOf(element)}</mrow>`;
const childrenOf = (element: Xml | undefined): string => (element?.children ?? []).map(toMathml).join('');
const charOf = (properties: Xml | undefined, name: string, fallback: string): string => {
	const child = childNamed(properties, name);
	return child ? (attribute(child, 'val') ?? '') : fallback;
};
const operator = (char: string, attributes = ''): string => (char ? `<mo${attributes}>${escapeText(char)}</mo>` : '');
const runOf = (run: Xml): string => {
	const text = childrenNamed(run, 't').map(textOf).join('');
	const properties = childNamed(run, 'rPr');
	const style = attribute(childNamed(properties, 'sty'), 'val');
	const isPlain = !!childNamed(properties, 'nor') || style === 'p';
	const isBold = style === 'b' || style === 'bi';
	if (childNamed(properties, 'nor')) {
		return `<mtext>${escapeText(text)}</mtext>`;
	}
	return (text.match(/\p{N}+(?:[.,]\p{N}+)*|\p{L}\p{M}*|\s+|[^\p{L}\p{N}\s]/gu) ?? [])
		.map(token =>
			/^\s/.test(token)
				? '<mspace width="0.25em"/>'
				: /^\p{N}/u.test(token)
					? `<mn>${token}</mn>`
					: OPERATOR.test(token) && !/[∞∅∂∇°′]/.test(token)
						? operator(token)
						: `<mi${isPlain ? ' mathvariant="normal"' : ''}${isBold ? ' class="b"' : ''}>${escapeText(token)}</mi>`,
		)
		.join('')
		.replace(/^<mi mathvariant="normal">.*<\/mi>$/, isPlain && /^\p{L}{2,}$/u.test(text) ? `<mi>${escapeText(text)}</mi>` : '$&');
};
const toMathml = (element: Xml): string => {
	const properties = childNamed(element, `${localName(element)}Pr`);
	const part = (name: string) => rowOf(childNamed(element, name));
	switch (localName(element)) {
		case 'r':
			return runOf(element);
		case 'f': {
			const type = attribute(childNamed(properties, 'type'), 'val');
			return type === 'lin'
				? `${part('num')}${operator('/')}${part('den')}`
				: `<mfrac${type === 'noBar' ? ' linethickness="0"' : ''}>${part('num')}${part('den')}</mfrac>`;
		}
		case 'sSup':
			return `<msup>${part('e')}${part('sup')}</msup>`;
		case 'sSub':
			return `<msub>${part('e')}${part('sub')}</msub>`;
		case 'sSubSup':
			return `<msubsup>${part('e')}${part('sub')}${part('sup')}</msubsup>`;
		case 'sPre':
			return `<mmultiscripts>${part('e')}<mprescripts/>${part('sub')}${part('sup')}</mmultiscripts>`;
		case 'rad':
			return childNamed(childNamed(element, 'deg'), 'r') && !isSwitchedOn(childNamed(properties, 'degHide'))
				? `<mroot>${part('e')}${part('deg')}</mroot>`
				: `<msqrt>${childrenOf(childNamed(element, 'e'))}</msqrt>`;
		case 'nary': {
			const char = charOf(properties, 'chr', '∫');
			const isStacked =
				attribute(childNamed(properties, 'limLoc'), 'val') === 'undOvr' ||
				(!/[∫∬∭∮]/.test(char) && attribute(childNamed(properties, 'limLoc'), 'val') !== 'subSup');
			const hasSub = !isSwitchedOn(childNamed(properties, 'subHide')) && childNamed(element, 'sub')?.children.length;
			const hasSup = !isSwitchedOn(childNamed(properties, 'supHide')) && childNamed(element, 'sup')?.children.length;
			const tags = isStacked ? ['munder', 'mover', 'munderover'] : ['msub', 'msup', 'msubsup'];
			const sign = operator(char, ' largeop="true" movablelimits="false"');
			return `${hasSub && hasSup ? `<${tags[2]}>${sign}${part('sub')}${part('sup')}</${tags[2]}>` : hasSub ? `<${tags[0]}>${sign}${part('sub')}</${tags[0]}>` : hasSup ? `<${tags[1]}>${sign}${part('sup')}</${tags[1]}>` : sign}${part('e')}`;
		}
		case 'd':
			return `<mrow>${operator(charOf(properties, 'begChr', '('), ' fence="true" stretchy="true"')}${childrenNamed(element, 'e')
				.map(rowOf)
				.join(
					operator(charOf(properties, 'sepChr', '|')),
				)}${operator(charOf(properties, 'endChr', ')'), ' fence="true" stretchy="true"')}</mrow>`;
		case 'func':
			return `${part('fName')}<mo>&#x2061;</mo>${part('e')}`;
		case 'limLow':
			return `<munder>${part('e')}${part('lim')}</munder>`;
		case 'limUpp':
			return `<mover>${part('e')}${part('lim')}</mover>`;
		case 'm':
			return `<mtable>${childrenNamed(element, 'mr')
				.map(
					matrixRow =>
						`<mtr>${childrenNamed(matrixRow, 'e')
							.map(cell => `<mtd>${childrenOf(cell)}</mtd>`)
							.join('')}</mtr>`,
				)
				.join('')}</mtable>`;
		case 'eqArr':
			return `<mtable columnalign="left">${childrenNamed(element, 'e')
				.map(line => `<mtr><mtd>${childrenOf(line)}</mtd></mtr>`)
				.join('')}</mtable>`;
		case 'acc':
			return `<mover accent="true">${part('e')}${operator(({ '\u0302': '^', '\u0303': '~', '\u0304': '¯', '\u0305': '¯', '\u0307': '˙', '\u0308': '¨', '\u20d7': '→' } as Record<string, string>)[charOf(properties, 'chr', '\u0302')] ?? charOf(properties, 'chr', '^'), ' stretchy="false"')}</mover>`;
		case 'bar':
			return attribute(childNamed(properties, 'pos'), 'val') === 'top'
				? `<mover>${part('e')}${operator('¯', ' stretchy="true"')}</mover>`
				: `<munder>${part('e')}${operator('_', ' stretchy="true"')}</munder>`;
		case 'groupChr':
			return `${attribute(childNamed(properties, 'pos'), 'val') === 'top' ? `<mover>${part('e')}${operator(charOf(properties, 'chr', '⏞'))}</mover>` : `<munder>${part('e')}${operator(charOf(properties, 'chr', '⏟'))}</munder>`}`;
		case 'oMathPara':
		case 'oMath':
		case 'box':
		case 'borderBox':
		case 'phant':
		case 'ins':
		case 'moveTo':
		case 'e':
			return localName(element) === 'box' || localName(element) === 'borderBox' || localName(element) === 'phant'
				? part('e')
				: childrenOf(element);
		default:
			return '';
	}
};

const NAMES: Record<string, string> = {
	alpha: 'α',
	beta: 'β',
	gamma: 'γ',
	delta: 'δ',
	epsilon: 'ε',
	zeta: 'ζ',
	eta: 'η',
	theta: 'θ',
	iota: 'ι',
	kappa: 'κ',
	lambda: 'λ',
	mu: 'μ',
	nu: 'ν',
	xi: 'ξ',
	pi: 'π',
	rho: 'ρ',
	sigma: 'σ',
	tau: 'τ',
	phi: 'φ',
	chi: 'χ',
	psi: 'ψ',
	omega: 'ω',
	Gamma: 'Γ',
	Delta: 'Δ',
	Theta: 'Θ',
	Lambda: 'Λ',
	Pi: 'Π',
	Sigma: 'Σ',
	Phi: 'Φ',
	Psi: 'Ψ',
	Omega: 'Ω',
	infinity: '∞',
	inf: '∞',
	partial: '∂',
	nabla: '∇',
	pm: '±',
	times: '×',
	cdot: '⋅',
	div: '÷',
	le: '≤',
	ge: '≥',
	ne: '≠',
	approx: '≈',
	equiv: '≡',
	in: '∈',
	subset: '⊂',
	cup: '∪',
	cap: '∩',
	to: '→',
	forall: '∀',
	exists: '∃',
};
const BIG_OPERATORS: Record<string, string> = { sum: '∑', prod: '∏', int: '∫', oint: '∮' };
/** An equation as people type one, for who reads it as text. */
export function untyped(xml: string): string {
	return textOfChildren(parseXml(xml));
}
const textOfChildren = (element: Xml | undefined): string => (element?.children ?? []).map(toText).join('');
const inBrackets = (element: Xml | undefined): string => {
	const text = textOfChildren(element).trim();
	return /^(\p{L}|[\p{N}.]+)$/u.test(text) ? text : `(${text})`;
};
const toText = (element: Xml): string => {
	const part = (name: string) => childNamed(element, name);
	const properties = childNamed(element, `${localName(element)}Pr`);
	const subText = () => (part('sub')?.children.length ? `_${inBrackets(part('sub'))}` : '');
	const supText = () => (part('sup')?.children.length ? `^${inBrackets(part('sup'))}` : '');
	switch (localName(element)) {
		case 'r':
			return childrenNamed(element, 't').map(textOf).join('');
		case 'f':
			return `${inBrackets(part('num'))}/${inBrackets(part('den'))}`;
		case 'sSup':
		case 'sSub':
		case 'sSubSup':
			return `${inBrackets(part('e'))}${subText()}${supText()}`;
		case 'rad': {
			const degree = part('deg')?.children.length ? textOfChildren(part('deg')) : '';
			const root = degree ? `root${/^\d+$/.test(degree) ? degree : `(${degree})`}` : 'sqrt';
			return `${root}(${textOfChildren(part('e'))})`;
		}
		case 'nary': {
			const char = attribute(childNamed(properties, 'chr'), 'val') ?? '∫';
			return `${Object.entries(BIG_OPERATORS).find(entry => entry[1] === char)?.[0] ?? char}${subText()}${supText()} ${textOfChildren(part('e'))}`;
		}
		case 'd':
			return `${attribute(childNamed(properties, 'begChr'), 'val') ?? '('}${childrenNamed(element, 'e').map(textOfChildren).join('|')}${attribute(childNamed(properties, 'endChr'), 'val') ?? ')'}`;
		case 'm':
			return `[${childrenNamed(element, 'mr')
				.map(matrixRow => childrenNamed(matrixRow, 'e').map(textOfChildren).join(', '))
				.join('; ')}]`;
		case 'eqArr':
			return childrenNamed(element, 'e').map(textOfChildren).join('; ');
		default:
			return /Pr$/.test(localName(element)) ? '' : textOfChildren(element);
	}
};

/** An equation from the way people type one: `x = (-b +- sqrt(b^2 - 4ac))/(2a)`, `sum_(i=1)^n i^2`. */
export const typedMath = (text: string): string =>
	`<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${new MathReader(text).readList()}</m:oMath>`;

const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const SIGNS: Record<string, string> = { '+-': '±', '<=': '≤', '>=': '≥', '!=': '≠', '->': '→', '*': '⋅', '-': '−' };
const ACCENTS: Record<string, string> = { vec: '\u20d7', hat: '\u0302', bar: '\u0305', dot: '\u0307' };
const runXml = (text: string, isPlain = false): string =>
	`<m:r>${isPlain ? '<m:rPr><m:sty m:val="p"/></m:rPr>' : ''}<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr><m:t xml:space="preserve">${escapeText(text)}</m:t></m:r>`;
const withoutBrackets = (xml: string): string => (/^<m:d><m:e>/.test(xml) ? xml.slice(10, -12) : xml);

/** Reads typed mathematics word by word and writes it as Word does. */
class MathReader {
	private readonly tokens: string[];
	private pos = 0;
	constructor(text: string) {
		this.tokens = text.match(/\\?[A-Za-z]+|\d+(?:\.\d+)?|\+-|<=|>=|!=|->|\s+|./gu) ?? [];
	}

	/** Everything up to a bracket, or to the end; `/` makes a fraction of what is on both sides of it. */
	readList(close?: string): string {
		let xml = '';
		for (;;) {
			this.skipSpace();
			if (this.pos >= this.tokens.length || this.tokens[this.pos] === close) {
				return xml;
			}
			let item = this.readScript();
			this.skipSpace();
			while (this.tokens[this.pos] === '/') {
				this.pos++;
				const denominator = this.readScript();
				item = `<m:f><m:num>${withoutBrackets(item)}</m:num><m:den>${withoutBrackets(denominator)}</m:den></m:f>`;
				this.skipSpace();
			}
			xml += item;
		}
	}
	private skipSpace(): void {
		while (/^\s/.test(this.tokens[this.pos] ?? '')) {
			this.pos++;
		}
	}
	/** One thing with what is written above and below at its end. */
	private readScript(): string {
		let xml = this.readAtom();
		for (;;) {
			const sign = this.tokens[this.pos];
			if (sign !== '^' && sign !== '_') {
				return xml;
			}
			this.pos++;
			const first = this.readArgument();
			const otherSign = sign === '^' ? '_' : '^';
			if (this.tokens[this.pos] === otherSign) {
				this.pos++;
				const second = this.readArgument();
				xml = `<m:sSubSup><m:e>${xml}</m:e><m:sub>${sign === '_' ? first : second}</m:sub><m:sup>${sign === '^' ? first : second}</m:sup></m:sSubSup>`;
			} else {
				xml =
					sign === '^'
						? `<m:sSup><m:e>${xml}</m:e><m:sup>${first}</m:sup></m:sSup>`
						: `<m:sSub><m:e>${xml}</m:e><m:sub>${first}</m:sub></m:sSub>`;
			}
		}
	}
	/** Something in brackets, or one thing; the brackets themselves are left out where they only hold together. */
	private readArgument(): string {
		this.skipSpace();
		const close = CLOSING[this.tokens[this.pos]];
		if (!close) {
			return this.readAtom();
		}
		this.pos++;
		return this.readUpTo(close);
	}
	private readUpTo(close: string): string {
		const content = this.readList(close);
		this.pos++;
		return content;
	}
	private readAtom(): string {
		this.skipSpace();
		const token = this.tokens[this.pos++];
		if (token === undefined) {
			return runXml('');
		}
		const close = CLOSING[token];
		if (close) {
			const content = this.readUpTo(close);
			return `<m:d>${token !== '(' ? `<m:dPr><m:begChr m:val="${token}"/><m:endChr m:val="${close}"/></m:dPr>` : ''}<m:e>${content}</m:e></m:d>`;
		}
		const word = token.replace(/^\\/, '');
		if (/^(sqrt|root|cbrt)$/.test(word)) {
			let degree = word === 'cbrt' ? runXml('3') : '';
			let content = this.readArgument();
			// `root3(x)` and `root(n)(x)`: what comes first says which root it is
			if (word === 'root' && this.tokens[this.pos] === '(') {
				degree = content;
				content = this.readArgument();
			}
			return `<m:rad><m:radPr>${degree ? '' : '<m:degHide m:val="1"/>'}</m:radPr><m:deg>${degree}</m:deg><m:e>${content}</m:e></m:rad>`;
		}
		if (BIG_OPERATORS[word]) {
			return this.readBigOperator(word);
		}
		if (FUNCTIONS.test(word)) {
			return runXml(word, true);
		}
		if (/^(vec|hat|bar|dot)$/.test(word) && (CLOSING[this.tokens[this.pos]] || token !== word)) {
			return `<m:acc><m:accPr><m:chr m:val="${ACCENTS[word]}"/></m:accPr><m:e>${this.readArgument()}</m:e></m:acc>`;
		}
		return runXml(NAMES[word] ?? SIGNS[token] ?? word);
	}
	/** A sum, a product or an integral with its bounds and what it is of. */
	private readBigOperator(word: string): string {
		let sub = '';
		let sup = '';
		for (let count = 0; count < 2; count++) {
			this.skipSpace();
			if (this.tokens[this.pos] === '_') {
				this.pos++;
				sub = this.readArgument();
			} else if (this.tokens[this.pos] === '^') {
				this.pos++;
				sup = this.readArgument();
			}
		}
		return `<m:nary><m:naryPr><m:chr m:val="${BIG_OPERATORS[word]}"/>${/int/.test(word) ? '<m:limLoc m:val="subSup"/>' : '<m:limLoc m:val="undOvr"/>'}${sub ? '' : '<m:subHide m:val="1"/>'}${sup ? '' : '<m:supHide m:val="1"/>'}</m:naryPr><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup><m:e>${this.readScript()}</m:e></m:nary>`;
	}
}
