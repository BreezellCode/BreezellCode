/*
 * What one page leaves for the next: the app opens another file in a page of its own. sessionStorage lasts as
 * long as the app does; where there is none, a button has to be pressed twice.
 */
const PRESSED = 'picture.pressed';
const PRESSED_MS = 10_000;
const UNSAVED = 'picture.unsaved';

const read = <T>(key: string): T | null => {
	try {
		return JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null;
	} catch {
		return null;
	}
};
const write = (key: string, value: unknown): void => {
	try {
		sessionStorage.setItem(key, JSON.stringify(value));
	} catch {
		/* it is forgotten then */
	}
};

/** A button that needs another file to be open: the page of that file goes on with it. */
export const keepPressed = (name: string, title: string): void => write(PRESSED, { name, title, at: Date.now() });
/** The title of the button that was pressed for this file a moment ago. */
export function pressedFor(name: string): string | undefined {
	const kept = read<{ name: string; title: string; at: number }>(PRESSED);
	write(PRESSED, null);
	return kept?.name === name && Date.now() - kept.at < PRESSED_MS ? kept.title : undefined;
}

/** Edits that are not saved are with the host: only the page of the file itself can show them. */
export const isUnsaved = (name: string): boolean => !!read<string[]>(UNSAVED)?.includes(name);
export function noteUnsaved(name: string, isOn: boolean): void {
	const names = read<string[]>(UNSAVED) ?? [];
	if (names.includes(name) !== isOn) {
		write(UNSAVED, isOn ? [...names, name] : names.filter(other => other !== name));
	}
}
