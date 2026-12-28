import { Problem } from '../core/problem';
import { attribute, childNamed, childrenNamed, localName, numberAttribute, parseXml, descendantAt, textOf, Xml } from '../core/xml';
import { Package, relationsOf } from '../core/zip';
import { draw, Env, Holder, holderOf, nonVisual, themeFill } from './draw';
import { builtInTableStyle } from './draw-table';
import { Motion, readMotion, readTurn, Turn } from './motion';
import type { Path } from './shapes';
import { Body, plain } from './text';
import { fillIn, Hues, isTrue, Paint, paint, px, readTheme, Stroke, Theme } from './theme';

export interface Slide {
	id: number;
	part: string;
	hidden: boolean;
}
export interface Cell {
	b: Body;
	cs: number;
	rs: number;
	f?: Paint | null;
	l?: Stroke;
	r?: Stroke;
	t?: Stroke;
	d?: Stroke;
}
export interface Item {
	/** Where it is in the slide's tree. */
	id: string;
	/** Its own number in the file. */
	i: number;
	n: string;
	k: 'shape' | 'picture' | 'group' | 'table' | 'chart' | 'diagram' | 'media' | 'other';
	x: number;
	y: number;
	w: number;
	h: number;
	r?: number;
	fx?: true;
	fy?: true;
	/** An odd number of groups around it are flipped. */
	m?: true;
	o?: Path[];
	f?: Paint | null;
	l?: Stroke;
	sh?: string;
	b?: Body;
	tr?: [number, number, number, number];
	p?: string;
	crop?: number[];
	clip?: string;
	kids?: Item[];
	cols?: number[];
	rows?: { h: number; c: (Cell | null)[] }[];
	/** Cannot be changed here. */
	fixed?: true;
	hint?: string;
	ph?: string;
	alt?: string;
	said?: string;
	/** Film or sound: its part, or its address elsewhere. */
	mv?: { p?: string; u?: string; sound?: true };
	/** Where a click on it leads. */
	a?: string;
	/** The ready-made form it has. */
	g?: string;
	/** A line between two points, maybe holding on to shapes. */
	cx?: true;
	/** A chart as a drawing. */
	svg?: string;
}
export interface Scene {
	back?: Paint;
	items: Item[];
	notes: string;
	title: string;
	turn?: Turn;
	motion?: Motion;
}
export const idOf = (element: Xml): number => numberAttribute(childNamed(nonVisual(element), 'cNvPr'), 'id') ?? 0;
/** The element of the tree at a place such as `3.1`. */
export function find(tree: Xml, id: string): Xml | undefined {
	let element: Xml | undefined = tree;
	for (const index of id.split('.')) {
		element = element?.children[Number(index)];
	}
	return element;
}
const THEME_COLORS = ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
type ColorMap = Record<string, string>;
const colorMapOf = (element: Xml | undefined): ColorMap =>
	Object.fromEntries(THEME_COLORS.map(name => [name, attribute(element, name) ?? name]));
/** The colours a slide or layout uses in place of its master's, if it does. */
const ownColorMap = (root: Xml | undefined): ColorMap | undefined => {
	const override = descendantAt(root, 'clrMapOvr', 'overrideClrMapping');
	return override && colorMapOf(override);
};
/** A slide, its layout or its master, with the theme's colours by the names used in it. */
interface Layer {
	part: string;
	root: Xml;
	map: ColorMap;
}
const treeOf = (layer: Layer | undefined): Xml | undefined => descendantAt(layer?.root, 'cSld', 'spTree');
const holdersOf = (layer: Layer | undefined): Holder[] =>
	treeOf(layer)
		?.children.map(holderOf)
		.filter(holder => !!holder) ?? [];
const showsMaster = (layer: Layer | undefined): boolean => !/^(0|false)$/.test(attribute(layer?.root, 'showMasterSp') ?? '1');
const hasText = (item: Item): boolean => !!item.b && !!plain(item.b).trim();
function titleOf(items: Item[]): string {
	const title = items.find(item => item.ph === 'title' && hasText(item)) ?? items.find(hasText);
	return title?.b ? plain(title.b).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
}
/** Puts something at the end of what is kept, and lets go of what was not used for the longest time. */
function keep<T>(kept: Map<string, T>, key: string, value: T, limit: number): void {
	kept.delete(key);
	kept.set(key, value);
	for (const oldest of kept.keys()) {
		if (kept.size <= limit) {
			break;
		}
		kept.delete(oldest);
	}
}

/** A presentation: its package, and what each slide looks like. */
export class Deck {
	readonly main: string;
	private readonly read = new Map<string, { b: Buffer | undefined; x: Xml }>();
	private readonly themes = new Map<string, { b: Buffer | undefined; t: Theme }>();
	private readonly scenes = new Map<string, { key: unknown[]; used: [string, Buffer | undefined][]; s: Scene }>();
	constructor(readonly pkg: Package) {
		this.main = pkg.mainPart();
		if (localName(this.xml(this.main)) !== 'presentation' || !(this.w > 0) || !(this.h > 0)) {
			throw new Problem('damaged');
		}
	}
	private side(attribute: string, otherwise: number): number {
		return px(numberAttribute(childNamed(this.xml(this.main), 'sldSz'), attribute) ?? otherwise);
	}
	get w(): number {
		return this.side('cx', 9144000);
	}
	get h(): number {
		return this.side('cy', 6858000);
	}
	/** A part's outermost element; read again when somebody changed it. */
	xml(part: string): Xml {
		const bytes = this.pkg.changedData(part);
		const cached = this.read.get(part);
		if (cached && cached.b === bytes) {
			keep(this.read, part, cached, 60);
			return cached.x;
		}
		const root = parseXml(this.pkg.text(part)).children[0];
		if (!root) {
			throw new Problem('damaged', part);
		}
		keep(this.read, part, { b: bytes, x: root }, 60);
		return root;
	}
	slides(): Slide[] {
		const relations = this.pkg.relations(this.main);
		return childrenNamed(childNamed(this.xml(this.main), 'sldIdLst'), 'sldId').flatMap(entry => {
			const relation = relations.get(attribute(entry, 'r:id') ?? attribute(entry, 'id') ?? '');
			const part = relation && this.pkg.find(relation.target);
			return part
				? [
						{
							id: Number(/\sid\s*=\s*["'](\d+)/.exec(entry.source.slice(entry.start, entry.open))?.[1] ?? 0),
							part,
							hidden: this.hidden(part),
						},
					]
				: [];
		});
	}
	private readonly shows = new Map<string, { b: Buffer | undefined; v: boolean }>();
	private hidden(part: string): boolean {
		const bytes = this.pkg.changedData(part);
		const cached = this.shows.get(part);
		if (cached && cached.b === bytes) {
			return cached.v;
		}
		const isHidden = /^[^]*?<(?:\w+:)?sld\s[^>]*\sshow\s*=\s*["'](?:0|false)["']/.test(this.pkg.text(part).slice(0, 4000));
		this.shows.set(part, { b: bytes, v: isHidden });
		return isHidden;
	}
	related(part: string, type: string): string | undefined {
		for (const relation of this.pkg.relations(part).values()) {
			if (relation.type === type && !relation.external) {
				return this.pkg.find(relation.target);
			}
		}
		return undefined;
	}
	theme(master: string): Theme {
		const part = master ? (this.related(master, 'theme') ?? '') : '';
		const bytes = part ? this.pkg.changedData(part) : undefined;
		const cached = this.themes.get(part);
		if (cached && cached.b === bytes) {
			return cached.t;
		}
		const theme = readTheme(part ? this.xml(part) : undefined);
		this.themes.set(part, { b: bytes, t: theme });
		return theme;
	}

	scene(slide: Slide, no: number): Scene {
		const layout = this.related(slide.part, 'slideLayout');
		const master = layout && this.related(layout, 'slideMaster');
		const notes = this.related(slide.part, 'notesSlide');
		const key = [
			this.pkg.changedData(slide.part),
			this.pkg.changedData(relationsOf(slide.part)),
			notes,
			notes && this.pkg.changedData(notes),
			no,
			layout,
			layout && this.pkg.changedData(layout),
			master && this.pkg.changedData(master),
			this.theme(master ?? ''),
			this.pkg.changedData(this.main),
		];
		const cached = this.scenes.get(slide.part);
		if (
			cached &&
			key.every((value, index) => value === cached.key[index]) &&
			cached.used.every(([usedPart, bytes]) => this.pkg.changedData(usedPart) === bytes)
		) {
			keep(this.scenes, slide.part, cached, 40);
			return cached.s;
		}
		const used = new Set<string>();
		const scene = this.drawScene(slide, no, { layout, master, notes }, used);
		const usedParts = [...used].map((usedPart): [string, Buffer | undefined] => [usedPart, this.pkg.changedData(usedPart)]);
		keep(this.scenes, slide.part, { key, used: usedParts, s: scene }, 40);
		return scene;
	}
	private drawScene(
		slide: Slide,
		no: number,
		{ layout, master, notes }: { layout?: string; master?: string; notes?: string },
		used: Set<string>,
	): Scene {
		const theme = this.theme(master ?? '');
		const { slideLayer, layoutLayer, masterLayer } = this.layersOf(slide.part, layout, master);
		const envFor = (layer: Layer): Env => ({
			deck: this,
			used,
			part: layer.part,
			no,
			own: layer === slideLayer,
			odd: false,
			hues: { theme, map: layer.map, part: this.finder(layer.part) },
			layout: holdersOf(layoutLayer),
			master: holdersOf(masterLayer),
			tx: childNamed(masterLayer?.root, 'txStyles'),
		});
		const items: Item[] = [];
		if (masterLayer && showsMaster(layoutLayer) && showsMaster(slideLayer)) {
			items.push(...draw(treeOf(masterLayer), envFor(masterLayer), 'm'));
		}
		if (layoutLayer && showsMaster(slideLayer)) {
			items.push(...draw(treeOf(layoutLayer), envFor(layoutLayer), 'l'));
		}
		const ownItems = draw(treeOf(slideLayer), envFor(slideLayer), '');
		items.push(...ownItems);
		const background = this.background([slideLayer, layoutLayer, masterLayer], theme);
		const turn = readTurn(slideLayer.root);
		const motion = readMotion(slideLayer.root);
		return {
			...(background ? { back: background } : {}),
			items,
			notes: notes ? this.notes(notes) : '',
			title: titleOf(ownItems),
			...(turn ? { turn } : {}),
			...(motion ? { motion } : {}),
		};
	}
	private layersOf(
		part: string,
		layout: string | undefined,
		master: string | undefined,
	): { slideLayer: Layer; layoutLayer?: Layer; masterLayer?: Layer } {
		const root = this.xml(part);
		const layoutRoot = layout ? this.xml(layout) : undefined;
		const masterRoot = master ? this.xml(master) : undefined;
		const masterMap = colorMapOf(childNamed(masterRoot, 'clrMap'));
		const layoutMap = ownColorMap(layoutRoot) ?? masterMap;
		return {
			slideLayer: { part, root, map: ownColorMap(root) ?? layoutMap },
			layoutLayer: layout && layoutRoot ? { part: layout, root: layoutRoot, map: layoutMap } : undefined,
			masterLayer: master && masterRoot ? { part: master, root: masterRoot, map: masterMap } : undefined,
		};
	}
	/** The slide's own background, or the layout's, or the master's. */
	private background(layers: (Layer | undefined)[], theme: Theme): Paint | undefined {
		for (const layer of layers) {
			const background = descendantAt(layer?.root, 'cSld', 'bg');
			if (!layer || !background) {
				continue;
			}
			const hues: Hues = { theme, map: layer.map, part: this.finder(layer.part) };
			const properties = childNamed(background, 'bgPr');
			const reference = childNamed(background, 'bgRef');
			return (
				(properties ? paint(fillIn(properties), hues) : themeFill(numberAttribute(reference, 'idx') ?? 0, hues, reference)) ??
				undefined
			);
		}
		return undefined;
	}
	/** Finds the parts that a part's elements name by the numbers of its relations. */
	finder(part: string): (id: string) => string | undefined {
		const relations = this.pkg.relations(part);
		return id => {
			const relation = relations.get(id);
			return relation && !relation.external ? this.pkg.find(relation.target) : undefined;
		};
	}
	/** Where a link of this part leads. */
	leads(part: string, link: Xml): string | undefined {
		const relation = this.pkg.relations(part).get(attribute(link, 'r:id') ?? attribute(link, 'id') ?? '');
		const action = attribute(link, 'action') ?? '';
		const jump = /hlinkshowjump\?jump=(\w+)/i.exec(action)?.[1].toLowerCase();
		if (jump) {
			return (
				{ nextslide: '#next', previousslide: '#prev', firstslide: '#first', lastslide: '#last', endshow: '#end' } as Record<
					string,
					string
				>
			)[jump];
		}
		if (relation?.type === 'slide' && !relation.external) {
			const target = this.pkg.find(relation.target);
			const slide = this.slides().find(other => other.part === target);
			return slide && `#${slide.id}`;
		}
		return relation?.external ? relation.target : undefined;
	}
	notesBox(part: string): Xml | undefined {
		const elements = descendantAt(this.xml(part), 'cSld', 'spTree')?.children ?? [];
		return elements.find(element => holderOf(element)?.type === 'body');
	}
	private notes(part: string): string {
		return childrenNamed(childNamed(this.notesBox(part), 'txBody'), 'p')
			.map(para => para.children.map(run => (localName(run) === 'br' ? '\n' : textOf(childNamed(run, 't')))).join(''))
			.join('\n');
	}
	/** The show begins anew after the last slide. */
	get loop(): boolean {
		const part = this.related(this.main, 'presProps');
		return isTrue(part ? childNamed(this.xml(part), 'showPr') : undefined, 'loop');
	}
	/** Styles for text outside of placeholders. */
	get usual(): Xml | undefined {
		return childNamed(this.xml(this.main), 'defaultTextStyle');
	}
	tableStyle(id: string | undefined): Xml | undefined {
		const part = this.related(this.main, 'tableStyles');
		const style = part ? childrenNamed(this.xml(part), 'tblStyle').find(element => attribute(element, 'styleId') === id) : undefined;
		return style ?? builtInTableStyle(id);
	}
}

/** All texts of a slide that can be changed, with the place of each: a shape's, or a cell's as `id/row,column`. */
export function* texts(items: Item[]): Generator<{ at: string; it: Item; b: Body }> {
	for (const item of items) {
		if (item.fixed) {
			continue;
		}
		if (item.b) {
			yield { at: item.id, it: item, b: item.b };
		}
		if (item.kids) {
			yield* texts(item.kids);
		}
		for (const [rowIndex, row] of (item.rows ?? []).entries()) {
			for (const [colIndex, cell] of row.c.entries()) {
				if (cell) {
					yield { at: `${item.id}/${rowIndex},${colIndex}`, it: item, b: cell.b };
				}
			}
		}
	}
}
export { plain };
