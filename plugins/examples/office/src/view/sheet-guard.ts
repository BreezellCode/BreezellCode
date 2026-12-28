import type { Grid } from './sheet';
import { el, t } from './kit';
import { actionButton, actionRow, checkbox, section } from './sheet-side';

const ALLOWED = [
	'formatCells',
	'formatColumns',
	'formatRows',
	'insertColumns',
	'insertRows',
	'deleteColumns',
	'deleteRows',
	'sort',
	'autoFilter',
	'objects',
];
export function guardPanel(grid: Grid): void {
	const guard = grid.view.guard;
	const sheetId = grid.id;
	const field = el('input', { class: 'field', type: 'password', autocomplete: 'off', 'aria-label': t('sheet.password') });
	const allow = new Set<string>();
	if (guard && !guard.pass) {
		void grid.run({ t: 'guard', s: sheetId, on: false });
		return;
	}
	const apply = () => grid.runAndClose({ t: 'guard', s: sheetId, on: !guard, pass: field.value || undefined, allow: [...allow] });
	field.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			apply();
		}
	});
	grid.side.open(
		'guard',
		t(guard ? 'sheet.unprotect' : 'sheet.protect'),
		[
			!guard && el('div', { class: 'quiet-text' }, t('sheet.protectWhy')),
			section(t('sheet.password'), field, !guard && el('div', { class: 'quiet-text' }, t('sheet.passwordWhy'))),
			!guard &&
				section(
					t('sheet.stillAllowed'),
					...ALLOWED.map(name =>
						checkbox(t(`sheet.free.${name}`), false, isOn => {
							if (isOn) {
								allow.add(name);
							} else {
								allow.delete(name);
							}
						}),
					),
				),
			actionRow(actionButton(t('ui.ok'), apply)),
		],
		() => grid.focus(),
	);
	field.focus();
}
