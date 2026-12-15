# Breezell Model Gateway

Puts Breezell's account pool on your desktop as an app of its own. Claude Code, Codex and your other agents keep reaching the gateway while Breezell is closed, with the same setup and keys.

You do not need this plugin to use the account pool: Box ▸ Account pool in Breezell works fully on its own, with Connect agents, Share API and the gateway itself. Install the plugin when you want the gateway to keep serving after you quit Breezell.

## What it does

- **An app on your desktop.** Installing the plugin adds **Breezell Account Pool** to your computer: on the desktop and in the Start menu on Windows, in the Applications folder of your home folder with an alias on the desktop on macOS, and in the applications menu and on the desktop on Linux. It opens in a window of its own.
- **Keeps serving when Breezell is closed.** Once the app runs, opened from its shortcut or started when you sign in, quitting Breezell leaves the gateway serving Claude Code, Codex, OpenCode, Gemini CLI and other apps. Closing the app's window does not stop it; **Quit** does.
- **One gateway at a time.** Only one of the two runs the gateway. The one running it keeps it; when it quits, the other takes over at the same address if it is running, so your agents keep working across the change. The app shows which one runs it and since when, and **Stop** in either one stops it.
- **The same setup and keys as Breezell.** It uses what you saved in Box ▸ Account pool ▸ Connect agents: the same gateway address, token and keys. Nothing is set up twice. If nothing is saved yet, the app asks you to save the setup in Breezell first.
- **Starts when you sign in, if you want.** With **Start the gateway when I sign in to this computer** on, the app starts in the background when you sign in to your computer.

## The app's window

- Whether the gateway runs, in this app or in Breezell, with **Start** and **Stop**.
- The gateway address and token, with **Copy token**, and whether the gateway is shared on your local network.
- Your agents: **Apply to** Claude Code, Codex, OpenCode or Gemini CLI points that agent at the gateway with the model you pick, and **Restore original** puts its own settings back.
- Keys: **Create key** (a new key is shown only once, so copy it then), and pause, resume or revoke a key. A key made here may use every API model and none of your sign-ins; models, limits, an end date and sign-ins are chosen in Breezell, in Box ▸ Account pool ▸ Share API.
- Usage: requests and tokens, by agent.

The window opens as an app window of Microsoft Edge or Google Chrome, without tabs or an address bar (every Windows 10 and 11 has Edge); without either, it opens in your default browser. The app runs with the Breezell installed on your computer, so it needs nothing else, but keep Breezell installed.

## Opening it

- Its shortcut on the desktop or in the Start menu (Applications on macOS, the applications menu on Linux).
- In Breezell: Box ▸ Account pool ▸ Connect agents ▸ Desktop app ▸ **Open**.
- From the Command Palette: **Breezell Account Pool: Open the Account Pool Desktop App**.

The shortcuts are made once, the first time the plugin starts. One you delete stays deleted; **Breezell Account Pool: Add Desktop and Start Menu Shortcuts** makes them again.

## Removing it

Uninstalling the plugin quits the app and removes it, its shortcuts and its start at sign-in. Breezell's account pool, your setup and your keys stay, and Box ▸ Account pool works as before.

## Notes

- It asks for no permissions.
- It runs on Windows, macOS and Linux.
- Needs Breezell 1.4.755 or later. On an older one Breezell does not install it.
