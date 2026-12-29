import type { Abilities } from '../host/around';
import css from './kit.css';
import phoneCss from './kit-phone.css';
import { onHold, onPhone, type Point } from './touch';

declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): unknown; setState(s: unknown): void };
export const hostApi = acquireVsCodeApi();
/** The file that this page has: said with everything, because the host may have the next one already. */
let ownUri: string | undefined;
const pendingCalls = new Map<number, { ok(v: unknown): void; no(e: Failed): void }>();
let next = 1;
const nonce = document.body.dataset.nonce ?? '';
export class Failed extends Error {
	constructor(
		readonly key: string,
		text: string,
	) {
		super(text);
	}
}
/** Asks the extension; its answer comes from the file's worker. */
const sentEdits = new Set<Promise<unknown>>();
/** Edits on their way to the extension; saving waits for them, for it looks only at what is there. */
export const sentEditsDone = (): Promise<unknown> | undefined => (sentEdits.size ? Promise.allSettled([...sentEdits]) : undefined);
export function call<T>(method: string, argument?: unknown, question?: string): Promise<T> {
	const id = next++;
	const answer = new Promise<T>((resolve, reject) => {
		pendingCalls.set(id, { ok: resolve as (value: unknown) => void, no: reject });
		hostApi.postMessage({ id, m: method, a: argument, q: question, of: ownUri });
	});
	if (method === 'run') {
		sentEdits.add(answer);
		const forget = () => sentEdits.delete(answer);
		answer.then(forget, forget);
	}
	return answer;
}
export const ask = <T>(question: string, argument?: unknown): Promise<T> => call<T>('ask', argument, question);
export const tell = (method: string, argument?: unknown): void => hostApi.postMessage({ m: method, a: argument, of: ownUri });
export const command = (...args: unknown[]): void => tell('command', args);
export interface Changed {
	m: 'changed';
	by: 'user' | 'ai' | 'undo' | 'disk' | 'saved';
	at?: unknown;
	mine?: boolean;
	/** The file on disk is another one than the one with the user's unsaved changes. */ conflict?: boolean;
}
let changeListener: (change: Changed) => void = () => {};
export const onChanged = (listener: (change: Changed) => void): void => {
	changeListener = listener;
};
window.addEventListener('message', event => {
	const message = event.data as {
		id?: number;
		v?: unknown;
		e?: { key: string; text: string; words?: Record<string, string> };
		m?: string;
	};
	if (message.id !== undefined) {
		const pending = pendingCalls.get(message.id);
		pendingCalls.delete(message.id);
		if (message.e) {
			if (message.e.words) {
				words = message.e.words;
			}
			pending?.no(new Failed(message.e.key, message.e.text));
		} else {
			pending?.ok(message.v);
		}
	} else if (message.m === 'changed') {
		changeListener(message as Changed);
	} else if (message.m === 'again') {
		/* the editor has the next file for this page; a window of its own says it in `alone/page.ts` */
		dispatchEvent(new Event('office-again', { cancelable: true }));
	} else if (message.m === 'refer') {
		askInChat();
	} else if (message.m === 'print') {
		printPage();
	} else if (message.m === 'edited') {
		showEdited((message as { on?: boolean }).on!);
	} else if (message.m === 'make') {
		const { no, what, a: argument } = message as unknown as { no: number; what: string; a: unknown };
		void (async () => makers.get(what)!(argument))().then(
			value => tell('made', { no, v: value }),
			error => tell('made', { no, e: error instanceof Error ? error.message : String(error) }),
		);
	}
});
const makers = new Map<string, (argument: unknown) => unknown>();
/** Something that only a page can make and the extension asks for. */
export const onMake = (what: string, maker: (a: unknown) => unknown): void => {
	makers.set(what, maker);
};
/** How a page sends what is still being typed: its window asks for this before it closes. */
export const onSettle = (settle: () => unknown): void =>
	onMake('settle', async () => {
		await settle();
		await sentEditsDone();
	});

export interface Picked {
	/** How people call it. */ label: string;
	/** How the worker finds it. */ query: unknown;
}
let askForPicked: () => Picked | undefined | Promise<Picked | undefined> = () => undefined;
/** How this page says what is selected; nothing: the whole file. What is still being typed goes in first. */
export const onAsk = (getPicked: typeof askForPicked): void => {
	askForPicked = getPicked;
};
/** The file, or what is selected in it, as a reference in Breezell's message box. */
export const askInChat = (): void => {
	void (async () => tell('refer', await askForPicked()))().catch(reportProblem);
};
/** The same for a menu; nothing where there is no conversation. */
export const askItems = (): Item[] =>
	can.ask ? [{ text: t('ui.askInChat'), icon: 'chat', key: keyText('Ctrl+L'), act: askInChat }] : [];
/** The same for a bar. */
export const askTool = (): HTMLButtonElement =>
	tool('chat', `${t('ui.askInChatWhy')} (${keyText('Ctrl+L')})`, askInChat, { text: t('ui.askInChat'), class: 'chat' });

/** Something to print: pages with sizes of their own, in points. Nothing in it may come from elsewhere: pictures and fonts are `data:` addresses, and no script runs. */
export interface PrintJob {
	title: string;
	css: string;
	pages: { width: number; height: number; html: string }[];
}
let printPage: () => void = () => {};
let canPrint = false;
let savePdf: (() => void) | undefined;
/** How this page prints; also when it is asked for from outside the page (Ctrl+P of a window without the editor). */
export const onPrint = (
	printNow: () => void | Promise<void>,
	/** The same as a PDF file, for the menu of the file. */ saveAsPdf?: () => void | Promise<void>,
): void => {
	const guarded = (work: () => void | Promise<void>) => () => {
		void (async () => work())().catch(reportProblem);
	};
	canPrint = true;
	printPage = guarded(printNow);
	savePdf = saveAsPdf && guarded(saveAsPdf);
};
const printHtml = (job: PrintJob): string => {
	const sizes = [...new Set(job.pages.map(page => `${+page.width.toFixed(2)}x${+page.height.toFixed(2)}`))];
	const sizeIndexOf = (page: { width: number; height: number }) => sizes.indexOf(`${+page.width.toFixed(2)}x${+page.height.toFixed(2)}`);
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${job.title.replace(/[&<]/g, char => (char === '&' ? '&amp;' : '&lt;'))}</title><style>html,body{margin:0;padding:0;background:#fff;color:#000;-webkit-print-color-adjust:exact;print-color-adjust:exact}.paper{position:relative;overflow:hidden;break-after:page;break-inside:avoid}.paper:last-child{break-after:auto}${sizes
		.map((size, index) => {
			const [width, height] = size.split('x');
			return `@page p${index}{size:${width}pt ${height}pt;margin:0}.p${index}{page:p${index};width:${width}pt;height:${height}pt}`;
		})
		.join(
			'',
		)}${job.css}</style></head><body>${job.pages.map(page => `<div class="paper p${sizeIndexOf(page)}">${page.html}</div>`).join('')}</body></html>`;
};
const printRequest = (job: PrintJob) => ({
	title: job.title,
	html: printHtml(job),
	page: job.pages[0] && { width: job.pages[0].width, height: job.pages[0].height },
});
/** The system's print dialog for these pages. */
export const print = (job: PrintJob): Promise<void> => call('print', printRequest(job));
/** These pages as a PDF. */
export const pdfOf = (job: PrintJob): Promise<Uint8Array> => call('pdf', printRequest(job));

export interface Start<T> {
	overview: T;
	/** A window of its own, opened by the system: there is no editor around it. */ alone: boolean;
	/** On a phone, in the app. */ phone: boolean;
	/** Who is signed in there. */ person?: string;
	can: Abilities;
	/** Unsaved edits were brought back. */ cameBack?: boolean;
	/** It has a password. */ locked?: boolean;
	/** An old format: saved as a new file with this name. */ newer?: string;
	/** Never saved. */ untitled?: boolean;
	name: string;
	words: Record<string, string>;
	lang: string;
	readonly: boolean;
	conflict: boolean;
	mac: boolean;
	key: string;
	uri: string;
	/** Which state of the file on disk it is. */ mark: string;
}
let words: Record<string, string> = {};
let alone = false;
export let mac = false;
export const t = (key: string, ...values: (string | number)[]): string =>
	(words[key] ?? key).replace(/\{(\d)\}/g, (_, index) => String(values[+index] ?? ''));
export function style(text: string): void {
	const styleElement = document.createElement('style');
	styleElement.nonce = nonce;
	/* an engine of some years ago gets it in words that it knows */
	styleElement.textContent = (window as { officeCss?: (css: string) => string }).officeCss?.(text) ?? text;
	document.head.append(styleElement);
}
export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
type Child = Node | string | undefined | false;
/** Where the keyboard goes in this page. Only when the person is in the page, or once they come to it: a file that the agent opens must not take what is being typed elsewhere. */
export function focusOnEntry(focusTarget: () => void): void {
	if (onPhone()) {
		/* the keyboard would come up and cover half of the file */
		return;
	}
	if (document.hasFocus()) {
		focusTarget();
	}
	window.addEventListener('focus', () => {
		if (!document.activeElement || document.activeElement === document.body) {
			focusTarget();
		}
	});
}
/** Attributes whose `false` says something: left out, they mean what the browser or the element around thinks. */
const SAYS_FALSE = /^(?:spellcheck|draggable|contenteditable|aria-.+)$/i;
export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attributes: Record<string, unknown> = {},
	...children: Child[]
): HTMLElementTagNameMap[K] {
	const element = document.createElement(tag);
	for (const [name, value] of Object.entries(attributes)) {
		if (value === undefined || (value === false && !SAYS_FALSE.test(name))) {
			continue;
		}
		if (name.startsWith('on')) {
			element.addEventListener(name.slice(2), value as EventListener);
		} else if (name === 'class') {
			element.className = String(value);
		} else if (name in element && name !== 'style') {
			(element as unknown as Record<string, unknown>)[name] = value;
		} else {
			element.setAttribute(name, value === true && !SAYS_FALSE.test(name) ? '' : String(value));
		}
	}
	for (const child of children) {
		if (child) {
			element.append(child);
		}
	}
	return element;
}

/** What the place around the page can do; known before the page is built. */
export let can: Abilities = { ask: true, print: true, pdf: true };
/** Shows the page when the file is ready, or says why it cannot be shown. */
let begun = false;
export async function start<T>(kind: string, build: (s: Start<T>) => void | Promise<void>): Promise<void> {
	if (!begun) {
		begun = true;
		style(css);
		if (onPhone()) {
			style(phoneCss);
			(window as { officeBack?: () => boolean }).officeBack = goBack;
			onHold(document.body, target => !!namedOnlyByTitle(target), (at, target) => showName(namedOnlyByTitle(target)!, at));
		}
		readTheme();
		addEventListener(
			'keydown',
			event => {
				if (can.ask && hasMainKey(event) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'l') {
					/* Breezell's own key, which would add the file without what is selected in it */ event.preventDefault();
					event.stopPropagation();
					askInChat();
				}
			},
			true,
		);
	}
	const showWaiting = setTimeout(() => {
		document.body.append(el('div', { class: 'state', id: 'state' }, el('p', { class: 'quiet-text' }, '…')));
	}, 400);
	try {
		const startInfo = await call<Start<T>>('start');
		ownUri = startInfo.uri;
		words = startInfo.words;
		mac = startInfo.mac;
		alone = startInfo.alone;
		can = startInfo.can;
		document.documentElement.lang = startInfo.lang;
		clearTimeout(showWaiting);
		document.getElementById('state')?.remove();
		await build(startInfo);
		around(startInfo);
	} catch (error) {
		clearTimeout(showWaiting);
		if (error instanceof Failed && /^(needs|wrong)Password$/.test(error.key)) {
			askPassword(error, () => start(kind, build));
			return;
		}
		document.body.replaceChildren(
			el(
				'div',
				{ class: 'state' },
				el('p', { role: 'alert' }, error instanceof Error ? error.message : String(error)),
				onPhone()
					? undefined
					: document.body.classList.contains('alone')
					? el(
							'button',
							{ class: 'do quiet', onclick: () => command('office.openInEditor') },
							words['ui.openInEditor'] ?? 'Open in Breezell',
						)
					: kind === 'sheet' &&
							el(
								'button',
								{ class: 'do quiet', onclick: () => command('office.openAsText') },
								words['ui.openAsText'] ?? 'Open as text',
							),
			),
		);
		console.error(error);
	}
}
/** A file with a password shows nothing until it is given. */
function askPassword(failure: Failed, onOpened: () => void): void {
	const passwordField = el('input', { class: 'field', type: 'password', autocomplete: 'off', 'aria-label': failure.message });
	const openButton = el('button', { class: 'do', type: 'submit' }, t('ui.openIt'));
	const messageLine = el('p', { role: 'alert' }, failure.message);
	const box = el(
		'form',
		{
			class: 'state',
			onsubmit: (event: Event) => {
				event.preventDefault();
				openButton.disabled = true;
				call('unlock', passwordField.value).then(
					() => {
						box.remove();
						onOpened();
					},
					error => {
						openButton.disabled = false;
						messageLine.textContent = (error as Error).message;
						passwordField.select();
					},
				);
			},
		},
		icon('lock'),
		messageLine,
		el('div', { class: 'row' }, passwordField, openButton),
	);
	document.body.replaceChildren(...[...document.body.querySelectorAll('script')], box);
	passwordField.addEventListener('keydown', keepTypingInField);
	passwordField.focus();
}
/** The password that the file is saved with; an empty one takes it off. The file is saved at once. */
function setPassword(startInfo: Start<unknown>, anchor: HTMLElement): void {
	const passwordField = el('input', { class: 'field', type: 'password', autocomplete: 'new-password', 'aria-label': t('ui.password') });
	const repeatField = el('input', {
		class: 'field',
		type: 'password',
		autocomplete: 'new-password',
		'aria-label': t('ui.passwordAgain'),
	});
	const saveButton = el('button', { class: 'do', disabled: true, type: 'submit' }, t('ui.saveWith'));
	const checkMatch = () => {
		saveButton.disabled = !passwordField.value || passwordField.value !== repeatField.value;
	};
	const save = (password: string) => {
		close();
		void call('password', password).then(() => {
			startInfo.locked = !!password;
		}, reportProblem);
	};
	const box = el(
		'form',
		{
			class: 'panel lock',
			onsubmit: (event: Event) => {
				event.preventDefault();
				if (!saveButton.disabled) {
					save(passwordField.value);
				}
			},
		},
		el('div', {}, t(startInfo.locked ? 'ui.changePassword' : 'ui.setPassword')),
		el('p', { class: 'quiet-text' }, t('ui.passwordWhy')),
		el('label', {}, t('ui.password'), passwordField),
		el('label', {}, t('ui.passwordAgain'), repeatField),
		el(
			'div',
			{ class: 'row end' },
			startInfo.locked && el('button', { class: 'do quiet', type: 'button', onclick: () => save('') }, t('ui.noPassword')),
			el('button', { class: 'do quiet', type: 'button', onclick: () => close() }, t('ui.cancel')),
			saveButton,
		),
	);
	const close = openFloating(box, anchor);
	for (const field of [passwordField, repeatField]) {
		field.addEventListener('input', checkMatch);
		field.addEventListener('keydown', keepTypingInField);
	}
	passwordField.focus();
}
/** On a phone nobody has the key for it. */
let saveButton: HTMLButtonElement | undefined;
let edited = false;
let isWriting = false;
function showSave(): void {
	if (saveButton) {
		saveButton.disabled = !edited && !isWriting;
		saveButton.classList.toggle('edited', !saveButton.disabled);
	}
}
function showEdited(on: boolean): void {
	edited = on;
	showSave();
}
/** So long an edit may take to be on its way to the file once the typing has ended. */
const ON_ITS_WAY_MS = 300;
let writingEnds = 0;
/**
 * Something is being typed that the file hears of only later: it can be saved all the same. The finger
 * that comes down on Save ends the typing, and the button must still take it when it lifts.
 */
export function showWriting(on: boolean): void {
	clearTimeout(writingEnds);
	if (on) {
		writingEnds = 0;
		isWriting = true;
		showSave();
	} else if (isWriting) {
		const ends = (writingEnds = window.setTimeout(async () => {
			await sentEditsDone();
			if (ends === writingEnds) {
				isWriting = false;
				showSave();
			}
		}, ON_ITS_WAY_MS));
	}
}
/** What the way back closes, the last opened first: each says whether it was open. */
const ways: (() => boolean)[] = [];
export const onBack = (close: () => boolean): void => {
	ways.unshift(close);
};
const goBack = (): boolean => {
	if (floating()) {
		layers.at(-1)!.close();
		return true;
	}
	return ways.some(close => close());
};
/** What belongs to the file as a whole: a menu at the front of the bar, and word of edits that were brought back. */
function around(startInfo: Start<unknown>): void {
	const bar = document.querySelector('.bar');
	if (!bar) {
		return;
	}
	const fileButton = tool('menu', t('ui.file'), () => menu(fileItems(startInfo, fileButton), fileButton), { menu: true });
	if (startInfo.phone) {
		/* always in reach, while the rest of the bar goes under a finger */
		saveButton = tool('save', t('ui.save'), () => command('workbench.action.files.save'), { class: 'save' });
		saveButton.hidden = startInfo.readonly;
		showEdited(edited || startInfo.cameBack === true);
		bar.prepend(el('div', { class: 'lead' }, fileButton, saveButton));
	} else {
		bar.prepend(fileButton, divider());
	}
	if (startInfo.cameBack || startInfo.newer) {
		const notes = new Notes(bar.nextElementSibling as HTMLElement);
		if (startInfo.cameBack) {
			notes.show('back', t('ui.cameBack'), [
				[
					t('ui.discard'),
					() => {
						notes.hide('back');
						void call('reload').catch(reportProblem);
					},
				],
			]);
		}
		if (startInfo.newer) {
			notes.show('old', t('ui.oldFormat', startInfo.newer), []);
		}
	}
}
/** What can be done with the whole file. A window of its own has what the editor offers elsewhere, too. */
function fileItems(startInfo: Start<unknown>, button: HTMLElement): Item[] {
	const save = 'workbench.action.files.save';
	const lockable = /\.(xls[xm]|xlt[xm]|doc[xm]|dot[xm]|pp[ts][xm]|pot[xm])$/i.test(startInfo.name) && !startInfo.readonly;
	const hasWindow = startInfo.alone && !startInfo.phone;
	const items: (Item | false | undefined)[] = [
		hasWindow && { text: t('ui.new'), icon: 'plus', key: keyText('Ctrl+N'), act: () => command('office.newWindow') },
		hasWindow && { text: t('ui.open'), icon: 'open', key: keyText('Ctrl+O'), act: () => command('office.openFile') },
		hasWindow && '-',
		startInfo.alone && {
			text: t('ui.save'),
			icon: 'save',
			key: keyText('Ctrl+S'),
			act: () => command(save),
			off: startInfo.readonly,
		},
		{ text: t('ui.saveAs'), act: () => command(`${save}As`) },
		'-',
		can.print && {
			text: t('ui.print'),
			icon: 'print',
			key: startInfo.alone ? keyText('Ctrl+P') : undefined,
			act: printPage,
			off: !canPrint,
		},
		can.pdf && savePdf && { text: t('ui.savePdf'), icon: 'page', act: savePdf },
		lockable && {
			text: t(startInfo.locked ? 'ui.changePassword' : 'ui.setPassword'),
			icon: 'lock',
			act: () => setPassword(startInfo, button),
		},
		'-',
		hasWindow && {
			text: t('ui.openInEditor'),
			icon: 'window',
			act: () => command('office.openInEditor'),
			off: startInfo.untitled,
		},
		!startInfo.untitled && !startInfo.phone && { text: t('ui.reveal'), act: () => void call('reveal').catch(reportProblem) },
		!startInfo.phone && { text: t('ui.fromSystem'), act: () => command('office.fromSystem') },
	];
	return items.filter(item => !!item);
}
export const reportProblem = (error: unknown): void => tell('problem', error instanceof Error ? error.message : String(error));

const ICON_PATHS: Record<string, string> = {
	chart: 'M2.500 2.500v11h11M5.500 11V8M8.500 11V5M11.500 11V7',
	columns: 'M2 13.500h12M3.500 13V8M6.500 13V4M9.500 13V6.500M12.500 13V3',
	bars: 'M2.500 2v12M3 3.500h5M3 6.500h9M3 9.500h6.500M3 12.500h10',
	lines: 'M2.500 2.500v11h11M4.500 10.500l3-4 2.500 2 3.500-5',
	areas: 'M2.500 13.500h11V6l-3.500-2-3.500 4-4-1.500z',
	pie: 'M8 2.500A5.500 5.500 0 1 0 13.500 8H8zM10 2.500A5 5 0 0 1 13.500 6H10z',
	ring: 'M8 2.500a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11zM8 5.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM8 2.500v3M10.200 9.300l2.500 1.500',
	dots: 'M2.500 2.500v11h11M5.500 10.500h.01M7 7.500h.01M9.500 9h.01M10.500 5.500h.01M12.500 4h.01',
	bubbles:
		'M5.500 12a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM10.500 7.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM12 12.500a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
	radar: 'M8 2l6 4.500-2.300 7H4.300L2 6.500zM8 5l3 2.500-1 3.500H6L5 7.500z',
	undo: 'M6 3 3 6l3 3M3 6h6a4 4 0 0 1 0 8H6',
	redo: 'M10 3l3 3-3 3M13 6H7a4 4 0 0 0 0 8h3',
	bold: 'M5 3h4a2.5 2.5 0 0 1 0 5H5zM5 8h5a2.5 2.5 0 0 1 0 5H5z',
	italic: 'M7 3h5M4 13h5M9.500 3l-3 10',
	underline: 'M5 3v5a3 3 0 0 0 6 0V3M4 14h8',
	strike: 'M3 8h10M11 5c0-1.200-1.300-2-3-2S5 3.800 5 5c0 .7.4 1.200 1 1.600M5 11c0 1.200 1.300 2 3 2s3-.8 3-2c0-.5-.2-.9-.500-1.300',
	ink: 'M4 12 8 3l4 9M5.500 9h5',
	fill: 'M3 8.500 8 3.500l4.500 4.500L8 12.500zM6 2l2 1.500M13.500 10.500c.8 1 1 1.500 1 2a1 1 0 0 1-2 0c0-.5.2-1 1-2',
	borders: 'M2.500 2.500h11v11h-11zM8 2.500v11M2.500 8h11',
	left: 'M2 3h12M2 6.500h7M2 10h12M2 13.500h7',
	center: 'M2 3h12M4.500 6.500h7M2 10h12M4.500 13.500h7',
	right: 'M2 3h12M7 6.500h7M2 10h12M7 13.500h7',
	justify: 'M2 3h12M2 6.500h12M2 10h12M2 13.500h12',
	wrap: 'M2 3h12M2 8h9.500a2 2 0 0 1 0 4H8M9.500 10.500 8 12l1.500 1.500M2 13h3',
	merge: 'M2 3h12v10H2zM5 8h6M6.500 6.500 5 8l1.500 1.500M9.500 6.500 11 8l-1.500 1.500',
	percent: 'M4 12l8-8M4.500 6a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM11.500 13a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3z',
	comma: 'M4 5h.01M8 5h.01M12 5h.01M8.500 9c.5 1.500 0 3-1.500 4',
	more0: 'M3 11h.01M5 5.500v3a1.500 1.500 0 0 0 3 0v-3a1.500 1.500 0 0 0-3 0zM10 11h4M12.500 9.500 14 11l-1.500 1.500',
	less0: 'M3 11h.01M5 5.500v3a1.500 1.500 0 0 0 3 0v-3a1.500 1.500 0 0 0-3 0zM14 11h-4M11.500 9.500 10 11l1.500 1.500',
	sortUp: 'M4 13V3M2 5l2-2 2 2M8 4h2M8 8h4M8 12h6',
	sortDown: 'M4 3v10M2 11l2 2 2-2M8 4h6M8 8h4M8 12h2',
	filter: 'M2 3h12L9.500 8.500V13l-3-1.500v-3z',
	freeze: 'M2.500 2.500h11v11h-11zM2.500 6h11M6 2.500v11',
	sum: 'M12 4.500V3H4l4.500 5L4 13h8v-1.500',
	find: 'M7 11.500a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9zM10.500 10.500 14 14',
	rows: 'M2.500 3h11v3.500h-11zM2.500 9.500h11V13h-11z',
	chat: 'M2.500 3h11v8H7l-3 2.500V11H2.500zM5.500 6h5M5.500 8.500h3',
	window: 'M9 2.500h4.500V7M13.500 2.500 8 8M12 9.500v4H2.500V4h4',
	plus: 'M8 3v10M3 8h10',
	close: 'M4 4l8 8M12 4l-8 8',
	up: 'M4 10l4-4 4 4',
	down: 'M4 6l4 4 4-4',
	prev: 'M10 4 6 8l4 4',
	next: 'M6 4l4 4-4 4',
	cut: 'M5 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM11 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 9.500 11 2M10 9.500 5 2',
	copy: 'M5.500 5.500h8v8h-8zM3.500 10.500h-1v-8h8v1',
	paste: 'M5 3.500H3v10h10v-10h-2M5.500 2h5v3h-5z',
	trash: 'M3 4.500h10M6 4.500V3h4v1.500M4.500 4.500l.5 9h6l.5-9',
	brush: 'M3 3h9v3H3zM12 4.500h1.500V8H8v2.500M7 10.500h2V14H7z',
	list: 'M6 4h8M6 8h8M6 12h8M2.500 4h.01M2.500 8h.01M2.500 12h.01',
	numbers: 'M6.500 4H14M6.500 8H14M6.500 12H14M2.500 3l1-.5v3M2.300 10h1.700l-1.700 2.500H4',
	indent: 'M2 3h12M7 6.500h7M7 10h7M2 13.500h12M2 6.500 4 8.200 2 10',
	outdent: 'M2 3h12M7 6.500h7M7 10h7M2 13.500h12M4.500 6.500l-2 1.700 2 1.800',
	table: 'M2.500 3h11v10h-11zM2.500 6.500h11M2.500 10h11M7 3v10',
	picture: 'M2.500 3h11v10h-11zM2.500 11l3-3 2.500 2.500L10.500 8l3 3M6 6h.01',
	link: 'M7 9l2-2M6.500 5l1.500-1.500a2.500 2.500 0 0 1 3.500 3.500L10 8.500M9.500 11 8 12.500A2.500 2.500 0 0 1 4.500 9L6 7.500',
	page: 'M4 2h5l3 3v9H4zM9 2v3h3',
	comment: 'M2.500 3h11v8H7l-3 2.500V11H2.500z',
	menu: 'M2.500 4h11M2.500 8h11M2.500 12h11',
	open: 'M2 12.500v-9h4l1.500 1.500H13v2M2 12.500 4 7h10.500l-2 5.500z',
	save: 'M2.500 2.500h9l2 2v9h-11zM5 2.500v4h5v-4M5 13.500v-4h6v4',
	print: 'M4.500 6V2.500h7V6M4.500 11h-2V6h11v5h-2M4.500 9h7v4.500h-7z',
	lock: 'M4 7.500h8v6H4zM5.500 7.500V5a2.500 2.500 0 0 1 5 0v2.500',
	hand: 'M5 8V4a1 1 0 0 1 2 0v3M7 7V3a1 1 0 0 1 2 0v4M9 7V4a1 1 0 0 1 2 0v4M11 8V6a1 1 0 0 1 2 0v4c0 2.500-1.500 4-4 4S5.500 13 4.500 11L3 8.500a1 1 0 0 1 1.700-1L5 8',
	marker: 'M9.500 2.500l4 4-6 6H4l-.5-3.500zM2.500 14.500h11M8 4l4 4',
	pen: 'M10.500 2.500l3 3L6 13l-3.500.5L3 10z',
	text: 'M3 4V3h10v1M8 3v10M6 13h4',
	rotate: 'M12.500 6A5 5 0 1 0 13 9M13 3v3h-3',
	merge2: 'M3 2.500h4v5H3zM9 8.500h4v5H9zM5 7.500V11h4M7.500 9.500 9 11l-1.500 1.500',
	split: 'M3 8h10M5 5V2.500h6V5M5 11v2.500h6V11',
	fit: 'M2.500 5.500v-3h3M10.500 2.500h3v3M13.500 10.500v3h-3M5.500 13.500h-3v-3',
	side: 'M2.500 3h11v10h-11zM6 3v10',
	play: 'M5 3l8 5-8 5z',
	note: 'M3 3h10v7l-3 3H3zM10 13v-3h3',
	clear: 'M6 3h7M9.500 3 8 9M3 13h6M10 10l4 4M14 10l-4 4',
	hide: 'M2 8s2-4 6-4 6 4 6 4-2 4-6 4-6-4-6-4zM3 13 13 3',
	crop: 'M4.500 1.500v10h10M1.500 4.500h10v10',
	light: 'M8 5.200a2.800 2.800 0 1 0 0 5.600 2.800 2.800 0 0 0 0-5.600zM8 1.500v1.300M8 13.200v1.300M1.500 8h1.300M13.200 8h1.300M3.400 3.400l.9.9M11.700 11.700l.9.9M12.600 3.400l-.9.9M4.300 11.700l-.9.9',
	flip: 'M8 2v12M6 4.500v7H2zM10 4.500v7h4z',
	turnLeft: 'M3.500 6A5 5 0 1 1 3 9M3 3v3h3',
	info: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 7.300V11M8 5h.01',
	film: 'M2 10.500h12v3H2zM2.500 2.500h11v5h-11zM6 10.500v3M10 10.500v3',
	full: 'M9.500 2.500h4v4M6.500 13.500h-4v-4M13.500 2.500l-4 4M2.500 13.500l4-4',
	line: 'M3 13 13 3',
	arrow: 'M3 13 13 3M7 3h6v6',
	box: 'M2.500 3.500h11v9h-11z',
	ellipse: 'M8 3.500c3.300 0 6 2 6 4.500s-2.700 4.500-6 4.500S2 10.500 2 8s2.700-4.500 6-4.500z',
	mosaic: 'M2.500 2.500h11v11h-11zM6.200 2.500v11M9.800 2.500v11M2.500 6.200h11M2.500 9.800h11',
	blur: 'M8 2c2.500 3 4 5 4 7a4 4 0 0 1-8 0c0-2 1.500-4 4-7z',
	pointer: 'M4 2.500l8 5.500-3.700.8L6.500 12.500z',
	more: 'M3.500 8h.01M8 8h.01M12.500 8h.01',
	size: 'M2.500 2.500h7v7h-7zM11.500 6.500h2v7h-7v-2',
	minus: 'M3 8h10',
	swap: 'M3 5.500h9M10 3.500l2 2-2 2M13 10.500H4M6 8.500l-2 2 2 2',
	eye: 'M2 8s2-4 6-4 6 4 6 4-2 4-6 4-6-4-6-4zM8 6.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3z',
	reset: 'M2.800 4.500A6 6 0 1 1 2 8M2.500 2v3h3M8 5v3.300l2.300 1.400',
};
/** Icons that only one page has. */
export const icons = (paths: Record<string, string>): void => {
	Object.assign(ICON_PATHS, paths);
};
export function icon(name: string): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('aria-hidden', 'true');
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	for (const [attribute, value] of Object.entries({
		d: ICON_PATHS[name] ?? '',
		fill: name === 'play' ? 'currentColor' : 'none',
		stroke: 'currentColor',
		'stroke-width': '1.3',
		'stroke-linecap': 'round',
		'stroke-linejoin': 'round',
	})) {
		path.setAttribute(attribute, value);
	}
	svg.append(path);
	return svg;
}
const menuArrow = () => {
	const arrow = icon('down');
	arrow.setAttribute('class', 'more');
	return arrow;
};
/** A button of the bar. Pressing it leaves the caret where it is. */
export function tool(
	iconName: string,
	title: string,
	onPress: (event: MouseEvent) => void,
	options: { text?: string; menu?: boolean; class?: string } = {},
): HTMLButtonElement {
	const button = el(
		'button',
		{
			class: `tool ${options.class ?? ''} ${options.text ? 'words' : ''}`,
			title,
			'aria-label': title,
			type: 'button',
			onmousedown: (event: Event) => event.preventDefault(),
			onclick: onPress,
		},
		iconName && icon(iconName),
		options.text,
		options.menu && menuArrow(),
	);
	if (options.menu) {
		button.setAttribute('aria-haspopup', 'true');
	}
	button.hidden = (alone && iconName === 'window') || (!can.ask && iconName === 'chat');
	return button;
}
export const divider = (): HTMLElement => el('span', { class: 'rule' });

interface Layer {
	box: HTMLElement;
	behind?: HTMLElement;
	close: () => void;
}
/** What floats now: a menu or a panel, and above a panel the list that was opened from it. */
const layers: Layer[] = [];
/** Whether a menu or a panel is open, which the keys then belong to. */
export const floating = (): boolean => layers.length > 0;
/** A button that shows a picture alone: its name comes under a resting mouse, and by a finger that stays. */
const namedOnlyByTitle = (target: HTMLElement): HTMLElement | undefined => {
	const button = target.closest<HTMLElement>('button[title]');
	return button && !button.textContent!.trim() ? button : undefined;
};
const NAME_SHOWN_MS = 1800;
function showName(button: HTMLElement, { x }: Point): void {
	document.querySelector('.name-of')?.remove();
	const name = el('div', { class: 'name-of', role: 'status' }, button.title);
	document.body.append(name);
	const { top, bottom } = button.getBoundingClientRect();
	name.style.left = `${Math.max(8, Math.min(x - name.offsetWidth / 2, innerWidth - name.offsetWidth - 8))}px`;
	name.style.top = `${bottom + 8 + name.offsetHeight < innerHeight ? bottom + 8 : top - 8 - name.offsetHeight}px`;
	setTimeout(() => name.remove(), NAME_SHOWN_MS);
}
/** Something that floats by a button or at a point until it is used or left. */
export function openFloating(box: HTMLElement, anchor: { x: number; y: number } | HTMLElement, onClose?: () => void): () => void {
	const under = layers.findIndex(layer => anchor instanceof HTMLElement && layer.box.contains(anchor));
	layers[under + 1]?.close();
	/* a finger beside it only closes it: nothing under it is pressed */
	const behind = onPhone() ? el('div', { class: 'behind', onclick: () => close() }) : undefined;
	document.body.append(...(behind ? [behind, box] : [box]));
	const anchorRect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : undefined;
	const x = anchorRect ? anchorRect.left : (anchor as { x: number }).x;
	const y = anchorRect ? anchorRect.bottom + 2 : (anchor as { y: number }).y;
	const width = box.offsetWidth;
	const height = box.offsetHeight;
	box.style.left = `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`;
	box.style.top = `${y + height > innerHeight - 4 ? Math.max(4, (anchorRect ? anchorRect.top - 2 : y) - height) : y}px`;
	const closeIfOutside = (event: Event) => {
		const target = event.target as Node;
		if (!layers.slice(layers.indexOf(layer)).some(one => one.box.contains(target) || one.behind === target)) {
			close();
		}
	};
	const closeOnEscape = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && !event.isComposing && layers.at(-1) === layer) {
			event.stopPropagation();
			event.preventDefault();
			close();
		}
	};
	const close = () => {
		const at = layers.indexOf(layer);
		if (at < 0) {
			return;
		}
		layers[at + 1]?.close();
		layers.pop();
		box.remove();
		behind?.remove();
		removeEventListener('mousedown', closeIfOutside, true);
		removeEventListener('blur', close);
		removeEventListener('keydown', closeOnEscape, true);
		onClose?.();
	};
	const layer = { box, behind, close };
	layers.push(layer);
	setTimeout(() => {
		addEventListener('mousedown', closeIfOutside, true);
		addEventListener('blur', close);
	});
	addEventListener('keydown', closeOnEscape, true);
	return close;
}
export type Item = { text: string; icon?: string; key?: string; act: () => void; off?: boolean; on?: boolean } | '-';
const TYPED_TOGETHER_MS = 800;
/** Finds a row by the letters it begins with; the same letter again goes on to the next one. */
function rowFinder(): (key: string, rows: HTMLElement[], focused: number) => HTMLElement | undefined {
	let typed = '';
	let typedAt = 0;
	return (key, rows, focused) => {
		const now = Date.now();
		typed = (now - typedAt < TYPED_TOGETHER_MS ? typed : '') + key.toLowerCase();
		typedAt = now;
		if (!typed.trim()) {
			typed = '';
			return undefined;
		}
		const find = (start: string, from: number) =>
			[...rows.slice(from), ...rows.slice(0, from)].find(row => row.textContent!.toLowerCase().startsWith(start));
		return (
			find(typed, Math.max(0, focused + (typed.length > 1 ? 0 : 1))) ??
			(new Set(typed).size === 1 ? find(typed[0], focused + 1) : undefined)
		);
	};
}
/** A menu; with a `listName` it is the list of a drop-down, where the row that is on is the current one. */
export function menu(
	items: Item[],
	anchor: { x: number; y: number } | HTMLElement,
	onClose?: () => void,
	listName?: string,
): () => void {
	const isList = listName !== undefined;
	const box = el('div', isList ? { class: 'menu choices', role: 'listbox', 'aria-label': listName } : { class: 'menu', role: 'menu' });
	if (isList && anchor instanceof HTMLElement) {
		box.style.minWidth = `${anchor.offsetWidth}px`;
		const { top, bottom } = anchor.getBoundingClientRect();
		box.style.setProperty('--room', `${Math.max(top, innerHeight - bottom) - 6}px`);
	}
	const hasIcons = items.some(item => item !== '-' && item.icon);
	const findRow = rowFinder();
	let close = () => {};
	for (const item of items) {
		if (item === '-') {
			if (box.lastElementChild && box.lastElementChild.tagName !== 'HR') {
				box.append(el('hr'));
			}
			continue;
		}
		box.append(
			el(
				'button',
				{
					role: isList ? 'option' : 'menuitem',
					...(isList ? { 'aria-selected': String(!!item.on) } : {}),
					class: item.on ? 'on' : '',
					disabled: item.off,
					onclick: () => {
						close();
						item.act();
					},
				},
				/* a row without a picture keeps its place, so that all words begin at the same one */
				hasIcons && icon(item.icon ?? ''),
				item.text,
				item.key && el('span', { class: 'key' }, item.key),
			),
		);
	}
	if (box.lastElementChild?.tagName === 'HR') {
		box.lastElementChild.remove();
	}
	const rowsNow = () => [...box.querySelectorAll<HTMLElement>('button:not(:disabled)')];
	box.addEventListener('keydown', event => {
		if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
			return;
		}
		const rows = rowsNow();
		const focused = rows.indexOf(document.activeElement as HTMLElement);
		const places: Record<string, number> = { ArrowDown: focused + 1, ArrowUp: Math.max(focused, 0) - 1, Home: 0, End: -1 };
		if (event.key === 'Tab') {
			event.stopPropagation();
			if (isList) {
				rows[focused]?.click();
			}
			close();
			if (document.activeElement !== anchor) {
				event.preventDefault();
			}
			return;
		}
		const found = event.key in places ? rows.at(places[event.key] % rows.length) : event.key.length === 1 && findRow(event.key, rows, focused);
		if (found) {
			event.preventDefault();
			event.stopPropagation();
			found.focus();
		}
	});
	close = openFloating(box, anchor, onClose);
	((isList && box.querySelector<HTMLElement>('.on')) || rowsNow()[0])?.focus();
	return close;
}
/** What a drop-down offers: the value that is taken, and the words people read. */
export type Choices = readonly (readonly [value: string, name: string])[];
export type Picker = HTMLButtonElement & {
	/** Shows a value that was set elsewhere; it need not be one of the list. */
	show(value: string, name?: string): void;
};
/** A field that takes one thing of a list. With `back` it leaves the caret where it is, as the buttons of a bar do. */
export function picker(
	label: string,
	list: Choices,
	value: string,
	onPick: (value: string) => void,
	options: { class?: string; title?: string; back?: () => void; disabled?: boolean } = {},
): Picker {
	const { back } = options;
	const shown = el('span', { 'data-all': list.map(([, name]) => name).join('\n') });
	/* the press that closes the list does not open it again */
	let wasOpen = false;
	const button = el(
		'button',
		{
			class: options.class ?? 'pick',
			type: 'button',
			role: 'combobox',
			'aria-haspopup': 'listbox',
			'aria-expanded': 'false',
			'aria-label': label || undefined,
			title: options.title,
			disabled: options.disabled,
			onpointerdown: () => (wasOpen = button.getAttribute('aria-expanded') === 'true'),
			onmousedown: (event: Event) => back && event.preventDefault(),
			onclick: () => {
				if (!wasOpen) {
					open();
				}
				wasOpen = false;
			},
			onkeydown: (event: KeyboardEvent) => {
				if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
					event.preventDefault();
					event.stopPropagation();
					open();
				}
			},
		},
		shown,
		menuArrow(),
	);
	const show = (id: string, name = list.find(([one]) => one === id)?.[1] ?? id) => {
		button.value = id;
		shown.textContent = name;
	};
	const open = () => {
		const rows = [...list];
		const current = button.value;
		if (shown.textContent && !rows.some(([id]) => id === current)) {
			const larger = rows.findIndex(([id]) => Number(id) > Number(current));
			rows.splice(larger < 0 && Number(current) ? rows.length : Math.max(0, larger), 0, [current, shown.textContent]);
		}
		button.setAttribute('aria-expanded', 'true');
		menu(
			rows.map(([id, name]) => ({
				text: name,
				on: id === current,
				act: () => {
					if (id !== current) {
						show(id, name);
						onPick(id);
					}
				},
			})),
			button,
			() => {
				button.setAttribute('aria-expanded', 'false');
				(back ?? (() => button.focus()))();
			},
			label,
		);
	};
	show(value);
	return Object.assign(button, { show });
}
/** What the keys belong to while it has the focus. */
export const FIELDS = 'input, textarea, select, [role="combobox"]';
/** Asks for a line of text in a small panel. */
export function prompt(
	title: string,
	value: string,
	anchor: { x: number; y: number } | HTMLElement,
	onDone: (text: string) => void,
	onClose?: () => void,
): void {
	const field = el('input', { class: 'field', value, spellcheck: false, 'aria-label': title });
	const box = el(
		'div',
		{ class: 'panel' },
		el('div', {}, title),
		el('div', { class: 'row' }, field),
		el(
			'div',
			{ class: 'row end' },
			el('button', { class: 'do quiet', onclick: () => close() }, t('ui.cancel')),
			el('button', { class: 'do', onclick: () => finish() }, t('ui.ok')),
		),
	);
	const close = openFloating(box, anchor, onClose);
	const finish = () => {
		const text = field.value;
		close();
		onDone(text);
	};
	field.style.width = '220px';
	field.addEventListener('keydown', event => {
		keepTypingInField(event);
		if (event.key === 'Enter' && !event.isComposing) {
			/* or the key goes on into what has the focus next */ event.preventDefault();
			finish();
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			close();
		}
	});
	field.focus();
	field.select();
}
const SWATCHES =
	'#000000 #434343 #666666 #999999 #b7b7b7 #cccccc #d9d9d9 #efefef #f7f7f7 #ffffff #c00000 #ff0000 #ff9900 #ffff00 #92d050 #00b050 #00b0f0 #0070c0 #002060 #7030a0 #f4cccc #fce5cd #fff2cc #d9ead3 #d0e0e3 #c9daf8 #cfe2f3 #d9d2e9 #ead1dc #e6b8af #ea9999 #f9cb9c #ffe599 #b6d7a8 #a2c4c9 #a4c2f4 #9fc5e8 #b4a7d6 #d5a6bd #dd7e6b'.split(
		' ',
	);
export function colors(anchor: HTMLElement, noColorText: string, onPick: (color: string | null) => void, onClose?: () => void): void {
	let close = () => {};
	const colorField = el('input', {
		type: 'color',
		value: '#3b82f6',
		'aria-label': t('ui.otherColor'),
		onchange: () => {
			const color = colorField.value;
			close();
			onPick(color);
		},
	});
	colorField.style.cssText = 'width:36px;height:24px;padding:0;border:0;background:none';
	const box = el(
		'div',
		{ class: 'panel' },
		el(
			'button',
			{
				class: 'do quiet',
				onclick: () => {
					close();
					onPick(null);
				},
			},
			noColorText,
		),
		el(
			'div',
			{ class: 'swatches' },
			...SWATCHES.map(color => {
				const swatch = el('button', {
					title: color,
					'aria-label': color,
					onclick: () => {
						close();
						onPick(color);
					},
				});
				swatch.style.background = color;
				return swatch;
			}),
		),
		el('div', { class: 'row' }, colorField, el('span', { class: 'quiet-text' }, t('ui.otherColor'))),
	);
	close = openFloating(box, anchor, onClose);
}

/** A strip that comes just as somebody presses there was not meant: it may be what throws the edits away. */
const NOTICED_MS = 700;
/** A strip above the file that says something and offers what to do about it. */
export class Notes {
	private readonly shown = new Map<string, HTMLElement>();
	constructor(private readonly before: HTMLElement) {}
	show(id: string, text: string, actions: [string, () => void][], isWarning = false): void {
		this.hide(id);
		const cameAt = performance.now();
		const note = el(
			'div',
			{ class: `note ${isWarning ? 'warn' : ''}`, role: 'status' },
			el('span', { class: 'dot' }),
			el('span', {}, text),
			...actions.map(([label, onPress]) => el('button', { class: 'link', onclick: () => performance.now() - cameAt > NOTICED_MS && onPress() }, label)),
			el('span', { class: 'gap' }),
			el('button', { class: 'tool', title: t('ui.close'), 'aria-label': t('ui.close'), onclick: () => this.hide(id) }, icon('close')),
		);
		this.shown.set(id, note);
		this.before.before(note);
	}
	hide(id: string): void {
		this.shown.get(id)?.remove();
		this.shown.delete(id);
	}
	conflict(isConflict: boolean): void {
		if (isConflict) {
			this.show(
				'disk',
				t('ui.diskChanged'),
				[
					[
						t('ui.reload'),
						() => {
							this.hide('disk');
							void call('reload').catch(reportProblem);
						},
					],
					[
						t('ui.keepMine'),
						() => {
							this.hide('disk');
							tell('keepMine');
						},
					],
				],
				true,
			);
		} else {
			this.hide('disk');
		}
	}
}

const parseColor = (color: string): [number, number, number] | undefined => {
	const hexMatch = /^#([0-9a-f]{6})/i.exec(color);
	if (hexMatch) {
		return [0, 2, 4].map(offset => parseInt(hexMatch[1].slice(offset, offset + 2), 16)) as [number, number, number];
	}
	const rgbMatch = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(color);
	return rgbMatch ? [+rgbMatch[1], +rgbMatch[2], +rgbMatch[3]] : undefined;
};
const luminance = ([r, g, b]: [number, number, number]) => {
	const linear = (channel: number) => {
		channel /= 255;
		return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};
const readableColors = new Map<string, string>();
/** A colour of the file made readable on what is behind it: files are written for white paper, themes are dark too. */
export function readable(color: string, behind: string, minContrast = 2.6): string {
	const key = `${color}${behind}${minContrast}`;
	let result = readableColors.get(key);
	if (result !== undefined) {
		return result;
	}
	result = color;
	const colorRgb = parseColor(color);
	const behindRgb = parseColor(behind);
	if (colorRgb && behindRgb) {
		const colorLight = luminance(colorRgb);
		const behindLight = luminance(behindRgb);
		const isGrey = Math.max(...colorRgb) - Math.min(...colorRgb) < 24;
		if (isGrey && ((behindLight < 0.2 && colorLight < 0.06) || (behindLight > 0.7 && colorLight > 0.9))) {
			result = behindLight < 0.2 ? '#e4e4e4' : '#1f1f1f';
			readableColors.set(key, result);
			return result;
		}
		const ratio = (Math.max(colorLight, behindLight) + 0.05) / (Math.min(colorLight, behindLight) + 0.05);
		if (ratio < minContrast) {
			const lightens = behindLight < 0.35;
			let adjusted = colorRgb;
			for (let i = 1; i <= 10; i++) {
				adjusted = colorRgb.map(channel =>
					Math.round(lightens ? channel + ((255 - channel) * i) / 10 : channel * (1 - i / 10)),
				) as [number, number, number];
				const adjustedLight = luminance(adjusted);
				if ((Math.max(adjustedLight, behindLight) + 0.05) / (Math.min(adjustedLight, behindLight) + 0.05) >= 4.5) {
					break;
				}
			}
			result = `rgb(${adjusted.join(',')})`;
		}
	}
	if (readableColors.size > 5000) {
		readableColors.clear();
	}
	readableColors.set(key, result);
	return result;
}
export const readableInkOn = (fill: string): string => {
	const fillRgb = parseColor(fill);
	return fillRgb && luminance(fillRgb) < 0.3 ? '#ffffff' : '#1f1f1f';
};
export function readTheme(): Record<string, string> {
	const rootStyle = getComputedStyle(document.documentElement);
	const themeColor = (name: string, fallback: string) => rootStyle.getPropertyValue(`--vscode-${name}`).trim() || fallback;
	const isDark = !/vscode-(light|high-contrast-light)/.test(document.body.className);
	const accent =
		['focusBorder', 'textLink-foreground', 'button-background']
			.map(name => themeColor(name, ''))
			.find(color => color && !/^transparent$|^#(?:[0-9a-f]{6})?[0-3][0-9a-f]$|rgba\([^)]*,\s*0?(?:\.[0-4]\d*)?\)/i.test(color)) ??
		'#3794ff';
	document.documentElement.style.setProperty('--accent', accent);
	return {
		dark: isDark ? '1' : '',
		bg: themeColor('editor-background', isDark ? '#1e1e1e' : '#ffffff'),
		fg: themeColor('editor-foreground', isDark ? '#d4d4d4' : '#1f1f1f'),
		head: themeColor('editorWidget-background', isDark ? '#252526' : '#f3f3f3'),
		headFg: themeColor('descriptionForeground', isDark ? '#9d9d9d' : '#616161'),
		line: isDark ? '#ffffff1c' : '#0000001f',
		edge: themeColor('panel-border', isDark ? '#ffffff30' : '#00000030'),
		accent,
		pick: themeColor('editor-selectionBackground', '#264f78'),
		mark: themeColor('charts-green', '#2ea043'),
		link: themeColor('textLink-foreground', '#3794ff'),
		warn: themeColor('charts-orange', '#d18616'),
	};
}
export function onTheme(onChange: () => void): void {
	new MutationObserver(() => {
		readableColors.clear();
		onChange();
	}).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });
}
/** The keys with Ctrl, or Command on a Mac. */
export const hasMainKey = (event: KeyboardEvent | MouseEvent): boolean => (mac ? event.metaKey : event.ctrlKey);
/** Keys typed into a field stay there; the editor's own shortcuts, such as the command palette, go on to it. */
export const keepTypingInField = (event: KeyboardEvent): void => {
	if (hasMainKey(event) ? !event.shiftKey && /^[acvxyz]$/i.test(event.key) : !/^F\d/.test(event.key)) {
		event.stopPropagation();
	}
};
export const keyText = (key: string): string => (mac ? key.replace('Ctrl+', '⌘').replace('Shift+', '⇧').replace('Alt+', '⌥') : key);
