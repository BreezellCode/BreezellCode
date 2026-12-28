import { Problem } from '../core/problem';
import { textOf } from '../core/xml';
import {
	attribute,
	emptyElement,
	colorXml,
	Deck,
	emu,
	escapeAttr,
	escapeText,
	Ink,
	childNamed,
	childrenNamed,
	linkXml,
	localName,
	ORDER,
	parseXml,
	Patch,
	descendantAt,
	prefixOf,
	savePatch,
	rawOf,
	Slide,
	slideById,
	tagOf,
	shapeElement,
	tidily,
	withAttrs,
	withKids,
	Xml,
} from './parts';

/** What is asked of letters; what is not named stays, and null goes back to what the style gives. */
export interface LetterLook {
	b?: boolean;
	i?: boolean;
	u?: boolean;
	x?: boolean;
	s?: number;
	c?: Ink | null;
	/** The font. */
	f?: string | null;
	r?: 'super' | 'sub' | null;
	/** A colour behind the letters. */
	hl?: string | null;
	/** Where a click leads. */
	a?: string | null;
}
/** A stretch of text as it shall be: `k` names the one of the file whose look and extras it keeps. */
export interface RunEdit {
	k?: string;
	t?: string;
	br?: true;
	keep?: true;
	set?: LetterLook;
}
export interface ParaEdit {
	/** The paragraph it comes from. */
	p: number;
	lvl?: number;
	al?: string;
	/** A mark in front of it: none, a sign, or a way of counting such as `#arabicPeriod`. */
	bu?: string;
	/** Height of a line, in lines. */
	ls?: number;
	/** Space before and after, in points. */
	sb?: number;
	sa?: number;
	runs: RunEdit[];
}
export type LetterOp =
	| {
			t: 'words';
			s: number;
			at: string;
			paras: ParaEdit[];
			/** The new height of a box that grows. */
			h?: number;
			/** How much smaller letters and lines are, so that they fit. */
			fit?: [number, number];
	  }
	| {
			t: 'frame';
			s: number;
			at: string;
			anchor?: 'top' | 'middle' | 'bottom';
			fit?: 'none' | 'shrink' | 'grow';
			cols?: number;
			ins?: [number, number, number, number];
			wrap?: boolean;
			vert?: string;
	  };

export const runsOf = (para: Xml): Xml[] => para.children.filter(child => !/^(pPr|endParaRPr)$/.test(localName(child)));
function lettersXml(
	element: Xml | undefined,
	asked: LetterLook | undefined,
	prefix: string,
	name = 'rPr',
	link?: (to: string) => string,
): string {
	const look = asked ?? {};
	const children: Record<string, string | undefined> = {};
	const attrs = {
		err: undefined,
		...(look.b !== undefined ? { b: look.b ? 1 : 0 } : {}),
		...(look.i !== undefined ? { i: look.i ? 1 : 0 } : {}),
		...(look.u !== undefined ? { u: look.u ? 'sng' : 'none' } : {}),
		...(look.x !== undefined ? { strike: look.x ? 'sngStrike' : 'noStrike' } : {}),
		...(look.r !== undefined ? { baseline: look.r === 'super' ? 30000 : look.r === 'sub' ? -25000 : 0 } : {}),
		...(look.s !== undefined ? { sz: Math.round(Math.min(4000, Math.max(1, look.s)) * 100) } : {}),
	};
	if (look.c !== undefined) {
		children.solidFill = look.c ? `<${prefix}solidFill>${colorXml(look.c, 0, prefix)}</${prefix}solidFill>` : undefined;
	}
	if (look.hl !== undefined) {
		children.highlight = look.hl ? `<${prefix}highlight>${colorXml(look.hl, 0, prefix)}</${prefix}highlight>` : undefined;
	}
	if (look.f !== undefined) {
		for (const script of ['latin', 'ea', 'cs']) {
			children[script] = look.f ? `<${prefix}${script} typeface="${escapeAttr(look.f)}"/>` : undefined;
		}
	}
	if (look.a !== undefined && name === 'rPr') {
		children.hlinkClick = look.a && link ? link(look.a).replace('<a:', `<${prefix}`) : undefined;
	}
	return withKids(element ?? emptyElement(`${prefix}${name}`), ORDER.r, children, attrs, `${prefix}${name}`);
}
/** The description of a paragraph with what is asked for. */
function paraXml(properties: Xml | undefined, edit: ParaEdit, prefix: string): string {
	const children: Record<string, string | undefined> = {};
	const attrs: Record<string, string | number | undefined> = {};
	if (edit.lvl !== undefined) {
		attrs.lvl = edit.lvl || undefined;
	}
	if (edit.al !== undefined) {
		attrs.algn = ({ left: 'l', center: 'ctr', right: 'r', justify: 'just' } as Record<string, string>)[edit.al];
	}
	const setSpace = (name: string, points: number) => {
		children[name] = `<${prefix}${name}><${prefix}spcPts val="${Math.round(Math.max(0, points) * 100)}"/></${prefix}${name}>`;
	};
	if (edit.ls !== undefined) {
		children.lnSpc = `<${prefix}lnSpc><${prefix}spcPct val="${Math.round(Math.max(0.1, edit.ls) * 100000)}"/></${prefix}lnSpc>`;
	}
	if (edit.sb !== undefined) {
		setSpace('spcBef', edit.sb);
	}
	if (edit.sa !== undefined) {
		setSpace('spcAft', edit.sa);
	}
	if (edit.bu !== undefined) {
		const level = edit.lvl ?? Number(attribute(properties, 'lvl') ?? 0);
		if (!edit.bu || edit.bu === 'none') {
			children.buNone = `<${prefix}buNone/>`;
			children.buFont = undefined;
			attrs.marL = level ? 457200 * level : 0;
			attrs.indent = 0;
		} else {
			const isCounted = edit.bu.startsWith('#');
			children.buNone = isCounted
				? `<${prefix}buAutoNum type="${escapeAttr(edit.bu.slice(1))}"/>`
				: `<${prefix}buChar char="${escapeAttr(edit.bu)}"/>`;
			children.buFont = `<${prefix}buFont typeface="${isCounted ? '+mj-lt' : 'Arial'}"/>`;
			const step = isCounted ? 457200 : 285750;
			attrs.marL = 457200 * level + step;
			attrs.indent = -step;
		}
	}
	return withKids(properties ?? emptyElement(`${prefix}pPr`), ORDER.p, children, attrs, `${prefix}pPr`);
}
const keepsParaLook = (edit: ParaEdit): boolean =>
	edit.lvl === undefined &&
	edit.al === undefined &&
	edit.bu === undefined &&
	edit.ls === undefined &&
	edit.sb === undefined &&
	edit.sa === undefined;
/** The inside of a text body with these paragraphs. Paragraphs and stretches that are as they were are copied as they are. */
export function retext(textBody: Xml, paras: ParaEdit[], link?: (to: string) => string): string {
	const sources = childrenNamed(textBody, 'p');
	const prefix = prefixOf(textBody.children[0]);
	const runOf = (key: string | undefined): Xml | undefined => {
		const [paraIndex, runIndex] = (key ?? '').split('.').map(Number);
		const para = sources[paraIndex];
		return para && runsOf(para)[runIndex];
	};
	const lookOf = (run: Xml | undefined) => childNamed(run, 'rPr');
	const writePara = (edit: ParaEdit): string => {
		const source = sources[edit.p] as Xml | undefined;
		const runs = source ? runsOf(source) : [];
		const properties = childNamed(source, 'pPr');
		const endLook = childNamed(source, 'endParaRPr');
		if (
			source &&
			keepsParaLook(edit) &&
			edit.runs.length === runs.length &&
			edit.runs.every(
				(run, index) =>
					run.k === `${edit.p}.${index}` && !run.set && (run.keep || run.br || run.t === textOf(childNamed(runs[index], 't'))),
			)
		) {
			return rawOf(source);
		}
		const head = keepsParaLook(edit) ? (properties ? rawOf(properties) : '') : paraXml(properties, edit, prefix);
		let nearLook: Xml | undefined = lookOf(runs.find(run => lookOf(run))) ?? endLook;
		const withoutLink = (look: Xml | undefined) =>
			look && childNamed(look, 'hlinkClick') ? parseXml(withKids(look, ORDER.r, { hlinkClick: undefined })).children[0] : look;
		const inner = edit.runs
			.map(run => {
				const before = runOf(run.k);
				if (run.keep) {
					return before ? rawOf(before) : '';
				}
				if (run.br) {
					return before && localName(before) === 'br'
						? rawOf(before)
						: nearLook
							? `<${prefix}br>${lettersXml(withoutLink(nearLook), undefined, prefix)}</${prefix}br>`
							: `<${prefix}br/>`;
				}
				const text = run.t ?? '';
				if (!text) {
					return '';
				}
				const runLook = before ? lookOf(before) : withoutLink(nearLook);
				nearLook = runLook ?? nearLook;
				if (before && localName(before) === 'r' && !run.set && text === textOf(childNamed(before, 't'))) {
					return rawOf(before);
				}
				const lookXml = runLook || run.set ? lettersXml(runLook, run.set, prefix, 'rPr', link) : '';
				return text
					.split(/\r\n?|[\n\v]/)
					.map(line => (line ? `<${prefix}r>${lookXml}<${prefix}t>${escapeText(line)}</${prefix}t></${prefix}r>` : ''))
					.join(`<${prefix}br>${lookXml}</${prefix}br>`);
			})
			.join('');
		const lastRun = [...edit.runs].reverse().find(run => run.set || run.k);
		const tail =
			endLook && inner
				? rawOf(endLook)
				: lettersXml(
						withoutLink(endLook ?? lookOf(runOf(lastRun?.k)) ?? nearLook),
						inner ? undefined : lastRun?.set,
						prefix,
						'endParaRPr',
					);
		return `<${prefix}p>${head}${inner}${endLook || !inner ? tail : ''}</${prefix}p>`;
	};
	return (
		textBody.children
			.filter(child => localName(child) !== 'p')
			.map(rawOf)
			.join('') + (paras.length ? paras : [{ p: 0, runs: [] }]).map(writePara).join('')
	);
}
/** The text body at a place, or where one can be put. */
export function bodyAt(deck: Deck, slide: Slide, at: string): { tb?: Xml; e: Xml } {
	const [id, cell] = at.split('/');
	const element = shapeElement(deck, slide, id);
	if (!cell) {
		if (localName(element) !== 'sp') {
			throw new Problem('badEdit');
		}
		return { tb: childNamed(element, 'txBody'), e: element };
	}
	const [row, col] = cell.split(',').map(Number);
	const cellElement = childrenNamed(childrenNamed(descendantAt(element, 'graphic', 'graphicData', 'tbl'), 'tr')[row], 'tc')[col];
	if (!cellElement) {
		throw new Problem('badEdit');
	}
	return { tb: childNamed(cellElement, 'txBody'), e: cellElement };
}

function setWords(deck: Deck, op: LetterOp & { t: 'words' }): void {
	const target = slideById(deck, op.s);
	tidily(deck, target.part, () => {
		const { tb: textBody, e: owner } = bodyAt(deck, target, op.at);
		const patch = new Patch(owner.source);
		const isCell = op.at.includes('/');
		const links = new Map<string, string>();
		const linkFor = (address: string) => {
			let xml = links.get(address);
			if (!xml) {
				links.set(address, (xml = linkXml(deck, target.part, address)));
			}
			return xml;
		};
		if (textBody) {
			let inner = retext(textBody, op.paras, linkFor);
			const bodyProperties = childNamed(textBody, 'bodyPr');
			if (op.fit && bodyProperties) {
				const written = rawOf(bodyProperties);
				const autofit = childNamed(bodyProperties, 'normAutofit');
				inner = inner.replace(written, () =>
					withKids(bodyProperties, ORDER.body, {
						normAutofit:
							op.fit![0] >= 1 && !op.fit![1]
								? `<${prefixOf(autofit)}normAutofit/>`
								: `<${prefixOf(autofit)}normAutofit${op.fit![0] < 1 ? ` fontScale="${Math.round(op.fit![0] * 100000)}"` : ''}${op.fit![1] ? ` lnSpcReduction="${Math.round(op.fit![1] * 100000)}"` : ''}/>`,
					}),
				);
			}
			patch.replace(textBody.start, textBody.end, `${tagOf(textBody).replace(/\s*\/>$/, '>')}${inner}</${textBody.name}>`);
		} else {
			const previous = childNamed(owner, 'style') ?? childNamed(owner, 'spPr');
			if (!previous || isCell) {
				throw new Problem('badEdit');
			}
			const empty = parseXml('<p:txBody><a:bodyPr rtlCol="0" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/></a:p></p:txBody>')
				.children[0];
			patch.replace(previous.end, previous.end, `<p:txBody>${retext(empty, op.paras, linkFor)}</p:txBody>`);
		}
		if (op.h && !isCell) {
			const extent = descendantAt(owner, 'spPr', 'xfrm', 'ext');
			if (extent) {
				patch.replace(extent.start, extent.open, withAttrs(tagOf(extent), { cy: emu(op.h) }));
			}
		}
		savePatch(deck, target.part, patch);
	});
}
/** How a text lies in its box, or in its cell. */
function setFrame(deck: Deck, op: LetterOp & { t: 'frame' }): void {
	const target = slideById(deck, op.s);
	const { tb: textBody, e: owner } = bodyAt(deck, target, op.at);
	const anchors = { top: 't', middle: 'ctr', bottom: 'b' };
	const patch = new Patch(owner.source);
	if (op.at.includes('/')) {
		const properties = childNamed(owner, 'tcPr');
		const attrs = {
			...(op.anchor ? { anchor: anchors[op.anchor] } : {}),
			...(op.vert !== undefined ? { vert: op.vert === 'horz' ? undefined : op.vert } : {}),
			...(op.ins ? { marL: emu(op.ins[0]), marT: emu(op.ins[1]), marR: emu(op.ins[2]), marB: emu(op.ins[3]) } : {}),
		};
		if (properties) {
			patch.replace(properties.start, properties.open, withAttrs(tagOf(properties), attrs));
		} else {
			patch.replace(owner.close, owner.close, withAttrs('<a:tcPr/>', attrs));
		}
		savePatch(deck, target.part, patch);
		return;
	}
	const bodyProperties = childNamed(textBody, 'bodyPr');
	if (!bodyProperties) {
		throw new Problem('badEdit');
	}
	const prefix = prefixOf(bodyProperties, 'a:') === 'p:' ? 'a:' : prefixOf(bodyProperties);
	patch.replace(
		bodyProperties.start,
		bodyProperties.end,
		withKids(
			bodyProperties,
			ORDER.body,
			op.fit ? { normAutofit: `<${prefix}${{ none: 'noAutofit', shrink: 'normAutofit', grow: 'spAutoFit' }[op.fit]}/>` } : {},
			{
				...(op.anchor ? { anchor: anchors[op.anchor] } : {}),
				...(op.cols !== undefined
					? {
							numCol: op.cols > 1 ? Math.min(16, op.cols) : undefined,
							spcCol: op.cols > 1 ? (attribute(bodyProperties, 'spcCol') ?? 180000) : undefined,
						}
					: {}),
				...(op.wrap !== undefined ? { wrap: op.wrap ? 'square' : 'none' } : {}),
				...(op.vert !== undefined ? { vert: op.vert === 'horz' ? undefined : op.vert } : {}),
				...(op.ins ? { lIns: emu(op.ins[0]), tIns: emu(op.ins[1]), rIns: emu(op.ins[2]), bIns: emu(op.ins[3]) } : {}),
			},
		),
	);
	savePatch(deck, target.part, patch);
}
export const runLetters = (deck: Deck, op: LetterOp): void => {
	if (op.t === 'words') {
		setWords(deck, op);
	} else {
		setFrame(deck, op);
	}
};
