# Changelog

## 1.2.1

- It no longer tells the AI to keep going again and again when the work is finished and the AI only said so in words. After two turns without a report the work is checked, and the run ends when it is done.
- When you have not allowed the plugin's tools for the AI, the AI is no longer asked to use them, and what it says at the end of each turn is checked.
- Pause while the AI is working: the AI is told that you paused, instead of getting an error when it asks how the run stands.
- When the AI reports that it is done and the check cannot reach a verdict, it asks once more and then leaves it to you, instead of going on.
- A reply that ended just before you started a task is no longer taken for the task's first turn.

## 1.2.0

Goal is now **Persistent**, after the persistent mode of Codex CLI, for every model. It is called Persistent in every language, as in Codex; what it says is in yours.

- `/persistent <task>` starts on a task; `/persistent` alone turns persistent mode on for the conversation, and every message you send then runs until it is done; `/persistent` again turns it off. `/goal` still works.
- The AI is told how persistent mode works, with your messages and the ones it sends, without it showing in the chat: it plans for follow-ups, verifies its work, and checks each of your requests against real results before it says it is done. Each message it sends tells it the time, the deadline and the budget left, and to wrap up near the end.
- The work is checked when the AI says it is done or a turn did nothing, instead of after every turn, so long runs cost less. You can still check after every turn, or not at all, and pick the model that checks.
- The AI can report progress, say it is blocked (it is asked once to look for another way first), and sleep while it waits for something outside, such as a deploy, without spending tokens. Your message or Wake now wakes it.
- A line above the chat box says how it stands, with Pause, Keep going, Wake now and Turn off. It also shows on the phone and the web app (Breezell 1.4.755).
- After Stop, your next message goes on with the work; Pause holds until you press Keep going. Plan-mode turns wait for your approval of the plan.
- New settings: when the work is checked and by which model, idle turns before it stops, sleeping, a pause between rounds, notifications, what Stop and a restart do. Rounds and time are now numbers you can type; your earlier values are kept, and so are goals that were set.
- Limits per conversation: `--rounds`, `--tokens`, `--minutes`, `--check`, or from the button.
- It stays out of subagents' conversations: the lead conversation's run covers them.

## 1.1.2

- The package now states the Breezell versions it runs on (all of them), which Breezell 1.4.743 and later check before installing or updating it.
- Built with the current plugin kit (its typings and packing tool). Nothing else changes.

## 1.1.1

When the AI hands work to a subagent and its turn ends while the subagent is still working, the goal now waits for the subagent's report and the turn that report starts before it checks, instead of judging work that is not done yet. The strip says how many subagents it is waiting for. This needs a Breezell newer than 1.4.56.

## 1.1.0

With a Breezell newer than 1.4.54, `/goal` shows in the chat box as a tag, whether it is picked from the menu or typed at the start of a message, and only a message sent with that tag is a goal command. Text that merely reads `/goal …`, pasted in or kept as words, now goes to the AI as written instead of setting a goal. On an older Breezell nothing changes: a message that starts with `/goal` is the command.

## 1.0.1

The tokens on the strip keep moving during a long turn, also while the conversation waits for its analysis subagents or teammates, and with a Breezell newer than 1.4.54 they include what those helpers spend, so the token limit covers them too.

## 1.0.0

First version: a goal per conversation, checked after each turn, with limits on messages, tokens and time, `/goal` in the chat box, a button, a strip above the box, and tools for the AI to report through.
