import { Mark, Node } from 'prosemirror-model';
import { escapeAttr, escapeText } from '../core/escape';
import { Problem } from '../core/problem';
import {
	attribute,
	isSwitchedOn,
	childNamed,
	childrenNamed,
	localName,
	NO_ELEMENT,
	numberAttribute,
	parseXml,
	rawOf,
	tagOf,
	Xml,
} from '../core/xml';
import { Package } from '../core/zip';
import { BUILT_IN, parsedProperties, Looks, paraLook, patch, Sheet, styleXml, val } from './looks';
import { Reader, Source, TWIP } from './read';
import { makeSchema, PartKind, partsOf, Said, storeOf } from './schema';
import { Paper, sectionOf } from './section';
import { levelXml, OwnList, readSheet, sheetWith } from './styles';

export const schema = makeSchema();
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15_NS = 'http://schemas.microsoft.com/office/word/2012/wordml';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
/** A picture put in here: its bytes, by the name the document uses for it (`office:` before it in the XML). */
export type Media = Record<string, { bytes: Uint8Array; type: 'png' | 'jpeg' | 'gif' }>;
const NOTE_PARTS = [
	['footnotes', 'footnote'],
	['endnotes', 'endnote'],
	['comments', 'comment'],
] as const;
const MARGIN_PARTS = [
	['header', 'hdr'],
	['footer', 'ftr'],
] as const;
/** Settings that can be changed here, in the order the file wants them, with what may stand before each. */
const SETTINGS = { track: 'trackRevisions', even: 'evenAndOddHeaders' } as const;
const SETTINGS_ORDER =
	'writeProtection view zoom removePersonalInformation removeDateAndTime doNotDisplayPageBoundaries displayBackgroundShape printPostScriptOverText printFractionalCharacterWidth printFormsData embedTrueTypeFonts embedSystemFonts saveSubsetFonts saveFormsData mirrorMargins alignBordersAndEdges bordersDoNotSurroundHeader bordersDoNotSurroundFooter gutterAtTop hideSpellingErrors hideGrammaticalErrors activeWritingStyle proofState formsDesign attachedTemplate linkStyles stylePaneFormatFilter stylePaneSortMethod documentType mailMerge revisionView trackRevisions doNotTrackMoves doNotTrackFormatting documentProtection autoFormatOverride styleLockTheme styleLockQFSet defaultTabStop autoHyphenation consecutiveHyphenLimit hyphenationZone doNotHyphenateCaps showEnvelope summaryLength clickAndTypeStyle defaultTableStyle evenAndOddHeaders'.split(
		' ',
	);

/** What the page has to know of a file besides its text. */
export interface Facts {
	title: string;
	author: string;
	/** Changes are recorded; even pages have headers of their own. */ track: boolean;
	even: boolean;
	/** From one usual tab stop to the next, in points. */ tab: number;
	/** Pictures of the main part, by their relation. */ pictures: Record<string, string>;
	/** The way Word lays the text out: 15 since 2013. */ mode: number;
}
/** A Word file: the document for the editor, and how it is written back so that only what was edited is new. */
export class DocxFile {
	readonly doc: Node;
	readonly sheet: Sheet;
	readonly paper: Paper;
	/** What the page has to know of the file besides its text. */ readonly facts: Facts;
	private readonly main: string;
	private readonly xml: string;
	private readonly body: Xml;
	private readonly sect?: Xml;
	private readonly from: Source = [];
	private readonly rels: ReturnType<Package['relations']>;
	private readonly lost: Set<string>;
	private readonly parts = new Map<string, string>();

	constructor(readonly source: Buffer) {
		const pkg = new Package(source);
		this.main = pkg.mainPart();
		this.xml = pkg.text(this.main);
		this.rels = pkg.relations(this.main);
		const root = parseXml(this.xml);
		const document = root.children.find(child => localName(child) === 'document');
		const body = childNamed(document, 'body');
		if (!body || body.name !== 'w:body') {
			throw new Problem('damaged', this.main);
		}
		this.body = body;
		for (const relation of this.rels.values()) {
			const name = relation.external ? undefined : pkg.find(relation.target);
			if (name && !this.parts.has(relation.type)) {
				this.parts.set(relation.type, name);
			}
		}
		const rootOf = (type: string) => {
			const name = this.parts.get(type);
			return name ? parseXml(pkg.text(name)).children[0] : undefined;
		};
		const settings = rootOf('settings');
		this.sheet = readSheet(rootOf('styles'), rootOf('numbering'), rootOf('theme'));
		const coreName = [...pkg.relations('').values()].find(relation => relation.type === 'core-properties')?.target;
		const properties = coreName && pkg.has(coreName) ? parseXml(pkg.text(coreName)).children[0] : undefined;
		const property = (name: string) => {
			const element = childNamed(properties, name);
			return element ? plainText(element) : '';
		};
		this.facts = {
			title: property('title'),
			author: property('creator'),
			track: isSwitchedOn(childNamed(settings, 'trackRevisions')),
			even: isSwitchedOn(childNamed(settings, 'evenAndOddHeaders')),
			tab: (numberAttribute(childNamed(settings, 'defaultTabStop'), 'val') ?? 720) / 20,
			mode:
				numberAttribute(
					childrenNamed(childNamed(settings, 'compat'), 'compatSetting').find(
						setting => attribute(setting, 'name') === 'compatibilityMode',
					),
					'val',
				) ?? 12,
			pictures: Object.fromEntries(
				[...this.rels]
					.filter(([, relation]) => relation.type === 'image' && !relation.external)
					.map(([id, relation]) => [id, relation.target]),
			),
		};
		const lastElement = body.children[body.children.length - 1];
		this.sect = lastElement && localName(lastElement) === 'sectPr' ? lastElement : undefined;
		const sectionXml = this.sect ? rawOf(this.sect) : '';
		this.paper = sectionOf(sectionXml || '<w:sectPr/>').paper;
		const mainReader = new Reader(schema, this.rels, this.from);
		const blocks = mainReader.blocks(body, this.sect);
		const orEmptyParagraph = (nodes: Node[]) => (nodes.length ? nodes : [schema.nodes.para.create()]);
		const parts: Node[] = [];
		const addPart = (element: Xml, reader: Reader, kind: PartKind, id: string, info: Said = {}) =>
			parts.push(
				reader.whole(element, source =>
					schema.nodes.part.create({ src: source, kind, id, info }, orEmptyParagraph(reader.blocks(element))),
				),
			);
		for (const [kind] of MARGIN_PARTS) {
			for (const [id, relation] of this.rels) {
				if (relation.type === kind && !relation.external && pkg.has(relation.target) && this.xml.includes(`"${id}"`)) {
					addPart(
						parseXml(pkg.text(relation.target)).children[0],
						new Reader(schema, pkg.relations(relation.target), this.from, 1e6 * (parts.length + 1)),
						kind,
						id,
					);
				}
			}
		}
		const commentExtras = new Map(
			childrenNamed(rootOf('commentsExtended'), 'commentEx').map(entry => [
				attribute(entry, 'paraId') ?? '',
				{ up: attribute(entry, 'paraIdParent'), done: attribute(entry, 'done') === '1' },
			]),
		);
		const idByParagraph = new Map<string, string>();
		for (const [type, tag] of NOTE_PARTS) {
			const name = this.parts.get(type);
			const notesRoot = rootOf(type);
			if (!name || !notesRoot) {
				continue;
			}
			const reader = new Reader(schema, pkg.relations(name), this.from, 1e6 * (parts.length + 1));
			const notes = childrenNamed(notesRoot, tag).filter(
				note => tag === 'comment' || !attribute(note, 'type') || attribute(note, 'type') === 'normal',
			);
			const lastParagraphId = (note: Xml) => paraId(childrenNamed(note, 'p'));
			if (tag === 'comment') {
				notes.forEach(note => idByParagraph.set(lastParagraphId(note), attribute(note, 'id') ?? ''));
			}
			for (const note of notes) {
				const extra = tag === 'comment' ? commentExtras.get(lastParagraphId(note)) : undefined;
				addPart(
					note,
					reader,
					tag,
					attribute(note, 'id') ?? '',
					tag === 'comment'
						? {
								by: attribute(note, 'author'),
								initials: attribute(note, 'initials'),
								at: attribute(note, 'date'),
								...(extra?.up ? { up: idByParagraph.get(extra.up) } : {}),
								...(extra?.done ? { done: true } : {}),
							}
						: {},
				);
			}
		}
		this.doc = schema.nodes.doc.create(null, [...orEmptyParagraph(blocks), schema.nodes.store.create({ sect: sectionXml }, parts)]);
		this.lost = new Set(strays(this.doc).keys);
	}

	/** The document's file with `doc` in it. */
	save(doc: Node, media: Media): Uint8Array {
		if (doc.eq(this.doc)) {
			return new Uint8Array(this.source);
		}
		const pkg = new Package(this.source);
		const lost = strays(doc, this.lost);
		const used = new Set<number>();
		const oldStore = storeOf(this.doc);
		const store = storeOf(doc);
		const isOwn = (src: number, node: Node) => src >= 0 && src < this.from.length && this.from[src].node.type === node.type;
		const isSame = (node: Node) =>
			isOwn(node.attrs.src as number, node) && !lost.around.has(node) && this.from[node.attrs.src as number].node.eq(node);
		let shapeId = 0;
		for (const match of this.xml.matchAll(/<wp:docPr\b[^>]*?\sid="(\d+)"/g)) {
			shapeId = Math.max(shapeId, +match[1]);
		}
		const files = new Map<string, string>();
		const writerFor = (part: string, xml: string) =>
			new Writer(
				pkg,
				part,
				/^[^]*?<w:\w+\s[^>]*xmlns:r=/.test(xml.slice(0, 20000)),
				this.from,
				used,
				lost,
				media,
				files,
				() => ++shapeId,
				this.paper,
			);
		// headers and footers: their parts first, because sections name them by the relation
		const relationIds = new Map<string, string>();
		const sectionTexts = [store.attrs.sect as string];
		doc.descendants(node => {
			if (node.type.name === 'para' && (node.attrs.ppr as string).includes('<w:sectPr')) {
				sectionTexts.push(node.attrs.ppr as string);
			}
			return !node.isAtom && node.type.name !== 'para';
		});
		for (const { node, kind, id } of partsOf(doc)) {
			const root = MARGIN_PARTS.find(margin => margin[0] === kind)?.[1];
			if (!root || isSame(node)) {
				continue;
			}
			const src = node.attrs.src as number;
			const partName = isOwn(src, node) ? pkg.find(this.rels.get(id)!.target)! : undefined;
			if (partName) {
				const xml = pkg.text(partName);
				const element = this.from[src].el;
				const writer = writerFor(partName, xml);
				pkg.set(
					partName,
					`${xml.slice(0, element.start)}${tagOf(element).replace(/\s*\/>$/, '>')}${writer.all(node)}</${element.name}>${xml.slice(element.end)}`,
				);
				continue;
			}
			if (!sectionTexts.some(text => text.includes(`r:id="${id}"`))) {
				continue;
			}
			let number = 1;
			while (pkg.has(`word/${kind}${number}.xml`)) {
				number++;
			}
			const part = `word/${kind}${number}.xml`;
			pkg.set(part, '');
			pkg.contentType(part, `${CONTENT_TYPE}${kind}+xml`);
			relationIds.set(id, pkg.relate(this.main, kind, part));
			pkg.set(
				part,
				`${XML_HEAD}<w:${root} xmlns:w="${W_NS}" xmlns:r="${REL_NS}">${writerFor(part, '<w:x xmlns:r=').all(node)}</w:${root}>`,
			);
		}
		const withRealIds = (xml: string) =>
			relationIds.size
				? xml.replace(/r:id="(office[^"]*)"/g, (whole, id) => (relationIds.has(id) ? `r:id="${relationIds.get(id)}"` : whole))
				: xml;
		const writer = writerFor(this.main, this.xml);
		const start = this.xml.slice(0, this.body.open).replace(/<w:body\s*\/>$/, '<w:body>');
		const lastBlock = doc.childCount > 1 ? doc.child(doc.childCount - 2) : undefined;
		const text = writer.all(doc);
		const section = store.attrs.sect as string;
		const ending = section === oldStore.attrs.sect ? (this.sect ? this.xml.slice(this.sect.start, this.body.close) : '') : section;
		pkg.set(
			this.main,
			`${start}${withRealIds(`${text}${lastBlock?.type.name === 'table' ? '<w:p/>' : ''}${ending}`)}${this.body.open === this.body.end ? '</w:body>' : ''}${this.xml.slice(this.body.close)}`,
		);
		this.notes(pkg, doc, isSame, writerFor);
		this.support(pkg, doc);
		this.settings(pkg, store);
		return new Uint8Array(pkg.build());
	}

	/** The part for something, made if the file has none. */
	private part(pkg: Package, type: string, root: string, namespaces = ''): string {
		const existing = this.parts.get(type);
		if (existing && pkg.has(existing)) {
			return existing;
		}
		const name = `word/${type}.xml`;
		if (!pkg.has(name)) {
			pkg.set(name, `${XML_HEAD}<w:${root} xmlns:w="${W_NS}" xmlns:r="${REL_NS}"${namespaces}></w:${root}>`);
			pkg.contentType(name, `${CONTENT_TYPE}${type}+xml`);
			pkg.relate(this.main, type, name);
		}
		return name;
	}
	private add(pkg: Package, name: string, root: string, text: string, before?: RegExp): void {
		let xml = pkg.text(name).replace(new RegExp(`<w:${root}([^>]*)/>\\s*$`), `<w:${root}$1></w:${root}>`);
		const match = before?.exec(xml);
		const at = match ? match.index : xml.lastIndexOf(`</w:${root}>`);
		xml = xml.slice(0, at) + text + xml.slice(at);
		pkg.set(name, xml);
	}

	/** Notes and comments; one that the text no longer points to is gone with its place. */
	private notes(pkg: Package, doc: Node, isSame: (n: Node) => boolean, writerFor: (part: string, xml: string) => Writer): void {
		const pointedIn = (root: Node) => {
			const keys = new Set<string>();
			root.descendants(node => {
				if (node.type.name === 'bit' && /^(footnote|endnote|comment)$/.test(node.attrs.kind as string)) {
					keys.add(`${node.attrs.kind}:${node.attrs.title}`);
				}
				return !node.isAtom || node.type.name === 'store';
			});
			return keys;
		};
		const pointedNow = pointedIn(doc);
		const pointedBefore = pointedIn(this.doc);
		const parts = partsOf(doc);
		const oldParts = partsOf(this.doc);
		for (const [type, kind] of NOTE_PARTS) {
			const oldNotes = oldParts.filter(part => part.kind === kind);
			const notes = parts.filter(part => part.kind === kind);
			const threadOf = (part: (typeof parts)[0]) => (part.node.attrs.info as Said).up ?? part.id;
			const kept = notes.filter(
				part =>
					pointedNow.has(`${kind}:${part.id}`) ||
					(!pointedBefore.has(`${kind}:${part.id}`) && this.from[part.node.attrs.src as number]?.node.type.name === 'part') ||
					(kind === 'comment' && pointedNow.has(`comment:${threadOf(part)}`)),
			);
			if (kept.length === oldNotes.length && kept.every((part, index) => part.node.eq(oldNotes[index].node))) {
				continue;
			}
			if (!kept.length && !oldNotes.length) {
				continue;
			}
			const isNew = !this.parts.get(type);
			const name = this.part(pkg, type, type);
			if (isNew && kind !== 'comment') {
				this.add(
					pkg,
					name,
					type,
					`<w:${kind} w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:${kind}><w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`,
				);
			}
			const xml = pkg.text(name);
			const root = parseXml(xml).children[0];
			const noteWriter = writerFor(name, xml);
			const oldIds = new Set(oldNotes.map(part => part.id));
			const texts = kept.map(part => {
				if (isSame(part.node)) {
					return rawOf(this.from[part.node.attrs.src as number].el);
				}
				const info = part.node.attrs.info as Said;
				const src = part.node.attrs.src as number;
				const element = this.from[src]?.node.type.name === 'part' ? this.from[src].el : undefined;
				return `${element ? tagOf(element).replace(/\s*\/>$/, '>') : `<w:${kind} w:id="${escapeAttr(part.id)}"${kind === 'comment' ? ` w:author="${escapeAttr(info.by ?? '')}"${info.at ? ` w:date="${escapeAttr(info.at)}"` : ''} w:initials="${escapeAttr(info.initials ?? '')}"` : ''}>`}${noteWriter.all(part.node)}</w:${kind}>`;
			});
			if (kind === 'comment') {
				this.threads(pkg, kept, texts);
			}
			const others = root.children
				.filter(child => !(localName(child) === kind && oldIds.has(attribute(child, 'id') ?? '')))
				.map(rawOf)
				.join('');
			pkg.set(
				name,
				`${xml.slice(0, root.start)}${tagOf(root).replace(/\s*\/>$/, '>')}${others}${texts.join('')}</${root.name}>${xml.slice(root.end)}`,
			);
			if (kind === 'comment' && texts.some(text => text.includes('w14:paraId')) && !/xmlns:w14=/.test(tagOf(root))) {
				pkg.set(name, pkg.text(name).replace(/(<w:comments\b[^>]*?)(\/?>)/, `$1 xmlns:w14="${W14_NS}"$2`));
			}
		}
	}
	/** Which comment answers which, and which are settled: a part of its own that knows comments by their last paragraph. */
	private threads(pkg: Package, comments: { node: Node; id: string }[], texts: string[]): void {
		const infos = comments.map(comment => comment.node.attrs.info as Said);
		const isNeeded = infos.some(info => info.up !== undefined || info.done) || this.parts.has('commentsExtended');
		if (!isNeeded) {
			return;
		}
		const ids = new Map<string, string>();
		comments.forEach((comment, index) => {
			let id = paraId(childrenNamed(parseXml(texts[index]).children[0], 'p'));
			if (!id) {
				id = (0x10000000 + (((parseInt(comment.id, 10) || index) * 7919) % 0x60000000)).toString(16).toUpperCase().padStart(8, '0');
				const at =
					texts[index].lastIndexOf('<w:p>') > texts[index].lastIndexOf('<w:p ')
						? texts[index].lastIndexOf('<w:p>')
						: texts[index].lastIndexOf('<w:p ');
				texts[index] = `${texts[index].slice(0, at + 4)} w14:paraId="${id}"${texts[index].slice(at + 4)}`;
			}
			ids.set(comment.id, id);
		});
		const name = this.parts.get('commentsExtended') ?? 'word/commentsExtended.xml';
		const rows = comments
			.map(
				(comment, index) =>
					`<w15:commentEx w15:paraId="${ids.get(comment.id)}"${infos[index].up !== undefined && ids.has(infos[index].up!) ? ` w15:paraIdParent="${ids.get(infos[index].up!)}"` : ''} w15:done="${infos[index].done ? 1 : 0}"/>`,
			)
			.join('');
		if (!pkg.has(name)) {
			pkg.set(name, `${XML_HEAD}<w15:commentsEx xmlns:w15="${W15_NS}"></w15:commentsEx>`);
			pkg.contentType(name, `${CONTENT_TYPE}commentsExtended+xml`);
			pkg.relate(
				this.main,
				'commentsExtended',
				name,
				false,
				'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
			);
		}
		const xml = pkg.text(name);
		const root = parseXml(xml).children[0];
		pkg.set(name, `${xml.slice(0, root.start)}${tagOf(root).replace(/\s*\/>$/, '>')}${rows}</${root.name}>${xml.slice(root.end)}`);
	}
	private settings(pkg: Package, store: Node): void {
		const settings = store.attrs.set as Partial<Record<keyof typeof SETTINGS, boolean>>;
		const changed = (Object.keys(SETTINGS) as (keyof typeof SETTINGS)[]).filter(
			key => settings[key] !== undefined && settings[key] !== this.facts[key],
		);
		if (!changed.length) {
			return;
		}
		const name = this.part(pkg, 'settings', 'settings');
		for (const key of changed) {
			const tag = SETTINGS[key];
			let xml = pkg.text(name).replace(new RegExp(`<w:${tag}\\b[^>]*/>`), '');
			if (settings[key]) {
				xml = xml.replace(/<w:settings([^>]*)\/>\s*$/, '<w:settings$1></w:settings>');
				const root = parseXml(xml).children[0];
				const before = SETTINGS_ORDER.slice(0, SETTINGS_ORDER.indexOf(tag));
				const previous = root.children.filter(element => before.includes(localName(element))).pop();
				const insertAt = previous?.end ?? root.open;
				xml = `${xml.slice(0, insertAt)}<w:${tag}/>${xml.slice(insertAt)}`;
			}
			pkg.set(name, xml);
		}
	}
	/** The styles and lists that were made or changed here, and those of Word's own that the text uses and the file did not have. */
	private support(pkg: Package, doc: Node): void {
		const lists = new Set<number>();
		const styles = new Set<string>();
		const madeStyles = storeOf(doc).attrs.styles as Record<string, string>;
		const missing = new Set<string>();
		/* a style that the file names and does not have stays missing, or its text would look different */ this.doc.descendants(node => {
			const id = node.type.name === 'para' && node.attrs.ppr ? paraLook(parsedProperties(node.attrs.ppr as string)).style : undefined;
			if (id && !this.sheet.styles[id]) {
				missing.add(id);
			}
			return node.type.name !== 'para' && (!node.isAtom || node.type.name === 'store');
		});
		doc.descendants(node => {
			if (node.type.name !== 'para') {
				return !node.isAtom || node.type.name === 'store';
			}
			const look = node.attrs.ppr ? paraLook(parsedProperties(node.attrs.ppr as string)) : {};
			if (look.num && look.num.id >= this.sheet.ownLists) {
				lists.add(look.num.id);
			}
			if (look.style && !this.sheet.styles[look.style] && !madeStyles[look.style] && !missing.has(look.style)) {
				styles.add(look.style);
			}
			return false;
		});
		for (const xml of Object.values(madeStyles)) {
			const list = paraLook(childNamed(parseXml(xml).children[0], 'pPr') ?? NO_ELEMENT).num;
			if (list && list.id >= this.sheet.ownLists) {
				lists.add(list.id);
			}
		}
		this.addStyles(pkg, madeStyles, styles);
		this.addLists(pkg, doc, lists);
	}
	/** Writes the styles that were made or changed here, and those of Word's own that are `used`. */
	private addStyles(pkg: Package, madeStyles: Record<string, string>, used: ReadonlySet<string>): void {
		const added = BUILT_IN.filter(style => used.has(style.id));
		const normal = this.sheet.normal ?? 'Normal';
		if (added.length || Object.keys(madeStyles).length) {
			const name = this.part(pkg, 'styles', 'styles');
			if (!this.sheet.normal && !madeStyles.Normal) {
				this.add(
					pkg,
					name,
					'styles',
					'<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>',
				);
			}
			let xml = pkg.text(name);
			for (const element of childrenNamed(parseXml(xml).children[0], 'style').reverse()) {
				const replacement = madeStyles[attribute(element, 'styleId') ?? ''];
				if (replacement) {
					xml = xml.slice(0, element.start) + replacement + xml.slice(element.end);
				}
			}
			pkg.set(name, xml);
			this.add(
				pkg,
				name,
				'styles',
				[
					...Object.entries(madeStyles)
						.filter(([id]) => !this.sheet.styles[id])
						.map(([, xml]) => xml),
					...added.map(style => styleXml(style, normal)),
				].join(''),
			);
		}
	}
	/** Writes the lists with these numbers, and those they are based on. */
	private addLists(pkg: Package, doc: Node, lists: Set<number>): void {
		if (!lists.size) {
			return;
		}
		const ownLists = storeOf(doc).attrs.lists as Record<number, OwnList>;
		const looks = new Looks(sheetWith(this.sheet, doc));
		const name = this.part(pkg, 'numbering', 'numbering');
		const text = pkg.text(name);
		const abstractIds = new Map(
			childrenNamed(parseXml(text).children[0], 'num').map(element => [
				numberAttribute(element, 'numId'),
				attribute(childNamed(element, 'abstractNumId'), 'val'),
			]),
		);
		let abstractId = Math.max(-1, ...[...text.matchAll(/w:abstractNumId="(\d+)"/g)].map(match => +match[1]));
		const abstractXml: string[] = [];
		const numXml: string[] = [];
		const newAbstractIds = new Map<number, number>();
		for (const listId of [...lists]) {
			const basedOn = ownLists[listId]?.like;
			if (basedOn !== undefined && basedOn >= this.sheet.ownLists) {
				lists.add(basedOn);
			}
		}
		for (const listId of [...lists].sort((first, second) => first - second)) {
			const ownList = ownLists[listId];
			const basedOn = ownList?.like;
			const inherited = basedOn === undefined ? undefined : (abstractIds.get(basedOn) ?? newAbstractIds.get(basedOn));
			let usedAbstractId = inherited;
			if (usedAbstractId === undefined) {
				usedAbstractId = ++abstractId;
				newAbstractIds.set(listId, usedAbstractId);
				const levels = Array.from({ length: Math.max(1, Math.min(9, ownList?.levels?.length ?? 9)) }, (_, level) =>
					looks.level(listId, level)!,
				);
				abstractXml.push(
					`<w:abstractNum w:abstractNumId="${usedAbstractId}"><w:multiLevelType w:val="${levels.some(level => /%\d.*%\d/.test(level.text)) ? 'multilevel' : 'hybridMultilevel'}"/>${levels.map(levelXml).join('')}</w:abstractNum>`,
				);
			}
			numXml.push(
				`<w:num w:numId="${listId}"><w:abstractNumId w:val="${usedAbstractId}"/>${Object.entries(ownList?.starts ?? {})
					.map(([level, start]) => `<w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride>`)
					.join('')}</w:num>`,
			);
		}
		this.add(pkg, name, 'numbering', abstractXml.join(''), /<w:num\s|<w:numIdMacAtCleanup\b/);
		this.add(pkg, name, 'numbering', numXml.join(''), /<w:numIdMacAtCleanup\b/);
	}

	/** A new, empty document. */
	static blank(): Uint8Array {
		const pkg = Package.empty();
		const contentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
		pkg.set(
			'[Content_Types].xml',
			`${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`,
		);
		pkg.contentType('word/document.xml', `${contentType}document.main+xml`);
		pkg.contentType('word/styles.xml', `${contentType}styles+xml`);
		pkg.relate('', 'officeDocument', 'word/document.xml');
		pkg.set(
			'word/document.xml',
			`${XML_HEAD}<w:document xmlns:w="${W_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
		);
		pkg.relate('word/document.xml', 'styles', 'word/styles.xml');
		pkg.set(
			'word/styles.xml',
			`${XML_HEAD}<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${BUILT_IN.map(style => styleXml(style, 'Normal')).join('')}<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('')}</w:tblBorders></w:tblPr></w:style></w:styles>`,
		);
		return new Uint8Array(pkg.build());
	}
}

const plainText = (element: Xml): string => unescaped(element.source.slice(element.open, element.close));
const unescaped = (xml: string): string =>
	xml
		.replace(/<[^>]*>/g, '')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, '&')
		.trim();
/** The mark of a comment's last paragraph, by which other parts of the file know the comment. */
const paraId = (paragraphs: Xml[]): string => attribute(paragraphs[paragraphs.length - 1], 'w14:paraId') ?? '';

/** Writes the text of one part of the file. */
class Writer {
	private readonly links = new Map<string, string>();
	private readonly pictures = new Map<string, string>();
	private readonly seen = new Set<number>();
	private readonly R: string;
	constructor(
		private readonly pkg: Package,
		private readonly part: string,
		declaresRelations: boolean,
		private readonly from: Source,
		private readonly used: Set<number>,
		private readonly bad: Strays,
		private readonly media: Media,
		/** Pictures that are in the file already, by their name here. */ private readonly files: Map<string, string>,
		private readonly shape: () => number,
		private readonly paper: Paper,
	) {
		this.R = declaresRelations ? '' : ` xmlns:r="${REL_NS}"`;
	}
	private own(src: number, node: Node): boolean {
		return src >= 0 && src < this.from.length && this.from[src].node.type === node.type && !this.used.has(src);
	}
	private tag(src: number, name: string, own: boolean): string {
		return own ? tagOf(this.from[src].el).replace(/\s*\/>$/, '>') : `<${name}>`;
	}
	/** A piece that is what it was, as the file has it. */
	private raw(node: Node): string | undefined {
		const source = node.attrs.src as number;
		if (!this.own(source, node) || this.bad.around.has(node) || !this.from[source].node.eq(node)) {
			return undefined;
		}
		this.used.add(source);
		node.descendants(child => {
			if (child.attrs.src >= 0) {
				this.used.add(child.attrs.src as number);
			}
			return !child.isTextblock;
		});
		return rawOf(this.from[source].el);
	}
	private link(href: string): string {
		if (href.startsWith('#')) {
			return `<w:hyperlink w:anchor="${escapeAttr(href.slice(1))}" w:history="1">`;
		}
		let id = this.links.get(href);
		if (!id) {
			id = this.pkg.relate(this.part, 'hyperlink', href, true);
			this.links.set(href, id);
		}
		return `<w:hyperlink r:id="${id}" w:history="1"${this.R}>`;
	}
	/** A picture put in here gets its file, its relation and a number of its own; one of the file is written as it is. */
	private pic(xml: string): string {
		const key = /"office:(\w+)"/.exec(xml)?.[1];
		if (!key) {
			return xml;
		}
		const picture = this.media[key];
		if (!picture) {
			throw new Problem('cannotKeep', key);
		}
		let id = this.pictures.get(key);
		if (!id) {
			let file = this.files.get(key);
			if (!file) {
				const extension = picture.type === 'jpeg' ? 'jpg' : picture.type;
				let number = 1;
				while (this.pkg.has(`word/media/office${number}.${extension}`)) {
					number++;
				}
				file = `word/media/office${number}.${extension}`;
				this.pkg.set(file, Buffer.from(picture.bytes));
				this.pkg.defaultType(extension, `image/${picture.type}`);
				this.files.set(key, file);
			}
			id = this.pkg.relate(this.part, 'image', file);
			this.pictures.set(key, id);
		}
		const shapeId = this.shape();
		return xml.replace(`"office:${key}"`, `"${id}"${this.R}`).replace(/(<(?:wp:docPr|pic:cNvPr) id=")0"/g, `$1${shapeId}"`);
	}
	private text(text: string, isDeleted: boolean): string {
		const tag = isDeleted ? 'delText' : 't';
		return text
			.split(/([\t\n\u2011\u00ad])/)
			.map(piece =>
				piece === '\t'
					? '<w:tab/>'
					: piece === '\n'
						? '<w:br/>'
						: piece === '\u2011'
							? '<w:noBreakHyphen/>'
							: piece === '\u00ad'
								? '<w:softHyphen/>'
								: piece
									? `<w:${tag} xml:space="preserve">${escapeText(piece)}</w:${tag}>`
									: '',
			)
			.join('');
	}
	private inline(paragraph: Node): string {
		let xml = '';
		let openRun: string | undefined;
		let isDeleted = false;
		const openHolds: Mark[] = [];
		const endRun = () => {
			if (openRun !== undefined) {
				xml += '</w:r>';
				openRun = undefined;
			}
		};
		const switchHolds = (holds: Mark[]) => {
			let common = 0;
			while (common < openHolds.length && common < holds.length && openHolds[common].eq(holds[common])) {
				common++;
			}
			if (common < openHolds.length || common < holds.length) {
				endRun();
			}
			while (openHolds.length > common) {
				const hold = openHolds.pop()!;
				xml += hold.attrs.kind === 'link' && !hold.attrs.open ? '</w:hyperlink>' : (hold.attrs.close as string);
			}
			for (const hold of holds.slice(common)) {
				let start =
					hold.attrs.kind === 'link' && !hold.attrs.open ? this.link(hold.attrs.href as string) : (hold.attrs.open as string);
				if (this.seen.has(hold.attrs.id as number) && hold.attrs.kind === 'sdt') {
					start = start.replace(/<w:id\s[^>]*\/>/, '');
				}
				this.seen.add(hold.attrs.id as number);
				xml += start;
				openHolds.push(hold);
			}
			isDeleted = openHolds.some(hold => (hold.attrs.open as string).startsWith('<w:del '));
		};
		// a link may be around a tracked change, not the other way about
		const depthOf = (hold: Mark) => (hold.attrs.kind === 'ins' || hold.attrs.kind === 'del' ? 1 : 0);
		paragraph.forEach(node => {
			if (this.bad.nodes.has(node)) {
				return;
			}
			switchHolds(
				node.marks
					.filter(mark => mark.type.name === 'hold')
					.sort((first, second) => depthOf(first) - depthOf(second) || (first.attrs.id as number) - (second.attrs.id as number)),
			);
			if (node.attrs.whole) {
				endRun();
				xml += node.attrs.xml as string;
				return;
			}
			const rpr = (node.marks.find(mark => mark.type.name === 'run')?.attrs.rpr as string | undefined) ?? '';
			if (openRun !== rpr) {
				endRun();
				xml += `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}`;
				openRun = rpr;
			}
			xml += node.isText
				? this.text(node.text!, isDeleted)
				: node.type.name === 'pic'
					? this.pic(node.attrs.xml as string)
					: node.attrs.kind === 'shape'
						? (node.attrs.xml as string).replace(/(<wp:docPr id=")0"/, (_, a) => `${a}${this.shape()}"`)
						: (node.attrs.xml as string).replace(
								/^(<\/?w:)(?:delI|i)nstrText\b|(<\/w:)(?:delI|i)nstrText>$/g,
								(_, start, end) =>
									isDeleted
										? `${start ?? end}delInstrText${end ? '>' : ''}`
										: `${start ?? end}instrText${end ? '>' : ''}`,
							);
		});
		switchHolds([]);
		endRun();
		return xml;
	}
	private block(node: Node): string {
		const raw = this.raw(node);
		if (raw !== undefined) {
			return raw;
		}
		const src = node.attrs.src as number;
		const own = this.own(src, node);
		if (own) {
			this.used.add(src);
		}
		switch (node.type.name) {
			case 'para':
				return `${this.tag(src, 'w:p', own)}${node.attrs.ppr ? `<w:pPr>${node.attrs.ppr}</w:pPr>` : ''}${this.inline(node)}</w:p>`;
			case 'wrap':
				return `${node.attrs.open}${this.all(node)}${node.attrs.close}`;
			case 'table':
				return this.table(node, src, own);
			case 'store':
				return '';
			default:
				return node.attrs.xml as string;
		}
	}
	all(node: Node): string {
		let xml = '';
		node.forEach(child => {
			xml += this.block(child);
		});
		return xml;
	}
	private table(table: Node, src: number, own: boolean): string {
		const oldWidths = childrenNamed(parsedProperties(table.attrs.grid as string), 'gridCol').map(column =>
			Math.round((numberAttribute(column, 'w') ?? 0) / TWIP),
		);
		const spans: ({ cell: Node; no: number } | undefined)[] = [];
		const rows: { row: Node; at: { cell: Node; no: number; col: number }[] }[] = [];
		const widths: number[] = [];
		let colCount = 0;
		table.forEach(row => {
			const cells: { cell: Node; no: number; col: number }[] = [];
			let col = 0;
			const passSpans = () => {
				for (let span = spans[col]; span; span = spans[col]) {
					cells.push({ cell: span.cell, no: span.no, col });
					const colspan = span.cell.attrs.colspan as number;
					const below = span.no + 1 < (span.cell.attrs.rowspan as number) ? { cell: span.cell, no: span.no + 1 } : undefined;
					for (let offset = 0; offset < colspan; offset++) {
						spans[col + offset] = below;
					}
					col += colspan;
				}
			};
			passSpans();
			row.forEach(cell => {
				const colspan = cell.attrs.colspan as number;
				const colwidth = cell.attrs.colwidth as number[] | null;
				cells.push({ cell, no: 0, col });
				for (let offset = 0; offset < colspan; offset++) {
					spans[col + offset] = (cell.attrs.rowspan as number) > 1 ? { cell, no: 1 } : undefined;
					if (colwidth?.[offset]) {
						widths[col + offset] ??= colwidth[offset];
					}
				}
				col += colspan;
				passSpans();
			});
			colCount = Math.max(colCount, col);
			rows.push({ row, at: cells });
		});
		const keepsGrid =
			table.attrs.odd ||
			(oldWidths.length === colCount &&
				oldWidths.every((width, col) => widths[col] === undefined || Math.abs(width - widths[col]) <= 1));
		const meanWidth =
			widths.filter(Boolean).reduce((sum, width) => sum + width, 0) / Math.max(1, widths.filter(Boolean).length) ||
			Math.floor(((this.paper.w - this.paper.left - this.paper.right) * 4) / 3 / Math.max(1, colCount));
		const sizes = Array.from({ length: colCount }, (_, col) => widths[col] ?? meanWidth);
		const grid = keepsGrid
			? (table.attrs.grid as string)
			: sizes.map(width => `<w:gridCol w:w="${Math.round(width * TWIP)}"/>`).join('');
		const writeCell = ({ cell, no: part, col }: { cell: Node; no: number; col: number }): string => {
			const src = cell.attrs.src as number;
			const below = (cell.attrs.below as string[])[part - 1];
			const colspan = cell.attrs.colspan as number;
			const spansRows = (cell.attrs.rowspan as number) > 1;
			const width: Record<string, string> = keepsGrid
				? {}
				: {
						tcW: `<w:tcW w:w="${Math.round(sizes.slice(col, col + colspan).reduce((sum, width) => sum + width, 0) * TWIP)}" w:type="dxa"/>`,
					};
			if (part && below && keepsGrid) {
				return below;
			}
			if (!part && keepsGrid) {
				const raw = this.raw(cell);
				if (raw !== undefined) {
					return (cell.attrs.pre as string) + raw + (cell.attrs.post as string);
				}
			}
			if (!part && this.own(src, cell)) {
				this.used.add(src);
			}
			const properties = patch(
				cell.attrs.tcpr as string,
				{
					...width,
					gridSpan: colspan > 1 ? val('gridSpan', colspan) : null,
					vMerge: spansRows ? (part ? val('vMerge') : val('vMerge', 'restart')) : null,
				},
				'c',
			);
			return `${part ? '' : cell.attrs.pre}<w:tc>${properties ? `<w:tcPr>${properties}</w:tcPr>` : ''}${part ? (below ? below.replace(/^[\s\S]*?<w:tc(?:\s[^>]*)?>(?:<w:tcPr>[\s\S]*?<\/w:tcPr>|<w:tcPr\/>)?/, '').replace(/<\/w:tc>[\s\S]*$/, '') : '<w:p/>') : withLastParagraph(cell, this.all(cell))}</w:tc>${part ? '' : cell.attrs.post}`;
		};
		return `${this.tag(src, 'w:tbl', own)}<w:tblPr>${table.attrs.tblpr}</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows
			.map(({ row, at }) => {
				const src = row.attrs.src as number;
				const own = this.own(src, row);
				if (own) {
					this.used.add(src);
				}
				return `${row.attrs.pre}${this.tag(src, 'w:tr', own)}${row.attrs.trpr}${at.map(writeCell).join('')}${row.attrs.post}</w:tr>${row.attrs.end}`;
			})
			.join('')}${table.attrs.tail}</w:tbl>`;
	}
}
/** Word needs a paragraph at the end of a cell. */
const withLastParagraph = (cell: Node, xml: string): string => (cell.lastChild?.type.name === 'para' ? xml : `${xml}<w:p/>`);

interface Strays {
	nodes: Set<Node>;
	around: Set<Node>;
	keys: string[];
}
/** The ends of fields and ranges whose other end is gone, because an edit took one of the two away. */
function strays(doc: Node, before?: Set<string>): Strays {
	const nodes = new Set<Node>();
	const around = new Set<Node>();
	const keys: string[] = [];
	const openFields: { all: [Node, Node[]][]; key: string }[] = [];
	const openRanges = new Map<string, [Node, Node[]]>();
	const shownComments = new Set<string>();
	const commentRanges: [string, [Node, Node[]]][] = [];
	let fieldCount = 0;
	const report = (key: string, places: [Node, Node[]][]) => {
		keys.push(key);
		if (before && (before.has(key) || (key.startsWith('field') && [...before].some(known => known.startsWith('field'))))) {
			return;
		}
		for (const [node, parents] of places) {
			nodes.add(node);
			parents.forEach(parent => around.add(parent));
		}
	};
	const visit = (node: Node, parents: Node[]) =>
		node.forEach(child => {
			if (child.type.name !== 'point') {
				if (child.attrs.kind === 'comment') {
					shownComments.add(child.attrs.title as string);
				}
				if (!child.isLeaf) {
					visit(child, [...parents, child]);
				}
				return;
			}
			const xml = child.attrs.xml as string;
			const place: [Node, Node[]] = [child, parents];
			const range = /^<w:(\w+?)(Start|End)\b[^>]*?\sw:id="([^"]*)"/.exec(xml);
			if (range) {
				const id = `${range[1]}:${range[3]}`;
				if (range[1] === 'commentRange') {
					commentRanges.push([range[3], place]);
					return;
				}
				if (range[2] === 'Start') {
					openRanges.set(id, place);
				} else if (!openRanges.delete(id)) {
					report(id, [place]);
				}
				return;
			}
			const type = /w:fldCharType="(\w+)"/.exec(xml)?.[1];
			const innermost = openFields[openFields.length - 1];
			if (type === 'begin') {
				openFields.push({ all: [place], key: `field:${fieldCount++}` });
			} else if (type === 'end') {
				if (innermost) {
					openFields.pop();
				} else {
					report('field:end', [place]);
				}
			} else if (innermost) {
				innermost.all.push(place);
			} else {
				report('field:part', [place]);
			}
		});
	visit(doc, []);
	for (const [id, place] of commentRanges) {
		if (!shownComments.has(id)) {
			report(`comment:${id}`, [place]);
		}
	}
	for (const [id, place] of openRanges) {
		report(id, [place]);
	}
	for (const field of openFields) {
		report(field.key, field.all);
	}
	return { nodes, around, keys };
}
