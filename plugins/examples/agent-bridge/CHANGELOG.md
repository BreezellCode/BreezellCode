# Changelog

## 1.2.19

- While Claude Code writes the report of a review, the editor says so at once, instead of showing nothing until the report is whole. Requires a Breezell that shows a review's progress.

## 1.2.18

- Gemini and Claude Code models stay available when a check in the background gets no answer, for example while your network or proxy drops for a moment. Before, one missed check took the models away: the next message failed with “is not running or not allowed now”, and a reply under way was cut off.
- Opened before your network or proxy is ready, the plugin checks again by itself instead of waiting for you to press Check again.

## 1.2.17

- Gemini sees the pictures you send, and the screenshots its tools take, at any size. Antigravity CLI only shows its model a picture of up to about 10 KB directly, so larger ones could be described by guesswork. Start a new conversation for this: one begun with an earlier version tells you when it cannot see a picture.

## 1.2.16

- With live screen control on, Claude Code starts on the screen right away instead of reading its own computer-use guide first.
- With live screen control on, Claude Code and Gemini begin the next thing you ask for on the screen sooner.
- With programs kept between replies, at most three wait at once, so several conversations no longer add up in memory.

## 1.2.15

- Claude Code’s to-do list shows in full again with newer versions, which add and change one item at a time. The list goes on with the conversation after a reply was stopped or the editor was closed, and conversations brought in from Claude Code show it too. Models that Claude Code gives no to-do tools have no list.
- After an interrupted reply, the next message tells Claude Code which items were still open. Requires Breezell 1.4.767 or later.
- With a compatible editor, what you say while Claude Code works reaches it before its next step, without ending the reply.

## 1.2.14

- Disable Claude Code’s native Agent and Task tools in bridge sessions. Use the editor’s subagent tools instead, and remove the separate Claude Code model switch.
- Classic Gemini uses the same editor tools and blocks native delegation with a per-conversation hook where supported. Managed Gemini keeps its existing runtime.
- With a compatible editor, both bridges use Box → Feature options → Subagent model. On inherits the conversation model; Off asks before each launch. Requires the editor update for the new tools.

## 1.2.13

- Fixed a Windows issue that could prevent Gemini conversations from starting when Windows abbreviates the current user’s security identifier. The bridge still requires private folders and rejects grants to other accounts.

## 1.2.12

- Gemini conversations can use Breezell’s system prompt, skills, mode-specific tools, approvals and tool cards. The switch is on by default with compatible Breezell builds and agy 1.5.31 or later. Claude Code and other agy models retain their existing behavior.
- Added brief tool descriptions, on-demand help and turn-scoped image and PDF text access. Compatible conversations support resume, keep-alive and manual compression.
- Verify the local connection and both hooks before releasing a message. Two hooks deny the three built-in tools still visible in agy 1.5.31 and the unprefixed `call_mcp_tool`. The bridge leaves agy’s global configuration unchanged.

## 1.2.11

- Added an optional automatic proxy switch to the Antigravity CLI tile. It checks the existing connection first, then verifies each fallback with agy itself. The tile shows the connection source or a network error.
- Supports HTTP, HTTPS and SOCKS5 proxies on Windows, WSL, macOS and Linux. The selected connection is used for agy conversations and usage checks. Claude Code and system proxy settings stay unchanged.

## 1.2.10

- On Breezell builds with plugin quota support, the chat input shows the limits that apply to the selected Claude Code or Antigravity CLI model. Hover to see usage and reset times. Older builds still show the bars on the plugin page.
- After a conversation turn, the bridge refreshes limits in the background when the five-minute cache expires. Concurrent replies share a read.

## 1.2.9

- Claude Code's weekly limits show again in the plugin's page: Claude Code 2.1.347 writes how far into the week it is (`day 3 of 7`) between the share used and the reset, and that line was being skipped, so only the per-model week was shown.
- What Claude Code and Antigravity CLI start themselves (their hooks and their own MCP servers) gets the settings Breezell gives its agents' commands: HyperFrames opens no browser, installs none of its skills into other agents' folders, checks for no updates and sends no telemetry, and a variable you set in `terminal.integrated.env` keeps your value. Needs Breezell 1.4.755 or later.

## 1.2.8

- Myth mode with Claude Code and Antigravity CLI: they now have Myth mode's memory, where they keep what they learn of a project for later conversations, as Breezell's own model does. It runs without asking, and with Breezell 1.4.750 or later it is there from the start of a Myth reply.
- A tool Breezell adds after this version of the plugin reaches Claude Code and Antigravity CLI as Breezell describes it, instead of being left out.

## 1.2.7

- Built with the current plugin kit (its typings and packing tool). Nothing else changes.

## 1.2.6

- Antigravity CLI: Breezell's context panel shows what an agy conversation's context holds, as agy itself counts it: its system prompt, its tools (Breezell's among them), rules, skills, MCP tools and subagents, as for Claude Code. With Breezell 1.4.743 or later, the rules agy carries in the conversation are no longer counted twice.
- Antigravity CLI: compressing a conversation by hand in Breezell works with agy 1.3.5 or later, through agy's own `/compact`.
- Antigravity CLI reads files without asking, as Claude Code does. A read it refuses all the same (a file under `.vscode`), or a call of its own MCP servers it refuses, no longer ends the reply without a word: its row says it did not run, and the reply's end names what was refused.
- Antigravity CLI: a project's own MCP servers and hooks (`.agents/mcp_config.json`, `hooks.json`) load in projects agy was not told to trust, for that conversation only.
- The Breezell versions the plugin runs on are declared (1.4.65 and later), for Breezell 1.4.743's plugin market.

## 1.2.5

- Antigravity CLI: its orchestration modes, Orchestrator (Neon), (Carbon) and (Argon), are no longer listed in Breezell's model picker as models of their own.
- Antigravity CLI: the thinking that leads up to a question or a tool approval shows before it opens, not after you answer; agy's thinking is no longer read while a call of Breezell's tools waits.
- Antigravity CLI in WSL: a call of Breezell's tools that waits a long time for your approval or your answer no longer fails after about five minutes with "Breezell is not reachable".

## 1.2.4

- Breezell's own tools for Claude Code and Antigravity CLI: `run_script`, a script of Breezell's read, search and edit calls whose changes show and are reviewed as Breezell's own edits; deleting and renaming files and folders, saving a memory, finding a setting, reading your terminals, and Breezell's browser and database tools, in the modes where Breezell's own model has them. Breezell asks you before them where its settings say so. A script that changed only one file is answered with a reminder that one edit call does that. Needs Breezell 1.4.7; an older Breezell's agents are not told of tools it does not offer.
- A mode a plugin added, picked for the conversation, reaches Claude Code and Antigravity CLI: they are told its instructions once, and again when they change or the mode ends. Needs a Breezell newer than 1.4.697.
- A message you send while Claude Code's subagents are at work no longer stops them: the reply ends, its subagents go on, and the next reply tells what they did and when they finished. With Box › Feature options › Subagents › "Stop subagents with the lead agent" off (the default), Stop does the same: the lead agent stops, its subagents finish, and their reports come with the next message. Needs a Breezell newer than 1.4.697 (for Stop, newer than 1.4.699).
- Breezell's own background requests on a Claude Code or Antigravity CLI model (a conversation's title, memories, a commit message) leave no Claude Code session or agy conversation behind, and are answered without the agent's tools, project instructions, hooks or MCP servers. Needs Breezell 1.4.7.
- Antigravity CLI: each call of agy's own MCP servers (`agy mcp list`) is asked about in Breezell as Breezell's own MCP tools are: it runs at once while auto-approve for MCP tools is on, and once you approve it otherwise. Turning auto-approve on or off counts from the next call, in a reply under way too. Before, with auto-approve off, agy refused such a call and ended its reply there with nothing said. Where agy still refuses one (in a project it does not trust it loads nothing Breezell gives it), Breezell asks you in its question card whether to let it through, or says why it stopped. A call agy refused no longer stays shown as running.

## 1.2.3

- Breezell's context panel shows what a Claude Code conversation's context holds, not all of it as the conversation: Claude Code's system prompt, its tools (Breezell's among them), CLAUDE.md files and Breezell's rules, skills, MCP tools, its agents, and the memories Breezell gave the message. Claude Code counts them as its /context does, while the reply is written, with no model request. Needs a Breezell newer than 1.4.697.

## 1.2.2

- With Breezell's memory boost on (Box › Experimental), Claude Code and Antigravity CLI have Breezell's memory lookup ready from the start of each message, so they look things up when it helps instead of first having to find the tool. Claude Code is also told it can look up what Breezell remembers about a file (its past changes and what came of them) before changing it. Needs a Breezell newer than 1.4.697.

## 1.2.1

- Teammates on Claude Code or Antigravity CLI in Breezell's Teams do their part themselves and ask you nothing, as Breezell's own teammates: only the team's lead talks to you. Claude Code's own subagents, its questions and its notebook edits are off for a teammate, so every change it makes goes through Breezell's tools, where the team sees whose file it is. Needs a Breezell newer than 1.4.694, whose Teams can put a teammate on Claude Code or Antigravity CLI.

## 1.2.0

- Less CPU and memory while Claude Code or Antigravity CLI is connected:
  - Coming back to Breezell starts fewer of their programs: it asks only whether you are still signed in, and takes the program, its version and your plan as found before while they are unchanged.
  - Breezell's windows, the ones the Agents page opens in the background included, take what one of them checked moments ago (the connection, the models, the usage bars) instead of each starting Claude Code and agy again.
  - A project's window opening again reads only the Claude Code conversations that changed since it was last open, not all of them.
  - Antigravity CLI's thinking as it is written is read with far less work: nothing while agy writes nothing, and only the steps that grew.
  - The usage bars on the tiles' pages refresh by themselves at most every 5 minutes (before: every minute); "Check again" refreshes them at once.
- Antigravity CLI in WSL: in a long conversation, its thinking could stop showing as it was written after a while; it now keeps showing to the end.
- "Keep running between messages…" on the Claude Code and Antigravity CLI tiles (off by default, one setting for both): after a reply, the conversation's agent keeps running for the time you choose, and your next message goes straight to it, so replies start sooner (Claude Code: about 1 s each). Each conversation kept holds about 200–300 MB of memory until it has been idle that long. The tiles' pages show the setting and how many are kept.

## 1.1.1

- Claude Code conversations brought in from outside Breezell: when a subagent or a command that Claude Code ran in the background ended, Claude Code's notice of it (`<task-notification>…`) showed as a message of yours. It no longer does: a subagent's call that went to the background now ends with its report, or as failed or stopped, and while it works it shows as working in the background instead of the note Claude Code gives its model when it starts. Conversations brought in earlier keep what they show.

## 1.1.0

- Antigravity CLI: Google's `agy` in Breezell's chat, on a tile of its own (Box › Models › Sign in › Antigravity CLI). Install it from antigravity.google, sign in with your Google account in agy, and turn the tile on. Its models are in the model picker; a model it offers at several effort levels shows once, with the levels in the model menu. It works in the conversation's project and goes on where it left off. It changes files and runs commands only with Breezell's own edit and terminal tools, so Breezell's auto-approve settings (or you) decide each one, and its changes are reviewed, kept or undone as Breezell's own. Its questions use Breezell's question card, and in Plan mode its plan shows as Breezell's plan card. Your MCP servers in Breezell, Breezell's memories and its language tools work for it. Nothing is written to agy's own settings. Its tile's page shows your plan's limits (5-hour and weekly, for Gemini models and for Claude and GPT models) and when each resets. While its model thinks, the chat shows "Thinking" with its time, and its thought summary as agy writes it down (every few seconds), complete once each step is done (needs a Breezell newer than 1.4.68). Its subagents show as Breezell's own: a row working in the background, and a page of their own with their thinking, words and calls; their edits and commands go through Breezell's tools on that page. Needs Breezell 1.4.66 or newer (the language tools: 1.4.68 or newer).
- Antigravity CLI's own MCP servers (`agy mcp list`) run in Breezell while Breezell's auto-approve for MCP tools is on (needs a Breezell newer than 1.4.68); otherwise agy refuses them, and its model knows they are off instead of trying them. "Delete in Antigravity CLI too" on its tile (off by default) deletes a conversation in agy, with its subagents' conversations, when you delete it in Breezell.
- Claude Code's subagents work on the model and the effort you picked for the conversation (before, Claude Code picked their models itself, a cheaper one at times). "Subagents use this conversation's model" on the plugin's page, on by default, gives that choice back to Claude Code when turned off, which uses less of your plan.
- Claude Code inside WSL working on a folder of this computer: its edits and lookups through Breezell's tools now reach the file (it names it /mnt/c/…, which Breezell knows as C:\…).

## 1.0.6

- Claude Code can use Breezell's language servers, as your editor has them: it can look up where something is defined, every place it is used, what calls a function and what it calls, a symbol's type and documentation, symbols by name, and the problems in a file. These lookups change nothing, so they run without asking and in every chat mode, and each one shows in the chat as Breezell's own step. Needs Breezell 1.4.68 or newer.

## 1.0.5

- Starting a dev server or a watcher no longer holds Claude Code's reply: the command goes to the background, and Claude Code goes on with its address. A wait Claude Code names for a server is not kept, and waiting on a server already running holds the reply for 30 seconds at most.

## 1.0.4

- Box › Models: Cache hits and Request records list each of Claude Code's model requests on its own row, as for Breezell's own models (before: one row a turn). Its subagents' requests are rows of their own too, and the rows add up to Claude Code's own count. The context ring follows each request while a turn is under way.
- With Entanglement picked, a Claude Code conversation says once, above its reply, that Claude Code works in Agent mode: Entanglement is a mode of Breezell's own models, and its Entanglement Dashboard does not apply.

## 1.0.3

- A new icon.

## 1.0.2

- Published by DreamfallSerena.
- The chat mode you pick applies to Claude Code. In Plan it plans with Claude Code's own plan mode and changes nothing; its plan shows as Breezell's plan card, which you can edit, and Execute has Claude Code carry it out in Agent mode. In Analyze it reads and answers, in Chat it answers; neither changes a file or runs a command. Needs Breezell 1.4.66 or newer.
- What Claude Code uses shows in Breezell: the context ring under the chat shows how much of its model's context the conversation takes, Box › Token usage lists its requests by model (its subagents' models too), and each reply carries its token count. Needs Breezell 1.4.66 or newer.
- Manual compress on the context ring compresses Claude Code's own context, in its session (its /compact), showing "Compressing…" as for Breezell's own models. The ring then shows the size Claude Code counts after it. When Claude Code compresses by itself because its context is full, the chat shows "Condensing" meanwhile, as it does for Breezell's own models. Needs Breezell 1.4.66 or newer.
- Your MCP servers in Breezell work in Claude Code. Breezell runs them with its own connections, so a server already signed in, or one on Windows while Claude Code runs in WSL, just works. Turning a server or tool off in Breezell turns it off for Claude Code too, Plan and Chat use none (as for Breezell's own models), Auto-approve MCP tools decides as usual, and each call shows as Breezell's own MCP step of that server. A new switch on the plugin's page, "Use Claude Code's own MCP servers" (on by default), keeps or leaves out the MCP servers Claude Code has of its own. Needs Breezell 1.4.66 or newer.
- When Claude Code asks you something, Breezell's question card shows its questions and options, with room for your own answer, and Claude Code gets what you picked. It waits for you even with auto-approve on; Skip tells Claude Code you skipped. Needs Breezell 1.4.66 or newer.
- Claude Code no longer asks before reading or searching files outside the project, fetching a page or searching the web, as Breezell's own models don't. Its own MCP tools still follow Auto-approve MCP tools. A plan it makes by itself in Agent mode goes ahead, as in Breezell's Agent mode.
- Files you attach from outside the project are read without asking: you gave them.
- Pictures you paste and PDFs you attach in Breezell's chat go to Claude Code with your message, and it sees them. What you drag in from the Explorer reaches it too: files and folders by their path, selected code with its lines, and problems, terminal output or quoted messages as text. Needs Breezell 1.4.66 or newer.
- Your Breezell rules for the project go to Claude Code once, when a conversation starts, as standing instructions beside its CLAUDE.md, not again with each message. A change is told once, with your next message. Each project gets its own rules. Needs Breezell 1.4.66 or newer.

## 1.0.1

- The README said chatting needs a paid Breezell plan. It does not: a signed-in Breezell account is enough.

## 1.0.0

First release in the Breezell plugin market. Needs a Breezell newer than 1.4.64.

- A Claude Code tile on Box › Models › Sign in. Turn on "Connect Claude Code" and agree to what it asks: the page shows whether the Claude Code you installed and signed in to yourself is connected, your account, plan and sign-in method, its version, and a bar for each usage limit with when it resets, in your computer's time.
- Finds Claude Code wherever Anthropic's install guide puts it (the native installer, Homebrew, WinGet, npm, Linux packages, nvm, volta, bun, pnpm, scoop), and on Windows also inside WSL. A window opened in WSL uses the Claude Code of its own distribution first.
- Chat with Claude Code in Breezell: its models are in the chat's model picker under Sign in › Claude Code, with the effort levels each takes in the model menu. It works in the conversation's project (also in an SSH window whose host is the same WSL distribution), with the window's other folders, and goes on where it left off in that conversation.
- Its replies, its thinking (as a summary under "Thinking") and each step it takes show as they happen, as Breezell's own: files read, edits with their changes, new files, commands, searches, its to-do list. Each subagent it starts gets a page of its own, and Stop there stops that subagent alone.
- Its commands run in Breezell's terminal: command cards with live output, Open terminal, Stop and Move to background. A command that ends in the background tells Claude Code, which answers even when the conversation is idle.
- Its file changes go through Breezell's editor: you keep or undo them there, and they are listed in Code Review and the changed-files bar. The lint and type errors a change leaves go back to Claude Code.
- Auto-approve edits, Auto-approve terminal, Always allow, Auto-approve MCP tools, Auto-accept code changes, Auto open file on edit and Auto-fix lint errors apply to Claude Code as to Breezell's own model.
- A model request that fails on the way is handled as Breezell handles its own: Breezell's reconnecting countdown, then Claude Code goes on in the same session from where it stopped. Retry on an error does the same.
- What Breezell remembers goes with each message, finished turns are learned from (Super Memory), and Claude Code can look up Breezell's memories while it works.
- In a conversation another model answered, or after you edited an earlier message, Claude Code is told what it has not seen.
- Your Claude Code conversations of the projects you open in Breezell show in that project's conversation list and go on in Claude Code when you continue them. They are brought in when Claude Code connects, every few minutes after, and with "Sync conversations". With "Delete in Claude Code too" (off by default, asked before it turns on), deleting a conversation in Breezell also deletes it in Claude Code.
- Box › Plugins › Agent Bridge shows the connection, your account, your usage and how the last sync went.
- Breezell asks once whether the plugin may answer conversations. A signed-in Breezell account is enough; no paid plan is needed.
