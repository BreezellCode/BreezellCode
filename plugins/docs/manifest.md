# package.json

What Breezell reads from a plugin's `package.json`. The rest is an ordinary VS Code extension manifest.

## The `breezell` object

```json
"breezell": {
	"apiVersion": 1,
	"permissions": ["chat.events", "models.request"],
	"optionalPermissions": ["agent.hooks"],
	"source": "open",
	"breezellVersions": [">=1.4.741"]
}
```

| Field | |
|---|---|
| `apiVersion` | The API generation the plugin is written for: `1` |
| `permissions` | Every permission it uses ([Permissions](permissions.md)). One Breezell does not know refuses the install |
| `optionalPermissions` | Permissions only some versions know: an older Breezell leaves them out and installs the plugin. Check before use |
| `source` | `open` or `closed`: what the package holds and what the market shows ([Publishing](publishing.md)) |
| `breezellVersions` | The Breezell versions the plugin runs on ([below](#breezell-versions)). Required to submit to the market |

Without a `breezell` object the extension is no plugin: `vscode.breezell` calls fail with `BreezellNotAPlugin`.

## Breezell versions

`breezellVersions` lists the Breezell versions the plugin runs on; it runs on every version one of the items takes in:

| Item | Takes in |
|---|---|
| `"all"` (or `"*"`) | every version |
| `"1.4.741"` | that version only |
| `">=1.4.741"`, `">1.4.7"` | from a version on, or after it |
| `"<=1.4.742"`, `"<1.5"` | up to a version, or before it |
| `">=1.4.741 <1.5"` | every part at once |

A Breezell the list leaves out does not install that version of the plugin, from the market or from a `.vsix`. The
market shows what it needs ("Needs Breezell 1.4.741 or newer") with **Update Breezell**, which opens Box ▸ Updates; an
update to it is announced the same way, and announced again as an update once Breezell runs it. Installed some other
way, the plugin stays off and Breezell says why.

Versions compare in the order Breezell releases them. A hot update is named after the version it builds on (on 1.4.7:
1.4.71, 1.4.741; on 1.4.6: 1.4.6.1, 1.4.62 … 1.4.6991), so the third number reads as decimals:
1.4.59 < 1.4.591 < 1.4.6 < 1.4.6.1 < 1.4.62 < 1.4.6991 < 1.4.7 < 1.4.71 < 1.4.741 < 1.4.75 < 1.4.8 < 1.5.0.
`">=1.4.741"` therefore takes in 1.4.8 and 1.5.0 as well.

Name the oldest version that has everything the plugin needs, as a range (`">=..."`), rather than a list of versions:
a list of exact versions leaves out every later release. Use `"all"` when it needs nothing newer than the plugin
system itself (1.4.5). The devkit checks the list (`validate`, `submit`, `index --check`) with the code Breezell reads
it with. A Breezell older than the field (before 1.4.742) does not read it, and goes by `permissions` alone.

## Other fields that matter

- `"extensionKind": ["ui", "workspace"]`: in a remote (WSL, SSH) window the plugin runs on the user's computer,
  next to Breezell, so `vscode.breezell` is there even when the remote server is an older build. Window plugins need it.
- `activationEvents`: a plugin that registers agent tools, a send handler or a tool call handler should start
  with Breezell: `["onStartupFinished"]`. One that only answers its commands can start on them.
- `repository` (https): required for open source in the market.
- `icon`, `displayName`, `description`, `categories`: shown in the market ([Translations](translations.md) for other languages).

## `contributes.breezell`

| Key | What it declares | Permission | Page |
|---|---|---|---|
| `skills` | Folders of skills for the agent | none | [The agent](agent.md#packs-skills-rules-mcp-servers) |
| `rules` | Markdown added to the AI's instructions | none | [The agent](agent.md#packs-skills-rules-mcp-servers) |
| `mcpServers` | MCP servers for the agent | `agent.tools` | [The agent](agent.md#packs-skills-rules-mcp-servers) |
| `tools` | Agent tools the plugin's code runs | `agent.tools` | [The agent](agent.md#agent-tools) |
| `windows` | Windows of the plugin's own | none | [Windows](windows.md) |
| `launcher` | How the plugin opens from Box | none | [below](#opening-a-plugin) |
| `restart` | A restart after install, update or removal | none (`app.forceRestart` to force) | [Restarting Breezell](restart.md) |
| `ui` | Buttons, pages, patches, tokens, fonts, a stylesheet, variants, fences, modes, settings | `ui.contribute`, `ui.modify`, `chat.render` | [Breezell's screens](ui.md) |

An entry Breezell cannot use is left out and the rest stays; the reason is logged, and `validate` tells you first.

## Opening a plugin

Users should not need a command to open a plugin. Declare how it opens:

```json
"contributes": {
	"breezell": {
		"launcher": { "command": "focusPlayer.open", "sidebar": true }
	},
	"commands": [{ "command": "focusPlayer.open", "title": "Open", "category": "Focus Player" }]
}
```

- `command`: one of the plugin's own `contributes.commands` (Breezell refuses any other),
  `window`: one of its windows (`"launcher": { "window": "timer" }`), or
  `signIn`: the page of one of its [sign-in tiles](ui.md#sign-in-tiles-new) in Box
  (`"launcher": { "signIn": "myService" }`, Breezell newer than 1.4.64).
- The plugin then gets an **Open** button in Breezell Console › Plugins (market card and Installed page).
- `sidebar` (default `true`): it is also listed by name under **Plugins** in the Box sidebar. Clicking it
  leaves Box for the editor and opens the plugin there (or opens its window; a `signIn` launcher opens its
  page in Box). Set `false` to stay out of the list.
- Plugins without an interface (packs, right-click commands) need no launcher.
