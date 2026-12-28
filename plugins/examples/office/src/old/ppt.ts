import { Cfb } from '../core/cfb';
import { Problem } from '../core/problem';
import { escapeText } from '../core/zip';
import { firstOf, childrenOf, DrawingRecord } from './escher';
import { FOLLOWS, Footers, ListedSlide, PptFile } from './ppt-file';
import { EMU_PER_UNIT, today } from './ppt-letters';
import { PptMasters } from './ppt-masters';
import { FOOTER_INDEX, placeholderXml, slideNumberXml } from './ppt-places';
import { RECORD } from './ppt-records';
import { FOOTER, PptShapes, Target } from './ppt-shapes';
import { Block, readBlocks, readExtras } from './ppt-text';
import { slideShowOf } from './ppt-transition';
import { DeckOut, LayoutOut } from './pptx-out';

const USUAL_WIDTH = 9144000;
const USUAL_HEIGHT = 6858000;

/** A PowerPoint 97 to 2003 file as a new one. */
export function fromPpt(bytes: Buffer): Buffer {
	try {
		return convert(new PptFile(new Cfb(bytes)));
	} catch (error) {
		throw error instanceof Problem ? error : new Problem('damaged');
	}
}

function convert(file: PptFile): Buffer {
	const documentAtom = firstOf(file.document, RECORD.documentAtom);
	if (!documentAtom) {
		throw new Problem('damaged');
	}
	const { buffer: buffer, start: at, end } = documentAtom;
	const [width, height] = [0, 4].map(i => buffer.readInt32LE(at + i) * EMU_PER_UNIT);
	const hidesFootersOnTitles = end - at >= 38 && !!buffer[at + 37];
	const deck = new DeckOut(width || USUAL_WIDTH, height || USUAL_HEIGHT);
	const shapes = new PptShapes(file, deck);
	const masters = new PptMasters(file, deck, shapes);
	file.slides.forEach((listed, index) => {
		const record = file.part(listed.part);
		if (record) {
			addSlide({ file, deck, shapes, masters, hidesFootersOnTitles }, listed, index, record);
		}
	});
	masters.addFirstIfNone();
	return deck.build();
}
interface Conversion {
	file: PptFile;
	deck: DeckOut;
	shapes: PptShapes;
	masters: PptMasters;
	hidesFootersOnTitles: boolean;
}
function addSlide(conversion: Conversion, listed: ListedSlide, index: number, record: DrawingRecord): void {
	const { file, deck, shapes, masters } = conversion;
	const sheet = file.sheet(record);
	const { layout, master } = masters.layoutOf(sheet);
	const footers = sheet.footers ?? file.footers;
	const texts = readBlocks(listed.texts);
	const target = shapes.targetFor(deck.slide(index), 'slide', master.styles, sheet, { texts, footers });
	addExtras(texts, file.extras, listed.id);
	let shapesXml = shapes.draw(target, sheet.shapes);
	if (footers && !(layout.type === 'title' && conversion.hidesFootersOnTitles)) {
		shapesXml += missingFooters(target, layout, footers, index + 1);
	}
	const { isHidden, transition } = slideShowOf(sheet.children);
	deck.addSlide({
		part: target.part,
		layout,
		shapes: shapesXml,
		background: sheet.follows & FOLLOWS.background ? undefined : shapes.background(target, sheet),
		hidesMasterShapes: !(sheet.follows & FOLLOWS.shapes),
		hidden: isHidden,
		transition: transition,
		notes: file.notesOf(sheet),
	});
}
/** Gives the texts in the list of slides what PowerPoint 2000 added to them. */
function addExtras(texts: Block[], extras: DrawingRecord[], slideId: number): void {
	for (const list of extras) {
		if (list.type !== RECORD.listedTextExtras9) {
			continue;
		}
		let id = 0;
		let type = 0;
		for (const record of childrenOf(list)) {
			if (record.type === RECORD.listedTextHeader9) {
				id = record.buffer.readUInt32LE(record.start);
				type = record.buffer.readUInt32LE(record.start + 4);
			} else if (record.type === RECORD.textExtras9 && id === slideId) {
				const block = texts.find(text => text.type === type && !text.extras.length);
				if (block) {
					block.extras = readExtras(record);
				}
			}
		}
	}
}
/** The footers that a slide shows without having places for them. */
function missingFooters(target: Target, layout: LayoutOut, footers: Footers, slideNumber: number): string {
	const date =
		footers.flags & FOOTER.fixedDate
			? `<a:r><a:rPr/><a:t>${escapeText(footers.date)}</a:t></a:r>`
			: `<a:fld id="{B1A2C3D4-0003-4A5B-8C6D-000000000002}" type="datetime1"><a:rPr/><a:t>${today()}</a:t></a:fld>`;
	const all = [
		{ bit: FOOTER.date, type: 'dt', text: date },
		{ bit: FOOTER.text, type: 'ftr', text: `<a:r><a:rPr/><a:t>${escapeText(footers.text)}</a:t></a:r>` },
		{ bit: FOOTER.slideNumber, type: 'sldNum', text: slideNumberXml(slideNumber) },
	];
	return all
		.filter(
			({ bit, type }) =>
				footers.flags & bit && !target.drawnPlaces.some(place => place.type === type) && layout.shapes.includes(`type="${type}"`),
		)
		.map(({ type, text }) => placeholderXml(target.part.nextId(), { type, index: FOOTER_INDEX[type] }, text))
		.join('');
}
