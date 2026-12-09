# Changelog

## 1.2.6

- Antigravity CLI behind a proxy: where Google's servers cannot be reached directly, agy now goes through the system proxy your proxy app turns on (Clash, Clash Verge, v2rayN, sing-box and the like), with no TUN mode. agy itself reads only proxy variables, so the plugin finds the system proxy (Windows, macOS, GNOME, or the editor's `http.proxy`) and hands it to agy, while Breezell's own connection to agy on this computer stays direct. "Network & proxy…" on its tile, `/proxy` in the chat, or Box › Feature options picks Auto (the default: the system proxy when it answers, else direct), System proxy, Direct, or a proxy of your own (`http://`, `https://` or `socks5://`), and tests the connection. The tile shows the route in use; when neither way reaches Google, or your proxy's region is not served, a notice says why.
- Antigravity CLI: losing the network or closing the proxy for a while no longer takes its models out of the picker, so a message sent meanwhile no longer waits and then fails with "The plugin that answers … is not running": it says at once what is wrong with the connection, and the first message after the proxy is back goes through.
- Antigravity CLI: replies start sooner. The connection is no longer tested before a message once the plugin sat idle for a while (the last route is used while it is tested again behind it), and what agy is given before it starts is written all at once instead of one file after another.
- Antigravity CLI: new conversations run on agents of the plugin's own, so Google's tools that would change files or run commands outside Breezell, and its own question and task tools, are not offered to the model at all; its subagents get a worker of their own that reports back to the conversation instead of asking you. Plan and Chat leave out agy's own MCP servers. An agy installed by Google's Windows installer (`%LOCALAPPDATA%\agy\bin`) is found even before PATH knows it. An older agy, without such agents, gets the conversation as before.
- Antigravity CLI: reading a file outside the project no longer ends the reply. Breezell asks on its own approval card while the reply goes on (or lets it through with auto-approve on), a path that does not exist is answered as such without asking, and a file you allowed is not asked about again in that conversation. A call of one of Google's tools that is off in Breezell is pointed to Breezell's own.
- Antigravity CLI: Breezell's terminal, edit, question and plan tools stay loaded within agy's tool budget even beside many skills; the rest stay at hand when needed. Manual and automatic compress show their progress, the context panel shows agy's real context size and what fills it, and a project agy does not trust yet still gets what Breezell gives it.
- Antigravity CLI: a reply whose stream breaks off before agy says it is over no longer counts as finished: it shows an error and is sent on in the same session, as a dropped connection is. Calls agy canceled, or that failed without saying why, show as failed instead of running or done; a subagent that sent no report is shown as stopped when the reply ends early.
- Antigravity CLI: pictures attached in a later message no longer replace an earlier message's picture of the same name (and attachments older than 14 days are pruned). Deleting a conversation deletes what the plugin kept for it (its connection settings and attached pictures); with "Delete in Antigravity CLI too" and agy 1.5.19 or newer, agy also forgets the conversation and its subagents in its history list and search.
- Antigravity CLI: deleting a conversation with its subagents' no longer takes a conversation that only names it: a subagent is one agy says the conversation started. An MCP server of agy's own whose name has a `_` is shown, approved and let through by its whole name.
- Claude Code: a message sent while subagents work in the background, with another model, effort, mode or tools than the reply before, no longer goes on in the old program with the old settings: the subagents are stopped and the message starts Claude Code anew in the same session. A program kept after a handover is checked for outside changes to its conversation, as any kept program is. Conversations brought in from outside Breezell get their subagents' newer messages also when only a subagent wrote since. Its Monitor tool is asked about as a command; "Default" in the model menu is named after a model only when Claude Code says which one it is.
- Entanglement for Claude Code and Antigravity CLI: picking it, in the mode picker as "Entanglement (Agent Bridge)" or with `/entanglement`, runs the causal tracing of Breezell's own Entanglement in the plugin: Causal Trace cards in the conversation, a bar at the top of the chat, and Box › Entanglement with the overview, evidence, causal graph and conversations. It follows the conversation across windows and projects opened in the background.
- A message sent while a task is under way ("check the syntax" halfway through building a page, say) no longer throws it off: the agent does what you asked, says what it found, and goes on with the task. "Stop" or "do this instead" still changes course. Box › Feature options › "Smart mid-task interjection continuity", on by default.
- Usage limits while an Antigravity CLI model is picked: in the status bar, in the Entanglement bar, and, from the pulse button of the chat box or `/usage`, in a panel above it with each limit and when it resets. Another model picked, they are hidden.
- "Share skills across agents" (on by default): the skills in `.breezell/skills`, `.claude/skills`, `.agents/skills` and your global skill folders work in both Claude Code and Antigravity CLI, through links in the plugin's own folder; your project and your settings are left as they are, and a linked skill's folder may be read.
- Remote SSH, tunnel and container windows: where Breezell offers its remote tools, Claude Code and Antigravity CLI work on the remote folder through them.
- Pictures and PDFs you attach keep their type and reach Antigravity CLI to look at, and a screenshot larger than 1 MiB is no longer dropped.
- Lower CPU and memory: long transcripts and records are read in pieces, not whole, and the panels are no longer redrawn while nothing on them changed. Installing or updating the plugin asks Breezell to reload the window.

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
