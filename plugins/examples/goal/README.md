# Persistent

Persistent mode for every model: the AI keeps working on your request until it is done and verified.

Normally the AI stops when it thinks it has answered. In persistent mode, each time it stops Breezell asks it what it would do next if you simply said "keep going", and continues the conversation for it. Its work is checked against what you asked for before the run ends. It ends when the work is done, when only you can move it on, or at a limit you set.

```
/persistent make all tests in the parser package pass and lint clean
```

It brings the persistent mode of Codex CLI to Breezell, for any model and any provider, including plugin agents such as Claude Code.

## Using it

- `/persistent <task>`: turns it on for this conversation and starts on the task.
- `/persistent` alone: turns it on, and your next message is the task. Every message you send afterwards starts a run of its own, until you type `/persistent` again to turn it off.
- `/goal <goal>` still works: it sends the goal as "Goal: …".
- The **Persistent** button beside the chat box opens the same, plus this conversation's limits and the model that checks the work.

A line above the chat box says how it stands (working, checking, waiting for a command or a subagent, sleeping, waiting for your plan approval, done, needs you) with buttons to pause, keep going, wake it, or turn it off. It shows on the phone and the web app too.

| Command | What it does |
| --- | --- |
| `/persistent <task>` | Turns it on and starts on the task. |
| `/persistent` | Turns it on or off for this conversation. |
| `/persistent status` | Says how it stands. |
| `/persistent pause` | Stops after the current turn, until you press Keep going. |
| `/persistent resume` | Keeps going. After a limit, a new run with as much again. |
| `/persistent off` | Turns it off. The AI is told the instructions no longer hold. |
| `/persistent limits` | This conversation's limits. |

## How it works

- **Instructions the AI reads, you do not see.** With your message it gets Codex's persistent-mode instructions: anticipate follow-ups, verify its work, new requests add to the work, no automations to keep itself going, nothing beyond the authority you gave. They are given again only when they change or every 10 rounds, so a long run stays cheap.
- **Each continuation** tells the AI the time, the deadline, and how much of the run's budget is used, and asks it to work from evidence, check that it is making progress, and audit each of your requests before it claims to be done. Near the end of the budget it is told to wrap up.
- **Reports.** The AI can say it is done, blocked or has news (`persistent_report`), and ask where the run stands (`persistent_status`).
- **The check.** When the AI says it is done (or a turn did nothing, or two turns in a row ended without it reporting how it stands), a model checks the record of the work, the commands and their results, against your requests. Not met, the next message says what is missing. You can check after every turn instead, or not at all.
- **Blocked** is taken seriously only twice: the first time the AI is asked whether there really is nothing else it can do.
- **Sleeping.** To wait for something outside the conversation (a deploy, a CI run), the AI can sleep (`persistent_sleep`) instead of polling: no tokens are spent, your message wakes it, and so does **Wake now**.
- **Background work.** While a command it started or a subagent is still working, it waits for that to end and does not check or send anything.

## Limits and settings

Under **Feature Options › Persistent**:

| Setting | Default |
| --- | --- |
| Messages it may send on its own, per run | 20 |
| Token limit per run (`500k`, `2m`, `off`) | off |
| Time limit per run, minutes | none |
| When the work is checked | when the AI says it is done |
| Model that checks the work | the chat model |
| Stop after this many turns in a row without any tool | 3 |
| The AI may sleep / longest sleep | on / 60 minutes |
| Seconds to wait between rounds | 0 |
| Tell me when it ends or needs me | on |
| After I press Stop | go on when I write |
| After Breezell restarts | wait for me |

Per conversation, at either end of a message: `/persistent --rounds 10 --tokens 200k --minutes 30 --check every <task>`, or flags alone to set them without starting.

Tokens are **new tokens** since the run began, as your provider reports them: input not read from a cache, plus output, plus what checking used. Subagents' tokens are in them.

## What stops it

The work is done; only you can move it on; the check says it cannot be done; three turns in a row used no tool; three turns in a row in which every tool failed; three checks without a verdict; a limit; or you: Stop, Pause, or turning it off. The done sound and notification come once, when the run has really ended.

## What it does not do

- It never approves a tool call. A command that needs your approval waits for you.
- It does not start by itself after a restart, unless you set it to.
- It does not run in a subagent's conversation: the lead's run covers its subagents.
- Its messages are not passed off as yours: they are labelled with its name, the AI is told you did not type them, and they do not end up in your memories.

## Models

Persistent mode is the plugin's own loop, so it works with every model and provider in Breezell, and with plugin agents such as Claude Code (their tools reach them through Breezell's MCP server). Breezell has no "persistent" effort level of its own; the loop does what Codex's persistent effort is for.

## Permissions

| Permission | Why |
| --- | --- |
| `chat.events`, `chat.read` | To know when a turn ends, and read the conversation in persistent mode so the work can be checked. |
| `chat.send` | To continue the conversation, and hold the done sound until the end. |
| `models.request` | To check the work. Billed like any request of yours. |
| `ui.contribute` | The button, the status line, and the settings. |
| `agent.tools` | So the AI can report and sleep. Without it, the check decides. |
| `chat.intercept` (optional) | To take `/persistent` from the chat box and give the AI its instructions with your messages. Without it, use the button. |
| `models.select` (optional) | Only to list the models when you pick the one that checks. |

It reads only conversations in persistent mode, and sends what it reads only to your own models.

## Requirements

A Breezell newer than 1.4.41. The status line and the instructions with the messages it sends need Breezell 1.4.755; on an older one a strip shows how it stands and the instructions go in the message itself.

## Building

```
npm install
npm test            # logic, words and the strip's page
npm run package:open
```

## License

MIT
