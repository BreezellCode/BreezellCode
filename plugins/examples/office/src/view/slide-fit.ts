import type { Edit, View } from './slides';

/** Letters and lines get smaller in these steps until a text fits its box. */
const FITS: [number, number][] = [
	[1, 0],
	[0.925, 0.1],
	[0.85, 0.2],
	[0.775, 0.2],
	[0.7, 0.2],
	[0.625, 0.2],
	[0.55, 0.2],
	[0.475, 0.2],
	[0.4, 0.2],
	[0.325, 0.2],
	[0.25, 0.2],
];

/** A box that grows with its text gets the height it needs now, on the page at once; undefined when it stays as it is. */
export function growBox(view: View, edit: Edit): number | undefined {
	const { item: item, fileBody: fileBody } = edit;
	if (!fileBody.grow || fileBody.vert || edit.at.includes('/') || edit.at.includes('.') || !item.tr) {
		return undefined;
	}
	const neededHeight = edit.body.offsetHeight + fileBody.ins[1] + fileBody.ins[3] + item.h - (item.tr[3] - item.tr[1]);
	if (Math.abs(neededHeight - item.h) < 1.5 || neededHeight < 4) {
		return undefined;
	}
	const added = neededHeight - item.h;
	item.h = neededHeight;
	item.tr = [item.tr[0], item.tr[1], item.tr[2], item.tr[3] + added];
	const box = view.box(item.id);
	if (box) {
		box.style.height = `${neededHeight}px`;
		const textBox = box.querySelector<HTMLElement>(':scope > .tx');
		if (textBox) {
			textBox.style.height = `${item.tr[3] - item.tr[1]}px`;
		}
	}
	view.hands.frame();
	return neededHeight;
}

/** In a box whose letters shrink: how small they have to be now. What is on the page is made so at once. */
export function shrinkText(edit: Edit): [number, number] | undefined {
	const { item: item, fileBody: fileBody, body } = edit;
	if (!fileBody.shrink || fileBody.vert || fileBody.cols || edit.at.includes('/') || !item.tr) {
		return undefined;
	}
	const roomHeight = item.tr[3] - item.tr[1] - fileBody.ins[1] - fileBody.ins[3];
	const before: [number, number] = [fileBody.scale ?? 1, fileBody.cut ?? 0];
	if (roomHeight < 8) {
		return undefined;
	}
	let current = before;
	const applyFit = (next: [number, number]) => {
		scaleLines(body, next[0] / current[0], (next[1] - current[1]) * 1.2);
		current = next;
	};
	const startIndex = FITS.findIndex(fit => fit[0] <= before[0] + 0.001);
	let index = startIndex < 0 ? FITS.length - 1 : startIndex;
	if (body.offsetHeight <= roomHeight + 1) {
		while (index > 0) {
			applyFit(FITS[index - 1]);
			if (body.offsetHeight > roomHeight + 1) {
				applyFit(index === startIndex ? before : FITS[index]);
				break;
			}
			index--;
		}
	} else {
		while (body.offsetHeight > roomHeight + 1 && index < FITS.length - 1) {
			applyFit(FITS[++index]);
		}
	}
	if (current[0] === before[0] && current[1] === before[1]) {
		return undefined;
	}
	fileBody.scale = current[0];
	fileBody.cut = current[1];
	return current;
}
function scaleLines(body: HTMLElement, factor: number, lineCut: number): void {
	for (const paragraph of body.children as unknown as HTMLElement[]) {
		for (const sized of [paragraph, ...paragraph.querySelectorAll<HTMLElement>('span')]) {
			if (sized.style.fontSize) {
				sized.style.fontSize = `${parseFloat(sized.style.fontSize) * factor}px`;
			}
		}
		for (const margin of ['marginTop', 'marginBottom'] as const) {
			if (paragraph.style[margin]) {
				paragraph.style[margin] = `${parseFloat(paragraph.style[margin]) * factor}px`;
			}
		}
		const lineHeight = paragraph.style.lineHeight;
		if (lineHeight) {
			paragraph.style.lineHeight = lineHeight.endsWith('px')
				? `${parseFloat(lineHeight) * factor}px`
				: String(parseFloat(lineHeight) - lineCut);
		}
	}
}
