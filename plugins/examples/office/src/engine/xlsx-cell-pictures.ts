import { attribute, childNamed, childrenNamed, numberAttribute, parseXml, textOf, walk, localName, Xml } from '../core/xml';
import type { Package } from '../core/zip';

type Relations = ReturnType<Package['relations']>;

/** Pictures that fill a cell instead of lying on the sheet: the part of each, by the name WPS gives it in `DISPIMG`, or as `#` and the number (`vm`) Excel marks the cell with. */
export function readCellPictures(pkg: Package, relations: Relations): Map<string, string> {
	const pictures = new Map<string, string>();
	const partOf = (type: string) => {
		const relation = [...relations.values()].find(r => r.type === type && !r.external);
		return relation && pkg.find(relation.target);
	};
	const rootOf = (part: string | undefined) => (part === undefined ? undefined : parseXml(pkg.text(part)).children[0]);
	const pictureIn = (part: string, id: string | undefined) => {
		const relation = id === undefined ? undefined : pkg.relations(part).get(id);
		return relation && !relation.external ? pkg.find(relation.target) : undefined;
	};
	const ofWps = partOf('cellImage');
	const wpsRoot = rootOf(ofWps);
	for (const element of wpsRoot ? walk(wpsRoot) : []) {
		if (localName(element) === 'pic') {
			const name = attribute(childNamed(childNamed(element, 'nvPicPr'), 'cNvPr'), 'name');
			const picture = pictureIn(ofWps!, attribute(childNamed(childNamed(element, 'blipFill'), 'blip'), 'embed'));
			if (name && picture) {
				pictures.set(name, picture);
			}
		}
	}
	const relationsPart = partOf('richValueRel');
	if (relationsPart) {
		const pictureParts = childrenNamed(rootOf(relationsPart), 'rel').map(element => pictureIn(relationsPart, attribute(element, 'id')));
		const values = localPictures(rootOf(partOf('rdRichValue')), rootOf(partOf('rdRichValueStructure')));
		markedValues(rootOf(partOf('sheetMetadata'))).forEach((value, i) => {
			const picture = pictureParts[values[value ?? -1] ?? -1];
			if (picture) {
				pictures.set(`#${i + 1}`, picture);
			}
		});
	}
	return pictures;
}
/** For each value of the list whether it is a picture of the file, and which. */
function localPictures(valuesRoot: Xml | undefined, structuresRoot: Xml | undefined): (number | undefined)[] {
	const places = childrenNamed(structuresRoot, 's').map(structure =>
		attribute(structure, 't') === '_localImage'
			? childrenNamed(structure, 'k').findIndex(key => attribute(key, 'n') === '_rvRel:LocalImageIdentifier')
			: -1,
	);
	return childrenNamed(valuesRoot, 'rv').map(value => {
		const text = textOf(childrenNamed(value, 'v')[places[numberAttribute(value, 's') ?? -1] ?? -1]);
		return text ? Number(text) : undefined;
	});
}
/** Which value of the list each mark of a cell leads to. */
function markedValues(metadata: Xml | undefined): (number | undefined)[] {
	const type =
		childrenNamed(childNamed(metadata, 'metadataTypes'), 'metadataType').findIndex(
			element => attribute(element, 'name') === 'XLRICHVALUE',
		) + 1;
	const future = childrenNamed(metadata, 'futureMetadata').find(element => attribute(element, 'name') === 'XLRICHVALUE');
	const indexes = childrenNamed(future, 'bk').map(entry => {
		const link = [...walk(entry)].find(element => localName(element) === 'rvb');
		return numberAttribute(link, 'i');
	});
	return childrenNamed(childNamed(metadata, 'valueMetadata'), 'bk').map(mark => {
		const record = childrenNamed(mark, 'rc').find(element => type > 0 && numberAttribute(element, 't') === type);
		return indexes[numberAttribute(record, 'v') ?? -1];
	});
}
