import type { State } from '../picture/edits';
import type { Type } from '../picture/look';
import { ask, call, el, reportProblem, openFloating, PrintJob, t } from './kit';
import { sizeText } from './picture-about';
import { canWrite } from './picture-draw';

/** What a copy is made of. The page may go on to another picture while the panel is open: what it has then counts. */
interface Copy {
	readonly state: State;
	readonly ownType: Type | undefined;
	readonly isPart: boolean;
	fileName(): string;
	draw(type: Type, quality: number, scale: number): Promise<Uint8Array>;
	saved(): void;
}
type Kind = 'jpg' | 'png' | 'webp';
const kindButtons = (choose: (kind: Kind) => void): HTMLElement => {
	return el(
		'span',
		{ class: 'seg' },
		...(['jpg', 'png', 'webp'] as const).filter(canWrite).map(kind =>
			el(
				'button',
				{
					class: 'tool words',
					type: 'button',
					'data-k': kind,
					onclick: () => choose(kind),
				},
				kind.toUpperCase(),
			),
		),
	);
};
/** A copy in another format or size; the file of this page stays as it is. */
export function exportPanel(anchor: HTMLElement, copy: Copy): void {
	const { state, ownType, isPart } = copy;
	let type: Kind = ownType === 'jpg' || (ownType === 'webp' && canWrite(ownType)) ? ownType : 'png';
	let quality = 90;
	let scale = 1;
	let asked = 0;
	const kinds = kindButtons(kind => {
		type = kind;
		update();
	});
	const qualitySlider = el('input', {
		type: 'range',
		min: '10',
		max: '100',
		value: '90',
		'aria-label': t('picture.quality'),
		oninput: () => {
			quality = +qualitySlider.value;
			update();
		},
	});
	const qualityText = el('output', {});
	const sizes = el(
		'select',
		{
			class: 'pick',
			'aria-label': t('picture.sizeOf'),
			onchange: () => {
				scale = +sizes.value;
				update();
			},
		},
		...[1, 0.75, 0.5, 0.25].map(factor =>
			el('option', { value: String(factor) }, `${Math.round(state.w * factor)} × ${Math.round(state.h * factor)}`),
		),
	);
	const about = el('span', { class: 'about' });
	const qualityRow = el('label', { class: 'slide' }, el('span', {}, t('picture.quality')), qualitySlider, qualityText);
	const saveButton = el('button', { class: 'do', type: 'submit' }, t('ui.saveAs'));
	const form = el(
		'form',
		{
			class: 'panel export',
			onsubmit: (event: Event) => {
				event.preventDefault();
				saveButton.disabled = true;
				void (async () => {
					const bytes = await copy.draw(type, quality / 100, scale);
					const dressed = await ask<Uint8Array>('dressed', {
						type,
						bytes,
						w: Math.round(state.w * scale),
						h: Math.round(state.h * scale),
					});
					const name = copy.fileName().replace(/\.[^.]*$/, '');
					const savedTo = await call<string | undefined>('saveBytes', {
						name: `${name}-${isPart ? t('picture.part') : t('picture.copy')}.${type}`,
						bytes: dressed,
					});
					close();
					if (savedTo) {
						copy.saved();
					}
				})().catch(error => {
					saveButton.disabled = false;
					reportProblem(error);
				});
			},
		},
		el('div', {}, t(isPart ? 'picture.keepPart' : 'picture.export')),
		el('div', { class: 'row' }, kinds),
		qualityRow,
		el('div', { class: 'row' }, sizes, about),
		el(
			'div',
			{ class: 'row end' },
			el('button', { class: 'do quiet', type: 'button', onclick: () => close() }, t('ui.cancel')),
			saveButton,
		),
	);
	const update = () => {
		for (const button of kinds.querySelectorAll<HTMLElement>('[data-k]')) {
			button.classList.toggle('on', button.dataset.k === type);
		}
		qualityRow.classList.toggle('off', type === 'png');
		qualitySlider.disabled = type === 'png';
		qualitySlider.style.setProperty('--at', `${(quality - 10) / 0.9}%`);
		qualityText.textContent = `${quality}`;
		about.textContent = '';
		const request = ++asked;
		/* how large it gets is only known once it is made */
		if (state.w * state.h * scale * scale < 16e6) {
			setTimeout(() => {
				if (request === asked && form.isConnected) {
					void copy.draw(type, quality / 100, scale).then(
						bytes => {
							if (request === asked) {
								about.textContent = `≈ ${sizeText(bytes.length)}`;
							}
						},
						() => {},
					);
				}
			}, 250);
		}
	};
	const close = openFloating(form, anchor);
	update();
}

/** The picture in the middle of a sheet of paper, as large as it fits, but not larger than it is. */
export async function printJob(
	title: () => string,
	{ w: width, h: height }: State,
	isClear: boolean,
	draw: (type: Type, quality: number, scale: number) => Promise<Uint8Array>,
): Promise<PrintJob> {
	const usesLetter = /-(US|CA|MX|PH|CO|CL|VE)\b/i.test(navigator.language);
	const [shortSide, longSide] = usesLetter ? [612, 792] : [595.28, 841.89];
	const [paperWidth, paperHeight] = width > height ? [longSide, shortSide] : [shortSide, longSide];
	const margin = 28;
	const pixelScale = Math.min(1, 3500 / Math.max(width, height));
	const bytes = await draw(isClear ? 'png' : 'jpg', 0.92, pixelScale);
	const scale = Math.min((paperWidth - margin * 2) / width, (paperHeight - margin * 2) / height, 0.75);
	const url = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: isClear ? 'image/png' : 'image/jpeg' }));
	});
	return {
		title: title(),
		css: 'img{position:absolute}',
		pages: [
			{
				width: paperWidth,
				height: paperHeight,
				html: `<img src="${url}" style="left:${(paperWidth - width * scale) / 2}pt;top:${(paperHeight - height * scale) / 2}pt;width:${width * scale}pt;height:${height * scale}pt">`,
			},
		],
	};
}
