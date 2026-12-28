import { childNamed, localName, tagOf, Xml } from '../core/xml';

/** Puts elements into their parent: in place of the one of that name, or where the order wants them; '' takes one away. */
export function place(xml: string, root: Xml, set: ReadonlyMap<string, string>, order: string[]): string {
	let written = '';
	let position = root.start;
	const left = new Map(set);
	const body = root.children;
	if (root.open === root.end && [...set.values()].some(Boolean)) {
		return (
			xml.slice(0, root.start) +
			tagOf(root).replace(/\s*\/>$/, '>') +
			order.flatMap(n => set.get(n) ?? []).join('') +
			`</${root.name}>` +
			xml.slice(root.end)
		);
	}
	for (const element of body) {
		const i = order.indexOf(localName(element));
		let before = '';
		if (i >= 0) {
			for (const name of order.slice(0, i)) {
				const insert = left.get(name);
				if (insert !== undefined && !childNamed(root, name)) {
					before += insert;
					left.delete(name);
				}
			}
		}
		const replacement = set.get(localName(element));
		if (before || replacement !== undefined) {
			written += xml.slice(position, element.start) + before;
			position = element.start;
			if (replacement !== undefined) {
				if (left.has(localName(element))) {
					written += replacement;
					left.delete(localName(element));
				}
				position = element.end;
			}
		}
	}
	return (
		xml.slice(0, root.start) +
		written +
		xml.slice(position, root.close) +
		order.flatMap(n => left.get(n) ?? []).join('') +
		xml.slice(root.close)
	);
}
