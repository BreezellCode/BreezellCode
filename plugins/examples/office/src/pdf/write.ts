import {
	PDFArray,
	PDFCatalog,
	PDFCheckBox,
	PDFContext,
	PDFDict,
	PDFDocument,
	PDFDropdown,
	PDFFont,
	PDFHexString,
	PDFNumber,
	PDFObject,
	PDFObjectCopier,
	PDFOptionList,
	PDFPage,
	PDFPageTree,
	PDFRadioGroup,
	PDFRef,
	PDFStream,
	PDFString,
	PDFTextField,
	StandardFonts,
} from '@cantoo/pdf-lib';
import { Problem } from '../core/problem';
import { change, left, unwrap, wrap } from './change';
import { commands, contentOf, dictOf, Faces, inherited, Matrix, Name, overlapOf, read, Rect, rectOf } from './content';
import { documentOf, openSealed, Seal, saveSealed } from './lock';
import { addMark, fullPicture } from './marks';
import { Band, Field, Leaf, Model, plainText, positiveTurn } from './model';
import { embedPicture, numbersIn, pdfName, refsOf, rgbOf, twoDigits } from './objects';
import { Pens, Script } from './pens';
import { bytesOf } from './stream';

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
export const encrypted = (bytes: Uint8Array): boolean =>
	/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1'));
export const signed = (bytes: Uint8Array): boolean =>
	/\/ByteRange\s*\[/.test(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1'));
/** A file and, when it is protected, what opens it. */
export interface Source {
	bytes: Uint8Array;
	seal?: Seal;
}
export const open = async ({ bytes: file, seal }: Source, adds = true): Promise<PDFDocument> => {
	try {
		return seal
			? await openSealed(file, seal, adds)
			: await PDFDocument.load(file, { updateMetadata: false, forIncrementalUpdate: adds, preserveXFA: true });
	} catch (error) {
		throw new Problem('damaged', error instanceof Error ? error.message.slice(0, 120) : '');
	}
};
export const keyOf = (ref: PDFObject): string => (ref instanceof PDFRef ? `${ref.objectNumber}R${ref.generationNumber || ''}` : '');

/** Takes notes and markings from the pages, with the small windows that belong to them. */
function dropAnnotations(context: PDFContext, pages: PDFDict[], keys: string[]): void {
	const gone = new Set(keys);
	for (const page of pages) {
		const annotations = refsOf(page, 'Annots');
		if (!annotations.some(ref => gone.has(keyOf(ref)))) {
			continue;
		}
		const belongsToGone = (ref: PDFObject) => {
			const annotation = context.lookup(ref as PDFRef);
			return (
				annotation instanceof PDFDict &&
				(gone.has(keyOf(annotation.get(pdfName('Parent')) ?? ref)) || gone.has(keyOf(annotation.get(pdfName('IRT')) ?? ref)))
			);
		};
		page.set(pdfName('Annots'), context.obj(annotations.filter(ref => !gone.has(keyOf(ref)) && !belongsToGone(ref))));
	}
}
const goneIn = (model: Model, file: number): string[] =>
	model.gone.filter(key => key.startsWith(`${file}:`)).map(key => key.slice(key.indexOf(':') + 1));

/** The document's file with everything done to it. What is only added is put behind the bytes there were, so nothing of them changes. */
export async function build(files: Source[], model: Model): Promise<Uint8Array> {
	const ownLeaves = model.leaves.filter(leaf => leaf.file === 0);
	const doc = await open(files[0]);
	const { context } = doc;
	const oldPages = doc.getPages();
	const gone = goneIn(model, 0);
	if (gone.length) {
		dropAnnotations(
			context,
			oldPages.map(page => page.node),
			gone,
		);
	}
	const nodes = new Map<number, PDFPage>();
	ownLeaves.forEach(leaf => nodes.set(leaf.id, oldPages[leaf.page]));
	for (let file = 1; file < files.length; file++) {
		const leavesOfFile = model.leaves.filter(leaf => leaf.file === file);
		if (!leavesOfFile.length) {
			continue;
		}
		const source = await open(files[file], false);
		dropAnnotations(
			source.context,
			source.getPages().map(page => page.node),
			goneIn(model, file),
		);
		const copied = await doc.copyPages(
			source,
			leavesOfFile.map(leaf => leaf.page),
		);
		leavesOfFile.forEach((leaf, index) => nodes.set(leaf.id, copied[index]));
		adoptFields(doc, source, copied);
	}
	const isUnchanged =
		model.leaves.length === oldPages.length && model.leaves.every((leaf, index) => leaf.file === 0 && leaf.page === index);
	const removedPages = oldPages.filter(page => ![...nodes.values()].includes(page));
	if (!isUnchanged) {
		orderPages(doc, model.leaves, nodes);
	}
	const pens = new Pens(context);
	const faces = new Faces();
	const notesOf = (page: PDFPage) => refsOf(page.node, 'Annots').map(keyOf).filter(Boolean);
	const lostNotes = new Set(removedPages.flatMap(notesOf));
	for (const [index, leaf] of model.leaves.entries()) {
		const page = nodes.get(leaf.id)!;
		const notesBefore = leaf.edits?.hide ? notesOf(page) : [];
		await applyToPage(doc, page, leaf, index, model, pens, faces);
		if (notesBefore.length) {
			const notesNow = new Set(notesOf(page));
			notesBefore.filter(key => !notesNow.has(key)).forEach(key => lostNotes.add(key));
		}
	}
	let helvetica: PDFFont | undefined;
	const font = async () => (helvetica ??= await doc.embedFont(StandardFonts.Helvetica));
	for (const mark of model.marks) {
		const page = nodes.get(mark.page);
		if (page) {
			await addMark(doc, mark, page, pens);
		}
	}
	if (Object.keys(model.fields).length) {
		await fillFields(doc, model.fields, await font(), pens);
	}
	pens.end();
	removeLostFields(doc, lostNotes);
	if (removedPages.length) {
		for (const page of removedPages) {
			context.delete(page.ref);
		}
		tidyOutline(doc);
	}
	const seal = model.seal === undefined ? files[0].seal : model.seal;
	const whole = !!(removedPages.length || model.slim || model.seal !== undefined || model.leaves.some(leaf => leaf.edits?.hide));
	const packed = model.slim ? true : undefined;
	// what was taken out must really be gone, not lie unseen in the file
	if (whole) {
		do {
			deleteUnreachable(doc);
		} while (removeUnusedNames(doc));
	}
	if (seal) {
		return saveSealed(doc, seal, { whole, packed });
	}
	return doc.save({
		updateFieldAppearances: false,
		addDefaultPage: false,
		...(whole ? { rewrite: true, useObjectStreams: !!packed } : {}),
	});
}
/** What is done to one page: its text and pictures, what of it is seen, how it lies, and what every page has. */
async function applyToPage(
	doc: PDFDocument,
	page: PDFPage,
	leaf: Leaf,
	index: number,
	model: Model,
	pens: Pens,
	faces: Faces,
): Promise<string> {
	let missing = '';
	const { node } = page;
	const boxObject = (rect: Rect) => doc.context.obj(rect.map(value => +value.toFixed(2)));
	if (leaf.edits) {
		missing = await change(doc, node, leaf.edits, faces, pens);
	}
	if (leaf.crop || leaf.off) {
		const off = leaf.off;
		const view = viewOf(node);
		node.set(pdfName('CropBox'), boxObject(leaf.crop ?? [view[0] + off![0], view[1] + off![1], view[2] - off![2], view[3] - off![3]]));
	}
	if (leaf.turn) {
		node.set(pdfName('Rotate'), PDFNumber.of(positiveTurn(page.getRotation().angle + leaf.turn)));
	}
	if (model.bare) {
		unwrap(node);
	}
	if (model.bands?.length) {
		await drawBands(doc, node, page.getRotation().angle, index, model, pens);
	}
	return missing;
}
/** What of a page is seen. */
export function viewOf(page: PDFDict): Rect {
	const readBox = (key: string): Rect | undefined => {
		const array = inherited(page, key);
		if (!(array instanceof PDFArray) || array.size() < 4) {
			return undefined;
		}
		return rectOf(numbersIn(array));
	};
	const mediaBox = readBox('MediaBox') ?? [0, 0, 612, 792];
	const cropBox = readBox('CropBox');
	if (!cropBox) {
		return mediaBox;
	}
	const visible = overlapOf(cropBox, mediaBox);
	return visible[2] - visible[0] > 1 && visible[3] - visible[1] > 1 ? visible : mediaBox;
}
/** From the page as it is seen, from its lower left, to its own points. */
function upright([x0, y0, x1, y1]: Rect, turn: number): { m: Matrix; w: number; h: number } {
	const width = x1 - x0;
	const height = y1 - y0;
	switch (positiveTurn(turn)) {
		case 90:
			return { m: [0, 1, -1, 0, x1, y0], w: height, h: width };
		case 180:
			return { m: [-1, 0, 0, -1, x1, y1], w: width, h: height };
		case 270:
			return { m: [0, -1, 1, 0, x0, y1], w: height, h: width };
		default:
			return { m: [1, 0, 0, 1, x0, y0], w: width, h: height };
	}
}
/** Whether a band is on this page. */
export function bandOn(band: Band, index: number, total: number): boolean {
	const number = index + 1;
	if (band.odd && (number % 2 === 1) !== (band.odd === 'odd')) {
		return false;
	}
	const ranges = (band.pages ?? '').split(/[,\s]+/).filter(Boolean);
	return (
		!ranges.length ||
		ranges.some(range => {
			const match = /^(\d+)(?:([-–])(\d*))?$/.exec(range);
			return !!match && number >= +match[1] && number <= (match[2] ? +(match[3] || total) : +match[1]);
		})
	);
}
async function drawBands(doc: PDFDocument, page: PDFDict, turn: number, index: number, model: Model, pens: Pens): Promise<void> {
	const total = model.leaves.length;
	const { m: matrix, w: width, h: height } = upright(viewOf(page), turn);
	const over: string[] = [];
	const behind: string[] = [];
	const fonts: Record<string, PDFRef> = {};
	const XObject: Record<string, PDFObject> = {};
	const ExtGState: Record<string, PDFObject> = {};
	const toPage = matrix.map(value => twoDigits(value)).join(' ');
	for (const band of model.bands ?? []) {
		if (!bandOn(band, index, total)) {
			continue;
		}
		const script = new Script(pens);
		const fillIn = (template: string) =>
			template
				.replace(/\{page\}/g, String(index + (band.first ?? 1)))
				.replace(/\{pages\}/g, String(total + (band.first ?? 1) - 1))
				.replace(/\{date\}/g, band.date ?? '');
		const color = rgbOf(band.color).join(' ');
		if (band.kind !== 'water') {
			const side = Math.max(24, (band.margin ?? 28) * 1.3);
			const y = band.kind === 'top' ? height - (band.margin ?? 28) - band.size * 0.8 : (band.margin ?? 28);
			for (const [position, template] of [
				[0, band.left],
				[1, band.middle],
				[2, band.right],
			] as const) {
				if (!template) {
					continue;
				}
				const text = fillIn(template);
				const textWidth = script.width(text, band.size);
				const x = position === 0 ? side : position === 1 ? (width - textWidth) / 2 : width - side - textWidth;
				over.push(
					`q ${toPage} cm /Artifact <</Type /Pagination /Subtype /${band.kind === 'top' ? 'Header' : 'Footer'}>> BDC BT ${color} rg 1 0 0 1 ${twoDigits(x)} ${twoDigits(y)} Tm ${script.line(text, band.size)}ET EMC Q`,
				);
			}
			Object.assign(fonts, script.fonts);
			continue;
		}
		const stateName = `OfG${Math.round((band.clear ?? 0.25) * 100)}`;
		ExtGState[stateName] = doc.context.obj({ Type: 'ExtGState', ca: band.clear ?? 0.25, CA: band.clear ?? 0.25 });
		const angle = ((band.angle ?? 45) * Math.PI) / 180;
		const placement = `${[Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), width / 2, height / 2].map(value => +value.toFixed(5)).join(' ')} cm`;
		let drawing = '';
		if (band.image) {
			const image = await embedPicture(doc, band.image);
			const scale = Math.min((width * (band.scale ?? 0.6)) / image.width, (height * (band.scale ?? 0.6)) / image.height);
			const name = `OfX${image.ref.objectNumber}`;
			XObject[name] = image.ref;
			drawing = `${twoDigits(image.width * scale)} 0 0 ${twoDigits(image.height * scale)} ${twoDigits((-image.width * scale) / 2)} ${twoDigits((-image.height * scale) / 2)} cm /${name} Do`;
		} else {
			const rows = fillIn(band.middle ?? '').split('\n');
			const size =
				band.size || Math.min(160, (Math.hypot(width, height) * 0.62) / Math.max(0.5, ...rows.map(row => script.width(row, 1))));
			drawing = `BT ${color} rg ${rows.map((row, index) => `1 0 0 1 ${twoDigits(-script.width(row, size) / 2)} ${twoDigits(((rows.length - 1) / 2 - index) * size * 1.2 - size * 0.35)} Tm ${script.line(row, size)}`).join('')}ET`;
			Object.assign(fonts, script.fonts);
		}
		(band.behind ? behind : over).push(
			`q ${toPage} cm /${stateName} gs /Artifact <</Type /Pagination /Subtype /Watermark>> BDC ${placement} ${drawing} EMC Q`,
		);
	}
	if (over.length || behind.length) {
		wrap(doc, page, over.join('\n'), behind.join('\n'), fonts, { XObject, ExtGState });
	}
}

/** One page as a small file of its own, just as it will be saved, to show it. Everything in it keeps its number, so what points to it still does. `withMarks`: with the notes made here and the fields filled in; `plain`: without any but the fields. */
export async function singlePage(
	doc: PDFDocument,
	leaf: Leaf,
	model: Model,
	withMarks: boolean | 'plain',
): Promise<{ bytes: Uint8Array; missing: string }> {
	const context = PDFContext.create();
	const source = doc.context;
	const sourcePage = doc.getPages()[leaf.page];
	context.largestObjectNumber = source.largestObjectNumber;
	const page = sourcePage.node.clone(context);
	for (const key of INHERITED) {
		const value = inherited(sourcePage.node, key);
		if (value !== undefined && !page.has(pdfName(key))) {
			page.set(pdfName(key), value);
		}
	}
	page.delete(pdfName('Parent'));
	page.delete(pdfName('StructParents'));
	const tree = PDFPageTree.withContext(context);
	const treeRef = context.register(tree);
	const root = PDFCatalog.withContextAndPages(context, treeRef);
	const form = dictOf(doc.catalog, 'AcroForm');
	const layers = doc.catalog.get(pdfName('OCProperties'));
	tree.set(pdfName('Kids'), context.obj([sourcePage.ref]));
	tree.set(pdfName('Count'), PDFNumber.of(1));
	if (layers) {
		root.set(pdfName('OCProperties'), layers);
	}
	if (form) {
		const ownForm = deepCopy(context, form) as PDFDict;
		ownForm.delete(pdfName('XFA'));
		if (!withMarks) {
			ownForm.set(pdfName('Fields'), context.obj([]));
		}
		root.set(pdfName('AcroForm'), ownForm);
	}
	page.set(pdfName('Parent'), treeRef);
	context.assign(sourcePage.ref, page);
	context.trailerInfo.Root = context.register(root);
	const pending: PDFObject[] = [...page.values(), ...root.values()];
	while (pending.length) {
		const object = pending.pop()!;
		if (object instanceof PDFRef) {
			if (context.lookup(object)) {
				continue;
			}
			const target = source.lookup(object);
			const type = target instanceof PDFDict ? target.get(pdfName('Type')) : undefined;
			if (
				!target ||
				type === pdfName('Page') ||
				type === pdfName('Pages') ||
				type === pdfName('Catalog') ||
				type === pdfName('StructElem')
			) {
				continue;
			}
			/* filling in changes the fields, and the document they are from is read again */ const copy =
				withMarks && target instanceof PDFDict ? deepCopy(context, target) : target;
			context.assign(object, copy);
			pending.push(copy);
		} else if (object instanceof PDFDict) {
			pending.push(...object.values());
		} else if (object instanceof PDFArray) {
			pending.push(...object.asArray());
		} else if (object instanceof PDFStream) {
			pending.push(...object.dict.values());
		}
	}
	const result = documentOf(context);
	const [ownPage] = result.getPages();
	const gone = goneIn(model, leaf.file);
	if (gone.length) {
		dropAnnotations(context, [ownPage.node], gone);
	}
	const pens = new Pens(context);
	const missing = await applyToPage(
		result,
		ownPage,
		leaf,
		model.leaves.findIndex(other => other.id === leaf.id),
		model,
		pens,
		new Faces(),
	);
	if (withMarks === 'plain') {
		const annotations = ownPage.node.lookup(pdfName('Annots'));
		if (annotations instanceof PDFArray) {
			ownPage.node.set(
				pdfName('Annots'),
				context.obj(
					annotations.asArray().filter(item => {
						const annotation = context.lookup(item);
						return annotation instanceof PDFDict && String(annotation.get(pdfName('Subtype'))) === '/Widget';
					}) as never,
				),
			);
		}
	}
	if (withMarks) {
		for (const mark of model.marks) {
			if (mark.page === leaf.id && withMarks !== 'plain') {
				await addMark(result, mark, ownPage, pens);
			}
		}
		if (leaf.file === 0 && Object.keys(model.fields).length) {
			await fillFields(result, model.fields, await result.embedFont(StandardFonts.Helvetica), pens);
		}
	}
	pens.end();
	return { bytes: await result.save({ updateFieldAppearances: false, addDefaultPage: false, useObjectStreams: false }), missing };
}
function deepCopy(context: PDFContext, object: PDFObject): PDFObject {
	if (object instanceof PDFDict) {
		const copy = object.clone(context);
		for (const [key, value] of copy.entries()) {
			copy.set(key, deepCopy(context, value));
		}
		return copy;
	}
	return object instanceof PDFArray ? context.obj(object.asArray().map(value => deepCopy(context, value)) as never) : object;
}
/** One picture of a page as a page of its own, a point for each of its dots: drawing it gives the picture, whatever way it is packed. */
export async function pictureOf(
	doc: PDFDocument,
	page: number,
	id: string,
	faces: Faces,
): Promise<{ page: Uint8Array; w: number; h: number }> {
	const node = doc.getPages()[page].node;
	const content = read(node, faces);
	const pic = content.pics.find(candidate => `${candidate.path}${candidate.at}` === id);
	if (!pic) {
		throw new Problem('notFound', 'picture');
	}
	const { w, h } = pic;
	const result = await PDFDocument.create({ updateMetadata: false });
	const resultPage = result.addPage([w, h]);
	const context = result.context;
	const part = content.parts.get(pic.path)!;
	const command = part.commands[pic.at];
	const copiedImage = pic.ref && PDFObjectCopier.for(doc.context, context).copy(pic.ref);
	resultPage.node.set(pdfName('Resources'), context.obj(copiedImage ? { XObject: { Im0: copiedImage } } : {}));
	resultPage.node.set(
		pdfName('Contents'),
		context.register(
			context.flateStream(
				Buffer.concat([
					Buffer.from(`${w} 0 0 ${h} 0 0 cm ${pic.mask ? pic.ink.raw : ''} `, 'latin1'),
					copiedImage ? Buffer.from('/Im0 Do') : part.bytes.subarray(command.from, command.to),
				]),
			),
		),
	);
	return { page: await result.save({ addDefaultPage: false }), w, h };
}

function orderPages(doc: PDFDocument, leaves: readonly Leaf[], nodes: Map<number, PDFPage>): void {
	const root = doc.catalog.Pages();
	const rootRef = doc.catalog.get(pdfName('Pages')) as PDFRef;
	for (const leaf of leaves) {
		const page = nodes.get(leaf.id)!.node;
		for (const key of INHERITED) {
			if (page.get(pdfName(key)) !== undefined) {
				continue;
			}
			let parent = page.get(pdfName('Parent'));
			for (let depth = 0; parent && depth < 50; depth++) {
				const node = doc.context.lookup(parent as PDFRef);
				if (!(node instanceof PDFDict)) {
					break;
				}
				const value = node.get(pdfName(key));
				if (value !== undefined) {
					page.set(pdfName(key), value);
					break;
				}
				parent = node.get(pdfName('Parent'));
			}
		}
	}
	for (const leaf of leaves) {
		nodes.get(leaf.id)!.node.set(pdfName('Parent'), rootRef);
	}
	for (const key of INHERITED) {
		root.delete(pdfName(key));
	}
	root.set(pdfName('Kids'), doc.context.obj(leaves.map(leaf => nodes.get(leaf.id)!.ref)));
	root.set(pdfName('Count'), PDFNumber.of(leaves.length));
}
/** The form fields on pages from another file, which would do nothing if the document's form did not know them. */
function adoptFields(doc: PDFDocument, source: PDFDocument, pages: PDFPage[]): void {
	const { context } = doc;
	const topFields = new Map<string, PDFRef>();
	for (const page of pages) {
		for (const widgetRef of refsOf(page.node, 'Annots')) {
			let field = context.lookup(widgetRef as PDFRef);
			let ref = widgetRef;
			if (!(field instanceof PDFDict) || field.get(pdfName('Subtype')) !== pdfName('Widget')) {
				continue;
			}
			for (let depth = 0; depth < 50 && field instanceof PDFDict && field.get(pdfName('Parent')) instanceof PDFRef; depth++) {
				ref = field.get(pdfName('Parent'))!;
				field = context.lookup(ref as PDFRef);
			}
			if (ref instanceof PDFRef) {
				topFields.set(ref.tag, ref);
			}
		}
	}
	if (!topFields.size) {
		return;
	}
	let form = doc.catalog.lookup(pdfName('AcroForm'));
	if (!(form instanceof PDFDict)) {
		form = context.obj({ Fields: [] });
		doc.catalog.set(pdfName('AcroForm'), context.register(form));
		const from = source.catalog.lookup(pdfName('AcroForm'));
		const defaultAppearance = from instanceof PDFDict ? from.get(pdfName('DA')) : undefined;
		if (defaultAppearance) {
			(form as PDFDict).set(pdfName('DA'), defaultAppearance);
		}
		(form as PDFDict).set(pdfName('NeedAppearances'), context.obj(true));
	}
	const fieldForm = form as PDFDict;
	const fields = refsOf(fieldForm, 'Fields');
	const name = (object: PDFObject | undefined) => {
		const title = object instanceof PDFDict ? object.lookup(pdfName('T')) : undefined;
		return title instanceof PDFString || title instanceof PDFHexString ? title.decodeText() : '';
	};
	const names = new Set(fields.map(fieldRef => name(context.lookup(fieldRef as PDFRef))));
	for (const fieldRef of topFields.values()) {
		const field = context.lookup(fieldRef) as PDFDict;
		let title = name(field);
		if (names.has(title)) {
			let number = 2;
			while (names.has(`${title}_${number}`)) {
				number++;
			}
			title = `${title}_${number}`;
			field.set(pdfName('T'), PDFHexString.fromText(title));
		}
		names.add(title);
		fields.push(fieldRef);
	}
	fieldForm.set(pdfName('Fields'), context.obj(fields));
}
/** The fields that were only at places that are gone: what was filled in there goes with them. */
function removeLostFields(doc: PDFDocument, gone: Set<string>): void {
	const form = doc.catalog.lookup(pdfName('AcroForm'));
	if (!(form instanceof PDFDict) || !gone.size) {
		return;
	}
	const isKept = (ref: PDFObject, depth = 0): boolean => {
		if (gone.has(keyOf(ref))) {
			return false;
		}
		const field = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
		if (!(field instanceof PDFDict) || depth > 30) {
			return true;
		}
		const kids = refsOf(field, 'Kids');
		if (!kids.length) {
			return true;
		}
		const keptKids = kids.filter(kid => isKept(kid, depth + 1));
		if (keptKids.length < kids.length) {
			field.set(pdfName('Kids'), doc.context.obj(keptKids));
		}
		return keptKids.length > 0;
	};
	form.set(pdfName('Fields'), doc.context.obj(refsOf(form, 'Fields').filter(ref => isKept(ref))));
}
/** Entries of the table of contents that lead to a page that is gone go too, unless others lie under them. */
function tidyOutline(doc: PDFDocument): void {
	const { context, catalog } = doc;
	const outlines = dictOf(catalog, 'Outlines');
	const leadsSomewhere = (entry: PDFDict): boolean => {
		const action = dictOf(entry, 'A');
		const target = entry.lookup(pdfName('Dest')) ?? action?.lookup(pdfName('D'));
		return !(target instanceof PDFArray) || !(target.get(0) instanceof PDFRef) || !!context.lookup(target.get(0));
	};
	const tidyEntries = (parent: PDFDict, depth: number): number => {
		const kept: PDFRef[] = [];
		let ref = parent.get(pdfName('First'));
		for (let index = 0; ref instanceof PDFRef && index < 20000; index++) {
			const entry = context.lookup(ref);
			if (!(entry instanceof PDFDict)) {
				break;
			}
			const kids = depth < 40 ? tidyEntries(entry, depth + 1) : 0;
			if (kids || leadsSomewhere(entry)) {
				kept.push(ref);
			}
			ref = entry.get(pdfName('Next'));
		}
		if (!kept.length) {
			for (const key of ['First', 'Last', 'Count']) {
				parent.delete(pdfName(key));
			}
			return 0;
		}
		parent.set(pdfName('First'), kept[0]);
		parent.set(pdfName('Last'), kept[kept.length - 1]);
		kept.forEach((keptRef, index) => {
			const entry = context.lookup(keptRef) as PDFDict;
			for (const [key, neighbour] of [
				['Prev', kept[index - 1]],
				['Next', kept[index + 1]],
			] as const) {
				if (neighbour) {
					entry.set(pdfName(key), neighbour);
				} else {
					entry.delete(pdfName(key));
				}
			}
		});
		const count = parent.lookup(pdfName('Count'));
		if (count instanceof PDFNumber && Math.abs(count.asNumber()) > kept.length) {
			parent.set(pdfName('Count'), PDFNumber.of(Math.sign(count.asNumber()) * kept.length));
		}
		return kept.length;
	};
	if (outlines) {
		tidyEntries(outlines, 0);
	}
}
function deleteUnreachable(doc: PDFDocument): void {
	const { context } = doc;
	const reachable = new Set<string>();
	const pending: (PDFObject | undefined)[] = [
		context.trailerInfo.Root,
		context.trailerInfo.Info,
		context.trailerInfo.ID,
		context.trailerInfo.Encrypt,
	];
	while (pending.length) {
		const object = pending.pop();
		if (object instanceof PDFRef) {
			if (!reachable.has(object.tag)) {
				reachable.add(object.tag);
				pending.push(context.lookup(object));
			}
		} else if (object instanceof PDFDict) {
			pending.push(...object.values());
		} else if (object instanceof PDFArray) {
			pending.push(...object.asArray());
		} else if (object instanceof PDFStream) {
			pending.push(...object.dict.values());
		}
	}
	for (const [ref] of context.enumerateIndirectObjects()) {
		if (!reachable.has(ref.tag)) {
			context.delete(ref);
		}
	}
}

/** Takes the names of what is shown no more out of the lists of what may be used, which several pages can share: a name there would keep it in the file. */
function removeUnusedNames(doc: PDFDocument): boolean {
	const unused = left.get(doc);
	if (!unused?.size) {
		return false;
	}
	const usedByList = new Map<PDFDict, Set<string>>();
	const usedByForms = new Set<string>();
	const shownNames = (bytes: Uint8Array) =>
		commands(bytes).flatMap(command => (command.op === 'Do' && command.args[0] instanceof Name ? [command.args[0].text] : []));
	for (const [, object] of doc.context.enumerateIndirectObjects()) {
		const dict = object instanceof PDFStream ? object.dict : object;
		if (!(dict instanceof PDFDict)) {
			continue;
		}
		const isPage = dict.get(pdfName('Type')) === pdfName('Page');
		const resources = isPage ? inherited(dict, 'Resources') : dict.lookup(pdfName('Resources'));
		if (object instanceof PDFStream && dict.get(pdfName('Subtype')) === pdfName('Form') && !resources) {
			shownNames(bytesOf(object)).forEach(name => usedByForms.add(name));
			continue;
		}
		const list = resources instanceof PDFDict ? dictOf(resources, 'XObject') : undefined;
		if (!list || !list.values().some(value => value instanceof PDFRef && unused.has(value.tag))) {
			continue;
		}
		const used = usedByList.get(list) ?? new Set<string>();
		usedByList.set(list, used);
		(isPage
			? shownNames(contentOf(dict))
			: object instanceof PDFStream
				? shownNames(bytesOf(object))
				: dict.get(pdfName('Type')) === pdfName('Font')
					? list.keys().map(key => key.decodeText())
					: []
		).forEach(name => used.add(name));
	}
	let removedAny = false;
	for (const [list, used] of usedByList) {
		for (const [key, value] of list.entries()) {
			const name = key.decodeText();
			if (value instanceof PDFRef && unused.has(value.tag) && !used.has(name) && !usedByForms.has(name)) {
				list.delete(key);
				removedAny = true;
			}
		}
	}
	return removedAny;
}

async function fillFields(doc: PDFDocument, fields: Readonly<Record<string, Field>>, font: PDFFont, pens: Pens): Promise<void> {
	const { context } = doc;
	const formDict = doc.catalog.lookup(pdfName('AcroForm'));
	if (formDict instanceof PDFDict) {
		formDict.delete(pdfName('XFA')); /* a second copy of the values that other programs would show instead of these */
	}
	const form = doc.getForm();
	for (const [name, { value, look }] of Object.entries(fields)) {
		const field = form.getFieldMaybe(name);
		if (!field) {
			throw new Problem('notFound', name);
		}
		const { dict } = field.acroField;
		const values = Array.isArray(value) ? value : [value];
		const firstValue = values[0] ?? '';
		if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
			let state = 'Off';
			for (const widget of field.acroField.getWidgets()) {
				const onValue = widget.getOnValue();
				const key = onValue?.decodeText() ?? 'Yes';
				const isOn = firstValue !== 'Off' && key === firstValue;
				if (isOn) {
					state = key;
				}
				widget.setAppearanceState(isOn && onValue ? onValue : pdfName('Off'));
			}
			dict.set(pdfName('V'), pdfName(state));
			continue;
		}
		if (!(field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList)) {
			continue;
		}
		const isText = field instanceof PDFTextField;
		const setValue = (texts: string[]) =>
			dict.set(
				pdfName('V'),
				texts.length === 1 ? PDFHexString.fromText(texts[0]) : context.obj(texts.map(text => PDFHexString.fromText(text)) as never),
			);
		dict.delete(pdfName('RV'));
		dict.delete(pdfName('I'));
		const isPlain = values.every(plainText) && (isText || field.getOptions().every(plainText));
		// its ground and border first, then letters the built-in font does not have over it
		try {
			setValue(isPlain ? values : ['']);
			field.updateAppearances(font);
			setValue(values);
			if (isPlain) {
				continue;
			}
		} catch {
			setValue(values);
			for (const widget of field.acroField.getWidgets()) {
				widget.dict.delete(pdfName('AP'));
			}
			form.acroForm.dict.set(pdfName('NeedAppearances'), context.obj(true));
			continue;
		}
		const script = new Script(pens);
		const image = look && !values.every(text => script.holds(text)) ? await doc.embedPng(look) : undefined;
		await image?.embed();
		for (const widget of field.acroField.getWidgets()) {
			const box = widget.getRectangle();
			const turn = positiveTurn(widget.getAppearanceCharacteristics()?.getRotation() ?? 0);
			const [width, height] = turn % 180 ? [box.height, box.width] : [box.width, box.height];
			const oldAppearance = widget.getAppearances()?.normal;
			const oldRef = oldAppearance instanceof PDFStream ? context.getRef(oldAppearance) : undefined;
			const defaultAppearance = widget.getDefaultAppearance() ?? field.acroField.getDefaultAppearance() ?? '';
			const isMultiline = isText && field.isMultiline();
			const automaticSize = isMultiline ? 11 : Math.min(12, height * 0.68);
			const size = +(/([\d.]+)\s+Tf/.exec(defaultAppearance)?.[1] ?? 0) || automaticSize;
			const color = /((?:[\d.]+\s+){1,4}(?:g|rg|k))(?:\s|$)/.exec(defaultAppearance)?.[1] ?? '0 g';
			const resources: Record<string, unknown> = oldRef ? { XObject: { Old: oldRef } } : {};
			let body = `${oldRef ? '/Old Do ' : ''}${turn ? `${turn === 90 ? `0 1 -1 0 ${twoDigits(box.width)} 0` : turn === 180 ? `-1 0 0 -1 ${twoDigits(box.width)} ${twoDigits(box.height)}` : `0 -1 1 0 0 ${twoDigits(box.height)}`} cm ` : ''}`;
			if (image) {
				resources.XObject = { ...(resources.XObject as object), Im0: image.ref };
				body += fullPicture(width, height);
			} else {
				const rows = isMultiline ? script.wrap(firstValue, size, width - 6) : values;
				const alignment = isText ? field.getAlignment() : 0;
				body += `q 1 1 ${twoDigits(width - 2)} ${twoDigits(height - 2)} re W n BT ${color} ${rows.map((row, index) => `1 0 0 1 ${twoDigits(alignment === 1 ? (width - script.width(row, size)) / 2 : alignment === 2 ? width - script.width(row, size) - 3 : 3)} ${twoDigits(isMultiline || (!isText && rows.length > 1) ? height - 3 - size * (0.9 + 1.2 * index) : (height - size) / 2 + size * 0.18)} Tm ${script.line(row, size)}`).join(' ')} ET Q`;
				resources.Font = script.fonts;
			}
			widget.setNormalAppearance(
				context.register(
					context.flateStream(body, {
						Type: 'XObject',
						Subtype: 'Form',
						BBox: [0, 0, box.width, box.height],
						Resources: resources,
					} as never),
				),
			);
		}
	}
}

/** A picture as a page of its own; a PDF stays what it is. */
export async function picturePage(bytes: Uint8Array): Promise<Uint8Array> {
	const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
	const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
	if (!isPng && !isJpg) {
		return bytes;
	}
	const doc = await PDFDocument.create({ updateMetadata: false });
	const image = isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
	const scale = Math.min(0.75, 595 / image.width, 842 / image.height);
	const page = doc.addPage([image.width * scale, image.height * scale]);
	page.drawImage(image, { x: 0, y: 0, width: image.width * scale, height: image.height * scale });
	return doc.save();
}

/** A new, empty PDF: one sheet of A4. */
export const blank = async (): Promise<Uint8Array> => {
	const doc = await PDFDocument.create({ updateMetadata: false });
	doc.addPage([595.28, 841.89]);
	return doc.save({ useObjectStreams: false });
};
