import { kindOf } from '../core/kinds';
import type { OpenOffice, PhoneApp, PhoneTheme } from './app';
import { host } from './host';
import { setWorkers } from './node/threads';
import { oldCss } from './old-css';
import { fillOldEngine } from './old-engine';

/*
 * The first script of a page on a phone. The app gives it the file; then it dresses the page as an
 * editor does and brings in the script of the file's kind.
 */

declare global {
	interface Window {
		openOffice: OpenOffice;
		/** What the page's scripts take from the app, too. */ officeApp: PhoneApp;
		acquireVsCodeApi: () => unknown;
		/** What the way back closes in the page; `false`: nothing is open. */ officeBack?: () => boolean;
		/** Changes a stylesheet into one that this engine knows. */ officeCss?: (css: string) => string;
	}
}

function dress({ dark, colors }: PhoneTheme): void {
	const { style } = document.documentElement;
	for (const [name, color] of Object.entries(colors)) {
		style.setProperty(`--vscode-${name}`, color);
	}
	style.colorScheme = dark ? 'dark' : 'light';
	/* last: the page reads the colours again when the class is another one */
	document.body.className = `${dark ? 'vscode-dark' : 'vscode-light'} alone phone`;
	document.body.dataset.vscodeThemeId = JSON.stringify(colors);
}

window.openOffice = app => {
	fillOldEngine();
	window.officeApp = app;
	globalThis.officePdfFiles = app.pdfFiles;
	window.officeCss = oldCss();
	setWorkers(app.worker);
	dress(app.theme);
	const { port1: forPage, port2: forHost } = new MessageChannel();
	let state: unknown = null;
	window.acquireVsCodeApi = () => ({
		postMessage: (message: unknown) => forPage.postMessage(message),
		getState: () => state,
		setState: (given: unknown) => {
			state = given;
		},
	});
	forPage.onmessage = ({ data }) => dispatchEvent(new MessageEvent('message', { data }));
	const page = host(app, forHost);
	const kind = kindOf(app.path);
	if (kind) {
		const script = document.createElement('script');
		script.src = app.page(kind);
		if (kind === 'pdf') {
			script.type = 'module';
		}
		document.body.append(script);
	}
	return { ...page, theme: dress, back: () => window.officeBack?.() ?? false };
};
