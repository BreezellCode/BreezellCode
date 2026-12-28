import * as vscode from 'vscode';
import { say } from './words';

const WINDOW = 'file';
const OFFERED = 'systemOffered';

/** Which of these files the system opens in windows of the plugin's own, without the editor. */
export const chooseSystem = async (): Promise<void> => {
	await vscode.breezell.windows.chooseFileKinds(WINDOW);
};

/** Said once, after the first of these files was opened here. */
export async function offerSystem(state: vscode.Memento): Promise<void> {
	if (state.get(OFFERED)) {
		return;
	}
	await state.update(OFFERED, true);
	if ((await vscode.breezell.windows.fileKinds(WINDOW)).chosen.length) {
		return;
	}
	const choose = say('chooseKinds');
	if ((await vscode.window.showInformationMessage(say('offerSystem'), choose, say('notNow'))) === choose) {
		await chooseSystem();
	}
}
