import { PDFContext, PDFHexString, PDFRef, PDFString, StandardFontEmbedder } from '@cantoo/pdf-lib';
import { Code, hexOf } from './face';
import { fontFor, scriptOf, Sfnt, Style } from './fontfile';

/** The fonts that new letters are written with: the same font from this computer, else the ones every reader has, else a font of this computer that looks alike. Of the computer's fonts only the letters used go into the file. */
export interface Pen {
	ref: PDFRef;
	code(ch: string): Code;
	/** The letters have to be slanted, or drawn thicker, to look as asked for. */ lean?: boolean;
	heavy?: boolean;
}
const STANDARD = {
	mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
	serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
	sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
} as const;
const ASIAN_FONTS = {
	sc: ['STSongStd-Light', 'UniGB-UTF16-H', 'GB1', 5],
	tc: ['MSungStd-Light', 'UniCNS-UTF16-H', 'CNS1', 6],
	jp: ['KozMinPr6N-Regular', 'UniJIS-UTF16-H', 'Japan1', 6],
	kr: ['HYSMyeongJoStd-Medium', 'UniKS-UTF16-H', 'Korea1', 2],
} as const;
type Afm = {
	font: { getWidthOfGlyph(n: string): number | undefined };
	encoding: { canEncodeUnicodeCodePoint(c: number): boolean; encodeUnicodeCodePoint(c: number): { code: number; name: string } };
};

/** Writings whose letters change with their neighbours, which is not done here. */
const JOINED = /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0fff\u1000-\u109f\u1780-\u17ff\ufb1d-\ufeff]/;

export class Pens {
	private readonly made = new Map<string, Pen & { used?: Map<number, string>; font?: Sfnt; name?: string }>();
	private readonly looks = new Map<string, Pen>();
	constructor(private readonly context: PDFContext) {}
	/** The font for a letter that the text's own font does not hold; undefined when nothing here can write it. */
	of(letter: string, style: Style): Pen | undefined {
		if (JOINED.test(letter)) {
			return undefined;
		}
		const codePoint = letter.codePointAt(0)!;
		const sameFont = style.name && fontFor(letter, style, true);
		if (sameFont) {
			return this.as(this.embed(sameFont.key, sameFont.font, style), sameFont);
		}
		const standardName = STANDARD[style.family][+style.bold + 2 * +style.italic];
		const metrics = StandardFontEmbedder.for(standardName as never) as unknown as Afm;
		if (metrics.encoding.canEncodeUnicodeCodePoint(codePoint)) {
			return this.standard(standardName, metrics);
		}
		const similar = fontFor(letter, style);
		if (similar) {
			return this.as(this.embed(similar.key, similar.font, style), similar);
		}
		return /[\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/.test(letter)
			? this.as(this.far(scriptOf(letter) ?? style.script ?? 'sc'), { lean: style.italic, heavy: style.bold })
			: undefined;
	}
	private as(pen: Pen, { lean, heavy }: { lean: boolean; heavy: boolean }): Pen {
		if (!lean && !heavy) {
			return pen;
		}
		const key = `${pen.ref} ${lean} ${heavy}`;
		let dressed = this.looks.get(key);
		if (!dressed) {
			dressed = { ref: pen.ref, code: pen.code, lean, heavy };
			this.looks.set(key, dressed);
		}
		return dressed;
	}
	private standard(name: string, metrics: Afm): Pen {
		let pen = this.made.get(name);
		if (!pen) {
			const { context } = this;
			pen = {
				ref: context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: name, Encoding: 'WinAnsiEncoding' })),
				code: letter => {
					const glyph = metrics.encoding.encodeUnicodeCodePoint(letter.codePointAt(0)!);
					return { code: glyph.code, byteCount: 1, text: letter, width: metrics.font.getWidthOfGlyph(glyph.name) ?? 500 };
				},
			};
			this.made.set(name, pen);
		}
		return pen;
	}
	private embed(key: string, font: Sfnt, style: Style): Pen {
		let pen = this.made.get(key);
		if (!pen) {
			const used = new Map<number, string>();
			pen = {
				ref: this.context.nextRef(),
				used,
				font,
				name: `OFFICE+${key.replace(/^.*[\\/]/, '').replace(/[^\w]/g, '')}${style.bold ? ',Bold' : ''}`,
				code: letter => {
					const glyph = font.gid(letter.codePointAt(0)!);
					used.set(glyph, letter);
					return { code: glyph, byteCount: 2, text: letter, width: font.width(glyph) };
				},
			};
			this.made.set(key, pen);
		}
		return pen;
	}
	/** Asian letters with a font that readers bring along, when this computer has none. */
	private far(script: keyof typeof ASIAN_FONTS): Pen {
		let pen = this.made.get(script);
		if (!pen) {
			const { context } = this;
			const [fontName, encoding, ordering, supplement] = ASIAN_FONTS[script];
			const descriptor = context.register(
				context.obj({
					Type: 'FontDescriptor',
					FontName: fontName,
					Flags: 6,
					FontBBox: [-25, -254, 1000, 880],
					ItalicAngle: 0,
					Ascent: 880,
					Descent: -120,
					CapHeight: 880,
					StemV: 93,
				}),
			);
			const descendant = context.register(
				context.obj({
					Type: 'Font',
					Subtype: 'CIDFontType0',
					BaseFont: fontName,
					CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of(ordering), Supplement: supplement },
					DW: 1000,
					FontDescriptor: descriptor,
				}),
			);
			pen = {
				ref: context.register(
					context.obj({
						Type: 'Font',
						Subtype: 'Type0',
						BaseFont: `${fontName}-${encoding}`,
						Encoding: encoding,
						DescendantFonts: [descendant],
					}),
				),
				code: letter => ({ code: letter.charCodeAt(0), byteCount: 2, text: letter, width: 1000 }),
			};
			this.made.set(script, pen);
		}
		return pen;
	}
	/** Puts the fonts' files in, once it is known which letters were used. */
	end(): void {
		const { context } = this;
		for (const { ref, used, font, name } of this.made.values()) {
			if (!used || !font || context.lookup(ref)) {
				continue;
			}
			const letters = [...used].sort((first, second) => first[0] - second[0]);
			const { ascent, descent, box } = font.about();
			const hex4 = (glyph: number) => glyph.toString(16).padStart(4, '0');
			const file = context.register(context.flateStream(font.subset(used.keys()), { Length1: 0 }));
			const descriptor = context.register(
				context.obj({
					Type: 'FontDescriptor',
					FontName: name!,
					Flags: 4,
					FontBBox: box,
					ItalicAngle: 0,
					Ascent: ascent,
					Descent: descent,
					CapHeight: ascent,
					StemV: 80,
					FontFile2: file,
				}),
			);
			const descendant = context.register(
				context.obj({
					Type: 'Font',
					Subtype: 'CIDFontType2',
					BaseFont: name!,
					CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
					DW: 1000,
					W: letters.flatMap(([glyph]) => [glyph, [+font.width(glyph).toFixed(1)]]),
					CIDToGIDMap: 'Identity',
					FontDescriptor: descriptor,
				} as never),
			);
			const mappings: string[] = [];
			for (let start = 0; start < letters.length; start += 100) {
				const part = letters.slice(start, start + 100);
				mappings.push(
					`${part.length} beginbfchar\n${part.map(([glyph, letter]) => `<${hex4(glyph)}> ${PDFHexString.of(Buffer.from(letter, 'utf16le').swap16().toString('hex'))}`).join('\n')}\nendbfchar`,
				);
			}
			context.assign(
				ref,
				context.obj({
					Type: 'Font',
					Subtype: 'Type0',
					BaseFont: name!,
					Encoding: 'Identity-H',
					DescendantFonts: [descendant],
					ToUnicode: context.register(
						context.flateStream(
							`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <ffff> endcodespacerange\n${mappings.join('\n')}\nendcmap CMapName currentdict /CMap defineresource pop end end`,
						),
					),
				}),
			);
		}
	}
}

const PLAIN: Style = { name: '', family: 'sans', bold: false, italic: false };
/** Lines of text for notes, fields, stamps and headers. */
export class Script {
	readonly fonts: Record<string, PDFRef> = {};
	constructor(
		private readonly pens: Pens,
		private readonly style: Style = PLAIN,
	) {}
	private codes(text: string): [Pen, Code][] {
		return [...text.replace(/\t/g, '    ').replace(/[\0-\x1f]/g, '')].flatMap(letter => {
			const pen = this.pens.of(letter, this.style);
			return pen ? [[pen, pen.code(letter)] as [Pen, Code]] : [];
		});
	}
	/** Whether every letter can be written. */
	holds(text: string): boolean {
		return [...text].every(letter => letter < ' ' || !!this.pens.of(letter, this.style));
	}
	line(text: string, size: number): string {
		let operators = '';
		let current: Pen | undefined;
		let hex = '';
		const endRun = () => {
			if (hex) {
				operators += `<${hex}> Tj `;
				hex = '';
			}
		};
		for (const [pen, code] of this.codes(text)) {
			if (pen !== current) {
				endRun();
				const fontName = `OfF${pen.ref.objectNumber}`;
				this.fonts[fontName] = pen.ref;
				operators += `/${fontName} ${+size.toFixed(2)} Tf `;
				current = pen;
			}
			hex += hexOf(code);
		}
		endRun();
		return operators;
	}
	width(text: string, size: number): number {
		return (this.codes(text).reduce((sum, [, code]) => sum + code.width, 0) * size) / 1000;
	}
	wrap(text: string, size: number, maxWidth: number): string[] {
		const rows: string[] = [];
		for (const line of text.split(/\r\n?|\n/)) {
			let row = '';
			for (const word of line.match(/[\x21-\u2e7f]+\s*|\s+|./gu) ?? []) {
				if (row && this.width(row + word.trimEnd(), size) > maxWidth) {
					rows.push(row);
					row = '';
				}
				row += word;
			}
			rows.push(row);
		}
		return rows;
	}
}
