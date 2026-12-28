import { Problem } from '../core/problem';
import { childNamed, childrenNamed, localName, parseXml, textOf, Xml } from '../core/xml';
import { Package } from '../core/zip';
import type { DocxOut } from './docx-out';
import { attributesOf } from './odt-values';

/** What is read of a file before its text: roots of xml. */
interface Roots {
	root: Xml;
	styles: Xml;
	meta: Xml | undefined;
	settings: string;
}

/** An OpenDocument text: its text, and its styles, fonts and kinds of pages by their names. */
export class OdtFile {
	readonly pkg?: Package;
	/** The part with the named styles; the text's own part when there is no other. */ readonly styles: Xml;
	readonly text: Xml;
	readonly commonStyles = new Map<string, Xml>();
	/** The unnamed styles of headers and footers, and those of the text. */
	readonly headStyles = new Map<string, Xml>();
	readonly textStyles = new Map<string, Xml>();
	readonly fontNames = new Map<string, string>();
	readonly masters = new Map<string, Xml>();
	readonly layouts = new Map<string, Xml>();
	readonly tabsFromIndent: boolean;
	readonly bordersOutside: boolean;

	/** Only the text itself has to be whole: a file without its looks can still be read. */
	constructor(bytes: Buffer, out: DocxOut) {
		if (bytes.length > 3 && bytes.readUInt32LE(0) === 0x04034b50) {
			this.pkg = new Package(bytes);
		}
		const { root, styles, meta, settings } = this.pkg ? readPackage(this.pkg) : readPlainFile(bytes);
		this.styles = styles;
		readInfo(meta, out.info);
		this.tabsFromIndent = !/"TabsRelativeToIndent"[^>]*>\s*false/.test(settings);
		this.bordersOutside = /"InvertBorderSpacing"[^>]*>\s*true/.test(settings);
		const text = childNamed(childNamed(root, 'body'), 'text');
		if (!text) {
			throw new Problem('damaged');
		}
		this.text = text;
		this.keepStyles(childNamed(this.styles, 'styles'), this.commonStyles);
		this.keepStyles(childNamed(this.styles, 'automatic-styles'), this.headStyles);
		this.keepStyles(childNamed(root, 'automatic-styles'), this.textStyles);
		this.readFonts(root, out);
		for (const master of childrenNamed(childNamed(this.styles, 'master-styles'), 'master-page')) {
			this.masters.set(attributesOf(master).name ?? '', master);
		}
	}
	private keepStyles(container: Xml | undefined, target: Map<string, Xml>): void {
		for (const style of container?.children ?? []) {
			const attributes = attributesOf(style);
			const kind = localName(style);
			if (kind === 'style') {
				target.set(`${attributes.family} ${attributes.name}`, style);
			} else if (kind === 'default-style') {
				target.set(`${attributes.family}`, style);
			} else if (kind === 'list-style' || kind.endsWith('-style')) {
				target.set(`${kind === 'list-style' ? 'list' : 'data'} ${attributes.name}`, style);
			} else if (kind === 'gradient') {
				target.set(`gradient ${attributes.name}`, style);
			} else if (kind === 'page-layout') {
				this.layouts.set(attributes.name ?? '', style);
			}
		}
	}
	private readFonts(textRoot: Xml, out: DocxOut): void {
		for (const root of [this.styles, textRoot]) {
			for (const font of childrenNamed(childNamed(root, 'font-face-decls'), 'font-face')) {
				const attributes = attributesOf(font);
				const name = (attributes['font-family'] ?? attributes.name ?? '').split(',')[0].replace(/["']/g, '').trim();
				const family = attributes['font-family-generic'];
				this.fontNames.set(attributes.name ?? '', name);
				if (name) {
					out.fonts.set(name, {
						family: family === 'system' ? undefined : family,
						charset: attributes['font-charset'] === 'x-symbol' ? 2 : undefined,
						fixed: attributes['font-pitch'] ? attributes['font-pitch'] === 'fixed' : undefined,
					});
				}
			}
		}
	}
}
function readRoot(xml: string): Xml {
	const element = parseXml(xml.replace(/<!DOCTYPE[^[>]*>/, '')).children[0];
	if (!element) {
		throw new Problem('damaged');
	}
	return element;
}
function readPackage(pkg: Package): Roots {
	const partText = (name: string) => {
		if (pkg.sizeOf(name) > 2e8) {
			throw new Problem('tooLarge');
		}
		return pkg.text(name);
	};
	const optionalText = (name: string) => {
		try {
			return pkg.has(name) ? partText(name) : '';
		} catch {
			return '';
		}
	};
	if (/<(?:\w+:)?encryption-data\b/.test(optionalText('META-INF/manifest.xml'))) {
		throw new Problem('locked');
	}
	/* a template may consist of nothing but styles */ const root = readRoot(
		pkg.has('content.xml') || !pkg.has('styles.xml') ? partText('content.xml') : '<a><body><text/></body></a>',
	);
	const optionalRoot = (name: string) => {
		try {
			return readRoot(optionalText(name));
		} catch {
			return undefined;
		}
	};
	const styles = optionalRoot('styles.xml') ?? root;
	return { root, styles, meta: childNamed(optionalRoot('meta.xml'), 'meta'), settings: optionalText('settings.xml') };
}
function readPlainFile(bytes: Buffer): Roots {
	const xml = bytes.toString('utf8').replace(/^\ufeff/, '');
	if (bytes.length > 2e8 || !/^\s*<(\?xml|\w+:document)\b/.test(xml)) {
		throw new Problem('damaged');
	}
	const root = readRoot(xml);
	return { root, styles: root, meta: childNamed(root, 'meta'), settings: xml };
}
function readInfo(meta: Xml | undefined, info: Record<string, string>): void {
	const textIn = (name: string) => textOf(childNamed(meta, name)).trim();
	info.title = textIn('title');
	info.subject = textIn('subject');
	info.creator = textIn('initial-creator') || textIn('creator');
	info.keywords = childrenNamed(meta, 'keyword').map(textOf).join(', ');
	info.description = textIn('description');
}
