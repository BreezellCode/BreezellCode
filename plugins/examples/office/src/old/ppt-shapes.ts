import { escapeText } from '../core/zip';
import { firstOf, FLAG, geometry, childrenOf, Looks, DrawingRecord, Rect, DrawnShape, WARPS } from './escher';
import { Connection, extrasOf, Footers, PptFile, PptSheet, stringIn } from './ppt-file';
import { EMU_PER_UNIT, Letters } from './ppt-letters';
import { pictureFile } from './ppt-pictures';
import { Place, placesOf, placeXml } from './ppt-places';
import { FIXED, numbersOf, PROPERTY, wordsOf } from './ppt-properties';
import { RECORD } from './ppt-records';
import { BASE_TEXT, Block, Level, readBlocks, TEXT } from './ppt-text';
import { tableXml } from './ppt-table';
import { attrs, Box, color, DeckOut, Part, solid, xfrm } from './pptx-out';

/** The looks of a master's texts, by their kind. */
export interface TextStyles {
	[kind: number]: Level[];
}
/** A slide, layout or master that shapes are drawn on. */
export interface Target {
	kind: 'master' | 'layout' | 'slide';
	part: Part;
	looks: Looks;
	letters: Letters;
	styles: TextStyles;
	/** The texts in the list of slides, which its shapes may show. */ listedTexts: Block[];
	/** The new numbers of its shapes, by the old ones. */ ids: Map<number, number>;
	connections: Map<number, Connection>;
	footers?: Footers;
	places: Map<DrawnShape, Place>;
	/** Those of the places that were drawn, in their order. */ drawnPlaces: DrawnPlace[];
}
export interface DrawnPlace {
	type: string;
	index: number;
	shape: DrawnShape;
}
/** From the units that a shape is measured in to those of the slide. */
type Mapping = (rect: Rect) => Rect;

/** The colours of a theme in the order of the file. */
export const THEME_COLORS = ['bg1', 'tx1', 'bg2', 'tx2', 'accent1', 'accent2', 'hlink', 'folHlink'];
const JUMPS = [, 'nextslide', 'previousslide', 'firstslide', 'lastslide', 'lastslideviewed', 'endshow'];
const JUMP_ACTION = 3;
/** Which parts of what stands below a slide are shown. */
export const FOOTER = { date: 1, fixedDate: 4, slideNumber: 8, text: 32 };
const SHAPE = { line: 20, picture: 75, textBox: 202 };
const FIRST_WARP = 136;
const EMU_PER_POINT = 12700;
const TEXT_ANCHORS = ['t', 'ctr', 'b', 't', 'ctr', 'b', 't', 'b', 't', 'b'];
const CENTERED_ANCHORS = [3, 4, 5, 8, 9];
const TEXT_FLOWS: Record<number, string> = { 1: 'eaVert', 2: 'vert270', 3: 'vert', 5: 'wordArtVert' };
/** A switch that is on: the upper half says that it is told, the lower one what it is. */
const isOn = (value: number | undefined, bits: number): boolean => ((value ?? 0) & bits) === bits;

export const toSlide: Mapping = rect => ({
	x0: rect.x0 * EMU_PER_UNIT,
	y0: rect.y0 * EMU_PER_UNIT,
	x1: rect.x1 * EMU_PER_UNIT,
	y1: rect.y1 * EMU_PER_UNIT,
});
/** Where a shape lies, and how it is turned. */
export function boxOf(shape: DrawnShape, map: Mapping): Box {
	const placed = map(shape.anchor ?? { x0: 0, y0: 0, x1: 0, y1: 0 });
	const angle = ((shape.numbers.get(PROPERTY.rotation) ?? 0) | 0) / FIXED;
	const box = {
		x: Math.min(placed.x0, placed.x1),
		y: Math.min(placed.y0, placed.y1),
		w: Math.abs(placed.x1 - placed.x0),
		h: Math.abs(placed.y1 - placed.y0),
	};
	const halfTurn = Math.abs(((angle % 180) + 180) % 180);
	// a shape on its side is kept by the room it then takes
	if (halfTurn >= 45 && halfTurn < 135) {
		const centerX = box.x + box.w / 2;
		const centerY = box.y + box.h / 2;
		[box.w, box.h] = [box.h, box.w];
		box.x = centerX - box.w / 2;
		box.y = centerY - box.h / 2;
	}
	const isFlippedH = !!(shape.flags & FLAG.flipH);
	const isFlippedV = !!(shape.flags & FLAG.flipV);
	// the old format turns first and then flips, the new one the other way round
	return { ...box, rotation: (isFlippedH !== isFlippedV ? -angle : angle) || undefined, isFlippedH: isFlippedH, isFlippedV: isFlippedV };
}

/** Writes the shapes of a presentation for the new format. */
export class PptShapes {
	/** The pictures of the file that are in the new one, by their numbers. */
	private readonly media = new Map<number, string | undefined>();
	constructor(
		private readonly file: PptFile,
		private readonly deck: DeckOut,
	) {}
	/** `sheet`: the slide or master of the file whose shapes will be drawn, if there is one. */
	targetFor(
		part: Part,
		kind: Target['kind'],
		styles: TextStyles,
		sheet: PptSheet | undefined,
		listed: { texts: Block[]; footers?: Footers } = { texts: [] },
	): Target {
		const looks = new Looks(
			index => THEME_COLORS[index] ?? 'tx1',
			index => {
				const media = this.mediaOf(index);
				return media && part.relate('image', media);
			},
		);
		const letters = new Letters(this.file.fonts, value => {
			const index = value >>> 24;
			return index < THEME_COLORS.length ? color(THEME_COLORS[index]) : looks.paint(value & 0xffffff);
		});
		return {
			kind,
			part,
			looks,
			letters,
			styles,
			listedTexts: listed.texts,
			ids: new Map(),
			connections: sheet?.connections ?? new Map(),
			footers: listed.footers,
			places: sheet ? placesOf(sheet.shapes, kind === 'master') : new Map(),
			drawnPlaces: [],
		};
	}
	draw(target: Target, shapes: DrawnShape[]): string {
		this.number(target, shapes);
		return this.drawAll(target, shapes, toSlide);
	}
	background(target: Target, { background }: PptSheet): string | undefined {
		return background && target.looks.fill(numbersOf(background), id => background.data.get(id), true);
	}

	/** Lines name shapes that may come after them, so all are numbered first. */
	private number(target: Target, shapes: DrawnShape[]): void {
		for (const shape of shapes) {
			target.ids.set(shape.id, target.part.nextId());
			this.number(target, shape.kids);
		}
	}
	private drawAll(target: Target, shapes: DrawnShape[], map: Mapping): string {
		return shapes.map(shape => this.shape(target, shape, map)).join('');
	}
	/** A picture of the file as a part of the new one. */
	private mediaOf(index: number): string | undefined {
		if (!this.media.has(index)) {
			const record = this.file.picture(index);
			const picture = record && pictureFile(record);
			this.media.set(index, picture && this.deck.picture(picture.bytes, picture.extension));
		}
		return this.media.get(index);
	}
	private clickXml(target: Target, record: DrawingRecord): string {
		const atom = firstOf(childrenOf(record), RECORD.clickAtom);
		if (!atom || atom.end - atom.start < 13) {
			return '';
		}
		const link = this.file.link(atom.buffer.readUInt32LE(atom.start + 4));
		const what = atom.buffer[atom.start + 8];
		const jump = atom.buffer[atom.start + 10];
		const click = (action: string, id = '') => `<a:hlinkClick r:id="${id}"${action ? ` action="${action}"` : ''}/>`;
		if (what === JUMP_ACTION && jump) {
			return JUMPS[jump] ? click(`ppaction://hlinkshowjump?jump=${JUMPS[jump]}`) : '';
		}
		if (!link) {
			return '';
		}
		const slideAddress = /^(\d+),(-?\d+),/.exec(link.place ?? '');
		const slideIndex = slideAddress ? this.file.slides.findIndex(slide => slide.id === +slideAddress[1]) : -1;
		if (slideIndex >= 0 && !link.url) {
			return click('ppaction://hlinksldjump', target.part.relate('slide', `ppt/slides/slide${slideIndex + 1}.xml`));
		}
		const url = `${link.url ?? ''}${link.place && !slideAddress ? `#${link.place}` : ''}`;
		return url && !/^\w*script:/i.test(url) ? click('', target.part.relate('hyperlink', url, true)) : '';
	}
	/** The number and name of a shape, and what a click on it does. */
	private nameXml(target: Target, shape: DrawnShape, kind: string): string {
		const id = target.ids.get(shape.id) ?? target.part.nextId();
		const action = firstOf(shape.client, RECORD.click);
		const click = action ? this.clickXml(target, action) : '';
		const attributes = attrs({
			id,
			name: wordsOf(shape, PROPERTY.name) || `${kind} ${id}`,
			descr: wordsOf(shape, PROPERTY.description) || undefined,
			hidden: isOn(shape.numbers.get(PROPERTY.shapeSwitches), 0x20002) ? 1 : undefined,
		});
		return `<p:cNvPr${attributes}${click ? `>${click}</p:cNvPr>` : '/>'}`;
	}

	// --- one shape ---
	private shape(target: Target, shape: DrawnShape, map: Mapping): string {
		if (shape.kids.length || shape.flags & FLAG.group) {
			return this.group(target, shape, map);
		}
		const { looks } = target;
		const numbers = numbersOf(shape);
		const box = boxOf(shape, map);
		const block = textOf(target, shape);
		const pictureIndex = numbers(PROPERTY.picture);
		const media = pictureIndex ? this.mediaOf(pictureIndex) : undefined;
		const objectRef = firstOf(shape.client, RECORD.objectRef);
		const object = objectRef && this.file.embeddedObject(objectRef.buffer.readUInt32LE(objectRef.start));
		const place = target.places.get(shape);
		if (place) {
			target.drawnPlaces.push({ type: place.type, index: place.index, shape });
		}
		const placeholder = place ? placeXml(place) : '';
		const mayBePicture = shape.type === SHAPE.picture || shape.type === 0 || shape.flags & FLAG.ole;
		if (media && mayBePicture && !block?.text) {
			return this.picture(target, shape, media, box, placeholder, object);
		}
		if (shape.type === SHAPE.picture && !block?.text && !placeholder) {
			return '';
		}
		const isLine = !!(shape.flags & FLAG.connector) || (shape.type >= 32 && shape.type <= 40) || shape.type === SHAPE.line;
		const outline = placeholder && shape.type <= 1 && target.kind !== 'master' ? '' : geometry(shape, box.w, box.h);
		const fill = looks.fill(numbers, id => shape.data.get(id), !!placeholder);
		const line = looks.line(numbers, !!placeholder) ?? '';
		const art = wordArt(shape, box, fill, line);
		const body = art ?? (isLine && !block?.text ? '' : this.textBody(target, shape, block, placeholder));
		const position = !placeholder || shape.anchor ? xfrm(box) : '';
		const look = art ? '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>' : `${outline}${fill ?? ''}${line}`;
		const properties = `<p:spPr>${position}${look}${looks.shadow(numbers)}</p:spPr>`;
		if (isLine && !body) {
			return this.line(target, shape, properties);
		}
		const isTextBox = shape.type === SHAPE.textBox;
		const name = this.nameXml(target, shape, placeholder ? 'Placeholder' : isTextBox ? 'TextBox' : 'Shape');
		return `<p:sp><p:nvSpPr>${name}<p:cNvSpPr${isTextBox && !placeholder ? ' txBox="1"' : ''}>${placeholder ? '<a:spLocks noGrp="1"/>' : ''}</p:cNvSpPr><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr>${properties}${body}</p:sp>`;
	}
	/** A line, with the shapes that it joins. */
	private line(target: Target, shape: DrawnShape, properties: string): string {
		const connection = target.connections.get(shape.id);
		const endXml = (tag: string, id: number, point: number) => {
			const shapeId = target.ids.get(id);
			return id && shapeId !== undefined ? `<a:${tag} id="${shapeId}" idx="${point}"/>` : '';
		};
		const ends = connection ? endXml('stCxn', connection[0], connection[2]) + endXml('endCxn', connection[1], connection[3]) : '';
		const look = shape.type === SHAPE.line ? properties : properties.replace('prst="rect"', 'prst="line"');
		return `<p:cxnSp><p:nvCxnSpPr>${this.nameXml(target, shape, 'Line')}<p:cNvCxnSpPr>${ends}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr>${look}</p:cxnSp>`;
	}
	private group(target: Target, shape: DrawnShape, map: Mapping): string {
		const box = boxOf(shape, map);
		const room = shape.room ?? shape.anchor ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
		const placed = { x0: box.x, y0: box.y, x1: box.x + box.w, y1: box.y + box.h };
		const scaleX = (placed.x1 - placed.x0) / (room.x1 - room.x0 || 1);
		const scaleY = (placed.y1 - placed.y0) / (room.y1 - room.y0 || 1);
		const fromGroup: Mapping = rect => ({
			x0: placed.x0 + (rect.x0 - room.x0) * scaleX,
			y0: placed.y0 + (rect.y0 - room.y0) * scaleY,
			x1: placed.x0 + (rect.x1 - room.x0) * scaleX,
			y1: placed.y0 + (rect.y1 - room.y0) * scaleY,
		});
		if ((shape.numbers.get(PROPERTY.tableSwitches) ?? 0) & 1) {
			const table = tableXml(shape, fromGroup, {
				looks: target.looks,
				body: cell => this.textBody(target, cell, cell.text && readBlocks(childrenOf(cell.text))[0], ''),
				name: () => this.nameXml(target, shape, 'Table'),
			});
			if (table) {
				return table;
			}
		}
		const inner = `<a:chOff${attrs({ x: box.x, y: box.y })}/><a:chExt${attrs({ cx: box.w, cy: box.h })}/>`;
		return `<p:grpSp><p:nvGrpSpPr>${this.nameXml(target, shape, 'Group')}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${xfrm(box, 'a', inner)}</p:grpSpPr>${this.drawAll(target, shape.kids, fromGroup)}</p:grpSp>`;
	}

	// --- text ---
	/** The text of a shape: how it lies in it, and what it says. */
	private textBody(target: Target, shape: DrawnShape, block: Block | undefined, placeholder: string): string {
		const type = block?.type ?? TEXT.other;
		const styles = target.styles[type] ?? target.styles[BASE_TEXT[type] ?? TEXT.other] ?? this.file.otherLevels;
		const listStyle = listStyleOf(target, block, styles, type, placeholder);
		const paragraphs = block
			? target.letters.paragraphs(block, styles, {
					link: record => this.clickXml(target, record),
					word: kind => footerWord(target.footers, kind),
				})
			: '<a:p><a:endParaRPr/></a:p>';
		return `<p:txBody>${bodyProperties(shape, placeholder)}${listStyle ? `<a:lstStyle>${listStyle}</a:lstStyle>` : '<a:lstStyle/>'}${paragraphs}</p:txBody>`;
	}

	// --- pictures ---
	/** `object`: what is said of the object of another program that the picture shows. */
	private picture(
		target: Target,
		shape: DrawnShape,
		media: string,
		box: Box,
		placeholder: string,
		object: DrawingRecord[] | undefined,
	): string {
		const { looks } = target;
		const numbers = numbersOf(shape);
		const imageId = target.part.relate('image', media);
		const effects = pictureEffects(shape, looks);
		// a picture has neither ground nor edge unless it says so itself
		const ownNumbers = (id: number) =>
			(id === PROPERTY.fillSwitches && !((numbers(id) ?? 0) & 0x100000)) ||
			(id === PROPERTY.lineSwitches && !((numbers(id) ?? 0) & 0x80000))
				? 0x180000
				: numbers(id);
		const fill = looks.fill(ownNumbers, id => shape.data.get(id));
		const line = looks.line(ownNumbers) ?? '';
		const look = `${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill ?? ''}${line}${looks.shadow(numbers)}`;
		const pictureXml = (name: string, place: string) =>
			`<p:pic><p:nvPicPr>${name}<p:cNvPicPr><a:picLocks noChangeAspect="1"${place ? ' noGrp="1"' : ''}/></p:cNvPicPr><p:nvPr>${place}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${imageId}">${effects}</a:blip>${cropXml(shape)}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${look}</p:spPr></p:pic>`;
		const name = this.nameXml(target, shape, 'Picture');
		const atom = object && firstOf(object, RECORD.objectAtom);
		const objectBytes = atom && this.file.objectBytes(atom.buffer.readUInt32LE(atom.start + 16));
		if (!object || !objectBytes) {
			return pictureXml(name, placeholder);
		}
		const objectPart = this.deck.file(
			objectBytes,
			'embeddings/oleObject',
			'bin',
			'application/vnd.openxmlformats-officedocument.oleObject',
		);
		const attributes = attrs({
			name: stringIn(object, 1) || 'Object',
			'r:id': target.part.relate('oleObject', objectPart),
			imgW: box.w,
			imgH: box.h,
			progId: stringIn(object, 2) || 'Package',
		});
		return `<p:graphicFrame><p:nvGraphicFramePr>${name}<p:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"${placeholder ? ' noGrp="1"' : ''}/></p:cNvGraphicFramePr><p:nvPr>${placeholder}</p:nvPr></p:nvGraphicFramePr>${xfrm(box, 'p')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj${attributes}><p:embed/>${pictureXml('<p:cNvPr id="0" name=""/>', '')}</p:oleObj></a:graphicData></a:graphic></p:graphicFrame>`;
	}
}

/** The text of a shape, its own or one from the list of slides. */
function textOf(target: Target, shape: DrawnShape): Block | undefined {
	const records = childrenOf(shape.text);
	const reference = firstOf(records, RECORD.listedTextRef);
	let block: Block | undefined = readBlocks(records)[0];
	if (reference) {
		block = target.listedTexts[reference.buffer.readUInt32LE(reference.start)];
		block?.links.push(...linksIn(records));
	}
	if (block && !block.extras.length) {
		block.extras = extrasOf(shape);
	}
	return block;
}
/** Each click is followed by the letters that it is for. */
function linksIn(records: DrawingRecord[]): Block['links'] {
	const links: Block['links'] = [];
	let action: DrawingRecord | undefined;
	for (const record of records) {
		if (record.type === RECORD.click) {
			action = record;
		} else if (record.type === RECORD.clickRange && action) {
			links.push({ from: record.buffer.readInt32LE(record.start), to: record.buffer.readInt32LE(record.start + 4), action });
		}
	}
	return links;
}
/** What stands where a text has a mark for the footer or a fixed date. */
function footerWord(footers: Footers | undefined, kind: string): string | undefined {
	if (kind === 'footer') {
		return footers?.text ?? '';
	}
	return kind === 'datetime1' && footers && footers.flags & FOOTER.fixedDate ? footers.date : undefined;
}
/** How the text lies in its shape. */
function bodyProperties(shape: DrawnShape, placeholder: string): string {
	const numbers = numbersOf(shape);
	const lengthOf = (id: number) => {
		const value = numbers(id);
		return value === undefined ? undefined : value | 0;
	};
	const anchor = numbers(PROPERTY.textAnchor) ?? (placeholder ? undefined : 0);
	const wrap = numbers(PROPERTY.wrap);
	const attributes = attrs({
		vert: TEXT_FLOWS[numbers(PROPERTY.textFlow) ?? 0],
		wrap: wrap === 2 ? 'none' : wrap === undefined ? undefined : 'square',
		lIns: lengthOf(PROPERTY.marginLeft),
		tIns: lengthOf(PROPERTY.marginTop),
		rIns: lengthOf(PROPERTY.marginRight),
		bIns: lengthOf(PROPERTY.marginBottom),
		anchor: anchor === undefined ? undefined : TEXT_ANCHORS[anchor],
		anchorCtr: anchor !== undefined && CENTERED_ANCHORS.includes(anchor) ? 1 : undefined,
	});
	const growsWithText = isOn(numbers(PROPERTY.textSwitches), 0x20002);
	return `<a:bodyPr${attributes}>${growsWithText ? '<a:spAutoFit/>' : ''}</a:bodyPr>`;
}
/** The looks that a shape says for all levels, where they do not come from the master. */
function listStyleOf(target: Target, block: Block | undefined, styles: Level[], type: number, placeholder: string): string {
	const { letters, kind } = target;
	if (kind !== 'slide' && /type="(dt|ftr|sldNum)"/.test(placeholder) && block) {
		return footerStyle(letters, block, styles);
	}
	const isFreeText = !placeholder && type !== TEXT.other && block?.text;
	return isFreeText || (kind === 'layout' && type >= TEXT.centerBody) ? letters.levels(styles) : '';
}
/** The looks of a footer, which the slides take over from the master. */
function footerStyle(letters: Letters, block: Block, styles: Level[]): string {
	const style = styles[0] ?? { paragraph: {}, letters: {} };
	const ownParagraph = block.paragraphs[0]?.look ?? {};
	const ownLetters = block.runs[0]?.look ?? {};
	return letters.levelXml(
		1,
		letters.paragraphLook(ownParagraph, { ...style.paragraph, ...ownParagraph }),
		letters.letterLook({ ...style.letters, ...ownLetters }),
	);
}
/** Letters bent along a path; undefined when the shape has none. */
function wordArt(shape: DrawnShape, box: Box, fill: string | undefined, line: string): string | undefined {
	const warp = WARPS[shape.type - FIRST_WARP];
	const text = wordsOf(shape, PROPERTY.artText);
	if (!warp || text === undefined) {
		return undefined;
	}
	const lines = text.split(/\r\n?|\n/);
	const font = wordsOf(shape, PROPERTY.artFont);
	const size = Math.max(8, Math.min(400, Math.round((box.h / EMU_PER_POINT / lines.length) * 0.72)));
	const isBold = (shape.numbers.get(PROPERTY.artSwitches) ?? 0) & 0x20;
	const ground = fill && !fill.startsWith('<a:noFill') ? fill : solid('tx1');
	const fonts = font ? `<a:latin${attrs({ typeface: font })}/><a:ea${attrs({ typeface: font })}/>` : '';
	const look = `<a:rPr sz="${size * 100}"${isBold ? ' b="1"' : ''}>${line}${ground}${fonts}</a:rPr>`;
	const paragraphs = lines.map(line => `<a:p><a:pPr algn="ctr"/><a:r>${look}<a:t>${escapeText(line)}</a:t></a:r></a:p>`);
	return `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr" fromWordArt="1"><a:prstTxWarp prst="${warp}"><a:avLst/></a:prstTxWarp></a:bodyPr><a:lstStyle/>${paragraphs.join('')}</p:txBody>`;
}

function cropXml(shape: DrawnShape): string {
	const partOf = (id: number) => Math.round((((shape.numbers.get(id) ?? 0) | 0) / FIXED) * 100000) || undefined;
	const crop = {
		l: partOf(PROPERTY.cropLeft),
		t: partOf(PROPERTY.cropTop),
		r: partOf(PROPERTY.cropRight),
		b: partOf(PROPERTY.cropBottom),
	};
	return Object.values(crop).some(Boolean) ? `<a:srcRect${attrs(crop)}/>` : '';
}
/** One colour that is clear, and the light of the picture. */
function pictureEffects(shape: DrawnShape, looks: Looks): string {
	const numbers = numbersOf(shape);
	const clearColor = numbers(PROPERTY.clearColor);
	const contrast = (numbers(PROPERTY.contrast) ?? FIXED) / FIXED;
	const brightness = ((numbers(PROPERTY.brightness) ?? 0) | 0) / 32768;
	const clear =
		clearColor !== undefined
			? `<a:clrChange><a:clrFrom>${looks.paint(clearColor)}</a:clrFrom><a:clrTo>${looks.paint(clearColor, '<a:alpha val="0"/>')}</a:clrTo></a:clrChange>`
			: '';
	const isGrey = (numbers(PROPERTY.pictureSwitches) ?? 0) & 4;
	const light = attrs({
		bright: brightness ? brightness * 100000 : undefined,
		contrast: contrast === 1 ? undefined : (contrast < 1 ? contrast - 1 : 1 - 1 / contrast) * 100000,
	});
	return `${clear}${isGrey ? '<a:grayscl/>' : ''}${light ? `<a:lum${light}/>` : ''}`;
}
