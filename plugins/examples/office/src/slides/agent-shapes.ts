import {
	bad,
	fillOf,
	Input,
	isGiven,
	LINE_SHAPES,
	lineOf,
	numberIn,
	oneOf,
	pictureIn,
	pixelsIn,
	POINTS_PER_PIXEL,
	shapeKindOf,
} from './agent-fields';
import { Action, Hand, nameOf, OnSlide } from './agent';
import { boundsOf, Box } from './box';
import type { Item } from './deck';
import type { LineSet } from './parts';

/** The place an edit gives; what it leaves out follows from a usual size and the middle of the slide. */
export function placeIn({ deck }: Hand, edit: Input, width: number, height: number): { x: number; y: number; w: number; h: number } {
	const ownWidth = pixelsIn(edit, 'width', isGiven(edit.height) ? (pixelsIn(edit, 'height', height) * width) / height : width);
	const ownHeight = pixelsIn(edit, 'height', (ownWidth * height) / width);
	return {
		x: pixelsIn(edit, 'left', (deck.w - ownWidth) / 2),
		y: pixelsIn(edit, 'top', (deck.h - ownHeight) / 2),
		w: ownWidth,
		h: ownHeight,
	};
}

// --- new shapes ---

function addShape(hand: Hand, edit: Input): string {
	const target = hand.slideAt(edit.slide);
	const kind = shapeKindOf(edit.kind);
	const line = lineOf(edit.kind === 'arrow' && !isGiven(edit.arrow_end) ? { ...edit, arrow_end: true } : edit);
	if (LINE_SHAPES.test(kind)) {
		return addLine(hand, edit, target, kind, line);
	}
	hand.put({
		t: 'shape',
		s: target.slide.id,
		kind,
		...placeIn(hand, edit, 160, 120),
		...(isGiven(edit.text) ? { text: String(edit.text) } : {}),
		...(isGiven(edit.fill) ? { fill: fillOf(edit.fill) } : {}),
		...(line !== undefined ? { line } : {}),
	});
	return hand.added(edit, target, 'shape');
}
/** A line runs from a shape to another one, or over the place that is given. */
function addLine(hand: Hand, edit: Input, target: OnSlide, kind: string, line: LineSet | null | undefined): string {
	const shapeIn = (key: string) => (isGiven(edit[key]) ? hand.target({ slide: target.no, shape: edit[key] }).item : undefined);
	const from = shapeIn('from');
	const to = shapeIn('to');
	if (!from !== !to) {
		bad('a connector needs from and to');
	}
	if (from && to) {
		hand.put({ t: 'shape', s: target.slide.id, kind, ...connection(from, to), ...(line !== undefined ? { line } : {}) });
		return hand.added(edit, target, 'connector');
	}
	const box = placeIn(hand, edit, 200, 1);
	const rise = isGiven(edit.height) ? pixelsIn(edit, 'height', 0) : 0;
	hand.put({
		t: 'shape',
		s: target.slide.id,
		kind,
		...box,
		h: Math.abs(rise),
		...(rise < 0 ? { fy: true, y: box.y + rise } : {}),
		...(line !== undefined ? { line } : {}),
	});
	return hand.added(edit, target, 'line');
}
/** Where a connector between two shapes lies: on the sides of them that face each other. */
function connection(from: Item, to: Item) {
	const fromBox = boundsOf([from]);
	const toBox = boundsOf([to]);
	const dx = toBox.x + toBox.w / 2 - fromBox.x - fromBox.w / 2;
	const dy = toBox.y + toBox.h / 2 - fromBox.y - fromBox.h / 2;
	const isSideways = Math.abs(dx) * (fromBox.h + toBox.h) >= Math.abs(dy) * (fromBox.w + toBox.w);
	const siteOf = (box: Box, isEnd: boolean): [x: number, y: number, site: number] => {
		const isFarSide = (isSideways ? dx : dy) > 0 !== isEnd;
		return isSideways
			? [box.x + (isFarSide ? box.w : 0), box.y + box.h / 2, isFarSide ? 3 : 1]
			: [box.x + box.w / 2, box.y + (isFarSide ? box.h : 0), isFarSide ? 2 : 0];
	};
	const [x1, y1, fromSite] = siteOf(fromBox, false);
	const [x2, y2, toSite] = siteOf(toBox, true);
	const holdOn = (item: Item, site: number) => ({ i: item.i, n: item.g === 'ellipse' ? site * 2 : site });
	return {
		x: Math.min(x1, x2),
		y: Math.min(y1, y2),
		w: Math.abs(x2 - x1),
		h: Math.abs(y2 - y1),
		fx: x2 < x1,
		fy: y2 < y1,
		from: holdOn(from, fromSite),
		to: holdOn(to, toSite),
	};
}
function addPicture(hand: Hand, edit: Input): string {
	const target = hand.slideAt(edit.slide);
	const picture = pictureIn(edit);
	const scale = Math.min(1, (hand.deck.w * 0.7) / picture.w, (hand.deck.h * 0.7) / picture.h);
	hand.put({
		t: 'picture',
		s: target.slide.id,
		bytes: picture.bytes,
		kind: picture.kind,
		...placeIn(hand, edit, picture.w * scale, picture.h * scale),
		...(isGiven(edit.alt) ? { alt: String(edit.alt) } : {}),
	});
	return hand.added(edit, target, 'picture');
}

// --- one shape ---

function replacePicture(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	const picture = pictureIn(edit);
	if (item.k !== 'picture') {
		bad(`${nameOf(item)} is no picture`);
	}
	hand.put({ t: 'swap', s: slide.id, id: item.id, bytes: picture.bytes, kind: picture.kind });
	return `slide ${no}: picture ${nameOf(item)} replaced`;
}
function describe(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	hand.put({
		t: 'alt',
		s: slide.id,
		id: item.id,
		text: isGiven(edit.alt) ? String(edit.alt) : (item.alt ?? ''),
		...(isGiven(edit.name) ? { name: String(edit.name) } : {}),
	});
	return `slide ${no}: ${nameOf(item)} described`;
}
function link(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	const to = isGiven(edit.to_slide) ? `#${hand.slideAt(edit.to_slide).slide.id}` : isGiven(edit.url) ? String(edit.url) : undefined;
	if (to === undefined) {
		bad('url or to_slide is missing');
	}
	hand.put({ t: 'link', s: slide.id, id: item.id, to: to || null });
	return `slide ${no}: link of ${nameOf(item)} set`;
}
function place(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	const pixelsOr = (key: string, otherwise: number) =>
		!isGiven(edit[key])
			? otherwise
			: Number.isFinite(Number(edit[key]))
				? Number(edit[key]) / POINTS_PER_PIXEL
				: bad(`${key} is a number of points`);
	if (item.id.includes('.')) {
		bad('a shape inside a group is placed with its group');
	}
	hand.put({
		t: 'place',
		s: slide.id,
		id: item.id,
		x: pixelsOr('left', item.x),
		y: pixelsOr('top', item.y),
		w: pixelsOr('width', item.w),
		h: pixelsOr('height', item.h),
		...(isGiven(edit.rotation) ? { r: (((Number(edit.rotation) || 0) % 360) + 360) % 360 } : {}),
		...(edit.flip === 'horizontal' ? { fx: !item.fx } : edit.flip === 'vertical' ? { fy: !item.fy } : {}),
	});
	return `slide ${no}: ${nameOf(item)} placed`;
}
function ungroup(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	hand.put({ t: 'ungroup', s: slide.id, id: item.id });
	return `slide ${no}: ${nameOf(item)} ungrouped`;
}
function deleteShape(hand: Hand, edit: Input): string {
	const { slide, no, item } = hand.target(edit);
	hand.put({ t: 'drop', s: slide.id, ids: [item.id] });
	return `slide ${no}: ${nameOf(item)} deleted`;
}

// --- several shapes ---

function style(hand: Hand, edit: Input): string {
	const { slide, no, items } = hand.targets(edit);
	const line = lineOf(edit);
	hand.put({
		t: 'look',
		s: slide.id,
		ids: items.map(item => item.id),
		...(isGiven(edit.fill) ? { fill: fillOf(edit.fill) } : {}),
		...(isGiven(edit.transparency) ? { clear: numberIn(edit, 'transparency') } : {}),
		...(line !== undefined ? { line } : {}),
		...(typeof edit.shadow === 'boolean' ? { shadow: edit.shadow } : {}),
		...(isGiven(edit.kind) ? { geo: shapeKindOf(edit.kind) } : {}),
	});
	return `slide ${no}: look of ${items.map(nameOf).join(', ')} changed`;
}
function group(hand: Hand, edit: Input): string {
	const { slide, no, items } = hand.targets(edit);
	hand.put({ t: 'group', s: slide.id, ids: items.map(item => item.id) });
	return hand.added(edit, { slide, no }, 'group');
}
function order(hand: Hand, edit: Input): string {
	const { slide, no, items } = hand.targets(edit);
	const to = ({ front: 'front', back: 'back', forward: 'up', backward: 'down' } as const)[
		oneOf(edit.where, ['front', 'back', 'forward', 'backward'], 'where')
	];
	hand.put({ t: 'layer', s: slide.id, ids: items.map(item => item.id), to });
	return `slide ${no}: order of ${items.map(nameOf).join(', ')} changed`;
}
function align(hand: Hand, edit: Input): string {
	const { deck } = hand;
	const { slide, no, items } = hand.targets(edit);
	const where = oneOf(
		edit.where,
		['left', 'center', 'right', 'top', 'middle', 'bottom', 'distribute_horizontally', 'distribute_vertically'],
		'where',
	);
	const boxed = items.map(item => ({ item, box: boundsOf([item]) }));
	const frame = items.length > 1 ? boundsOf(items) : { x: 0, y: 0, w: deck.w, h: deck.h };
	const shifts = where.startsWith('distribute')
		? distributed(boxed, frame, where === 'distribute_horizontally' ? 'x' : 'y')
		: new Map(boxed.map(({ item, box }) => [item, alignedTo(where, box, frame)]));
	for (const [item, [dx, dy]] of shifts) {
		if (Math.abs(dx) + Math.abs(dy) > 0.01) {
			hand.put({ t: 'place', s: slide.id, id: item.id, x: item.x + dx, y: item.y + dy, w: item.w, h: item.h });
		}
	}
	return `slide ${no}: ${items.map(nameOf).join(', ')} aligned`;
}
type Shift = [dx: number, dy: number];
/** The first and the last stay where they are, and the gaps between all become the same. */
function distributed(boxed: { item: Item; box: Box }[], frame: Box, axis: 'x' | 'y'): Map<Item, Shift> {
	const size = axis === 'x' ? 'w' : 'h';
	const sorted = boxed.sort((one, other) => one.box[axis] - other.box[axis]);
	if (sorted.length < 3) {
		bad('distribute needs three shapes or more');
	}
	const gap = (frame[size] - sorted.reduce((sum, { box }) => sum + box[size], 0)) / (sorted.length - 1);
	const shifts = new Map<Item, Shift>();
	let position = frame[axis];
	for (const { item, box } of sorted) {
		shifts.set(item, axis === 'x' ? [position - box.x, 0] : [0, position - box.y]);
		position += box[size] + gap;
	}
	return shifts;
}
function alignedTo(where: string, box: Box, frame: Box): Shift {
	switch (where) {
		case 'left':
			return [frame.x - box.x, 0];
		case 'right':
			return [frame.x + frame.w - box.x - box.w, 0];
		case 'center':
			return [frame.x + frame.w / 2 - box.x - box.w / 2, 0];
		case 'top':
			return [0, frame.y - box.y];
		case 'bottom':
			return [0, frame.y + frame.h - box.y - box.h];
		default:
			return [0, frame.y + frame.h / 2 - box.y - box.h / 2];
	}
}

export const SHAPE_ACTIONS: Record<string, Action> = {
	add_shape: addShape,
	add_picture: addPicture,
	replace_picture: replacePicture,
	describe,
	link,
	place,
	ungroup,
	delete_shape: deleteShape,
	style,
	group,
	order,
	align,
};
