import { attribute, childNamed, childrenNamed, numberAttribute, parseXml, rawOf, tagOf, withAttrs, Xml } from '../core/xml';
import type { Package } from '../core/zip';
import { SHEET_NS, XML_HEAD } from './ooxml';

/** Cells whose formula may fill others say so by a number (`cm`) that leads to a list in a part of its own. */
const NAME = 'XLDAPR';
const XDA = 'http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray';
const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml';
const KIND = `<metadataType name="${NAME}" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/>`;
const FUTURE = `<futureMetadata name="${NAME}" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties xmlns:xda="${XDA}" fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>`;
const partOf = (pkg: Package): string | undefined => {
	const relation = [...pkg.relations(pkg.mainPart()).values()].find(x => x.type === 'sheetMetadata');
	return relation && !relation.external ? pkg.find(relation.target) : undefined;
};
const lists = (root: Xml): { type: number; marks: Xml[] } => ({
	type: childrenNamed(childNamed(root, 'metadataTypes'), 'metadataType').findIndex(element => attribute(element, 'name') === NAME) + 1,
	marks: childrenNamed(childNamed(root, 'cellMetadata'), 'bk'),
});

/** The numbers that mark such formulas in this file. */
export function spillMarks(pkg: Package): ReadonlySet<string> {
	const partName = partOf(pkg);
	const numbers = new Set<string>();
	if (partName) {
		const { type, marks } = lists(parseXml(pkg.text(partName)).children[0]);
		marks.forEach((mark, i) => {
			if (type && childrenNamed(mark, 'rc').some(r => numberAttribute(r, 't') === type)) {
				numbers.add(String(i + 1));
			}
		});
	}
	return numbers;
}
/** The number for one more of them, put into the file when it has none. */
export function spillMark(pkg: Package): string {
	const [existing] = spillMarks(pkg);
	if (existing) {
		return existing;
	}
	const partName = partOf(pkg);
	if (!partName) {
		const newPart = 'xl/metadata.xml';
		pkg.set(
			newPart,
			`${XML_HEAD}<metadata xmlns="${SHEET_NS}"><metadataTypes count="1">${KIND}</metadataTypes>${FUTURE}<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`,
		);
		pkg.contentType(newPart, TYPE);
		pkg.relate(pkg.mainPart(), 'sheetMetadata', newPart);
		return '1';
	}
	const xml = pkg.text(partName);
	const root = parseXml(xml).children[0];
	const types = childNamed(root, 'metadataTypes');
	const cells = childNamed(root, 'cellMetadata');
	const typeCount = childrenNamed(types, 'metadataType').length;
	const markCount = childrenNamed(cells, 'bk').length;
	const withOneMore = (el: Xml | undefined, name: string, element: string, count: number) =>
		el
			? `${withAttrs(tagOf(el).replace(/\s*\/>$/, '>'), { count })}${el.children.map(rawOf).join('')}${element}</${el.name}>`
			: `<${name} xmlns="${SHEET_NS}" count="1">${element}</${name}>`;
	const withNamespace = (s: string, tag: string) => s.replace(`<${tag}`, `<${tag} xmlns="${SHEET_NS}"`);
	const parts = root.children.map(element =>
		element === types
			? withOneMore(types, '', withNamespace(KIND, 'metadataType'), typeCount + 1)
			: element === cells
				? withNamespace(FUTURE, 'futureMetadata') +
					withOneMore(cells, '', withNamespace(`<bk><rc t="${typeCount + 1}" v="0"/></bk>`, 'bk'), markCount + 1)
				: rawOf(element),
	);
	if (!types) {
		parts.unshift(withOneMore(undefined, 'metadataTypes', KIND, 1));
	}
	if (!cells) {
		const index = parts.findIndex(p => /^<(?:[\w.-]+:)?(?:valueMetadata|extLst)\b/.test(p));
		parts.splice(
			index < 0 ? parts.length : index,
			0,
			withNamespace(FUTURE, 'futureMetadata') +
				withOneMore(undefined, 'cellMetadata', `<bk><rc t="${typeCount + 1}" v="0"/></bk>`, 1),
		);
	}
	pkg.set(
		partName,
		xml.slice(0, root.start) + tagOf(root).replace(/\s*\/>$/, '>') + parts.join('') + `</${root.name}>` + xml.slice(root.end),
	);
	return String(markCount + 1);
}
