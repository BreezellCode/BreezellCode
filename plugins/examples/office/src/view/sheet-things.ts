import type { ChartFacts, Corner, Thing as Kept, ThingOp } from '../engine/things';
import type { Way } from '../charts/edit';
import { ask, call, el, reportProblem, Item, hasMainKey, menu, t } from './kit';
import type { Grid } from './sheet';
import type { Box } from './sheet-areas';
import { followMouse } from './drag';
import { ChartPanel } from './sheet-chart-panel';

export type Thing = Omit<Kept, 'xml' | 'data'> & { xml: boolean; data: boolean };
interface Drawing {
	key: string;
	version?: number;
	image?: HTMLImageElement;
	scaled?: HTMLCanvasElement;
}
const GRIPS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
interface Hit {
	thing: Thing;
	grip?: (typeof GRIPS)[number];
}
const GRIP_PLACES: Record<string, [number, number]> = {
	nw: [0, 0],
	n: [0.5, 0],
	ne: [1, 0],
	e: [1, 0.5],
	se: [1, 1],
	s: [0.5, 1],
	sw: [0, 1],
	w: [0, 0.5],
};
const FONT =
	'Calibri, Carlito, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Microsoft YaHei", "Noto Sans CJK TC", system-ui, sans-serif';
export const toBase64 = (bytes: Uint8Array): string => {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 32768) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
	}
	return btoa(binary);
};

/** Pictures and charts on the cells: drawn, chosen, moved and changed. */
export class Things {
	/** The one people work with. */ chosen?: number;
	private readonly pictures = new Map<string, ImageBitmap | null>();
	private readonly drawings = new Map<number, Drawing>();
	private dragged?: Box & { id: number };
	/** One that was copied, and the text that stands for it in the clipboard. */ copied?: { s: number; id: number; text: string };
	private sheetId = -1;
	constructor(private readonly grid: Grid) {}
	private get all(): readonly Thing[] {
		return this.grid.view.things;
	}
	private find(id = this.chosen): Thing | undefined {
		return this.all.find(thing => thing.id === id);
	}
	/** Where it lies on the sheet, unscrolled. */
	boxOf(thing: Thing): Box {
		if (this.dragged?.id === thing.id) {
			return this.dragged;
		}
		const { cols, rows } = this.grid;
		const x = cols.start(thing.from.c) + thing.from.x;
		const y = rows.start(thing.from.r) + thing.from.y;
		return {
			x,
			y,
			w: thing.to ? cols.start(thing.to.c) + thing.to.x - x : (thing.size?.w ?? 200),
			h: thing.to ? rows.start(thing.to.r) + thing.to.y - y : (thing.size?.h ?? 120),
		};
	}
	private cornerAt(x: number, y: number): Corner {
		const { cols, rows } = this.grid;
		x = Math.max(0, x);
		y = Math.max(0, y);
		const c = cols.find(x);
		const r = rows.find(y);
		return { r, c, x: Math.round(x - cols.start(c)), y: Math.round(y - rows.start(r)) };
	}
	/** Draws what lies in one pane, whose left top is at `paneX`, `paneY` of the unscrolled sheet. */
	draw(paneX: number, paneY: number, x2: number, y2: number): void {
		if (this.sheetId !== this.grid.id) {
			this.sheetId = this.grid.id;
			this.drawings.clear();
			this.pictures.clear();
			this.chosen = undefined;
		}
		const { ctx, palette } = this.grid.painter;
		const { zoom } = this.grid;
		for (const thing of this.all) {
			const box = this.boxOf(thing);
			const x = box.x - paneX;
			const y = box.y - paneY;
			const { w, h } = box;
			if (w < 2 || h < 2 || x > x2 || y > y2 || x + w < 0 || y + h < 0) {
				continue;
			}
			const image = thing.kind === 'picture' ? this.pictureOf(thing) : thing.xml ? this.chartOf(thing, w, h) : undefined;
			if (image) {
				ctx.drawImage(image, x, y, w, h);
			} else if (thing.kind === 'other' || (thing.kind === 'chart' && !thing.xml) || image === null) {
				ctx.fillStyle = palette.head;
				ctx.strokeStyle = palette.edge;
				ctx.lineWidth = 1;
				ctx.beginPath();
				ctx.roundRect(x, y, w, h, 4);
				ctx.fill();
				ctx.stroke();
				ctx.save();
				ctx.clip();
				ctx.textAlign = 'center';
				ctx.font = '600 13px system-ui';
				ctx.fillStyle = palette.fg;
				ctx.fillText(thing.title ?? '', x + w / 2, y + h / 2 - 2, w - 10);
				ctx.font = '11.500px system-ui';
				ctx.fillStyle = palette.headFg;
				ctx.fillText(t(thing.kind === 'chart' ? 'sheet.chartKept' : 'sheet.shapeKept'), x + w / 2, y + h / 2 + 15, w - 10);
				ctx.restore();
			}
			if (thing.id === this.chosen) {
				ctx.strokeStyle = palette.accent;
				ctx.lineWidth = 1.5 / zoom;
				ctx.strokeRect(x, y, w, h);
				if (!this.grid.isReadonly) {
					ctx.fillStyle = palette.bg;
					for (const grip of GRIPS) {
						const [shareX, shareY] = GRIP_PLACES[grip];
						ctx.beginPath();
						ctx.arc(x + w * shareX, y + h * shareY, (this.grid.fingers ? 7 : 4) / zoom, 0, 7);
						ctx.fill();
						ctx.stroke();
					}
				}
			}
		}
	}
	private pictureOf(thing: Thing): ImageBitmap | null | undefined {
		return this.picture(thing.part ?? `new ${thing.id}`, { id: thing.id });
	}
	/** A picture of the file, once it is there; null while it is not, or when it cannot be shown. */
	picture(key: string, which: { id: number } | { part: string }): ImageBitmap | null | undefined {
		const known = this.pictures.get(key);
		if (known === undefined) {
			this.pictures.set(key, null);
			void ask<{ bytes: Uint8Array; type?: string } | undefined>('picture', { s: this.grid.id, ...which })
				.then(async picture => {
					if (picture) {
						const blob = new Blob([picture.bytes as BlobPart], { type: picture.type ?? '' });
						this.pictures.set(
							key,
							picture.type === 'image/svg+xml'
								? await createImageBitmap(await loadImage(blob))
								: await createImageBitmap(blob),
						);
						this.grid.painter.draw();
					}
				})
				.catch(() => {
					/* a kind the browser cannot show stays a box */
				});
		}
		return known;
	}
	/** The chart's picture; asked for again when its cells, its size or the colours of the page changed. */
	private chartOf(thing: Thing, w: number, h: number): HTMLCanvasElement | undefined {
		const { grid } = this;
		let drawing = this.drawings.get(thing.id);
		if (!drawing) {
			this.drawings.set(thing.id, (drawing = { key: '' }));
		}
		const key = `${grid.version}|${Math.round(w)}|${Math.round(h)}|${grid.painter.palette.fg}`;
		if (drawing.key !== key && !this.dragged) {
			drawing.key = key;
			void ask<{ n: number; svg?: string }>('chart', {
				s: grid.id,
				id: thing.id,
				w: Math.round(w),
				h: Math.round(h),
				ink: grid.painter.palette.fg,
				paper: grid.painter.palette.bg,
				font: FONT,
				n: drawing.version,
			}).then(async answer => {
				if (this.drawings.get(thing.id) !== drawing || !answer.svg) {
					return;
				}
				drawing.version = answer.n;
				const image = await loadImage(new Blob([answer.svg], { type: 'image/svg+xml' }));
				drawing.image = image;
				drawing.scaled = undefined;
				grid.painter.draw();
			}, reportProblem);
		}
		if (!drawing.image) {
			return undefined;
		}
		const scale = devicePixelRatio * grid.zoom;
		const pixelWidth = Math.max(1, Math.round(w * scale));
		const pixelHeight = Math.max(1, Math.round(h * scale));
		const isMoving = this.dragged || grid.fingers?.isPinching;
		if (!drawing.scaled || (!isMoving && (drawing.scaled.width !== pixelWidth || drawing.scaled.height !== pixelHeight))) {
			drawing.scaled = el('canvas', { width: pixelWidth, height: pixelHeight });
			drawing.scaled.getContext('2d')!.drawImage(drawing.image, 0, 0, pixelWidth, pixelHeight);
		}
		return drawing.scaled;
	}

	// --- the mouse ---
	/** What is under a point of the unscrolled sheet. */
	thingAt(x: number, y: number): Hit | undefined {
		const chosen = this.find();
		if (chosen && !this.grid.isReadonly) {
			const box = this.boxOf(chosen);
			/* a finger needs more, but the middle of a small one stays for moving it */
			const reach = this.grid.fingers ? Math.min(22 / this.grid.zoom, Math.max(8, Math.min(box.w, box.h) / 4)) : 7 / this.grid.zoom;
			const grip = GRIPS.find(
				name =>
					Math.abs(box.x + box.w * GRIP_PLACES[name][0] - x) < reach &&
					Math.abs(box.y + box.h * GRIP_PLACES[name][1] - y) < reach,
			);
			if (grip) {
				return { thing: chosen, grip };
			}
		}
		for (let i = this.all.length - 1; i >= 0; i--) {
			const thing = this.all[i];
			const box = this.boxOf(thing);
			if (x >= box.x && y >= box.y && x <= box.x + box.w && y <= box.y + box.h) {
				return { thing: thing };
			}
		}
		return undefined;
	}
	cursorAt(x: number, y: number): string | undefined {
		const hit = this.thingAt(x, y);
		return hit && (hit.grip ? `${hit.grip}-resize` : this.grid.isReadonly ? 'default' : 'move');
	}
	choose(id: number | undefined): void {
		if (this.chosen === id) {
			return;
		}
		this.chosen = id;
		this.grid.painter.draw();
		const side = this.grid.side;
		if (side.kind === 'chart') {
			if (this.find()?.xml) {
				void this.openPanel();
			} else {
				side.close();
			}
		}
	}
	/** Takes a press of the mouse that is on one of them. */
	press(x: number, y: number, event: MouseEvent): boolean {
		const hit = this.thingAt(x, y);
		if (!hit) {
			this.choose(undefined);
			return false;
		}
		this.choose(hit.thing.id);
		if (this.grid.isReadonly || event.button) {
			return true;
		}
		const before = { ...this.boxOf(hit.thing) };
		const start = { x: event.clientX, y: event.clientY };
		const zoom = this.grid.zoom;
		const grip = hit.grip;
		let hasMoved = false;
		followMouse(
			move => {
				const movedX = (move.clientX - start.x) / zoom;
				const movedY = (move.clientY - start.y) / zoom;
				if (!hasMoved && Math.abs(movedX) + Math.abs(movedY) < 3) {
					return;
				}
				hasMoved = true;
				const box = grip
					? resized(before, grip, movedX, movedY, (hit.thing.kind === 'picture') !== move.shiftKey)
					: { ...before, x: Math.max(0, before.x + movedX), y: Math.max(0, before.y + movedY) };
				this.dragged = { ...box, id: hit.thing.id };
				this.grid.painter.draw();
			},
			() => {
				if (hasMoved && this.dragged) {
					void this.moveTo(hit.thing, this.dragged);
				}
			},
		);
		return true;
	}
	/** Puts it there; until the file says so too it is drawn where it was dropped. */
	private async moveTo(thing: Thing, box: Box): Promise<void> {
		this.dragged = { ...box, id: thing.id };
		await this.grid.run({
			t: 'thing',
			do: 'move',
			s: this.grid.id,
			id: thing.id,
			from: this.cornerAt(box.x, box.y),
			...(thing.to ? { to: this.cornerAt(box.x + box.w, box.y + box.h) } : { size: { w: Math.round(box.w), h: Math.round(box.h) } }),
		});
		this.dragged = undefined;
		this.grid.painter.draw();
	}
	doubleClick(x: number, y: number): boolean {
		const hit = this.thingAt(x, y);
		if (hit?.thing.xml) {
			this.choose(hit.thing.id);
			void this.openPanel();
		}
		return !!hit;
	}
	contextMenu(at: { x: number; y: number }): void {
		const thing = this.find();
		if (!thing) {
			return;
		}
		const isFixed = this.grid.isReadonly;
		const change = (action: 'front' | 'back' | 'remove') =>
			void this.grid.run({ t: 'thing', do: action, s: this.grid.id, id: thing.id });
		menu(
			[
				...(thing.xml
					? [
							{ text: t('sheet.editChart'), icon: 'chart', off: isFixed, act: () => void this.openPanel() } satisfies Item,
							'-' as const,
						]
					: []),
				{ text: t('ui.copy'), icon: 'copy', off: thing.kind === 'other', act: () => this.copy() },
				{ text: t('sheet.saveImage'), icon: 'picture', off: thing.kind === 'other', act: () => void this.saveImage(thing) },
				'-',
				{ text: t('sheet.toFront'), off: isFixed, act: () => change('front') },
				{ text: t('sheet.toBack'), off: isFixed, act: () => change('back') },
				'-',
				{ text: t('sheet.delete'), icon: 'trash', key: 'Del', off: isFixed, act: () => change('remove') },
			],
			at,
			() => this.grid.focus(),
		);
	}
	private async saveImage(thing: Thing): Promise<void> {
		try {
			const drawing = this.drawings.get(thing.id);
			const name = (thing.title || 'image').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
			if (thing.kind === 'picture') {
				const picture = await ask<{ bytes: Uint8Array; type?: string }>('picture', { s: this.grid.id, id: thing.id });
				await call('saveBytes', {
					name: `${name}.${/\/(\w+)/.exec(picture.type ?? '')?.[1].replace('jpeg', 'jpg') ?? 'png'}`,
					bytes: picture.bytes,
				});
				return;
			}
			if (!drawing?.image) {
				return;
			}
			const box = this.boxOf(thing);
			const canvas = el('canvas', { width: Math.round(box.w * 2), height: Math.round(box.h * 2) });
			const ctx = canvas.getContext('2d')!;
			ctx.fillStyle = this.grid.painter.palette.bg;
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(drawing.image, 0, 0, canvas.width, canvas.height);
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
			await call('saveBytes', { name: `${name}.png`, bytes: new Uint8Array(await blob!.arrayBuffer()) });
		} catch (error) {
			reportProblem(error);
		}
	}
	copy(): void {
		const thing = this.find();
		if (!thing || thing.kind === 'other') {
			return;
		}
		const text = `[${thing.title || t('sheet.chart')}]`;
		this.copied = { s: this.grid.id, id: thing.id, text };
		void navigator.clipboard.writeText(text).catch(() => void call('copy', text));
	}
	/** Pastes one that was copied here; false when the clipboard holds something else. */
	paste(text: string): boolean {
		const copied = this.copied;
		if (!copied || copied.text !== text) {
			return false;
		}
		const { r, c } = this.grid.active;
		const at = { r, c, x: 0, y: 0 };
		const thing = copied.s === this.grid.id ? this.find(copied.id) : undefined;
		const box = thing && this.boxOf(thing);
		const x = this.grid.cols.start(c);
		const y = this.grid.rows.start(r);
		void this.grid.run({
			t: 'thing',
			do: 'copy',
			from: copied.s,
			id: copied.id,
			s: this.grid.id,
			at,
			...(box ? { to: this.cornerAt(x + box.w, y + box.h) } : {}),
		});
		return true;
	}
	pressKey(event: KeyboardEvent): boolean {
		const thing = this.find();
		if (!thing) {
			return false;
		}
		const key = event.key;
		const withCtrl = hasMainKey(event);
		if (key === 'Escape') {
			this.choose(undefined);
			return true;
		}
		if (withCtrl && key.toLowerCase() === 'c') {
			this.copy();
			return true;
		}
		if (this.grid.isReadonly) {
			return false;
		}
		if (key === 'Delete' || key === 'Backspace' || (withCtrl && key.toLowerCase() === 'x')) {
			if (withCtrl) {
				this.copy();
			}
			void this.grid.run({ t: 'thing', do: 'remove', s: this.grid.id, id: thing.id });
			return true;
		}
		if (key === 'Enter' && thing.xml) {
			void this.openPanel();
			return true;
		}
		const direction = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[key];
		if (direction && !withCtrl) {
			const box = this.boxOf(thing);
			const step = event.shiftKey ? 10 : 1;
			void this.moveTo(thing, { ...box, x: Math.max(0, box.x + direction[0] * step), y: Math.max(0, box.y + direction[1] * step) });
			return true;
		}
		return false;
	}

	// --- new ones ---
	/** Puts a picture at the active cell, no larger than what is seen. */
	async insertPicture(name: string, bytes: Uint8Array, type = ''): Promise<void> {
		try {
			const extension = (/\.(\w+)$/.exec(name)?.[1] ?? type.split('/')[1] ?? 'png').toLowerCase().replace('svg+xml', 'svg');
			const blob = new Blob([bytes as BlobPart], { type: type || (extension === 'svg' ? 'image/svg+xml' : '') });
			let w: number;
			let h: number;
			let stored = bytes;
			let storedExtension = extension;
			if (extension === 'svg' || extension === 'webp') {
				const picture = await loadImage(blob);
				w = picture.naturalWidth || 300;
				h = picture.naturalHeight || 200;
				const canvas = el('canvas', { width: w * 2, height: h * 2 });
				canvas.getContext('2d')!.drawImage(picture, 0, 0, w * 2, h * 2);
				/* Excel of older years shows neither */ stored = new Uint8Array(
					await (await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png')))!.arrayBuffer(),
				);
				storedExtension = 'png';
			} else {
				const bitmap = await createImageBitmap(blob);
				w = bitmap.width;
				h = bitmap.height;
			}
			const { r, c } = this.grid.active;
			const scale = Math.min(1, (this.grid.width * 0.6) / w, (this.grid.height * 0.6) / h);
			const x = this.grid.cols.start(c);
			const y = this.grid.rows.start(r);
			await this.grid.run({
				t: 'thing',
				do: 'picture',
				s: this.grid.id,
				data: toBase64(stored),
				ext: storedExtension,
				name: name.replace(/\.\w+$/, '') || undefined,
				from: { r, c, x: 0, y: 0 },
				to: this.cornerAt(x + w * scale, y + h * scale),
			});
		} catch {
			reportProblem(t('problem.noPicture'));
		}
	}
	async pickPicture(): Promise<void> {
		try {
			const file = await call<{ name: string; bytes: Uint8Array } | undefined>('pickPicture');
			if (file) {
				await this.insertPicture(file.name, file.bytes);
			}
		} catch (error) {
			reportProblem(error);
		}
	}
	/** A chart of what is selected, or of the block the cell is in, beside it. */
	async addChart(way: Way): Promise<void> {
		const { grid } = this;
		const { area } = await grid.findBlock();
		const left = grid.cols.start(area.c2 + 1) + 20;
		const top = Math.max(grid.rows.start(area.r1), grid.scrollY + grid.rows.start(grid.view.freeze.r) + 10);
		const width = 480;
		const height = 288;
		const fits = left + width < grid.scrollX + grid.width - grid.headWidth - 12;
		const placedLeft = fits ? left : Math.max(grid.scrollX + 20, grid.scrollX + grid.width - grid.headWidth - width - 30);
		await grid.run({
			t: 'chart',
			s: grid.id,
			area: area,
			from: this.cornerAt(placedLeft, top),
			to: this.cornerAt(placedLeft + width, top + height),
			set: { way },
		} satisfies ThingOp);
	}
	/** After an edit: what was made last is chosen, what is gone is not. */
	afterChange(made: number | undefined): void {
		if (made !== undefined && this.find(made) && made !== this.chosen) {
			this.chosen = made;
			if (this.find()?.xml && !this.grid.isReadonly) {
				void this.openPanel();
			}
		} else if (this.chosen !== undefined && !this.find()) {
			this.choose(undefined);
			if (this.grid.side.kind === 'chart') {
				this.grid.side.close();
			}
		} else if (this.grid.side.kind === 'chart' && !this.grid.side.box.contains(document.activeElement)) {
			void this.openPanel();
		}
	}

	// --- the panel of a chart ---
	async openPanel(): Promise<void> {
		const thing = this.find();
		if (!thing?.xml) {
			return;
		}
		const sheetId = this.grid.id;
		let facts: ChartFacts;
		try {
			facts = await ask<ChartFacts>('chartFacts', { s: sheetId, id: thing.id });
		} catch {
			return;
		}
		if (this.chosen !== thing.id) {
			return;
		}
		new ChartPanel(this.grid, sheetId, thing.id, facts).open();
	}
}
/** The box as a grip was dragged; with its proportions kept when a corner of a picture is taken, or Shift is held on another thing. */
function resized(before: Box, grip: string, movedX: number, movedY: number, isProportional: boolean): Box {
	const box = { ...before };
	if (grip.includes('e')) {
		box.w = before.w + movedX;
	}
	if (grip.includes('s')) {
		box.h = before.h + movedY;
	}
	if (grip.includes('w')) {
		box.w = before.w - movedX;
	}
	if (grip[0] === 'n') {
		box.h = before.h - movedY;
	}
	if (grip.length === 2 && isProportional) {
		const scale = Math.max(box.w / before.w, box.h / before.h);
		box.w = before.w * scale;
		box.h = before.h * scale;
	}
	box.w = Math.max(16, box.w);
	box.h = Math.max(16, box.h);
	if (grip.includes('w')) {
		box.x = Math.max(0, before.x + before.w - box.w);
	}
	if (grip[0] === 'n') {
		box.y = Math.max(0, before.y + before.h - box.h);
	}
	return box;
}
const loadImage = async (blob: Blob): Promise<HTMLImageElement> => {
	const url = URL.createObjectURL(blob);
	const loaded = new Image();
	loaded.src = url;
	try {
		await loaded.decode();
	} finally {
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	return loaded;
};
