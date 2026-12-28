import { el, openFloating, keepTypingInField, t, tool } from './kit';
import { onPhone } from './touch';

/** Asks for another size, in pixels or percent. */
export function resizePanel(anchor: HTMLElement, width: number, height: number, apply: (width: number, height: number) => void): void {
	let isTied = true;
	let inPercent = false;
	const numberField = (value: number, name: string) =>
		el('input', { class: 'field number', inputMode: 'decimal', value: String(value), 'aria-label': name });
	const widthField = numberField(width, t('picture.width'));
	const heightField = numberField(height, t('picture.height'));
	const read = (input: HTMLInputElement) => parseFloat(input.value.replace(',', '.'));
	const round = (value: number) => String(Math.round(value * 100) / 100);
	const size = (): [number, number] =>
		inPercent
			? [Math.round((width * read(widthField)) / 100), Math.round((height * read(heightField)) / 100)]
			: [Math.round(read(widthField)), Math.round(read(heightField))];
	const about = el('span', { class: 'about' });
	const check = () => {
		const [newWidth, newHeight] = size();
		okButton.disabled = !(
			newWidth >= 1 &&
			newHeight >= 1 &&
			newWidth <= 32_767 &&
			newHeight <= 32_767 &&
			newWidth * newHeight <= 16_384 ** 2
		);
		about.textContent = okButton.disabled ? '' : `${newWidth} × ${newHeight}`;
	};
	const unit = el(
		'select',
		{
			class: 'pick',
			'aria-label': t('picture.unit'),
			onchange: () => {
				const [newWidth, newHeight] = size();
				inPercent = unit.value === '%';
				widthField.value = inPercent ? round((newWidth / width) * 100) : String(newWidth || width);
				heightField.value = inPercent ? round((newHeight / height) * 100) : String(newHeight || height);
				check();
			},
		},
		el('option', { value: 'px' }, 'px'),
		el('option', { value: '%' }, '%'),
	);
	const tieButton = tool(
		'link',
		t('picture.keepRatio'),
		() => {
			isTied = !isTied;
			tieButton.classList.toggle('on', isTied);
		},
		{ class: 'on' },
	);
	const okButton = el('button', { class: 'do', type: 'submit' }, t('ui.ok'));
	const form = el(
		'form',
		{
			class: 'panel',
			onsubmit: (event: Event) => {
				event.preventDefault();
				if (okButton.disabled) {
					return;
				}
				const [newWidth, newHeight] = size();
				close();
				if (newWidth !== width || newHeight !== height) {
					apply(newWidth, newHeight);
				}
			},
		},
		el('div', {}, t('picture.resize')),
		el('div', { class: 'row' }, widthField, tieButton, heightField, unit),
		el('div', { class: 'row' }, about),
		el(
			'div',
			{ class: 'row end' },
			el('button', { class: 'do quiet', type: 'button', onclick: () => close() }, t('ui.cancel')),
			okButton,
		),
	);
	widthField.addEventListener('input', () => {
		if (isTied) {
			heightField.value = inPercent ? widthField.value : String(Math.max(1, Math.round((read(widthField) * height) / width)) || '');
		}
		check();
	});
	heightField.addEventListener('input', () => {
		if (isTied) {
			widthField.value = inPercent ? heightField.value : String(Math.max(1, Math.round((read(heightField) * width) / height)) || '');
		}
		check();
	});
	for (const input of [widthField, heightField]) {
		input.addEventListener('keydown', keepTypingInField);
	}
	const close = openFloating(form, anchor);
	check();
	if (!onPhone()) {
		widthField.focus();
		widthField.select();
	}
}
