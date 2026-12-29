import { kindOf } from '../core/kinds';

/*
 * Goes before the page of the file in a window of its own: gives it what it has in the editor
 * (acquireVsCodeApi, the theme's classes) and the keys that are the editor's there.
 */

declare const breezell: {
	readonly file?: string;
	postMessage(m: unknown): Promise<boolean>;
	onMessage(f: (m: { m?: string; kind?: string }) => void): () => void;
};
const dress = (): void => {
	document.body.className = `${document.documentElement.dataset.breezellTheme ?? ''} alone`;
};
const tell = (name: string, argument?: unknown): void => {
	void breezell.postMessage({ m: name, a: argument });
};
const command = (name: string): void => tell('command', [name]);
dress();
addEventListener('breezelltheme', dress);
Object.assign(window, {
	acquireVsCodeApi: () => ({
		postMessage: (message: unknown) => void breezell.postMessage(message),
		getState: () => JSON.parse(sessionStorage.getItem('state') ?? 'null') as unknown,
		setState: (state: unknown) => sessionStorage.setItem('state', JSON.stringify(state)),
	}),
});

let shown = '';
const show = (kind: string): void => {
	if (shown) {
		return;
	}
	shown = kind;
	const script = document.createElement('script');
	script.src = `/dist/view/${kind}.js`;
	if (kind === 'pdf') {
		script.type = 'module';
	}
	document.body.append(script);
};
breezell.onMessage(message => {
	if (message?.m === 'page') {
		show(message.kind === 'none' ? 'start' : message.kind!);
	} else if (message?.m === 'again') {
		/* a page that can take the next file of its kind stays */
		if (message.kind === shown && !dispatchEvent(new Event('office-again', { cancelable: true }))) {
			return;
		}
		sessionStorage.clear();
		const url = new URL(location.href);
		url.searchParams.delete('__breezellFile');
		location.replace(url);
	} else {
		dispatchEvent(new MessageEvent('message', { data: message }));
	}
});
const kind = breezell.file && kindOf(breezell.file);
if (kind) {
	show(kind);
} else {
	tell('hello');
}

// What the page itself has no use for. Keys it took do not come here.
const mac = /Mac/.test(navigator.platform);
const KEYS: Record<string, () => void> = {
	s: () => command('workbench.action.files.save'),
	S: () => command('workbench.action.files.saveAs'),
	z: () => command('undo'),
	y: () => command('redo'),
	Z: () => command('redo'),
	o: () => command('office.openFile'),
	n: () => command('office.newWindow'),
	w: () => command('office.close'),
	p: () => dispatchEvent(new MessageEvent('message', { data: { m: 'print' } })),
};
addEventListener('keydown', event => {
	if (event.defaultPrevented || event.isComposing) {
		return;
	}
	if (event.key === 'F11' && !mac) {
		event.preventDefault();
		void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
		return;
	}
	if (!(mac ? event.metaKey : event.ctrlKey) || event.altKey) {
		return;
	}
	const typing = (event.target as HTMLElement).closest?.('input, textarea:not(.idle)');
	const action = KEYS[event.shiftKey ? event.key.toUpperCase() : event.key.toLowerCase()];
	if (!action || (typing && /^[zy]$/i.test(event.key))) {
		return;
	}
	event.preventDefault();
	action();
});
