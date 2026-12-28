import { Problem } from '../core/problem';
import { refuse } from '../core/refuse';
import type { Rect } from './content';
import { Band, positiveTurn } from './model';
import { Action, colorOf, Input, pages, Planner, requirePicture } from './planner';

/** What the agent can do with whole pages and with the file: their order, what stands on every page, the password. */
export const PAGE_ACTIONS: Record<string, Action> = {
	move_pages: movePages,
	rotate_pages: rotatePages,
	delete_pages: deletePages,
	insert_pages: insertPages,
	crop_pages: cropPages,
	header_footer: setHeaderFooter,
	watermark: setWatermark,
	remove_bands: removeBands,
	protect,
	unprotect,
};

function movePages(planner: Planner, edit: Input): void {
	const leaves = planner.pages(edit.pages);
	const before = edit.before === undefined ? undefined : planner.pages(edit.before)[0];
	if (before && leaves.includes(before)) {
		refuse('before names one of the pages that move');
	}
	planner.perform({ t: 'move', ids: leaves.map(leaf => leaf.id), before: before?.id });
	planner.say(`${leaves.length} pages moved`);
}
function rotatePages(planner: Planner, edit: Input): void {
	const leaves = planner.pages(edit.pages);
	const by = Number(edit.by ?? 90);
	if (by % 90) {
		refuse('by is 90, 180 or 270');
	}
	planner.perform({ t: 'turn', ids: leaves.map(leaf => leaf.id), by: positiveTurn(by) });
	planner.say(`${leaves.length} pages rotated`);
}
function deletePages(planner: Planner, edit: Input): void {
	const leaves = planner.pages(edit.pages);
	if (leaves.length === planner.model.leaves.length) {
		throw new Problem('lastPage');
	}
	planner.perform({ t: 'remove', ids: leaves.map(leaf => leaf.id) });
	planner.say(`${leaves.length} pages deleted`);
}
async function insertPages(planner: Planner, edit: Input): Promise<void> {
	const bytes = (edit.bytes as Uint8Array | undefined) || refuse('file is missing');
	const count = await planner.source.count(bytes);
	const before = edit.before === undefined ? undefined : planner.pages(edit.before)[0];
	const highestId = planner.model.leaves.reduce((highest, leaf) => Math.max(highest, leaf.id), 0);
	planner.perform({ t: 'insert', bytes, count, before: before?.id });
	if (edit.pages !== undefined) {
		const inserted = planner.model.leaves.filter(leaf => leaf.id > highestId);
		const wanted = new Set(pages({ ...planner.model, leaves: inserted }, edit.pages).map(leaf => leaf.id));
		const unwanted = inserted.filter(leaf => !wanted.has(leaf.id));
		if (unwanted.length) {
			planner.perform({ t: 'remove', ids: unwanted.map(leaf => leaf.id) });
		}
	}
	planner.say('pages inserted');
}
async function cropPages(planner: Planner, edit: Input): Promise<void> {
	const leaves = planner.pages(edit.pages);
	const edgeOf = (key: string) => Math.max(0, Number(edit[key] ?? 0));
	for (const leaf of leaves) {
		const { view, turn } = await planner.viewOf(leaf);
		const [left, top, right, bottom] = [edgeOf('left'), edgeOf('top'), edgeOf('right'), edgeOf('bottom')];
		const off = (
			{
				0: [left, bottom, right, top],
				90: [top, left, bottom, right],
				180: [right, top, left, bottom],
				270: [bottom, right, top, left],
			} as Record<number, Rect>
		)[positiveTurn(turn)];
		const box: Rect = [view[0] + off[0], view[1] + off[1], view[2] - off[2], view[3] - off[3]];
		if (box[2] - box[0] < 10 || box[3] - box[1] < 10) {
			refuse(`nothing would be left of page ${planner.pageNumber(leaf)}`);
		}
		planner.perform({ t: 'trim', ids: [leaf.id], box, no: planner.source.id() });
	}
	planner.say(`${leaves.length} pages cropped`);
}

function setHeaderFooter(planner: Planner, edit: Input): void {
	const textsOf = (keys: string[]) => keys.map(key => (edit[key] === undefined ? undefined : String(edit[key])));
	const top = textsOf(['top_left', 'top_middle', 'top_right']);
	const bottom = textsOf(['bottom_left', 'bottom_middle', 'bottom_right']);
	const makeBand = (kind: Band['kind'], [left, middle, right]: (string | undefined)[]): Band => ({
		id: planner.source.id(),
		kind,
		left,
		middle,
		right,
		size: Number(edit.size ?? 9),
		color: colorOf(edit.color, '#1f1f1f'),
		first: Number(edit.first_number ?? 1),
		date: new Date().toISOString().slice(0, 10),
		...(edit.pages === undefined ? {} : { pages: String(edit.pages) }),
	});
	const bands = [...(top.some(Boolean) ? [makeBand('top', top)] : []), ...(bottom.some(Boolean) ? [makeBand('bottom', bottom)] : [])];
	if (!bands.length) {
		refuse(
			'give a text for top_left, top_middle, top_right, bottom_left, bottom_middle or bottom_right; {page}, {pages} and {date} stand for the numbers and the date',
		);
	}
	planner.perform({
		t: 'band',
		put: [...(planner.model.bands ?? []).filter(band => !bands.some(fresh => fresh.kind === band.kind)), ...bands],
	});
	planner.say('header and footer set');
}
function setWatermark(planner: Planner, edit: Input): void {
	const image = edit.bytes as Uint8Array | undefined;
	const text = String(edit.text ?? '');
	if (!image && !text) {
		refuse('give text or file');
	}
	if (image) {
		requirePicture(image);
	}
	planner.perform({
		t: 'band',
		put: [
			...(planner.model.bands ?? []).filter(band => band.kind !== 'water'),
			{
				id: planner.source.id(),
				kind: 'water',
				middle: text,
				image,
				size: Number(edit.size ?? 0),
				color: colorOf(edit.color, '#868e96'),
				angle: Number(edit.angle ?? (image ? 0 : 45)),
				clear: 1 - Math.min(Math.max(Number(edit.transparency ?? 75), 0), 95) / 100,
				behind: !!edit.behind,
				...(edit.pages === undefined ? {} : { pages: String(edit.pages) }),
			},
		],
	});
	planner.say('watermark set');
}
function removeBands(planner: Planner): void {
	planner.perform({ t: 'band', put: [], bare: true });
	planner.say('headers, footers and watermarks made here are removed');
}

function protect(planner: Planner, edit: Input): void {
	const open = String(edit.open_password ?? '');
	const owner = String(edit.owner_password ?? '');
	const allowed =
		edit.allow === undefined
			? undefined
			: String(edit.allow)
					.split(/[,\s]+/)
					.filter(Boolean);
	const names = { printing: 'print', changing: 'change', copying: 'copy', notes: 'note', filling: 'fill' } as const;
	if (!open && !owner) {
		refuse('give open_password, owner_password or both');
	}
	if (allowed && !owner) {
		refuse('limits need an owner_password');
	}
	for (const right of allowed ?? []) {
		if (!(right in names) && right !== 'nothing') {
			refuse(`${right} is not one of printing, changing, copying, notes, filling, nothing`);
		}
	}
	const rights = allowed ? Object.fromEntries(Object.entries(names).map(([name, right]) => [right, allowed.includes(name)])) : {};
	planner.perform({ t: 'seal', seal: planner.source.seal(open, owner, rights) });
	planner.say('password set; it counts from the next save on');
}
function unprotect(planner: Planner): void {
	planner.perform({ t: 'seal', seal: null });
	planner.say('password removed; it counts from the next save on');
}
