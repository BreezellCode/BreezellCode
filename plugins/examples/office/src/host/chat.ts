import * as vscode from 'vscode';
import type { OfficeDocument } from './document';
import { say } from './words';

/** What the page has selected: how people call it, and how the worker finds it. */
export interface Picked {
	readonly label: string;
	readonly query: object;
}

/** At most this much of what is selected goes along; the Agent reads the rest with office_read. */
const MAX_TEXT = 18_000;

/** Puts the file, or what is selected in it, into the message box as Breezell's own reference to a file. */
export async function referTo(doc: OfficeDocument, picked: Picked | undefined): Promise<void> {
	const text = picked && (await doc.call<string>('excerpt', { ...picked.query, max: MAX_TEXT }));
	const chat = (vscode as { breezell?: typeof vscode.breezell }).breezell?.chat;
	if (chat?.addReference) {
		await chat.addReference({ uri: doc.uri, ...(picked ? { part: { label: picked.label.slice(0, 120), text } } : {}) });
		return;
	}
	await vscode.env.clipboard.writeText(
		[`${doc.uri.scheme === 'file' ? doc.uri.fsPath : doc.uri.path}${picked ? ` (${picked.label})` : ''}`, text]
			.filter(Boolean)
			.join('\n'),
	);
	void vscode.window.showInformationMessage(say('copiedInstead'));
}

/** For the command: the page in front knows what is selected in it, and answers with it (`refer`). */
export function askInChat(page: { post(m: unknown): void } | undefined): void {
	if (page) {
		page.post({ m: 'refer' });
	} else {
		void vscode.window.showInformationMessage(say('nothingOpen'));
	}
}
