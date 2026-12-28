import { Problem } from '../core/problem';
import { Rect, DrawnShape } from './escher';
import { FOLLOWS, PptFile, PptSheet, stringIn } from './ppt-file';
import { FOOTER_INDEX, isFooter, placeholderXml, placesOf, slideNumberXml } from './ppt-places';
import { boxOf, DrawnPlace, PptShapes, Target, TextStyles, THEME_COLORS, toSlide } from './ppt-shapes';
import { RECORD } from './ppt-records';
import { BASE_TEXT, readLevels, TEXT } from './ppt-text';
import { DeckOut, LayoutOut, MasterOut, solid, xfrm } from './pptx-out';

/** A master of the new file with what its slides and layouts need of it. */
export interface MadeMaster {
	out: MasterOut;
	styles: TextStyles;
	places: DrawnPlace[];
	/** `isWhole`: made after a slide, and not only after the number of the layout. */
	layouts: Map<string, { layout: LayoutOut; isWhole: boolean }>;
}
/** Kinds of layouts by their numbers in the file. */
const LAYOUT = { title: 0, titleAndBody: 1, titleOnly: 7, blank: 16 };
const LAYOUT_KINDS: Record<number, [type: string, name: string]> = {
	0: ['title', 'Title Slide'],
	1: ['obj', 'Title and Content'],
	7: ['titleOnly', 'Title Only'],
	8: ['twoObj', 'Two Content'],
	9: ['', 'Two Rows'],
	10: ['', 'Column and Two Rows'],
	11: ['', 'Two Rows and Column'],
	13: ['', 'Two Columns and Row'],
	14: ['fourObj', 'Four Objects'],
	15: ['objOnly', 'Content'],
	16: ['blank', 'Blank'],
	17: ['vertTitleAndTx', 'Vertical Title and Text'],
	18: ['', 'Vertical Title and Two Rows'],
};
/** Layouts that are told by the places a slide has. */
const LAYOUT_OF_PLACES: Record<string, number> = {
	'ctrTitle0,subTitle1': LAYOUT.title,
	'body1,title0': LAYOUT.titleAndBody,
	'1,title0': LAYOUT.titleAndBody,
	title0: LAYOUT.titleOnly,
	'': LAYOUT.blank,
};

/** Makes the masters and layouts of the new file, each when a slide first needs it. */
export class PptMasters {
	/** By their number in the file and their colours. */
	private readonly made = new Map<string, MadeMaster>();
	constructor(
		private readonly file: PptFile,
		private readonly deck: DeckOut,
		private readonly shapes: PptShapes,
	) {}
	/** The layout and master of a slide. */
	layoutOf(sheet: PptSheet): { layout: LayoutOut; master: MadeMaster } {
		const partNumber = this.file.masters.get(sheet.master);
		const record = partNumber === undefined ? undefined : this.file.part(partNumber);
		const titleMaster = record?.type === RECORD.slide ? this.file.sheet(record) : undefined;
		const followsColors = sheet.follows & FOLLOWS.colors;
		const titleColors = titleMaster && !(titleMaster.follows & FOLLOWS.colors) ? titleMaster.colors : undefined;
		const master = this.masterFor(titleMaster ? titleMaster.master : sheet.master, followsColors ? titleColors : sheet.colors);
		return { layout: this.layout(master, sheet.layout, sheet, titleMaster), master };
	}
	/** A presentation without slides still has a master. */
	addFirstIfNone(): void {
		if (this.made.size) {
			return;
		}
		const [first] = this.file.masters.keys();
		if (first === undefined) {
			throw new Problem('damaged');
		}
		this.masterFor(first, undefined);
	}

	/** The master with these colours; a slide with colours of its own has a master of its own here. */
	private masterFor(id: number, colors: string[] | undefined): MadeMaster {
		const { file, deck, shapes } = this;
		const partNumber = file.masters.get(id) ?? [...file.masters.values()][0];
		const record = partNumber === undefined ? undefined : file.part(partNumber);
		if (!record) {
			throw new Problem('damaged');
		}
		const sheet = file.sheet(record);
		const scheme = colors?.length && colors.join() !== sheet.colors.join() ? colors : sheet.colors;
		const key = `${id} ${scheme.join()}`;
		const known = this.made.get(key);
		if (known) {
			return known;
		}
		const styles = this.stylesOf(sheet);
		const target = shapes.targetFor(deck.master(), 'master', styles, sheet);
		const { letters } = target;
		const fontName = (kind: number) => file.fonts[styles[kind]?.[0]?.letters.font ?? -1]?.name ?? 'Arial';
		const out: MasterOut = {
			part: target.part,
			name: stringIn(sheet.children, 3) ?? stringIn(sheet.children, 0) ?? '',
			major: fontName(TEXT.title),
			minor: fontName(TEXT.body),
			colors: themeColors(scheme),
			shapes: shapes.draw(target, sheet.shapes),
			background: shapes.background(target, sheet) ?? solid('bg1'),
			title: letters.levels(styles[TEXT.title] ?? []),
			body: letters.levels(styles[TEXT.body] ?? []),
			other: letters.levels(file.otherLevels),
			layouts: [],
		};
		const master: MadeMaster = { out, styles, places: target.drawnPlaces, layouts: new Map() };
		this.made.set(key, master);
		deck.addMaster(out);
		for (const layoutNumber of [LAYOUT.title, LAYOUT.titleAndBody, LAYOUT.titleOnly, LAYOUT.blank]) {
			this.layout(master, layoutNumber, undefined, undefined);
		}
		return master;
	}
	/** How a master's texts look; the special kinds say only what they have different from the kind they come from. */
	private stylesOf(sheet: PptSheet): TextStyles {
		const styles: TextStyles = { [TEXT.other]: this.file.otherLevels };
		for (const record of sheet.children) {
			if (record.type === RECORD.masterTextStyle && record.instance !== TEXT.other) {
				styles[record.instance] = readLevels(record);
			}
		}
		for (const [kind, baseKind] of Object.entries(BASE_TEXT)) {
			const own = styles[+kind];
			const base = styles[baseKind];
			if (base) {
				styles[+kind] = base.map((level, i) => ({
					paragraph: { ...level.paragraph, ...own?.[i]?.paragraph },
					letters: { ...level.letters, ...own?.[i]?.letters },
				}));
			}
		}
		return styles;
	}

	/** A layout: the places that slides of this kind have. `slide`: one that shows where they are; `title`: the master that title slides have of their own. */
	private layout(master: MadeMaster, layoutNumber: number, slide: PptSheet | undefined, title: PptSheet | undefined): LayoutOut {
		const placeKinds = slide ? placeKindsOf(slide) : '';
		const numberOfPlaces = slide && LAYOUT_OF_PLACES[placeKinds];
		const number = numberOfPlaces ?? layoutNumber;
		const isKnown = !slide || numberOfPlaces !== undefined;
		const key = title ? `t${title.record.start}` : isKnown ? `${number}` : `${number} ${placeKinds}`;
		const known = master.layouts.get(key);
		if (known && (known.isWhole || !slide)) {
			return known.layout;
		}
		const isNamedByNumber = isKnown || (placeKinds.split(',').length > 2 && number > 1 && number < 16 && number !== LAYOUT.titleOnly);
		const [type, name] = title
			? LAYOUT_KINDS[LAYOUT.title]
			: isNamedByNumber
				? (LAYOUT_KINDS[number] ?? ['', `Layout ${number}`])
				: ['', `Layout ${master.layouts.size + 1}`];
		const part = known?.layout.part ?? this.deck.layout();
		const target = this.shapes.targetFor(part, 'layout', master.styles, title);
		const layout: LayoutOut = Object.assign(known?.layout ?? {}, {
			part,
			name,
			type,
			shapes: title ? this.shapes.draw(target, title.shapes) : placeholders(target, master, number, slide),
			hidesMasterShapes: !!title,
			background: title && !(title.follows & FOLLOWS.background) ? this.shapes.background(target, title) : undefined,
		});
		master.layouts.set(key, { layout, isWhole: !!slide });
		if (!known) {
			master.out.layouts.push(layout);
		}
		return layout;
	}
}

/** The places of a slide that are for its content, as one text to tell layouts apart. */
const placeKindsOf = (slide: PptSheet): string =>
	[...placesOf(slide.shapes).values()]
		.filter(place => !isFooter(place.type))
		.map(place => `${place.type}${place.index}`)
		.sort()
		.join();
/** The places of a layout, after a slide or as the number of the layout has them, and the footers of the master. */
function placeholders(target: Target, master: MadeMaster, layoutNumber: number, slide: PptSheet | undefined): string {
	const places = slide
		? [...placesOf(slide.shapes)]
				.filter(([, place]) => !isFooter(place.type))
				.map(([shape, { type, index }]) => ({ type, index, shape }))
		: usualPlaces(layoutNumber);
	const content = places.map(({ type, index, shape }) => {
		const prompt = /itle/.test(type) ? 'Click to edit Master title style' : 'Click to edit Master text styles';
		const position = shape ? ownPosition(shape, master.places.find(place => place.type === type)?.shape) : '';
		return placeholderXml(
			target.part.nextId(),
			{ type, index },
			`<a:r><a:rPr/><a:t>${prompt}</a:t></a:r>`,
			`<p:spPr>${position}</p:spPr>`,
			styleFor(type, places.length, master, target),
		);
	});
	const footers = master.places
		.filter(place => isFooter(place.type))
		.map(({ type }) =>
			placeholderXml(
				target.part.nextId(),
				{ type, index: FOOTER_INDEX[type] },
				type === 'sldNum' ? slideNumberXml('‹#›') : '<a:endParaRPr/>',
				'<p:spPr></p:spPr>',
			),
		);
	return content.join('') + footers.join('');
}
function usualPlaces(layoutNumber: number): { type: string; index: number; shape?: DrawnShape }[] {
	const title = { type: 'title', index: 0 };
	switch (layoutNumber) {
		case LAYOUT.title:
			return [
				{ type: 'ctrTitle', index: 0 },
				{ type: 'subTitle', index: 1 },
			];
		case LAYOUT.titleAndBody:
			return [title, { type: '', index: 1 }];
		case LAYOUT.blank:
			return [];
		default:
			return [title];
	}
}
/** Where a place lies, if that is not where the master has it. */
function ownPosition(shape: DrawnShape, masterShape: DrawnShape | undefined): string {
	const isAsInMaster = shape.anchor && masterShape?.anchor && isSameRect(masterShape.anchor, shape.anchor);
	return shape.anchor && !isAsInMaster ? xfrm(boxOf(shape, toSlide)) : '';
}
const isSameRect = (a: Rect, b: Rect): boolean =>
	Math.abs(a.x0 - b.x0) + Math.abs(a.y0 - b.y0) + Math.abs(a.x1 - b.x1) + Math.abs(a.y1 - b.y1) < 8;
/** The looks of a place whose kind of text is not the usual one. */
function styleFor(type: string, placeCount: number, master: MadeMaster, target: Target): string {
	const kind = type === 'ctrTitle' ? TEXT.centerTitle : type === 'subTitle' ? TEXT.centerBody : undefined;
	const usualKind = type !== 'title' && placeCount > 2 ? (placeCount > 4 ? TEXT.quarterBody : TEXT.halfBody) : undefined;
	const levels = master.styles[kind ?? -1] ?? master.styles[usualKind ?? -1];
	return levels ? target.letters.levels(levels, 5) : '';
}

/** The eight colours of the file as the twelve of a theme. */
function themeColors(scheme: string[]): Record<string, string> {
	if (!scheme.length) {
		return {};
	}
	const [light1, dark1, light2, dark2, accent1, accent2, link, visitedLink] = [...scheme, ...THEME_COLORS.map(() => '808080')];
	return {
		lt1: light1,
		dk1: dark1,
		lt2: light2,
		dk2: dark2,
		accent1,
		accent2,
		accent3: mixed(accent1, 'FFFFFF'),
		accent4: mixed(accent2, 'FFFFFF'),
		accent5: mixed(accent1, '000000'),
		accent6: mixed(accent2, '000000'),
		hlink: link,
		folHlink: visitedLink,
	};
}
/** The colour halfway between two. */
const mixed = (a: string, b: string): string =>
	[0, 2, 4]
		.map(i =>
			Math.round((parseInt(a.slice(i, i + 2), 16) + parseInt(b.slice(i, i + 2), 16)) / 2)
				.toString(16)
				.padStart(2, '0'),
		)
		.join('')
		.toUpperCase();
