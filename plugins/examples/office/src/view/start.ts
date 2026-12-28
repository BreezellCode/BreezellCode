import { kindOf } from '../core/kinds';
import { command, el, reportProblem, icon, Start, start, style, t, call } from './kit';
import css from './start.css';

interface File {
	path: string;
	name: string;
	folder: string;
}
interface LostFile {
	id: string;
	name: string;
	at: number;
}
/** The kinds of files that Office can open here, and those it was chosen for. */
interface Kinds {
	kinds: { id: string; title: string; extensions: string[] }[];
	chosen: string[];
}
interface Overview {
	recent: File[];
	lost: LostFile[];
	kinds: Kinds;
}

const SIGN = { sheet: 'spreadsheet', document: 'document', slides: 'presentation', pdf: 'pdf', picture: 'picture' };
const bigButton = (name: string, text: string, onPress: () => void): HTMLElement =>
	el('button', { class: 'big', onclick: onPress }, icon(name), el('span', {}, text));
const fileIcon = (name: string): HTMLElement => el('img', { src: `/media/file-${name}.png`, alt: '' });
const fileButton = (name: string, about: string, onPress: () => void): HTMLElement =>
	el(
		'button',
		{ class: 'file', title: about, onclick: onPress },
		fileIcon(SIGN[kindOf(name) ?? 'document']),
		el('span', { class: 'name' }, name),
		el('span', { class: 'about' }, about),
	);
const sectionTitle = (key: string, ...more: HTMLElement[]): HTMLElement => el('div', { class: 'title' }, el('h2', {}, t(key)), ...more);
const quietText = (key: string): HTMLElement => el('p', { class: 'quiet-text' }, t(key));

/** Files with edits that were never saved. */
function lostFiles(lost: LostFile[], language: string): HTMLElement {
	const dateFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
	return el(
		'section',
		{},
		sectionTitle('start.lost'),
		...lost.map(file => fileButton(file.name, dateFormat.format(file.at), () => void call('openLost', file).catch(reportProblem))),
	);
}
function recentFiles(recent: File[]): HTMLElement {
	if (!recent.length) {
		return el('section', {}, sectionTitle('start.recent'), quietText('start.none'));
	}
	const forget = (event: Event) => {
		const section = (event.target as HTMLElement).closest('section')!;
		void call('forgetRecent')
			.then(() => section.replaceChildren(sectionTitle('start.recent'), quietText('start.none')))
			.catch(reportProblem);
	};
	return el(
		'section',
		{},
		sectionTitle('start.recent', el('button', { class: 'link', onclick: forget }, t('start.forget'))),
		...recent.map(file => fileButton(file.name, file.folder, () => void call('openRecent', file.path).catch(reportProblem))),
	);
}
/** Which kinds of files the system opens with this program. */
function systemKinds({ kinds, chosen }: Kinds): HTMLElement {
	const boxes = kinds.map(kind =>
		el('input', {
			type: 'checkbox',
			checked: chosen.includes(kind.id),
			onchange: () => {
				applyButton.disabled = false;
			},
		}),
	);
	const apply = () => {
		applyButton.disabled = true;
		void call<boolean>(
			'kinds',
			kinds.filter((_, index) => boxes[index].checked).map(kind => kind.id),
		).then(done => {
			if (!done) {
				applyButton.disabled = false;
			}
		}, reportProblem);
	};
	const applyButton = el('button', { class: 'do', disabled: true, onclick: apply }, t('start.apply'));
	return el(
		'section',
		{},
		sectionTitle('start.system'),
		quietText('start.systemWhy'),
		...kinds.map((kind, index) =>
			el(
				'label',
				{ class: 'kind' },
				boxes[index],
				fileIcon(kind.id),
				el('span', {}, kind.title),
				el('span', { class: 'about' }, kind.extensions.map(extension => `.${extension}`).join(' ')),
			),
		),
		el('div', { class: 'row' }, applyButton),
	);
}

/** Where a window without a file begins: new files, the last ones, and what the system opens here. */
void start<Overview>('start', (page: Start<Overview>) => {
	style(css);
	const { recent, lost, kinds } = page.overview;
	document.body.append(
		el(
			'main',
			{ class: 'start' },
			el(
				'div',
				{ class: 'bigs' },
				bigButton('table', t('start.newSheet'), () => command('office.newSheet')),
				bigButton('page', t('start.newDocument'), () => command('office.newDocument')),
				bigButton('play', t('start.newSlides'), () => command('office.newSlides')),
				bigButton('open', t('start.open'), () => command('office.openFile')),
			),
			lost.length ? lostFiles(lost, page.lang) : undefined,
			recentFiles(recent),
			kinds.kinds.length ? systemKinds(kinds) : undefined,
		),
	);
});
