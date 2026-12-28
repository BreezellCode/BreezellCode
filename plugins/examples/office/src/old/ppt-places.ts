import { firstOf, DrawnShape } from './escher';
import { RECORD } from './ppt-records';
import { attrs } from './pptx-out';

/** The places of titles, texts and footers, which slides take over from their layout and master. */
export interface Place {
	/** As the new format calls it. */ type: string;
	size: number;
	/** The number by which it takes over from the layout. */ index: number;
}
/** What a place is for, by its number in the file. */
const PLACE_KINDS: Record<number, string> = {
	1: 'title',
	2: 'body',
	3: 'ctrTitle',
	4: 'subTitle',
	7: 'dt',
	8: 'sldNum',
	9: 'ftr',
	13: 'title',
	14: 'body',
	15: 'ctrTitle',
	16: 'subTitle',
	17: 'title',
	18: 'body',
	19: '',
	20: 'chart',
	21: 'tbl',
	22: 'clipArt',
	23: 'dgm',
	24: 'media',
	25: '',
	26: 'pic',
};
const PLACE_SIZES: Record<number, string> = { 1: 'half', 2: 'quarter' };
/** The footers of slides, with the numbers that they always have. */
export const FOOTER_INDEX: Record<string, number> = { dt: 10, ftr: 11, sldNum: 12 };
const MASTER_FOOTER_INDEX: Record<string, number> = { dt: 2, ftr: 3, sldNum: 4 };
export const isFooter = (type: string): boolean => /^(dt|ftr|sldNum)$/.test(type);

/** `at`: its number among the places of the slide, below zero when it has none. */
function placeIn(shape: DrawnShape): { type: string; size: number; at: number } | undefined {
	const atom = firstOf(shape.client, RECORD.placeholder);
	const footerAtom = firstOf(shape.client, RECORD.newerFooterPlace);
	if (atom && atom.end - atom.start >= 6) {
		const type = PLACE_KINDS[atom.buffer[atom.start + 4]];
		return type === undefined ? undefined : { type, size: atom.buffer[atom.start + 5], at: atom.buffer.readInt32LE(atom.start) };
	}
	const type = footerAtom ? PLACE_KINDS[footerAtom.buffer[footerAtom.start]] : undefined;
	return type && isFooter(type) ? { type, size: 0, at: -1 } : undefined;
}
/** The places among some shapes, each with a number of its own. */
export function placesOf(shapes: DrawnShape[], isMaster = false): Map<DrawnShape, Place> {
	const places = new Map<DrawnShape, Place>();
	const taken = new Set<number>();
	const fixed: Record<string, number> = { title: 0, ctrTitle: 0, ...(isMaster ? MASTER_FOOTER_INDEX : FOOTER_INDEX) };
	const found = shapes.flatMap(shape => {
		const place = placeIn(shape);
		return place ? [{ shape, place }] : [];
	});
	for (const { place } of found) {
		if (place.type in fixed) {
			continue;
		}
		if (place.at > 0 && place.at < 10 && !taken.has(place.at)) {
			taken.add(place.at);
		} else {
			place.at = -1;
		}
	}
	for (const { shape, place } of found) {
		let index = fixed[place.type] ?? place.at;
		if (index < 0) {
			for (index = 1; taken.has(index) || (index >= 10 && index < 13); index++) {
				// the next free one
			}
			taken.add(index);
		}
		places.set(shape, { type: place.type, size: place.size, index });
	}
	return places;
}
/** Says in a shape which place it is. */
export const placeXml = ({ type, size, index }: Place): string =>
	`<p:ph${attrs({ type: type || undefined, sz: PLACE_SIZES[size], idx: index || undefined })}/>`;

/** A place with a text of its own. `properties`: how it lies and looks. */
export function placeholderXml(id: number, place: Omit<Place, 'size'>, paragraph: string, properties = '<p:spPr/>', style = ''): string {
	const name = /itle/.test(place.type) ? 'Title' : 'Placeholder';
	return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${placeXml({ ...place, size: 0 })}</p:nvPr></p:nvSpPr>${properties}<p:txBody><a:bodyPr/>${style ? `<a:lstStyle>${style}</a:lstStyle>` : '<a:lstStyle/>'}<a:p>${paragraph}</a:p></p:txBody></p:sp>`;
}
/** A number of a slide that the program keeps right. */
export const slideNumberXml = (shown: string | number): string =>
	`<a:fld id="{B1A2C3D4-0002-4A5B-8C6D-000000000002}" type="slidenum"><a:rPr/><a:t>${shown}</a:t></a:fld>`;
