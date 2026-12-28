import { Problem } from '../core/problem';
import { textOf } from '../core/xml';
import { DesignOp, holders, layouts, runDesign } from './design';
import { GraphOp, runGraph } from './graphs';
import { GridOp, runGrid } from './grid';
import { bodyAt, LetterOp, runsOf, ParaEdit, retext, RunEdit, runLetters, LetterLook } from './letters';
import { graft } from './clips';
import { dropShapes, ObjectOp, runObject, SlideClip } from './objects';
import {
	attribute,
	Deck,
	emu,
	escapeAttr,
	escapeText,
	freeId,
	HEAD,
	insert,
	childNamed,
	childrenNamed,
	localName,
	nextName,
	NS,
	numberAttribute,
	Patch,
	descendantAt,
	savePatch,
	rawOf,
	relationsOf,
	Slide,
	slideById,
	requireUsualPrefix,
	tagOf,
	shapeTree,
	TYPE,
	typeOf,
	withAttrs,
	Xml,
} from './parts';
import { runStage, StageOp } from './stage';

export type SlideOp =
	| ObjectOp
	| LetterOp
	| GridOp
	| GraphOp
	| DesignOp
	| StageOp
	| { t: 'drop'; s: number; ids: string[] }
	| { t: 'box'; s: number; x: number; y: number; w: number; h: number; text?: string; size?: number }
	| { t: 'order'; ids: number[]; before?: number }
	| { t: 'cut'; ids: number[] }
	| { t: 'twin'; id: number }
	| { t: 'slide'; after?: number; layout?: string }
	| { t: 'slides'; after?: number; clips: SlideClip[] }
	| { t: 'hide'; ids: number[]; on: boolean }
	| { t: 'notes'; s: number; text: string }
	| { t: 'replace'; find: string; put: string; exact?: boolean; ids?: number[] }
	| { t: 'many'; ops: SlideOp[] };

// --- slides ---

/** Charts and diagrams get a copy of their own, since one slide's may be changed without the other's; pictures and layouts are shared. */
function copyPart(deck: Deck, part: string, content?: string): string {
	const target = nextName(deck, part);
	const type = typeOf(deck, part);
	deck.pkg.set(target, content ?? deck.pkg.read(part));
	if (type) {
		deck.pkg.contentType(target, type);
	}
	const relationsPart = relationsOf(part);
	if (!deck.pkg.has(relationsPart)) {
		return target;
	}
	let text = deck.pkg.text(relationsPart);
	for (const [id, relation] of deck.pkg.relations(part)) {
		if (
			relation.external ||
			!/^(chart|chartEx|chartStyle|chartColorStyle|chartUserShapes|package|oleObject|diagram\w+|themeOverride|vmlDrawing|control|activeXControlBinary)$/.test(
				relation.type,
			)
		) {
			continue;
		}
		const source = deck.pkg.find(relation.target);
		if (!source) {
			continue;
		}
		const copy = copyPart(deck, source);
		text = text.replace(new RegExp(`(<(?:\\w+:)?Relationship\\s[^>]*?\\bId\\s*=\\s*["']${id}["'][^>]*>)`), element =>
			element.replace(/\bTarget\s*=\s*(?:"[^"]*"|'[^']*')/, () => `Target="/${escapeAttr(copy)}"`),
		);
	}
	deck.pkg.set(relationsOf(target), text);
	deck.pkg.unrelate(target, relation => /^(notesSlide|comments|modernComment|comment)$/.test(relation.type));
	return target;
}
const slideEntries = (deck: Deck): { id: number; raw: string }[] =>
	childrenNamed(childNamed(deck.xml(deck.main), 'sldIdLst'), 'sldId').map(entry => ({
		id: Number(/\sid\s*=\s*["'](\d+)/.exec(tagOf(entry))?.[1] ?? 0),
		raw: rawOf(entry),
	}));
/** Writes the list of slides, and keeps the sections in step: a slide that is new at its place joins the section of the one before it. */
function arrange(deck: Deck, entries: { id: number; raw: string }[], placed: ReadonlySet<number>): void {
	const root = deck.xml(deck.main);
	const slideList = childNamed(root, 'sldIdLst');
	const patch = new Patch(root.source);
	const listXml = entries.map(entry => entry.raw).join('');
	if (slideList) {
		patch.replace(slideList.start, slideList.end, `<${slideList.name}>${listXml}</${slideList.name}>`);
	} else {
		const after = childNamed(root, 'handoutMasterIdLst') ?? childNamed(root, 'notesMasterIdLst') ?? childNamed(root, 'sldMasterIdLst');
		if (!after) {
			throw new Problem('damaged');
		}
		patch.replace(after.end, after.end, `<p:sldIdLst>${listXml}</p:sldIdLst>`);
	}
	const sectionElements: Xml[] = [];
	const findSections = (element: Xml): void => {
		if (localName(element) === 'section') {
			sectionElements.push(element);
		} else {
			element.children.forEach(findSections);
		}
	};
	childrenNamed(root, 'extLst').forEach(findSections);
	if (sectionElements.length) {
		const sectionOf = new Map<number, number>();
		sectionElements.forEach((section, index) =>
			childrenNamed(childNamed(section, 'sldIdLst'), 'sldId').forEach(entry =>
				sectionOf.set(numberAttribute(entry, 'id') ?? 0, index),
			),
		);
		const slideIds: number[][] = sectionElements.map(() => []);
		entries.forEach((entry, index) => {
			let section = placed.has(entry.id) ? undefined : sectionOf.get(entry.id);
			if (section === undefined) {
				for (let before = index - 1; before >= 0 && section === undefined; before--) {
					section = sectionOf.get(entries[before].id);
				}
				for (let next = index + 1; next < entries.length && section === undefined; next++) {
					section = placed.has(entries[next].id) ? undefined : sectionOf.get(entries[next].id);
				}
				sectionOf.set(entry.id, section ?? 0);
			}
			slideIds[section ?? 0].push(entry.id);
		});
		sectionElements.forEach((section, index) => {
			const existing = childNamed(section, 'sldIdLst');
			const prefix = section.name.includes(':') ? section.name.slice(0, section.name.indexOf(':') + 1) : '';
			const xml = `<${prefix}sldIdLst>${slideIds[index].map(slideId => `<${prefix}sldId id="${slideId}"/>`).join('')}</${prefix}sldIdLst>`;
			if (existing) {
				patch.replace(existing.start, existing.end, xml);
			} else if (section.close > section.open) {
				patch.replace(section.open, section.open, xml);
			}
		});
	}
	savePatch(deck, deck.main, patch);
}
function enterSlide(deck: Deck, part: string, after: number | undefined): number {
	const relationId = deck.pkg.relate(deck.main, 'slide', part);
	const entries = slideEntries(deck);
	const id = Math.max(255, ...entries.map(entry => entry.id)) + 1;
	const position = after === undefined ? entries.length : entries.findIndex(entry => entry.id === after) + 1;
	entries.splice(position, 0, { id, raw: `<p:sldId id="${id}" r:id="${relationId}"/>` });
	arrange(deck, entries, new Set([id]));
	return id;
}

function removeSlides(deck: Deck, ids: number[]): void {
	const removed = deck.slides().filter(slide => ids.includes(slide.id));
	const remaining = deck.slides().filter(slide => !ids.includes(slide.id));
	if (!removed.length) {
		throw new Problem('notFound', 'slide');
	}
	if (!remaining.length) {
		throw new Problem('lastSlide');
	}
	const { pkg } = deck;
	const before = pkg.reachable();
	const parts = new Set(removed.map(slide => slide.part));
	const relationIds = [...pkg.relations(deck.main)]
		.filter(([, relation]) => relation.type === 'slide' && parts.has(pkg.find(relation.target) ?? ''))
		.map(([id]) => id);
	arrange(
		deck,
		slideEntries(deck).filter(entry => !ids.includes(entry.id)),
		new Set(),
	);
	const root = deck.xml(deck.main);
	const patch = new Patch(root.source);
	for (const show of childrenNamed(childNamed(root, 'custShowLst'), 'custShow')) {
		for (const shown of childrenNamed(childNamed(show, 'sldLst'), 'sld')) {
			if (relationIds.includes(attribute(shown, 'r:id') ?? '')) {
				patch.replace(shown.start, shown.end, '');
			}
		}
	}
	savePatch(deck, deck.main, patch);
	pkg.unrelate(deck.main, relation => relationIds.includes(relation.id));
	// links to a slide that is gone would lead nowhere
	for (const slide of remaining) {
		const deadIds = [...pkg.relations(slide.part)]
			.filter(([, relation]) => relation.type === 'slide' && parts.has(pkg.find(relation.target) ?? ''))
			.map(([id]) => id);
		if (!deadIds.length) {
			continue;
		}
		const slideRoot = deck.xml(slide.part);
		const slidePatch = new Patch(slideRoot.source);
		const dropLinks = (element: Xml): void => {
			if (/^hlink(Click|MouseOver|Hover)$/.test(localName(element)) && deadIds.includes(attribute(element, 'r:id') ?? '')) {
				slidePatch.replace(element.start, element.end, '');
				return;
			}
			element.children.forEach(dropLinks);
		};
		dropLinks(slideRoot);
		savePatch(deck, slide.part, slidePatch);
		pkg.unrelate(slide.part, relation => deadIds.includes(relation.id));
	}
	pkg.removeUnreachable(before);
}
function addSlide(deck: Deck, after: number | undefined, wanted: string | undefined): number {
	requireUsualPrefix(deck);
	const slides = deck.slides();
	const near = after === undefined ? slides[slides.length - 1] : slideById(deck, after);
	const known = layouts(deck, near);
	const current = near && deck.related(near.part, 'slideLayout');
	const nearLayout = known.find(layout => layout.part === current);
	const chosen = wanted
		? (known.find(layout => layout.name.toLowerCase() === wanted.toLowerCase()) ?? known.find(layout => layout.type === wanted))
		: nearLayout && !/^(title|secHead)$/.test(nearLayout.type)
			? nearLayout
			: (known.find(layout => layout.type === 'obj') ?? nearLayout ?? known[0]);
	if (!chosen) {
		throw new Problem('notFound', wanted ?? 'layout');
	}
	const part = nextName(deck, slides[0]?.part ?? 'ppt/slides/slide1.xml');
	deck.pkg.set(
		part,
		`${HEAD}<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${holders(deck, chosen.part)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
	);
	deck.pkg.contentType(part, `${TYPE}slide+xml`);
	deck.pkg.relate(part, 'slideLayout', chosen.part);
	return enterSlide(deck, part, near?.id);
}
export function setNotes(deck: Deck, slide: Slide, text: string): void {
	const paras = text.split(/\r\n?|\n/);
	let part = deck.related(slide.part, 'notesSlide');
	if (!part) {
		if (!text) {
			return;
		}
		requireUsualPrefix(deck);
		let master = deck.related(deck.main, 'notesMaster');
		const boxXml = (id: number, type: string, properties: string, tail: string) =>
			`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${type === 'sldImg' ? 'Slide Image' : 'Notes'}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}" idx="1"/></p:nvPr></p:nvSpPr>${properties}${tail}</p:sp>`;
		const slideTree = (content: string) =>
			`<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${content}</p:spTree></p:cSld>`;
		const emptyText = '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr/></a:p></p:txBody>';
		if (!master) {
			const slideMaster = deck.related(deck.main, 'slideMaster');
			const theme = slideMaster && deck.related(slideMaster, 'theme');
			if (!theme) {
				throw new Problem('damaged');
			}
			master = nextName(deck, 'ppt/notesMasters/notesMaster1.xml');
			const ownTheme = nextName(deck, theme);
			deck.pkg.set(ownTheme, deck.pkg.read(theme));
			deck.pkg.contentType(ownTheme, 'application/vnd.openxmlformats-officedocument.theme+xml');
			const placeXml = (x: number, y: number, w: number, h: number) =>
				`<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`;
			deck.pkg.set(
				master,
				`${HEAD}<p:notesMaster ${NS}>${slideTree(boxXml(2, 'sldImg', placeXml(685800, 1143000, 5486400, 3086100), '') + boxXml(3, 'body', placeXml(685800, 4400550, 5486400, 3600450), emptyText))}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/></p:notesMaster>`,
			);
			deck.pkg.contentType(master, `${TYPE}notesMaster+xml`);
			deck.pkg.relate(master, 'theme', ownTheme);
			const relationId = deck.pkg.relate(deck.main, 'notesMaster', master);
			const root = deck.xml(deck.main);
			const after = childNamed(root, 'sldMasterIdLst');
			if (!after) {
				throw new Problem('damaged');
			}
			savePatch(
				deck,
				deck.main,
				new Patch(root.source).replace(
					after.end,
					after.end,
					`<p:notesMasterIdLst><p:notesMasterId r:id="${relationId}"/></p:notesMasterIdLst>`,
				),
			);
		}
		part = nextName(deck, 'ppt/notesSlides/notesSlide1.xml');
		deck.pkg.set(
			part,
			`${HEAD}<p:notes ${NS}>${slideTree(boxXml(2, 'sldImg', '<p:spPr/>', '') + boxXml(3, 'body', '<p:spPr/>', emptyText))}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`,
		);
		deck.pkg.contentType(part, `${TYPE}notesSlide+xml`);
		deck.pkg.relate(part, 'notesMaster', master);
		deck.pkg.relate(part, 'slide', slide.part);
		deck.pkg.relate(slide.part, 'notesSlide', part);
	}
	const textBody = childNamed(deck.notesBox(part), 'txBody');
	if (!textBody) {
		throw new Problem('badEdit');
	}
	const existing = childrenNamed(textBody, 'p');
	const textOfPara = (para: Xml) =>
		runsOf(para)
			.map(run => (localName(run) === 'br' ? '\n' : textOf(childNamed(run, 't'))))
			.join(''); // lines that are as they were keep their looks
	const singleLines = existing.map(textOfPara).flatMap((text, index) => (text.split('\n').length > 1 ? [] : [{ t: text, i: index }]));
	let nextLine = 0;
	savePatch(
		deck,
		part,
		new Patch(textBody.source).replace(
			textBody.open,
			textBody.close,
			retext(
				textBody,
				paras.map((text, lineIndex): ParaEdit => {
					const match = singleLines.findIndex((line, index) => index >= nextLine && line.t === text);
					if (match >= 0 && text) {
						nextLine = match + 1;
						const index = singleLines[match].i;
						return {
							p: index,
							runs: runsOf(existing[index]).map((run, runIndex) =>
								localName(run) === 'r'
									? { k: `${index}.${runIndex}`, t: textOf(childNamed(run, 't')) }
									: { k: `${index}.${runIndex}`, keep: true as const },
							),
						};
					}
					const index = Math.min(lineIndex, existing.length - 1);
					const firstRun = existing[index] ? runsOf(existing[index]).findIndex(run => localName(run) === 'r') : -1;
					return { p: index, runs: text ? [{ ...(firstRun >= 0 ? { k: `${index}.${firstRun}` } : {}), t: text }] : [] };
				}),
			),
		),
	);
}

/** Slides that were copied, also from another file: they take the look of this one. */
function pasteSlides(deck: Deck, after: number | undefined, clips: SlideClip[]): number | undefined {
	requireUsualPrefix(deck);
	let last = after ?? deck.slides().at(-1)?.id;
	for (const clip of clips) {
		const near = last === undefined ? undefined : slideById(deck, last);
		const known = layouts(deck, near);
		const layout =
			known.find(other => other.name === clip.layout) ??
			known.find(other => other.type === clip.kind) ??
			known.find(other => other.type === 'obj') ??
			known[0];
		if (!layout) {
			throw new Problem('damaged');
		}
		const part = nextName(deck, 'ppt/slides/slide1.xml');
		deck.pkg.set(part, '');
		deck.pkg.contentType(part, `${TYPE}slide+xml`);
		deck.pkg.relate(part, 'slideLayout', layout.part);
		deck.pkg.set(part, graft(deck, part, clip.xml, clip.rels));
		last = enterSlide(deck, part, last);
		if (clip.notes) {
			setNotes(deck, slideById(deck, last), clip.notes);
		}
	}
	return last;
}

const escapePattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const pattern = (find: string, exact?: boolean): RegExp => new RegExp(escapePattern(find), exact ? 'gu' : 'giu');
/** Puts other words in place of some, also where they run over several stretches of text; the first one gives the look. */
function replaceText(deck: Deck, find: string, replacement: string, exact: boolean | undefined, ids: number[] | undefined): number {
	let count = 0;
	const wanted = pattern(find, exact);
	for (const slide of deck.slides()) {
		if (ids && !ids.includes(slide.id)) {
			continue;
		}
		const root = deck.xml(slide.part);
		const patch = new Patch(root.source);
		const search = (element: Xml): void => {
			if (localName(element) === 'AlternateContent') {
				return;
			}
			if (localName(element) !== 'txBody') {
				element.children.forEach(search);
				return;
			}
			for (const para of childrenNamed(element, 'p')) {
				const pieces = runsOf(para).map(run => ({
					e: localName(run) === 'r' ? childNamed(run, 't') : undefined,
					t: localName(run) === 'r' ? textOf(childNamed(run, 't')) : '\ufffc',
				}));
				const paraText = pieces.map(piece => piece.t).join('');
				const matches = [...paraText.matchAll(wanted)];
				if (!matches.length) {
					continue;
				}
				count += matches.length;
				let position = 0;
				for (const piece of pieces) {
					const start = position;
					const end = position + piece.t.length;
					position = end;
					if (!piece.e) {
						continue;
					}
					let text = '';
					let copied = start;
					for (const match of matches) {
						const matchStart = match.index;
						const matchEnd = matchStart + match[0].length;
						if (matchEnd <= start || matchStart >= end) {
							continue;
						}
						text += paraText.slice(copied, Math.max(copied, matchStart));
						if (matchStart >= start) {
							text += replacement;
						}
						copied = Math.min(end, matchEnd);
					}
					text += paraText.slice(copied, end);
					if (text !== piece.t) {
						const element = piece.e;
						patch.replace(element.start, element.end, `<${element.name}>${escapeText(text)}</${element.name}>`);
					}
				}
			}
		};
		const shapes = descendantAt(root, 'cSld', 'spTree');
		if (shapes) {
			search(shapes);
		}
		savePatch(deck, slide.part, patch);
	}
	return count;
}

/** Does an edit; gives the number of a slide it made, or how much was replaced. */
export function runOp(deck: Deck, op: SlideOp): number | undefined {
	switch (op.t) {
		case 'many': {
			let result: number | undefined;
			for (const inner of op.ops) {
				result = runOp(deck, inner) ?? result;
			}
			return result;
		}
		case 'words':
		case 'frame':
			runLetters(deck, op);
			return undefined;
		case 'table':
		case 'rows':
		case 'cols':
		case 'join':
		case 'part':
		case 'cells':
		case 'sizes':
		case 'tableLook':
			runGrid(deck, op);
			return undefined;
		case 'back':
		case 'layout':
		case 'theme':
		case 'slideSize':
		case 'footer':
		case 'sections':
			runDesign(deck, op);
			return undefined;
		case 'transition':
		case 'motion':
			runStage(deck, op);
			return undefined;
		case 'chart':
		case 'numbers':
		case 'graph':
			runGraph(deck, op);
			return undefined;
		case 'drop':
			dropShapes(deck, slideById(deck, op.s), op.ids);
			return undefined;
		case 'slides':
			return pasteSlides(deck, op.after, op.clips);
		case 'box': {
			requireUsualPrefix(deck);
			const target = slideById(deck, op.s);
			const id = freeId(shapeTree(deck, target));
			const size = op.size ? ` sz="${Math.round(op.size * 100)}"` : '';
			const lines = (op.text ?? '')
				.split(/\r\n?|\n/)
				.map(line => `<a:p>${line ? `<a:r><a:rPr${size}/><a:t>${escapeText(line)}</a:t></a:r>` : `<a:endParaRPr${size}/>`}</a:p>`)
				.join('');
			insert(
				deck,
				target,
				`<p:sp ${NS}><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(op.x)}" y="${emu(op.y)}"/><a:ext cx="${emu(op.w)}" cy="${emu(op.h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" rtlCol="0"><a:spAutoFit/></a:bodyPr><a:lstStyle/>${lines}</p:txBody></p:sp>`,
			);
			return undefined;
		}
		case 'order': {
			const entries = slideEntries(deck);
			const movedIds = new Set(op.ids);
			const moved = entries.filter(entry => movedIds.has(entry.id));
			const rest = entries.filter(entry => !movedIds.has(entry.id));
			const position = op.before === undefined ? rest.length : rest.findIndex(entry => entry.id === op.before);
			if (!moved.length || position < 0) {
				throw new Problem('notFound', 'slide');
			}
			arrange(deck, [...rest.slice(0, position), ...moved, ...rest.slice(position)], movedIds);
			return undefined;
		}
		case 'cut':
			removeSlides(deck, op.ids);
			return undefined;
		case 'slide':
			return addSlide(deck, op.after, op.layout);
		case 'twin': {
			requireUsualPrefix(deck);
			const source = slideById(deck, op.id);
			const notesPart = deck.related(source.part, 'notesSlide');
			const notes = notesPart ? deck.scene(source, 1).notes : '';
			const id = enterSlide(deck, copyPart(deck, source.part), source.id);
			if (notes) {
				setNotes(deck, slideById(deck, id), notes);
			}
			return id;
		}
		case 'hide':
			for (const id of op.ids) {
				const target = slideById(deck, id);
				const root = deck.xml(target.part);
				savePatch(
					deck,
					target.part,
					new Patch(root.source).replace(root.start, root.open, withAttrs(tagOf(root), { show: op.on ? 0 : undefined })),
				);
			}
			return undefined;
		case 'notes':
			setNotes(deck, slideById(deck, op.s), op.text);
			return undefined;
		case 'replace': {
			const count = replaceText(deck, op.find, op.put, op.exact, op.ids);
			if (!count) {
				throw new Problem('notFound', op.find);
			}
			return count;
		}
		default:
			runObject(deck, op);
			return undefined;
	}
}
export { bodyAt, layouts };
export type { ParaEdit, RunEdit, LetterLook };
