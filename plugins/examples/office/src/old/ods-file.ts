import { Problem } from '../core/problem';
import { attribute, childNamed, childrenNamed, localName, parseXml, tagOf, textOf, walk, Xml } from '../core/xml';
import type { Package } from '../core/zip';
import { Area, parseArea } from '../engine/formula';
import { formulaOf, placeOf, Surroundings } from './ods-formulas';
import { OdsStyles, Props, attributesOf } from './ods-styles';
import { SheetOut, XlsxOut } from './xlsx-out';

/** How the pages of a sheet are printed: the paper, and the master with header and footer. */
export interface PageLayout {
	paper: Props;
	master: Xml;
}
/** So many cells a file may hold by repeating others: a few letters could ask for a whole sheet of them. */
const MAX_COPIES = 2e6;
const MAX_TITLE_LENGTH = 31;

/** An OpenDocument file with what all of its sheets use. */
export class OdsFile {
	readonly out = new XlsxOut();
	readonly styles: OdsStyles;
	/** The sheets are only parsed piece by piece, since they can be large. */
	readonly content: string;
	/** What may be put into cells, by name. */
	readonly checks = new Map<string, Xml>();
	/** How each sheet was last seen, by its old name. */
	readonly viewSettings = new Map<string, Map<string, string>>();
	private readonly pageLayouts = new Map<string, PageLayout>();
	/** What the sheets are called now, by their old names. */
	private readonly titles = new Map<string, string>();
	/** Other files that formulas look into, with the sheets they ask for. */
	private readonly files = new Map<string, { no: number; sheets: string[] }>();
	/** Cells that stand only in a "repeated". */
	private copies = 0;
	private readonly surroundings: Surroundings = {
		titleOf: name => this.titleOf(name) ?? name,
		has: name => this.titles.has(name),
		fileNumber: (path, sheet) => this.fileNumber(path, sheet),
	};
	constructor(readonly pkg: Package) {
		const rootOf = (name: string) => (pkg.has(name) ? parseXml(pkg.text(name)).children[0] : undefined);
		const stylesRoot = rootOf('styles.xml');
		this.content = pkg.text('content.xml');
		const bodyAt = this.content.indexOf('<office:body');
		const contentRoot = parseXml(
			`${this.content.slice(0, bodyAt < 0 ? 0 : bodyAt).replace(/^[^<]*(?:<\?[^>]*>\s*)?<[^>]*>/, '<x>')}</x>`,
		).children[0];
		if (bodyAt < 0) {
			throw new Problem('damaged');
		}
		this.styles = new OdsStyles(this.out, [stylesRoot, contentRoot]);
		this.styles.lookId('Default');
		this.readPageLayouts(stylesRoot);
		const settings = rootOf('settings.xml');
		for (const entry of settings ? walk(settings) : []) {
			if (localName(entry) === 'config-item-map-entry') {
				const items = new Map(childrenNamed(entry, 'config-item').map(item => [attribute(item, 'name') ?? '', textOf(item)]));
				this.viewSettings.set(attribute(entry, 'name') ?? '', items);
			}
		}
	}
	private readPageLayouts(stylesRoot: Xml | undefined): void {
		const papers = new Map(
			childrenNamed(childNamed(stylesRoot, 'automatic-styles'), 'page-layout').map(layout => [
				attribute(layout, 'style:name') ?? '',
				layout.children.reduce<Props>(
					(merged, child) =>
						localName(child) === 'page-layout-properties' ? { ...merged, ...attributesOf(tagOf(child)) } : merged,
					{},
				),
			]),
		);
		for (const master of childrenNamed(childNamed(stylesRoot, 'master-styles'), 'master-page')) {
			const paper = papers.get(attribute(master, 'page-layout-name') ?? '') ?? {};
			this.pageLayouts.set(attribute(master, 'style:name') ?? '', { paper, master });
		}
	}
	/** Where a text comes next in the content; its end when it does not come again, so that reading a damaged file never goes back. */
	next(text: string, from: number): number {
		const at = this.content.indexOf(text, from);
		return at < 0 ? this.content.length : at;
	}
	pageLayout(masterName: string | undefined): PageLayout | undefined {
		return this.pageLayouts.get(masterName ?? 'Default') ?? this.pageLayouts.get('Default');
	}

	// --- places and formulas ---
	place(address: string): string | undefined {
		return placeOf(address, this.surroundings);
	}
	formula(formula: string): string | undefined {
		return formulaOf(formula, this.surroundings);
	}
	area(address: string | undefined): Area | undefined {
		const place = address && this.place(address);
		return place ? parseArea(place.replace(/^.*!/, '').replace(/\$/g, '')) : undefined;
	}
	areas(addresses: string | undefined): Area[] {
		return (addresses?.match(/(?:'(?:[^']|'')*'|[^'\s])+/g) ?? []).flatMap(address => {
			const area = this.area(address);
			return area ? [area] : [];
		});
	}
	private fileNumber(path: string, sheet: string): number {
		let file = this.files.get(path);
		if (!file) {
			const sheets: string[] = [];
			this.files.set(path, (file = { no: this.out.addBook(path, sheets), sheets }));
		}
		if (!file.sheets.includes(sheet)) {
			file.sheets.push(sheet);
		}
		return file.no;
	}

	// --- sheets ---
	/** Adds a sheet under a name as Excel takes it: 31 letters, some of them not allowed, no name twice. */
	addSheet(name: string): SheetOut {
		const clean = name.replace(/[\\/?*[\]:]/g, '_').replace(/^'+|'+$/g, '') || 'Sheet';
		const taken = new Set([...this.titles.values()].map(title => title.toLowerCase()));
		let title = clean.slice(0, MAX_TITLE_LENGTH);
		let number = 2;
		while (taken.has(title.toLowerCase())) {
			const ending = ` (${number++})`;
			title = clean.slice(0, MAX_TITLE_LENGTH - ending.length) + ending;
		}
		this.titles.set(name, title);
		return this.out.addSheet(title);
	}
	titleOf(name: string): string | undefined {
		return this.titles.get(name);
	}
	/** Notes cells that are there only by repeating; too many of them are refused. */
	countCopies(count: number): void {
		this.copies += count;
		if (this.copies > MAX_COPIES) {
			throw new Problem('tooLarge');
		}
	}
	/** The names in a part of the file; `scope`: the sheet they are for. */
	addNames(root: Xml, scope?: number): void {
		for (const child of walk(root)) {
			if (localName(child) === 'named-range' || localName(child) === 'named-expression') {
				const name = attribute(child, 'table:name');
				const address = attribute(child, 'cell-range-address');
				const refersTo = address ? this.place(address) : this.formula(attribute(child, 'expression') ?? '');
				if (name && refersTo) {
					this.out.addName(name, refersTo, scope, attribute(child, 'hidden') === 'true');
				}
			}
		}
	}
}
