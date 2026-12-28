import * as vscode from 'vscode';
import { ENDINGS, kindOf } from './core/kinds';
import { askInChat } from './host/chat';
import { fresh } from './host/create';
import { Editors, VIEW } from './host/editor';
import { chooseSystem } from './host/system';
import { AgentTools } from './host/tools';
import { say } from './host/words';

export function activate(context: vscode.ExtensionContext): void {
	const editors = new Editors(context);
	const command = (id: string, action: (...args: unknown[]) => unknown) =>
		context.subscriptions.push(vscode.commands.registerCommand(id, action));
	context.subscriptions.push(editors, new AgentTools(editors));
	const target = (given: unknown): vscode.Uri | undefined => (given instanceof vscode.Uri ? given : editors.front?.doc.uri);
	command('office.askInChat', () => askInChat(editors.front ?? [...editors.pages].find(page => page.panel.visible)));
	command('office.openInWindow', async given => {
		const uri = target(given);
		if (!uri) {
			return;
		}
		const kind = kindOf(uri.path);
		if (kind && editors.front?.doc.uri.toString() !== uri.toString()) {
			await vscode.commands.executeCommand('vscode.openWith', uri, VIEW[kind]);
		}
		await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
	});
	command('office.open', async given => {
		const uri =
			target(given) ??
			vscode.window.activeTextEditor?.document.uri ??
			(await vscode.window.showOpenDialog({ filters: { Office: Object.values(ENDINGS).flat() } }))?.[0];
		const kind = uri && kindOf(uri.path);
		if (!uri || !kind) {
			return;
		}
		/* takes the place of the preview or text it was called from */
		const before = vscode.window.tabGroups.activeTabGroup.activeTab;
		const showsSameFile =
			before &&
			!before.isDirty &&
			(before.input instanceof vscode.TabInputText
				? before.input.uri.toString() === uri.toString()
				: before.input === undefined && before.label === uri.path.split('/').pop());
		await vscode.commands.executeCommand('vscode.openWith', uri, VIEW[kind]);
		if (showsSameFile) {
			await vscode.window.tabGroups.close(before);
		}
	});
	command('office.openAsText', async given => {
		const uri = target(given);
		if (uri) {
			await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
		}
	});
	command('office.fromSystem', chooseSystem);
	for (const [id, name, ext] of [
		['office.newSheet', 'newSheet', 'xlsx'],
		['office.newDocument', 'newDocument', 'docx'],
		['office.newSlides', 'newSlides', 'pptx'],
	] as const) {
		command(id, async () => {
			const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
			const to = await vscode.window.showSaveDialog({
				defaultUri: folder && vscode.Uri.joinPath(folder, `${say(name)}.${ext}`),
				filters: { [ext.toUpperCase()]: [ext] },
			});
			if (to) {
				await vscode.workspace.fs.writeFile(to, await fresh(context.extensionPath, kindOf(to.path)!, to.path));
				await vscode.commands.executeCommand('vscode.openWith', to, VIEW[kindOf(to.path)!]);
			}
		});
	}
}
export function deactivate(): void {}
