import { createHash, randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFFont, PDFName, PDFRef, PDFStream, StandardFonts } from '@cantoo/pdf-lib';
import { Problem } from '../core/problem';
import { Info, infoOf, wrapped } from '../pdf/change';
import { Faces } from '../pdf/content';
import { excerpt, spotsOf } from '../pdf/find';
import { Rights, rights, seal, unlock } from '../pdf/lock';
import { apply, Leaf, Mark, Model, PdfOp } from '../pdf/model';
import { plan } from '../pdf/plan';
import { pages } from '../pdf/planner';
import { Pens, Script } from '../pdf/pens';
import { FieldInfo, Reader } from '../pdf/text';
import { blank, build, encrypted, open, picturePage, pictureOf, signed, singlePage, Source } from '../pdf/write';
import { ownMark } from './pdf-own-mark';
import { Doc, Outcome, serve } from './serve';

/** What is new since the user last looked: marked in the page until they say so. */
interface Fresh {
	marks: string[];
	fields: string[];
	leaves: number[];
	by: string;
}
const NONE: Fresh = { marks: [], fields: [], leaves: [], by: 'ai' };
const DATA_FOLDER = path.join(__dirname, 'pdf');
/** A file as it was read, only to look at; it is let go when nothing was asked for a while. */
interface Base {
	doc: PDFDocument;
	faces: Faces;
	rest?: NodeJS.Timeout;
}

const canWrite = (letters: string): boolean => new Script(new Pens(PDFContext.create())).holds(letters);

class PdfDoc implements Doc {
	private readonly files: Source[];
	private model?: Model;
	private first?: Model;
	private readonly done: Model[] = [];
	private readonly undone: Model[] = [];
	private fresh: Fresh = NONE;
	private readonly readers = new Map<string, Reader>();
	private readonly bases = new Map<number, Promise<Base>>();
	private letters?: PDFFont;
	private made?: { key: string; bytes: Uint8Array };
	/** `password`: it has to be typed first. `other`: a protection that only its own program opens. */ private lock?: 'password' | 'other';
	private password?: string;
	/** Edits from before a restart, done once the file is open. */ private readonly waiting: { op: unknown; byAgent: boolean }[] = [];
	private readonly begun: Promise<void>;
	constructor(bytes: Uint8Array, password = '') {
		if (!Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(1024, bytes.length)).includes('%PDF-')) {
			throw new Problem('damaged');
		}
		this.files = [{ bytes }];
		this.begun = encrypted(bytes)
			? this.enter(password)
					.catch((error: unknown) => {
						if (!password) {
							throw error;
						}
						return this.enter('');
					})
					.catch((error: unknown) => {
						this.lock = error instanceof Problem && error.key === 'pdfPassword' ? 'password' : 'other';
					})
			: Promise.resolve();
	}
	private async enter(password: string): Promise<void> {
		const seal = await unlock(this.files[0].bytes, password);
		this.files[0].seal = seal;
		this.password = (seal && password) || undefined;
		this.lock = undefined;
		for (const { op, byAgent } of this.waiting.splice(0)) {
			await this.run(op, byAgent);
		}
	}
	private get rights(): Rights {
		return rights(this.files[0].seal);
	}
	/** The pages as they are; found out only when somebody edits or reads, for looking at the file the page does not need it. */
	private async state(): Promise<Model> {
		await this.begun;
		if (this.lock) {
			throw new Problem('locked');
		}
		if (!this.model) {
			const pageCount = (await this.base(0)).doc.getPageCount();
			this.model = this.first = {
				leaves: Array.from({ length: pageCount }, (_page, index) => ({ id: index, file: 0, page: index, turn: 0 })),
				marks: [],
				fields: {},
				gone: [],
				files: 1,
			};
		}
		return this.model;
	}
	private base(file: number): Promise<Base> {
		let base = this.bases.get(file);
		if (!base) {
			base = open(this.files[file], false).then(doc => ({ doc, faces: new Faces() }));
			base.catch(() => this.bases.delete(file));
			this.bases.set(file, base);
		}
		void base.then(
			read => {
				clearTimeout(read.rest);
				read.rest = setTimeout(() => this.bases.delete(file), 30_000);
				read.rest.unref?.();
			},
			() => {},
		);
		return base;
	}
	private reader(file: number): Reader {
		const key = String(file);
		let reader = this.readers.get(key);
		if (!reader) {
			reader = new Reader(this.files[file].bytes, DATA_FOLDER, file ? undefined : this.password);
			this.readers.set(key, reader);
		}
		return reader;
	}
	/** What tells one look of a page from another. */
	private look(model: Model, leaf: Leaf): string {
		return JSON.stringify([
			leaf.file,
			leaf.page,
			leaf.turn,
			leaf.rev,
			model.gone.filter(key => key.startsWith(`${leaf.file}:`)),
			model.bare,
			model.bands?.length
				? [
						model.leaves.length,
						model.leaves.findIndex(other => other.id === leaf.id),
						model.bands.map(band => ({ ...band, image: band.image?.length })),
					]
				: 0,
		]);
	}
	/** A changed page as a small file of its own. */
	private async page(model: Model, leaf: Leaf, whole: boolean | 'plain' = false): Promise<Uint8Array> {
		const key = `${leaf.id} ${this.look(model, leaf)}`;
		if (!whole && this.made?.key === key) {
			return this.made.bytes;
		}
		const { bytes } = await singlePage((await this.base(leaf.file)).doc, leaf, model, whole);
		if (!whole) {
			this.made = { key, bytes };
		}
		return bytes;
	}
	/** The text of a page as it is now. */
	private async words(model: Model, leaf: Leaf): Promise<{ r: Reader; page: number }> {
		if (!leaf.rev && !model.bands?.length && !model.bare) {
			return { r: this.reader(leaf.file), page: leaf.page };
		}
		const name = `leaf ${leaf.id} `;
		const key = name + this.look(model, leaf);
		let reader = this.readers.get(key);
		if (!reader) {
			for (const [oldKey, oldReader] of this.readers) {
				if (oldKey.startsWith(name)) {
					oldReader.close();
					this.readers.delete(oldKey);
				}
			}
			reader = new Reader(await this.page(model, leaf), DATA_FOLDER);
			this.readers.set(key, reader);
		}
		return { r: reader, page: 0 };
	}
	private async info(leaf: Leaf): Promise<Info> {
		const base = await this.base(leaf.file);
		return infoOf(base.doc.getPages()[leaf.page].node, base.faces, leaf.edits);
	}
	private plain(model: Model | undefined): unknown {
		return (
			model && {
				...model,
				seal: undefined,
				leaves: model.leaves.map(({ edits, ...leaf }) => (edits ? { ...leaf, edits: { ...edits, pics: undefined } } : leaf)),
				bands: model.bands?.map(band => ({ ...band, image: undefined, picture: !!band.image })),
				marks: model.marks.map(({ look: _look, ...mark }) => mark),
				fields: Object.fromEntries(Object.entries(model.fields).map(([name, field]) => [name, field.value])),
			}
		);
	}
	async overview(): Promise<unknown> {
		await this.begun;
		const seal = this.model?.seal;
		return {
			sizes: this.files.map(file => file.bytes.length),
			model: this.plain(this.model),
			fresh: this.fresh,
			lock: this.lock,
			password: this.password,
			rights: this.rights,
			sealed: seal === undefined ? !!this.files[0].seal : !!seal,
		};
	}

	private async ready(op: PdfOp): Promise<PdfOp> {
		if (op.t === 'many') {
			const ops: PdfOp[] = [];
			for (const part of op.ops) {
				ops.push(await this.ready(part));
			}
			return { t: 'many', ops };
		}
		return op.t === 'insert' ? { ...op, count: await this.count(op.bytes) } : op;
	}
	private async count(bytes: Uint8Array): Promise<number> {
		return (await open({ bytes: await picturePage(bytes) }, false)).getPageCount();
	}
	/** Whether the file's owner lets this be done. */
	private allowed(op: PdfOp): void {
		const rights = this.rights;
		if (rights.owner) {
			return;
		}
		const isAllowed = (part: PdfOp): boolean => {
			switch (part.t) {
				case 'many':
					return part.ops.every(isAllowed);
				case 'mark':
				case 'gone':
					return rights.note;
				case 'field':
					return rights.fill;
				case 'move':
				case 'turn':
				case 'remove':
				case 'insert':
					return rights.arrange;
				case 'seal':
					return false;
				default:
					return rights.change;
			}
		};
		if (!isAllowed(op)) {
			throw new Problem('notAllowed');
		}
	}
	async run(given: unknown, byAgent: boolean, isAgain = false): Promise<Outcome> {
		await this.begun;
		if (this.lock && isAgain) {
			this.waiting.push({ op: given, byAgent });
			return {};
		}
		const before = await this.state();
		const op = await this.ready(given as PdfOp);
		this.allowed(op);
		this.files.length = before.files;
		for (const file of this.bases.keys()) {
			if (file >= before.files) {
				this.bases.delete(file);
			}
		}
		const next = apply(before, op);
		const addFiles = async (part: PdfOp): Promise<void> => {
			if (part.t === 'insert') {
				this.readers.delete(String(this.files.length));
				this.files.push({ bytes: await picturePage(part.bytes) });
			} else if (part.t === 'many') {
				for (const inner of part.ops) {
					await addFiles(inner);
				}
			}
		};
		await addFiles(op);
		if (next === before) {
			throw new Problem('badEdit');
		}
		const typedPages = new Set<number>();
		const collect = (part: PdfOp): void => {
			if (part.t === 'many') {
				part.ops.forEach(collect);
			} else if (part.t === 'printed' && part.put?.text) {
				typedPages.add(part.page);
			}
		};
		collect(op);
		for (const id of typedPages) {
			const leaf = next.leaves.find(other => other.id === id);
			if (!leaf) {
				continue;
			}
			const { bytes, missing } = await singlePage((await this.base(leaf.file)).doc, leaf, next, false);
			if (missing) {
				throw new Problem('noFont', missing.slice(0, 20));
			}
			this.made = { key: `${id} ${this.look(next, leaf)}`, bytes };
		}
		this.done.push(before);
		this.undone.length = 0;
		this.model = next;
		if (byAgent) {
			this.fresh = { ...diff(before, next, op), by: 'ai' };
		}
		return { at: spot(before, next, op), said: (given as { said?: string }).said };
	}
	undo(): Outcome {
		const model = this.done.pop();
		if (!model) {
			return { none: true };
		}
		const before = this.model!;
		this.undone.push(before);
		this.model = model;
		this.fresh = NONE;
		return { at: spot(before, model) };
	}
	redo(): Outcome {
		const model = this.undone.pop();
		if (!model) {
			return { none: true };
		}
		const before = this.model!;
		this.done.push(before);
		this.model = model;
		return { at: spot(before, model) };
	}

	async save(): Promise<Uint8Array> {
		await this.begun;
		return !this.model || this.model === this.first ? new Uint8Array(this.files[0].bytes) : this.write(this.model);
	}
	/** The file, read again before it is given out. */
	private async write(model: Model): Promise<Uint8Array> {
		const bytes = await build(this.files, model);
		const pageCount = await open(
			{ bytes, seal: model.seal === undefined ? this.files[0].seal : (model.seal ?? undefined) },
			false,
		).then(
			doc => doc.getPageCount(),
			() => -1,
		);
		if (pageCount !== model.leaves.length) {
			throw new Problem('cannotKeep', 'PDF');
		}
		return bytes;
	}

	async ask(question: string, args: unknown): Promise<unknown> {
		const query = args as {
			file: number;
			from: number;
			to: number;
			count: number;
			ids: number[];
			id: number;
			key: string;
			text: string;
			max: number;
			all?: boolean | 'plain';
			pic: string;
			password: string;
			open: string;
			owner: string;
			may: Partial<Rights>;
			bytes: Uint8Array;
		};
		switch (question) {
			case 'bytes':
				return new Uint8Array(this.files[query.file].bytes.subarray(query.from, query.to));
			case 'unlock':
				return this.unlocked(query.password);
			case 'seal': {
				await this.state();
				if (!this.rights.owner) {
					throw new Problem('notAllowed');
				}
				return { t: 'seal', seal: query.open || query.owner ? seal(query.open, query.owner, query.may) : null } satisfies PdfOp;
			}
			case 'ready':
				return this.writable(query.count);
			case 'page': {
				const state = await this.state();
				return new Uint8Array(await this.page(state, leafOf(state, query.id), query.all));
			}
			case 'parts':
				return this.info(leafOf(await this.state(), query.id));
			case 'picture': {
				const leaf = leafOf(await this.state(), query.id);
				const drawn = leaf.edits?.pics?.[query.pic]?.image;
				if (drawn) {
					return { image: drawn };
				}
				const { doc, faces } = await this.base(leaf.file);
				return pictureOf(doc, leaf.page, query.pic, faces);
			}
			case 'look': {
				const look = (await this.state()).marks.find(mark => mark.id === query.key)?.look;
				return look && new Uint8Array(look);
			}
			case 'extract':
				return this.extract(query.ids ?? pages(await this.state(), (args as { pages: string }).pages).map(leaf => leaf.id));
			// whether some font can write these letters
			case 'holds':
				return canWrite(query.text);
			case 'plain':
				return withoutLock(query.bytes, query.password);
			case 'own':
				return this.own(query.file, query.key);
			case 'clearMarks':
				this.fresh = NONE;
				return undefined;
			case 'plan':
				return this.planned(args as Record<string, unknown>);
			case 'excerpt':
				return query.text.slice(0, query.max);
			default:
				throw new Error(`unknown question ${question}`);
		}
	}
	/** By the password that opens the file, or the one that lifts its limits. */
	private async unlocked(password: string): Promise<Rights> {
		await this.begun;
		const oldSeal = this.files[0].seal;
		if (oldSeal) {
			const seal = await unlock(this.files[0].bytes, password);
			if (!seal?.owner) {
				throw new Problem('pdfPassword');
			}
			this.files[0].seal = seal;
			this.password = password;
		} else {
			await this.enter(password);
		}
		return this.rights;
	}
	/** Asked before the first edit: a file that this library reads otherwise than the one that shows it is not written. */
	private async writable(shownCount: number): Promise<unknown> {
		const pageCount = (await this.state()).leaves.length;
		if (shownCount !== this.first!.leaves.length) {
			throw new Problem('oddPdf', `${shownCount}/${pageCount}`);
		}
		const { doc } = await this.base(0);
		const form = doc.catalog.lookup(PDFName.of('AcroForm'));
		return {
			banded: doc.getPages().some(page => wrapped(page.node)),
			signed: signed(this.files[0].bytes),
			xfa: form instanceof PDFDict && form.has(PDFName.of('XFA')),
		};
	}
	private async extract(ids: number[]): Promise<Uint8Array> {
		const state = await this.state();
		const { rights } = this;
		if (!rights.owner && !(rights.copy && rights.arrange)) {
			throw new Problem('notAllowed');
		}
		return this.write({
			...state,
			leaves: state.leaves.filter(leaf => ids.includes(leaf.id)),
			marks: state.marks.filter(mark => ids.includes(mark.page)),
		});
	}
	private async planned(args: Record<string, unknown>): Promise<unknown> {
		const state = await this.state();
		const planned = await plan(state, args, {
			text: async leaf => {
				const { r: reader, page } = await this.words(this.model!, leaf);
				const pageText = await reader.page(page);
				// a changed page is turned already
				return reader === this.readers.get(String(leaf.file)) ? pageText : { ...pageText, turn: pageText.turn - leaf.turn };
			},
			info: leaf => this.info(leaf),
			can: letters => canWrite(letters),
			fields: () => this.fields(),
			font: () => this.font(),
			count: bytes => this.count(bytes),
			id: newId,
			seal: (openPassword, ownerPassword, may) => seal(openPassword, ownerPassword, may),
		});
		return { ...planned.op, said: planned.said };
	}
	private async font(): Promise<PDFFont> {
		return (this.letters ??= await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica));
	}
	private async fields(): Promise<FieldInfo[]> {
		const model = await this.state();
		const allFields = await this.reader(0).fields();
		return allFields.map(field => (model.fields[field.name] ? { ...field, value: model.fields[field.name].value } : field));
	}
	private async own(file: number, key: string): Promise<Omit<Mark, 'id' | 'page'> | undefined> {
		return ownMark((await this.base(file)).doc, key);
	}

	async read(args: unknown): Promise<string> {
		const query = args as { from?: number; to?: number; find?: string; max?: number };
		const model = await this.state();
		const max = Math.min(Math.max(query.max ?? 30000, 500), 200000);
		if (query.find) {
			return this.found(model, query.find);
		}
		if (query.from !== undefined || query.to !== undefined) {
			return this.textOf(model, query.from ?? 1, query.to ?? model.leaves.length, max);
		}
		return this.summary(model, Math.min(max, 8000));
	}
	private async textOf(model: Model, from: number, to: number, room: number): Promise<string> {
		let left = room;
		const parts: string[] = [];
		for (let pageNumber = Math.max(1, from); pageNumber <= Math.min(model.leaves.length, to); pageNumber++) {
			const leaf = model.leaves[pageNumber - 1];
			const { r: reader, page } = await this.words(model, leaf);
			const plainText = await reader.plain(page);
			const block = `--- page ${pageNumber} ---\n${plainText || '(no text on this page; it may be a scanned picture)'}`;
			if (left < block.length && parts.length) {
				parts.push(`(stopped before page ${pageNumber}; ask for the rest with from)`);
				break;
			}
			parts.push(block.slice(0, left));
			left -= block.length;
		}
		return parts.join('\n');
	}
	private async found(model: Model, words: string): Promise<string> {
		const hits: string[] = [];
		let hitCount = 0;
		for (let leafIndex = 0; leafIndex < model.leaves.length; leafIndex++) {
			const leaf = model.leaves[leafIndex];
			const { r: reader, page } = await this.words(model, leaf);
			const { index } = await reader.page(page);
			for (const spot of spotsOf(index, words)) {
				hitCount++;
				if (hits.length < 200) {
					hits.push(`page ${leafIndex + 1}\t${excerpt(index, spot)}`);
				}
			}
		}
		return `${hitCount} places contain "${words}":\n${hits.join('\n')}`;
	}
	/** What the file is and holds, and the beginning of its text. */
	private async summary(model: Model, textRoom: number): Promise<string> {
		const pageCount = model.leaves.length;
		const { title, outline } = await this.reader(0).info();
		const fields = await this.fields();
		const notes: string[] = model.marks.map(
			mark => `${mark.id}\tpage ${model.leaves.findIndex(leaf => leaf.id === mark.page) + 1}\t${mark.kind}\t${mark.text ?? ''}`,
		);
		for (let file = 0; file < model.files; file++) {
			for (const note of await this.reader(file).notes()) {
				const index = model.leaves.findIndex(leaf => leaf.file === file && leaf.page === note.page);
				if (index >= 0 && !model.gone.includes(`${file}:${note.key}`)) {
					notes.push(`${file}:${note.key}\tpage ${index + 1}\t${note.kind}\t${note.by ? `${note.by}: ` : ''}${note.text}`);
				}
			}
		}
		return [
			`PDF: ${pageCount} pages.${title ? ` Title: ${title}.` : ''}${
				this.files[0].seal
					? ` It is protected${
							this.rights.owner
								? ''
								: `; its owner allows: ${
										Object.entries(this.rights)
											.filter(([, isAllowed]) => isAllowed)
											.map(
												([name]) =>
													({
														print: 'printing',
														change: 'changing',
														copy: 'copying',
														note: 'notes',
														fill: 'filling in',
														arrange: 'moving pages',
														owner: '',
													})[name],
											)
											.join(', ') || 'only reading'
									}`
						}.`
					: ''
			}${signed(this.files[0].bytes) ? ' It is signed; a change is added behind the signed version and shows as such.' : ''}`,
			outline.length
				? `Contents:\n${outline
						.map(([title, page]) => {
							const index = model.leaves.findIndex(leaf => leaf.file === 0 && leaf.page === page);
							return index < 0 ? title : `${title} (page ${index + 1})`;
						})
						.join('\n')}`
				: '',
			fields.length
				? `Form fields (name, kind, page, value, choices):\n${fields.map(field => [field.name, field.type + (field.readonly ? ', read-only' : ''), `page ${model.leaves.findIndex(leaf => leaf.file === 0 && leaf.page === field.page) + 1}`, JSON.stringify(field.value ?? ''), field.options?.join(' | ')].filter(cell => cell !== undefined).join('\t')).join('\n')}`
				: '',
			notes.length ? `Notes and markings (id, page, kind, text):\n${notes.slice(0, 300).join('\n')}` : '',
			await this.textOf(model, 1, pageCount, textRoom),
		]
			.filter(Boolean)
			.join('\n\n');
	}
	async since(old: Doc): Promise<void> {
		const before = old as PdfDoc;
		await this.begun;
		if (this.lock === 'password' && before.password) {
			await this.enter(before.password).catch(() => {});
		}
		try {
			const digestsBefore = new Set(await pageDigests(before.files[0]));
			const digestsNow = await pageDigests(this.files[0]);
			const leaves = digestsBefore.size
				? digestsNow.map((digest, index) => (digestsBefore.has(digest) ? -1 : index)).filter(index => index >= 0)
				: [];
			this.fresh = { ...NONE, leaves, by: 'disk' };
		} catch {
			/* only the marks are missing */
		}
		before.close();
	}
	close(): void {
		this.readers.forEach(reader => reader?.close());
	}
}
/** One digest for each page, to find the pages that another program has changed. */
async function pageDigests(file: Source): Promise<string[]> {
	if (file.bytes.length > 40e6 || (encrypted(file.bytes) && !file.seal)) {
		return [];
	}
	const doc = await open(file, false);
	return doc.getPages().map(page => {
		const hash = createHash('sha1');
		const feed = (value: unknown, depth: number): void => {
			const object = value instanceof PDFRef ? doc.context.lookup(value) : value;
			if (object instanceof PDFStream) {
				hash.update(object.getContents());
			} else if (object instanceof PDFArray && depth < 3) {
				object.asArray().forEach(item => feed(item, depth + 1));
			} else if (object instanceof PDFDict && depth < 3) {
				hash.update(['Contents', 'V', 'AS', 'Rect', 'C'].map(name => String(object.get(PDFName.of(name)) ?? '')).join());
				feed(object.get(PDFName.of('AP')), depth + 1);
				feed(object.get(PDFName.of('N')), depth + 1);
			}
		};
		feed(page.node.get(PDFName.of('Contents')), 0);
		feed(page.node.get(PDFName.of('Annots')), 0);
		hash.update(String(page.getRotation().angle));
		return hash.digest('hex');
	});
}
/** A protected file whose pages come into this one. */
async function withoutLock(bytes: Uint8Array, password: string | undefined): Promise<Uint8Array> {
	if (!encrypted(bytes)) {
		return bytes;
	}
	const fileSeal = await unlock(bytes, password ?? '');
	if (!fileSeal) {
		return bytes;
	}
	const fileRights = rights(fileSeal);
	if (!fileRights.owner && !(fileRights.copy && fileRights.arrange)) {
		throw new Problem('notAllowed');
	}
	return (await open({ bytes, seal: fileSeal }, false)).save({
		rewrite: true,
		updateFieldAppearances: false,
		addDefaultPage: false,
	});
}
function leafOf(model: Model, id: number): Leaf {
	const leaf = model.leaves.find(other => other.id === id);
	if (!leaf) {
		throw new Problem('notFound', 'page');
	}
	return leaf;
}
const newId = (): string => randomBytes(6).toString('hex');
function diff(before: Model, after: Model, op?: PdfOp): Omit<Fresh, 'by'> {
	const marksBefore = new Set(before.marks);
	const turnsBefore = new Map(before.leaves.map(leaf => [leaf.id, leaf.turn]));
	const movedIds = new Set<number>();
	const collect = (part: PdfOp): void => {
		if (part.t === 'many') {
			part.ops.forEach(collect);
		} else if (part.t === 'move') {
			part.ids.forEach(id => movedIds.add(id));
		}
	};
	if (op) {
		collect(op);
	}
	return {
		marks: after.marks.filter(mark => !marksBefore.has(mark)).map(mark => mark.id),
		fields: Object.keys(after.fields).filter(name => before.fields[name] !== after.fields[name]),
		leaves: after.leaves.filter(leaf => turnsBefore.get(leaf.id) !== leaf.turn || movedIds.has(leaf.id)).map(leaf => leaf.id),
	};
}
/** Where to look after going from one state to the other. */
function spot(before: Model, after: Model, op?: PdfOp): unknown {
	const added = diff(before, after, op);
	const removed = diff(after, before);
	const mark = after.marks.find(other => added.marks.includes(other.id)) ?? before.marks.find(other => removed.marks.includes(other.id));
	return {
		page: mark?.page ?? (added.fields.length || removed.fields.length ? undefined : (added.leaves[0] ?? removed.leaves[0])),
		field: added.fields[0] ?? removed.fields[0],
	};
}
serve((bytes, _name, password) => new PdfDoc(bytes, password), blank);
