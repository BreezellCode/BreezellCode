import type { Grid } from './sheet';
import { el, openFloating, t } from './kit';
import { actionButton, actionRow, cellsField, section, textField } from './sheet-side';
import { areaName } from './sheet-areas';

export function linkPanel(grid: Grid): void {
	const area = grid.range;
	const before = grid.info?.link ?? '';
	const shownText = grid.cell(area.r1, area.c1)?.text ?? '';
	const at = { ...grid.active };
	let target = before.replace(/^mailto:/, '');
	let tipText = '';
	let linkText = shownText;
	const isPlace = before.startsWith('#');
	const apply = () => {
		if (!target.trim()) {
			return;
		}
		grid.runAndClose({
			t: 'link',
			s: grid.id,
			area: {
				r1: at.r,
				c1: at.c,
				r2: Math.max(at.r, area.r2 - area.r1 < 100 ? area.r2 : at.r),
				c2: Math.max(at.c, area.c2 - area.c1 < 100 ? area.c2 : at.c),
			},
			to: target,
			tip: tipText || undefined,
			text: linkText && linkText !== shownText ? linkText : undefined,
		});
	};
	grid.side.open(
		'link',
		t('sheet.link'),
		[
			section(
				t('sheet.linkText'),
				textField(linkText, typed => {
					linkText = typed;
				}),
			),
			section(
				t('sheet.linkTo'),
				textField(
					isPlace ? '' : target,
					typed => {
						target = typed;
					},
					{ placeholder: 'https://' },
				),
			),
			section(
				t('sheet.linkPlace'),
				cellsField(isPlace ? before.slice(1) : '', typed => {
					if (typed) {
						const sheetName = grid.sheets.find(sheet => sheet.id === grid.id)!.name;
						target = `#${typed.includes('!') || !grid.parseArea(typed) ? typed : `'${sheetName.replace(/'/g, "''")}'!${typed}`}`;
					}
				}),
			),
			section(
				t('sheet.linkTip'),
				textField('', typed => {
					tipText = typed;
				}),
			),
			actionRow(
				before &&
					actionButton(
						t('sheet.removeLink'),
						() => void grid.run({ t: 'link', s: grid.id, area: area, to: null }).then(() => grid.side.close()),
						true,
					),
				actionButton(t('ui.ok'), () => setTimeout(apply)),
			),
		],
		() => grid.focus(),
	);
	grid.side.box.querySelectorAll('input')[1]?.focus();
}
export function notePanel(grid: Grid): void {
	const { r, c } = grid.active;
	const sheetId = grid.id;
	const box = grid.boxOf({ r1: r, c1: c, r2: r, c2: c });
	const stage = grid.stage.getBoundingClientRect();
	const before = grid.info?.note ?? '';
	const isTalk = !!grid.info?.talk;
	const field = el('textarea', { class: 'field note', rows: 5, spellcheck: false, readOnly: isTalk, 'aria-label': t('sheet.note') });
	field.value = before;
	const save = (text: string | null) => {
		close();
		if (text !== before) {
			void grid.run({ t: 'note', s: sheetId, r, c, text: text });
		}
	};
	const close = openFloating(
		el(
			'div',
			{ class: 'panel' },
			el('b', {}, `${t('sheet.note')} · ${areaName({ r1: r, c1: c, r2: r, c2: c })}`),
			el('div', { style: 'margin-top:6px' }, field),
			isTalk && el('div', { class: 'quiet-text', style: 'max-width:240px' }, t('sheet.talkKept')),
			el(
				'div',
				{ class: 'row end' },
				before && el('button', { class: 'do quiet', onclick: () => save(null) }, t('sheet.delete')),
				!isTalk && el('button', { class: 'do', onclick: () => save(field.value) }, t('ui.ok')),
			),
		),
		{ x: stage.left + (box.x + box.w) * grid.zoom + 6, y: stage.top + box.y * grid.zoom },
		() => grid.focus(),
	);
	field.addEventListener('keydown', event => {
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
			save(field.value);
		}
		if (event.key !== 'Escape') {
			event.stopPropagation();
		}
	});
	field.focus();
}
