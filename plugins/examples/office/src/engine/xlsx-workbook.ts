import type { Book } from './book';
import { absoluteArea, sheetPrefix } from './formula';
import { prefixOf, RELATIONS_NS, relationsPrefixOf, SHEET_TYPE } from './ooxml';
import { place } from './place';
import type { Named, Sheet } from './sheet';
import type { Origin } from './xlsx-moves';
import { childNamed, childrenNamed, numberAttribute, parseXml, rawOf, tagOf, withAttrs, Xml } from '../core/xml';
import { escapeAttr, escapeText, Package } from '../core/zip';

const ORDER =
	'fileVersion fileSharing workbookPr workbookProtection bookViews sheets functionGroups externalReferences definedNames calcPr oleSize customWorkbookViews pivotCaches smartTagPr smartTagTypes webPublishing fileRecoveryPr webPublishObjects extLst'.split(
		' ',
	);

/** Writes the workbook's own part: its sheets, names and how it is worked out. */
export class WorkbookWriter {
	private readonly main: string;
	private readonly xml: string;
	private readonly root: Xml;
	/** What the names of the part's elements have before them. */ private readonly prefix: string;

	private readonly isSheetGone: boolean;
	private readonly isReordered: boolean;
	constructor(
		private readonly pkg: Package,
		private readonly book: Book,
		private readonly origin: Origin,
		/** The relations of the sheets the file did not have. */ private readonly relationIds: ReadonlyMap<Sheet, string>,
	) {
		this.main = pkg.mainPart();
		this.xml = pkg.text(this.main);
		this.root = parseXml(this.xml).children[0];
		this.prefix = prefixOf(this.root);
		this.isSheetGone = origin.sheets.some(old => !book.sheets.includes(old.s));
		this.isReordered = origin.sheets.some((old, i) => book.sheets[i] !== old.s);
	}
	/** `mustCalculate`: the program that opens the file is to work out all formulas; `plain`: without macros. */
	write(mustCalculate: boolean, plain: boolean): void {
		const { pkg, main } = this;
		const elements = new Map<string, string>();
		const put = (name: string, xml: string | undefined) => {
			if (xml !== undefined) {
				elements.set(name, xml);
			}
		};
		put('sheets', this.sheetsXml());
		put('definedNames', this.namesXml());
		if (mustCalculate) {
			put('calcPr', this.calculationXml());
			this.dropCalculationChain();
		}
		if (this.isSheetGone) {
			this.dropSheetRelations();
		}
		if (this.isSheetGone || this.isReordered) {
			put('bookViews', this.viewsXml());
		}
		let newXml = place(this.xml, this.root, elements, ORDER);
		if (plain) {
			this.dropMacros();
			newXml = newXml.replace(/\scodeName\s*=\s*"[^"]*"/, '');
		}
		if (newXml !== this.xml) {
			pkg.set(main, newXml);
		}
	}

	// --- sheets ---
	private sheetsXml(): string | undefined {
		const { book, origin, prefix, root } = this;
		const isSame =
			origin.sheets.length === book.sheets.length &&
			origin.sheets.every((old, i) => book.sheets[i] === old.s && old.name === old.s.name && old.state === old.s.state);
		if (isSame) {
			return undefined;
		}
		const oldElements = childrenNamed(childNamed(root, 'sheets'), 'sheet');
		const relPrefix = relationsPrefixOf(root);
		const newSheet = relPrefix ? `<${prefix}sheet` : `<${prefix}sheet xmlns:r="${RELATIONS_NS}"`;
		let lastId = Math.max(0, ...oldElements.map(element => numberAttribute(element, 'sheetId') ?? 0));
		const elements = book.sheets.map(sheet => {
			const i = origin.sheets.findIndex(old => old.s === sheet);
			const tag =
				i >= 0
					? tagOf(oldElements[i]).replace(/\s*\/?>$/, '/>')
					: `${newSheet} name="" sheetId="${++lastId}" ${relPrefix ?? 'r'}:id="${this.relationIds.get(sheet)}"/>`;
			return withAttrs(tag, { name: sheet.name, state: sheet.state === 'visible' ? undefined : sheet.state });
		});
		return `<${prefix}sheets>${elements.join('')}</${prefix}sheets>`;
	}
	private dropSheetRelations(): void {
		const { pkg, main, book, origin } = this;
		const partsNow = new Set(book.sheets.map(sheet => sheet.part).filter(Boolean));
		pkg.unrelate(main, r => /sheet$/.test(r.type) && origin.sheets.some(old => old.s.part === r.target && !partsNow.has(r.target)));
	}
	/** The views with the sheet that is in front, which has another number now. */
	private viewsXml(): string | undefined {
		const { book, origin } = this;
		const views = childNamed(this.root, 'bookViews');
		const view = childNamed(views, 'workbookView');
		if (!views || !view) {
			return undefined;
		}
		const activeSheet = origin.sheets[numberAttribute(view, 'activeTab') ?? 0]?.s;
		const index =
			activeSheet && book.sheets.includes(activeSheet)
				? book.sheets.indexOf(activeSheet)
				: Math.max(
						0,
						book.sheets.findIndex(sheet => sheet.state === 'visible'),
					);
		return rawOf(views).replace(tagOf(view), withAttrs(tagOf(view), { activeTab: index, firstSheet: undefined }));
	}

	// --- names ---
	/** The names of the book, with those that tell other programs where the filters of its sheets are. */
	private namesWithFilters(): Named[] {
		const { book, origin } = this;
		let names = [...book.names];
		for (const sheet of book.sheets) {
			const { filter } = sheet.meta;
			const oldFilter = origin.sheets.find(old => old.s === sheet)?.meta.filter;
			if (filter === oldFilter) {
				continue;
			}
			const isFilterName = (named: Named) => named.scope === sheet.id && named.name.toLowerCase() === '_xlnm._filterdatabase';
			if (!filter || filter.table) {
				names = names.filter(named => !isFilterName(named));
				continue;
			}
			const text = sheetPrefix(sheet.name) + absoluteArea(filter.area);
			names = names.some(isFilterName)
				? names.map(named => (isFilterName(named) ? { ...named, text } : named))
				: [...names, { name: '_xlnm._FilterDatabase', scope: sheet.id, text, hidden: true }];
		}
		return names;
	}
	private namesXml(): string | undefined {
		const { book, origin, prefix, root } = this;
		const names = this.namesWithFilters();
		if (names.length === origin.names.length && !this.isReordered && names.every((named, i) => named === origin.names[i])) {
			return undefined;
		}
		if (!names.length) {
			return '';
		}
		const sheetIndexes = new Map(book.sheets.map((sheet, i) => [sheet.id, i]));
		const nameKey = (named: Named) => `${named.scope ?? ''}|${named.name}`;
		const listed = childrenNamed(childNamed(root, 'definedNames'), 'definedName');
		const oldElements = new Map(origin.names.map((named, i) => [nameKey(named), listed[i]]));
		const elements = names
			.sort((a, b) =>
				a.name.toLowerCase() < b.name.toLowerCase()
					? -1
					: a.name.toLowerCase() > b.name.toLowerCase()
						? 1
						: (sheetIndexes.get(a.scope ?? -1) ?? -1) - (sheetIndexes.get(b.scope ?? -1) ?? -1),
			)
			.map(named => {
				const oldElement = oldElements.get(nameKey(named));
				const tag = oldElement
					? tagOf(oldElement).replace(/\s*\/>$/, '>')
					: `<${prefix}definedName name="${escapeAttr(named.name)}"${named.hidden ? ' hidden="1"' : ''}>`;
				const localSheetId = named.scope === undefined ? undefined : sheetIndexes.get(named.scope);
				return `${withAttrs(tag, { localSheetId })}${escapeText(named.text)}</${prefix}definedName>`;
			});
		return `<${prefix}definedNames>${elements.join('')}</${prefix}definedNames>`;
	}

	// --- how it is worked out ---
	private calculationXml(): string {
		const element = childNamed(this.root, 'calcPr');
		return withAttrs(element ? tagOf(element).replace(/\s*\/?>$/, '/>') : `<${this.prefix}calcPr/>`, { fullCalcOnLoad: 1 });
	}
	/** The order of the formulas the file keeps is not theirs any more. */
	private dropCalculationChain(): void {
		const { pkg, main } = this;
		const chain = [...pkg.relations(main).values()].find(r => r.type === 'calcChain');
		if (chain) {
			pkg.unrelate(main, r => r.type === 'calcChain');
			pkg.remove(chain.target);
			pkg.contentType(chain.target, undefined);
		}
	}
	private dropMacros(): void {
		const { pkg, main } = this;
		const isMacros = (relation: { type: string }) => /vbaProject/i.test(relation.type);
		if ([...pkg.relations(main).values()].some(isMacros)) {
			pkg.unrelate(main, isMacros);
		}
		const contentTypes = pkg
			.text('[Content_Types].xml')
			.replace(
				/application\/vnd\.ms-excel\.(?:sheet|template)\.macroEnabled\.main\+xml|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.template\.main\+xml/g,
				`${SHEET_TYPE}sheet.main+xml`,
			);
		pkg.set('[Content_Types].xml', contentTypes);
	}
}
