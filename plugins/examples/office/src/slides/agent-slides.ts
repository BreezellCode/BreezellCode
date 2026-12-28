import { Action, counted, Hand, nameOf, OnSlide, slideIdsIn } from './agent';
import { bad, fillOf, inkOf, Input, isGiven, numberIn, oneOf, pictureIn, POINTS_PER_PIXEL } from './agent-fields';
import { rewrite } from './agent-text';
import { layouts, sections } from './design';
import type { Fill } from './parts';

// --- which slides there are ---

function addSlide(hand: Hand, edit: Input): string {
	const { deck } = hand;
	const slides = deck.slides();
	const isFirst = Number(edit.after) === 0;
	const after = edit.after === undefined ? slides.at(-1)?.id : isFirst ? undefined : slideIdsIn(slides, edit.after)[0];
	const id = hand.put({
		t: 'slide',
		...(after !== undefined ? { after } : {}),
		...(edit.layout ? { layout: String(edit.layout) } : {}),
	})!;
	if (isFirst && slides.length) {
		hand.put({ t: 'order', ids: [id], before: slides[0].id });
	}
	const slidesNow = deck.slides();
	const index = slidesNow.findIndex(slide => slide.id === id);
	const added = { slide: slidesNow[index], no: index + 1 };
	fillPlace(hand, added, 'title', edit.title);
	fillPlace(hand, added, 'text', edit.text);
	return `slide ${added.no} added; its shapes: ${shapeNames(hand, added)}`;
}
const shapeNames = (hand: Hand, target: OnSlide): string => hand.ownItems(target).map(nameOf).join(', ') || 'none';
/** Text for a place that the new slide has from its layout. */
function fillPlace(hand: Hand, target: OnSlide, what: 'title' | 'text', text: unknown): void {
	if (text === undefined) {
		return;
	}
	const { slide } = target;
	const kind = what === 'title' ? 'title' : 'body';
	const item = hand.ownItems(target).find(item => item.ph && item.b && item.ph === kind);
	if (!item) {
		return bad(`this layout has no place for the ${what}; its shapes are ${shapeNames(hand, target)}`);
	}
	hand.put({ t: 'words', s: slide.id, at: item.id, paras: rewrite(hand.deck, slide, item.id, String(text)) });
}
function copySlide(hand: Hand, edit: Input): string {
	const { slide, no } = hand.slideAt(edit.slide);
	hand.put({ t: 'twin', id: slide.id });
	return `slide ${no} copied to ${no + 1}`;
}
function moveSlides(hand: Hand, edit: Input): string {
	const slides = hand.deck.slides();
	const ids = slideIdsIn(slides, edit.slide);
	const to = Number(edit.to);
	if (!(to >= 1 && to <= slides.length)) {
		bad('to is the number the first of them shall have');
	}
	const rest = slides.filter(slide => !ids.includes(slide.id));
	const before = rest[to - 1]?.id;
	hand.put({ t: 'order', ids, ...(before !== undefined ? { before } : {}) });
	return `${ids.length} slides moved`;
}
function deleteSlides(hand: Hand, edit: Input): string {
	const ids = hand.slideIds(edit.slide);
	hand.put({ t: 'cut', ids });
	return `${ids.length} slides deleted`;
}
const hideSlides =
	(isHidden: boolean): Action =>
	(hand, edit) => {
		const ids = hand.slideIds(edit.slide);
		hand.put({ t: 'hide', ids, on: isHidden });
		return `${ids.length} slides ${isHidden ? 'hidden' : 'shown'}`;
	};
function setSections(hand: Hand, edit: Input): string {
	const { deck } = hand;
	const given = Array.isArray(edit.sections) ? (edit.sections as Input[]) : bad('sections is a list of {name, first}');
	const slideIds = deck.slides().map(slide => slide.id);
	const existing = sections(deck);
	const firsts = given.map(section => slideIds.indexOf(hand.slideAt(section.first).slide.id));
	if (firsts.some((first, index) => index && first <= firsts[index - 1])) {
		bad('sections are given in the order of the slides');
	}
	if (firsts.length) {
		firsts[0] = 0;
	}
	hand.put({
		t: 'sections',
		list: given.map((section, index) => ({
			name: String(section.name ?? ''),
			id: existing.find(old => old.name === section.name)?.id,
			slides: slideIds.slice(firsts[index], firsts[index + 1]),
		})),
	});
	return given.length ? `${counted(given.length, 'section')} set` : 'sections removed';
}

// --- how slides look ---

function setBackground(hand: Hand, edit: Input): string {
	const ids = hand.slideIds(edit.slide);
	const fill = backgroundIn(edit);
	hand.put({ t: 'back', ids, ...(fill !== undefined ? { fill } : {}) });
	return `background of ${counted(ids.length, 'slide')} set`;
}
/** Undefined: as the layout has it. */
function backgroundIn(edit: Input): Fill | undefined {
	if (edit.bytes) {
		const { bytes, kind } = pictureIn(edit);
		return { p: bytes, kind };
	}
	if (edit.fill === 'layout') {
		return undefined;
	}
	return isGiven(edit.fill) ? fillOf(edit.fill) : bad('fill or file is missing');
}
function setLayout(hand: Hand, edit: Input): string {
	const { deck } = hand;
	const ids = hand.slideIds(edit.slide);
	const firstSlide = deck.slides().find(slide => slide.id === ids[0]);
	const known = layouts(deck, firstSlide);
	const wanted = String(edit.layout ?? '').toLowerCase();
	const to = known.find(layout => layout.name.toLowerCase() === wanted) ?? known.find(layout => layout.type.toLowerCase() === wanted);
	if (!to) {
		return bad(`there is no layout "${String(edit.layout)}"; the layouts are ${known.map(layout => layout.name).join(', ')}`);
	}
	hand.put({ t: 'layout', ids, to: to.part });
	return `layout of ${counted(ids.length, 'slide')} set`;
}
const THEME_COLORS = [
	'dk1',
	'lt1',
	'dk2',
	'lt2',
	'accent1',
	'accent2',
	'accent3',
	'accent4',
	'accent5',
	'accent6',
	'hlink',
	'folHlink',
] as const;
const THEME_COLOR_NAMES: Record<string, string> = { text: 'dk1', background: 'lt1', text2: 'dk2', background2: 'lt2', link: 'hlink' };
function setTheme(hand: Hand, edit: Input): string {
	const given = edit.colors as Record<string, unknown> | undefined;
	const colors =
		given &&
		Object.fromEntries(
			Object.entries(given).map(([key, color]) => [
				oneOf(THEME_COLOR_NAMES[key] ?? key, THEME_COLORS, 'a theme color'),
				inkOf(color),
			]),
		);
	const fonts = {
		...(isGiven(edit.title_font) ? { major: String(edit.title_font) } : {}),
		...(isGiven(edit.text_font) ? { minor: String(edit.text_font) } : {}),
		...(isGiven(edit.asian_font) ? { ea: String(edit.asian_font) } : {}),
	};
	hand.put({ t: 'theme', ...(colors ? { colors } : {}), ...(Object.keys(fonts).length ? { fonts } : {}) });
	return 'theme changed';
}
function setSlideSize(hand: Hand, edit: Input): string {
	const width = numberIn(edit, 'width') ?? bad('width is missing');
	const height = numberIn(edit, 'height') ?? bad('height is missing');
	hand.put({ t: 'slideSize', w: width / POINTS_PER_PIXEL, h: height / POINTS_PER_PIXEL });
	return `slides are ${width} x ${height} points`;
}
function setFooter(hand: Hand, edit: Input): string {
	const ids = isGiven(edit.slide) ? hand.slideIds(edit.slide) : hand.deck.slides().map(slide => slide.id);
	hand.put({
		t: 'footer',
		ids,
		...(isGiven(edit.text) ? { text: String(edit.text) || null } : {}),
		...(typeof edit.number === 'boolean' ? { no: edit.number } : {}),
		...(isGiven(edit.date) ? { date: footerDate(edit.date) } : {}),
	});
	return `footer of ${counted(ids.length, 'slide')} set`;
}
const footerDate = (date: unknown): { text: string; auto?: boolean } | null =>
	date === 'none' ? null : date === 'auto' ? { text: new Date().toISOString().slice(0, 10), auto: true } : { text: String(date) };
function setNotes(hand: Hand, edit: Input): string {
	const { slide, no } = hand.slideAt(edit.slide);
	hand.put({ t: 'notes', s: slide.id, text: String(edit.text ?? '') });
	return `notes of slide ${no} set`;
}

export const SLIDE_ACTIONS: Record<string, Action> = {
	add_slide: addSlide,
	copy_slide: copySlide,
	move_slides: moveSlides,
	delete_slides: deleteSlides,
	hide_slides: hideSlides(true),
	show_slides: hideSlides(false),
	sections: setSections,
	background: setBackground,
	set_layout: setLayout,
	theme: setTheme,
	slide_size: setSlideSize,
	footer: setFooter,
	notes: setNotes,
};
