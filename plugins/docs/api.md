# API reference

Every member of `vscode.breezell`, with the permission it needs. The typings are
[`breezell.d.ts`](https://github.com/BreezellCode/BreezellCode/blob/main/plugins/devkit/breezell.d.ts)
(in a plugin made from a template: `types/breezell.d.ts`); this page says what the typings cannot.

`vscode.breezell` is `undefined` in other editors and in Breezell versions without the plugin API, so
check it first. A call fails with an `Error` whose `name` says why ([Errors](errors.md)): check the name,
not the message, which may change.

```ts
const breezell = vscode.breezell;
if (!breezell) {
	return; // not Breezell
}
try {
	await breezell.chat.send('Hello');
} catch (error) {
	if ((error as Error).name === 'BreezellPermissionDenied') { /* say what the plugin cannot do */ }
}
```

## Top level

| Member | Permission | What it is |
|---|---|---|
| `apiVersion` | none | The API generation this Breezell implements (`1`) |
| `permissions` | none | The permissions this plugin declared (with the optional ones this Breezell knows) |
| `permissionState(p)` | declared `p` | `granted`, `denied` or `ask`; asks no one |
| `requestPermission(p)` | declared `p` | Asks the user when it is the first time; whether it is allowed |
| `onDidChangePermissions` | none | The user changed one of this plugin's permissions (after one of the two calls above) |
| `language`, `onDidChangeLanguage` | none | Breezell's display language: `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `ru`, `es`, `pt-BR`. `vscode.env.language` does not follow it. Empty for a moment at start |

## `account`

| Member | Permission | What it is |
|---|---|---|
| `isSignedIn`, `onDidChangeSignIn` | none | Whether a Breezell account is signed in. Plugins run only while one is |

## `app`

| Member | Permission | What it is |
|---|---|---|
| `requestRestart({ scope, reason, l10n, force })` | `app.restart`; `app.forceRestart` with `force` | Ask to restart `extensionHost`, `window` or `app`, or with `force` restart without asking (once per plugin version). `true` when it will happen. See [Restarting Breezell](restart.md) |
| `focus()`, `onDidChangeFocus` | none | `{ editorFocused, lastUsed, windowId }`: whether the user is in Breezell, whether this editor window is the one used last, and its id. See [Several editor windows](windows.md#several-editor-windows) |

## `chat`

| Member | Permission | What it is |
|---|---|---|
| `onDidStartTurn`, `onDidFinishTurn` | `chat.events` | `{ turnId, conversationId, mode }`; a finish adds `outcome` (`completed`, `error`, `stopped`) and `durationMs`. No content |
| `conversationOfTurn(turnId)` | `chat.read` | The `listConversations` id of a turn event's conversation; undefined for a turn too long ago (the last 200 are kept) |
| `listConversations()` | `chat.read` | This workspace's conversations, most recently changed first: `id`, `title`, `createdAt`, `updatedAt`, `messageCount`, `current`, `activity`, `backgroundCommands`, `subagent` (set on a subagent's conversation; Breezell newer than 1.4.56) |
| `getConversation(id)` | `chat.read` | The same with `messages`, `streaming` and `usage` |
| `onDidChangeConversation` | `chat.read` | `{ conversationId, activity, streaming, backgroundCommands, subagent }`, at most every 150 ms per conversation |
| `show(id)` | `chat.read` | Opens the conversation in Breezell's chat |
| `readInput()` | `chat.input` | The chat box: `text`, `before` (before the caret), `recent` (last messages' text) |
| `registerSendHandler(handler)` | `chat.intercept` | See each message the user sends before it goes: change it, stop it, add context for the AI. One per plugin. See [A message before it is sent](chat.md#a-message-before-it-is-sent) |
| `send(text, options)` | `chat.send` | Send as the user would: `conversationId` (none: a new one), `automated`, `mode`, `model`, `attachments`. Resolves to `{ conversationId }` once the message is in |
| `addReference({ uri, part })` | `ui.contribute` | Puts a file, or a named part of it (`part: { label, text }`), into the message box as Breezell's own reference. For something the user did. Breezell 1.4.775 |
| `stop(id)` | `chat.send` | Stops the reply being written; not the user's Stop |
| `listSubagents(conversationId)` | `chat.read` | A conversation's subagents, open and closed, oldest first: `id`, `leadConversationId`, `name`, `mode`, `status`, `createdAt`, `startedBy`, `closedBy`. Breezell newer than 1.4.56. See [Subagents](chat.md#subagents-chatread-chatsend) |
| `startSubagent(conversationId, { name, task, model })` | `chat.send` | Start a subagent of a conversation in Agent or Entanglement mode: a conversation of its own that works on `task` and reports to its lead. Resolves to `{ conversationId }`. Breezell newer than 1.4.56 |
| `messageSubagent(subagentId, text)` | `chat.send` | Message an open subagent as the plugin. Resolves to `{ delivered }`: `'nextStep'` (it was working) or `'started'` (it was idle). Breezell newer than 1.4.56 |
| `closeSubagent(subagentId)` | `chat.send` | Close a subagent; its conversation stays in the history. `false` when it was closed already. Breezell newer than 1.4.56 |
| `holdDoneNotice(id)`, `releaseDoneNotice(id, { announce })` | `chat.send` | No done sound or notification until released. See [Work over many turns](chat.md#work-over-many-turns) |
| `approve(id)`, `reject(id)` | `chat.approve` | Answer the tool call the conversation waits for |

### Conversation messages

`getConversation(id).messages` is what the chat shows, in order; `index` is the row's position.

| `kind` | Fields |
|---|---|
| `user` | `text`, `time`, `attachments` (names), `recalledMemories` (`id`, `summary`, `detail`, `priority`, `source`), `memoryUse` (`resident`, `relevant`, `complete`, `inThisConversation`), `automatedBy` (a plugin's message: `{ id, name }`) |
| `assistant` | `text`, `reasoning`, `usage` (`inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`) |
| `tool` | `id`, `name`, `status` (`invalid`, `awaitingApproval`, `running`, `done`, `failed`, `rejected`), `params`, `result` (cut at 20,000 characters), `resultLength`, `mcpServer`, `plugin` (`{ id, name }` for a plugin's tool) |
| `error` | `text` |

`usage` on a conversation adds `replies` and `repliesWithoutUsage`. Token counts are the provider's, for a
budget of your own: some providers count cache reads inside `inputTokens`. A conversation's `usage` also holds what its helpers
spent, subagents included (Breezell newer than 1.4.56); checks that run beside a conversation are not in it.

## `models`

| Member | Permission | What it is |
|---|---|---|
| `list()` | `models.select` | The model picker's models: `provider`, `model`, `name`, `current` |
| `select({ provider, model })` | `models.select` | Switches the chat model to one of them |
| `request(request, token)` | `models.request` | A request to the chat model or `request.model`: `messages` (`role`, `content`, `images`), `system`, `model`, `responseFormat: 'json'`, `maxOutputTokens`, `onText`, `onReasoning`. Answers `{ text, model, usage, json }`. See [Models and providers](models.md) |

## `providers`

| Member | Permission | What it is |
|---|---|---|
| `list()` | `providers.list` | Custom APIs without keys: `id`, `name`, `protocol`, `host`, `headerNames`, `poolAccounts`, `models` (`id`, `enabled`, `current`) |
| `listCustom()` | `providers.read` | Custom APIs as their settings page shows them, API keys included; plan with Custom API only |

## `tools`

| Member | Permission | What it is |
|---|---|---|
| `register(name, { invoke })` | `agent.tools` | The code of a tool declared in `contributes.breezell.tools`. See [Agent tools](agent.md#agent-tools) |
| `registerCallHandler(handler)` | `agent.hooks` | See each tool call of the agent before it runs and refuse it: answer `{ deny: true, reason }`. One per plugin. See [The agent's tool calls](agent.md#the-agents-tool-calls) |
| `onDidRunTool` | `agent.hooks` | A call the plugins were asked about finished: the call with `status` (`done`, `failed`, `rejected`), `result`, `resultLength` |

## `ui`

| Member | Permission | What it is |
|---|---|---|
| `onDidOpenSurface` | none (the page is declared) | One of the plugin's pages opened: `surfaceId`, `context`, `postMessage(m)`, `onDidReceiveMessage`, `onDidClose`, `screenRect()`. See [Pages](ui.md#pages) |
| `setState(spaceId, values)` | `ui.contribute` | What the blocks of one of its spaces show, by the names in their `state`: a text, rows, bars or list items; merged into what was sent before, `null` takes one away. Breezell newer than 1.4.691. See [Spaces in Box](ui.md#spaces-in-box-new) |
| `setSignInStatus(tileId, status)` | `ui.contribute` | How one of its sign-in tiles' connections stands: `connected`, `busy`, `detail`, `account` rows, `usage` bars; `undefined` forgets it. See [Sign-in tiles](ui.md#sign-in-tiles-new) |

## `agents`

All need `chat.agent` and a Breezell newer than 1.4.64. See [An agent of your own](own-agent.md).

| Member | Permission | What it is |
|---|---|---|
| `register(tileId, agent)` | `chat.agent` | The plugin answers the conversations on its tile's models: `agent.runTurn(turn, reply, token)`, and `stopSubagent(conversationId, toolId)`. The user is asked for `chat.agent` the first time. One per tile |
| `setModels(tileId, models)` | `chat.agent` | The models it answers with now, in the model picker under the tile; they replace the ones listed before |
| `importConversation(tileId, conversation)` | `chat.agent` | One of the agent's own conversations (one session) into the window that has its folder open: `created`, `updated`, `unchanged`, `deleted`, `busy` or `elsewhere` |
| `onDidDeleteConversations` | `chat.agent` | Conversations of its agents the user deleted, with their sessions and folders |

## `windows`

| Member | Permission | What it is |
|---|---|---|
| `open(id)` | none (the window is declared); `ui.overlay` for an overlay | Opens one of the plugin's windows, or brings it to the front: `windowId`, `postMessage`, `onDidReceiveMessage`, `onDidClose`, `close()`; an overlay adds `setBounds`, `show`, `hide`, `activate`, `onDidDeactivate`. See [Windows](windows.md) |
| `overlaySupported()` | none | Whether overlays can float above other apps here (not on a native Wayland session) |
| `workArea()` | none | The work area of the screen this editor window is on, in screen pixels at 100% |
| `focusEditor(windowId?)` | `ui.overlay`, with an overlay open | Brings this editor window, or another by id, to the front |
| `fileKinds(id)`, `chooseFileKinds(id)` | none (the user chooses) | The kinds of files a window opens, and which of them the system opens there. Breezell 1.4.775. See [Windows that open files](windows.md#windows-that-open-files) |
| `broadcast(message)`, `onDidReceiveBroadcast` | none | This plugin's copies in the other editor windows: `{ fromWindow, message }`. See [Several editor windows](windows.md#several-editor-windows) |

## `printing`

| Member | Permission | What it is |
|---|---|---|
| `print({ title, html, page })` | none (the user prints) | The system's print dialog for a page of the plugin's own: HTML with its styles in it, pictures and fonts as `data:`, no scripts. `false` when the user cancelled. Breezell 1.4.775 |
| `toPdf({ title, html, page })` | none | The same page as the bytes of a PDF. Breezell 1.4.775 |

## `activity`

| Member | Permission | What it is |
|---|---|---|
| `current()`, `onDidChange` | `activity.read` | `{ agent, task }`. `agent`: `idle`; `awaitingUser` (`conversationId`, `conversations`); `working` (`conversationId`, `step` with `kind` and maybe `file`, `conversations`, `startedAt`, `model` `{ provider, name }`); `finished` (`elapsedMs`); `failed`. The most pressing across the conversations. `task`: `running` (`name`, `startedAt`, `others`), `succeeded` (`elapsedMs`), `failed` (`exitCode`). Never what messages say |
| `modelIcon({ provider, name })` | `activity.read` | The model's mark as SVG markup |
| `reveal(target)` | `activity.read` | Brings this editor window to the front with the conversation (`'agent'`) or the task's terminal (`'task'`) |

## What every call shares

- Each call checks, at that moment: a signed-in account, the plugin not on the blocklist, the permission
  declared and allowed. A plugin that was running when one of these changed keeps running but gets nothing.
- Events reach a plugin only while it may receive them: turning a permission off stops them at once.
- Values cross between processes as JSON: functions and class instances do not, `Date`s become strings.
