import * as vscode from 'vscode';
import { ActionId, PersistentEngine, SessionView } from './engine';
import { CheckMode, Command, commandOf, LIMITS, Limits, limitsOf, Overrides, parseCommand, parseTokenCount, Settings, settingsFrom, shortCount } from './logic';
import { fill, persistentStrings, PersistentStrings } from './strings';

/*
 * Persistent in the editor: /persistent (and /goal) in the chat box, the button beside it, the status line
 * above it (the strip on a Breezell older than 1.4.755), the tools the AI reports through, and the settings.
 * What a session does is engine.ts.
 *
 * The plugin keeps its id (breezell.goal), its command ids and its `goal.` settings: installed copies update
 * in place and nothing the user set is lost.
 */

const STORE_KEY = 'persistent.sessions';
/** Where Goal 1.x kept its goals: they become sessions once, then the key is emptied. */
const LEGACY_KEY = 'goal.goals';
const STRIP = 'strip';
const STATUS_LINE = 'persistent';
const CLOCK_MS = 30_000;
const SETTING_KEYS = ['maxRounds', 'maxTokens', 'maxMinutes', 'checkMode', 'checkModel', 'idleTurns', 'allowSleep', 'maxSleepMinutes', 'delaySeconds', 'notify', 'afterStop', 'afterRestart'] as const;
/** Settings Goal 1.x kept as strings of an enum ("20", "off") that are numbers now. */
const NUMBER_SETTINGS = ['maxRounds', 'maxMinutes'] as const;

interface OpenStrip {
	readonly surface: vscode.breezell.PluginSurface;
	readonly conversationId: string;
}

type ToolInput = { readonly [name: string]: unknown };

export function activate(context: vscode.ExtensionContext): { engine?: PersistentEngine } {
	const breezell = vscode.breezell;
	const t = (): PersistentStrings => persistentStrings(breezell?.language);
	const tell = (text: string, warn = false) => { void (warn ? vscode.window.showWarningMessage(text) : vscode.window.showInformationMessage(text)); };

	if (!breezell?.chat?.holdDoneNotice) {
		for (const command of ['goal.open', 'goal.status', 'goal.pause', 'goal.resume', 'goal.clear', 'goal.wake', 'goal.limits', 'goal.pickCheckModel']) {
			context.subscriptions.push(vscode.commands.registerCommand(command, () => tell(t().needsNewer, true)));
		}
		return {};
	}

	/** Breezell 1.4.755 and newer: status lines, and hidden context with chat.send. */
	const newer = typeof breezell.ui.setStatusLine === 'function';

	void migrateSettings();
	const settings = (): Settings => {
		const config = vscode.workspace.getConfiguration('goal');
		return settingsFrom(Object.fromEntries(SETTING_KEYS.map(key => [key, config.get(key)])));
	};

	let toolsRegistered = false;
	/** The user lets the AI have them: registered ones that are not allowed are not offered to it. */
	let toolsAllowed = false;
	const engine = new PersistentEngine({
		api: breezell,
		load: () => ({ sessions: context.workspaceState.get(STORE_KEY), legacy: context.workspaceState.get(LEGACY_KEY) }),
		save: sessions => {
			void context.workspaceState.update(STORE_KEY, sessions);
			if (context.workspaceState.get(LEGACY_KEY) !== undefined) {
				void context.workspaceState.update(LEGACY_KEY, undefined);
			}
		},
		cancellation: () => new vscode.CancellationTokenSource(),
		settings,
		tell,
		sendsContext: () => newer,
		hasTools: () => toolsRegistered && toolsAllowed,
	});

	// --- the AI's tools ------------------------------------------------------------------------------

	const hasPermission = (permission: string) => breezell.permissions.includes(permission);
	const registerTools = () => {
		if (toolsRegistered || !hasPermission('agent.tools')) {
			return;
		}
		toolsRegistered = true;
		context.subscriptions.push(
			breezell.tools.register('persistent_status', { invoke: (input: ToolInput) => engine.toolStatus(input) }),
			breezell.tools.register('persistent_report', { invoke: (input: ToolInput) => engine.toolReport(input) }),
			breezell.tools.register('persistent_sleep', { invoke: (input: ToolInput) => engine.toolSleep(input) }),
		);
	};

	// --- words for the user --------------------------------------------------------------------------

	const limitsText = (limits: Limits): string => {
		const strings = t();
		return [
			fill(strings.round, { n: 0, max: limits.rounds }),
			...(limits.tokens ? [fill(strings.tokensOf, { n: 0, max: shortCount(limits.tokens) })] : []),
			...(limits.minutes ? [fill(strings.minutesOf, { n: 0, max: limits.minutes })] : []),
		].join(' · ');
	};
	const limitsOfConversation = (conversationId: string): Limits => limitsOf(settings(), engine.get(conversationId)?.overrides ?? {});
	const whyInvalid = (command: Command & { kind: 'invalid' }): string => command.problem === 'tooLong'
		? fill(t().tooLong, { max: LIMITS.objectiveChars })
		: fill(t().badFlag, { detail: command.detail ?? '' });

	const pauseNow = (conversationId: string): string => engine.pause(conversationId) ? t().pausedToast : engine.describe(conversationId);
	const offNow = (conversationId: string): string => engine.turnOff(conversationId) ? t().turnedOff : t().noSession;
	const wakeNow = async (conversationId: string) => {
		if (!await engine.wake(conversationId)) {
			tell(t().notSleeping);
		}
	};
	const resumeNow = async (conversationId: string, overrides: Overrides = {}) => {
		const strings = t();
		switch (await engine.resume(conversationId, overrides)) {
			case 'none': tell(strings.noSession); break;
			case 'idle': tell(strings.idle); break;
			case 'resumed': case 'running': tell(strings.resumedToast); break;
			case 'later': tell(strings.resumesLater); break;
		}
	};
	/** Persistent mode does not run in a subagent's conversation: it says so, and does nothing there. */
	const refusedInSubagent = async (conversationId: string): Promise<boolean> => {
		if (await engine.isSubagentConversation(conversationId)) {
			tell(t().inSubagent, true);
			return true;
		}
		return false;
	};
	const turnOn = (conversationId: string, overrides: Overrides) => {
		registerTools();
		engine.turnOn(conversationId, overrides);
		tell(fill(t().turnedOn, { limits: limitsText(limitsOfConversation(conversationId)) }));
	};

	// --- the chat box ----------------------------------------------------------------------------------

	let handler: vscode.Disposable | undefined;
	const handleSend: vscode.breezell.SendHandler = async input => {
		const command = commandOf(input);
		if (!command) {
			// The user's own message: it goes as written, with what the AI should know of persistent mode beside it.
			const hidden = engine.userMessage(input.conversationId, input.text);
			return hidden ? { context: hidden } : undefined;
		}
		const strings = t();
		const handled = (reason?: string) => {
			if (reason) {
				tell(reason);
			}
			return { cancel: true, handled: true, reason: reason ?? strings.title };
		};
		switch (command.kind) {
			case 'invalid':
				// What was typed stays in the box to be corrected, and Breezell says why.
				return { cancel: true, reason: whyInvalid(command) };
			case 'help':
				return handled(strings.help);
			case 'status':
				return handled(engine.describe(input.conversationId));
			case 'pause':
				return handled(pauseNow(input.conversationId));
			case 'off':
				return handled(offNow(input.conversationId));
			case 'resume':
				void resumeNow(input.conversationId, command.overrides);
				return handled();
			case 'toggle':
			case 'on':
			case 'set': {
				if (await refusedInSubagent(input.conversationId)) {
					return handled();
				}
				if (command.kind === 'set') {
					registerTools();
					engine.setOverrides(input.conversationId, command.overrides);
					return handled(fill(strings.overridesSet, { limits: limitsText(limitsOfConversation(input.conversationId)) }));
				}
				if (command.kind === 'toggle' && engine.get(input.conversationId)) {
					return handled(offNow(input.conversationId));
				}
				turnOn(input.conversationId, {});
				return handled();
			}
			case 'start': {
				if (await refusedInSubagent(input.conversationId)) {
					return handled();
				}
				registerTools();
				const missing = await engine.missingPermissions().catch(() => ['?']);
				if (missing.length) {
					// Asking takes longer than a message may be held: the box clears, and the task goes out once allowed.
					void engine.start(input.conversationId, command.text, command.asGoal, command.overrides);
					return handled();
				}
				const first = engine.startFromMessage(input.conversationId, command.text, command.asGoal, command.overrides);
				return { text: first.text, context: first.context };
			}
		}
	};

	let handlerAllowed: vscode.breezell.PermissionState | undefined;
	const dropSendHandler = () => {
		handler?.dispose();
		handler = undefined;
		handlerAllowed = undefined;
	};
	/**
	 * Registering asks the user the first time, which is why it does not wait to be allowed. One that
	 * was refused is dead, so once allowed it registers anew.
	 */
	const syncSendHandler = () => {
		if (!hasPermission('chat.intercept')) {
			return;
		}
		void breezell.permissionState('chat.intercept').then(state => {
			if (state === 'denied' || (state === 'granted' && handlerAllowed !== 'granted')) {
				dropSendHandler();
			}
			if (state !== 'denied' && !handler && breezell.account.isSignedIn) {
				handler = breezell.chat.registerSendHandler(handleSend);
			}
			handlerAllowed = state;
		}, () => undefined);
	};
	const syncTools = () => {
		if (hasPermission('agent.tools')) {
			void breezell.permissionState('agent.tools').then(state => {
				toolsAllowed = state === 'granted';
				if (toolsAllowed) {
					registerTools();
				}
			}, () => undefined);
		}
	};
	const syncWithPermissions = () => {
		syncSendHandler();
		syncTools();
	};

	context.subscriptions.push(
		breezell.chat.onDidStartTurn(turn => engine.turnStarted(turn.turnId)),
		breezell.chat.onDidFinishTurn(turn => { void engine.turnFinished(turn); }),
		breezell.account.onDidChangeSignIn(signedIn => {
			if (signedIn) {
				syncWithPermissions();
			} else {
				engine.signedOut();
				dropSendHandler();
			}
		}),
		breezell.onDidChangePermissions(() => {
			void engine.permissionsChanged();
			syncWithPermissions();
		}),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('goal')) {
				engine.settingsChanged();
			}
		}),
	);
	if (breezell.account.isSignedIn) {
		syncWithPermissions();
		void engine.resumeAfterRestart().catch(() => 0);
	}

	// --- the button, its menu, and the commands ----------------------------------------------------------

	const conversationOf = async (button?: vscode.breezell.ButtonContext): Promise<string | undefined> => {
		if (button?.conversationId) {
			return button.conversationId;
		}
		const conversations = await breezell.chat.listConversations();
		return conversations.find(conversation => conversation.current)?.id;
	};

	/** A command run for a conversation: the one it was pressed or picked in, else the one open. */
	const onConversation = (run: (conversationId: string) => unknown) => async (button?: vscode.breezell.ButtonContext) => {
		let conversationId: string | undefined;
		try {
			conversationId = await conversationOf(button);
		} catch {
			tell(t().needsPermission, true);
			return;
		}
		if (conversationId) {
			await run(conversationId);
		} else {
			tell(t().noConversation, true);
		}
	};

	const askForTask = async (conversationId: string, value?: string) => {
		const strings = t();
		const text = await vscode.window.showInputBox({ title: strings.title, prompt: strings.inputPrompt, placeHolder: strings.inputPlaceholder, value });
		if (!text?.trim() || await refusedInSubagent(conversationId)) {
			return;
		}
		const parsed = parseCommand(`/persistent ${text}`);
		if (parsed?.kind === 'invalid') {
			tell(whyInvalid(parsed), true);
			return;
		}
		registerTools();
		const task = parsed?.kind === 'start' ? parsed : { text: text.trim(), overrides: {} };
		await engine.start(conversationId, task.text, false, task.overrides);
		const session = engine.get(conversationId);
		if (session?.status === 'working' && !session.pendingStart) {
			tell(fill(strings.turnedOnWithTask, { limits: limitsText(limitsOfConversation(conversationId)) }));
		}
	};

	/** This conversation's limits, over the settings, one at a time. */
	const editLimits = async (conversationId: string) => {
		if (await refusedInSubagent(conversationId)) {
			return;
		}
		const strings = t();
		const all = settings();
		const own = engine.get(conversationId)?.overrides ?? {};
		const limits = limitsOf(all, own);
		const mark = (set: boolean, value: string) => set ? value : `${value} (${strings.fromSettings})`;
		const checkMode = own.checkMode ?? all.checkMode;
		const picked = await vscode.window.showQuickPick([
			{ id: 'rounds', label: fill(strings.limitRounds, { value: mark(own.rounds !== undefined, String(limits.rounds)) }) },
			{ id: 'tokens', label: fill(strings.limitTokens, { value: mark(own.tokens !== undefined, limits.tokens ? shortCount(limits.tokens) : strings.noLimit) }) },
			{ id: 'minutes', label: fill(strings.limitMinutes, { value: mark(own.minutes !== undefined, limits.minutes ? String(limits.minutes) : strings.noLimit) }) },
			{ id: 'check', label: fill(strings.limitCheck, { value: mark(own.checkMode !== undefined, strings.checkModes[checkMode]) }) },
		], { title: `${strings.title} · ${strings.menuLimits.replace(/…$/, '')}` });
		let overrides: Overrides | undefined;
		switch (picked?.id) {
			case 'rounds': {
				const value = await vscode.window.showInputBox({ title: strings.title, prompt: strings.enterRounds, value: String(limits.rounds), validateInput: v => /^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= LIMITS.maxRounds ? undefined : strings.enterRounds });
				overrides = value === undefined ? undefined : { rounds: Number(value.trim()) };
				break;
			}
			case 'tokens': {
				const value = await vscode.window.showInputBox({ title: strings.title, prompt: strings.enterTokens, value: limits.tokens ? shortCount(limits.tokens) : 'off', validateInput: v => parseTokenCount(v) === undefined ? strings.enterTokens : undefined });
				overrides = value === undefined ? undefined : { tokens: parseTokenCount(value) ?? 0 };
				break;
			}
			case 'minutes': {
				const value = await vscode.window.showInputBox({ title: strings.title, prompt: strings.enterMinutes, value: String(limits.minutes), validateInput: v => /^\d+$/.test(v.trim()) && Number(v) <= LIMITS.maxMinutes ? undefined : strings.enterMinutes });
				overrides = value === undefined ? undefined : { minutes: Number(value.trim()) };
				break;
			}
			case 'check': {
				const mode = await vscode.window.showQuickPick((['whenDone', 'everyTurn', 'off'] as const).map(id => ({ id, label: strings.checkModes[id], picked: id === checkMode })), { title: strings.title });
				overrides = mode ? { checkMode: mode.id as CheckMode } : undefined;
				break;
			}
		}
		if (overrides) {
			registerTools();
			engine.setOverrides(conversationId, overrides);
			tell(fill(strings.overridesSet, { limits: limitsText(limitsOfConversation(conversationId)) }));
		}
	};

	/** Which model checks the work: one of the picker's, or the chat model. */
	const pickCheckModel = async () => {
		const strings = t();
		let choices: vscode.breezell.ModelChoice[];
		try {
			if (!await breezell.requestPermission('models.select')) {
				tell(strings.needsPermission, true);
				return;
			}
			choices = await breezell.models.list();
		} catch {
			tell(strings.needsPermission, true);
			return;
		}
		const current = settings().checkModel;
		const picked = await vscode.window.showQuickPick([
			{ label: strings.chatModel, value: '', picked: !current },
			...choices.map(choice => ({ label: choice.name, description: `${choice.provider}/${choice.model}`, value: `${choice.provider}/${choice.model}`, picked: current === `${choice.provider}/${choice.model}` })),
		], { title: strings.pickCheckModel });
		if (picked) {
			await vscode.workspace.getConfiguration('goal').update('checkModel', picked.value, vscode.ConfigurationTarget.Global);
		}
	};

	const openMenu = async (conversationId: string) => {
		const strings = t();
		const session = engine.get(conversationId);
		const view = engine.viewOf(conversationId);
		const items: { label: string; id: string }[] = [];
		if (!session) {
			items.push({ label: strings.menuTask, id: 'task' }, { label: strings.idle.split(' · ')[0], id: 'on' });
		} else if (session.status === 'working') {
			if (session.sleepUntil !== undefined) {
				items.push({ label: strings.wake, id: 'wake' });
			}
			items.push({ label: strings.pause, id: 'pause' });
		} else {
			if (session.status !== 'idle') {
				items.push({ label: strings.go, id: 'go' });
			}
			items.push({ label: strings.menuTask, id: 'task' });
		}
		items.push({ label: strings.menuLimits, id: 'limits' }, { label: strings.menuCheckModel, id: 'model' });
		if (session) {
			items.push({ label: strings.off, id: 'off' });
		}
		const picked = await vscode.window.showQuickPick(items, { title: view ? `${strings.title} · ${view.statusText}` : strings.title, placeHolder: view?.progress || undefined });
		switch (picked?.id) {
			case 'task': await askForTask(conversationId); break;
			case 'on': if (!await refusedInSubagent(conversationId)) { turnOn(conversationId, {}); } break;
			case 'wake': await wakeNow(conversationId); break;
			case 'pause': tell(pauseNow(conversationId)); break;
			case 'go': await resumeNow(conversationId); break;
			case 'limits': await editLimits(conversationId); break;
			case 'model': await pickCheckModel(); break;
			case 'off': tell(offNow(conversationId)); break;
		}
	};

	context.subscriptions.push(
		vscode.commands.registerCommand('goal.open', onConversation(openMenu)),
		vscode.commands.registerCommand('goal.status', onConversation(conversationId => tell(engine.describe(conversationId)))),
		vscode.commands.registerCommand('goal.pause', onConversation(conversationId => tell(pauseNow(conversationId)))),
		vscode.commands.registerCommand('goal.resume', onConversation(conversationId => resumeNow(conversationId))),
		vscode.commands.registerCommand('goal.clear', onConversation(conversationId => tell(offNow(conversationId)))),
		vscode.commands.registerCommand('goal.wake', onConversation(wakeNow)),
		vscode.commands.registerCommand('goal.limits', onConversation(editLimits)),
		vscode.commands.registerCommand('goal.pickCheckModel', pickCheckModel),
	);

	// --- how it stands, above the chat box -----------------------------------------------------------------

	const ACTIONS: Readonly<Record<ActionId, (conversationId: string) => unknown>> = {
		pause: conversationId => tell(pauseNow(conversationId)),
		go: conversationId => resumeNow(conversationId),
		wake: wakeNow,
		off: conversationId => tell(offNow(conversationId)),
	};
	const clip = (text: string, chars: number) => text.length > chars ? `${text.slice(0, chars - 1)}…` : text;
	const statusOf = (view: SessionView): vscode.breezell.StatusLine => ({
		text: clip([view.statusText, view.progress].filter(Boolean).join(' · '), 120),
		...(view.detail ? { detail: clip(view.detail, 300) } : {}),
		tone: view.tone,
		...(view.fraction !== undefined ? { progress: view.fraction } : {}),
		actions: view.actions.map(action => action.id),
	});
	/** The conversations a status line is shown in now, so one whose session went is taken away. */
	const shownLines = new Set<string>();
	const updateStatusLine = (conversationId: string) => {
		if (!newer) {
			return;
		}
		const view = engine.viewOf(conversationId);
		if (!view && !shownLines.has(conversationId)) {
			return;
		}
		if (view) {
			shownLines.add(conversationId);
		} else {
			shownLines.delete(conversationId);
		}
		void Promise.resolve(breezell.ui.setStatusLine(STATUS_LINE, conversationId, view ? statusOf(view) : undefined)).catch(() => undefined);
	};

	// The strip, on an older Breezell; a newer one is sent nothing for it, and it takes no room.
	const strips = new Set<OpenStrip>();
	const stateFor = (conversationId: string): { type: 'state'; view: SessionView | undefined } => ({ type: 'state', view: newer ? undefined : engine.viewOf(conversationId) });
	const updateStrips = (wanted: (conversationId: string) => boolean) => {
		for (const strip of strips) {
			if (wanted(strip.conversationId)) {
				void strip.surface.postMessage(stateFor(strip.conversationId));
			}
		}
	};
	const updateAll = (wanted: (conversationId: string) => boolean = () => true) => {
		for (const conversationId of new Set([...engine.sessions.map(session => session.conversationId), ...shownLines])) {
			if (wanted(conversationId)) {
				updateStatusLine(conversationId);
			}
		}
		updateStrips(wanted);
	};
	// The time moves on by itself, and so do the tokens of a long turn (its subagents included).
	const clock = setInterval(() => {
		updateAll(conversationId => engine.get(conversationId)?.status === 'working');
		void engine.refreshUsage();
	}, CLOCK_MS);
	context.subscriptions.push(
		engine.onDidChange(changed => updateAll(conversationId => conversationId === changed)),
		breezell.onDidChangeLanguage(() => updateAll()),
		breezell.ui.onDidOpenSurface(surface => {
			const conversationId = surface.context.conversationId;
			if (surface.surfaceId !== STRIP || typeof conversationId !== 'string') {
				return;
			}
			const strip: OpenStrip = { surface, conversationId };
			strips.add(strip);
			const listening = surface.onDidReceiveMessage(message => {
				const m = (message ?? {}) as { hello?: unknown; action?: unknown };
				if (m.hello) {
					void surface.postMessage(stateFor(conversationId));
				} else if (typeof m.action === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, m.action)) {
					void ACTIONS[m.action as ActionId](conversationId);
				}
			});
			surface.onDidClose(() => {
				strips.delete(strip);
				listening.dispose();
			});
			void surface.postMessage(stateFor(conversationId));
		}),
		{
			dispose: () => {
				clearInterval(clock);
				handler?.dispose();
				engine.dispose();
			},
		},
	);
	updateAll();

	return { engine };
}

/** Goal 1.x kept rounds and minutes as strings ("20", "off"): they are numbers now, with the same meaning. */
async function migrateSettings(): Promise<void> {
	const config = vscode.workspace.getConfiguration('goal');
	for (const key of NUMBER_SETTINGS) {
		const inspected = config.inspect<unknown>(key);
		for (const [value, target] of [[inspected?.globalValue, vscode.ConfigurationTarget.Global], [inspected?.workspaceValue, vscode.ConfigurationTarget.Workspace]] as const) {
			if (typeof value !== 'string') {
				continue;
			}
			const number = /^\s*\d+\s*$/.test(value) ? Number(value) : /^\s*off\s*$/i.test(value) ? 0 : undefined;
			try {
				await config.update(key, number, target);
			} catch {
				// Read as a number all the same (settingsFrom): only the card shows the default meanwhile.
			}
		}
	}
}
