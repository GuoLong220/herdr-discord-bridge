# Security

Discord Bridge lets people in a Discord channel act on coding agents running on
your machines. Read this before you turn remote control on.

## What it can do

- **Notifications only (webhook):** sends agent state changes to one Discord
  channel. Nothing comes back.
- **Remote control (bot, off by default):** a bot posts the same notifications
  with buttons. A click chooses an option the agent is showing, or sends it a
  line of text. That text is typed into the agent's terminal, so an authorized
  user can make the agent do anything the agent itself can do.

## How actions are checked

Every click goes through these checks, in order, before a key reaches a terminal:

1. The Discord user ID is on your allowlist. Anyone else gets a private
   "not allowed" reply and nothing happens.
2. The control came from the message it was sent on, and that message hasn't
   been used or replaced by a newer notification for the same agent.
3. herdr-core reports the same terminal (creation time) and the same turn.
4. For an option: the agent is still blocked, showing the same question and the
   same options, and the option exists.
5. One action at a time per agent.

If any check fails, the message says why and the agent is left alone.

## What it stores

`~/.config/herdr-app/data/discord-bridge/` (folder mode 700):

- `config.json`: your webhook URL and bot token. Both are secrets: anyone with
  the bot token can post as your bot and answer clicks.
- `state.json`: recent notifications and an action log (time, Discord user ID,
  control, agent, result). No tokens.

The bot uses no privileged intents and connects with intents 0, so it never
receives the messages in your server. Agent text sent to Discord is escaped so
it can't mention people or turn into links.

## Limits

- It only runs while the Herdr window is open. A click while Herdr is closed or
  asleep fails in Discord ("This interaction failed") and does nothing.
- Discord, and whoever controls the allowlisted accounts, sit in the trust path.
  Use two-factor authentication on those accounts.
- Herdr mods are trusted code, not sandboxed. Read the source before installing.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting on this repository
(Security → Report a vulnerability) rather than a public issue.
