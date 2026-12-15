/*
 * The strip above the chat box, for a Breezell older than 1.4.755, which has no status lines: a newer
 * one shows the plugin's status line instead, and the plugin sends this page nothing. It takes no room
 * while the conversation is not in persistent mode, says how the mode stands while it is, and gives the
 * plugin's code what the user presses. All it shows comes from that code, and goes on the page as text.
 */

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

interface View {
	readonly status: string;
	readonly tone: string;
	readonly statusText: string;
	readonly progress: string;
	readonly detail: string;
	readonly objective: string;
	readonly fraction?: number;
	readonly actions: readonly { readonly id: string; readonly label: string }[];
}

const vscode = acquireVsCodeApi();
const root = document.getElementById('persistent') as HTMLElement;
const MIN_HEIGHT = 44;

function element(tag: string, className: string, text?: string): HTMLElement {
	const made = document.createElement(tag);
	made.className = className;
	if (text !== undefined) {
		made.textContent = text;
	}
	return made;
}

/** A line that may be cut short on the strip, whole on hover. */
function cutLine(className: string, text: string): HTMLElement {
	const line = element('div', className, text);
	line.title = text;
	return line;
}

/** No more room than it needs, and none with nothing to show. */
function fit(shown: boolean): void {
	const height = shown ? Math.max(MIN_HEIGHT, Math.ceil(root.scrollHeight)) : 0;
	vscode.postMessage({ __breezellSurfaceHeight: height });
}

function draw(view: View | undefined): void {
	root.replaceChildren();
	root.hidden = !view;
	if (!view) {
		fit(false);
		return;
	}
	root.dataset.status = view.status;
	root.dataset.tone = view.tone;
	const head = element('div', 'head');
	head.append(element('span', 'dot'), element('span', 'status', view.statusText), element('span', 'progress', view.progress));
	const actions = element('span', 'actions');
	for (const action of view.actions) {
		const button = element('button', `action ${action.id}`, action.label) as HTMLButtonElement;
		button.type = 'button';
		button.addEventListener('click', () => vscode.postMessage({ action: action.id }));
		actions.append(button);
	}
	head.append(actions);
	root.append(head);
	if (view.objective) {
		root.append(cutLine('objective', view.objective));
	}
	if (view.detail && view.detail !== view.objective) {
		root.append(cutLine('note', view.detail));
	}
	if (view.fraction !== undefined) {
		const bar = element('div', 'bar');
		const fill = element('div', 'fill');
		fill.style.width = `${Math.round(Math.min(1, Math.max(0, view.fraction)) * 100)}%`;
		bar.append(fill);
		root.append(bar);
	}
	fit(true);
}

window.addEventListener('message', event => {
	const message = event.data as { type?: string; view?: View };
	if (message?.type === 'state') {
		draw(message.view);
	}
});

if (typeof ResizeObserver !== 'undefined') {
	new ResizeObserver(() => { if (!root.hidden) { fit(true); } }).observe(root);
}

fit(false);
vscode.postMessage({ __breezellSurfaceReady: true });
vscode.postMessage({ hello: true });
