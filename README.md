# Discord Bridge for Herdr

English | [繁體中文](README.zh-TW.md)

Discord Bridge is a mod for the Herdr desktop app. It posts to a Discord channel when one of your coding agents changes state. With remote control on, you can also answer the agent from Discord: press one of the options it shows, or send it a line of text.

It is free and open source. It needs no server and no tunnel. Notifications go out through a Discord webhook. For remote control, a Discord bot connects out to Discord's Gateway from your machine, so nothing has to reach in.

![Discord Bridge settings](preview.png)

## Status

This is a beta: `1.0.0-beta.1`.

- Verified end to end on macOS (Apple Silicon) with real Discord (webhook and bot, used from a phone) and Claude Code agents, on this computer and on a remote machine over herdr-core.
- Windows and Linux are not tested yet. The code uses only Herdr's APIs and `hc`, so they are expected to work, but this is unconfirmed.
- Option buttons were tested only with Claude Code's prompts. Other agents get notifications and, when they stop, the **Reply…** button. Their option menus become buttons only if they draw a list with a `❯`, `›`, or `▶` cursor, and this is unverified.
- The **Error** state was not triggered in testing.
- It works only while the Herdr window is open.

## Requirements

- The Herdr desktop app (`herdr-app`). Discord Bridge was built and tested with herdr-app 0.1.20 and herdr-core 0.1.23.
- A Discord server where you can add a webhook, and a bot if you want remote control.

## Install

Ask the coding agent you use in Herdr:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: github.com/GuoLong220/herdr-discord-bridge
```

To install by hand, copy the mod folder into Herdr's home and check it:

```sh
git clone https://github.com/GuoLong220/herdr-discord-bridge
cp -R herdr-discord-bridge/mods/discord-bridge ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/discord-bridge
```

The mod is trusted code with no sandbox, like every Herdr mod. Read the source before you install it. It connects to `discord.com` and `gateway.discord.gg`, and it runs `hc`, `hostname`, `chmod`, and your system's open-a-link command. It reads and writes files only in its own data folder.

## Open the settings

Open the command palette and choose **Discord Bridge**. From a shell:

```sh
herdr-app do mod.open --name discord-bridge
```

The **Language** row switches the dialog and the Discord messages between English and 繁體中文.

## Set up notifications with a webhook

1. In Discord, open **Server Settings** → **Integrations** → **Webhooks** → **New Webhook**.
2. Choose the channel and click **Copy Webhook URL**.
3. In Herdr, paste the URL into the **Webhook** field and press **Save**.
4. Press **Send test**. A "Herdr test message" appears in the channel.

Under **Notifications**, **States to notify** turns states on and off. Press **Customize ▸** to set each state, and open a state to choose which running agents notify for it. New agents notify by default. **Helper agents** controls agents that other agents started. Under **Privacy**, **Include what the agent said** adds the agent's latest message. It is off by default.

## Set up remote control with a bot

Remote control is off by default. When it is on, the bot posts the notifications instead of the webhook, and they carry buttons. If the bot can't post and you also saved a webhook, the notification goes out through the webhook without buttons. The webhook is optional once the bot is set up.

1. Go to [the Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Open **Bot** and click **Reset Token**. Copy the token. The bot needs no privileged intents.
3. In Discord, open **User Settings** → **Advanced** and turn on **Developer Mode**.
4. Right-click the notification channel and click **Copy Channel ID**.
5. Right-click your own name and click **Copy User ID**.
6. In Herdr, under **Remote control (Discord bot)**, paste the token, the channel ID, and your user ID. To allow more people, separate their IDs with commas.
7. Press **Save and check**. Before the bot is in your server, the check reports that the bot can't see the channel. That is expected.
8. Press **Invite bot**. Discord opens in your browser with the permissions **View Channel**, **Send Messages**, and **Embed Links**. Pick your server.
9. Press **Save and check** again. The note says `Saved. Bot “<name>” can see #<channel>.`
10. Turn on **Control agents from Discord**. When the bot is ready, the note says `Connected: <name>.`

## What you can do from your phone

Each notification shows the state, the agent, the project, and the machine. It also has an embed with the **Project**, **Machine**, **Tab**, and **Terminal** fields. The six states are **Needs you**, **Error**, **Done**, **Working**, **Idle**, and **Exited**.

With remote control on:

- **Needs you**: the bot reads the agent's screen and adds one button per option, such as **Yes** and **No**. Pressing one picks that option in the agent's terminal. The message is edited to show who chose what and the agent's new state.
- **Done**, **Idle** and **Error**: a **Reply…** button opens a text box. Your text goes to the agent as if you typed it.
- A question with no options: no buttons. Answer it on your computer.
- **Working** and **Exited**: no buttons.

Each message's buttons work once, and only while the agent is still where the message says. Any later change of that agent retires them.

## Safety

Text you send from Discord is typed into the agent's terminal. An allowed user can make the agent do anything the agent can do. Before any key reaches a terminal, Discord Bridge checks the Discord user ID against your allowlist. It also checks that the terminal and the turn are the ones the notification was about, that an option still answers the same question in the same wait, and that a reply goes only to an agent that has stopped. If a check fails, the message says why and the agent is left alone. [SECURITY.md](SECURITY.md) lists every check, what is stored, and the limits. Read it before you turn on remote control.

## What is sent to Discord

Every notification carries the state, the agent's program name, the project (the Herdr space name), the machine name (your computer's hostname for this computer), the tab name, the terminal's title and address, and the time. With **Include what the agent said** on, it also carries the agent's latest message. With remote control on, a **Needs you** notification also carries the question and options from the agent's screen, whatever the privacy setting.

Your webhook URL and bot token stay on your computer in `~/.config/herdr-app/data/discord-bridge/config.json`. The folder is readable only by you. The bot connects with intents 0, so it never receives the messages in your server. The mod sends nothing anywhere but Discord.

## Update

Replace `~/.config/herdr-app/mods/discord-bridge` with the new release's `mods/discord-bridge` folder. Your settings stay in `~/.config/herdr-app/data/discord-bridge/`.

## Uninstall

1. Open **Discord Bridge** and turn off the switch at the top, so its background window closes.
2. Delete `~/.config/herdr-app/mods/discord-bridge`.
3. Delete `~/.config/herdr-app/data/discord-bridge`. This folder holds your webhook URL and bot token.
4. In Discord, delete the webhook. If you made a bot, delete its application in the Developer Portal.

## Development

The tests and the privacy scan need Node.js 22 or later.

```sh
(cd mods/discord-bridge && node --test)
node scripts/scan.mjs
```

`scripts/scan.mjs` fails if the working tree or any commit contains a Discord token, a webhook URL, an email, a home folder path, or a real Discord ID.

## License

[MIT](LICENSE)
