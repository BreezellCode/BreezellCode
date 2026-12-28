import { Problem } from '../core/problem';
import type { Turn } from './motion';
import {
	attribute,
	Deck,
	idOf,
	childNamed,
	childrenNamed,
	localName,
	numberAttribute,
	ORDER,
	parseXml,
	Patch,
	descendantAt,
	savePatch,
	rawOf,
	Slide,
	slideById,
	tagOf,
	tidily,
	shapeTree,
	walk,
	withAttrs,
	withKids,
	Xml,
} from './parts';

export type Start = 'click' | 'with' | 'after';
/** An effect of the list: one that is there already by its number, or a new one of a shape. */
export interface EffectEdit {
	k?: number;
	i?: number;
	cls?: 'entr' | 'emph' | 'exit' | 'path';
	kind?: string;
	dir?: 'l' | 'r' | 'u' | 'd';
	/** One paragraph after the other. */
	paras?: boolean;
	start?: Start;
	ms?: number;
	delay?: number;
}
export type StageOp = { t: 'transition'; ids: number[]; turn: Turn | null } | { t: 'motion'; s: number; list: EffectEdit[] };
export interface EffectInfo {
	k: number;
	i: number;
	cls: string;
	kind: string;
	start: Start;
	ms: number;
	delay: number;
	p?: number;
}

const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const P14 = 'http://schemas.microsoft.com/office/powerpoint/2010/main';
function turnEffectXml({ k: kind, dir }: Turn): string {
	const from = dir || 'l';
	const effects: Record<string, string> = {
		fade: '<p:fade/>',
		black: '<p:fade thruBlk="1"/>',
		cut: '<p:cut/>',
		push: `<p:push dir="${from}"/>`,
		wipe: `<p:wipe dir="${from}"/>`,
		cover: `<p:cover dir="${from}"/>`,
		pull: `<p:pull dir="${from}"/>`,
		zoom: `<p:zoom${dir ? ` dir="${dir}"` : ''}/>`,
		split: `<p:split orient="${dir?.[0] === 'h' ? 'horz' : 'vert'}" dir="${dir?.endsWith('in') ? 'in' : 'out'}"/>`,
	};
	return effects[kind] ?? '';
}
/** Newer programs read the exact time, the others a rough one. */
function turnXml(turn: Turn, soundXml: string): string | undefined {
	const attributes = `${turn.still ? ' advClick="0"' : ''}${turn.after !== undefined ? ` advTm="${Math.round(turn.after)}"` : ''}`;
	if (turn.k === 'none') {
		return attributes ? `<p:transition${attributes}/>` : undefined;
	}
	const speed = turn.ms > 750 ? 'slow' : turn.ms > 500 ? 'med' : 'fast';
	const [effect, plainEffect] =
		turn.k === 'flip' ? [`<p14:flip dir="${turn.dir === 'r' ? 'r' : 'l'}"/>`, '<p:fade/>'] : [turnEffectXml(turn), turnEffectXml(turn)];
	return `<mc:AlternateContent xmlns:mc="${MC}"><mc:Choice xmlns:p14="${P14}" Requires="p14"><p:transition spd="${speed}" p14:dur="${Math.round(turn.ms)}"${attributes}>${effect}${soundXml}</p:transition></mc:Choice><mc:Fallback><p:transition spd="${speed}"${attributes}>${plainEffect}${soundXml}</p:transition></mc:Fallback></mc:AlternateContent>`;
}
/** How a slide comes on. */
export function setTurn(deck: Deck, slide: Slide, turn: Turn | null): void {
	tidily(deck, slide.part, () => {
		const root = deck.xml(slide.part);
		const sound = childNamed(
			[...walk(root)].find(element => localName(element) === 'transition'),
			'sndAc',
		);
		const xml = turn ? turnXml(turn, sound ? rawOf(sound) : '') : undefined;
		const patch = new Patch(root.source);
		const formers = root.children.filter(
			element =>
				localName(element) === 'transition' ||
				(localName(element) === 'AlternateContent' && [...walk(element)].some(inner => localName(inner) === 'transition')),
		);
		formers.forEach(element => patch.replace(element.start, element.end, ''));
		if (xml) {
			const after = childNamed(root, 'clrMapOvr') ?? childNamed(root, 'cSld')!;
			patch.replace(after.end, after.end, xml);
		}
		savePatch(deck, slide.part, patch);
	});
}

// --- animations: the list as it is seen, and written back ---

const KINDS: Record<string, number> = {
	appear: 1,
	fly: 2,
	fade: 10,
	wipe: 22,
	zoom: 23,
	float: 42,
	spin: 8,
	grow: 6,
	pulse: 26,
	l: 35,
	r: 63,
	u: 64,
	d: 42,
};
const SIDES = { l: 8, r: 2, u: 1, d: 4 };
const mainSequence = (root: Xml): Xml | undefined =>
	[...walk(childNamed(root, 'timing') ?? root)].find(
		element => localName(element) === 'seq' && attribute(childNamed(element, 'cTn'), 'nodeType') === 'mainSeq',
	);
const isEffect = (element: Xml): boolean =>
	localName(element) === 'par' &&
	(attribute(childNamed(element, 'cTn'), 'presetClass') !== undefined ||
		/^(click|with|after)Effect$/.test(attribute(childNamed(element, 'cTn'), 'nodeType') ?? ''));
function effectElements(root: Xml): Xml[] {
	const found: Xml[] = [];
	const collect = (element: Xml): void => {
		for (const child of element.children) {
			if (isEffect(child)) {
				found.push(child);
			} else {
				collect(child);
			}
		}
	};
	const sequence = mainSequence(root);
	if (sequence) {
		collect(sequence);
	}
	return found;
}
const conditionOf = (timeNode: Xml | undefined): Xml | undefined => childrenNamed(childNamed(timeNode, 'stCondLst'), 'cond')[0];
const delayOf = (timeNode: Xml | undefined): number => Number(attribute(conditionOf(timeNode), 'delay')) || 0;
const durationOf = (effect: Xml): number => {
	let ms = 0;
	for (const element of walk(effect)) {
		if (localName(element) === 'cTn' && element !== childNamed(effect, 'cTn')) {
			const duration = Number(attribute(element, 'dur'));
			if (Number.isFinite(duration)) {
				ms = Math.max(ms, duration + delayOf(element));
			}
		}
	}
	return ms;
};
const startOf = (effect: Xml): Start => {
	const nodeType = attribute(childNamed(effect, 'cTn'), 'nodeType') ?? '';
	return nodeType.startsWith('with') ? 'with' : nodeType.startsWith('after') ? 'after' : 'click';
};
/** The animations of a slide in their order. */
export function effectsOf(deck: Deck, slide: Slide): EffectInfo[] {
	return effectElements(deck.xml(slide.part)).map((effect, index): EffectInfo => {
		const timeNode = childNamed(effect, 'cTn');
		const presetId = numberAttribute(timeNode, 'presetID') ?? 0;
		const cls = attribute(timeNode, 'presetClass') ?? 'verb';
		const target = [...walk(effect)].find(element => localName(element) === 'spTgt');
		const range = descendantAt(target, 'txEl', 'pRg');
		const kind =
			Object.entries(KINDS).find(
				([name, preset]) =>
					preset === presetId && (cls === 'path') === (name.length === 1) && !(name === 'float' && cls === 'emph'),
			)?.[0] ?? 'other';
		return {
			k: index,
			i: numberAttribute(target, 'spid') ?? 0,
			cls,
			kind,
			start: startOf(effect),
			ms: durationOf(effect),
			delay: delayOf(timeNode),
			...(range ? { p: numberAttribute(range, 'st') ?? 0 } : {}),
		};
	});
}

/** A new effect as PowerPoint would write it. */
function effectXml(effect: EffectEdit, para: number | undefined): string {
	const { cls = 'entr', kind = 'fade', dir = kind === 'wipe' ? 'l' : 'd' } = effect;
	const ms = Math.max(1, Math.round(effect.ms ?? 500));
	const targetXml = `<p:tgtEl><p:spTgt spid="${effect.i}"${para === undefined ? '/>' : `><p:txEl><p:pRg st="${para}" end="${para}"/></p:txEl></p:spTgt>`}</p:tgtEl>`;
	const isExit = cls === 'exit';
	const attributeNames = (names: string) =>
		`<p:attrNameLst>${names
			.split(' ')
			.map(attribute => `<p:attrName>${attribute}</p:attrName>`)
			.join('')}</p:attrNameLst>`;
	const setXml = (visibility: string, delay: number) =>
		`<p:set><p:cBhvr><p:cTn dur="1" fill="hold"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst></p:cTn>${targetXml}${attributeNames('style.visibility')}</p:cBhvr><p:to><p:strVal val="${visibility}"/></p:to></p:set>`;
	const animXml = (attribute: string, from: string, to: string) =>
		`<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn dur="${ms}" fill="hold"/>${targetXml}${attributeNames(attribute)}</p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${isExit ? to : from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${isExit ? from : to}"/></p:val></p:tav></p:tavLst></p:anim>`;
	const filterXml = (filter: string) =>
		`<p:animEffect transition="${isExit ? 'out' : 'in'}" filter="${filter}"><p:cBhvr><p:cTn dur="${ms}"/>${targetXml}</p:cBhvr></p:animEffect>`;
	const timeNodeXml = (duration: string) => `<p:cTn dur="${duration}" fill="hold"/>${targetXml}`;
	let body = '';
	let subtype = 0;
	let presetId = KINDS[kind] ?? 10;
	if (cls === 'path') {
		const target = { l: '-0.25 0', r: '0.25 0', u: '0 -0.25', d: '0 0.25' }[dir];
		presetId = KINDS[dir];
		body = `<p:animMotion origin="layout" path="M 0 0 L ${target} E" pathEditMode="relative" ptsTypes=""><p:cBhvr><p:cTn dur="${ms}" fill="hold"/>${targetXml}${attributeNames('ppt_x ppt_y')}</p:cBhvr></p:animMotion>`;
	} else if (cls === 'emph') {
		body =
			kind === 'spin'
				? `<p:animRot by="21600000"><p:cBhvr>${timeNodeXml(String(ms))}${attributeNames('r')}</p:cBhvr></p:animRot>`
				: kind === 'pulse'
					? `<p:animScale><p:cBhvr><p:cTn dur="${Math.round(ms / 2)}" autoRev="1" fill="hold"/>${targetXml}</p:cBhvr><p:by x="105000" y="105000"/></p:animScale>`
					: `<p:animScale><p:cBhvr>${timeNodeXml(String(ms))}</p:cBhvr><p:by x="150000" y="150000"/></p:animScale>`;
	} else {
		switch (kind) {
			case 'appear':
				break;
			case 'fly':
				subtype = SIDES[dir];
				body =
					animXml('ppt_x', dir === 'l' ? '0-#ppt_w/2' : dir === 'r' ? '1+#ppt_w/2' : '#ppt_x', '#ppt_x') +
					animXml('ppt_y', dir === 'u' ? '0-#ppt_h/2' : dir === 'd' ? '1+#ppt_h/2' : '#ppt_y', '#ppt_y');
				break;
			case 'wipe':
				subtype = SIDES[dir];
				body = filterXml(`wipe(${{ l: 'left', r: 'right', u: 'up', d: 'down' }[dir]})`);
				break;
			case 'zoom':
				subtype = isExit ? 32 : 16;
				body = animXml('ppt_w', '0', '#ppt_w') + animXml('ppt_h', '0', '#ppt_h') + filterXml('fade');
				break;
			case 'float':
				body = filterXml('fade') + animXml('ppt_x', '#ppt_x', '#ppt_x') + animXml('ppt_y', '#ppt_y+.1', '#ppt_y');
				break;
			default:
				body = filterXml('fade');
		}
		body = isExit ? body + setXml('hidden', kind === 'appear' ? 0 : ms - 1) : setXml('visible', 0) + body;
	}
	return `<p:par><p:cTn id="0" presetID="${presetId}" presetClass="${cls}" presetSubtype="${subtype}"${cls === 'path' ? ' accel="50000" decel="50000"' : ''} fill="hold"${para === undefined ? ' grpId="0"' : ''} nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${body}</p:childTnLst></p:cTn></p:par>`;
}

/** An effect on its way into the file. */
interface Entry {
	xml: string;
	start: Start;
	ms: number;
	delay: number;
}
function changedEffect(effect: Xml, edit: EffectEdit): Entry {
	const duration = durationOf(effect);
	return {
		xml: edit.ms !== undefined && duration > 1 && edit.ms !== duration ? stretched(effect, duration, edit.ms) : rawOf(effect),
		start: edit.start ?? startOf(effect),
		ms: edit.ms ?? duration,
		delay: edit.delay ?? delayOf(childNamed(effect, 'cTn')),
	};
}
/** An effect with all the times in it made longer or shorter alike. */
function stretched(effect: Xml, duration: number, ms: number): string {
	const patch = new Patch(effect.source);
	for (const element of walk(effect)) {
		if (localName(element) !== 'cTn' || element === childNamed(effect, 'cTn')) {
			continue;
		}
		const innerDuration = Number(attribute(element, 'dur'));
		const condition = conditionOf(element);
		const innerDelay = Number(attribute(condition, 'delay'));
		if (innerDuration > 1) {
			const dur = Math.max(1, Math.round((innerDuration * ms) / duration));
			patch.replace(element.start, element.open, withAttrs(tagOf(element), { dur }));
		}
		if (condition && innerDelay > 0) {
			const delay = Math.max(0, Math.round(((innerDelay + 1) * ms) / duration) - 1);
			patch.replace(condition.start, condition.open, withAttrs(tagOf(condition), { delay }));
		}
	}
	const changed = patch.apply();
	return changed.slice(effect.start, effect.end + changed.length - effect.source.length);
}
const parasWithText = (shape: Xml): number[] =>
	childrenNamed(childNamed(shape, 'txBody'), 'p').flatMap((para, index) => (childrenNamed(para, 'r').length ? [index] : []));
/** One effect for the shape, or one for each of its paragraphs. */
const newEffects = (edit: EffectEdit, paras: number[]): Entry[] =>
	(paras.length ? paras : [undefined]).map((para, index) => ({
		xml: effectXml(edit, para),
		start: index && edit.start !== 'after' ? 'click' : (edit.start ?? 'click'),
		ms: edit.kind === 'appear' ? 1 : (edit.ms ?? 500),
		delay: edit.delay ?? 0,
	}));

/** What one click starts: rows that follow each other, with the effects of a row beginning together. */
interface Click {
	auto: boolean;
	rows: { at: number; end: number; xml: string[] }[];
}
function clicksOf(entries: Entry[]): Click[] {
	const clicks: Click[] = [];
	for (const entry of entries) {
		if (entry.start === 'click' || !clicks.length) {
			clicks.push({ auto: entry.start !== 'click', rows: [{ at: 0, end: 0, xml: [] }] });
		}
		const click = clicks[clicks.length - 1];
		let row = click.rows[click.rows.length - 1];
		if (entry.start === 'after' && row.xml.length) {
			click.rows.push((row = { at: row.end, end: row.end, xml: [] }));
		}
		row.xml.push(startedAs(entry));
		row.end = Math.max(row.end, row.at + entry.delay + entry.ms);
	}
	return clicks;
}
/** The effect's text with its start and delay written into it. */
function startedAs({ xml, start, delay }: Entry): string {
	const timeNode = parseXml(xml).children[0].children[0];
	const condition = conditionOf(timeNode);
	const patch = new Patch(xml).replace(timeNode.start, timeNode.open, withAttrs(tagOf(timeNode), { nodeType: `${start}Effect` }));
	if (condition) {
		patch.replace(condition.start, condition.open, withAttrs(tagOf(condition), { delay }));
	}
	return patch.apply();
}
const clickXml = (click: Click): string =>
	`<p:par><p:cTn id="0" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>${click.auto ? '<p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>' : ''}</p:stCondLst><p:childTnLst>${click.rows.map(row => `<p:par><p:cTn id="0" fill="hold"><p:stCondLst><p:cond delay="${row.at}"/></p:stCondLst><p:childTnLst>${row.xml.join('')}</p:childTnLst></p:cTn></p:par>`).join('')}</p:childTnLst></p:cTn></p:par>`;
const sequenceXml = (clicksXml: string): string =>
	`<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${clicksXml}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>`;
/** Gives every time node of the texts that pass through it a number of its own. */
function numbering(first: number): (xml: string) => string {
	let nextId = first;
	return xml =>
		xml
			.replace(/(<(?:\w+:)?cTn\s[^>]*?\bid\s*=\s*")[^"]*"/g, (_match, before: string) => `${before}${nextId++}"`)
			.replace(
				/(<(?:\w+:)?cTn)(?![^>]*\sid\s*=)([\s/>])/g,
				(_match, before: string, after: string) => `${before} id="${nextId++}"${after}`,
			);
}

/** Shapes whose text comes on as a whole, or one paragraph after the other. */
type Builds = Map<number, 'p' | 'all'>;
function buildsXml(timing: Xml | undefined, builds: Builds, animatedIds: Set<number>): string {
	const remaining = (childNamed(timing, 'bldLst')?.children ?? []).filter(build => {
		const shapeId = numberAttribute(build, 'spid') ?? 0;
		return animatedIds.has(shapeId) && !builds.has(shapeId);
	});
	const added = [...builds]
		.filter(([shapeId]) => animatedIds.has(shapeId))
		.map(([shapeId, kind]) => `<p:bldP spid="${shapeId}" grpId="0"${kind === 'p' ? ' build="p"' : ' animBg="1"'}/>`);
	return [...remaining.map(rawOf), ...added].join('');
}
function setMotion(deck: Deck, slide: Slide, list: EffectEdit[]): void {
	const root = deck.xml(slide.part);
	const existing = effectElements(root);
	const shapes = shapeTree(deck, slide);
	const entries: Entry[] = [];
	const builds: Builds = new Map();
	for (const edit of list) {
		if (edit.k !== undefined) {
			const effect = existing[edit.k];
			if (!effect) {
				throw new Problem('badEdit');
			}
			entries.push(changedEffect(effect, edit));
			continue;
		}
		const shape = shapes.children.find(child => idOf(child) === edit.i);
		if (!shape) {
			throw new Problem('badEdit');
		}
		const paras = edit.paras ? parasWithText(shape) : [];
		if (localName(shape) === 'sp') {
			builds.set(edit.i!, paras.length ? 'p' : 'all');
		}
		entries.push(...newEffects(edit, paras));
	}
	const withIds = numbering(3);
	const clicksXml = clicksOf(entries)
		.map(click => withIds(clickXml(click)))
		.join('');
	const timing = childNamed(root, 'timing');
	const former = mainSequence(root);
	const othersXml = (descendantAt(timing, 'tnLst', 'par', 'cTn', 'childTnLst')?.children ?? [])
		.filter(child => child !== former)
		.map(child => withIds(rawOf(child)))
		.join('');
	const animatedIds = new Set([...`${clicksXml}${othersXml}`.matchAll(/spid="(\d+)"/g)].map(match => +match[1]));
	const buildList = buildsXml(timing, builds, animatedIds);
	const timingXml =
		clicksXml || othersXml
			? `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>${clicksXml ? sequenceXml(clicksXml) : ''}${othersXml}</p:childTnLst></p:cTn></p:par></p:tnLst>${buildList ? `<p:bldLst>${buildList}</p:bldLst>` : ''}</p:timing>`
			: undefined;
	deck.pkg.set(
		slide.part,
		root.source.slice(0, root.start) + withKids(root, ORDER.slide, { timing: timingXml }) + root.source.slice(root.end),
	);
}

export function runStage(deck: Deck, op: StageOp): void {
	if (op.t === 'transition') {
		for (const id of op.ids) {
			setTurn(deck, slideById(deck, id), op.turn);
		}
	} else {
		setMotion(deck, slideById(deck, op.s), op.list);
	}
}
