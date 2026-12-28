import { createHash } from 'node:crypto';
import { escapeAttr, escapeText } from '../core/escape';
import { Problem } from '../core/problem';
import { Package, relationsOf } from '../core/zip';
import { Flow } from './docx-flow';
import { Props, propsXml } from './docx-props';
import { Drawing, Fade, Place } from './drawing-layer';
import { pictureType } from './pictures';

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const RELATION_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PICTURE_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const SHAPE_NS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const ROOT_NAMESPACES = `xmlns:w="${WORD_NS}" xmlns:r="${RELATION_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="${SHAPE_NS}"`;
export interface Level {
	start: number;
	format: string;
	text: string;
	alignment?: string;
	followedBy?: string;
	paragraphProps: Props;
	runProps: Props;
	restart?: number;
	style?: string;
	isLegal?: boolean;
}
export interface WordStyle {
	id: string;
	name: string;
	type: 'paragraph' | 'character' | 'table';
	isDefault?: boolean;
	basedOn?: string;
	next?: string;
	link?: string;
	isHidden?: boolean;
	isQuick?: boolean;
	paragraphProps: Props;
	runProps: Props;
	tableProps?: Props;
	/** Table styles: what the first row, the bands and so on have of their own. */ tablePartsXml?: string;
}
export type NoteKind = 'footnote' | 'endnote' | 'comment';
/** A header, the notes or the document itself: a part with relations of its own. */
export class Part {
	readonly relationXmls: string[] = [];
	readonly relationIds = new Map<string, string>();
	constructor(readonly name: string) {}
	relate(type: string, target: string, external = false): string {
		const key = `${type} ${target}`;
		let id = this.relationIds.get(key);
		if (!id) {
			id = `rId${this.relationXmls.length + 1}`;
			this.relationIds.set(key, id);
			this.relationXmls.push(
				`<Relationship Id="${id}" Type="${RELATION_NS}/${type}" Target="${escapeAttr(target)}"${external ? ' TargetMode="External"' : ''}/>`,
			);
		}
		return id;
	}
}

/** What the readers of the older document formats share: a Word document put together piece by piece. */
export class DocxOut {
	readonly body = new Part('word/document.xml');
	readonly notes: Record<string, Part> = {
		footnote: new Part('word/footnotes.xml'),
		endnote: new Part('word/endnotes.xml'),
		comment: new Part('word/comments.xml'),
	};
	/** What the document takes when no style says anything. */ defaults: { p: Props; r: Props } = { p: {}, r: {} };
	/** What is known of the fonts, so that another of the same kind can stand in for one that is missing. */ readonly fonts = new Map<
		string,
		{ family?: string; charset?: number; fixed?: boolean }
	>();
	readonly settings: Record<string, string> = {};
	info: Record<string, string> = {};
	private readonly pkg = Package.empty();
	private readonly types = new Map<string, string>();
	private readonly made: [string, string][] = [];
	private readonly parts: [Part, string][] = [];
	private readonly media = new Map<string, string>();
	private readonly texts: Record<string, string[]> = { footnote: [], endnote: [], comment: [] };
	private readonly lists: string[] = [];
	private readonly nums: string[] = [];
	private readonly styles: WordStyle[] = [];
	private readonly ids = new Set<string>();
	private last = 0;
	private heads = 0;
	/** How many bytes packed pictures may still grow to, so that a small file cannot fill the memory. */ room = 3e8;
	private left = 2e8;
	/** Counts what was written, for the same reason. */
	spend(amount: number): void {
		if ((this.left -= amount) < 0) {
			throw new Problem('tooLarge');
		}
	}
	/** A number that nothing else in the document has. */
	nextId(): number {
		return ++this.last;
	}

	// styles
	styleId(name: string): string {
		const englishName = name.replace(/^annotation (?=text|reference|subject)/, 'Comment ').replace(/^toc /, 'TOC ');
		const base =
			englishName
				.split(/[^\p{L}\p{N}]+/u)
				.filter(Boolean)
				.map(word => word[0].toUpperCase() + word.slice(1))
				.join('')
				.slice(0, 60) || 'Style';
		let id = base;
		for (let suffix = 1; this.ids.has(id.toLowerCase()); suffix++) {
			id = `${base}${suffix}`;
		}
		this.ids.add(id.toLowerCase());
		return id;
	}
	addStyle(style: WordStyle): void {
		this.styles.push(style);
	}

	// lists
	addList(levels: Level[]): number {
		const id = this.lists.length;
		this.lists.push(
			`<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="${levels.length === 1 ? 'singleLevel' : 'multilevel'}"/>${levels.map((level, index) => this.level(level, index)).join('')}</w:abstractNum>`,
		);
		return id;
	}
	private level(level: Level, index: number): string {
		const paragraphXml = propsXml(level.paragraphProps, 'p');
		const runXml = propsXml(level.runProps, 'r');
		return `<w:lvl w:ilvl="${index}"><w:start w:val="${Math.max(0, Math.min(32767, level.start))}"/><w:numFmt w:val="${level.format}"/>${level.restart !== undefined ? `<w:lvlRestart w:val="${level.restart}"/>` : ''}${level.style ? `<w:pStyle w:val="${escapeAttr(level.style)}"/>` : ''}${level.isLegal ? '<w:isLgl/>' : ''}${level.followedBy && level.followedBy !== 'tab' ? `<w:suff w:val="${level.followedBy}"/>` : ''}<w:lvlText w:val="${escapeAttr(level.text)}"/><w:lvlJc w:val="${level.alignment ?? 'left'}"/>${paragraphXml ? `<w:pPr>${paragraphXml}</w:pPr>` : ''}${runXml ? `<w:rPr>${runXml}</w:rPr>` : ''}</w:lvl>`;
	}
	/** Paragraphs that count together: the list `of`, with other starts or levels where it has some. Gives the number paragraphs name it by. */
	addNumbering(listId: number, overrides: { level: number; start?: number; as?: Level }[] = []): number {
		const id = this.nums.length + 1;
		this.nums.push(
			`<w:num w:numId="${id}"><w:abstractNumId w:val="${listId}"/>${[...new Map(overrides.map(override => [override.level, override])).values()].map(entry => `<w:lvlOverride w:ilvl="${entry.level}">${entry.start !== undefined ? `<w:startOverride w:val="${Math.max(0, Math.min(32767, entry.start))}"/>` : ''}${entry.as ? this.level(entry.as, entry.level) : ''}</w:lvlOverride>`).join('')}</w:num>`,
		);
		return id;
	}

	// parts
	/** Where the text of a new header or footer goes. */
	newHead(kind: 'header' | 'footer'): Flow {
		this.spend(2e4);
		return new Flow(this, new Part(`word/${kind}${++this.heads}.xml`));
	}
	/** Puts it into the file; gives the element by which a section names it. */
	addHead(kind: 'header' | 'footer', type: string, flow: Flow): string {
		const rootTag = kind === 'header' ? 'hdr' : 'ftr';
		const partName = flow.part.name;
		this.parts.push([flow.part, `<w:${rootTag} ${ROOT_NAMESPACES}>${flow.finish()}</w:${rootTag}>`]);
		this.types.set(partName, `${CONTENT_TYPE}${kind}+xml`);
		if (type === 'even') {
			this.settings.evenAndOddHeaders = '<w:evenAndOddHeaders/>';
		}
		return `<w:${kind}Reference w:type="${type}" r:id="${this.body.relate(kind, `/${partName}`)}"/>`;
	}
	newNote(kind: NoteKind): Flow {
		return new Flow(this, this.notes[kind]);
	}
	/** Keeps a number for a comment whose place in the text comes before what it says. */
	keepNoteId(): number {
		return this.texts.comment.push('') - 1;
	}
	/** A footnote, endnote or comment; gives the sign that stands for it in the text. */
	addNote(kind: NoteKind, flow: Flow, attrs = '', hasOwnMark = false, keptIndex?: number): string {
		const texts = this.texts[kind];
		const index = keptIndex ?? texts.push('') - 1;
		const id = kind === 'comment' ? index : index + 1;
		texts[index] = `<w:${kind} w:id="${id}"${attrs}>${flow.finish()}</w:${kind}>`;
		return `<w:${kind}Reference${hasOwnMark ? ' w:customMarkFollows="1"' : ''} w:id="${id}"/>`;
	}

	// drawings
	/** Puts a picture into the file; gives nothing for one that Word cannot show. */
	addPicture(bytes: Buffer | undefined): string | undefined {
		const type = bytes && pictureType(bytes);
		if (!bytes || !type) {
			return undefined;
		}
		const hash = createHash('sha1').update(bytes).digest('hex');
		let name = this.media.get(hash);
		if (!name) {
			name = `word/media/image${this.media.size + 1}.${type[0]}`;
			this.media.set(hash, name);
			this.pkg.set(name, bytes);
			this.made.push([type[0], type[1]]);
		}
		return name;
	}
	/** A picture in a line, or somewhere on the page. Sizes in EMU, `cut` in hundred thousandths of each side: left, top, right, bottom. */
	imageXml(
		part: Part,
		name: string,
		width: number,
		height: number,
		options: { alt?: string; cut?: number[]; place?: Place; turn?: number; flip?: string } = {},
	): string {
		const id = this.nextId();
		const cropXml = options.cut?.some(amount => amount)
			? `<a:srcRect l="${options.cut[0]}" t="${options.cut[1]}" r="${options.cut[2]}" b="${options.cut[3]}"/>`
			: '';
		return this.drawing(
			width,
			height,
			id,
			'Picture',
			options,
			`<a:graphic xmlns:a="${DRAWING_NS}"><a:graphicData uri="${PICTURE_NS}"><pic:pic xmlns:pic="${PICTURE_NS}"><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${part.relate('image', `/${name}`)}"/>${cropXml}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr>${transformXml(width, height, options)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`,
		);
	}
	/** A shape with what is in it, or the members of a group one by one. */
	drawnXml(part: Part, shape: Drawing, x: number, y: number, width: number, height: number, place?: Place): string {
		if (shape.children) {
			const area = shape.area ?? [0, 0, 1, 1];
			const scaleX = width / (area[2] - area[0] || 1);
			const scaleY = height / (area[3] - area[1] || 1);
			return shape.children
				.map(member => {
					const rect = member.rect ?? area;
					const topLeft = [x + (rect[0] - area[0]) * scaleX, y + (rect[1] - area[1]) * scaleY];
					return this.drawnXml(
						part,
						member,
						topLeft[0],
						topLeft[1],
						(rect[2] - rect[0]) * scaleX,
						(rect[3] - rect[1]) * scaleY,
						place && { ...place, x: topLeft[0], y: topLeft[1] },
					);
				})
				.join('');
		}
		if (shape.picture) {
			return this.imageXml(part, shape.picture, width, height, { ...shape, place });
		}
		let { shape: kind, fill, lineColor: line, text = '', padding: inset = [91440, 45720, 91440, 45720] } = shape;
		if (shape.wordArt) {
			text = this.artText(part, shape.wordArt, fill, height);
			kind = 'rect';
			fill = line = undefined;
			inset = [0, 0, 0, 0];
		}
		const id = this.nextId();
		const paintXml = (rgb: string | undefined) => (rgb ? `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>` : '<a:noFill/>');
		const isStraight = /^(line|straightConnector1)$/.test(kind);
		return `<mc:AlternateContent><mc:Choice Requires="wps">${this.drawing(width, height, id, text ? 'Text Box' : 'Shape', { alt: shape.alt, place }, `<a:graphic xmlns:a="${DRAWING_NS}"><a:graphicData uri="${SHAPE_NS}"><wps:wsp>${isStraight ? '<wps:cNvCnPr/>' : `<wps:cNvSpPr${text && kind === 'rect' ? ' txBox="1"' : ''}/>`}<wps:spPr>${transformXml(width, height, shape)}${shape.path ?? `<a:prstGeom prst="${kind}"><a:avLst/></a:prstGeom>`}${isStraight ? '' : shape.fade ? fadeXml(shape.fade) : paintXml(fill)}<a:ln${shape.lineWidth !== undefined ? ` w="${emuLength(shape.lineWidth)}"` : ''}>${paintXml(line)}</a:ln></wps:spPr>${text ? `<wps:txbx><w:txbxContent>${text}</w:txbxContent></wps:txbx>` : ''}<wps:bodyPr rot="0"${shape.isVertical ? ' vert="eaVert"' : ''} wrap="square" lIns="${emuLength(inset[0])}" tIns="${emuLength(inset[1])}" rIns="${emuLength(inset[2])}" bIns="${emuLength(inset[3])}" anchor="${shape.verticalAlign ?? 't'}">${shape.growsWithText ? '<a:spAutoFit/>' : ''}</wps:bodyPr></wps:wsp></a:graphicData></a:graphic>`)}</mc:Choice></mc:AlternateContent>`;
	}
	/** Letters drawn as a picture, as text of about that height. */
	private artText(part: Part, art: { text: string; font: string }, color: string | undefined, height: number): string {
		const flow = new Flow(this, part);
		const lines = art.text.split(/\r\n?|\n/);
		const size = Math.max(16, Math.min(400, Math.round((height / 12700 / lines.length) * 1.5)));
		const font = art.font;
		const runXml = propsXml(
			{
				...(font ? { rFonts: { ascii: font, eastAsia: font, hAnsi: font } } : {}),
				color: { val: color ?? 'auto' },
				sz: { val: size },
				szCs: { val: size },
			},
			'r',
		);
		for (const line of lines) {
			flow.text(line, runXml);
			flow.endParagraph();
		}
		return flow.finish();
	}
	private drawing(
		width: number,
		height: number,
		id: number,
		label: string,
		options: { alt?: string; place?: Place },
		graphic: string,
	): string {
		const position = options.place;
		const size = `<wp:extent cx="${emuLength(width)}" cy="${emuLength(height)}"/>`;
		const nameXml = `<wp:docPr id="${id}" name="${label} ${id}"${options.alt ? ` descr="${escapeAttr(options.alt)}"` : ''}/>`;
		if (!position) {
			return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">${size}${nameXml}<wp:cNvGraphicFramePr/>${graphic}</wp:inline></w:drawing>`;
		}
		const gap = position.margins ?? [114300, 0, 114300, 0];
		const positionXml = (axis: string, from: string, align: string | undefined, offset: number) =>
			`<wp:position${axis} relativeFrom="${from}">${align ? `<wp:align>${align}</wp:align>` : `<wp:posOffset>${emuOffset(offset)}</wp:posOffset>`}</wp:position${axis}>`;
		return `<w:drawing><wp:anchor distT="${emuLength(gap[1])}" distB="${emuLength(gap[3])}" distL="${emuLength(gap[0])}" distR="${emuLength(gap[2])}" simplePos="0" relativeHeight="${251658240 + id}" behindDoc="${position.isBehindText ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>${positionXml('H', position.fromX, position.alignX, position.x)}${positionXml('V', position.fromY, position.alignY, position.y)}${size}${position.wrap === 'square' ? `<wp:wrapSquare wrapText="${position.side ?? 'bothSides'}"/>` : `<wp:wrap${position.wrap === 'none' ? 'None' : 'TopAndBottom'}/>`}${nameXml}<wp:cNvGraphicFramePr/>${graphic}</wp:anchor></w:drawing>`;
	}

	/** The finished file. `body` is all of the document's blocks with the last section's properties behind them. */
	build(body: string): Buffer {
		this.putStyles();
		this.putFonts();
		if (this.nums.length) {
			this.putRelated(
				'numbering',
				'word/numbering.xml',
				`<w:numbering xmlns:w="${WORD_NS}">${this.lists.join('')}${this.nums.join('')}</w:numbering>`,
			);
		}
		this.finishNotes();
		this.putSettings();
		this.parts.push([this.body, `<w:document ${ROOT_NAMESPACES}><w:body>${body}</w:body></w:document>`]);
		this.types.set(this.body.name, `${CONTENT_TYPE}document.main+xml`);
		this.putPackageRelations(this.putInfo());
		for (const [part, xml] of this.parts) {
			this.pkg.set(part.name, XML_DECLARATION + xml);
			if (part.relationXmls.length) {
				this.pkg.set(relationsOf(part.name), relationsXml(part.relationXmls));
			}
		}
		this.pkg.set(
			'[Content_Types].xml',
			`${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...new Map(this.made)].map(([extension, contentType]) => `<Default Extension="${extension}" ContentType="${contentType}"/>`).join('')}${[...this.types].map(([partName, contentType]) => `<Override PartName="/${partName}" ContentType="${contentType}"/>`).join('')}</Types>`,
		);
		return this.pkg.build();
	}
	private putPart(name: string, contentType: string, xml: string): void {
		this.pkg.set(name, XML_DECLARATION + xml);
		this.types.set(name, contentType);
	}
	/** A part that the document itself names. */
	private putRelated(kind: string, name: string, xml: string): void {
		this.putPart(name, `${CONTENT_TYPE}${kind}+xml`, xml);
		this.body.relate(kind, `/${name}`);
	}
	private putStyles(): void {
		if (!this.styles.some(style => style.isDefault && style.type === 'paragraph')) {
			this.styles.unshift({
				id: this.styleId('Normal'),
				name: 'Normal',
				type: 'paragraph',
				isDefault: true,
				isQuick: true,
				paragraphProps: {},
				runProps: {},
			});
		}
		this.putRelated(
			'styles',
			'word/styles.xml',
			`<w:styles xmlns:w="${WORD_NS}"><w:docDefaults><w:rPrDefault><w:rPr>${propsXml(this.defaults.r, 'r')}</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>${propsXml(this.defaults.p, 'p')}</w:pPr></w:pPrDefault></w:docDefaults>${this.styles.map(styleXml).join('')}</w:styles>`,
		);
	}
	private putFonts(): void {
		if (this.fonts.size) {
			this.putRelated(
				'fontTable',
				'word/fontTable.xml',
				`<w:fonts xmlns:w="${WORD_NS}">${[...this.fonts]
					.slice(0, 500)
					.map(
						([name, font]) =>
							`<w:font w:name="${escapeAttr(name)}">${font.charset === undefined ? '' : `<w:charset w:val="${(font.charset & 255).toString(16).toUpperCase().padStart(2, '0')}"/>`}<w:family w:val="${font.family ?? 'auto'}"/><w:pitch w:val="${font.fixed ? 'fixed' : font.fixed === false ? 'variable' : 'default'}"/></w:font>`,
					)
					.join('')}</w:fonts>`,
			);
		}
	}
	/** Footnotes, endnotes and comments: each kind that there is becomes a part. */
	private finishNotes(): void {
		for (const kind in this.texts) {
			const texts = this.texts[kind];
			if (!texts.length) {
				continue;
			}
			const part = this.notes[kind];
			const plural = `${kind}s`;
			if (kind !== 'comment') {
				this.settings[`${kind}Pr`] =
					`<w:${kind}Pr>${this.settings[`${kind}Pr`] ?? ''}<w:${kind} w:id="-1"/><w:${kind} w:id="0"/></w:${kind}Pr>`;
			}
			this.parts.push([
				part,
				`<w:${plural} ${ROOT_NAMESPACES}>${kind === 'comment' ? '' : separatorNotes(kind)}${texts.map((text, index) => text || `<w:comment w:id="${index}" w:author=""><w:p/></w:comment>`).join('')}</w:${plural}>`,
			]);
			this.types.set(part.name, `${CONTENT_TYPE}${plural}+xml`);
			this.body.relate(plural, `/${part.name}`);
		}
	}
	private putSettings(): void {
		const settingsXml = 'mirrorMargins trackRevisions defaultTabStop autoHyphenation evenAndOddHeaders footnotePr endnotePr'
			.split(' ')
			.map(name => this.settings[name] ?? '')
			.join('');
		this.putRelated(
			'settings',
			'word/settings.xml',
			`<w:settings xmlns:w="${WORD_NS}">${settingsXml}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
		);
	}
	/** Title, author and so on; says whether there is any. */
	private putInfo(): boolean {
		const infoXml = ['title', 'subject', 'creator', 'keywords', 'description']
			.map(field =>
				this.info[field]
					? field === 'keywords'
						? `<cp:keywords>${escapeText(this.info[field])}</cp:keywords>`
						: `<dc:${field}>${escapeText(this.info[field])}</dc:${field}>`
					: '',
			)
			.join('');
		if (infoXml) {
			this.putPart(
				'docProps/core.xml',
				'application/vnd.openxmlformats-package.core-properties+xml',
				`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">${infoXml}</cp:coreProperties>`,
			);
		}
		return !!infoXml;
	}
	private putPackageRelations(hasInfo: boolean): void {
		const packageRoot = new Part('');
		packageRoot.relate('officeDocument', `/${this.body.name}`);
		this.pkg.set(
			'_rels/.rels',
			relationsXml([
				...packageRoot.relationXmls,
				...(hasInfo
					? [
							`<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="/docProps/core.xml"/>`,
						]
					: []),
			]),
		);
	}
}
const relationsXml = (relations: string[]): string =>
	`${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relations.join('')}</Relationships>`;
/** The lines above the notes of a page, which Word keeps as notes of their own. */
const separatorNotes = (kind: string): string =>
	['separator', 'continuationSeparator']
		.map(
			(separator, index) =>
				`<w:${kind} w:type="${separator}" w:id="${index - 1}"><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${separator}/></w:r></w:p></w:${kind}>`,
		)
		.join('');
const emuLength = (emu: number): number => Math.max(0, Math.min(27273042316900, Math.round(emu) || 0));
const emuOffset = (emu: number): number => Math.max(-2147483647, Math.min(2147483647, Math.round(emu) || 0));
const fadeXml = (fade: Fade): string =>
	`<a:gradFill><a:gsLst>${fade.colors.map((rgb, index, stops) => `<a:gs pos="${Math.round((index / (stops.length - 1)) * 1e5)}"><a:srgbClr val="${rgb}"/></a:gs>`).join('')}</a:gsLst><a:lin ang="${Math.round((((fade.angle % 360) + 360) % 360) * 60000) % 21600000}" scaled="0"/></a:gradFill>`;
const transformXml = (width: number, height: number, options: { turn?: number; flip?: string }): string =>
	`<a:xfrm${options.turn ? ` rot="${Math.round(options.turn * 60000)}"` : ''}${options.flip?.includes('h') ? ' flipH="1"' : ''}${options.flip?.includes('v') ? ' flipV="1"' : ''}><a:off x="0" y="0"/><a:ext cx="${emuLength(width)}" cy="${emuLength(height)}"/></a:xfrm>`;
/** Styles that Word uses by itself and people do not pick. */
const QUIET_NAMES =
	/^(toc|index|header|footer|footnote|endnote|annotation|page number|line number|envelope|macro|toa|table of|balloon|document map|html|normal \(web\)|message|e-mail|followed|default paragraph|hyperlink)/i;
const styleXml = (style: WordStyle): string => {
	const paragraphXml = propsXml(style.paragraphProps, 'p');
	const runXml = propsXml(style.runProps, 'r');
	const tableXml = style.tableProps && propsXml(style.tableProps, 't');
	const referenceXml = (tag: string, id: string | undefined) => (id ? `<w:${tag} w:val="${escapeAttr(id)}"/>` : '');
	return `<w:style w:type="${style.type}"${style.isDefault ? ' w:default="1"' : ''} w:styleId="${escapeAttr(style.id)}"><w:name w:val="${escapeAttr(style.name)}"/>${referenceXml('basedOn', style.basedOn)}${referenceXml('next', style.next)}${referenceXml('link', style.link)}${style.isHidden ? '<w:semiHidden/>' : ''}${(style.isQuick ?? (style.type !== 'table' && !QUIET_NAMES.test(style.name))) ? '<w:qFormat/>' : ''}${paragraphXml ? `<w:pPr>${paragraphXml}</w:pPr>` : ''}${runXml ? `<w:rPr>${runXml}</w:rPr>` : ''}${tableXml ? `<w:tblPr>${tableXml}</w:tblPr>` : ''}${style.tablePartsXml ?? ''}</w:style>`;
};
