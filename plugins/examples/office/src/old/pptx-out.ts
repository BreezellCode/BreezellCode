import { createHash } from 'node:crypto';
import { escapeAttr, Package } from '../core/zip';
import { newDeck, THEME } from '../slides/blank';
import { Deck } from '../slides/deck';
import { setNotes } from '../slides/edit';
import { HEAD, NS, TYPE } from '../slides/parts';

/** What the readers of old presentations write: a new presentation, put together from its parts. Lengths are EMU. */
export const attrs = (values: Record<string, string | number | undefined>): string =>
	Object.entries(values)
		.map(([name, value]) =>
			value === undefined ? '' : ` ${name}="${typeof value === 'number' ? Math.round(value) : escapeAttr(value)}"`,
		)
		.join('');
/** A colour: `FF0000`, or a name of the theme; `changes` is what is done to it. */
export const color = (nameOrRgb: string, changes = ''): string => {
	const [tag, value] = /^[0-9A-Fa-f]{6}$/.test(nameOrRgb) ? ['srgbClr', nameOrRgb.toUpperCase()] : ['schemeClr', nameOrRgb];
	return changes ? `<a:${tag} val="${value}">${changes}</a:${tag}>` : `<a:${tag} val="${value}"/>`;
};
export const alpha = (part: number): string => (part < 0.999 ? `<a:alpha val="${Math.round(Math.max(0, part) * 100000)}"/>` : '');
export const solid = (nameOrRgb: string, changes = ''): string => `<a:solidFill>${color(nameOrRgb, changes)}</a:solidFill>`;
export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
	/** Degrees, clockwise. */ rotation?: number;
	isFlippedH?: boolean;
	isFlippedV?: boolean;
}
export const xfrm = (box: Box, tag = 'a', inner = ''): string =>
	`<${tag}:xfrm${attrs({ rot: box.rotation ? (((box.rotation % 360) + 360) % 360) * 60000 : undefined, flipH: box.isFlippedH ? 1 : undefined, flipV: box.isFlippedV ? 1 : undefined })}><a:off${attrs({ x: box.x, y: box.y })}/><a:ext${attrs({ cx: Math.max(0, box.w), cy: Math.max(0, box.h) })}/>${inner}</${tag}:xfrm>`;
export const TREE =
	'<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const PRESENTATION = 'ppt/presentation.xml';
const COLORS_OF_MASTER = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';
const PICTURE_TYPES: Record<string, string> = {
	png: 'image/png',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	bmp: 'image/bmp',
	tiff: 'image/tiff',
	emf: 'image/x-emf',
	wmf: 'image/x-wmf',
	pict: 'image/pict',
	svg: 'image/svg+xml',
};

/** One part of the package while it is made: what its shapes point to. */
export class Part {
	private readonly relationIds = new Map<string, string>();
	private next = 2;
	constructor(
		private readonly pkg: Package,
		readonly name: string,
	) {}
	relate(type: string, target: string, external = false): string {
		const key = `${type} ${target}`;
		let id = this.relationIds.get(key);
		if (!id) {
			id = this.pkg.relate(this.name, type, target, external);
			this.relationIds.set(key, id);
		}
		return id;
	}
	/** A number no other shape of this part has. */
	nextId(): number {
		return this.next++;
	}
}
export interface MasterOut {
	part: Part;
	name: string;
	colors: Record<string, string>;
	major: string;
	minor: string;
	background: string;
	shapes: string;
	title: string;
	body: string;
	other: string;
	layouts: LayoutOut[];
}
export interface LayoutOut {
	part: Part;
	name: string;
	type: string;
	background?: string;
	shapes: string;
	/** Without what the master draws. */ hidesMasterShapes?: boolean;
}
export interface SlideOut {
	part: Part;
	layout: LayoutOut;
	background?: string;
	shapes: string;
	hidesMasterShapes?: boolean;
	hidden?: boolean;
	transition?: string;
	notes?: string;
	name?: string;
}

export class DeckOut {
	readonly pkg: Package;
	private readonly masters: MasterOut[] = [];
	private readonly slides: SlideOut[] = [];
	private readonly media = new Map<string, string>();
	private layouts = 0;
	private files = 0;
	/** The next number for a master or layout; they are counted together. */
	private nextId = 2147483648;
	constructor(
		private readonly w: number,
		private readonly h: number,
	) {
		this.pkg = newDeck(false, Math.round(w), Math.round(h));
		for (const name of this.pkg.names) {
			if (/^ppt\/(slideMasters|slideLayouts|theme)\//.test(name)) {
				this.pkg.remove(name);
			}
		}
		this.pkg.unrelate(PRESENTATION, relation => relation.type === 'slideMaster');
	}
	/** A picture as a file of the package; the same one is kept once. */
	picture(bytes: Buffer, ext: string): string {
		return this.file(bytes, 'media/image', ext, PICTURE_TYPES[ext] ?? 'application/octet-stream');
	}
	file(bytes: Buffer, folder: string, ext: string, type: string): string {
		const key = `${ext}${createHash('sha1').update(bytes).digest('hex')}`;
		let name = this.media.get(key);
		if (!name) {
			name = `ppt/${folder}${++this.files}.${ext}`;
			this.media.set(key, name);
			this.pkg.set(name, bytes);
			this.pkg.defaultType(ext, type);
		}
		return name;
	}
	master(): Part {
		return new Part(this.pkg, `ppt/slideMasters/slideMaster${this.masters.length + 1}.xml`);
	}
	addMaster(master: MasterOut): void {
		this.masters.push(master);
	}
	layout(): Part {
		return new Part(this.pkg, `ppt/slideLayouts/slideLayout${++this.layouts}.xml`);
	}
	slide(index: number): Part {
		return new Part(this.pkg, `ppt/slides/slide${index + 1}.xml`);
	}
	addSlide(slide: SlideOut): void {
		this.slides.push(slide);
	}

	/** The finished file. */
	build(): Buffer {
		const { pkg } = this;
		const masterIds = this.masters.map((master, index) => this.writeMaster(master, index));
		const slideIds = this.slides.map((slide, index) => this.writeSlide(slide, index)).join('');
		const otherStyle = this.masters[0]?.other;
		pkg.set(
			PRESENTATION,
			pkg
				.text(PRESENTATION)
				.replace(
					/<p:sldMasterIdLst>.*?<\/p:sldMasterIdLst>/,
					() =>
						`<p:sldMasterIdLst>${masterIds.join('')}</p:sldMasterIdLst>${slideIds ? `<p:sldIdLst>${slideIds}</p:sldIdLst>` : ''}`,
				)
				.replace(/(<p:defaultTextStyle>).*?(<\/p:defaultTextStyle>)/, (whole, open: string, close: string) =>
					otherStyle ? open + otherStyle + close : whole,
				),
		);
		if (this.slides.some(slide => slide.notes)) {
			const deck = new Deck(pkg);
			const deckSlides = deck.slides();
			this.slides.forEach((slide, index) => {
				if (slide.notes) {
					setNotes(deck, deckSlides[index], slide.notes);
				}
			});
		}
		return pkg.build();
	}
	private addPart(name: string, xml: string, type: string): void {
		this.pkg.set(name, xml);
		this.pkg.contentType(name, type);
	}
	/** Writes a master with its theme and layouts, and gives its entry in the list of masters. */
	private writeMaster(master: MasterOut, index: number): string {
		const theme = `ppt/theme/theme${index + 1}.xml`;
		master.part.relate('theme', theme);
		this.addPart(theme, themeXml(master), 'application/vnd.openxmlformats-officedocument.theme+xml');
		const relation = this.pkg.relate(PRESENTATION, 'slideMaster', master.part.name);
		const entry = `<p:sldMasterId id="${this.nextId++}" r:id="${relation}"/>`;
		const layoutIds = master.layouts.map(layout => this.writeLayout(layout, master));
		this.addPart(
			master.part.name,
			`${HEAD}<p:sldMaster ${NS}>${commonSlideData(undefined, master.background, master.shapes)}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>${layoutIds.join('')}</p:sldLayoutIdLst><p:txStyles><p:titleStyle>${master.title}</p:titleStyle><p:bodyStyle>${master.body}</p:bodyStyle><p:otherStyle>${master.other}</p:otherStyle></p:txStyles></p:sldMaster>`,
			`${TYPE}slideMaster+xml`,
		);
		return entry;
	}
	private writeLayout(layout: LayoutOut, master: MasterOut): string {
		layout.part.relate('slideMaster', master.part.name);
		this.addPart(
			layout.part.name,
			`${HEAD}<p:sldLayout ${NS}${attrs({ type: layout.type || undefined, showMasterSp: layout.hidesMasterShapes ? 0 : undefined, preserve: 1 })}>${commonSlideData(layout.name, layout.background, layout.shapes)}${COLORS_OF_MASTER}</p:sldLayout>`,
			`${TYPE}slideLayout+xml`,
		);
		return `<p:sldLayoutId id="${this.nextId++}" r:id="${master.part.relate('slideLayout', layout.part.name)}"/>`;
	}
	private writeSlide(slide: SlideOut, index: number): string {
		slide.part.relate('slideLayout', slide.layout.part.name);
		this.addPart(
			slide.part.name,
			`${HEAD}<p:sld ${NS}${attrs({ showMasterSp: slide.hidesMasterShapes ? 0 : undefined, show: slide.hidden ? 0 : undefined })}>${commonSlideData(slide.name, slide.background, slide.shapes)}${COLORS_OF_MASTER}${slide.transition ?? ''}</p:sld>`,
			`${TYPE}slide+xml`,
		);
		return `<p:sldId id="${256 + index}" r:id="${this.pkg.relate(PRESENTATION, 'slide', slide.part.name)}"/>`;
	}
}

const commonSlideData = (name: string | undefined, background: string | undefined, shapes: string): string =>
	`<p:cSld${attrs({ name })}>${background ? `<p:bg><p:bgPr>${background}<a:effectLst/></p:bgPr></p:bg>` : ''}<p:spTree>${TREE}${shapes}</p:spTree></p:cSld>`;
/** The usual theme with the fonts and colours of a master. */
function themeXml(master: MasterOut): string {
	const withFont = (xml: string, kind: string, name: string): string =>
		xml.replace(new RegExp(`(<a:${kind}Font><a:latin typeface=")[^"]*`), `$1${escapeAttr(name).replace(/\$/g, '$$$$')}`);
	let theme = withFont(withFont(THEME, 'major', master.major), 'minor', master.minor);
	for (const [name, value] of Object.entries(master.colors)) {
		theme = theme.replace(new RegExp(`(<a:${name}>)<a:srgbClr val="\\w+"/>`), `$1<a:srgbClr val="${value}"/>`);
	}
	return theme;
}
