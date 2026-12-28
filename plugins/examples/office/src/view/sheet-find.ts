import type { Grid } from './sheet';
import { ask, el, hasMainKey, t, tool } from './kit';
import { oneCell } from './sheet-areas';
import { onPhone } from './touch';

export function openFind(grid: Grid, replace: boolean, wanted = ''): void {
	if (grid.findBox) {
		grid.findBox.remove();
	}
	const searchField = el('input', { class: 'field', value: wanted, placeholder: t('ui.find'), spellcheck: false });
	const replaceField = el('input', { class: 'field', placeholder: t('ui.replaceWith'), spellcheck: false });
	const count = el('span', { class: 'count', 'aria-live': 'polite' });
	const matchCase = tool(
		'',
		t('ui.matchCase'),
		() => {
			matchCase.classList.toggle('on');
			void search(false, true);
		},
		{ text: 'Aa' },
	);
	const wholeCell = tool(
		'',
		t('sheet.wholeCell'),
		() => {
			wholeCell.classList.toggle('on');
			void search(false, true);
		},
		{ text: '[ab]' },
	);
	const requestOf = (back: boolean, stay: boolean) => ({
		s: grid.id,
		r: grid.active.r,
		c: grid.active.c - (stay ? 1 : 0),
		text: searchField.value,
		back,
		match: matchCase.classList.contains('on'),
		whole: wholeCell.classList.contains('on'),
		all: true,
	});
	const search = async (back: boolean, stay = false) => {
		if (!searchField.value) {
			count.textContent = '';
			return;
		}
		const found = await ask<{ n: number; hit?: { s: number; r: number; c: number } }>('find', requestOf(back, stay));
		count.textContent = found.n ? t('ui.hits', found.n) : t('ui.noHits');
		if (found.hit) {
			if (found.hit.s !== grid.id) {
				await grid.show(found.hit.s);
			}
			grid.select(oneCell(found.hit.r, found.hit.c));
			grid.reveal(found.hit.r, found.hit.c);
		}
	};
	const replaceFound = async (all: boolean) => {
		if (!searchField.value) {
			return;
		}
		const options = {
			find: searchField.value,
			put: replaceField.value,
			match: matchCase.classList.contains('on'),
			whole: wholeCell.classList.contains('on'),
		};
		await grid.run(
			all ? { t: 'replace', ...options } : { t: 'replace', s: grid.id, area: oneCell(grid.active.r, grid.active.c), ...options },
		);
		await search(false);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			void (event.target === replaceField ? replaceFound(false) : search(event.shiftKey));
		}
		if (event.key === 'Escape') {
			closeFind(grid);
		}
		if (!(hasMainKey(event) && /^[sp]$/i.test(event.key))) {
			event.stopPropagation();
		}
	};
	const box = (grid.findBox = el(
		'div',
		{ class: 'find', role: 'search', onkeydown: onKeyDown },
		el(
			'div',
			{},
			searchField,
			matchCase,
			wholeCell,
			count,
			tool('up', t('ui.previous'), () => void search(true)),
			tool('down', t('ui.next'), () => void search(false)),
			/* a phone has no key for it */
			onPhone() && !replace && !grid.file.readonly && tool('swap', t('ui.replace'), () => openFind(grid, true, searchField.value)),
			tool('close', t('ui.close'), () => closeFind(grid)),
		),
		replace &&
			!grid.file.readonly &&
			el(
				'div',
				{},
				replaceField,
				el('button', { class: 'do quiet', onclick: () => void replaceFound(false) }, t('ui.replace')),
				el('button', { class: 'do quiet', onclick: () => void replaceFound(true) }, t('ui.replaceAll')),
			),
	));
	searchField.oninput = () => void search(false, true);
	if (onPhone()) {
		/* above the cells: it is as wide as they are and would hide what it finds */
		document.querySelector('.fx')!.before(box);
	} else {
		grid.stage.append(box);
	}
	searchField.focus();
	if (wanted) {
		void search(false, true);
	}
}
export function closeFind(grid: Grid): void {
	grid.findBox?.remove();
	grid.findBox = undefined;
	grid.editor.cellField.focus();
}
