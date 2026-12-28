import type { Test } from '../engine/sift';
import { ask, el, reportProblem, openFloating, t } from './kit';
import { choiceField, textField } from './sheet-side';
import type { Grid } from './sheet';
import { oneCell } from './sheet-areas';
import { sort } from './sheet-edits';
import { onPhone } from './touch';

/** What a person can ask for, and the comparisons it is made of. */
const CONDITIONS: [string, (a: string, b: string) => Test | undefined][] = [
	['equal', first => ({ parts: [{ op: 'equal', v: first }] })],
	['notEqual', first => ({ parts: [{ op: 'notEqual', v: first }] })],
	['greaterThan', first => ({ parts: [{ op: 'greaterThan', v: first }] })],
	['greaterThanOrEqual', first => ({ parts: [{ op: 'greaterThanOrEqual', v: first }] })],
	['lessThan', first => ({ parts: [{ op: 'lessThan', v: first }] })],
	['lessThanOrEqual', first => ({ parts: [{ op: 'lessThanOrEqual', v: first }] })],
	[
		'between',
		(first, second) =>
			second
				? {
						and: true,
						parts: [
							{ op: 'greaterThanOrEqual', v: first },
							{ op: 'lessThanOrEqual', v: second },
						],
					}
				: undefined,
	],
	['containsText', first => ({ parts: [{ op: 'equal', v: `*${first}*` }] })],
	['notContainsText', first => ({ parts: [{ op: 'notEqual', v: `*${first}*` }] })],
	['beginsWith', first => ({ parts: [{ op: 'equal', v: `${first}*` }] })],
	['endsWith', first => ({ parts: [{ op: 'equal', v: `*${first}` }] })],
	['top10', first => (Number(first) > 0 ? { parts: [], top: { n: Math.floor(Number(first)) } } : undefined)],
	['bottom10', first => (Number(first) > 0 ? { parts: [], top: { n: Math.floor(Number(first)), low: true } } : undefined)],
];
/** Which of them a condition is. */
function conditionOf(test: Test | undefined): [string, string, string] {
	if (!test) {
		return ['', '', ''];
	}
	if (test.top) {
		return [test.top.low ? 'bottom10' : 'top10', String(test.top.n), ''];
	}
	const [first, second] = test.parts;
	const { v: value } = first;
	if (second) {
		return ['between', value, second.v];
	}
	const match = /^(\*?)([\s\S]*?)(\*?)$/.exec(value)!;
	return first.op === 'equal' && (match[1] || match[3])
		? [match[1] && match[3] ? 'containsText' : match[1] ? 'endsWith' : 'beginsWith', match[2], '']
		: first.op === 'notEqual' && match[1] && match[3]
			? ['notContainsText', match[2], '']
			: [first.op, value, ''];
}

/** The part of a filter that goes by a condition and not by single values. */
export function conditionFields(current: Test | undefined): { box: HTMLElement; value(): Test | undefined } {
	let [kind, first, second] = conditionOf(current);
	const firstField = textField(
		first,
		value => {
			first = value;
		},
		{ 'aria-label': t('sheet.filterValue') },
	);
	const secondField = textField(
		second,
		value => {
			second = value;
		},
		{ 'aria-label': t('sheet.filterValue') },
	);
	const showFields = () => {
		firstField.hidden = !kind;
		secondField.hidden = kind !== 'between';
	};
	const kindField = choiceField(
		[['', t('sheet.noCondition')], ...CONDITIONS.map(([name]) => [name, t(`sheet.rule.${name}`)] as [string, string])],
		kind,
		value => {
			kind = value;
			showFields();
			if (value) {
				firstField.focus();
			}
		},
		t('sheet.condition'),
	);
	showFields();
	return {
		box: el('div', { class: 'asks' }, kindField, firstField, secondField),
		value: () =>
			kind && firstField.value ? CONDITIONS.find(([name]) => name === kind)![1](firstField.value, secondField.value) : undefined,
	};
}
/** The values of a column with how often each occurs, and what its filter keeps now. */
interface Uniques {
	list: [string, number][];
	keep?: string[];
	test?: Test;
	kept?: boolean;
}
export function openFilter(grid: Grid, r: number, c: number): void {
	const filter = grid.view.filter;
	if (!filter || r !== filter.area.r1 || c < filter.area.c1 || c > filter.area.c2) {
		return;
	}
	const box = grid.boxOf(oneCell(r, c));
	const stage = grid.stage.getBoundingClientRect();
	const at = { x: stage.left + (box.x + box.w - 180) * grid.zoom, y: stage.top + (box.y + box.h) * grid.zoom };
	void ask<Uniques>('uniques', { s: grid.id, c }).then(uniques => showFilter(grid, c, at, uniques), reportProblem);
}
/** The panel of a column: order, condition and single values. */
function showFilter(grid: Grid, c: number, at: { x: number; y: number }, uniques: Uniques): void {
	const { searchField, list, chosen } = valueChoice(uniques);
	searchField.style.width = '100%';
	const condition = conditionFields(uniques.test);
	const apply = () => {
		closePanel();
		const test = condition.value();
		if (test) {
			void grid.run({ t: 'filter', s: grid.id, c, test });
			return;
		}
		const ticked = uniques.list.filter(([value]) => chosen.get(value)).map(([value]) => value);
		if (!ticked.length) {
			return;
		}
		void grid.run({ t: 'filter', s: grid.id, c, keep: ticked.length === uniques.list.length ? null : ticked });
	};
	const quietButton = (label: string, act: () => void) =>
		el(
			'button',
			{
				class: 'do quiet',
				onclick: () => {
					closePanel();
					act();
				},
			},
			label,
		);
	const closePanel = openFloating(
		el(
			'div',
			{ class: 'panel' },
			el(
				'div',
				{ class: 'row', style: 'margin:0 0 8px' },
				quietButton(t('sheet.sortUp'), () => void sort(grid, false, c)),
				quietButton(t('sheet.sortDown'), () => void sort(grid, true, c)),
			),
			condition.box,
			searchField,
			list,
			uniques.kept && el('div', { class: 'quiet-text', style: 'margin-top:6px;max-width:240px' }, t('sheet.filterKept')),
			el(
				'div',
				{ class: 'row end' },
				quietButton(t('sheet.clearFilter'), () => void grid.run({ t: 'filter', s: grid.id, c, keep: null })),
				el('button', { class: 'do', onclick: apply }, t('ui.ok')),
			),
		),
		at,
		() => grid.editor.cellField.focus(),
	);
	searchField.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			apply();
		}
	});
	if (!onPhone()) {
		/* there the keyboard would cover the values to tick */
		searchField.focus();
	}
}
/** The single values to tick, and the field that searches them: what it finds is what is ticked. */
function valueChoice(uniques: Uniques): { searchField: HTMLInputElement; list: HTMLElement; chosen: Map<string, boolean> } {
	const keep = uniques.keep && new Set(uniques.keep.map(value => value.toLowerCase()));
	const chosen = new Map(uniques.list.map(([value]) => [value, !keep || keep.has(value.toLowerCase())]));
	const list = el('div', { class: 'values' });
	const searchField = el('input', { class: 'field', placeholder: t('ui.search'), spellcheck: false });
	const allBox = el('input', { type: 'checkbox' });
	let seen = uniques.list;
	const markAll = () => {
		allBox.checked = seen.every(([value]) => chosen.get(value));
		allBox.indeterminate = !allBox.checked && seen.some(([value]) => chosen.get(value));
	};
	const draw = () => {
		const searched = searchField.value.toLowerCase();
		seen = uniques.list.filter(([value]) => value.toLowerCase().includes(searched));
		markAll();
		list.replaceChildren(
			el('label', {}, allBox, el('span', {}, t('sheet.all'))),
			...seen.slice(0, 1500).map(([value, count]) =>
				el(
					'label',
					{},
					el('input', {
						type: 'checkbox',
						checked: chosen.get(value),
						onchange: (event: Event) => {
							chosen.set(value, (event.target as HTMLInputElement).checked);
							markAll();
						},
					}),
					el('span', {}, value || t('sheet.blank')),
					el('span', {}, String(count)),
				),
			),
		);
	};
	allBox.onchange = () => {
		seen.forEach(([value]) => chosen.set(value, allBox.checked));
		draw();
	};
	searchField.oninput = () => {
		if (searchField.value) {
			const searched = searchField.value.toLowerCase();
			uniques.list.forEach(([value]) => chosen.set(value, value.toLowerCase().includes(searched)));
		} else {
			uniques.list.forEach(([value]) => chosen.set(value, !keep || keep.has(value.toLowerCase())));
		}
		draw();
	};
	draw();
	return { searchField, list, chosen };
}
