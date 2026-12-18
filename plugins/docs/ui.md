# Breezell's screens

How a plugin adds to and changes Breezell's own screens: by declaring it in `contributes.breezell.ui`.

A plugin can add to Breezell's screens and change them, in any look and with any framework it likes,
as far as sign-in, plans, quota, approvals and plugin management stay as they are. It does so by
**declaring** what it wants in `contributes.breezell.ui`, and Breezell draws it. Its scripts and CSS
never run in Breezell's own window: only in its own pages, in frames of their own.

All of this needs a Breezell newer than 1.4.41; tokens, fonts, the stylesheet, variants, the number, text
and colour settings, and the parts and properties marked *new* below come in a later version still. List
its permissions in `optionalPermissions` and an older Breezell still installs the plugin, and ignores what
it declares here that it does not know.

| Layer | Declared in | Permission | What it does |
|---|---|---|---|
| Buttons | `ui.buttons` | `ui.contribute` | Entries in places Breezell opens, drawn in Breezell's look |
| Slash menu | `ui.slashCommands` | `ui.contribute` | Rows in the menu that opens at `/` in the chat box |
| Pages | `ui.surfaces` | `ui.contribute` | The plugin's own HTML, with any framework, in an isolated frame |
| Patches | `ui.patches` | `ui.modify` | Hide, move, restyle or replace named parts of the screens |
| Tokens | `ui.tokens` | `ui.modify` | Set Breezell's own design variables: every screen's palette, the accent, cards, the chat's font and bubbles |
| Fonts | `ui.fonts` | `ui.modify` | Font files of the plugin's, for its tokens and patches |
| Stylesheet | `ui.stylesheet` | `ui.modify` | Tokens and patches written as a CSS file |
| Variants | `ui.variants`, `when` | `ui.modify` | Looks that follow one of the plugin's own settings |
| Fences | `ui.renderers` | `chat.render` | A code fence of a language drawn by one of its pages |
| Modes | `ui.modes` | `ui.contribute` | An entry in the mode picker: a built-in mode plus the plugin's instructions |
| Sign-in tiles | `ui.signIns` | `ui.contribute` | A tile on Box › Models › Sign in for a service the plugin connects to *(new)* |
| Spaces | `ui.spaces` | `ui.contribute` | A space of the plugin's own in Box: an entry in the space switcher, and pages drawn in Breezell's look or its own *(new)* |

A plugin needs the permission whichever list it is in (`permissions` or `optionalPermissions`), and
`validate` says when one is missing. An entry that does not pass is left out and the rest stay, so one
mistake does not cost a plugin everything, and the log says why.

## Buttons

```json
{ "id": "countLines", "slot": "code.block.actions", "title": "Count lines", "icon": "list-ordered",
  "command": "acme.countLines", "l10n": { "zh-TW": "計算行數" }, "order": 0 }
```

| `slot` | Where | The command receives |
|---|---|---|
| `chat.input.toolbar` | The row under the chat box | `{ slot, conversationId }` |
| `chat.message.actions` | The actions under a reply | `{ slot, conversationId, messageIndex }`, the index the turn starts at |
| `code.block.actions` | A code block's actions | `{ slot, language, code }`: pressing it hands over that block |

- `command` must be in the plugin's own `contributes.commands`, and cannot have `breezell` in its name.
- `icon` is a [codicon](https://microsoft.github.io/vscode-codicons/dist/codicon.html)'s name.
- At most 2 of a plugin's buttons in one place and 8 in all. Each shows which plugin it is from, and
  the user can hide it by right-clicking it.

## The slash menu

```json
[
  { "name": "goal", "description": "Set a goal", "icon": "target", "l10n": { "zh-TW": "設定目標" } },
  { "name": "goal pause", "description": "Pause the goal", "icon": "debug-pause", "command": "acme.pause" }
]
```

- `name` is one or two lowercase words without the slash, and cannot have `breezell` in it.
- With `command` (one of the plugin's own), picking the row runs it with `{ slot: "chat.input.slash", conversationId }`.
- With none, picking it puts `/name ` in the box to be written on. What is sent then is for the plugin's
  [send handler](chat.md#a-message-before-it-is-sent): without one it goes to the AI as an ordinary message.
- At most 8 per plugin. Each row says which plugin it is from. Typing a space means the rest are words: the
  menu keeps only names that go on like that, and closes when none does, so the message can be sent.

## Pages

```json
{ "id": "notes", "title": "Notes", "entry": "ui/notes.html", "slot": "chat.input.above", "height": 64,
  "network": ["https://api.example.com"] }
```

| `slot` | Where | Height up to |
|---|---|---|
| `chat.input.above` | Above the chat box | 320 |
| `chat.messages.top` | Above the messages | 320 |
| `chat.landing` | On the empty chat page | 480 |
| `chat.input.companion` | Floating on the chat box, see [below](#a-companion-on-the-chat-box) | 240 |
| `titlebar.center` | The middle of the title bar, in place of the search bar, see [below](#a-page-in-the-title-bar) | 30 |
| none | Only where a patch or a fence puts it | 2000 |

The page runs in a frame with an origin of its own. It cannot reach Breezell's window, its storage or
its commands, and always shows a line saying which plugin it is from. It loads the plugin's own files
and nothing else, unless it lists https origins in `network`: those it may connect to and load images
and media from, but no scripts or styles. A framework is fine: bundle it into the plugin. Breezell's
theme is available as `--vscode-*` CSS variables.

```js
const vscode = acquireVsCodeApi();
addEventListener('message', ({ data }) => {
	if (data?.type === 'breezell.surface.context') {
		draw(data.context);                     // where it is, without any extension code
	}
});
vscode.postMessage({ __breezellSurfaceReady: true });    // tell me again, I am listening now
vscode.postMessage({ __breezellSurfaceHeight: 240 });    // the room it needs, within what its place allows
```

The context has ids (`conversationId`), and for a fence its `language`, `code` and `messageIndex`. To
talk to the plugin's code, listen to `vscode.breezell.ui.onDidOpenSurface`.

A page in one of the framed places with nothing to show can take no room at all: declare `"height": 0`, or
send `{ __breezellSurfaceHeight: 0 }`, and ask for room when it has something. It stays loaded meanwhile.

## A companion on the chat box

A page that floats on top of the chat box with no frame or line of its own, a pet for one. It takes no room, and everything it draws stays inside its rectangle.

```json
{ "id": "pet", "title": "Desk Pet", "entry": "ui/pet.html", "slot": "chat.input.companion", "width": 96, "height": 96 }
```

It floats over Breezell's screen, so it needs `ui.modify`, and a plugin has one. While the mouse is on it, Breezell says whose it is. Make your page's background transparent. It shows from the first thing it asks for. Its whole rectangle catches the mouse unless it names the parts that should, so keep that small:

```js
vscode.postMessage({ __breezellCompanion: { width: 96, height: 96, left: 120, lift: 0, ms: 0, hidden: false } });
```

`left` is from the left end of the box and `lift` up from it, `ms` how long moving there takes. Any of them can be left out. Each request sets the time anew, so don't repeat a place with no `ms` during a move: that ends it at once. Breezell keeps it on the box, between 32 and 240 pixels wide and tall, and answers with where it really is. While something waits on the user it stays on the box at 96 pixels at most, so ask for less then. After a failed turn it does the same until the user has seen it: a click on it, which Breezell takes and the page never hears, or leaving the conversation. Nothing else in the message goes anywhere.

A frame catches everything over its rectangle, whatever is drawn there, so what is empty in it blocks the chat beneath. Name the parts that should catch the mouse, and the rest lets it through:

```js
vscode.postMessage({ __breezellCompanion: { hit: [{ x: 40, y: 8, width: 100, height: 200 }] } });
```

`hit` is at most 4 rectangles from the frame's top left corner, to send again whenever they change. Without it the whole frame catches the mouse, as a page with buttons anywhere needs. With it Breezell sees the mouse only until it gets onto one of them, so tell it when the mouse leaves. The wheel over your page stays in your page unless you pass it on, and Breezell scrolls the chat only with the mouse over the page:

```js
element.addEventListener('pointerleave', () => vscode.postMessage({ __breezellCompanion: { mouseOut: true } }));
document.addEventListener('wheel', e => vscode.postMessage({ __breezellCompanion: { scroll: { deltaX: e.deltaX, deltaY: e.deltaY } } }), { passive: true });
```

Its page is told, with no text from the chat in any of it:

| Message `type` | With | When |
|---|---|---|
| `breezell.surface.context` | `context: { conversationId, language }` | At the start, and when the language changes |
| `breezell.companion.layout` | `left`, `lift`, `width`, `height`, `boxWidth`, `maxLift`, `restricted`, `zoom` (the window's: divide a distance in `screenX` or `screenY` by it to get your pixels) | It moved, or the room changed |
| `breezell.companion.pointer` | `x`, `y` from its own corner | The mouse moved over the chat, a few times a second |
| `breezell.companion.chat` | `activity` (`none`, `thinking`, `writing`, `working`, `waiting`), `tool` while working (`terminal`, `edit`, `search`, `web`, `other`) | What the chat is doing changed. Needs `chat.events` |
| `breezell.companion.turn` | `outcome` (`done`, `failed`) | A turn in its conversation ended. Needs `chat.events` |
| `breezell.companion.typing` | | A key was pressed in the chat box, at most ten times a second. Needs `chat.events` |

A page is made for each chat box and starts over when the user changes conversation, so keep what must last in the plugin's code. [Desk Pet](https://github.com/BreezellCode/BreezellCode/tree/main/plugins/examples/pet) is a whole one.

## A page in the title bar

`"slot": "titlebar.center"` puts a page in the middle of the title bar, where the search bar is. It
needs `ui.modify` (not `ui.contribute`: it stands on Breezell's own screen with no line saying whose it
is), one per plugin, and one plugin's at a time: the first allowed one. The notification bell and the
update button stay beside it. While the debug toolbar shares the middle, the search bar comes back.

```json
"surfaces": [{ "id": "titlebar", "title": "Activity Island", "entry": "ui/titlebar.html", "slot": "titlebar.center", "width": 220, "height": 26 }]
```

- `width` 120 to 480 (220 if left out), `height` 16 to 30 (26). The page draws everything: the item is
  transparent and the page's frame fills it.
- The page asks for a width as what it shows changes: `postMessage({ __breezellTitlebar: { width } })`.
  Breezell animates the change. It stands for the search bar, so a click on it should open the search:
  `postMessage({ __breezellTitlebar: { openSearch: true } })`. Neither reaches the plugin's code.
- Its `breezell.surface.context` brings `title` (what the search bar would say: the workspace's name,
  or "Search"), `windowFocused` and `language`, and again whenever one changes.
- `PluginSurface.screenRect()` in the plugin's code says where the page is on the screen, for an
  [overlay window](windows.md#overlay-windows) to start from it.

[Activity Island](https://github.com/BreezellCode/BreezellCode/tree/main/plugins/examples/island) is a whole one.

## Settings in Feature Options

A card with your plugin's settings, in Box > Feature Options, drawn by Breezell and saying whose it is. Box search finds it. It needs `ui.contribute`.

```json
"options": {
  "title": "Desk Pet", "l10n": { "zh-TW": "桌面寵物" },
  "items": [
    { "setting": "deskPet.visible", "title": "Show on the chat box" },
    { "setting": "deskPet.size", "title": "Size", "description": "How big she is.", "choices": [
      { "value": "small", "title": "Small" },
      { "value": "large", "title": "Large", "l10n": { "zh-TW": "大" } }
    ] }
  ]
}
```

Each `setting` must be in your own `contributes.configuration`, and one of these:

| Setting | Shows |
|---|---|
| `"type": "boolean"` | A switch |
| `"type": "string"` with an `enum` | `choices` taken from it (2 to 6) |
| `"type": "number"` or `"integer"` with `minimum` and `maximum` (and `multipleOf` for the step) | A slider *(new)* |
| `"type": "string"`, `"format": "color-hex"` | A colour picker, `#rrggbb` *(new)* |
| `"type": "string"` | A text field, up to its `maxLength` or 200 characters *(new)* |

At most 12 settings. One named after Breezell is refused. Breezell also checks at run time that your plugin is the one that registered the setting, so it writes only your own. Your code hears of a change as usual, with `onDidChangeConfiguration`.

## Patches

```json
{ "region": "chat.input.attach", "hide": true }
{ "region": "chat.input.mcp", "order": -1 }
{ "region": "chat.message.user", "style": { "borderColor": "var(--vscode-focusBorder)", "borderRadius": "12px", "maxWidth": "80%" } }
{ "region": "chat.landing", "replaceWith": "myLanding" }
```

| Part | What it takes |
|---|---|
| `chat.surface` | style: `backgroundColor`, one of the theme's own (below), `backgroundImage` |
| `chat.landing` | hide, replace, text style |
| `chat.landing.hero` | hide, replace |
| `chat.landing.hints` | hide |
| `chat.messages` | replace |
| `chat.rail` | hide |
| `chat.message.user`, `chat.message.assistant` | text style, `width`, `minWidth`, `maxWidth` |
| `chat.turnStats` | hide, text style, `opacity` |
| `chat.input.frame` | frame style, `backgroundColor` one of the theme's own |
| `chat.input.mode` | hide |
| `chat.input.mention`, `.browser`, `.attach`, `.imageMode`, `.quickPhrases`, `.promptOptimize`, `.mcp` | hide, order |
| `box.page` *(new)* | The page behind every Box page: `backgroundColor` one of the theme's own, `backgroundImage` |
| `quickEdit.widget` *(new)* | The Ctrl+K box: frame style, `backgroundColor` one of the theme's own |
| `tooltip` *(new)* | Breezell's tooltips: frame style, `color`, `fontSize`, `fontFamily`, `padding` |

Text style is `backgroundColor`, `backgroundImage`, `color`, `borderColor`, `borderRadius`, `borderWidth`,
`padding`, `margin`, `gap`, `boxShadow`, `fontSize` (9 to 32px), `fontWeight`, `fontFamily`, `lineHeight` (1 to 3),
`textAlign`, `letterSpacing`, `textTransform` and `transition`. Frame style is `backgroundColor`, `borderColor`,
`borderRadius`, `borderWidth`, `boxShadow` and `transition`.

A value is one plain value of that kind: no `url()`, selectors, `calc()` or a second declaration. `var()` takes
`--vscode-*` and `--breezell-*`.

- `borderWidth` goes up to 4px; `padding`, `margin`, `gap` and `borderRadius` up to 64px or 4em; only
  `borderRadius` takes a percentage (up to 50).
- `width` and `height` go up to 2000px or 100% and down to 48px or 20%, so a part cannot be made to vanish
  that way; a minimum may be 0.
- `boxShadow`: up to three layers, offsets up to 16px, blur up to 48px, spread up to 8px, so a shadow cannot
  cover what is beside its part.
- `backgroundImage`: a gradient, or an image file of your plugin's as `plugin:assets/paper.png` (png, jpg, gif,
  webp or avif, up to 2 MB).
- `transition` animates only what a plugin can set (colours, shadow, opacity), for up to a second.
- There is still no way to position, layer, transform, clip or hide anything with style.

What is on `chat.surface`, `chat.input.frame`, `box.page` and `quickEdit.widget` has to stay readable, so their
`backgroundColor` is `transparent` or `var(--vscode-<x>-background)`, with `<x>` one of `editor`, `sideBar`, `panel`,
`input`, `editorWidget`, `dropdown`, `menu`, `quickInput`, `notifications`.

When plugins disagree, the plugin whose id sorts first has it, so the outcome does not depend on which
started first. A part replaced by one plugin stays replaced if another hides it.

A page in place of `chat.messages` or `chat.landing` always offers the user a way back to the original.
And Breezell's message list comes back by itself while a tool waits for approval, a question waits for
an answer or an error is showing, and in the modes behind an unlock. The page stays loaded behind it.
Pages in `chat.messages.top` and `chat.input.above` make room in the same cases, and each of those places
takes at most a quarter of the chat's panel, however many plugins put a page there.

**No plugin can change** the account, plans, billing, upgrades, quota, custom API settings, the model
picker, Send and Stop, the context meter, tool approvals, errors, the Box's cards about these, the plugin
pages, permission dialogs or updates. These are not parts of the list, and naming one gets a clear refusal.
Tokens reach them only as the theme reaches them, and what the user must read keeps its contrast (below).

## Breezell's variables (tokens) *(new)*

```json
"tokens": {
  "bg-1": "#fffbe8", "bg-2": "#f6f1e3", "fg-1": "#2b2b2b", "border-2": "#e2d9c3",
  "accent": "#7a4b1f", "accent-fg": "#ffffff",
  "chat-font-family": "Lora, Georgia, serif", "bubble-radius": "18px", "card-shadow": "0 2px 8px rgba(0,0,0,.08)"
}
```

A token is one of Breezell's own design variables, written with or without `--breezell-`. Breezell's screens
read them where they would read the theme, so a plugin can repaint every screen at once; a token nobody sets
changes nothing.

| Tokens | What they colour or shape |
|---|---|
| `bg-1`, `bg-1-alt`, `bg-2`, `bg-2-alt`, `bg-2-hover`, `bg-3` | Backgrounds of every screen |
| `fg-0` to `fg-4` | Text, from strongest to faintest |
| `border-1` to `border-4`, `field-bg`, `field-border`, `field-border-focus`, `ring-color`, `link-color`, `warning` | Lines, fields, focus, links |
| `accent` + `accent-fg` | Buttons and the current choice (a pair, below) |
| `card`, `card-border`, `card-shadow` | Box cards and the chat's floating panels |
| `chat-font-family`, `chat-font-size`, `chat-background` | The chat panel; `chat-background` is a gradient or `plugin:` image |
| `bubble-radius`, `bubble-padding` | The user's message bubbles |
| `input-radius`, `input-shadow` | The chat box |
| `send-bg` + `send-fg`, `approve-bg` + `approve-fg`, `reject-bg` + `reject-fg`, `error-bg` + `error-fg` | Send, Apply and Reject on tool calls, error cards (pairs) |

Each takes a value of its kind, checked as a style is. **The pairs** colour what the user must always be able to
read: they are set together, both as written-out colours (`#rrggbb`, `rgb()`, `hsl()`), opaque, and with a contrast
of at least 4.5 (WCAG AA); otherwise neither is used. An error card keeps the theme's text colours whatever your
palette is, unless you set the error pair. A token may also take its value from one of your own settings, such as
a colour the user picks in Feature Options: `"link-color": { "setting": "myPlugin.accent" }` (not for a pair).
When plugins set the same token, the plugin whose id sorts first has it.

## Fonts and images *(new)*

```json
"fonts": [{ "family": "Lora", "file": "fonts/Lora.woff2" }, { "family": "Lora", "file": "fonts/Lora-Bold.woff2", "weight": "700" }]
```

A font is a `.woff2`, `.woff`, `.ttf` or `.otf` file in your plugin, up to 2 MB, at most 8. Breezell reads the file
and loads it under a name of its own, so a `fontFamily` or token of yours that names `Lora` gets your font, and no
plugin can replace a font the rest of the screen uses. An image is named as `plugin:<path>` in `backgroundImage`
or `chat-background`, read from your plugin the same way. Nothing is fetched from an address.

## A stylesheet *(new)*

```json
"stylesheet": "look.css"
```

```css
:root { --breezell-bg-1: #fffbe8; --breezell-fg-1: #2b2b2b; --breezell-chat-font-family: Lora, serif; }
::part(chat.message.user), ::part(chat.message.assistant) { border-radius: 16px; padding: 10px 14px; }
::part(box.page) { background-image: linear-gradient(#fffbe8, #f6f1e3); }
```

The file (up to 64 KB) is another way of writing tokens and patches, not CSS the screen runs: Breezell reads
`:root` rules of its variables and `::part(<name>)` rules of the parts above, with comments, and checks every value
as in `package.json`. Any other selector, an at-rule (`@import`, `@font-face`, `@media`) or `!important` is left out,
and `validate` lists each. What `package.json` declares wins over the stylesheet.

## Looks that follow your settings *(new)*

A patch or a set of tokens can hold only while one of your own settings has a value:

```json
"patches": [{ "region": "chat.landing", "style": { "padding": "8px" }, "when": { "setting": "myPlugin.dense", "value": true } }],
"tokens": [
  { "values": { "bg-1": "#fffbe8" } },
  { "values": { "bg-1": "#101418", "fg-1": "#e6e6e6" }, "when": { "setting": "myPlugin.theme", "value": "night" } }
],
"variants": {
  "setting": "myPlugin.theme",
  "values": {
    "paper": { "tokens": { "accent": "#7a4b1f", "accent-fg": "#ffffff" } },
    "night": { "tokens": { "accent": "#c8a97e", "accent-fg": "#101418" }, "patches": [{ "region": "chat.surface", "style": { "backgroundColor": "var(--vscode-editor-background)" } }] }
  }
}
```

`variants` is the same as a `when` on each of its tokens and patches. The setting must be in your own
`contributes.configuration`, and the value of its type. Put the setting in Feature Options (`ui.options`) and
the user switches your looks there; your code can switch them too, by writing its setting, and Breezell redraws.
Within your plugin a later set of tokens wins over an earlier one, so a variant wins over the base. At most 16
sets of tokens and 32 patches in all.

## Code fences

```json
{ "language": "chart", "surface": "chart" }
```

A fence in that language is drawn by that page once it is complete: until then it shows as code, and it
is given the fence's text as its context. A language for code or data, which the user has to be able to
read, copy and apply, cannot be taken (`typescript` and `ts`, `python`, `json`, `bash`, and so on), nor what
Breezell draws itself (`mermaid`, `causal`, `diff`, `markdown`, `math`): `validate` tells you. When plugins
want the same language, the plugin whose id sorts first has it.

## Modes

```json
{ "id": "reviewer", "title": "Reviewer", "description": "Reads before it writes.", "base": "agent",
  "icon": "checklist", "instructions": "modes/reviewer.md", "l10n": { "zh-TW": "審查員" },
  "descriptionL10n": { "zh-TW": "先讀再寫。" } }
```

`base` is `normal`, `plan`, `analyze` or `agent`. The mode is that mode: its tools, approvals, limits and
billing are all that mode's, and the file's text (up to 8,000 characters) is added to what the AI is told
while the mode is picked. The modes behind an unlock cannot be a base. The mode ends when the picker moves
to another mode, and it does not come back by itself. At most 4 per plugin.

## Sign-in tiles *(new)*

A tile on **Box › Models › Sign in**, beside Breezell's own sign-ins, for a service or tool the plugin
connects to: a switch, the plugin's note, and what the plugin says of the connection. Nothing on it can be
typed into, so a tile never takes a password or a key: the user signs in to the service in its own app,
and the plugin connects to that. Needs a Breezell newer than 1.4.64; at most 2 tiles per plugin.

```json
"contributes": {
	"configuration": {
		"properties": {
			"myService.enabled": { "type": "boolean", "default": false, "scope": "application", "description": "Connect My Service" },
			"myService.deleteThere": { "type": "boolean", "default": false, "scope": "application", "description": "Also delete there" }
		}
	},
	"commands": [
		{ "command": "myService.check", "title": "Check My Service Again" },
		{ "command": "myService.sync", "title": "Sync My Service" }
	],
	"breezell": {
		"ui": {
			"signIns": [{
				"id": "myService", "title": "My Service", "icon": "plug",
				"setting": "myService.enabled", "switchTitle": "Connect My Service",
				"description": "Sign in to My Service in its own app first; Breezell never asks for your password.",
				"consent": { "title": "Connect My Service?", "message": "What it reads and where it goes.", "agree": "Connect" },
				"command": "myService.check",
				"actions": [{ "title": "Sync now", "command": "myService.sync", "description": "Brings your items in." }],
				"options": [{
					"setting": "myService.deleteThere", "title": "Also delete there",
					"description": "Deleting here also deletes it in My Service.",
					"confirm": { "title": "Also delete in My Service?", "message": "That cannot be undone." }
				}]
			}]
		}
	}
}
```

| Field | What it is |
|---|---|
| `id` | The tile's id, for `setSignInStatus`, `agents` and a launcher |
| `title`, `l10n` | Its name (40 characters), not named after Breezell |
| `icon` | A codicon's name. A tile takes no image: a brand's logo is not the plugin's to show |
| `setting` | One of the plugin's own boolean settings, `false` by default: what the switch turns. The user turns it on |
| `switchTitle`, `switchL10n` | What the switch says |
| `description`, `descriptionL10n` | A note shown whatever the state (600 characters) |
| `consent` | Asked before the switch turns on: `title`, `message` (1,200 characters), `agree`, with `l10n`, `messageL10n`, `agreeL10n` |
| `command` | One of the plugin's commands: what the page's **Check again** runs |
| `actions` | Up to 3 buttons on its page while connected, each running one of the plugin's commands; `description` is said under the switches and on the button's tooltip |
| `options` | Up to 3 more switches while the tile's is on, each over another boolean setting of the plugin's own; `confirm` asks before one turns on |
| `agent` | `true`: the connection answers conversations, see [An agent of your own](own-agent.md) |

While the switch is on, the plugin says how the connection stands with
`vscode.breezell.ui.setSignInStatus(tileId, status)`; `undefined` forgets it, and so does an extension host
that stops:

```ts
await vscode.breezell.ui.setSignInStatus('myService', {
	connected: true,
	account: [{ label: 'Email', value: 'me@example.com' }, { label: 'Plan', value: 'Pro' }],
	usage: [{ label: 'This week', percent: 42, detail: 'Resets Monday, 9:00' }],
});
```

- `busy`: still finding out; `detail`: one line under the state, such as why it is not connected (300
  characters).
- `account`: up to 8 rows of a label (40 characters) and a value (160), while connected.
- `usage`: up to 6 bars of a label (40 characters), a percent from 0 to 100 and a line under it (120),
  such as when it resets. Breezell colours a bar from 70% and from 90%.
- An agent's limits can also show at its chat box, for the model picked there (Breezell 1.4.760 and newer;
  an older one shows the bars on the page only). Say more about a bar: `windowMinutes`, how long its limit
  runs (300 for five hours), or `shortLabel` for one without a fixed length (a calendar month); `resetsAt`,
  when it resets, in Unix milliseconds; `families`, the model families it counts for (left out: the whole
  account); `modelScope`, the model in that family it is for. A bar without `windowMinutes` and `shortLabel`
  stays on the page only.
- Every text is shown as one plain line. Say nothing, and run nothing, while the switch is off.
- `"launcher": { "signIn": "myService" }` gives the plugin a page in Box: its tile's page (see
  [Opening a plugin](manifest.md#opening-a-plugin)).

## Spaces in Box *(new)*

A space of the plugin's own in **Box**: an entry in the space switcher at the top of Box's sidebar, after
Breezell's own spaces, and its pages in the sidebar under it. Breezell draws each page from blocks the
plugin declares (headings, text, rows, bars, lists, buttons and controls over the plugin's own settings),
in Breezell's own look; a page can also be the plugin's own HTML, in an isolated frame. Every page says
whose it is, and the space's tile carries the plugins' mark. Needs a Breezell newer than 1.4.691; one space
per plugin, 12 pages a space, 24 blocks a page.

```json
"contributes": {
	"commands": [
		{ "command": "studio.refresh", "title": "Studio: Refresh" },
		{ "command": "studio.open", "title": "Studio: Open a job" }
	],
	"configuration": {
		"properties": {
			"studio.autoRefresh": { "type": "boolean", "default": true, "description": "Refresh by itself" },
			"studio.mode": { "type": "string", "enum": ["fast", "careful"], "default": "fast", "description": "How jobs run" }
		}
	},
	"breezell": {
		"ui": {
			"spaces": [{
				"id": "studio", "title": "Studio", "l10n": { "zh-TW": "工作室" },
				"subtitle": "Jobs · Settings", "icon": "rocket",
				"pages": [
					{ "id": "overview", "title": "Overview", "description": "What it is doing now.", "blocks": [
						{ "type": "text", "text": "Waiting…", "state": "news" },
						{ "type": "rows", "title": "Status", "state": "status" },
						{ "type": "meters", "title": "Quota", "state": "quota" },
						{ "type": "button", "command": "studio.refresh", "title": "Refresh", "icon": "refresh" },
						{ "type": "heading", "title": "Jobs" },
						{ "type": "list", "state": "jobs", "command": "studio.open" }
					] },
					{ "id": "settings", "title": "Settings", "blocks": [
						{ "type": "setting", "setting": "studio.autoRefresh", "title": "Refresh by itself" },
						{ "type": "setting", "setting": "studio.mode", "title": "Mode", "choices": [{ "value": "fast", "title": "Fast" }, { "value": "careful", "title": "Careful" }] }
					] },
					{ "id": "editor", "title": "Editor", "frame": { "entry": "pages/editor.html" } }
				]
			}]
		}
	}
}
```

What a block shows from the plugin goes under the name in its `state`, sent with
`vscode.breezell.ui.setState(spaceId, values)`: a text for a text block, rows for a rows block, bars for a
meters block, items for a list. Each call is merged into what was sent before, and `null` takes a name's
content away. What was sent goes when the extension host stops: send it again when the plugin starts.

```ts
await vscode.breezell.ui.setState('studio', {
	news: 'Two jobs ran today.',
	status: [{ label: 'Mode', value: 'fast' }, { label: 'Last run', value: '10:24' }],
	quota: [{ label: 'Today', percent: 40, detail: 'Resets at midnight' }],
	jobs: [{ id: 'job-1', title: 'Render', detail: 'Running', icon: 'sync' }],
});
```

- A button runs one of the plugin's own commands. Picking a list item runs the list's `command` with
  `{ item: <its id> }`, and only for an item the plugin sent.
- A `setting` block draws the control its setting's type takes, as Feature Options does: a switch for a
  boolean, a slider for a number with a `minimum` and `maximum`, a colour for `"format": "color-hex"`, a
  text field for a string, and a choice for a string with an `enum` (the block names each value in
  `choices`). It reads and writes only a setting the plugin registered itself.
- A `frame` block, or a page's `frame`, is the plugin's own HTML page, as [Pages](#pages) are: the plugin
  hears of its opening in `ui.onDidOpenSurface`, under the id `space:<space>/<page>`, or
  `space:<space>/<page>/<index>` for a block.
- Every text the plugin sends is shown as plain lines, within the limits below. A name in `state` holds one
  type of content: a block showing it as another type is left out.
- What a Breezell does not know (a field, a block type of a newer Breezell) is passed over, so a plugin can
  use what is new and still load in an older Breezell, with what that one knows.

<!-- generated from Breezell's plugin UI definition by sync-ui-definition.mjs: edit the definition, not this -->
### ui.spaces

Box: the space switcher, and the space's own sidebar and pages. At most 1 a plugin; needs the "ui.contribute" permission.

#### space

A space of the plugin's own in Box: an entry in the space switcher, and its pages in the sidebar.

| Key | Takes | |
| --- | --- | --- |
| `id` | an id: a letter, then letters, digits, _ or - | required |
| `title` | text, at most 40 characters; translations in "l10n" | required. Its name in the switcher. |
| `subtitle` | text, at most 40 characters; translations in "subtitleL10n" | optional. The line under its name. |
| `icon` | a codicon's name, or plugin:<path> to an image (png, jpg, gif, webp, avif) | optional. Its tile in the switcher; the plugins' icon when not given. |
| `pages` | a list of pages, at most 12 | required |

#### page

A page of the space: its entry in the space's sidebar, and what it shows: blocks Breezell draws, or a page of the plugin's own.

| Key | Takes | |
| --- | --- | --- |
| `id` | an id: a letter, then letters, digits, _ or - | required |
| `title` | text, at most 40 characters; translations in "l10n" | required |
| `description` | text, at most 200 characters; translations in "descriptionL10n" | optional. Said under the page's title. |
| `blocks` | a list of blocks, at most 24 | optional |
| `frame` | a frame | optional. The page is a page of the plugin's own: give this or "blocks". |

#### block

One part of a page, picked by "type". Breezell draws every one of them in its own look.

#### block "heading"

A heading over the blocks after it.

| Key | Takes | |
| --- | --- | --- |
| `title` | text, at most 40 characters; translations in "l10n" | required |
| `description` | text, at most 200 characters; translations in "descriptionL10n" | optional. A line under it. |

#### block "text"

A paragraph: the plugin's words, or what it sends at run time under "state" (which then takes their place).

| Key | Takes | |
| --- | --- | --- |
| `text` | text, at most 600 characters; translations in "textL10n" | optional |
| `state` | a name: a letter, then letters, digits or _ (32 at most) | optional |

#### block "rows"

Rows of a label and a value, which the plugin sends at run time.

| Key | Takes | |
| --- | --- | --- |
| `title` | text, at most 40 characters; translations in "l10n" | optional |
| `state` | a name: a letter, then letters, digits or _ (32 at most) | required |

#### block "meters"

Bars of how much of something is used (0 to 100), which the plugin sends at run time.

| Key | Takes | |
| --- | --- | --- |
| `title` | text, at most 40 characters; translations in "l10n" | optional |
| `state` | a name: a letter, then letters, digits or _ (32 at most) | required |

#### block "list"

A list the plugin sends at run time; with "command", picking an item runs it with { item: <the item's id> }.

| Key | Takes | |
| --- | --- | --- |
| `title` | text, at most 40 characters; translations in "l10n" | optional |
| `state` | a name: a letter, then letters, digits or _ (32 at most) | required |
| `command` | one of the plugin's own commands (contributes.commands) | optional |

#### block "setting"

A control over one of the plugin's own settings, after its type: a switch, a number, a colour, a text, or a choice of its enum.

| Key | Takes | |
| --- | --- | --- |
| `setting` | one of the plugin's own settings (contributes.configuration) | required |
| `title` | text, at most 40 characters; translations in "l10n" | required |
| `description` | text, at most 200 characters; translations in "descriptionL10n" | optional. Said under the control. |
| `choices` | a list of choices, at most 6 | optional. For a setting with an enum: a title for each value offered. |

#### choice

One value of the setting's enum, as the control names it.

| Key | Takes | |
| --- | --- | --- |
| `value` | text, at most 200 characters | required. A value of the setting's enum. |
| `title` | text, at most 40 characters; translations in "l10n" | required. What the control calls it. |

#### block "button"

A button that runs one of the plugin's own commands.

| Key | Takes | |
| --- | --- | --- |
| `command` | one of the plugin's own commands (contributes.commands) | required |
| `title` | text, at most 40 characters; translations in "l10n" | required |
| `description` | text, at most 200 characters; translations in "descriptionL10n" | optional. Its tooltip. |
| `icon` | a codicon's name | optional |

#### block "frame"

The plugin's own page among the blocks, in an isolated frame under a line naming the plugin.

| Key | Takes | |
| --- | --- | --- |
| `entry` | an .html page inside the plugin | required |
| `height` | a whole number from 32 to 2000 | optional. Pixels; 240 when not given. |
| `network` | https origins, at most 8 | optional. https origins it may reach; none unless listed. |

#### frame

The plugin's own page, in an isolated frame under a line naming the plugin: no script of it runs in Breezell's window.

| Key | Takes | |
| --- | --- | --- |
| `entry` | an .html page inside the plugin | required. The page. |
| `network` | https origins, at most 8 | optional. https origins it may reach; none unless listed. |
<!-- end of the generated reference -->
